import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { createFieldBundleTools } from './field-bundle.mjs';
import { resolveImportPhoto, readAsset } from './field-photo-assets.mjs';
import { createPhotoJournal } from './photo-import-journal.mjs';
import { allocatePhotoId } from './photo-id.mjs';
import { normalizeDeviceId } from './field-merge.mjs';
import { csvCell } from './csv-safe.mjs';

const tools = createFieldBundleTools();
const hash = buf => createHash('sha256').update(buf).digest('hex');
const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const DISCOVERY_KINDS = new Set(['new_sale_parcel', 'new_road_unit']);
export const DISCOVERY_ORIGINS = new Set(['field_gps', 'aerial_pin', 'driveby_pending', 'driveby_adjusted']);
export const DISCOVERY_MOBILE_STATUSES = new Set(['pending_location', 'draft', 'ready']);
export const DISCOVERY_PC_STATUSES = new Set(['received', 'duplicate', 'rejected', 'sent_to_gis']);

export function haversineMeters(lat1, lng1, lat2, lng2) {
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return null;
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function lineLengthMeters(coords) {
  if (!Array.isArray(coords) || coords.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const [lng1, lat1] = coords[i - 1];
    const [lng2, lat2] = coords[i];
    const seg = haversineMeters(lat1, lng1, lat2, lng2);
    if (Number.isFinite(seg)) total += seg;
  }
  return Math.round(total * 10) / 10;
}

function validLonLat(pt) {
  return Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))
    && Number(pt[0]) >= -180 && Number(pt[0]) <= 180 && Number(pt[1]) >= -90 && Number(pt[1]) <= 90;
}

export function validateDiscoveryGeometry(kind, geom) {
  if (geom == null) return { type: 'None', geometry: null, lengthM: null, center: null };
  if (typeof geom !== 'object') throw Error('รูปแบบพิกัดรายการพบใหม่ไม่ถูกต้อง');
  if (kind === 'new_sale_parcel') {
    if (geom.type !== 'Point' || !validLonLat(geom.coordinates)) {
      throw Error('แปลงประกาศขายใหม่ต้องมีพิกัดจุด (Point) ที่ถูกต้อง');
    }
    const lng = Number(geom.coordinates[0]);
    const lat = Number(geom.coordinates[1]);
    return { type: 'Point', geometry: { type: 'Point', coordinates: [lng, lat] }, lengthM: null, center: [lng, lat] };
  }
  if (kind === 'new_road_unit') {
    if (geom.type !== 'LineString' || !Array.isArray(geom.coordinates) || geom.coordinates.length < 2) {
      throw Error('ถนนตัดใหม่ต้องมีเส้นอย่างน้อย 2 จุด (LineString)');
    }
    const coords = geom.coordinates.map(pt => {
      if (!validLonLat(pt)) throw Error('พิกัดในเส้นถนนตัดใหม่ไม่ถูกต้อง');
      return [Number(pt[0]), Number(pt[1])];
    });
    const len = lineLengthMeters(coords);
    const mid = coords[Math.floor(coords.length / 2)];
    return { type: 'LineString', geometry: { type: 'LineString', coordinates: coords }, lengthM: len, center: mid };
  }
  throw Error('ประเภทรายการพบใหม่ไม่ถูกต้อง');
}

function pointInRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = ((yi > lat) !== (yj > lat)) && (lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInGeometry(lng, lat, geom) {
  if (!geom || !geom.coordinates) return false;
  if (geom.type === 'Polygon') {
    if (!pointInRing(lng, lat, geom.coordinates[0] || [])) return false;
    for (let h = 1; h < geom.coordinates.length; h++) {
      if (pointInRing(lng, lat, geom.coordinates[h])) return false;
    }
    return true;
  }
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.some(poly => pointInGeometry(lng, lat, { type: 'Polygon', coordinates: poly }));
  }
  return false;
}

function geomBbox(geom) {
  if (!geom) return null;
  if (geom.type === 'Point') {
    const [lng, lat] = geom.coordinates;
    return [lng, lat, lng, lat];
  }
  if (geom.type === 'LineString') {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of geom.coordinates) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return [minX, minY, maxX, maxY];
  }
  return null;
}

export async function importFieldDiscoveries({ db, payload, confirmed, photosRoot, assetRoot }) {
  if (confirmed !== true) {
    throw Error('ต้องยืนยันคำเตือนก่อนนำเข้ารายการพบใหม่หน้างาน (รายการรหัสเดียวกันจะถูกแทนที่โดยไม่มีการสำรองอัตโนมัติ)');
  }
  const list = Array.isArray(payload?.discoveries) ? payload.discoveries
    : (payload?.format === 'road-field-discoveries-v1' && Array.isArray(payload?.results) ? payload.results : null);
  if (!list) throw Error('ไฟล์นี้ไม่ใช่ชุดรายการพบใหม่หน้างาน (road-field-discoveries-v1)');

  const payloadDeviceId = normalizeDeviceId(payload.deviceId || '');
  const now = new Date().toISOString();
  const seenIds = new Set();
  const rows = [];
  const oldPhotos = [];
  const saved = [];
  const seenPaths = new Set();
  let skippedPhotos = 0;

  for (const item of list) {
    const id = String(item?.id || '').trim();
    if (!id || !/^[a-zA-Z0-9._-]{4,100}$/.test(id)) throw Error(`รหัสรายการพบใหม่ไม่ถูกต้อง: ${id}`);
    if (seenIds.has(id)) throw Error(`รหัสรายการพบใหม่ซ้ำในไฟล์: ${id}`);
    seenIds.add(id);

    const kind = String(item.kind || '').trim();
    if (!DISCOVERY_KINDS.has(kind)) throw Error(`ประเภทรายการพบใหม่ไม่ถูกต้อง: ${id}`);

    const status = DISCOVERY_MOBILE_STATUSES.has(String(item.status || '')) ? String(item.status) : 'draft';
    const locationOrigin = DISCOVERY_ORIGINS.has(String(item.locationOrigin || '')) ? String(item.locationOrigin) : (item.geometry ? 'aerial_pin' : 'driveby_pending');
    const validated = validateDiscoveryGeometry(kind, item.geometry || null);
    if (!validated.geometry && status !== 'pending_location' && locationOrigin !== 'driveby_pending') {
      throw Error(`รายการ ${id} ยังไม่มีพิกัด กรุณาระบุตำแหน่งหรือตั้งสถานะเป็นรอระบุตำแหน่ง`);
    }

    const deviceId = normalizeDeviceId(item.deviceId || payloadDeviceId);
    const branchCode = String(item.branchCode || payload.branch || '').trim();
    const provinceCode = String(item.provinceCode || payload.province || (branchCode.length >= 2 ? branchCode.slice(0, 2) : '')).trim();
    const passbyLat = num(item.passbyLat);
    const passbyLng = num(item.passbyLng);
    let adjustDist = num(item.adjustDistanceM);
    if (adjustDist == null && passbyLat != null && passbyLng != null && validated.center) {
      adjustDist = Math.round(haversineMeters(passbyLat, passbyLng, validated.center[1], validated.center[0]) * 10) / 10;
    }

    const askingPrice = num(item.askingPrice);
    if (askingPrice != null && askingPrice < 0) throw Error(`ราคาประกาศขายของ ${id} ต้องไม่ติดลบ`);
    const estCarriagewayM = num(item.estCarriagewayM);
    if (estCarriagewayM != null && (estCarriagewayM < 0 || estCarriagewayM > 500)) throw Error(`ความกว้างผิวจราจรของ ${id} ต้องอยู่ระหว่าง 0–500 เมตร`);
    const estRowM = num(item.estRowM);
    if (estRowM != null && (estRowM < 0 || estRowM > 500)) throw Error(`ความกว้างเขตทางของ ${id} ต้องอยู่ระหว่าง 0–500 เมตร`);

    const existing = db.prepare('SELECT id, pc_status, pc_note FROM field_discoveries WHERE id=?').get(id);
    const existingPhotos = existing ? db.prepare('SELECT filename, rel_path FROM field_discovery_photos WHERE discovery_id=?').all(id) : [];
    if (existing) oldPhotos.push(...existingPhotos);

    rows.push({
      item,
      id,
      kind,
      branchCode,
      provinceCode,
      deviceId,
      reviewer: String(item.reviewer || payload.reviewer || 'เจ้าหน้าที่ภาคสนาม').trim(),
      status,
      pcStatus: existing?.pc_status || 'received',
      pcNote: existing?.pc_note || '',
      title: String(item.title || '').trim(),
      note: String(item.note || '').trim(),
      locationOrigin,
      geomType: validated.type,
      geomJson: validated.geometry ? JSON.stringify(validated.geometry) : '',
      lengthM: validated.lengthM,
      passbyLat,
      passbyLng,
      passbyAccuracyM: num(item.passbyAccuracyM),
      passbyAt: String(item.passbyAt || ''),
      adjustDistanceM: adjustDist,
      gpsLat: num(item.gpsLat) ?? (validated.center ? validated.center[1] : null),
      gpsLng: num(item.gpsLng) ?? (validated.center ? validated.center[0] : null),
      gpsAccuracyM: num(item.gpsAccuracyM),
      askingPrice,
      priceUnit: ['total', 'per_rai', 'per_wah'].includes(String(item.priceUnit || '')) ? String(item.priceUnit) : 'total',
      areaText: String(item.areaText || '').trim(),
      sellerPhone: String(item.sellerPhone || '').trim(),
      landCondition: String(item.landCondition || '').trim(),
      constrStatus: String(item.constrStatus || '').trim(),
      roadSurface: String(item.roadSurface || '').trim(),
      estCarriagewayM,
      estRowM,
      createdAt: String(item.createdAt || now),
      updatedAt: String(item.updatedAt || now),
      replaced: Boolean(existing)
    });
  }

  const journal = await createPhotoJournal(join(dirname(photosRoot), 'discovery-photo-journals'), photosRoot);
  try {
    for (const row of rows) {
      const known = new Set();
      let normalSeq = 0;
      let aerialSeq = 0;
      const prefix = tools.component(row.id);
      const branchDir = tools.component(row.branchCode || 'discovery');
      const runTag = hash(`${row.id}:${now}`).slice(0, 10);
      for (const ph of row.item.photos || []) {
        if (!ph || (!ph.assetHash && !ph.dataUrl)) throw Error(`รายการภาพของ ${row.id} ไม่มีไฟล์ต้นฉบับ`);
        const { buf, extension } = await resolveImportPhoto(ph, assetRoot);
        const digest = hash(buf);
        if (known.has(digest)) { skippedPhotos++; continue; }
        known.add(digest);
        const isAerial = ph.captureKind === 'aerial' || /ภาพถ่ายทางอากาศ|_แคป/.test(ph.filename || '');
        const seq = isAerial ? ++aerialSeq : ++normalSeq;
        // PDPA: filename uses only discovery ID + sequence, never seller phone
        const filename = `${prefix}${isAerial ? `_ภาพถ่ายทางอากาศ${seq > 1 ? '_' + seq : ''}` : `_${String(seq).padStart(3, '0')}`}.${extension}`;
        const relative = join(branchDir, prefix, runTag, filename).replaceAll('\\', '/');
        if (seenPaths.has(relative)) throw Error('ชื่อภาพซ้ำในชุดพบใหม่');
        seenPaths.add(relative);
        await journal.write(relative, buf);
        if (ph.thumbnailAssetHash) {
          const thumb = await readAsset(assetRoot, ph.thumbnailAssetHash, 'image/jpeg', true);
          await journal.write(relative + '.thumb.jpg', thumb.buf);
        }
        saved.push({
          discoveryId: row.id,
          branchCode: row.branchCode,
          deviceId: normalizeDeviceId(ph.deviceId || row.deviceId),
          filename,
          relative,
          captureKind: isAerial ? 'aerial' : 'field',
          ph,
          reviewer: String(ph.reviewer || row.reviewer || ''),
          sha256: digest,
          bytes: buf.length
        });
      }
    }

    db.exec('BEGIN');
    try {
      for (const row of rows) {
        if (row.replaced) {
          db.prepare('DELETE FROM field_discovery_photos WHERE discovery_id=?').run(row.id);
        }
        db.prepare(`INSERT INTO field_discoveries(
          id, kind, branch_code, province_code, device_id, reviewer, status, pc_status, pc_note,
          title, note, location_origin, geometry_type, geometry_json, length_m,
          passby_lat, passby_lng, passby_accuracy_m, passby_at, adjust_distance_m,
          gps_lat, gps_lng, gps_accuracy_m,
          asking_price, price_unit, area_text, seller_phone, land_condition, constr_status,
          road_surface, est_carriageway_m, est_row_m,
          created_at, updated_at, imported_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET
          kind=excluded.kind, branch_code=excluded.branch_code, province_code=excluded.province_code,
          device_id=excluded.device_id, reviewer=excluded.reviewer, status=excluded.status,
          title=excluded.title, note=excluded.note, location_origin=excluded.location_origin,
          geometry_type=excluded.geometry_type, geometry_json=excluded.geometry_json, length_m=excluded.length_m,
          passby_lat=excluded.passby_lat, passby_lng=excluded.passby_lng, passby_accuracy_m=excluded.passby_accuracy_m,
          passby_at=excluded.passby_at, adjust_distance_m=excluded.adjust_distance_m,
          gps_lat=excluded.gps_lat, gps_lng=excluded.gps_lng, gps_accuracy_m=excluded.gps_accuracy_m,
          asking_price=excluded.asking_price, price_unit=excluded.price_unit, area_text=excluded.area_text,
          seller_phone=excluded.seller_phone, land_condition=excluded.land_condition, constr_status=excluded.constr_status,
          road_surface=excluded.road_surface, est_carriageway_m=excluded.est_carriageway_m, est_row_m=excluded.est_row_m,
          updated_at=excluded.updated_at, imported_at=excluded.imported_at`).run(
          row.id, row.kind, row.branchCode, row.provinceCode, row.deviceId, row.reviewer, row.status, row.pcStatus, row.pcNote,
          row.title, row.note, row.locationOrigin, row.geomType, row.geomJson, row.lengthM,
          row.passbyLat, row.passbyLng, row.passbyAccuracyM, row.passbyAt, row.adjustDistanceM,
          row.gpsLat, row.gpsLng, row.gpsAccuracyM,
          row.askingPrice, row.priceUnit, row.areaText, row.sellerPhone, row.landCondition, row.constrStatus,
          row.roadSurface, row.estCarriagewayM, row.estRowM,
          row.createdAt, row.updatedAt, now
        );
      }
      for (const photo of saved) {
        const p = photo.ph;
        db.prepare(`INSERT INTO field_discovery_photos(
          id, discovery_id, branch_code, device_id, filename, rel_path, capture_kind,
          taken_at, gps_lat, gps_lng, gps_accuracy_m, location_source, reviewer, sha256, bytes, imported_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          allocatePhotoId(db), photo.discoveryId, photo.branchCode, photo.deviceId,
          photo.filename, photo.relative, photo.captureKind,
          String(p.takenAt || ''), num(p.gpsLat), num(p.gpsLng), num(p.gpsAccuracyM),
          String(p.locationSource || 'none'), photo.reviewer, photo.sha256, photo.bytes, now
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    await journal.rollback(rel => Boolean(db.prepare('SELECT 1 FROM field_discovery_photos WHERE rel_path=?').get(rel))).catch(() => {});
    throw err;
  }
  await journal.finish().catch(() => {});

  const cleanupWarnings = [];
  for (const old of oldPhotos) {
    if (db.prepare('SELECT 1 FROM field_discovery_photos WHERE rel_path=?').get(old.rel_path)) continue;
    const file = resolve(photosRoot, old.rel_path);
    if (!file.startsWith(resolve(photosRoot) + sep)) { cleanupWarnings.push('พาธภาพเดิมไม่ปลอดภัย'); continue; }
    for (const target of [file, file + '.thumb.jpg']) {
      await unlink(target).catch(e => { if (e.code !== 'ENOENT') cleanupWarnings.push('ลบภาพเดิมบางไฟล์ไม่สำเร็จ'); });
    }
  }

  return {
    ok: true,
    importedCount: rows.length,
    replacedCount: rows.filter(r => r.replaced).length,
    savedPhotos: saved.length,
    skippedPhotos,
    removedPhotos: oldPhotos.length,
    cleanupWarnings
  };
}

export function listFieldDiscoveries(db, { branch = '', kind = '', pcStatus = '' } = {}) {
  const clauses = [];
  const params = [];
  if (branch) { clauses.push('branch_code=?'); params.push(branch); }
  if (kind && DISCOVERY_KINDS.has(kind)) { clauses.push('kind=?'); params.push(kind); }
  if (pcStatus && DISCOVERY_PC_STATUSES.has(pcStatus)) { clauses.push('pc_status=?'); params.push(pcStatus); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rawRows = db.prepare(`SELECT * FROM field_discoveries ${where} ORDER BY updated_at DESC, id DESC`).all(...params);

  const allPhotos = branch
    ? db.prepare(`SELECT id, discovery_id, filename, rel_path, capture_kind, taken_at, gps_lat, gps_lng, gps_accuracy_m, location_source, reviewer, device_id, imported_at
        FROM field_discovery_photos WHERE branch_code=? ORDER BY id ASC`).all(branch)
    : db.prepare(`SELECT id, discovery_id, filename, rel_path, capture_kind, taken_at, gps_lat, gps_lng, gps_accuracy_m, location_source, reviewer, device_id, imported_at
        FROM field_discovery_photos ORDER BY id ASC`).all();
  const photosByDisc = new Map();
  for (const ph of allPhotos) {
    if (!photosByDisc.has(ph.discovery_id)) photosByDisc.set(ph.discovery_id, []);
    photosByDisc.get(ph.discovery_id).push(ph);
  }

  const parsed = rawRows.map(r => ({
    ...r,
    geometry: r.geometry_json ? JSON.parse(r.geometry_json) : null,
    photos: photosByDisc.get(r.id) || []
  }));

  // Proximity duplicate detection for new_sale_parcel (within 30m)
  const salePoints = parsed.filter(r => r.kind === 'new_sale_parcel' && r.geometry?.type === 'Point');
  const salesParcelStmt = db.prepare(`SELECT id, land_no, utmmap1, utmmap3, geometry FROM sales_parcels WHERE min_lng<=? AND max_lng>=? AND min_lat<=? AND max_lat>=? LIMIT 10`);
  const unitOverlapStmt = db.prepare(`SELECT id, code, name FROM units WHERE min_lng<=? AND max_lng>=? AND min_lat<=? AND max_lat>=? LIMIT 10`);

  return parsed.map(r => {
    const possibleDuplicateIds = [];
    let overlapsSalesParcel = null;
    let overlapsUnits = [];
    if (r.kind === 'new_sale_parcel' && r.geometry?.type === 'Point') {
      const [lng, lat] = r.geometry.coordinates;
      for (const other of salePoints) {
        if (other.id === r.id) continue;
        const [olng, olat] = other.geometry.coordinates;
        const d = haversineMeters(lat, lng, olat, olng);
        if (d != null && d <= 30) possibleDuplicateIds.push({ id: other.id, title: other.title, distanceM: Math.round(d) });
      }
      for (const sp of salesParcelStmt.all(lng, lng, lat, lat)) {
        try {
          if (pointInGeometry(lng, lat, JSON.parse(sp.geometry))) {
            overlapsSalesParcel = { id: sp.id, landNo: sp.land_no, utm: `${sp.utmmap1}-${sp.utmmap3}` };
            break;
          }
        } catch {}
      }
    } else if (r.kind === 'new_road_unit' && r.geometry?.type === 'LineString') {
      const box = geomBbox(r.geometry);
      if (box) {
        const pad = 0.00015; // ~15m
        overlapsUnits = unitOverlapStmt.all(box[2] + pad, box[0] - pad, box[3] + pad, box[1] - pad)
          .map(u => ({ id: u.id, code: u.code || u.id, name: u.name || '' }));
      }
    }
    return {
      ...r,
      possibleDuplicateIds,
      overlapsSalesParcel,
      overlapsUnits
    };
  });
}

export function exportDiscoveriesGeoJson(rows, { includePhone = false } = {}) {
  const features = [];
  for (const r of rows) {
    if (!r.geometry) continue;
    const props = {
      id: r.id,
      kind: r.kind,
      branch_code: r.branch_code,
      province_code: r.province_code,
      reviewer: r.reviewer,
      device_id: r.device_id,
      status: r.status,
      pc_status: r.pc_status,
      pc_note: r.pc_note,
      title: r.title,
      note: r.note,
      location_origin: r.location_origin,
      length_m: r.length_m,
      adjust_distance_m: r.adjust_distance_m,
      asking_price: r.asking_price,
      price_unit: r.price_unit,
      area_text: r.area_text,
      land_condition: r.land_condition,
      constr_status: r.constr_status,
      road_surface: r.road_surface,
      est_carriageway_m: r.est_carriageway_m,
      est_row_m: r.est_row_m,
      photo_count: Array.isArray(r.photos) ? r.photos.length : 0,
      created_at: r.created_at,
      updated_at: r.updated_at
    };
    if (includePhone) props.seller_phone = r.seller_phone || '';
    features.push({ type: 'Feature', geometry: r.geometry, properties: props });
  }
  return { type: 'FeatureCollection', features };
}

export function exportDiscoveriesCsv(rows, { includePhone = false } = {}) {
  const headers = [
    'id', 'kind', 'branch_code', 'title', 'status', 'pc_status', 'location_origin',
    'reviewer', 'device_id', 'lat', 'lng', 'length_m', 'adjust_distance_m',
    'asking_price', 'price_unit', 'area_text',
    ...(includePhone ? ['seller_phone'] : []),
    'land_condition', 'constr_status', 'road_surface', 'est_carriageway_m', 'est_row_m',
    'note', 'photo_count', 'created_at', 'updated_at'
  ];
  const lines = [headers.join(',')];
  for (const r of rows) {
    let lat = r.gps_lat ?? '';
    let lng = r.gps_lng ?? '';
    if (r.geometry?.type === 'Point') {
      lng = r.geometry.coordinates[0];
      lat = r.geometry.coordinates[1];
    } else if (r.geometry?.type === 'LineString' && r.geometry.coordinates.length) {
      const mid = r.geometry.coordinates[Math.floor(r.geometry.coordinates.length / 2)];
      lng = mid[0];
      lat = mid[1];
    }
    const vals = [
      r.id, r.kind, r.branch_code, r.title, r.status, r.pc_status, r.location_origin,
      r.reviewer, r.device_id, lat, lng, r.length_m ?? '', r.adjust_distance_m ?? '',
      r.asking_price ?? '', r.price_unit, r.area_text,
      ...(includePhone ? [r.seller_phone || ''] : []),
      r.land_condition, r.constr_status, r.road_surface, r.est_carriageway_m ?? '', r.est_row_m ?? '',
      r.note, Array.isArray(r.photos) ? r.photos.length : 0, r.created_at, r.updated_at
    ];
    lines.push(vals.map(v => csvCell(v)).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}
