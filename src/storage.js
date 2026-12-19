const fs=require('fs'),path=require('path'),crypto=require('crypto');
// Storage abstraction: local disk (dev) | cloudinary (production).
// Render's free filesystem is ephemeral: local uploads disappear on redeploy/restart.
async function saveMedia(file, folder='chaosgram'){
  const driver=process.env.STORAGE_DRIVER||'local';
  if(driver==='cloudinary') return cloudinary(file,folder);
  const ext=(path.extname(file.originalname||'')|| (file.mimetype.startsWith('video')?'.mp4':'.jpg')).toLowerCase().replace(/[^.a-z0-9]/g,'');
  const name=crypto.randomUUID()+ext, dir=path.join(__dirname,'..',process.env.UPLOAD_DIR||'uploads');
  await fs.promises.mkdir(dir,{recursive:true}); await fs.promises.writeFile(path.join(dir,name),file.buffer);
  return {url:`/uploads/${name}`,key:name};
}
async function cloudinary(file,folder){
  const {CLOUDINARY_CLOUD_NAME:cloud,CLOUDINARY_API_KEY:key,CLOUDINARY_API_SECRET:secret}=process.env;
  if(!cloud||!key||!secret) throw Object.assign(new Error('Cloudinary env vars missing'),{status:500});
  const ts=Math.floor(Date.now()/1000), sig=crypto.createHash('sha1').update(`folder=${folder}&timestamp=${ts}${secret}`).digest('hex');
  const form=new FormData(); form.append('file',new Blob([file.buffer],{type:file.mimetype}),file.originalname||'upload');
  form.append('api_key',key); form.append('timestamp',String(ts)); form.append('folder',folder); form.append('signature',sig);
  const type=file.mimetype.startsWith('video')?'video':'image';
  const r=await fetch(`https://api.cloudinary.com/v1_1/${cloud}/${type}/upload`,{method:'POST',body:form});
  const j=await r.json(); if(!r.ok) throw Object.assign(new Error(j.error?.message||'Upload failed'),{status:502});
  return {url:j.secure_url,key:j.public_id};
}
module.exports={saveMedia};
