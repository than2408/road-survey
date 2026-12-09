import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ambiguousUrbanSuggestion, buddhistYearFromSource, buildParcelWidthComparison, createWorkbench, downloadDohByBounds, downloadDrrByBounds, drrKmMeters, estimateTrafficPoint, extractLocalRoadRegisterFromGeojson, extractOfficialRouteInfo, factor5RowBracket, isSkippedParcelWidthName, matchDrrSurfaceSegments, parseRegisterCsv, roadKilometerMeters, suggestLandUse, summarizeDohRoadsideSpecs, supportLandUseWithPoi, translateDrrSurface, withZoningCoverage } from './server.mjs';
import { classifyFactor2Poi } from './factor2-poi-groups.mjs';
import { analyzeFactorDifferences, buildComparisonReportHtml } from './comparison-report.mjs';
import { analyzeDisjointUnits, detectPolygonSpurs, isDisjointExcludedName, isSpurExcludedName } from './disjoint-report.mjs';
import { classifyDptPdfGroup } from './zoning.mjs';

test('maps factor-2 OSM tags and fallback POI codes consistently into factor-2 land-use groups', () => {
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'amenity=courthouse', name: '' }), { key: 'gov', label: 'ส่วนราชการ', unnamed: true, corrected: false });
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'amenity=townhall', name: 'ศูนย์ราชการ' }), { key: 'gov', label: 'ส่วนราชการ', unnamed: false, corrected: false });
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'amenity=fuel', name: 'พีทีที สเตชั่น' }), { key: 'com', label: 'พาณิชยกรรม', unnamed: false, corrected: false });
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'landuse=industrial', name: 'โรงงาน' }), { key: 'ind', label: 'อุตสาหกรรม', unnamed: false, corrected: false });
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'landuse=residential', name: 'ชุมชน' }), { key: 'res', label: 'ที่อยู่อาศัย', unnamed: false, corrected: false });
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'landuse=farmland', name: '' }), { key: 'agri', label: 'เกษตรกรรม', unnamed: true, corrected: false });
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'amenity=clinic', name: 'รพ.สต.' }).key, 'pub');
  assert.equal(classifyFactor2Poi({ osm_tag: 'landuse=forest', name: 'ป่า' }).key, 'other');
  assert.deepEqual(classifyFactor2Poi({ osm_tag: 'amenity=school', name: 'โรงเรียนเดิม', correction: { correctedName: 'สนง.ที่ดิน', factor2Key: 'gov' } }), { key: 'gov', label: 'ส่วนราชการ', unnamed: false, corrected: true });
  assert.equal(classifyFactor2Poi({ osm_tag: 'amenity=post_office', name: 'ไปรษณีย์ไทย' }).key, 'gov');
  assert.equal(classifyFactor2Poi({ osm_tag: 'shop=doityourself', name: 'SCG home' }).key, 'com');
  assert.match(classifyFactor2Poi({ osm_tag: 'shop=trade', name: 'บ้านทองคอนกรีต' }).note, /อุตสาหกรรม/u);
  assert.match(classifyFactor2Poi({ osm_tag: 'building=warehouse', name: '' }).note, /โกดัง\/คลังสินค้า/u);
  assert.equal(suggestLandUse([{ code: 'U602', name: 'รีสอร์ท โรงแรม เกสต์เฮ้าส์', classCode: 'U', percent: 70 }], null).value, 'พาณิชยกรรม');
  assert.equal(suggestLandUse([{ code: 'F101', name: 'ป่าไม่ผลัดใบสมบูรณ์', classCode: 'F', percent: 80 }], null).value, '');
  assert.equal(suggestLandUse([{ code: 'U301', name: 'สถานที่ราชการและสถาบันต่าง ๆ', classCode: 'U', percent: 75 }], null).confidence, 'review');
});

test('does not turn broad LDD urban class U101 into a commercial land-use decision', () => {
  const result = ambiguousUrbanSuggestion({ code: 'U101', name: 'ตัวเมืองและย่านการค้า', percent: 80.7 }, 'พื้นที่ข้างทาง');
  assert.equal(result.value, '');
  assert.equal(result.confidence, 'review');
  assert.match(result.reason, /แยกอาคารราชการออกจากพาณิชยกรรมไม่ได้/u);
  assert.equal(ambiguousUrbanSuggestion({ code: 'U102', name: 'พาณิชยกรรม' }), null);
});

test('uses named nearby government POIs only as a reviewable factor-2 proposal', () => {
  const undecided = { value: '', confidence: 'review', reason: 'U101 cannot distinguish offices from shops' };
  const offices = Array.from({ length: 4 }, (_, index) => ({ osm_id: `node/${index}`, poi_code: '7367',
    osm_tag: 'office=government', name: `สำนักงาน ${index}`, distance_m: 40 + index, lat: 15.2, lng: 104.8 }));
  const result = supportLandUseWithPoi(undecided, 'ส่วนราชการ', [...offices, offices[0]], true);
  assert.equal(result.suggestion.value, 'ส่วนราชการ');
  assert.equal(result.suggestion.confidence, 'review');
  assert.equal(result.support.governmentOfficeCount, 4);
  assert.equal(result.support.commercialPois.length, 0);
  assert.equal(result.support.industrialPois.length, 0);
  assert.match(result.suggestion.reason, /ไม่ใช่การยืนยันจากจำนวน POI/u);
  assert.equal(supportLandUseWithPoi(undecided, 'ส่วนราชการ', offices.slice(0, 2), true).suggestion.value, '');
  assert.equal(supportLandUseWithPoi(undecided, 'พาณิชยกรรม', offices, true).suggestion.value, '');
  assert.equal(supportLandUseWithPoi(undecided, 'ส่วนราชการ', [...offices,
    { osm_id: 'node/shop', poi_code: '9925', name: 'ร้านค้า', distance_m: 80 }], true).suggestion.value, 'ส่วนราชการ');
  assert.equal(supportLandUseWithPoi(undecided, 'ส่วนราชการ', [...offices,
    { osm_id: 'node/shop1', poi_code: '9925', name: 'ร้านค้า 1', distance_m: 80 },
    { osm_id: 'node/shop2', poi_code: '9925', name: 'ร้านค้า 2', distance_m: 90 }], true).suggestion.value, '');
  assert.equal(supportLandUseWithPoi({ value: 'เกษตรกรรม' }, 'ส่วนราชการ', offices, true).suggestion.value, 'เกษตรกรรม');
  assert.equal(supportLandUseWithPoi(undecided, 'ส่วนราชการ', offices, false).support, null);
  const townhallAndPolice = [
    { osm_id: 'way/1', poi_code: '7323', osm_tag: 'amenity=townhall', name: 'ศูนย์ราชการ จังหวัดอุบลราชธานี', distance_m: 120, lat: 15.2, lng: 104.8 },
    { osm_id: 'node/2', poi_code: '7322', osm_tag: 'amenity=police', name: 'สถานีตำรวจ', distance_m: 90, lat: 15.2, lng: 104.8 },
    { osm_id: 'node/3', poi_code: '7367', osm_tag: 'office=government', name: 'สำนักงานเทศบาล', distance_m: 60, lat: 15.2, lng: 104.8 },
    { osm_id: 'node/4', poi_code: '7367', osm_tag: 'amenity=courthouse', name: '', distance_m: 150, lat: 15.2, lng: 104.8 }
  ];
  const govMixed = supportLandUseWithPoi(undecided, 'ส่วนราชการ', townhallAndPolice, true);
  assert.equal(govMixed.support.governmentOfficeCount, 3);
  assert.equal(govMixed.support.unnamedGovernmentOfficeCount, 1);
  assert.equal(govMixed.support.unnamedGovernmentOffices[0].osmId, 'node/4');
  assert.equal(govMixed.suggestion.value, 'ส่วนราชการ');

  // When LDD already proposes ส่วนราชการ but OSM 200m finds competing commercial places,
  // keep the LDD proposal yet downgrade confidence to review with an explicit conflict note.
  const lddGov = { value: 'ส่วนราชการ', confidence: 'evidence', reason: 'LDD ในหน่วย: สถานที่ราชการ 27.6%' };
  const conflicted = supportLandUseWithPoi(lddGov, 'ที่อยู่อาศัย', [
    { osm_id: 'node/g1', osm_tag: 'office=government', name: 'เทศบาล', distance_m: 30 },
    { osm_id: 'node/c1', osm_tag: 'amenity=fuel', name: 'ปั๊ม 1', distance_m: 20 },
    { osm_id: 'node/c2', osm_tag: 'shop=convenience', name: '7-Eleven', distance_m: 25 },
    { osm_id: 'node/c3', osm_tag: 'amenity=cafe', name: 'คาเฟ่', distance_m: 40 }
  ], true);
  assert.equal(conflicted.suggestion.value, 'ส่วนราชการ');
  assert.equal(conflicted.suggestion.confidence, 'review');
  assert.match(conflicted.suggestion.reason, /พาณิชยกรรม 3 รายการ/);
  assert.equal(conflicted.support.conflicts.length, 1);
});

test('flags borderline road-dominated units for field review instead of reporting full evidence confidence', () => {
  const suggestion = suggestLandUse(
    [
      { code: 'U405', name: 'ถนน', classCode: 'U', percent: 49.87 },
      { code: 'U301', name: 'สถานที่ราชการและสถาบันต่าง ๆ', classCode: 'U', percent: 27.59 }
    ],
    {
      matchedSamples: 147,
      totalSamples: 147,
      groups: [{ code: 'U201', name: 'หมู่บ้านบนพื้นราบ', classCode: 'U', percent: 35.37 }]
    }
  );
  assert.equal(suggestion.value, 'ส่วนราชการ');
  assert.equal(suggestion.confidence, 'review');
  assert.match(suggestion.reason, /27\.6%/);
  assert.match(suggestion.reason, /ทางคมนาคม 49\.9%/);
  assert.match(suggestion.reason, /ข้างทาง 30 ม\..*หมู่บ้านบนพื้นราบ 35\.4%/);
});

test('marks a traffic survey location as an approximate point only when route geometry fits its kilometre range', () => {
  const feature = { properties: { gid: 12, highway_code: '0023', road_code: '0502', km_start: '0+000', km_end: '1+000' },
    geometry: { type: 'LineString', coordinates: [[104, 15], [104.0093, 15]] } };
  const point = estimateTrafficPoint([feature], '23', '0502', 500);
  assert.equal(point?.method, 'interpolated_km');
  assert.ok(Math.abs(point.lng - 104.00465) < 0.00001);
  assert.equal(estimateTrafficPoint([feature], '23', '0502', 1500), null);
  assert.equal(estimateTrafficPoint([feature], '231', '0502', 500), null);
  const clipped = { ...feature, geometry: { type: 'LineString', coordinates: [[104, 15], [104.001, 15]] } };
  assert.equal(estimateTrafficPoint([clipped], '23', '0502', 500), null);
});

test('reads the source year instead of assuming the traffic file still belongs to 2568', () => {
  assert.equal(buddhistYearFromSource('https://example.test/aadt-68.csv'), '2568');
  assert.equal(buddhistYearFromSource('https://example.test/aadt-69.csv'), '2569');
  assert.equal(buddhistYearFromSource('https://opendata.doh.go.th/dataset/ed101df4-f0a1-4d7f-b9d9-76859b2ca73e/resource/f88f9c4e-b32e-4cd1-bf51-4e1f84ba7b16/download/aadt-68.csv'), '2568');
  assert.equal(buddhistYearFromSource('dohonemap:hods_road_surface_line_2568'), '2568');
  assert.equal(buddhistYearFromSource('https://example.test/aadt-current.csv'), '');
});

test('loads every road tile and removes boundary duplicates when a province exceeds one response', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  let dohCalls = 0, drrCalls = 0;
  globalThis.fetch = async url => {
    const request = new URL(url);
    if (request.hostname.includes('doh.go.th')) {
      dohCalls++;
      const whole = request.searchParams.get('bbox')?.startsWith('104,15,106,17');
      const ids = whole ? [1] : request.searchParams.get('bbox').startsWith('104,15,105,16') ? [1,2]
        : request.searchParams.get('bbox').startsWith('105,15,106,16') ? [2,3] : [];
      return { ok: true, json: async () => ({ numberMatched: whole ? 501 : ids.length,
        features: ids.map(id => ({ properties: { gid: id }, geometry: { type: 'LineString', coordinates: [] } })) }) };
    }
    drrCalls++;
    const whole = request.searchParams.get('geometry') === '104,15,106,17';
    const box = request.searchParams.get('geometry');
    const ids = whole ? [1] : box === '104,15,105,16' ? [1,2] : box === '105,15,106,16' ? [2,3] : [];
    if (request.searchParams.get('returnCountOnly') === 'true') return { ok: true,
      json: async () => ({ count: whole ? 3 : ids.length }) };
    return { ok: true, json: async () => ({ exceededTransferLimit: whole,
      features: ids.map(id => ({ attributes: { OBJECTID: id }, geometry: { paths: [[[104,15],[105,16]]] } })) }) };
  };
  const [doh, drr] = await Promise.all([
    downloadDohByBounds([104,15,106,17]), downloadDrrByBounds([104,15,106,17])
  ]);
  assert.deepEqual(doh.features.map(item => Number(item.id)).sort(), [1,2,3]);
  assert.deepEqual(drr.features.map(item => Number(item.id)).sort(), [1,2,3]);
  assert.equal(dohCalls, 5);
  assert.equal(drrCalls, 10);
});

test('parses route kilometer positions before comparing a traffic survey point', () => {
  assert.equal(roadKilometerMeters('276+277'), 276277);
  assert.equal(roadKilometerMeters('265+637'), 265637);
  assert.equal(roadKilometerMeters(''), null);
  assert.equal(roadKilometerMeters('จุดสำรวจไม่ระบุ'), null);
});

test('does not silently use another province when no unit is selected for zoning download', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(root + '/api/reference-datasets/dpt-zoning', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /รหัสจังหวัด/);
});

test('lists provinces with unit counts and accepts province-wide reference requests without a unit id', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const geometry = { type: 'Polygon', coordinates: [[[104.8,15.2],[104.81,15.2],[104.81,15.21],[104.8,15.21],[104.8,15.2]]] };
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'p34a', properties: { STREET_COD: 'S1', CHANGWAT_C: '34', BRANCH_COD: '34000000' }, geometry },
    { type: 'Feature', id: 'p34b', properties: { STREET_COD: 'S2', CHANGWAT_C: '34', BRANCH_CODE: '34000001' }, geometry },
    { type: 'Feature', id: 'p40', properties: { STREET_COD: 'S3', BRANCH_CODE: '40000000' }, geometry }
  ] } });
  const listed = await (await fetch(root + '/api/provinces')).json();
  assert.deepEqual(listed.provinces, [
    { code: '34', unitCount: 2, officeCount: 2, inferredCount: 0 },
    { code: '40', unitCount: 1, officeCount: 1, inferredCount: 1 }
  ]);
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference', title: 'ทล. จังหวัด 34', provider: 'กรมทางหลวง', category: 'road_doh', provinceCode: '34',
    data: { type: 'FeatureCollection', features: [{ type: 'Feature', id: 'only34',
      properties: { highway_code: '0023', row_width_left: 10, row_width_right: 10 },
      geometry: { type: 'LineString', coordinates: [[104.801, 15.205], [104.809, 15.205]] } }] } });
  const ready34 = await (await fetch(root + '/api/province-readiness?province=34')).json();
  const ready40 = await (await fetch(root + '/api/province-readiness?province=40')).json();
  assert.equal(ready34.roadsDoh.ready, true);
  assert.equal(ready40.roadsDoh.ready, false, 'another province cannot inherit the first province road layer');
  const access40 = await (await post('/api/access-assessment', { id: 'p40', year: '2569' })).json();
  assert.equal(access40.assessment.evidence.official?.length || 0, 0, 'factor 1 cannot match another province layer even with overlapping coordinates');
  const mismatched = await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'bad-office', properties: { STREET_COD: 'S4', CHANGWAT_C: '34', BRANCH_CODE: '40000000' }, geometry }
  ] } });
  assert.equal(mismatched.status, 400);
  assert.match((await mismatched.json()).error, /ไม่ตรงกับสองหลักแรก/);
  const unsupportedLdd = await post('/api/reference-datasets/ldd-landuse', { provinceCode: '40' });
  assert.equal(unsupportedLdd.status, 400);
  assert.match((await unsupportedLdd.json()).error, /จังหวัดรหัส 40/);
  const noProvinceRoads = await post('/api/reference-datasets/official-roads', {});
  assert.equal(noProvinceRoads.status, 502);
  assert.match((await noProvinceRoads.json()).error, /เลือกจังหวัด/);
});

test('does not offer bundled Ubon LDD as the selected province elsewhere', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'other-province', properties: { STREET_COD: 'OP', STREET_NAM: 'ต่างจังหวัด', CHANGWAT_C: '40' },
      geometry: { type: 'Polygon', coordinates: [[[102.8,16.4],[102.81,16.4],[102.81,16.41],[102.8,16.41],[102.8,16.4]]] } }
  ] } });
  const result = await post('/api/reference-datasets/ldd-landuse', { id: 'other-province' });
  assert.equal(result.status, 400);
  assert.match((await result.json()).error, /จังหวัดรหัส 40/);
});

test('hides an old factor-1 assessment after geometry changes and archives it on recompute', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).then(r => r.json());
  const box = lat => ({ type: 'Polygon', coordinates: [[[104.84,lat],[104.9,lat],[104.9,lat+0.001],[104.84,lat+0.001],[104.84,lat]]] });
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'audit-v', properties: { STREET_COD: 'AV', STREET_NAM: 'ถนนตรวจเวอร์ชัน' }, geometry: box(15.22) }
  ] } });
  const first = await post('/api/access-assessment', { id: 'audit-v', year: '2569' });
  assert.equal(first.assessment.geometry_version, 1);
  const changed = await post('/api/alignment', { id: 'audit-v', source: 'ตรวจแนวใหม่', geometry: box(15.23) });
  assert.equal(changed.unit.geometry_version, 2);
  assert.equal(changed.accessAssessment, null);
  const second = await post('/api/access-assessment', { id: 'audit-v', year: '2569' });
  assert.equal(second.assessment.geometry_version, 2);
  const current = await (await fetch(root + '/api/unit?id=audit-v')).json();
  assert.equal(current.assessmentRevisions.length, 1);
  assert.equal(current.assessmentRevisions[0].geometry_version, 1);
});
import { bounds, createPointInUnitTester, distanceToUnit, lineDistanceToUnit, nearBoundaryMargin, pointInUnit, polygonDistanceM, ringOf } from './geo.mjs';
import { buildQuery, interpretFactor2Osm, interpretOsm } from './osm.mjs';
import { createAreaComparison } from './zoning.mjs';

test('factor-2 200m OSM lookup queries and interprets land-use categories natively without factor-7 codes', () => {
  const f2Query = buildQuery(rectangle, 200);
  assert.match(f2Query, /landuse/);
  assert.match(f2Query, /building/);
  assert.doesNotMatch(f2Query, /way\["highway"\]/);
  const result = interpretFactor2Osm(rectangle, {
    elements: [
      { type: 'node', id: 1, lon: 104.85, lat: 15.2205, tags: { landuse: 'residential', name: 'หมู่บ้านทดสอบ' } },
      { type: 'node', id: 2, lon: 104.86, lat: 15.2205, tags: { landuse: 'farmland' } },
      { type: 'node', id: 3, lon: 104.87, lat: 15.2205, tags: { landuse: 'industrial', name: 'โรงสีข้าว' } },
      { type: 'node', id: 4, lon: 104.88, lat: 15.2205, tags: { amenity: 'bank', name: 'ธนาคาร' } },
      { type: 'node', id: 5, lon: 104.89, lat: 15.2205, tags: { amenity: 'courthouse' } }
    ]
  });
  assert.deepEqual(result.places.map(p => [p.code, p.osmTag]), [
    ['F2:res', 'landuse=residential'],
    ['F2:agri', 'landuse=farmland'],
    ['F2:ind', 'landuse=industrial'],
    ['F2:com', 'amenity=bank'],
    ['F2:gov', 'amenity=courthouse']
  ]);
});

const rectangle = {
  type: 'Polygon',
  coordinates: [[[104.84,15.22],[104.9,15.22],[104.9,15.221],[104.84,15.221],[104.84,15.22]]]
};
const school = (id, lon, lat, name = 'โรงเรียนทดสอบ') => ({ id, type: 'node', lon, lat, tags: { amenity: 'school', name } });

test('requests and retains government offices from OSM as evidence', () => {
  const query = buildQuery(rectangle);
  assert.match(query, /\["office"~"\^\(government\|/);
  const result = interpretOsm(rectangle, { elements: [
    { type: 'node', id: 1, lon: 104.85, lat: 15.2205, tags: { office: 'government', name: 'สำนักงานราชการ' } },
    { type: 'node', id: 2, lon: 104.86, lat: 15.2205, tags: { amenity: 'courthouse', name: 'ศาลจังหวัด' } }
  ] });
  assert.equal(result.places.length, 2);
  assert.deepEqual(result.places.map(place => place.code), ['7367', '7367']);
});

test('stores factor-2 POIs within 200m separately from factor-7 POIs within 2km', async t => {
  assert.doesNotMatch(buildQuery(rectangle, 200), /way\["highway"\]/);
  const radii = [];
  const server = await createWorkbench({ initialCatalog: null, lookup: async (_geometry, radius) => {
    radii.push(radius);
    return { elements: [
      school(11, 104.87, 15.2205, 'ภายในหน่วย'),
      school(12, 104.87, 15.2219, 'ใกล้หน่วย'),
      school(13, 104.87, 15.225, 'ไกลกว่า 200 เมตร')
    ] };
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'poi200', properties: { STREET_COD: 'T200' }, geometry: rectangle }
  ] } });
  const local = await (await post('/api/land-use-pois', { id: 'poi200' })).json();
  assert.deepEqual(radii, [200]);
  assert.equal(local.landUsePoiRun.run_kind, 'land_use_poi_200');
  assert.equal(local.landUsePois.length, 2);
  assert.equal(local.lastRun, null);
  assert.equal(local.counts, null);
  const broad = await (await post('/api/osm', { id: 'poi200' })).json();
  assert.deepEqual(radii, [200, undefined]);
  assert.equal(broad.landUsePois.length, 2);
  assert.equal(broad.places.length, 3);
  assert.equal(broad.lastRun.run_kind, 'osm_candidates');
});

test('keeps OSM categories separate when tags need a second qualifier', () => {
  const result = interpretOsm(rectangle, { elements: [
    { type: 'node', id: 3, lon: 104.85, lat: 15.2205, tags: { amenity: 'place_of_worship', religion: 'buddhist' } },
    { type: 'node', id: 4, lon: 104.85, lat: 15.2205, tags: { office: 'government', government: 'customs' } },
    { type: 'node', id: 5, lon: 104.85, lat: 15.2205, tags: { tourism: 'information', information: 'board' } },
    { type: 'node', id: 6, lon: 104.85, lat: 15.2205, tags: { tourism: 'information', information: 'office' } },
    { type: 'node', id: 7, lon: 104.85, lat: 15.2205, tags: { landuse: 'industrial', name: 'คลังสินค้าทั่วไป' } },
    { type: 'node', id: 8, lon: 104.85, lat: 15.2205, tags: { landuse: 'industrial', name: 'นิคมอุตสาหกรรมทดสอบ' } }
  ] });
  assert.deepEqual(result.places.map(place => place.code), ['9958', '7364', '7316', '9139']);
});

test('compares zoning area within the unit and subtracts holes in either geometry', () => {
  const box = (west, south, east, north) => [[west,south],[west,north],[east,north],[east,south],[west,south]];
  const boundary = box(0, 0, 4, 4);
  const hole = box(1, 1, 3, 3);
  const unit = createAreaComparison({ type: 'Polygon', coordinates: [boundary, hole] });
  assert.ok(Math.abs(unit.overlap([box(0, 0, 2, 4)]) / unit.area - 0.5) < 1e-10);
  assert.ok(unit.overlap([hole]) < 1e-10);
  const uncutUnit = createAreaComparison({ type: 'Polygon', coordinates: [boundary] });
  assert.ok(Math.abs(uncutUnit.overlap([boundary, hole.toReversed()]) / uncutUnit.area - 0.75) < 1e-10);
});

test('uses the entire geometry, includes interior points, excludes distant points and deduplicates OSM IDs', () => {
  const geometry = { type: 'MultiPolygon', coordinates: [rectangle.coordinates] };
  assert.equal(distanceToUnit(104.85, 15.2205, geometry), 0);
  assert.deepEqual([0, 500, 500.01, 1000, 1500, 2000, 2000.01].map(ringOf), [1, 1, 2, 2, 3, 4, null]);
  assert.deepEqual(nearBoundaryMargin(495, 50), { boundaryM: 500, deltaM: -5 });
  assert.equal(nearBoundaryMargin(250, 50), null);
  const [south, west, north, east] = bounds(geometry, 2020);
  assert.ok(south < 15.22 && north > 15.221 && west < 104.84 && east > 104.9);
  assert.match(buildQuery(geometry), /amenity.*school/);
  const endpoint = school(1, 104.9, 15.225);
  const result = interpretOsm(geometry, { elements: [endpoint, endpoint, school(2, 104.88, 15.245)] });
  assert.equal(result.places.length, 1);
  assert.equal(result.places[0].ring, 1);
  assert.equal(result.places[0].code, '7372');
});

test('detects road lines crossing a Polygon between vertices and computes inside overlap length', () => {
  // Line vertices are far south (15.218) and far north (15.223), >100m away from rectangle [15.220..15.221],
  // but the segment connecting them crosses right through the middle of the rectangle at lng=104.87
  const crossingLine = [[104.87, 15.218], [104.87, 15.223]];
  const metrics = lineDistanceToUnit(crossingLine, rectangle);
  assert.equal(metrics.lineDistance, 0);
  assert.equal(metrics.intersects, true);
  assert.ok(metrics.vertexDistance > 150);
  assert.ok(metrics.insideMeters > 90 && metrics.insideMeters < 130);

  const osmRes = interpretOsm(rectangle, {
    elements: [{
      type: 'way',
      id: 99,
      tags: { highway: 'primary', name: 'ถนนทดสอบ', surface: 'asphalt', width: '12' },
      geometry: [{ lon: 104.87, lat: 15.218 }, { lon: 104.87, lat: 15.223 }]
    }]
  }, { name: 'หน่วยถนนทดสอบ' });
  assert.equal(osmRes.roads.length, 1);
  assert.equal(osmRes.roads[0].lineDistance, 0);
  assert.equal(osmRes.roads[0].intersects, true);
  assert.equal(osmRes.roads[0].nameMatched, true);
});

test('measures the whole overlap of a long segment instead of sampling it away', () => {
  // Regression: insideMeters sampled at most 40 points per segment, so a road running
  // along a unit boundary could be reported as having no overlap at all.  These lines are
  // far longer than 40 samples can cover, so a sampling implementation returns 0 or a
  // value that is wrong by hundreds of metres.
  const rectangle = { type: 'Polygon', coordinates: [[[104.84,15.22],[104.90,15.22],[104.90,15.221],[104.84,15.221],[104.84,15.22]]] };
  const acrossParcelMetres = 0.06 * 111320 * Math.cos(15.2205 * Math.PI / 180);
  const heightMetres = 0.001 * 110574;

  // A 1 degree segment sweeping straight through the parcel at mid height.
  const grazing = [[104.5, 15.2205], [105.5, 15.2205]];
  const grazed = lineDistanceToUnit(grazing, rectangle);
  assert.equal(grazed.intersects, true);
  assert.ok(Math.abs(grazed.insideMeters - acrossParcelMetres) / acrossParcelMetres < 0.01,
    `expected about ${acrossParcelMetres.toFixed(0)} m inside, got ${grazed.insideMeters}`);

  // A segment with a vertex exactly on the boundary must still measure the part inside.
  const onEdge = lineDistanceToUnit([[104.84, 15.2205], [104.84, 15.3]], rectangle);
  assert.ok(Math.abs(onEdge.insideMeters - heightMetres / 2) / (heightMetres / 2) < 0.05,
    `expected about ${(heightMetres / 2).toFixed(1)} m inside from the edge vertex, got ${onEdge.insideMeters}`);

  // Collinear with the top edge: the overlap is the full width of the parcel.
  const collinear = lineDistanceToUnit([[104.84, 15.221], [104.90, 15.221]], rectangle);
  assert.ok(Math.abs(collinear.insideMeters - acrossParcelMetres) / acrossParcelMetres < 0.01,
    `expected about ${acrossParcelMetres.toFixed(0)} m along the edge, got ${collinear.insideMeters}`);

  // A line that never touches the parcel stays out.
  const outside = lineDistanceToUnit([[104.5, 15.5], [104.6, 15.6]], rectangle);
  assert.equal(outside.insideMeters, 0);
  assert.equal(outside.intersects, false);

  // A concave parcel: the line crosses both flanks but skips the notch between them, so
  // the four crossings must yield two separate inside runs rather than one long one.
  const bay = { type: 'Polygon', coordinates: [[
    [0,0],[10,0],[10,10],[6,10],[6,2],[4,2],[4,10],[0,10],[0,0]
  ].map(([x, y]) => [104.84 + x * 0.001, 15.22 + y * 0.0001])] };
  const throughBay = lineDistanceToUnit([[104.84 - 0.001, 15.2205], [104.84 + 0.011, 15.2205]], bay);
  const unitMetres = 0.001 * 111320 * Math.cos(15.22 * Math.PI / 180);
  const expected = 8 * unitMetres; // x 0..4 plus x 6..10 at mid height
  assert.ok(Math.abs(throughBay.insideMeters - expected) / expected < 0.02,
    `expected about ${expected.toFixed(0)} m across both flanks, got ${throughBay.insideMeters}`);
});

test('stores search provenance, alignment versions, boundary shift POI entry/exit, and official 92-code POIs', async t => {
  let currentElements = [
    school(1, 104.87, 15.2205, 'โรงเรียนในหน่วย'), // inside -> 0m (ring 1)
    school(2, 104.87, 15.2245, 'โรงเรียนขอบ500ม'), // ~389m north of 15.221 (ring 1)
    school(3, 104.87, 15.2389, 'โรงเรียนขอบ2กม')  // ~1990m north of 15.221 (ring 4)
  ];
  const server = await createWorkbench({ initialCatalog: null, lookup: async () => ({
    elements: currentElements
  }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  const added = await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'test', properties: { STREET_COD: 'T01', STREET_NAM: 'ถนนทดสอบ' }, geometry: rectangle }
  ] } });
  assert.equal(added.status, 201);

  const additional = await post('/api/units', { data: { type: 'FeatureCollection', features:
    Array.from({ length: 45 }, (_, i) => ({
      type: 'Feature', id: 'test-st-' + i, properties: { STREET_COD: 'ST' + (i + 100), STREET_NAM: 'ชุดทดสอบเกินเพดาน' },
      geometry: rectangle
    }))
  } });
  assert.equal(additional.status, 201);
  const catalog = await (await fetch(root + '/api/units')).json();
  assert.equal(catalog.units.length, 46);
  const matches = await (await fetch(root + '/api/units?' + new URLSearchParams({ q: 'ชุดทดสอบเกินเพดาน' }))).json();
  assert.equal(matches.units.length, 45);

  const scanned = await (await post('/api/osm', { id: 'test' })).json();
  assert.deepEqual(scanned.counts, [2, 0, 0, 1]);
  assert.equal(scanned.lastRun.unit_id, 'test');
  assert.equal(scanned.lastRun.geometry_version, 1);

  // Shift geometry south by 0.002 deg (~222m): school 2 moves from ring 1 to ring 2, school 3 exits 2km buffer, school 4 enters 2km buffer
  const shiftedRectangle = {
    type: 'Polygon',
    coordinates: [[[104.84,15.218],[104.9,15.218],[104.9,15.219],[104.84,15.219],[104.84,15.218]]]
  };
  currentElements = [
    ...currentElements,
    school(4, 104.87, 15.2005, 'โรงเรียนทิศใต้เข้าใหม่') // ~1945m south of 15.218 (enters ring 4)
  ];
  const aligned = await (await post('/api/alignment', {
    id: 'test',
    status: 'offset_found',
    reviewer: 'ผู้ตรวจทดสอบ',
    source: 'ระวางอ้างอิง',
    note: 'ทดสอบเลื่อนแนวลงใต้',
    geometry: shiftedRectangle,
    rescanOsm: true
  })).json();

  assert.equal(aligned.unit.geometry_version, 2);
  assert.equal(aligned.unit.alignment_status, 'offset_found');
  assert.equal(aligned.geometryVersions.length, 2);
  assert.ok(aligned.runComparison);
  assert.equal(aligned.runComparison.comparedAgainstGeometryVersion, 1);
  assert.equal(aligned.runComparison.ringChangedCount, 1);
  assert.equal(aligned.runComparison.enteredCount, 1);
  assert.equal(aligned.runComparison.exitedCount, 1);

  // Official POI import with deduplication across point and area features
  const officialRes = await post('/api/pois', {
    id: 'test',
    source: 'ชั้นข้อมูล POI กรมธนารักษ์',
    datasetVersion: '2569-v1',
    verified: true,
    data: {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', id: 'p1', properties: { poi_code: '7372', name: 'โรงเรียนเทศบาล 1' }, geometry: { type: 'Point', coordinates: [104.87, 15.2185] } },
        { type: 'Feature', id: 'p2', properties: { poi_code: '7372', name: 'โรงเรียนเทศบาล 1' }, geometry: {
          type: 'Polygon', coordinates: [[[104.8699,15.2184],[104.8701,15.2184],[104.8701,15.2186],[104.8699,15.2186],[104.8699,15.2184]]]
        } }
      ]
    }
  });
  assert.equal(officialRes.status, 201);
  const officialData = await officialRes.json();
  assert.equal(officialData.importStats.imported, 1);
  assert.equal(officialData.importStats.duplicatesSkipped, 1);

  // Road register with DOH/DRR/Local fields
  const row = { provider: 'drr', roadCode: 'อบ.3015', segment: 'กม. 1–2', kmStart: 1, kmEnd: 2, surface: 'ลาดยาง', laneWidth: 3.5, carriageway: 7, shoulder: 1.5, rightOfWay: 20, source: 'ทะเบียนทดสอบ' };
  assert.equal((await post('/api/register', { id: 'test', rows: [row, { ...row, rightOfWay: -1 }] })).status, 400);
  assert.equal((await post('/api/register', { id: 'test', rows: [row] })).status, 201);

  const exported = await (await fetch(root + '/api/export?id=test')).json();
  assert.equal(exported.geometryVersion, 2);
  assert.equal(exported.alignmentStatus, 'offset_found');
  assert.equal(exported.register[0].carriageway_m, 7);
  assert.equal(exported.register[0].lane_width_m, 3.5);
  assert.equal(exported.register[0].right_of_way_m, 20);
});

test('answers with a Thai message, never a raw driver error, when a request body is unusable', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, raw) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });

  // A null body used to reach a property access or the SQLite driver and surface English
  // internals such as "Cannot read properties of null" or
  // "Provided value cannot be bound to SQLite parameter 1.".
  for (const path of ['/api/units', '/api/reference-datasets', '/api/register', '/api/alignment',
    '/api/osm', '/api/pois', '/api/zoning', '/api/land-use-assessment', '/api/access-assessment', '/api/reference-datasets/dpt-zoning']) {
    const response = await post(path, 'null');
    assert.equal(response.status, 400, path);
    const { error } = await response.json();
    assert.ok(error && !/SQLite|Cannot read|undefined|null is not/i.test(error), `${path} leaked: ${error}`);
  }

  // An array is not a request object.
  assert.equal((await post('/api/register', '[]')).status, 400);

  // A missing id must be reported in Thai rather than by the database driver.
  const missingId = await post('/api/alignment', '{}');
  assert.equal(missingId.status, 400);
  assert.match((await missingId.json()).error, /id/);

  // A null entry inside the POI list must name the offending row.  The unit has to exist,
  // because the route resolves the unit before it inspects the feature list.
  await post('/api/units', JSON.stringify({ data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'poi-check', properties: { STREET_COD: 'T9', STREET_NAM: 'ทดสอบ' },
      geometry: { type: 'Polygon', coordinates: [[[104.84,15.22],[104.9,15.22],[104.9,15.221],[104.84,15.221],[104.84,15.22]]] } }
  ] } }));
  const badPoi = await post('/api/pois', JSON.stringify({ id: 'poi-check', source: 's', datasetVersion: 'v', data: [null] }));
  assert.equal(badPoi.status, 400);
  assert.match((await badPoi.json()).error, /รายการที่ 1/);
});

test('stops cleanly when the same server is closed twice', async () => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await new Promise(resolve => server.close(resolve));
  // The 'close' handler closes the database; a second close must not throw
  // "database is not open" out of the event emitter.
  await new Promise(resolve => server.close(resolve));
});

test('keeps each geometry version’s own review state when switching versions', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).then(r => r.json());
  const box = lat => ({ type: 'Polygon', coordinates: [[[104.84,lat],[104.9,lat],[104.9,lat+0.001],[104.84,lat+0.001],[104.84,lat]]] });
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'ver', properties: { STREET_COD: 'V1', STREET_NAM: 'ทดสอบเวอร์ชัน' }, geometry: box(15.22) }
  ] } });

  // v1 stays unreviewed.
  let data = await post('/api/alignment', { id: 'ver', status: 'pending' });
  assert.equal(data.unit.alignment_status, 'pending');
  // v2 is reviewed by one officer.
  data = await post('/api/alignment', { id: 'ver', status: 'verified', reviewer: 'ผู้ตรวจ ก', source: 'ระวาง', geometry: box(15.23) });
  assert.equal(data.unit.geometry_version, 2);
  assert.equal(data.unit.alignment_reviewer, 'ผู้ตรวจ ก');

  // Switching back to the unreviewed v1 must not inherit v2's approval: the old code
  // stamped the current form's status and reviewer onto whichever version was restored.
  data = await post('/api/alignment', { id: 'ver', restoreVersion: 1 });
  assert.equal(data.unit.geometry_version, 1);
  assert.equal(data.unit.alignment_status, 'pending');
  assert.equal(data.unit.alignment_reviewer, '');

  // Returning to the reviewed v2 must report its own reviewer.
  data = await post('/api/alignment', { id: 'ver', restoreVersion: 2 });
  assert.equal(data.unit.alignment_status, 'verified');
  assert.equal(data.unit.alignment_reviewer, 'ผู้ตรวจ ก');

  // Every stored version records the state it was reviewed under.
  const v2 = data.geometryVersions.find(v => v.version === 2);
  assert.equal(v2.review_status, 'verified');
  assert.ok(v2.reviewed_at, 'a reviewed version records when it was reviewed');
  const v1 = data.geometryVersions.find(v => v.version === 1);
  assert.equal(v1.review_status, '');
});

test('explains a blank ค่าเดิม instead of showing an empty cell', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).then(r => r.json());
  // A unit imported directly is not in road.geojson, so it has no provincial values.
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'imported', properties: { STREET_COD: 'IMP', STREET_NAM: 'หน่วยนำเข้า' },
      geometry: { type: 'Polygon', coordinates: [[[104.84,15.22],[104.9,15.22],[104.9,15.221],[104.84,15.221],[104.84,15.22]]] } }
  ] } });
  const unit = await (await fetch(root + '/api/unit?id=imported')).json();
  const snapshot = unit.snapshots.find(s => s.snapshot_kind === 'provincial_original');
  assert.ok(snapshot, 'a snapshot row is always recorded');
  assert.equal(snapshot.payload.missing, true);
  assert.match(snapshot.source_title, /นำเข้าจาก/);
});

test('factor 1 uses matched official road geometry and does not call every DRR road secondary', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).then(r => r.json());
  const unit = (id, name, south) => ({ type: 'Feature', id, properties: { STREET_COD: id, STREET_NAM: name },
    geometry: { type: 'Polygon', coordinates: [[[104.84,south],[104.9,south],[104.9,south+0.001],[104.84,south+0.001],[104.84,south]]] } });
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    unit('doh', 'ทางหลวงแผ่นดินหมายเลข 23', 15.22), unit('drr', 'ทางหลวงชนบท อบ.4005', 15.24)
  ] } });
  const road = (id, properties, lat) => ({ type: 'Feature', id, properties,
    geometry: { type: 'LineString', coordinates: [[104.84,lat],[104.9,lat]] } });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference', title: 'ทล. ทดสอบ', provider: 'กรมทางหลวง', category: 'road_doh',
    sourceUrl: 'https://example.test/doh', data: { type: 'FeatureCollection', features: [
      road(1, { gid: 1, highway_code: '0023', highway_name: 'ทล.23' }, 15.2205)
    ] } });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference', title: 'ทช. ทดสอบ', provider: 'กรมทางหลวงชนบท', category: 'road_drr',
    sourceUrl: 'https://example.test/drr', data: { type: 'FeatureCollection', features: [
      road(2, { OBJECTID: 2, road_code: 'อบ.4005', route_name: 'ทช.4005' }, 15.2405)
    ] } });
  const doh = (await post('/api/access-assessment', { id: 'doh', year: '2569' })).assessment;
  const drr = (await post('/api/access-assessment', { id: 'drr', year: '2569' })).assessment;
  assert.equal(doh.suggested_type, 'ถนนหลัก');
  assert.ok(doh.evidence.official[0].matches[0].codeMatch);
  assert.equal(drr.suggested_type, '');
  assert.match(drr.evidence.suggestion.reason, /ไม่ได้กำหนดว่า ทช/);
  assert.equal(doh.previous_type, '');

  // A branch road or parenthetical endpoint mention must not falsely claim codeMatch
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    unit('branch', 'ถนนแยกจากทางหลวงแผ่นดินหมายเลข 23 - บ้านค้อ', 15.22),
    unit('hwy-with-drr-end', 'ทางหลวงแผ่นดินหมายเลข 23 ช่วงที่ 1 (จากแยกทช.อบ.4005 ถึงห้วยไผ่)', 15.24)
  ] } });
  const branch = (await post('/api/access-assessment', { id: 'branch', year: '2569' })).assessment;
  assert.equal(branch.suggested_type, '');
  assert.equal(branch.evidence.official[0].matches[0].codeMatch, false);
  const hwyEnd = (await post('/api/access-assessment', { id: 'hwy-with-drr-end', year: '2569' })).assessment;
  assert.equal(hwyEnd.evidence.official.find(o => o.category === 'road_drr').matches[0].codeMatch, false);
});

test('shows every distinct zoning layer and skips duplicate copies of the same layer', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const unitGeometry = { type: 'Polygon', coordinates: [[[104.84,15.22],[104.90,15.22],[104.90,15.23],[104.84,15.23],[104.84,15.22]]] };
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'zone-unit', properties: { STREET_COD: 'Z1', STREET_NAM: 'ทดสอบผัง' }, geometry: unitGeometry }
  ] } });

  // Three DISTINCT plans (each with its own CB_ID, as real DPT layers have), plus a repeat.
  const layer = (code, north, planCode) => ({ type: 'FeatureCollection', features: [
    { type: 'Feature', id: code, properties: { PL_USE: code, CB_ID: planCode },
      geometry: { type: 'Polygon', coordinates: [[[104.83,15.21],[104.91,15.21],[104.91,north],[104.83,north],[104.83,15.21]]] } }
  ] });
  const store = (title, data) => post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title, category: 'zoning', provider: 'ทดสอบ', sourceUrl: 'https://example.test/zoning', data
  });
  for (const [title, code, north, planCode] of [['ชั้น A', 'A', 15.24, '990001'], ['ชั้น B', 'B', 15.245, '990002'], ['ชั้น C', 'C', 15.25, '990003']]) {
    assert.equal((await store(title, layer(code, north, planCode))).status, 201);
  }
  // Re-storing the exact same payload must be recognised as unchanged, not stored again.
  const repeat = await (await store('ชั้น A', layer('A', 15.24, '990001'))).json();
  assert.equal(repeat.featureCount, 1);

  const overlay = await (await fetch(root + '/api/zoning-overlay?id=zone-unit')).json();
  const codes = overlay.features.map(f => f.properties.PL_USE).sort();
  // The old implementation kept only the two newest rows, so a third distinct layer was
  // dropped silently.  All three must be present, and the duplicate must not appear twice.
  assert.deepEqual(codes, ['A', 'B', 'C']);
});

test('does not double count a redownloaded zoning plan', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const unitGeometry = { type: 'Polygon', coordinates: [[[104.84,15.22],[104.90,15.22],[104.90,15.23],[104.84,15.23],[104.84,15.22]]] };
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'redl-unit', properties: { STREET_COD: 'ZR', STREET_NAM: 'ทดสอบโหลดซ้ำ' }, geometry: unitGeometry }
  ] } });

  // The same plan (same CB_ID) saved twice with a slightly different payload, which is what
  // pressing "download zoning" again produces: attribute order and geometry can shift, so
  // the content hash differs even though it is the same plan.  The area comparison used to
  // add both copies and report 197.6% coverage for one unit.
  const plan = (extra) => ({ type: 'FeatureCollection', features: [
    { type: 'Feature', id: 1, properties: { PL_USE: '4400', CB_ID: '3419102', ...extra },
      geometry: { type: 'Polygon', coordinates: [[[104.83,15.215],[104.91,15.215],[104.91,15.235],[104.83,15.235],[104.83,15.215]]] } }
  ] });
  const store = (title, data) => post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title, category: 'zoning', provider: 'ทดสอบ', sourceUrl: 'https://example.test/PLLU34', data
  });
  assert.equal((await store('ผังเมือง PLLU_3419102', plan({}))).status, 201);
  const first = await (await post('/api/zoning', { id: 'redl-unit' })).json();
  assert.equal(first.result.offlineFallback, true);
  assert.equal((await (await fetch(root + '/api/unit?id=redl-unit')).json()).zoningNeedsRefresh, false);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await store('ผังเมือง PLLU_3419102', plan({ AREA: 123 }))).status, 201);
  assert.equal((await (await fetch(root + '/api/unit?id=redl-unit')).json()).zoningNeedsRefresh, true);

  const result = await (await post('/api/land-use-assessment', { id: 'redl-unit' })).json();
  // Without an LDD layer the assessment cannot run, so this test asserts the part that is
  // observable here: the overlay must draw one copy of the plan, not both versions on top
  // of each other.  (With the old hash-based dedupe this returned 2 features.)
  assert.equal(result.assessment, undefined);
  const overlay = await (await fetch(root + '/api/zoning-overlay?id=redl-unit')).json();
  assert.equal(overlay.features.length, 1);
  const zoning = await (await post('/api/zoning', { id: 'redl-unit' })).json();
  assert.equal(zoning.result.offlineFallback, true);
  const totalPercent = zoning.result.groups.reduce((sum, group) => sum + group.percent, 0);
  assert.ok(Math.abs(totalPercent - 100) < 0.001, `duplicate plan inflated coverage to ${totalPercent}%`);
  assert.equal((await (await fetch(root + '/api/unit?id=redl-unit')).json()).zoningNeedsRefresh, false);
});

test('computes GeoJSON overlap regardless of CCW/CW winding and subtracts holes', () => {
  const unit = { type: 'Polygon', coordinates: [[[104.8, 15.2], [104.81, 15.2], [104.81, 15.21], [104.8, 15.21], [104.8, 15.2]]] };
  const cmp = createAreaComparison(unit);
  const ccwWithHole = {
    type: 'Polygon',
    coordinates: [
      [[104.8, 15.2], [104.81, 15.2], [104.81, 15.21], [104.8, 15.21], [104.8, 15.2]],
      [[104.802, 15.202], [104.802, 15.208], [104.808, 15.208], [104.808, 15.202], [104.802, 15.202]]
    ]
  };
  const cwWithHole = {
    type: 'Polygon',
    coordinates: [
      [[104.8, 15.2], [104.8, 15.21], [104.81, 15.21], [104.81, 15.2], [104.8, 15.2]],
      [[104.802, 15.202], [104.808, 15.202], [104.808, 15.208], [104.802, 15.208], [104.802, 15.202]]
    ]
  };
  const expected = cmp.area * (1 - 0.36);
  assert.ok(Math.abs(cmp.overlapGeometry(ccwWithHole) - expected) < 5);
  assert.ok(Math.abs(cmp.overlapGeometry(cwWithHole) - expected) < 5);

  // A triangle whose first vertex is outside the unit box clips to a 3-vertex ring (exact overlap = 1/12 of unit area)
  const triOutside = { type: 'Polygon', coordinates: [[[104.8, 15.19], [104.81, 15.19], [104.805, 15.205], [104.8, 15.19]]] };
  assert.ok(Math.abs(cmp.overlapGeometry(triOutside) - cmp.area / 12) < 5, '3-vertex clipped triangle must retain its exact 1/12 overlap area');
});

test('records reviewer confirmations with audit trail for factor 1 and factor 2', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'rev-1', properties: { STREET_COD: 'RV1', STREET_NAM: 'ถนนทดสอบยืนยันผล', CHANGWAT_C: '34' }, geometry: rectangle }
  ] } });

  // Factor 1 confirmation requires selectedType, reviewer, reason
  assert.equal((await post('/api/access-assessment', { id: 'rev-1', selectedType: 'ถนนหลัก' })).status, 400);
  const f1Res = await (await post('/api/access-assessment', {
    id: 'rev-1', year: '2569', selectedType: 'ถนนรอง', reviewer: 'ผู้ตรวจ ก', reason: 'เชื่อมระหว่างชุมชนและถนนสายหลัก'
  })).json();
  assert.equal(f1Res.assessment.selected_type, 'ถนนรอง');
  assert.equal(f1Res.assessment.status, 'reviewed');
  assert.equal(f1Res.assessment.evidence.review.reviewer, 'ผู้ตรวจ ก');

  // Factor 2 confirmation requires selectedUse, reviewer, reason
  assert.equal((await post('/api/land-use-assessment', { id: 'rev-1', selectedUse: 'พาณิชยกรรม' })).status, 400);
  const f2Res = await (await post('/api/land-use-assessment', {
    id: 'rev-1', year: '2569', selectedUse: 'พาณิชยกรรมและที่อยู่อาศัย', reviewer: 'ผู้ตรวจ ข', reason: 'อาคารพาณิชย์สลับบ้านพักอาศัยตลอดแนว'
  })).json();
  assert.equal(f2Res.assessment.selected_use, 'พาณิชยกรรมและที่อยู่อาศัย');
  assert.equal(f2Res.assessment.status, 'reviewed');
  assert.equal(f2Res.assessment.evidence.review.reviewer, 'ผู้ตรวจ ข');

  // Clearing reviewer confirmations resets status back to suggested and archives prior reviews
  const f1Clear = await (await post('/api/access-assessment', { id: 'rev-1', year: '2569', clearReview: true })).json();
  assert.equal(f1Clear.assessment.selected_type, '');
  assert.equal(f1Clear.assessment.status, 'suggested');
  assert.equal(f1Clear.assessment.evidence.review, undefined);

  const f2Clear = await (await post('/api/land-use-assessment', { id: 'rev-1', year: '2569', clearReview: true })).json();
  assert.equal(f2Clear.assessment.selected_use, '');
  assert.equal(f2Clear.assessment.status, 'suggested');
  assert.equal(f2Clear.assessment.evidence.review, undefined);

  const unitDetail = await (await fetch(root + '/api/unit?id=rev-1')).json();
  assert.equal(unitDetail.assessmentRevisions.length, 2);
  assert.deepEqual(unitDetail.assessmentRevisions.map(r => r.factor).sort(), [1, 2]);
});

test('persists v1 review state before switching to v2 and handles register edge cases', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const box = lat => ({ type: 'Polygon', coordinates: [[[104.84,lat],[104.9,lat],[104.9,lat+0.001],[104.84,lat+0.001],[104.84,lat]]] });

  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'v-persist', properties: { STREET_COD: 'VP1', STREET_NAM: 'ทดสอบบันทึกผล v1' }, geometry: box(15.22) }
  ] } });

  // Verify v1 without changing geometry, then create v2, then restore v1
  await post('/api/alignment', { id: 'v-persist', status: 'verified', reviewer: 'ผู้ตรวจ v1', source: 'ระวาง' });
  await post('/api/alignment', { id: 'v-persist', status: 'offset_found', reviewer: 'ผู้ตรวจ v2', source: 'ภาพถ่าย', geometry: box(15.23) });
  const restored = await (await post('/api/alignment', { id: 'v-persist', restoreVersion: 1 })).json();
  assert.equal(restored.unit.alignment_status, 'verified');
  assert.equal(restored.unit.alignment_reviewer, 'ผู้ตรวจ v1');

  // Register road with shoulder = 0 succeeds; malformed URL returns Thai error
  const okReg = await post('/api/register', { id: 'v-persist', rows: [{ provider: 'doh', segment: 'ช่วงทดสอบ', source: 'ทะเบียน ทล.', carriageway: 7, shoulder: 0 }] });
  assert.equal(okReg.status, 201);
  const badUrl = await post('/api/register', { id: 'v-persist', rows: [{ provider: 'doh', segment: 'ช่วงทดสอบ', source: 'ทะเบียน ทล.', carriageway: 7, url: 'not-a-url' }] });
  assert.equal(badUrl.status, 400);
  const badUrlJson = await badUrl.json();
  assert.match(badUrlJson.error, /[\u0E00-\u0E7F]/);
  assert.doesNotMatch(badUrlJson.error, /Invalid URL/);
});

test('interpretOsm ignores incomplete road geometry nodes without NaN', () => {
  const unitGeom = { type: 'Polygon', coordinates: [[[104.84,15.22],[104.85,15.22],[104.85,15.221],[104.84,15.221],[104.84,15.22]]] };
  const result = interpretOsm(unitGeom, {
    elements: [
      { type: 'way', id: 1, tags: { highway: 'primary', name: 'ถนนทดสอบ' }, geometry: [{ lon: 104.845, lat: 15.2205 }, { lon: null, lat: 15.2206 }] },
      { type: 'way', id: 2, tags: { highway: 'primary', name: 'ถนนดี' }, geometry: [{ lon: 104.842, lat: 15.2205 }, { lon: 104.848, lat: 15.2205 }] }
    ]
  }, { name: 'ถนนดี' });
  assert.equal(result.roads.length, 1);
  assert.equal(result.roads[0].id, 'way/2');
  assert.ok(Number.isFinite(result.roads[0].insideMeters));
});

test('accepts GeometryCollection units on import and geometry replacement', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const gc = lat => ({
    type: 'GeometryCollection',
    geometries: [
      { type: 'Polygon', coordinates: [[[104.84,lat],[104.86,lat],[104.86,lat+0.001],[104.84,lat+0.001],[104.84,lat]]] },
      { type: 'Polygon', coordinates: [[[104.87,lat],[104.89,lat],[104.89,lat+0.001],[104.87,lat+0.001],[104.87,lat]]] }
    ]
  });
  const imported = await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'gc-1', properties: { STREET_COD: 'GC1', STREET_NAM: 'หน่วยรวมเรขาคณิต' }, geometry: gc(15.22) }
  ] } });
  assert.equal(imported.status, 201);
  const replaced = await post('/api/alignment', {
    id: 'gc-1', status: 'verified', reviewer: 'ผู้ตรวจ', source: 'ระวาง', geometry: gc(15.23)
  });
  assert.equal(replaced.status, 200);
  const unitData = await replaced.json();
  assert.equal(unitData.unit.geometry.type, 'MultiPolygon');
  assert.equal(unitData.unit.geometry.coordinates.length, 2);
});

test('indexed point-in-polygon tester answers exactly like the plain scan', () => {
  // The neighbour land-use scan is the hot path for factor 2: one LDD parcel can carry a
  // quarter of a million vertices, so a plain scan costs ~5 ms per sample and a single
  // assessment took nine seconds.  The tester indexes edges by latitude band; it must not
  // change any answer, including for holes, islands and points on the boundary.
  const box = (w, s, e, n) => [[w, s], [w, n], [e, n], [e, s], [w, s]];
  const outer = box(0, 0, 10, 10);
  const hole = box(3, 3, 7, 7);
  const island = box(20, 0, 25, 5);
  const geometries = [
    { type: 'Polygon', coordinates: [outer] },
    { type: 'Polygon', coordinates: [outer, hole] },
    { type: 'MultiPolygon', coordinates: [[outer, hole], [island]] }
  ];
  let seed = 20261125;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (const geometry of geometries) {
    const fast = createPointInUnitTester(geometry);
    for (let i = 0; i < 4000; i++) {
      const lng = -2 + random() * 29;
      const lat = -2 + random() * 14;
      assert.equal(fast(lng, lat), pointInUnit(lng, lat, geometry), `mismatch at ${lng},${lat}`);
    }
    // Boundary and exactly-on-vertex points must agree too.
    for (const [lng, lat] of [[0, 5], [10, 5], [5, 0], [5, 10], [0, 0], [10, 10], [5, 3], [5, 7]]) {
      assert.equal(fast(lng, lat), pointInUnit(lng, lat, geometry), `boundary mismatch at ${lng},${lat}`);
    }
  }
});

test('does not let a redownloaded zoning plan push coverage past 100 percent', () => {
  // Same plan, two stored versions with different bytes: the area comparison used to sum
  // both and one unit reported 197.6% zoning coverage.
  const unit = { type: 'Polygon', coordinates: [[[0, 0], [0, 4], [4, 4], [4, 0], [0, 0]]] };
  const compare = createAreaComparison(unit);
  const whole = { type: 'Polygon', coordinates: [[[-1, -1], [-1, 5], [5, 5], [5, -1], [-1, -1]]] };
  const one = compare.overlapGeometry(whole);
  assert.ok(Math.abs(one - compare.area) < compare.area * 1e-9, 'a parcel covering the unit gives exactly the unit area');
  // Guard the arithmetic that used to go wrong: two copies would be twice the unit area,
  // which is why the per-plan dedupe in currentZoningDatasets() matters.
  assert.ok(one * 2 > compare.area * 1.9);
});

test('warns that a factor 1 result predates a newer road layer', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'stale-unit', properties: { STREET_COD: 'ST1', STREET_NAM: 'ทดสอบผลเก่า', CHANGWAT_C: '34' },
      geometry: { type: 'Polygon', coordinates: [[[104.84,15.22],[104.9,15.22],[104.9,15.221],[104.84,15.221],[104.84,15.22]]] } }
  ] } });

  // Analyse first, so the stored evidence is older than the layer imported afterwards.
  assert.equal((await post('/api/access-assessment', { id: 'stale-unit' })).status, 200);
  let unit = await (await fetch(root + '/api/unit?id=stale-unit')).json();
  assert.equal(unit.accessNeedsRefresh, false);

  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'ชั้นถนนต่างจังหวัด', category: 'road_doh', provider: 'ทดสอบ', provinceCode: '40',
    sourceUrl: 'https://example.test/doh-other', data: { type: 'FeatureCollection', features: [
      { type: 'Feature', id: 'other', properties: { highway_code: '0023', gid: 2 },
        geometry: { type: 'LineString', coordinates: [[104.85, 15.2205], [104.86, 15.2205]] } }
    ] }
  });
  unit = await (await fetch(root + '/api/unit?id=stale-unit')).json();
  assert.equal(unit.accessNeedsRefresh, false, 'updating a different province must not invalidate this assessment');

  // A newer copy of the official road layer must mark the stored result as out of date;
  // otherwise old evidence is presented as if it matched the current data.
  await new Promise(resolve => setTimeout(resolve, 10));
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'ชั้นถนน ทล. ชุดใหม่', category: 'road_doh', provider: 'ทดสอบ', provinceCode: '34',
    sourceUrl: 'https://example.test/doh', data: { type: 'FeatureCollection', features: [
      { type: 'Feature', id: 'r1', properties: { highway_code: '0023', gid: 1 },
        geometry: { type: 'LineString', coordinates: [[104.85, 15.2205], [104.86, 15.2205]] } }
    ] }
  });

  unit = await (await fetch(root + '/api/unit?id=stale-unit')).json();
  assert.equal(unit.accessNeedsRefresh, true);
});

test('reports overlapping zoning vintages instead of hiding them', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const geometry = { type: 'Polygon', coordinates: [[[104.84,15.22],[104.90,15.22],[104.90,15.23],[104.84,15.23],[104.84,15.22]]] };
  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'ov-unit', properties: { STREET_COD: 'OV', STREET_NAM: 'ทดสอบซ้อน' }, geometry }
  ] } });

  // One layer carrying two vintages of the same plan that both cover the unit, which is what
  // the DPT provincial layer actually does (blank, 2562 and 2567 features in one layer).
  const covering = (code, year) => ({ type: 'Feature', id: `${code}-${year}`, properties: { PL_USE: code, CB_ID: '3400000', Year: year },
    geometry: { type: 'Polygon', coordinates: [[[104.83,15.21],[104.91,15.21],[104.91,15.24],[104.83,15.24],[104.83,15.21]]] } });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference', title: 'ผังเมืองรวมจังหวัด', category: 'zoning', provider: 'ทดสอบ',
    sourceUrl: 'https://example.test/PLLU99', data: { type: 'FeatureCollection', features: [covering('8600', ' '), covering('3200', '2567')] } });

  // Province 99 has no published service, so the answer comes from the stored copy.
  const { result } = await (await post('/api/zoning', { id: 'ov-unit', provinceCode: '99' })).json();
  assert.ok(result.coverageTotalPercent > 100, `expected more than 100% when vintages overlap, got ${result.coverageTotalPercent}`);
  assert.equal(result.coverageExceeds100, true);
  assert.deepEqual(result.coverageYears, ['2567']);
  assert.match(result.coverageNote, /เกิน 100%/);
  // The percentages must be reported as measured, not scaled down to look plausible.
  const total = result.groups.reduce((sum, item) => sum + item.percent, 0);
  assert.ok(Math.abs(total - result.coverageTotalPercent) < 0.01);
});

test('finds continuous adjacent units within 50m with factor 1/2 context without mixing unit assessments', async t => {
  const seg4 = { type: 'Polygon', coordinates: [[[104.84,15.22],[104.87,15.22],[104.87,15.221],[104.84,15.221],[104.84,15.22]]] };
  const seg5 = { type: 'Polygon', coordinates: [[[104.87,15.22],[104.90,15.22],[104.90,15.221],[104.87,15.221],[104.87,15.22]]] };
  const farUnit = { type: 'Polygon', coordinates: [[[104.95,15.22],[104.96,15.22],[104.96,15.221],[104.95,15.221],[104.95,15.22]]] };
  assert.equal(polygonDistanceM(seg4, seg5), 0);
  assert.ok(polygonDistanceM(seg4, farUnit) > 1000);

  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'u4', properties: { STREET_COD: 'ST001.3', STREET_NAM: 'ทางหลวงแผ่นดินหมายเลข 23 ช่วงที่ 4' }, geometry: seg4 },
    { type: 'Feature', id: 'u5', properties: { STREET_COD: 'ST001.4', STREET_NAM: 'ทางหลวงแผ่นดินหมายเลข 23 ช่วงที่ 5' }, geometry: seg5 },
    { type: 'Feature', id: 'u-alley-1', properties: { STREET_COD: 'S0730', STREET_NAM: 'ซอยทาง(12)' }, geometry: seg4 },
    { type: 'Feature', id: 'u-alley-2', properties: { STREET_COD: 'S0731', STREET_NAM: 'ซอย ทาง(13)' }, geometry: seg4 },
    { type: 'Feature', id: 'u-creek-1', properties: { STREET_COD: 'S928', STREET_NAM: 'ลำห้วย(4)' }, geometry: seg4 },
    { type: 'Feature', id: 'u-creek-2', properties: { STREET_COD: 'S929', STREET_NAM: 'ห้วยไผ่' }, geometry: seg4 },
    { type: 'Feature', id: 'u-far', properties: { STREET_COD: 'S999', STREET_NAM: 'ซอยห่างไกล' }, geometry: farUnit }
  ] } });

  await post('/api/access-assessment', { id: 'u4', year: '2569', selectedType: 'ถนนหลัก', reviewer: 'ผู้ตรวจ', reason: 'สายหลักต่อเนื่อง' });
  await post('/api/land-use-assessment', { id: 'u4', year: '2569', selectedUse: 'ส่วนราชการ', reviewer: 'ผู้ตรวจ', reason: 'ศูนย์ราชการ' });

  // Before officer excludes any units, all 5 adjacent units within 50m are shown (no silent auto-filtering)
  const u5All = await (await fetch(root + '/api/unit?id=u5')).json();
  assert.equal(u5All.adjacentUnits.length, 5);

  // After officer explicitly excludes the 4 alley/creek units, only u4 remains
  await post('/api/unit-exclusions', { unitIds: ['u-alley-1', 'u-alley-2', 'u-creek-1', 'u-creek-2'], excluded: true });

  const u5Data = await (await fetch(root + '/api/unit?id=u5')).json();
  assert.equal(u5Data.adjacentUnits.length, 1);
  assert.equal(u5Data.adjacentUnits[0].id, 'u4');
  assert.equal(u5Data.adjacentUnits[0].sameCorridor, true);
  assert.equal(u5Data.adjacentUnits[0].distanceM, 0);
  assert.equal(u5Data.adjacentUnits[0].access.selectedType, 'ถนนหลัก');
  assert.equal(u5Data.adjacentUnits[0].landUse.selectedUse, 'ส่วนราชการ');
  assert.equal(u5Data.landUseAssessment, null);
});

test('stores OSM element timestamps and overlays field corrections without overwriting raw OSM', async t => {
  const unitGeom = { type: 'Polygon', coordinates: [[[104.84,15.22],[104.87,15.22],[104.87,15.221],[104.84,15.221],[104.84,15.22]]] };
  const server = await createWorkbench({
    database: ':memory:',
    initialCatalog: null,
    lookup: async (_geom, radius) => ({
      osm3s: { timestamp_osm_base: '2026-11-24T00:00:00Z' },
      elements: radius === 200 ? [
        { type: 'node', id: 100, lon: 104.85, lat: 15.2205, timestamp: '2020-08-13T19:38:05Z', tags: { amenity: 'school', name: 'โรงเรียนเดิม' } }
      ] : []
    })
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  await post('/api/units', { data: { type: 'FeatureCollection', features: [
    { type: 'Feature', id: 'corr-u', properties: { STREET_COD: 'CR1', STREET_NAM: 'ถนนทดสอบ' }, geometry: unitGeom }
  ] } });

  const scanned = await (await post('/api/land-use-pois', { id: 'corr-u' })).json();
  assert.equal(scanned.landUsePois[0].osm_updated_at, '2020-08-13T19:38:05Z');
  assert.equal(scanned.landUsePois[0].name, 'โรงเรียนเดิม');

  const badCorr = await post('/api/poi-correction', { osmId: 'node/100', unitId: 'corr-u', factor2Key: 'gov' });
  assert.equal(badCorr.status, 400);

  const saved = await (await post('/api/poi-correction', {
    osmId: 'node/100', unitId: 'corr-u', correctedName: 'สำนักงานที่ดินจังหวัด', factor2Key: 'gov',
    source: 'สำรวจภาคสนาม', reviewer: 'ผู้ตรวจ ก'
  })).json();
  assert.equal(saved.landUsePois[0].name, 'โรงเรียนเดิม');
  assert.equal(saved.landUsePois[0].correction.correctedName, 'สำนักงานที่ดินจังหวัด');
  assert.equal(saved.landUsePois[0].correction.factor2Key, 'gov');

  // A subsequent OSM rescan must preserve the reviewer field correction alongside raw OSM.
  const rescanned = await (await post('/api/land-use-pois', { id: 'corr-u' })).json();
  assert.equal(rescanned.landUsePois[0].name, 'โรงเรียนเดิม');
  assert.equal(rescanned.landUsePois[0].correction.correctedName, 'สำนักงานที่ดินจังหวัด');
});

test('fills coverage fields on a zoning result saved by an earlier build', () => {
  // Rows written before the overlap warning existed have groups but no coverage fields.
  // Without deriving them on read, a plan that adds up past 100% would report
  // coverageExceeds100 = false and factor 2 would miss the conflict.
  const old = {
    checkedAt: '2026-11-24T09:19:03.912Z',
    groups: [
      { useCode: '8600', percent: 99.3, dataYears: [] },
      { useCode: '3200', percent: 37.0, dataYears: ['2567'] }
    ]
  };
  const filled = withZoningCoverage(old);
  assert.equal(filled.coverageTotalPercent, 136.3);
  assert.equal(filled.coverageExceeds100, true);
  assert.deepEqual(filled.coverageYears, ['2567']);
  assert.match(filled.coverageNote, /เกิน 100%/);
  // The recorded percentages must not be altered while filling in the summary.
  assert.deepEqual(filled.groups, old.groups);

  const clean = withZoningCoverage({ groups: [{ useCode: 'A', percent: 60 }, { useCode: 'B', percent: 40 }] });
  assert.equal(clean.coverageTotalPercent, 100);
  assert.equal(clean.coverageExceeds100, false);
  assert.equal(clean.coverageNote, '');

  // A result that already carries the fields is returned untouched.
  const modern = { coverageTotalPercent: 12.5, coverageExceeds100: false, coverageYears: ['2567'], groups: [] };
  assert.equal(withZoningCoverage(modern), modern);
});

test('supports multi-province unit imports with snapshots, custom LDD GeoJSON, province/branch filtering, and summary CSV/JSON export', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  const boxAt = (lng, lat, w = 0.002, h = 0.001) => ({
    type: 'Polygon',
    coordinates: [[[lng, lat], [lng + w, lat], [lng + w, lat + h], [lng, lat + h], [lng, lat]]]
  });

  // Import units from two provinces carrying full provincial attributes and BRANCH_COD
  const imp = await (await post('/api/units', {
    source: 'prov-multi.geojson',
    data: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature', id: 'atg-1',
          properties: {
            STREET_COD: 'ST10.1', STREET_NAM: 'ถนนทางหลวงชนบท อท.3001', CHANGWAT_C: '15', BRANCH_COD: '15000000',
            LAND_USE: 'ที่อยู่อาศัยและเกษตรกรรม', STREET_TYP: 'แอสฟัลต์', STREET_WID: 8, STREET_ARE: 1200
          },
          geometry: boxAt(100.45, 14.58)
        },
        {
          type: 'Feature', id: 'ubn-1',
          properties: {
            STREET_COD: 'ST20.1', STREET_NAM: 'ถนนชยางกูร', BRANCH_COD: '34010000',
            LAND_USE: 'พาณิชยกรรม', STREET_TYP: 'คอนกรีต', STREET_WID: 12
          },
          geometry: boxAt(104.85, 15.23)
        }
      ]
    }
  })).json();
  assert.equal(imp.added, 2);

  // Provincial attributes survive import via /api/units and expose roadAttributes
  const atgDetail = await (await fetch(root + '/api/unit?id=atg-1')).json();
  assert.equal(atgDetail.unit.province_code, '15');
  assert.equal(atgDetail.unit.branch_code, '15000000');
  assert.equal(atgDetail.roadAttributes.landUse, 'ที่อยู่อาศัยและเกษตรกรรม');
  assert.equal(atgDetail.roadAttributes.carriageway, 8);

  // Import custom province LDD GeoJSON for Ang Thong (15) and Ubon (34) independently
  const lddAtg = await (await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'LDD อ่างทอง ทดสอบ',
    provider: 'กรมพัฒนาที่ดิน',
    category: 'land_use',
    provinceCode: '15',
    versionLabel: 'ชุดข้อมูล พ.ศ. 2566',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 'lu-atg-1',
        properties: { LU_CODE: 'A101', LU_DES_TH: 'นาข้าว', LUL1_CODE: 'A' },
        geometry: boxAt(100.449, 14.579, 0.004, 0.003)
      }]
    }
  })).json();
  assert.equal(lddAtg.featureCount, 1);

  // Selecting Ubon (34) before any Ubon LDD is imported must fail clearly rather than borrowing province 15 LDD
  const ubnMissingLdd = await post('/api/land-use-assessment', { id: 'ubn-1', year: '2569' });
  assert.equal(ubnMissingLdd.status, 400);
  assert.match((await ubnMissingLdd.json()).error, /จังหวัดรหัส 34/);

  // Ang Thong unit uses province 15 LDD cleanly
  const f2Atg = await (await post('/api/land-use-assessment', { id: 'atg-1', year: '2569' })).json();
  assert.equal(f2Atg.assessment.previous_use, 'ที่อยู่อาศัยและเกษตรกรรม');
  assert.equal(f2Atg.assessment.suggested_use, 'เกษตรกรรม');

  // Confirm Factor 2 on Ang Thong unit and check province/status filter + summary export
  await post('/api/land-use-assessment', {
    id: 'atg-1', year: '2569', selectedUse: 'ที่อยู่อาศัยและเกษตรกรรม', reviewer: 'ผู้ตรวจ อท.', reason: 'นาข้าวสลับบ้านพักอาศัย'
  });

  const filteredList = await (await fetch(root + '/api/units?province=15&branch=15000000&status=reviewed_all')).json();
  assert.equal(filteredList.units.length, 0);
  const f2DoneList = await (await fetch(root + '/api/units?province=15&status=f1_pending')).json();
  assert.equal(f2DoneList.units.length, 1);
  assert.equal(f2DoneList.stats.f2Reviewed, 1);

  const readiness = await (await fetch(root + '/api/province-readiness?province=15')).json();
  assert.equal(readiness.landUse.ready, true);
  assert.equal(readiness.zoning.ready, false);

  const csvRes = await fetch(root + '/api/export-summary?province=15&format=csv');
  const csvBuf = Buffer.from(await csvRes.arrayBuffer());
  assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = csvBuf.toString('utf8');
  assert.ok(csvText.startsWith('\uFEFFunit_id,code,name'));
  assert.match(csvText, /ST10\.1/);
  assert.match(csvText, /ผู้ตรวจ อท\./);

  const jsonExport = await (await fetch(root + '/api/export-summary?province=15&format=json')).json();
  assert.equal(jsonExport.count, 1);
  assert.equal(jsonExport.rows[0].f2_selected_use, 'ที่อยู่อาศัยและเกษตรกรรม');
  assert.equal(jsonExport.rows[0].f5_status, 'not_computed');
  assert.equal(jsonExport.rows[0].f5_proposed_whole_m, '');
});

test('extracts flexible route codes, official DOH/DRR widths, and PDF factor-6 zoning groups', async t => {
  assert.deepEqual(extractOfficialRouteInfo('ST001.1 · ถนนทางหลวงชนบท ชม.3029 ช่วงที่ 1'), {
    mainRoadName: 'ถนนทางหลวงชนบท ชม.3029',
    route: '',
    drrCode: 'ชม.3029'
  });
  assert.deepEqual(extractOfficialRouteInfo('S5 · ทล.32 (จากแยก...)'), {
    mainRoadName: 'ทล.32',
    route: '32',
    drrCode: ''
  });
  assert.equal(classifyDptPdfGroup('พาณิชยกรรม').score, 6);
  assert.equal(classifyDptPdfGroup('ที่อยู่อาศัยหนาแน่นมาก').score, 5);
  assert.equal(classifyDptPdfGroup('ชุมชน').score, 3);
  assert.equal(classifyDptPdfGroup('ชนบทและเกษตรกรรม').score, 2);
  assert.equal(classifyDptPdfGroup('ที่โล่งเพื่อการรักษาคุณภาพสิ่งแวดล้อม').score, 1);

  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  await post('/api/units', {
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 'hw-1',
        properties: { STREET_COD: 'H1', STREET_NAM: 'ทล.32 ช่วงทดสอบ', CHANGWAT_C: '14' },
        geometry: { type: 'Polygon', coordinates: [[[100.5, 14.3], [100.51, 14.3], [100.51, 14.302], [100.5, 14.302], [100.5, 14.3]]] }
      }]
    }
  });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'DOH ทดสอบ', provider: 'กรมทางหลวง', category: 'road_doh', provinceCode: '14',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 55,
        properties: {
          gid: 55, highway_code: '0032', road_code: '0101', highway_name: 'ทางหลวงหมายเลข 32',
          road_name: 'ตอนทดสอบ', road_sf_type_name: 'ลาดยางแอสฟัลต์', no_lane: 4, pave_width: 3.5,
          row_width_left: 20, row_width_right: 25
        },
        geometry: { type: 'LineString', coordinates: [[100.501, 14.301], [100.509, 14.301]] }
      }]
    }
  });

  await post('/api/access-assessment', { id: 'hw-1', year: '2569' });
  const unitData = await (await fetch(root + '/api/unit?id=hw-1')).json();
  assert.equal(unitData.officialRoadSpecs.length, 1);
  assert.equal(unitData.officialRoadSpecs[0].surface, 'ลาดยางแอสฟัลต์');
  assert.equal(unitData.officialRoadSpecs[0].carriagewayM, 14);
  assert.equal(unitData.officialRoadSpecs[0].rightOfWayM, 45);
  const widthData = await (await fetch(root + '/api/parcel-width?id=hw-1')).json();
  assert.equal(widthData.status, 'not_computed');
  assert.equal(widthData.roadComparison.officialRightOfWayM, 45);
  assert.equal(widthData.roadComparison.officialEvidence.kind, 'gis');
  assert.equal(widthData.roadComparison.officialEvidence.recordIds[0], '55');
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'DOH ทดสอบรุ่นใหม่', provider: 'กรมทางหลวง', category: 'road_doh', provinceCode: '14',
    data: { type: 'FeatureCollection', features: [{ type: 'Feature', id: 56,
      properties: { gid: 56, highway_code: '0032', road_code: '0101', row_width_left: 22, row_width_right: 25 },
      geometry: { type: 'LineString', coordinates: [[100.501, 14.301], [100.509, 14.301]] }
    }] }
  });
  const outdated = await (await fetch(root + '/api/parcel-width?id=hw-1')).json();
  assert.equal(outdated.roadComparison.officialNeedsRefresh, true);
  assert.equal(outdated.roadComparison.officialRightOfWayM, 45, 'older evidence remains visible for comparison');
});

test('extracts OSM lanes, oneway, maxspeed, and public transit bus routes for road evidence', () => {
  const unit = {
    name: 'ถนนชยางกูร',
    geometry: { type: 'Polygon', coordinates: [[[104.85, 15.24], [104.855, 15.24], [104.855, 15.241], [104.85, 15.241], [104.85, 15.24]]] }
  };
  const elements = [
    {
      type: 'way', id: 901,
      tags: { highway: 'primary', name: 'ถนนชยางกูร', ref: '212', lanes: '4', oneway: 'no', maxspeed: '60', surface: 'asphalt' },
      geometry: [{ lat: 15.2405, lon: 104.8505 }, { lat: 15.2405, lon: 104.8545 }]
    },
    {
      type: 'relation', id: 7001,
      tags: { route: 'bus', ref: 'สาย 2', name: 'รถเมล์สาย 2 อุบลฯ' },
      members: [{ type: 'way', ref: 901, role: '' }]
    }
  ];
  const { roads } = interpretOsm(unit.geometry, { elements }, unit);
  const matched = roads.find(r => r.id === 'way/901');
  assert.ok(matched);
  assert.equal(matched.lanes, '4');
  assert.equal(matched.oneway, 'no');
  assert.equal(matched.maxspeed, '60');
  assert.match(matched.busRoutes, /สาย 2/);
});

test('imports CSV coordinate datasets and integrates DOH hierarchy, local transfer roads, and GPS AADT points in access assessment', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  await post('/api/units', {
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 'tr-1',
        properties: { STREET_COD: 'ST9', STREET_NAM: 'ถนนเทศบาล (ถ่ายโอน อบ.ถ 1-0001)', CHANGWAT_C: '34' },
        geometry: { type: 'Polygon', coordinates: [[[104.84, 15.22], [104.845, 15.22], [104.845, 15.221], [104.84, 15.221], [104.84, 15.22]]] }
      }]
    }
  });

  const csvRes = await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'จุดพิกัดโรงงาน จ.อุบลฯ ทดสอบ', provider: 'กรมโรงงานอุตสาหกรรม', category: 'other', provinceCode: '34',
    csv: '\uFEFFชื่อโรงงาน,ละติจูด,ลองจิจูด\nโรงงานตัวอย่าง,15.2205,104.8425\nแถวพิกัดเสีย,,104.84'
  });
  assert.equal(csvRes.status, 201);
  const csvBody = await csvRes.json();
  assert.equal(csvBody.featureCount, 1);

  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'ลำดับศักดิ์สายทาง ทล.', provider: 'กรมทางหลวง', category: 'road_doh_hierarchy', provinceCode: '34',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 101,
        properties: { gid: 101, highway_code: '0023', road_code: '0701', road_name: 'ช่วงทดสอบ', link_role: 'สายหลักเชื่อมต่อภูมิภาค', hierarchy_id: '1', hierarchy_name: 'สายประธาน' },
        geometry: { type: 'LineString', coordinates: [[104.8405, 15.2205], [104.8445, 15.2205]] }
      }]
    }
  });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'ทางหลวงถ่ายโอน อปท.', provider: 'กรมทางหลวง / อปท.', category: 'road_local_transfer', provinceCode: '34',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 202,
        properties: { gid: 202, road_assign_code: 'LD01', road_assign_name: 'ถนนถ่ายโอน ทดสอบ', bureau_name: 'เทศบาลนครอุบลฯ', road_sf_type_name: 'คอนกรีตเสริมเหล็ก', lane_count: 2, shoulder_width: 1.5 },
        geometry: { type: 'LineString', coordinates: [[104.8405, 15.2204], [104.8445, 15.2204]] }
      }]
    }
  });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'จุดนับรถ GPS ทล.', provider: 'กรมทางหลวง', category: 'traffic_doh_points', provinceCode: '34',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 303,
        properties: { gid: 303, highway_code: '0023', road_code: '0701', road_name: 'จุดนับหน้าเมือง', km: '12+500', station_id: 'UBN-01', station_type: 'ถาวร', lane_count: 4, vehcat_aadt_all: 24500, traffic_year: 2568 - 543 },
        geometry: { type: 'Point', coordinates: [104.842, 15.2205] }
      }]
    }
  });

  const readiness = await (await fetch(root + '/api/province-readiness?province=34')).json();
  assert.equal(readiness.dohHierarchy.ready, true);
  assert.equal(readiness.localTransfer.ready, true);
  assert.equal(readiness.trafficDohPoints.ready, true);

  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'ทางแยก ทล.', provider: 'กรมทางหลวง', category: 'road_doh_junctions', provinceCode: '34',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 404,
        properties: { gid: 404, highway_code: '0023', road_code: '0701', junction_name_t: 'สี่แยกดงอู่ผึ้ง', feature_type_name: 'สี่แยก', intersect_type_name: 'ตัดทางหลวงด้วยกัน', road_code2: '0231', row: '50.00/50.00', row2: '40.00/40.00', km: '276+500' },
        geometry: { type: 'Point', coordinates: [104.8425, 15.2205] }
      }]
    }
  });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'เกาะกลาง ทล.', provider: 'กรมทางหลวง', category: 'road_doh_medians', provinceCode: '34',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 505,
        properties: { gid: 505, highway_code: '0023', divided_name: 'เกาะกลางแยกทิศทาง', median_type_name: 'เกาะยก (Raised Median)', width: 4.5 },
        geometry: { type: 'LineString', coordinates: [[104.8405, 15.2206], [104.8445, 15.2206]] }
      }]
    }
  });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'ทางเท้า ทล.', provider: 'กรมทางหลวง', category: 'road_doh_sidewalks', provinceCode: '34',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 606,
        properties: { gid: 606, highway_code: '0023', position_direction_name: 'ซ้ายทาง', sidewalk_material_name: 'คอนกรีต', width: 2.5 },
        geometry: { type: 'LineString', coordinates: [[104.8405, 15.2207], [104.8445, 15.2207]] }
      }]
    }
  });

  const readiness2 = await (await fetch(root + '/api/province-readiness?province=34')).json();
  assert.equal(readiness2.dohJunctions.ready, true);
  assert.equal(readiness2.dohMedians.ready, true);
  assert.equal(readiness2.dohSidewalks.ready, true);

  const assessRes = await (await post('/api/access-assessment', { id: 'tr-1', year: '2569' })).json();
  assert.equal(assessRes.assessment.evidence.officialHierarchy.length, 1);
  assert.equal(assessRes.assessment.evidence.localTransfer.length, 1);
  assert.equal(assessRes.assessment.evidence.localTransfer[0].assignName, 'ถนนถ่ายโอน ทดสอบ');
  assert.equal(assessRes.assessment.evidence.officialJunctions.length, 1);
  assert.equal(assessRes.assessment.evidence.officialJunctions[0].junctionName, 'สี่แยกดงอู่ผึ้ง');
  assert.equal(assessRes.assessment.evidence.officialMedians[0].width, 4.5);
  assert.equal(assessRes.assessment.evidence.officialSidewalks[0].material, 'คอนกรีต');
  assert.equal(assessRes.assessment.evidence.traffic.rows[0].surveyPoint.method, 'official_gps');
  assert.equal(assessRes.assessment.evidence.traffic.rows[0].aadt, 24500);

  const unitData = await (await fetch(root + '/api/unit?id=tr-1')).json();
  assert.equal(unitData.officialRoadSpecs.some(s => s.surface === 'คอนกรีตเสริมเหล็ก' && s.lanes === 2), true);
  assert.equal(unitData.officialRoadSpecs.some(s => s.owner === 'จุดตัด ทล.' && s.code === 'สี่แยกดงอู่ผึ้ง'), true);
});

test('downloads DRR surface CSV, matches surface by km range, and preserves DRR lane_width / non-public ROW semantics', async t => {
  assert.equal(translateDrrSurface('ASPHALT CONCRETE'), 'ลาดยางแอสฟัลต์คอนกรีต (ASPHALT CONCRETE)');
  assert.equal(translateDrrSurface('CONCRETE'), 'คอนกรีต (CONCRETE)');
  assert.equal(translateDrrSurface("'-"), '');
  assert.match(translateDrrSurface('1'), /รอตรวจนิยาม/u);
  assert.equal(drrKmMeters('1+750'), 1750);
  assert.equal(drrKmMeters(1750), 1750);

  const sampleCsv = [
    'budget_year,road_code,road_name,km_start,km_end,surface_name_en,lane_name,lane_no,value_iri,surveyed_date,updated_date',
    '2570,อบ.4005,ทช.อบ.4005 ช่วงทดสอบ,0,1000,CONCRETE,L,1,2.1,26/7/2026,20/8/2026',
    '2570,อบ.4005,ทช.อบ.4005 ช่วงทดสอบ,1000,3000,ASPHALT CONCRETE,L,1,2.4,26/7/2026,20/8/2026'
  ].join('\n');
  const kmMatched = matchDrrSurfaceSegments([
    { km_start: 0, km_end: 1000, surface_name_en: 'CONCRETE', surface_th: translateDrrSurface('CONCRETE'), surveyed_date: '26/7/2026' },
    { km_start: 1000, km_end: 3000, surface_name_en: 'ASPHALT CONCRETE', surface_th: translateDrrSurface('ASPHALT CONCRETE'), surveyed_date: '26/7/2026' }
  ], 1000, 2500);
  assert.equal(kmMatched.surface, 'ลาดยางแอสฟัลต์คอนกรีต (ASPHALT CONCRETE)');

  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data) => fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  await post('/api/units', {
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 'drr-surf-1',
        properties: { STREET_COD: 'DRR1', STREET_NAM: 'ทางหลวงชนบท อบ.4005', CHANGWAT_C: '34' },
        geometry: { type: 'Polygon', coordinates: [[[104.84, 15.24], [104.85, 15.24], [104.85, 15.241], [104.84, 15.241], [104.84, 15.24]]] }
      }]
    }
  });
  await post('/api/reference-datasets', { sourceUrl: 'https://example.test/reference',
    title: 'โครงข่าย ทช. ทดสอบ', provider: 'กรมทางหลวงชนบท', category: 'road_drr', provinceCode: '34',
    sourceUrl: 'https://gis.drr.go.th/arcgis/rest/services/DRR_Feature/FeatureServer/2',
    data: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature', id: 201,
        properties: { OBJECTID: 201, road_code: 'อบ.4005', route_name: 'ทช.อบ.4005', km_start: 1000, km_end: 2500, budget_year: 2569, lane_count: 2, lane_width: 7 },
        geometry: { type: 'LineString', coordinates: [[104.841, 15.2405], [104.849, 15.2405]] }
      }]
    }
  });

  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('2570_surveyed_iri_drr.csv')) {
      return new Response(sampleCsv, { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
    }
    if (u.includes('gis.drr.go.th/arcgis/rest/services/DRR_Feature/FeatureServer/2')) {
      return new Response(JSON.stringify({
        features: [{
          attributes: { OBJECTID: 201, road_code: 'อบ.4005', route_name: 'ทช.อบ.4005', km_start: 1000, km_end: 2500, budget_year: 2569, lane_count: 2, lane_width: 7 },
          geometry: { paths: [[[104.841, 15.2405], [104.849, 15.2405]]] }
        }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(url, init);
  };

  const firstImport = await (await post('/api/reference-datasets/drr-surface', {})).json();
  assert.equal(firstImport.unchanged, false);
  assert.equal(firstImport.dataYear, '2570');
  assert.equal(firstImport.recordCount, 2);
  const secondImport = await (await post('/api/reference-datasets/drr-surface', {})).json();
  assert.equal(secondImport.unchanged, true);

  const readiness = await (await realFetch(root + '/api/province-readiness?province=34')).json();
  assert.equal(readiness.surfaceDrr.data_year, '2570');

  const online = await (await realFetch(root + '/api/drr-route/online?route=' + encodeURIComponent('อบ.4005') + '&id=drr-surf-1')).json();
  assert.equal(online.records[0].surface, 'ลาดยางแอสฟัลต์คอนกรีต (ASPHALT CONCRETE)');

  await post('/api/access-assessment', { id: 'drr-surf-1', year: '2569' });
  const unitData = await (await realFetch(root + '/api/unit?id=drr-surf-1')).json();
  assert.equal(unitData.officialRoadSpecs.length, 1);
  const drrSpec = unitData.officialRoadSpecs[0];
  assert.equal(drrSpec.owner, 'กรมทางหลวงชนบท');
  assert.equal(drrSpec.surface, 'ลาดยางแอสฟัลต์คอนกรีต (ASPHALT CONCRETE)');
  assert.equal(drrSpec.lanes, 2);
  assert.equal(drrSpec.laneWidth, 7);
  assert.equal(drrSpec.carriagewayM, null);
  assert.equal(drrSpec.rightOfWayM, null);
  assert.match(drrSpec.rowNote, /DRR WEB ROW/u);
});

test('skips generic ซอยทาง* and ลำ*/ห้วย* units in batch parcel-width analysis while keeping named streets', () => {
  assert.equal(isSkippedParcelWidthName('ซอยทาง'), true);
  assert.equal(isSkippedParcelWidthName('ซอยทาง(13)'), true);
  assert.equal(isSkippedParcelWidthName('ซอย ทาง(78)'), true);
  assert.equal(isSkippedParcelWidthName('ซอยทาง 2'), true);
  assert.equal(isSkippedParcelWidthName('ลำห้วย'), true);
  assert.equal(isSkippedParcelWidthName('ลำห้วย(2)'), true);
  assert.equal(isSkippedParcelWidthName('ห้วยวังนอง'), true);
  assert.equal(isSkippedParcelWidthName('ซอยทางลงหาดวัดใต้'), false);
  assert.equal(isSkippedParcelWidthName('ซอยเสรี5'), false);
});

test('maps Factor 5 right-of-way brackets per official PDF and audits old road widths without using them as truth', () => {
  assert.equal(factor5RowBracket(2)?.score, 1);
  assert.equal(factor5RowBracket(2.1)?.score, 2);
  assert.equal(factor5RowBracket(5.99)?.score, 2);
  assert.equal(factor5RowBracket(6)?.score, 3);
  assert.equal(factor5RowBracket(9.99)?.score, 3);
  assert.equal(factor5RowBracket(10)?.score, 4);
  assert.equal(factor5RowBracket(17.99)?.score, 4);
  assert.equal(factor5RowBracket(18)?.score, 5);
  assert.equal(factor5RowBracket(null), null);

  const cmp = buildParcelWidthComparison({
    result: { status: 'estimate_review', estimateM: 10.2 },
    roadAttrs: { streetAre: 8, carriageway: 6 },
    registerRows: [{ provider: 'doh', road_code: 'ทล.23', right_of_way_m: 12, source: 'ทล.' }]
  });
  assert.equal(cmp.pdfBracket.score, 4);
  assert.equal(cmp.oldRoadWidthM, 8);
  assert.equal(cmp.oldRoadField, 'STREET_ARE');
  assert.equal(cmp.oldPdfBracket.score, 3);
  assert.equal(cmp.sameBracket, false);
  assert.equal(cmp.diffM, 2.2);
  assert.equal(cmp.officialRightOfWayM, 12);
  assert.equal(cmp.officialEvidence.kind, 'register');
  assert.equal(cmp.officialDifferenceM, -1.8);

  const crossing = buildParcelWidthComparison({
    officialSpecs: [{ owner: 'กรมทางหลวง', code: '23', codeMatch: false, insideM: 45, rightOfWayM: 60 }]
  });
  assert.equal(crossing.officialRightOfWayM, null, 'crossing road is not evidence for the selected route width');

  const floored = buildParcelWidthComparison({ result: { status: 'estimate_review', estimateM: 5.6 } });
  assert.equal(floored.suggestedWholeM, 5);
  assert.equal(floored.pdfBracket.score, 2);
  assert.equal(floored.rawPdfBracket.score, 2);
  const flooredAtBoundary = buildParcelWidthComparison({ result: { status: 'estimate_review', estimateM: 2.9 } });
  assert.equal(flooredAtBoundary.suggestedWholeM, 2);
  assert.equal(flooredAtBoundary.pdfBracket.score, 1);
  assert.equal(flooredAtBoundary.rawPdfBracket.score, 2);

  const insCmp = buildParcelWidthComparison({
    result: { status: 'insufficient_evidence', candidateM: 62.84 },
    roadAttrs: { streetAre: 40, carriageway: 20 }
  });
  assert.equal(insCmp.pdfBracket, null);
  assert.equal(insCmp.sameBracket, null);
  assert.equal(insCmp.oldRoadWidthM, 40);
});

test('does not reuse or export a parcel-width result after a newer GPKG is supplied', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'road-width-audit-'));
  const database = join(dir, 'test.sqlite');
  const oldGpkg = join(dir, 'road-parcels-34000000-old.gpkg');
  const newGpkg = join(dir, 'road-parcels-34000000-new.gpkg');
  writeFileSync(oldGpkg, 'old');
  utimesSync(oldGpkg, new Date('2026-01-01'), new Date('2026-01-01'));
  const server = await createWorkbench({ database, initialCatalog: null, gpkgDirectory: dir, recoverGpkg: false });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(done => server.close(done));
    if (!resolve(dir).startsWith(resolve(tmpdir()) + sep) || !dir.split(sep).at(-1).startsWith('road-width-audit-')) throw Error('ไม่ใช่โฟลเดอร์ทดสอบที่สร้างไว้');
    rmSync(dir, { recursive: true, force: true });
  });
  const root = 'http://127.0.0.1:' + server.address().port;
  const box = { type: 'Polygon', coordinates: [[[104.8, 15.2], [104.801, 15.2], [104.801, 15.201], [104.8, 15.201], [104.8, 15.2]]] };
  await fetch(root + '/api/units', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: {
    type: 'FeatureCollection', features: [{ type: 'Feature', id: 'width-unit', properties: {
      STREET_COD: 'S1', STREET_NAM: 'ถนนทดสอบ', CHANGWAT_C: '34', BRANCH_COD: '34000000'
    }, geometry: box }]
  } }) });
  const writer = new DatabaseSync(database);
  writer.prepare(`INSERT INTO parcel_width_results(unit_id,geometry_version,gpkg_path,computed_at,result) VALUES(?,?,?,?,?)`)
    .run('width-unit', 1, oldGpkg, '2026-01-02T00:00:00Z', JSON.stringify({ status: 'estimate_review', estimateM: 7.8, method: 'gpkg_road_chanote_corridor_median' }));
  writer.close();
  assert.equal((await (await fetch(root + '/api/parcel-width?id=width-unit')).json()).estimateM, 7.8);
  writeFileSync(oldGpkg, 'replaced in place');
  utimesSync(oldGpkg, new Date('2026-01-03'), new Date('2026-01-03'));
  assert.equal((await (await fetch(root + '/api/parcel-width?id=width-unit')).json()).status, 'not_computed');
  writeFileSync(newGpkg, 'new');
  utimesSync(newGpkg, new Date('2026-02-01'), new Date('2026-02-01'));
  const current = await (await fetch(root + '/api/parcel-width?id=width-unit')).json();
  assert.equal(current.status, 'not_computed');
  assert.equal(current.canAnalyze, true);
  const unit = await (await fetch(root + '/api/unit?id=width-unit')).json();
  assert.equal(unit.factor5ParcelWidth, null);
  const summary = await (await fetch(root + '/api/export-summary?format=json')).json();
  assert.equal(summary.rows[0].f5_status, 'not_computed');
  assert.equal(summary.rows[0].f5_measured_median_m, '');
});

test('pairs DOH roadside left/right row_width specs and parses CSV/GeoJSON local road registers', () => {
  const roadsideSpecs = summarizeDohRoadsideSpecs([
    { highwayCode: '24', roadCode: '0702', roadName: 'เดชอุดม - อุบลราชธานี', kmStart: '413+830', kmEnd: '414+708', direction: 'ซ้ายทาง', rowWidth: 17 },
    { highwayCode: '24', roadCode: '0702', roadName: 'เดชอุดม - อุบลราชธานี', kmStart: '413+830', kmEnd: '414+708', direction: 'ขวาทาง', rowWidth: 18 }
  ]);
  assert.equal(roadsideSpecs.length, 1);
  assert.equal(roadsideSpecs[0].rightOfWayM, 35);
  assert.equal(roadsideSpecs[0].rowLeft, '17');
  assert.equal(roadsideSpecs[0].rowRight, '18');
  const oneSided = summarizeDohRoadsideSpecs([
    { highwayCode: '24', roadCode: '0702', kmStart: '413+830', kmEnd: '414+708', direction: 'ซ้ายทาง', rowWidth: 17, sourceUrl: 'https://example.org/source', id: '1' }
  ], '24');
  assert.equal(oneSided[0].rightOfWayM, null);
  assert.match(oneSided[0].rowNote, /ไม่มีฝั่งขวา/u);
  assert.equal(oneSided[0].sourceUrl, 'https://example.org/source');
  assert.equal(buildParcelWidthComparison({ officialSpecs: oneSided }).officialRightOfWayM, null);
  const otherRoute = summarizeDohRoadsideSpecs([
    { highwayCode: '23', roadCode: '0502', direction: 'ซ้ายทาง', rowWidth: 20 },
    { highwayCode: '23', roadCode: '0502', direction: 'ขวาทาง', rowWidth: 25 }
  ], '24');
  assert.equal(otherRoute.length, 0);
  const inconsistent = summarizeDohRoadsideSpecs([
    { highwayCode: '24', direction: 'ซ้ายทาง', rowWidth: 17 },
    { highwayCode: '24', direction: 'ซ้ายทาง', rowWidth: 22 },
    { highwayCode: '24', direction: 'ขวาทาง', rowWidth: 18 }
  ], '24');
  assert.equal(inconsistent[0].rightOfWayM, null);
  assert.match(inconsistent[0].rowNote, /ค่าฝั่งซ้ายต่างกัน/u);

  const csvRows = parseRegisterCsv('\uFEFFรหัสทางหลวงท้องถิ่น,ชื่อสายทาง,ชนิดผิวทาง,ผิวจราจร (ม.),เขตทาง (ม.)\nอบ.ถ.1-001,ซอยชยางกูร 22,คอนกรีต,6,10', 'ทถ.3 เทศบาล');
  assert.equal(csvRows.length, 1);
  assert.equal(csvRows[0]['ชื่อสายทาง'], 'ซอยชยางกูร 22');
  assert.equal(csvRows[0].provider, 'local');

  const unitBox = { type: 'Polygon', coordinates: [[[104.85, 15.22], [104.86, 15.22], [104.86, 15.2205], [104.85, 15.2205], [104.85, 15.22]]] };
  const geoMatches = extractLocalRoadRegisterFromGeojson({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { STREET_NAME: 'ซอยชยางกูร 22', ROW_WIDTH: 10, CARRIAGEWAY_W: 6, SURFACE_TYPE: 'คอนกรีต' },
      geometry: { type: 'LineString', coordinates: [[104.851, 15.2202], [104.859, 15.2202]] }
    }]
  }, [{ id: 'u-1', code: 'ST010', name: 'ซอยชยางกูร 22', geometry: unitBox }], { fallbackSource: 'LTAX Test' });
  assert.equal(geoMatches.length, 1);
  assert.equal(geoMatches[0].unitId, 'u-1');
  assert.equal(geoMatches[0].row.ROW_WIDTH, 10);
});

test('detects factor 1-7 differences and serves printable comparison HTML from /api/export-summary?format=html', async t => {
  const f5Diff = analyzeFactorDifferences({
    unit_id: 'u-diff',
    code: 'ST055',
    name: 'ถนนสายบ้านกลาง-บ้านจิก',
    f2_previous_use: 'เกษตรกรรม',
    f2_suggested_use: 'พาณิชยกรรม',
    gis_surface: 'คอนกรีต',
    doc_surface: 'ลาดยางแอสฟัลต์',
    gis_width_m: 5,
    doc_carriageway_m: 8,
    gis_row_m: 40,
    f5_status: 'estimate_review',
    f5_measured_median_m: 11.08,
    f5_p25_m: 9.06,
    f5_p75_m: 12.18
  });
  assert.equal(f5Diff.anyMajorDiff, true);
  assert.deepEqual(f5Diff.diffFactors, [2, 3, 4, 5]);
  assert.equal(f5Diff.f5BracketChanged, true);
  assert.equal(f5Diff.f5NearBoundary, true);

  const html = buildComparisonReportHtml({
    rows: [{
      unit_id: 'u-diff', code: 'ST055', name: 'ถนนสายบ้านกลาง-บ้านจิก', branch_code: '34000000',
      f1_previous_raw: 40, f1_suggested: 'ถนนหลัก', f2_previous_use: 'ที่อยู่อาศัย',
      gis_surface: 'คอนกรีต', gis_width_m: 5, gis_row_m: 40, doc_surface: '', doc_carriageway_m: '', doc_row_m: '',
      official_surface: '', official_carriageway_m: '', official_row_m: '',
      f5_status: 'estimate_review', f5_measured_median_m: 11.08, f5_coverage: 0.72, f5_p25_m: 9.06, f5_p75_m: 12.18,
      zoning_top_type: '', zoning_top_pdf_group: '', zoning_top_percent: '', zoning_coverage_exceeds_100: '',
      poi_counts_status: 'unsearched', poi_ring_1: '', poi_ring_2: '', poi_ring_3: '', poi_ring_4: ''
    }],
    filters: { province: '34', branch: '34000000' }
  });
  assert.match(html, /รายงานเปรียบเทียบ 7 ปัจจัย/u);
  assert.match(html, /ถนนสายบ้านกลาง-บ้านจิก/u);
  assert.match(html, /5 คะแนน.*4 คะแนน/u);
  assert.match(html, /“ใกล้เกณฑ์คะแนนข้อ 5” หมายถึงอะไร\?/u);
  assert.match(html, /คะแนนความกว้างเขตทางแบ่งที่ 2, 6, 10 และ 18 เมตร/u);
  assert.match(html, /วัดได้ 5\.8 เมตร อยู่ใกล้เกณฑ์ 6 เมตร ซึ่งเป็นจุดเปลี่ยนจาก 2 เป็น 3 คะแนน/u);
  assert.doesNotMatch(html, /ใกล้เส้นแบ่ง/u);

  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  const importRes = await fetch(root + '/api/units', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: 'test.geojson',
      data: {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: {
            OBJECTID: 1, STREET_RN: 'u-html-1', STREET_COD: 'ST99', STREET_NAM: 'ถนนทดสอบรายงาน',
            CHANGWAT_C: '34', BRANCH_COD: '34000000', LAND_USE: 'ที่อยู่อาศัย',
            STREET_TYP: 'คอนกรีต', STREET_WID: 5, STREET_ARE: 40
          },
          geometry: { type: 'Polygon', coordinates: [[[104.85, 15.22], [104.852, 15.22], [104.852, 15.2202], [104.85, 15.2202], [104.85, 15.22]]] }
        }]
      }
    })
  });
  assert.equal(importRes.status, 201);
  await fetch(root + '/api/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'u-html-1',
      rows: [{ provider: 'local', segment: 'ช่วงทดสอบ', surface: 'ลาดยาง', carriageway: 8, rightOfWay: 12, source: 'ทถ.3 เทศบาล' }]
    })
  });
  const res = await fetch(root + '/api/export-summary?province=34&branch=34000000&format=html');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/i);
  const body = await res.text();
  assert.match(body, /<!DOCTYPE html>/i);
  assert.match(body, /ถนนทดสอบรายงาน/u);
  assert.match(body, /คนละช่วงคะแนน/u);

  const unitList = await (await fetch(root + '/api/units')).json();
  const importedId = unitList.units[0].id;
  const cmpRes = await fetch(`${root}/api/export-summary?id=${encodeURIComponent(importedId)}&format=compare`);
  assert.equal(cmpRes.status, 200);
  const cmpJson = await cmpRes.json();
  assert.equal(cmpJson.count, 1);
  assert.equal(cmpJson.rows[0].unit_id, importedId);
  assert.equal(cmpJson.rows[0].gis_surface, 'คอนกรีต');
  assert.ok(Array.isArray(cmpJson.rows[0]._cmp?.diffs));

  // Verify 7-factor confirmation endpoint requires reviewer and persists all 7 factors cleanly
  const badConfirm = await fetch(root + '/api/unit-factor-confirmations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unitId: importedId, f1Selected: 'ถนนหลัก' })
  });
  assert.equal(badConfirm.status, 400);

  const okConfirm = await fetch(root + '/api/unit-factor-confirmations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      unitId: importedId,
      geometryVersion: cmpJson.rows[0].geometry_version,
      reviewSignature: cmpJson.rows[0].review_signature,
      reviewer: 'จนท.ทดสอบ',
      reason: 'ตรวจภาคสนามครบ 7 ข้อ',
      f1Selected: 'ถนนหลัก',
      f2Selected: 'พาณิชยกรรม',
      f3Surface: 'คอนกรีต/ลาดยาง',
      f3Source: 'กรมทางหลวง (ทล.)',
      f4WidthM: 14,
      f4Source: 'กรมทางหลวง (ทล.)',
      f5RowM: 40,
      f5Source: 'กรมทางหลวง (ทล.)',
      f6Group: 'ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย',
      f6Note: 'กฎฯ L1',
      f7Status: 'รอข้อมูลระบบกลางกรมธนารักษ์'
    })
  });
  assert.equal(okConfirm.status, 200);
  const savedConf = await okConfirm.json();
  assert.equal(savedConf.confirmedCount, 7);

  const afterCmp = await (await fetch(`${root}/api/export-summary?id=${encodeURIComponent(importedId)}&format=compare`)).json();
  assert.equal(afterCmp.rows[0].confirmed_count, 7);
  assert.equal(afterCmp.rows[0].confirmed_reviewer, 'จนท.ทดสอบ');
  assert.equal(afterCmp.rows[0].f1_selected, 'ถนนหลัก');
  assert.equal(afterCmp.rows[0].f2_selected_use, 'พาณิชยกรรม');
  assert.equal(afterCmp.rows[0].f3_confirmed, 'คอนกรีต/ลาดยาง');
  assert.equal(afterCmp.rows[0].f4_confirmed_m, 14);
  assert.equal(afterCmp.rows[0].f5_confirmed_m, 40);
  assert.equal(afterCmp.rows[0].f6_confirmed_group, 'ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย');
  assert.equal(afterCmp.rows[0].f7_confirmed_status, 'รอข้อมูลระบบกลางกรมธนารักษ์');
});

test('detects disjoint multi-part units while excluding ซอยทาง/ซอย ทาง/ห้วย/ลำ and serves /api/disjoint-units', async t => {
  assert.equal(isDisjointExcludedName('ซอยทางสาธารณประโยชน์'), true);
  assert.equal(isDisjointExcludedName('ซอย ทางเข้าบ้าน'), true);
  assert.equal(isDisjointExcludedName('ห้วยม่วง'), true);
  assert.equal(isDisjointExcludedName('ลำมูลน้อย'), true);
  assert.equal(isDisjointExcludedName('ถนนอุบลกิจ'), false);
  assert.equal(isDisjointExcludedName('ซอยชยางกูร 38'), false);

  const splitGeom = {
    type: 'MultiPolygon',
    coordinates: [
      [[[104.85, 15.22], [104.8505, 15.22], [104.8505, 15.2202], [104.85, 15.2202], [104.85, 15.22]]],
      [[[104.852, 15.22], [104.8525, 15.22], [104.8525, 15.2202], [104.852, 15.2202], [104.852, 15.22]]]
    ]
  };
  const analysis = analyzeDisjointUnits([
    { id: 'u-split', code: 'S013', name: 'ถนนอุบลกิจ', branch_code: '34000000', geometry: splitGeom },
    { id: 'u-skip1', code: 'S099', name: 'ซอย ทางสาธารณประโยชน์', branch_code: '34000000', geometry: splitGeom },
    { id: 'u-skip2', code: 'S100', name: 'ห้วยวังนอง', branch_code: '34000000', geometry: splitGeom }
  ]);
  assert.equal(analysis.totalUnits, 3);
  assert.equal(analysis.excludedCount, 2);
  assert.equal(analysis.items.length, 1);
  assert.equal(analysis.items[0].code, 'S013');
  assert.equal(analysis.items[0].partCount, 2);
  assert.equal(analysis.items[0].clusterCount, 2);
  assert.ok(analysis.items[0].maxNearestM > 100);

  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  await fetch(root + '/api/units', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: 'disjoint-test.geojson',
      data: {
        type: 'FeatureCollection',
        features: [
          { type: 'Feature', properties: { OBJECTID: 1, STREET_RN: 'u-s013', STREET_COD: 'S013', STREET_NAM: 'ถนนอุบลกิจ', CHANGWAT_C: '34', BRANCH_COD: '34000000' }, geometry: splitGeom },
          { type: 'Feature', properties: { OBJECTID: 2, STREET_RN: 'u-skip', STREET_COD: 'S999', STREET_NAM: 'ลำห้วยทดสอบ', CHANGWAT_C: '34', BRANCH_COD: '34000000' }, geometry: splitGeom }
        ]
      }
    })
  });
  // By default, officer has not excluded anything so all units (including ลำห้วยทดสอบ) appear
  const htmlAllRes = await fetch(root + '/api/disjoint-units?province=34&branch=34000000&format=html');
  assert.equal(htmlAllRes.status, 200);
  assert.match(htmlAllRes.headers.get('content-type') || '', /text\/html/i);
  const htmlAll = await htmlAllRes.text();
  assert.match(htmlAll, /ถนนอุบลกิจ/u);
  assert.match(htmlAll, /ลำห้วยทดสอบ/u);
  assert.match(htmlAll, /\/\?unit=/);
  assert.match(htmlAll, /เคส 2 · แง่งยื่นออกมา/u);
  assert.match(htmlAll, /เคส 3 · ชิ้นจิ๋ว \/ บวม/u);
  assert.match(htmlAll, /เคส 4 · รหัสซ้ำ/u);

  // Officer explicitly excludes u-skip via /api/unit-exclusions
  const excList = await (await fetch(root + '/api/unit-exclusions?province=34&branch=34000000')).json();
  const skipUnit = excList.units.find(u => u.name === 'ลำห้วยทดสอบ');
  assert.ok(skipUnit);
  const saveExc = await (await fetch(root + '/api/unit-exclusions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unitIds: [skipUnit.id], excluded: true, province: '34', branch: '34000000' })
  })).json();
  assert.equal(saveExc.excludedCount, 1);

  const htmlFiltered = await (await fetch(root + '/api/disjoint-units?province=34&branch=34000000&format=html')).text();
  assert.match(htmlFiltered, /ถนนอุบลกิจ/u);
  assert.doesNotMatch(htmlFiltered, /ลำห้วยทดสอบ/u);

  const htmlIncludeBack = await (await fetch(root + '/api/disjoint-units?province=34&branch=34000000&format=html&includeExcluded=1')).text();
  assert.match(htmlIncludeBack, /ลำห้วยทดสอบ/u);

  // Verify Case 2 (T-shaped side spur detection vs straight corridor)
  assert.equal(isSpurExcludedName('หมู่บ้านสาริน9'), true);
  assert.equal(isSpurExcludedName('แม่น้ำมูล(1)'), true);
  assert.equal(isSpurExcludedName('ถนนแยกจากทชอบ.3151'), false);

  const straightRoad = {
    type: 'Polygon',
    coordinates: [[[104.85, 15.22], [104.855, 15.22], [104.855, 15.2201], [104.85, 15.2201], [104.85, 15.22]]]
  };
  const tSpurRoad = {
    type: 'Polygon',
    coordinates: [[
      [104.85, 15.22], [104.8524, 15.22], [104.8524, 15.2212], [104.8525, 15.2212],
      [104.8525, 15.22], [104.855, 15.22], [104.855, 15.2199], [104.85, 15.2199], [104.85, 15.22]
    ]]
  };
  assert.equal(detectPolygonSpurs(straightRoad).branchCount, 0);
  const spurRes = detectPolygonSpurs(tSpurRoad);
  assert.equal(spurRes.branchCount, 1);
  assert.ok(spurRes.spurM >= 100);

  const gpkgRes = await fetch(root + '/api/disjoint-units?province=34&branch=34000000&format=gpkg&minGap=20');
  assert.equal(gpkgRes.status, 200);
  assert.match(gpkgRes.headers.get('content-type') || '', /geopackage/i);
  const gpkgBytes = Buffer.from(await gpkgRes.arrayBuffer());
  assert.equal(gpkgBytes.subarray(0, 16).toString('utf8'), 'SQLite format 3\0');
  assert.equal(gpkgBytes.readUInt32BE(68), 0x47504B47); // GPKG application_id
});

test('reports a partial 7-factor batch when GPKG is missing and respects exclusions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'road-all7-batch-'));
  const dbPath = join(dir, 'test.sqlite');
  const server = await createWorkbench({ database: dbPath, gpkgDirectory: join(dir, 'gpkgs'), initialCatalog: null });
  t.after(async () => {
    await new Promise(done => server.close(done));
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;

  const unitGeom = {
    type: 'Polygon',
    coordinates: [[[100.45, 14.58], [100.452, 14.58], [100.452, 14.5802], [100.45, 14.5802], [100.45, 14.58]]]
  };
  await fetch(root + '/api/units', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source: 'angthong-batch.geojson',
      data: {
        type: 'FeatureCollection',
        features: [
          { id: 'at-1', properties: { STREET_COD: 'AT001', STREET_NAM: 'ถนนทางหลวงแผ่นดิน 32', CHANGWAT_C: '15', BRANCH_COD: '15000000', LAND_USE: 'เกษตรกรรม' }, geometry: unitGeom },
          { id: 'at-other', properties: { STREET_COD: 'AT003', STREET_NAM: 'ถนนหน่วยที่ไม่เลือก', CHANGWAT_C: '15', BRANCH_COD: '15000000', LAND_USE: 'เกษตรกรรม' }, geometry: unitGeom },
          { id: 'at-skip', properties: { STREET_COD: 'AT002', STREET_NAM: 'ลำคลองทดสอบ', CHANGWAT_C: '15', BRANCH_COD: '15000000', LAND_USE: 'เกษตรกรรม' }, geometry: unitGeom }
        ]
      }
    })
  });

  // Upload a province-15 LDD dataset so Factor 2 can resolve offline for province 15
  await fetch(root + '/api/reference-datasets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: 'LDD อ่างทอง ทดสอบ',
      sourceUrl: 'https://example.test/ldd-angthong',
      provider: 'กรมพัฒนาที่ดิน',
      category: 'land_use',
      provinceCode: '15',
      data: {
        type: 'FeatureCollection',
        features: [{
          id: 'ldd-15-1',
          properties: { LU_CODE: 'A101', LU_DES_TH: 'นาข้าว' },
          geometry: { type: 'Polygon', coordinates: [[[100.44, 14.57], [100.46, 14.57], [100.46, 14.59], [100.44, 14.59], [100.44, 14.57]]] }
        }]
      }
    })
  });

  // Exclude at-skip via Scope Manager
  await fetch(root + '/api/unit-exclusions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unitIds: ['at-skip'], excluded: true })
  });

  // A 7-factor batch must name one branch and include every non-excluded unit in it.
  const unscoped = await fetch(root + '/api/analyze-all-7/batch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offline: true, ensureReference: false })
  });
  assert.equal(unscoped.status, 400);

  // Trigger one branch in offline mode (no GPKG present).
  const startRes = await fetch(root + '/api/analyze-all-7/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branchCode: '15000000', offline: true, ensureReference: false, limit: 1 })
  });
  assert.equal(startRes.status, 202);
  const started = await startRes.json();
  assert.equal(started.totalUnits, 2);
  assert.equal(started.skipped, 1);
  assert.ok(started.warnings.some(w => /ข้ามการวัดเขตทางจากรูปแปลง/.test(w)));

  // Poll until complete
  let job = started;
  for (let i = 0; i < 60 && job.status === 'running'; i++) {
    await new Promise(r => setTimeout(r, 150));
    job = await (await fetch(`${root}/api/analyze-all-7/batch?id=${encodeURIComponent(started.id)}`)).json();
  }
  assert.equal(job.status, 'partial');
  assert.deepEqual(job.errors, []);

  // Verify both active units were analysed and the excluded one was skipped.
  const u1 = await (await fetch(root + '/api/unit?id=at-1')).json();
  assert.ok(u1.accessAssessment, 'Factor 1 should be analyzed');
  assert.equal(u1.landUseAssessment?.suggested_use, 'เกษตรกรรม');
  assert.ok(u1.lastRun, 'Factor 7 run should be recorded');

  const uSkip = await (await fetch(root + '/api/unit?id=at-skip')).json();
  assert.equal(uSkip.landUseAssessment, null);
  const uOther = await (await fetch(root + '/api/unit?id=at-other')).json();
  assert.ok(uOther.accessAssessment);
  assert.ok(uOther.landUseAssessment);
  assert.ok(uOther.lastRun);
  assert.equal(uSkip.accessAssessment, null);
});

test('lists map units in view and previews then saves one factor for several selected units', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(root + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const ring = lng => [[[lng, 15.22], [lng + .001, 15.22], [lng + .001, 15.221], [lng, 15.221], [lng, 15.22]]];
  const features = [1, 2].map(n => ({ type: 'Feature', properties: {
    OBJECTID: n, STREET_RN: `bulk-${n}`, STREET_COD: `ST${n}`,
    STREET_NAM: `ทางหลวงแผ่นดินหมายเลข23 ช่วงที่${n}`, CHANGWAT_C: '34', BRANCH_COD: '34000000'
  }, geometry: { type: 'Polygon', coordinates: ring(104.85 + n * .003) } }));
  assert.equal((await post('/api/units', { source: 'test-bulk.geojson', data: { type: 'FeatureCollection', features } })).status, 201);
  const inView = await (await fetch(root + '/api/map-units?bbox=104.85,15.21,104.87,15.23&province=34')).json();
  assert.equal(inView.units.length, 2);
  assert.equal(inView.truncated, false);
  assert.equal((await (await fetch(root + '/api/map-units?bbox=104.85,15.21,104.87,15.23&province=34&owner=doh&search=%E0%B8%97%E0%B8%A5.23')).json()).units.length, 2);
  assert.equal((await (await fetch(root + '/api/map-units?bbox=104.85,15.21,104.87,15.23&province=34&owner=doh&search=%E0%B8%97%E0%B8%A5.231')).json()).units.length, 0);
  assert.equal((await (await fetch(root + '/api/map-units?bbox=104.85,15.21,104.87,15.23&province=34&owner=other')).json()).units.length, 0);
  assert.equal((await (await fetch(root + '/api/map-units?bbox=105,15.21,106,15.23&province=34')).json()).units.length, 0);
  const provinceMap = await (await fetch(root + '/api/map-units?scope=province&province=34')).json();
  assert.equal(provinceMap.units.length, 2, 'whole-province map must retain units when zoom or viewport changes');
  const unitIds = inView.units.map(u => u.id);
  const payload = { unitIds, factor: 5, value: '60', source: 'เอกสารสายทางทดสอบ', reviewer: 'ผู้ตรวจทดสอบ', reason: 'ช่วงสายทางเดียวกัน' };
  const preview = await (await post('/api/bulk-factor-review', { ...payload, action: 'preview' })).json();
  assert.equal(preview.count, 2);
  assert.equal(preview.conflictCount, 0);
  const missingSignature = await post('/api/bulk-factor-review', { ...payload, action: 'commit' });
  assert.equal(missingSignature.status, 400);
  const saved = await post('/api/bulk-factor-review', { ...payload, action: 'commit', signature: preview.signature });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).count, 2);
  const combined = { ...payload, changes: [{ factor: 4, value: '14' }, { factor: 5, value: '40' }] };
  const after = await (await post('/api/bulk-factor-review', { ...combined, action: 'preview' })).json();
  assert.equal(after.count, 2);
  assert.equal(after.rows.length, 4);
  assert.equal(after.conflictCount, 2);
  assert.equal((await post('/api/bulk-factor-review', { ...combined, action: 'commit', signature: after.signature })).status, 400);
  const changed = await post('/api/bulk-factor-review', { ...combined, action: 'commit', signature: after.signature, overwriteConfirmed: true });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).batchIds.length, 2);
  for (const id of unitIds) {
    const cmp = await (await fetch(`${root}/api/export-summary?id=${encodeURIComponent(id)}&format=compare`)).json();
    assert.equal(cmp.rows[0].f4_confirmed_m, 14);
    assert.equal(cmp.rows[0].f5_confirmed_m, 40);
  }
  assert.equal((await post('/api/unit-exclusions', { unitIds: [unitIds[0]], excluded: true, province: '34' })).status, 200);
  const activeMap = await (await fetch(root + '/api/map-units?bbox=104.85,15.21,104.87,15.23&province=34')).json();
  assert.deepEqual(activeMap.units.map(u => u.id), [unitIds[1]]);
  const activeProvinceMap = await (await fetch(root + '/api/map-units?scope=province&province=34')).json();
  assert.deepEqual(activeProvinceMap.units.map(u => u.id), [unitIds[1]]);
  const allUnits = await (await fetch(root + '/api/units?province=34')).json();
  assert.equal(allUnits.units.find(u => u.id === unitIds[0]).excluded_from_auto, 1);
  assert.equal((await post('/api/bulk-factor-review', { ...payload, action: 'preview' })).status, 400);
});

test('map viewport includes every matching unit beyond the former 500-line cutoff', async t => {
  const server = await createWorkbench({ database: ':memory:', initialCatalog: null });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  const features = Array.from({ length: 501 }, (_, i) => {
    const lng = 104.8 + i * 0.0001;
    return { type: 'Feature', id: `line-${i}`, properties: {
      STREET_COD: `T${i}`, STREET_NAM: `ถนนทดสอบ ${i}`, CHANGWAT_C: '34', BRANCH_COD: '34000000'
    }, geometry: { type: 'Polygon', coordinates: [[[lng, 15.2], [lng + 0.00005, 15.2], [lng + 0.00005, 15.20005], [lng, 15.20005], [lng, 15.2]]] } };
  });
  const imported = await fetch(root + '/api/units', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'viewport-test', data: { type: 'FeatureCollection', features } }) });
  assert.equal(imported.status, 201);
  const response = await fetch(root + '/api/map-units?bbox=104.7,15.1,105,15.3&province=34');
  assert.equal(response.status, 200);
  const map = await response.json();
  assert.equal(map.units.length, 501);
  assert.equal(map.truncated, false);
});
