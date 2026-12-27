// Instagram clone: keys stay secret, clone replaces the previous clone, own posts survive.
process.env.NODE_ENV='test'; process.env.USE_PGLITE='1'; process.env.ALLOW_REGISTER='1'; process.env.JWT_SECRET='test-secret-test-secret-test-secret-1234';
const assert=require('assert'); const {migrate,close}=require('../src/db'); const app=require('../src/app'); const ig=require('../src/instagram');
let n=0; const ok=(name,cond)=>{assert(cond,name); n++; console.log('PASS',name);};
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
// Fake Apify + CDN: everything else goes to the real fetch (our own test server).
const realFetch=globalThis.fetch; let profiles={}; let apifyAuth=[];
const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{'Content-Type':'application/json'}});
globalThis.fetch=async(url,opt={})=>{ const u=String(url);
 if(u.startsWith('https://cdn.test/')) return new Response(png,{status:200});
 if(u.startsWith('https://api.apify.com/v2/')){ apifyAuth.push((opt.headers||{}).Authorization);
  if(u.includes('/runs')&&opt.method==='POST'){ const a=u.split('/acts/')[1].split('/')[0], b=JSON.parse(opt.body);
   const h=(b.username&&b.username[0])||b.directUrls[0].split('/')[3]; return J({data:{id:a+'|'+b.resultsType+'|'+h,status:'SUCCEEDED',defaultDatasetId:a+'|'+(b.resultsType||'reels')+'|'+h}},201); }
  if(u.includes('/datasets/')){ const [a,t,h]=decodeURIComponent(u.split('/datasets/')[1].split('/')[0]).split('|'); const P=profiles[h];
   if(!P) return J([]); if(t==='details') return J([P.details]); if(t==='posts') return J(P.posts); return J(P.reels||[]); } }
 return realFetch(url,opt); };
const post=(code,o={})=>({shortCode:code,type:o.video?'Video':'Image',displayUrl:'https://cdn.test/'+code+'.jpg',videoUrl:o.video?'https://cdn.test/'+code+'.mp4':undefined,
 caption:'cap '+code,likesCount:o.likes||5,commentsCount:2,videoPlayCount:o.views,timestamp:o.at||'2026-12-01T10:00:00Z'});
profiles.first_acc={details:{username:'first_acc',fullName:'First Account',biography:'Bio one',followersCount:1200,followsCount:30,postsCount:3,profilePicUrlHD:'https://cdn.test/av1.jpg',latestPosts:[post('A1')]},
 posts:[post('A1'),post('A2',{video:true,views:999,likes:77})],reels:[post('A2',{video:true,views:1500,likes:80})]};
profiles.second_acc={details:{username:'second_acc',fullName:'Second',biography:'Bio two',followersCount:50,followsCount:5,postsCount:1,profilePicUrl:'https://cdn.test/av2.jpg',latestPosts:[]},posts:[post('B1')]};
(async()=>{ await migrate(); const srv=app.listen(0); const base=`http://127.0.0.1:${srv.address().port}/api`;
 const call=async(m,p,{token,body,form}={})=>{const r=await realFetch(base+p,{method:m,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:form||(body?JSON.stringify(body):undefined)}); return {s:r.status,j:await r.json().catch(()=>({}))};};
 const wait=async(T)=>{ for(let i=0;i<100;i++){ const s=(await call('GET','/me/instagram/clone',{token:T})).j.clone; if(s&&['done','error'].includes(s.status)) return s; await new Promise(r=>setTimeout(r,50)); } return null; };
 try{
  const P=ig._internals.parseHandle;
  ok('parse @name',P('@First_Acc','')==='first_acc'); ok('parse url',P('','https://www.instagram.com/first_acc/?hl=en')==='first_acc');
  assert.throws(()=>P('aaa','https://instagram.com/bbb/')); n++; console.log('PASS mismatch rejected');
  const A=(await call('POST','/auth/register',{body:{username:'owner1',email:'o@example.com',password:'password123'}})).j.access_token;
  const B=(await call('POST','/auth/register',{body:{username:'other1',email:'p@example.com',password:'password123'}})).j.access_token;
  ok('clone needs login',(await call('POST','/me/instagram/clone',{body:{username:'first_acc'}})).s===401);
  ok('clone needs apify key',(await call('POST','/me/instagram/clone',{token:A,body:{username:'first_acc'}})).s===400);
  ok('bad key rejected',(await call('PUT','/me/api-keys/apify',{token:A,body:{key:'short'}})).s===400);
  ok('save apify key',(await call('PUT','/me/api-keys/apify',{token:A,body:{key:'apify_api_SECRETVALUE1234'}})).j.last4==='1234');
  ok('save gemini key',(await call('PUT','/me/api-keys/gemini',{token:A,body:{key:'AIzaSyGEMINIVALUE9876'}})).s===200);
  const keys=(await call('GET','/me/api-keys',{token:A})).j;
  ok('keys never returned',keys.keys.apify.added&&keys.keys.gemini.added&&!JSON.stringify(keys).includes('SECRETVALUE'));
  ok('other user has no keys',!(await call('GET','/me/api-keys',{token:B})).j.keys.apify.added);
  const own=new FormData(); own.append('media',new Blob([png],{type:'image/png'}),'x.png'); own.append('caption','my own upload');
  const ownId=(await call('POST','/posts',{token:A,form:own})).j.post.id;
  ok('clone starts 202',(await call('POST','/me/instagram/clone',{token:A,body:{username:'first_acc',url:'https://www.instagram.com/first_acc/'}})).s===202);
  let st=await wait(A); ok('clone done',st&&st.status==='done'&&st.imported_count===2);
  ok('apify called with user key',apifyAuth.every(h=>h==='Bearer apify_api_SECRETVALUE1234'));
  let me=(await call('GET','/auth/me',{token:A})).j.user;
  ok('profile replaced',me.display_name==='First Account'&&me.bio==='Bio one'&&me.followers_count===1200&&me.following_count===30&&me.posts_count===3&&me.profile_display_username==='first_acc'&&me.ig_clone_active);
  ok('login username unchanged',me.username==='owner1');
  let grid=(await call('GET','/users/owner1/posts',{token:A})).j.posts;
  ok('grid = cloned posts only',grid.length===2&&grid.every(p=>p.source==='ig_clone'));
  const reel=grid.find(p=>p.kind==='reel');
  ok('reel playable video + richest counts',reel&&reel.media_type==='video'&&reel.views_count===1500&&reel.likes_count===80&&reel.thumbnail_url);
  ok('reels tab',(await call('GET','/users/owner1/reels',{token:A})).j.reels.length===1);
  ok('imported reel insights open',(await call('GET',`/posts/${reel.id}/insights`,{token:A})).s===200);
  ok('own upload kept',(await call('GET',`/posts/${ownId}`,{token:A})).s===200);
  ok('persists (re-read)',(await call('GET','/me/instagram/clone',{token:A})).j.clone.profile.username==='first_acc');
  // Dashboard Content = the fetched posts; a corrected number survives a refresh
  const dash=async(T,d=30)=>(await call('GET','/me/dashboard?days='+d,{token:T})).j.dashboard;
  let dc=(await dash(A)).content;
  ok('content lists fetched posts with public counts',dc.length===2&&dc.find(p=>p.kind==='reel').likes===80&&dc.find(p=>p.kind==='reel').views===1500&&dc.find(p=>p.kind==='reel').thumbnail_url);
  await call('PUT',`/posts/${reel.id}/insights/custom`,{token:A,body:{data:{views:4321}}});
  await call('POST','/me/instagram/clone',{token:A,body:{refresh:true}}); st=await wait(A);
  dc=(await dash(A)).content; ok('refresh keeps corrected video numbers',st.status==='done'&&dc.length===2&&dc.find(p=>p.id===reel.id).views===4321);
  ok('clone second',(await call('POST','/me/instagram/clone',{token:A,body:{url:'instagram.com/second_acc'}})).s===202);
  st=await wait(A); ok('second done',st.status==='done'&&st.imported_count===1);
  grid=(await call('GET','/users/owner1/posts',{token:A})).j.posts;
  ok('old clone gone, new in',grid.length===1&&grid[0].caption==='cap B1');
  me=(await call('GET','/auth/me',{token:A})).j.user; ok('profile now second',me.display_name==='Second'&&me.profile_display_username==='second_acc'&&me.followers_count===50);
  ok('refresh re-clones same account',(await call('POST','/me/instagram/clone',{token:A,body:{refresh:true}})).s===202); st=await wait(A); ok('refresh done',st.status==='done');
  ok('missing account -> error state',(await call('POST','/me/instagram/clone',{token:A,body:{username:'nobody_here'}})).s===202);
  st=await wait(A); ok('error reported, data kept',st.status==='error'&&(await call('GET','/users/owner1/posts',{token:A})).j.posts.length===1);
  ok('B sees no clone',(await call('GET','/me/instagram/clone',{token:B})).j.clone===null);
  ok('edit shown username',(await call('PATCH','/users/me/profile',{token:A,body:{profile_display_username:'@Fixed.Name'}})).j.user.profile_display_username==='fixed.name');
  ok('bad shown username',(await call('PATCH','/users/me/profile',{token:A,body:{profile_display_username:'bad name!'}})).s===400);
  console.log(`\n${n} clone tests passed`);
 }catch(e){ console.error('FAIL',e.message); process.exitCode=1; } finally{ srv.close(); await close(); } })();
