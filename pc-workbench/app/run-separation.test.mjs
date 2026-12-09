import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createWorkbench } from './server.mjs';

test('later OSM road search keeps the earlier factor-7 POIs visible', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'osm-road-poi-test-'));
  const database = join(dir, 'test.sqlite');
  const server = await createWorkbench({ database, initialCatalog: null });
  t.after(async () => {
    await new Promise(done => server.close(done));
    if (resolve(dir).startsWith(resolve(tmpdir()) + sep)) rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  const geometry = { type: 'Polygon', coordinates: [[[104.8, 15.2], [104.801, 15.2],
    [104.801, 15.201], [104.8, 15.201], [104.8, 15.2]]] };
  const imported = await fetch(root + '/api/units', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      source: 'test.geojson', data: { type: 'FeatureCollection', features: [{ id: 'one',
        properties: { STREET_COD: 'T001', STREET_NAM: 'ถนนทดสอบ', CHANGWAT_C: '34', BRANCH_COD: '34000000' }, geometry }] }
    }) });
  assert.equal(imported.status, 201);
  const db = new DatabaseSync(database);
  try {
    const addRun = db.prepare('INSERT INTO runs(unit_id,fetched_at,source,source_url,geometry_version,run_kind,coverage_note) VALUES(?,?,?,?,?,?,?)');
    const poiRun = Number(addRun.run('one', '2026-12-01T00:00:00Z', 'test', 'https://example.test/poi', 1, 'osm_dga_poi_2km', '').lastInsertRowid);
    db.prepare('INSERT INTO poi_points(run_id,osm_id,name,lng,lat,distance_m,ring) VALUES(?,?,?,?,?,?,?)')
      .run(poiRun, 'dga/1', 'โรงเรียนทดสอบ', 104.8005, 15.2005, 0, 1);
    const roadRun = Number(addRun.run('one', '2026-12-01T00:01:00Z', 'test', 'https://example.test/road', 1, 'osm_candidates', 'ถนนบางประเภทไม่อยู่ในแคช').lastInsertRowid);
    db.prepare('INSERT INTO osm_roads(run_id,osm_id,name,nearest_vertex_m,line_distance_m,intersects,inside_m,total_m,geometry) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(roadRun, 'way/1', 'ถนนทดสอบ', 0, 0, 1, 30, 30,
        JSON.stringify({ type: 'LineString', coordinates: [[104.8, 15.2005], [104.801, 15.2005]] }));
  } finally { db.close(); }
  const unit = await (await fetch(root + '/api/unit?id=one')).json();
  assert.equal(unit.lastRun.run_kind, 'osm_dga_poi_2km');
  assert.equal(unit.places[0].osm_id, 'dga/1');
  assert.equal(unit.roads[0].osm_id, 'way/1');
  assert.equal(unit.countsStatus, 'osm_dga_poi_2km');
  assert.ok(unit.alignmentSummary);
  assert.equal(unit.osmRoadRun.coverageNote, 'ถนนบางประเภทไม่อยู่ในแคช');
  const cmp = await (await fetch(root + '/api/export-summary?id=one&format=compare')).json();
  assert.equal(cmp.rows[0].poi_counts_status, 'osm_dga_poi_2km');
  assert.equal(cmp.rows[0].poi_ring_1, 1);
});
