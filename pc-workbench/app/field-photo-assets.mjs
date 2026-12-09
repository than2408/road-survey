import { mkdir, readFile, writeFile, unlink, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createFieldBundleTools } from './field-bundle.mjs';
const tools = createFieldBundleTools();
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export function assetPath(root, hash, mime) {
  if (!/^[a-f0-9]{64}$/.test(hash || '') || !Object.hasOwn(extensions, mime || '')) throw Error('รหัสไฟล์ภาพไม่ถูกต้อง');
  return join(root, hash + '.' + extensions[mime]);
}
export async function readAsset(root, hash, mime, preview = false) {
  const path = assetPath(root, hash, mime);
  const size = (await stat(path)).size;
  if (!size || size > (preview ? 1024 * 1024 : tools.MAX_PHOTO)) throw Error('ขนาดไฟล์ภาพไม่ถูกต้อง');
  const buf = await readFile(path);
  if (createHash('sha256').update(buf).digest('hex') !== hash || tools.photoMime(buf) !== mime) throw Error('ภาพเสียหรือข้อมูลภาพไม่ตรง hash');
  return { buf, extension: extensions[mime] };
}
export async function uploadAsset(req, root, hash, mime) {
  const dest = assetPath(root, hash, mime);
  if (req.headers['content-type']?.split(';')[0] !== 'application/octet-stream') throw Error('ต้องส่งไฟล์ภาพแบบไบนารี');
  const chunks=[]; let size=0;
  for await (const chunk of req) { size+=chunk.length; if(size>tools.MAX_PHOTO) throw Error('ภาพเกิน 25 MB'); chunks.push(chunk); }
  const buf=Buffer.concat(chunks);
  if (!size || tools.photoMime(buf)!==mime || createHash('sha256').update(buf).digest('hex')!==hash) throw Error('ภาพไม่ตรงชนิดหรือ hash ที่ระบุ');
  await mkdir(root,{recursive:true});
  try { await stat(dest); await readAsset(root,hash,mime); return; } catch(e) { if(e.code!=='ENOENT') throw e; }
  const temp=dest+'.'+randomUUID()+'.tmp';
  try { await writeFile(temp,buf,{flag:'wx'}); await rename(temp,dest); }
  finally { await unlink(temp).catch(()=>{}); }
}

export async function resolveImportPhoto(photo, root) {
  if (photo.assetHash) return readAsset(root,photo.assetHash,photo.mime);
  const match=/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(photo.dataUrl || '');
  if (!match) throw Error('ข้อมูลภาพไม่ถูกต้อง');
  const buf=Buffer.from(match[2],'base64');
  if(!buf.length || buf.length>tools.MAX_PHOTO) throw Error('ภาพต้องมีขนาดไม่เกิน 25 MB');
  const head=buf.subarray(0,256).toString('utf8').trimStart();
  if(/^<(?:!doctype|html|svg|script|\?xml)\b/i.test(head)) throw Error('ไฟล์นี้ไม่ใช่ภาพที่รองรับ');
  return {buf,extension:match[1].toLowerCase()==='jpg'||match[1].toLowerCase()==='jpeg'?'jpg':match[1].toLowerCase()};
}
