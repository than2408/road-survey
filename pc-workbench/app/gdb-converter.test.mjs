import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { branchCodes, convertGdb, findGdal, inspectGdb, listConvertedBranches, readConvertedRoad, locateGdb, stageGdbFilePath, cleanupStagedGdb } from './gdb-converter.mjs';
import { createWorkbench } from './server.mjs';

const exec = promisify(execFile);

test('GDAL and Python agree on Indian 1975 and WGS84 UTM zones 47/48 for ROAD and PARCEL', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'gdb-crs-zones-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { ogr2ogr } = await findGdal();
  const source = join(dir, 'utm.geojson');
  const ring = [[499995,1699995],[500005,1699995],[500005,1700005],[499995,1700005],[499995,1699995]];
  await writeFile(source, JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature',
    properties: { BRANCH_CODE: '99000000', STREET_RN: 'zone-test', STREET_CODE: 'S001', STREET_NAME: 'zone test' },
    geometry: { type: 'Polygon', coordinates: [ring] } }] }));
  const cases = [
    ['indian', 24047, 24048, [98.996885280156,15.3795240956599], [104.99614751661687,15.379618039800238]],
    ['wgs', 32647, 32648, [99,15.376777950197082], [105,15.376777950197082]]
  ];
  for (const [label, roadSrs, parcelSrs, roadExpected, parcelExpected] of cases) {
    const gdb = join(dir, `${label}.gdb`);
    await exec(ogr2ogr, ['-f','OpenFileGDB',gdb,source,'-nln','ROAD_99','-a_srs',`EPSG:${roadSrs}`]);
    await exec(ogr2ogr, ['-update',gdb,source,'-nln','PARCEL_99_01','-a_srs',`EPSG:${parcelSrs}`]);
    for (const usePythonFallback of [false,true]) {
      const out = await convertGdb({ path: gdb, roadLayer: 'ROAD_99', parcelLayer: 'PARCEL_99_01',
        branchCode: '99000000', outputDir: join(dir, `${label}-${usePythonFallback}`), usePythonFallback });
      const db = new DatabaseSync(out.path, { readOnly: true });
      try {
        for (const [table, expected] of [['road',roadExpected],['parcels',parcelExpected]]) {
          const col = db.prepare('SELECT column_name FROM gpkg_geometry_columns WHERE table_name=?').get(table).column_name;
          const box = db.prepare(`SELECT minx,miny,maxx,maxy FROM "rtree_${table}_${col}" LIMIT 1`).get();
          const center = [(box.minx + box.maxx) / 2,(box.miny + box.maxy) / 2];
          assert.ok(Math.abs(center[0] - expected[0]) < 0.00005 && Math.abs(center[1] - expected[1]) < 0.00005,
            `${label} ${usePythonFallback ? 'Python' : 'GDAL'} ${table}: ${center} expected ${expected}`);
        }
      } finally { db.close(); }
    }
  }
});

test('แปลงเฉพาะ ROAD_xx / PARCEL_xx_xx และกรอง BRANCH_CODE', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gdb-converter-test-'));
  let server;
  try {
    const { ogr2ogr, ogrinfo } = await findGdal();
    const source = join(dir, 'sample.gdb');
    const makeFeature = (id, code, x) => ({ type: 'Feature', properties: { id, BRANCH_CODE: code,
      CHANGWAT_CODE: code.slice(0, 2), STREET_RN: '999', STREET_CODE: `S${id}`,
      STREET_NAME: `ถนน ${id}`, STREET_VALUE: 1234 },
      geometry: { type: 'Polygon', coordinates: [[[x, 15], [x + .001, 15], [x + .001, 15.001], [x, 15.001], [x, 15]]] } });
    const file = join(dir, 'features.geojson');
    await writeFile(file, JSON.stringify({ type: 'FeatureCollection', features: [
      makeFeature('a', '34000000', 104.8), makeFeature('b', '35000000', 104.81)
    ] }));
    await exec(ogr2ogr, ['-f', 'OpenFileGDB', source, file, '-nln', 'ROAD_34']);
    await exec(ogr2ogr, ['-update', source, file, '-nln', 'PARCEL_34_01']);
    await exec(ogr2ogr, ['-update', source, file, '-nln', 'OTHER_34']);
    const inspected = await inspectGdb(source);
    assert.deepEqual(inspected.layers.map(x => x.name).sort(), ['PARCEL_34_01', 'ROAD_34']);
    assert.deepEqual(await branchCodes(source, 'PARCEL_34_01'), ['34000000', '35000000']);
    const output = await convertGdb({ path: source, roadLayer: 'ROAD_34',
      parcelLayer: 'PARCEL_34_01', branchCode: '34000000', outputDir: join(dir, 'out') });
    assert.deepEqual(output.counts, { road: 1, parcels: 1 });
    const { stdout } = await exec(ogrinfo, ['-ro', '-json', '-features', output.path, 'parcels']);
    const result = JSON.parse(stdout);
    assert.equal(result.layers[0].features[0].properties.BRANCH_CODE, '34000000');
    assert.ok((await readFile(output.path)).length > 0);
    assert.equal((await readConvertedRoad(output.path, { usePythonFallback: true })).features[0].properties.STREET_NAME, 'ถนน a');

    // Verify Python-only fallback works identically when GDAL CLI is not present.
    const pyInspected = await inspectGdb(source, { usePythonFallback: true });
    assert.deepEqual(pyInspected.layers.map(x => x.name).sort(), ['PARCEL_34_01', 'ROAD_34']);
    assert.deepEqual(await branchCodes(source, 'PARCEL_34_01', { usePythonFallback: true }), ['34000000', '35000000']);
    const pyOutput = await convertGdb({ path: source, roadLayer: 'ROAD_34',
      parcelLayer: 'PARCEL_34_01', branchCode: '34000000', outputDir: join(dir, 'out-py'), usePythonFallback: true });
    assert.deepEqual(pyOutput.counts, { road: 1, parcels: 1 });

    const projectData = join(dir, 'app', 'data');
    const projectGpkg = join(projectData, 'converted-gpkg');
    await mkdir(projectData, { recursive: true });
    server = await createWorkbench({ database: join(projectData, 'workbench.sqlite'),
      initialCatalog: null, gpkgDirectory: projectGpkg, archiveDirectory: dir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const root = `http://127.0.0.1:${server.address().port}`;
    const post = (path, body) => fetch(root + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const savedUnit = { type: 'Feature', id: 'existing', properties: {
      STREET_COD: 'S001', STREET_NAM: 'หน่วยที่ตรวจแล้ว', CHANGWAT_C: '34', BRANCH_COD: '34000000'
    }, geometry: makeFeature('existing', '34000000', 104.8).geometry };
    assert.equal((await post('/api/units', { source: 'original', data: {
      type: 'FeatureCollection', features: [savedUnit]
    } })).status, 201);
    assert.equal((await post('/api/unit-exclusions', { unitIds: ['existing'], excluded: true })).status, 200);
    assert.equal((await post('/api/project/reset', {})).status, 400);
    assert.equal((await post('/api/gdb/convert', { path: source, roadLayer: 'ROAD_34',
      parcelLayer: 'PARCEL_34_01', branchCode: '34000000' })).status, 400);
    const convertedResponse = await post('/api/gdb/convert', { path: source, roadLayer: 'ROAD_34',
      parcelLayer: 'PARCEL_34_01', branchCode: '34000000', replaceConfirmed: true });
    assert.equal(convertedResponse.status, 201);
    const convertedBody = await convertedResponse.json();
    assert.equal(convertedBody.counts.parcels, 1);
    assert.equal(convertedBody.imported.added, 1);
    assert.equal(convertedBody.imported.reason, 'new_project');
    const existingScope = await (await fetch(root + '/api/unit-exclusions?branch=34000000')).json();
    assert.equal(existingScope.total, 1);
    assert.equal(existingScope.excludedCount, 0);
    assert.equal(existingScope.units[0].id, 'gdb:34000000:999');

    const otherConvert = await post('/api/gdb/convert', { path: source, roadLayer: 'ROAD_34',
      parcelLayer: 'PARCEL_34_01', branchCode: '35000000', replaceConfirmed: true });
    assert.equal(otherConvert.status, 201);
    assert.equal((await otherConvert.json()).imported.added, 1);
    const otherScope = await (await fetch(root + '/api/unit-exclusions?province=35&branch=35000000')).json();
    assert.equal(otherScope.total, 1);
    assert.equal(otherScope.units[0].code, 'Sb');
    assert.equal(otherScope.units[0].name, 'ถนน b');
    assert.equal(otherScope.units[0].id, 'gdb:35000000:999');
    assert.equal((await (await fetch(root + '/api/unit-exclusions?branch=34000000')).json()).total, 0);
    const stored = new DatabaseSync(join(projectData, 'workbench.sqlite'), { readOnly: true });
    try {
      const source = stored.prepare("SELECT payload FROM source_snapshots WHERE unit_id='gdb:35000000:999'").get();
      assert.equal(JSON.parse(source.payload).fields.STREET_VAL, 1234);
      assert.equal(JSON.parse(source.payload).fields.CHANGWAT_C, '35');
    } finally { stored.close(); }

    const recovered = await createWorkbench({ database: join(dir, 'recovered.sqlite'),
      initialCatalog: null, gpkgDirectory: projectGpkg });
    recovered.listen(0, '127.0.0.1');
    await once(recovered, 'listening');
    const recoveredRoot = `http://127.0.0.1:${recovered.address().port}`;
    const recoveredScope = await (await fetch(recoveredRoot + '/api/unit-exclusions')).json();
    assert.equal(recoveredScope.total, 1);
    assert.deepEqual(recoveredScope.units.map(u => u.id).sort(), ['gdb:35000000:999']);
    const recoveredUnit = await (await fetch(recoveredRoot + '/api/unit?id=gdb%3A35000000%3A999')).json();
    assert.equal(recoveredUnit.geometryVersions.length, 1);
    assert.equal(recoveredUnit.unit.province_code, '35');
    await new Promise(done => recovered.close(done));
    const reopened = await createWorkbench({ database: join(dir, 'recovered.sqlite'),
      initialCatalog: null, gpkgDirectory: projectGpkg });
    reopened.listen(0, '127.0.0.1');
    await once(reopened, 'listening');
    const reopenedRoot = `http://127.0.0.1:${reopened.address().port}`;
    assert.equal((await (await fetch(reopenedRoot + '/api/unit-exclusions')).json()).total, 1);
    await new Promise(done => reopened.close(done));

    // Verify drag-drop local resolution, converted GPKG listing, and staging path safety.
    const convertedList = await listConvertedBranches(join(dir, 'out'));
    assert.deepEqual(convertedList.map(b => b.branchCode), ['34000000']);
    const located = await locateGdb({ folderName: 'sample.gdb', samples: [] }, [dir]);
    assert.equal(located.path, await realpath(source));
    const stagingRoot = join(dir, 'staged');
    const staged = stageGdbFilePath(stagingRoot, 'sess_1', 'ข้อมูลทดสอบ.gdb', 'gdb');
    assert.ok(staged.filePath.startsWith(resolve(stagingRoot)));
    assert.throws(() => stageGdbFilePath(stagingRoot, '../bad', 'sample.gdb', 'gdb'));
    await cleanupStagedGdb(stagingRoot);
  } finally {
    if (server?.listening) await new Promise(done => server.close(done));
    const safe = await realpath(dir).catch(() => null);
    if (safe && safe.startsWith(resolve(tmpdir()) + '\\') && safe.includes('gdb-converter-test-')) {
      await rm(safe, { recursive: true, force: true });
    }
  }
});
