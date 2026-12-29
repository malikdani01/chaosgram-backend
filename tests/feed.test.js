// Daily feed: one batch a day, real accounts only, demo posts out, guests see nothing of it.
process.env.NODE_ENV='test'; process.env.USE_PGLITE='1'; process.env.ALLOW_REGISTER='1'; process.env.JWT_SECRET='test-secret-test-secret-test-secret-1234'; process.env.UPLOAD_DIR='uploads-feed-test'; process.env.STORAGE_DRIVER='local';
const assert=require('assert'),fs=require('fs'),path=require('path'); const {migrate,close,query}=require('../src/db'); const app=require('../src/app'); const feed=require('../src/feed')._internals;
let n=0; const ok=(name,c)=>{assert(c,name); n++; console.log('PASS',name);};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
const realFetch=globalThis.fetch, J=(o,s=200)=>new Response(JSON.stringify(o),{status:s}); let runs=[],empty=false,round=0;
globalThis.fetch=async(url,opt={})=>{ const u=String(url);
 if(u.startsWith('https://cdn.test/')) return u.includes('broken')?new Response('',{status:403}):new Response(png);
 if(u.startsWith('https://api.apify.com/v2/')){
  if(opt.method==='POST'){ runs.push(JSON.parse(opt.body)); return J({data:{id:'r'+runs.length,status:'SUCCEEDED',defaultDatasetId:String(runs.length-1)}},201); }
  const b=runs[+u.split('/datasets/')[1].split('/')[0]]; if(empty) return J([]);
  return J(b.directUrls.map((x,i)=>{ const h=x.split('/')[3]; if(i===0) return {username:h,private:true}; if(i===1) return {error:'not_found'};
   return {username:h,fullName:h.toUpperCase(),biography:'bio',followersCount:1000+i,followsCount:5,postsCount:50,verified:true,profilePicUrlHD:'https://cdn.test/a.jpg',
    latestPosts:[0,1,2,3].map(k=>({shortCode:`${h}_${round}_${k}`,type:k%2?'Video':'Image',displayUrl:`https://cdn.test/${i===2?'broken':h+k}.jpg`,videoUrl:k%2?`https://cdn.test/${h}${k}.mp4`:undefined,caption:'c',likesCount:9,commentsCount:1,timestamp:`2026-12-2${k}T00:00:00Z`}))}; })); }
 return realFetch(url,opt); };
(async()=>{ await migrate(); const srv=app.listen(0), base=`http://127.0.0.1:${srv.address().port}/api`;
 const call=async(m,p,{t,body}={})=>{const r=await realFetch(base+p,{method:m,headers:{...(t?{Authorization:'Bearer '+t}:{}),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}); return {s:r.status,j:await r.json().catch(()=>({}))};};
 const reg=async u=>(await call('POST','/auth/register',{body:{username:u,email:u+'@example.com',password:'password123'}})).j;
 const add=(uid,id,src,at)=>query(`INSERT INTO posts(id,user_id,kind,media_url,media_type,source,created_at) VALUES($1,$2,'post','https://x/y.jpg','image',$3,$4)`,[id,uid,src,at]);
 try{
  ok('06:00 Pakistan is day start',feed.localNow(new Date('2026-12-30T01:00:00Z')).hour===6&&feed.localNow(new Date('2026-12-29T20:00:00Z')).day==='2026-12-30');
  const me=await reg('ammar_test'), demo=await reg('zain.vlogs'), T=me.access_token, other=await reg('someone1');
  const taken=await reg('fcbarcelona'); // a real person already has this name here
  await add(demo.user.id,'d1',null,'2026-12-19T19:00:00Z'); await add(me.user.id,'d2',null,'2026-12-20T07:32:00Z');
  await add(me.user.id,'keepnew',null,'2026-12-22T00:00:00Z'); await add(me.user.id,'keepclone','ig_clone','2026-12-18T00:00:00Z'); await add(other.user.id,'keepother',null,'2026-12-19T00:00:00Z');
  // the clock is 06:00+ for these runs, whatever time the test runs at
  const RealDate=Date; const at=iso=>{ const shift=new RealDate(iso).getTime()-RealDate.now(); globalThis.Date=class extends RealDate{ constructor(...a){ a.length?super(...a):super(RealDate.now()+shift); } static now(){ return RealDate.now(); } }; };
  at('2026-12-30T00:30:00Z'); await feed.tick(); ok('nothing before 06:00',!feed.wait()&&runs.length===0);
  at('2026-12-30T01:10:00Z'); ok('no key is reported',(await call('POST','/feed/tick')).j.status==='no_key'&&runs.length===0);
  await call('PUT','/me/api-keys/apify',{t:T,body:{key:'apify_api_SECRETVALUE1234'}});
  const [a,b]=await Promise.all([call('POST','/feed/tick'),call('POST','/feed/tick')]); ok('tick starts',a.j.status==='running'||b.j.status==='running');
  ok('tick leaks no key or error text',!/SECRET|error/i.test(JSON.stringify([a.j,b.j]))); await feed.wait();
  ok('two calls, one Apify run',runs.length===1&&runs[0].directUrls.length===24);
  let st=(await call('POST','/feed/tick')).j; ok('15 posts + 15 reels',st.ready&&st.posts===15&&st.reels===15&&runs.length===1);
  let f=(await call('GET','/feed?limit=40',{t:T})).j, r=(await call('GET','/reels?limit=40',{t:T})).j, e=(await call('GET','/explore?limit=100',{t:T})).j;
  ok('home gets the batch',f.daily.length===30&&f.daily.every(p=>p.source==='daily_feed'&&p.author_verified)&&f.posts.every(p=>p.source!=='daily_feed'));
  ok('reels = 15 daily videos',r.reels.length===15&&r.reels.every(p=>p.media_type==='video'&&p.source==='daily_feed'));
  ok('at least 15 different accounts',new Set(f.daily.map(p=>p.username)).size>=15);
  ok('search shows daily first, no clones',e.items.slice(0,30).every(p=>p.source==='daily_feed')&&!e.items.some(p=>p.source==='ig_clone'));
  const left=(await query("SELECT id FROM posts WHERE source IS DISTINCT FROM 'daily_feed' ORDER BY id")).rows.map(x=>x.id).join();
  ok('only demo posts removed',left==='keepclone,keepnew,keepother'); ok('with a copy kept',(await query('SELECT 1 FROM removed_demo_posts')).rows.length===2);
  ok('demo accounts stay',(await query("SELECT 1 FROM users WHERE username='zain.vlogs'")).rows.length===1);
  ok('same-named real user untouched',(await query("SELECT display_name d,is_feed_account f FROM users WHERE username='fcbarcelona'")).rows[0].f===false&&!f.daily.some(p=>p.username==='fcbarcelona'));
  const one=f.daily[0];
  ok('guests cannot read it',(await call('GET','/posts/'+one.id)).s===404&&(await call('GET','/users/'+one.username+'/posts')).j.posts.length===0&&!(await call('GET','/reels')).j.reels.some(p=>p.source==='daily_feed')&&!(await call('GET','/explore')).j.items.some(p=>p.source==='daily_feed'));
  ok('profile opens inside the app',(await call('GET','/users/'+one.username+'/posts',{t:T})).j.posts.length>0);
  ok('admin only',(await call('GET','/admin/daily-feed',{t:T})).s===403); await call('POST','/admin/claim',{t:T});
  ok('feed accounts not in admin users',!(await call('GET','/admin/users',{t:T})).j.users.some(u=>u.username===one.username));
  await call('POST',`/posts/${one.id}/like`,{t:T});
  for(const d of ['2026-12-31','2027-01-01','2027-01-02']){ round++; at(d+'T02:00:00Z'); await feed.tick(); await feed.wait(); }
  const g=(await call('GET','/feed',{t:T})).j; ok('new day, new posts',g.daily.length===30&&!g.daily.some(p=>f.daily.some(q=>q.id===p.id)));
  const days=(await query("SELECT daily_batch d,count(*)::int n FROM posts WHERE source='daily_feed' GROUP BY 1 ORDER BY 1")).rows;
  ok('old batch gone, liked post kept',days.length===4&&days[0].n===1&&(await call('GET','/posts/'+one.id,{t:T})).s===200);
  empty=true; at('2027-01-03T02:00:00Z'); await feed.tick(); await feed.wait(); let c=runs.length;
  st=(await call('POST','/feed/tick')).j; ok('failure keeps yesterday and waits',st.status==='error'&&!st.ready&&runs.length===c&&(await call('GET','/feed',{t:T})).j.daily.length===30);
  empty=false; round++; await call('POST','/admin/daily-feed/run',{t:T}); await feed.wait(); ok('admin can retry',(await call('GET','/admin/daily-feed',{t:T})).j.ready);
  const pool=(await call('GET','/admin/daily-feed',{t:T})).j.accounts;
  ok('bad account name refused',(await call('PUT','/admin/daily-feed',{t:T,body:{accounts:[...pool,'bad name!']}})).s===400);
  ok('accounts saved, off works',(await call('PUT','/admin/daily-feed',{t:T,body:{enabled:false,accounts:[...pool,'@Visit.New']}})).j.accounts.includes('visit.new'));
  c=runs.length; at('2027-01-04T02:00:00Z'); await feed.tick(); ok('off = no run',!feed.wait()&&runs.length===c);
  globalThis.Date=RealDate; console.log(`\n${n} feed tests passed`);
 }catch(e){ console.error('FAIL',e); process.exitCode=1; } finally{ srv.close(); await close(); fs.rmSync(path.join(__dirname,'..',process.env.UPLOAD_DIR),{recursive:true,force:true}); } })();
