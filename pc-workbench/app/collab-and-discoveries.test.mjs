import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbench } from './server.mjs';
import { mergeUnitDeviceSurveys } from './field-merge.mjs';
import { importSalesFieldSnapshot } from './sales-field-import.mjs';

async function startTestServer(dbPath) {
  const server = await createWorkbench({ initialCatalog: null, database: dbPath });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}`;
  const db = new DatabaseSync(dbPath);
  return {
    url,
    db,
    async close() {
      db.close();
      await new Promise(resolve => server.close(resolve));
      server.closeDb?.();
    }
  };
}

const TINY_PNG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function api(baseUrl, path, opts) {
  const res = await fetch(`${baseUrl}${path}`, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

test('mergeUnitDeviceSurveys is order-independent, merges agreed/single/conflict factors, and respects cleared fields', () => {
  const rowA = {
    id: 1, device_id: 'dev-A', reviewer: 'สมชาย', surveyed_at: '2026-12-08T01:00:00Z',
    f1: 'ถนนรอง', f2: '', f3: 'ลาดยาง', f4: 6, f5: 10, f6: '', f7: '',
    note: 'ฝั่งซ้ายมีร้านค้า', edited_fields_json: JSON.stringify({ f1: { state: 'set' }, f3: { state: 'set' }, f4: { state: 'set' }, f5: { state: 'set' } })
  };
  const rowB = {
    id: 2, device_id: 'dev-B', reviewer: 'สมหญิง', surveyed_at: '2026-12-08T02:00:00Z',
    f1: '', f2: 'พาณิชยกรรม', f3: '', f4: 6, f5: 12, f6: '', f7: '',
    note: 'ฝั่งขวาเป็นตึกแถว', edited_fields_json: JSON.stringify({ f2: { state: 'set' }, f4: { state: 'set' }, f5: { state: 'set' } })
  };
  const ab = mergeUnitDeviceSurveys([rowA, rowB]);
  const ba = mergeUnitDeviceSurveys([rowB, rowA]);
  assert.deepEqual(ab.factors, ba.factors);
  assert.equal(ab.deviceCount, 2);
  assert.equal(ab.factors[1].status, 'single');
  assert.equal(ab.factors[1].value, 'ถนนรอง');
  assert.equal(ab.factors[2].status, 'single');
  assert.equal(ab.factors[2].value, 'พาณิชยกรรม');
  assert.equal(ab.factors[4].status, 'agreed');
  assert.equal(ab.factors[4].value, 6);
  assert.equal(ab.factors[4].contributors.length, 2);
  assert.equal(ab.factors[5].status, 'conflict');
  assert.equal(ab.factors[5].value, null);
  assert.deepEqual(ab.conflictFactors, [5]);
  assert.equal(ab.notes.length, 2);
});

test('Multi-device PC import preserves both devices photos/surveys on units & sales, and replaces only own device on re-export', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'collab-test-'));
  const dbPath = join(dir, 'test.sqlite');
  const wb = await startTestServer(dbPath);
  try {
    const geom = { type: 'Polygon', coordinates: [[[104.85, 15.22], [104.852, 15.22], [104.852, 15.221], [104.85, 15.221], [104.85, 15.22]]] };
    const gh = createHash('sha256').update(JSON.stringify(geom)).digest('hex');
    wb.db.prepare(`INSERT INTO units(id,code,name,geometry,source,geometry_version,province_code,branch_code,min_lng,min_lat,max_lng,max_lat)
      VALUES('u-1','ST001','ถนนทดสอบ',?,'test',1,'34','34010000',104.85,15.22,104.852,15.221)`).run(JSON.stringify(geom));

    // Device A imports unit u-1 with photo A + f1='ถนนหลัก', f5=10
    const payloadA = {
      format: 'road-field-results-v1', packType: 'road_units', schemaVersion: 2,
      deviceId: 'dev-alpha01', branch: '34010000', province: '34',
      results: [{
        unitId: 'u-1', deviceId: 'dev-alpha01', geometryVersion: 1, geometryHash: gh,
        surveyStatus: 'ready', surveyedAt: '2026-12-08T03:00:00Z', reviewer: 'นายเอ',
        f1: 'ถนนหลัก', f5: 10, note: 'บันทึกจากเครื่อง A',
        photos: [{ filename: 'a1.png', dataUrl: TINY_PNG_A, geometryVersion: 1, geometryHash: gh, takenAt: '2026-12-08T03:00:00Z' }]
      }]
    };
    const stageA = await api(wb.url, '/api/field-survey/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stage', data: payloadA, year: '2569' })
    });
    assert.equal(stageA.status, 200);
    const commitA = await api(wb.url, '/api/field-survey/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'commit', stageId: stageA.json.stageId, signature: stageA.json.signature, replaceConfirmed: true, pcReviewer: 'ผู้ตรวจ', selections: { 'u-1': [1, 5] } })
    });
    assert.equal(commitA.status, 200);
    assert.equal(commitA.json.savedPhotos, 1);

    // Device B imports SAME unit u-1 with photo B + photo A (duplicate!) + f3='คอนกรีต', f5=12 (conflict!)
    const payloadB = {
      format: 'road-field-results-v1', packType: 'road_units', schemaVersion: 2,
      deviceId: 'dev-beta02', branch: '34010000', province: '34',
      results: [{
        unitId: 'u-1', deviceId: 'dev-beta02', geometryVersion: 1, geometryHash: gh,
        surveyStatus: 'ready', surveyedAt: '2026-12-08T04:00:00Z', reviewer: 'นางบี',
        f3: 'คอนกรีต/ลาดยาง', f5: 12, note: 'บันทึกจากเครื่อง B',
        photos: [
          { filename: 'dupA.png', dataUrl: TINY_PNG_A, geometryVersion: 1, geometryHash: gh, takenAt: '2026-12-08T04:00:00Z' },
          { filename: 'b1.png', dataUrl: TINY_PNG_B, geometryVersion: 1, geometryHash: gh, takenAt: '2026-12-08T04:01:00Z' }
        ]
      }]
    };
    const stageB = await api(wb.url, '/api/field-survey/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'stage', data: payloadB, year: '2569' })
    });
    assert.equal(stageB.status, 200);
    assert.equal(stageB.json.preservedOtherDeviceUnits, 1);
    assert.equal(stageB.json.replacementPhotos, 0); // Does NOT touch Device A's photos!
    assert.deepEqual(stageB.json.multiDeviceConflictUnits[0].conflictFactors, [5]);
    assert.equal(stageB.json.duplicatePhotoCount, 1); // TINY_PNG_A deduped by SHA-256!
    assert.equal(stageB.json.newPhotoCount, 1); // Only TINY_PNG_B is new!

    const commitB = await api(wb.url, '/api/field-survey/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'commit', stageId: stageB.json.stageId, signature: stageB.json.signature, replaceConfirmed: true, pcReviewer: 'ผู้ตรวจ', selections: { 'u-1': [3] } })
    });
    assert.equal(commitB.status, 200);
    assert.equal(commitB.json.removedPhotos, 0); // Device A's photo NOT removed!
    assert.equal(commitB.json.savedPhotos, 1);
    const decisions = wb.db.prepare('SELECT factor,decision FROM field_import_decisions WHERE unit_id=? ORDER BY id').all('u-1');
    assert.ok(decisions.some(d => d.factor === 3 && d.decision === 'accepted'), JSON.stringify(decisions));
    assert.ok(decisions.some(d => d.factor === 5 && d.decision === 'rejected'), JSON.stringify(decisions));

    // Verify DB has BOTH photos (2 total) and unit summary shows mergedDevices with conflict on factor 5
    const photoCount = wb.db.prepare('SELECT count(*) AS n FROM unit_field_photos WHERE unit_id=?').get('u-1').n;
    assert.equal(photoCount, 2);

    const progress = await api(wb.url, '/api/team-progress?branch=34010000');
    assert.equal(progress.status, 200);
    assert.equal(progress.json.multiDeviceUnits, 1);
    assert.equal(progress.json.unitConflicts.length, 1);
    assert.deepEqual(progress.json.unitConflicts[0].conflictFactors, [5]);
    assert.equal(progress.json.officers.length, 2);

    // Sales parcel multi-device merge test
    wb.db.prepare(`INSERT INTO sales_parcels(id,branch_code,province_code,utmmap1,utmmap2,utmmap3,utmmap4,utmscale,land_no,geometry,min_lat,min_lng,max_lat,max_lng,imported_at)
      VALUES('sp-1','34010000','34','5739','1','1234','00','4000','55',?,15.22,104.85,15.221,104.852,?)`).run(JSON.stringify(geom), new Date().toISOString());

    const salesResA = await importSalesFieldSnapshot({
      db: wb.db, confirmed: true, photosRoot: join(dir, 'sales-photos'), assetRoot: join(dir, 'assets'),
      payload: {
        packType: 'sales_parcels', branch: '34010000', deviceId: 'dev-alpha01',
        results: [{ unitId: 'sp-1', reviewer: 'นายเอ', landCondition: 'ถมแล้ว', marketPricePWah: 15000, photos: [{ filename: 'sA.png', dataUrl: TINY_PNG_A }] }]
      }
    });
    assert.equal(salesResA.savedPhotos, 1);

    const salesResB = await importSalesFieldSnapshot({
      db: wb.db, confirmed: true, photosRoot: join(dir, 'sales-photos'), assetRoot: join(dir, 'assets'),
      payload: {
        packType: 'sales_parcels', branch: '34010000', deviceId: 'dev-beta02',
        results: [{ unitId: 'sp-1', reviewer: 'นางบี', landCondition: 'ยังไม่ถม', marketPricePWah: 15000, photos: [{ filename: 'sB.png', dataUrl: TINY_PNG_B }] }]
      }
    });
    assert.equal(salesResB.removedPhotos, 0); // Device A's photo preserved!
    assert.equal(salesResB.preservedOtherDevices, 1);
    assert.equal(salesResB.multiDeviceConflicts.length, 1);
    assert.deepEqual(salesResB.multiDeviceConflicts[0].conflictFields, ['landCondition']);
    assert.equal(wb.db.prepare('SELECT count(*) AS n FROM sales_field_photos WHERE parcel_id=?').get('sp-1').n, 2);
  } finally {
    await wb.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('sales import rejects an unseen older export from the same device', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sales-order-test-'));
  const wb = await startTestServer(join(dir, 'test.sqlite'));
  try {
    const geom = { type: 'Polygon', coordinates: [[[104.85, 15.22], [104.852, 15.22], [104.852, 15.221], [104.85, 15.221], [104.85, 15.22]]] };
    wb.db.prepare(`INSERT INTO sales_parcels(id,branch_code,province_code,utmmap1,utmmap2,utmmap3,utmmap4,utmscale,land_no,geometry,min_lat,min_lng,max_lat,max_lng,imported_at)
      VALUES('sp-order','34010000','34','5739','1','1234','00','4000','55',?,15.22,104.85,15.221,104.852,?)`).run(JSON.stringify(geom), new Date().toISOString());
    const receive = (landCondition, exportedAt, exportId, sourceRevision) => importSalesFieldSnapshot({
      db: wb.db, confirmed: true, photosRoot: join(dir, 'sales-photos'), assetRoot: join(dir, 'assets'),
      payload: { packType: 'sales_parcels', branch: '34010000', deviceId: 'dev-order01', exportedAt, exportId, sourceRevision,
        results: [{ unitId: 'sp-order', reviewer: 'ผู้สำรวจ', landCondition }] }
    });
    await receive('ฉบับใหม่', '2026-12-09T10:00:00Z');
    await assert.rejects(receive('ฉบับเก่า', '2026-12-08T10:00:00Z'), /ชุดเก่า/);
    await receive('revision 2', '2026-12-09T12:00:00Z', 'sales-new-0001', 2);
    await assert.rejects(receive('revision 1 เวลาใหม่กว่า', '2026-12-09T13:00:00Z', 'sales-old-0001', 1), /revision|เก่า/);
    assert.equal(wb.db.prepare("SELECT land_condition FROM sales_field_surveys WHERE parcel_id='sp-order'").get().land_condition, 'revision 2');
  } finally {
    await wb.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('Field Discoveries end-to-end: import pin/road/drive-by, duplicate warning, PDPA phone protection, GeoJSON/CSV/GPKG export', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'disc-test-'));
  const dbPath = join(dir, 'test.sqlite');
  const wb = await startTestServer(dbPath);
  try {
    const discPayload = {
      format: 'road-field-discoveries-v1',
      deviceId: 'dev-alpha01',
      branch: '34010000',
      province: '34',
      reviewer: 'นายเอ',
      discoveries: [
        {
          id: 'NEW-SALE-001',
          kind: 'new_sale_parcel',
          status: 'ready',
          locationOrigin: 'driveby_adjusted',
          geometry: { type: 'Point', coordinates: [104.851, 15.221] },
          passbyLat: 15.2208,
          passbyLng: 104.851,
          title: 'ป้ายขายติดวัด',
          askingPrice: 2500000,
          priceUnit: 'total',
          areaText: '2 ไร่',
          sellerPhone: '089-123-4567',
          note: 'พูดบันทึกจากเสียง: ติดถนนใหญ่',
          photos: [
            { filename: 'cam1.png', captureKind: 'field', dataUrl: TINY_PNG_A },
            { filename: 'air1.png', captureKind: 'aerial', dataUrl: TINY_PNG_B }
          ]
        },
        {
          id: 'NEW-SALE-002',
          kind: 'new_sale_parcel',
          status: 'ready',
          locationOrigin: 'aerial_pin',
          geometry: { type: 'Point', coordinates: [104.85105, 15.22105] }, // ~7m from NEW-SALE-001 -> duplicate warning!
          title: 'ป้ายขายใกล้กัน',
          sellerPhone: '081-999-8888'
        },
        {
          id: 'NEW-ROAD-001',
          kind: 'new_road_unit',
          status: 'ready',
          locationOrigin: 'aerial_pin',
          geometry: { type: 'LineString', coordinates: [[104.85, 15.22], [104.852, 15.22], [104.852, 15.222]] },
          title: 'ซอยตัดใหม่หลังตลาด',
          roadSurface: 'คอนกรีต',
          estCarriagewayM: 6,
          estRowM: 10
        },
        {
          id: 'NEW-SALE-PENDING',
          kind: 'new_sale_parcel',
          status: 'pending_location',
          locationOrigin: 'driveby_pending',
          geometry: null,
          passbyLat: 15.23,
          passbyLng: 104.86,
          title: 'จดไว้ตอนขับผ่าน'
        }
      ]
    };

    // Must reject without confirmation
    const unconfirmed = await api(wb.url, '/api/field-discoveries/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: discPayload, confirmed: false })
    });
    assert.equal(unconfirmed.status, 400);

    // Import with confirmation
    const imp = await api(wb.url, '/api/field-discoveries/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: discPayload, confirmed: true })
    });
    assert.equal(imp.status, 200);
    assert.equal(imp.json.importedCount, 4);
    assert.equal(imp.json.savedPhotos, 2);

    // List and check proximity duplicate warning + auto-computed distance/length
    const list = await api(wb.url, '/api/field-discoveries?branch=34010000');
    assert.equal(list.status, 200);
    assert.equal(list.json.count, 4);
    assert.equal(list.json.pendingLocationCount, 1);
    const sale1 = list.json.items.find(i => i.id === 'NEW-SALE-001');
    assert.ok(sale1.adjust_distance_m > 10 && sale1.adjust_distance_m < 40);
    assert.equal(sale1.possibleDuplicateIds.length, 1);
    assert.equal(sale1.possibleDuplicateIds[0].id, 'NEW-SALE-002');
    // PDPA: phone must NEVER appear in photo filenames
    for (const ph of sale1.photos) assert.ok(!ph.filename.includes('089'));

    const road1 = list.json.items.find(i => i.id === 'NEW-ROAD-001');
    assert.ok(road1.length_m > 300);

    // Update PC status
    const upd = await api(wb.url, '/api/field-discoveries/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'NEW-ROAD-001', pcStatus: 'sent_to_gis', pcNote: 'ส่งต่อทีม GIS แล้ว' })
    });
    assert.equal(upd.status, 200);

    // GeoJSON & CSV default exclude seller_phone (PDPA)
    const gjDefault = await api(wb.url, '/api/field-discoveries/export-geojson?branch=34010000');
    assert.equal(gjDefault.status, 200);
    assert.equal(gjDefault.json.features.length, 3); // excludes pending_location with null geometry
    assert.ok(!gjDefault.text.includes('089-123-4567'));

    const gjWithPhone = await api(wb.url, '/api/field-discoveries/export-geojson?branch=34010000&includePhone=1');
    assert.ok(gjWithPhone.text.includes('089-123-4567'));

    const csvDefault = await api(wb.url, '/api/field-discoveries/export-csv?branch=34010000');
    assert.equal(csvDefault.status, 200);
    assert.ok(!csvDefault.text.includes('089-123-4567'));

    // GPKG export creates valid SQLite GeoPackage with new_sale_parcels & new_road_units layers
    const gpkgRes = await fetch(`${wb.url}/api/field-discoveries/export-gpkg?branch=34010000`);
    assert.equal(gpkgRes.status, 200);
    const gpkgBuf = Buffer.from(await gpkgRes.arrayBuffer());
    const tmpGpkg = join(dir, 'out.gpkg');
    writeFileSync(tmpGpkg, gpkgBuf);
    const gdb = new DatabaseSync(tmpGpkg, { readOnly: true });
    try {
      const salesCount = gdb.prepare('SELECT count(*) AS n FROM new_sale_parcels').get().n;
      const roadsCount = gdb.prepare('SELECT count(*) AS n FROM new_road_units').get().n;
      assert.equal(salesCount, 2);
      assert.equal(roadsCount, 1);
    } finally {
      gdb.close();
    }
  } finally {
    await wb.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
