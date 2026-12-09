// Populate per-unit OSM road evidence through the same API used by the UI.
// Re-running skips current-geometry units that already have an osm_candidates run.
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createWorkbench } from './server.mjs';
import { createOfflineOsmLookup } from './osm-cache.mjs';

const defaults = {
  db: fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url)),
  limit: 5, province: '', branch: '', apply: false, delayMs: 5000,
  offlineCache: false, includeExcluded: false
};
const options = { ...defaults };
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--db') options.db = resolve(process.argv[++i] || '');
  else if (arg === '--limit') options.limit = Number(process.argv[++i]);
  else if (arg === '--province') options.province = String(process.argv[++i] || '').trim();
  else if (arg === '--branch') options.branch = String(process.argv[++i] || '').trim();
  else if (arg === '--delay-ms') options.delayMs = Number(process.argv[++i]);
  else if (arg === '--offline-cache') options.offlineCache = true;
  else if (arg === '--include-excluded') options.includeExcluded = true;
  else if (arg === '--apply') options.apply = true;
  else throw Error(`ไม่รู้จักตัวเลือก ${arg}`);
}
if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > (options.offlineCache ? 1107 : 25))
  throw Error('--limit ต้องเป็นจำนวนเต็ม 1–25 (หรือ 1–1107 สำหรับ --offline-cache)');
if (!Number.isSafeInteger(options.delayMs) || options.delayMs < 3000 || options.delayMs > 60000) throw Error('--delay-ms ต้องเป็นจำนวนเต็ม 3000–60000');
if (options.province && !/^\d{2}$/.test(options.province)) throw Error('--province ต้องเป็นรหัสจังหวัด 2 หลัก');
if (options.branch && !/^\d{1,32}$/.test(options.branch)) throw Error('--branch ต้องเป็นรหัสสาขาตัวเลข');
if (options.offlineCache && options.province !== '34') throw Error('--offline-cache ในเครื่องนี้รองรับเฉพาะ --province 34');

const db = new DatabaseSync(options.db, { readOnly: true });
let units;
try {
  const where = [...(options.includeExcluded ? [] : ['COALESCE(u.excluded_from_auto,0)=0']), `NOT EXISTS (
    SELECT 1 FROM runs r WHERE r.unit_id=u.id AND r.geometry_version=u.geometry_version
      AND r.run_kind IN ('osm_candidates','osm_roads_only'))`];
  const params = [];
  if (options.province) { where.push('u.province_code=?'); params.push(options.province); }
  if (options.branch) { where.push('u.branch_code=?'); params.push(options.branch); }
  units = db.prepare(`SELECT u.id,u.code,u.name FROM units u WHERE ${where.join(' AND ')}
    ORDER BY u.province_code,u.branch_code,u.id LIMIT ?`).all(...params, options.limit);
} finally { db.close(); }
console.log(JSON.stringify({ mode: options.apply ? (options.offlineCache ? 'offline-cache-apply' : 'apply') : 'dry-run', selected: units.length,
  province: options.province || null, branch: options.branch || null, units }));
if (options.apply && units.length) {
  const cache = options.offlineCache
    ? createOfflineOsmLookup(fileURLToPath(new URL('./data/osm-ubon-roads-cache.json', import.meta.url)),
      fileURLToPath(new URL('./data/osm-ubon-pois-cache.json', import.meta.url)), { roadsOnly: true })
    : null;
  if (cache) console.log(JSON.stringify({ cache: { roads: cache.roadElements, pois: cache.poiElements,
    roadAsOf: cache.roadAsOf, coverageNote: cache.coverageNote } }));
  const server = await createWorkbench({ database: options.db, ...(cache ? { lookup: cache.lookup } : {}) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}/api/osm`;
  const results = [];
  try {
    for (const [index, unit] of units.entries()) {
      try {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: unit.id }), signal: AbortSignal.timeout(90000) });
        const body = await response.json();
        if (!response.ok) throw Error(body.error || `HTTP ${response.status}`);
        const result = { id: unit.id, status: 'saved', roads: body.roads?.length ?? 0,
          alignmentSummary: Boolean(body.alignmentSummary) };
        results.push(result);
        console.log(JSON.stringify(result));
      } catch (error) {
        const result = { id: unit.id, status: 'error', message: error.message };
        results.push(result);
        console.error(JSON.stringify(result));
      }
      if (!cache && index < units.length - 1) await new Promise(done => setTimeout(done, options.delayMs));
    }
  } finally { await new Promise(done => server.close(done)); }
  const summary = { saved: results.filter(r => r.status === 'saved').length,
    errors: results.filter(r => r.status === 'error').length, selected: units.length };
  console.log(JSON.stringify({ summary }));
  if (summary.errors) process.exitCode = 1;
}
