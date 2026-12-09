import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFieldBundleTools } from './field-bundle.mjs';
import { importFieldBundle } from './field-bundle-import.mjs';
import { createWorkbench } from './server.mjs';
import { createPhotoJournal } from './photo-import-journal.mjs';
import { createHash } from 'node:crypto';

const tools=createFieldBundleTools();
const jpeg=new Blob([Uint8Array.from([255,216,255,10,20,30,40])],{type:'image/jpeg'});

test('multipart import replaces the old snapshot once, retains earlier parts, and refuses an unconfirmed replacement',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'multipart-replace-')),server=await createWorkbench({database:join(dir,'test.sqlite'),initialCatalog:null});
 try {
  const geometry={type:'Polygon',coordinates:[[[104,15],[104.001,15],[104.001,15.001],[104,15.001],[104,15]]]};
  await request(server,'/api/units',{source:'synthetic',data:{type:'FeatureCollection',features:[{id:'one',properties:{STREET_COD:'ST001',STREET_NAM:'ทดสอบ',BRANCH_COD:'34070000'},geometry}]}});
  const gh=createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
  const base={unitId:'one',geometryVersion:1,geometryHash:gh,surveyStatus:'ready',surveyedAt:'2026-12-07T00:00:00Z',f1:'ถนนหลัก'};
  async function receive(data,confirmed=true){const stage=await request(server,'/api/field-survey/import',{action:'stage',data});assert.equal(stage.status,200,JSON.stringify(stage.body));return request(server,'/api/field-survey/import',{action:'commit',replaceConfirmed:confirmed,stageId:stage.body.stageId,signature:stage.body.signature,pcReviewer:'เจ้าหน้าที่',selections:{one:[1]}});}
  const original={format:'road-field-results-v1',results:[{...base,photos:[{geometryVersion:1,dataUrl:'data:image/jpeg;base64,'+Buffer.from('old synthetic').toString('base64')}]}]};
  assert.equal((await receive(original)).status,200);
  const makePart=async part=>{
   const bytes=Uint8Array.from([255,216,255,part,2,3,4,5]),blob=new Blob([bytes],{type:'image/jpeg'}),sha=await tools.sha(blob),filename='ST001_'+part+'.jpg';
   assert.equal((await request(server,'/api/field-survey/photo-asset?'+new URLSearchParams({sha256:sha,mime:'image/jpeg'}),await blob.arrayBuffer(),true)).status,200);
   return {format:'road-field-results-v1',schemaVersion:3,photoStorage:'files',count:1,photoCount:1,bundle:{id:'synthetic-parts-1234',part,total:2},results:[{...base,photos:[{assetHash:sha,sha256:sha,bytes:blob.size,mime:'image/jpeg',path:'photos/'+filename,filename,geometryVersion:1}]}]};
  };
  const first=await makePart(1),second=await makePart(2);
  assert.equal((await receive(first,false)).status,400);assert.equal((await request(server,'/api/unit?id=one')).body.fieldPhotos.length,1);
  const one=await receive(first);assert.equal(one.body.removedPhotos,1);assert.equal(one.body.savedPhotos,1);
  const two=await receive(second);assert.equal(two.body.removedPhotos,0);assert.equal(two.body.savedPhotos,1);assert.equal(two.body.bundleProgress.received,2);
  assert.equal((await request(server,'/api/unit?id=one')).body.fieldPhotos.length,2);
  assert.equal((await receive(first)).body.savedPhotos,0);assert.equal((await request(server,'/api/unit?id=one')).body.fieldPhotos.length,2);
 } finally { await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}); }
});
async function fixture(overrides={}){
  const hash=await tools.sha(jpeg),path='photos/ST001_ถนนชื่อเต็ม/ST001_ถนนชื่อเต็ม_001.jpg';
  const photo={path,filename:'ST001_ถนนชื่อเต็ม_001.jpg',bytes:jpeg.size,mime:'image/jpeg',sha256:hash,geometryVersion:1,thumbnailPath:'previews/'+hash+'.jpg',thumbnailSha256:hash,...overrides};
  const payload={format:'road-field-results-v1',schemaVersion:3,photoStorage:'files',bundle:{id:'test-bundle-1234',part:1,total:2},count:1,photoCount:1,branch:'34070000',results:[{unitId:'one',code:'ST001',name:'ถนนชื่อเต็ม',geometryVersion:1,surveyStatus:'draft',surveyedAt:'2026-12-05T01:00:00Z',photos:[photo]}]};
  const entries=[{path:'survey.json',blob:new Blob([JSON.stringify(payload)])},{path,blob:jpeg},{path:photo.thumbnailPath,blob:jpeg}];
  return {payload,entries,zip:await tools.zip(entries)};
}
test('stored ZIP preserves Unicode names and refuses corruption, traversal, duplicates and missing files',async()=>{
  const f=await fixture();let uploads=0;
  const payload=await importFieldBundle(f.zip,async()=>uploads++);
  assert.equal(uploads,2);assert.equal(payload.results[0].photos[0].assetHash,await tools.sha(jpeg));
  assert.equal(payload.results[0].photos[0].dataUrl,undefined);
  await assert.rejects(tools.zip([{path:'../bad',blob:jpeg}]),/พาธ|ชื่อ/);
  await assert.rejects(tools.zip([{path:'x',blob:jpeg},{path:'X',blob:jpeg}]),/ซ้ำ/);
  const bad=new Uint8Array(await f.zip.arrayBuffer());bad[bad.indexOf(255)]=0;
  await assert.rejects(importFieldBundle(new Blob([bad]),async()=>{throw Error('must not upload');}),/เสีย|hash/);
  const missing=await tools.zip(f.entries.filter(e=>!e.path.startsWith('photos/')));
  await assert.rejects(importFieldBundle(missing,async()=>{}),/ขาด/);
  const mismatch=await fixture({sha256:'0'.repeat(64)});
  await assert.rejects(importFieldBundle(mismatch.zip,async()=>{}),/hash/);
});

function request(server,path,body,binary=false){return new Promise(resolve=>{
  const req=Readable.from(body==null?[]:[binary?Buffer.from(body):Buffer.from(JSON.stringify(body))]);
  req.url=path;req.method=body==null?'GET':'POST';req.headers={host:'127.0.0.1',...(body==null?{}:{'content-type':binary?'application/octet-stream':'application/json'})};
  const res={status:200,setHeader(){},writeHead(n){this.status=n;},end(data){const raw=Buffer.isBuffer(data)?data:Buffer.from(data || '');let parsed;try{parsed=JSON.parse(raw.toString());}catch{}resolve({status:this.status,body:parsed,raw});}};
  server.emit('request',req,res);
});}
test('ZIP -> binary upload -> staged preview -> restart -> commit -> original/thumbnail and duplicate import',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'bundle-e2e-'));let server;
  try{
    const database=join(dir,'db.sqlite');server=await createWorkbench({database,initialCatalog:null});
    const geometry={type:'Polygon',coordinates:[[[104,15],[104.01,15],[104.01,15.01],[104,15.01],[104,15]]]};
    assert.equal((await request(server,'/api/units',{data:{type:'FeatureCollection',features:[{id:'one',properties:{STREET_COD:'ST001',STREET_NAM:'ถนนชื่อเต็ม',CHANGWAT_C:'34',BRANCH_COD:'34070000'},geometry}]}})).status,201);
    const f=await fixture();const data=await importFieldBundle(f.zip,async(blob,hash,mime)=>{
      const r=await request(server,'/api/field-survey/photo-asset?'+new URLSearchParams({sha256:hash,mime}),await blob.arrayBuffer(),true);assert.equal(r.status,200,JSON.stringify(r.body));
    });
    const preview=await request(server,'/api/field-survey/import',{action:'stage',data});assert.equal(preview.status,200,JSON.stringify(preview.body));assert.equal(preview.body.newPhotoCount,1);
    await new Promise(r=>server.close(r));
    // Reproduce a completed disk copy with no SQLite row (terminated commit).
    const tag=createHash('sha256').update('one').digest('hex').slice(0,12);
    const sessionTag=createHash('sha256').update('bundle:'+data.bundle.id).digest('hex').slice(0,12);
    const relative='34070000/ST001_ถนนชื่อเต็ม__'+tag+'/'+sessionTag+'/ST001_ถนนชื่อเต็ม_001.jpg';
    const interrupted=await createPhotoJournal(join(dir,'field-photo-journals'),join(dir,'field-photos'));
    await interrupted.write(relative,Buffer.from(await jpeg.arrayBuffer()));
    await interrupted.write(relative+'.thumb.jpg',Buffer.from(await jpeg.arrayBuffer()));
    server=await createWorkbench({database,initialCatalog:null});
    assert.equal((await request(server,'/api/field-survey/recovery')).body.pending,2);
    const saved=await request(server,'/api/field-survey/import',{action:'commit', replaceConfirmed:true,stageId:preview.body.stageId,signature:preview.body.signature,pcReviewer:'ผู้ตรวจ',selections:{}});
    assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(saved.body.savedPhotos,1);assert.equal(saved.body.bundleProgress.received,1);assert.equal(saved.body.bundleProgress.total,2);
    assert.equal((await request(server,'/api/field-survey/recovery')).body.pending,0);
    const unit=await request(server,'/api/unit?id=one'),ph=unit.body.fieldPhotos[0];assert.ok(ph.filename.includes('ถนนชื่อเต็ม'));
    const full=await request(server,'/api/field-photos/file?photoId='+ph.id),thumb=await request(server,'/api/field-photos/file?photoId='+ph.id+'&thumbnail=1');
    assert.deepEqual(full.raw,Buffer.from(await jpeg.arrayBuffer()));assert.deepEqual(thumb.raw,full.raw);
    assert.deepEqual(await readFile(join(dir,'field-photos',ph.rel_path)),full.raw);
    const again=await request(server,'/api/field-survey/import',{action:'stage',data});assert.equal(again.body.newPhotoCount,0);assert.equal(again.body.duplicatePhotoCount,1);
    const commit=await request(server,'/api/field-survey/import',{action:'commit', replaceConfirmed:true,stageId:again.body.stageId,signature:again.body.signature,pcReviewer:'ผู้ตรวจ',selections:{}});assert.equal(commit.body.savedPhotos,0);
    const badUpload=await request(server,'/api/field-survey/photo-asset?sha256='+'0'.repeat(64)+'&mime=image/jpeg',await jpeg.arrayBuffer(),true);assert.equal(badUpload.status,400);
    const stale=structuredClone(data);stale.bundle={id:'stale-bundle-1234',part:1,total:1};stale.results[0].geometryVersion=999;
    const stagedStale=await request(server,'/api/field-survey/import',{action:'stage',data:stale});assert.equal(stagedStale.status,200);
    const rejected=await request(server,'/api/field-survey/import',{action:'commit', replaceConfirmed:true,stageId:stagedStale.body.stageId,signature:stagedStale.body.signature,pcReviewer:'ผู้ตรวจ',selections:{}});
    assert.equal(rejected.status,200,JSON.stringify(rejected.body));
    assert.equal(rejected.body.bundleProgress.processed,1);assert.equal(rejected.body.bundleProgress.received,0);
    assert.equal(rejected.body.bundleProgress.expectedPhotos,1);assert.equal(rejected.body.bundleProgress.acceptedPhotos,0);assert.equal(rejected.body.bundleProgress.skippedPhotos,1);
  }finally{if(server)await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
});

test('ZIP import auto-shortens disk path for long Thai unit names in deep workspace directories',async()=>{
  const root=await mkdtemp(join(tmpdir(),'bundle-long-'));
  const deepDir=join(root,'Local Workspace','ระบบสำรวจ','road-data-workbench','app','data');
  const {mkdir}=await import('node:fs/promises');
  await mkdir(deepDir,{recursive:true});
  let server;
  try{
    const database=join(deepDir,'db.sqlite');
    server=await createWorkbench({database,initialCatalog:null});
    const longName='ถนนสายซอยทางสาธารณประโยชน์บ้านเขื่องในไปบ้านนาคำใหญ่ช่วงที่1ถึงช่วงที่2';
    const geometry={type:'Polygon',coordinates:[[[104,15],[104.01,15],[104.01,15.01],[104,15.01],[104,15]]]};
    assert.equal((await request(server,'/api/units',{data:{type:'FeatureCollection',features:[{id:'long1',properties:{STREET_COD:'S107',STREET_NAM:longName,CHANGWAT_C:'34',BRANCH_COD:'34030000'},geometry}]}})).status,201);
    const hash=await tools.sha(jpeg);
    const filename=`S107_${longName}_001_${hash.slice(0,12)}.jpg`;
    const photoPath=`photos/S107_${longName.slice(0,30)}__1234567890ab/${filename}`;
    const payload={format:'road-field-results-v1',schemaVersion:3,photoStorage:'files',bundle:{id:'long-bundle-1234',part:1,total:1},count:1,photoCount:1,branch:'34030000',results:[{unitId:'long1',code:'S107',name:longName,geometryVersion:1,surveyStatus:'ready',surveyedAt:'2026-12-08T02:00:00Z',photos:[{path:photoPath,filename,bytes:jpeg.size,mime:'image/jpeg',sha256:hash,geometryVersion:1,thumbnailPath:'previews/'+hash+'.jpg',thumbnailSha256:hash}]}]};
    const zip=await tools.zip([{path:'survey.json',blob:new Blob([JSON.stringify(payload)])},{path:photoPath,blob:jpeg},{path:'previews/'+hash+'.jpg',blob:jpeg}]);
    const data=await importFieldBundle(zip,async(blob,h,mime)=>{
      const r=await request(server,'/api/field-survey/photo-asset?'+new URLSearchParams({sha256:h,mime}),await blob.arrayBuffer(),true);
      assert.equal(r.status,200,JSON.stringify(r.body));
    });
    const staged=await request(server,'/api/field-survey/import',{action:'stage',data});
    assert.equal(staged.status,200,JSON.stringify(staged.body));
    const saved=await request(server,'/api/field-survey/import',{action:'commit',replaceConfirmed:true,stageId:staged.body.stageId,signature:staged.body.signature,pcReviewer:'ผู้ตรวจ',selections:{}});
    assert.equal(saved.status,200,JSON.stringify(saved.body));
    assert.equal(saved.body.savedPhotos,1);
    const unit=await request(server,'/api/unit?id=long1'),ph=unit.body.fieldPhotos[0];
    assert.ok(join(deepDir,'field-photos',ph.rel_path).length<=235);
    const full=await request(server,'/api/field-photos/file?photoId='+ph.id);
    const thumb=await request(server,'/api/field-photos/file?photoId='+ph.id+'&thumbnail=1');
    assert.equal(full.status,200);assert.equal(thumb.status,200);
    assert.deepEqual(full.raw,Buffer.from(await jpeg.arrayBuffer()));
  }finally{if(server)await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:80});}
});
