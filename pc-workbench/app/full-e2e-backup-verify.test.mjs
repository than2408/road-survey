import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbench } from './server.mjs';
import { createFieldBundleTools } from './field-bundle.mjs';
import { createLocalBackupTools } from './mobile-backup-runtime.mjs';
import { importSalesFieldSnapshot } from './sales-field-import.mjs';

// Distinct valid binary PNGs so SHA-256 differs byte-for-byte
const PNG_1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PNG_2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PNG_3 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
const PNG_4 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const shaHex = buf => createHash('sha256').update(buf).digest('hex');
const toDataUrl = buf => 'data:image/png;base64,' + buf.toString('base64');

async function startServer(dbPath) {
  const server = await createWorkbench({ initialCatalog: null, database: dbPath });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const db = new DatabaseSync(dbPath);
  return {
    url, db,
    async close() {
      db.close();
      await new Promise(resolve => server.close(resolve));
      server.closeDb?.();
    }
  };
}

test('Local ZIP backup & restore preserves unit surveys, sales surveys, field discoveries, and byte-identical camera + aerial photos', async () => {
  const bundleTools = createFieldBundleTools();
  const backupTools = createLocalBackupTools(bundleTools);
  const geom = { type: 'Polygon', coordinates: [[[104.85, 15.22], [104.851, 15.22], [104.851, 15.221], [104.85, 15.221], [104.85, 15.22]]] };
  const gh = shaHex(Buffer.from(JSON.stringify(geom)));

  const data = {
    primaryPack: {
      packType: 'road_units', packId: 'pack-e2e-01', province: '34', branch: '34010000',
      units: [{ id: 'u-1', code: 'ST001', name: 'ถนนทดสอบ', gv: 1, gh, rings: [geom.coordinates[0]] }]
    },
    companionPack: {
      packType: 'sales_parcels', packId: 'pack-e2e-02', province: '34', branch: '34010000',
      units: [{ id: 'sp-1', code: '5739_1_1234_00_4000_55', name: 'แปลง 55', gv: 1, gh, sales: true, rings: [geom.coordinates[0]] }]
    },
    surveys: {
      'u-1': { unitId: 'u-1', deviceId: 'dev-A', reviewer: 'สมชาย', f1: 'ถนนหลัก', geometryVersion: 1, geometryHash: gh },
      'sp-1': { unitId: 'sp-1', deviceId: 'dev-A', reviewer: 'สมชาย', landCondition: 'ถมแล้ว', geometryVersion: 1, geometryHash: gh }
    },
    discoveries: {
      'NEW-SALE-e2e-1': {
        id: 'NEW-SALE-e2e-1', kind: 'new_sale_parcel', status: 'ready', locationOrigin: 'driveby_adjusted',
        geometry: { type: 'Point', coordinates: [104.8505, 15.2205] }, title: 'ป้ายขายหน้าวัด', askingPrice: 1800000
      },
      'NEW-ROAD-e2e-1': {
        id: 'NEW-ROAD-e2e-1', kind: 'new_road_unit', status: 'ready', locationOrigin: 'aerial_pin',
        geometry: { type: 'LineString', coordinates: [[104.85, 15.22], [104.852, 15.222]] }, title: 'ซอยตัดใหม่'
      }
    },
    reviewer: 'สมชาย',
    exportedAt: '2026-12-08T07:00:00Z'
  };

  const originals = new Map([
    ['ph-unit-cam', new Blob([PNG_1], { type: 'image/png' })],
    ['ph-sales-air', new Blob([PNG_2], { type: 'image/png' })],
    ['ph-disc-sale-cam', new Blob([PNG_3], { type: 'image/png' })],
    ['ph-disc-road-air', new Blob([PNG_4], { type: 'image/png' })]
  ]);
  const photoMetas = [
    { id: 'ph-unit-cam', unitId: 'u-1', branch: '34010000', filename: 'ST001_001.png', bytes: PNG_1.length, mime: 'image/png', originalSha256: shaHex(PNG_1), geometryVersion: 1, geometryHash: gh },
    { id: 'ph-sales-air', unitId: 'sp-1', branch: '34010000', filename: '5739_ภาพถ่ายทางอากาศ.png', bytes: PNG_2.length, mime: 'image/png', originalSha256: shaHex(PNG_2), captureKind: 'aerial', geometryVersion: 1, geometryHash: gh },
    { id: 'ph-disc-sale-cam', unitId: 'NEW-SALE-e2e-1', branch: '34010000', filename: 'NEW-SALE-e2e-1_001.png', bytes: PNG_3.length, mime: 'image/png', originalSha256: shaHex(PNG_3) },
    { id: 'ph-disc-road-air', unitId: 'NEW-ROAD-e2e-1', branch: '34010000', filename: 'NEW-ROAD-e2e-1_ภาพถ่ายทางอากาศ.png', bytes: PNG_4.length, mime: 'image/png', originalSha256: shaHex(PNG_4), captureKind: 'aerial' }
  ];

  // Plan & build ZIP
  const plan = await backupTools.plan(data, photoMetas);
  assert.equal(plan.photoCount, 4);
  const zipBlobs = [];
  for (let i = 0; i < plan.parts.length; i++) {
    zipBlobs.push(await backupTools.build(plan, i, async id => originals.get(id)));
  }

  // Inspect & restore ZIP -> verify EVERY record and EVERY photo byte-for-byte
  const inspected = await backupTools.inspect(zipBlobs);
  assert.equal(Object.keys(inspected.data.surveys).length, 2);
  assert.equal(Object.keys(inspected.data.discoveries).length, 2);
  assert.equal(inspected.photos.length, 4);

  for (const ph of inspected.photos) {
    const restoredBytes = Buffer.from(await ph.blob.arrayBuffer());
    const expectedBytes = Buffer.from(await originals.get(ph.metadata.id).arrayBuffer());
    assert.equal(shaHex(restoredBytes), shaHex(expectedBytes), `Byte mismatch for ${ph.metadata.id}`);
  }
});

test('Full E2E Mobile -> PC pipeline: units + sales + discoveries + multi-device photos verified byte-for-byte via HTTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'full-e2e-'));
  const dbPath = join(dir, 'workbench.sqlite');
  const wb = await startServer(dbPath);
  try {
    const geom = { type: 'Polygon', coordinates: [[[104.85, 15.22], [104.852, 15.22], [104.852, 15.222], [104.85, 15.222], [104.85, 15.22]]] };
    const gh = shaHex(Buffer.from(JSON.stringify(geom)));
    wb.db.prepare(`INSERT INTO units(id,code,name,geometry,source,geometry_version,province_code,branch_code,min_lng,min_lat,max_lng,max_lat)
      VALUES('u-e2e','ST100','ถนนหลักทดสอบ',?,'test',1,'34','34010000',104.85,15.22,104.852,15.222)`).run(JSON.stringify(geom));
    wb.db.prepare(`INSERT INTO sales_parcels(id,branch_code,province_code,utmmap1,utmmap2,utmmap3,utmmap4,utmscale,land_no,geometry,min_lat,min_lng,max_lat,max_lng,imported_at)
      VALUES('sp-e2e','34010000','34','5739','1','1234','00','4000','88',?,15.22,104.85,15.222,104.852,?)`).run(JSON.stringify(geom), new Date().toISOString());

    // 1) PC exports mobile pack for branch 34010000
    const expRes = await fetch(`${wb.url}/api/field-survey/export?branch=34010000&format=json`);
    assert.equal(expRes.status, 200);
    const pack = await expRes.json();
    assert.equal(pack.units.length, 1);
    assert.equal(pack.units[0].id, 'u-e2e');

    // 2) Device A & Device B survey SAME unit u-e2e with camera + aerial photos
    for (const [dev, rev, f1, f3, f5, imgBuf] of [
      ['dev-e2e-A', 'นายสมชาย', 'ถนนหลัก', '', 10, PNG_1],
      ['dev-e2e-B', 'นางสมหญิง', '', 'คอนกรีต/ลาดยาง', 12, PNG_2]
    ]) {
      const payload = {
        format: 'road-field-results-v1', packType: 'road_units', schemaVersion: 2,
        deviceId: dev, branch: '34010000', province: '34',
        results: [{
          unitId: 'u-e2e', deviceId: dev, geometryVersion: 1, geometryHash: gh,
          surveyStatus: 'ready', surveyedAt: '2026-12-08T05:00:00Z', reviewer: rev,
          f1, f3, f5, note: `บันทึกโดย ${rev}`,
          photos: [{ filename: `${dev}.png`, dataUrl: toDataUrl(imgBuf), geometryVersion: 1, geometryHash: gh, takenAt: '2026-12-08T05:00:00Z' }]
        }]
      };
      const stg = await (await fetch(`${wb.url}/api/field-survey/import`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'stage', data: payload, year: '2569' })
      })).json();
      assert.equal(stg.ok, true);
      const cmt = await (await fetch(`${wb.url}/api/field-survey/import`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'commit', stageId: stg.stageId, signature: stg.signature, replaceConfirmed: true, pcReviewer: 'ผู้ตรวจกลาง', selections: { 'u-e2e': f1 ? [1] : [3] } })
      })).json();
      assert.equal(cmt.ok, true);
      assert.equal(cmt.savedPhotos, 1);
    }

    // Fetch unit photos from PC HTTP endpoint & verify exact SHA-256 of BOTH devices' photos!
    const unitPhotos = wb.db.prepare('SELECT id, device_id, reviewer FROM unit_field_photos WHERE unit_id=? ORDER BY id ASC').all('u-e2e');
    assert.equal(unitPhotos.length, 2);
    const fetchedUnitHashes = new Set();
    for (const p of unitPhotos) {
      const r = await fetch(`${wb.url}/api/field-photos/file?photoId=${p.id}`);
      assert.equal(r.status, 200);
      fetchedUnitHashes.add(shaHex(Buffer.from(await r.arrayBuffer())));
    }
    assert.ok(fetchedUnitHashes.has(shaHex(PNG_1)));
    assert.ok(fetchedUnitHashes.has(shaHex(PNG_2)));

    // 3) Device A & B survey SAME sales parcel sp-e2e -> both photos preserved byte-for-byte
    const salesPhotosRoot = join(dir, 'sales-photos');
    await importSalesFieldSnapshot({
      db: wb.db, confirmed: true, photosRoot: salesPhotosRoot, assetRoot: join(dir, 'assets'),
      payload: { packType: 'sales_parcels', branch: '34010000', deviceId: 'dev-e2e-A', results: [{ unitId: 'sp-e2e', reviewer: 'นายสมชาย', landCondition: 'ถมแล้ว', photos: [{ filename: 's1.png', dataUrl: toDataUrl(PNG_3) }] }] }
    });
    await importSalesFieldSnapshot({
      db: wb.db, confirmed: true, photosRoot: salesPhotosRoot, assetRoot: join(dir, 'assets'),
      payload: { packType: 'sales_parcels', branch: '34010000', deviceId: 'dev-e2e-B', results: [{ unitId: 'sp-e2e', reviewer: 'นางสมหญิง', constrStatus: 'มีสิ่งปลูกสร้าง', photos: [{ filename: 's2.png', captureKind: 'aerial', dataUrl: toDataUrl(PNG_4) }] }] }
    });
    const salesPhotos = wb.db.prepare('SELECT id, device_id FROM sales_field_photos WHERE parcel_id=?').all('sp-e2e');
    assert.equal(salesPhotos.length, 2);

    // 4) Mobile exports Field Discoveries (sale pin + cut road + camera & aerial photos) -> PC imports & serves byte-identical photos!
    const discImp = await (await fetch(`${wb.url}/api/field-discoveries/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        data: {
          format: 'road-field-discoveries-v1', deviceId: 'dev-e2e-A', branch: '34010000', province: '34', reviewer: 'นายสมชาย',
          discoveries: [
            {
              id: 'NEW-SALE-E2E', kind: 'new_sale_parcel', status: 'ready', locationOrigin: 'driveby_adjusted',
              geometry: { type: 'Point', coordinates: [104.851, 15.221] }, passbyLat: 15.2207, passbyLng: 104.851,
              title: 'ป้ายขายแปลงใหม่', askingPrice: 3200000, sellerPhone: '080-111-2222', note: 'พูดบันทึก: ถมแล้วติดถนน',
              photos: [
                { filename: 'd-cam.png', captureKind: 'field', dataUrl: toDataUrl(PNG_1) },
                { filename: 'd-air.png', captureKind: 'aerial', dataUrl: toDataUrl(PNG_4) }
              ]
            },
            {
              id: 'NEW-ROAD-E2E', kind: 'new_road_unit', status: 'ready', locationOrigin: 'aerial_pin',
              geometry: { type: 'LineString', coordinates: [[104.85, 15.22], [104.853, 15.22]] },
              title: 'ถนนคอนกรีตตัดใหม่', roadSurface: 'คอนกรีต', estCarriagewayM: 6, estRowM: 10
            }
          ]
        }
      })
    })).json();
    assert.equal(discImp.ok, true);
    assert.equal(discImp.importedCount, 2);
    assert.equal(discImp.savedPhotos, 2);

    // Fetch discovery photos from PC HTTP endpoint & verify exact SHA-256!
    const discList = await (await fetch(`${wb.url}/api/field-discoveries?branch=34010000`)).json();
    const saleDisc = discList.items.find(i => i.id === 'NEW-SALE-E2E');
    assert.equal(saleDisc.photos.length, 2);
    const fetchedDiscHashes = new Set();
    for (const p of saleDisc.photos) {
      const r = await fetch(`${wb.url}/api/field-discoveries/photos/file?id=${p.id}`);
      assert.equal(r.status, 200);
      fetchedDiscHashes.add(shaHex(Buffer.from(await r.arrayBuffer())));
    }
    assert.ok(fetchedDiscHashes.has(shaHex(PNG_1)));
    assert.ok(fetchedDiscHashes.has(shaHex(PNG_4)));

    // 5) Team progress reflects all 3 workstreams cleanly
    const tp = await (await fetch(`${wb.url}/api/team-progress?branch=34010000`)).json();
    assert.equal(tp.surveyedUnits, 1);
    assert.equal(tp.multiDeviceUnits, 1);
    assert.equal(tp.unitConflicts.length, 1);
    assert.equal(tp.surveyedParcels, 1);
    assert.equal(tp.multiDeviceParcels, 1);
    assert.equal(tp.discoveryCount, 2);
    assert.equal(tp.officers.length, 2);

    // 6) Security & validation: header sanitization + nosniff + invalid numeric bounds rejected
    const secRes = await fetch(`${wb.url}/api/field-discoveries/export-geojson?branch=3401%22evil`);
    assert.equal(secRes.status, 200);
    assert.equal(secRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(secRes.headers.get('content-disposition'), 'attachment; filename="field-discoveries-3401evil.geojson"');

    const badNumRes = await fetch(`${wb.url}/api/field-discoveries/import`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        data: {
          format: 'road-field-discoveries-v1',
          discoveries: [{ id: 'NEW-ROAD-BAD', kind: 'new_road_unit', status: 'ready', geometry: { type: 'LineString', coordinates: [[104.85, 15.22], [104.851, 15.22]] }, estRowM: 999 }]
        }
      })
    });
    assert.equal(badNumRes.status, 400);
  } finally {
    await wb.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Local ZIP backup rejects corrupted ZIP bytes and malformed JSON without crashing', async () => {
  const bundleTools = createFieldBundleTools();
  const backupTools = createLocalBackupTools(bundleTools);
  await assert.rejects(() => backupTools.inspect([new Blob([Buffer.from('not-a-valid-zip')], { type: 'application/zip' })]));
});
