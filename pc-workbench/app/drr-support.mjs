import { bounds, lineDistanceToUnit } from './geo.mjs';

const root = 'https://gis.drr.go.th/arcgis/rest/services/';
export const drrSupportSources = [
  { category: 'road_drr_network2', title: 'โครงข่าย Class2 ที่เผยแพร่บน GIS ทช.', url: root + 'ถนนโครงข่าย/Class2/MapServer/0' },
  { category: 'road_drr_bridges', title: 'รายละเอียดสะพาน ทช.', url: root + 'DRR_Feature/FeatureServer/1' }
];

// Read fixed object IDs rather than trusting a server's page-size parameter.
export async function downloadDrrSupport(source, envelope, request = fetch) {
  const read = async params => {
    const response = await request(`${source.url}/query?${new URLSearchParams({ f: 'json', ...params })}`,
      { signal: AbortSignal.timeout(45000) });
    if (!response.ok) throw Error(`ทช. ตอบ HTTP ${response.status}`);
    const page = await response.json();
    if (page.error) throw Error(page.error.message || 'บริการ ทช. ไม่อนุญาตให้อ่านข้อมูล');
    return page;
  };
  const selection = { where: '1=1', geometry: envelope.join(','), geometryType: 'esriGeometryEnvelope',
    inSR: '4326', spatialRel: 'esriSpatialRelIntersects' };
  const count = await read({ ...selection, returnCountOnly: 'true' });
  const ids = await read({ ...selection, returnIdsOnly: 'true' });
  if (count.count === 0 && (ids.objectIds == null || ids.objectIds.length === 0)) return { type: 'FeatureCollection', features: [] };
  if (!Number.isInteger(count.count) || count.count < 0 || !Array.isArray(ids.objectIds) || !ids.objectIdFieldName ||
      new Set(ids.objectIds).size !== count.count) throw Error('จำนวนรายการ ทช. ไม่ครบตามพื้นที่ที่เลือก');
  const objectIds = [...new Set(ids.objectIds)].sort((a, b) => a - b);
  const features = [];
  for (let offset = 0; offset < objectIds.length; offset += 100) {
    const batch = objectIds.slice(offset, offset + 100);
    const page = await read({ objectIds: batch.join(','), outFields: '*', outSR: '4326', returnGeometry: 'true' });
    if (!Array.isArray(page.features) || page.exceededTransferLimit || page.features.length !== batch.length)
      throw Error('บริการ ทช. ส่งรายละเอียดมาไม่ครบ ยังไม่บันทึกชุดนี้');
    const received = new Set();
    for (const feature of page.features) {
      const id = feature.attributes?.[ids.objectIdFieldName];
      const paths = feature.geometry?.paths;
      if (!batch.includes(id) || received.has(id) || !Array.isArray(paths) || !paths.length ||
          paths.some(path => !Array.isArray(path) || path.length < 2 || path.some(p =>
            !Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90)))
        throw Error('รหัสระเบียนหรือพิกัดชั้นเสริม ทช. ไม่ถูกต้อง');
      received.add(id);
      features.push({ type: 'Feature', id, properties: feature.attributes,
        geometry: paths.length === 1 ? { type: 'LineString', coordinates: paths[0] } : { type: 'MultiLineString', coordinates: paths } });
    }
  }
  features.sort((a, b) => a.id - b.id);
  return { type: 'FeatureCollection', features };
}

export function matchDrrSupport(unit, dataset, features, routeInfo) {
  const [south, west, north, east] = bounds(unit.geometry);
  return features.flatMap(feature => {
    const lines = feature.geometry?.type === 'LineString' ? [feature.geometry.coordinates]
      : feature.geometry?.type === 'MultiLineString' ? feature.geometry.coordinates : [];
    const nearby = lines.filter(line => {
      let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
      for (const [x, y] of line) { left = Math.min(left, x); right = Math.max(right, x); bottom = Math.min(bottom, y); top = Math.max(top, y); }
      return left <= east && right >= west && bottom <= north && top >= south;
    });
    const insideM = nearby.reduce((sum, line) => sum + lineDistanceToUnit(line, unit.geometry).insideMeters, 0);
    if (insideM < 1) return [];
    const p = feature.properties || {};
    const bridge = dataset.category === 'road_drr_bridges';
    const code = String(bridge ? (p.RDRouteNo || '') : (p.route || '')).trim();
    const hasWidth = (bridge ? ['Width'] : ['pave_width', 'shoulder_w', 'row_width', 'row_width_', 'row_widt_1'])
      .some(key => Number(p[key]) > 0);
    const surface = String(bridge ? (p.Major_Surface_type || '') : (p.surface_na || '')).trim();
    if (!code && !hasWidth && !surface) return []; // Empty Class2 connector lines carry no usable factor evidence.
    const normalize = x => String(x || '').replace(/\s+/g, '').replace(/^0+/, '');
    const codeMatch = bridge ? Boolean(routeInfo.drrCode && normalize(code) === normalize(routeInfo.drrCode))
      : Boolean(routeInfo.route && normalize(code) === normalize(routeInfo.route));
    return [{ datasetId: dataset.id, category: dataset.category, title: dataset.title,
      sourceUrl: dataset.source_url, version: dataset.version_label, downloadedAt: dataset.imported_at,
      id: String(feature.id), code, insideM: Math.round(insideM), codeMatch,
      raw: p, note: bridge
        ? 'ความกว้าง Width เป็นค่าของสะพาน รอยืนยันนิยาม/หน่วย ใช้เฉพาะช่วงสะพาน ห้ามแทนเขตทางหรือผิวจราจรทั้งหน่วย'
        : 'ค่าดิบจากชั้นโครงข่าย: ยังไม่ยืนยันนิยาม row_width/row_width_/row_widt_1 ห้ามบวกหรือใช้เป็นเขตทางอัตโนมัติ; Class2 ไม่ใช่ประเภทหน่วยธนารักษ์' }];
  }).sort((a, b) => Number(b.codeMatch) - Number(a.codeMatch) || b.insideM - a.insideM).slice(0, 20);
}
