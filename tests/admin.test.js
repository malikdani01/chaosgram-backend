process.env.NODE_ENV='test'; process.env.USE_PGLITE='1'; process.env.JWT_SECRET='test-secret-test-secret-test-secret-1234';
const assert=require('assert'); const {migrate,close}=require('../src/db'); const app=require('../src/app');
let n=0; const ok=(name,cond)=>{assert(cond,name); n++; console.log('PASS',name);};
(async()=>{ await migrate(); const srv=app.listen(0); const base=`http://127.0.0.1:${srv.address().port}/api`;
 const call=async(m,p,{token,body,form}={})=>{const r=await fetch(base+p,{method:m,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:form||(body?JSON.stringify(body):undefined)}); return {s:r.status,j:await r.json().catch(()=>({}))};};
 try{
  let cfg=await call('GET','/config');
  ok('public config defaults',cfg.s===200&&cfg.j.app_name==='Chaosgram'&&cfg.j.icon_url===''&&cfg.j.splash_url===''&&
   cfg.j.symbol_url===''&&cfg.j.logo_url===''&&cfg.j.registration_open===true&&cfg.j.maintenance===false);
  const reg=async u=>(await call('POST','/auth/register',{body:{username:u,email:u+'@example.com',password:'password123'}}));
  let a=await reg('owner.one'), b=await reg('ali.frames'), c=await reg('real.user');
  ok('auth user is_admin false',a.j.user.is_admin===false);
  const A=a.j.access_token,B=b.j.access_token,C=c.j.access_token;
  ok('status: no admin yet',JSON.stringify((await call('GET','/admin/status',{token:A})).j)==='{"has_admin":false,"is_admin":false}');
  ok('admin routes 403 before claim',(await call('GET','/admin/dashboard',{token:A})).s===403);
  ok('claim first admin',(await call('POST','/admin/claim',{token:A})).j.ok===true);
  ok('second claim 403',(await call('POST','/admin/claim',{token:C})).s===403);
  ok('status admin',(await call('GET','/admin/status',{token:A})).j.is_admin===true);
  ok('status non-admin',JSON.stringify((await call('GET','/admin/status',{token:C})).j)==='{"has_admin":true,"is_admin":false}');
  ok('/auth/me is_admin',(await call('GET','/auth/me',{token:A})).j.user.is_admin===true);
  ok('login is_admin',(await call('POST','/auth/login',{body:{username:'owner.one',password:'password123'}})).j.user.is_admin===true);
  ok('public profile hides is_admin',!('is_admin' in (await call('GET','/users/owner.one')).j.user));
  ok('non-admin 403 everywhere',(await call('GET','/admin/users',{token:C})).s===403&&
   (await call('PUT','/admin/config',{token:C,body:{app_name:'X'}})).s===403&&
   (await call('POST','/admin/announce',{token:C,body:{text:'hi'}})).s===403);

  // content: B posts a photo + reel + story, C views/likes the photo
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
  const mk=(caption,kind,field='media')=>{const f=new FormData();f.append(field,new Blob([png],{type:'image/png'}),'x.png');f.append('caption',caption);if(kind)f.append('kind',kind);return f;};
  let p=await call('POST','/posts',{token:B,form:mk('Demo photo')}); const pid=p.j.post.id;
  let reel=await call('POST','/reels',{token:B,form:mk('Demo reel')});
  let story=await call('POST','/stories',{token:B,form:mk('')});
  await call('POST',`/posts/${pid}/view`,{token:C,body:{source:'home'}});
  await call('POST',`/posts/${pid}/like`,{token:C});
  await call('POST','/users/ali.frames/follow',{token:C});

  let d=await call('GET','/admin/dashboard',{token:A});
  ok('dashboard counts',d.j.users===3&&d.j.posts===1&&d.j.reels===1&&d.j.stories===1&&d.j.views>=1&&
   d.j.new_today===3&&d.j.new_7d===3&&typeof d.j.messages==='number'&&typeof d.j.comments==='number');
  ok('dashboard 14-day series',d.j.series.days.length===14&&/^\d{4}-\d{2}-\d{2}$/.test(d.j.series.days[13].date)&&
   d.j.series.days[13].users===3&&d.j.series.days[13].views>=1&&d.j.series.days[0].users===0);
  let users=await call('GET','/admin/users?q=ali',{token:A});
  ok('users search+shape',users.j.users.length===1&&users.j.users[0].username==='ali.frames'&&
   users.j.users[0].email==='ali.frames@example.com'&&users.j.users[0].posts_count===2&&
   users.j.users[0].followers_count===1&&users.j.users[0].is_admin===false);
  const bid=users.j.users[0].id, aid=(await call('GET','/auth/me',{token:A})).j.user.id,
        cid=c.j.user.id;
  ok('verify user',(await call('PATCH',`/admin/users/${bid}`,{token:A,body:{is_verified:true}})).j.user.is_verified===true);
  ok('cannot disable self',(await call('PATCH',`/admin/users/${aid}`,{token:A,body:{is_disabled:true}})).s===403);
  ok('cannot demote self',(await call('PATCH',`/admin/users/${aid}`,{token:A,body:{is_admin:false}})).s===403);
  ok('cannot delete self',(await call('DELETE',`/admin/users/${aid}`,{token:A})).s===403);
  ok('bad patch 400',(await call('PATCH',`/admin/users/${bid}`,{token:A,body:{is_admin:'yes'}})).s===400);

  let items=await call('GET','/admin/content?type=posts',{token:A});
  ok('content posts',items.j.items.length===1&&items.j.items[0].username==='ali.frames'&&
   items.j.items[0].likes_count===1&&items.j.items[0].is_hidden===false&&items.j.items[0].caption==='Demo photo');
  ok('content reels',(await call('GET','/admin/content?type=reels',{token:A})).j.items.length===1);
  ok('content stories',(await call('GET','/admin/content?type=stories',{token:A})).j.items[0].id===story.j.story.id);
  ok('hide post',(await call('PATCH',`/admin/content/${pid}`,{token:A,body:{is_hidden:true}})).j.is_hidden===true);
  ok('hidden: explore/search/profile/direct',!(await call('GET','/explore')).j.items.some(x=>x.id===pid)&&
   !(await call('GET','/search?q=demo')).j.posts.some(x=>x.id===pid)&&
   !(await call('GET','/users/ali.frames/posts')).j.posts.some(x=>x.id===pid)&&
   (await call('GET',`/posts/${pid}`,{token:C})).s===404);
  ok('hidden: owner direct GET ok',(await call('GET',`/posts/${pid}`,{token:B})).s===200);
  ok('hidden: admin still lists it',(await call('GET','/admin/content?type=posts',{token:A})).j.items[0].is_hidden===true);
  await call('PATCH',`/admin/content/${pid}`,{token:A,body:{is_hidden:false}});
  ok('unhide restores',(await call('GET','/explore')).j.items.some(x=>x.id===pid));
  ok('delete story',(await call('DELETE',`/admin/content/${story.j.story.id}?type=stories`,{token:A})).j.ok===true);
  ok('delete reel via posts',(await call('DELETE',`/admin/content/${reel.j.post.id}?type=posts`,{token:A})).j.ok===true);

  let up=await call('POST','/admin/upload',{token:A,form:mk('','', 'file')});
  ok('branding upload',up.s===200&&up.j.url.startsWith('/uploads/'));
  let put=await call('PUT','/admin/config',{token:A,body:{app_name:'Chaosgram X',icon_url:up.j.url,maintenance:true}});
  ok('put config round-trip',put.j.app_name==='Chaosgram X'&&put.j.icon_url===up.j.url&&put.j.maintenance===true&&put.j.registration_open===true);
  ok('public config sees it',(await call('GET','/config')).j.maintenance===true);
  await call('PUT','/admin/config',{token:A,body:{maintenance:false,registration_open:false}});
  ok('registration closed 403',(await reg('late.user')).s===403);
  await call('PUT','/admin/config',{token:A,body:{registration_open:true}});
  ok('registration reopened',(await reg('late.user')).s===201);

  let ann=await call('POST','/admin/announce',{token:A,body:{text:'New update is live!'}});
  ok('announce to all 4',ann.j.ok===true&&ann.j.count===4);
  let notif=(await call('GET','/notifications',{token:C})).j.notifications;
  ok('announcement notification with text',notif.some(x=>x.type==='announcement'&&x.text==='New update is live!'&&x.actor_username==='owner.one'));
  ok('empty announce 400',(await call('POST','/admin/announce',{token:A,body:{text:'  '}})).s===400);

  // full-control config: defaults, whitelist PUT, types, enforcement
  let fc=(await call('GET','/config')).j;
  ok('feature/text/number defaults',fc.feature_stories===true&&fc.feature_reels===true&&fc.feature_messages===true&&
   fc.feature_insights===true&&fc.feature_dashboard===true&&fc.feature_boost===true&&fc.feature_highlights===true&&
   fc.search_placeholder==='Search with AI'&&fc.inbox_search_placeholder==='Search or ask AI'&&
   fc.accent_color==='#0095f6'&&fc.caption_limit===2200&&fc.upload_max_mb===50&&fc.story_hours===24&&
   fc.feed_mode==='followed'&&fc.announcement_banner===''&&fc.maintenance_message===''&&fc.support_email===''&&
   fc.terms_text===''&&fc.privacy_text===''&&fc.default_avatar_url==='');
  let fp=await call('PUT','/admin/config',{token:A,body:{feature_boost:false,accent_color:'#ff0000',
   caption_limit:10,upload_max_mb:25,story_hours:48,announcement_banner:'Hello all',support_email:'help@example.com',
   terms_text:'Be nice. '.repeat(50),search_placeholder:'Find things',evil_key:'x'}});
  ok('put full config, types parsed, unknown dropped',fp.j.feature_boost===false&&fp.j.accent_color==='#ff0000'&&
   fp.j.caption_limit===10&&fp.j.upload_max_mb===25&&fp.j.story_hours===48&&fp.j.announcement_banner==='Hello all'&&
   fp.j.terms_text.length>400&&fp.j.search_placeholder==='Find things'&&!('evil_key' in fp.j));
  ok('bad feed_mode/number/colour 400',
   (await call('PUT','/admin/config',{token:A,body:{feed_mode:'friends'}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{story_hours:0}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{accent_color:'red'}})).s===400);
  let own=await call('POST','/posts',{token:A,form:mk('This caption is far too long')});
  ok('caption_limit enforced on create',own.j.post.caption.length===10);
  ok('feed followed: own only, not unfollowed demo',
   !(await call('GET','/feed',{token:A})).j.posts.some(x=>x.id===pid));
  await call('PUT','/admin/config',{token:A,body:{feed_mode:'everyone'}});
  let ef=await call('GET','/feed',{token:A});
  ok('feed everyone: all users, no fallback flag',ef.j.posts.some(x=>x.id===pid)&&ef.j.fallback===false);
  let st48=await call('POST','/stories',{token:A,form:mk('')});
  const hrs=(new Date(st48.j.story.expires_at)-new Date(st48.j.story.created_at))/3600000;
  ok('story_hours enforced (48h)',hrs>47.9&&hrs<48.1);
  await call('PUT','/admin/config',{token:A,body:{feed_mode:'followed',caption_limit:2200,story_hours:24,feature_boost:true}});

  // disable: login + refresh blocked, re-enable restores
  const cRefresh=c.j.refresh_token;
  await call('PATCH',`/admin/users/${cid}`,{token:A,body:{is_disabled:true}});
  let dis=await call('POST','/auth/login',{body:{username:'real.user',password:'password123'}});
  ok('disabled login 403',dis.s===403&&/disabled/i.test(dis.j.error));
  ok('disabled refresh blocked',(await call('POST','/auth/refresh',{body:{refresh_token:cRefresh}})).s>=401);
  await call('PATCH',`/admin/users/${cid}`,{token:A,body:{is_disabled:false}});
  ok('re-enabled login',(await call('POST','/auth/login',{body:{username:'real.user',password:'password123'}})).s===200);

  // cleanup: confirm required, exact names only, real users + content survive
  ok('cleanup needs DELETE',(await call('POST','/admin/cleanup-demo',{token:A,body:{confirm:'yes'}})).s===400);
  let clean=await call('POST','/admin/cleanup-demo',{token:A,body:{confirm:'DELETE'}});
  ok('cleanup deletes demo only',JSON.stringify(clean.j.deleted)==='["ali.frames"]');
  ok('demo user+post gone',(await call('GET','/users/ali.frames')).s===404&&(await call('GET',`/posts/${pid}`)).s===404);
  ok('real users survive',(await call('GET','/admin/dashboard',{token:A})).j.users===3);
  ok('cleanup again = empty',(await call('POST','/admin/cleanup-demo',{token:A,body:{confirm:'DELETE'}})).j.deleted.length===0);
  // delete a normal user outright
  const lid=(await call('GET','/admin/users?q=late',{token:A})).j.users[0].id;
  ok('delete user',(await call('DELETE',`/admin/users/${lid}`,{token:A})).j.ok===true&&
   (await call('GET','/users/late.user')).s===404);
  console.log(`\n${n}/${n} admin tests PASS`);
 } finally { srv.close(); await close(); }
})().catch(e=>{console.error('TEST FAILURE',e);process.exit(1);});
