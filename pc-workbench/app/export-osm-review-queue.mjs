// Read-only export of units that still require a human alignment review.
import { DatabaseSync } from 'node:sqlite';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { csvCell } from './csv-safe.mjs';

const database = fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url));
const output = fileURLToPath(new URL('./data/reports/osm-alignment-review-queue-2026-12-02.csv', import.meta.url));
const db = new DatabaseSync(database, { readOnly: true });
let rows;
try {
  rows = db.prepare(`SELECT u.id,u.code,u.name,u.alignment_status,
      r.id AS run_id,r.osm_as_of,r.coverage_note,
      count(o.osm_id) AS road_count,
      COALESCE(sum(CASE WHEN o.name_matched=1 THEN 1 ELSE 0 END),0) AS name_matched_count,
      min(o.line_distance_m) AS nearest_m
    FROM units u
    LEFT JOIN runs r ON r.id=(SELECT rr.id FROM runs rr WHERE rr.unit_id=u.id
      AND rr.geometry_version=u.geometry_version AND rr.run_kind='osm_candidates'
      ORDER BY rr.id DESC LIMIT 1)
    LEFT JOIN osm_roads o ON o.run_id=r.id
    WHERE COALESCE(u.excluded_from_auto,0)=0
    GROUP BY u.id,u.code,u.name,u.alignment_status,r.id,r.osm_as_of,r.coverage_note`).all();
} finally { db.close(); }
rows.sort((a, b) => Number(a.name_matched_count > 0) - Number(b.name_matched_count > 0)
  || Number(b.nearest_m ?? -1) - Number(a.nearest_m ?? -1) || String(a.id).localeCompare(String(b.id)));
const headers = ['ลำดับตรวจ', 'รหัสหน่วย', 'รหัสสาย', 'ชื่อหน่วย', 'สถานะยืนยันแนว',
  'จำนวนเส้น OSM ใกล้แนว', 'จำนวนเส้นชื่อ/รหัสตรง', 'ระยะเส้นใกล้สุด (ม.)',
  'เวลา snapshot OSM', 'ข้อจำกัดข้อมูล', 'สิ่งที่ต้องตรวจ'];
const data = rows.map((row, index) => [index + 1, row.id, row.code, row.name,
  row.alignment_status || 'pending', row.road_count, row.name_matched_count,
  row.nearest_m == null ? '' : Number(row.nearest_m).toFixed(2),
  row.osm_as_of || '', row.coverage_note || '',
  !row.run_id ? 'ยังไม่มีรอบถนน OSM' : row.name_matched_count ? 'ตรวจแนวกับภาพและหลักฐานทางการ' : 'ตรวจจับคู่ชื่อ/รหัสถนนและแนว']);
await mkdir(dirname(output), { recursive: true });
await writeFile(output, '\uFEFF' + [headers.map(csvCell).join(','),
  ...data.map(row => row.map(csvCell).join(','))].join('\r\n'));
console.log(JSON.stringify({ path: output, units: rows.length,
  noNameMatch: rows.filter(row => !row.name_matched_count).length,
  missingOsmRun: rows.filter(row => !row.run_id).length }));
