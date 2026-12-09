import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { convertGdb, findGdal, inspectGdb } from './gdb-converter.mjs';
import { createWorkbench } from './server.mjs';
import { bounds, pointInUnit } from './geo.mjs';
import { readConvertedVillages, roadInsidePoint, splitVillageRoads } from './village-surveys.mjs';

const exec = promisify(execFile);
const rect = (west, south, east, north) => ({
  type: 'Polygon',
  coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]]
});
const collection = features => ({ type: 'FeatureCollection', features });
const villageShape = rect(104.80, 15.00, 104.81, 15.01);
const insideShape = rect(104.802, 15.003, 104.808, 15.0031);
const boundaryShape = rect(104.795, 15.006, 104.805, 15.0061);
const outsideShape = rect(104.813, 15.002, 104.816, 15.0021);
const office = '34000000';
const otherOffice = '34010000';

test('one INSIDE point stays in the road for concave polygons, holes and multipart roads', () => {
  const shapes = [
    insideShape,
    { type: 'Polygon', coordinates: [
      [[104,15],[104.01,15],[104.01,15.01],[104.007,15.01],[104.007,15.003],[104.003,15.003],[104.003,15.01],[104,15.01],[104,15]]
    ] },
    { type: 'Polygon', coordinates: [
      [[104,15],[104.01,15],[104.01,15.01],[104,15.01],[104,15]],
      [[104.002,15.002],[104.008,15.002],[104.008,15.008],[104.002,15.008],[104.002,15.002]]
    ] },
    { type: 'MultiPolygon', coordinates: [insideShape.coordinates, outsideShape.coordinates] }
  ];
  for (const shape of shapes) {
    const point = roadInsidePoint(shape);
    assert.equal(point.length, 2);
    assert.ok(pointInUnit(...point, shape));
  }
});

test('single INSIDE point and names determine matching despite boundary spill and ignore STREET_CODE', () => {
  const block = { id: 'block', name: 'หมู่บ้านสวนสวยริมคลอง เฟส 1', geometry: villageShape, bbox: bounds(villageShape) };
  const feature = (id, geometry, name) => ({ id, geometry, properties: { STREET_NAME: name, STREET_CODE: 'same-code' } });
  const through = rect(104.7999,15.004,104.8101,15.0041);
  const features = [
    feature('village', through, 'ถนนหมู่บ้าน สวนสวย-ริมคลอง (เฟส ๑)'),
    feature('public', insideShape, 'ถนนสาธารณะ'),
    feature('outside-point', rect(104.79,15.004,104.801,15.0041), block.name),
    feature('wrong-phase', insideShape, 'สวนสวยริมคลอง เฟส 2'),
    feature('typo', insideShape, 'สวนสวยริมคลอ่ง เฟส 1')
  ];
  for (const ordered of [features, [...features].reverse()]) {
    const result = splitVillageRoads(collection(ordered), [block]);
    assert.deepEqual(result.links.filter(link => link.internal).map(link => link.feature.id).sort(), ['typo','village']);
    assert.deepEqual(result.ordinary.features.map(feature => feature.id).sort(), ['outside-point','public','wrong-phase']);
    assert.equal(result.links.find(link => link.feature.id === 'outside-point').basis, 'inside_point_outside');
  }
  const ambiguous = splitVillageRoads(collection([features[0]]), [block, {...block,id:'other'}]);
  assert.equal(ambiguous.internalCount, 0);
  assert.ok(ambiguous.links.every(link => link.basis === 'ambiguous'));
});

test('GDB village conversion, road partition and versioned village survey API', async () => {
  const root = await mkdtemp(join(tmpdir(), 'road-village-test-'));
  const source = join(root, 'example.gdb');
  const road = (id, geometry, branch = office, name = `ถนน ${id}`) => ({ type: 'Feature', id, geometry, properties: {
    STREET_RN: id, STREET_CODE: id, STREET_NAME: name, BRANCH_CODE: branch
  } });
  const roads = [
    road('inside', insideShape, office, 'ถนนหมู่บ้านตัวอย่าง'), road('boundary', boundaryShape), road('outside', outsideShape),
    road('public-overlap', rect(104.8002, 15.0064, 104.8098, 15.0066)),
    road('other', insideShape, otherOffice)
  ];
  let server;
  try {
    const { ogr2ogr } = await findGdal();
    const roadsPath = join(root, 'road.geojson');
    const villagesPath = join(root, 'block.geojson');
    await writeFile(roadsPath, JSON.stringify(collection(roads)));
    await writeFile(villagesPath, JSON.stringify(collection([
      { type: 'Feature', geometry: villageShape, properties: {
        STREET_CODE: 'B001', STREET_NAME: 'หมู่บ้านตัวอย่าง', BRANCH_CODE: office, BLOCK_FIX_RN: '3254'
      } }
    ])));
    await exec(ogr2ogr, ['-f', 'OpenFileGDB', source, roadsPath, '-nln', 'ROAD_48']);
    await exec(ogr2ogr, ['-update', source, roadsPath, '-nln', 'PARCEL_48_34']);
    await exec(ogr2ogr, ['-update', source, villagesPath, '-nln', 'BLOCK_FIX_48']);

    const options = { path: source, roadLayer: 'ROAD_48', parcelLayer: 'PARCEL_48_34', blockLayer: 'BLOCK_FIX_48' };
    for (const usePythonFallback of [false, true]) {
      const inspected = await inspectGdb(source, { usePythonFallback });
      assert.equal(inspected.layers.find(layer => layer.name === 'BLOCK_FIX_48').kind, 'block_fix');
      const settings = { ...options, usePythonFallback, outputDir: join(root, 'converted') };
      const converted = await convertGdb({ ...settings, branchCode: office });
      assert.deepEqual(converted.counts, { road: 4, parcels: 4, block_fix: 1 });
      const [village] = readConvertedVillages(converted.path, office);
      assert.equal(village.name, 'หมู่บ้านตัวอย่าง');
      assert.equal(village.sourceRef, '3254');
      const partition = splitVillageRoads(collection(roads.slice(0, 4)), [village]);
      assert.deepEqual(partition.ordinary.features.map(f => f.id), ['boundary', 'outside', 'public-overlap']);
      assert.deepEqual(partition.links.map(link => link.internal), [true, false, false]);
      const empty = await convertGdb({ ...settings, branchCode: otherOffice });
      assert.equal(empty.counts.road, 1);
      assert.equal(empty.counts.block_fix ?? 0, 0);
      assert.deepEqual(readConvertedVillages(empty.path, otherOffice), []);
    }

    const dataDirectory = join(root, 'project-data');
    await mkdir(dataDirectory);
    server = await createWorkbench({ database: join(dataDirectory, 'test.sqlite'), initialCatalog: null, recoverGpkg: false });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const get = async path => (await fetch(base + path)).json();
    const post = async (path, data) => {
      const response = await fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
      });
      return { status: response.status, body: await response.json() };
    };
    const converted = await post('/api/gdb/convert', { ...options, branchCode: office, replaceConfirmed: true });
    assert.equal(converted.status, 201, converted.body.error);
    assert.equal(converted.body.imported.villages, 1);
    assert.equal(converted.body.imported.internalRoads, 1);
    assert.equal(converted.body.imported.boundaryRoads, 2);
    const general = await get('/api/unit-exclusions');
    assert.deepEqual(general.units.map(item => item.code).sort(), ['boundary', 'outside', 'public-overlap']);
    const pack = await get(`/api/field-survey/export?format=json&branch=${office}`);
    assert.deepEqual(pack.units.map(item => item.code).sort(), ['boundary', 'outside', 'public-overlap']);
    const repeatedRoad = await post('/api/units', { data: collection([roads[0]]) });
    assert.equal(repeatedRoad.body.excludedVillageRoads, 1);
    assert.equal((await get('/api/unit-exclusions')).total, 3);
    const publicId = general.units.find(item => item.code === 'public-overlap').id;
    const savedPublic = (await get(`/api/unit?id=${encodeURIComponent(publicId)}`)).unit;
    const repeatedPublic = await post('/api/units', { data: collection([
      { ...roads[3], id: publicId, geometry: savedPublic.geometry }
    ]) });
    assert.equal(repeatedPublic.status, 201, repeatedPublic.body.error);
    assert.equal(repeatedPublic.body.excludedVillageRoads, undefined);
    assert.equal(repeatedPublic.body.skipped, 1);

    const year = '2569';
    const { villages } = await get(`/api/villages?year=${year}`);
    const [village] = villages;
    assert.equal(village.internal_roads, 1);
    const readVillage = () => get(`/api/villages?id=${village.id}&year=${year}`);
    assert.equal((await readVillage()).current, null);
    assert.equal((await post('/api/osm', { id: village.id })).status, 400);
    assert.equal((await post('/api/access-assessment', { id: village.id })).status, 400);
    const villageData = await readVillage();
    const assigned = villageData.roads.find(road => road.internal);
    assert.equal((await post('/api/osm', { id: assigned.road_id })).status, 400);
    const renamed = await post('/api/units', { data: collection([{
      ...roads[0], id: assigned.road_id, properties: { ...roads[0].properties, STREET_NAME: 'เปลี่ยนชื่อ' }
    }]) });
    assert.equal(renamed.body.excludedVillageRoads, 1);
    assert.equal((await get('/api/unit-exclusions')).total, 3);
    const path = '/api/villages/surveys';
    const draft = { id: village.id, year, revision: 0, surveyedOn: '2026-12-09', reviewer: 'เจ้าหน้าที่ทดสอบ',
      factors: { f1: 'ถนนรอง', f9: 12.5, phase: 'เฟส 1', projectArea: 1000, soldArea: 725, guards: 'ไม่มี', f13: 'มีแต่ยังไม่พร้อมใช้งาน' } };
    assert.equal((await post(path, { ...draft, factors: { projectArea: 100, soldArea: 101 } })).status, 400);
    const saved = await post(path, draft);
    assert.equal(saved.status, 201, saved.body.error);
    assert.ok(Math.abs(saved.body.survey.commonAreaPercent - 27.5) < 1e-9);
    assert.equal(saved.body.survey.factors.guards, 'ไม่มี');
    assert.equal(saved.body.survey.factors.perimeter, undefined);
    assert.equal((await post(path, draft)).status, 400);
    const revision = await post(path, { ...draft, revision: saved.body.survey.id,
      factors: { ...draft.factors, areaEvidence: 'ผังโครงการ A' } });
    assert.equal(revision.status, 201, revision.body.error);
    const details = await readVillage();
    assert.equal(details.current.factors.areaEvidence, 'ผังโครงการ A');
    assert.equal(details.history.length, 2);
    const generalAfter = await get('/api/unit-exclusions');
    assert.deepEqual(generalAfter.units.map(item => item.code).sort(), ['boundary', 'outside', 'public-overlap']);
    assert.equal(details.roads.length, 3);
    assert.ok(details.roads.some(road => road.code === 'public-overlap' && road.basis === 'name_review'));
    assert.equal((await get(`/api/villages?id=${village.id}&year=2570`)).current, null);
    const replace = await post('/api/gdb/convert', { ...options, branchCode: otherOffice, replaceConfirmed: true });
    assert.equal(replace.status, 201, replace.body.error);
    assert.equal(replace.body.imported.added, 1);
    assert.equal(replace.body.imported.villages, 0);
    assert.equal((await get('/api/villages')).villages.length, 0);
    assert.equal((await get('/api/unit-exclusions')).units[0].code, 'other');
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
