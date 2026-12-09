import { createFieldBundleTools } from './field-bundle.mjs';
const tools=createFieldBundleTools();

// Parses metadata only; file.slice() keeps original image bytes out of JSON/RAM.
export async function importFieldBundle(file, upload, progress=()=>{}) {
  const entries=await tools.unzip(file);
  const json=entries.get('survey.json');
  if(json.blob.size>tools.MAX_JSON) throw Error('ข้อมูลสำรวจเกิน 4 MiB กรุณาส่งออกเป็น ZIP แบ่งชุดจากโปรแกรมรุ่นล่าสุด');
  const payload=JSON.parse(await (await json.verify()).text());
  if(payload.format!=='road-field-results-v1' || payload.schemaVersion!==3 || payload.photoStorage!=='files' || !Array.isArray(payload.results)) throw Error('รูปแบบชุดสำรวจไม่ถูกต้อง');
  const bundle=payload.bundle;
  if(!bundle || !/^[a-zA-Z0-9-]{8,80}$/.test(bundle.id) || !Number.isInteger(bundle.part) || !Number.isInteger(bundle.total) || bundle.part<1 || bundle.part>bundle.total || bundle.total>10000) throw Error('หมายเลขชุดสำรวจไม่ถูกต้อง');
  const refs=[]; const used=new Set(['survey.json']); const ids=new Set();
  for(const row of payload.results){
    if(!row || typeof row.unitId!=='string' || ids.has(row.unitId)) throw Error('รหัสหน่วยซ้ำหรือไม่ถูกต้อง');ids.add(row.unitId);
    if(row.photos && !Array.isArray(row.photos))throw Error('รายการภาพไม่ถูกต้อง');
    for(const ph of row.photos || []){
      if(!ph || ph.dataUrl || ph.assetHash || typeof ph.path!=='string' || !ph.path.startsWith('photos/') || !/^[a-f0-9]{64}$/.test(ph.sha256 || '') || !Number.isInteger(ph.bytes) || ph.bytes<1 || ph.bytes>tools.MAX_PHOTO || !['image/jpeg','image/png','image/webp'].includes(ph.mime))throw Error('ข้อมูลอ้างอิงภาพไม่ครบ');
      tools.safePath(ph.path);
      if(used.has(ph.path))throw Error('ภาพถูกอ้างซ้ำในชุด');
      const entry=entries.get(ph.path);if(!entry || entry.blob.size!==ph.bytes)throw Error('ภาพขาดหรือขนาดไม่ตรง: '+ph.path);
      used.add(ph.path);refs.push({ph,entry});
      if(ph.thumbnailPath){
        if(!ph.thumbnailPath.startsWith('previews/') || !/^[a-f0-9]{64}$/.test(ph.thumbnailSha256 || ''))throw Error('ข้อมูลภาพย่อไม่ถูกต้อง');
        tools.safePath(ph.thumbnailPath);const thumb=entries.get(ph.thumbnailPath);if(!thumb || thumb.blob.size>1048576)throw Error('ภาพย่อขาดหรือใหญ่เกินกำหนด');used.add(ph.thumbnailPath);
      }
    }
  }
  if(payload.photoCount!==refs.length || payload.count!==payload.results.length || entries.size!==used.size) throw Error('จำนวนไฟล์ไม่ตรงรายการสำรวจ');
  // Verify the whole part before uploading anything, then read each file again on upload.
  let done=0;
  for(const {ph,entry} of refs){
    const blob=await entry.verify();
    if(await tools.imageType(blob)!==ph.mime || await tools.sha(blob)!==ph.sha256)throw Error('ภาพไม่ตรง hash: '+ph.path);
    if(ph.thumbnailPath){const b=await entries.get(ph.thumbnailPath).verify();if(await tools.imageType(b)!=='image/jpeg' || await tools.sha(b)!==ph.thumbnailSha256)throw Error('ภาพย่อเสีย');}
    progress('ตรวจภาพ',++done,refs.length);
  }
  done=0;
  for(const {ph,entry} of refs){
    await upload(entry.blob,ph.sha256,ph.mime);ph.assetHash=ph.sha256;
    if(ph.thumbnailPath){await upload(entries.get(ph.thumbnailPath).blob,ph.thumbnailSha256,'image/jpeg');ph.thumbnailAssetHash=ph.thumbnailSha256;}
    progress('พักภาพบน PC',++done,refs.length);
  }
  return payload;
}
