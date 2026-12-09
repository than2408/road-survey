import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGeoPackageBuffer } from './gpkg-writer.mjs';
import { clearProjectData, createWorkbench, replaceProjectWithConvertedBranch } from './server.mjs';

test('GDB conversion and reset replace or clear the project cleanly without creating automatic backups', async () => {
  const root = await mkdtemp(join(tmpdir(), 'road-project-reset-'));
  const dataDir = join(root, 'project', 'app', 'data');
  const gpkgDir = join(dataDir, 'converted-gpkg');
  await mkdir(gpkgDir, { recursive: true });
  const database = join(dataDir, 'road-data.sqlite');
  const db = new DatabaseSync(database);
  try {
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE units(id TEXT PRIMARY KEY,code TEXT,name TEXT,geometry TEXT NOT NULL,source TEXT NOT NULL,
        province_code TEXT,branch_code TEXT,province_code_source TEXT,geometry_version INTEGER,
        alignment_status TEXT,min_lng REAL,min_lat REAL,max_lng REAL,max_lat REAL,excluded_from_auto INTEGER DEFAULT 0);
      CREATE TABLE unit_geometry_versions(unit_id TEXT REFERENCES units(id),version INTEGER,geometry TEXT,source TEXT,created_at TEXT);
      CREATE TABLE source_snapshots(unit_id TEXT REFERENCES units(id),geometry_version INTEGER,snapshot_kind TEXT,
        source_title TEXT,source_url TEXT,captured_at TEXT,payload TEXT);
      CREATE TABLE unit_factor_confirmations(unit_id TEXT REFERENCES units(id),reviewer TEXT);
      INSERT INTO units(id,code,name,geometry,source,province_code,branch_code,excluded_from_auto)
        VALUES('old','S001','อุบล','{}','old','34','34000000',1);
      INSERT INTO unit_factor_confirmations VALUES('old','officer');`);
    await writeFile(join(gpkgDir, 'old.gpkg'), 'old');
    await mkdir(join(dataDir, 'reference-cache'));
    await writeFile(join(dataDir, 'reference-cache', 'old.ndjson'), 'old');
    await mkdir(join(dataDir, 'field-photos'));
    await writeFile(join(dataDir, 'field-photos', 'survey.jpg'), 'field photo');
    await mkdir(join(dataDir, 'backups'));
    await writeFile(join(dataDir, 'backups', 'older.sqlite'), 'older backup');
    await mkdir(join(dataDir, '..', 'project-backups'), { recursive: true });
    await writeFile(join(dataDir, '..', 'project-backups', 'legacy.sqlite'), 'legacy');
    const geometry = { type: 'Polygon', coordinates: [[[99, 18], [99.001, 18], [99.001, 18.001], [99, 18.001], [99, 18]]] };
    const gpkgPath = join(gpkgDir, 'road-parcels-51000000-new.gpkg');
    const gpkgBytes = buildGeoPackageBuffer([{ name: 'road', geometryType: 'POLYGON',
      columns: ['BRANCH_CODE', 'CHANGWAT_CODE', 'STREET_CODE', 'STREET_NAME', 'STREET_RN'].map(name => ({ name, type: 'TEXT' })),
      features: [
        { geometry, properties: { BRANCH_CODE: '51000000', CHANGWAT_CODE: '51', STREET_CODE: 'S001', STREET_NAME: 'ลำพูน', STREET_RN: '1' } },
        { geometry, properties: { BRANCH_CODE: '51000000', CHANGWAT_CODE: '51', STREET_CODE: '', STREET_NAME: '', STREET_RN: '2' } },
        { geometry, properties: { BRANCH_CODE: '51000000', CHANGWAT_CODE: '51', STREET_CODE: '', STREET_NAME: '   ', STREET_RN: '3' } }
      ] }]);
    await writeFile(gpkgPath, gpkgBytes);
    const result = await replaceProjectWithConvertedBranch(db, { database, gpkgPath, branchCode: '51000000' });
    assert.equal(result.ok, true);
    assert.equal(result.added, 1);
    assert.equal(result.skipped, 0);
    assert.equal(result.filteredBlankName, 2);
    assert.equal(result.backup, null);
    assert.deepEqual(db.prepare('SELECT province_code,branch_code,excluded_from_auto FROM units').all().map(x => ({ ...x })),
      [{ province_code: '51', branch_code: '51000000', excluded_from_auto: 0 }]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM unit_factor_confirmations').get().n, 0);
    assert.deepEqual((await readdir(gpkgDir)).sort(), ['road-parcels-51000000-new.gpkg']);
    assert.equal((await readFile(join(dataDir, '.gdb-only'), 'utf8')).trim(), '');
    assert.equal((await readdir(dataDir)).includes('reference-cache'), false);
    assert.equal((await readdir(dataDir)).includes('field-photos'), false);
    assert.equal((await readdir(dataDir)).includes('backups'), true, 'manual backups must survive a project reset');
    assert.equal((await readFile(join(dataDir, 'backups', 'older.sqlite'), 'utf8')), 'older backup');
    assert.equal((await readdir(join(dataDir, '..'))).includes('project-backups'), true, 'legacy manual backups must survive too');

    const secondGpkg = join(gpkgDir, 'road-parcels-51000000-again.gpkg');
    await writeFile(secondGpkg, gpkgBytes);
    const again = await replaceProjectWithConvertedBranch(db, { database, gpkgPath: secondGpkg, branchCode: '51000000' });
    assert.equal(again.added, 1);
    assert.equal(again.skipped, 0);
    assert.equal(again.backup, null);
    assert.equal(db.prepare('SELECT count(*) AS n FROM units').get().n, 1);
    assert.deepEqual((await readdir(gpkgDir)).sort(), ['road-parcels-51000000-again.gpkg']);

    const cleared = await clearProjectData(db, { database });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.units, 0);
    assert.equal(cleared.backup, null);
    assert.equal(db.prepare('SELECT count(*) AS n FROM units').get().n, 0);
    assert.deepEqual((await readdir(dataDir)).sort(), ['.gdb-only', 'backups', 'road-data.sqlite']);
    assert.deepEqual(await readdir(root), ['project']);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('starting after a committed project reset resumes pending file cleanup before recovering units', async () => {
  const root = await mkdtemp(join(tmpdir(), 'road-project-recover-'));
  const data = join(root, 'data');
  const database = join(data, 'workbench.sqlite');
  await mkdir(join(data, 'converted-gpkg'), { recursive: true });
  await writeFile(join(data, 'converted-gpkg', 'road-parcels-34010000-old.gpkg'), 'stale');
  const before = new DatabaseSync(database);
  before.exec('CREATE TABLE project_lifecycle(id INTEGER PRIMARY KEY,keep_gpkg TEXT,cleanup_pending INTEGER NOT NULL); INSERT INTO project_lifecycle VALUES (1,NULL,1)');
  before.close();
  let server;
  try {
    server = await createWorkbench({ database, initialCatalog: null });
    const inspect = new DatabaseSync(database, { readOnly: true });
    try {
      assert.equal(inspect.prepare('SELECT cleanup_pending FROM project_lifecycle').get().cleanup_pending, 0);
      assert.equal(inspect.prepare('SELECT count(*) AS n FROM units').get().n, 0);
    } finally { inspect.close(); }
    assert.ok(!(await readdir(data)).includes('converted-gpkg'));
    assert.ok((await readdir(data)).includes('.gdb-only'));
  } finally {
    if (server) await new Promise(done => server.close(done));
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
