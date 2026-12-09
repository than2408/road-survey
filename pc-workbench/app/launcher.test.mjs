import assert from 'node:assert/strict';
import test from 'node:test';
import { isNodeTasklist, needsRestart, portOwnerFromNetstat } from './start-road-data.mjs';
import { discoverPythons, ensurePythonDependencies, missingPackagesFor } from './runtime-setup.mjs';

test('launcher restarts a stale build even when the old server exposes current routes', () => {
  const provinces = { status: 200, data: { provinces: [{ code: '34', officeCount: 1 }] } };
  assert.equal(needsRestart({ build: 'old' }, 'new', provinces), true);
  assert.equal(needsRestart({ build: 'new' }, 'new', provinces), false);
  assert.equal(needsRestart({ build: 'new' }, 'new', null), true);
});

test('restart helper identifies only the exact localhost listener and Node process', () => {
  const table = `  TCP    127.0.0.1:8080    0.0.0.0:0    LISTENING    100\r\n`
    + `  TCP    127.0.0.1:8090    0.0.0.0:0    LISTENING    4321\r\n`
    + `  TCP    127.0.0.1:8091    0.0.0.0:0    LISTENING    9000\r\n`;
  assert.equal(portOwnerFromNetstat(table), 4321);
  assert.equal(portOwnerFromNetstat('  TCP    0.0.0.0:8090    0.0.0.0:0    LISTENING    9000'), null);
  assert.equal(isNodeTasklist('"node.exe","4321","Console","1","80,000 K"'), true);
  assert.equal(isNodeTasklist('"chrome.exe","4321","Console","1","80,000 K"'), false);
});

test('runtime dependency helper detects missing packages and discovers Python dynamically', async () => {
  assert.deepEqual(
    missingPackagesFor({ shapely: false, pyproj: false, pyogrio: false, 'osgeo.ogr': false }),
    ['shapely', 'pyproj', 'pyogrio']
  );
  assert.deepEqual(
    missingPackagesFor({ shapely: true, pyproj: true, pyogrio: false, 'osgeo.ogr': true }, { needPyogrio: false }),
    []
  );
  assert.deepEqual(
    missingPackagesFor({ shapely: true, pyproj: true, pyogrio: false, 'osgeo.ogr': true }, { needPyogrio: true }),
    ['pyogrio']
  );
  const pythons = await discoverPythons();
  assert.ok(pythons.length >= 1, 'should find at least one Python installation on the machine');
  const check = await ensurePythonDependencies({ install: false });
  assert.equal(check.ok, true);
});
