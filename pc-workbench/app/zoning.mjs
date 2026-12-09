import { bounds, polygons } from './geo.mjs';

const serviceRoot = 'https://dptgis.dpt.go.th/arcgis/rest/services/dds2';
const viewer = 'https://landuseplan.dpt.go.th/map/';

// Factor 6 (ผังเมืองกำหนดประเภทการใช้ประโยชน์) official 6 PDF groups (pages 5-6).
export function classifyDptPdfGroup(typeName = '') {
  const name = String(typeName || '').trim();
  if (!name) return { key: 'review', label: 'รอตรวจชื่อสีผัง (คำนวณออฟไลน์)', score: null };
  if (/ที่อยู่อาศัยหนาแน่นมาก/u.test(name)) return { key: 'res_high', label: 'ที่อยู่อาศัยหนาแน่นมาก', score: 5 };
  if (/ที่อยู่อาศัยหนาแน่น(?:ปานกลาง|น้อย)|อนุรักษ์เพื่อการอยู่อาศัย|ประเภทชุมชน|^ชุมชน$/u.test(name)) {
    return { key: 'res_med_low', label: 'ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย', score: 3 };
  }
  if (/พาณิชย|เขตส่งเสริมเศรษฐกิจพิเศษ/u.test(name)) return { key: 'commercial', label: 'พาณิชยกรรม', score: 6 };
  if (/อุตสาหกรรม|คลังสินค้า/u.test(name)) return { key: 'industrial', label: 'อุตสาหกรรม', score: 4 };
  if (/อนุรักษ์ป่าไม้|ชนบทและเกษตรกรรม|ปฏิรูปที่ดิน|เพื่อเกษตรกรรม|เพื่อการท่องเที่ยว|นันทนาการและการรักษาคุณภาพ|การเลี้ยงสัตว์/u.test(name)) {
    return { key: 'rural_agri', label: 'ชนบทและเกษตรกรรม', score: 2 };
  }
  if (/สถาบันราชการ|สาธารณูปโภค|สาธารณูปการ|กิจการของรัฐ|ศิลปวัฒนธรรม|สถาบันการศึกษา|สถาบันศาสนา|ที่โล่งเพื่อการรักษาคุณภาพสิ่งแวดล้อม|พื้นที่ชุ่มน้ำ/u.test(name)) {
    return { key: 'other', label: 'อื่น ๆ', score: 1 };
  }
  return { key: 'review', label: 'รอตรวจเทียบกลุ่มผังตาม PDF', score: null };
}

function cross(a, b, p) {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

// Clip a ring to an axis-aligned box (Sutherland–Hodgman).  A land-use parcel covering the
// unit can carry a quarter of a million vertices, and turning that whole ring into a
// triangle fan cost several seconds per parcel.  The unit always lies inside its own box,
// so clipping the parcel to that box changes the intersected area by nothing while leaving
// only the handful of vertices near the unit.  Connector edges run along the box and are
// traversed once in each direction, so they cancel out of the signed area.
function clipRingToBox(ring, minX, minY, maxX, maxY) {
  const planes = [
    [(p) => p[0] >= minX, (a, b) => [minX, a[1] + (minX - a[0]) / (b[0] - a[0]) * (b[1] - a[1])]],
    [(p) => p[0] <= maxX, (a, b) => [maxX, a[1] + (maxX - a[0]) / (b[0] - a[0]) * (b[1] - a[1])]],
    [(p) => p[1] >= minY, (a, b) => [a[0] + (minY - a[1]) / (b[1] - a[1]) * (b[0] - a[0]), minY]],
    [(p) => p[1] <= maxY, (a, b) => [a[0] + (maxY - a[1]) / (b[1] - a[1]) * (b[0] - a[0]), maxY]]
  ];
  let out = ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]
    ? ring.slice(0, -1)
    : ring;
  for (const [inside, intersect] of planes) {
    if (!out.length) return [];
    const input = out;
    out = [];
    let previous = input[input.length - 1];
    let previousInside = inside(previous);
    for (const current of input) {
      const currentInside = inside(current);
      if (currentInside) {
        if (!previousInside) out.push(intersect(previous, current));
        out.push(current);
      } else if (previousInside) {
        out.push(intersect(previous, current));
      }
      previous = current;
      previousInside = currentInside;
    }
  }
  return out;
}

function triangles(ring) {
  const result = [];
  const a = ring[0];
  for (let i = 1; i + 1 < ring.length; i++) {
    const b = ring[i], c = ring[i + 1];
    const area = cross(a, b, c) / 2;
    if (area === 0) continue;
    result.push({ area, points: area > 0 ? [a, b, c] : [a, c, b],
      box: [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]),
        Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1])] });
  }
  return result;
}

function triangleOverlap(left, right) {
  const a = left.box, b = right.box;
  if (a[2] <= b[0] || a[0] >= b[2] || a[3] <= b[1] || a[1] >= b[3]) return 0;
  let points = left.points;
  for (let i = 0; i < 3 && points.length; i++) {
    const start = right.points[i], end = right.points[(i + 1) % 3];
    const clipped = [];
    let previous = points.at(-1), previousSide = cross(start, end, previous);
    for (const current of points) {
      const side = cross(start, end, current);
      if ((side >= 0) !== (previousSide >= 0)) {
        const t = previousSide / (previousSide - side);
        clipped.push(previous.map((n, index) => n + t * (current[index] - n)));
      }
      if (side >= 0) clipped.push(current);
      previous = current;
      previousSide = side;
    }
    points = clipped;
  }
  let area = 0;
  for (let i = 1; i + 1 < points.length; i++) area += cross(points[0], points[i], points[i + 1]);
  return Math.abs(area) / 2 * Math.sign(left.area) * Math.sign(right.area);
}

export function createAreaComparison(geometry) {
  const [south, west, north] = bounds(geometry);
  const xScale = 111195 * Math.cos((south + north) * Math.PI / 360);
  const project = ring => ring.map(([x, y]) => [(x - west) * xScale, (y - south) * 111195]);
  // The signed triangle fan represents concave rings and holes without counting outside wedges.
  const unit = polygons(geometry).flatMap(part => part.flatMap((ring, index) => {
    const fan = triangles(project(ring));
    const sign = Math.sign(fan.reduce((sum, item) => sum + item.area, 0));
    for (const item of fan) item.area *= index ? -sign : sign;
    return fan;
  }));
  const area = unit.reduce((sum, item) => sum + item.area, 0);
  if (area <= 0) throw Error('ไม่สามารถหาพื้นที่ของแนวเขตหน่วยได้');
  // Bounding box of the whole unit.  An LDD parcel can carry a quarter of a million
  // vertices, which fans out into as many triangles, and the naive double loop then ran
  // ~60 million triangle pairs per parcel.  triangleOverlap already returns 0 for
  // triangles whose boxes do not touch, so dropping those up front is exactly equivalent.
  let unitMinX = Infinity, unitMinY = Infinity, unitMaxX = -Infinity, unitMaxY = -Infinity;
  for (const item of unit) {
    if (item.box[0] < unitMinX) unitMinX = item.box[0];
    if (item.box[1] < unitMinY) unitMinY = item.box[1];
    if (item.box[2] > unitMaxX) unitMaxX = item.box[2];
    if (item.box[3] > unitMaxY) unitMaxY = item.box[3];
  }
  const nearUnit = item => item.box[2] > unitMinX && item.box[0] < unitMaxX
    && item.box[3] > unitMinY && item.box[1] < unitMaxY;
  // Pad by a hair so a parcel exactly flush with the unit box is not lost to rounding.
  const padX = Math.max(1e-9, (unitMaxX - unitMinX) * 1e-6);
  const padY = Math.max(1e-9, (unitMaxY - unitMinY) * 1e-6);
  const clipped = ring => {
    const inBox = clipRingToBox(project(ring), unitMinX - padX, unitMinY - padY, unitMaxX + padX, unitMaxY + padY);
    return inBox.length >= 3 ? inBox : [];
  };
  const sumOverlap = (zone, sign) => {
    let total = 0;
    for (const right of zone) {
      if (!nearUnit(right)) continue;
      for (const left of unit) total += sign * triangleOverlap(left, right);
    }
    return total;
  };
  return { area, overlap(rings) {
    // Esri polygon rings normally wind clockwise on the outside and counterclockwise for holes,
    // but guard against counterclockwise outer rings (as esriPolygon() does) so valid zones never return 0.
    const zone = rings.flatMap(ring => triangles(clipped(ring) || []));
    const totalSignedArea = zone.reduce((sum, item) => sum + item.area, 0);
    const sign = totalSignedArea > 0 ? 1 : -1;
    return Math.max(0, Math.min(area, sumOverlap(zone, sign)));
  }, overlapGeometry(geom) {
    // GeoJSON polygons can wind either way; normalize outer (+) and hole (-) per polygon.
    const zone = polygons(geom).flatMap(part => part.flatMap((ring, index) => {
      const fan = triangles(clipped(ring));
      const sign = Math.sign(fan.reduce((sum, item) => sum + item.area, 0));
      for (const item of fan) item.area *= index ? -sign : sign;
      return fan;
    }));
    return Math.max(0, Math.min(area, sumOverlap(zone, 1)));
  } };
}

async function json(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error(`กรมโยธาธิการและผังเมืองตอบ HTTP ${response.status}`);
  const data = await response.json();
  if (data.error) throw Error(`บริการผังเมืองตอบรหัส ${data.error.code}`);
  return data;
}

async function loadLayer(service, layer, envelope, compare, signal) {
  const url = `${service}/${layer}`;
  const metadata = await json(`${url}?f=json`, signal);
  const fields = new Set((metadata.fields || []).map(item => item.name));
  const outFields = ['FID', 'PL_USE', 'PL_BLOCK', 'CB_ID', ...(fields.has('Year') ? ['Year'] : [])].join(',');
  const query = new URLSearchParams({ f: 'json', geometry: envelope, geometryType: 'esriGeometryEnvelope', inSR: 4326,
    outSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields, returnGeometry: 'true' });
  const data = await json(`${url}/query?${query}`, signal);
  if (!Array.isArray(data.features) || data.exceededTransferLimit) throw Error('ชั้นผังเมืองส่งข้อมูลมาไม่ครบ');
  const renderer = new Map(metadata.drawingInfo?.renderer?.uniqueValueInfos?.map(item => [String(item.value), item.symbol]));
  const groups = new Map();
  for (const { attributes, geometry } of data.features) {
    if (!geometry?.rings) throw Error('ชั้นผังเมืองส่งรูปขอบเขตมาไม่ครบ');
    const area = compare.overlap(geometry.rings);
    if (area < 0.01) continue;
    const useCode = String(attributes.PL_USE ?? '').trim();
    const planCode = String(attributes.CB_ID ?? '').trim();
    const key = JSON.stringify([planCode, useCode]);
    const item = groups.get(key) ?? { planCode, useCode, blocks: [], zoneIds: [], dataYears: [], area: 0, source: url };
    const block = String(attributes.PL_BLOCK ?? '').trim();
    if (block && !item.blocks.includes(block)) item.blocks.push(block);
    item.zoneIds.push(attributes.FID);
    const dataYear = String(attributes.Year ?? '').trim();
    if (/^25\d{2}$/.test(dataYear) && !item.dataYears.includes(dataYear)) item.dataYears.push(dataYear);
    item.area += area;
    groups.set(key, item);
  }
  return Promise.all(Array.from(groups.values(), async ({ area, ...item }) => {
    const { planCode, useCode } = item;
    const titleUrl = new URL('https://plludds.dpt.go.th/landuse/maps/script/querydb_landuse_title.php');
    titleUrl.search = new URLSearchParams({ cbid: planCode, usecode: useCode });
    const title = await json(titleUrl, signal).catch(() => ({}));
    const typeName = title.description?.trim() || '';
    const symbol = renderer.get(useCode);
    return { ...item, planName: title.planname?.trim() || '', typeName,
      pdfGroup: classifyDptPdfGroup(typeName),
      symbol: symbol ? { color: symbol.color, style: symbol.style, outline: symbol.outline?.color } : null,
      area, percent: 100 * area / compare.area };
  }));
}

function ringArea(ring) {
  return ring.slice(1).reduce((sum, point, index) => sum + ring[index][0] * point[1] - point[0] * ring[index][1], 0) / 2;
}

function inRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function esriPolygon(rings) {
  if (!rings || !rings.length) return null;
  const outers = [], holes = [];
  // ArcGIS writes outside rings clockwise and holes counter-clockwise.
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    (ringArea(ring) < 0 ? outers : holes).push(ring);
  }
  if (!outers.length && !holes.length) return null;
  if (!outers.length && holes.length) return { type: 'Polygon', coordinates: holes };
  // Sort outers by ascending area so enclave holes attach to the smallest enclosing outer ring.
  outers.sort((a, b) => Math.abs(ringArea(a)) - Math.abs(ringArea(b)));
  const polygons = outers.map(ring => [ring]);
  for (const hole of holes) {
    const target = polygons.find(poly => inRing(hole[0], poly[0]));
    if (target) target.push(hole);
  }
  return polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0] } : { type: 'MultiPolygon', coordinates: polygons };
}

function selectPlluLayerIds(layers = []) {
  const byName = layers
    .filter(layer => /^PLLU_/i.test(String(layer?.name || '').trim()) && !Array.isArray(layer?.subLayerIds))
    .map(layer => layer.id);
  if (byName.length) return byName;
  return [0, 4].filter(id => layers.some(layer => layer.id === id && !/^PARCEL|^PLRC|^LAW|^COMP_BND/i.test(String(layer?.name || ''))));
}

async function fetchLayerFeatures(service, layer, signal) {
  const query = new URLSearchParams({ f: 'json', where: '1=1', outFields: '*', returnGeometry: 'true', outSR: '4326' });
  const page = await json(`${service}/${layer}/query?${query}`, signal);
  if (!page.exceededTransferLimit && Array.isArray(page.features)) return page.features;
  // Layer exceeds ArcGIS maxRecordCount (e.g. >1000 polygons): fetch all objectIds in chunks.
  const idRes = await json(`${service}/${layer}/query?${new URLSearchParams({ f: 'json', where: '1=1', returnIdsOnly: 'true' })}`, signal);
  const allIds = Array.isArray(idRes.objectIds) ? idRes.objectIds : [];
  const objectIdField = idRes.objectIdFieldName ?? page.objectIdFieldName;
  if (!allIds.length || !objectIdField || new Set(allIds.map(String)).size !== allIds.length) {
    throw Error('บัญชีรหัสระเบียนชั้นผังเมืองไม่ครบหรือซ้ำ');
  }
  const allFeatures = [];
  const chunkSize = 350;
  for (let i = 0; i < allIds.length; i += chunkSize) {
    const chunk = allIds.slice(i, i + chunkSize);
    const body = new URLSearchParams({
      f: 'json',
      objectIds: chunk.join(','),
      outFields: '*',
      returnGeometry: 'true',
      outSR: '4326'
    });
    const response = await fetch(`${service}/${layer}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal
    });
    if (!response.ok) throw Error(`กรมโยธาธิการและผังเมืองตอบ HTTP ${response.status}`);
    const data = await response.json();
    const expected = new Set(chunk.map(String));
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
        data.features.length !== expected.size ||
        data.features.some(feature => !expected.delete(String(feature.attributes?.[objectIdField]))) || expected.size) {
      throw Error('ชั้นผังเมืองส่งข้อมูลมาไม่ครบหรือมีรหัสระเบียนไม่ตรงบัญชี');
    }
    allFeatures.push(...data.features);
  }
  return allFeatures;
}

async function downloadLayer(service, layer, signal) {
  const metadata = await json(`${service}/${layer}?f=json`, signal);
  const symbols = new Map((metadata.drawingInfo?.renderer?.uniqueValueInfos || [])
    .map(item => [String(item.value).trim(), item.symbol]));
  const rawFeatures = await fetchLayerFeatures(service, layer, signal);
  const objectIdField = metadata.objectIdField || metadata.objectIdFieldName || 'FID';
  const features = rawFeatures.flatMap((feature, index) => {
    if (!feature.geometry?.rings) return [];
    const geom = esriPolygon(feature.geometry.rings);
    if (!geom) return [];
    const attributes = feature.attributes || {};
    const symbol = symbols.get(String(attributes.PL_USE ?? '').trim());
    return [{ type: 'Feature', id: attributes[objectIdField] ?? index + 1,
      properties: { ...attributes, ...(Array.isArray(symbol?.color) ? { __fillColor: symbol.color } : {}) },
      geometry: geom }];
  });
  return { title: metadata.name || `ชั้น ${layer}`, features };
}

export async function downloadDptProvinceZoning(provinceCode) {
  const code = String(provinceCode ?? '').trim().padStart(2, '0');
  if (!/^\d{2}$/.test(code)) throw Error('ไม่พบรหัสจังหวัด (CHANGWAT_C)');
  const service = `${serviceRoot}/PLLU${code}/MapServer`;
  const signal = AbortSignal.timeout(180000);
  const metadata = await json(`${service}?f=json`, signal);
  if (!Array.isArray(metadata.layers)) throw Error(`ไม่พบชั้นผังเมืองรหัสจังหวัด ${code} ในบริการกรมโยธาธิการฯ`);
  const ids = selectPlluLayerIds(metadata.layers);
  if (!ids.length) throw Error('บริการกรมโยธาธิการฯ ไม่มีชั้นผังเมืองที่ใช้ดาวน์โหลดสำหรับจังหวัดนี้');
  const layers = await Promise.all(ids.map(id => downloadLayer(service, id, signal)));
  return { provinceCode: code, service, downloadedAt: new Date().toISOString(), layers };
}

export async function loadDptZoning(geometry, provinceCode) {
  const code = String(provinceCode ?? '').trim().padStart(2, '0');
  if (!/^\d{2}$/.test(code)) throw Error('ไม่พบรหัสจังหวัดในชั้นหน่วยที่ดิน (CHANGWAT_C)');
  const service = `${serviceRoot}/PLLU${code}/MapServer`;
  const [south, west, north, east] = bounds(geometry);
  const envelope = [west, south, east, north].join(',');
  const compare = createAreaComparison(geometry);
  const signal = AbortSignal.timeout(30000);
  const metadata = await json(`${service}?f=json`, signal);
  if (!Array.isArray(metadata.layers)) throw Error(`ไม่พบชั้นผังเมืองรหัสจังหวัด ${code} ในบริการกรมโยธาธิการฯ`);
  const ids = selectPlluLayerIds(metadata.layers);
  const groups = (await Promise.all(ids.map(id => loadLayer(service, id, envelope, compare, signal))))
    .flat().sort((a, b) => b.percent - a.percent);
  // Several layers, or one layer carrying more than one vintage, can cover the same ground.
  // Report the total honestly and warn instead of scaling the percentages down.
  const total = groups.reduce((sum, item) => sum + item.percent, 0);
  const years = [...new Set(groups.flatMap(item => item.dataYears || []))].sort();
  const exceeds = total > 100.5;
  return {
    checkedAt: new Date().toISOString(), viewer, provinceCode: code, service, groups,
    coverageTotalPercent: Number(total.toFixed(2)),
    coverageExceeds100: exceeds,
    coverageYears: years,
    coverageNote: exceeds
      ? `พื้นที่ผังเมืองรวม ${total.toFixed(1)}% เกิน 100% เพราะมี polygon จากหลายผังหรือหลายปีซ้อนกัน`
        + (years.length ? ` (ปีในชั้น GIS: ${years.join(', ')})` : '')
        + ' ต้องตรวจว่าแผนใดมีผลใช้บังคับก่อนใช้ตัวเลข'
      : ''
  };
}
