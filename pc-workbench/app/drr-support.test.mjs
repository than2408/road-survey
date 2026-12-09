import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createWorkbench } from './server.mjs';
import { downloadDrrSupport, drrSupportSources, matchDrrSupport } from './drr-support.mjs';

test('DRR support checks fixed IDs, ignores unstable response order and rejects incomplete geometry', async () => {
  const ids = Array.from({ length: 201 }, (_, i) => i + 1);
  const request = async url => {
    const q = new URL(url).searchParams;
    const json = q.has('returnCountOnly') ? { count: ids.length } : q.has('returnIdsOnly')
      ? { objectIds: ids.toReversed(), objectIdFieldName: 'FID' }
      : { features: q.get('objectIds').split(',').map(Number).toReversed().map(id => ({
        attributes: { FID: id }, geometry: { paths: [[[104.8, 15.2], [104.81, 15.21]]] }
      })) };
    return { ok: true, json: async () => json };
  };
  const result = await downloadDrrSupport(drrSupportSources[0], [104, 15, 105, 16], request);
  assert.deepEqual(result.features.map(f => f.id), ids);
  await assert.rejects(downloadDrrSupport(drrSupportSources[0], [104, 15, 105, 16], async url => {
    const response = await request(url); const page = await response.json();
    if (page.features) page.features.pop();
    return { ok: true, json: async () => page };
  }), /ไม่ครบ/);
});

test('DRR support persists versioned raw evidence and reads it offline without assigning ROW', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const geometry = { type: 'Polygon', coordinates: [[[104.8,15.2],[104.81,15.2],[104.81,15.21],[104.8,15.21],[104.8,15.2]]] };
  await post('/api/units', { data: { type: 'FeatureCollection', features: [{ type: 'Feature', id: 'supplement',
    properties: { STREET_COD: 'S1', STREET_NAM: 'ทางหลวงแผ่นดินหมายเลข2248', CHANGWAT_C: '34' }, geometry }] } });
  const feature = { type: 'Feature', id: 12, properties: { route: '2248', row_width_: 20, row_widt_1: 20, pave_width: 3.5 },
    geometry: { type: 'LineString', coordinates: [[104.801,15.205],[104.809,15.205]] } };
  await post('/api/reference-datasets', { title: 'โครงข่าย Class2', provider: 'ทช.', category: 'road_drr_network2', provinceCode: '34',
    sourceUrl: drrSupportSources[0].url, data: { type: 'FeatureCollection', features: [feature] } });
  const unit = await (await fetch(root + '/api/unit?id=supplement')).json();
  assert.equal(unit.drrSupportEvidence.length, 1);
  assert.equal(unit.drrSupportEvidence[0].codeMatch, true);
  assert.equal(unit.drrSupportEvidence[0].raw.row_width_, 20);
  assert.equal(unit.drrSupportEvidence[0].rightOfWayM, undefined);
  assert.equal(unit.drrSupportEvidence[0].sourceUrl, drrSupportSources[0].url);
  const mismatched = matchDrrSupport({ geometry }, { category:'road_drr_network2' }, [feature], { route: '23' });
  assert.equal(mismatched[0].codeMatch, false);
  assert.equal(matchDrrSupport({ geometry }, { category:'road_drr_network2' },
    [{ ...feature, properties: { route:' ', pave_width:0, row_width_:0 } }], { route:'23' }).length, 0);
  const width = await (await fetch(root + '/api/parcel-width?id=supplement')).json();
  assert.equal(width.roadComparison.officialRightOfWayM, null);
});

test('DRR update endpoint deduplicates downloads and keeps saved evidence when the source fails', async t => {
  const originalFetch = globalThis.fetch;
  let failed = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).startsWith('https://gis.drr.go.th/')) return originalFetch(url, options);
    if (failed) throw Error('ต้นทางทดสอบไม่ตอบ');
    const q = new URL(url).searchParams;
    const page = q.has('returnCountOnly') ? { count: 1 } : q.has('returnIdsOnly')
      ? { objectIdFieldName: 'OBJECTID', objectIds: [10] }
      : { features: [{ attributes: { OBJECTID: 10, route: '2248', Width: 8 },
        geometry: { paths: [[[104.801,15.205],[104.809,15.205]]] } }] };
    return { ok: true, json: async () => page };
  });
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(done => server.close(done)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data) => fetch(root + path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
  await post('/api/units', { data: { type:'FeatureCollection', features:[{ type:'Feature', id:'unit',
    properties:{STREET_COD:'S1',STREET_NAM:'ทล.2248',CHANGWAT_C:'34'},
    geometry:{type:'Polygon',coordinates:[[[104.8,15.2],[104.81,15.2],[104.81,15.21],[104.8,15.21],[104.8,15.2]]]}}]}});
  const one = await (await post('/api/reference-datasets/drr-support', {provinceCode:'34'})).json();
  assert.equal(one.saved.length, 2);
  const two = await (await post('/api/reference-datasets/drr-support', {provinceCode:'34'})).json();
  assert.ok(two.saved.every(s => s.unchanged));
  failed = true;
  assert.equal((await post('/api/reference-datasets/drr-support', {provinceCode:'34'})).status, 502);
  const offline = await (await fetch(root+'/api/unit?id=unit')).json();
  assert.equal(offline.drrSupportEvidence.length, 2);
});
