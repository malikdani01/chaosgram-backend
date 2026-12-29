const fs=require('fs'),path=require('path'),crypto=require('crypto');
// Storage abstraction: local disk (dev) | cloudinary (production).
// Render's free filesystem is ephemeral: local uploads disappear on redeploy/restart.
//
// saveMedia also returns {width,height} — the media's natural (display) pixel
// size, or nulls when unknown — so the API can store it and the feed can
// reserve the right aspect-ratio box before the media loads. Sources, in order:
//   1. Cloudinary's upload response (width/height, images AND videos), except
//      when our own header parse says the same numbers swapped: that is an
//      EXIF-rotated JPEG where Cloudinary reported the stored pixels and the
//      parse (which applies EXIF orientation) is how a browser shows it.
//   2. Our own header parse of the buffer (the only source on the local
//      driver, and the fallback if Cloudinary omits dimensions).
//   3. Nothing here — src/api.js may then accept client-sent dimensions.
// No image library: the sizes live in the first bytes of each format we allow.

const dims=(width,height)=>Number.isInteger(width)&&Number.isInteger(height)
  &&width>=1&&height>=1&&width<=100000&&height<=100000?{width,height}:null;

// Display size of an image buffer, or null for anything we cannot measure
// (videos, HEIC/HEIF, truncated/corrupt files). Sniffs magic bytes, so a
// wrong mimetype or filename cannot fake a format; never throws.
function imageDimensions(buf){
  try{
    if(!Buffer.isBuffer(buf)||buf.length<10) return null;
    // PNG: 8-byte signature, then IHDR (length+type), width/height BE32.
    if(buf.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))
       &&buf.toString('latin1',12,16)==='IHDR')
      return dims(buf.readUInt32BE(16),buf.readUInt32BE(20));
    // GIF: logical screen size, LE16 straight after the 6-byte header.
    if(/^GIF8[79]a$/.test(buf.toString('latin1',0,6)))
      return dims(buf.readUInt16LE(6),buf.readUInt16LE(8));
    // WebP: RIFF container, first chunk decides where the size hides.
    if(buf.toString('latin1',0,4)==='RIFF'&&buf.toString('latin1',8,12)==='WEBP'){
      const kind=buf.toString('latin1',12,16);
      if(kind==='VP8X') // extended (alpha/animation): canvas size-1, LE24s
        return dims(1+buf.readUIntLE(24,3),1+buf.readUIntLE(27,3));
      if(kind==='VP8L'&&buf[20]===0x2f){ // lossless: 14-bit size-1 fields
        const bits=buf.readUInt32LE(21);
        return dims(1+(bits&0x3fff),1+((bits>>14)&0x3fff)); }
      if(kind==='VP8 '&&buf[23]===0x9d&&buf[24]===0x01&&buf[25]===0x2a) // lossy keyframe
        return dims(buf.readUInt16LE(26)&0x3fff,buf.readUInt16LE(28)&0x3fff);
      return null;
    }
    if(buf[0]===0xff&&buf[1]===0xd8) return jpegDimensions(buf);
    return null;
  }catch{ return null; } // a short/corrupt header is "unknown", not an error
}

// JPEG: walk the marker segments until the scan data. The SOF segment holds
// the stored size; an APP1/EXIF segment may say the photo is rotated, which
// is the common phone case (landscape pixels + "turn me upright"). EXIF
// orientations 5-8 transpose the image, so display width/height swap —
// without this a portrait phone photo would reserve a landscape box.
function jpegDimensions(buf){
  let size=null,orientation=1,o=2;
  while(o+3<buf.length){
    if(buf[o]!==0xff){ o++; continue; }
    const marker=buf[o+1];
    if(marker===0xff){ o++; continue; } // padding
    if(marker===0xd9||marker===0xda) break; // EOI / start of scan: headers are done
    if(marker===0x00||marker===0x01||(marker>=0xd0&&marker<=0xd8)){ o+=2; continue; } // no payload
    const len=buf.readUInt16BE(o+2); if(len<2) break; // length includes its own 2 bytes
    const data=o+4;
    if(marker>=0xc0&&marker<=0xcf&&marker!==0xc4&&marker!==0xc8&&marker!==0xcc)
      size=dims(buf.readUInt16BE(data+3),buf.readUInt16BE(data+1)); // precision, height, width
    else if(marker===0xe1&&buf.toString('latin1',data,data+6)==='Exif\0\0')
      orientation=exifOrientation(buf,data+6)||orientation;
    o+=2+len;
  }
  if(!size) return null;
  return orientation>=5&&orientation<=8?{width:size.height,height:size.width}:size;
}

// EXIF orientation (tag 0x0112 in IFD0 of the TIFF block at `t`), or null.
function exifOrientation(buf,t){
  try{
    const le=buf.toString('latin1',t,t+2)==='II';
    if(!le&&buf.toString('latin1',t,t+2)!=='MM') return null;
    const u16=p=>le?buf.readUInt16LE(p):buf.readUInt16BE(p);
    const u32=p=>le?buf.readUInt32LE(p):buf.readUInt32BE(p);
    if(u16(t+2)!==42) return null;
    const ifd=t+u32(t+4), count=u16(ifd);
    for(let i=0;i<count;i++){ const e=ifd+2+i*12;
      if(u16(e)===0x0112) return u16(e+8); } // SHORT value sits in the value field's first bytes
    return null;
  }catch{ return null; }
}

async function saveMedia(file, folder='chaosgram'){
  const driver=process.env.STORAGE_DRIVER||'local';
  const detected=(file.mimetype||'').startsWith('image/')?imageDimensions(file.buffer):null;
  const saved=driver==='cloudinary'?await cloudinary(file,folder):await local(file);
  const remote=dims(saved.width,saved.height);
  // Swapped disagreement = EXIF rotation (see top); otherwise Cloudinary wins,
  // and the header parse covers the local driver / a dimensionless response.
  const rotated=detected&&remote&&detected.width!==detected.height
    &&detected.width===remote.height&&detected.height===remote.width;
  const size=(rotated?detected:remote)||detected;
  return {url:saved.url,key:saved.key,width:size?size.width:null,height:size?size.height:null};
}
async function local(file){
  const ext=(path.extname(file.originalname||'')|| (file.mimetype.startsWith('video')?'.mp4':'.jpg')).toLowerCase().replace(/[^.a-z0-9]/g,'');
  const name=crypto.randomUUID()+ext, dir=path.join(__dirname,'..',process.env.UPLOAD_DIR||'uploads');
  await fs.promises.mkdir(dir,{recursive:true}); await fs.promises.writeFile(path.join(dir,name),file.buffer);
  return {url:`/uploads/${name}`,key:name}; // videos: unmeasured here, client dims may fill in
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
  return {url:j.secure_url,key:j.public_id,width:j.width,height:j.height};
}
module.exports={saveMedia,imageDimensions};

// Save media that lives at a remote URL (Instagram CDN via Apify) into our
// own storage, so it keeps working after the CDN link expires. Cloudinary
// fetches the URL itself (nothing passes through this small server); the
// local driver downloads it. Returns the same shape as saveMedia.
async function saveRemote(url,type,folder='chaosgram/imports'){
  if(!/^https:\/\//i.test(String(url||''))) throw Object.assign(new Error('Bad media URL'),{status:400});
  const driver=process.env.STORAGE_DRIVER||'local';
  if(driver==='cloudinary'){
    const {CLOUDINARY_CLOUD_NAME:cloud,CLOUDINARY_API_KEY:key,CLOUDINARY_API_SECRET:secret}=process.env;
    if(!cloud||!key||!secret) throw Object.assign(new Error('Cloudinary env vars missing'),{status:500});
    const ts=Math.floor(Date.now()/1000), sig=crypto.createHash('sha1').update(`folder=${folder}&timestamp=${ts}${secret}`).digest('hex');
    const form=new FormData(); form.append('file',url); form.append('api_key',key); form.append('timestamp',String(ts)); form.append('folder',folder); form.append('signature',sig);
    const r=await fetch(`https://api.cloudinary.com/v1_1/${cloud}/${type==='video'?'video':'image'}/upload`,{method:'POST',body:form});
    const j=await r.json().catch(()=>({})); if(!r.ok) throw Object.assign(new Error(j.error?.message||'Remote upload failed'),{status:502});
    return {url:j.secure_url,key:j.public_id,width:dims(j.width,j.height)?j.width:null,height:dims(j.width,j.height)?j.height:null};
  }
  const r=await fetch(url); if(!r.ok) throw Object.assign(new Error('Media download failed ('+r.status+')'),{status:502});
  const buf=Buffer.from(await r.arrayBuffer());
  return saveMedia({buffer:buf,mimetype:type==='video'?'video/mp4':'image/jpeg',originalname:type==='video'?'m.mp4':'m.jpg'},folder);
}
module.exports.saveRemote=saveRemote;

// Delete a file we stored ourselves (old daily-feed media).
async function removeRemote(key,type){
  if(!key) return;
  if((process.env.STORAGE_DRIVER||'local')!=='cloudinary'){
    await fs.promises.unlink(path.join(__dirname,'..',process.env.UPLOAD_DIR||'uploads',path.basename(key))).catch(()=>{}); return; }
  const {CLOUDINARY_CLOUD_NAME:cloud,CLOUDINARY_API_KEY:api,CLOUDINARY_API_SECRET:secret}=process.env;
  const ts=Math.floor(Date.now()/1000), sig=crypto.createHash('sha1').update(`public_id=${key}&timestamp=${ts}${secret}`).digest('hex');
  const form=new FormData(); form.append('public_id',key); form.append('api_key',api); form.append('timestamp',String(ts)); form.append('signature',sig);
  const r=await fetch(`https://api.cloudinary.com/v1_1/${cloud}/${type==='video'?'video':'image'}/destroy`,{method:'POST',body:form});
  if(!r.ok) throw new Error('Cloudinary destroy '+r.status);
}
module.exports.removeRemote=removeRemote;
