require('dotenv').config();
// OPTIONAL demo data only. Invented usernames, unusable random passwords.
// Ammar creates his own chaoson_replay account himself via Register — never seeded here.
const bcrypt=require('bcryptjs'),crypto=require('crypto'),{query,migrate,close}=require('../src/db');
const F=(process.env.FRONTEND_URL||'http://localhost:8000').replace(/\/$/,'');
const demo=[['ali.frames','Ali Frames','a1.jpg'],['studio.north','Studio North','a2.jpg'],['zain.vlogs','Zain Vlogs','a3.jpg'],['sara.shoots','Sara Khan','a4.jpg'],['north.light','North Light','a5.jpg'],['techdaily','Tech Daily','a7.jpg']];
const posts=[['ali.frames','post','home.jpg','Golden hour did all the work.'],['studio.north','post','home2.jpg','Studio days, soft light.'],['zain.vlogs','post','s1.jpg','This view was worth every step.'],['sara.shoots','reel','s12.jpg','One take.'],['ali.frames','reel','s3.jpg','Wait for the last frame']];
(async()=>{await migrate(); const ids={};
 for(const [u,n,a] of demo){ const old=(await query('SELECT id FROM users WHERE username=$1',[u])).rows[0];
  if(old){ids[u]=old.id;continue;} ids[u]=crypto.randomUUID();
  await query('INSERT INTO users(id,username,email,password_hash,display_name,avatar_url,is_demo) VALUES($1,$2,$3,$4,$5,$6,TRUE)',
   [ids[u],u,u+'@demo.chaosgram.invalid',await bcrypt.hash(crypto.randomBytes(32).toString('hex'),12),n,`${F}/assets/${a}`]); }
 for(const [u,k,img,c] of posts){ const url=`${F}/assets/${img}`;
  if(!(await query('SELECT 1 FROM posts WHERE user_id=$1 AND media_url=$2',[ids[u],url])).rows.length)
   await query('INSERT INTO posts(id,user_id,kind,media_url,media_type,caption) VALUES($1,$2,$3,$4,$5,$6)',[crypto.randomUUID(),ids[u],k,url,'image',c]); }
 console.log('Demo seed done (invented users only).'); await close();})().catch(e=>{console.error(e);process.exit(1);});
