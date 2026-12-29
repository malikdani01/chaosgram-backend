const express=require('express'),multer=require('multer');
const {query}=require('./db'), {saveMedia}=require('./storage');
const {fail,wrap,auth}=require('./helpers');
const r=express.Router();
const str=(v,max)=>String(v??'').trim().slice(0,max);

/* ---------- App config (009 app_config) ----------
   The known keys and their defaults live here, nowhere else. Values are
   stored as text; booleans are 'true'/'false' and numbers plain digits,
   both parsed on the way out, so GET /api/config always returns the
   full object with real types even when nothing was ever saved.
   Server-enforced (src/api.js): registration_open, feed_mode,
   caption_limit, story_hours, the create/action switches
   (feature_create_posts, feature_reels, feature_stories,
   feature_messages, feature_comments, feature_likes, feature_reposts,
   feature_shares, feature_saves, feature_follows), comment/message/bio
   limits, explore_limit, insights_min_people and comments_newest_first
   (the GET comments ORDER BY). Everything else here -- every per-page
   show/hide and behaviour switch (v53 included), texts, colour,
   upload_max_mb, maintenance -- is the FRONTEND's responsibility: the
   app reads GET /config and shows/hides accordingly, the server does
   not re-check it. Note the hard upload ceiling stays the
   MAX_UPLOAD_MB env (100, render.yaml) in multer, which is exactly the
   top of upload_max_mb's range; Cloudinary free may still reject a
   big file itself (~100MB video, ~10MB image). */
const CONFIG_DEFAULTS={app_name:'Chaosgram',icon_url:'',splash_url:'',symbol_url:'',
 logo_url:'',registration_open:true,maintenance:false,
 feature_stories:true,feature_reels:true,feature_messages:true,feature_insights:true,
 feature_dashboard:true,feature_boost:true,feature_highlights:true,
 search_placeholder:'Search with AI',inbox_search_placeholder:'Search or ask AI',
 accent_color:'#0095f6',caption_limit:10000,upload_max_mb:100,story_hours:24,
 feed_mode:'followed',announcement_banner:'',maintenance_message:'',support_email:'',
 terms_text:'',privacy_text:'',default_avatar_url:'',
 // Per-page controls. Show/hide switches and texts are the app's to
 // respect; the action switches and limits below them are also
 // enforced in src/api.js, so a stale phone cannot bypass them.
 feature_search:true,feature_comments:true,feature_likes:true,feature_reposts:true,
 feature_shares:true,feature_saves:true,feature_notifications:true,
 feature_create_posts:true,feature_notes:true,show_verified_ticks:true,
 home_show_stories:true,home_show_follow_pill:true,home_show_counts:true,
 reels_show_counts:true,reels_show_progress:true,reels_autoplay:true,
 inbox_show_notes:true,inbox_show_unread_dot:true,
 search_show_views:true,search_include_reels:true,search_include_posts:true,search_mosaic:true,
 profile_show_stats:true,profile_show_reel_views:true,profile_show_symbol:true,
 profile_show_add_banners:true,posts_default_sound:true,posts_show_views_row:true,
 insights_show_engagement:true,insights_show_audience:true,
 yourdash_show_performance:true,yourdash_show_content:true,yourdash_show_audience:true,
 notifications_show_badge:true,stories_show_your_story:true,
 reels_title:'Reels',profile_dashboard_text:'Your dashboard',boost_button_text:'Boost post',
 notifications_title:'Notifications',comments_title:'Comments',
 home_empty_text:'',login_subtitle:'',signup_subtitle:'',
 comment_limit:5000,message_limit:10000,bio_limit:1000,insights_min_people:3,explore_limit:200,
 // v53 full controls. Owner's call: no limitation by default, he sets
 // things himself later, so every switch defaults to the app as built
 // (true, except comments_newest_first: false = the original
 // oldest-first list). Only feature_follows and comments_newest_first
 // are enforced in src/api.js; the rest are show/hide/behaviour the
 // frontend respects from GET /config (see the note at the top).
 double_tap_like:true,feature_follows:true,nav_show_inbox_badge:true,
 comments_newest_first:false,comments_show_timestamps:true,
 home_autoplay_videos:true,home_videos_muted:true,home_show_caption:true,
 home_show_comments_line:true,home_show_timestamp:true,home_show_filter:true,
 home_show_create_button:true,home_show_notifications_heart:true,
 home_include_videos:true,home_include_photos:true,
 reels_show_caption:true,reels_show_follow_button:true,reels_show_audio_line:true,
 reels_show_create_button:true,reels_show_friends:true,reels_loop_videos:true,
 inbox_show_tabs:true,inbox_show_search:true,inbox_show_filter:true,
 inbox_show_compose:true,inbox_show_timestamps:true,
 search_show_users:true,search_show_saved_button:true,
 profile_tab_reels:true,profile_tab_reposts:true,profile_tab_tagged:true,
 profile_show_share_button:true,profile_show_dashboard_card:true,
 profile_show_note_bubble:true,profile_show_bio:true,profile_show_create_button:true,
 posts_show_caption:true,posts_show_timestamp:true,posts_autoplay_videos:true,
 stories_show_ring:true,insights_show_boost_row:true,yourdash_show_tools:true,
 create_show_post_option:true,create_show_reel_option:true,create_show_story_option:true,
 signup_show_optional_fields:true,signup_show_bio:true};
const CONFIG_BOOLS=Object.keys(CONFIG_DEFAULTS).filter(k=>typeof CONFIG_DEFAULTS[k]==='boolean');
// sane ranges, PUT enforces. insights_min_people can only go UP from 3:
// that floor is what stops audience aggregates naming individual viewers.
// v53 ceilings are the real ones, not taste: upload_max_mb tops out at
// multer's MAX_UPLOAD_MB (100), comment_limit at the comments CHECK
// widened in migration 010 (20000); caption/message/bio are plain TEXT.
const CONFIG_NUMBERS={caption_limit:[1,50000],upload_max_mb:[1,100],story_hours:[1,720],
 comment_limit:[1,20000],message_limit:[1,50000],bio_limit:[1,5000],
 insights_min_people:[3,100],explore_limit:[6,500]};
const CONFIG_LENGTHS={app_name:60,search_placeholder:80,inbox_search_placeholder:80,
 accent_color:32,announcement_banner:500,maintenance_message:500,support_email:254,
 terms_text:20000,privacy_text:20000,
 reels_title:60,profile_dashboard_text:80,boost_button_text:60,
 notifications_title:60,comments_title:60,home_empty_text:300,
 login_subtitle:200,signup_subtitle:200}; // other strings (URLs) 1000
/* 5s cache: enforced actions (every like, comment, message...) read the
   config, and it changes only when the admin saves. PUT below clears it,
   so an admin change is live on the very next request on this instance;
   the TTL only bounds staleness if the table is edited some other way. */
let cfgCache=null,cfgAt=0;
async function getConfig(){
 if(cfgCache&&Date.now()-cfgAt<5000) return {...cfgCache};
 const out={...CONFIG_DEFAULTS};
 const {rows}=await query('SELECT key,value FROM app_config');
 for(const {key,value} of rows){
  if(!(key in CONFIG_DEFAULTS)) continue; // unknown keys never leak out
  if(CONFIG_BOOLS.includes(key)) out[key]=value==='true';
  else if(key in CONFIG_NUMBERS){ const n=Number(value),[lo,hi]=CONFIG_NUMBERS[key];
   // clamped on the way out too, so even a hand-edited row cannot, say,
   // drop insights_min_people below its privacy floor of 3
   out[key]=Number.isFinite(n)&&n>0?Math.min(hi,Math.max(lo,Math.round(n))):CONFIG_DEFAULTS[key]; }
  else out[key]=value??'';
 }
 // A blanked-out name/placeholder/colour reads as its default, never empty UI.
 for(const k of ['app_name','search_placeholder','inbox_search_placeholder','accent_color',
   'reels_title','profile_dashboard_text','boost_button_text','notifications_title','comments_title'])
  if(!out[k]) out[k]=CONFIG_DEFAULTS[k];
 if(!['followed','everyone'].includes(out.feed_mode)) out.feed_mode='followed';
 cfgCache=out; cfgAt=Date.now(); return {...out}; }
r.get('/config',wrap(async(req,res)=>{ res.json(await getConfig()); }));

/* ---------- Who is admin ----------
   The JWT only says who you are (helpers.auth); admin rights are checked
   in the database on every request, so demoting or disabling an admin
   takes effect immediately, not when their token expires. */
async function adminRow(userId){
 return (await query('SELECT id,username,is_admin,is_disabled FROM users WHERE id=$1',[userId])).rows[0]; }
const requireAdmin=wrap(async(req,res,next)=>{
 if(req.user.kid) fail(403,'Admin only'); // keys never open the panel
 const u=await adminRow(req.user.id);
 if(!u||!u.is_admin||u.is_disabled) fail(403,'Admin only');
 req.admin=u; next(); });
r.get('/admin/status',auth,wrap(async(req,res)=>{
 const [a,u]=await Promise.all([query('SELECT 1 FROM users WHERE is_admin LIMIT 1'),adminRow(req.user.id)]);
 res.json({has_admin:!!a.rows.length,is_admin:!!(u&&u.is_admin&&!u.is_disabled&&!req.user.kid)}); }));
/* First claim wins. One UPDATE whose WHERE re-checks "no admin exists",
   so there is no read-then-write window in this code; two claims in the
   same instant on different rows could still both land under READ
   COMMITTED (atomic-ish, and the owner claims on day one). Once any
   admin exists this endpoint is closed for good: admins cannot remove
   or disable themselves, so the count can never fall back to zero. */
r.post('/admin/claim',auth,wrap(async(req,res)=>{
 if(req.user.kid) fail(403,'Admin only');
 const x=await query(`UPDATE users SET is_admin=TRUE,updated_at=now()
  WHERE id=$1 AND NOT is_disabled AND NOT EXISTS (SELECT 1 FROM users WHERE is_admin)
  RETURNING id`,[req.user.id]);
 if(!x.rows.length){
  if((await query('SELECT 1 FROM users WHERE is_admin LIMIT 1')).rows.length)
   fail(403,'An admin already exists');
  fail(404,'User not found'); }
 res.json({ok:true}); }));

/* ---------- Dashboard ----------
   Real counts only. posts/reels split by kind, stories are the ones
   still live (not expired), views is the all-time posts.view_count
   total. The 14-day series is calendar days (server date) ending
   today, zero-filled; its views come from post_view_events (006), so
   days before event tracking started honestly read 0. */
r.get('/admin/dashboard',auth,requireAdmin,wrap(async(req,res)=>{
 const {rows:[c]}=await query(`SELECT
  (SELECT count(*) FROM users WHERE NOT is_feed_account)::int users,
  (SELECT count(*) FROM posts WHERE kind='post')::int posts,
  (SELECT count(*) FROM posts WHERE kind='reel')::int reels,
  (SELECT count(*) FROM stories WHERE expires_at>now())::int stories,
  (SELECT count(*) FROM messages)::int messages,
  (SELECT COALESCE(sum(view_count),0) FROM posts)::bigint views,
  (SELECT count(*) FROM comments)::int comments,
  (SELECT count(*) FROM users WHERE created_at>=CURRENT_DATE AND NOT is_feed_account)::int new_today,
  (SELECT count(*) FROM users WHERE created_at>=now()-interval '7 days' AND NOT is_feed_account)::int new_7d`);
 const {rows:days}=await query(`SELECT to_char(d,'YYYY-MM-DD') date,
  (SELECT count(*) FROM users u WHERE u.created_at::date=d AND NOT u.is_feed_account)::int users,
  (SELECT count(*) FROM post_view_events v WHERE v.created_at::date=d)::int views
  FROM generate_series(CURRENT_DATE-13,CURRENT_DATE,interval '1 day') d ORDER BY d`);
 res.json({...c,views:+c.views,series:{days:days.map(x=>({date:x.date,users:+x.users,views:+x.views}))}}); }));

/* ---------- Users ---------- */
const ADMIN_USER=`SELECT u.id,u.username,u.display_name,u.avatar_url,u.email,u.is_verified,
 u.is_admin,u.is_disabled,u.created_at,
 (SELECT count(*) FROM posts p WHERE p.user_id=u.id)::int posts_count,
 (SELECT count(*) FROM follows f WHERE f.following_id=u.id)::int followers_count
 FROM users u`;
const shapeAdminUser=u=>({...u,is_verified:!!u.is_verified,is_admin:!!u.is_admin,
 is_disabled:!!u.is_disabled,posts_count:+u.posts_count,followers_count:+u.followers_count});
const adminUserById=async id=>(await query(ADMIN_USER+' WHERE u.id=$1',[id])).rows[0];
r.get('/admin/users',auth,requireAdmin,wrap(async(req,res)=>{
 const q='%'+str(req.query.q,80).toLowerCase()+'%';
 const {rows}=await query(ADMIN_USER+` WHERE NOT u.is_feed_account AND (lower(u.username) LIKE $1
  OR lower(u.display_name) LIKE $1 OR lower(u.email) LIKE $1)
  ORDER BY u.created_at DESC LIMIT 100`,[q]);
 res.json({users:rows.map(shapeAdminUser)}); }));
r.patch('/admin/users/:id',auth,requireAdmin,wrap(async(req,res)=>{
 const fields=['is_verified','is_disabled','is_admin'].filter(k=>req.body?.[k]!==undefined);
 if(!fields.length) fail(400,'Nothing to update');
 for(const k of fields) if(typeof req.body[k]!=='boolean') fail(400,`${k} must be true or false`);
 if(req.params.id===req.user.id&&(req.body.is_disabled===true||req.body.is_admin===false))
  fail(403,'You cannot disable or demote yourself');
 const sets=fields.map((k,i)=>`${k}=$${i+2}`).join(',');
 const x=await query(`UPDATE users SET ${sets},updated_at=now() WHERE id=$1 RETURNING id`,
  [req.params.id,...fields.map(k=>req.body[k])]);
 if(!x.rows.length) fail(404,'User not found');
 // A disabled account loses its refresh tokens too, so the phone cannot
 // quietly mint new access tokens; the current one dies within the hour.
 if(req.body.is_disabled===true)
  await query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[req.params.id]);
 res.json({ok:true,user:shapeAdminUser(await adminUserById(req.params.id))}); }));
/* Deleting a user: every FK into users/posts is ON DELETE CASCADE
   (follows.source_post_id is SET NULL), so posts, stories, likes,
   comments, messages they sent, notifications, tokens and all insight
   events go with the row. Conversations have no owner, so the chats
   they were in are deleted first or the other side keeps an invisible
   one-member shell. Uploaded files stay in Cloudinary (storage.js has
   no delete); nothing in the app references them afterwards. */
async function deleteUsers(ids){
 if(!ids.length) return [];
 await query(`DELETE FROM conversations WHERE id IN
  (SELECT conversation_id FROM conversation_members WHERE user_id=ANY($1))`,[ids]);
 return (await query('DELETE FROM users WHERE id=ANY($1) RETURNING username',[ids])).rows.map(x=>x.username); }
r.delete('/admin/users/:id',auth,requireAdmin,wrap(async(req,res)=>{
 if(req.params.id===req.user.id) fail(403,'You cannot delete yourself');
 if(!(await deleteUsers([req.params.id])).length) fail(404,'User not found');
 res.json({ok:true}); }));

/* ---------- Content ---------- */
r.get('/admin/content',auth,requireAdmin,wrap(async(req,res)=>{
 const type=String(req.query.type||'posts');
 if(type==='stories'){
  const {rows}=await query(`SELECT s.id,u.username,u.avatar_url,s.media_url,s.media_type,
   '' caption,(SELECT count(*) FROM story_view_events v WHERE v.story_id=s.id)::int views_count,
   0 likes_count,false is_hidden,s.created_at,s.expires_at
   FROM stories s JOIN users u ON u.id=s.user_id ORDER BY s.created_at DESC LIMIT 60`);
  return res.json({items:rows.map(x=>({...x,views_count:+x.views_count,likes_count:0,is_hidden:false}))}); }
 if(!['posts','reels'].includes(type)) fail(400,'type must be posts, reels or stories');
 const {rows}=await query(`SELECT p.id,p.kind,u.username,u.avatar_url,p.media_url,p.media_type,
  p.thumbnail_url,p.caption,p.view_count views_count,
  (SELECT count(*) FROM likes l WHERE l.post_id=p.id)::int likes_count,
  p.is_hidden,p.created_at
  FROM posts p JOIN users u ON u.id=p.user_id WHERE p.kind=$1
  ORDER BY p.created_at DESC LIMIT 60`,[type==='reels'?'reel':'post']);
 res.json({items:rows.map(x=>({...x,views_count:+x.views_count,likes_count:+x.likes_count,is_hidden:!!x.is_hidden}))}); }));
r.patch('/admin/content/:id',auth,requireAdmin,wrap(async(req,res)=>{
 if(typeof req.body?.is_hidden!=='boolean') fail(400,'is_hidden must be true or false');
 const x=await query('UPDATE posts SET is_hidden=$2,updated_at=now() WHERE id=$1 RETURNING id,is_hidden',
  [req.params.id,req.body.is_hidden]);
 if(!x.rows.length) fail(404,'Post not found');
 res.json({ok:true,id:x.rows[0].id,is_hidden:!!x.rows[0].is_hidden}); }));
r.delete('/admin/content/:id',auth,requireAdmin,wrap(async(req,res)=>{
 // posts and reels are the same table, so both names delete from posts.
 const table=String(req.query.type||'posts')==='stories'?'stories':'posts';
 const x=await query(`DELETE FROM ${table} WHERE id=$1 RETURNING id`,[req.params.id]);
 if(!x.rows.length) fail(404,'Content not found');
 res.json({ok:true}); }));

/* ---------- Config / branding upload ---------- */
r.put('/admin/config',auth,requireAdmin,wrap(async(req,res)=>{
 const body=req.body||{}, updates=[];
 for(const k of Object.keys(CONFIG_DEFAULTS)){ // whitelist: unknown keys ignored
  if(body[k]===undefined) continue;
  if(CONFIG_BOOLS.includes(k)){
   if(typeof body[k]!=='boolean'&&!['true','false'].includes(body[k])) fail(400,`${k} must be true or false`);
   updates.push([k,String(body[k]===true||body[k]==='true')]);
  } else if(k in CONFIG_NUMBERS){
   const n=Number(body[k]),[lo,hi]=CONFIG_NUMBERS[k];
   if(!Number.isInteger(n)||n<lo||n>hi) fail(400,`${k} must be a whole number between ${lo} and ${hi}`);
   updates.push([k,String(n)]);
  } else {
   const v=str(body[k],CONFIG_LENGTHS[k]||1000);
   if(k==='app_name'&&!v) fail(400,'app_name cannot be empty');
   if(k==='feed_mode'&&!['followed','everyone'].includes(v)) fail(400,'feed_mode must be followed or everyone');
   if(k==='accent_color'&&v&&!/^#[0-9a-fA-F]{3,8}$/.test(v)) fail(400,'accent_color must be a hex colour like #0095f6');
   updates.push([k,v]); } }
 for(const [k,v] of updates)
  await query(`INSERT INTO app_config(key,value) VALUES($1,$2)
   ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,[k,v]);
 cfgCache=null; // the save must be live immediately, cache or not
 res.json(await getConfig()); }));
const uploadImage=multer({storage:multer.memoryStorage(),limits:{fileSize:15*1024*1024,files:1},
 fileFilter:(req,file,cb)=>{ const ok=/^image\/(jpeg|png|webp|gif|heic|heif)$/.test(file.mimetype);
  cb(ok?null:Object.assign(new Error('Only JPG/PNG/WebP/GIF/HEIC images are allowed'),{status:400}),ok); }});
r.post('/admin/upload',auth,requireAdmin,uploadImage.single('file'),wrap(async(req,res)=>{
 if(!req.file) fail(400,'Image file is required (form field: file)');
 res.json({url:(await saveMedia(req.file,'chaosgram/branding')).url}); }));

/* ---------- Announcement ----------
   One 'announcement' notification per user, the admin included, with
   the message in notifications.text (009). GET /notifications already
   returns n.*, so `text` reaches the app with no read-side change --
   the app just has to render n.text for this type. */
r.post('/admin/announce',auth,requireAdmin,wrap(async(req,res)=>{
 const text=str(req.body?.text,1000);
 if(!text) fail(400,'Announcement text is required');
 const x=await query(`INSERT INTO notifications(id,user_id,actor_id,type,text)
  SELECT gen_random_uuid()::text,u.id,$1,'announcement',$2 FROM users u WHERE NOT u.is_feed_account RETURNING id`,
  [req.user.id,text]);
 res.json({ok:true,count:x.rows.length}); }));

/* ---------- Demo cleanup ----------
   The exact seeded usernames, never a pattern: a real user who happens
   to look demo-ish is safe. The caller and any admin are skipped even
   if listed, and the typed confirm keeps a stray tap from doing this. */
const DEMO_USERNAMES=['ali.frames','studio.north','zain.vlogs','sara.shoots','tech.daily',
 'noor.eats','hira.clicks','omar.onroad','fatima.films','bilal.builds','ayesha.eats',
 'danish.daily','ammar_test'];
r.post('/admin/cleanup-demo',auth,requireAdmin,wrap(async(req,res)=>{
 if(req.body?.confirm!=='DELETE') fail(400,'Type DELETE to confirm');
 const {rows}=await query(`SELECT id FROM users WHERE username=ANY($1)
  AND NOT is_admin AND id<>$2`,[DEMO_USERNAMES,req.user.id]);
 const deleted=await deleteUsers(rows.map(x=>x.id));
 res.json({ok:true,deleted:DEMO_USERNAMES.filter(u=>deleted.includes(u))}); }));

module.exports={router:r,getConfig,requireAdmin};
