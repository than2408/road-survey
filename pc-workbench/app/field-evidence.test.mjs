import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbench } from './server.mjs';
import { createFieldBundleTools } from './field-bundle.mjs';
import { importFieldBundle } from './field-bundle-import.mjs';

function request(server,path,body,binary=false){return new Promise(resolve=>{
  const req=Readable.from(body==null?[]:[binary?Buffer.from(body):Buffer.from(JSON.stringify(body))]);
  req.url=path;req.method=body==null?'GET':'POST';req.headers={host:'127.0.0.1',...(body==null?{}:{'content-type':binary?'application/octet-stream':'application/json'})};
  const res={status:200,setHeader(){},writeHead(n){this.status=n;},end(raw){const bytes=Buffer.from(raw || '');let parsed;try{parsed=JSON.parse(bytes);}catch{}resolve({status:this.status,body:parsed,raw:bytes});}};
  server.emit('request',req,res);
});}
const geometry={type:'Polygon',coordinates:[[[104,15],[104.001,15],[104.001,15.001],[104,15.001],[104,15]]]};
const geometryHash=createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
const base={geometryVersion:1,geometryHash,surveyedAt:'2026-12-08T01:00:00Z',surveyStatus:'ready',reviewer:'ผู้สำรวจจำลอง',f1:'ถนนหลัก',f6:'พาณิชยกรรม'};
const evidence='ผังเมืองจำลองเพื่อทดสอบ · ฉบับทดสอบ · ไม่ใช่เอกสารทางการ';
const bytes=n=>Buffer.from([255,216,255,n,8,7,6]);
const photo=n=>({geometryVersion:1,geometryHash,filename:'synthetic-'+n+'.jpg',dataUrl:'data:image/jpeg;base64,'+bytes(n).toString('base64')});
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'f6-evidence-')),database=join(root,'test.sqlite');
  const server=await createWorkbench({database,initialCatalog:null});
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const response=await request(server,'/api/units',{source:'synthetic',data:{type:'FeatureCollection',features:['pending','provided','legacy'].map((id,i)=>({id,properties:{STREET_COD:'ST001.'+(i+6),STREET_NAM:'หน่วยทดสอบ '+id,BRANCH_COD:'34010000'},geometry}))}});
  assert.equal(response.status,201);
  return {root,database,server};
}
async function stage(server,results,extra={}){
  const response=await request(server,'/api/field-survey/import',{action:'stage',data:{format:'road-field-results-v1',branch:'34010000',results,...extra}});
  assert.equal(response.status,200,JSON.stringify(response.body));return response.body;
}
const commit=(server,preview,overrides={})=>request(server,'/api/field-survey/import',{action:'commit',stageId:preview.stageId,signature:preview.signature,pcReviewer:'ผู้ตรวจจำลอง',replaceConfirmed:true,
  selections:Object.fromEntries(preview.rows.map(r=>[r.unitId,r.factors.map(f=>f.factor)])),...overrides});

test('pending F6 cannot block the full JSON import, cannot be confirmed, and retains raw values and every image',async t=>{
  const {root,database,server}=await fixture(t);
  const preview=await stage(server,[{...base,unitId:'pending',f6Evidence:'',f6EvidenceStatus:'provided',photos:[photo(1),photo(2)]},
    {...base,unitId:'provided',f6Evidence:evidence,photos:[photo(3)]},{...base,unitId:'legacy',f6Note:evidence,photos:[photo(4)]}]);
  assert.deepEqual(preview.missingF6Evidence.map(r=>r.code),['ST001.6']);
  assert.equal(preview.rows[0].f6EvidenceStatus,'pending');assert.equal(preview.rows[0].factors.find(f=>f.factor===6).confirmationAllowed,false);
  assert.equal(preview.rows[1].factors.find(f=>f.factor===6).confirmationAllowed,true);
  assert.equal(preview.rows[2].f6Evidence,evidence,'legacy f6Note is a real provided reference, not discarded');
  const rejected=await commit(server,preview,{replaceConfirmed:false});assert.equal(rejected.status,400);
  assert.equal((await request(server,'/api/unit?id=pending')).body.fieldPhotos.length,0);
  const saved=await commit(server,preview);assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(saved.body.savedPhotos,4);assert.equal(saved.body.recordedRounds,3);
  assert.deepEqual(saved.body.missingF6Evidence.map(r=>r.code),['ST001.6']);
  const db=new DatabaseSync(database);
  try {
    const pending=db.prepare("SELECT f6,f6_evidence FROM unit_field_surveys WHERE unit_id='pending'").get();assert.equal(pending.f6,base.f6);assert.equal(pending.f6_evidence,'');
    assert.equal(db.prepare("SELECT f6_group FROM unit_factor_confirmations WHERE unit_id='pending'").get(),undefined);
    for(const id of ['provided','legacy'])assert.equal(db.prepare('SELECT f6_group FROM unit_factor_confirmations WHERE unit_id=?').get(id).f6_group,base.f6);
  } finally {db.close();}
  for(const [id,expected] of [['pending',[bytes(1),bytes(2)]],['provided',[bytes(3)]],['legacy',[bytes(4)]]]) {
    const unit=(await request(server,'/api/unit?id='+id)).body;assert.equal(unit.fieldPhotos.length,expected.length);
    const actual=await Promise.all(unit.fieldPhotos.map(ph=>readFile(join(root,'field-photos',ph.rel_path))));
    assert.deepEqual(actual,expected);
  }
  const summary=(await request(server,'/api/unit?id=pending')).body.fieldSurveySummary;
  assert.equal(summary.latest.f6ReviewStatus,'pending');assert.equal(summary.latest.f6,base.f6);assert.equal(summary.latest.f6Evidence,'');
  await assert.rejects(stat(join(root,'backups')),{code:'ENOENT'});
});

test('F6-only data is recorded without a confirmed factor and can receive actual evidence later',async t=>{
  const {server,database}=await fixture(t);
  const preview=await stage(server,[{...base,f1:'',unitId:'pending',f6Evidence:'',photos:[photo(1)]}]);
  const saved=await commit(server,preview);assert.equal(saved.status,200);assert.equal(saved.body.recordedRounds,1);assert.equal(saved.body.importedCount,0);assert.equal(saved.body.savedPhotos,1);
  const report=(await request(server,'/api/export-summary?id=pending&format=compare')).body;
  const row=report.rows[0];assert.ok(row.review_signature);
  const review={unitId:'pending',geometryVersion:1,reviewSignature:row.review_signature,year:'2569',reviewer:'ผู้ตรวจจำลอง',reason:'เติมหลักฐานทดสอบภายหลัง',f6Group:base.f6};
  assert.equal((await request(server,'/api/unit-factor-confirmations',review)).status,400,'manual confirmation still requires a reference');
  const filled=await request(server,'/api/unit-factor-confirmations',{...review,f6Note:evidence});assert.equal(filled.status,200,JSON.stringify(filled.body));
  const summary=(await request(server,'/api/unit?id=pending')).body.fieldSurveySummary;
  assert.equal(summary.latest.f6Evidence,'','preserve the raw incoming record');assert.equal(summary.latest.f6EvidenceStatus,'pending');
  assert.equal(summary.latest.f6ReviewStatus,'provided');assert.equal(summary.latest.f6ReviewedEvidence,evidence);
  const db=new DatabaseSync(database);try{assert.equal(db.prepare("SELECT f6_note FROM unit_factor_confirmations WHERE unit_id='pending'").get().f6_note,evidence);}finally{db.close();}
});

test('multipart ZIP keeps all originals and does not borrow F6 evidence from a previous round',async t=>{
  const {server}=await fixture(t),tools=createFieldBundleTools();
  for(let part=1;part<=2;part++){
    const blob=new Blob([bytes(part)],{type:'image/jpeg'}),hash=await tools.sha(blob),path='photos/synthetic-'+part+'.jpg';
    const payload={format:'road-field-results-v1',schemaVersion:3,photoStorage:'files',branch:'34010000',bundle:{id:'synthetic-evidence-parts',part,total:2},count:1,photoCount:1,
      results:[{...base,unitId:'pending',f6Evidence:part===1?evidence:'',photos:[{geometryVersion:1,geometryHash,path,filename:'synthetic-'+part+'.jpg',bytes:blob.size,mime:'image/jpeg',sha256:hash}]}]};
    const zip=await tools.zip([{path:'survey.json',blob:new Blob([JSON.stringify(payload)])},{path,blob}]);
    const data=await importFieldBundle(zip,async(image,sha,mime)=>{assert.equal((await request(server,'/api/field-survey/photo-asset?'+new URLSearchParams({sha256:sha,mime}),await image.arrayBuffer(),true)).status,200);});
    const staged=await request(server,'/api/field-survey/import',{action:'stage',data});assert.equal(staged.status,200,JSON.stringify(staged.body));
    const saved=await commit(server,staged.body);assert.equal(saved.status,200,JSON.stringify(saved.body));
    assert.equal(saved.body.savedPhotos,1);assert.equal(saved.body.missingF6Evidence.length,part===2?1:0);
  }
  const unit=(await request(server,'/api/unit?id=pending')).body;assert.equal(unit.fieldPhotos.length,2);assert.equal(unit.fieldSurveySummary.roundCount,2);
  assert.equal(unit.fieldSurveySummary.latest.f6Evidence,'');assert.equal(unit.fieldSurveySummary.latest.f6EvidenceStatus,'pending');
});

test('dropdown-only factors 6 and 7 do not block import or certify absent official evidence',async t=>{
  const {server,database}=await fixture(t);
  const preview=await stage(server,[{...base,unitId:'pending',f6Evidence:'',f7:'ยืนยันยอด POI ทางการแล้ว',f7Evidence:'',photos:[photo(1),photo(2)]},
    {...base,unitId:'provided',f6Evidence:evidence,f7:'ยืนยันยอด POI ทางการแล้ว',f7Evidence:'เลขอ้างอิงจำลองเพื่อทดสอบ',photos:[photo(3)]},
    {...base,unitId:'legacy',f6:'',f7:'รอข้อมูลระบบกลางกรมธนารักษ์',photos:[]}]);
  assert.deepEqual(preview.rows[0].factors.filter(f=>[6,7].includes(f.factor)).map(f=>f.confirmationAllowed),[false,false]);
  assert.equal(preview.missingF7Evidence.length,1);assert.equal(preview.rows[2].factors.find(f=>f.factor===7).confirmationAllowed,true);
  const result=await commit(server,preview);assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.savedPhotos,3);assert.equal(result.body.missingF7Evidence[0].code,'ST001.6');
  const db=new DatabaseSync(database);try{
    const raw=db.prepare("SELECT f6,f7,f6_evidence,f7_evidence FROM unit_field_surveys WHERE unit_id='pending'").get();assert.equal(raw.f7,'ยืนยันยอด POI ทางการแล้ว');assert.equal(raw.f6_evidence,'');assert.equal(raw.f7_evidence,'');
    const confirmation=db.prepare("SELECT f6_group,f7_status,f7_note FROM unit_factor_confirmations WHERE unit_id='pending'").get();assert.equal(confirmation,undefined);
    assert.equal(db.prepare("SELECT f7_status FROM unit_factor_confirmations WHERE unit_id='provided'").get().f7_status,'ยืนยันยอด POI ทางการแล้ว');
  }finally{db.close();}
});
