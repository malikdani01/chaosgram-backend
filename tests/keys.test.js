process.env.NODE_ENV='test'; process.env.USE_PGLITE='1'; process.env.ALLOW_REGISTER='1'; process.env.JWT_SECRET='test-secret-test-secret-test-secret-1234';
const assert=require('assert'); const {migrate,close,query}=require('../src/db'); const app=require('../src/app');
let n=0; const ok=(name,cond)=>{assert(cond,name); n++; console.log('PASS',name);};
(async()=>{ await migrate(); const srv=app.listen(0); const base=`http://127.0.0.1:${srv.address().port}/api`;
 let ip=1; // each call can come from its own address, so only the limiter test hits the limit
 const call=async(m,p,{token,body,from}={})=>{const r=await fetch(base+p,{method:m,headers:{'X-Forwarded-For':from||`10.0.0.${ip++%250}`,...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}); return {s:r.status,j:await r.json().catch(()=>({}))};};
 const reg=u=>call('POST','/auth/register',{body:{username:u,email:u+'@example.com',password:'password123'}});
 const pw=u=>call('POST','/auth/login',{body:{username:u,password:'password123'}});
 const enter=(key,from)=>call('POST','/auth/key',{body:{key},from});
 const make=(token,body)=>call('POST','/admin/keys',{token,body});
 try{
  const a=await reg('owner.one'), b=await reg('old.user'); const A=a.j.access_token;
  ok('before any admin, password login still works',(await pw('owner.one')).s===200);
  await call('POST','/admin/claim',{token:A});
  delete process.env.ALLOW_REGISTER;
  ok('public signup closed',(await reg('new.one')).s===403);
  ok('admin password login works',(await pw('owner.one')).j.user.is_admin===true);
  ok('non-admin password login refused',(await pw('old.user')).s===403);
  ok('non-admin old session cannot refresh',(await call('POST','/auth/refresh',{body:{refresh_token:b.j.refresh_token}})).s===403);
  ok('keys are admin only',(await call('GET','/admin/keys',{token:b.j.access_token})).s===403&&(await make(b.j.access_token,{name:'x'})).s===403&&(await make(undefined,{name:'x'})).s===401);

  ok('name required',(await make(A,{name:' '})).s===400);
  const rnd=await make(A,{name:'Ali Khan'});
  ok('random key made',rnd.s===201&&/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(rnd.j.key)&&rnd.j.item.username==='ali.khan');
  ok('list hides the key',!JSON.stringify((await call('GET','/admin/keys',{token:A})).j).includes(rnd.j.key));
  ok('admin can show the key again',(await call('GET',`/admin/keys/${rnd.j.item.id}/reveal`,{token:A})).j.key===rnd.j.key);
  const row=(await query('SELECT * FROM access_keys')).rows[0];
  ok('database never holds the readable key',!JSON.stringify(row).includes(rnd.j.key));
  ok('unknown key refused',(await enter('no-such-key')).s===401&&(await enter('')).s===400);
  const s=await enter(rnd.j.key.toLowerCase().replace(/-/g,' '));
  ok('key logs in, case and dashes ignored',s.s===200&&s.j.user.username==='ali.khan'&&s.j.user.display_name==='Ali Khan'&&s.j.user.is_admin===false);
  ok('key session works',(await call('GET','/auth/me',{token:s.j.access_token})).s===200);
  const s2=await call('POST','/auth/refresh',{body:{refresh_token:s.j.refresh_token}});
  ok('key session refreshes',s2.s===200);

  ok('own key too short',(await make(A,{name:'B',key:'a-b-c-d'})).s===400);
  const own=await make(A,{name:'دانیال',key:'Dani786'});
  ok('own key, non-English name',own.s===201&&own.j.key==='Dani786'&&own.j.item.name==='دانیال'&&(await enter('dani786')).s===200);
  const before=(await query('SELECT count(*)::int c FROM users')).rows[0].c;
  ok('duplicate key refused, no stray account',(await make(A,{name:'C',key:'DANI-786'})).s===409&&(await query('SELECT count(*)::int c FROM users')).rows[0].c===before);

  const mine=await make(A,{name:'Me',key:'mykey1',user_id:a.j.user.id}); const m=await enter('mykey1');
  ok('key can open an existing account',mine.s===201&&m.j.user.id===a.j.user.id);
  ok('key on the admin account never opens the panel',m.j.user.is_admin===false&&
   (await call('GET','/auth/me',{token:m.j.access_token})).j.user.is_admin===false&&
   (await call('GET','/admin/status',{token:m.j.access_token})).j.is_admin===false&&
   (await call('GET','/admin/users',{token:m.j.access_token})).s===403&&(await make(m.j.access_token,{name:'x'})).s===403);
  const m2=await call('POST','/auth/refresh',{body:{refresh_token:m.j.refresh_token}});
  ok('still not admin after refresh',m2.j.user.is_admin===false&&(await call('GET','/admin/users',{token:m2.j.access_token})).s===403);

  const kid=rnd.j.item.id;
  ok('ban',(await call('PATCH',`/admin/keys/${kid}`,{token:A,body:{is_banned:true}})).j.item.is_banned===true);
  ok('banned: open session stops at once',(await call('GET','/auth/me',{token:s2.j.access_token})).s===401);
  ok('banned: refresh and login refused',(await call('POST','/auth/refresh',{body:{refresh_token:s2.j.refresh_token}})).s>=401&&(await enter(rnd.j.key)).s===403);
  await call('PATCH',`/admin/keys/${kid}`,{token:A,body:{is_banned:false}});
  const s3=await enter(rnd.j.key); ok('unban lets the key in again',s3.s===200);
  ok('remove',(await call('DELETE',`/admin/keys/${kid}`,{token:A})).j.ok===true);
  ok('removed: session and key both dead',(await call('GET','/auth/me',{token:s3.j.access_token})).s===401&&
   (await call('POST','/auth/refresh',{body:{refresh_token:s3.j.refresh_token}})).s===401&&(await enter(rnd.j.key)).s===401);
  ok('removed: the account stays',(await query("SELECT 1 FROM users WHERE username='ali.khan'")).rows.length===1);

  let last; for(let i=0;i<11;i++) last=await enter('guess-'+i,'10.9.9.9');
  ok('guessing is stopped after 10 wrong keys',last.s===429&&/Too many/.test(last.j.error));
  console.log(`\n${n}/${n} key tests PASS`);
 } finally { srv.close(); await close(); }
})().catch(e=>{console.error('TEST FAILURE',e);process.exit(1);});
