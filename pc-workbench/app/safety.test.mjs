import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { csvCell } from './csv-safe.mjs';
import { createVerifiedBackup } from './backup-database.mjs';
import { compareSourceCatalog, createWorkbench, readCatalogFeatures } from './server.mjs';

test('CSV cells cannot start a spreadsheet formula after whitespace', () => {
  for (const value of ['=1+1', '+cmd', '-cmd', '@sum(1)', '  =1+1']) {
    assert.equal(csvCell(value), `"'${value}"`);
  }
  assert.equal(csvCell('ordinary "text"'), '"ordinary ""text"""');
});

test('source check finds missing, extra, and materially shifted unit geometry', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE units(id TEXT,code TEXT,name TEXT,geometry TEXT,province_code TEXT)");
    const shape = x => ({ type: 'Polygon', coordinates: [[[x, 15], [x + 0.001, 15], [x + 0.001, 15.001], [x, 15.001], [x, 15]]] });
    db.prepare('INSERT INTO units VALUES(?,?,?,?,?)').run('shifted', 'S1', 'ถนนเลื่อน', JSON.stringify(shape(104.01)), '34');
    db.prepare('INSERT INTO units VALUES(?,?,?,?,?)').run('extra', 'S2', 'หน่วยเพิ่ม', JSON.stringify(shape(104.02)), '34');
    const features = [
      { id: 'shifted', properties: { STREET_COD: 'S1', STREET_NAM: 'ถนนเลื่อน', CHANGWAT_C: '34' }, geometry: shape(104) },
      { id: 'missing', properties: { STREET_COD: 'S3', STREET_NAM: 'หน่วยขาด', CHANGWAT_C: '34' }, geometry: shape(104.03) }
    ];
    const result = compareSourceCatalog(db, features);
    assert.equal(result.needsReview, true);
    assert.deepEqual(result.missing.map(x => x.id), ['missing']);
    assert.deepEqual(result.extra.map(x => x.id), ['extra']);
    assert.deepEqual(result.shifted.map(x => x.id), ['shifted']);
  } finally { db.close(); }
});

test('source catalog uses STREET_RN when OGR_FID repeats', () => {
  const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
  const source = { type: 'FeatureCollection', features: [
    { properties: { OGR_FID: 1, STREET_RN: '34000001', STREET_COD: 'S1', STREET_NAM: 'ถนนหนึ่ง' }, geometry },
    { properties: { OGR_FID: 1, STREET_RN: '34000002', STREET_COD: 'S2', STREET_NAM: 'ถนนสอง' }, geometry }
  ] };
  assert.deepEqual(readCatalogFeatures(source).map(f => f.id), ['34000001', '34000002']);
});

test('SQLite backup can be reopened with current rows and valid foreign keys', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'road-backup-test-'));
  try {
    const path = join(dir, 'source.sqlite');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE units(id TEXT PRIMARY KEY); INSERT INTO units VALUES (\'a\');');
    await mkdir(join(dir, 'converted-gpkg'));
    await writeFile(join(dir, 'converted-gpkg', 'sample.gpkg'), 'geopackage fixture');
    const result = await createVerifiedBackup(path, join(dir, 'backups'));
    assert.equal(result.integrity, 'ok');
    assert.equal(result.units, 1);
    assert.equal(result.gpkgFiles, 1);
    assert.equal(await readFile(join(result.bundleDir, 'converted-gpkg', 'sample.gpkg'), 'utf8'), 'geopackage fixture');
    const restored = new DatabaseSync(result.path, { readOnly: true });
    try { assert.equal(restored.prepare('SELECT id FROM units').get().id, 'a'); }
    finally { restored.close(); }
    db.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reference imports deduplicate and CSV road registers reject unmatched units', async t => {
  const server = await createWorkbench({ initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(root + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const geom = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
  const imported = await post('/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [
    { id: 'unit-1', properties: { STREET_COD: 'S001', STREET_NAM: 'ถนนทดสอบ', CHANGWAT_C: '34', BRANCH_COD: '34000000' }, geometry: geom }
  ] } });
  assert.equal(imported.status, 201);
  const layer = { title: 'ชั้นทดสอบ', provider: 'กรมทดสอบ', category: 'other', provinceCode: '34',
    sourceUrl: 'https://example.test/layer', data: { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [104, 15] } }
    ] } };
  assert.equal((await post('/api/reference-datasets', layer)).status, 201);
  const repeated = await post('/api/reference-datasets', { ...layer, title: 'ชื่อใหม่แต่เนื้อหาเดิม' });
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).unchanged, true);
  const datasets = await (await fetch(root + '/api/reference-datasets')).json();
  assert.equal(datasets.datasets.length, 1);
  const missingSource = await post('/api/reference-datasets', { ...layer, sourceUrl: '' });
  assert.equal(missingSource.status, 400);

  const badCsv = await post('/api/register/import-file', { id: 'unit-1', kind: 'csv', fileName: 'roads.csv',
    text: 'unitId,ชื่อถนน,ชนิดผิวทาง\nmissing,ถนนผิดหน่วย,คอนกรีต' });
  assert.equal(badCsv.status, 400);
  assert.match((await badCsv.json()).error, /จับคู่หน่วยไม่ได้/);
  const current = await (await fetch(root + '/api/unit?id=unit-1')).json();
  assert.equal(current.register.length, 0);
});
