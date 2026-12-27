// "Your dashboard" editor: only what the owner typed is stored (sparse), so
// every field left alone keeps following the tracked number.
//  - PUT /me/dashboard/custom {days,data}  - DELETE /me/dashboard/custom?days=
//  - GET /me/dashboard (api.js) returns the saved row as period.custom
const {query}=require('./db'), {fail,wrap,auth}=require('./helpers');
const TYPE='(story|post|reel|live)';
const NUM=new RegExp(`^(views|viewers|follower_views|non_follower_views|followers|net|follows|unfollows|profile_visits|bio_link_taps|business_address_taps|vt_${TYPE}_[fn]|in_(all|likes|comments|reposts|shares|saves)_${TYPE}_[fn])$`);
const TEXT=/^(pct_(views|viewers|follower_views|non_follower_views|followers)|date_(start|mid|end))$/;
const SERIES=/^s_(views|viewers|follower_views|non_follower_views|followers|net|follows|unfollows)$/;
const LIST=/^(gender|age|countries|cities|languages)$/;
const period=v=>{ const n=+v; if(![7,30,90].includes(n)) fail(400,'days must be 7, 30 or 90'); return n; };
function num(v,k,signed){ const n=typeof v==='number'?v:NaN;
 if(!Number.isFinite(n)||Math.abs(n)>1e12||(n<0&&!signed)) fail(400,`${k} is not a valid number`); return Math.round(n*100)/100; }
function clean(d){
 if(!d||typeof d!=='object'||Array.isArray(d)) fail(400,'data must be an object');
 const out={};
 for(const [k,v] of Object.entries(d)){ if(v===null||v===undefined) continue;
  if(NUM.test(k)) out[k]=num(v,k,k==='net');
  else if(TEXT.test(k)) out[k]=String(v).trim().slice(0,40);
  else if(SERIES.test(k)){ if(!Array.isArray(v)||v.length<2||v.length>90) fail(400,`${k} must be 2 to 90 numbers`); out[k]=v.map(x=>num(x,k,k==='s_net')); }
  else if(LIST.test(k)){ if(!Array.isArray(v)||v.length>20) fail(400,`${k} must be up to 20 rows`);
   const p=x=>{ if(x===null||x===undefined) return null; const n=num(x,k); if(n>100) fail(400,`${k}: percent cannot be over 100`); return n; };
   out[k]=v.map(r=>{ const label=String(r?.label??'').trim().slice(0,60); if(!label) fail(400,`Every ${k} row needs a name`);
    return k==='age'?{label,women:p(r.women),men:p(r.men)}:{label,value:p(r.value)}; }); }
  else if(k==='active'){ if(!Array.isArray(v)||v.length!==7||v.some(r=>!Array.isArray(r)||r.length!==8)) fail(400,'active must be 7 days of 8 numbers');
   out.active=v.map(r=>r.map(x=>num(x,k))); }
 }
 return out; }
async function dashboardCustom(userId,days){ const c=(await query('SELECT data,updated_at FROM dashboard_custom WHERE user_id=$1 AND days=$2',[userId,days])).rows[0];
 return c?{data:c.data||{},updated_at:c.updated_at}:null; }
function routes(r){
 r.put('/me/dashboard/custom',auth,wrap(async(req,res)=>{ const days=period(req.body?.days), data=clean(req.body?.data);
  await query(`INSERT INTO dashboard_custom(user_id,days,data) VALUES($1,$2,$3::jsonb)
   ON CONFLICT(user_id,days) DO UPDATE SET data=EXCLUDED.data,updated_at=now()`,[req.user.id,days,JSON.stringify(data)]);
  res.json({custom:await dashboardCustom(req.user.id,days)}); }));
 r.delete('/me/dashboard/custom',auth,wrap(async(req,res)=>{ await query('DELETE FROM dashboard_custom WHERE user_id=$1 AND days=$2',[req.user.id,period(req.query.days)]);
  res.json({ok:true,custom:null}); }));
}
module.exports={routes,dashboardCustom};
