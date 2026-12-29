// Chaosgram: Instagram profile clone through the user's OWN Apify key.
//  - Keys: PUT /me/api-keys/:provider (apify|gemini), stored AES-256-GCM
//    encrypted; GET /me/api-keys only says added + last 4 chars.
//  - POST /me/instagram/clone {username?, url?} starts a background job and
//    answers at once; GET /me/instagram/clone is the job state the popup polls.
//  - A finished clone REPLACES the previous clone: imported posts that are not
//    in the new fetch are deleted, the rest updated or added, profile fields set.
//    The account's own uploads and login username are never touched.
// Only PUBLIC data exists in a scrape; private professional-dashboard
// insights (reach, audience, watch time) are not available this way.
const crypto=require('crypto');
const {query}=require('./db'), {saveRemote}=require('./storage');
const {id,fail,wrap,auth,secret}=require('./helpers');

const keyFor=()=>crypto.createHash('sha256').update(secret()+':user-api-keys').digest();
function enc(plain){ const iv=crypto.randomBytes(12), c=crypto.createCipheriv('aes-256-gcm',keyFor(),iv);
 const data=Buffer.concat([c.update(plain,'utf8'),c.final()]); return [iv,c.getAuthTag(),data].map(b=>b.toString('base64')).join('.'); }
function dec(s){ const [iv,tag,data]=String(s).split('.').map(x=>Buffer.from(x,'base64'));
 const d=crypto.createDecipheriv('aes-256-gcm',keyFor(),iv); d.setAuthTag(tag); return Buffer.concat([d.update(data),d.final()]).toString('utf8'); }
async function userKey(userId,provider){ const r=(await query('SELECT key_enc FROM user_api_keys WHERE user_id=$1 AND provider=$2',[userId,provider])).rows[0];
 if(!r) return null; try{ return dec(r.key_enc); }catch{ return null; } }

// "@name", "name", "instagram.com/name/", "https://www.instagram.com/name/?hl=en" -> "name"
function parseHandle(username,url){
 const pick=s=>{ s=String(s||'').trim(); if(!s) return '';
  const m=s.match(/instagram\.com\/([A-Za-z0-9._]{1,30})/i); if(m) s=m[1];
  s=s.replace(/^@/,'').replace(/\/+$/,'').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(s)&&!['p','reel','reels','stories','explore','accounts'].includes(s)?s:''; };
 const a=pick(username), b=pick(url);
 if(username&&!a) fail(400,'Username theek nahi hai');
 if(url&&!b) fail(400,'Instagram profile link theek nahi hai');
 if(a&&b&&a!==b) fail(400,'Username aur link alag accounts ke hain');
 const h=a||b; if(!h) fail(400,'Username ya Instagram profile link likho'); return h; }

const APIFY='https://api.apify.com/v2';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// Start an actor run, wait for it, return its dataset items.
async function runActor(token,actor,input,maxMs=8*60*1000){
 const h={Authorization:'Bearer '+token,'Content-Type':'application/json'};
 const s=await fetch(`${APIFY}/acts/${actor}/runs`,{method:'POST',headers:h,body:JSON.stringify(input)});
 const sj=await s.json().catch(()=>({}));
 if(s.status===401||s.status===403) fail(400,'Apify key galat hai ya is actor ki ijazat nahi');
 if(!s.ok) fail(502,'Apify: '+(sj.error?.message||('run start failed '+s.status)));
 let run=sj.data; const t0=Date.now();
 while(['READY','RUNNING'].includes(run.status)){
  if(Date.now()-t0>maxMs) fail(504,'Apify bohat der laga raha hai, thori der baad dobara try karo');
  await sleep(4000);
  const g=await fetch(`${APIFY}/actor-runs/${run.id}`,{headers:h}); run=(await g.json()).data||run; }
 if(run.status!=='SUCCEEDED') fail(502,'Apify run '+run.status.toLowerCase());
 const d=await fetch(`${APIFY}/datasets/${run.defaultDatasetId}/items?clean=true&format=json`,{headers:h});
 const items=await d.json().catch(()=>[]); return Array.isArray(items)?items:[]; }

const int=v=>{ const n=Number(v); return Number.isFinite(n)&&n>=0?Math.round(n):0; };
const MAX_POSTS=Math.max(1,+process.env.IG_CLONE_MAX_POSTS||40);

// Normalise one Apify post (instagram-scraper / reel-scraper share field names).
function shapeItem(p){
 const code=p.shortCode||p.shortcode||p.code; if(!code) return null;
 const isVideo=!!p.videoUrl||p.type==='Video'||p.productType==='clips';
 const video=p.videoUrl||null, image=p.displayUrl||(p.images&&p.images[0])||p.thumbnailUrl||null;
 if(isVideo&&!video) return null; if(!image&&!video) return null;
 return {code, kind:isVideo?'reel':'post', video, image,
  caption:String(p.caption||'').slice(0,2200), likes:int(p.likesCount), comments:int(p.commentsCount),
  views:int(p.videoPlayCount||p.videoViewCount||p.igPlayCount), duration:Number(p.videoDuration)||null,
  width:int(p.dimensionsWidth)||null, height:int(p.dimensionsHeight)||null,
  at:p.timestamp&&!isNaN(Date.parse(p.timestamp))?new Date(p.timestamp).toISOString():null,
  url:p.url||`https://www.instagram.com/p/${code}/`,
  audio:p.musicInfo?.song_name?[p.musicInfo.song_name,p.musicInfo.artist_name].filter(Boolean).join(' · '):'',
  meta:{type:p.type||null,productType:p.productType||null,hashtags:p.hashtags||[],mentions:p.mentions||[],
   location:p.locationName||null,sidecar:Array.isArray(p.images)?p.images.length:null,
   videoViewCount:p.videoViewCount??null,videoPlayCount:p.videoPlayCount??null,duration:p.videoDuration??null,
   ownerUsername:p.ownerUsername||null,latestComments:(p.latestComments||[]).slice(0,20).map(c=>({user:c.ownerUsername,text:c.text,likes:c.likesCount,at:c.timestamp}))}}; }

const jobs=new Map(); // userId -> running promise (one clone at a time per user)
async function setState(userId,f){ const k=Object.keys(f); if(!k.length) return;
 await query(`UPDATE instagram_clones SET ${k.map((x,i)=>x+'=$'+(i+2)).join(',')},updated_at=now() WHERE user_id=$1`,[userId,...k.map(x=>f[x])]); }

async function doClone(userId,handle,token){
 await setState(userId,{status:'running',stage:'Profile dhoond rahe hain'});
 const url=`https://www.instagram.com/${handle}/`;
 const det=await runActor(token,'apify~instagram-scraper',{directUrls:[url],resultsType:'details',resultsLimit:1,addParentData:false});
 const prof=det.find(x=>x&&(x.username||'').toLowerCase()===handle)||det[0];
 if(!prof||prof.error||!prof.username) fail(404,'Yeh Instagram account nahi mila ya private hai');
 if(prof.private) fail(403,'Yeh account private hai, sirf public accounts clone hote hain');
 await setState(userId,{stage:'Posts aur reels la rahe hain'});
 let raw=[...(prof.latestPosts||[])];
 try{ raw=raw.concat(await runActor(token,'apify~instagram-scraper',{directUrls:[url],resultsType:'posts',resultsLimit:MAX_POSTS,addParentData:false})); }catch(e){ if(e.status===400) throw e; }
 try{ raw=raw.concat(await runActor(token,'apify~instagram-reel-scraper',{username:[handle],resultsLimit:Math.min(MAX_POSTS,30)})); }catch(e){ if(e.status===400) throw e; }
 const seen=new Map();
 for(const p of raw){ const s=shapeItem(p||{}); if(!s) continue; const o=seen.get(s.code);
  // keep the richest copy of a duplicate (one with a video URL / bigger counts)
  if(!o||(s.video&&!o.video)||s.views>o.views) seen.set(s.code,{...o,...s,views:Math.max(s.views,o?.views||0),likes:Math.max(s.likes,o?.likes||0),comments:Math.max(s.comments,o?.comments||0)}); }
 const items=[...seen.values()].sort((a,b)=>(b.at||'').localeCompare(a.at||'')).slice(0,MAX_POSTS);
 await setState(userId,{stage:`Media save ho raha hai (0/${items.length})`});
 const saved=[]; let i=0;
 for(const it of items){ i++;
  try{ const m=await saveRemote(it.video||it.image,it.video?'video':'image');
   let thumb=null; if(it.video&&it.image){ try{ thumb=(await saveRemote(it.image,'image')).url; }catch{} }
   saved.push({...it,media:m,thumb}); }catch(e){ console.error('clone media skipped',it.code,e.message); }
  if(i%3===0) await setState(userId,{stage:`Media save ho raha hai (${i}/${items.length})`}); }
 let avatar=null; const pic=prof.profilePicUrlHD||prof.profilePicUrl;
 if(pic){ try{ avatar=(await saveRemote(pic,'image','chaosgram/avatars')).url; }catch(e){ console.error('clone avatar skipped',e.message); } }
 const profile={username:prof.username,full_name:prof.fullName||'',biography:prof.biography||'',followers:int(prof.followersCount),
  following:int(prof.followsCount),posts:int(prof.postsCount),verified:!!prof.verified,is_business:!!prof.isBusinessAccount,
  category:prof.businessCategoryName||null,external_url:prof.externalUrl||null,avatar_url:avatar,url};
 // Replace: posts that are not in the new fetch go; a post fetched again keeps
 // its row, so the numbers corrected in its insights editor survive a refresh.
 const old=new Map((await query(`SELECT id,source_id FROM posts WHERE user_id=$1 AND source='ig_clone'`,[userId])).rows.map(x=>[x.source_id,x.id]));
 const still=new Set(items.map(x=>x.code));
 for(const [code,pid] of old) if(!still.has(code)) await query('DELETE FROM posts WHERE id=$1 AND user_id=$2',[pid,userId]);
 for(const s of saved){
  const v=[old.get(s.code)||id(),userId,s.kind,s.media.url,s.video?'video':'image',s.thumb,s.caption,s.audio.slice(0,120),s.media.key,s.media.width||s.width,s.media.height||s.height,s.views,
    s.code,s.url,s.likes,s.comments,JSON.stringify(s.meta),s.at];
  await query(`INSERT INTO posts(id,user_id,kind,media_url,media_type,thumbnail_url,caption,audio_label,storage_key,media_width,media_height,view_count,
   source,source_id,source_url,ext_likes,ext_comments,ext_meta,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'ig_clone',$13,$14,$15,$16,$17,COALESCE($18::timestamptz,now()))
   ON CONFLICT(id) DO UPDATE SET kind=EXCLUDED.kind,media_url=EXCLUDED.media_url,media_type=EXCLUDED.media_type,thumbnail_url=EXCLUDED.thumbnail_url,
   caption=EXCLUDED.caption,audio_label=EXCLUDED.audio_label,storage_key=EXCLUDED.storage_key,media_width=EXCLUDED.media_width,media_height=EXCLUDED.media_height,
   view_count=EXCLUDED.view_count,source_url=EXCLUDED.source_url,ext_likes=EXCLUDED.ext_likes,ext_comments=EXCLUDED.ext_comments,ext_meta=EXCLUDED.ext_meta,created_at=EXCLUDED.created_at`,v); }
 await query(`UPDATE users SET display_name=$2,bio=$3,avatar_url=COALESCE($4,avatar_url),profile_display_username=$5,
  profile_display_posts=$6,profile_display_followers=$7,profile_display_following=$8,ig_clone_active=TRUE,updated_at=now() WHERE id=$1`,
  [userId,profile.full_name.slice(0,60)||profile.username,profile.biography.slice(0,1000),avatar,profile.username,profile.posts,profile.followers,profile.following]);
 await setState(userId,{status:'done',stage:'Clone ho gaya',error:null,profile:JSON.stringify(profile),imported_count:saved.length,finished_at:new Date().toISOString()});
}

function stateOut(r){ if(!r) return {clone:null};
 // A job that stopped updating (server restarted mid-clone) is reported as failed, never as forever "running".
 const stale=['queued','running'].includes(r.status)&&Date.now()-new Date(r.updated_at).getTime()>15*60*1000&&!jobs.has(r.user_id);
 return {clone:{username:r.ig_username,url:r.ig_url,status:stale?'error':r.status,stage:r.stage,error:stale?'Clone beech mein ruk gaya, dobara try karo':r.error,
  imported_count:r.imported_count,profile:r.profile,started_at:r.started_at,finished_at:r.finished_at}}; }

module.exports=function(r){
 r.get('/me/api-keys',auth,wrap(async(req,res)=>{ const {rows}=await query('SELECT provider,last4,updated_at FROM user_api_keys WHERE user_id=$1',[req.user.id]);
  const out={apify:{added:false},gemini:{added:false}}; for(const k of rows) out[k.provider]={added:true,last4:k.last4,updated_at:k.updated_at}; res.json({keys:out}); }));
 r.put('/me/api-keys/:provider',auth,wrap(async(req,res)=>{ const p=req.params.provider; if(!['apify','gemini'].includes(p)) fail(404,'Unknown provider');
  const k=String(req.body?.key??'').trim(); if(k.length<10||k.length>300||/\s/.test(k)) fail(400,'API key theek nahi lag rahi');
  await query(`INSERT INTO user_api_keys(user_id,provider,key_enc,last4) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,provider) DO UPDATE SET key_enc=$3,last4=$4,updated_at=now()`,
   [req.user.id,p,enc(k),k.slice(-4)]); res.json({ok:true,provider:p,added:true,last4:k.slice(-4)}); }));
 r.delete('/me/api-keys/:provider',auth,wrap(async(req,res)=>{ await query('DELETE FROM user_api_keys WHERE user_id=$1 AND provider=$2',[req.user.id,String(req.params.provider)]); res.json({ok:true}); }));
 r.get('/me/instagram/clone',auth,wrap(async(req,res)=>{ res.json(stateOut((await query('SELECT * FROM instagram_clones WHERE user_id=$1',[req.user.id])).rows[0])); }));
 r.post('/me/instagram/clone',auth,wrap(async(req,res)=>{ const uid=req.user.id;
  let handle=req.body?.username, url=req.body?.url;
  if(req.body?.refresh){ const cur=(await query('SELECT ig_username FROM instagram_clones WHERE user_id=$1',[uid])).rows[0]; if(!cur) fail(400,'Pehle koi account clone karo'); handle=cur.ig_username; url=''; }
  handle=parseHandle(handle,url);
  if(jobs.has(uid)) fail(409,'Ek clone pehle se chal raha hai, us ke khatam hone ka intezar karo');
  const token=await userKey(uid,'apify'); if(!token) fail(400,'Pehle apni Apify API key add karo');
  await query(`INSERT INTO instagram_clones(user_id,ig_username,ig_url,status,stage,error,started_at,finished_at) VALUES($1,$2,$3,'queued','Shuru ho raha hai',NULL,now(),NULL)
   ON CONFLICT(user_id) DO UPDATE SET ig_username=$2,ig_url=$3,status='queued',stage='Shuru ho raha hai',error=NULL,started_at=now(),finished_at=NULL,updated_at=now()`,
   [uid,handle,`https://www.instagram.com/${handle}/`]);
  const job=doClone(uid,handle,token).catch(async e=>{ console.error('clone failed',e.message);
   await setState(uid,{status:'error',stage:'',error:String(e.message||'Clone fail ho gaya').slice(0,300),finished_at:new Date().toISOString()}).catch(()=>{}); })
   .finally(()=>jobs.delete(uid));
  jobs.set(uid,job); if(module.exports._onJob) module.exports._onJob(job);
  res.status(202).json(stateOut((await query('SELECT * FROM instagram_clones WHERE user_id=$1',[uid])).rows[0])); }));
};
module.exports._internals={parseHandle,shapeItem,enc,dec,userKey,runActor};
