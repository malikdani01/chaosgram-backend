const express=require('express'),bcrypt=require('bcryptjs'),crypto=require('crypto'),multer=require('multer');
const rateLimit=require('express-rate-limit');
const {query}=require('./db'), {saveMedia}=require('./storage');
const {id,fail,wrap,publicUser,privateSelf,issueTokens,auth,optionalAuth,meId,notify,page,postSelect,shapePost}=require('./helpers');
const {router:adminRouter,getConfig}=require('./admin');
const r=express.Router();
r.use(adminRouter); // GET /config + /admin/* (src/admin.js)
r.use(require('./keys')); // POST /auth/key + /admin/keys (src/keys.js)
const {routes:dashboardRoutes,dashboardCustom}=require('./dashboard'); dashboardRoutes(r); // /me/dashboard/custom
require('./instagram')(r); // /me/api-keys + /me/instagram/clone (src/instagram.js)
const dailyFeed=require('./feed'); dailyFeed.routes(r); // /feed/tick + /admin/daily-feed (src/feed.js)
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:(+process.env.MAX_UPLOAD_MB||100)*1024*1024,files:1},
 fileFilter:(req,file,cb)=>{ const ok=/^(image\/(jpeg|png|webp|gif|heic|heif)|video\/(mp4|webm|quicktime))$/.test(file.mimetype); cb(ok?null:Object.assign(new Error('Only JPG/PNG/WebP/GIF images and MP4/WebM/MOV videos are allowed'),{status:400}),ok); }});
const authLimiter=rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:true,legacyHeaders:false});
const str=(v,max)=>String(v??'').trim().slice(0,max);
/* Admin action switches, enforced here and not just hidden in the app:
   an old cached phone still gets a clean 403. Only CREATING is blocked --
   unliking, unsaving, un-reposting, unfollowing and deleting your own comment always
   work, and old conversations/comments stay readable. No admin bypass:
   the switch is the switch (maintenance is the admin's own door).
   Returns the config, so callers that also need a limit read it once
   (getConfig is 5s-cached in admin.js either way). */
async function featureOn(key,message){ const cfg=await getConfig();
 if(!cfg[key]) fail(403,message); return cfg; }
/* Insights inputs (006). The page a view/watch session started on is a small
   closed vocabulary -- anything else (missing, a typo, a future page the
   server does not know yet) is stored as 'unknown', never rejected, so
   tracking can never break playback. Client-reported numbers are clamped to
   sane ranges; a non-number is NaN here (Number(null/'') would be a fake 0). */
const SOURCES=new Set(['reels','explore','profile','home','posts','detail','unknown']);
const viewSource=v=>{ const s=String(v??'').trim().toLowerCase(); return SOURCES.has(s)?s:'unknown'; };
const num=v=>(typeof v==='number'||(typeof v==='string'&&v.trim()))?Number(v):NaN;
const clampNum=(v,max)=>{ const n=num(v); return Number.isFinite(n)?Math.min(Math.max(n,0),max):0; };
const progressOrNull=v=>Number.isFinite(num(v))?clampNum(v,1):null; // unknown stays null, never a guessed 0
/* Optional self-declared demographics (006), for audience insights. Returns
   ONLY the fields actually present in the body, so a profile PATCH that does
   not mention them leaves them alone, while ''/null clears one. Birth year
   only -- no full date of birth is ever asked for or stored. */
function demoFields(body){ const out={};
 if(body?.birth_year!==undefined){ const v=body.birth_year;
  if(v===null||v==='') out.birth_year=null;
  else { const n=num(v); if(!Number.isInteger(n)||n<1900||n>new Date().getFullYear())
    fail(400,'birth_year must be a year between 1900 and now'); out.birth_year=n; } }
 if(body?.gender!==undefined){ const g=String(body.gender??'').trim().toLowerCase();
  if(!g) out.gender=null;
  else if(['woman','man','other','prefer_not'].includes(g)) out.gender=g;
  else fail(400,'gender must be woman, man, other or prefer_not'); }
 if(body?.country!==undefined) out.country=str(body.country,60)||null;
 if(body?.city!==undefined) out.city=str(body.city,60)||null;
 if(body?.language!==undefined) out.language=str(body.language,20)||null;
 return out; }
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

/* ---------- Auth ----------
   Users enter with a key (src/keys.js). Password login is the admin's door
   only; other accounts can use it solely while no admin exists yet, so the
   owner can sign in and claim. Public signup is closed: ALLOW_REGISTER=1 is
   for the tests and a brand-new empty install, never for production. */
const passwordAllowed=async u=>u.is_admin||!(await query('SELECT 1 FROM users WHERE is_admin LIMIT 1')).rows.length;
r.post('/auth/register',authLimiter,wrap(async(req,res)=>{
 if(process.env.ALLOW_REGISTER!=='1') fail(403,'Registration is closed. Ask the admin for a key.');
 const cfg=await getConfig(); if(!cfg.registration_open) fail(403,'Registration is closed');
 const username=str(req.body.username,30).toLowerCase(),email=str(req.body.email,254).toLowerCase(),password=String(req.body.password||'');
 if(!/^[a-z0-9._]{3,30}$/.test(username)) fail(400,'Username: 3-30 letters, numbers, dot or underscore');
 if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400,'Valid email required');
 if(password.length<8) fail(400,'Password must be at least 8 characters');
 const exists=await query('SELECT 1 FROM users WHERE username=$1 OR email=$2',[username,email]);
 if(exists.rows.length) fail(409,'Username or email already in use');
 const u={id:id(),username,email,display_name:str(req.body.display_name||username,60),bio:str(req.body.bio,cfg.bio_limit),avatar_url:null,
  birth_year:null,gender:null,country:null,...demoFields(req.body)}; // demographics optional at signup too
 await query('INSERT INTO users(id,username,email,password_hash,display_name,bio,birth_year,gender,country) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
  [u.id,username,email,await bcrypt.hash(password,12),u.display_name,u.bio,u.birth_year,u.gender,u.country]);
 res.status(201).json({user:{...publicUser(u),...privateSelf(u,req.user?.kid)},...(await issueTokens(u))}); }));
r.post('/auth/login',authLimiter,wrap(async(req,res)=>{
 const login=str(req.body.username||req.body.email||req.body.login,254).toLowerCase();
 const {rows}=await query('SELECT * FROM users WHERE username=$1 OR email=$1',[login]); const u=rows[0];
 if(!u||!(await bcrypt.compare(String(req.body.password||''),u.password_hash))) fail(401,'Wrong username/email or password');
 if(u.is_disabled) fail(403,'Account disabled');
 if(!(await passwordAllowed(u))) fail(403,'Only the admin logs in here. Use your key.');
 res.json({user:{...publicUser(u),...privateSelf(u,req.user?.kid)},...(await issueTokens(u))}); }));
r.post('/auth/refresh',wrap(async(req,res)=>{
 const hash=crypto.createHash('sha256').update(String(req.body.refresh_token||'')).digest('hex');
 const {rows}=await query(`SELECT t.*,u.username FROM refresh_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now()`,[hash]);
 if(!rows[0]) fail(401,'Invalid refresh token');
 await query('UPDATE refresh_tokens SET revoked_at=now() WHERE id=$1',[rows[0].id]); // rotation
 const u=(await query('SELECT * FROM users WHERE id=$1',[rows[0].user_id])).rows[0];
 if(!u||u.is_disabled) fail(403,'Account disabled');
 const kid=rows[0].access_key_id;
 if(kid){ const k=(await query('SELECT is_banned FROM access_keys WHERE id=$1',[kid])).rows[0]; if(!k||k.is_banned) fail(403,'This key no longer works'); }
 else if(!(await passwordAllowed(u))) fail(403,'Use your key to log in');
 res.json({user:{...publicUser(u),...privateSelf(u,kid)},...(await issueTokens(u,kid))}); }));
r.post('/auth/logout',auth,wrap(async(req,res)=>{
 if(req.body.refresh_token){const h=crypto.createHash('sha256').update(String(req.body.refresh_token)).digest('hex');
  await query('UPDATE refresh_tokens SET revoked_at=now() WHERE token_hash=$1 AND user_id=$2',[h,req.user.id]);}
 res.json({ok:true}); }));
r.get('/auth/me',auth,wrap(async(req,res)=>{ const u=await userByUsername(req.user.username,req.user.id); if(!u)fail(404,'User not found');
 res.json({user:{...publicUser(u),email:u.email,...privateSelf(u,req.user?.kid)}}); }));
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
 const demo=demoFields(req.body);
 const bioLimit=(await getConfig()).bio_limit;
 const editableCounts=['profile_display_posts','profile_display_followers','profile_display_following','profile_display_dashboard_views'];
 const countValues={};
 for(const key of editableCounts){
  if(req.body[key]!==undefined){const raw=String(req.body[key]).trim(); if(raw==='') countValues[key]=null; else {const n=Number(raw); if(!Number.isSafeInteger(n)||n<0||n>1000000000000) fail(400,key+' must be a whole number between 0 and 1000000000000'); countValues[key]=n;}}
  else countValues[key]=cur[key] == null ? null : Number(cur[key]);
 }
 // Dashboard count as typed (5.5K, 500.5T, 5,000): stored as text, never reformatted.
 let dashText=cur.profile_display_dashboard_text??null;
 if(req.body.profile_display_dashboard_text!==undefined){ const v=String(req.body.profile_display_dashboard_text).trim();
  if(v&&!/^(?=.{1,20}$)\d[\d.,]*\s?[A-Za-z]{0,3}$/.test(v)) fail(400,'Dashboard views: number likho, aage letter bhi laga sakte ho (5.5K, 5.8T, 5,000)');
  dashText=v||null; countValues.profile_display_dashboard_views=null; }
 let shownName=cur.profile_display_username; if(req.body.profile_display_username!==undefined){ const v=str(req.body.profile_display_username,30).replace(/^@/,'').toLowerCase(); if(v&&!/^[a-z0-9._]{1,30}$/.test(v)) fail(400,'Username: sirf a-z, 0-9, . aur _'); shownName=v||null; }
 await query('UPDATE users SET profile_display_username=$1,profile_display_dashboard_text=$3 WHERE id=$2',[shownName,cur.id,dashText]);
 await query(`UPDATE users SET display_name=$1,bio=$2,avatar_url=$3,birth_year=$4,gender=$5,country=$6,city=$7,language=$8,
 profile_display_posts=$9,profile_display_followers=$10,profile_display_following=$11,profile_display_dashboard_views=$12,updated_at=now() WHERE id=$13`,
  [req.body.display_name!==undefined?str(req.body.display_name,60):cur.display_name,
   req.body.bio!==undefined?str(req.body.bio,bioLimit):cur.bio, avatar||cur.avatar_url,
   demo.birth_year!==undefined?demo.birth_year:cur.birth_year,
   demo.gender!==undefined?demo.gender:cur.gender,
   demo.country!==undefined?demo.country:cur.country,
   demo.city!==undefined?demo.city:cur.city,
   demo.language!==undefined?demo.language:cur.language,
   countValues.profile_display_posts,countValues.profile_display_followers,countValues.profile_display_following,countValues.profile_display_dashboard_views,cur.id]);
 const u=await userByUsername(cur.username,cur.id);
 res.json({user:{...publicUser(u),...privateSelf(u,req.user?.kid)}}); }));
/* A post_id the client attributes an action to, kept only if that post really
   belongs to the user in question -- anything else becomes NULL rather than
   an error, so a stale id never blocks a follow or a profile open. */
async function ownPostId(postId,userId){ if(!postId)return null;
 return (await query('SELECT id FROM posts WHERE id=$1 AND user_id=$2',[String(postId),userId])).rows[0]?.id||null; }
r.post('/users/:username/follow',auth,wrap(async(req,res)=>{
 await featureOn('feature_follows','Follows are turned off'); // creating only: DELETE below always works
 const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 if(t.id===req.user.id)fail(400,'You cannot follow yourself');
 // Optional body.post_id: the post/reel this follow came from (insights).
 // Written on insert only -- following again while already following keeps
 // the original attribution.
 const src=await ownPostId(req.body?.post_id,t.id);
 const x=await query('INSERT INTO follows(follower_id,following_id,source_post_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1',[req.user.id,t.id,src]);
 if(x.rows.length){ await query("INSERT INTO follow_events(id,follower_id,following_id,kind) VALUES($1,$2,$3,'follow')",[id(),req.user.id,t.id]);
  await notify(t.id,req.user.id,'follow'); } res.json({ok:true,is_following:true}); }));
/* Profile visit (insights). Body: {post_id?} -- the post the visitor tapped
   through from, dropped to NULL if it is not this profile's post. Self-visits
   never count, and the same visitor+profile+post counts at most once an hour
   (the same debounce as views), so bouncing in and out cannot inflate it. */
r.post('/users/:username/visit',auth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 if(t.id===req.user.id) return res.json({ok:true,counted:false});
 const pid=await ownPostId(req.body?.post_id,t.id);
 const recent=await query(`SELECT 1 FROM profile_visits WHERE visitor_id=$1 AND profile_user_id=$2
   AND post_id IS NOT DISTINCT FROM $3 AND created_at>now()-interval '1 hour' LIMIT 1`,[req.user.id,t.id,pid]);
 if(recent.rows.length) return res.json({ok:true,counted:false});
 await query('INSERT INTO profile_visits(id,visitor_id,profile_user_id,post_id) VALUES($1,$2,$3,$4)',[id(),req.user.id,t.id,pid]);
 res.json({ok:true,counted:true}); }));
r.delete('/users/:username/follow',auth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 const x=await query('DELETE FROM follows WHERE follower_id=$1 AND following_id=$2 RETURNING created_at',[req.user.id,t.id]);
 if(x.rows.length) await query("INSERT INTO follow_events(id,follower_id,following_id,kind,followed_at) VALUES($1,$2,$3,'unfollow',$4)",[id(),req.user.id,t.id,x.rows[0].created_at]);
 res.json({ok:true,is_following:false}); }));
for(const [name,cond] of [['followers','f.following_id=$1 AND u.id=f.follower_id'],['following','f.follower_id=$1 AND u.id=f.following_id']])
 r.get(`/users/:username/${name}`,optionalAuth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
  const {rows}=await query(`SELECT u.* FROM follows f,users u WHERE ${cond} ORDER BY f.created_at DESC`,[t.id]);
  res.json({users:rows.map(publicUser)}); }));

/* ---------- Posts & reels ---------- */
async function createMedia(req,res,kind){
 // Switches first, before the file check and well before saveMedia, so a
 // blocked upload never lands in storage. feature_reels covers a reel
 // sent to POST /posts with kind=reel too, not just POST /reels.
 const cfg=await featureOn('feature_create_posts','Creating posts is turned off');
 if(kind==='reel'&&!cfg.feature_reels) fail(403,'Reels are turned off');
 if(!req.file) fail(400,'Media file is required (form field: media)');
 const type=req.file.mimetype.startsWith('video/')?'video':'image';
 const saved=await saveMedia(req.file,kind==='reel'?'chaosgram/reels':'chaosgram/posts'); const pid=id();
 await query(`INSERT INTO posts(id,user_id,kind,media_url,media_type,caption,audio_label,storage_key,media_width,media_height) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [pid,req.user.id,kind,saved.url,type,str(req.body.caption,cfg.caption_limit),str(req.body.audio_label,120),saved.key,...mediaDims(saved,req.body)]);
 res.status(201).json({post:shapePost(await getPost(pid,req.user.id))}); }
r.post('/posts',auth,upload.single('media'),wrap((req,res)=>createMedia(req,res,req.body.kind==='reel'?'reel':'post')));
r.post('/reels',auth,upload.single('media'),wrap((req,res)=>createMedia(req,res,'reel')));
r.get('/feed',auth,wrap(async(req,res)=>{ const {limit,offset}=page(req);
 // Admin feed_mode: 'everyone' is every user's posts; 'followed' (default)
 // is own+followed, with the old empty-feed fallback so a new account
 // still sees something (flagged fallback:true).
 const everyone=(await getConfig()).feed_mode==='everyone';
 // Today's batch travels beside the ordinary feed (`daily`), first page only.
 dailyFeed.kick(); const batch=offset===0?await dailyFeed.live():null;
 const daily=batch?(await query(postSelect('WHERE p.daily_batch=$2 AND NOT p.is_hidden ORDER BY p.created_at DESC'),[req.user.id,batch])).rows:[];
 const own="AND p.source IS DISTINCT FROM 'daily_feed'";
 let {rows}=await query(postSelect(everyone
  ?`WHERE p.kind='post' AND NOT p.is_hidden ${own} ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`
  :`WHERE p.kind='post' AND NOT p.is_hidden ${own} AND (p.user_id=$1 OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id=$1)) ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`),[req.user.id,limit,offset]);
 let fallback=false;
 if(!everyone&&!rows.length&&offset===0){ fallback=true; rows=(await query(postSelect(`WHERE p.kind='post' AND NOT p.is_hidden ${own} ORDER BY p.created_at DESC LIMIT $2`),[req.user.id,limit])).rows; }
 res.json({posts:rows.map(shapePost),fallback,daily:daily.map(shapePost)}); }));
r.get('/reels',optionalAuth,wrap(async(req,res)=>{ const {limit,offset}=page(req);
 const batch=req.user?await dailyFeed.live():null; // signed in: Reels is today's batch
 if(batch){ const {rows}=await query(postSelect("WHERE p.kind='reel' AND p.daily_batch=$4 AND NOT p.is_hidden ORDER BY p.created_at DESC LIMIT $2 OFFSET $3"),[meId(req),limit,offset,batch]);
  if(rows.length||offset) return res.json({reels:rows.map(shapePost),daily:true}); }
 const {rows}=await query(postSelect(`WHERE p.kind='reel' AND NOT p.is_hidden${dailyFeed.guestFilter(req)} ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`),[meId(req),limit,offset]);
 res.json({reels:rows.map(shapePost)}); }));
r.get('/explore',optionalAuth,wrap(async(req,res)=>{
 // Admin explore_limit is both the default size and the ceiling: a phone
 // asking for less gets less, asking for more (or nothing) gets the limit.
 const cap=(await getConfig()).explore_limit, {offset}=page(req), asked=+req.query.limit;
 const limit=Number.isFinite(asked)&&asked>0?Math.min(Math.floor(asked),cap):cap;
 // Signed in with a daily batch: real daily posts first, then people's own uploads; cloned profiles stay on their profile.
 const on=!!req.user&&!!(await dailyFeed.live());
 const {rows}=await query(postSelect(on
  ?"WHERE NOT p.is_hidden AND (p.source IS NULL OR p.source='daily_feed') ORDER BY p.daily_batch DESC NULLS LAST,p.created_at DESC LIMIT $2 OFFSET $3"
  :`WHERE NOT p.is_hidden${dailyFeed.guestFilter(req)} ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`),[meId(req),limit,offset]);
 res.json({items:rows.map(shapePost)}); }));
r.get('/search',optionalAuth,wrap(async(req,res)=>{ const q='%'+str(req.query.q,60).toLowerCase()+'%';
 const users=(await query('SELECT * FROM users WHERE lower(username) LIKE $1 OR lower(display_name) LIKE $1 LIMIT 20',[q])).rows;
 const posts=(await query(postSelect('WHERE NOT p.is_hidden'+dailyFeed.guestFilter(req)+' AND (lower(p.caption) LIKE $2 OR lower(u.username) LIKE $2) ORDER BY p.created_at DESC LIMIT 30'),[meId(req),q])).rows;
 res.json({users:users.map(publicUser),posts:posts.map(shapePost)}); }));
r.get('/users/:username/posts',optionalAuth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 const kind=req.query.kind; const {limit,offset}=page(req);
 const cl=(t.ig_clone_active?" AND p.source='ig_clone'":'')+dailyFeed.guestFilter(req); // active clone: its posts only (own uploads stay in the database)
 const {rows}=kind?await query(postSelect('WHERE p.user_id=$2 AND p.kind=$3 AND NOT p.is_hidden'+cl+' ORDER BY p.created_at DESC LIMIT $4 OFFSET $5'),[meId(req),t.id,kind,limit,offset])
  :await query(postSelect('WHERE p.user_id=$2 AND NOT p.is_hidden'+cl+' ORDER BY p.created_at DESC LIMIT $3 OFFSET $4'),[meId(req),t.id,limit,offset]);
 res.json({posts:rows.map(shapePost)}); }));
r.get('/users/:username/reels',optionalAuth,wrap(async(req,res)=>{ req.query.kind='reel';
 const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 const {rows}=await query(postSelect(`WHERE p.user_id=$2 AND p.kind='reel' AND NOT p.is_hidden${t.ig_clone_active?" AND p.source='ig_clone'":''}${dailyFeed.guestFilter(req)} ORDER BY p.created_at DESC`),[meId(req),t.id]);
 res.json({reels:rows.map(shapePost)}); }));
r.get('/users/:username/reposts',optionalAuth,wrap(async(req,res)=>{ const t=await userByUsername(req.params.username); if(!t)fail(404,'User not found');
 const {limit,offset}=page(req);
 const {rows}=await query(postSelect('JOIN reposts rp ON rp.post_id=p.id AND rp.user_id=$2 WHERE NOT p.is_hidden ORDER BY rp.created_at DESC LIMIT $3 OFFSET $4'),[meId(req),t.id,limit,offset]);
 const posts=rows.map(shapePost); res.json({posts,reposts:posts}); })); // same list under both keys
// Reading a post no longer counts a view: this GET is anonymous and is also
// called for images/details, so bumping here (as it used to) inflated the
// number on every open. Views are registered only by POST /posts/:id/view.
r.get('/posts/:id',optionalAuth,wrap(async(req,res)=>{ const p=await getPost(req.params.id,meId(req)); if(!p||(p.is_hidden&&p.user_id!==meId(req))||(!req.user&&p.source==='daily_feed'))fail(404,'Post not found'); // admin-hidden: owner only
 res.json({post:shapePost(p)}); }));
r.delete('/posts/:id',auth,wrap(async(req,res)=>{ const x=await query('DELETE FROM posts WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.id]);
 if(!x.rows.length)fail(404,'Post not found or not yours'); res.json({ok:true}); }));

/* Likes / saves / comments */
r.post('/posts/:id/like',auth,wrap(async(req,res)=>{ await featureOn('feature_likes','Likes are turned off');
 const p=await getPost(req.params.id); if(!p)fail(404,'Post not found');
 // Optional body.video_progress (0..1): where in the video the like happened,
 // for insights. Clamped, NULL when the client does not know (photo, grid),
 // and written on insert only -- a repeat like keeps the first position.
 const x=await query('INSERT INTO likes(user_id,post_id,video_progress) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1',
  [req.user.id,p.id,progressOrNull(req.body?.video_progress)]);
 if(x.rows.length)await notify(p.user_id,req.user.id,'like',p.id);
 res.json({ok:true,liked_by_me:true,likes_count:(await getPost(p.id,req.user.id)).likes_count}); }));
r.delete('/posts/:id/like',auth,wrap(async(req,res)=>{ await query('DELETE FROM likes WHERE user_id=$1 AND post_id=$2',[req.user.id,req.params.id]);
 const p=await getPost(req.params.id,req.user.id); res.json({ok:true,liked_by_me:false,likes_count:p?p.likes_count:0}); }));
r.post('/posts/:id/save',auth,wrap(async(req,res)=>{ await featureOn('feature_saves','Saves are turned off');
 if(!await getPost(req.params.id))fail(404,'Post not found');
 await query('INSERT INTO saves(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[req.user.id,req.params.id]); res.json({ok:true,saved_by_me:true}); }));
r.delete('/posts/:id/save',auth,wrap(async(req,res)=>{ await query('DELETE FROM saves WHERE user_id=$1 AND post_id=$2',[req.user.id,req.params.id]); res.json({ok:true,saved_by_me:false}); }));
/* Professional dashboard: REAL totals for the signed-in user's own posts.
   views_30d counts post_views rows touched in the last 30 days -- that table
   holds one row per viewer+post (last counted view), so this is distinct
   viewer/post views in 30 days, not repeat hourly views. views_total is the
   full posts.view_count sum. These fields are unchanged (profile card).
   Dashboard page (2026-12-21): ?days=7|30|90 (anything else = 30) adds a
   `period` object. A period is whole UTC calendar days, today included
   (30 days = 20 Nov..19 Dec, as in Ammar's reference), and the previous
   period is the same number of days right before it.
   - views / views_prev / daily: post_view_events on own posts (one row per
     counted view, hourly debounce; tracking began 2026-12-20, so earlier
     days are honestly 0, never back-filled). daily is every day of the
     period, zeros included, so the chart needs no guessing.
   - followers: current count. followers_at_start: follow rows that already
     existed before the period. new_followers: rows created in it.
     Unfollows DELETE the row and are not tracked anywhere, so "net" can
     only be new follows and the at-start count cannot see people who left;
     the app says exactly that instead of inventing a negative. */
r.get('/me/dashboard',auth,wrap(async(req,res)=>{
 const days=[7,30,90].includes(+req.query.days)?+req.query.days:30;
 const tz=Math.max(-840,Math.min(840,Math.round(+req.query.tz)||0)); // client getTimezoneOffset()
 const minPeople=(await getConfig()).insights_min_people; // audience privacy floor, never under 3
 const {rows}=await query(`
 SELECT (SELECT count(*) FROM post_views v JOIN posts p ON p.id=v.post_id
          WHERE p.user_id=$1 AND v.viewed_at>=now()-interval '30 days')::int views_30d,
  COALESCE((SELECT sum(view_count) FROM posts WHERE user_id=$1),0)::bigint views_total,
  (SELECT count(*) FROM posts WHERE user_id=$1)::int posts,
  (SELECT count(*) FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.user_id=$1)::int likes,
  (SELECT count(*) FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.user_id=$1)::int comments,
  (SELECT count(*) FROM follows WHERE following_id=$1)::int followers,
  (CURRENT_DATE-($2::int-1))::text start_date,
  CURRENT_DATE::text end_date,
  (CURRENT_DATE-$2::int)::text vs_date,
  (SELECT count(*) FROM post_view_events e JOIN posts p ON p.id=e.post_id
    WHERE p.user_id=$1 AND e.created_at>=CURRENT_DATE-($2::int-1))::int period_views,
  (SELECT count(*) FROM post_view_events e JOIN posts p ON p.id=e.post_id
    WHERE p.user_id=$1 AND e.created_at>=CURRENT_DATE-(2*$2::int-1)
      AND e.created_at<CURRENT_DATE-($2::int-1))::int period_views_prev,
  (SELECT count(*) FROM follows WHERE following_id=$1
    AND created_at<CURRENT_DATE-($2::int-1))::int followers_at_start,
  (SELECT count(*) FROM follows WHERE following_id=$1
    AND created_at>=CURRENT_DATE-($2::int-1))::int new_followers`,[req.user.id,days]);
 const dailyRows=(await query(`
  SELECT to_char(date_trunc('day',e.created_at),'YYYY-MM-DD') date,count(*)::int views
  FROM post_view_events e JOIN posts p ON p.id=e.post_id
  WHERE p.user_id=$1 AND e.created_at>=CURRENT_DATE-($2::int-1)
  GROUP BY 1 ORDER BY 1`,[req.user.id,days])).rows;
 const d=rows[0]||{};
 const byDate={}; dailyRows.forEach(x=>{ byDate[x.date]=+x.views||0; });
 const daily=[]; const start=new Date((d.start_date||'')+'T00:00:00Z');
 for(let i=0;i<days;i++){ const t=new Date(start.getTime()+i*864e5).toISOString().slice(0,10);
  daily.push({date:t,views:byDate[t]||0}); }
 const period={days,start_date:d.start_date,end_date:d.end_date,vs_date:d.vs_date,
  views:+d.period_views||0,views_prev:+d.period_views_prev||0,daily,
  followers:+d.followers||0,followers_at_start:+d.followers_at_start||0,
  new_followers:+d.new_followers||0};
 ['start_date','end_date','vs_date','period_views','period_views_prev','followers_at_start','new_followers']
  .forEach(k=>delete d[k]);
 Object.keys(d).forEach(k=>d[k]=+d[k]||0);
 /* Performance + Content (WA0041/47/51/42): one view-event stream, posts,
    reels and stories together (story tracking from 007, so stories are 0
    before it). This stream also re-states period views/daily, so Home and
    Performance can never disagree. Interactions are the real rows created
    in the period (likes/comments/reposts/saves + share events from 007);
    their follower split is the CURRENT follow relationship, because those
    tables keep no snapshot. Stories have no like/comment system and there
    is no live video, so those bars are honestly 0. Content = own posts and
    reels created in the period, with each post's real totals. */
 const EV=`WITH ev AS (
   SELECT e.created_at,e.user_id,e.is_follower,p.kind FROM post_view_events e
     JOIN posts p ON p.id=e.post_id WHERE p.user_id=$1
   UNION ALL
   SELECT created_at,user_id,is_follower,'story' FROM story_view_events WHERE owner_id=$1)`;
 const m=(await query(EV+`
  SELECT
   count(*) FILTER (WHERE created_at>=CURRENT_DATE-($2::int-1))::int views,
   count(*) FILTER (WHERE created_at>=CURRENT_DATE-(2*$2::int-1) AND created_at<CURRENT_DATE-($2::int-1))::int views_prev,
   count(DISTINCT user_id) FILTER (WHERE created_at>=CURRENT_DATE-($2::int-1))::int viewers,
   count(DISTINCT user_id) FILTER (WHERE created_at>=CURRENT_DATE-(2*$2::int-1) AND created_at<CURRENT_DATE-($2::int-1))::int viewers_prev,
   count(*) FILTER (WHERE is_follower AND created_at>=CURRENT_DATE-($2::int-1))::int follower_views,
   count(*) FILTER (WHERE is_follower AND created_at>=CURRENT_DATE-(2*$2::int-1) AND created_at<CURRENT_DATE-($2::int-1))::int follower_views_prev,
   count(*) FILTER (WHERE NOT is_follower AND created_at>=CURRENT_DATE-($2::int-1))::int non_follower_views,
   count(*) FILTER (WHERE NOT is_follower AND created_at>=CURRENT_DATE-(2*$2::int-1) AND created_at<CURRENT_DATE-($2::int-1))::int non_follower_views_prev
  FROM ev`,[req.user.id,days])).rows[0]||{};
 Object.keys(m).forEach(k=>m[k]=+m[k]||0);
 period.views=m.views; period.views_prev=m.views_prev;
 const evDaily=(await query(EV+`
  SELECT to_char(date_trunc('day',created_at),'YYYY-MM-DD') date,count(*)::int views,
   count(DISTINCT user_id)::int viewers,
   count(*) FILTER (WHERE is_follower)::int follower_views,
   count(*) FILTER (WHERE NOT is_follower)::int non_follower_views
  FROM ev WHERE created_at>=CURRENT_DATE-($2::int-1) GROUP BY 1`,[req.user.id,days])).rows;
 const evBy={}; evDaily.forEach(x=>{ evBy[x.date]=x; });
 period.daily=period.daily.map(x=>{ const e=evBy[x.date]||{};
  return {date:x.date,views:+e.views||0,viewers:+e.viewers||0,
   follower_views:+e.follower_views||0,non_follower_views:+e.non_follower_views||0}; });
 const typeRows=(await query(EV+`
  SELECT kind,count(*) FILTER (WHERE is_follower)::int followers,
   count(*) FILTER (WHERE NOT is_follower)::int non_followers
  FROM ev WHERE created_at>=CURRENT_DATE-($2::int-1) GROUP BY kind`,[req.user.id,days])).rows;
 const byType={story:{followers:0,non_followers:0},post:{followers:0,non_followers:0},
  reel:{followers:0,non_followers:0},live:{followers:0,non_followers:0}};
 typeRows.forEach(x=>{ if(byType[x.kind]) byType[x.kind]={followers:+x.followers||0,non_followers:+x.non_followers||0}; });
 const interRows=(await query(`
  WITH ia AS (
   SELECT 'likes' t,l.user_id actor,p.kind,l.created_at FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.user_id=$1
   UNION ALL SELECT 'comments',c.user_id,p.kind,c.created_at FROM comments c JOIN posts p ON p.id=c.post_id WHERE p.user_id=$1
   UNION ALL SELECT 'reposts',x.user_id,p.kind,x.created_at FROM reposts x JOIN posts p ON p.id=x.post_id WHERE p.user_id=$1
   UNION ALL SELECT 'saves',x.user_id,p.kind,x.created_at FROM saves x JOIN posts p ON p.id=x.post_id WHERE p.user_id=$1
   UNION ALL SELECT 'shares',x.user_id,p.kind,x.created_at FROM post_share_events x JOIN posts p ON p.id=x.post_id WHERE p.user_id=$1)
  SELECT t,kind,
   count(*) FILTER (WHERE EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=ia.actor AND f.following_id=$1))::int followers,
   count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id=ia.actor AND f.following_id=$1))::int non_followers
  FROM ia WHERE created_at>=CURRENT_DATE-($2::int-1) GROUP BY t,kind`,[req.user.id,days])).rows;
 const interactions={};
 ['all','likes','comments','reposts','shares','saves'].forEach(t=>{
  interactions[t]={story:{followers:0,non_followers:0},post:{followers:0,non_followers:0},
   reel:{followers:0,non_followers:0},live:{followers:0,non_followers:0}}; });
 interRows.forEach(x=>{ [x.t,'all'].forEach(t=>{ const o=interactions[t]&&interactions[t][x.kind];
  if(o){ o.followers+=+x.followers||0; o.non_followers+=+x.non_followers||0; } }); });
 const visits=(await query(`SELECT count(*)::int n FROM profile_visits
  WHERE profile_user_id=$1 AND created_at>=CURRENT_DATE-($2::int-1)`,[req.user.id,days])).rows[0];
 period.metrics=m; period.views_by_type=byType; period.interactions=interactions;
 period.profile_activity={profile_visits:+(visits&&visits.n)||0,bio_link_taps:0,business_address_taps:0};
 /* Content page: every visible post of the profile (the active clone's posts
    while one is active, same rule as the profile grid), not only this
    period's -- the page filters by date itself. Counts include the fetched
    public ones (ext_*), and a number the owner corrected in that video's
    insights editor wins, so ranking follows the corrected figure. */
 const cloneOn=(await query('SELECT ig_clone_active FROM users WHERE id=$1',[req.user.id])).rows[0]?.ig_clone_active;
 d.content=(await query(`
  SELECT p.id,p.kind,p.media_url,p.media_type,p.thumbnail_url,p.caption,p.created_at,
   p.view_count::bigint views,c.data custom,c.thumb_url custom_thumb,
   (SELECT count(DISTINCT user_id) FROM post_views WHERE post_id=p.id)::int viewers,
   (SELECT count(*) FROM follows WHERE source_post_id=p.id)::int follows,
   (SELECT count(*) FROM likes WHERE post_id=p.id)+p.ext_likes likes,
   (SELECT count(*) FROM comments WHERE post_id=p.id)+p.ext_comments comments,
   (SELECT count(*) FROM reposts WHERE post_id=p.id)::int reposts,
   p.shares_count shares,
   (SELECT count(*) FROM saves WHERE post_id=p.id)::int saves
  FROM posts p LEFT JOIN post_insights_custom c ON c.post_id=p.id
  WHERE p.user_id=$1 AND NOT p.is_hidden${cloneOn?" AND p.source='ig_clone'":''}
  ORDER BY p.created_at DESC LIMIT 500`,[req.user.id])).rows
  .map(x=>{ const o={id:x.id,kind:x.kind,media_url:x.media_url,media_type:x.media_type,
    thumbnail_url:x.custom_thumb||x.thumbnail_url||null,caption:x.caption,
    created_at:x.created_at instanceof Date?x.created_at.toISOString():x.created_at};
   for(const k of ['views','viewers','follows','likes','comments','reposts','shares','saves'])
    o[k]=+(x.custom?.[k]??x[k])||0;
   return o; });
 /* Audience: follows = rows begun in the period plus people who began AND
    left in it (their row is gone, the unfollow event remembers); unfollows
    are events only (tracking from 008, earlier losses are honestly unknown).
    Demographics are the CURRENT followers' optional fields, each dimension
    withheld under insights_min_people (at least 3), aggregates only. Active times are follower view
    events in the period, shifted to the phone's timezone. */
 const fe=(await query(`
  SELECT
   ((SELECT count(*) FROM follows WHERE following_id=$1 AND created_at>=CURRENT_DATE-($2::int-1))
    +(SELECT count(*) FROM follow_events WHERE following_id=$1 AND kind='unfollow'
        AND followed_at>=CURRENT_DATE-($2::int-1)))::int follows,
   (SELECT count(*) FROM follow_events WHERE following_id=$1 AND kind='unfollow'
      AND created_at>=CURRENT_DATE-($2::int-1))::int unfollows`,[req.user.id,days])).rows[0]||{};
 const feDaily=(await query(`
  SELECT date,sum(f)::int follows,sum(u)::int unfollows FROM (
   SELECT to_char(date_trunc('day',created_at),'YYYY-MM-DD') date,1 f,0 u FROM follows
    WHERE following_id=$1 AND created_at>=CURRENT_DATE-($2::int-1)
   UNION ALL SELECT to_char(date_trunc('day',followed_at),'YYYY-MM-DD'),1,0 FROM follow_events
    WHERE following_id=$1 AND kind='unfollow' AND followed_at>=CURRENT_DATE-($2::int-1)
   UNION ALL SELECT to_char(date_trunc('day',created_at),'YYYY-MM-DD'),0,1 FROM follow_events
    WHERE following_id=$1 AND kind='unfollow' AND created_at>=CURRENT_DATE-($2::int-1)) x
  GROUP BY date`,[req.user.id,days])).rows;
 const feBy={}; feDaily.forEach(x=>{ feBy[x.date]=x; });
 let running=+d.followers||0;
 const audDaily=period.daily.map(x=>({date:x.date,
   follows:+(feBy[x.date]||{}).follows||0,unfollows:+(feBy[x.date]||{}).unfollows||0,followers:0,net:0}));
 for(let i=audDaily.length-1;i>=0;i--){ audDaily[i].followers=running;
  audDaily[i].net=audDaily[i].follows-audDaily[i].unfollows; running-=audDaily[i].net; }
 const demoRows=(await query(`SELECT u.birth_year,u.gender,u.country,u.city,u.language
  FROM follows f JOIN users u ON u.id=f.follower_id WHERE f.following_id=$1`,[req.user.id])).rows;
 function topOf(key){ const rows=demoRows.filter(x=>x[key]); if(rows.length<minPeople) return {sample:rows.length,items:[]};
  const c={}; rows.forEach(x=>{ const k=String(x[key]).trim(); c[k]=(c[k]||0)+1; });
  return {sample:rows.length,items:Object.keys(c).map(k=>({name:k,count:c[k],
   percent:c[k]/rows.length*100})).sort((a,b)=>b.count-a.count).slice(0,5)}; }
 const gRows=demoRows.filter(x=>x.gender==='woman'||x.gender==='man');
 const gender=gRows.length<minPeople?{sample:gRows.length,women:0,men:0}
  :{sample:gRows.length,
    women:gRows.filter(x=>x.gender==='woman').length/gRows.length*100,
    men:gRows.filter(x=>x.gender==='man').length/gRows.length*100};
 const buckets=[[13,17],[18,24],[25,34],[35,44],[45,54],[55,64],[65,999]];
 const aRows=gRows.filter(x=>x.birth_year);
 const age={sample:aRows.length,items:aRows.length<minPeople?[]:buckets.map(b=>{
   const inB=aRows.filter(x=>{ const a=new Date().getFullYear()-x.birth_year; return a>=b[0]&&a<=b[1]; });
   return {label:b[1]>200?'65+':b[0]+'-'+b[1],
    women:inB.filter(x=>x.gender==='woman').length/aRows.length*100,
    men:inB.filter(x=>x.gender==='man').length/aRows.length*100,
    percent:inB.length/aRows.length*100}; })};
 const actRows=(await query(EV+`
  SELECT extract(dow FROM created_at-make_interval(mins=>$3::int))::int dow,
   (extract(hour FROM created_at-make_interval(mins=>$3::int))::int/3) bucket,count(*)::int n
  FROM ev WHERE is_follower AND created_at>=CURRENT_DATE-($2::int-1) GROUP BY 1,2`,
  [req.user.id,days,tz])).rows;
 const active=Array.from({length:7},()=>Array(8).fill(0));
 actRows.forEach(x=>{ if(active[x.dow]) active[x.dow][Math.min(7,+x.bucket)]=+x.n||0; });
 period.audience={follows:+fe.follows||0,unfollows:+fe.unfollows||0,
  net:(+fe.follows||0)-(+fe.unfollows||0),daily:audDaily,gender,age,
  countries:topOf('country'),cities:topOf('city'),languages:topOf('language'),active};
 period.custom=await dashboardCustom(req.user.id,days);
 d.period=period;
 res.json({dashboard:d}); }));
r.get('/me/saved',auth,wrap(async(req,res)=>{ const {rows}=await query(postSelect('JOIN saves sv ON sv.post_id=p.id AND sv.user_id=$1 WHERE NOT p.is_hidden ORDER BY sv.created_at DESC'),[req.user.id]);
 res.json({posts:rows.map(shapePost)}); }));
/* Reposts / shares (posts and reels alike). Reposting your own post is allowed;
   notify() already skips self-notifications. Like likes, POST is idempotent
   (a repeat neither double-counts nor re-notifies) and DELETE is tolerant of
   a post that is already gone. Shares are a plain counter: every call counts. */
r.post('/posts/:id/repost',auth,wrap(async(req,res)=>{ await featureOn('feature_reposts','Reposts are turned off');
 const p=await getPost(req.params.id); if(!p)fail(404,'Post not found');
 const x=await query('INSERT INTO reposts(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING 1',[req.user.id,p.id]);
 if(x.rows.length)await notify(p.user_id,req.user.id,'repost',p.id);
 res.json({ok:true,reposted_by_me:true,reposts_count:(await getPost(p.id,req.user.id)).reposts_count}); }));
r.delete('/posts/:id/repost',auth,wrap(async(req,res)=>{ await query('DELETE FROM reposts WHERE user_id=$1 AND post_id=$2',[req.user.id,req.params.id]);
 const p=await getPost(req.params.id,req.user.id); res.json({ok:true,reposted_by_me:false,reposts_count:p?p.reposts_count:0}); }));
r.post('/posts/:id/share',auth,wrap(async(req,res)=>{
 await featureOn('feature_shares','Shares are turned off');
 const x=await query('UPDATE posts SET shares_count=shares_count+1 WHERE id=$1 RETURNING shares_count',[req.params.id]); // atomic increment
 if(!x.rows.length)fail(404,'Post not found');
 await query('INSERT INTO post_share_events(id,post_id,user_id) VALUES($1,$2,$3)',[id(),req.params.id,req.user.id]);
 res.json({ok:true,shares_count:+x.rows[0].shares_count}); }));
/* View counts. The frontend calls this when a video/reel actually starts
   playing on screen, or when a photo post is opened in detail (Ammar,
   2026-12-20: Search shows views on posts AND reels). Auth required,
   every media type, and debounced per viewer+post: the same person counts at most
   once an hour. The upsert below is the whole debounce, atomically -- insert
   the first view, or refresh viewed_at only if the last counted view is an
   hour old; a row comes back exactly when this call counts, so concurrent
   calls cannot double-count either. No fake numbers: posts.view_count moves
   only here. Own posts count too, under the same hourly debounce. */
/* Body: {source?} -- the page it played/opened on (reels, explore, profile,
   home, posts, detail; anything else is 'unknown'). A post_view_events row
   is written ONLY when the view counts, so events and view_count increments
   stay 1:1, with is_follower snapshotted now (postSelect's is_following for
   this viewer; the author's own view is included as a non-follower, since
   nobody can follow themselves). The response is unchanged. */
r.post('/posts/:id/view',auth,wrap(async(req,res)=>{ const p=await getPost(req.params.id,req.user.id); if(!p)fail(404,'Post not found');
 const x=await query(`INSERT INTO post_views(user_id,post_id) VALUES($1,$2)
   ON CONFLICT (user_id,post_id) DO UPDATE SET viewed_at=now()
   WHERE post_views.viewed_at<=now()-interval '1 hour' RETURNING 1`,[req.user.id,p.id]);
 let count=+p.view_count;
 if(x.rows.length){ const u=await query('UPDATE posts SET view_count=view_count+1 WHERE id=$1 RETURNING view_count',[p.id]);
   count=u.rows.length?+u.rows[0].view_count:count+1;
   if(u.rows.length) await query('INSERT INTO post_view_events(id,post_id,user_id,source,is_follower) VALUES($1,$2,$3,$4,$5)',
    [id(),p.id,req.user.id,viewSource(req.body?.source),!!p.is_following]); }
 res.json({ok:true,counted:!!x.rows.length,views_count:count,view_count:count}); }));
/* Watch session report. Body: {session_id, watched_seconds, max_progress,
   duration_seconds, source} -- cumulative seconds actually playing and the
   furthest point reached (0..1). The player may report the same session_id
   as often as it likes; each report upserts that one row. watched_seconds
   and max_progress only ever move forward (GREATEST), so a late/out-of-order
   report cannot shrink a session, and a 0 duration never erases a known one.
   A session_id already owned by another user/post is a 409, never an update
   of somebody else's session. */
r.post('/posts/:id/watch',auth,wrap(async(req,res)=>{
 const sid=String(req.body?.session_id??'').trim();
 if(!sid||sid.length>128) fail(400,'session_id is required (max 128 characters)');
 const p=(await query('SELECT id FROM posts WHERE id=$1',[req.params.id])).rows[0]; if(!p)fail(404,'Post not found');
 const x=await query(`INSERT INTO post_watch_sessions(id,post_id,user_id,source,watched_seconds,max_progress,duration_seconds)
   VALUES($1,$2,$3,$4,$5,$6,$7)
   ON CONFLICT (id) DO UPDATE SET
    watched_seconds=GREATEST(post_watch_sessions.watched_seconds,EXCLUDED.watched_seconds),
    max_progress=GREATEST(post_watch_sessions.max_progress,EXCLUDED.max_progress),
    duration_seconds=CASE WHEN EXCLUDED.duration_seconds>0 THEN EXCLUDED.duration_seconds
                          ELSE post_watch_sessions.duration_seconds END,
    source=CASE WHEN post_watch_sessions.source='unknown' THEN EXCLUDED.source
                ELSE post_watch_sessions.source END,
    updated_at=now()
   WHERE post_watch_sessions.user_id=EXCLUDED.user_id AND post_watch_sessions.post_id=EXCLUDED.post_id
   RETURNING id`,
  [sid,p.id,req.user.id,viewSource(req.body?.source),clampNum(req.body?.watched_seconds,86400),
   clampNum(req.body?.max_progress,1),clampNum(req.body?.duration_seconds,86400)]);
 if(!x.rows.length) fail(409,'session_id already belongs to another session');
 res.json({ok:true}); }));
/* Audience aggregates over a post's distinct viewers (post_views), from the
   optional demographics those viewers declared themselves. Aggregates ONLY --
   no individual ever leaves this function -- and a dimension is withheld
   entirely (empty array, just its sample size) until insights_min_people
   viewers (admin-set, never under 3 -- see admin.js)
   supplied it, so a post seen by two friends cannot be read backwards into
   "who are they". 'prefer_not' and missing values count toward no gender
   sample; under-13 birth years count toward no age sample. Age is by year
   alone (this year - birth_year), the honest precision of what was asked.
   Country is free text, so it is grouped case-insensitively and the top 5
   are returned. */
async function audienceFor(postId){
 const minPeople=(await getConfig()).insights_min_people;
 const rows=(await query(`SELECT u.birth_year,u.gender,u.country FROM post_views v
   JOIN users u ON u.id=v.user_id WHERE v.post_id=$1`,[postId])).rows;
 const year=new Date().getFullYear();
 const buckets=[['13-17',13,17],['18-24',18,24],['25-34',25,34],['35-44',35,44],
  ['45-54',45,54],['55-64',55,64],['65+',65,Infinity]];
 const ageCounts=buckets.map(()=>0),countries=new Map(),genders={woman:0,man:0,other:0};
 let age_sample=0,country_sample=0,gender_sample=0;
 for(const u of rows){
  if(u.birth_year!=null){ const age=year-+u.birth_year;
   const i=buckets.findIndex(([,lo,hi])=>age>=lo&&age<=hi);
   if(i>=0){ ageCounts[i]++; age_sample++; } }
  if(u.country){ country_sample++; const k=u.country.toLowerCase();
   const e=countries.get(k)||{label:u.country,count:0}; e.count++; countries.set(k,e); }
  if(Object.hasOwn(genders,u.gender)){ genders[u.gender]++; gender_sample++; } }
 return {sample:rows.length,
  age:age_sample>=minPeople?buckets.map(([label],i)=>({label,count:ageCounts[i]})):[], age_sample,
  country:country_sample>=minPeople?[...countries.values()]
   .sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label)).slice(0,5):[], country_sample,
  gender:gender_sample>=minPeople?[{label:'Women',count:genders.woman},{label:'Men',count:genders.man},
   {label:'Other',count:genders.other}]:[], gender_sample}; }
/* Insights for ONE of the signed-in user's own posts/reels. Someone else's
   post and a post that does not exist are the same 404, so this leaks
   nothing about other people's numbers. Every figure is tracked data:
   views is the all-time posts.view_count, while view_events/sources/the
   follower split only cover views since migration 006 -- legacy_views is
   the honest remainder (views counted before event tracking, whose page and
   time nobody recorded), never back-filled with invented events.
   retention[i] = % of watch sessions that reached at least i/20 of the
   video (21 points, 0%..100%, so [0] is 100 whenever a session exists);
   [] when nothing has been watched yet. skip_rate = % of sessions that
   watched under 3 seconds. like_events carry the like's video position
   when the client knew it, else progress:null. Rates the UI derives
   (likes/views etc.) are deliberately left to the frontend. Event lists are
   capped at the first 5000; every total beside them is uncapped. */
r.get('/posts/:id/insights',auth,wrap(async(req,res)=>{ const p=await getPost(req.params.id,req.user.id);
 if(!p||p.user_id!==req.user.id) fail(404,'Post not found');
 const iso=v=>v instanceof Date?v.toISOString():v, r1=n=>Math.round(n*10)/10;
 const totals=(await query(`SELECT
   (SELECT count(DISTINCT user_id) FROM post_views WHERE post_id=$1)::int viewers,
   (SELECT count(*) FROM follows WHERE source_post_id=$1)::int follows,
   (SELECT count(*) FROM profile_visits WHERE post_id=$1)::int profile_visits,
   (SELECT count(*) FROM post_view_events WHERE post_id=$1)::int events,
   (SELECT count(*) FROM post_view_events WHERE post_id=$1 AND is_follower)::int follower_views,
   (SELECT count(*) FROM post_watch_sessions WHERE post_id=$1)::int watch_sessions,
   (SELECT count(*) FROM post_watch_sessions WHERE post_id=$1 AND watched_seconds<3)::int skips,
   COALESCE((SELECT avg(watched_seconds) FROM post_watch_sessions WHERE post_id=$1),0) avg_watch_seconds,
   COALESCE((SELECT max(duration_seconds) FROM post_watch_sessions WHERE post_id=$1),0) duration_seconds`,
  [p.id])).rows[0];
 const view_events=(await query(`SELECT created_at,source,is_follower FROM post_view_events
   WHERE post_id=$1 ORDER BY created_at,id LIMIT 5000`,[p.id])).rows
  .map(e=>({at:iso(e.created_at),source:e.source,is_follower:!!e.is_follower}));
 const sources=(await query(`SELECT source,count(*)::int count FROM post_view_events
   WHERE post_id=$1 GROUP BY source ORDER BY count DESC,source`,[p.id])).rows
  .map(s=>({source:s.source,count:+s.count}));
 const like_events=(await query(`SELECT created_at,video_progress FROM likes
   WHERE post_id=$1 ORDER BY created_at,user_id LIMIT 5000`,[p.id])).rows
  .map(l=>({at:iso(l.created_at),progress:l.video_progress==null?null:+l.video_progress}));
 const sessions=+totals.watch_sessions;
 const retention=sessions?(await query(`SELECT i,count(s.id)::int cnt FROM generate_series(0,20) i
    LEFT JOIN post_watch_sessions s ON s.post_id=$1 AND s.max_progress>=i/20.0
    GROUP BY i ORDER BY i`,[p.id])).rows.map(x=>r1(+x.cnt/sessions*100)):[];
 const views=+(p.view_count||0);
 res.json({insights:{
  post:shapePost(p), views, viewers:+totals.viewers,
  avg_watch_seconds:Math.round(+totals.avg_watch_seconds*100)/100, watch_sessions:sessions,
  follows:+totals.follows, profile_visits:+totals.profile_visits,
  likes:+p.likes_count, comments:+p.comments_count, reposts:+p.reposts_count,
  shares:+(p.shares_count||0), saves:+p.saves_count,
  created_at:iso(p.created_at), view_events,
  legacy_views:Math.max(0,views-+totals.events), sources,
  follower_views:+totals.follower_views, non_follower_views:+totals.events-+totals.follower_views,
  retention, skip_rate:sessions?r1(+totals.skips/sessions*100):0,
  like_events, duration_seconds:+totals.duration_seconds,
  audience:await audienceFor(p.id), custom:await customFor(p.id) }}); }));
/* Insights editor (012). The owner's hand-entered numbers, stored apart
   from the tracked data. Whitelisted shape only: unknown keys are dropped,
   numbers must be finite 0..1e12 (rounded to 2 places), series are <=200
   points, lists <=40 rows of {label<=60, value}, labels <=40 chars. */
const INS_NUMS=['likes','comments','reposts','shares','saves','views','viewers','avg_watch_seconds','follows',
 'profile_visits','follower_pct','non_follower_pct','skip_rate','share_rate','like_rate','save_rate',
 'repost_rate','comment_rate','duration_seconds'];
const INS_SERIES=['views_all','views_followers','views_non','retention','like_curve'];
const INS_LISTS=['sources','age','country','gender'];
function insNum(v){ const n=typeof v==='number'?v:typeof v==='string'&&v.trim()?Number(v):NaN;
 if(!Number.isFinite(n)||n<0||n>1e12) return null; return Math.round(n*100)/100; }
function sanitizeInsights(d){
 if(!d||typeof d!=='object'||Array.isArray(d)) fail(400,'data must be an object');
 const out={};
 for(const k of INS_NUMS) if(d[k]!==undefined&&d[k]!==null&&d[k]!==''){ const n=insNum(d[k]);
  if(n===null) fail(400,`${k} must be a number from 0 to 1000000000000`); out[k]=n; }
 for(const k of INS_SERIES) if(d[k]!==undefined){ if(!Array.isArray(d[k])||d[k].length>200) fail(400,`${k} must be a list of up to 200 numbers`);
  out[k]=d[k].map(v=>{ const n=insNum(v); if(n===null) fail(400,`${k} has a value that is not a number`); return n; }); }
 for(const k of INS_LISTS) if(d[k]!==undefined){ if(!Array.isArray(d[k])||d[k].length>40) fail(400,`${k} must be a list of up to 40 rows`);
  out[k]=d[k].map(row=>{ if(!row||typeof row!=='object') fail(400,`${k} rows need a label and a value`);
   const label=String(row.label??'').trim().slice(0,60), value=insNum(row.value);
   if(!label) fail(400,`Every ${k} row needs a label`); if(value===null) fail(400,`${k} "${label}" needs a number`);
   return {label,value}; }); }
 if(d.labels!==undefined){ if(!d.labels||typeof d.labels!=='object'||Array.isArray(d.labels)) fail(400,'labels must be an object');
  const L={}; for(const [k,v] of Object.entries(d.labels).slice(0,30)) if(/^[a-z0-9_]{1,30}$/.test(k)) L[k]=String(v??'').trim().slice(0,40);
  out.labels=L; }
 return out; }
async function ownPostOr404(req){ const p=(await query('SELECT id,user_id FROM posts WHERE id=$1',[req.params.id])).rows[0];
 if(!p||p.user_id!==req.user.id) fail(404,'Post not found'); return p; }
async function customFor(postId){ const c=(await query('SELECT data,thumb_url,updated_at FROM post_insights_custom WHERE post_id=$1',[postId])).rows[0];
 return c?{data:c.data||{},thumb_url:c.thumb_url||null,updated_at:c.updated_at instanceof Date?c.updated_at.toISOString():c.updated_at}:null; }
r.get('/posts/:id/insights/custom',auth,wrap(async(req,res)=>{ const p=await ownPostOr404(req); res.json({custom:await customFor(p.id)}); }));
r.put('/posts/:id/insights/custom',auth,wrap(async(req,res)=>{ const p=await ownPostOr404(req);
 const data=sanitizeInsights(req.body?.data);
 const cur=(await query('SELECT thumb_url FROM post_insights_custom WHERE post_id=$1',[p.id])).rows[0];
 const thumb=req.body?.thumb_url===null?null:(cur?cur.thumb_url:null);
 await query(`INSERT INTO post_insights_custom(post_id,user_id,data,thumb_url,updated_at) VALUES($1,$2,$3::jsonb,$4,now())
  ON CONFLICT(post_id) DO UPDATE SET data=EXCLUDED.data,thumb_url=EXCLUDED.thumb_url,updated_at=now()`,[p.id,req.user.id,JSON.stringify(data),thumb]);
 await query('INSERT INTO post_insights_custom_history(id,post_id,user_id,data,thumb_url) VALUES($1,$2,$3,$4::jsonb,$5)',[id(),p.id,req.user.id,JSON.stringify(data),thumb]);
 res.json({custom:await customFor(p.id)}); }));
r.post('/posts/:id/insights/thumbnail',auth,upload.single('media'),wrap(async(req,res)=>{ const p=await ownPostOr404(req);
 if(!req.file) fail(400,'Image file required'); if(!req.file.mimetype.startsWith('image/')) fail(400,'Thumbnail must be an image');
 const s=await saveMedia(req.file,'chaosgram/thumbs');
 await query(`INSERT INTO post_insights_custom(post_id,user_id,thumb_url,updated_at) VALUES($1,$2,$3,now())
  ON CONFLICT(post_id) DO UPDATE SET thumb_url=EXCLUDED.thumb_url,updated_at=now()`,[p.id,req.user.id,s.url]);
 res.json({custom:await customFor(p.id)}); }));
r.delete('/posts/:id/insights/custom',auth,wrap(async(req,res)=>{ const p=await ownPostOr404(req);
 await query('DELETE FROM post_insights_custom WHERE post_id=$1',[p.id]); res.json({ok:true,custom:null}); }));
r.get('/posts/:id/comments',optionalAuth,wrap(async(req,res)=>{
 // Admin comments_newest_first (default false = oldest first, as built).
 // The direction is picked from two fixed strings, never from input.
 const dir=(await getConfig()).comments_newest_first?'DESC':'ASC';
 const {rows}=await query(
 `SELECT c.*,u.username,u.display_name,u.avatar_url,u.is_verified FROM comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=$1 ORDER BY c.created_at ${dir}`,[req.params.id]);
 res.json({comments:rows}); }));
r.post('/posts/:id/comments',auth,wrap(async(req,res)=>{
 const cfg=await featureOn('feature_comments','Comments are turned off');
 const p=await getPost(req.params.id); if(!p)fail(404,'Post not found');
 const body=str(req.body.body||req.body.text,cfg.comment_limit); if(!body)fail(400,'Comment is empty'); const cid=id();
 await query('INSERT INTO comments(id,user_id,post_id,body) VALUES($1,$2,$3,$4)',[cid,req.user.id,p.id,body]);
 await notify(p.user_id,req.user.id,'comment',p.id,cid);
 const {rows}=await query(`SELECT c.*,u.username,u.avatar_url,u.is_verified FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=$1`,[cid]);
 res.status(201).json({comment:rows[0]}); }));
r.delete('/comments/:id',auth,wrap(async(req,res)=>{ const x=await query('DELETE FROM comments WHERE id=$1 AND user_id=$2 RETURNING id',[req.params.id,req.user.id]);
 if(!x.rows.length)fail(404,'Comment not found or not yours'); res.json({ok:true}); }));

/* Stories */
r.post('/stories',auth,upload.single('media'),wrap(async(req,res)=>{
 const cfg=await featureOn('feature_stories','Stories are turned off'); // before storage, like posts
 if(!req.file)fail(400,'Media file required');
 const s=await saveMedia(req.file,'chaosgram/stories'),sid=id();
 const hours=cfg.story_hours; // admin-set lifetime, default 24
 await query(`INSERT INTO stories(id,user_id,media_url,media_type,storage_key,media_width,media_height,expires_at)
  VALUES($1,$2,$3,$4,$5,$6,$7,now()+make_interval(hours=>$8))`,
  [sid,req.user.id,s.url,req.file.mimetype.startsWith('video/')?'video':'image',s.key,...mediaDims(s,req.body),hours]);
 res.status(201).json({story:(await query('SELECT * FROM stories WHERE id=$1',[sid])).rows[0]}); }));
r.get('/stories',auth,wrap(async(req,res)=>{ const {rows}=await query(
 `SELECT s.id,s.user_id,s.media_url,s.media_type,s.media_width,s.media_height,s.created_at,s.expires_at,u.username,u.avatar_url,u.is_verified FROM stories s JOIN users u ON u.id=s.user_id
  WHERE s.expires_at>now() AND (s.user_id=$1 OR s.user_id IN (SELECT following_id FROM follows WHERE follower_id=$1)) ORDER BY s.created_at DESC`,[req.user.id]);
 res.json({stories:rows}); }));
/* Story view: one counted view per viewer+story per hour, follower snapshot
   now, owner kept on the event so expiry/deletion keeps the history. */
r.post('/stories/:id/view',auth,wrap(async(req,res)=>{
 const st=(await query('SELECT id,user_id FROM stories WHERE id=$1',[req.params.id])).rows[0];
 if(!st)fail(404,'Story not found');
 const recent=await query(`SELECT 1 FROM story_view_events WHERE user_id=$1 AND story_id=$2
  AND created_at>now()-interval '1 hour' LIMIT 1`,[req.user.id,st.id]);
 if(!recent.rows.length){
  const f=await query('SELECT 1 FROM follows WHERE follower_id=$1 AND following_id=$2',[req.user.id,st.user_id]);
  await query('INSERT INTO story_view_events(id,story_id,owner_id,user_id,is_follower) VALUES($1,$2,$3,$4,$5)',
   [id(),st.id,st.user_id,req.user.id,!!f.rows.length]); }
 res.json({ok:true,counted:!recent.rows.length}); }));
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
r.post('/conversations',auth,wrap(async(req,res)=>{ await featureOn('feature_messages','Messages are turned off');
 const t=await userByUsername(req.body.username||''); if(!t)fail(404,'User not found');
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
r.post('/conversations/:id/messages',auth,wrap(async(req,res)=>{
 const cfg=await featureOn('feature_messages','Messages are turned off'); await member(req);
 const body=str(req.body.body||req.body.text,cfg.message_limit); if(!body)fail(400,'Message is empty'); const mid=id();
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
