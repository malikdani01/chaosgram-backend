/* Daily feed: every morning (from 06:00, FEED_TZ) one batch of up to 15 posts
   and 15 reels from about 20 public accounts, brought in with the owner's own
   Apify key and stored in our own media storage. Home, Reels and Search show it.

   What starts it: .github/workflows/daily-feed.yml calls POST /feed/tick each
   morning (Render's free server sleeps, so a timer in here would not fire), and
   opening the app does the same as a catch-up. Both are safe to repeat: one
   batch a day, three attempts at most (45 minutes apart), so nobody can run up the Apify bill.
   The previous batch stays on screen until the new one is complete. */
const rateLimit=require('express-rate-limit');
const {query}=require('./db'),{saveRemote,removeRemote}=require('./storage');
const {id,fail,wrap,auth}=require('./helpers');
const {requireAdmin}=require('./admin');
const {userKey,runActor,shapeItem}=require('./instagram')._internals;

const TZ=process.env.FEED_TZ||'Asia/Karachi', FROM_HOUR=6;
const ACCOUNTS=24, WANT=15, MIN={reel:5,post:3}, KEEP_DAYS=3, MAX_TRIES=3;
const SCRAPER='apify~instagram-scraper';
/* The temporary content the app was first filled with. Exact names only, and
   for the owner's own account only what the fill script wrote that morning. */
const DEMO=['ali.frames','studio.north','zain.vlogs','sara.shoots','tech.daily','noor.eats','hira.clicks',
 'omar.onroad','fatima.films','bilal.builds','ayesha.eats','danish.daily'];
const DEMO_OWNER='ammar_test', DEMO_UNTIL='2026-12-20T07:40:00Z';

function localNow(at=new Date()){
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'})
  .formatToParts(at).map(x=>[x.type,x.value]));
 return {day:`${p.year}-${p.month}-${p.day}`,hour:+p.hour}; }
const state=async()=>(await query('SELECT * FROM daily_feed_state WHERE id=1')).rows[0];
const setState=f=>{ const k=Object.keys(f);
 return query(`UPDATE daily_feed_state SET ${k.map((x,i)=>`${x}=$${i+1}`).join(',')},updated_at=now() WHERE id=1`,k.map(x=>f[x])); };
const shuffle=a=>{ a=[...a]; for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; };

// The admin's saved key first, else the one saved last.
async function apifyToken(){
 const {rows}=await query(`SELECT k.user_id FROM user_api_keys k JOIN users u ON u.id=k.user_id
  WHERE k.provider='apify' ORDER BY u.is_admin DESC,k.updated_at DESC`);
 for(const r of rows){ const t=await userKey(r.user_id,'apify'); if(t) return t; } return null; }

/* One from every account, then a second from each, so no account fills the
   feed; inside an account the newest comes first. */
function inTurns(byUser,kind){
 const lists=shuffle([...byUser.values()].map(l=>l.filter(x=>x.kind===kind)).filter(l=>l.length)), out=[];
 for(let i=0;lists.some(l=>l[i]);i++) for(const l of lists) if(l[i]) out.push(l[i]);
 return out; }

async function feedUser(p){
 const username=String(p.username||'').toLowerCase(); if(!/^[a-z0-9._]{3,30}$/.test(username)) return null;
 const n=v=>Number.isFinite(+v)&&+v>=0?Math.round(+v):null;
 // the WHERE keeps a real account with the same name exactly as it is
 const u=(await query(`INSERT INTO users(id,username,email,password_hash,display_name,bio,is_verified,is_feed_account,
   profile_display_posts,profile_display_followers,profile_display_following) VALUES($1,$2,$3,'!',$4,$5,$6,TRUE,$7,$8,$9)
  ON CONFLICT(username) DO UPDATE SET display_name=EXCLUDED.display_name,bio=EXCLUDED.bio,is_verified=EXCLUDED.is_verified,
   profile_display_posts=EXCLUDED.profile_display_posts,profile_display_followers=EXCLUDED.profile_display_followers,
   profile_display_following=EXCLUDED.profile_display_following,updated_at=now() WHERE users.is_feed_account RETURNING id,avatar_url`,
  [id(),username,`${username}@feed.invalid`,String(p.fullName||username).slice(0,60),String(p.biography||'').slice(0,1000),!!p.verified,
   n(p.postsCount),n(p.followersCount),n(p.followsCount)])).rows[0];
 if(!u) return null;
 const pic=p.profilePicUrlHD||p.profilePicUrl;
 if(!u.avatar_url&&pic) try{ await query('UPDATE users SET avatar_url=$2 WHERE id=$1',[u.id,(await saveRemote(pic,'image','chaosgram/avatars')).url]); }
  catch(e){ console.error('feed avatar skipped',username,e.message); }
 return u.id; }

async function run(day,token){
 const names=(await query('SELECT username FROM daily_feed_accounts ORDER BY misses>=3,COALESCE(last_used,\'\'),random() LIMIT $1',[ACCOUNTS])).rows.map(x=>x.username);
 if(!names.length) fail(400,'Account list khali hai');
 const urls=names.map(n=>`https://www.instagram.com/${n}/`);
 const found=(await runActor(token,SCRAPER,{directUrls:urls,resultsType:'details',resultsLimit:1,addParentData:false}))
  .filter(p=>p&&p.username&&!p.error&&!p.private);
 const profiles=new Map(found.map(p=>[p.username.toLowerCase(),p]));
 const seen=new Set((await query('SELECT source_id FROM daily_feed_seen')).rows.map(x=>x.source_id));
 const byUser=new Map();
 const take=(owner,p)=>{ const s=shapeItem(p||{}); if(!s||!profiles.has(owner)||seen.has(s.code)) return;
  const l=byUser.get(owner)||byUser.set(owner,[]).get(owner); if(!l.some(x=>x.code===s.code)) l.push({...s,owner}); };
 for(const [name,p] of profiles) for(const x of p.latestPosts||[]) take(name,x);
 const count=k=>inTurns(byUser,k).length;
 if(profiles.size&&(count('reel')<WANT||count('post')<MIN.post)){ // profiles came without enough usable media: ask for the posts themselves
  const more=await runActor(token,SCRAPER,{directUrls:[...profiles.keys()].map(n=>`https://www.instagram.com/${n}/`),resultsType:'posts',resultsLimit:4,addParentData:false});
  for(const x of more) take(String(x?.ownerUsername||'').toLowerCase(),x); }
 for(const l of byUser.values()) l.sort((a,b)=>(b.at||'').localeCompare(a.at||''));
 for(const n of names) await query('UPDATE daily_feed_accounts SET last_used=$2,misses=CASE WHEN $3 THEN 0 ELSE misses+1 END WHERE username=$1',[n,day,byUser.has(n)]);

 // a retry on the same day adds to what an interrupted attempt already saved
 const have={reel:0,post:0}, users=new Map();
 for(const r of (await query('SELECT kind,count(*)::int n FROM posts WHERE daily_batch=$1 GROUP BY kind',[day])).rows) have[r.kind]=r.n;
 for(const kind of ['reel','post']) for(const it of inTurns(byUser,kind)){
  if(have[kind]>=WANT) break;
  try{
   if(!users.has(it.owner)) users.set(it.owner,await feedUser(profiles.get(it.owner)));
   const uid=users.get(it.owner); if(!uid) continue;
   const m=await saveRemote(it.video||it.image,it.video?'video':'image','chaosgram/daily');
   await query(`INSERT INTO posts(id,user_id,kind,media_url,media_type,caption,audio_label,storage_key,media_width,media_height,view_count,
     source,source_id,source_url,ext_likes,ext_comments,ext_meta,created_at,daily_batch)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'daily_feed',$12,$13,$14,$15,$16,COALESCE($17::timestamptz,now()),$18)`,
    [id(),uid,kind,m.url,it.video?'video':'image',it.caption,it.audio.slice(0,120),m.key,m.width||it.width,m.height||it.height,it.views,
     it.code,it.url,it.likes,it.comments,JSON.stringify(it.meta),it.at,day]);
   await query('INSERT INTO daily_feed_seen(source_id,day) VALUES($1,$2) ON CONFLICT DO NOTHING',[it.code,day]);
   have[kind]++; await setState({stage:`Media save ho raha hai (${have.reel} reels, ${have.post} posts)`});
  }catch(e){ console.error('feed media skipped',it.code,e.message); } }
 if(have.reel<MIN.reel||have.post<MIN.post) fail(502,`Sirf ${have.reel} reels aur ${have.post} posts mile`);
 await setState({live_batch:day,status:'done',stage:'',error:null,posts_count:have.post,reels_count:have.reel,finished_at:new Date().toISOString()});
 await tidy().catch(e=>console.error('feed tidy',e.message)); }

async function tidy(){
 // demo posts go only now, with real ones already on screen; a copy is kept
 const demo=`source IS NULL AND created_at<$3 AND user_id IN (SELECT id FROM users WHERE username=ANY($1) OR username=$2)`, args=[DEMO,DEMO_OWNER,DEMO_UNTIL];
 await query(`INSERT INTO removed_demo_posts(id,data) SELECT p.id,to_jsonb(p) FROM posts p WHERE ${demo} ON CONFLICT DO NOTHING`,args);
 await query(`DELETE FROM posts WHERE ${demo} AND id IN (SELECT id FROM removed_demo_posts)`,args);
 // old batches make room, except anything someone liked, saved, commented on or reposted
 const keep=(await query('SELECT DISTINCT daily_batch d FROM posts WHERE daily_batch IS NOT NULL ORDER BY d DESC LIMIT $1',[KEEP_DAYS])).rows.map(x=>x.d);
 const old=(await query(`DELETE FROM posts p WHERE p.source='daily_feed' AND NOT (p.daily_batch=ANY($1))
   AND NOT EXISTS(SELECT 1 FROM likes x WHERE x.post_id=p.id) AND NOT EXISTS(SELECT 1 FROM saves x WHERE x.post_id=p.id)
   AND NOT EXISTS(SELECT 1 FROM comments x WHERE x.post_id=p.id) AND NOT EXISTS(SELECT 1 FROM reposts x WHERE x.post_id=p.id)
   RETURNING storage_key,media_type`,[keep])).rows;
 for(const o of old) await removeRemote(o.storage_key,o.media_type).catch(e=>console.error('feed media not removed',o.storage_key,e.message)); }

let job=null;
/* Starts today's batch if it is due and not there yet. */
async function tick(){
 const {day,hour}=localNow(); let s=await state();
 if(job||!s.enabled||s.live_batch===day||hour<FROM_HOUR) return s;
 const token=await apifyToken();
 if(!token){ if(s.status!=='no_key') await setState({status:'no_key',error:'Apify API key save nahi hai'}); return state(); }
 // one UPDATE decides who runs, so two calls at once cannot both start
 const won=(await query(`UPDATE daily_feed_state SET status='running',stage='Accounts dekh rahe hain',error=NULL,
   attempts=CASE WHEN attempt_day=$1 THEN attempts+1 ELSE 1 END,attempt_day=$1,updated_at=now()
  WHERE id=1 AND enabled AND live_batch IS DISTINCT FROM $1 AND (status<>'running' OR updated_at<now()-interval '20 minutes')
   AND (status<>'error' OR updated_at<now()-interval '45 minutes')
   AND (attempt_day IS DISTINCT FROM $1 OR attempts<$2) RETURNING id`,[day,MAX_TRIES])).rows.length;
 if(won) job=run(day,token).catch(async e=>{ console.error('daily feed failed',e.message);
   await setState({status:'error',stage:'',error:String(e.message||'Feed nahi aayi').slice(0,300)}).catch(()=>{}); }).finally(()=>{ job=null; });
 return state(); }
let checked=0;
function kick(){ if(Date.now()-checked<60000) return; checked=Date.now(); tick().catch(e=>console.error('feed tick',e.message)); }

const live=async()=>(await state())?.live_batch||null;
// Daily posts are for people inside the app, never for an open link.
const guestFilter=req=>req.user?'':" AND p.source IS DISTINCT FROM 'daily_feed'";

function routes(r){
 const limiter=rateLimit({windowMs:15*60*1000,limit:120,standardHeaders:true,legacyHeaders:false});
 r.post('/feed/tick',limiter,wrap(async(req,res)=>{ const s=await tick(), {day}=localNow();
  res.json({day,enabled:s.enabled,status:s.status,ready:s.live_batch===day,posts:s.posts_count,reels:s.reels_count,attempts:s.attempt_day===day?s.attempts:0}); }));
 const out=async()=>{ const s=await state(), {day}=localNow();
  return {day,enabled:s.enabled,ready:s.live_batch===day,live_batch:s.live_batch,status:s.status,stage:s.stage,error:s.error,posts:s.posts_count,reels:s.reels_count,
   finished_at:s.finished_at,has_key:!!(await apifyToken()),accounts:(await query('SELECT username FROM daily_feed_accounts ORDER BY username')).rows.map(x=>x.username)}; };
 r.get('/admin/daily-feed',auth,requireAdmin,wrap(async(req,res)=>res.json(await out())));
 r.put('/admin/daily-feed',auth,requireAdmin,wrap(async(req,res)=>{ const b=req.body||{};
  if(b.enabled!==undefined&&typeof b.enabled!=='boolean') fail(400,'enabled must be true or false');
  if(b.accounts!==undefined){
   const list=[...new Set((Array.isArray(b.accounts)?b.accounts:[]).map(x=>String(x).trim().replace(/^@/,'').toLowerCase()).filter(Boolean))];
   const bad=list.find(x=>!/^[a-z0-9._]{3,30}$/.test(x)); if(bad) fail(400,`Username theek nahi: ${bad.slice(0,40)}`);
   if(list.length<10||list.length>300) fail(400,'10 se 300 accounts likho');
   await query('DELETE FROM daily_feed_accounts WHERE NOT (username=ANY($1))',[list]);
   for(const u of list) await query('INSERT INTO daily_feed_accounts(username) VALUES($1) ON CONFLICT DO NOTHING',[u]); }
  if(b.enabled!==undefined) await setState({enabled:b.enabled});
  res.json(await out()); }));
 r.post('/admin/daily-feed/run',auth,requireAdmin,wrap(async(req,res)=>{ await query("UPDATE daily_feed_state SET attempts=0,status=CASE WHEN status='running' THEN status ELSE 'idle' END WHERE id=1"); await tick(); res.json(await out()); })); }
module.exports={routes,kick,live,guestFilter,_internals:{tick,localNow,run,state,setState,wait:()=>job}};
