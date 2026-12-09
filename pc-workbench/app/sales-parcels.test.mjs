import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  cleanSalesExcelRecords,
  joinSalesWithGpkgParcels,
  buildParcelUtmKey,
  parseRegDateToMs
} from './sales-parcels.mjs';
import { buildGeoPackageBuffer } from './gpkg-writer.mjs';
import { createWorkbench } from './server.mjs';
import { buildSalesSurveyPack } from './mobile-survey.mjs';
import { createFieldBundleTools } from './field-bundle.mjs';

const samplePoly = {
  type: 'MultiPolygon',
  coordinates: [[[[104.85, 15.24], [104.851, 15.24], [104.851, 15.241], [104.85, 15.241], [104.85, 15.24]]]]
};

test('cleanSalesExcelRecords filters Reg_code=ข, Num_reg=1, normalizes Roman UTM2, sums Nwah+Dremain, and keeps latest Reg_date', () => {
  const rows = [
    // Valid older row (Roman II -> 2)
    {
      Reg_code: 'ข', Num_reg: 1, Order_no: 1,
      Utm_code: '6039', Utm_no_p: 'II', Utm_no: '2866', Utm_page: '0', Utm_ratio: '4000', Utm_landno: '72',
      Amphur_name: 'เมืองอุบลราชธานี', Tumbon_name: 'ในเมือง', Chanod_no: '1001', Survey_no: '55',
      Nrai: 1, Nnhan: 2, Nwah: 19, Dremain: 0.7, Reg_date: '01/01/2023',
      constr_code: '100', constr_code_trd: '100', constr_year: '2560', Area_constr: 120,
      Reg_amt: 1000000, Reg_amt_p_wah: 1614, constr_amt: 400000
    },
    // Newer duplicate for same 6-part UTM key -> should win!
    {
      Reg_code: 'ข', Num_reg: '1', Order_no: 2,
      Utm_code: '6039', Utm_no_p: '2', Utm_no: '2866', Utm_page: '00', Utm_ratio: '4000', Utm_landno: '72',
      Amphur_name: 'เมืองอุบลราชธานี', Tumbon_name: 'ในเมือง', Chanod_no: '1001', Survey_no: '55',
      Nrai: 1, Nnhan: 2, Nwah: 19, Dremain: 0.7, Reg_date: '15/06/2025',
      constr_code: '100', constr_code_trd: '100', constr_year: '2560', Area_constr: 120,
      Reg_amt: 1500000, Reg_amt_p_wah: 2420, constr_amt: 500000
    },
    // Wrong Reg_code -> excluded
    {
      Reg_code: 'จ', Num_reg: 1,
      Utm_code: '6039', Utm_no_p: '1', Utm_no: '3096', Utm_page: '00', Utm_ratio: '4000', Utm_landno: '23',
      Reg_date: '10/02/2025'
    },
    // Wrong Num_reg -> excluded
    {
      Reg_code: 'ข', Num_reg: 2,
      Utm_code: '6039', Utm_no_p: '1', Utm_no: '3488', Utm_page: '00', Utm_ratio: '4000', Utm_landno: '20',
      Reg_date: '10/02/2025'
    }
  ];

  const res = cleanSalesExcelRecords(rows, { preferRomanUtm2: false });
  assert.equal(res.stats.totalRows, 4);
  assert.equal(res.stats.regCodeKhRows, 3);
  assert.equal(res.stats.eligibleRows, 2);
  assert.equal(res.stats.duplicateReplaced, 1);
  assert.equal(res.records.length, 1);

  const rec = res.records[0];
  assert.equal(rec.key, '6039_2_2866_00_4000_72');
  assert.equal(rec.nwah, 19.7);
  assert.equal(rec.regDate, '15/06/2025');
  assert.equal(rec.regDateIso, '2025-06-15');
  assert.equal(rec.regYearBe, '2568');
  assert.equal(rec.regAmt, 1500000);
  assert.equal(rec.regAmtPWah, 2420);
  assert.equal(rec.constrAmt, 500000);

  // Check Buddhist Era date parsing too
  const beDate = parseRegDateToMs('20/03/2567');
  assert.equal(beDate.iso, '2024-03-20');
  assert.equal(beDate.yearBe, '2567');
  assert.equal(parseRegDateToMs('31/02/2569').iso, '');
  assert.equal(parseRegDateToMs('2026-02-31').ms, -Infinity);

  // Check Roman output preference when parcel uses Roman
  const romanKey = buildParcelUtmKey({ u1: 6039, u2: 3, u3: 3096, u4: '00', scale: 4000, landNo: 23 }, { preferRomanUtm2: true });
  assert.equal(romanKey.key, '6039_III_3096_00_4000_23');
});

test('joinSalesWithGpkgParcels joins only PARCEL_TYPE=1 and LAND_NO 1..9999', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sales-gpkg-'));
  try {
    const gpkgPath = join(dir, 'road-parcels-34070000-test.gpkg');
    const buf = buildGeoPackageBuffer([{
      name: 'parcels',
      geometryType: 'MULTIPOLYGON',
      columns: [
        { name: 'PARCEL_TYPE', type: 'INTEGER' }, { name: 'UTMMAP1', type: 'TEXT' }, { name: 'UTMMAP2', type: 'INTEGER' },
        { name: 'UTMMAP3', type: 'TEXT' }, { name: 'UTMMAP4', type: 'TEXT' }, { name: 'UTMSCALE', type: 'INTEGER' },
        { name: 'LAND_NO', type: 'INTEGER' }, { name: 'BRANCH_CODE', type: 'TEXT' }, { name: 'CHANGWAT_CODE', type: 'TEXT' }
      ],
      features: [
        // Eligible match
        { geometry: samplePoly, properties: { PARCEL_TYPE: 1, UTMMAP1: '6039', UTMMAP2: 1, UTMMAP3: '3488', UTMMAP4: '00', UTMSCALE: 4000, LAND_NO: 20, BRANCH_CODE: '34070000', CHANGWAT_CODE: '34' } },
        // PARCEL_TYPE != 1 -> ignored
        { geometry: samplePoly, properties: { PARCEL_TYPE: 2, UTMMAP1: '6039', UTMMAP2: 1, UTMMAP3: '3096', UTMMAP4: '00', UTMSCALE: 4000, LAND_NO: 23, BRANCH_CODE: '34070000', CHANGWAT_CODE: '34' } },
        // LAND_NO > 9999 -> ignored
        { geometry: samplePoly, properties: { PARCEL_TYPE: 1, UTMMAP1: '6039', UTMMAP2: 2, UTMMAP3: '3266', UTMMAP4: '00', UTMSCALE: 4000, LAND_NO: 10005, BRANCH_CODE: '34070000', CHANGWAT_CODE: '34' } }
      ]
    }]);
    await writeFile(gpkgPath, buf);

    const excelRows = [
      { Reg_code: 'ข', Num_reg: 1, Utm_code: '6039', Utm_no_p: 'I', Utm_no: '3488', Utm_page: '00', Utm_ratio: '4000', Utm_landno: '20', Amphur_name: 'วารินชำราบ', Tumbon_name: 'แสนสุข', Chanod_no: '777', Survey_no: '12', Nrai: 0, Nnhan: 1, Nwah: 50, Dremain: 0.5, Reg_date: '05/05/2024', Reg_amt: 800000, Reg_amt_p_wah: 5315 },
      { Reg_code: 'ข', Num_reg: 1, Utm_code: '6039', Utm_no_p: '1', Utm_no: '3096', Utm_page: '00', Utm_ratio: '4000', Utm_landno: '23', Reg_date: '05/05/2024' },
      { Reg_code: 'ข', Num_reg: 1, Utm_code: '6039', Utm_no_p: '2', Utm_no: '3266', Utm_page: '00', Utm_ratio: '4000', Utm_landno: '10005', Reg_date: '05/05/2024' }
    ];

    const joined = joinSalesWithGpkgParcels(excelRows, gpkgPath);
    assert.equal(joined.stats.gpkgEligibleParcels, 1);
    assert.equal(joined.stats.matchedCount, 1);
    assert.equal(joined.stats.unmatchedCount, 2);
    assert.equal(joined.matched[0].key, '6039_1_3488_00_4000_20');
    assert.equal(joined.matched[0].nwah, 50.5);
    assert.equal(joined.matched[0].branchCode, '34070000');

    const pack = buildSalesSurveyPack({
      parcels: joined.matched.map(m => ({
        id: m.key, branch_code: m.branchCode, province_code: m.provinceCode,
        amphur_name: m.amphurName, tumbon_name: m.tumbonName, chanod_no: m.chanodNo,
        survey_no: m.surveyNo, nrai: m.nrai, nnhan: m.nnhan, nwah: m.nwah,
        reg_date: m.regDate, reg_amt: m.regAmt, reg_amt_p_wah: m.regAmtPWah,
        geometry: m.geometry
      })),
      meta: { province: '34', branch: '34070000', scopeLabel: 'ทดสอบ' }
    });
    assert.equal(pack.packType, 'sales_parcels');
    assert.equal(pack.units.length, 1);
    assert.equal(pack.units[0].photoBase, '6039_1_3488_00_4000_20');
    assert.match(pack.units[0].gh, /^[a-f0-9]{64}$/);

    const writer = new DatabaseSync(gpkgPath);
    try {
      writer.exec("ALTER TABLE parcels ADD COLUMN CHANOD_NO TEXT; UPDATE parcels SET CHANOD_NO='999' WHERE LAND_NO=20");
    } finally { writer.close(); }
    const review = joinSalesWithGpkgParcels(excelRows, gpkgPath);
    assert.equal(review.matched.length, 0);
    assert.equal(review.stats.reviewCount, 1);
    assert.equal(review.unmatched.find(row => row.key === joined.matched[0].key)?.reviewReason, 'deed_number_mismatch');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Sales API end-to-end: import Excel, list, export pack/CSV/GPKG, import field photo with UTM renaming', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sales-api-'));
  const gpkgDir = join(dir, 'converted-gpkg');
  const dbPath = join(dir, 'test.sqlite');
  let server;
  try {
    // Synthetic XLSX and GPKG only: never read the user's app/sell or source catalog.
    const { mkdir } = await import('node:fs/promises');
    await mkdir(gpkgDir, { recursive: true });
    const gpkgPath = join(gpkgDir, 'road-parcels-34070000-2026-12-06T00-00-00-000Z-test1234.gpkg');
    const gpkgBuf = buildGeoPackageBuffer([{
      name: 'parcels',
      geometryType: 'MULTIPOLYGON',
      columns: [
        { name: 'PARCEL_TYPE', type: 'INTEGER' }, { name: 'UTMMAP1', type: 'TEXT' }, { name: 'UTMMAP2', type: 'INTEGER' },
        { name: 'UTMMAP3', type: 'TEXT' }, { name: 'UTMMAP4', type: 'TEXT' }, { name: 'UTMSCALE', type: 'INTEGER' },
        { name: 'LAND_NO', type: 'INTEGER' }, { name: 'BRANCH_CODE', type: 'TEXT' }, { name: 'CHANGWAT_CODE', type: 'TEXT' }
      ],
      features: [
        { geometry: samplePoly, properties: { PARCEL_TYPE: 1, UTMMAP1: '6039', UTMMAP2: 1, UTMMAP3: '3488', UTMMAP4: '00', UTMSCALE: 4000, LAND_NO: 20, BRANCH_CODE: '34070000', CHANGWAT_CODE: '34' } }
      ]
    }]);
    await writeFile(gpkgPath, gpkgBuf);

    const salesDir = join(dir, 'sales-fixtures');
    await mkdir(salesDir);
    const values = { Reg_code:'ข', Num_reg:'1', Utm_code:'6039', Utm_no_p:'I', Utm_no:'3488', Utm_page:'00', Utm_ratio:'4000', Utm_landno:'20',
      Amphur_name:'พื้นที่ทดสอบ', Tumbon_name:'ตำบลจำลอง', Chanod_no:'SYNTHETIC', Nrai:'0', Nnhan:'0', Nwah:'100', Dremain:'0', Reg_date:'01/12/2026', Reg_amt:'100000', Reg_amt_p_wah:'1000' };
    const header=Object.keys(values), row=Object.values(values);
    const sheet='<worksheet><sheetData>'+[header,row].map((cells,r)=>'<row>'+cells.map((v,c)=>'<c r="'+String.fromCharCode(65+c)+(r+1)+'" t="inlineStr"><is><t>'+v+'</t></is></c>').join('')+'</row>').join('')+'</sheetData></worksheet>';
    const xlsx=await createFieldBundleTools().zip([{path:'xl/worksheets/sheet1.xml',blob:new Blob([sheet])}]);
    await writeFile(join(salesDir,'synthetic.xlsx'),Buffer.from(await xlsx.arrayBuffer()));
    server = await createWorkbench({ database: dbPath, initialCatalog:null, gpkgDirectory: gpkgDir, recoverGpkg: false, salesDirectory:salesDir });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    // 1. Check /api/sales/files
    const filesRes = await fetch(`${base}/api/sales/files`);
    assert.equal(filesRes.status, 200);
    const filesJson = await filesRes.json();
    assert.ok(Array.isArray(filesJson.files));
    assert.equal(filesJson.files.length, 1);

    // 2. Import the generated synthetic Excel fixture.
    const impRes = await fetch(`${base}/api/sales/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: filesJson.files[0].name })
    });
    assert.equal(impRes.status, 200);
    const impJson = await impRes.json();
    assert.equal(impJson.ok, true);
    assert.equal(impJson.stats.matchedCount, 1);

    // 3. List parcels
    const listRes = await fetch(`${base}/api/sales/parcels`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.total, 1);
    assert.equal(listJson.parcels[0].id, '6039_1_3488_00_4000_20');

    // 4. Export mobile pack
    const packRes = await fetch(`${base}/api/sales/export-pack`);
    assert.equal(packRes.status, 200);
    const packJson = await packRes.json();
    assert.equal(packJson.packType, 'sales_parcels');
    assert.equal(packJson.units[0].photoBase, '6039_1_3488_00_4000_20');

    const otherGpkg = join(gpkgDir, 'road-parcels-34080000-2026-12-06T00-00-00-000Z-test1234.gpkg');
    await writeFile(otherGpkg, gpkgBuf);
    const post = (path, body) => fetch(`${base}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const ambiguous = await post('/api/sales/import', { fileName: 'synthetic.xlsx' });
    assert.match((await ambiguous.json()).error, /หลายสาขา/);
    const missing = await post('/api/sales/import', { fileName: 'synthetic.xlsx', branch: '34090000' });
    assert.match((await missing.json()).error, /34090000/);
    const wrongContents = await post('/api/sales/import', { fileName: 'synthetic.xlsx', branch: '34080000' });
    assert.match((await wrongContents.json()).error, /ไม่ตรงกับสาขา/);
    const chosen = await post('/api/sales/import', { fileName: 'synthetic.xlsx', branch: '34070000' });
    assert.equal((await chosen.json()).stats.matchedCount, 1);
    const ambiguousGrid = await post('/api/basemap-grid/import', {});
    assert.match((await ambiguousGrid.json()).error, /หลายสาขา/);
    const gridMeta = await (await fetch(`${base}/api/basemap-grid`)).json();
    assert.equal(gridMeta.importedAt, '');
    assert.equal(gridMeta.cells, undefined);
    const partialBounds = await (await fetch(`${base}/api/basemap-grid?south=15`)).json();
    assert.match(partialBounds.error, /ครบทั้งสี่ด้าน/);
    await rm(otherGpkg);

    // 5. Export CSV & GPKG
    const csvRes = await fetch(`${base}/api/sales/export-csv`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('6039_1_3488_00_4000_20'));

    const gpkgExportRes = await fetch(`${base}/api/sales/export-gpkg`);
    assert.equal(gpkgExportRes.status, 200);
    const gpkgExportBuf = Buffer.from(await gpkgExportRes.arrayBuffer());
    assert.equal(gpkgExportBuf.subarray(0, 15).toString('utf8'), 'SQLite format 3');

    // 6. Upload a real minimal JPEG photo asset and import sales field survey
    const jpegBytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
      0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
      0x00, ...new Array(64).fill(1), 0xff, 0xd9
    ]);
    const sha = createHash('sha256').update(jpegBytes).digest('hex');
    const upRes = await fetch(`${base}/api/field-survey/photo-asset?sha256=${sha}&mime=image%2Fjpeg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: jpegBytes
    });
    assert.equal(upRes.status, 200);

    const fieldRes = await fetch(`${base}/api/sales/import-field`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replaceConfirmed:true,
        data: {
          packType: 'sales_parcels',
          branch: '34070000',
          results: [{
            unitId: '6039_1_3488_00_4000_20',
            reviewer: 'นายทดสอบ',
            surveyStatus: 'ready',
            landCondition: 'ที่ดินเปล่า/ว่างเปล่า',
            constrStatus: 'ไม่มีสิ่งปลูกสร้าง',
            marketPricePWah: 15000,
            note: 'ติดถนนคอนกรีต',
            photos: [{ assetHash: sha, mime: 'image/jpeg', takenAt: '2026-12-06T10:00:00Z' }]
          }]
        }
      })
    });
    const fieldJson = await fieldRes.json();
    assert.equal(fieldRes.status, 200, JSON.stringify(fieldJson));
    assert.equal(fieldJson.matchedParcels, 1);
    assert.equal(fieldJson.savedPhotos, 1);

    // Verify photo was renamed to 6039_1_3488_00_4000_20_001.jpg and is servable
    const listAfter = await (await fetch(`${base}/api/sales/parcels`)).json();
    assert.equal(listAfter.withPhotos, 1);
    assert.equal(listAfter.withSurveys, 1);
    assert.equal(listAfter.parcels[0].photos[0].filename, '6039_1_3488_00_4000_20_001.jpg');
    assert.equal(listAfter.parcels[0].latest_survey.market_price_p_wah, 15000);

    const imgRes = await fetch(`${base}/api/sales/photos/file?id=${listAfter.parcels[0].photos[0].id}`);
    assert.equal(imgRes.status, 200);
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    assert.deepEqual(imgBuf, jpegBytes);

    // 7. Re-import the same Excel -> must preserve existing field surveys and photos!
    const reImpRes = await fetch(`${base}/api/sales/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: filesJson.files[0].name })
    });
    assert.equal(reImpRes.status, 200);
    const reImpJson = await reImpRes.json();
    assert.equal(reImpJson.merge.addedCount, 0);
    assert.equal(reImpJson.merge.unchangedCount, 1);
    assert.equal(reImpJson.merge.preservedPhotos, 1);
    assert.equal(reImpJson.merge.preservedSurveys, 1);

    // 8. Import an aerial capture photo -> must rename to _ภาพถ่ายทางอากาศ.jpg (no _001/_002)
    const aerialBytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
      0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
      0x00, ...new Array(64).fill(2), 0xff, 0xd9
    ]);
    const aerialSha = createHash('sha256').update(aerialBytes).digest('hex');
    const upAerial = await fetch(`${base}/api/field-survey/photo-asset?sha256=${aerialSha}&mime=image%2Fjpeg`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: aerialBytes
    });
    assert.equal(upAerial.status, 200);
    const aerialRes = await fetch(`${base}/api/sales/import-field`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replaceConfirmed:true,
        data: {
          packType: 'sales_parcels', branch: '34070000',
          results: [{
            unitId: '6039_1_3488_00_4000_20', reviewer: 'นายทดสอบ', surveyStatus: 'ready',
            photos: [{ assetHash: aerialSha, mime: 'image/jpeg', captureKind: 'aerial', filename: '6039_1_3488_00_4000_20_ภาพถ่ายทางอากาศ.jpg' }]
          }]
        }
      })
    });
    assert.equal(aerialRes.status, 200);
    const listAerial = await (await fetch(`${base}/api/sales/parcels`)).json();
    assert.equal(listAerial.parcels[0].photos.length, 1);
    assert.equal(listAerial.parcels[0].photos[0].filename, '6039_1_3488_00_4000_20_ภาพถ่ายทางอากาศ.jpg');
    assert.equal((await fetch(`${base}/api/sales/photos/file?id=${listAfter.parcels[0].photos[0].id}`)).status,404);

    // 9. Direct PC update for sales parcel (no GPS) + upload photo + thumbnail fallback + delete photo
    const pcPhotoBytes = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
      0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
      0x00, ...new Array(64).fill(3), 0xff, 0xd9
    ]);
    const pcDataUrl = 'data:image/jpeg;base64,' + pcPhotoBytes.toString('base64');
    const pcUpd = await fetch(`${base}/api/sales/parcel-update`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parcelId: '6039_1_3488_00_4000_20',
        reviewer: 'เจ้าหน้าที่ PC',
        landCondition: 'เกษตรกรรม',
        constrStatus: 'ไม่มีสิ่งปลูกสร้าง',
        marketPricePWah: 18500,
        note: 'ทางเข้าปิด ใช้ภาพจากปากทางและ Street View',
        photos: [{ dataUrl: pcDataUrl, filename: 'street.jpg', takenAt: '2026-12-06T12:00:00Z' }]
      })
    });
    const pcUpdJson = await pcUpd.json();
    assert.equal(pcUpd.status, 200, JSON.stringify(pcUpdJson));
    assert.equal(pcUpdJson.savedPhotos, 1);

    const listPc = await (await fetch(`${base}/api/sales/parcels`)).json();
    assert.equal(listPc.parcels[0].latest_survey.market_price_p_wah, 18500);
    assert.equal(listPc.parcels[0].photos.length, 2);
    const addedPcPhoto = listPc.parcels[0].photos.find(p => p.filename === '6039_1_3488_00_4000_20_001.jpg');
    assert.ok(addedPcPhoto, 'PC uploaded photo should get first normal sequence after replacement _001.jpg');

    const thumbRes = await fetch(`${base}/api/sales/photos/file?id=${addedPcPhoto.id}&thumbnail=1`);
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers.get('content-type'), 'image/jpeg');

    const delRes = await fetch(`${base}/api/sales/photos/delete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoId: addedPcPhoto.id })
    });
    assert.equal(delRes.status, 200);

    // 10. Direct PC photo upload for Road Unit (normal + aerial)
    const impUnit = await fetch(`${base}/api/units`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'test',
        data: {
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            properties: { id: 'U-PC-1', STREET_COD: 'ST001', STREET_NAME: 'ถนนทดสอบ', BRANCH_COD: '34070000' },
            geometry: samplePoly
          }]
        }
      })
    });
    assert.equal(impUnit.status, 201);
    const unitUp = await fetch(`${base}/api/field-photos/upload`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        unitId: 'U-PC-1',
        reviewer: 'เจ้าหน้าที่ PC',
        photos: [
          { dataUrl: pcDataUrl, filename: 'road.jpg', takenAt: '2026-12-06T12:05:00Z' },
          { dataUrl: 'data:image/jpeg;base64,' + aerialBytes.toString('base64'), captureKind: 'aerial', takenAt: '2026-12-06T12:06:00Z' }
        ]
      })
    });
    const unitUpJson = await unitUp.json();
    assert.equal(unitUp.status, 200, JSON.stringify(unitUpJson));
    assert.equal(unitUpJson.savedPhotos, 2);
    assert.ok(unitUpJson.added.some(a => a.filename.endsWith('_001.jpg')));
    assert.ok(unitUpJson.added.some(a => a.filename.endsWith('_ภาพถ่ายทางอากาศ.jpg')));
    const unitThumb = await fetch(`${base}/api/field-photos/file?photoId=${unitUpJson.added[0].id}&thumbnail=1`);
    assert.equal(unitThumb.status, 200);
    assert.equal(unitThumb.headers.get('content-type'), 'image/jpeg');
  } finally {
    if (server) await new Promise(r => server.close(r));
    await rm(dir, { recursive: true, force: true, maxRetries:10, retryDelay:100 });
  }
});
