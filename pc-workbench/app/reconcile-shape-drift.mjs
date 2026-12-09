import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { bounds } from './geo.mjs';
import { compareSourceCatalog, readCatalogFeatures } from './server.mjs';

const ids = ['34004404', '34013870', '34483408'];
const dbIndex = process.argv.indexOf('--db');
const database = dbIndex >= 0 && process.argv[dbIndex + 1]
  ? resolve(process.argv[dbIndex + 1])
  : fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url));
const catalog = JSON.parse(readFileSync(fileURLToPath(new URL('../../shp/road.geojson', import.meta.url)), 'utf8').replace(/^\uFEFF/, ''));
const features = readCatalogFeatures(catalog);
const byId = new Map(features.map(feature => [String(feature.id), feature]));
const db = new DatabaseSync(database);
try {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=15000');
  const before = compareSourceCatalog(db, features);
  if (before.needsReview) throw Error('ชุดหน่วยยังไม่ตรงไฟล์ต้นทาง; หยุดโดยไม่แก้ฐาน');
  const state = ids.map(id => {
    const row = db.prepare('SELECT id,geometry,geometry_version,source,alignment_status FROM units WHERE id=?').get(id);
    if (!row || !byId.has(id) || row.geometry_version !== 1 || !row.source.startsWith('ROAD_48')
        || row.alignment_status !== 'pending' || row.geometry === JSON.stringify(byId.get(id).geometry)) {
      throw Error('สถานะหน่วยไม่ตรงแผนที่ตรวจแล้ว: ' + id);
    }
    return { id, version: row.geometry_version, source: row.source };
  });
  console.log(JSON.stringify({ state }, null, 2));
  if (process.argv.includes('--apply')) {
    if (!process.argv.includes('--confirm-no-backup')) throw Error('ตรวจผลและยืนยันด้วย --confirm-no-backup ก่อนแทนที่ข้อมูลเดิมโดยไม่มีการสำรองอัตโนมัติ');
    const at = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS source_reconciliation_archive(id INTEGER PRIMARY KEY,unit_id TEXT NOT NULL,table_name TEXT NOT NULL,archived_at TEXT NOT NULL,reason TEXT NOT NULL,rows_json TEXT NOT NULL)');
      const archive = db.prepare('INSERT INTO source_reconciliation_archive(unit_id,table_name,archived_at,reason,rows_json) VALUES(?,?,?,?,?)');
      const revision = db.prepare('INSERT INTO assessment_revisions(unit_id,factor,assessment_year,geometry_version,archived_at,assessment_json) VALUES(?,?,?,?,?,?)');
      const reason = 'ปรับรูปทรงที่กรอบกลางไม่เผยความต่างตาม road.geojson; เก็บแนว GDB และผลเดิมไว้ย้อนหลัง';
      for (const id of ids) {
        const feature = byId.get(id);
        const version = 2;
        for (const [factor, table] of [[1, 'unit_access_assessments'], [2, 'unit_landuse_assessments']]) {
          for (const row of db.prepare(`SELECT * FROM ${table} WHERE unit_id=? AND geometry_version=1`).all(id)) {
            revision.run(id, factor, row.assessment_year, 1, at, JSON.stringify(row));
          }
        }
        const snapshots = db.prepare("SELECT * FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original'").all(id);
        if (snapshots.length) archive.run(id, 'source_snapshots', at, reason, JSON.stringify(snapshots));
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
      const after = compareSourceCatalog(db, features);
      const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
      if (after.needsReview || foreignKeys.length) throw Error('ตรวจหลังปรับฐานไม่ผ่าน');
      db.exec('COMMIT');
      console.log(JSON.stringify({ backup: null, updated: ids, after }, null, 2));
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
} finally {
  db.close();
}
