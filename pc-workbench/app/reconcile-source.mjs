import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { bounds } from './geo.mjs';
import { compareSourceCatalog, readCatalogFeatures } from './server.mjs';

const databaseArg = process.argv.indexOf('--db');
const database = databaseArg >= 0 && process.argv[databaseArg + 1]
  ? resolve(process.argv[databaseArg + 1])
  : fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url));
const catalogPath = fileURLToPath(new URL('../../shp/road.geojson', import.meta.url));
const features = readCatalogFeatures(JSON.parse(readFileSync(catalogPath, 'utf8').replace(/^\uFEFF/, '')));
const byId = new Map(features.map(feature => [String(feature.id), feature]));
const expected = {
  missing: ['34018827'],
  extra: ['34483434:52823'],
  shifted: ['34483432', '34483434']
};
const sortedIds = rows => rows.map(row => row.id).sort();
const same = (left, right) => JSON.stringify(sortedIds(left)) === JSON.stringify([...right].sort());

function archive(db, unitId, table, rows, reason, at) {
  if (!rows.length) return;
  db.prepare('INSERT INTO source_reconciliation_archive(unit_id,table_name,archived_at,reason,rows_json) VALUES(?,?,?,?,?)')
    .run(unitId, table, at, reason, JSON.stringify(rows));
}

function archiveAndDeleteExtra(db, id, at) {
  const reason = 'GDB มีรูปที่สองของ STREET_RN 34483434; เก็บไว้เทียบกับ road.geojson';
  archive(db, id, 'units', db.prepare('SELECT * FROM units WHERE id=?').all(id), reason, at);
  const runIds = db.prepare('SELECT id FROM runs WHERE unit_id=?').all(id).map(row => row.id);
  for (const table of ['poi_points', 'osm_roads']) {
    const rows = runIds.flatMap(runId => db.prepare('SELECT * FROM ' + table + ' WHERE run_id=?').all(runId));
    archive(db, id, table, rows, reason, at);
    for (const runId of runIds) db.prepare('DELETE FROM ' + table + ' WHERE run_id=?').run(runId);
  }
  for (const table of ['runs', 'unit_geometry_versions', 'road_register', 'zoning_results',
    'source_snapshots', 'unit_landuse_assessments', 'unit_access_assessments',
    'assessment_revisions', 'parcel_width_results']) {
    archive(db, id, table, db.prepare('SELECT * FROM ' + table + ' WHERE unit_id=?').all(id), reason, at);
    db.prepare('DELETE FROM ' + table + ' WHERE unit_id=?').run(id);
  }
  db.prepare('DELETE FROM units WHERE id=?').run(id);
}

function addMissingSourceUnit(db, feature, at) {
  const p = feature.properties || {};
  const [south, west, north, east] = bounds(feature.geometry);
  const id = String(feature.id);
  const province = String(p.CHANGWAT_C || '').trim();
  const branch = String(p.BRANCH_COD ?? p.BRANCH_CODE ?? '').trim();
  const geometry = JSON.stringify(feature.geometry);
  db.prepare('INSERT INTO units(id,code,name,geometry,source,province_code,branch_code,province_code_source,geometry_version,alignment_status,min_lng,min_lat,max_lng,max_lat) VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?)')
    .run(id, String(p.STREET_COD || ''), String(p.STREET_NAM || ''), geometry, 'shp/road.geojson',
      province, branch, 'source_field', 'pending', west, south, east, north);
  db.prepare('INSERT INTO unit_geometry_versions(unit_id,version,geometry,source,created_at) VALUES(?,?,?,?,?)')
    .run(id, 1, geometry, 'shp/road.geojson', at);
  db.prepare("INSERT INTO source_snapshots(unit_id,geometry_version,snapshot_kind,source_title,source_url,captured_at,payload) VALUES(?,1,'provincial_original',?,?,?,?)")
    .run(id, 'ชั้นข้อมูลหน่วยที่ดินของจังหวัด (road.geojson)', 'shp/road.geojson', at, JSON.stringify({ fields: p }));
}

function restoreSourceGeometry(db, feature, at) {
  const id = String(feature.id);
  const unit = db.prepare('SELECT * FROM units WHERE id=?').get(id);
  const version = db.prepare('SELECT COALESCE(MAX(version),0)+1 AS n FROM unit_geometry_versions WHERE unit_id=?').get(id).n;
  const reason = 'ปรับแนวตามไฟล์ต้นทาง road.geojson; เก็บผล GDB รุ่นเดิมไว้ย้อนหลัง';
  for (const [factor, table] of [[1, 'unit_access_assessments'], [2, 'unit_landuse_assessments']]) {
    const old = db.prepare('SELECT * FROM ' + table + ' WHERE unit_id=? AND geometry_version=?').all(id, unit.geometry_version);
    for (const row of old) {
      db.prepare('INSERT INTO assessment_revisions(unit_id,factor,assessment_year,geometry_version,archived_at,assessment_json) VALUES(?,?,?,?,?,?)')
        .run(id, factor, row.assessment_year, row.geometry_version, at, JSON.stringify(row));
    }
  }
  const oldSnapshots = db.prepare("SELECT * FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original'").all(id);
  archive(db, id, 'source_snapshots', oldSnapshots, reason, at);
  db.prepare("DELETE FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original'").run(id);
  db.prepare("INSERT INTO source_snapshots(unit_id,geometry_version,snapshot_kind,source_title,source_url,captured_at,payload) VALUES(?,?,'provincial_original',?,?,?,?)")
    .run(id, version, 'ชั้นข้อมูลหน่วยที่ดินของจังหวัด (road.geojson)', 'shp/road.geojson', at,
      JSON.stringify({ fields: feature.properties || {} }));
  const geometry = JSON.stringify(feature.geometry);
  const [south, west, north, east] = bounds(feature.geometry);
  db.prepare('INSERT INTO unit_geometry_versions(unit_id,version,geometry,source,note,created_at) VALUES(?,?,?,?,?,?)')
    .run(id, version, geometry, 'shp/road.geojson', reason, at);
  db.prepare("UPDATE units SET geometry=?,geometry_version=?,source='shp/road.geojson',alignment_status='pending',alignment_reviewer='',alignment_date='',alignment_source='',alignment_note=?,min_lng=?,min_lat=?,max_lng=?,max_lat=? WHERE id=?")
    .run(geometry, version, reason, west, south, east, north, id);
}

const db = new DatabaseSync(database);
try {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=15000');
  const before = compareSourceCatalog(db, features);
  console.log(JSON.stringify({ before }, null, 2));
  if (!process.argv.includes('--apply')) process.exit(0);
  if (!process.argv.includes('--confirm-no-backup')) throw Error('ตรวจผลและยืนยันด้วย --confirm-no-backup ก่อนแทนที่ข้อมูลเดิมโดยไม่มีการสำรองอัตโนมัติ');
  if (!same(before.missing, expected.missing) || !same(before.extra, expected.extra) ||
      !same(before.shifted, expected.shifted)) {
    throw Error('รายการความต่างไม่ตรงกับแผนที่ตรวจแล้ว; หยุดโดยไม่แก้ฐาน');
  }
  const at = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS source_reconciliation_archive(id INTEGER PRIMARY KEY,unit_id TEXT NOT NULL,table_name TEXT NOT NULL,archived_at TEXT NOT NULL,reason TEXT NOT NULL,rows_json TEXT NOT NULL)');
    archiveAndDeleteExtra(db, expected.extra[0], at);
    addMissingSourceUnit(db, byId.get(expected.missing[0]), at);
    for (const id of expected.shifted) restoreSourceGeometry(db, byId.get(id), at);
    const after = compareSourceCatalog(db, features);
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
    if (after.needsReview || foreignKeys.length) throw Error('ตรวจหลังปรับฐานไม่ผ่าน');
    db.exec('COMMIT');
    console.log(JSON.stringify({ backup: null, after, archivedRows:
      db.prepare('SELECT count(*) AS n FROM source_reconciliation_archive').get().n }, null, 2));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
} finally {
  db.close();
}
