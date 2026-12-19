const app=require('./app'),{migrate}=require('./db');
(async()=>{ await migrate(); const p=process.env.PORT||4000;
 app.listen(p,()=>console.log(`Chaosgram API listening on ${p}`)); })().catch(e=>{console.error(e);process.exit(1);});
