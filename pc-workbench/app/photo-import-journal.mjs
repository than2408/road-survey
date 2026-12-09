import { mkdir, open, readFile, readdir, rename, unlink, link } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
// Publishing a photo uses link(); filesystems without hard-link support must fail
// with a message a field officer can act on, not a raw EPERM/EXDEV.
export function hardLinkFailureMessage(code) {
  return ['EPERM','EACCES','ENOSYS','EXDEV','EMLINK','EOPNOTSUPP','ENOTSUP'].includes(String(code || ''))
    ? `โฟลเดอร์เก็บภาพต้องอยู่บนดิสก์ที่รองรับ hard link (เช่น NTFS ในเครื่อง) — ระบบหยุดก่อนแก้ฐานข้อมูล (${code})`
    : '';
}
function inside(root, relative) {
  const target=resolve(root,relative);
  if(typeof relative!=='string' || !relative || !target.startsWith(resolve(root)+sep))throw Error('พาธบันทึกงานภาพไม่ปลอดภัย');
  return target;
}
async function durable(path,bytes) {
  const fd=await open(path,'wx');
  try{await fd.writeFile(bytes);await fd.sync();}finally{await fd.close();}
}
// Images are published by an exclusive hard link only after the temporary file
// is complete and flushed. A killed process cannot leave a half-written final.
export async function createPhotoJournal(root,photosRoot) {
  await mkdir(root,{recursive:true});
  const id=randomUUID(), manifest=join(root,id+'.json');
  const entries=[];
  async function persist(){
    const temp=manifest+'.'+randomUUID()+'.new';
    try{
      await durable(temp,JSON.stringify({id,entries}));
      for(let attempt=0;;attempt++){
        try{await rename(temp,manifest);break;}
        catch(err){
          if((err.code==='EPERM'||err.code==='EBUSY'||err.code==='EACCES') && attempt<4){
            await new Promise(r=>setTimeout(r,25*(attempt+1)));
            continue;
          }
          throw err;
        }
      }
    }catch(err){
      await unlink(temp).catch(()=>{});
      throw err;
    }
  }
  return {
    async write(relative,bytes){
      const final=inside(photosRoot,relative),hash=digest(bytes);
      try{
        const existing=await readFile(final);
        if(digest(existing)!==hash){const e=Error('ชื่อไฟล์ชนกับข้อมูลอื่น');e.code='EEXIST';throw e;}
        return {reused:true};
      }catch(e){if(e.code!=='ENOENT')throw e;}
      const tempName=id+'-'+entries.length+'.tmp', temp=join(root,tempName);
      const entry={relative,hash,tempName,created:false};entries.push(entry);
      await persist();
      await mkdir(dirname(final),{recursive:true});
      await durable(temp,bytes);
      try{await link(temp,final);entry.created=true;}
      catch(e){
        if(e.code==='EEXIST'){
          if(digest(await readFile(final))!==hash)throw e;
        }else{
          const supportMessage=hardLinkFailureMessage(e.code);
          if(supportMessage)throw Object.assign(Error(supportMessage),{code:'EUNSUPPORTEDFS',cause:e});
          throw e;
        }
      }
      await unlink(temp);
      return {reused:!entry.created};
    },
    async finish(){for(const name of [manifest,manifest+'.new'])await unlink(name).catch(e=>{if(e.code!=='ENOENT')throw e;});},
    async rollback(isRegistered){
      // Never remove a reused orphan or an image already committed in SQLite.
      for(const item of entries){
        if(item.created && !isRegistered(item.relative)){
          const target=inside(photosRoot,item.relative);
          const bytes=await readFile(target).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
          if(bytes && digest(bytes)===item.hash)await unlink(target);
        }
        await unlink(join(root,item.tempName)).catch(e=>{if(e.code!=='ENOENT')throw e;});
      }
      await this.finish();
    }
  };
}

export async function recoverPhotoJournals(root,photosRoot,isRegistered) {
  const files=await readdir(root).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  let pending=0;const problems=[];
  for(const name of files){
    if(/^[a-f0-9-]{36}\.json(?:\.[a-f0-9-]{36})?\.new$/.test(name)){await unlink(join(root,name));continue;}
    if(!/^[a-f0-9-]{36}\.json$/.test(name))continue;
    try{
    const record=JSON.parse(await readFile(join(root,name),'utf8'));
    if(!Array.isArray(record.entries))throw Error('บันทึกงานนำเข้าภาพไม่ถูกต้อง');
    for(const entry of record.entries){
      if(!/^[a-f0-9-]{36}-\d+\.tmp$/.test(entry.tempName) || !entry.tempName.startsWith(name.slice(0,-5)+'-') || !/^[a-f0-9]{64}$/.test(entry.hash))throw Error('บันทึกงานนำเข้าภาพไม่ปลอดภัย');
      inside(photosRoot,entry.relative);
    }
    let keep=false;
    for(const entry of record.entries){
      // Only generated temporary files are removed. Unregistered completed
      // images remain intact and are verified/reused by the next import.
      await unlink(inside(root,entry.tempName)).catch(e=>{if(e.code!=='ENOENT')throw e;});
      const relative=entry.relative;
      const bytes=await readFile(inside(photosRoot,relative)).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
      if(bytes && !isRegistered(relative)){
        keep=true;pending++;
        if(digest(bytes)!==entry.hash)problems.push(relative);
      }
    }
    if(!keep)await unlink(join(root,name));
    }catch(error){problems.push(name+': '+error.message);}
  }
  return {pending,problems};
}
