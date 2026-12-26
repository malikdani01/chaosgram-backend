/* Access keys: the only way in for users. The admin makes a key in the panel,
   the person types it, done -- no email, no password, no signup. */
const express=require('express'),crypto=require('crypto'),rateLimit=require('express-rate-limit');
const {query}=require('./db'),{requireAdmin}=require('./admin');
const {id,fail,wrap,auth,publicUser,privateSelf,issueTokens,secret}=require('./helpers');
const r=express.Router();
const str=(v,max)=>String(v??'').trim().slice(0,max);
/* Capitals, spaces and dashes do not matter, so a phone keyboard cannot
   make a correct key fail. */
const normal=v=>String(v??'').normalize('NFKC').toLowerCase().replace(/[\s\-‐-―]/gu,'');
const lookup=k=>crypto.createHmac('sha256',secret()).update('access-key:'+normal(k)).digest('hex');
const sealKey=()=>crypto.createHash('sha256').update('access-key-seal:'+secret()).digest();
function seal(text){ const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',sealKey(),iv);
 const body=Buffer.concat([c.update(text,'utf8'),c.final()]);
 return Buffer.concat([iv,c.getAuthTag(),body]).toString('base64'); }
function unseal(s){ const b=Buffer.from(s,'base64'),d=crypto.createDecipheriv('aes-256-gcm',sealKey(),b.subarray(0,12));
 d.setAuthTag(b.subarray(12,28)); return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8'); }
const ALPHABET='ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const randomKey=()=>Array.from({length:4},()=>Array.from({length:4},()=>ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')).join('-');
const hint=k=>{ const c=Array.from(k); return '••••'+c.slice(-2).join(''); };

// Only wrong keys count, so normal logins never lock anyone out.
const keyLimiter=rateLimit({windowMs:15*60*1000,limit:10,skipSuccessfulRequests:true,standardHeaders:true,legacyHeaders:false,
 message:{error:'Too many wrong keys. Try again in 15 minutes.'}});
r.post('/auth/key',keyLimiter,wrap(async(req,res)=>{
 const typed=String(req.body?.key??'');
 if(!normal(typed)||typed.length>200) fail(400,'Enter your key');
 const k=(await query('SELECT * FROM access_keys WHERE key_lookup=$1',[lookup(typed)])).rows[0];
 if(!k) fail(401,'This key is not valid');
 if(k.is_banned) fail(403,'This key has been blocked');
 const u=(await query('SELECT * FROM users WHERE id=$1',[k.user_id])).rows[0];
 if(!u||u.is_disabled) fail(403,'Account disabled');
 await query('UPDATE access_keys SET last_used_at=now() WHERE id=$1',[k.id]);
 res.json({user:{...publicUser(u),...privateSelf(u,k.id)},...(await issueTokens(u,k.id))}); }));

const LIST=`SELECT k.id,k.name,k.key_hint,k.is_banned,k.created_at,k.last_used_at,k.user_id,u.username,u.avatar_url
 FROM access_keys k JOIN users u ON u.id=k.user_id`;
const one=async i=>(await query(LIST+' WHERE k.id=$1',[i])).rows[0];
r.get('/admin/keys',auth,requireAdmin,wrap(async(req,res)=>{
 res.json({keys:(await query(LIST+' ORDER BY k.created_at DESC')).rows}); }));
r.get('/admin/keys/:id/reveal',auth,requireAdmin,wrap(async(req,res)=>{
 const k=(await query('SELECT key_sealed FROM access_keys WHERE id=$1',[req.params.id])).rows[0];
 if(!k) fail(404,'Key not found');
 let key; try{ key=unseal(k.key_sealed); }catch{ fail(409,'This key cannot be shown any more. Make a new one.'); }
 res.set('Cache-Control','no-store').json({key}); }));

async function freshAccount(name){
 const base=(name.toLowerCase().replace(/[^a-z0-9._]+/g,'.').replace(/^[._]+|[._]+$/g,'').slice(0,20))||'user';
 for(let i=0;i<8;i++){
  const username=i||base.length<3?`${base}.${crypto.randomBytes(3).toString('hex')}`:base, uid=id();
  // no email and no password exist for a key account: the address is a reserved
  // placeholder and '!' is not a bcrypt hash, so password login can never match
  const x=await query(`INSERT INTO users(id,username,email,password_hash,display_name) VALUES($1,$2,$3,'!',$4)
   ON CONFLICT DO NOTHING RETURNING id`,[uid,username,`${uid}@key.invalid`,name]);
  if(x.rows.length) return uid; }
 fail(500,'Could not create the account'); }
r.post('/admin/keys',auth,requireAdmin,wrap(async(req,res)=>{
 const name=str(req.body?.name,60), own=req.body?.key!=null&&req.body.key!=='';
 if(!name) fail(400,'Name is required');
 const key=own?String(req.body.key).trim():randomKey(), len=Array.from(normal(key)).length;
 if(own&&(len<5||key.length>64)) fail(400,'Key must be 5 to 64 characters (spaces and dashes do not count)');
 const h=lookup(key);
 if((await query('SELECT 1 FROM access_keys WHERE key_lookup=$1',[h])).rows.length) fail(409,'This key is already in use');
 let userId=str(req.body?.user_id,80), created=false;
 if(userId){ if(!(await query('SELECT 1 FROM users WHERE id=$1',[userId])).rows.length) fail(404,'User not found'); }
 else { userId=await freshAccount(name); created=true; }
 const kid=id();
 const x=await query(`INSERT INTO access_keys(id,user_id,name,key_lookup,key_sealed,key_hint)
  VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (key_lookup) DO NOTHING RETURNING id`,[kid,userId,name,h,seal(key),hint(key)]);
 if(!x.rows.length){ if(created) await query('DELETE FROM users WHERE id=$1',[userId]); fail(409,'This key is already in use'); }
 res.status(201).set('Cache-Control','no-store').json({key,item:await one(kid)}); }));
r.patch('/admin/keys/:id',auth,requireAdmin,wrap(async(req,res)=>{
 if(typeof req.body?.is_banned!=='boolean') fail(400,'is_banned must be true or false');
 const x=await query('UPDATE access_keys SET is_banned=$2 WHERE id=$1 RETURNING id',[req.params.id,req.body.is_banned]);
 if(!x.rows.length) fail(404,'Key not found');
 if(req.body.is_banned) await query('UPDATE refresh_tokens SET revoked_at=now() WHERE access_key_id=$1 AND revoked_at IS NULL',[req.params.id]);
 res.json({ok:true,item:await one(req.params.id)}); }));
// Removes the key and its sessions. The account and everything in it stays.
r.delete('/admin/keys/:id',auth,requireAdmin,wrap(async(req,res)=>{
 const x=await query('DELETE FROM access_keys WHERE id=$1 RETURNING id',[req.params.id]);
 if(!x.rows.length) fail(404,'Key not found');
 res.json({ok:true}); }));
module.exports=r;
