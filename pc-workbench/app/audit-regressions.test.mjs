import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import { deflateRawSync } from 'node:zlib';
import { assessmentYear } from './assessment-year.mjs';
import { validatePolygonTopology } from './geometry-validation.mjs';
import { createWorkbench } from './server.mjs';
import { parseXlsxBuffer } from './sales-parcels.mjs';
import { buildMobileServiceWorker } from './mobile-survey.mjs';
import { analyzeDisjointUnits, buildDisjointReportHtml } from './disjoint-report.mjs';

const square=(x=104)=>[[x,15],[x+.01,15],[x+.01,15.01],[x,15.01],[x,15]];
const polygon=ring=>({type:'Polygon',coordinates:[ring]});
function request(server,path,body) {
  return new Promise(resolve=>{
    const req=Readable.from(body===undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(req,{method:body===undefined?'GET':'POST',url:path,headers:{host:'127.0.0.1','content-type':'application/json'}});
    server.emit('request',req,{setHeader(){},writeHead(status){this.status=status;},end(raw){resolve({status:this.status,body:JSON.parse(String(raw))});}});
  });
}
test('review rejects missing/stale snapshots and geometry, while a fresh snapshot saves',async()=>{
  const server=await createWorkbench({initialCatalog:null,recoverGpkg:false});
  try {
    const feature={id:'synthetic',properties:{STREET_COD:'TEST',STREET_NAM:'Synthetic road'},geometry:polygon(square())};
    assert.equal((await request(server,'/api/units',{source:'synthetic',data:{type:'FeatureCollection',features:[feature]}})).status,201);
    const snapshot=async()=>{
      const r=(await request(server,'/api/export-summary?id=synthetic&format=compare')).body.rows[0];
      assert.match(r.review_signature,/^[a-f0-9]{64}$/);
      return {unitId:'synthetic',year:r.review_year,reviewer:'synthetic',geometryVersion:r.geometry_version,reviewSignature:r.review_signature};
    };
    const old=await snapshot();
    assert.equal((await request(server,'/api/unit-factor-confirmations',{unitId:'synthetic',reviewer:'synthetic',f4WidthM:8})).status,409);
    const first=await request(server,'/api/unit-factor-confirmations',{...old,f4WidthM:8});
    assert.equal(first.status,200);
    assert.notEqual(first.body.reviewSignature,old.reviewSignature);
    assert.equal((await request(server,'/api/unit-factor-confirmations',{...old,f4WidthM:9})).status,409);
    const beforeGeometry=await snapshot();
    assert.equal((await request(server,'/api/alignment',{id:'synthetic',status:'pending',geometry:polygon(square(105))})).status,200);
    assert.equal((await request(server,'/api/unit-factor-confirmations',{...beforeGeometry,f4WidthM:9})).status,409);
    const fresh=await snapshot();
    assert.equal(fresh.geometryVersion,2);
    assert.equal((await request(server,'/api/unit-factor-confirmations',{...fresh,f4WidthM:9})).status,200);
    const invalid=await request(server,'/api/unit-factor-confirmations',{...fresh,year:'not-a-year',f4WidthM:5});
    assert.equal(invalid.status,400);
    assert.match(invalid.body.error,/พ.ศ./);
    const shapeBefore=(await request(server,'/api/unit?id=synthetic')).body.unit.geometry;
    assert.equal((await request(server,'/api/alignment',{id:'synthetic',geometry:polygon([[104,15],[104.01,15.01],[104,15.01],[104.01,15],[104,15]])})).status,400);
    assert.deepEqual((await request(server,'/api/unit?id=synthetic')).body.unit.geometry,shapeBefore);
  } finally { server.emit('close'); }
});

test('assessment year uses Bangkok at the year boundary and rejects malformed years',()=>{
  assert.equal(assessmentYear(undefined,new Date('2026-12-31T17:01:00Z')),'2570');
  assert.equal(assessmentYear(undefined,new Date('2026-12-31T16:59:00Z')),'2569');
  for(const year of ['NaN','2569x','2026','0','2569.5']) assert.throws(()=>assessmentYear(year));
});
test('topology gate keeps source unchanged and rejects crossings, zero area, outside/overlapping holes',()=>{
  const good={type:'Polygon',coordinates:[square(),[[104.002,15.002],[104.004,15.002],[104.004,15.004],[104.002,15.004],[104.002,15.002]]]};
  const before=JSON.stringify(good);validatePolygonTopology(good);assert.equal(JSON.stringify(good),before);
  validatePolygonTopology({type:'MultiPolygon',coordinates:[[square()],[square(105)]]});
  validatePolygonTopology(polygon([[104,15],[104.01,15],[104.01,15],[104.01,15.01],[104,15.01],[104,15]]));
  for(const shape of [
    polygon([[104,15],[104.01,15.01],[104,15.01],[104.01,15],[104,15]]),
    polygon([[104,15],[104.01,15],[104.02,15],[104,15]]),
    {type:'Polygon',coordinates:[square(),square(105)]},
    {type:'Polygon',coordinates:[...good.coordinates,good.coordinates[1]]}
  ]) assert.throws(()=>validatePolygonTopology(shape));
});

const mobileSource=readFileSync(new URL('./mobile-survey.mjs',import.meta.url),'utf8');
function mobileFunction(start,end,globals) {
  const source=mobileSource.slice(mobileSource.indexOf(start),mobileSource.indexOf(end,mobileSource.indexOf(start)));
  const ctx=vm.createContext({...globals,Date});vm.runInContext(source,ctx);return ctx;
}
test('Drive batch limit never claims completion with 501 photos still queued',async()=>{
  let calls=0;const messages=[],events=[];
  const ctx=mobileFunction('  async function runGdriveSyncPass(', '  function scheduleGdriveJsonSync(',{
    pack:{branch:'A'},packImportBusy:false,gdriveBusy:false,gdriveToken:'synthetic',gdriveTokenExp:Date.now()+3600000,gdriveJsonDirty:false,
    navigator:{onLine:true},setGdriveStatus:m=>messages.push(m),syncJsonToGdrive:async()=>{events.push('json');},reconcileDeletedDrivePhotos:async()=>{},
    syncOnePhotoToGdrive:async()=>{events.push('photo');return {uploaded:true,remaining:1001-++calls};}
  });
  await vm.runInContext('runGdriveSyncPass(true)',ctx);
  assert.equal(calls,500);assert.match(messages.at(-1),/501/);assert.doesNotMatch(messages.at(-1),/ครบแล้ว/);
  assert.equal(events.at(-1),'json','the manifest must be written after the photo uploads');
});
function photoRuntime(photos,original=async()=>new Blob(['synthetic'])) {
  let marked=0,scheduled=0;const folders=[];
  const ctx=mobileFunction('  async function syncOnePhotoToGdrive(', '  function isMapIdleForPhotoSync(',{
    pack:{branch:'A'},mobilePhotos:{catalog:async()=>photos,original},getSyncedPhotoMap:()=>({}),
    findPackUnitById:id=>id==='u' ? {unit:{id,code:'TEST',gv:1,gh:'hash'},isSales:false}:null,
    markPhotoSynced:()=>marked++,scheduleGdriveJsonSync:()=>scheduled++,
    ensureGdriveFolder:async name=>{folders.push(name);return name;},
    tools:{},FormData:class {append(){}},Blob,gdriveFetch:async()=>({json:async()=>({id:'synthetic-file'})})
  });
  return {ctx,folders,marked:()=>marked,scheduled:()=>scheduled};
}
test('Drive missing original is an error and is never marked uploaded',async()=>{
  const rt=photoRuntime([{id:'p',unitId:'u',branch:'A',geometryVersion:1,geometryHash:'hash'}],async()=>null);
  await assert.rejects(vm.runInContext('syncOnePhotoToGdrive()',rt.ctx),/ต้นฉบับ/);assert.equal(rt.marked(),0);
});
test('Drive only uploads current-branch photos matching current geometry',async()=>{
  const rt=photoRuntime([
    {id:'foreign',unitId:'u',branch:'B',geometryVersion:1},
    {id:'stale',unitId:'u',branch:'A',geometryVersion:2},
    {id:'current',unitId:'u',branch:'A',geometryVersion:1,geometryHash:'hash'}
  ]);
  const result=await vm.runInContext('syncOnePhotoToGdrive()',rt.ctx);
  assert.equal(result.uploaded,true);assert.equal(result.remaining,0);assert.equal(rt.marked(),1);assert.ok(rt.folders.includes('A'));assert.ok(!rt.folders.includes('B'));
  assert.equal(rt.scheduled(),1,'a new upload must trigger a manifest rewrite');
});
test('Drive photo receipts are separated by account and branch; missing upload IDs are rejected',()=>{
  const values=new Map();
  const ctx=mobileFunction('  function getSyncedPhotoMap(', '  async function reconcileDeletedDrivePhotos(',{
    gdriveAccountId:'account-A',pack:{branch:'A'},GDRIVE_SYNCED_PHOTOS_KEY:'synthetic',
    localStorage:{getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v)}
  });
  vm.runInContext("markPhotoSynced('p','file')",ctx);
  assert.equal(vm.runInContext("getSyncedPhotoMap().p.fileId",ctx),'file');
  vm.runInContext("gdriveAccountId='account-B'",ctx);assert.equal(vm.runInContext("getSyncedPhotoMap().p",ctx),undefined);
  vm.runInContext("gdriveAccountId='account-A';pack.branch='B'",ctx);assert.equal(vm.runInContext("getSyncedPhotoMap().p",ctx),undefined);
  assert.throws(()=>vm.runInContext("markPhotoSynced('p','')",ctx),/ยืนยัน/);
});
test('Drive keeps JSON dirty if surveys change during an upload',async()=>{
  let release;const paused=new Promise(resolve=>release=resolve);
  const ctx=mobileFunction('  async function syncJsonToGdrive(', '  function findPackUnitById(',{
    pack:{branch:'A'},gdriveJsonRevision:1,gdriveJsonDirty:true,buildBackupJsonFile:()=>({json:'{}'}),flushAutoSave:()=>true,getDeviceId:()=> 'dev-test',mobilePhotos:{catalog:async()=>[]},
    getSyncedPhotoMap:()=>({}),
    ensureGdriveFolder:async()=>{await paused;return 'folder';},gdriveFetch:async()=>({json:async()=>({files:[]})}),
    Blob,FormData:class{append(){}},markBackupDoneNow(){}
  });
  const upload=vm.runInContext('syncJsonToGdrive()',ctx);
  vm.runInContext('gdriveJsonRevision++',ctx);release();await upload;
  assert.equal(vm.runInContext('gdriveJsonDirty',ctx),true);
});
test('Drive manifest only lists photos that are already uploaded',async()=>{
  let uploaded=null;
  class CaptureForm { append(name,value){ if(name==='file') uploaded=value; } }
  const ctx=mobileFunction('  async function syncJsonToGdrive(', '  function findPackUnitById(',{
    pack:{branch:'A',province:'P'},gdriveJsonRevision:1,gdriveJsonDirty:true,
    buildBackupJsonFile:()=>({json:JSON.stringify({format:'mobile-survey-backup-v1',branch:'A',surveys:{u:{f1:'x'}}})}),
    flushAutoSave:()=>true,getDeviceId:()=> 'dev-test',
    mobilePhotos:{catalog:async()=>[
      {id:'uploaded-photo',unitId:'u',branch:'A',geometryVersion:1,geometryHash:'h',filename:'a.jpg'},
      {id:'pending-photo',unitId:'u',branch:'A',geometryVersion:1,geometryHash:'h',filename:'b.jpg'}
    ]},
    getSyncedPhotoMap:()=>({'uploaded-photo':{fileId:'drive-1'}}),
    findPackUnitById:()=>({unit:{gv:1,gh:'h'}}),findDiscoveryById:()=>null,
    ensureGdriveFolder:async()=>'folder',gdriveFetch:async()=>({json:async()=>({files:[]})}),
    Blob,FormData:CaptureForm,markBackupDoneNow(){}
  });
  await vm.runInContext('syncJsonToGdrive()',ctx);
  const manifest=JSON.parse(await uploaded.text());
  assert.deepEqual(manifest.photoMetadata.map(p=>p.id),['uploaded-photo'],'a photo without an upload receipt must never be listed');
  assert.equal(manifest.surveys.u.f1,'x','survey data is still backed up while photos are pending');
});
test('Drive restore selects this device instead of another officer latest backup',()=>{
 const ctx=mobileFunction('  function selectGdriveBackupFile(', '  async function restorePhotosFromGdrive(',{});
 const files=[
  {id:'other',name:'survey-backup-34010000-dev-other.json',modifiedTime:'2026-12-09T10:00:00Z'},
  {id:'own',name:'survey-backup-34010000-dev-own.json',modifiedTime:'2026-12-08T10:00:00Z'}
 ];
 ctx.files=files;
 assert.equal(vm.runInContext("selectGdriveBackupFile(files,'34010000','dev-own').file.id",ctx),'own');
 assert.throws(()=>vm.runInContext("selectGdriveBackupFile(files,'34010000','dev-new')",ctx),/หลายเครื่อง/);
 assert.equal(vm.runInContext("selectGdriveBackupFile([files[0]],'34010000','dev-new').otherDevice",ctx),true);
});
test('Drive recovery repairs a missing original, preserves metadata, and reports absent/unmatched images',async()=>{
 const blob=new Blob([Uint8Array.from([255,216,255,1,2,3])],{type:'image/jpeg'}),restored=[],marked=[];
 const folders={branch:[{name:'photos',id:'photos',mimeType:'application/vnd.google-apps.folder'}],photos:[{name:'U',id:'unit-folder',mimeType:'application/vnd.google-apps.folder'}],'unit-folder':[{name:'U_001.jpg',id:'valid'},{name:'foreign.jpg',id:'foreign'}]};
 const manifest=[{unitId:'u',filename:'U_001.jpg',takenAt:'2026-12-01T00:00:00Z',gpsLat:15,gpsLng:104},{unitId:'u',filename:'U_002.jpg'}];
 const ctx=mobileFunction('  async function restorePhotosFromGdrive(', "  if (typeof window !== 'undefined')",{
  listGdriveChildren:async id=>folders[id]||[],setGdriveStatus(){},fieldBundleTools:{sha:async()=>''},
  mobilePhotos:{catalog:async()=>[{id:'broken',unitId:'u',filename:'U_001.jpg'}],original:async()=>{throw Error('ไม่พบภาพต้นฉบับ: broken');},restorePhotoBlob:async(u,p,b,name,metadata)=>{restored.push({u,p,b,name,metadata});return {id:'broken'};}},
  matchUnitForFilename:name=>name.startsWith('U_')?{unit:{id:'u'},pack:{branch:'A'}}:null,
  gdriveFetch:async()=>({blob:async()=>blob}),markPhotoSynced:(id,file)=>marked.push({id,file})
 });
 ctx.manifest=manifest;
 const stats=await vm.runInContext("restorePhotosFromGdrive('branch',manifest)",ctx);
 assert.equal(stats.restored,1);assert.equal(stats.unmatched,1);assert.equal(stats.missing,1);assert.equal(restored[0].metadata.replaceId,'broken');assert.equal(restored[0].metadata.takenAt,manifest[0].takenAt);assert.equal(marked[0].file,'valid');
});
test('Drive restore reports missing or unmatched images as incomplete',()=>{
 const ctx=mobileFunction('  function gdriveRestoreSummary(', "  if (typeof window !== 'undefined')",{});
 const result=(hasJson,jsonStats,phStats)=>vm.runInContext(`gdriveRestoreSummary(${JSON.stringify(hasJson)},${JSON.stringify(jsonStats)},${JSON.stringify(phStats)})`,ctx);
 const complete=result(true,{unmatched:0},{restored:2,skipped:0,unmatched:0,missing:0});
 assert.equal(complete.complete,true);assert.match(complete.message,/^✓/);
 for(const partial of [
  result(true,{unmatched:0},{restored:1,skipped:0,unmatched:0,missing:1}),
  result(true,{unmatched:0},{restored:1,skipped:0,unmatched:1,missing:0}),
  result(true,{unmatched:1},{restored:2,skipped:0,unmatched:0,missing:0}),
  result(true,{unmatched:0},{restored:2,skipped:0,unmatched:0,missing:null}),
  result(false,null,{restored:2,skipped:0,unmatched:0,missing:null})
 ]){assert.equal(partial.complete,false);assert.match(partial.message,/^⚠️/);}
});
test('uploading one export ZIP does not mark the whole device backup as done',async()=>{
 const marks=[],alerts=[];
 const ctx=mobileFunction("  if (typeof window !== 'undefined') {", "  if ($('btn-gdrive-restore'))",{
  window:{},pack:{branch:'34010000'},requestGdriveToken:async()=>{},ensureGdriveFolder:async()=>'folder',
  gdriveFetch:async()=>({json:async()=>({id:'file-1'})}),FormData:class{append(){}},Blob,
  markBackupDoneNow:()=>marks.push('done'),alert:m=>alerts.push(String(m))
 });
 await vm.runInContext("window.uploadExportZipToGdrive(new Blob(['zip']),'part-1-of-3.zip')",ctx);
 assert.equal(marks.length,0,'one uploaded ZIP part is not proof that the device backup is complete');
 assert.match(alerts.at(-1),/part-1-of-3\.zip/);
});
test('Drive requests carry a timeout so a stalled call cannot block the app forever',async()=>{
 const seen=[];
 const ctx=mobileFunction('  async function gdriveFetch(', '  async function ensureGdriveFolder(',{
  requestGdriveToken:async()=>'token',gdriveToken:'t',gdriveTokenExp:Date.now()+1000,setGdriveStatus:()=>{},
  AbortSignal,AbortController,setTimeout,clearTimeout,
  fetch:async(url,opts)=>{seen.push(opts);return {status:200,ok:true};}
 });
 await vm.runInContext("gdriveFetch('https://example.test/x')",ctx);
 assert.equal(seen.length,1);
 assert.ok(seen[0].signal && typeof seen[0].signal.aborted==='boolean','every Drive request must carry an abort signal');
 const aborted=mobileFunction('  async function gdriveFetch(', '  async function ensureGdriveFolder(',{
  requestGdriveToken:async()=>'token',gdriveToken:'t',gdriveTokenExp:Date.now()+1000,setGdriveStatus:()=>{},
  AbortSignal,AbortController,setTimeout,clearTimeout,
  fetch:async()=>{const error=Error('aborted');error.name='AbortError';throw error;}
 });
 await assert.rejects(vm.runInContext("gdriveFetch('https://example.test/y')",aborted),/ตอบช้าเกิน 2 นาที/);
});
test('interrupted Drive restore stays pending and resumes only for the same account and branch',()=>{
 const values=new Map();
 const storage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 const runtime=()=>mobileFunction('  function pendingGdriveRestore(', '  function getSyncedPhotoMap(',{
  GDRIVE_RESTORE_PENDING_KEY:'pending-test',localStorage:storage
 });
 const first=runtime();
 assert.equal(vm.runInContext("beginGdriveRestore('34010000','account-A','file-A')",first),'file-A');
 const reopened=runtime();
 assert.equal(vm.runInContext("pendingGdriveRestore().fileId",reopened),'file-A');
 assert.equal(vm.runInContext("beginGdriveRestore('34010000','account-A','file-B')",reopened),'file-A');
 assert.throws(()=>vm.runInContext("beginGdriveRestore('34010000','account-B','file-B')",reopened),/อีกบัญชีหรือสาขา/);
 assert.throws(()=>vm.runInContext("beginGdriveRestore('34020000','account-A','file-B')",reopened),/อีกบัญชีหรือสาขา/);
 vm.runInContext('finishGdriveRestore()',reopened);
 assert.equal(vm.runInContext('pendingGdriveRestore()',reopened),null);
});
test('Drive restore records upload receipts so the next manifest keeps the restored photos',async()=>{
 const hash='a'.repeat(64), stage=new Map(), marked=[];
 const blob=new Blob(['a'],{type:'image/jpeg'});
 const db={transaction:()=>{const tx={objectStore:()=>({put:x=>{stage.set(x.id,x);}})};queueMicrotask(()=>tx.oncomplete());return tx;}};
 const ctx=mobileFunction('  async function restoreGdriveAtomically(', '  function gdriveRestoreSummary(',{
  pack:{branch:'A',province:'P'},companionPack:null,gdriveAccountId:'account',SURVEY_PREFIX:'s_',DISCOVERY_PREFIX:'d_',
  readPackSurveys:()=>({}),getDiscoveriesSnapshot:()=>({}),
  findPackUnitById:id=>id==='u'?{unit:{id:'u',gv:1,gh:'shape'}}:null,
  surveyMatchesUnit:()=>true,window:{confirm:()=>true},beginGdriveRestore:()=>{},finishGdriveRestore:()=>{},
  listGdriveChildren:async id=>id==='branch'?[{id:'photos',name:'photos',mimeType:'application/vnd.google-apps.folder'}]:id==='photos'?[{id:'drive-first',name:'first.jpg'}]:[],
  openPhotoDb:async()=>db,mobilePhotos:{catalog:async()=>[],thumbnail:async()=>blob},
  gdriveFetch:async()=>({blob:async()=>blob}),fieldBundleTools:{sha:async()=>hash,imageType:async()=> 'image/jpeg'},
  setGdriveStatus:()=>{},markPhotoSynced:(photoId,fileId)=>marked.push({photoId,fileId}),
  mobileBackup:{commitStorageChange:async(_db,_values,write)=>{
    const tx={objectStore:name=>({
      get:id=>{const req={result:stage.get(id)};queueMicrotask(()=>req.onsuccess?.({target:req}));return req;},
      put:()=>{},delete:id=>stage.delete(id)
    })};
    write(tx);
  }},
  loadSurveys:()=>{},reloadDiscoveries:()=>{},refreshPhotoCounts:()=>{},renderList:()=>{},drawOverviewMap:()=>{},renderUnitPhotos:()=>{}
 });
 const photo={id:'first',unitId:'u',filename:'first.jpg',originalSha256:hash,bytes:1,mime:'image/jpeg',geometryVersion:1,geometryHash:'shape'};
 const data={format:'mobile-survey-backup-v1',surveys:{u:{updatedAt:'2026-12-03T00:00:00Z',answer:'new'}},photoMetadata:[photo]};
 const result=await vm.runInContext(`restoreGdriveAtomically(${JSON.stringify(data)},'branch','file')`,ctx);
 assert.equal(result.restored,1);
 assert.deepEqual(marked,[{photoId:'first',fileId:'drive-first'}],'restored photos must keep a receipt for the next manifest');
});
test('Drive restore leaves surveys and photos unchanged when a later manifest image is missing',async()=>{
 const hash='a'.repeat(64), writes=[], stage=new Map(), blob=new Blob(['a'],{type:'image/jpeg'});
 const db={transaction:()=>{const tx={objectStore:()=>({put:x=>{stage.set(x.id,x);writes.push(x.id);}})};queueMicrotask(()=>tx.oncomplete());return tx;}};
 const ctx=mobileFunction('  async function restoreGdriveAtomically(', '  function gdriveRestoreSummary(',{
  pack:{branch:'A',province:'P'},companionPack:null,gdriveAccountId:'account',SURVEY_PREFIX:'s_',DISCOVERY_PREFIX:'d_',
  readPackSurveys:()=>({u:{updatedAt:'2026-12-02T00:00:00Z',answer:'old'}}),getDiscoveriesSnapshot:()=>({}),
  findPackUnitById:id=>id==='u'?{unit:{id:'u',gv:1,gh:'shape'}}:null,
  surveyMatchesUnit:()=>true,window:{confirm:()=>true},beginGdriveRestore:()=>{},finishGdriveRestore:()=>{},
  listGdriveChildren:async id=>id==='branch'?[{id:'photos',name:'photos',mimeType:'application/vnd.google-apps.folder'}]:id==='photos'?[{id:'first',name:'first.jpg'}]:[],
  openPhotoDb:async()=>db,mobilePhotos:{catalog:async()=>[],thumbnail:async()=>blob},
  gdriveFetch:async()=>({blob:async()=>blob}),fieldBundleTools:{sha:async()=>hash,imageType:async()=> 'image/jpeg'},
  setGdriveStatus:()=>{},mobileBackup:{commitStorageChange:async()=>{throw Error('commit must not run');}},
  loadSurveys:()=>{throw Error('survey reload must not run');},refreshPhotoCounts:()=>{throw Error('photo reload must not run');}
 });
 const photo=name=>({id:name,unitId:'u',filename:name+'.jpg',originalSha256:hash,bytes:1,mime:'image/jpeg',geometryVersion:1,geometryHash:'shape'});
 const data={format:'mobile-survey-backup-v1',surveys:{u:{updatedAt:'2026-12-03T00:00:00Z',answer:'new'}},photoMetadata:[photo('first'),photo('missing')]};
 await assert.rejects(vm.runInContext(`restoreGdriveAtomically(${JSON.stringify(data)},'branch','file')`,ctx),/ขาดหรือ hash ไม่ตรง/);
 assert.deepEqual(writes,['drive-restore:file:first']);
 ctx.mobilePhotos.catalog=async()=>[{id:'first',unitId:'u',filename:'first.jpg',branch:'B'}];
 await assert.rejects(vm.runInContext(`restoreGdriveAtomically(${JSON.stringify({...data,photoMetadata:[photo('first')]} )},'branch','file')`,ctx),/ID ภาพในเครื่องชน/);
 assert.deepEqual(writes,['drive-restore:file:first']);
});
test('GIS report tabs expose selection and support arrow, Home and End without duplicate handlers',()=>{
  const html=buildDisjointReportHtml({analysis:analyzeDisjointUnits([])});
  assert.match(html,/role="tab" aria-controls="panel-disjoint" aria-selected="true"/);
  const elements=new Map();let focused='';
  const el=id=>{
    if(!elements.has(id)) elements.set(id,{value:'',listeners:{},attrs:{},classList:{toggle(){}},
      addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);},setAttribute(k,v){this.attrs[k]=v;},getAttribute(k){return k==='role'&&id.startsWith('tab-')?'tab':this.attrs[k];},focus(){focused=id;}});
    return elements.get(id);
  };
  const document={getElementById:el,querySelector:()=>el('tabs'),querySelectorAll:()=>[]};
  const ctx=vm.createContext({document,window:{location:{search:''}},URLSearchParams});
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],ctx);
  assert.equal(el('tabs').listeners.keydown.length,1);
  const press=key=>el('tabs').listeners.keydown[0]({target:el(focused||'tab-disjoint'),key,preventDefault(){}});
  press('ArrowRight');assert.equal(focused,'tab-spur');assert.equal(el('tab-spur').attrs['aria-selected'],'true');assert.equal(el('panel-disjoint').hidden,true);
  press('End');assert.equal(focused,'tab-dup');press('Home');assert.equal(focused,'tab-disjoint');
  el('q-disjoint').listeners.input[0]();assert.equal(el('tabs').listeners.keydown.length,1);
});
test('service worker only intercepts explicitly listed app shell files',async()=>{
  const events={},deleted=[];let responded=0;
  const ctx=vm.createContext({URL,fetch:async()=>new Response('shell'),self:{location:{href:'https://example.org/mobile-survey/sw.js'},addEventListener:(k,f)=>events[k]=f,skipWaiting(){},clients:{claim(){}}},caches:{keys:async()=>['road-map-tiles-v1','road-mobile-survey-v106','other-app'],delete:async k=>deleted.push(k)}});
  vm.runInContext(buildMobileServiceWorker(),ctx);
  events.fetch({request:{method:'GET',url:'https://mt0.google.com/vt/test'},respondWith(){responded++;}});
  events.fetch({request:{method:'GET',url:'https://example.org.evil.invalid/test'},respondWith(){responded++;}});
  events.fetch({request:{method:'GET',url:'https://example.org/api/field-survey/export'},respondWith(){responded++;}});
  events.fetch({request:{method:'GET',url:'https://example.org/mobile-survey-unrelated'},respondWith(){responded++;}});
  assert.equal(responded,0);
  let shell;
  events.fetch({request:{method:'GET',url:'https://example.org/mobile-survey?refresh=1'},respondWith(promise){shell=promise;}});
  assert.equal(await (await shell).text(),'shell');
  let activated;events.activate({waitUntil:p=>activated=p});await activated;
  assert.deepEqual(deleted,['road-map-tiles-v1','road-mobile-survey-v106']);
});

function xlsxEntry(plain,advertised=plain.length) {
  const data=deflateRawSync(plain),name=Buffer.from('xl/worksheets/sheet1.xml');
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(name.length,26);
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(8,10);central.writeUInt32LE(data.length,20);central.writeUInt32LE(advertised,24);central.writeUInt16LE(name.length,28);
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,10);end.writeUInt32LE(local.length+name.length+data.length,16);
  return Buffer.concat([local,name,data,central,name,end]);
}
test('aerial capture takes the visible map canvas and refuses to save without map tiles',()=>{
 const src=readFileSync(new URL('./mobile-survey.mjs',import.meta.url),'utf8');
 const start=src.indexOf("$('btn-aerial-capture').onclick");
 assert.ok(start>0,'capture handler must exist');
 const block=src.slice(start,start+1900);
 assert.match(block,/var canvas = \$\('aerial-canvas'\)/,'capture must read the visible map canvas');
 assert.match(block,/lastAerialRenderHadMap/,'capture must require map tiles before saving');
 assert.doesNotMatch(src,/!captureCanvas && tx <= tx1/,'map tiles must never be skipped by the capture path');
});
test('mobile results export carries an immutable export id and source revision',()=>{
 const src=readFileSync(new URL('./mobile-survey.mjs',import.meta.url),'utf8');
 assert.match(src,/function nextExportIdentity\(\)/);
 assert.match(src,/exportId: exportIdentity\.exportId/);
 assert.match(src,/sourceRevision: exportIdentity\.sourceRevision/);
});
 test('PC import does not preselect conflicting factors and exposes one team progress panel',()=>{
 const ui=readFileSync(new URL('./ui.mjs',import.meta.url),'utf8');
 const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
 const runtime=readFileSync(new URL('./mobile-photo-runtime.mjs',import.meta.url),'utf8');
 const discoveryUi=readFileSync(new URL('./field-discoveries-ui.mjs',import.meta.url),'utf8');
 assert.match(ui,/pc-gdrive-connect/,'PC Google Drive OAuth control must be wired');
 assert.match(html,/id="pc-gdrive-connect"/,'PC Google Drive OAuth panel must exist');
 assert.match(runtime,/async function uploadAllParts/,'mobile export must support uploading all parts in one step');
 assert.match(runtime,/field-results_/,'export ZIP names must carry branch/device/revision identity');
 assert.match(ui,/choice\.checked = factor\.status !== 'conflict'/,'conflicting factors must default to unchecked');
 assert.match(discoveryUi,/team-progress-panel/,'team progress panel must be wired');
 assert.match(discoveryUi,/multiDeviceUnits/,'team progress must show multi-device units');
 assert.match(html,/id="team-progress-panel"/,'team progress panel must exist in the page');
 assert.match(html,/id="gdrive-import-btn"/,'Google Drive import control must exist');
 assert.match(ui,/\/api\/gdrive\/fetch/,'Google Drive import must call the server proxy');
 assert.match(html,/id="team-officers-body"/,'team officers render target must exist');
 assert.match(html,/id="team-conflicts-body"/,'team conflicts render target must exist');
 const summaryIds=(html.match(/id="team-progress-summary"/g)||[]).length;
 assert.equal(summaryIds,1,'team summary id must be unique after removing the duplicate panel');
 assert.doesNotMatch(html,/id="team-progress-load"/,'the duplicate in-panel team control must be removed');
});
test('XLSX rejects oversized expanded entries and false declared sizes',()=>{
  const xml=Buffer.from('<worksheet><sheetData></sheetData></worksheet>');
  assert.deepEqual(parseXlsxBuffer(xlsxEntry(xml)),[]);
  assert.throws(()=>parseXlsxBuffer(xlsxEntry(xml,129*1024*1024)),/ใหญ่เกิน/);
  assert.throws(()=>parseXlsxBuffer(xlsxEntry(xml,1)),/ขนาด/);
});
