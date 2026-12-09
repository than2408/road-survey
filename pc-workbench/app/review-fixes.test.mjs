import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createWorkbench } from './server.mjs';

test('preserves POIs through road-only refresh and confirms factor 4 zero with revision history', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'road-review-fixes-'));
  const database = join(dir, 'review.sqlite');
  const server = await createWorkbench({ database, initialCatalog: null, gpkgDirectory: join(dir, 'gpkg'),
    lookup: async () => ({ roadsOnly: true, elements: [], coverageNote: 'road-only test' }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    if (path === '/api/unit-factor-confirmations') {
      const { rows } = await (await fetch(root + '/api/export-summary?format=compare&id=' + encodeURIComponent(body.unitId))).json();
      body = { geometryVersion: rows[0].geometry_version, reviewSignature: rows[0].review_signature, ...body };
    }
    return fetch(root + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  };
  const feature = { type: 'Feature', id: 'review-one', properties: {
    STREET_CODE: 'ST23', STREET_NAME: 'ทางหลวงหมายเลข 23', BRANCH_CODE: '34000000', CHANGWAT_CODE: '34'
  }, geometry: { type: 'Polygon', coordinates: [[[104.85,15.22],[104.851,15.22],[104.851,15.221],[104.85,15.221],[104.85,15.22]]] } };
  assert.equal((await post('/api/units', { source: 'test', data: { type: 'FeatureCollection', features: [feature] } })).status, 201);

  const db = new DatabaseSync(database);
  const oldRun = Number(db.prepare(`INSERT INTO runs(unit_id,fetched_at,source,source_url,geometry_version,run_kind)
    VALUES('review-one','2026-01-01','OSM','https://www.openstreetmap.org/',1,'osm_candidates')`).run().lastInsertRowid);
  db.prepare(`INSERT INTO poi_points(run_id,osm_id,name,poi_code,osm_tag,lng,lat,distance_m,ring,coordinate_method)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(oldRun, 'poi-1', 'โรงเรียน', '92', 'amenity=school', 104.85, 15.22, 100, 1, 'node');
  assert.equal((await post('/api/osm', { id: 'review-one' })).status, 200);
  assert.equal(db.prepare(`SELECT run_kind FROM runs WHERE unit_id='review-one' ORDER BY id DESC LIMIT 1`).get().run_kind, 'osm_roads_only');
  const afterRoads = await (await fetch(root + '/api/export-summary?id=review-one&format=compare')).json();
  assert.equal(afterRoads.rows[0].poi_ring_1, 1);

  const invalid = await post('/api/unit-factor-confirmations', { unitId: 'review-one', reviewer: 'ผู้ตรวจ', f2Selected: 'อื่นๆ' });
  assert.equal(invalid.status, 400);
  const confirmed = await post('/api/unit-factor-confirmations', {
    unitId: 'review-one', year: '2569', reviewer: 'ผู้ตรวจ', reason: 'ตรวจภาคสนาม',
    f1Selected: 'ถนนหลัก', f2Selected: 'ที่อยู่อาศัย', f4WidthM: 0
  });
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).confirmedCount, 3);
  const bbox = '104.84,15.21,104.86,15.23';
  assert.equal((await (await fetch(root + `/api/map-units?bbox=${bbox}`)).json()).units[0].confirmed_count, 3);

  db.prepare(`INSERT INTO unit_access_assessments(unit_id,assessment_year,geometry_version,updated_at)
    VALUES('review-one','2570',1,'2026-12-02')`).run();
  db.prepare(`INSERT INTO unit_landuse_assessments(unit_id,assessment_year,geometry_version,updated_at)
    VALUES('review-one','2570',1,'2026-12-02')`).run();
  assert.equal((await (await fetch(root + `/api/map-units?bbox=${bbox}`)).json()).units[0].confirmed_count, 1);
  assert.equal((await (await fetch(root + '/api/export-summary?id=review-one&format=compare')).json()).rows[0].confirmed_count, 1);
  db.prepare(`UPDATE units SET geometry_version=2 WHERE id='review-one'`).run();
  assert.equal((await post('/api/unit-factor-confirmations', {
    unitId: 'review-one', year: '2569', reviewer: 'ผู้ตรวจคนใหม่', reason: 'แนวเขตใหม่', f4WidthM: 8
  })).status, 200);
  const revisions = db.prepare(`SELECT geometry_version,event_kind,payload FROM unit_factor_confirmation_revisions
    WHERE unit_id='review-one' ORDER BY id`).all();
  assert.deepEqual(revisions.map(r => [r.geometry_version,r.event_kind]), [[1,'after'],[1,'before'],[2,'after']]);
  assert.equal(JSON.parse(revisions[1].payload).f4_width_m, 0);
  const bulk = { unitIds: ['review-one'], changes: [{ factor: 4, value: '0' }],
    reviewer: 'ผู้ตรวจคนใหม่', reason: 'ไม่มีผิวจราจร', source: 'ตรวจภาคสนาม' };
  const preview = await (await post('/api/bulk-factor-review', { ...bulk, action: 'preview' })).json();
  assert.equal(preview.conflictCount, 1);
  const bulkSaved = await post('/api/bulk-factor-review', {
    ...bulk, action: 'commit', signature: preview.signature, overwriteConfirmed: true
  });
  assert.equal(bulkSaved.status, 200);
  assert.equal(db.prepare(`SELECT f4_width_m FROM unit_factor_confirmations WHERE unit_id='review-one'`).get().f4_width_m, 0);
  db.close();
});

test('offline DOH fallback never serves another province', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'road-review-province-'));
  const database = join(dir, 'review.sqlite');
  const server = await createWorkbench({ database, initialCatalog: null, gpkgDirectory: join(dir, 'gpkg') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  const features = [
    ['province-34','34000000','34',104.85,15.22],
    ['province-35','35000000','35',101.00,16.00]
  ].map(([id,branch,province,x,y]) => ({ type: 'Feature', id,
    properties: { STREET_CODE: 'ST23', STREET_NAME: 'ทางหลวงหมายเลข 23', BRANCH_CODE: branch, CHANGWAT_CODE: province },
    geometry: { type: 'Polygon', coordinates: [[[x,y],[x+.001,y],[x+.001,y+.001],[x,y+.001],[x,y]]] } }));
  const imported = await fetch(root + '/api/units', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'test', data: { type: 'FeatureCollection', features } }) });
  assert.equal(imported.status, 201);
  const db = new DatabaseSync(database);
  const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', id: 1,
    properties: { highway_code: '0023', gid: 1, road_code: '23', road_name: 'ทล.23', row_width_left: 30, row_width_right: 30 },
    geometry: { type: 'LineString', coordinates: [[101,16],[101.001,16.001]] } }] };
  db.prepare(`INSERT INTO reference_datasets(title,category,provider,province_code,source_url,imported_at,geojson,feature_count)
    VALUES('ทล.35','road_doh','กรมทางหลวง','35','https://example.org','2026-01-01',?,1)`).run(JSON.stringify(fc));
  db.close();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, options) => String(input).startsWith(root)
    ? originalFetch(input, options)
    : Promise.resolve({ ok: false, status: 503 });
  try {
    assert.equal((await fetch(root + '/api/doh-route-23/online?id=province-34')).status, 502);
    assert.equal((await fetch(root + '/api/doh-route-23/online?id=province-35')).status, 200);
  } finally { globalThis.fetch = originalFetch; }
});
