import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createWorkbench } from './server.mjs';

function request(server, path, body) {
  return new Promise((resolve, reject) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = body === undefined ? 'GET' : 'POST';
    req.url = path;
    req.headers = { host: '127.0.0.1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) };
    const res = {
      status: 200,
      setHeader() {},
      writeHead(status) { this.status = status; },
      end(data = '') {
        try { resolve({ status: this.status, body: data ? JSON.parse(String(data)) : null }); }
        catch (error) { reject(error); }
      }
    };
    server.emit('request', req, res);
  });
}

test('field import rejects stale geometry and does not save photos for skipped conflicts or duplicate imports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'road-field-import-test-'));
  const server = await createWorkbench({ initialCatalog: null, database: join(dir, 'test.sqlite') });
  try {
    const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
    const units = await request(server, '/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [
      { id: 'one', properties: { STREET_COD: 'S1', STREET_NAM: 'ทดสอบ', CHANGWAT_C: '34', BRANCH_COD: '34000000' }, geometry }
    ] } });
    assert.equal(units.status, 201);
    assert.equal((await request(server, '/api/field-survey/export?format=preview')).status, 400);
    const preflight = await request(server, '/api/field-survey/export?format=preview&branch=34000000');
    assert.equal(preflight.body.units, 1);
    const outbound = await request(server, '/api/field-survey/export?format=json&branch=34000000');
    assert.equal(outbound.body.schemaVersion, 2);
    assert.equal(outbound.body.units[0].oldF2, undefined);
    const photo = { geometryVersion: 1, locationSource: 'manual_pin', pinLat: 15.0005, pinLng: 104.0005,
      dataUrl: 'data:image/jpeg;base64,' + Buffer.from('test photo').toString('base64') };
    const geometryHash = createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
    const row = { unitId: 'one', geometryVersion: 1, geometryHash, reviewer: 'tester', f1: 'ถนนหลัก', surveyStatus: 'ready', surveyedAt: '2025-12-20T10:00:00.000Z', photos: [photo] };
    const payload = results => ({ format: 'road-field-results-v1', results });
    const stale = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([{ ...row, geometryVersion: 2 }]) });
    assert.equal(stale.body.matchedCount, 0);
    assert.equal(stale.body.staleUnits.length, 1);
    const changedShape = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([{ ...row, geometryHash: '0'.repeat(64) }]) });
    assert.equal(changedShape.body.staleUnits.length, 1);
    const draft = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([{ ...row, surveyStatus: 'draft' }]) });
    assert.equal(draft.body.draftUnits.length, 1);
    assert.equal(draft.body.matchedCount, 1);
    const photoOnlyDraft = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([{ ...row, f1: '', surveyStatus: 'draft' }]) });
    assert.equal(photoOnlyDraft.body.matchedCount, 1);
    assert.equal(photoOnlyDraft.body.photoCount, 1);
    const stalePhoto = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([{ ...row, photos: [{ ...photo, geometryVersion: 2 }] }]) });
    assert.equal(stalePhoto.body.stalePhotoCount, 1);
    assert.equal(stalePhoto.body.photoCount, 0);
    const preview = await request(server, '/api/field-survey/import', { action: 'stage', data: payload([row]) });
    assert.doesNotMatch(preview.body.rows[0].reason, /GPS 0\.00000/);
    const stagedList = await request(server, '/api/field-survey/staged');
    assert.ok(stagedList.body.staged.some(item => item.id === preview.body.stageId));
    const stagedFile = await request(server, `/api/field-survey/staged-file?id=${preview.body.stageId}`);
    assert.equal(stagedFile.body.payload.results[0].unitId, 'one');
    const stagedAgain = await request(server, '/api/field-survey/import', { action: 'stage', data: payload([row]) });
    assert.equal(stagedAgain.body.stageId, preview.body.stageId);
    const first = await request(server, '/api/field-survey/import', { action:'commit', replaceConfirmed:true, stageId: preview.body.stageId, signature: preview.body.signature, pcReviewer: 'PC reviewer', selections: { one: [1] } });
    assert.equal(first.status, 200);
    assert.equal(first.body.savedPhotos, 1);
    const detail = await request(server, '/api/unit?id=one');
    assert.equal(detail.body.fieldPhotos[0].gps_lat, null);
    assert.equal(detail.body.fieldPhotos[0].location_source, 'manual_pin');
    assert.equal(detail.body.fieldPhotos[0].pin_lat, 15.0005);
    const repeatPreview = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([row]) });
    const conflict = await request(server, '/api/field-survey/import', { action:'commit', replaceConfirmed:true, stageId: preview.body.stageId, signature: repeatPreview.body.signature, pcReviewer: 'PC reviewer', selections: {} });
    assert.equal(conflict.body.skippedConflicts, 0);
    assert.equal(conflict.body.savedPhotos, 0);
    const changedRow = { ...row, f1: 'ถนนรอง', f2: 'ที่อยู่อาศัย' };
    const changedPreview = await request(server, '/api/field-survey/import', { action: 'stage', data: payload([changedRow]) });
    assert.equal(changedPreview.body.conflictCount, 1);
    assert.equal(changedPreview.body.rows[0].year, '2568');
    assert.deepEqual(changedPreview.body.rows[0].factors.map(f => f.status), ['conflict', 'new']);
    const staleCommit = await request(server, '/api/field-survey/import', { action:'commit', replaceConfirmed:true, stageId: changedPreview.body.stageId, signature: preview.body.signature, pcReviewer: 'PC reviewer', selections: { one: [2] } });
    assert.equal(staleCommit.status, 400);
    const selected = await request(server, '/api/field-survey/import', { action:'commit', replaceConfirmed:true, stageId: changedPreview.body.stageId, signature: changedPreview.body.signature, pcReviewer: 'PC reviewer', selections: { one: [2] } });
    assert.equal(selected.status, 200);
    const afterSelected = await request(server, '/api/unit?id=one');
    assert.equal(afterSelected.body.accessAssessment.selected_type, 'ถนนหลัก');
    assert.equal(afterSelected.body.landUseAssessment.selected_use, 'ที่อยู่อาศัย');
    const replacePreview = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([changedRow]) });
    const replaced = await request(server, '/api/field-survey/import', { action:'commit', replaceConfirmed:true, stageId: changedPreview.body.stageId, signature: replacePreview.body.signature, pcReviewer: 'PC reviewer', selections: { one: [1] } });
    assert.equal(replaced.status, 200);
    const afterReplace = await request(server, '/api/unit?id=one');
    assert.equal(afterReplace.body.accessAssessment.selected_type, 'ถนนรอง');
    assert.equal(afterReplace.body.accessAssessment.selected_type, changedRow.f1);
    const newYear = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([{ ...row, surveyedAt: '2025-12-31T18:00:00.000Z' }]) });
    assert.equal(newYear.body.rows[0].year, '2569');
    const duplicateUnits = await request(server, '/api/field-survey/import', { action: 'preview', data: payload([row, row]) });
    assert.equal(duplicateUnits.status, 400);
    const officialPoi = { ...row, f1: '', f7: 'ยืนยันยอด POI ทางการแล้ว' };
    const officialStage = await request(server, '/api/field-survey/import', { action: 'stage', data: payload([officialPoi]) });
    const withoutEvidence = await request(server, '/api/field-survey/import', { action:'commit', replaceConfirmed:true, stageId: officialStage.body.stageId,
      signature: officialStage.body.signature, pcReviewer: 'PC reviewer', selections: { one: [7] } });
    assert.equal(withoutEvidence.status, 200);
    assert.equal(withoutEvidence.body.missingF7Evidence.length, 1);
    assert.equal((await request(server, '/api/unit?id=one')).body.fieldSurveySummary.latest.f7ReviewStatus, 'pending');
    const photosOnlyRow = { unitId: 'one', geometryVersion: 1, geometryHash, surveyStatus: 'ready', surveyedAt: row.surveyedAt, photos: [photo] };
    const photoPreview = await request(server, '/api/field-survey/import', { action: 'stage', data: payload([photosOnlyRow]) });
    const photosOnly = await request(server, '/api/field-survey/import', { action:'commit', replaceConfirmed:true, stageId: photoPreview.body.stageId, signature: photoPreview.body.signature, pcReviewer: 'PC reviewer', selections: {} });
    assert.equal(photosOnly.body.savedPhotos, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('staged survey remains available after restarting the PC workbench', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'road-field-stage-test-'));
  const database = join(dir, 'test.sqlite');
  let server = await createWorkbench({ initialCatalog: null, database });
  try {
    const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
    await request(server, '/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [
      { id: 'one', properties: { STREET_COD: 'S1', BRANCH_COD: '34000000' }, geometry }
    ] } });
    const result = { unitId: 'one', geometryVersion: 1, geometryHash: createHash('sha256').update(JSON.stringify(geometry)).digest('hex'), surveyedAt: '2025-12-20T10:00:00.000Z', f1: 'ถนนหลัก' };
    const staged = await request(server, '/api/field-survey/import', { action: 'stage', data: { format: 'road-field-results-v1', results: [result] } });
    assert.equal(staged.status, 200);
    await new Promise(resolve => server.close(resolve));
    server = await createWorkbench({ initialCatalog: null, database });
    const list = await request(server, '/api/field-survey/staged');
    assert.ok(list.body.staged.some(entry => entry.id === staged.body.stageId));
    const record = await request(server, `/api/field-survey/staged-file?id=${staged.body.stageId}`);
    assert.equal(record.body.payload.results[0].f1, 'ถนนหลัก');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('unit import rejects a result file whose branch differs from the matched unit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'road-field-branch-test-'));
  const server = await createWorkbench({ initialCatalog: null, database: join(dir, 'test.sqlite') });
  try {
    const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
    const added = await request(server, '/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [
      { id: 'branch-unit', properties: { STREET_COD: 'S1', BRANCH_COD: '34010000' }, geometry }
    ] } });
    assert.equal(added.status, 201);
    const preview = await request(server, '/api/field-survey/import', { action: 'preview', data: {
      format: 'road-field-results-v1', branch: '34020000', deviceId: 'dev-branch01', results: [{
        unitId: 'branch-unit', deviceId: 'dev-branch01', geometryVersion: 1,
        geometryHash: createHash('sha256').update(JSON.stringify(geometry)).digest('hex'),
        surveyedAt: '2026-12-08T03:00:00Z', note: 'ผิดสาขา'
      }]
    } });
    assert.equal(preview.status, 400);
    assert.match(preview.body.error, /สาขา/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('an unseen older export cannot replace a newer export from the same device', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'road-field-order-test-'));
  const server = await createWorkbench({ initialCatalog: null, database: join(dir, 'test.sqlite') });
  try {
    const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
    assert.equal((await request(server, '/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [
      { id: 'order-unit', properties: { STREET_COD: 'S1', BRANCH_COD: '34010000' }, geometry }
    ] } })).status, 201);
    const row = note => ({ unitId: 'order-unit', deviceId: 'dev-order01', geometryVersion: 1,
      geometryHash: createHash('sha256').update(JSON.stringify(geometry)).digest('hex'),
      surveyedAt: '2026-12-08T03:00:00Z', note });
    const payload = (note, exportedAt) => ({ format: 'road-field-results-v1', branch: '34010000',
      deviceId: 'dev-order01', exportedAt, results: [row(note)] });
    const newest = await request(server, '/api/field-survey/import', { action: 'stage', data: payload('ฉบับใหม่', '2026-12-09T10:00:00Z') });
    assert.equal(newest.status, 200);
    assert.equal((await request(server, '/api/field-survey/import', { action: 'commit', replaceConfirmed: true,
      stageId: newest.body.stageId, signature: newest.body.signature, pcReviewer: 'ผู้ตรวจ', selections: {} })).status, 200);
    const older = await request(server, '/api/field-survey/import', { action: 'preview', data: payload('ฉบับเก่า', '2026-12-08T10:00:00Z') });
    assert.equal(older.status, 400);
    assert.match(older.body.error, /เก่า/);
    assert.equal((await request(server, '/api/unit?id=order-unit')).body.fieldSurveySummary.latest.notes[0].note, 'ฉบับใหม่');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('an older export revision is rejected even when its timestamp is newer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'road-field-revision-test-'));
  const server = await createWorkbench({ initialCatalog: null, database: join(dir, 'test.sqlite') });
  try {
    const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
    assert.equal((await request(server, '/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [
      { id: 'rev-unit', properties: { STREET_COD: 'S1', BRANCH_COD: '34010000' }, geometry }
    ] } })).status, 201);
    const row = note => ({ unitId: 'rev-unit', deviceId: 'dev-rev01', geometryVersion: 1,
      geometryHash: createHash('sha256').update(JSON.stringify(geometry)).digest('hex'),
      surveyedAt: '2026-12-09T03:00:00Z', note });
    const payload = (note, exportedAt, exportId, sourceRevision) => ({ format: 'road-field-results-v1', branch: '34010000',
      deviceId: 'dev-rev01', exportedAt, exportId, sourceRevision, results: [row(note)] });
    const newer = await request(server, '/api/field-survey/import', { action: 'stage', data: payload('ฉบับ revision 2', '2026-12-09T09:00:00Z', 'export-new-0001', 2) });
    assert.equal(newer.status, 200);
    assert.equal((await request(server, '/api/field-survey/import', { action: 'commit', replaceConfirmed: true,
      stageId: newer.body.stageId, signature: newer.body.signature, pcReviewer: 'ผู้ตรวจ', selections: {} })).status, 200);
    const stale = await request(server, '/api/field-survey/import', { action: 'preview', data: payload('ฉบับ revision 1', '2026-12-09T11:00:00Z', 'export-old-0001', 1) });
    assert.equal(stale.status, 400);
    assert.match(stale.body.error, /revision|เก่า/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('same device with a changed reviewer is flagged before commit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'road-field-device-reviewer-'));
  const server = await createWorkbench({ initialCatalog: null, database: join(dir, 'test.sqlite') });
  try {
    const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
    assert.equal((await request(server, '/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [
      { id: 'device-unit', properties: { STREET_COD: 'S1', BRANCH_COD: '34010000' }, geometry }
    ] } })).status, 201);
    const gh = createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
    const payload = (reviewer, note) => ({ format: 'road-field-results-v1', branch: '34010000', deviceId: 'dev-same01', results: [{
      unitId: 'device-unit', deviceId: 'dev-same01', reviewer, geometryVersion: 1, geometryHash: gh,
      surveyedAt: '2026-12-09T03:00:00Z', note
    }] });
    const first = await request(server, '/api/field-survey/import', { action: 'stage', data: payload('นายเอ', 'รอบแรก') });
    assert.equal(first.status, 200);
    assert.equal((await request(server, '/api/field-survey/import', { action: 'commit', replaceConfirmed: true,
      stageId: first.body.stageId, signature: first.body.signature, pcReviewer: 'ผู้ตรวจ', selections: {} })).status, 200);
    const second = await request(server, '/api/field-survey/import', { action: 'stage', data: payload('นางบี', 'รอบสอง') });
    assert.equal(second.status, 200);
    assert.equal(second.body.deviceReviewerChangedUnits, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('JSON snapshots replace the matching unit only, remove old photos and allow a no-op retry', async()=>{
 const dir=await mkdtemp(join(tmpdir(),'road-replace-snapshot-'));
 const server=await createWorkbench({initialCatalog:null,database:join(dir,'test.sqlite')});
 try {
  const geometry={type:'Polygon',coordinates:[[[104,15],[104.001,15],[104.001,15.001],[104,15.001],[104,15]]]};
  await request(server,'/api/units',{source:'synthetic',data:{type:'FeatureCollection',features:['one','other'].map(id=>({id,properties:{STREET_COD:id,STREET_NAM:id},geometry}))}});
  const gh=createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
  const photo=label=>({geometryVersion:1,geometryHash:gh,dataUrl:'data:image/jpeg;base64,'+Buffer.from(label).toString('base64')});
  async function receive(rows){const stage=await request(server,'/api/field-survey/import',{action:'stage',data:{format:'road-field-results-v1',results:rows}});assert.equal(stage.status,200,JSON.stringify(stage.body));const selections=Object.fromEntries(stage.body.rows.map(r=>[r.unitId,r.factors.map(f=>f.factor)]));return request(server,'/api/field-survey/import',{action:'commit',replaceConfirmed:true,stageId:stage.body.stageId,signature:stage.body.signature,pcReviewer:'เจ้าหน้าที่',selections});}
  const base={geometryVersion:1,geometryHash:gh,surveyStatus:'ready',surveyedAt:'2026-12-01T00:00:00Z'};
  assert.equal((await receive([{...base,unitId:'one',f1:'ถนนหลัก',photos:[photo('old-one')]},{...base,unitId:'other',f1:'ถนนรอง',photos:[photo('keep-other')]}])).status,200);
  const before=(await request(server,'/api/unit?id=one')).body;
  const next=[{...base,unitId:'one',f2:'พาณิชยกรรม',photos:[photo('new-one')],note:'ฉบับใหม่'}];
  const replaced=await receive(next);assert.equal(replaced.status,200,JSON.stringify(replaced.body));assert.equal(replaced.body.removedPhotos,1);assert.equal(replaced.body.savedPhotos,1);
  const current=(await request(server,'/api/unit?id=one')).body;
  assert.equal(current.fieldPhotos.length,1);assert.equal(current.fieldSurveySummary.roundCount,1);assert.equal(current.fieldSurveySummary.latest.f1,'');assert.equal(current.fieldSurveySummary.latest.f2,'พาณิชยกรรม');assert.notEqual(current.fieldPhotos[0].rel_path,before.fieldPhotos[0].rel_path);
  const {stat}=await import('node:fs/promises');await assert.rejects(stat(join(dir,'field-photos',before.fieldPhotos[0].rel_path)),{code:'ENOENT'});
  assert.equal((await request(server,'/api/unit?id=other')).body.fieldPhotos.length,1);
  const repeated=await receive(next);assert.equal(repeated.body.savedPhotos,0);assert.equal(repeated.body.recordedRounds,0);
  assert.equal((await request(server,'/api/unit?id=one')).body.fieldPhotos.length,1);
  await assert.rejects(stat(join(dir,'backups')),{code:'ENOENT'});
 } finally { await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}); }
});
