import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { createFieldBundleTools } from './field-bundle.mjs';
import { resolveImportPhoto, readAsset } from './field-photo-assets.mjs';
import { createPhotoJournal } from './photo-import-journal.mjs';
import { allocatePhotoId } from './photo-id.mjs';
import { normalizeDeviceId, sessionRecordId, sanitizeEditedFields, mergeSalesDeviceSurveys } from './field-merge.mjs';
const tools=createFieldBundleTools();
const hash=buf=>createHash('sha256').update(buf).digest('hex');
const number=value=>value==null || value==='' || !Number.isFinite(Number(value)) ? null : Number(value);

export async function importSalesFieldSnapshot({db,payload,confirmed,photosRoot,assetRoot}) {
  if(confirmed!==true) throw Error('ต้องยืนยันคำเตือนแทนที่ผลสำรวจและภาพแปลงเดิมก่อนนำเข้า โดยไม่มีการสำรองก่อนนำเข้า');
  if(!payload || payload.packType!=='sales_parcels' || !Array.isArray(payload.results)) throw Error('ไฟล์นี้ไม่ใช่ผลสำรวจแปลงซื้อขาย');
  const payloadDeviceId=normalizeDeviceId(payload.deviceId||'');
  const sourceExportedAt=payload.exportedAt ? new Date(payload.exportedAt) : null;
  if(sourceExportedAt && !Number.isFinite(sourceExportedAt.getTime()))throw Error('เวลาส่งออกผลสำรวจแปลงไม่ถูกต้อง');
  const sourceExportIso=sourceExportedAt ? sourceExportedAt.toISOString() : '';
  const sourceExportId=typeof payload.exportId==='string' ? payload.exportId.trim() : '';
  if(sourceExportId && !/^[a-zA-Z0-9-]{8,80}$/.test(sourceExportId))throw Error('รหัสชุดส่งออกผลสำรวจแปลงไม่ถูกต้อง');
  const sourceRevision=Number.isInteger(payload.sourceRevision) && payload.sourceRevision>=0 ? payload.sourceRevision : 0;
  const manifestHash=hash(JSON.stringify(payload)), bundle=payload.bundle;
  if(bundle) {
    if(!/^[a-zA-Z0-9-]{8,80}$/.test(bundle.id||'') || !Number.isInteger(bundle.part) || !Number.isInteger(bundle.total) || bundle.part<1 || bundle.part>bundle.total || bundle.total>10000) throw Error('หมายเลขชุดไฟล์ไม่ถูกต้อง');
    const receipt=db.prepare('SELECT manifest_hash,total FROM field_bundle_receipts WHERE bundle_id=? AND part=?').get(bundle.id,bundle.part);
    const prior=db.prepare('SELECT total FROM field_bundle_receipts WHERE bundle_id=? LIMIT 1').get(bundle.id);
    if((receipt && receipt.manifest_hash!==manifestHash) || (prior && prior.total!==bundle.total)) throw Error('ชุดไฟล์หมายเลขเดิมมีเนื้อหาต่างกัน');
  }
  const key=bundle?'bundle:'+bundle.id:'json:'+manifestHash, tag=hash(key).slice(0,12), now=new Date().toISOString();
  const seen=new Set(), rows=[], oldPhotos=[], saved=[], seenPaths=new Set();
  let missingParcels=0,skippedPhotos=0,preservedOtherDevices=0;
  for(const item of payload.results) {
    const id=String(item?.unitId||item?.parcelId||'').trim();
    if(!id || seen.has(id)) throw Error('รหัสแปลงว่างหรือซ้ำในไฟล์ JSON'); seen.add(id);
    if(item.photos!=null && !Array.isArray(item.photos)) throw Error('รายการภาพแปลงไม่ถูกต้อง');
    const parcel=db.prepare('SELECT * FROM sales_parcels WHERE id=?').get(id);
    if(!parcel){missingParcels++;continue;}
    if(payload.branch && parcel.branch_code && payload.branch!==parcel.branch_code) throw Error('รหัสสาขาของผลสำรวจไม่ตรงกับแปลง');
    const geometryHash=hash(JSON.stringify(JSON.parse(parcel.geometry)));
    const geometryMatches=row=>(row.geometryVersion==null || (typeof row.geometryVersion!=='boolean' && Number(row.geometryVersion)===1)) &&
      (!row.geometryHash || row.geometryHash===geometryHash);
    if(!geometryMatches(item) || (item.photos || []).some(photo=>photo && !geometryMatches(photo))) {
      throw Error('แนวเขตแปลงหรือภาพสำรวจไม่ตรงกับชุดปัจจุบัน: '+id);
    }
    const deviceId=normalizeDeviceId(item.deviceId||payloadDeviceId);
    const sessKeyId=sessionRecordId(id,deviceId);
    const previous=db.prepare("SELECT session_key,source_exported_at,source_export_id,source_revision FROM json_import_sessions WHERE kind='sales' AND record_id=?").get(sessKeyId);
    const replace=previous?.session_key!==key;
    if(replace) {
      const priorRevision=Number(previous?.source_revision)||0;
      if(sourceRevision>0 && priorRevision>0) {
        if(sourceRevision<priorRevision)throw Error('ผลสำรวจแปลงชุดเก่าของเครื่องนี้อาจแทนข้อมูลใหม่: '+id+' (revision '+sourceRevision+' < '+priorRevision+')');
        if(sourceRevision===priorRevision && sourceExportId && previous.source_export_id && sourceExportId!==previous.source_export_id)throw Error('ผลสำรวจแปลง revision เท่ากันแต่เป็นคนละชุดส่งออก: '+id);
      } else if(previous?.source_exported_at && (!sourceExportIso || sourceExportIso<previous.source_exported_at))throw Error('ผลสำรวจแปลงชุดเก่าของเครื่องนี้อาจแทนข้อมูลใหม่: '+id+' กรุณาใช้ไฟล์ส่งออกล่าสุด');
    }
    if(replace && db.prepare("SELECT 1 FROM json_import_history WHERE kind='sales' AND record_id=? AND session_key=?").get(sessKeyId,key))throw Error('ผลสำรวจแปลงชุดเก่านี้มีฉบับใหม่มาแทนที่แล้ว');
    if(bundle && previous && replace && db.prepare('SELECT 1 FROM field_bundle_receipts WHERE bundle_id=? LIMIT 1').get(bundle.id))throw Error('ส่วนไฟล์นี้เป็นชุดเก่าที่ถูก JSON ชุดใหม่แทนที่แล้ว กรุณาตรวจชุดไฟล์ก่อนนำเข้า');
    const oldOwn=db.prepare('SELECT filename,rel_path FROM sales_field_photos WHERE parcel_id=? AND device_id=?').all(id,deviceId);
    const otherPhotos=db.prepare('SELECT filename,rel_path FROM sales_field_photos WHERE parcel_id=? AND device_id<>?').all(id,deviceId);
    const hasOtherDevice=Boolean(otherPhotos.length || db.prepare('SELECT 1 FROM sales_field_surveys WHERE parcel_id=? AND device_id<>? LIMIT 1').get(id,deviceId));
    if(hasOtherDevice) preservedOtherDevices++;
    if(replace)oldPhotos.push(...oldOwn);
    const editedFields=sanitizeEditedFields(item.editedFields);
    rows.push({item,id,parcel,deviceId,sessKeyId,replace,oldOwn,otherPhotos,editedFields});
  }
  const journal=await createPhotoJournal(join(dirname(photosRoot),'sales-photo-journals'),photosRoot);
  try {
    for(const row of rows) {
      const {item,id,parcel,deviceId,replace,oldOwn,otherPhotos}=row;
      const prefix=[parcel.utmmap1,parcel.utmmap2,parcel.utmmap3,parcel.utmmap4,parcel.utmscale,parcel.land_no].join('_');
      const known=new Set();let normal=0,aerial=0;
      const keptExisting=[...otherPhotos,...(replace?[]:oldOwn)];
      for(const photo of keptExisting) {
        if(/ภาพถ่ายทางอากาศ|_แคป/.test(photo.filename))aerial++;else normal++;
        const file=resolve(photosRoot,photo.rel_path);
        if(!file.startsWith(resolve(photosRoot)+sep))throw Error('พาธภาพเดิมไม่ปลอดภัย');
        const bytes=await readFile(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(bytes)known.add(hash(bytes));
      }
      for(const ph of item.photos||[]) {
        if(!ph || (!ph.assetHash && !ph.dataUrl)) throw Error('รายการภาพไม่มีไฟล์ต้นฉบับ');
        const {buf,extension}=await resolveImportPhoto(ph,assetRoot), digest=hash(buf);
        if(known.has(digest)){skippedPhotos++;continue;}
        known.add(digest);
        const isAerial=ph.captureKind==='aerial'||/ภาพถ่ายทางอากาศ|_แคป/.test(ph.filename||'');
        const sequence=isAerial?++aerial:++normal;
        const filename=prefix+(isAerial?'_ภาพถ่ายทางอากาศ'+(sequence>1?'_'+sequence:''):'_'+String(sequence).padStart(3,'0'))+'.'+extension;
        const relative=join(tools.component(parcel.branch_code||payload.branch||'sales'),tools.component(prefix),tag,filename).replaceAll('\\','/');
        if(seenPaths.has(relative)) throw Error('ชื่อภาพซ้ำในไฟล์');seenPaths.add(relative);
        await journal.write(relative,buf);
        if(ph.thumbnailAssetHash){const thumb=await readAsset(assetRoot,ph.thumbnailAssetHash,'image/jpeg',true);await journal.write(relative+'.thumb.jpg',thumb.buf);}
        saved.push({id,branch:parcel.branch_code,deviceId:normalizeDeviceId(ph.deviceId||deviceId),filename,relative,ph,reviewer:String(ph.reviewer||item.reviewer||''),sha256:digest,bytes:buf.length});
      }
    }
    db.exec('BEGIN');
    try {
      for(const row of rows) {
        if(row.replace){
          db.prepare('DELETE FROM sales_field_photos WHERE parcel_id=? AND device_id=?').run(row.id,row.deviceId);
          db.prepare('DELETE FROM sales_field_surveys WHERE parcel_id=? AND device_id=?').run(row.id,row.deviceId);
        }
        if(row.replace || !db.prepare('SELECT 1 FROM sales_field_surveys WHERE parcel_id=? AND device_id=?').get(row.id,row.deviceId)) {
          const item=row.item;
          db.prepare(`INSERT INTO sales_field_surveys(parcel_id,round_no,surveyed_at,reviewer,device_id,edited_fields_json,survey_status,land_condition,constr_status,market_price_p_wah,note,gps_lat,gps_lng,pin_lat,pin_lng,photo_count,imported_at)
            VALUES(?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id,String(item.surveyedAt||now),String(item.reviewer||''),row.deviceId,Object.keys(row.editedFields).length?JSON.stringify(row.editedFields):'',String(item.surveyStatus||'ready'),String(item.landCondition||''),String(item.constrStatus||''),number(item.marketPricePWah),String(item.note||''),number(item.gpsLat),number(item.gpsLng),number(item.pinLat),number(item.pinLng),saved.filter(p=>p.id===row.id && p.deviceId===row.deviceId).length,now);
        }
        db.prepare("INSERT INTO json_import_sessions(kind,record_id,session_key,imported_at,source_exported_at,source_export_id,source_revision) VALUES('sales',?,?,?,?,?,?) ON CONFLICT(kind,record_id) DO UPDATE SET session_key=excluded.session_key,imported_at=excluded.imported_at,source_exported_at=excluded.source_exported_at,source_export_id=excluded.source_export_id,source_revision=excluded.source_revision").run(row.sessKeyId,key,now,sourceExportIso,sourceExportId,sourceRevision);
        db.prepare("INSERT OR IGNORE INTO json_import_history(kind,record_id,session_key) VALUES('sales',?,?)").run(row.sessKeyId,key);
      }
      for(const photo of saved) {
        const p=photo.ph;
        db.prepare(`INSERT INTO sales_field_photos(id,parcel_id,branch_code,device_id,filename,rel_path,taken_at,gps_lat,gps_lng,gps_accuracy_m,location_source,pin_lat,pin_lng,reviewer,sha256,bytes,imported_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(allocatePhotoId(db),photo.id,photo.branch,photo.deviceId,photo.filename,photo.relative,String(p.takenAt||''),number(p.gpsLat),number(p.gpsLng),number(p.gpsAccuracyM),String(p.locationSource||'none'),number(p.pinLat),number(p.pinLng),photo.reviewer,photo.sha256,photo.bytes,now);
      }
      if(bundle)db.prepare(`INSERT INTO field_bundle_receipts(bundle_id,part,total,manifest_hash,imported_at,expected_photos,accepted_photos,status) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(bundle_id,part) DO UPDATE SET imported_at=excluded.imported_at`).run(bundle.id,bundle.part,bundle.total,manifestHash,now,payload.photoCount||0,saved.length+skippedPhotos,missingParcels?'partial':'complete');
      db.exec('COMMIT');
    } catch(error){db.exec('ROLLBACK');throw error;}
  } catch(error) {
    await journal.rollback(relative=>Boolean(db.prepare('SELECT 1 FROM sales_field_photos WHERE rel_path=?').get(relative))).catch(()=>{});
    throw error;
  }
  await journal.finish().catch(()=>{});
  const cleanupWarnings=[];
  for(const old of oldPhotos) {
    if(db.prepare('SELECT 1 FROM sales_field_photos WHERE rel_path=?').get(old.rel_path))continue;
    const file=resolve(photosRoot,old.rel_path);
    if(!file.startsWith(resolve(photosRoot)+sep)){cleanupWarnings.push('พาธภาพเดิมไม่ปลอดภัย');continue;}
    for(const path of [file,file+'.thumb.jpg'])await unlink(path).catch(error=>{if(error.code!=='ENOENT')cleanupWarnings.push('ลบภาพเดิมบางไฟล์ไม่สำเร็จ');});
  }
  const multiDeviceConflicts=[];
  for(const row of rows) {
    const allSurveys=db.prepare('SELECT * FROM sales_field_surveys WHERE parcel_id=? ORDER BY id ASC').all(row.id);
    const merged=mergeSalesDeviceSurveys(allSurveys);
    if(merged.conflictFields.length) multiDeviceConflicts.push({ parcelId: row.id, conflictFields: merged.conflictFields, fields: merged.fields });
  }
  return {ok:true,matchedParcels:rows.length,missingParcels,savedPhotos:saved.length,skippedPhotos,replacedParcels:rows.filter(r=>r.replace).length,removedPhotos:oldPhotos.length,preservedOtherDevices,multiDeviceConflicts,cleanupWarnings};
}
