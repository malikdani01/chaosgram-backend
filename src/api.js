const express=require('express'),bcrypt=require('bcryptjs'),crypto=require('crypto'),multer=require('multer');
const rateLimit=require('express-rate-limit');
const {query}=require('./db'), {saveMedia}=require('./storage');
const {id,fail,wrap,publicUser,issueTokens,auth,optionalAuth,meId,notify,page,postSelect,shapePost}=require('./helpers');
const r=express.Router();
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:(+process.env.MAX_UPLOAD_MB||100)*1024*1024,files:1},
 fileFilter:(req,file,cb)=>{ const ok=/^(image\/(jpeg|png|webp|gif|heic|heif)|video\/(mp4|webm|quicktime))$/.test(file.mimetype); cb(ok?null:Object.assign(new Error('Only JPG/PNG/WebP/GIF images and MP4/WebM/MOV videos are allowed'),{status:400}),ok); }});
const authLimiter=rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:true,legacyHeaders:false});
const str=(v,max)=>String(v??'').trim().slice(0,max);
/* Natural media size to store with an upload, as [width,height] or [null,null].
   Server-measured dimensions (Cloudinary / header parse, see storage.js) always
   win. Only when the server could not measure the file — a local-driver video,
   HEIC — do we take the client's optional media_width/media_height form fields
   (the browser knows videoWidth/naturalWidth before uploading). Client values
   must be a whole-number pair within 1..20000; anything else (missing, half a
   pair, 0, negative, fractional, absurd) is ignored rather than failing the
   upload over optional metadata, leaving NULLs = "unknown, measure on load". */
function mediaDims(saved,body){
 const int=(v,max)=>{ const s=String(v??'').trim(); if(!/^\d+$/.test(s))return null;
  const n=+s; return n>=1&&n<=max?n:null; };
 const sw=int(saved.width,100000),sh=int(saved.height,100000);
 if(sw&&sh) return [sw,sh];
 const cw=int(body?.media_width,20000),ch=int(body?.media_height,20000);
 return cw&&ch?[cw,ch]:[null,null]; }
async function userByUsername(username,viewer=''){
 const {rows}=await query(`SELECT u.*,(SELECT count(*) FROM posts p WHERE p.user_id=u.id)::int posts_count,
 (SELECT count(*) FROM follows f WHERE f.following_id=u.id)::int followers_count,
 (SELECT count(*) FROM follows f WHERE f.follower_id=u.id)::int following_count,
 EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=$2 AND f.following_id=u.id) is_following
 FROM users u WHERE u.username=$1`,[String(username).toLowerCase(),viewer]); return rows[0]; }
async function getPost(postId,viewer=''){ const {rows}=await query(postSelect('WHERE p.id=$2'),[viewer,postId]); return rows[0]; }

r.get('/health',wrap(async(req,res)=>{ await query('SELECT 1'); res.json({ok:true,service:'chaosgram-api',time:new Date().toISOString()}); }));

/* ---------- Auth (Chaosgram's own accounts) ---------- */
r.post('/auth/register',authLimiter,wrap(async(req,res)=>{
 const username=str(req.body.username,30).toLowerCase(),email=str(req.body.email,254).toLowerCase(),password=String(req.body.password||'');
 if(!/^[a-z0-9._]{3,30}$/.test(username)) fail(400,'Username: 3-30 letters, numbers, dot or underscore');
 if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400,'Valid email required');
 if(password.length<8) fail(400,'Password must be at least 8 characters');
 const exists=await query('SELECT 1 FROM users WHERE username=$1 OR email=$2',[username,email]);
 if(exists.rows.length) fail(409,'Username or email already in use');
 const u={id:id(),username,email,display_name:str(req.body.display_name||username,60),bio:str(req.body.bio,300),avatar_url:null};
 await query('INSERT INTO users(id,username,email,password_hash,display_name,bio) VALUES($1,$2,$3,$4,$5,$6)',
  [u.id,username,email,await bcrypt.hash(password,12),u.display_name,u.bio]);
 res.status(201).json({user:publicUser(u),...(await issueTokens(u))}); }));
r.post('/auth/login',authLimiter,wrap(async(req,res)=>{
 const login=str(req.body.username||req.body.email||req.body.login,254).toLowerCase();
 const {rows}=await query('SELECT * FROM users WHERE username=$1 OR email=$1',[login]); const u=rows[0];
 if(!u||!(await bcrypt.compare(String(req.body.password||''),u.password_hash))) fail(401,'Wrong username/email or password');
 res.json({user:publicUser(u),...(await issueTokens(u))}); }));
r.post('/auth/refresh',wrap(async(req,res)=>{
 const hash=crypto.createHash('sha256').update(String(req.body.refresh_token||'')).digest('hex');
 const {rows}=await query(`SELECT t.*,u.username FROM refresh_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now()`,[hash]);
 if(!rows[0]) fail(401,'Invalid refresh token');
 await query('UPDATE refresh_tokens SET revoked_at=now() WHERE id=$1',[rows[0].id]); // rotation
 const u=(await query('SELECT * FROM users WHERE id=$1',[rows[0].user_id])).rows[0];
 res.json({user:publicUser(u),...(await issueTokens(u))}); }));
r.post('/auth/logout',auth,wrap(async(req,res)=>{
 if(req.body.refresh_token){const h=crypto.createHash('sha256').update(String(req.body.refresh_token)).digest('hex');
  await query('UPDATE refresh_tokens SET revoked_at=now() WHERE token_hash=$1 AND user_id=$2',[h,req.user.id]);}
 res.json({ok:true}); }));
r.get('/auth/me',auth,wrap(async(req,res)=>{ const u=await userByUsername(req.user.username,req.user.id); if(!u)fail(404,'User not found');
 res.json({user:{...publicUser(u),email:u.email}}); }));
r.post('/auth/change-password',auth,wrap(async(req,res)=>{
 const u=(await query('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];
 if(!(await bcrypt.compare(String(req.body.current_password||''),u.password_hash))) fail(401,'Current password is wrong');
 if(String(req.body.new_password||'').length<8) fail(400,'New password must be at least 8 characters');
 await query('UPDATE users SET password_hash=$1,updated_at=now() WHERE id=$2',[await bcrypt.hash(req.body.new_password,12),u.id]);
 await query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1',[u.id]); res.json({ok:true}); }));

/* ---------- Users / follows ---------- */
r.get('/users/search',optionalAuth,wrap(async(req,res)=>{ const q='%'+str(req.query.q,60).toLowerCase()+'%'; const {limit}=page(req);
 const {rows}=await query(`SELECT * FROM users WHERE lower(username) LIKE $1 OR lower(display_name) LIKE $1 ORDER BY username LIMIT $2`,[q,limit]);
 res.json({users:rows.map(publicUser)}); }));
r.get('/users/:username',optionalAuth,wrap(async(req,res)=>{ const u=await userByUsername(req.params.username,meId(req));
 if(!u)fail(404,'User not found'); res.json({user:publicUser(u)}); }));
r.patch('/users/me/profile',auth,upload.single('avatar'),wrap(async(req,res)=>{
 let avatar; if(req.file){ if(!req.file.mimetype.startsWith('image/'))fail(400,'Avatar must be an image'); avatar=(await saveMedia(req.file,'chaosgram/avatars')).url; }
 const cur=(await query('SELECT * FROM users WHERE id=$1',[req.user.id])).rows[0];
 await query('UPDATE users SET display_name=$1,bio=$2,avatar_url=$3,updated_at=now() WHERE id=$4',
  [req.body.display_name!==undefined?str(req.body.display_name,60):cur.display_name,
   req.body.bio!==undefined?str(req.body.bio,300):cur.bio, avatar||cur.avatar_url,cur.id]);
 res.json({user:publicUser(await userByUsername(cur.username,cur.id))}); }));
r.post('/users/:username/follow',auth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 if(t.id===req.user.id)fail(400,'You cannot follow yourself');
 const x=await query('INSERT INTO follows(follower_id,following_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING 1',[req.user.id,t.id]);
 if(x.rows.length) await notify(t.id,req.user.id,'follow'); res.json({ok:true,is_following:true}); }));
r.delete('/users/:username/follow',auth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 await query('DELETE FROM follows WHERE follower_id=$1 AND following_id=$2',[req.user.id,t.id]); res.json({ok:true,is_following:false}); }));
for(const [name,cond] of [['followers','f.following_id=$1 AND u.id=f.follower_id'],['following','f.follower_id=$1 AND u.id=f.following_id']])
 r.get(`/users/:username/${name}`,optionalAuth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
  const {rows}=await query(`SELECT u.* FROM follows f,users u WHERE ${cond} ORDER BY f.created_at DESC`,[t.id]);
  res.json({users:rows.map(publicUser)}); }));

/* ---------- Posts & reels ---------- */
async function createMedia(req,res,kind){
 if(!req.file) fail(400,'Media file is required (form field: media)');
 const type=req.file.mimetype.startsWith('video/')?'video':'image';
 const saved=await saveMedia(req.file,kind==='reel'?'chaosgram/reels':'chaosgram/posts'); const pid=id();
 await query(`INSERT INTO posts(id,user_id,kind,media_url,media_type,caption,audio_label,storage_key,media_width,media_height) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [pid,req.user.id,kind,saved.url,type,str(req.body.caption,2200),str(req.body.audio_label,120),saved.key,...mediaDims(saved,req.body)]);
 res.status(201).json({post:shapePost(await getPost(pid,req.user.id))}); }
r.post('/posts',auth,upload.single('media'),wrap((req,res)=>createMedia(req,res,req.body.kind==='reel'?'reel':'post')));
r.post('/reels',auth,upload.single('media'),wrap((req,res)=>createMedia(req,res,'reel')));
r.get('/feed',auth,wrap(async(req,res)=>{ const {limit,offset}=page(req);
 let {rows}=await query(postSelect(`WHERE p.kind='post' AND (p.user_id=$1 OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id=$1)) ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`),[req.user.id,limit,offset]);
 let fallback=false;
 if(!rows.length&&offset===0){ fallback=true; rows=(await query(postSelect(`WHERE p.kind='post' ORDER BY p.created_at DESC LIMIT $2`),[req.user.id,limit])).rows; }
 res.json({posts:rows.map(shapePost),fallback}); }));
r.get('/reels',optionalAuth,wrap(async(req,res)=>{ const {limit,offset}=page(req);
 const {rows}=await query(postSelect(`WHERE p.kind='reel' ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`),[meId(req),limit,offset]);
 res.json({reels:rows.map(shapePost)}); }));
r.get('/explore',optionalAuth,wrap(async(req,res)=>{ const {limit,offset}=page(req);
 const {rows}=await query(postSelect('ORDER BY p.created_at DESC LIMIT $2 OFFSET $3'),[meId(req),limit,offset]);
 res.json({items:rows.map(shapePost)}); }));
r.get('/search',optionalAuth,wrap(async(req,res)=>{ const q='%'+str(req.query.q,60).toLowerCase()+'%';
 const users=(await query('SELECT * FROM users WHERE lower(username) LIKE $1 OR lower(display_name) LIKE $1 LIMIT 20',[q])).rows;
 const posts=(await query(postSelect('WHERE lower(p.caption) LIKE $2 OR lower(u.username) LIKE $2 ORDER BY p.created_at DESC LIMIT 30'),[meId(req),q])).rows;
 res.json({users:users.map(publicUser),posts:posts.map(shapePost)}); }));
r.get('/users/:username/posts',optionalAuth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 const kind=req.query.kind; const {limit,offset}=page(req);
 const {rows}=kind?await query(postSelect('WHERE p.user_id=$2 AND p.kind=$3 ORDER BY p.created_at DESC LIMIT $4 OFFSET $5'),[meId(req),t.id,kind,limit,offset])
  :await query(postSelect('WHERE p.user_id=$2 ORDER BY p.created_at DESC LIMIT $3 OFFSET $4'),[meId(req),t.id,limit,offset]);
 res.json({posts:rows.map(shapePost)}); }));
r.get('/users/:username/reels',optionalAuth,wrap(async(req,res)=>{ req.query.kind='reel';
 const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 const {rows}=await query(postSelect(`WHERE p.user_id=$2 AND p.kind='reel' ORDER BY p.created_at DESC`),[meId(req),t.id]);
 res.json({reels:rows.map(shapePost)}); }));
r.get('/users/:username/reposts',optionalAuth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 const {limit,offset}=page(req);
 const {rows}=await query(postSelect('JOIN reposts rp ON rp.post_id=p.id AND rp.user_id=$2 ORDER BY rp.created_at DESC LIMIT $3 OFFSET $4'),[meId(req),t.id,limit,offset]);
 const posts=rows.map(shapePost); res.json({posts,reposts:posts}); })); // same list under both keys
// Reading a post no longer counts a view: this GET is anonymous and is also
// called for images/details, so bumping here (as it used to) inflated the
// number on every open. Views are registered only by POST /posts/:id/view.
r.get('/posts/:id',optionalAuth,wrap(async(req,res)=>{ const p=await getPost(req.params.id,meId(req)); if(!p)fail(404,'Post not found');
 res.json({post:shapePost(p)}); }));
r.delete('/posts/:id',auth,wrap(async(req,res)=>{ const x=await query('DELETE FROM posts WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.id]);
 if(!x.rows.length)fail(404,'Post not found or not yours'); res.json({ok:true}); }));

/* Likes / saves / comments */
r.post('/posts/:id/like',auth,wrap(async(req,res)=>{ const p=await getPost(req.params.id); if(!p)fail(404,'Post not found');
 const x=await query('INSERT INTO likes(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING 1',[req.user.id,p.id]);
 if(x.rows.length)await notify(p.user_id,req.user.id,'like',p.id);
 res.json({ok:true,liked_by_me:true,likes_count:(await getPost(p.id,req.user.id)).likes_count}); }));
r.delete('/posts/:id/like',auth,wrap(async(req,res)=>{ await query('DELETE FROM likes WHERE user_id=$1 AND post_id=$2',[req.user.id,req.params.id]);
 const p=await getPost(req.params.id,req.user.id); res.json({ok:true,liked_by_me:false,likes_count:p?p.likes_count:0}); }));
r.post('/posts/:id/save',auth,wrap(async(req,res)=>{ if(!await getPost(req.params.id))fail(404,'Post not found');
 await query('INSERT INTO saves(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[req.user.id,req.params.id]); res.json({ok:true,saved_by_me:true}); }));
r.delete('/posts/:id/save',auth,wrap(async(req,res)=>{ await query('DELETE FROM saves WHERE user_id=$1 AND post_id=$2',[req.user.id,req.params.id]); res.json({ok:true,saved_by_me:false}); }));
/* Professional dashboard: REAL totals for the signed-in user's own posts.
   views_30d counts post_views rows touched in the last 30 days -- that table
   holds one row per viewer+post (last counted view), so this is distinct
   viewer/post views in 30 days, not repeat hourly views. views_total is the
   full posts.view_count sum. */
r.get('/me/dashboard',auth,wrap(async(req,res)=>{ const {rows}=await query(`
 SELECT (SELECT count(*) FROM post_views v JOIN posts p ON p.id=v.post_id
          WHERE p.user_id=$1 AND v.viewed_at>=now()-interval '30 days')::int views_30d,
  COALESCE((SELECT sum(view_count) FROM posts WHERE user_id=$1),0)::bigint views_total,
  (SELECT count(*) FROM posts WHERE user_id=$1)::int posts,
  (SELECT count(*) FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.user_id=$1)::int likes,
  (SELECT count(*) FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.user_id=$1)::int comments,
  (SELECT count(*) FROM follows WHERE following_id=$1)::int followers`,[req.user.id]);
 const d=rows[0]||{}; Object.keys(d).forEach(k=>d[k]=+d[k]||0);
 res.json({dashboard:d}); }));
r.get('/me/saved',auth,wrap(async(req,res)=>{ const {rows}=await query(postSelect('JOIN saves sv ON sv.post_id=p.id AND sv.user_id=$1 ORDER BY sv.created_at DESC'),[req.user.id]);
 res.json({posts:rows.map(shapePost)}); }));
/* Reposts / shares (posts and reels alike). Reposting your own post is allowed;
   notify() already skips self-notifications. Like likes, POST is idempotent
   (a repeat neither double-counts nor re-notifies) and DELETE is tolerant of
   a post that is already gone. Shares are a plain counter: every call counts. */
r.post('/posts/:id/repost',auth,wrap(async(req,res)=>{ const p=await getPost(req.params.id); if(!p)fail(404,'Post not found');
 const x=await query('INSERT INTO reposts(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING 1',[req.user.id,p.id]);
 if(x.rows.length)await notify(p.user_id,req.user.id,'repost',p.id);
 res.json({ok:true,reposted_by_me:true,reposts_count:(await getPost(p.id,req.user.id)).reposts_count}); }));
r.delete('/posts/:id/repost',auth,wrap(async(req,res)=>{ await query('DELETE FROM reposts WHERE user_id=$1 AND post_id=$2',[req.user.id,req.params.id]);
 const p=await getPost(req.params.id,req.user.id); res.json({ok:true,reposted_by_me:false,reposts_count:p?p.reposts_count:0}); }));
r.post('/posts/:id/share',auth,wrap(async(req,res)=>{
 const x=await query('UPDATE posts SET shares_count=shares_count+1 WHERE id=$1 RETURNING shares_count',[req.params.id]); // atomic increment
 if(!x.rows.length)fail(404,'Post not found'); res.json({ok:true,shares_count:+x.rows[0].shares_count}); }));
/* View counts. The frontend calls this when a video/reel actually starts
   playing on screen, or when a photo post is opened in detail (Ammar,
   2026-12-20: Search shows views on posts AND reels). Auth required,
   every media type, and debounced per viewer+post: the same person counts at most
   once an hour. The upsert below is the whole debounce, atomically -- insert
   the first view, or refresh viewed_at only if the last counted view is an
   hour old; a row comes back exactly when this call counts, so concurrent
   calls cannot double-count either. No fake numbers: posts.view_count moves
   only here. Own posts count too, under the same hourly debounce. */
r.post('/posts/:id/view',auth,wrap(async(req,res)=>{ const p=await getPost(req.params.id); if(!p)fail(404,'Post not found');
 const x=await query(`INSERT INTO post_views(user_id,post_id) VALUES($1,$2)
   ON CONFLICT (user_id,post_id) DO UPDATE SET viewed_at=now()
   WHERE post_views.viewed_at<=now()-interval '1 hour' RETURNING 1`,[req.user.id,p.id]);
 let count=+p.view_count;
 if(x.rows.length){ const u=await query('UPDATE posts SET view_count=view_count+1 WHERE id=$1 RETURNING view_count',[p.id]);
   count=u.rows.length?+u.rows[0].view_count:count+1; }
 res.json({ok:true,counted:!!x.rows.length,views_count:count,view_count:count}); }));
r.get('/posts/:id/comments',optionalAuth,wrap(async(req,res)=>{ const {rows}=await query(
 `SELECT c.*,u.username,u.display_name,u.avatar_url,u.is_verified FROM comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=$1 ORDER BY c.created_at`,[req.params.id]);
 res.json({comments:rows}); }));
r.post('/posts/:id/comments',auth,wrap(async(req,res)=>{ const p=await getPost(req.params.id); if(!p)fail(404,'Post not found');
 const body=str(req.body.body||req.body.text,2200); if(!body)fail(400,'Comment is empty'); const cid=id();
 await query('INSERT INTO comments(id,user_id,post_id,body) VALUES($1,$2,$3,$4)',[cid,req.user.id,p.id,body]);
 await notify(p.user_id,req.user.id,'comment',p.id,cid);
 const {rows}=await query(`SELECT c.*,u.username,u.avatar_url,u.is_verified FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=$1`,[cid]);
 res.status(201).json({comment:rows[0]}); }));
r.delete('/comments/:id',auth,wrap(async(req,res)=>{ const x=await query('DELETE FROM comments WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.id]);
 if(!x.rows.length)fail(404,'Comment not found or not yours'); res.json({ok:true}); }));

/* Stories */
r.post('/stories',auth,upload.single('media'),wrap(async(req,res)=>{ if(!req.file)fail(400,'Media file required');
 const s=await saveMedia(req.file,'chaosgram/stories'),sid=id();
 await query('INSERT INTO stories(id,user_id,media_url,media_type,storage_key,media_width,media_height) VALUES($1,$2,$3,$4,$5,$6,$7)',
  [sid,req.user.id,s.url,req.file.mimetype.startsWith('video/')?'video':'image',s.key,...mediaDims(s,req.body)]);
 res.status(201).json({story:(await query('SELECT * FROM stories WHERE id=$1',[sid])).rows[0]}); }));
r.get('/stories',auth,wrap(async(req,res)=>{ const {rows}=await query(
 `SELECT s.id,s.user_id,s.media_url,s.media_type,s.media_width,s.media_height,s.created_at,s.expires_at,u.username,u.avatar_url,u.is_verified FROM stories s JOIN users u ON u.id=s.user_id
  WHERE s.expires_at>now() AND (s.user_id=$1 OR s.user_id IN (SELECT following_id FROM follows WHERE follower_id=$1)) ORDER BY s.created_at DESC`,[req.user.id]);
 res.json({stories:rows}); }));
r.delete('/stories/:id',auth,wrap(async(req,res)=>{ await query('DELETE FROM stories WHERE id=$1 AND user_id=$2',[req.params.id,req.user.id]); res.json({ok:true}); }));

/* Inbox / messages (REST polling v1; WebSocket is a later upgrade) */
r.get('/conversations',auth,wrap(async(req,res)=>{ const {rows}=await query(
 `SELECT c.id,c.updated_at,u.id AS other_id,u.username,u.display_name,u.avatar_url,u.is_verified,
  (SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) last_message,
  (SELECT created_at FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC LIMIT 1) last_message_at,
  (SELECT count(*) FROM messages m WHERE m.conversation_id=c.id AND m.sender_id<>$1 AND (me.last_read_at IS NULL OR m.created_at>me.last_read_at))::int unread_count
  FROM conversations c JOIN conversation_members me ON me.conversation_id=c.id AND me.user_id=$1
  JOIN conversation_members om ON om.conversation_id=c.id AND om.user_id<>$1 JOIN users u ON u.id=om.user_id
  ORDER BY c.updated_at DESC`,[req.user.id]); res.json({conversations:rows}); }));
r.post('/conversations',auth,wrap(async(req,res)=>{ const t=await userByUsername(req.body.username||''); if(!t)fail(404,'User not found');
 if(t.id===req.user.id)fail(400,'Cannot message yourself');
 const pair=[req.user.id,t.id].sort().join(':'); let c=(await query('SELECT * FROM conversations WHERE pair_key=$1',[pair])).rows[0];
 if(!c){ const cid=id(); await query('INSERT INTO conversations(id,pair_key) VALUES($1,$2)',[cid,pair]);
  await query('INSERT INTO conversation_members(conversation_id,user_id) VALUES($1,$2),($1,$3)',[cid,req.user.id,t.id]);
  c={id:cid}; }
 res.status(201).json({conversation:{id:c.id,other:publicUser(t)}}); }));
async function member(req){ const {rows}=await query('SELECT 1 FROM conversation_members WHERE conversation_id=$1 AND user_id=$2',[req.params.id,req.user.id]);
 if(!rows.length)fail(404,'Conversation not found'); }
r.get('/conversations/:id/messages',auth,wrap(async(req,res)=>{ await member(req); const {limit}=page(req);
 const since=req.query.since;
 const {rows}=since?await query('SELECT * FROM messages WHERE conversation_id=$1 AND created_at>$2 ORDER BY created_at LIMIT $3',[req.params.id,since,limit])
  :await query('SELECT * FROM (SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT $2) m ORDER BY created_at',[req.params.id,limit]);
 await query('UPDATE conversation_members SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2',[req.params.id,req.user.id]);
 res.json({messages:rows}); }));
r.post('/conversations/:id/messages',auth,wrap(async(req,res)=>{ await member(req);
 const body=str(req.body.body||req.body.text,4000); if(!body)fail(400,'Message is empty'); const mid=id();
 await query('INSERT INTO messages(id,conversation_id,sender_id,body) VALUES($1,$2,$3,$4)',[mid,req.params.id,req.user.id,body]);
 await query('UPDATE conversations SET updated_at=now() WHERE id=$1',[req.params.id]);
 res.status(201).json({message:(await query('SELECT * FROM messages WHERE id=$1',[mid])).rows[0]}); }));
r.post('/conversations/:id/read',auth,wrap(async(req,res)=>{ await member(req);
 await query('UPDATE conversation_members SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2',[req.params.id,req.user.id]); res.json({ok:true}); }));

/* Notifications */
r.get('/notifications',auth,wrap(async(req,res)=>{ const {rows}=await query(
 `SELECT n.*,u.username AS actor_username,u.display_name AS actor_name,u.avatar_url AS actor_avatar,u.is_verified AS actor_verified,p.media_url AS post_media_url
  FROM notifications n JOIN users u ON u.id=n.actor_id LEFT JOIN posts p ON p.id=n.post_id
  WHERE n.user_id=$1 ORDER BY n.created_at DESC LIMIT 100`,[req.user.id]);
 res.json({notifications:rows,unread_count:rows.filter(x=>!x.is_read).length}); }));
r.post('/notifications/read',auth,wrap(async(req,res)=>{ await query('UPDATE notifications SET is_read=TRUE WHERE user_id=$1',[req.user.id]); res.json({ok:true}); }));

module.exports=r;
