import { createFieldBundleTools } from './field-bundle.mjs';
import { createLocalBackupTools } from './mobile-backup-runtime.mjs';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildMobileSurveyHtml, buildMobileSurveyPack } from './mobile-survey.mjs';

function makePack(packId, branch, unitId, code, name, latOffset = 0) {
  const pack = buildMobileSurveyPack({
    units: [{
      id: unitId,
      code,
      name,
      province_code: branch.slice(0, 2),
      branch_code: branch,
      geometry_version: 1,
      geometry: {
        type: 'Polygon',
        coordinates: [[[104.85, 15.20 + latOffset], [104.851, 15.20 + latOffset], [104.851, 15.201 + latOffset], [104.85, 15.201 + latOffset], [104.85, 15.20 + latOffset]]]
      }
    }],
    meta: { province: branch.slice(0, 2), branch, scopeLabel: `สาขา ${branch}` }
  });
  pack.packId = packId;
  return pack;
}

test('1000 original photos are split by size; preparation reads only one selected part and survives restart', async () => {
  const pack=makePack('bundle-plan','34070000','u1','ST001','ถนนชื่อเต็มช่วงที่หนึ่ง');
  const storage=createFakeStorage(),idb=createFakeIndexedDb();
  const boot=bootMobileRuntime({embeddedPack:pack,storage,idb});
  const photos=Array.from({length:1000},(_,i)=>({_photoId:'photo'+i,seq:i+1,bytes:5*1024*1024,geometryVersion:1}));
  await boot.runtime.makePlan({format:'road-field-results-v1',exportedAt:new Date().toISOString(),results:[{unitId:'u1',code:'ST001',name:pack.units[0].name,photos}]});
  const plan=idb._stores.exports.get('current');
  assert.ok(plan.parts.length>80);
  assert.equal(plan.parts.flatMap(p=>p.results.flatMap(r=>r.photos || [])).length,1000);
  for(const part of plan.parts) assert.ok(part.results.flatMap(r=>r.photos || []).reduce((n,p)=>n+p.bytes+1048576,0)<=64*1024*1024);
  assert.equal(idb._stores.originals.size,0,'planning must not load original image bytes');
  const restart=bootMobileRuntime({embeddedPack:pack,storage,idb});
  await new Promise(r=>setTimeout(r,20));
  await assert.rejects(restart.runtime.preparePart(0),/ไม่พบภาพต้นฉบับ/);
});

test('mobile bundle keeps full unit names and original bytes outside JSON', async () => {
  const pack=makePack('bundle-real','34070000','u1','ST001','ถนนชื่อเต็ม');
  const bytes=Uint8Array.from([255,216,255,9,8,7,6,5]);
  const blob=new Blob([bytes],{type:'image/jpeg'});
  const idb=createFakeIndexedDb([{id:'p1',unitId:'u1',seq:1,bytes:blob.size,thumbnailBlob:blob}]);
  idb._stores.originals.set('p1',{id:'p1',blob});
  const boot=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb});
  await boot.runtime.makePlan({format:'road-field-results-v1',exportedAt:new Date().toISOString(),results:[{unitId:'u1',code:'ST001',name:'ถนนชื่อเต็ม',photos:[{_photoId:'p1',seq:1,bytes:blob.size}]}]});
  const zip=await boot.runtime.preparePart(0),tools=createFieldBundleTools(),entries=await tools.unzip(zip);
  const manifest=JSON.parse(await entries.get('survey.json').blob.text());
  const ph=manifest.results[0].photos[0];
  assert.ok(ph.path.includes('ST001_ถนนชื่อเต็ม'));
  assert.equal(ph.dataUrl,undefined);assert.equal(ph._photoId,undefined);
  assert.deepEqual(new Uint8Array(await entries.get(ph.path).blob.arrayBuffer()),bytes);
  assert.ok(ph.thumbnailPath);
});

test('legacy Base64 images migrate to binary storage without losing original bytes',async()=>{
  const pack=makePack('legacy-migrate','34070000','u1','ST001','ถนนชื่อเต็ม');
  const bytes=Buffer.from([255,216,255,1,2,3]);
  const idb=createFakeIndexedDb([{id:'legacy',unitId:'u1',seq:1,filename:'old.jpg',dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64')}]);
  const boot=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb});
  boot.runtime.render('u1');await new Promise(r=>setTimeout(r,30));
  assert.deepEqual(Buffer.from(await idb._stores.originals.get('legacy').blob.arrayBuffer()),bytes);
  assert.equal(idb._store.get('legacy').dataUrl,undefined);
  assert.ok(idb._store.get('legacy').thumbnailBlob);
});

test('reopening a gallery reuses stored thumbnails without decoding or rewriting originals',async()=>{
  const pack=makePack('cached-thumbs','34070000','u1','ST001','ถนนชื่อเต็ม');
  const blob=new Blob([Uint8Array.from([255,216,255,1])],{type:'image/jpeg'});
  const idb=createFakeIndexedDb([{id:'cached',unitId:'u1',seq:1,filename:'full.jpg',bytes:blob.size,thumbnailBlob:blob}]);
  // Deliberately omit originals. A cached thumbnail must still display without reading them.
  const boot=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb});
  boot.runtime.render('u1');await new Promise(r=>setTimeout(r,20));
  boot.runtime.render('u1');await new Promise(r=>setTimeout(r,20));
  assert.equal(boot.getImageDecodes(),0);
  assert.equal(idb._stores.originals.size,0);
  assert.equal((await boot.runtime.catalog('u1'))[0].thumbnailBlob,blob);
  assert.equal((await boot.runtime.catalog())[0].thumbnailBlob,undefined,'export catalog must not carry thumbnails');
});

test('new export rounds retain earlier plans and requested-part state across restart',async()=>{
  const pack=makePack('history','34070000','u1','ST001','ถนนชื่อเต็ม'),idb=createFakeIndexedDb(),storage=createFakeStorage();
  const boot=bootMobileRuntime({embeddedPack:pack,storage,idb});
  const payload={format:'road-field-results-v1',exportedAt:'2026-12-05T01:00:00Z',results:[{unitId:'u1',code:'ST001',name:'ถนนชื่อเต็ม',photos:[]}]};
  await boot.runtime.makePlan(payload);
  const first=idb._stores.exports.get('current');first.requested[0]=true;
  await boot.runtime.makePlan({...payload,exportedAt:'2026-12-05T02:00:00Z'});
  const second=idb._stores.exports.get('current');assert.notEqual(first.sessionId,second.sessionId);
  assert.equal(idb._stores.exports.get(first.sessionId).requested[0],true);
  const restart=bootMobileRuntime({embeddedPack:pack,storage,idb});await restart.runtime.restore();
  await restart.runtime.selectPlan(first.sessionId);
  assert.equal(idb._stores.exports.get('current').sessionId,first.sessionId);
  assert.equal(idb._stores.exports.get('current').requested[0],true);
  assert.ok(idb._stores.exports.has(second.sessionId));
});

test('low reported storage stops image capture before writing metadata or original',async()=>{
  const pack=makePack('low-storage','34070000','u1','ST001','ถนนชื่อเต็ม'),idb=createFakeIndexedDb();
  const boot=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb,storageEstimate:{usage:9*1048576,quota:10*1048576}});
  boot.setUnit(pack.units[0]);
  await boot.runtime.saveFiles([new Blob([Uint8Array.from([255,216,255,1])],{type:'image/jpeg'})]);
  assert.equal(idb._store.size,0);assert.equal(idb._stores.originals.size,0);
  assert.ok(boot.alerts.some(a=>a.includes('พื้นที่เก็บเว็บ')));
});

function createFakeStorage(failRemove = false) {
  const map = new Map();
  return {
    _map: map,
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) {
      if (failRemove) throw new Error('storage locked');
      map.delete(String(k));
    },
    clear() { map.clear(); }
  };
}

function createFakeIndexedDb(initialPhotos = [], failClear = false) {
  const faults={};
  const stores={photos:new Map(initialPhotos.map(p=>[p.id,p])),originals:new Map(),exports:new Map()};
  const db={objectStoreNames:{contains:()=>true},transaction(names,mode){
    const tx={};let pending=0;let scheduled=false,aborted=false;const originals=Object.fromEntries(Object.entries(stores).map(([k,v])=>[k,new Map(v)]));
    const complete=()=>{if(!scheduled){scheduled=true;queueMicrotask(()=>{scheduled=false;if(!pending&&!aborted)tx.oncomplete?.();});}};
    function request(fn){pending++;const req={};queueMicrotask(()=>{try{if(!aborted){req.result=fn();req.onsuccess?.({target:req});}}catch(e){aborted=true;for(const [k,copy] of Object.entries(originals)){stores[k].clear();for(const entry of copy)stores[k].set(...entry);}tx.error=e;tx.onerror?.(e);}pending--;complete();});return req;}
    function cursor(values){pending++;const req={};let i=0;function step(){queueMicrotask(()=>{if(i<values.length){const [key,value]=values[i++];req.result={key,value,continue:step};req.onsuccess?.({target:req});}else{req.result=null;req.onsuccess?.({target:req});pending--;complete();}});}step();return req;}
    tx.objectStore=name=>{const map=stores[name];return {
      get:id=>request(()=>map.get(id)),getAll:()=>request(()=>[...map.values()]),
      put:r=>request(()=>{if(faults.put && name==='photos')throw Error('quota exceeded');map.set(r.id,r);return r.id;}),add:r=>request(()=>{if(map.has(r.id))throw Error('duplicate');map.set(r.id,r);return r.id;}),
      delete:id=>request(()=>map.delete(id)),clear:()=>request(()=>{if(failClear)throw Error('idb clear failed');map.clear();}),
      openCursor:()=>cursor([...map]),index:()=>({getAll:uid=>request(()=>[...map.values()].filter(p=>p.unitId===uid)),openCursor:uid=>cursor([...map].filter(([,p])=>p.unitId===uid))})
    };};return tx;
  }};
  return {_store:stores.photos,_stores:stores,_faults:faults,open(){const req={result:db};queueMicrotask(()=>req.onsuccess?.({target:{result:db}}));return req;}};
}

function bootMobileRuntime({ embeddedPack = null, storage, idb, storageEstimate = null, requestFrame = null, confirmAnswer = true }) {
  const html = buildMobileSurveyHtml({ pack: embeddedPack, isPwaRoute: false });
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'mobile HTML must contain inline <script>');

  const elements = new Map();
  const makeEl = id => {
    const el = {
      id,
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: false,
      href: '',
      className: '',
      style: {},
      dataset: {},
      width: 340,
      height: 240,
      clientWidth: 340,
      clientHeight: 240,
      files: [],
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      getAttribute(k) { return this.attributes.get(k) || ''; },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      removeAttribute(k) { this.attributes.delete(k); },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
      },
      querySelectorAll() { return []; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 340, height: 240 }; },
      getContext() {
        return {
          fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
          fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
          fill() {}, stroke() {}, setLineDash() {}, arc() {}, drawImage() {}, fillText() {},
          measureText(s) { return { width: String(s).length * 7 }; }
        };
      },
      focus() {},
      appendChild(child) { this.children.push(child); }, after() {}, remove() {},
      toBlob(cb) { cb(new Blob([Uint8Array.from([255,216,255,0,1])], {type:'image/jpeg'})); },
      click() {}
    };
    elements.set(id, el);
    return el;
  };
  const getEl = id => elements.get(id) || makeEl(id);

  const alerts = [];
  const confirmations = [];
  const downloads = [];
  const scrollCalls = [];
  const document = {
    getElementById: getEl,
    createElement(tag) {
      if (tag === 'a') {
        return {
          href: '', download: '',
          click() { this.onclick?.();downloads.push({ href: this.href, download: this.download, blob:blobUrls.get(this.href) }); },
          remove() {}
        };
      }
      return makeEl(tag);
    },
    body: { appendChild() {}, removeChild() {} }
  };

  let lastBlobText = null;
  class FakeBlob {
    constructor(parts) { this.text = parts.join(''); lastBlobText = this.text; }
  }
  class FakeFileReader {
    readAsText(file) {
      this.result = file._text;
      if (this.onload) this.onload();
    }
  }

  let imageDecodes=0;
  const blobUrls=new Map();let blobNumber=0;
  const sandbox = {
    console, crypto:webcrypto, TextEncoder, TextDecoder, Uint8Array, Uint32Array, DataView, Blob, atob,
    Math, Date, JSON, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
    isFinite, setTimeout, clearTimeout,
    document,
    localStorage: storage,
    indexedDB: idb,
    navigator: { onLine: false, geolocation: null, storage:storageEstimate ? {estimate:async()=>storageEstimate} : undefined },
    location: { protocol: 'https:', hostname: 'example.test' },
    URL: { createObjectURL: b => {const url='blob:test-'+(++blobNumber);blobUrls.set(url,b);return url;}, revokeObjectURL(u) {blobUrls.delete(u);} },
    Blob, Image: class {constructor(){this.naturalWidth=4032;this.naturalHeight=3024;}set src(v){imageDecodes++;queueMicrotask(()=>this.onload());}},
    FileReader: FakeFileReader,
    alert(msg) { alerts.push(String(msg)); },
    confirm(msg) { confirmations.push(String(msg)); return confirmAnswer; },
    scrollTo(x, y) { scrollCalls.push([x, y]); },
    addEventListener() {}
  };
  if(requestFrame)sandbox.requestAnimationFrame=requestFrame;
  sandbox.window = sandbox;
  vm.runInNewContext(m[1].replace('\n  mobilePhotos.restore();','window.__backupTest={build:buildBackupJsonFile,restore:restoreBackupJsonText};window.__mapTest={setFollow:setGpsFollow,follow:function(){return gpsFollow;},gps:applyGpsPosition,draw:drawOverviewMap,projected:projectedUnitRings,clear:clearOverviewSelection,selected:selectedOverviewUnit,select:function(u){ovPickedUnit=u;},progress:unitProgress,photoMatches:photoMatchesUnit,getView:function(){return ovView;},read:readPackSurveys,units:mapUnits,pick:findUnitAtOverviewTap,open:activateMapUnit,choices:function(){return ovHitChoices;},view:function(v){ovView=v;}};window.__photos=mobilePhotos;window.__setTestUnit=function(u){currentUnit=u;}; mobilePhotos.restore();'), sandbox);
  return { confirmations, backup:sandbox.__backupTest, map:sandbox.__mapTest, runtime:sandbox.__photos,setUnit:sandbox.__setTestUnit,getImageDecodes:()=>imageDecodes, getEl, alerts, downloads, scrollCalls, getLastExport: () => idb._stores.exports.get('current')?.parts[0] || null };
}

const flush = () => new Promise(r => setTimeout(r, 25));

function localBackupFixture({photos=2,records=true}={}) {
  const pack=makePack('local-zip','34070000','u1','ST001','ถนนสำรองจริง');
  const storage=createFakeStorage(),idb=createFakeIndexedDb();
  const rec={unitId:'u1',geometryVersion:1,geometryHash:pack.units[0].gh,note:'ข้อมูลต้องกลับมาครบ',f1:'ถนนหลัก',updatedAt:'2026-12-08T08:00:00Z'};
  if(records)storage.setItem('road_mobile_surveys_v1_34_34070000',JSON.stringify({u1:rec}));
  for(let i=0;i<photos;i++) {
    const bytes=Uint8Array.from([255,216,255,i,8,7,6,5]),blob=new Blob([bytes],{type:'image/jpeg'});
    const meta={id:'original-'+i,unitId:'u1',branch:pack.branch,geometryVersion:1,geometryHash:pack.units[0].gh,packId:pack.packId,
      filename:i?'ST001_ภาพถ่ายทางอากาศ.jpg':'ST001_001.jpg',bytes:blob.size,seq:i+1,captureKind:i?'aerial':'camera',
      takenAt:'2026-12-08T07:00:00Z',gpsLat:15.2,gpsLng:104.85,gpsAccuracyM:7,locationSource:'device_gps',thumbnailBlob:blob};
    idb._store.set(meta.id,meta);idb._stores.originals.set(meta.id,{id:meta.id,blob});
  }
  return {pack,storage,idb,rec};
}
async function downloadedBackup(fixture) {
  const rt=bootMobileRuntime({embeddedPack:fixture.pack,storage:fixture.storage,idb:fixture.idb});await flush();
  await rt.getEl('btn-backup-dl').onclick();
  const link=rt.getEl('local-backup-ready').children.filter(x=>x.download).at(-1);
  assert.ok(link,'ZIP must be ready for an explicit iOS/Android download tap');
  assert.match(link.download,/\.zip$/);assert.equal(rt.downloads.length,0,'async preparation must not depend on automatic downloads');
  link.click();const blob=rt.downloads.at(-1).blob;Object.defineProperty(blob,'name',{value:link.download,configurable:true});
  return {rt,blob};
}

test('mobile save → export ZIP preserves F6 evidence or explicitly keeps it pending, with every original image',async()=>{
  for(const evidence of ['', 'ผังเมืองจำลอง ฉบับทดสอบ วันที่ทดสอบ']) {
    const fixture=localBackupFixture();
    if(evidence)fixture.storage.setItem('road_mobile_surveys_v1_34_34070000',JSON.stringify({u1:{...fixture.rec,f6:'พาณิชยกรรม',f6Evidence:evidence}}));
    const runtime=bootMobileRuntime({embeddedPack:fixture.pack,storage:fixture.storage,idb:fixture.idb});await flush();
    assert.doesNotMatch(buildMobileSurveyHtml({pack:fixture.pack}),/id="in-f6-evidence"/);
    runtime.setUnit(fixture.pack.units[0]);runtime.getEl('in-f6').value='พาณิชยกรรม';
    runtime.getEl('in-note').value='หมายเหตุจำลอง';runtime.getEl('btn-save-unit').onclick();
    const saved=runtime.map.read(fixture.pack).u1;assert.equal(saved.f6Evidence,evidence);assert.equal(saved.f6EvidenceStatus,evidence?'provided':'pending');
    if(!evidence)assert.match(runtime.getEl('f-save-msg').textContent,/รอตรวจสอบหลักฐาน/);
    runtime.getEl('btn-export-top').onclick();await flush();
    const exported=runtime.getLastExport();assert.equal(exported.results[0].f6Evidence,evidence);assert.equal(exported.results[0].photos.length,2);
    const zip=await runtime.runtime.preparePart(0),tools=createFieldBundleTools(),entries=await tools.unzip(zip);
    const payload=JSON.parse(await entries.get('survey.json').blob.text());assert.equal(payload.results[0].f6Evidence,evidence);assert.equal(payload.photoCount,2);
    for(const ph of payload.results[0].photos)assert.equal(await tools.sha(await entries.get(ph.path).verify()),ph.sha256);
  }
});

test('legacy mobile f6Note exports into canonical f6Evidence without discarding the original field',async()=>{
  const fixture=localBackupFixture({photos:0});fixture.storage.setItem('road_mobile_surveys_v1_34_34070000',JSON.stringify({u1:{...fixture.rec,f6:'พาณิชยกรรม',f6Note:'หลักฐานเดิมที่เจ้าหน้าที่กรอก'}}));
  const runtime=bootMobileRuntime({embeddedPack:fixture.pack,storage:fixture.storage,idb:fixture.idb});await flush();
  runtime.getEl('btn-export-top').onclick();await flush();
  const row=runtime.getLastExport().results[0];assert.equal(row.f6Evidence,'หลักฐานเดิมที่เจ้าหน้าที่กรอก');assert.equal(row.f6Note,row.f6Evidence);
});

test('mobile factors 6 and 7 use dropdowns only and export their raw choices with every photo',async()=>{
  const fixture=localBackupFixture(),runtime=bootMobileRuntime({embeddedPack:fixture.pack,storage:fixture.storage,idb:fixture.idb});await flush();
  const html=buildMobileSurveyHtml({pack:fixture.pack});assert.doesNotMatch(html,/in-f[67]-evidence/);
  runtime.setUnit(fixture.pack.units[0]);runtime.getEl('in-f6').value='พาณิชยกรรม';runtime.getEl('in-f7').value='ยืนยันยอด POI ทางการแล้ว';
  runtime.getEl('btn-save-unit').onclick();runtime.getEl('btn-export-top').onclick();await flush();
  const row=runtime.getLastExport().results[0];assert.equal(row.f6,'พาณิชยกรรม');assert.equal(row.f7,'ยืนยันยอด POI ทางการแล้ว');assert.equal(row.f6Evidence,'');assert.equal(row.f7Evidence,'');assert.equal(row.f7EvidenceStatus,'pending');assert.equal(row.photos.length,2);
});

test('local save ZIP restores surveys, pack and byte-identical camera/aerial originals after all browser data is cleared',async()=>{
  const fixture=localBackupFixture(),{rt,blob}=await downloadedBackup(fixture);
  assert.equal(fixture.storage.getItem('road_mobile_last_backup_v1_34070000'),null,'preparing/downloading alone is not proof of a saved backup');
  const zip=await createFieldBundleTools().unzip(blob),json=JSON.parse(await zip.get('survey.json').blob.text());
  assert.equal(json.format,'mobile-survey-backup-v2');assert.equal(json.photos.length,2);
  assert.equal(json.photos[0].dataUrl,undefined);assert.equal(zip.size,3);
  const blankStorage=createFakeStorage(),blankIdb=createFakeIndexedDb();
  const target=bootMobileRuntime({embeddedPack:null,storage:blankStorage,idb:blankIdb});await flush();
  await target.getEl('restore-results-input').onchange({target:{files:[blob]}});await flush();
  assert.equal(blankIdb._stores.exports.get('pack:primary').data.packId,fixture.pack.packId);
  assert.equal(target.map.read(fixture.pack).u1.note,fixture.rec.note);
  assert.equal(blankIdb._stores.originals.size,2);
  for(const [id,source] of fixture.idb._stores.originals){assert.deepEqual(new Uint8Array(await blankIdb._stores.originals.get(id).blob.arrayBuffer()),new Uint8Array(await source.blob.arrayBuffer()));
    assert.equal(blankIdb._store.get(id).takenAt,fixture.idb._store.get(id).takenAt);assert.equal(blankIdb._store.get(id).gpsAccuracyM,7);}
  assert.ok(target.alerts.some(s=>s.includes('ภาพ 2/2 ภาพ')));
  const reboot=bootMobileRuntime({embeddedPack:null,storage:blankStorage,idb:blankIdb});await flush();
  assert.equal(reboot.map.read(fixture.pack).u1.note,fixture.rec.note);assert.equal((await reboot.runtime.catalog()).length,2);
  await target.getEl('restore-results-input').onchange({target:{files:[blob]}});await flush();
  assert.equal(blankIdb._store.size,2,'restoring the same ZIP twice must not duplicate photos');
});

test('local ZIP supports photos-only work and records-only work',async()=>{
  for(const options of [{photos:1,records:false},{photos:0,records:true}]) {
    const fixture=localBackupFixture(options),{blob}=await downloadedBackup(fixture);
    const target=bootMobileRuntime({embeddedPack:null,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
    await target.getEl('restore-results-input').onchange({target:{files:[blob]}});await flush();
    assert.equal((await target.runtime.catalog()).length,options.photos);
    assert.equal(Object.keys(target.map.read(fixture.pack)).length,options.records?1:0);
  }
});

test('local ZIP failure/cancellation leaves existing surveys and originals intact',async()=>{
  const fixture=localBackupFixture(),{blob}=await downloadedBackup(fixture),tools=createFieldBundleTools();
  const entries=await tools.unzip(blob),payload=JSON.parse(await entries.get('survey.json').blob.text());
  const damaged=await tools.zip([...entries].map(([path,item])=>({path,blob:path===payload.photos[0].path?new Blob([Uint8Array.from([255,216,255,0,0,0,0,0])]):item.blob})));
  Object.defineProperty(damaged,'name',{value:'bad.zip'});
  const stored=fixture.storage.getItem('road_mobile_surveys_v1_34_34070000'),oldBlob=fixture.idb._stores.originals.get('original-0').blob;
  const target=bootMobileRuntime({embeddedPack:fixture.pack,storage:fixture.storage,idb:fixture.idb});await flush();
  await target.getEl('restore-results-input').onchange({target:{files:[damaged]}});
  assert.equal(fixture.storage.getItem('road_mobile_surveys_v1_34_34070000'),stored);assert.equal(fixture.idb._stores.originals.get('original-0').blob,oldBlob);
  assert.ok(target.alerts.some(s=>s.includes('hash')));
  const cancelled=bootMobileRuntime({embeddedPack:fixture.pack,storage:fixture.storage,idb:fixture.idb,confirmAnswer:false});await flush();
  await cancelled.getEl('restore-results-input').onchange({target:{files:[blob]}});
  assert.equal(fixture.idb._stores.originals.get('original-0').blob,oldBlob);
});

test('local backup requires every multipart ZIP and rejects mixed rounds before restoring anything',async()=>{
  const fixture=localBackupFixture({photos:0}),tools=createLocalBackupTools(createFieldBundleTools());
  const data={primaryPack:fixture.pack,companionPack:null,surveys:{u1:fixture.rec}};
  const photos=Array.from({length:5},(_,i)=>({id:'p'+i,unitId:'u1',branch:fixture.pack.branch,filename:'photo'+i+'.jpg',bytes:65536,geometryVersion:1,geometryHash:fixture.pack.units[0].gh}));
  const original=async id=>{const bytes=new Uint8Array(65536).fill(Number(id.slice(1)));bytes.set([255,216,255]);return new Blob([bytes],{type:'image/jpeg'});};
  const plan=await tools.plan(data,photos,{partBytes:400000});assert.ok(plan.parts.length>1);
  const files=[];for(let i=0;i<plan.parts.length;i++){const b=await tools.build(plan,i,original);Object.defineProperty(b,'name',{value:'part'+i+'.zip'});files.push(b);}
  await assert.rejects(tools.inspect(files.slice(1)),/ยังไม่ครบ/);
  await assert.rejects(tools.inspect([files[0],files[0]]),/ซ้ำ/);
  const other=await tools.plan(data,photos,{partBytes:400000});await assert.rejects(tools.inspect([files[0],await tools.build(other,1,original)]),/คนละรอบ/);
  const idb=createFakeIndexedDb(),target=bootMobileRuntime({embeddedPack:null,storage:createFakeStorage(),idb});await flush();
  await target.getEl('restore-results-input').onchange({target:{files:files.slice(1)}});assert.equal(idb._store.size,0);
  await target.getEl('restore-results-input').onchange({target:{files:files.reverse()}});await flush();
  assert.equal(idb._store.size,5);assert.equal(target.map.read(fixture.pack).u1.note,fixture.rec.note);
});

test('ZIP restore rolls back survey storage when an IndexedDB write fails and rejects insufficient storage',async()=>{
  const fixture=localBackupFixture(),{blob}=await downloadedBackup(fixture);
  const existing=localBackupFixture({photos:1});existing.rec.note='งานเดิมต้องคงอยู่';
  existing.storage.setItem('road_mobile_surveys_v1_34_34070000',JSON.stringify({u1:existing.rec}));
  const oldJson=existing.storage.getItem('road_mobile_surveys_v1_34_34070000');
  const target=bootMobileRuntime({embeddedPack:existing.pack,storage:existing.storage,idb:existing.idb});await flush();
  existing.idb._faults.put=true;
  await target.getEl('restore-results-input').onchange({target:{files:[blob]}});
  assert.equal(existing.idb._store.size,1);assert.equal(existing.storage.getItem('road_mobile_surveys_v1_34_34070000'),oldJson);
  assert.ok(target.alerts.some(s=>s.includes('quota exceeded')));
  const lowIdb=createFakeIndexedDb(),low=bootMobileRuntime({embeddedPack:null,storage:createFakeStorage(),idb:lowIdb,storageEstimate:{quota:10,usage:9}});await flush();
  await low.getEl('restore-results-input').onchange({target:{files:[blob]}});
  assert.equal(lowIdb._store.size,0);assert.ok(low.alerts.some(s=>s.includes('พื้นที่เบราว์เซอร์ไม่พอ')));
});

test('ZIP restore resumes after IndexedDB committed but writing the survey to localStorage failed',async()=>{
  const fixture=localBackupFixture(),{blob}=await downloadedBackup(fixture);
  const storage=createFakeStorage(),idb=createFakeIndexedDb();
  const surveyKey='road_mobile_surveys_v1_34_34070000';
  const originalSet=storage.setItem.bind(storage);
  storage.setItem=(key,value)=>{if(key===surveyKey)throw Error('simulated localStorage failure');originalSet(key,value);};
  const target=bootMobileRuntime({embeddedPack:null,storage,idb});await flush();
  await target.getEl('restore-results-input').onchange({target:{files:[blob]}});
  assert.equal(idb._stores.originals.size,2);
  assert.equal(storage.getItem('road_mobile_restore_pending_v2'),'pending');
  assert.equal(storage.getItem(surveyKey),null);
  storage.setItem=originalSet;
  const restarted=bootMobileRuntime({embeddedPack:null,storage,idb});await flush();
  assert.equal(restarted.map.read(fixture.pack).u1.note,fixture.rec.note);
  assert.equal(storage.getItem('road_mobile_restore_pending_v2'),null);
  assert.equal(idb._stores.exports.has('restore:pending-v2'),false);
});

test('ZIP restore rejects a foreign branch, missing image and wrong geometry without writing data',async()=>{
  const fixture=localBackupFixture(),{blob}=await downloadedBackup(fixture);
  const foreignPack=makePack('foreign','34080000','other','OTHER','สาขาอื่น'),idb=createFakeIndexedDb();
  const foreign=bootMobileRuntime({embeddedPack:foreignPack,storage:createFakeStorage(),idb});await flush();
  await foreign.getEl('restore-results-input').onchange({target:{files:[blob]}});assert.equal(idb._store.size,0);assert.ok(foreign.alerts.some(s=>s.includes('รหัสสาขาไม่ตรง')));
  const wrong=structuredClone(fixture.pack);wrong.units[0].gh='0'.repeat(64);
  const geometry=bootMobileRuntime({embeddedPack:wrong,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
  await geometry.getEl('restore-results-input').onchange({target:{files:[blob]}});assert.ok(geometry.alerts.some(s=>s.includes('แนวเขตชุดสำรองไม่ตรง')));
  const tools=createFieldBundleTools(),entries=await tools.unzip(blob),missing=await tools.zip([{path:'survey.json',blob:entries.get('survey.json').blob}]);
  Object.defineProperty(missing,'name',{value:'missing.zip'});
  const blank=createFakeIndexedDb(),runtime=bootMobileRuntime({embeddedPack:null,storage:createFakeStorage(),idb:blank});await flush();
  await runtime.getEl('restore-results-input').onchange({target:{files:[missing]}});assert.equal(blank._store.size,0);assert.ok(runtime.alerts.some(s=>s.includes('ภาพขาด')));
});

test('ZIP backs up both road and parcel work, and a legacy Base64 original with padding',async()=>{
  const fixture=localBackupFixture({photos:0}),road=fixture.pack,sales=makePack('parcel','34070000','parcel1','P1','แปลงทดสอบ');sales.packType='sales_parcels';sales.units[0].sales={};
  const runtime=bootMobileRuntime({embeddedPack:road,storage:fixture.storage,idb:fixture.idb});await flush();
  runtime.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(road)},{_text:JSON.stringify(sales)}]}});await flush();await flush();
  const idb=fixture.idb,bytes=Buffer.from([255,216,255,7,8]);
  idb._store.set('legacy',{id:'legacy',unitId:'parcel1',branch:sales.branch,geometryVersion:1,geometryHash:sales.units[0].gh,filename:'P1_001.jpg',seq:1,dataUrl:'data:image/jpeg;base64,'+bytes.toString('base64')});
  fixture.storage.setItem('road_mobile_surveys_v1_34_34070000',JSON.stringify({u1:fixture.rec,parcel1:{unitId:'parcel1',geometryVersion:1,geometryHash:sales.units[0].gh,note:'แปลงซื้อขาย'}}));
  // Reload to read both sets of saved surveys before taking the backup.
  const reload=bootMobileRuntime({embeddedPack:null,storage:fixture.storage,idb});await flush();
  await reload.getEl('btn-backup-dl').onclick();
  const link=reload.getEl('local-backup-ready').children.filter(x=>x.download).at(-1);assert.ok(link);link.click();const blob=reload.downloads.at(-1).blob;Object.defineProperty(blob,'name',{value:'joint.zip'});
  const restoredIdb=createFakeIndexedDb(),target=bootMobileRuntime({embeddedPack:null,storage:createFakeStorage(),idb:restoredIdb});await flush();
  await target.getEl('restore-results-input').onchange({target:{files:[blob]}});await flush();
  assert.ok(restoredIdb._stores.exports.get('pack:companion'));assert.equal(target.map.read(road).u1.note,fixture.rec.note);assert.equal(target.map.read(sales).parcel1.note,'แปลงซื้อขาย');
  assert.deepEqual(Buffer.from(await restoredIdb._stores.originals.get('legacy').blob.arrayBuffer()),bytes);
});

test('canceling JSON replacement preserves surveys, originals, pack and Drive settings',async()=>{
 const pack=makePack('cancel-old','34070000','u','U','งานเดิม'), next=makePack('cancel-new','34080000','v','V','งานใหม่');
 const storage=createFakeStorage(),idb=createFakeIndexedDb([{id:'photo',unitId:'u'}]);
 const rt=bootMobileRuntime({embeddedPack:pack,storage,idb,confirmAnswer:false});await flush();
 const before=storage.getItem('road_mobile_pack_v1');storage.setItem('road_mobile_surveys_v1_34_34070000','{"u":{"note":"old"}}');
 storage.setItem('road_mobile_gdrive_auto_photos_v1','0');
 rt.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(next)}]}});await flush();
 assert.equal(storage.getItem('road_mobile_pack_v1'),before);assert.equal(idb._store.size,1);assert.match(storage.getItem('road_mobile_surveys_v1_34_34070000'),/old/);assert.equal(storage.getItem('road_mobile_gdrive_auto_photos_v1'),'0');
 assert.equal(rt.confirmations.length,1);
});
test('one officer can import another branch after warning; old work is replaced and Drive preferences survive',async()=>{
 const pack=makePack('branch-old','34070000','u','U','งานเดิม'), next=makePack('branch-new','34080000','v','V','งานใหม่');
 const storage=createFakeStorage(),idb=createFakeIndexedDb([{id:'photo',unitId:'u'}]);
 const rt=bootMobileRuntime({embeddedPack:pack,storage,idb});await flush();storage.setItem('road_mobile_surveys_v1_34_34070000','{"u":{"note":"old"}}');storage.setItem('road_mobile_gdrive_auto_photos_v1','0');
 rt.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(next)}]}});await flush();
 assert.equal(idb._store.size,0);assert.equal(storage.getItem('road_mobile_surveys_v1_34_34070000'),null);assert.equal(storage.getItem('road_mobile_gdrive_auto_photos_v1'),'0');
 const reopened=bootMobileRuntime({embeddedPack:pack,storage,idb});await flush();assert.match(reopened.getEl('head-sub').textContent,/34080000/);
});
test('failed replacement transaction does not delete the previous photo or survey',async()=>{
 const pack=makePack('failure-old','34070000','u','U','เดิม'), next=makePack('failure-new','34070000','v','V','ใหม่');
 const storage=createFakeStorage(),idb=createFakeIndexedDb([{id:'photo',unitId:'u'}],true);
 const rt=bootMobileRuntime({embeddedPack:pack,storage,idb});await flush();storage.setItem('road_mobile_surveys_v1_34_34070000','{"u":{"note":"old"}}');
 rt.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(next)}]}});await flush();
 assert.equal(idb._store.size,1);assert.match(storage.getItem('road_mobile_surveys_v1_34_34070000'),/old/);assert.ok(rt.alerts.some(m=>m.includes('ไม่สำเร็จ')));
});
test('backup JSON round trip restores matching units, rejects a foreign branch and leaves data intact on malformed input',async()=>{
 const pack=makePack('restore','34070000','u','U','งานจำลอง');
 const storage=createFakeStorage();const rt=bootMobileRuntime({embeddedPack:pack,storage,idb:createFakeIndexedDb()});await flush();
 const rec={unitId:'u',geometryVersion:1,geometryHash:pack.units[0].gh,f1:'ถนนหลัก',note:'สำรอง',surveyStatus:'draft',updatedAt:'2026-12-06T12:00:00Z'};
 const payload={format:'mobile-survey-backup-v1',branch:'34070000',surveys:{u:rec}};
 assert.equal(rt.backup.restore('broken'),false);assert.equal(rt.backup.restore(JSON.stringify({...payload,branch:'34080000'})),false);
 const result=rt.backup.restore(JSON.stringify(payload));assert.equal(result.restored,1);assert.equal(result.unmatched,0);assert.equal(rt.map.read(pack).u.note,'สำรอง');
 const before=storage.getItem('road_mobile_surveys_v1_34_34070000');assert.equal(rt.backup.restore('{'),false);assert.equal(storage.getItem('road_mobile_surveys_v1_34_34070000'),before);
 const exported=rt.backup.build(true);assert.deepEqual(JSON.parse(exported.json).surveys.u,rec);
});
test('restored originals preserve bytes and GPS/time metadata and can repair a missing original',async()=>{
 const pack=makePack('photo-restore','34070000','u','U','ภาพ');const idb=createFakeIndexedDb([{id:'broken',unitId:'u',filename:'U_001.jpg'}]);
 const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb});await flush();
 const blob=new Blob([Uint8Array.from([255,216,255,1,2,3,4,5])],{type:'image/jpeg'}),meta={replaceId:'broken',geometryVersion:1,geometryHash:pack.units[0].gh,takenAt:'2026-12-01T08:00:00Z',locationSource:'device_gps',gpsLat:15.2,gpsLng:104.85,gpsAccuracyM:7};
 await assert.rejects(rt.runtime.original('broken'),/ต้นฉบับ/);
 const photo=await rt.runtime.restorePhotoBlob(pack.units[0],pack,blob,'U_001.jpg',meta);
 assert.equal(photo.id,'broken');assert.equal(idb._store.size,1);assert.equal(photo.takenAt,meta.takenAt);assert.equal(photo.gpsAccuracyM,7);assert.equal(photo.locationSource,'device_gps');assert.deepEqual(await (await rt.runtime.original(photo.id)).arrayBuffer(),await blob.arrayBuffer());
 await assert.rejects(rt.runtime.restorePhotoBlob(pack.units[0],pack,blob,'bad.jpg',{...meta,originalSha256:'0'.repeat(64)}),/hash/);
 assert.equal(idb._store.size,1);
});

test('mobile clear button wipes surveys/photos and stays cleared on reload of EMBEDDED_PACK HTML', async () => {
  const packA = makePack('pack-34070000-a', '34070000', 'u1', 'S01', 'ซอยหนึ่ง');
  const storage = createFakeStorage();
  const idb = createFakeIndexedDb([
    { id: 'ph1', unitId: 'u1', packId: packA.packId, geometryVersion: 1, geometryHash: packA.units[0].gh, filename: 'S01_01.jpg', dataUrl: 'data:image/jpeg;base64,AA==' }
  ]);
  const rt1 = bootMobileRuntime({ embeddedPack: packA, storage, idb });
  await flush();
  assert.equal(rt1.getEl('pack-loader-card').hidden, true);
  assert.equal(idb._store.size, 1);

  // Click clear button
  rt1.getEl('btn-clear-mobile').onclick();
  await flush();
  assert.equal(idb._store.size, 0);
  assert.equal(storage.getItem('road_mobile_pack_v1'), null);
  assert.equal(JSON.parse(storage.getItem('road_mobile_pack_state_v1')).mode, 'cleared');

  // Reopen same embedded HTML -> must stay cleared (NOT resurrect EMBEDDED_PACK!)
  const rt2 = bootMobileRuntime({ embeddedPack: packA, storage, idb });
  await flush();
  assert.equal(rt2.getEl('pack-loader-card').hidden, false);
  assert.equal(storage.getItem('road_mobile_pack_v1'), null);
});

test('mobile JSON import replaces old surveys and photos after confirmation and survives reload', async () => {
  const packA = makePack('pack-34070000-old', '34070000', 'u1', 'S01', 'ซอยเก่า');
  const packB = makePack('pack-34070000-new', '34070000', 'u2', 'S02', 'ซอยใหม่', 0.01);
  const storage = createFakeStorage();
  const idb = createFakeIndexedDb([
    { id: 'old-ph', unitId: 'u1', packId: packA.packId, geometryVersion: 1, geometryHash: packA.units[0].gh, filename: 'S01_01.jpg', dataUrl: 'data:image/jpeg;base64,AA==' }
  ]);
  const rt1 = bootMobileRuntime({ embeddedPack: packA, storage, idb });
  await flush();
  storage.setItem('road_mobile_surveys_v1_34_34070000', JSON.stringify({ u1: { unitId: 'u1', f1: 'ซอยแยก' } }));

  // Load packB manually via file input
  rt1.getEl('pack-file-input').onchange({ target: { files: [{ _text: JSON.stringify(packB) }] } });
  await flush();
  assert.equal(idb._store.size, 0);
  assert.equal(storage.getItem('road_mobile_surveys_v1_34_34070000'),null);
  assert.equal(idb._stores.exports.get('pack:primary').data.packId,packB.packId);
  assert.match(rt1.confirmations.at(-1),/ไม่มีการสำรองก่อนนำเข้า/);
  assert.equal(JSON.parse(storage.getItem('road_mobile_pack_state_v1')).mode, 'manual');

  // Reopen HTML still carrying old EMBEDDED_PACK -> must keep packB!
  const rt2 = bootMobileRuntime({ embeddedPack: packA, storage, idb });
  await flush();
  assert.equal(idb._stores.exports.get('pack:primary').data.packId,packB.packId);
  assert.match(rt2.getEl('head-sub').textContent, /pack-340/);
});

test('mobile clear reports error cleanly when IndexedDB or localStorage fails', async () => {
  const packA = makePack('pack-34070000-err', '34070000', 'u1', 'S01', 'ซอยหนึ่ง');
  const rtIdbErr = bootMobileRuntime({ embeddedPack: packA, storage: createFakeStorage(), idb: createFakeIndexedDb([], true) });
  await flush();
  rtIdbErr.getEl('btn-clear-mobile').onclick();
  await flush();
  assert.ok(rtIdbErr.alerts.some(m => m.includes('ล้างข้อมูลในเครื่องไม่สำเร็จ')));

  const rtLsErr = bootMobileRuntime({ embeddedPack: packA, storage: createFakeStorage(true), idb: createFakeIndexedDb() });
  await flush();
  rtLsErr.getEl('btn-clear-mobile').onclick();
  await flush();
  assert.ok(rtLsErr.alerts.some(m => m.includes('ล้างข้อมูลในเครื่องไม่สำเร็จ')));
});

test('mobile export filters out stale pack items and preserves GPS vs manual pin & F6/F7 evidence', async () => {
  const pack = makePack('pack-34070000-exp', '34070000', 'u1', 'S01', 'ซอยส่งออก');
  const gh = pack.units[0].gh;
  const storage = createFakeStorage();
  storage.setItem('road_mobile_pack_v1', JSON.stringify(pack));
  storage.setItem('road_mobile_surveys_v1_34_34070000', JSON.stringify({
    u1: {
      unitId: 'u1', code: 'S01', name: 'ซอยส่งออก', reviewer: 'สมชาย',
      geometryVersion: 1, geometryHash: gh, packId: pack.packId,
      f1: 'ซอยเชื่อม', f6: 'พาณิชยกรรม', f6Note: 'สีแดง ผังเมือง 2566',
      f7: 'ยืนยันยอด POI ทางการแล้ว', f7Note: 'ตรวจระบบกลาง 2569',
      surveyedAt: '2026-12-31T18:30:00.000Z'
    },
    stale_unit: { unitId: 'stale_unit', geometryVersion: 1, geometryHash: '0'.repeat(64), f1: 'ถนนหลัก' }
  }));
  const idb = createFakeIndexedDb([
    { id: 'p-gps', unitId: 'u1', branch: '34070000', packId: pack.packId, geometryVersion: 1, geometryHash: gh, seq: 1, filename: 'S01_01.jpg', locationSource: 'device_gps', gpsLat: 15.2005, gpsLng: 104.8505, gpsAccuracyM: 8, pinLat: null, pinLng: null, dataUrl: 'data:image/jpeg;base64,AA==' },
    { id: 'p-pin', unitId: 'u1', branch: '34070000', packId: pack.packId, geometryVersion: 1, geometryHash: gh, seq: 2, filename: 'S01_02.jpg', locationSource: 'manual_pin', gpsLat: null, gpsLng: null, gpsAccuracyM: null, pinLat: 15.2008, pinLng: 104.8508, dataUrl: 'data:image/jpeg;base64,BB==' },
    { id: 'p-old', unitId: 'stale_unit', branch: '34070000', packId: 'other-pack', geometryVersion: 1, geometryHash: '0'.repeat(64), seq: 1, filename: 'OLD_01.jpg', dataUrl: 'data:image/jpeg;base64,CC==' }
  ]);
  const rt = bootMobileRuntime({ embeddedPack: null, storage, idb });
  await flush();
  rt.getEl('btn-export-top').onclick();
  await flush();
  const exported = rt.getLastExport();
  assert.ok(exported, 'export JSON should be produced');
  assert.equal(exported.branch, '34070000');
  assert.equal(exported.results.length, 1);
  assert.equal(exported.results[0].unitId, 'u1');
  assert.equal(exported.results[0].f6Note, 'สีแดง ผังเมือง 2566');
  assert.equal(exported.results[0].f7Note, 'ตรวจระบบกลาง 2569');
  assert.equal(exported.results[0].photos.length, 2);
  assert.equal(exported.results[0].photos[0].locationSource, 'device_gps');
  assert.equal(exported.results[0].photos[1].locationSource, 'manual_pin');
  assert.equal(exported.results[0].photos[1].pinLat, 15.2008);
  assert.equal(exported.results[0].photos[1].gpsLat, null);
});

test('mobile export is a complete snapshot even after an earlier export', async () => {
  const pack = makePack('pack-34070000-inc', '34070000', 'u1', 'S01', 'ซอยรอบสอง');
  const gh = pack.units[0].gh;
  const storage = createFakeStorage();
  storage.setItem('road_mobile_pack_v1', JSON.stringify(pack));
  storage.setItem('road_mobile_last_export_v1_34_34070000', '2026-12-02T00:00:00.000Z');
  storage.setItem('road_mobile_surveys_v1_34_34070000', JSON.stringify({
    u1: {
      unitId: 'u1', code: 'S01', name: 'ซอยรอบสอง', reviewer: 'สมชาย',
      geometryVersion: 1, geometryHash: gh, packId: pack.packId,
      f1: 'ซอยเชื่อม', updatedAt: '2026-12-03T10:00:00.000Z', surveyedAt: '2026-12-03T10:00:00.000Z'
    }
  }));
  const idb = createFakeIndexedDb([
    { id: 'p-old-r1', unitId: 'u1', branch: '34070000', packId: pack.packId, geometryVersion: 1, geometryHash: gh, seq: 1, filename: 'S01_01.jpg', takenAt: '2026-12-01T10:00:00.000Z', dataUrl: 'data:image/jpeg;base64,AA==' },
    { id: 'p-new-r2', unitId: 'u1', branch: '34070000', packId: pack.packId, geometryVersion: 1, geometryHash: gh, seq: 2, filename: 'S01_02.jpg', takenAt: '2026-12-03T10:05:00.000Z', dataUrl: 'data:image/jpeg;base64,BB==' }
  ]);
  const rt = bootMobileRuntime({ embeddedPack: null, storage, idb });
  await flush();
  rt.getEl('btn-export-top').onclick();
  await flush();
  const exported = rt.getLastExport();
  assert.equal(exported.exportMode, 'full');
  assert.equal(exported.results.length, 1);
  assert.equal(exported.results[0].photos.length, 2);
  assert.deepEqual(Array.from(exported.results[0].photos,p=>p.filename),['S01_01.jpg','S01_02.jpg']);
});

 test('joint map retains both types and switches the matching form across reload', async () => {
 const road=makePack('joint-road','34070000','r1','R1','ถนน');
 const sales=makePack('joint-sales','34070000','s1','S1','แปลง'); sales.packType='sales_parcels'; sales.units[0].sales={};
 const storage=createFakeStorage(), idb=createFakeIndexedDb();
 const rt=bootMobileRuntime({embeddedPack:road,storage,idb}); await flush();
 rt.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(road)},{_text:JSON.stringify(sales)}]}}); await flush();
 assert.equal(idb._stores.exports.get('pack:companion').data.packId,sales.packId);
 assert.match(rt.getEl('joint-pack-status').textContent,/มีหน่วยและแปลงพร้อมกัน/);
 rt.getEl('switch-survey-kind').onclick(); await flush();
 assert.equal(JSON.parse(storage.getItem('road_mobile_pack_v1')).packId,sales.packId);
 assert.equal(JSON.parse(storage.getItem('road_mobile_companion_v1')).packId,road.packId);
 const rt2=bootMobileRuntime({embeddedPack:road,storage,idb}); await flush();
 assert.equal(rt2.getEl('switch-survey-kind').disabled,false);
 rt2.getEl('layer-sales').onchange.call({checked:false});
 });

test('joint map selects polygon interiors, exposes overlap and opens the correct form',async()=>{
 const road=makePack('map-road','34070000','r1','R1','ถนน');
 const sales=makePack('map-sales','34070000','s1','S1','แปลง');sales.packType='sales_parcels';sales.units[0].sales={};
 const storage=createFakeStorage();const rt=bootMobileRuntime({embeddedPack:road,storage,idb:createFakeIndexedDb()});await flush();
 rt.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(road)},{_text:JSON.stringify(sales)}]}});await flush();
 assert.equal(rt.map.units().length,2);
 rt.map.view({lng:104.8505,lat:15.2005,zoom:20});
 assert.ok(rt.map.pick(170,120)); assert.equal(rt.map.choices().length,2);
 const r=rt.map.units().find(u=>u.id==='r1');rt.map.open(r);await flush();
 assert.equal(rt.getEl('road-factors-block').hidden,false);assert.equal(rt.getEl('sales-parcel-block').hidden,true);
 rt.getEl('layer-sales').onchange.call({checked:false});assert.equal(rt.map.units().length,1);
});
test('companion storage exceeding localStorage quota falls back to IndexedDB and survives reload',async()=>{
 const road=makePack('quota-road','34070000','r1','R1','ถนน');
 const sales=makePack('quota-sales','34070000','s1','S1','แปลง');sales.packType='sales_parcels';
 const storage=createFakeStorage();const idb=createFakeIndexedDb();
 const rt=bootMobileRuntime({embeddedPack:road,storage,idb});await flush();
 const realSet=storage.setItem;let rejected=false;
 storage.setItem=(k,v)=>{if(k==='road_mobile_companion_v1'&&!rejected){rejected=true;throw Error('QuotaExceededError');}return realSet(k,v);};
 rt.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(road)},{_text:JSON.stringify(sales)}]}});await flush();
 assert.equal(rt.map.units().length,2);
 assert.equal(rt.alerts.length,0);
 assert.equal(JSON.parse(storage.getItem('road_mobile_pack_state_v1')).storage,'idb');
 const reopened=bootMobileRuntime({storage,idb});await flush();
 assert.equal(reopened.map.units().length,2);
});

test('two-file JSON replacement accepts either order and legacy province, and clears old work',async()=>{
 for(const reverse of [false,true]){
 const road=makePack('legacy-road','34070000','r1','R1','ถนน');road.province='';
 const sale=makePack('sale','34070000','s1','S1','แปลง');sale.packType='sales_parcels';sale.units[0].sales={};
 const storage=createFakeStorage();const saved={r1:{unitId:'r1',geometryVersion:1,geometryHash:road.units[0].gh,surveyStatus:'ready',f1:'ถนนหลัก',updatedAt:'2026-12-06'}};
 storage.setItem('road_mobile_surveys_v1__34070000',JSON.stringify(saved));
 const idb=createFakeIndexedDb([{id:'retained-photo',unitId:'r1',packId:road.packId}]);
 const rt=bootMobileRuntime({storage,idb});await flush();
 const files=(reverse?[sale,road]:[road,sale]).map(p=>({_text:JSON.stringify(p)}));
 rt.getEl('pack-file-input').onchange({target:{files}});await flush();
 assert.equal(rt.map.units().length,2);assert.equal(idb._store.size,0);assert.equal(rt.map.read(sale).r1,undefined);
 assert.equal(idb._stores.exports.get('pack:primary').data.packId,road.packId);
 const reopened=bootMobileRuntime({storage,idb});await flush();assert.equal(reopened.map.units().length,2);
 }
});
test('batch import rejects malformed files, same-type pairs, different branches and contradictory provinces without replacing existing pack',async()=>{
 const road=makePack('original','34070000','r1','R1','ถนน');
 const sale=makePack('sale','34070000','s1','S1','แปลง');sale.packType='sales_parcels';
 const other=makePack('other','34080000','s2','S2','แปลง');other.packType='sales_parcels';
 const conflict=JSON.parse(JSON.stringify(sale));conflict.province='40';
 const pairs=[[road,other],[road,conflict],[road,road],[road,null]];
 for(const pair of pairs){const storage=createFakeStorage();const rt=bootMobileRuntime({embeddedPack:road,storage,idb:createFakeIndexedDb()});await flush();
 const target={files:pair.map(p=>({_text:p===null?'broken':JSON.stringify(p)}))};rt.getEl('pack-file-input').onchange({target});await flush();
 assert.equal(rt.map.units().length,1);assert.equal(JSON.parse(storage.getItem('road_mobile_pack_v1')).packId,road.packId);assert.ok(rt.alerts.length);assert.equal(target.disabled,false);
 }
});

test('overview center returns to selected road or parcel after panning',async()=>{
 for(const sales of [false,true]){
 const pack=makePack('center-'+sales,'34070000','u1','U1','ทดสอบ');if(sales){pack.packType='sales_parcels';pack.units[0].sales={};}
 const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
 const u=rt.map.units()[0];rt.setUnit(u);rt.map.select(u);rt.map.view({lng:100,lat:10,zoom:12});
 rt.getEl('btn-map-center').onclick();
 const v=rt.map.getView();assert.equal(v.lat,(u.bbox[0]+u.bbox[2])/2);assert.equal(v.lng,(u.bbox[1]+u.bbox[3])/2);assert.ok(v.zoom>=12&&v.zoom<=18);
 }
});

test('road and parcel progress distinguish photos, drafts, partial completion and complete work',async()=>{
 const pack=makePack('progress','34070000','u1','U1','ทดสอบ');const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
 const u=rt.map.units()[0],base={geometryVersion:u.gv,geometryHash:u.gh};
 assert.equal(rt.map.progress(u,null,0).kind,'todo');assert.equal(rt.map.progress(u,null,1).kind,'photo');
 assert.equal(rt.map.progress(u,{...base,f1:'ถนนหลัก',surveyStatus:'draft'},0).kind,'draft');
 assert.equal(rt.map.progress(u,{...base,f1:'ถนนหลัก',surveyStatus:'ready'},1).kind,'partial');
 const complete={...base,f1:'ถนนหลัก',f2:'ที่อยู่อาศัย',f3:'คอนกรีต',f4:0,f5:6,f6:'กลุ่ม',f7:'สถานะ',surveyStatus:'ready'};
 assert.equal(rt.map.progress(u,complete,0).kind,'ready');
 assert.equal(rt.map.progress(u,{...complete,surveyStatus:'draft'},0).kind,'draft');
 assert.equal(rt.map.progress(u,{...complete,geometryVersion:99},0).kind,'todo');
 const parcel={...u,sales:{}};
 assert.equal(rt.map.progress(parcel,{...base,landCondition:'พร้อม',constrStatus:'ไม่มี',surveyStatus:'ready'},0).kind,'ready');
 assert.equal(rt.map.progress(parcel,{...base,marketPricePWah:200,surveyStatus:'ready'},0).kind,'partial');
 assert.equal(rt.map.progress(parcel,{...base,surveyStatus:'ready'},1).kind,'photo');
 const kinds=['todo','photo','draft','partial','ready'];
 const colors=[rt.map.progress(u,null,0),rt.map.progress(u,null,1),rt.map.progress(u,{...base,note:'ร่าง'},0),rt.map.progress(u,{...base,f1:'ถนนหลัก',surveyStatus:'ready'},0),rt.map.progress(u,complete,0)].map(p=>p.stroke);
 assert.equal(new Set(colors).size,kinds.length);
 assert.equal(rt.map.photoMatches({geometryVersion:99,geometryHash:u.gh},u),false);
});
test('clearing overview selection removes highlight and center target without discarding form context',async()=>{
 const pack=makePack('clear-selection','34070000','u1','U1','ทดสอบ');const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
 const u=rt.map.units()[0];rt.setUnit(u);rt.map.select(u);assert.ok(rt.map.selected());
 rt.map.clear();assert.equal(rt.map.selected(),null);assert.equal(rt.getEl('map-pick-banner').hidden,true);assert.equal(rt.getEl('btn-map-center').disabled,true);
 rt.map.view({lng:100,lat:10,zoom:12});rt.getEl('btn-map-center').onclick();assert.equal(rt.map.getView().lng,100);
});

test('repeated pan frames reuse map units and projected geometry without reading browser storage',async()=>{
 const road=makePack('perf-road','34070000','r1','R1','ถนน');const sale=makePack('perf-sale','34070000','s1','S1','แปลง');sale.packType='sales_parcels';sale.units[0].sales={};
 const storage=createFakeStorage();const rt=bootMobileRuntime({embeddedPack:road,storage,idb:createFakeIndexedDb()});await flush();
 rt.getEl('pack-file-input').onchange({target:{files:[{_text:JSON.stringify(sale)}]}});await flush();
 const units=rt.map.units(),u=units[0],projected=rt.map.projected(u);
 let reads=0;const get=storage.getItem;storage.getItem=k=>{reads++;return get(k);};
 for(let i=0;i<20;i++){rt.map.view({lng:104.85+i*.00001,lat:15.2,zoom:17});rt.map.draw();}
 assert.equal(reads,0);assert.equal(rt.map.units(),units);assert.equal(rt.map.projected(u),projected);
 const pt=u.rs[0][0],x=(pt[0]+180)/360*256,rad=pt[1]*Math.PI/180,y=(1-Math.log(Math.tan(rad)+1/Math.cos(rad))/Math.PI)/2*256;
 assert.ok(Math.abs(projected[0][0][0]-x)<1e-10);assert.ok(Math.abs(projected[0][0][1]-y)<1e-10);
});
test('bursts of map redraws queue one animation frame per canvas',async()=>{
 const frames=[];const road=makePack('raf','34070000','r1','R1','ถนน');const rt=bootMobileRuntime({embeddedPack:road,storage:createFakeStorage(),idb:createFakeIndexedDb(),requestFrame:cb=>frames.push(cb)});await flush();
 frames.splice(0).forEach(cb=>cb());
 for(let i=0;i<30;i++){rt.map.view({lng:104.85+i*.0001,lat:15.2,zoom:17});rt.map.draw();}
 assert.equal(frames.length,1);frames.shift()();assert.ok(Math.abs(rt.map.getView().lng-104.8529)<1e-10);
});

function touchMap(rt,count,x=170,y=120){const c=rt.getEl('overview-map'),pt={clientX:x,clientY:y};for(let i=0;i<count;i++){c.listeners.get('touchstart')[0]({touches:[pt]});c.listeners.get('touchend')[0]({touches:[],changedTouches:[pt]});}}
const waitTap=()=>new Promise(r=>setTimeout(r,330));
test('double tap zooms in, triple tap zooms out and neither selects features',async()=>{
 const pack=makePack('taps','34070000','r1','R1','ถนน');const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
 rt.map.view({lng:104.8505,lat:15.2005,zoom:17});touchMap(rt,2);assert.equal(rt.map.getView().zoom,17);await waitTap();assert.equal(rt.map.getView().zoom,18);assert.equal(rt.map.selected(),null);
 touchMap(rt,3);assert.equal(rt.map.getView().zoom,17);await waitTap();assert.equal(rt.map.getView().zoom,17);assert.equal(rt.map.selected(),null);
 touchMap(rt,1);await waitTap();assert.ok(rt.map.selected());
});
test('tap zoom respects min/max and keeps the tapped coordinate anchored',async()=>{
 const pack=makePack('tap-anchor','34070000','r1','R1','ถนน');const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
 const wx=(lng,z)=>(lng+180)/360*256*Math.pow(2,z);
 rt.map.view({lng:104.85,lat:15.2,zoom:17});const anchor=wx(104.85,17)+(100-170);
 touchMap(rt,2,100,80);await waitTap();const v=rt.map.getView();assert.ok(Math.abs((wx(v.lng,v.zoom)+100-170)-anchor*2)<1e-6);
 rt.map.view({lng:104.85,lat:15.2,zoom:20});touchMap(rt,2);await waitTap();assert.equal(rt.map.getView().zoom,20);
 rt.map.view({lng:104.85,lat:15.2,zoom:7});touchMap(rt,3);assert.equal(rt.map.getView().zoom,7);
});
test('restoring an older pack keeps the newer pack so its units do not disappear',async()=>{
  // Device A backs up pack u1 with its survey and two original photos.
  const fixture=localBackupFixture();
  const {blob}=await downloadedBackup(fixture);
  // Device B runs a newer pack (u1 + u2) that already has a survey and photo for u2.
  const packB=JSON.parse(JSON.stringify(fixture.pack));
  packB.packId='newer-pack';
  const u2=JSON.parse(JSON.stringify(packB.units[0]));
  u2.id='u2';u2.code='ST002';u2.name='ถนนที่เพิ่มใหม่';u2.gh='b'.repeat(64);
  packB.units.push(u2);packB.unitCount=2;
  const storage=createFakeStorage(),idb=createFakeIndexedDb();
  const surveyKey='road_mobile_surveys_v1_34_34070000';
  storage.setItem(surveyKey,JSON.stringify({
    u1:{unitId:'u1',geometryVersion:1,geometryHash:fixture.pack.units[0].gh,note:'งานเดิม u1',updatedAt:'2026-12-08T09:00:00Z'},
    u2:{unitId:'u2',geometryVersion:1,geometryHash:'b'.repeat(64),note:'งานใหม่ u2',updatedAt:'2026-12-08T09:10:00Z'}
  }));
  const bBlob=new Blob([Uint8Array.from([255,216,255,3,4,5])],{type:'image/jpeg'});
  idb._store.set('u2-photo',{id:'u2-photo',unitId:'u2',branch:fixture.pack.branch,geometryVersion:1,geometryHash:'b'.repeat(64),filename:'ST002_001.jpg',bytes:bBlob.size,seq:1,thumbnailBlob:bBlob});
  idb._stores.originals.set('u2-photo',{id:'u2-photo',blob:bBlob});
  const rt=bootMobileRuntime({embeddedPack:packB,storage,idb});await flush();
  await rt.getEl('restore-results-input').onchange({target:{files:[blob]}});await flush();
  assert.ok(rt.alerts.some(s=>s.includes('กู้คืนครบ')),'older ZIP must still restore its own units');
  assert.equal(rt.map.units().length,2,'the newer pack must stay open, so unit u2 does not vanish');
  assert.equal(rt.map.read(packB).u2.note,'งานใหม่ u2','work on the newer unit is still reachable');
  assert.equal(rt.map.read(packB).u1.note,fixture.rec.note,'the restored unit replaced its old survey');
  // Both units are in the open pack now, so a full backup contains both.
  await rt.getEl('btn-backup-dl').onclick();await flush();
  const link=rt.getEl('local-backup-ready').children.filter(x=>x.download).at(-1);
  assert.ok(link,'backup must still be creatable after restoring an older pack');
  assert.doesNotMatch(rt.getEl('local-backup-status').textContent,/ข้าม/);
  link.click();
  const zip=await createFieldBundleTools().unzip(rt.downloads.at(-1).blob);
  const manifest=JSON.parse(await zip.get('survey.json').blob.text());
  assert.deepEqual(Object.keys(manifest.data.surveys).sort(),['u1','u2']);
  assert.equal(manifest.photos.length,3);
});

test('backup reports and excludes orphan records/photos instead of failing',async()=>{
  // Leftovers from an older build (unit no longer in the pack) must not block backup.
  const pack=makePack('orphan-pack','34070000','u1','ST001','ถนนปัจจุบัน');
  const storage=createFakeStorage(),idb=createFakeIndexedDb();
  const surveyKey='road_mobile_surveys_v1_34_34070000';
  storage.setItem(surveyKey,JSON.stringify({
    u1:{unitId:'u1',geometryVersion:1,geometryHash:pack.units[0].gh,note:'งานปัจจุบัน',updatedAt:'2026-12-08T09:00:00Z'},
    ghost:{unitId:'ghost',geometryVersion:1,geometryHash:'d'.repeat(64),note:'งานหน่วยที่ไม่มีในชุดแล้ว',updatedAt:'2026-12-08T08:00:00Z'}
  }));
  const blob=new Blob([Uint8Array.from([255,216,255,7,7,7])],{type:'image/jpeg'});
  idb._store.set('ghost-photo',{id:'ghost-photo',unitId:'ghost',branch:pack.branch,geometryVersion:1,geometryHash:'d'.repeat(64),filename:'GHOST_001.jpg',bytes:blob.size,seq:1,thumbnailBlob:blob});
  idb._stores.originals.set('ghost-photo',{id:'ghost-photo',blob});
  const rt=bootMobileRuntime({embeddedPack:pack,storage,idb});await flush();
  await rt.getEl('btn-backup-dl').onclick();await flush();
  const link=rt.getEl('local-backup-ready').children.filter(x=>x.download).at(-1);
  assert.ok(link,'orphan leftovers must not block a backup');
  assert.ok(!rt.alerts.some(s=>s.includes('ไม่ตรงชุดงาน')));
  assert.match(rt.getEl('local-backup-status').textContent,/ข้าม 1 รายการ/);
  assert.match(rt.getEl('local-backup-status').textContent,/1 ภาพ/);
  link.click();
  const zip=await createFieldBundleTools().unzip(rt.downloads.at(-1).blob);
  const manifest=JSON.parse(await zip.get('survey.json').blob.text());
  assert.deepEqual(Object.keys(manifest.data.surveys),['u1']);
  assert.equal(manifest.photos.length,0);
  assert.ok(JSON.parse(storage.getItem(surveyKey)).ghost,'the orphan record is reported, not silently destroyed');
  storage.setItem('road_mobile_last_backup_v1_34070000','2026-12-07T00:00:00Z');
  const savedInput=rt.getEl('local-backup-files').children.find(x=>x.type==='file');
  assert.ok(savedInput);
  savedInput.files=[rt.downloads.at(-1).blob];
  await savedInput.onchange();
  assert.equal(storage.getItem('road_mobile_last_backup_v1_34070000'),null,'a verified ZIP that excludes work must not clear the backup reminder');
  assert.match(rt.getEl('local-backup-status').textContent,/ยังไม่ติดธงสำรองครบ/);
});

test('restore reports photos already on the device that are not in the ZIP',async()=>{
  const fixture=localBackupFixture();
  const {blob}=await downloadedBackup(fixture);
  const storage=createFakeStorage(),idb=createFakeIndexedDb();
  for(const i of [0,1,2]){
    const bytes=Uint8Array.from([255,216,255,10+i,1,2,3]);
    const b=new Blob([bytes],{type:'image/jpeg'});
    const id='original-'+i;
    idb._store.set(id,{id,unitId:'u1',branch:fixture.pack.branch,geometryVersion:1,geometryHash:fixture.pack.units[0].gh,
      filename:i===2?'EXTRA_001.jpg':'ST001_00'+(i+1)+'.jpg',bytes:b.size,seq:i+1,thumbnailBlob:b});
    idb._stores.originals.set(id,{id,blob:b});
  }
  const rt=bootMobileRuntime({embeddedPack:fixture.pack,storage,idb});await flush();
  await rt.getEl('restore-results-input').onchange({target:{files:[blob]}});await flush();
  assert.ok(rt.alerts.some(s=>s.includes('ภาพเดิมที่ไม่อยู่ใน ZIP ยังอยู่ 1 ภาพ')));
  assert.equal((await rt.runtime.catalog()).length,3,'photos outside the ZIP are kept and counted');
});

test('opening a new discovery form scrolls the mobile page back to the top',async()=>{
  const pack=makePack('disc-scroll','34070000','u1','ST001','ถนนทดสอบ');
  const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
  rt.scrollCalls.length=0;
  await rt.getEl('btn-disc-new').onclick();
  assert.deepEqual(rt.scrollCalls.at(-1),[0,0],'the new-discovery form must open at the top of the page');
  rt.scrollCalls.length=0;
  await rt.getEl('btn-disc-passby').onclick();
  assert.deepEqual(rt.scrollCalls.at(-1),[0,0],'the drive-by form must open at the top of the page');
});
test('two open tabs do not silently drop each other unit records',async()=>{
  const pack=makePack('two-tabs','34070000','u1','ST001','ถนนหนึ่ง');
  const u2=JSON.parse(JSON.stringify(pack.units[0]));
  u2.id='u2';u2.code='ST002';u2.name='ถนนสอง';u2.gh='c'.repeat(64);
  pack.units.push(u2);pack.unitCount=2;
  const storage=createFakeStorage(),idb=createFakeIndexedDb();
  const key='road_mobile_surveys_v1_34_34070000';
  const tabA=bootMobileRuntime({embeddedPack:pack,storage,idb});await flush();
  const tabB=bootMobileRuntime({embeddedPack:pack,storage,idb});await flush();
  const save=async(rt,unit,note)=>{
    rt.setUnit(unit);rt.getEl('in-note').value=note;
    rt.getEl('in-note').listeners.get('input')[0]();
    await new Promise(r=>setTimeout(r,650));
  };
  await save(tabA,pack.units[0],'งานแท็บ A');
  assert.ok(JSON.parse(storage.getItem(key)).u1);
  await save(tabB,pack.units[1],'งานแท็บ B');
  const stored=JSON.parse(storage.getItem(key)||'{}');
  assert.ok(stored.u1,'a save from another open tab must not delete this unit record');
  assert.ok(stored.u2);
});

test('pinch cancels pending taps and manual map gestures stop automatic GPS following',async()=>{
 const pack=makePack('gps-follow','34070000','r1','R1','ถนน');const rt=bootMobileRuntime({embeddedPack:pack,storage:createFakeStorage(),idb:createFakeIndexedDb()});await flush();
 rt.map.view({lng:104.85,lat:15.2,zoom:17});rt.map.setFollow(true);rt.map.gps({coords:{latitude:15.21,longitude:104.86,accuracy:10}},false);assert.equal(rt.map.getView().lng,104.86);
 touchMap(rt,1);const c=rt.getEl('overview-map'),pts=[{clientX:70,clientY:120},{clientX:270,clientY:120}];
 c.listeners.get('touchstart')[0]({touches:pts});assert.equal(rt.map.follow(),false);
 c.listeners.get('touchmove')[0]({touches:[{clientX:120,clientY:120},{clientX:220,clientY:120}],preventDefault(){}});assert.equal(rt.map.getView().zoom,16);
 c.listeners.get('touchend')[0]({touches:[],changedTouches:pts});await waitTap();assert.equal(rt.map.selected(),null);
 const old=rt.map.getView().lng;rt.map.gps({coords:{latitude:15.22,longitude:104.87,accuracy:10}},false);assert.equal(rt.map.getView().lng,old);
});
