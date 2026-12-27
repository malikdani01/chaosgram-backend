process.env.NODE_ENV='test'; process.env.USE_PGLITE='1'; process.env.ALLOW_REGISTER='1'; process.env.JWT_SECRET='test-secret-test-secret-test-secret-1234';
const assert=require('assert'); const {migrate,close}=require('../src/db'); const app=require('../src/app');
let n=0; const ok=(name,cond)=>{assert(cond,name); n++; console.log('PASS',name);};
(async()=>{ await migrate(); const srv=app.listen(0); const base=`http://127.0.0.1:${srv.address().port}/api`;
 const call=async(m,p,{token,body,form}={})=>{const r=await fetch(base+p,{method:m,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:form||(body?JSON.stringify(body):undefined)}); return {s:r.status,j:await r.json().catch(()=>({}))};};
 try{
  ok('health',(await call('GET','/health')).j.ok);
  let a=await call('POST','/auth/register',{body:{username:'ammar_test',email:'a@example.com',password:'password123',display_name:'Ammar T'}});
  ok('register A 201+token',a.s===201&&a.j.access_token); const A=a.j.access_token, refresh=a.j.refresh_token;
  let b=await call('POST','/auth/register',{body:{username:'ali.frames',email:'b@example.com',password:'password123'}});
  ok('register B',b.s===201); const B=b.j.access_token;
  ok('duplicate rejected',(await call('POST','/auth/register',{body:{username:'ammar_test',email:'x@example.com',password:'password123'}})).s===409);
  ok('wrong login 401',(await call('POST','/auth/login',{body:{username:'ammar_test',password:'wrongwrong'}})).s===401);
  ok('login',(await call('POST','/auth/login',{body:{username:'ammar_test',password:'password123'}})).s===200);
  ok('me',(await call('GET','/auth/me',{token:A})).j.user.username==='ammar_test');
  ok('no auth 401',(await call('GET','/feed')).s===401);
  ok('refresh rotates',(await call('POST','/auth/refresh',{body:{refresh_token:refresh}})).s===200);
  ok('old refresh rejected',(await call('POST','/auth/refresh',{body:{refresh_token:refresh}})).s===401);
  ok('follow',(await call('POST','/users/ali.frames/follow',{token:A})).j.is_following);
  // 1x1 PNG upload
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=','base64');
  const mk=(caption,kind)=>{const f=new FormData();f.append('media',new Blob([png],{type:'image/png'}),'x.png');f.append('caption',caption);if(kind)f.append('kind',kind);return f;};
  let p=await call('POST','/posts',{token:B,form:mk('Golden hour test')});
  ok('create post with upload',p.s===201&&p.j.post.media_url.startsWith('/uploads/')); const pid=p.j.post.id;
  let reel=await call('POST','/reels',{token:B,form:mk('A reel')}); ok('create reel',reel.s===201&&reel.j.post.kind==='reel');
  ok('feed has followed post',(await call('GET','/feed',{token:A})).j.posts.some(x=>x.id===pid));
  ok('reels feed',(await call('GET','/reels',{token:A})).j.reels.length===1);
  ok('explore',(await call('GET','/explore')).j.items.length===2);
  ok('search users+posts',(await call('GET','/search?q=golden')).j.posts.length===1);
  let like=await call('POST',`/posts/${pid}/like`,{token:A}); ok('like count 1',like.j.likes_count===1&&like.j.liked_by_me);
  ok('liked_by_me in feed',(await call('GET','/feed',{token:A})).j.posts[0].liked_by_me===true);
  ok('save',(await call('POST',`/posts/${pid}/save`,{token:A})).j.saved_by_me);
  ok('saved list',(await call('GET','/me/saved',{token:A})).j.posts.length===1);
  ok('saves_count 1',(await call('GET',`/posts/${pid}`,{token:A})).j.post.saves_count===1);
  let c=await call('POST',`/posts/${pid}/comments`,{token:A,body:{body:'Clean 🔥'}}); ok('comment',c.s===201);
  ok('comments list',(await call('GET',`/posts/${pid}/comments`)).j.comments.length===1);
  ok('profile counts',(await call('GET','/users/ali.frames',{token:A})).j.user.followers_count===1);
  ok('followers list',(await call('GET','/users/ali.frames/followers')).j.users.length===1);
  let st=await call('POST','/stories',{token:B,form:mk('')}); ok('story create',st.s===201);
  ok('stories feed',(await call('GET','/stories',{token:A})).j.stories.length===1);
  let conv=await call('POST','/conversations',{token:A,body:{username:'ali.frames'}}); ok('conversation',conv.s===201);
  const cid=conv.j.conversation.id;
  ok('same conversation reused',(await call('POST','/conversations',{token:B,body:{username:'ammar_test'}})).j.conversation.id===cid);
  ok('send message',(await call('POST',`/conversations/${cid}/messages`,{token:A,body:{body:'Salam!'}})).s===201);
  ok('unread for B',(await call('GET','/conversations',{token:B})).j.conversations[0].unread_count===1);
  ok('messages list+read',(await call('GET',`/conversations/${cid}/messages`,{token:B})).j.messages.length===1);
  let notif=await call('GET','/notifications',{token:B}); ok('notifications like/comment/follow',notif.j.notifications.length===3);
  ok('mark notifications read',(await call('POST','/notifications/read',{token:B})).s===200);
  ok('edit profile',(await call('PATCH','/users/me/profile',{token:A,body:{bio:'Daily chaos'}})).j.user.bio==='Daily chaos');
  // Reposts + share counts
  const rid=reel.j.post.id;
  ok('new post repost/share fields 0/false',p.j.post.reposts_count===0&&p.j.post.shares_count===0&&p.j.post.reposted_by_me===false);
  ok('anon reposted_by_me false',(await call('GET',`/posts/${pid}`)).j.post.reposted_by_me===false);
  ok('repost needs auth 401',(await call('POST',`/posts/${pid}/repost`)).s===401);
  ok('share needs auth 401',(await call('POST',`/posts/${pid}/share`)).s===401);
  ok('repost unknown post 404',(await call('POST','/posts/nope/repost',{token:A})).s===404);
  ok('share unknown post 404',(await call('POST','/posts/nope/share',{token:A})).s===404);
  let rp=await call('POST',`/posts/${pid}/repost`,{token:A});
  ok('repost count 1',rp.j.ok===true&&rp.j.reposted_by_me===true&&rp.j.reposts_count===1);
  ok('repost idempotent',(await call('POST',`/posts/${pid}/repost`,{token:A})).j.reposts_count===1);
  ok('reposted_by_me for reposter',(await call('GET',`/posts/${pid}`,{token:A})).j.post.reposted_by_me===true);
  ok('reposted_by_me false for owner',(await call('GET',`/posts/${pid}`,{token:B})).j.post.reposted_by_me===false);
  ok('reposted_by_me false anon after repost',(await call('GET',`/posts/${pid}`)).j.post.reposted_by_me===false);
  let feedRp=(await call('GET','/feed',{token:A})).j.posts.find(x=>x.id===pid);
  ok('reposts_count+flag in feed',feedRp.reposts_count===1&&feedRp.reposted_by_me===true);
  ok('share increments to 1',(await call('POST',`/posts/${pid}/share`,{token:A})).j.shares_count===1);
  ok('share again counts again',(await call('POST',`/posts/${pid}/share`,{token:A})).j.shares_count===2);
  ok('shares_count on post object',(await call('GET',`/posts/${pid}`)).j.post.shares_count===2);
  await new Promise(res=>setTimeout(res,15)); // distinct repost timestamps for ordering
  ok('repost a reel',(await call('POST',`/posts/${rid}/repost`,{token:A})).j.reposts_count===1);
  let myRp=await call('GET','/users/ammar_test/reposts',{token:A});
  ok('user reposts newest first',myRp.j.posts.length===2&&myRp.j.posts[0].id===rid&&myRp.j.posts[1].id===pid);
  ok('user reposts shape+flags',myRp.j.posts.every(x=>x.reposted_by_me===true&&x.username==='ali.frames'&&typeof x.shares_count==='number'));
  let anonRp=await call('GET','/users/ammar_test/reposts');
  ok('user reposts anon flags false',anonRp.j.posts.length===2&&anonRp.j.posts.every(x=>x.reposted_by_me===false)&&anonRp.j.reposts.length===2);
  ok('reposts of unknown user 404',(await call('GET','/users/nobody_here/reposts')).s===404);
  ok('repost notifications (no duplicate)',(await call('GET','/notifications',{token:B})).j.notifications.filter(x=>x.type==='repost').length===2);
  ok('own post repost allowed',(await call('POST',`/posts/${pid}/repost`,{token:B})).j.reposts_count===2);
  ok('no self notification',(await call('GET','/notifications',{token:B})).j.notifications.filter(x=>x.type==='repost').length===2);
  let un=await call('DELETE',`/posts/${pid}/repost`,{token:A});
  ok('unrepost',un.j.ok===true&&un.j.reposted_by_me===false&&un.j.reposts_count===1);
  ok('unrepost idempotent',(await call('DELETE',`/posts/${pid}/repost`,{token:A})).j.reposts_count===1);
  ok('reposts list after unrepost',(await call('GET','/users/ammar_test/reposts',{token:A})).j.posts.map(x=>x.id).join()===rid);
  let exRp=(await call('GET','/explore')).j.items.find(x=>x.id===pid);
  ok('counts in explore',exRp.shares_count===2&&exRp.reposts_count===1&&exRp.reposted_by_me===false);
  ok('cannot delete others post',(await call('DELETE',`/posts/${pid}`,{token:A})).s===404);
  ok('unlike',(await call('DELETE',`/posts/${pid}/like`,{token:A})).j.likes_count===0);
  ok('delete own comment',(await call('DELETE',`/comments/${c.j.comment.id}`,{token:A})).s===200);
  ok('delete own post',(await call('DELETE',`/posts/${pid}`,{token:B})).s===200);

  // Media dimensions (migration 003). Real encoded files of known size, made
  // once with Pillow and inlined: PNG 40x50, JPEG 64x36, the same JPEG with
  // EXIF orientation 6 (landscape pixels a browser shows upright, 36x64),
  // GIF 120x90, WebP lossy 200x150 / lossless 201x151 / alpha(VP8X) 202x152.
  const {imageDimensions,saveMedia}=require('../src/storage');
  const b64=s=>Buffer.from(s,'base64');
  const png40=b64('iVBORw0KGgoAAAANSUhEUgAAACgAAAAyCAIAAACh0Q7HAAAANklEQVR42u3NQREAMAgAIF0Qk9j/jLUY+oAC5FTHhhdLxGKxWCwWi8VisVgsFovFYrFYLL4Qf3rjAYZPKPS3AAAAAElFTkSuQmCC');
  const jpg64=b64('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAkAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDy6iiiv1Y8EKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/9k=');
  const jpgExif=b64('/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAkAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDy6iiiv1Y8EKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/9k=');
  const sz=(d,w,h)=>d&&d.width===w&&d.height===h;
  ok('header parse png/jpeg/exif-rotated',sz(imageDimensions(png40),40,50)&&sz(imageDimensions(jpg64),64,36)&&sz(imageDimensions(jpgExif),36,64));
  ok('header parse gif',sz(imageDimensions(b64('R0lGODdheABaAIAAAAAAAAAAACwAAAAAeABaAEAIqAABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTp1CjSp1KtarVq1izat3KtavXr2DDih1LtqzZs2jTql3Ltq3bt3Djyp1Lt67du3jz6t3Lt6/fv4ADCx5MuLDhw4gTK17MuLHjx5AjSy4aEAA7')),120,90));
  ok('header parse webp lossy/lossless/alpha',
    sz(imageDimensions(b64('UklGRogAAABXRUJQVlA4IHwAAABQCgCdASrIAJYAPm02mUmkIyKhIEgAgA2JaW7hdqlwAACg0ettouEthDVUmu20XCDIIaqk122i4QZBDVUmu20XCDIIaqk122i4QZBDVUmu20XCDIIaqk122iEAAP7+nz/+u8WlGv//sZv/no//PR/qRehuTb1HAAAAAAAA')),200,150)&&
    sz(imageDimensions(b64('UklGRiQAAABXRUJQVlA4TBcAAAAvyIAlAAdQ2ipUq/8BAEX6/58i+p9SDQA=')),201,151)&&
    sz(imageDimensions(b64('UklGRqwAAABXRUJQVlA4WAoAAAAQAAAAyQAAlwAAQUxQSAoAAAABB1DAiAhERP8DVlA4IHwAAABQCgCdASrKAJgAPm02mUmkIyKhIEgAgA2JaW7hdqlwAACg0ettouEthDVUmu20XCDIIaqk122i4QZBDVUmu20XCDIIaqk122i4QZBDVUmu20XCDIIaqk122iEAAP7+nz/+u8WlGv//sZv/no//PR/qRehuTb1HAAAAAAAA')),202,152));
  ok('header parse unknown/truncated null',imageDimensions(Buffer.from('not media at all'))===null&&
    imageDimensions(png40.subarray(0,16))===null&&imageDimensions(Buffer.alloc(0))===null);
  const up=(buf,type,name,fields={})=>{const f=new FormData();f.append('media',new Blob([buf],{type}),name);
    for(const [k,v] of Object.entries(fields))f.append(k,String(v));return f;};
  const mp4=Buffer.from('fake mp4 bytes - the local driver cannot measure video');
  // Client claims 999x111; the server measured the file itself, so it wins.
  let dim=await call('POST','/posts',{token:B,form:up(png40,'image/png','p.png',{caption:'Dims png',media_width:999,media_height:111})});
  ok('png dims server-measured in create',dim.s===201&&dim.j.post.media_width===40&&dim.j.post.media_height===50);
  const dimId=dim.j.post.id;
  let dimFeed=(await call('GET','/feed',{token:A})).j.posts.find(x=>x.id===dimId);
  ok('dims in feed',dimFeed.media_width===40&&dimFeed.media_height===50);
  ok('dims in explore+profile+single',
    (await call('GET','/explore')).j.items.find(x=>x.id===dimId).media_height===50&&
    (await call('GET','/users/ali.frames/posts')).j.posts.find(x=>x.id===dimId).media_width===40&&
    (await call('GET',`/posts/${dimId}`)).j.post.media_width===40);
  let dimJpg=await call('POST','/posts',{token:B,form:up(jpg64,'image/jpeg','p.jpg',{caption:'Dims jpg'})});
  ok('jpeg dims',dimJpg.j.post.media_width===64&&dimJpg.j.post.media_height===36);
  let dimExif=await call('POST','/posts',{token:B,form:up(jpgExif,'image/jpeg','phone.jpg',{caption:'Upright phone photo'})});
  ok('exif-rotated jpeg display dims',dimExif.j.post.media_width===36&&dimExif.j.post.media_height===64);
  // Video on the local driver: only the client knows the size.
  let vid=await call('POST','/reels',{token:B,form:up(mp4,'video/mp4','clip.mp4',{caption:'Dims reel',media_width:1080,media_height:1920})});
  ok('video client dims accepted',vid.s===201&&vid.j.post.media_type==='video'&&vid.j.post.media_width===1080&&vid.j.post.media_height===1920);
  ok('video dims in reels feed',(await call('GET','/reels',{token:A})).j.reels.find(x=>x.id===vid.j.post.id).media_height===1920);
  let vidMax=await call('POST','/reels',{token:B,form:up(mp4,'video/mp4','c.mp4',{media_width:20000,media_height:1})});
  ok('client dims boundary 1..20000',vidMax.j.post.media_width===20000&&vidMax.j.post.media_height===1);
  for(const [name,fields] of [['absurd',{media_width:20001,media_height:100}],['zero',{media_width:0,media_height:100}],
      ['negative/fractional',{media_width:-5,media_height:'12.5'}],['half a pair',{media_width:720}],['none',{}]]){
    let bad=await call('POST','/reels',{token:B,form:up(mp4,'video/mp4','c.mp4',fields)});
    ok(`client dims ${name} -> nulls, upload still ok`,bad.s===201&&bad.j.post.media_width===null&&bad.j.post.media_height===null); }
  let stDim=await call('POST','/stories',{token:B,form:up(png40,'image/png','s.png')});
  ok('story dims in create',stDim.s===201&&stDim.j.story.media_width===40&&stDim.j.story.media_height===50);
  let stVid=await call('POST','/stories',{token:B,form:up(mp4,'video/mp4','s.mp4',{media_width:720,media_height:1280})});
  ok('story video client dims',stVid.j.story.media_width===720&&stVid.j.story.media_height===1280);
  let storyList=(await call('GET','/stories',{token:A})).j.stories;
  ok('dims in stories feed',storyList.find(x=>x.id===stDim.j.story.id).media_height===50&&
    storyList.find(x=>x.id===stVid.j.story.id).media_width===720);
  // A row from before migration 003: keys present, nulls, nothing breaks.
  await require('../src/db').query('UPDATE posts SET media_width=NULL,media_height=NULL WHERE id=$1',[dimId]);
  let legacy=(await call('GET',`/posts/${dimId}`)).j.post;
  ok('legacy row dims null','media_width' in legacy&&legacy.media_width===null&&legacy.media_height===null);
  // Cloudinary driver, with fetch stubbed: its width/height are what we store
  // (videos included), EXIF rotation aside. No network, dummy env.
  const realFetch=global.fetch; let cloudReply={};
  Object.assign(process.env,{STORAGE_DRIVER:'cloudinary',CLOUDINARY_CLOUD_NAME:'test-cloud',
    CLOUDINARY_API_KEY:'test-key',CLOUDINARY_API_SECRET:'test-secret'});
  global.fetch=async()=>({ok:true,json:async()=>({secure_url:'https://example.test/x',public_id:'x',...cloudReply})});
  try{
    cloudReply={width:1080,height:1920};
    let cv=await saveMedia({buffer:mp4,mimetype:'video/mp4',originalname:'c.mp4'},'chaosgram/reels');
    ok('cloudinary video dims returned',cv.width===1080&&cv.height===1920&&cv.url==='https://example.test/x');
    cloudReply={width:64,height:36}; // stored pixels of the EXIF-6 photo
    let ce=await saveMedia({buffer:jpgExif,mimetype:'image/jpeg',originalname:'phone.jpg'},'chaosgram/posts');
    ok('cloudinary exif photo corrected to display dims',ce.width===36&&ce.height===64);
    cloudReply={width:800,height:600}; // disagrees without being a swap: Cloudinary wins
    let cw=await saveMedia({buffer:png40,mimetype:'image/png',originalname:'p.png'},'chaosgram/posts');
    ok('cloudinary dims preferred over header parse',cw.width===800&&cw.height===600);
    cloudReply={}; // no dimensions in the response: header parse fills in
    let cf=await saveMedia({buffer:png40,mimetype:'image/png',originalname:'p.png'},'chaosgram/posts');
    ok('header parse fallback when cloudinary omits dims',cf.width===40&&cf.height===50);
    let cn=await saveMedia({buffer:mp4,mimetype:'video/mp4',originalname:'c.mp4'},'chaosgram/reels');
    ok('unmeasured upload dims null',cn.width===null&&cn.height===null);
  } finally { global.fetch=realFetch;
    for(const k of ['STORAGE_DRIVER','CLOUDINARY_CLOUD_NAME','CLOUDINARY_API_KEY','CLOUDINARY_API_SECRET']) delete process.env[k]; }
  // Verified tick (migration 004): default false, DB-only, present everywhere
  ok('register is_verified false',a.j.user.is_verified===false&&b.j.user.is_verified===false);
  let sneak=await call('POST','/auth/register',{body:{username:'sneaky.one',email:'s@example.com',password:'password123',is_verified:true}});
  ok('register cannot self-verify',sneak.s===201&&sneak.j.user.is_verified===false);
  ok('profile patch cannot self-verify',(await call('PATCH','/users/me/profile',{token:A,body:{is_verified:true}})).j.user.is_verified===false);
  ok('me/profile is_verified false',(await call('GET','/auth/me',{token:A})).j.user.is_verified===false&&
    (await call('GET','/users/ali.frames')).j.user.is_verified===false);
  await call('POST',`/posts/${dimId}/save`,{token:A});
  await call('POST',`/posts/${dimId}/comments`,{token:A,body:{body:'Plain reply'}});
  ok('post author_verified false by default',(await call('GET',`/posts/${dimId}`)).j.post.author_verified===false);
  await require('../src/db').query("UPDATE users SET is_verified=true WHERE username='ali.frames'");
  ok('verified profile+search+users-search',(await call('GET','/users/ali.frames')).j.user.is_verified===true&&
    (await call('GET','/search?q=ali')).j.users.find(x=>x.username==='ali.frames').is_verified===true&&
    (await call('GET','/users/search?q=ali')).j.users.find(x=>x.username==='ali.frames').is_verified===true);
  ok('author_verified in post/feed/reels/explore/profile posts',
    (await call('GET',`/posts/${dimId}`)).j.post.author_verified===true&&
    (await call('GET','/feed',{token:A})).j.posts.find(x=>x.id===dimId).author_verified===true&&
    (await call('GET','/reels',{token:A})).j.reels.every(x=>x.author_verified===true)&&
    (await call('GET','/explore')).j.items.find(x=>x.id===dimId).author_verified===true&&
    (await call('GET','/users/ali.frames/posts')).j.posts.find(x=>x.id===dimId).author_verified===true&&
    (await call('GET','/me/saved',{token:A})).j.posts.find(x=>x.id===dimId).author_verified===true);
  let vc=await call('POST',`/posts/${dimId}/comments`,{token:B,body:{body:'Verified reply'}});
  ok('comment create+list is_verified',vc.j.comment.is_verified===true&&
    (await call('GET',`/posts/${dimId}/comments`)).j.comments.some(x=>x.username==='ali.frames'&&x.is_verified===true)&&
    (await call('GET',`/posts/${dimId}/comments`)).j.comments.some(x=>x.username==='ammar_test'&&x.is_verified===false));
  ok('stories+conversations is_verified',(await call('GET','/stories',{token:A})).j.stories.every(x=>x.is_verified===true)&&
    (await call('GET','/conversations',{token:A})).j.conversations[0].is_verified===true&&
    (await call('GET','/conversations',{token:B})).j.conversations[0].is_verified===false);
  ok('notifications actor_verified present',(await call('GET','/notifications',{token:B})).j.notifications.every(x=>x.actor_verified===false));
  ok('followers/following is_verified',(await call('GET','/users/ammar_test/following')).j.users[0].is_verified===true);
  ok('login returns is_verified',(await call('POST','/auth/login',{body:{username:'ali.frames',password:'password123'}})).j.user.is_verified===true);
  // View counts (migration 005): posts AND reels, 1 per viewer per hour, no fakes
  const vidId=vid.j.post.id, db=require('../src/db');
  ok('new video views_count 0 = view_count',vid.j.post.views_count===0&&vid.j.post.view_count===0);
  ok('view needs auth 401',(await call('POST',`/posts/${vidId}/view`)).s===401);
  ok('view unknown post 404',(await call('POST','/posts/nope/view',{token:A})).s===404);
  let imgView=await call('POST',`/posts/${dimId}/view`,{token:A});
  ok('image view counts 1',imgView.s===200&&imgView.j.counted===true&&imgView.j.views_count===1&&imgView.j.view_count===1);
  ok('image same viewer within the hour not recounted',(await call('POST',`/posts/${dimId}/view`,{token:A})).j.counted===false);
  ok('image another viewer counts 2',(await call('POST',`/posts/${dimId}/view`,{token:B})).j.views_count===2);
  ok('reading a post does not count a view',(await call('GET',`/posts/${vidId}`)).j.post.views_count===0&&
    (await call('GET',`/posts/${vidId}`,{token:A})).j.post.views_count===0);
  let v1=await call('POST',`/posts/${vidId}/view`,{token:A});
  ok('first view counts 1',v1.s===200&&v1.j.ok===true&&v1.j.counted===true&&v1.j.views_count===1&&v1.j.view_count===1);
  let v2=await call('POST',`/posts/${vidId}/view`,{token:A});
  ok('same viewer within the hour not recounted',v2.j.counted===false&&v2.j.views_count===1);
  ok('looping/reopening still 1',(await call('POST',`/posts/${vidId}/view`,{token:A})).j.views_count===1);
  let v3=await call('POST',`/posts/${vidId}/view`,{token:sneak.j.access_token});
  ok('another viewer counts 2',v3.j.counted===true&&v3.j.views_count===2);
  let v4=await call('POST',`/posts/${vidId}/view`,{token:B}); // the owner, same debounce
  ok('owner view counts 3, then debounced',v4.j.views_count===3&&
    (await call('POST',`/posts/${vidId}/view`,{token:B})).j.counted===false);
  // 59 minutes ago: still inside the hour. 61 minutes: counts again.
  await db.query("UPDATE post_views SET viewed_at=now()-interval '59 minutes' WHERE post_id=$1 AND user_id=(SELECT id FROM users WHERE username='ammar_test')",[vidId]);
  ok('59 min later not recounted',(await call('POST',`/posts/${vidId}/view`,{token:A})).j.counted===false);
  await db.query("UPDATE post_views SET viewed_at=now()-interval '61 minutes' WHERE post_id=$1 AND user_id=(SELECT id FROM users WHERE username='ammar_test')",[vidId]);
  let v5=await call('POST',`/posts/${vidId}/view`,{token:A});
  ok('after an hour counts again (4)',v5.j.counted===true&&v5.j.views_count===4);
  ok('debounce state is one row per viewer+post',
    +(await db.query('SELECT count(*) c FROM post_views WHERE post_id=$1',[vidId])).rows[0].c===3);
  await call('POST',`/posts/${vidId}/save`,{token:A}); await call('POST',`/posts/${vidId}/repost`,{token:A});
  const viewsOf=list=>{const x=list.find(y=>y.id===vidId); return x&&x.views_count===4&&x.view_count===4;};
  ok('views_count in detail/reels/explore/search/profile/saved/reposts',
    (await call('GET',`/posts/${vidId}`)).j.post.views_count===4&&
    viewsOf((await call('GET','/reels',{token:A})).j.reels)&&
    viewsOf((await call('GET','/explore')).j.items)&&
    viewsOf((await call('GET','/search?q=dims%20reel')).j.posts)&&
    viewsOf((await call('GET','/users/ali.frames/posts')).j.posts)&&
    viewsOf((await call('GET','/users/ali.frames/reels')).j.reels)&&
    viewsOf((await call('GET','/me/saved',{token:A})).j.posts)&&
    viewsOf((await call('GET','/users/ammar_test/reposts')).j.posts));
  ok('views_count number on every feed/explore item',
    (await call('GET','/feed',{token:A})).j.posts.every(x=>typeof x.views_count==='number')&&
    (await call('GET','/explore')).j.items.every(x=>typeof x.views_count==='number'&&x.views_count===x.view_count));
  // Insights (migration 006): tracked events only, owner only, private demographics
  const Y=new Date().getFullYear();
  const mkUser=async(username,demo)=>(await call('POST','/auth/register',
    {body:{username,email:username+'@example.com',password:'password123',...demo}}));
  let cU=await mkUser('c.viewer',{birth_year:Y-20,gender:'woman',country:'Pakistan'});
  let dU=await mkUser('d.viewer',{birth_year:Y-22,gender:'woman',country:'pakistan'});
  let eU=await mkUser('e.viewer',{birth_year:Y-30,gender:'man',country:'India'});
  const C=cU.j.access_token,D=dU.j.access_token,E=eU.j.access_token;
  ok('register accepts optional demographics, returned to self',
    cU.s===201&&cU.j.user.birth_year===Y-20&&cU.j.user.gender==='woman'&&cU.j.user.country==='Pakistan');
  ok('demographics default null',(await call('GET','/auth/me',{token:A})).j.user.birth_year===null);
  let pubC=(await call('GET','/users/c.viewer',{token:A})).j.user;
  ok('public profile never exposes demographics',
    !('birth_year' in pubC)&&!('gender' in pubC)&&!('country' in pubC)&&
    (await call('GET','/search?q=c.viewer')).j.users.every(x=>!('birth_year' in x)&&!('country' in x))&&
    (await call('GET','/users/search?q=viewer')).j.users.every(x=>!('gender' in x)));
  ok('auth/me includes own demographics',(await call('GET','/auth/me',{token:C})).j.user.country==='Pakistan');
  let ins=await call('POST','/reels',{token:B,form:up(mp4,'video/mp4','ins.mp4',{caption:'Insights reel',media_width:1080,media_height:1920})});
  const insId=ins.j.post.id;
  await call('POST','/users/ali.frames/follow',{token:C,body:{post_id:insId}}); // follower, attributed to this reel
  let iv1=await call('POST',`/posts/${insId}/view`,{token:C,body:{source:'reels'}});
  ok('view response unchanged + counted',iv1.j.counted===true&&iv1.j.views_count===1&&iv1.j.view_count===1);
  await call('POST',`/posts/${insId}/view`,{token:D,body:{source:'explore'}});
  await call('POST',`/posts/${insId}/view`,{token:E,body:{source:'nonsense'}}); // -> unknown, never an error
  ok('debounced view writes no event',(await call('POST',`/posts/${insId}/view`,{token:C,body:{source:'home'}})).j.counted===false);
  await db.query('UPDATE posts SET view_count=view_count+7 WHERE id=$1',[insId]); // views from before 006
  ok('watch needs session_id',(await call('POST',`/posts/${insId}/watch`,{token:C,body:{watched_seconds:5}})).s===400);
  ok('watch unknown post 404',(await call('POST','/posts/nope/watch',{token:C,body:{session_id:'x1'}})).s===404);
  const watch=(token,body)=>call('POST',`/posts/${insId}/watch`,{token,body});
  ok('watch session', (await watch(C,{session_id:'sess-c',watched_seconds:12,max_progress:0.5,duration_seconds:30,source:'reels'})).j.ok===true);
  await watch(C,{session_id:'sess-c',watched_seconds:5,max_progress:0.8,duration_seconds:0}); // out of order: must not shrink
  await watch(D,{session_id:'sess-d',watched_seconds:1,max_progress:0.05,duration_seconds:30,source:'explore'});
  await watch(E,{session_id:'sess-e',watched_seconds:30,max_progress:1,duration_seconds:30});
  ok('session_id of another user 409',(await watch(D,{session_id:'sess-c',watched_seconds:99,max_progress:1})).s===409);
  await call('POST',`/posts/${dimId}/watch`,{token:C,body:{session_id:'sess-clamp',watched_seconds:999999,max_progress:5,duration_seconds:-4,source:'bogus'}});
  let clamped=(await db.query("SELECT * FROM post_watch_sessions WHERE id='sess-clamp'")).rows[0];
  ok('watch numbers clamped, source unknown',
    +clamped.watched_seconds===86400&&+clamped.max_progress===1&&+clamped.duration_seconds===0&&clamped.source==='unknown');
  let vis=await call('POST','/users/ali.frames/visit',{token:C,body:{post_id:insId}});
  ok('profile visit attributed',vis.j.ok===true&&vis.j.counted===true);
  ok('profile visit debounced an hour',(await call('POST','/users/ali.frames/visit',{token:C,body:{post_id:insId}})).j.counted===false);
  ok('self visit ignored',(await call('POST','/users/ali.frames/visit',{token:B,body:{post_id:insId}})).j.counted===false);
  ok('visit with a post that is not theirs still counts, unattributed',
    (await call('POST','/users/ali.frames/visit',{token:D,body:{post_id:'nope'}})).j.counted===true);
  ok('visit unknown user 404',(await call('POST','/users/nobody_here/visit',{token:C})).s===404);
  await call('POST','/users/ali.frames/follow',{token:E,body:{post_id:'nope'}}); // after viewing: no attribution
  await call('POST',`/posts/${insId}/like`,{token:C,body:{video_progress:0.42}});
  await call('POST',`/posts/${insId}/like`,{token:C,body:{video_progress:0.9}}); // repeat keeps the first position
  await call('POST',`/posts/${insId}/like`,{token:D});
  await call('POST',`/posts/${insId}/like`,{token:E,body:{video_progress:1.7}});
  await call('POST',`/posts/${insId}/comments`,{token:C,body:{body:'Insights comment'}});
  await call('POST',`/posts/${insId}/save`,{token:C});
  await call('POST',`/posts/${insId}/repost`,{token:C});
  await call('POST',`/posts/${insId}/share`,{token:C}); await call('POST',`/posts/${insId}/share`,{token:D});
  ok('insights needs auth 401',(await call('GET',`/posts/${insId}/insights`)).s===401);
  ok('insights of someone else 404, same as missing',
    (await call('GET',`/posts/${insId}/insights`,{token:C})).s===404&&
    (await call('GET','/posts/nope/insights',{token:B})).s===404);
  let I=(await call('GET',`/posts/${insId}/insights`,{token:B})).j.insights;
  ok('insights post+views+viewers+legacy',I.post.id===insId&&I.views===10&&I.viewers===3&&I.legacy_views===7&&!!I.created_at);
  ok('insights view events asc with source+follower snapshot',
    I.view_events.length===3&&I.view_events[0].source==='reels'&&I.view_events[0].is_follower===true&&
    I.view_events[1].source==='explore'&&I.view_events[2].source==='unknown'&&!!I.view_events[0].at);
  ok('insights sources+follower split (events only)',
    I.sources.length===3&&I.sources.every(x=>x.count===1)&&I.follower_views===1&&I.non_follower_views===2);
  ok('insights watch totals',I.watch_sessions===3&&I.avg_watch_seconds===14.33&&I.duration_seconds===30&&I.skip_rate===33.3);
  ok('insights retention 21 points',I.retention.length===21&&I.retention[0]===100&&
    I.retention[10]===66.7&&I.retention[16]===66.7&&I.retention[20]===33.3);
  ok('insights follows+profile visits attributed to the post',I.follows===1&&I.profile_visits===1);
  ok('insights engagement counts',I.likes===3&&I.comments===1&&I.reposts===1&&I.shares===2&&I.saves===1);
  ok('like events with progress / null / clamped',
    I.like_events.length===3&&I.like_events[0].progress===0.42&&I.like_events[1].progress===null&&
    I.like_events[2].progress===1&&I.like_events.every(x=>!!x.at));
  ok('audience sample+age buckets',I.audience.sample===3&&I.audience.age_sample===3&&
    I.audience.age.length===7&&I.audience.age.find(x=>x.label==='18-24').count===2&&
    I.audience.age.find(x=>x.label==='25-34').count===1&&I.audience.age.find(x=>x.label==='65+').count===0);
  ok('audience country grouped case-insensitively, top first',
    I.audience.country_sample===3&&I.audience.country[0].count===2&&I.audience.country[1].label==='India');
  ok('audience gender',I.audience.gender_sample===3&&
    I.audience.gender.map(x=>x.label+':'+x.count).join()=== 'Women:2,Men:1,Other:0');
  // Under 3 viewers per dimension: withheld, and nothing watched yet
  let small=await call('POST','/reels',{token:B,form:up(mp4,'video/mp4','s.mp4',{caption:'Small reel'})});
  const smallId=small.j.post.id;
  await call('POST',`/posts/${smallId}/view`,{token:C,body:{source:'reels'}});
  await call('POST',`/posts/${smallId}/view`,{token:D,body:{source:'reels'}});
  let S=(await call('GET',`/posts/${smallId}/insights`,{token:B})).j.insights;
  ok('audience withheld under 3, sample sizes still shown',
    S.audience.sample===2&&S.audience.age_sample===2&&S.audience.age.length===0&&
    S.audience.country.length===0&&S.audience.gender.length===0);
  ok('no watch sessions -> empty retention, zeroes',
    S.retention.length===0&&S.skip_rate===0&&S.avg_watch_seconds===0&&S.watch_sessions===0&&S.duration_seconds===0&&S.legacy_views===0);
  // Profile PATCH demographics: set, leave alone, clear, reject nonsense
  let patched=await call('PATCH','/users/me/profile',{token:A,body:{birth_year:Y-40,gender:'man',country:'Pakistan'}});
  ok('patch demographics, returned to self',patched.j.user.birth_year===Y-40&&patched.j.user.gender==='man'&&patched.j.user.country==='Pakistan');
  ok('patch without demographics leaves them alone',
    (await call('PATCH','/users/me/profile',{token:A,body:{bio:'Still here'}})).j.user.country==='Pakistan');
  ok('others still cannot see them',!('country' in (await call('GET','/users/ammar_test',{token:C})).j.user));
  let cleared=await call('PATCH','/users/me/profile',{token:A,body:{birth_year:'',gender:'',country:''}});
  ok('empty clears demographics',cleared.j.user.birth_year===null&&cleared.j.user.gender===null&&cleared.j.user.country===null);
  ok('prefer_not accepted',(await call('PATCH','/users/me/profile',{token:A,body:{gender:'prefer_not'}})).j.user.gender==='prefer_not');
  ok('bad gender 400',(await call('PATCH','/users/me/profile',{token:A,body:{gender:'robot'}})).s===400);
  ok('birth_year out of range 400',
    (await call('PATCH','/users/me/profile',{token:A,body:{birth_year:1800}})).s===400&&
    (await call('PATCH','/users/me/profile',{token:A,body:{birth_year:Y+5}})).s===400);
  // Insights editor (012): owner-only custom numbers, kept apart from tracked data
  ok('custom insights null before any save',(await call('GET',`/posts/${smallId}/insights`,{token:B})).j.insights.custom===null);
  ok('custom insights needs auth',(await call('PUT',`/posts/${smallId}/insights/custom`,{body:{data:{views:5}}})).s===401);
  ok('custom insights of someone else 404',(await call('PUT',`/posts/${smallId}/insights/custom`,{token:A,body:{data:{views:5}}})).s===404);
  ok('custom bad number 400',(await call('PUT',`/posts/${smallId}/insights/custom`,{token:B,body:{data:{views:-1}}})).s===400);
  ok('custom bad list row 400',(await call('PUT',`/posts/${smallId}/insights/custom`,{token:B,body:{data:{age:[{label:'',value:3}]}}})).s===400);
  let cs=await call('PUT',`/posts/${smallId}/insights/custom`,{token:B,body:{data:{views:4511,likes:'9',evil:'x',
    views_all:[0,18,42,60],retention:[100,80,50],age:[{label:'18-24',value:35.2}],labels:{views_x0:'Dec 18','Bad Key':'x'}}}});
  ok('custom save stores whitelisted, rounded data',cs.s===200&&cs.j.custom.data.views===4511&&cs.j.custom.data.likes===9&&
    !('evil' in cs.j.custom.data)&&cs.j.custom.data.views_all.length===4&&cs.j.custom.data.age[0].value===35.2&&
    cs.j.custom.data.labels.views_x0==='Dec 18'&&!('Bad Key' in cs.j.custom.data.labels));
  let I2=(await call('GET',`/posts/${smallId}/insights`,{token:B})).j.insights;
  ok('insights carry custom, real numbers untouched',I2.custom.data.views===4511&&I2.views===2);
  await call('PUT',`/posts/${smallId}/insights/custom`,{token:B,body:{data:{views:5000}}});
  ok('second save replaces the first',(await call('GET',`/posts/${smallId}/insights/custom`,{token:B})).j.custom.data.views===5000&&
    (await call('GET',`/posts/${smallId}/insights/custom`,{token:B})).j.custom.data.likes===undefined);
  let th=await call('POST',`/posts/${smallId}/insights/thumbnail`,{token:B,form:mk('')});
  ok('custom thumbnail upload',th.s===200&&th.j.custom.thumb_url.startsWith('/uploads/')&&th.j.custom.data.views===5000);
  await call('PUT',`/posts/${smallId}/insights/custom`,{token:B,body:{data:{views:6000}}});
  ok('save keeps the custom thumbnail',(await call('GET',`/posts/${smallId}/insights/custom`,{token:B})).j.custom.thumb_url.startsWith('/uploads/'));
  ok('thumbnail of someone else 404',(await call('POST',`/posts/${smallId}/insights/thumbnail`,{token:A,form:mk('')})).s===404);
  ok('reset custom',(await call('DELETE',`/posts/${smallId}/insights/custom`,{token:B})).s===200&&
    (await call('GET',`/posts/${smallId}/insights`,{token:B})).j.insights.custom===null);
  // Dashboard editor (016)
  const dashP=(T,d)=>call('GET','/me/dashboard?days='+d,{token:T}).then(x=>x.j.dashboard.period);
  const real=await dashP(B,30); ok('dashboard custom null at first',real.custom===null);
  const put=(T,body)=>call('PUT','/me/dashboard/custom',{token:T,body});
  ok('dashboard save needs login',(await put(undefined,{days:30,data:{}})).s===401);
  ok('dashboard bad days/number/percent 400',(await put(B,{days:5,data:{}})).s===400&&(await put(B,{days:30,data:{views:-1}})).s===400&&
    (await put(B,{days:30,data:{gender:[{label:'Women',value:101}]}})).s===400);
  const dd={views:5800,net:-4,pct_views:'+12% vs 26 Nov',s_views:[1,2,3],in_likes_reel_f:9,age:[{label:'18-24',women:20,men:30.5}],
    countries:[{label:'Pakistan',value:61.2}],active:Array.from({length:7},()=>Array(8).fill(2))};
  ok('dashboard save',(await put(B,{days:30,data:{...dd,evil:'x'}})).s===200);
  const after=await dashP(B,30); assert.deepStrictEqual(after.custom.data,dd);
  ok('dashboard re-read exact, tracked numbers untouched',after.views===real.views&&after.followers===real.followers);
  ok('other period and other user unaffected',(await dashP(B,7)).custom===null&&(await dashP(A,30)).custom===null);
  ok('dashboard reset',(await call('DELETE','/me/dashboard/custom?days=30',{token:B})).s===200&&(await dashP(B,30)).custom===null);
  console.log(`\n${n}/${n} tests PASS`);
 } finally { srv.close(); await close(); }
})().catch(e=>{console.error('TEST FAILURE',e);process.exit(1);});
