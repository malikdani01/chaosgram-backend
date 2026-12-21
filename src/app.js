require('dotenv').config();
const express=require('express'),cors=require('cors'),helmet=require('helmet'),path=require('path');
const app=express();
app.set('trust proxy',1);
app.use(helmet({crossOriginResourcePolicy:{policy:'cross-origin'}}));
// CORS allow-list. Production: ONLY the exact origins in CORS_ORIGINS (the real
// front-end URL) — never '*', which is ignored if someone sets it. Development
// (NODE_ENV != production) also allows the local front-end dev server, even when
// CORS_ORIGINS is set. Trailing slashes are stripped: an Origin header never has
// one, so "https://x.onrender.com/" in env would otherwise silently never match.
const origins=new Set((process.env.CORS_ORIGINS||'').split(',').map(s=>s.trim().replace(/\/+$/,'')).filter(s=>s&&s!=='*'));
if(process.env.NODE_ENV!=='production') for(const o of ['http://localhost:8000','http://127.0.0.1:8000']) origins.add(o);
app.use(cors({origin:(o,cb)=>cb(null,!o||origins.has(o)),credentials:true})); // no Origin = curl/health check, not a browser
// 2mb both ways: the urlencoded default (100kb) would be a hidden cap under
// the admin text limits (a 50000-char message/caption in a non-Latin script).
app.use(express.json({limit:'2mb'})); app.use(express.urlencoded({extended:true,limit:'2mb'}));
app.use((req,res,next)=>{const t=Date.now();res.on('finish',()=>console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now()-t}ms`));next();}); // never logs bodies/tokens
app.use('/uploads',express.static(path.join(__dirname,'..',process.env.UPLOAD_DIR||'uploads')));
app.get('/',(req,res)=>res.json({service:'chaosgram-api',health:'/api/health',docs:'See API.md'}));
app.use('/api',require('./api'));
app.use((req,res)=>res.status(404).json({error:'Not found'}));
app.use((err,req,res,next)=>{ const s=err.status||(err.code==='LIMIT_FILE_SIZE'?413:500);
 if(s>=500) console.error(err); res.status(s).json({error:s>=500&&process.env.NODE_ENV==='production'?'Server error':err.message}); });
module.exports=app;
