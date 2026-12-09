import test from 'node:test';
import assert from 'node:assert/strict';
import { findProvinceDownload, provinceNames } from './ldd-province.mjs';

test('official LDD portal link resolves to the chosen province only', () => {
  const html = '<a href="web_LU/DataLu/NE/Landuse_ubn.zip">อุบลราชธานี</a>'
    + '<a href="web_LU/DataLu/N/Landuse_lpn.zip">ลำพูน</a>';
  assert.equal(findProvinceDownload(html, '51'),
    'https://tswc.ldd.go.th/DownloadGIS/web_LU/DataLu/N/Landuse_lpn.zip');
  assert.equal(findProvinceDownload(html, '34'),
    'https://tswc.ldd.go.th/DownloadGIS/web_LU/DataLu/NE/Landuse_ubn.zip');
  assert.equal(Object.keys(provinceNames).length, 77);
  assert.throws(() => findProvinceDownload('<a href="https://other.test/ldd.zip">ลำพูน</a>', '51'));
});
