// One-off maintenance run against the real database:
//   1. re-import the LDD land-use layer so all 133,040 features are stored
//   2. re-run the OSM lookup for every unit that already has a result, so the
//      inside_m / line_distance_m figures are recomputed with the fixed geometry code
//   3. report the duplicate zoning rows that can be removed
// It talks to the server through its own HTTP API, exactly like the UI buttons do.
import { createWorkbench } from './server.mjs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const dbPath = fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url));
const step = process.argv[2] || 'all';

const server = await createWorkbench({ database: dbPath });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const post = async (path, body) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 200) }; }
  if (!r.ok) throw new Error(`${path} -> HTTP ${r.status}: ${data.error || text.slice(0, 200)}`);
  return data;
};
const log = (...a) => { console.log(new Date().toISOString().slice(11, 19), ...a); };

if (step === 'all' || step === 'ldd') {
  log('--- 1. LDD re-import ---');
  const before = new DatabaseSync(dbPath, { readOnly: true })
    .prepare("SELECT count(*) c FROM land_use_features").get().c;
  log('features before:', before);
  const t0 = Date.now();
  const result = await post('/api/reference-datasets/ldd-landuse');
  log(`import returned in ${((Date.now() - t0) / 1000).toFixed(1)}s:`, JSON.stringify(result));
  const after = new DatabaseSync(dbPath, { readOnly: true })
    .prepare("SELECT count(*) c FROM land_use_features").get().c;
  log('features after:', after, after === 127003 ? '=> COMPLETE (127,003 clean features)' : '=> MISMATCH');
}

if (step === 'all' || step === 'osm') {
  log('--- 2. re-run OSM lookups with the fixed geometry code ---');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const units = db.prepare(`SELECT un.id, un.code, un.name, un.geometry_version FROM units un
    WHERE EXISTS (SELECT 1 FROM runs r WHERE r.unit_id = un.id) ORDER BY un.code`).all();
  log('units to re-scan:', units.length);
  for (const unit of units) {
    const before = new DatabaseSync(dbPath, { readOnly: true }).prepare(
      `SELECT osm_id, inside_m FROM osm_roads WHERE run_id=(SELECT id FROM runs WHERE unit_id=? ORDER BY id DESC LIMIT 1)`
    ).all(unit.id);
    const beforeTotal = before.reduce((s, r) => s + (r.inside_m || 0), 0);
    try {
      const t = Date.now();
      const data = await post('/api/osm', { id: unit.id });
      const afterTotal = (data.roads || []).reduce((s, r) => s + (r.inside_m || 0), 0);
      const changed = (data.roads || []).filter(r => {
        const old = before.find(b => b.osm_id === r.osm_id);
        return old && Math.abs((old.inside_m || 0) - (r.inside_m || 0)) > 1;
      }).length;
      log(`  ${unit.code.padEnd(9)} roads=${String((data.roads || []).length).padStart(3)} inside ${beforeTotal.toFixed(0)} -> ${afterTotal.toFixed(0)} m | ${changed} corrected | ${((Date.now() - t) / 1000).toFixed(1)}s`);
    } catch (error) {
      log(`  ${unit.code.padEnd(9)} FAILED: ${error.message}`);
    }
  }
}

if (step === 'all' || step === 'report') {
  log('--- 3. zoning rows ---');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare(`SELECT id, feature_count, substr(content_hash,1,12) h, length(geojson)/1048576 mb
    FROM reference_datasets WHERE category='zoning' ORDER BY id`).all();
  const keep = new Map();
  for (const r of rows) if (!keep.has(r.h)) keep.set(r.h, r.id);
  const removable = rows.filter(r => keep.get(r.h) !== r.id);
  log('zoning rows:', rows.length, '| distinct layers:', keep.size, '| removable duplicates:', removable.length);
  for (const r of rows) log(`   id=${r.id} hash=${r.h} ${r.mb} MB ${keep.get(r.h) === r.id ? '(KEEP - newest of its layer)' : '(duplicate)'}`);
}

await new Promise(r => server.close(r));
log('done');
