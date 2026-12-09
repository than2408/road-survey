import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbench, clearProjectData } from './server.mjs';
import { hardLinkFailureMessage } from './photo-import-journal.mjs';
import { createVerifiedBackup } from './backup-database.mjs';

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const BAD_PNG = 'data:image/png;base64,!!!!';
const square = (lng, lat) => ({ type: 'Polygon', coordinates: [[[lng, lat], [lng + 0.01, lat], [lng + 0.01, lat + 0.01], [lng, lat + 0.01], [lng, lat]]] });

async function start(t) {
  const dir = mkdtempSync(join(tmpdir(), 'audit-fix-'));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const database = join(dataDir, 'road-data.sqlite');
  const server = await createWorkbench({ database, initialCatalog: null });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const db = new DatabaseSync(database);
  t.after(async () => {
    try { db.close(); } catch {}
    await new Promise(resolve => server.close(resolve));
    try { server.closeDb?.(); } catch {}
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const post = async (path, data) => {
    const res = await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const units = features => post('/api/units', { data: { type: 'FeatureCollection', features } });
  return { dir, dataDir, db, url, post, units };
}

function filesUnder(path) {
  if (!existsSync(path)) return [];
  const out = [];
  const walk = dir => { for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full); else out.push(full);
  } };
  walk(path);
  return out;
}

test('existing databases gain photo fingerprint columns on startup', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-migrate-'));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const database = join(dataDir, 'road-data.sqlite');
  const old = new DatabaseSync(database);
  old.exec('CREATE TABLE unit_field_photos(id INTEGER PRIMARY KEY, unit_id TEXT, rel_path TEXT)');
  old.close();
  const server = await createWorkbench({ database, initialCatalog: null });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    try { server.closeDb?.(); } catch {}
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const check = new DatabaseSync(database, { readOnly: true });
  try {
    const cols = new Set(check.prepare('PRAGMA table_info(unit_field_photos)').all().map(c => c.name));
    assert.ok(cols.has('sha256') && cols.has('bytes'), 'existing photo tables must gain fingerprint columns');
    for (const table of ['sales_field_photos', 'field_discovery_photos']) {
      const other = new Set(check.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
      assert.ok(other.has('sha256') && other.has('bytes'), table + ' must gain fingerprint columns');
    }
  } finally { check.close(); }
});

test('startup sweeps staging files older than the TTL without touching committed photos', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-staging-start-'));
  const dataDir = join(dir, 'data');
  const imports = join(dataDir, 'field-imports');
  const assets = join(dataDir, 'field-import-assets');
  const photos = join(dataDir, 'field-photos');
  mkdirSync(imports, { recursive: true });
  mkdirSync(assets, { recursive: true });
  mkdirSync(photos, { recursive: true });
  const oldDate = new Date(Date.now() - 31 * 86400000);
  const stage = '33333333-3333-3333-3333-333333333333';
  writeFileSync(join(imports, `${stage}.json`), JSON.stringify({ payload: { results: [] } }));
  utimesSync(join(imports, `${stage}.json`), oldDate, oldDate);
  writeFileSync(join(assets, `${'e'.repeat(64)}.jpg`), 'old-asset');
  utimesSync(join(assets, `${'e'.repeat(64)}.jpg`), oldDate, oldDate);
  writeFileSync(join(photos, 'keep.jpg'), 'committed');
  utimesSync(join(photos, 'keep.jpg'), oldDate, oldDate);
  const database = join(dataDir, 'road-data.sqlite');
  const server = await createWorkbench({ database, initialCatalog: null });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    try { server.closeDb?.(); } catch {}
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  assert.equal(existsSync(join(imports, `${stage}.json`)), false, 'startup must remove expired staged JSON');
  assert.equal(existsSync(join(assets, `${'e'.repeat(64)}.jpg`)), false, 'startup must remove expired unreferenced assets');
  assert.equal(existsSync(join(photos, 'keep.jpg')), true, 'committed photos must never be removed');
});

test('staging cleanup deletes only old uncommitted parked files and keeps protected assets', async t => {
  const app = await start(t);
  const imports = join(app.dataDir, 'field-imports');
  const assets = join(app.dataDir, 'field-import-assets');
  const photos = join(app.dataDir, 'field-photos');
  mkdirSync(imports, { recursive: true });
  mkdirSync(assets, { recursive: true });
  mkdirSync(photos, { recursive: true });
  const oldDate = new Date(Date.now() - 31 * 86400000);
  const write = (path, data, date) => { writeFileSync(path, data); utimesSync(path, date, date); };
  const oldStage = '11111111-1111-1111-1111-111111111111';
  const recentStage = '22222222-2222-2222-2222-222222222222';
  write(join(imports, `${oldStage}.json`), JSON.stringify({ payload: { results: [{ unitId: 'u', photos: [{ assetHash: 'a'.repeat(64) }] }] }, fallbackYear: '2569' }), oldDate);
  write(join(imports, `${oldStage}.meta.json`), '{}', oldDate);
  write(join(assets, `${'a'.repeat(64)}.jpg`), 'old-asset-a', oldDate);
  write(join(imports, `${recentStage}.json`), JSON.stringify({ payload: { results: [{ unitId: 'u2', photos: [{ assetHash: 'b'.repeat(64) }] }] } }), new Date());
  write(join(assets, `${'b'.repeat(64)}.jpg`), 'old-but-protected', oldDate);
  write(join(assets, `${'c'.repeat(64)}.jpg`), 'old-orphan', oldDate);
  write(join(assets, `${'d'.repeat(64)}.jpg`), 'recent-asset', new Date());
  write(join(photos, 'committed.jpg'), 'committed-photo', oldDate);

  const refused = await app.post('/api/staging/cleanup', { olderThanDays: 30 });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /ยืนยัน/);

  const status = await (await fetch(app.url + '/api/staging/status')).json();
  assert.equal(status.ttlDays, 30);
  assert.equal(status.imports.count, 2, 'a staged set counts once, not once per JSON+meta file');

  const cleaned = await app.post('/api/staging/cleanup', { confirmed: true, olderThanDays: 30 });
  assert.equal(cleaned.status, 200);
  assert.equal(cleaned.json.deletedStages, 1);
  assert.equal(cleaned.json.deletedAssets, 2);
  assert.equal(existsSync(join(imports, `${oldStage}.json`)), false);
  assert.equal(existsSync(join(imports, `${oldStage}.meta.json`)), false);
  assert.equal(existsSync(join(assets, `${'a'.repeat(64)}.jpg`)), false);
  assert.equal(existsSync(join(assets, `${'c'.repeat(64)}.jpg`)), false);
  assert.equal(existsSync(join(assets, `${'b'.repeat(64)}.jpg`)), true, 'an asset referenced by a remaining stage must be kept');
  assert.equal(existsSync(join(assets, `${'d'.repeat(64)}.jpg`)), true);
  assert.equal(existsSync(join(photos, 'committed.jpg')), true, 'committed photos are never touched by staging cleanup');
});

test('database backup verifies photo bytes against the DB fingerprint', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-backup-'));
  const dataDir = join(dir, 'data');
  mkdirSync(join(dataDir, 'field-photos'), { recursive: true });
  const database = join(dataDir, 'road-data.sqlite');
  const db = new DatabaseSync(database);
  const content = Buffer.from('exact photo bytes');
  writeFileSync(join(dataDir, 'field-photos', 'u1.jpg'), content);
  writeFileSync(join(dataDir, 'field-photos', 'legacy.jpg'), 'legacy bytes');
  db.exec(`CREATE TABLE units(id TEXT PRIMARY KEY);
    CREATE TABLE unit_field_photos(id INTEGER PRIMARY KEY, rel_path TEXT NOT NULL, sha256 TEXT DEFAULT '', bytes INTEGER);`);
  db.prepare('INSERT INTO units VALUES(?)').run('u1');
  db.prepare('INSERT INTO unit_field_photos(id,rel_path,sha256,bytes) VALUES(?,?,?,?)')
    .run(1, 'u1.jpg', createHash('sha256').update(content).digest('hex'), content.length);
  db.prepare('INSERT INTO unit_field_photos(id,rel_path,sha256,bytes) VALUES(?,?,?,?)')
    .run(2, 'legacy.jpg', '', null);
  db.close();
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const first = await createVerifiedBackup(database, join(dir, 'backups'));
  assert.deepEqual(first.photoVerification, { verified: 1, unverified: 1, missing: 0 });
  const manifest = JSON.parse(readFileSync(join(first.bundleDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.photoVerification, { verified: 1, unverified: 1, missing: 0 });

  writeFileSync(join(dataDir, 'field-photos', 'u1.jpg'), 'tampered bytes');
  await assert.rejects(createVerifiedBackup(database, join(dir, 'backups')), /ลายนิ้วมือ/);
});

test('database backup refuses a GPKG changed after copying assets', async t => {
  const dir=mkdtempSync(join(tmpdir(),'audit-backup-race-'));
  const dataDir=join(dir,'data'),gpkgDir=join(dataDir,'converted-gpkg');
  mkdirSync(gpkgDir,{recursive:true});
  const database=join(dataDir,'road-data.sqlite'),asset=join(gpkgDir,'sample.gpkg');
  writeFileSync(asset,'version A');
  const db=new DatabaseSync(database);db.exec("CREATE TABLE units(id TEXT PRIMARY KEY); INSERT INTO units VALUES('u1');");db.close();
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  await assert.rejects(createVerifiedBackup(database,join(dir,'backups'),{
    beforeFinalValidation:async()=>writeFileSync(asset,'version B')
  }),/ไฟล์ประกอบเปลี่ยนระหว่างสำรอง/);
  assert.equal((await import('node:fs')).readdirSync(join(dir,'backups')).filter(n=>!n.endsWith('.tmp')).length,0);
});

test('database backup rejects conflicting photo rows that share one path', async t => {
  const dir=mkdtempSync(join(tmpdir(),'audit-backup-duplicate-photo-'));
  const dataDir=join(dir,'data'),photoDir=join(dataDir,'field-photos');
  mkdirSync(photoDir,{recursive:true});
  const database=join(dataDir,'road-data.sqlite'),bytes=Buffer.from('one original photo');
  writeFileSync(join(photoDir,'same.jpg'),bytes);
  const db=new DatabaseSync(database);
  db.exec(`CREATE TABLE units(id TEXT PRIMARY KEY);
    CREATE TABLE unit_field_photos(id INTEGER PRIMARY KEY, rel_path TEXT NOT NULL, sha256 TEXT, bytes INTEGER);
    INSERT INTO units VALUES('u1');`);
  const good=createHash('sha256').update(bytes).digest('hex');
  db.prepare('INSERT INTO unit_field_photos VALUES(?,?,?,?)').run(1,'same.jpg','0'.repeat(64),bytes.length);
  db.prepare('INSERT INTO unit_field_photos VALUES(?,?,?,?)').run(2,'same.jpg',good,bytes.length);
  db.close();
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  await assert.rejects(createVerifiedBackup(database,join(dir,'backups')),/แถวภาพหลายรายการอ้างไฟล์เดียวกัน/);
});

test('project reset keeps manual backups while clearing project files', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-reset-'));
  const dataDir = join(dir, 'project', 'app', 'data');
  mkdirSync(join(dataDir, 'backups'), { recursive: true });
  mkdirSync(join(dataDir, 'reference-cache'), { recursive: true });
  mkdirSync(join(dataDir, 'field-photos'), { recursive: true });
  mkdirSync(join(dataDir, '..', 'project-backups'), { recursive: true });
  writeFileSync(join(dataDir, 'backups', 'older.sqlite'), 'older backup');
  writeFileSync(join(dataDir, '..', 'project-backups', 'legacy.sqlite'), 'legacy');
  writeFileSync(join(dataDir, 'reference-cache', 'old.ndjson'), 'old');
  writeFileSync(join(dataDir, 'field-photos', 'survey.jpg'), 'photo');
  const database = join(dataDir, 'road-data.sqlite');
  const db = new DatabaseSync(database);
  t.after(() => { try { db.close(); } catch {} rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  db.exec(`CREATE TABLE units(id TEXT PRIMARY KEY, code TEXT); INSERT INTO units VALUES('old','S001');`);
  const cleared = await clearProjectData(db, { database });
  assert.equal(cleared.ok, true);
  assert.equal(existsSync(join(dataDir, 'backups', 'older.sqlite')), true, 'manual backups must not be deleted by a project reset');
  assert.equal(existsSync(join(dataDir, '..', 'project-backups', 'legacy.sqlite')), true);
  assert.equal(existsSync(join(dataDir, 'reference-cache')), false);
  assert.equal(existsSync(join(dataDir, 'field-photos')), false);
});

test('unsupported hard-link filesystems are rejected with an actionable message', () => {
  for (const code of ['EPERM', 'EACCES', 'EXDEV', 'ENOSYS', 'EMLINK', 'EOPNOTSUPP']) {
    assert.match(hardLinkFailureMessage(code), /hard link/, code + ' must explain the filesystem requirement');
  }
  assert.equal(hardLinkFailureMessage('EEXIST'), '');
  assert.equal(hardLinkFailureMessage('ENOENT'), '');
  assert.equal(hardLinkFailureMessage(''), '');
});

test('unit exclusion rejects ids that are outside the requested branch', async t => {
  const app = await start(t);
  const geometry = square(104.85, 15.2);
  const imported = await app.units([
    { type: 'Feature', id: 'u34', properties: { STREET_COD: 'S1', CHANGWAT_C: '34', BRANCH_CODE: '34000000' }, geometry },
    { type: 'Feature', id: 'u40', properties: { STREET_COD: 'S2', CHANGWAT_C: '40', BRANCH_CODE: '40000000' }, geometry }
  ]);
  assert.equal(imported.status, 201);

  // A stale tab holding a unit id from another branch must not flip it.
  const refused = await app.post('/api/unit-exclusions', { unitIds: ['u40'], excluded: true, province: '34', branch: '34000000' });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /ไม่ได้อยู่ในสาขา/);
  assert.equal(app.db.prepare('SELECT excluded_from_auto FROM units WHERE id=?').get('u40').excluded_from_auto, 0);

  const accepted = await app.post('/api/unit-exclusions', { unitIds: ['u34'], excluded: true, province: '34', branch: '34000000' });
  assert.equal(accepted.status, 200);
  assert.equal(app.db.prepare('SELECT excluded_from_auto FROM units WHERE id=?').get('u34').excluded_from_auto, 1);
});

test('field photo upload writes nothing when any photo in the request is invalid', async t => {
  const app = await start(t);
  await app.units([{ type: 'Feature', id: 'u-photo', properties: { STREET_COD: 'P1', CHANGWAT_C: '34', BRANCH_CODE: '34000000' }, geometry: square(104.85, 15.2) }]);

  const broken = await app.post('/api/field-photos/upload', {
    unitId: 'u-photo', reviewer: 'tester',
    photos: [{ dataUrl: TINY_PNG, filename: 'first.png' }, { dataUrl: BAD_PNG, filename: 'second.png' }]
  });
  assert.equal(broken.status, 400);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM unit_field_photos').get().n, 0, 'no partial row may survive a bad photo batch');
  assert.deepEqual(filesUnder(join(app.dataDir, 'field-photos')), [], 'no partial image file may survive a bad photo batch');

  const ok = await app.post('/api/field-photos/upload', {
    unitId: 'u-photo', reviewer: 'tester', photos: [{ dataUrl: TINY_PNG, filename: 'first.png' }]
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.savedPhotos, 1);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM unit_field_photos').get().n, 1);
  assert.equal(filesUnder(join(app.dataDir, 'field-photos')).length, 1);
  const bytes = Buffer.from(TINY_PNG.split(',')[1], 'base64');
  const stored = app.db.prepare('SELECT sha256, bytes FROM unit_field_photos').get();
  assert.equal(stored.sha256, createHash('sha256').update(bytes).digest('hex'), 'the database must keep the photo fingerprint');
  assert.equal(stored.bytes, bytes.length);
});

test('sales parcel update validates the market price before writing photos or rows', async t => {
  const app = await start(t);
  const geometry = JSON.stringify(square(104.85, 15.22));
  app.db.prepare(`INSERT INTO sales_parcels(id,branch_code,province_code,utmmap1,utmmap2,utmmap3,utmmap4,utmscale,land_no,geometry,min_lat,min_lng,max_lat,max_lng,imported_at)
    VALUES('sp-x','34010000','34','5739','1','1234','00','4000','55',?,15.22,104.85,15.231,104.861,?)`).run(geometry, new Date().toISOString());

  const refused = await app.post('/api/sales/parcel-update', {
    parcelId: 'sp-x', reviewer: 'tester', marketPricePWah: -5,
    photos: [{ dataUrl: TINY_PNG, filename: 'sale.png' }]
  });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /ต้องไม่ติดลบ/);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM sales_field_photos').get().n, 0, 'invalid price must not save photos');
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM sales_field_surveys').get().n, 0, 'invalid price must not save a survey round');
  assert.deepEqual(filesUnder(join(app.dataDir, 'sales-photos')), []);

  const ok = await app.post('/api/sales/parcel-update', {
    parcelId: 'sp-x', reviewer: 'tester', marketPricePWah: 15000, landCondition: 'ถมแล้ว',
    photos: [{ dataUrl: TINY_PNG, filename: 'sale.png' }]
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.savedPhotos, 1);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM sales_field_photos').get().n, 1);
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM sales_field_surveys').get().n, 1);
  assert.equal(filesUnder(join(app.dataDir, 'sales-photos')).length, 1);
  const saleRow = app.db.prepare('SELECT sha256, bytes FROM sales_field_photos').get();
  const saleBytes = Buffer.from(TINY_PNG.split(',')[1], 'base64');
  assert.equal(saleRow.sha256, createHash('sha256').update(saleBytes).digest('hex'));
  assert.equal(saleRow.bytes, saleBytes.length);
});
