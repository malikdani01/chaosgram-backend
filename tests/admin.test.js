process.env.NODE_ENV='test'; process.env.USE_PGLITE='1'; process.env.ALLOW_REGISTER='1'; process.env.JWT_SECRET='test-secret-test-secret-test-secret-1234';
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
  const late=await reg('late.user'); ok('registration reopened',late.s===201);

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
   fc.accent_color==='#0095f6'&&fc.caption_limit===10000&&fc.upload_max_mb===100&&fc.story_hours===24&&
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
  await call('PUT','/admin/config',{token:A,body:{feed_mode:'followed',caption_limit:10000,upload_max_mb:100,story_hours:24,feature_boost:true}});

  // per-page controls: exact defaults, PUT types/ranges/lengths, server enforcement
  const PAGE_BOOLS=['feature_search','feature_comments','feature_likes','feature_reposts','feature_shares',
   'feature_saves','feature_notifications','feature_create_posts','feature_notes','show_verified_ticks',
   'home_show_stories','home_show_follow_pill','home_show_counts','reels_show_counts','reels_show_progress',
   'reels_autoplay','inbox_show_notes','inbox_show_unread_dot','search_show_views','search_include_reels',
   'search_include_posts','profile_show_stats','profile_show_reel_views','profile_show_symbol',
   'profile_show_add_banners','posts_default_sound','posts_show_views_row','insights_show_engagement',
   'insights_show_audience','yourdash_show_performance','yourdash_show_content','yourdash_show_audience',
   'notifications_show_badge','stories_show_your_story'];
  let pc=(await call('GET','/config')).j;
  ok('34 per-page bools default true',PAGE_BOOLS.length===34&&PAGE_BOOLS.every(k=>pc[k]===true));
  ok('per-page text defaults',pc.reels_title==='Reels'&&pc.profile_dashboard_text==='Your dashboard'&&
   pc.boost_button_text==='Boost post'&&pc.notifications_title==='Notifications'&&
   pc.comments_title==='Comments'&&pc.home_empty_text===''&&pc.login_subtitle===''&&pc.signup_subtitle==='');
  ok('per-page number defaults (v53: big, no limitation)',pc.comment_limit===5000&&pc.message_limit===10000&&pc.bio_limit===1000&&
   pc.insights_min_people===3&&pc.explore_limit===200&&pc.caption_limit===10000&&pc.upload_max_mb===100&&pc.story_hours===24);
  // v53 full controls: 47 new bools, all true except comments_newest_first
  const V53_BOOLS=['double_tap_like','feature_follows','nav_show_inbox_badge','comments_show_timestamps',
   'home_autoplay_videos','home_videos_muted','home_show_caption','home_show_comments_line',
   'home_show_timestamp','home_show_filter','home_show_create_button','home_show_notifications_heart',
   'home_include_videos','home_include_photos','reels_show_caption','reels_show_follow_button',
   'reels_show_audio_line','reels_show_create_button','reels_show_friends','reels_loop_videos',
   'inbox_show_tabs','inbox_show_search','inbox_show_filter','inbox_show_compose','inbox_show_timestamps',
   'search_show_users','search_show_saved_button','profile_tab_reels','profile_tab_reposts',
   'profile_tab_tagged','profile_show_share_button','profile_show_dashboard_card','profile_show_note_bubble',
   'profile_show_bio','profile_show_create_button','posts_show_caption','posts_show_timestamp',
   'posts_autoplay_videos','stories_show_ring','insights_show_boost_row','yourdash_show_tools',
   'create_show_post_option','create_show_reel_option','create_show_story_option',
   'signup_show_optional_fields','signup_show_bio'];
  ok('46 v53 bools default true, comments_newest_first false',V53_BOOLS.length===46&&
   V53_BOOLS.every(k=>pc[k]===true)&&pc.comments_newest_first===false);
  let pp=await call('PUT','/admin/config',{token:A,body:{home_show_counts:false,reels_autoplay:false,
   reels_title:'Clips',boost_button_text:'Promote',home_empty_text:'Follow someone to start',
   login_subtitle:'Welcome back',signup_subtitle:'Join us',notifications_title:'Alerts',
   comments_title:'Replies',profile_dashboard_text:'My numbers'}});
  ok('per-page PUT round-trip',pp.j.home_show_counts===false&&pp.j.reels_autoplay===false&&
   pp.j.reels_title==='Clips'&&pp.j.boost_button_text==='Promote'&&
   pp.j.home_empty_text==='Follow someone to start'&&pp.j.login_subtitle==='Welcome back'&&
   pp.j.signup_subtitle==='Join us'&&pp.j.notifications_title==='Alerts'&&
   pp.j.comments_title==='Replies'&&pp.j.profile_dashboard_text==='My numbers');
  let pl=await call('PUT','/admin/config',{token:A,body:{reels_title:'x'.repeat(200),
   profile_dashboard_text:'y'.repeat(200),home_empty_text:'z'.repeat(500),login_subtitle:'w'.repeat(500)}});
  ok('text lengths capped 60/80/300/200',pl.j.reels_title.length===60&&
   pl.j.profile_dashboard_text.length===80&&pl.j.home_empty_text.length===300&&pl.j.login_subtitle.length===200);
  let pb=await call('PUT','/admin/config',{token:A,body:{reels_title:'  ',home_show_counts:true,reels_autoplay:true,
   profile_dashboard_text:'Your dashboard',boost_button_text:'Boost post',notifications_title:'Notifications',
   comments_title:'Comments',home_empty_text:'',login_subtitle:'',signup_subtitle:''}});
  ok('blanked title reads as default, empty-able texts stay empty',pb.j.reels_title==='Reels'&&
   pb.j.home_empty_text===''&&pb.j.login_subtitle==='');
  ok('bad ranges/types 400 (incl. insights floor 3)',
   (await call('PUT','/admin/config',{token:A,body:{insights_min_people:2}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{insights_min_people:101}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{explore_limit:5}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{explore_limit:501}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{comment_limit:0}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{comment_limit:20001}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{message_limit:50001}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{caption_limit:50001}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{upload_max_mb:101}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{story_hours:721}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{bio_limit:5001}})).s===400&&
   (await call('PUT','/admin/config',{token:A,body:{feature_likes:'yes'}})).s===400);
  const setCfg=body=>call('PUT','/admin/config',{token:A,body});

  // action switches off: creating 403s with a clean message, undoing/reading still work
  const conv=await call('POST','/conversations',{token:C,body:{username:'ali.frames'}});
  const convId=conv.j.conversation.id;
  await setCfg({feature_comments:false,feature_likes:false,feature_reposts:false,
   feature_shares:false,feature_saves:false,feature_messages:false});
  let off1=await call('POST',`/posts/${pid}/comments`,{token:C,body:{body:'hi'}});
  ok('comments off 403',off1.s===403&&off1.j.error==='Comments are turned off');
  ok('likes/reposts/shares/saves off 403',
   (await call('POST',`/posts/${pid}/like`,{token:C})).j.error==='Likes are turned off'&&
   (await call('POST',`/posts/${pid}/repost`,{token:C})).s===403&&
   (await call('POST',`/posts/${pid}/share`,{token:C})).s===403&&
   (await call('POST',`/posts/${pid}/save`,{token:C})).s===403);
  ok('no admin bypass: admin like also 403',(await call('POST',`/posts/${pid}/like`,{token:A})).s===403);
  ok('unlike still works while off',(await call('DELETE',`/posts/${pid}/like`,{token:C})).s===200);
  ok('messages off: send + new conversation 403, reading fine',
   (await call('POST',`/conversations/${convId}/messages`,{token:C,body:{body:'salam'}})).s===403&&
   (await call('POST','/conversations',{token:C,body:{username:'owner.one'}})).s===403&&
   (await call('GET','/conversations',{token:C})).s===200);
  await setCfg({feature_comments:true,feature_likes:true,feature_reposts:true,feature_shares:true,
   feature_saves:true,feature_messages:true,comment_limit:10,message_limit:12,bio_limit:10});
  ok('switches back on work at once (cache cleared by PUT)',
   (await call('POST',`/posts/${pid}/like`,{token:C})).s===200&&
   (await call('POST',`/posts/${pid}/share`,{token:C})).s===200);
  let cm=await call('POST',`/posts/${pid}/comments`,{token:C,body:{body:'this comment is much longer than ten'}});
  ok('comment_limit cuts to 10',cm.s===201&&cm.j.comment.body.length===10);
  let ms=await call('POST',`/conversations/${convId}/messages`,{token:C,body:{body:'this message is much longer than twelve'}});
  ok('message_limit cuts to 12',ms.s===201&&ms.j.message.body.length===12);
  ok('bio_limit on profile edit',
   (await call('PATCH','/users/me/profile',{token:C,body:{bio:'a bio that is far too long'}})).j.user.bio.length===10);
  let bioReg=await call('POST','/auth/register',{body:{username:'bio.user',email:'bio.user@example.com',
   password:'password123',bio:'a signup bio that is far too long'}});
  ok('bio_limit on signup',bioReg.s===201&&bioReg.j.user.bio.length===10);
  await call('DELETE',`/admin/users/${bioReg.j.user.id}`,{token:A}); // later counts stay as they were
  await setCfg({comment_limit:5000,message_limit:10000,bio_limit:1000});

  // creation switches
  await setCfg({feature_stories:false});
  ok('stories off 403',(await call('POST','/stories',{token:C,form:mk('')})).s===403);
  await setCfg({feature_stories:true,feature_reels:false});
  ok('reels off 403 both doors, plain post still fine',
   (await call('POST','/reels',{token:C,form:mk('r')})).s===403&&
   (await call('POST','/posts',{token:C,form:mk('r','reel')})).s===403&&
   (await call('POST','/posts',{token:C,form:mk('plain photo')})).s===201);
  await setCfg({feature_reels:true,feature_create_posts:false});
  let cp=await call('POST','/posts',{token:C,form:mk('x')});
  ok('create_posts off 403 posts+reels',cp.s===403&&cp.j.error==='Creating posts is turned off'&&
   (await call('POST','/reels',{token:C,form:mk('x')})).s===403);
  ok('story still allowed when only posts are off',(await call('POST','/stories',{token:C,form:mk('')})).s===201);
  await setCfg({feature_create_posts:true});

  // explore_limit: default size and ceiling
  while((await call('GET','/explore?limit=200')).j.items.length<8)
   await call('POST','/posts',{token:A,form:mk('fill')});
  const exploreAll=(await call('GET','/explore?limit=200')).j.items.length;
  await setCfg({explore_limit:6});
  ok('explore_limit caps default and greedy limit, smaller limit honoured',
   (await call('GET','/explore')).j.items.length===6&&
   (await call('GET','/explore?limit=100')).j.items.length===6&&
   (await call('GET','/explore?limit=2')).j.items.length===2);
  await setCfg({explore_limit:200});
  ok('explore_limit restored',(await call('GET','/explore')).j.items.length===exploreAll);

  // insights_min_people: 3 real viewers with a country on the admin's own post
  const L=late.j.access_token;
  for(const t of [B,C,L]){
   await call('PATCH','/users/me/profile',{token:t,body:{country:'Pakistan'}});
   await call('POST',`/posts/${own.j.post.id}/view`,{token:t,body:{source:'home'}}); }
  let ins=(await call('GET',`/posts/${own.j.post.id}/insights`,{token:A})).j.insights;
  ok('audience shown at min 3',ins.audience.country_sample===3&&
   ins.audience.country.length===1&&ins.audience.country[0].count===3);
  await setCfg({insights_min_people:4});
  ins=(await call('GET',`/posts/${own.j.post.id}/insights`,{token:A})).j.insights;
  ok('audience withheld at min 4, sample still honest',ins.audience.country.length===0&&
   ins.audience.country_sample===3);
  // dashboard demographics follow the same floor: 3 followers with a country
  for(const t of [B,C,L]) await call('POST','/users/owner.one/follow',{token:t});
  let dash=(await call('GET','/me/dashboard',{token:A})).j.dashboard;
  ok('dashboard countries withheld at min 4',dash.period.audience.countries.sample===3&&
   dash.period.audience.countries.items.length===0);
  await setCfg({insights_min_people:3});
  dash=(await call('GET','/me/dashboard',{token:A})).j.dashboard;
  ok('dashboard countries shown back at min 3',dash.period.audience.countries.items.length===1&&
   dash.period.audience.countries.items[0].count===3);

  // disable: login + refresh blocked, re-enable restores
  const cRefresh=c.j.refresh_token;
  await call('PATCH',`/admin/users/${cid}`,{token:A,body:{is_disabled:true}});
  let dis=await call('POST','/auth/login',{body:{username:'real.user',password:'password123'}});
  ok('disabled login 403',dis.s===403&&/disabled/i.test(dis.j.error));
  ok('disabled refresh blocked',(await call('POST','/auth/refresh',{body:{refresh_token:cRefresh}})).s>=401);
  await call('PATCH',`/admin/users/${cid}`,{token:A,body:{is_disabled:false}});
  let again=await call('POST','/auth/login',{body:{username:'real.user',password:'password123'}});
  ok('re-enabled, but password login is admin only',again.s===403&&/key/i.test(again.j.error));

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
  // v53: switch round-trip, real ceilings end to end, follows + comment order.
  // (Only owner.one + real.user are left by now; own post still exists.)
  let v53=await setCfg({double_tap_like:false,home_videos_muted:false,profile_tab_tagged:false,
   stories_show_ring:false,create_show_reel_option:false,signup_show_bio:false,comments_newest_first:true});
  ok('v53 switches PUT round-trip',v53.j.double_tap_like===false&&v53.j.home_videos_muted===false&&
   v53.j.profile_tab_tagged===false&&v53.j.stories_show_ring===false&&v53.j.create_show_reel_option===false&&
   v53.j.signup_show_bio===false&&v53.j.comments_newest_first===true&&v53.j.feature_follows===true);
  ok('v53 switch bad type 400',(await setCfg({double_tap_like:'yes'})).s===400);
  await setCfg({double_tap_like:true,home_videos_muted:true,profile_tab_tagged:true,stories_show_ring:true,
   create_show_reel_option:true,signup_show_bio:true,comments_newest_first:false});
  let ceil=await setCfg({caption_limit:50000,comment_limit:20000,message_limit:50000,bio_limit:5000,
   explore_limit:500,upload_max_mb:100,story_hours:720});
  ok('v53 ceilings accepted',ceil.s===200&&ceil.j.caption_limit===50000&&ceil.j.comment_limit===20000&&
   ceil.j.message_limit===50000&&ceil.j.bio_limit===5000&&ceil.j.explore_limit===500&&
   ceil.j.upload_max_mb===100&&ceil.j.story_hours===720);
  // No smaller hardcoded cap anywhere under the config: a 20000-char comment
  // also proves migration 010 widened the old 2200 database CHECK.
  let longComment=await call('POST',`/posts/${own.j.post.id}/comments`,{token:C,body:{body:'c'.repeat(20000)}});
  ok('20000-char comment stored whole',longComment.s===201&&longComment.j.comment.body.length===20000);
  let longPost=await call('POST','/posts',{token:A,form:mk('x'.repeat(50000))});
  ok('50000-char caption stored whole',longPost.s===201&&longPost.j.post.caption.length===50000);
  const conv2=(await call('POST','/conversations',{token:C,body:{username:'owner.one'}})).j.conversation.id;
  let longMsg=await call('POST',`/conversations/${conv2}/messages`,{token:C,body:{body:'m'.repeat(50000)}});
  ok('50000-char message stored whole',longMsg.s===201&&longMsg.j.message.body.length===50000);
  ok('5000-char bio stored whole',
   (await call('PATCH','/users/me/profile',{token:C,body:{bio:'b'.repeat(5000)}})).j.user.bio.length===5000);
  let back=await setCfg({caption_limit:10000,comment_limit:5000,message_limit:10000,bio_limit:1000,
   explore_limit:200,upload_max_mb:100,story_hours:24});
  ok('v53 defaults restored',back.j.caption_limit===10000&&back.j.comment_limit===5000&&
   back.j.message_limit===10000&&back.j.bio_limit===1000&&back.j.explore_limit===200&&back.j.story_hours===24);

  // feature_follows: creating a follow 403s, unfollowing always works
  ok('real.user follows owner (setup)',(await call('POST','/users/owner.one/follow',{token:C})).j.is_following===true);
  await setCfg({feature_follows:false});
  ok('unfollow still works while follows off',
   (await call('DELETE','/users/owner.one/follow',{token:C})).j.is_following===false);
  let fOff=await call('POST','/users/owner.one/follow',{token:C});
  ok('follows off 403, no admin bypass',fOff.s===403&&fOff.j.error==='Follows are turned off'&&
   (await call('POST','/users/real.user/follow',{token:A})).s===403);
  await setCfg({feature_follows:true});
  ok('follows back on at once',(await call('POST','/users/owner.one/follow',{token:C})).j.is_following===true);

  // comments_newest_first: server ORDER BY, default oldest first
  let orderPost=(await call('POST','/posts',{token:A,form:mk('order check')})).j.post.id;
  await call('POST',`/posts/${orderPost}/comments`,{token:C,body:{body:'first comment'}});
  await new Promise(res=>setTimeout(res,25)); // distinct created_at, no tie
  await call('POST',`/posts/${orderPost}/comments`,{token:C,body:{body:'second comment'}});
  ok('comments oldest first by default',
   (await call('GET',`/posts/${orderPost}/comments`)).j.comments.map(x=>x.body).join('|')==='first comment|second comment');
  await setCfg({comments_newest_first:true});
  ok('comments newest first when switched on',
   (await call('GET',`/posts/${orderPost}/comments`)).j.comments.map(x=>x.body).join('|')==='second comment|first comment');
  await setCfg({comments_newest_first:false});
  ok('comments back to oldest first',
   (await call('GET',`/posts/${orderPost}/comments`)).j.comments[0].body==='first comment');
  console.log(`\n${n}/${n} admin tests PASS`);
 } finally { srv.close(); await close(); }
})().catch(e=>{console.error('TEST FAILURE',e);process.exit(1);});
