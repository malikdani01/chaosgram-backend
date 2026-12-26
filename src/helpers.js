const crypto=require('crypto'), jwt=require('jsonwebtoken'), {query}=require('./db');
const id=()=>crypto.randomUUID();
const fail=(status,msg)=>{throw Object.assign(new Error(msg),{status})};
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
function publicUser(u){ if(!u)return null; return {id:u.id,username:u.username,display_name:u.display_name,bio:u.bio,avatar_url:u.avatar_url,is_verified:!!u.is_verified,created_at:u.created_at,
 ...(u.posts_count!==undefined?{posts_count:u.profile_display_posts==null?+u.posts_count:+u.profile_display_posts,followers_count:u.profile_display_followers==null?+u.followers_count:+u.profile_display_followers,following_count:u.profile_display_following==null?+u.following_count:+u.profile_display_following,is_following:!!u.is_following}:{}),profile_display_posts:u.profile_display_posts==null?null:+u.profile_display_posts,profile_display_followers:u.profile_display_followers==null?null:+u.profile_display_followers,profile_display_following:u.profile_display_following==null?null:+u.profile_display_following,profile_display_dashboard_views:u.profile_display_dashboard_views==null?null:+u.profile_display_dashboard_views,profile_display_dashboard_text:u.profile_display_dashboard_text||null,profile_display_username:u.profile_display_username||null,ig_clone_active:!!u.ig_clone_active}; }
function secret(){ const s=process.env.JWT_SECRET; if(!s||s.length<32){ if(process.env.NODE_ENV==='production') throw new Error('JWT_SECRET must be at least 32 chars'); return 'dev-only-chaosgram-secret-change-me-32chars';} return s;}
// kid = the access key that opened this session; none = admin password login
async function issueTokens(user,kid=null){
 const access_token=jwt.sign({sub:user.id,username:user.username,...(kid?{kid}:{})},secret(),{expiresIn:process.env.JWT_EXPIRES_IN||'1h'});
 const refresh_token=crypto.randomBytes(48).toString('base64url');
 const hash=crypto.createHash('sha256').update(refresh_token).digest('hex');
 await query(`INSERT INTO refresh_tokens(id,user_id,token_hash,expires_at,access_key_id) VALUES($1,$2,$3,now()+interval '30 days',$4)`,[id(),user.id,hash,kid]);
 return {access_token,refresh_token,token_type:'Bearer',expires_in:3600};
}
/* The private half of a user, added EXPLICITLY and only to responses about
   the signed-in user themselves. publicUser() whitelists its fields and never
   includes these, so profiles, search, comments and posts cannot leak them.
   A key session is never an admin session, even on the admin's own account. */
const privateSelf=(u,kid)=>({is_admin:!!u.is_admin&&!kid,birth_year:u.birth_year==null?null:+u.birth_year,gender:u.gender||null,country:u.country||null,city:u.city||null,language:u.language||null});
// Key sessions re-check their key on every request: ban/remove works at once.
async function auth(req,res,next){ try{ const h=req.headers.authorization||''; if(!h.startsWith('Bearer ')) fail(401,'Login required');
 req.user=jwt.verify(h.slice(7),secret()); req.user.id=req.user.sub;
 if(req.user.kid){ let k; try{ k=(await query('SELECT is_banned FROM access_keys WHERE id=$1',[req.user.kid])).rows[0]; }catch(e){ return next(Object.assign(e,{status:500})); }
  if(!k||k.is_banned) fail(401,'This key no longer works'); }
 }catch(e){ return next(e.status?e:Object.assign(new Error('Invalid or expired token'),{status:401})); }
 next(); }
function optionalAuth(req,res,next){ if(req.headers.authorization) return auth(req,res,next); req.user=null; next(); }
const meId=req=>req.user?.id||'';
async function notify(userId,actorId,type,postId=null,commentId=null){ if(userId===actorId)return;
 await query('INSERT INTO notifications(id,user_id,actor_id,type,post_id,comment_id) VALUES($1,$2,$3,$4,$5,$6)',[id(),userId,actorId,type,postId,commentId]); }
const page=req=>({limit:Math.min(Math.max(+req.query.limit||30,1),100),offset:Math.max(+req.query.offset||0,0)});
// $1 is always the viewer id ('' when anonymous, so every *_by_me is false).
// shares_count and media_width/media_height are posts columns, so they arrive
// via p.* in every list built on this (feed, reels, explore, search, profile,
// saved, reposts) with no per-endpoint work. author_verified (not
// is_verified: the tick belongs to the author, not the post) rides along too.
function postSelect(where){ return `SELECT p.*,u.username,u.display_name,u.avatar_url,u.is_verified AS author_verified,
 (SELECT count(*) FROM likes l WHERE l.post_id=p.id)::int AS likes_count,
 (SELECT count(*) FROM comments c WHERE c.post_id=p.id)::int AS comments_count,
 (SELECT count(*) FROM saves s WHERE s.post_id=p.id)::int AS saves_count,
 (SELECT count(*) FROM reposts rp WHERE rp.post_id=p.id)::int AS reposts_count,
 EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked_by_me,
 EXISTS(SELECT 1 FROM saves s WHERE s.post_id=p.id AND s.user_id=$1) AS saved_by_me,
 EXISTS(SELECT 1 FROM reposts rp WHERE rp.post_id=p.id AND rp.user_id=$1) AS reposted_by_me,
 EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=$1 AND f.following_id=p.user_id) AS is_following
 FROM posts p JOIN users u ON u.id=p.user_id ${where}`; }
function shapePost(p){ const {storage_key,...r}=p;
 // One counter, two names: posts.view_count (001) is returned as views_count
 // (what the frontend reads) and view_count (older code) -- always identical.
 r.view_count=+(p.view_count||0); r.views_count=r.view_count; r.shares_count=+(p.shares_count||0);
 r.reposts_count=+(p.reposts_count||0);
 // Imported (Instagram clone) posts carry their public counts in ext_*; real Chaosgram likes/comments add on top.
 r.likes_count=+(p.likes_count||0)+(+p.ext_likes||0); r.comments_count=+(p.comments_count||0)+(+p.ext_comments||0); r.ext_likes=+(p.ext_likes||0); r.ext_comments=+(p.ext_comments||0); r.reposted_by_me=!!p.reposted_by_me; r.author_verified=!!p.author_verified;
 // Natural pixel size: numbers, or null when unknown (pre-003 rows, unmeasured
 // uploads) — never 0/undefined, so the frontend can branch on null alone.
 r.media_width=p.media_width==null?null:+p.media_width;
 r.media_height=p.media_height==null?null:+p.media_height; return r; }
module.exports={id,fail,wrap,publicUser,privateSelf,issueTokens,auth,optionalAuth,meId,notify,page,postSelect,shapePost,secret};
