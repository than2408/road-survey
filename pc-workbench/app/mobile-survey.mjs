import { createFieldBundleTools } from './field-bundle.mjs';
import { mobilePhotoRuntime } from './mobile-photo-runtime.mjs';
import { createLocalBackupTools, mobileBackupRuntime } from './mobile-backup-runtime.mjs';
import { createSurveyStorage } from './survey-storage.mjs';
import { f6EvidenceInfo, f7EvidenceInfo } from './field-survey-evidence.mjs';
import { deflateRawSync } from 'node:zlib';
import { bounds, polygons } from './geo.mjs';
import { createHash, randomUUID } from 'node:crypto';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildSingleFileZip(filename, content) {
  const nameBuf = Buffer.from(String(filename || 'field-survey.html'), 'utf8');
  const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const compBuf = deflateRawSync(rawBuf);
  const crc = crc32(rawBuf);

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
  localHeader.writeUInt16LE(8, 8);      // deflate
  localHeader.writeUInt32LE(crc, 14);
  localHeader.writeUInt32LE(compBuf.length, 18);
  localHeader.writeUInt32LE(rawBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(localHeader, 30);

  const centralHeader = Buffer.alloc(46 + nameBuf.length);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(0x0800, 8);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt32LE(crc, 16);
  centralHeader.writeUInt32LE(compBuf.length, 20);
  centralHeader.writeUInt32LE(rawBuf.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE(0, 42);
  nameBuf.copy(centralHeader, 46);

  const cdOffset = localHeader.length + compBuf.length;
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(1, 8);
  endRecord.writeUInt16LE(1, 10);
  endRecord.writeUInt32LE(centralHeader.length, 12);
  endRecord.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([localHeader, compBuf, centralHeader, endRecord]);
}

function round5(n) {
  return Math.round(Number(n) * 1e5) / 1e5;
}

// Perpendicular distance squared in degrees for Douglas-Peucker ring simplification
function dpSimplify(pts, tolDeg = 0.000015) {
  if (!Array.isArray(pts) || pts.length <= 4) return pts || [];
  const tolSq = tolDeg * tolDeg;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = -1, idx = -1;
    const ax = pts[a][0], ay = pts[a][1];
    const bx = pts[b][0], by = pts[b][1];
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0], py = pts[i][1];
      let dSq;
      if (lenSq === 0) {
        dSq = (px - ax) * (px - ax) + (py - ay) * (py - ay);
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const cx = ax + t * dx, cy = ay + t * dy;
        dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
      }
      if (dSq > maxD) { maxD = dSq; idx = i; }
    }
    if (maxD > tolSq && idx > a && idx < b) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

export function simplifyGeometryForMobile(geometry, tolDeg = 0.000002) {
  if (!geometry) return { bbox: null, center: null, rings: [] };
  let b;
  try { b = bounds(geometry); } catch { return { bbox: null, center: null, rings: [] }; }
  const bbox = [round5(b[0]), round5(b[1]), round5(b[2]), round5(b[3])];
  const center = [round5((b[1] + b[3]) / 2), round5((b[0] + b[2]) / 2)];
  const parts = polygons(geometry);
  const rawRings = [];
  for (const poly of parts) {
    for (const ring of poly) {
      if (ring && ring.length >= 3) rawRings.push(ring);
    }
  }
  if (!rawRings.length && geometry.type === 'LineString' && Array.isArray(geometry.coordinates)) {
    rawRings.push(geometry.coordinates);
  }
  const rings = [];
  for (const outer of rawRings) {
    const clean = outer.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (clean.length < 2) continue;
    const simp = dpSimplify(clean, tolDeg).map(p => [round5(p[0]), round5(p[1])]);
    if (simp.length >= 2) rings.push(simp);
  }
  // Pick a pin point ON the actual road ring (closest vertex to bbox center) so L-shaped / curved / MultiPolygon roads never pin in an empty field
  let onRoadCenter = center;
  if (rings.length) {
    let bestPt = rings[0][0], bestD = Infinity;
    for (const ring of rings) {
      for (const p of ring) {
        const d = (p[0] - center[0]) * (p[0] - center[0]) + (p[1] - center[1]) * (p[1] - center[1]);
        if (d < bestD) { bestD = d; bestPt = p; }
      }
    }
    if (bestPt) onRoadCenter = [round5(bestPt[0]), round5(bestPt[1])];
  }
  return { bbox, center: onRoadCenter, rings };
}

function packGrid4000(grid4000 = []) {
  if (!Array.isArray(grid4000) || !grid4000.length) return [];
  const out = [];
  for (const row of grid4000) {
    const geom = typeof row.geometry === 'string' ? JSON.parse(row.geometry) : row.geometry;
    if (!geom) continue;
    const parts = polygons(geom);
    const outer = parts[0]?.[0];
    if (!outer || outer.length < 3) continue;
    let r = outer.map(p => [round5(p[0]), round5(p[1])]);
    if (r.length > 3 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1);
    const b = [round5(row.min_lat), round5(row.min_lng), round5(row.max_lat), round5(row.max_lng)];
    const c = [round5(row.center_lng), round5(row.center_lat)];
    out.push({ u3: String(row.utmmap3 || ''), b, c, r });
  }
  return out;
}

function classifyExcludedCategory(name = '') {
  const s = String(name || '');
  if (/ห้วย|ลำ|คลอง|แม่น้ำ|อ่าง|หนอง|บึง|สระ|ฝาย|เหมือง|น้ำ/.test(s)) return 'w';
  if (/ซอย|ทาง|ถนน|ตรอก/.test(s)) return 'a';
  return 'o';
}

function packExcludedUnits(excludedUnits = []) {
  if (!Array.isArray(excludedUnits) || !excludedUnits.length) return [];
  const out = [];
  for (const u of excludedUnits) {
    const geom = typeof u.geometry === 'string' ? JSON.parse(u.geometry) : u.geometry;
    if (!geom) continue;
    const simp = simplifyGeometryForMobile(geom, 0.000005);
    if (!simp.rings.length || !simp.bbox) continue;
    out.push({
      id: String(u.id || ''),
      cat: classifyExcludedCategory(u.name),
      bbox: simp.bbox,
      rs: simp.rings
    });
  }
  return out;
}

export function buildMobileSurveyPack({ units = [], grid4000 = [], excludedUnits = [], meta = {} } = {}) {
  const packedGrid = packGrid4000(grid4000);
  const packedExcluded = packExcludedUnits(excludedUnits);
  return {
    format: 'road-field-pack-v1',
    schemaVersion: 2,
    packId: randomUUID(),
    exportedAt: new Date().toISOString(),
    province: String(meta.province || (/^\d{8}$/.test(String(meta.branch || '').trim()) ? String(meta.branch).trim().slice(0, 2) : '')),
    branch: String(meta.branch || ''),
    scopeLabel: String(meta.scopeLabel || ''),
    unitCount: units.length,
    ...(packedGrid.length ? { grid4000: packedGrid } : {}),
    ...(packedExcluded.length ? { excludedUnits: packedExcluded } : {}),
    units: units.map(u => {
      const simp = simplifyGeometryForMobile(u.geometry);
      return {
        id: String(u.id),
        code: String(u.code || ''),
        name: String(u.name || ''),
        prov: String(u.province_code || ''),
        br: String(u.branch_code || ''),
        gv: Number(u.geometry_version || 1),
        gh: createHash('sha256').update(JSON.stringify(u.geometry)).digest('hex'),
        bbox: simp.bbox,
        c: simp.center,
        rs: simp.rings
      };
    })
  };
}

export function buildSalesSurveyPack({ parcels = [], grid4000 = [], excludedUnits = [], meta = {} } = {}) {
  const packedGrid = packGrid4000(grid4000);
  const packedExcluded = packExcludedUnits(excludedUnits);
  return {
    format: 'road-field-pack-v1',
    packType: 'sales_parcels',
    schemaVersion: 2,
    packId: randomUUID(),
    exportedAt: new Date().toISOString(),
    province: String(meta.province || ''),
    branch: String(meta.branch || ''),
    scopeLabel: String(meta.scopeLabel || 'งานสำรวจแปลงข้อมูลซื้อขาย'),
    unitCount: parcels.length,
    ...(packedGrid.length ? { grid4000: packedGrid } : {}),
    ...(packedExcluded.length ? { excludedUnits: packedExcluded } : {}),
    units: parcels.map(p => {
      const geom = typeof p.geometry === 'string' ? JSON.parse(p.geometry) : p.geometry;
      const simp = simplifyGeometryForMobile(geom);
      const id = String(p.id);
      const titleParts = [];
      if (p.chanod_no) titleParts.push(`โฉนด ${p.chanod_no}`);
      if (p.tumbon_name) titleParts.push(`ต.${p.tumbon_name}`);
      if (p.amphur_name) titleParts.push(`อ.${p.amphur_name}`);
      return {
        id,
        code: id,
        photoBase: id,
        name: titleParts.join(' · ') || `แปลง ${p.land_no || id}`,
        prov: String(p.province_code || meta.province || ''),
        br: String(p.branch_code || meta.branch || ''),
        gv: 1,
        gh: createHash('sha256').update(JSON.stringify(geom)).digest('hex'),
        bbox: simp.bbox,
        c: simp.center,
        rs: simp.rings,
        sales: {
          amphur: String(p.amphur_name || ''),
          tumbon: String(p.tumbon_name || ''),
          chanodNo: String(p.chanod_no || ''),
          surveyNo: String(p.survey_no || ''),
          nrai: p.nrai ?? null,
          nnhan: p.nnhan ?? null,
          nwah: p.nwah ?? null,
          regDate: String(p.reg_date || ''),
          constrCode: String(p.constr_code || ''),
          constrCodeTrd: String(p.constr_code_trd || ''),
          constrYear: String(p.constr_year || ''),
          areaConstr: p.area_constr ?? null,
          regAmt: p.reg_amt ?? null,
          regAmtPWah: p.reg_amt_p_wah ?? null,
          constrAmt: p.constr_amt ?? null
        }
      };
    })
  };
}

export function buildMobileManifest({ startUrl = '/mobile-survey' } = {}) {
  return JSON.stringify({
    name: 'ชุดสำรวจภาคสนาม 7 ปัจจัย',
    short_name: 'สำรวจ 7 ปัจจัย',
    start_url: startUrl,
    display: 'standalone',
    background_color: '#f1f5f4',
    theme_color: '#0f4c3a',
    lang: 'th'
  }, null, 2);
}

const MOBILE_SURVEY_VERSION = 'v127';

export function buildMobileServiceWorker({ assets = ['/mobile-survey', '/mobile-survey/manifest.json'] } = {}) {
  const assetsJson = JSON.stringify(assets);
  return `const CACHE_NAME = 'road-mobile-survey-${MOBILE_SURVEY_VERSION}';
const ASSETS = ${assetsJson};
const SHELL_URLS = new Set(ASSETS.map(function (asset) { return new URL(asset, self.location.href).href; }));
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE_NAME).then(function (c) { return c.addAll(ASSETS); }));
  self.skipWaiting();
});
self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
        return Promise.all(keys.map(function (k) { return (k.indexOf('road-mobile-survey-') === 0 && k !== CACHE_NAME) || k === 'road-map-tiles-v1' ? caches.delete(k) : null; }));
    }).then(function () { return self.clients.claim(); })
  );
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  url.search = '';
  if (!SHELL_URLS.has(url.href)) return;
  e.respondWith((function () {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 2500) : null;
    var reqPromise = ctrl ? fetch(e.request, { signal: ctrl.signal }) : fetch(e.request);
    return reqPromise.then(function (resp) {
      if (timer) clearTimeout(timer);
      if (resp && resp.status === 200 && resp.type === 'basic') {
        var copy = resp.clone();
        e.waitUntil(caches.open(CACHE_NAME).then(function (c) { return c.put(url.href, copy); }).catch(function () {}));
      }
      return resp;
    }).catch(function () {
      if (timer) clearTimeout(timer);
      return caches.open(CACHE_NAME).then(function (c) { return c.match(url.href); }).then(function (hit) {
        if (hit) return hit;
        if (e.request.mode === 'navigate') {
          return caches.match('./index.html').then(function (r) {
            return r || caches.match('./').then(function (r2) { return r2 || caches.match(ASSETS[0]); });
          });
        }
        return new Response('', { status: 503, statusText: 'Offline' });
      });
    });
  })());
});
`;
}

export function buildMobileSurveyHtml({ pack = null, title = 'ชุดสำรวจภาคสนาม (มือถือ/แท็บเล็ต)', isPwaRoute = false, manifestHref = '/mobile-survey/manifest.json', swHref = '/mobile-survey/sw.js' } = {}) {
  const safePackJson = pack ? JSON.stringify(pack).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') : 'null';
  const escTitle = String(title || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escManifestHref = String(manifestHref || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="theme-color" content="#0f4c3a" />
${isPwaRoute ? `<link rel="manifest" href="${escManifestHref}" />` : ''}
<title>${escTitle}</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: rgba(15,118,110,0.18); }
  html, body { margin: 0; padding: 0; background: #f1f5f4; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Sarabun", "Leelawadee UI", "Tahoma", sans-serif; font-size: 16px; line-height: 1.45; }
  header { position: sticky; top: 0; z-index: 20; background: #0f4c3a; color: #fff; padding: calc(6px + env(safe-area-inset-top, 0px)) 12px 6px; box-shadow: 0 2px 6px rgba(0,0,0,0.16); }
  .head-row { display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: nowrap; }
  .head-row > div:first-child { flex: 1 1 auto; min-width: 0; overflow: hidden; }
  header h1 { margin: 0; font-size: 14px; font-weight: 700; line-height: 1.2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .head-sub { font-size: 11px; color: #d1fae5; margin-top: 1px; line-height: 1.2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .wrap { max-width: 820px; margin: 0 auto; padding: 12px; }
  .card { background: #fff; border: 1px solid #d5e2dc; border-radius: 12px; padding: 13px; margin-bottom: 12px; }
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 44px; padding: 10px 14px; border-radius: 10px; border: 1px solid #0f766e; background: #0f766e; color: #fff; font: inherit; font-size: 15px; font-weight: 700; cursor: pointer; text-decoration: none; }
  .btn:active { opacity: 0.85; }
  .btn-sec { background: #fff; color: #0f4c3a; border-color: #94a3b8; }
  .btn-amber { background: #b45309; border-color: #92400e; color: #fff; }
  .btn-sm { min-height: 44px; padding: 7px 12px; font-size: 14px; }
  button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 3px solid #0f766e; outline-offset: 2px; }
  .btn-block { width: 100%; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .row > * { flex: 1 1 auto; }
  input, select, textarea { width: 100%; min-height: 44px; padding: 9px 11px; border: 1px solid #94a3b8; border-radius: 9px; background: #fff; color: #0f172a; font: inherit; font-size: 16px; }
  input[type="checkbox"] { width: 18px; height: 18px; min-height: 18px; padding: 0; margin: 0; flex: 0 0 18px; accent-color: #0f766e; }
  .map-layer-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; min-width: 0; margin: 0; padding: 6px 10px; border: 1px solid #94a3b8; border-radius: 8px; }
  .map-layer-controls legend { font-size: 13px; padding: 0 4px; }
  .map-layer-controls label { display: inline-flex; align-items: center; gap: 7px; min-height: 44px; margin: 0; cursor: pointer; }
  .map-layer-controls .btn { align-self: center; min-height: 44px; padding: 6px 10px; font-size: 13px; }
  label { display: block; font-size: 13px; font-weight: 700; color: #334155; margin: 10px 0 4px; }
  .muted { font-size: 13px; color: #475569; margin: 4px 0; }
  .pill { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 12px; font-weight: 700; }
  .p-none { background: #fef9c3; color: #854d0e; }
  .p-part { background: #e0f2fe; color: #075985; }
  .p-done { background: #dcfce7; color: #166534; }
  .p-gps  { background: #ede9fe; color: #5b21b6; }
  .unit-item { display: block; width: 100%; text-align: left; background: #fff; border: 1px solid #cbd5e1; border-left: 5px solid #eab308; border-radius: 10px; padding: 11px 12px; margin-bottom: 8px; cursor: pointer; font: inherit; color: inherit; }
  .unit-item.is-part { border-left-color: #0284c7; }
  .unit-item.is-done { border-left-color: #22c55e; background: #f9fefb; }
  .unit-item-top { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; flex-wrap: wrap; }
  .unit-code { font-weight: 800; color: #0f766e; font-size: 14px; }
  .unit-name { font-weight: 700; color: #0f172a; font-size: 15px; margin-top: 2px; }
  .unit-meta { font-size: 12.5px; color: #64748b; margin-top: 4px; }
  .filter-tabs { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; margin-top: 8px; }
  .list-kind-tabs { display: flex; gap: 6px; margin-bottom: 8px; }
  .list-kind-tabs .tab-btn { flex: 1; text-align: center; min-height: 44px; padding: 6px 10px; font-size: 13px; }
  .tab-btn { flex: 0 0 auto; min-height: 44px; padding: 7px 13px; border-radius: 999px; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155; font: inherit; font-size: 13.5px; font-weight: 700; cursor: pointer; }
  .tab-btn.active { background: #0f4c3a; color: #fff; border-color: #0f4c3a; }
  .mini-map-wrap { position: relative; border: 1px solid #94a3b8; border-radius: 10px; overflow: hidden; background: #1e293b; margin-bottom: 10px; }
  #overview-map { display: block; width: 100%; height: 320px; touch-action: none; }
  #mini-map { display: block; width: 100%; height: 320px; touch-action: none; }
  .map-ctrl-bar { position: absolute; top: 8px; right: 8px; display: flex; flex-direction: column; gap: 5px; z-index: 5; }
  .map-ctrl-btn { min-width: 40px; min-height: 40px; padding: 5px 9px; border-radius: 8px; border: 1px solid rgba(15,23,42,0.35); background: rgba(255,255,255,0.92); color: #0f172a; font: inherit; font-size: 13px; font-weight: 800; cursor: pointer; box-shadow: 0 2px 6px rgba(0,0,0,0.22); }
  .map-ctrl-bar .map-ctrl-btn { min-width: 44px; min-height: 44px; font-size: 20px; }
  .map-ctrl-btn:disabled { opacity: 0.55; cursor: default; }
  .map-ctrl-btn:active { background: #e2e8f0; }
  .map-ctrl-left { position: absolute; top: 8px; left: 8px; right: 56px; display: flex; gap: 5px; flex-wrap: wrap; z-index: 5; }
  .map-pick-banner { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; background: #0f172a; color: #f8fafc; font-size: 13px; }
  .map-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: #475569; padding: 6px 2px 2px; }
  .map-legend span { display: inline-flex; align-items: center; gap: 4px; }
  .lg-dot { width: 10px; height: 10px; border-radius: 999px; display: inline-block; border: 1px solid #0f172a; }
  .hint-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px; font-size: 13px; color: #334155; margin: 6px 0; }
  .warn-box { background: #fffbeb; border: 1px solid #fcd34d; border-left: 4px solid #d97706; border-radius: 8px; padding: 8px 10px; font-size: 13px; color: #92400e; margin: 8px 0; }
  .ok-box { background: #f0fdf4; border: 1px solid #86efac; border-left: 4px solid #16a34a; border-radius: 8px; padding: 8px 10px; font-size: 13px; color: #166534; margin: 8px 0; }
  .score-hint { font-size: 12.5px; font-weight: 700; color: #0f766e; margin-top: 3px; }
  .photo-box { margin-top: 12px; padding: 10px; border: 1px dashed #94a3b8; border-radius: 10px; background: #f8fafc; }
  .photo-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 8px; }
  .photo-card { border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; overflow: hidden; }
  .photo-thumb-btn { display: block; width: 100%; padding: 0; border: 0; background: none; cursor: pointer; }
  .photo-thumb-missing { padding: 14px 8px; font: inherit; font-size: 13px; color: #0f766e; font-weight: 700; }
  .photo-more-btn { grid-column: 1 / -1; }
  .export-part-btn { margin: 4px 6px 4px 0; }
  .photo-card img { display: block; width: 100%; height: 110px; object-fit: cover; background: #e2e8f0; }
  .photo-card-foot { padding: 5px 6px; font-size: 11px; color: #334155; }
  .photo-card-name { word-break: break-all; font-weight: 700; margin-bottom: 4px; }
  .photo-card-acts { display: flex; gap: 4px; }
  .photo-card-acts button, .photo-card-acts a { flex: 1; min-height: 44px; padding: 6px 8px; border-radius: 6px; border: 1px solid #cbd5e1; background: #f8fafc; color: #0f172a; font-size: 12px; font-weight: 700; text-align: center; text-decoration: none; cursor: pointer; }
  .photo-card-acts .del-btn { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
  .sticky-save { position: sticky; bottom: 0; background: #e2e8f0; border-top: 1.5px solid #94a3b8; box-shadow: 0 -4px 12px rgba(15,23,42,0.12); padding: 8px 10px calc(22px + env(safe-area-inset-bottom, 0px)); margin: 12px -13px -13px; border-radius: 0 0 12px 12px; display: flex; flex-direction: column; gap: 6px; z-index: 15; }
  .sticky-save-row { display: flex; gap: 6px; }
  .sticky-save-row .btn { flex: 1; min-height: 44px; padding: 6px 6px; font-size: 13px; border-radius: 8px; white-space: nowrap; }
  .sticky-nav-row { display: flex; gap: 4px; flex-wrap: wrap; }
  .sticky-nav-row .btn { flex: 1 1 auto; min-height: 44px; padding: 4px 5px; font-size: 11.5px; border-radius: 7px; white-space: nowrap; }
  [hidden] { display: none !important; }
  @media (min-width: 720px) {
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    #overview-map { height: 420px; }
    #mini-map { height: 420px; }
  }

  /* Map first on phones and tablets; use svh to avoid browser toolbar jumps. */
  header { padding: calc(8px + env(safe-area-inset-top, 0px)) max(10px, env(safe-area-inset-right, 0px)) 8px max(10px, env(safe-area-inset-left, 0px)); }
  .head-row { flex-wrap: nowrap; align-items: center; }
  .head-row > div:first-child { min-width: 0; flex: 1; }
  .head-row > .head-right-group { flex: 0 0 auto; min-width: auto; }
  header h1 { font-size: clamp(13px, 2.2vw, 17px); }
  .head-sub { overflow-wrap: anywhere; font-size: 11px; }
  #btn-export-top { flex: 0 0 auto; min-height: 44px; padding: 6px 9px; font-size: 13px; }
  .wrap { max-width: 1200px; padding: 8px max(8px, env(safe-area-inset-right, 0px)) max(8px, env(safe-area-inset-bottom, 0px)) max(8px, env(safe-area-inset-left, 0px)); }
  #overview-map-card { padding: 6px; }
  #overview-map, #mini-map { height: clamp(280px, 58vh, 620px); height: clamp(280px, 58svh, 620px); }
  .map-layer-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 2px 6px; margin-top: 6px; }
  .map-layer-controls legend { font-size: 11.5px; }
  .map-layer-controls label { min-height: 44px; font-size: 11px; white-space: nowrap; display: inline-flex; align-items: center; gap: 3px; margin: 0; }
  .legend-sale-tag { position: relative; display: inline-block; width: 15px; height: 10px; background: #6d28d9; clip-path: polygon(0 0, 68% 0, 100% 50%, 68% 100%, 0 100%); }
  .legend-sale-tag::after { content: ''; position: absolute; width: 3px; height: 3px; border-radius: 50%; background: #fff; top: 3.5px; right: 4px; }
  .map-layer-controls .btn { margin-left: auto; }
  .map-layer-actions { flex: 1 0 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 2px 0 4px; }
  .map-layer-controls #btn-app-refresh { margin-left: 0; flex: 0 0 auto; min-height: 44px; min-width: 44px; padding: 2px 8px; font-size: 14px; line-height: 1; border-radius: 6px; }
  #switch-survey-kind { margin-left: auto; flex: 0 0 auto; white-space: nowrap; min-height: 44px; padding: 3px 7px; font-size: 11px; border-radius: 6px; }
  .aerial-modal { position: fixed; inset: 0; z-index: 200; background: #0f172a; touch-action: none; }
  #aerial-canvas { display: block; width: 100%; height: 100%; touch-action: none; }
  .aerial-ctrl-top { position: fixed; top: calc(10px + env(safe-area-inset-top, 0px)); right: calc(10px + env(safe-area-inset-right, 0px)); display: flex; flex-direction: column; gap: 6px; z-index: 201; }
  .aerial-ctrl-bottom { position: fixed; left: 12px; right: 12px; bottom: calc(14px + env(safe-area-inset-bottom, 0px)); display: flex; justify-content: center; gap: 8px; z-index: 201; pointer-events: none; }
  .aerial-ctrl-bottom button { pointer-events: auto; box-shadow: 0 4px 16px rgba(0,0,0,0.45); }
  .aerial-top-left { position: fixed; top: calc(10px + env(safe-area-inset-top, 0px)); left: 10px; right: 74px; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; z-index: 201; pointer-events: none; }
  .aerial-toast { max-width: 100%; background: rgba(15,23,42,0.82); color: #fff; padding: 5px 9px; border-radius: 8px; font-size: 11.5px; font-weight: 700; }
  .aerial-layers { max-width: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; background: rgba(15,23,42,0.82); color: #fff; padding: 5px 9px; border-radius: 8px; font-size: 11.5px; font-weight: 700; pointer-events: auto; }
  .aerial-layers label { display: inline-flex; align-items: center; gap: 4px; margin: 0; color: #fff; font-size: 11.5px; font-weight: 700; white-space: nowrap; cursor: pointer; }
  .aerial-layers input { width: auto; min-height: auto; margin: 0; accent-color: #22c55e; }
.head-right-group { display: flex; align-items: center; gap: 5px; flex: 0 0 auto; }
.backup-head-badge { display: inline-flex; align-items: center; gap: 3px; padding: 4px 8px; min-height: 44px; border-radius: 999px; border: 1.5px solid #fcd34d; background: #fef3c7; color: #92400e; font: 700 11.5px/1.1 inherit; cursor: pointer; white-space: nowrap; box-shadow: 0 1px 4px rgba(0,0,0,0.2); }
.backup-head-badge[hidden] { display: none !important; }
@media (max-width: 520px) { .backup-head-badge .bh-label { display: none; } .backup-head-badge { padding: 4px 7px; } }
.backup-modal-backdrop { position: fixed; inset: 0; z-index: 260; background: rgba(15,23,42,0.55); display: flex; align-items: center; justify-content: center; padding: 16px; }
.backup-modal-backdrop[hidden] { display: none !important; }
.backup-modal-box { width: 100%; max-width: 380px; background: #fffbeb; border: 2px solid #d97706; border-radius: 14px; padding: 14px 16px; box-shadow: 0 16px 40px rgba(0,0,0,0.35); }
  .photo-lightbox { position: fixed; inset: 0; z-index: 250; background: rgba(15, 23, 42, 0.96); display: flex; flex-direction: column; }
  .lb-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: calc(10px + env(safe-area-inset-top, 0px)) 12px 10px; color: #fff; background: rgba(0,0,0,0.45); }
  .lb-title { font-size: 13px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
  .lb-close { flex: 0 0 auto; min-height: 44px; padding: 6px 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.35); background: rgba(255,255,255,0.14); color: #fff; font: inherit; font-size: 13px; font-weight: 700; cursor: pointer; }
  .lb-stage { position: relative; flex: 1; display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 8px; }
  .lb-stage img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 4px; user-select: none; }
  .lb-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 46px; height: 64px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.35); background: rgba(15,23,42,0.72); color: #fff; font-size: 24px; font-weight: 800; display: flex; align-items: center; justify-content: center; cursor: pointer; z-index: 2; }
  .lb-prev { left: 8px; }
  .lb-next { right: 8px; }
  .lb-foot { padding: 8px 12px calc(10px + env(safe-area-inset-bottom, 0px)); text-align: center; color: #cbd5e1; font-size: 12px; background: rgba(0,0,0,0.45); }
  #joint-pack-status { font-size: 11px; line-height: 1.35; margin: 4px 2px; }
  .map-pick-banner { flex-wrap: wrap; background: #fff1f2; color: #881337; border-top: 3px solid #ff3b30; }
  #map-pick-text { flex: 1 1 150px; overflow-wrap: anywhere; }
  .map-ctrl-left { right: 52px; }
  .map-ctrl-btn { min-width: 44px; min-height: 44px; font-size: 12px; padding: 4px 7px; }
  @media (min-width: 768px) { #overview-map, #mini-map { height: clamp(380px, 64vh, 720px); height: clamp(380px, 64svh, 720px); } }
  @media (max-height: 500px) and (orientation: landscape) {
    header { position: relative; }
    #overview-map, #mini-map { height: 70vh; height: 70svh; min-height: 210px; }
  }


  .mobile-tools-menu { flex: 0 0 auto; }
  .mobile-tools-menu > summary { list-style: none; display: flex; align-items: center; justify-content: center; min-height: 44px; min-width: 44px; padding: 4px 6px; border: 1px solid #8bc9b5; border-radius: 8px; cursor: pointer; font-size: 13px; font-weight: 700; }
  .mobile-tools-menu > summary::-webkit-details-marker { display: none; }
  .menu-close-label { display: none; }
  .mobile-tools-menu[open] > summary { position: fixed; top: calc(8px + env(safe-area-inset-top, 0px)); right: 12px; z-index: 102; background: #0f4c3a; }
  .mobile-tools-menu[open] .menu-open-label { display: none; }
  .mobile-tools-menu[open] .menu-close-label { display: inline; }
  .mobile-tools-menu[open]::before { content: ''; position: fixed; inset: 0; background: rgba(15,23,42,.4); z-index: 100; }
  .mobile-tools-panel { position: fixed; top: 0; bottom: 0; right: 0; z-index: 101; width: min(340px, 88vw); padding: calc(64px + env(safe-area-inset-top, 0px)) 14px max(16px, env(safe-area-inset-bottom, 0px)); background: #fff; color: #0f172a; overflow-y: auto; overscroll-behavior: contain; box-shadow: -6px 0 24px rgba(0,0,0,.2); animation: tools-slide-in .18s ease-out; }
  .mobile-tools-panel h2 { font-size: 17px; margin: 0 0 14px; }
  .mobile-tools-panel .card { margin-top: 12px; padding: 10px; }
  .mobile-tools-panel #btn-export-top { width: 100%; min-height: 44px; }
  .mobile-tools-panel .row { display: grid; }
  .mobile-tools-panel summary { cursor: pointer; min-height: 44px; }
  @keyframes tools-slide-in { from { transform: translateX(100%); } to { transform: translateX(0); } }
  @media (prefers-reduced-motion: reduce) { .mobile-tools-panel { animation: none; } }

</style>
</head>
<body>
<header>
  <div class="head-row">
    <div>
      <h1>📱 สำรวจภาคสนาม · 7 ปัจจัย</h1>
      <div class="head-sub" id="head-sub">พร้อมใช้งานออฟไลน์บนมือถือและแท็บเล็ต</div>
    </div>
    <div class="head-right-group">
      <button type="button" id="backup-head-badge" class="backup-head-badge" hidden aria-label="มีงานยังไม่ได้สำรอง แตะเพื่อเปิดหน้าต่างสำรอง">⚠️<span class="bh-label"> ยังไม่สำรอง</span> (<span id="backup-head-count">0</span>)</button>
      <details id="mobile-tools-menu" class="mobile-tools-menu">
      <summary aria-label="เปิดหรือปิดเมนูเครื่องมือ"><span class="menu-open-label" style="font-size:20px;line-height:1;">☰</span><span class="menu-close-label">✕ ปิด</span></summary>
      <nav class="mobile-tools-panel" aria-label="เครื่องมือสำรวจ">
        <h2>เครื่องมือสำรวจ</h2>
        <div class="card" style="margin-top:0;margin-bottom:10px;">
          <label for="in-reviewer" style="margin-top:0;">👤 ชื่อผู้สำรวจ (จำชื่อให้อัตโนมัติ)</label>
          <input id="in-reviewer" placeholder="เช่น นายสมชาย" />
        </div>
        <button type="button" class="btn btn-amber btn-sm" id="btn-export-top">📤 ส่งออกเพื่อนำเข้าระบบหลัก</button>
            <div class="card">
      <div class="row">
        <button type="button" class="btn" id="btn-gps-find">📍 เปิด GPS ติดตามตำแหน่ง</button>
        <button type="button" class="btn btn-sec" id="btn-load-pack-toggle" style="flex:0 0 auto;">📦 เปลี่ยนไฟล์สาขา</button>
      </div>
      <div id="gps-status" class="muted" style="margin-top:8px;">กดปุ่ม GPS เพื่อแสดงตำแหน่งคุณบนแผนที่และเรียงถนนใกล้ตัว</div>
    </div>


        <div class="card">
          <strong style="font-size:13.5px;">☁️ สำรองอัตโนมัติขึ้น Google Drive ของฉัน</strong>
          <div id="gdrive-status-text" class="muted" style="margin:4px 0 6px;">ยังไม่ได้เชื่อมต่อ (ทางเลือกเสริม · ใช้ Drive ส่วนตัวของเจ้าหน้าที่)</div>
          <label style="margin:0 0 8px;display:flex;align-items:center;gap:6px;font-weight:600;font-size:12.5px;">
            <input type="checkbox" id="gdrive-auto-photos" checked style="width:18px;height:18px;margin:0;" /> ซิงก์ภาพอัตโนมัติตอนแผนที่ว่าง
          </label>
          <div class="row" style="gap:6px;">
            <button type="button" class="btn btn-sm" id="btn-gdrive-connect">☁️ เชื่อมต่อ Google Drive</button>
            <button type="button" class="btn btn-sec btn-sm" id="btn-gdrive-sync" hidden>🔄 ซิงก์ทันที</button>
            <button type="button" class="btn btn-sec btn-sm" id="btn-gdrive-restore">📥 กู้คืนจาก Drive</button>
            <button type="button" class="btn btn-sec btn-sm" id="btn-gdrive-disconnect" hidden>ตัดการเชื่อมต่อ</button>
          </div>
        </div>
        <div class="card">
          <strong style="font-size:13.5px;">🛡️ สำรอง / กู้คืนข้อมูลและภาพทั้งหมด</strong>
          <div class="muted">ZIP มีข้อมูล JSON ชุดงาน และไฟล์ภาพต้นฉบับแยกกันภายใน · เก็บ ZIP ให้ครบทุกชุดก่อนล้างข้อมูลเบราว์เซอร์</div>
          <div id="backup-status-text" class="muted" style="margin:4px 0 8px;">เก็บออกนอกเบราว์เซอร์ กันล้างประวัติหรือมือถือเสีย</div>
          <div class="row" style="gap:6px;">
            <button type="button" class="btn btn-sec btn-sm" id="btn-backup-dl">💾 เซฟลงเครื่อง (ZIP + ภาพ)</button>
            <button type="button" class="btn btn-sm" id="btn-backup-share">📤 เตรียม ZIP สำหรับแชร์</button>
            <button type="button" class="btn btn-sec btn-sm" id="btn-restore-json">📥 กู้คืน ZIP / JSON เดิม</button>
            <button type="button" class="btn btn-sec btn-sm" id="btn-restore-photos">🖼️ กู้คืนภาพจากเครื่อง (Downloads)</button>
            <input type="file" id="restore-results-input" accept=".zip,.json,.txt,application/zip,application/json,text/plain" multiple hidden />
            <input type="file" id="restore-photos-input" accept="image/jpeg,image/png,image/webp" multiple hidden />
          </div>
          <div id="local-backup-status" class="muted" role="status" aria-live="polite"></div>
          <div id="local-backup-files" class="row" hidden></div>
          <div id="local-backup-ready" class="row" hidden></div>
        </div>
        <details class="card"><summary>พื้นที่เก็บภาพและประวัติส่งออก</summary><div id="photo-storage-status" class="muted" role="status"></div><div id="photo-export-history"></div></details>
        <div class="muted" style="text-align:center;margin-top:10px;font-size:11px;">เวอร์ชัน ${MOBILE_SURVEY_VERSION}</div>
      </nav>
    </details>
    </div>
  </div>
</header>

<div class="wrap">
  <!-- Pack Loader (shown if no embedded pack or user wants to load a new branch pack) -->
  <section class="card" id="pack-loader-card" hidden>
    <strong>📦 โหลดไฟล์ข้อมูลสาขา (.json)</strong>
    <p class="muted">การนำเข้า JSON จะลบชุดงาน ผลสำรวจ และภาพเดิมในแอปหลังยืนยัน โดยไม่สำรองก่อนนำเข้า หากต้องใช้หน่วยที่ดินและแปลงซื้อขายร่วมกัน ให้เลือกสองไฟล์ของสำนักงานเดียวกันพร้อมกัน</p>
    <p class="muted">เลือกไฟล์ชุดหน่วยและชุดแปลงพร้อมกันได้ 2 ไฟล์ หรือเพิ่มทีละไฟล์ <code>field-pack-*.json</code> ที่ส่งออกจากระบบหลักบนคอมพิวเตอร์</p>
    <input type="file" id="pack-file-input" multiple aria-label="โหลดชุดหน่วยและแปลง เลือกได้พร้อมกันสองไฟล์" accept=".json,application/json" />
    <button type="button" class="btn btn-sec btn-sm" id="btn-clear-mobile">ล้างข้อมูลชุดปัจจุบันบนมือถือ</button>
  </section>

  <!-- Main List View -->
  <section id="view-list">
    <div id="backup-reminder-bar" class="backup-modal-backdrop" hidden role="dialog" aria-modal="true" aria-labelledby="backup-reminder-text">
      <div class="backup-modal-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
          <strong style="font-size:14.5px;color:#92400e;">🛡️ แจ้งเตือนสำรองข้อมูล</strong>
          <button type="button" id="btn-backup-dismiss" aria-label="ปิดหน้าต่างแจ้งเตือน" style="border:0;background:transparent;color:#92400e;font-size:18px;font-weight:700;cursor:pointer;padding:2px 6px;">✕</button>
        </div>
        <div id="backup-reminder-text" style="font-size:13.5px;font-weight:700;color:#78350f;margin-bottom:12px;"></div>
        <div class="row" style="gap:8px;margin-bottom:8px;">
          <button type="button" class="btn btn-sm" id="btn-remind-dl" style="margin:0;">💾 เซฟลงเครื่อง (ZIP + ภาพ)</button>
          <button type="button" class="btn btn-amber btn-sm" id="btn-remind-share" style="margin:0;">📤 แชร์ไป Drive / LINE</button>
        </div>
        <button type="button" class="btn btn-sec btn-sm" id="btn-backup-later" style="width:100%;margin:0;">ไว้ทีหลัง</button>
      </div>
    </div>
    <div id="reviewer-prompt-card" class="card" hidden style="border:2px solid #0f766e;background:#f0fdfa;">
      <div style="font-weight:700;font-size:14px;color:#0f4c3a;margin-bottom:4px;">👤 กรุณาระบุชื่อผู้สำรวจ (สำหรับไฟล์ JSON ใหม่นี้)</div>
      <div class="muted" style="margin-bottom:6px;">กรอกครั้งเดียวจะจำไว้ตลอด ไม่ถามซ้ำจนกว่าจะอัปโหลดไฟล์ JSON ใหม่ (แก้ไขภายหลังได้ใน ☰ เมนู)</div>
      <div class="row">
        <input id="in-reviewer-prompt" placeholder="เช่น นายสมชาย" style="flex:1;margin:0;" />
        <button type="button" class="btn btn-sm" id="btn-reviewer-confirm" style="flex:0 0 auto;">✓ ยืนยัน</button>
      </div>
    </div>
    <!-- Interactive Satellite + Road Overview Map -->
    <div class="card" id="overview-map-card" hidden>
      <div class="mini-map-wrap" style="margin-bottom:4px;">
        <canvas id="overview-map" width="600" height="320"></canvas>
        <div class="map-ctrl-left">
          <button type="button" class="map-ctrl-btn" id="btn-map-bg">🛰️ ดาวเทียม</button>
          <button type="button" class="map-ctrl-btn" id="btn-map-me">🎯 ตำแหน่งฉัน</button>
          <button type="button" class="map-ctrl-btn" id="btn-map-center" disabled title="เลือกหน่วยหรือแปลงก่อน แล้วกดเพื่อจัดกึ่งกลาง">⌖ จัดกึ่งกลาง</button>
          <button type="button" class="map-ctrl-btn" id="btn-map-fit">🗺️ ทั้งสาขา</button>
        </div>
        <div class="map-ctrl-bar">
          <button type="button" class="map-ctrl-btn" id="btn-map-zin">+</button>
          <button type="button" class="map-ctrl-btn" id="btn-map-zout">−</button>
        </div>
        <div class="map-pick-banner" id="map-pick-banner" hidden>
          <span id="map-pick-text"></span>
          <button type="button" class="btn btn-sm" id="btn-map-pick-open" style="flex:0 0 auto;">เปิดแบบ</button>
        </div>
      </div>
      <fieldset class="map-layer-controls">
        <legend>แสดงชั้นข้อมูล</legend>
        <label><input type="checkbox" id="layer-roads" checked> <span style="display:inline-block;width:10px;border-top:3px solid #eab308;vertical-align:middle" aria-hidden="true"></span> หน่วยที่ดิน</label>
        <label><input type="checkbox" id="layer-sales" checked> <span style="display:inline-block;width:10px;border-top:3px solid #67e8f9;vertical-align:middle" aria-hidden="true"></span> แปลงซื้อขาย</label>
        <label><input type="checkbox" id="layer-discoveries" checked> <span class="legend-sale-tag" aria-hidden="true"></span> แปลงขาย <span style="display:inline-block;width:10px;border-top:3px solid #d946ef" aria-hidden="true"></span> ถนนใหม่</label>
        <label id="layer-grid-wrap" hidden><input type="checkbox" id="layer-grid" checked> <span style="display:inline-block;width:10px;border-top:1.5px solid #94a3b8;vertical-align:middle" aria-hidden="true"></span> ระวาง</label>
        <label id="layer-ex-a-wrap" hidden><input type="checkbox" id="layer-ex-a"> <span style="display:inline-block;width:11px;border-top:2px dashed #fb923c;vertical-align:middle" aria-hidden="true"></span> ซอยทาง</label>
        <label id="layer-ex-w-wrap" hidden><input type="checkbox" id="layer-ex-w"> <span style="display:inline-block;width:11px;border-top:2px dashed #38bdf8;vertical-align:middle" aria-hidden="true"></span> แหล่งน้ำ</label>
        <label id="layer-ex-o-wrap" hidden><input type="checkbox" id="layer-ex-o"> <span style="display:inline-block;width:11px;border-top:2px dashed #c084fc;vertical-align:middle" aria-hidden="true"></span> ยกเว้นอื่น</label>
        <label><input type="checkbox" id="layer-gps" checked> <span style="display:inline-block;width:9px;height:9px;border-radius:99px;background:#2563eb;border:1.5px solid #fff;box-shadow:0 0 0 1px #94a3b8;vertical-align:middle" aria-hidden="true"></span> GPS ฉัน</label>
        <div class="map-layer-actions">
          <button type="button" class="btn btn-sec btn-sm" id="btn-app-refresh" aria-label="รีเฟรชหน้าเว็บ" title="รีเฟรชหน้าเว็บ">🔄</button>
          <button type="button" class="btn btn-sm" id="switch-survey-kind">สลับรายการ</button>
        </div>
      </fieldset>
      <p class="muted" id="joint-pack-status" role="status"></p>
      <div class="map-legend">
        <span><i class="lg-dot" style="background:#ff3b30;border-color:#fff;"></i>กำลังเลือก (ขอบแดง)</span>
        <span><i class="lg-dot" style="background:#facc15;"></i>หน่วยยังไม่เริ่ม</span><span><i class="lg-dot" style="background:#67e8f9;"></i>แปลงยังไม่เริ่ม</span>
        <span><i class="lg-dot" style="background:#60a5fa;"></i>เฉพาะภาพ</span>
        <span><i class="lg-dot" style="background:#fb923c;"></i>ร่าง</span>
        <span><i class="lg-dot" style="background:#f472b6;"></i>เสร็จหน้างานบางส่วน</span>
        <span><i class="lg-dot" style="background:#22c55e;"></i>เสร็จครบ</span>
        <span><i class="lg-dot" style="background:#2563eb;border-color:#fff;"></i>ตำแหน่งคุณ (GPS)</span>
      </div>
      <p class="muted">เคาะ 2 ครั้งซูมเข้า · เคาะ 3 ครั้งซูมออก · ใช้ปุ่ม +/− หรือหุบ/กางนิ้วได้ด้วย · ปุ่มตามตำแหน่งฉันเปิด/ปิดการตาม GPS</p>
      <p class="muted">แนวหน่วยและ GPS ใช้ออฟไลน์ได้ ภาพดาวเทียมและแผนที่ถนนต้องใช้อินเทอร์เน็ต</p>
      <details id="disc-drawer" style="margin-top:8px;border-top:1px solid #e2e8f0;padding-top:6px;">
        <summary style="cursor:pointer;font-size:12.5px;color:#475569;font-weight:600;padding:4px 2px;">➕ พบใหม่หน้างาน (แปลงประกาศขาย / ถนนตัดใหม่) · <span id="disc-count-badge">0</span> รายการ</summary>
        <div class="row" id="disc-quick-bar" style="gap:6px;margin:6px 0;">
          <button type="button" class="btn btn-sec btn-sm" id="btn-disc-passby" style="margin:0;min-height:44px;font-size:12.5px;">📌 จดไว้ก่อน</button>
          <button type="button" class="btn btn-sec btn-sm" id="btn-disc-new" style="margin:0;min-height:44px;font-size:12.5px;">➕ เพิ่มพบใหม่</button>
          <button type="button" class="btn btn-sec btn-sm" id="btn-disc-list-toggle" style="margin:0;min-height:44px;font-size:12.5px;">📋 รายการ</button>
        </div>
        <div class="card" id="disc-list-card" hidden style="margin:6px 0;padding:8px;border:1px solid #cbd5e1;background:#f8fafc;">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:6px;">
            <strong style="font-size:12.5px;color:#334155;">รายการพบใหม่หน้างาน</strong>
            <button type="button" class="btn btn-sec btn-sm" id="btn-disc-export" style="flex:0 0 auto;min-height:44px;padding:4px 10px;font-size:12px;">📤 ส่งออกพบใหม่</button>
          </div>
          <div id="disc-list-body" class="muted">ยังไม่มีรายการพบใหม่หน้างาน</div>
        </div>
      </details>
    </div>

    <div class="card">
      <div class="list-kind-tabs" id="list-kind-tabs" hidden>
        <button type="button" class="tab-btn" id="btn-kind-road" data-kind="road">🛣️ หน่วยที่ดิน (เส้น)</button>
        <button type="button" class="tab-btn" id="btn-kind-sales" data-kind="sales">🏷️ แปลงซื้อขาย</button>
      </div>
      <div>
        <input id="q-search" type="search" placeholder="ค้นหารหัสหน่วย หรือชื่อถนน…" autocomplete="off" />
      </div>
      <div class="filter-tabs" id="filter-tabs">
        <button type="button" class="tab-btn" data-tab="all">ทั้งหมด</button>
        <button type="button" class="tab-btn" data-tab="todo">ยังไม่สำรวจ</button>
        <button type="button" class="tab-btn" data-tab="photo">เฉพาะภาพ</button>
        <button type="button" class="tab-btn" data-tab="draft">ร่าง</button>
        <button type="button" class="tab-btn" data-tab="ready">เสร็จหน้างาน</button>
      </div>
      <div class="muted" id="progress-text" style="margin-top:8px;"></div>
    </div>

    <div id="unit-list"></div>
    <button type="button" class="btn btn-sec btn-block" id="btn-show-more" hidden>แสดงเพิ่มอีก 40 หน่วย</button>
  </section>

  <!-- Single Unit Survey Form View -->
  <section id="view-form" hidden>
    <div class="card">
      <div class="mini-map-wrap" style="margin-bottom:6px;">
        <canvas id="mini-map" width="600" height="320"></canvas>
        <div class="map-ctrl-left">
          <button type="button" class="map-ctrl-btn" id="btn-mini-center">⌖ กึ่งกลางหน่วย</button>
          <button type="button" class="map-ctrl-btn" id="btn-mini-pin">📌 ปักหมุดเอง</button>
        </div>
        <div class="map-ctrl-bar">
          <button type="button" class="map-ctrl-btn" id="btn-mini-zin">+</button>
          <button type="button" class="map-ctrl-btn" id="btn-mini-zout">−</button>
        </div>
        <div class="map-pick-banner" id="mini-pin-banner" hidden>
          <span id="mini-pin-text"></span>
          <button type="button" class="btn btn-sec btn-sm" id="btn-mini-pin-clear" style="flex:0 0 auto;">ล้างหมุด</button>
        </div>
      </div>
      <div id="mini-title-block">
        <div class="unit-code" id="f-code" style="font-size:11.5px;line-height:1.25;"></div>
        <div class="unit-name" id="f-name" style="font-size:13.5px;line-height:1.3;margin-bottom:2px;"></div>
        <p id="f-work-status" class="muted" role="status" style="font-size:11px;margin:0 0 6px;"></p>
      </div>
      <fieldset class="map-layer-controls" id="mini-layer-box" style="margin-bottom:8px;">
        <legend>แสดงชั้นข้อมูล</legend>
        <label><input type="checkbox" id="mini-layer-roads" checked> <span style="display:inline-block;width:10px;border-top:3px solid #eab308;vertical-align:middle" aria-hidden="true"></span> หน่วยที่ดิน</label>
        <label><input type="checkbox" id="mini-layer-sales" checked> <span style="display:inline-block;width:10px;border-top:3px solid #67e8f9;vertical-align:middle" aria-hidden="true"></span> แปลงซื้อขาย</label>
        <label id="mini-layer-grid-wrap" hidden><input type="checkbox" id="mini-layer-grid" checked> <span style="display:inline-block;width:10px;border-top:1.5px solid #94a3b8;vertical-align:middle" aria-hidden="true"></span> ระวาง</label>
        <label id="mini-layer-ex-a-wrap" hidden><input type="checkbox" id="mini-layer-ex-a"> <span style="display:inline-block;width:11px;border-top:2px dashed #fb923c;vertical-align:middle" aria-hidden="true"></span> ซอยทาง</label>
        <label id="mini-layer-ex-w-wrap" hidden><input type="checkbox" id="mini-layer-ex-w"> <span style="display:inline-block;width:11px;border-top:2px dashed #38bdf8;vertical-align:middle" aria-hidden="true"></span> แหล่งน้ำ</label>
        <label id="mini-layer-ex-o-wrap" hidden><input type="checkbox" id="mini-layer-ex-o"> <span style="display:inline-block;width:11px;border-top:2px dashed #c084fc;vertical-align:middle" aria-hidden="true"></span> ยกเว้นอื่น</label>
        <label><input type="checkbox" id="mini-layer-gps" checked> <span style="display:inline-block;width:9px;height:9px;border-radius:99px;background:#2563eb;border:1.5px solid #fff;box-shadow:0 0 0 1px #94a3b8;vertical-align:middle" aria-hidden="true"></span> GPS ฉัน</label>
      </fieldset>
      <div id="f-context" class="hint-box" hidden></div>

      <div id="sales-parcel-block" hidden>
        <div id="sales-info-card" class="hint-box" style="margin-top:8px;white-space:pre-line;line-height:1.5;"></div>
        <label for="in-sales-land-cond">สภาพที่ดินปัจจุบัน (หน้างาน)</label>
        <select id="in-sales-land-cond">
          <option value="">— เลือกสภาพที่ดิน —</option>
          <option value="ที่ดินเปล่า/ว่างเปล่า">ที่ดินเปล่า/ว่างเปล่า</option>
          <option value="มีสิ่งปลูกสร้างตรงตามทะเบียน">มีสิ่งปลูกสร้างตรงตามทะเบียน</option>
          <option value="มีสิ่งปลูกสร้างเพิ่ม/เปลี่ยนแปลง">มีสิ่งปลูกสร้างเพิ่ม/เปลี่ยนแปลง</option>
          <option value="พาณิชยกรรม/ติดถนนหลัก">พาณิชยกรรม/ติดถนนหลัก</option>
          <option value="ที่อยู่อาศัย">ที่อยู่อาศัย</option>
          <option value="เกษตรกรรม">เกษตรกรรม</option>
          <option value="ถมแล้วพร้อมใช้">ถมแล้วพร้อมใช้</option>
          <option value="เป็นที่ลุ่ม/ยังไม่ถม">เป็นที่ลุ่ม/ยังไม่ถม</option>
          <option value="อื่นๆ">อื่นๆ</option>
        </select>
        <label for="in-sales-constr-status">สถานะสิ่งปลูกสร้าง</label>
        <select id="in-sales-constr-status">
          <option value="">— เลือกสถานะสิ่งปลูกสร้าง —</option>
          <option value="ไม่มีสิ่งปลูกสร้าง">ไม่มีสิ่งปลูกสร้าง</option>
          <option value="ตรงตามข้อมูลซื้อขาย">ตรงตามข้อมูลซื้อขาย</option>
          <option value="สร้างใหม่/ต่อเติม">สร้างใหม่/ต่อเติม</option>
          <option value="รื้อถอนแล้ว">รื้อถอนแล้ว</option>
          <option value="ชำรุด/ร้าง">ชำรุด/ร้าง</option>
        </select>
        <label for="in-sales-market-price">ราคาตลาด/สอบถามพื้นที่ (บาท/ตร.ว. · ถ้าทราบ)</label>
        <input id="in-sales-market-price" type="number" inputmode="decimal" min="0" step="100" placeholder="เช่น 25000" />
      </div>

      <div id="road-factors-block">
      <div class="grid-2">
        <div>
          <label for="in-f1">ข้อ 1 · ประเภทหน่วยที่ดิน</label>
          <select id="in-f1">
            <option value="">— เลือกประเภท —</option>
            <option value="ถนนหลัก">ถนนหลัก (7 คะแนน)</option>
            <option value="ถนนรอง">ถนนรอง (6 คะแนน)</option>
            <option value="ซอยเชื่อม">ซอยเชื่อม (5 คะแนน)</option>
            <option value="ซอยหลัก">ซอยหลัก (4 คะแนน)</option>
            <option value="ซอยแยก">ซอยแยก (3 คะแนน)</option>
            <option value="ทางเดิน">ทางเดิน (1 คะแนน)</option>
            <option value="ไม่มีทางเข้าออก">ไม่มีทางเข้าออก (0 คะแนน)</option>
          </select>
        </div>
        <div>
          <label for="in-f2">ข้อ 2 · การใช้ประโยชน์ส่วนใหญ่</label>
          <select id="in-f2">
            <option value="">— เลือกการใช้ประโยชน์ —</option>
            <option value="พาณิชยกรรม">พาณิชยกรรม (7 คะแนน)</option>
            <option value="อุตสาหกรรม">อุตสาหกรรม (6 คะแนน)</option>
            <option value="พาณิชยกรรมและที่อยู่อาศัย">พาณิชยกรรมและที่อยู่อาศัย (5 คะแนน)</option>
            <option value="ที่อยู่อาศัย">ที่อยู่อาศัย (4 คะแนน)</option>
            <option value="ที่อยู่อาศัยและเกษตรกรรม">ที่อยู่อาศัยและเกษตรกรรม (3 คะแนน)</option>
            <option value="ส่วนราชการ">ส่วนราชการ (2 คะแนน)</option>
            <option value="เกษตรกรรม">เกษตรกรรม (1 คะแนน)</option>
            <option value="พื้นที่ป่าสงวนหรือพื้นที่อุทยาน">พื้นที่ป่าสงวนหรือพื้นที่อุทยาน (0 คะแนน)</option>
          </select>
        </div>
      </div>

      <label for="in-f3">ข้อ 3 · พื้นผิวถนน</label>
      <select id="in-f3">
        <option value="">— เลือกพื้นผิว —</option>
        <option value="คอนกรีต/ลาดยาง">คอนกรีต/ลาดยาง (7 คะแนน)</option>
        <option value="หินคลุก/ลูกรัง">หินคลุก/ลูกรัง (4 คะแนน)</option>
        <option value="ดิน/น้ำ/ไม้">ดิน/น้ำ/ไม้ (2 คะแนน)</option>
        <option value="อื่นๆ">อื่นๆ (0 คะแนน)</option>
      </select>

      <div class="grid-2">
        <div>
          <label for="in-f4">ข้อ 4 · ความกว้างผิวจราจร (เมตร)</label>
          <input id="in-f4" type="number" inputmode="decimal" step="0.1" min="0" max="500" placeholder="เช่น 6" />
          <div class="score-hint" id="hint-f4"></div>
        </div>
        <div>
          <label for="in-f5">ข้อ 5 · ความกว้างเขตทาง (เมตร)</label>
          <input id="in-f5" type="number" inputmode="decimal" step="0.1" min="0.1" max="500" placeholder="เช่น 10" />
          <div class="score-hint" id="hint-f5"></div>
          <p class="muted">เขตทางต่างจากความกว้างผิวจราจร; หากไม่มีหลักฐานให้เว้นว่าง</p>
        </div>
      </div>
      <div id="sanity-warn" class="warn-box" hidden></div>

      <label for="in-f6">ข้อ 6 · ผังเมือง</label>
      <select id="in-f6">
        <option value="">— เลือกกลุ่มผังเมือง —</option>
        <option value="พาณิชยกรรม">พาณิชยกรรม (6 คะแนน)</option>
        <option value="ที่อยู่อาศัยหนาแน่นมาก">ที่อยู่อาศัยหนาแน่นมาก (5 คะแนน)</option>
        <option value="อุตสาหกรรม">อุตสาหกรรม (4 คะแนน)</option>
        <option value="ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย">ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย (3 คะแนน)</option>
        <option value="ชนบทและเกษตรกรรม">ชนบทและเกษตรกรรม (2 คะแนน)</option>
        <option value="อื่นๆ">อื่นๆ (1 คะแนน)</option>
      </select>
      <p class="muted">เลือกค่าข้อ 6 จากรายการได้เลย ไม่ต้องกรอกหลักฐานในมือถือ ระบบรับค่าที่เลือกพร้อมภาพเข้าฐานได้</p>

      <label for="in-f7">ข้อ 7 · สถานะ POI 2 กม.</label>
      <select id="in-f7">
        <option value="">— เลือกสถานะ —</option>
        <option value="รอข้อมูลระบบกลางกรมธนารักษ์">รอข้อมูลระบบกลางกรมธนารักษ์</option>
        <option value="ตรวจเทียบ OSM เบื้องต้นแล้ว">ตรวจเทียบ OSM เบื้องต้นแล้ว</option>
        <option value="ยืนยันยอด POI ทางการแล้ว">ยืนยันยอด POI ทางการแล้ว</option>
      </select>
      <p class="muted">ยอด POI ทางการต้องมาจากระบบกลางกรมธนารักษ์ หากยังไม่มีข้อมูลให้เว้นว่าง</p>
      </div>

      <div class="row" style="justify-content:space-between;align-items:center;margin-top:10px;margin-bottom:4px;">
        <label for="in-note" style="margin:0;">รายละเอียดเพิ่มเติม / หมายเหตุหน้างาน (พิมพ์หรือกดพูดใส่ได้)</label>
        <button type="button" class="btn btn-sec btn-sm" id="btn-note-voice" style="flex:0 0 auto;padding:6px 10px;">🎤 พูดใส่ข้อความ</button>
      </div>
      <textarea id="in-note" rows="3" style="width:100%;font:inherit;font-size:16px;padding:10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;resize:vertical;" placeholder="เช่น เทคอนกรีตใหม่ตลอดซอย / ร้านค้า 2 ฝั่ง / ถามชาวบ้านเพิ่มเติม..."></textarea>
      <div class="muted" id="note-voice-status" hidden style="margin-top:3px;"></div>

      <div class="photo-box">
        <div class="row" style="margin-bottom:4px;">
          <strong style="font-size:13.5px;color:#0f4c3a;">📷 ภาพถ่ายประกอบหน่วยที่ดิน (ถ่ายได้หลายภาพ · ตั้งชื่อตามหน่วยอัตโนมัติ)</strong>
        </div>
        <div class="row">
          <label class="btn btn-sm" for="in-photo-cam" style="margin:0;color:#fff;cursor:pointer;">📷 ถ่ายภาพจากกล้อง</label>
          <label class="btn btn-sec btn-sm" for="in-photo-gal" style="margin:0;color:#0f4c3a;cursor:pointer;">🖼️ เลือกจากคลังภาพ</label>
          <button type="button" class="btn btn-sec btn-sm" id="btn-open-aerial-2" style="margin:0;">🛰️ แคปทางอากาศ</button>
        </div>
        <label style="margin:6px 0 0;display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:#334155;">
          <input type="checkbox" id="photo-save-dl" style="width:18px;height:18px;margin:0;" /> 💾 เซฟสำเนาภาพลง Downloads เพิ่มด้วย (ZIP สำรองรวมภาพเสมอ)
        </label>
        <input type="file" id="in-photo-cam" accept="image/jpeg,image/png,image/webp" capture="environment" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;" />
        <input type="file" id="in-photo-gal" accept="image/jpeg,image/png,image/webp" multiple style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;" />
        <div id="photo-status" class="muted" style="margin-top:6px;">เก็บไฟล์ภาพที่มือถือส่งให้โดยไม่ย่อหรือบีบอัด · JPEG/PNG/WebP ไม่เกิน 25 MB ต่อภาพ · ไฟล์ส่งออกจะใหญ่ขึ้นตามจำนวนภาพ</div>
        <div id="photo-grid" class="photo-grid"></div>
      </div>

      <div id="f-gps-info" class="muted" style="margin-top:8px;"></div>
      <div id="f-save-msg" class="ok-box" hidden></div>

      <div class="sticky-save">
        <div class="sticky-save-row">
          <button type="button" class="btn btn-sec" id="btn-save-unit">บันทึกร่าง</button>
          <button type="button" class="btn btn-sec" id="btn-save-back">ร่าง &amp; กลับ</button>
          <button type="button" class="btn" id="btn-ready-unit">เสร็จหน้างาน</button>
        </div>
        <div class="sticky-nav-row">
          <button type="button" class="btn btn-sec" id="btn-back">← กลับ</button>
          <button type="button" class="btn btn-sec" id="btn-open-aerial">🛰️ ทางอากาศ</button>
          <button type="button" class="btn" id="btn-form-gps">📍 GPS</button>
          <a class="btn btn-sec" id="btn-open-gmaps" target="_blank" rel="noopener">🗺️ นำทาง</a>
          <a class="btn btn-sec" id="btn-open-sv" target="_blank" rel="noopener">🚶 SV</a>
        </div>
      </div>
    </div>
  </section>
  <section id="view-discovery" hidden>
    <div class="card" style="border:1.5px solid #f472b6;">
      <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong id="disc-form-title" style="font-size:15px;color:#9d174d;">➕ รายการพบใหม่หน้างาน</strong>
        <button type="button" class="btn btn-sec btn-sm" id="btn-disc-back" style="flex:0 0 auto;">← กลับแผนที่</button>
      </div>
      <div class="row" style="gap:6px;margin-bottom:8px;">
        <button type="button" class="btn btn-sm" id="btn-disc-kind-sale" style="margin:0;">🏷️ แปลงประกาศขายใหม่ (ปักหมุด)</button>
        <button type="button" class="btn btn-sec btn-sm" id="btn-disc-kind-road" style="margin:0;">🛣️ ถนนตัดใหม่ (ขีดเส้น)</button>
      </div>
      <div id="disc-pos-card" style="padding:8px 10px;border-radius:10px;background:#fdf2f8;border:1px solid #fbcfe8;margin-bottom:8px;">
        <div id="disc-pos-summary" style="font-size:12.5px;font-weight:700;color:#831843;">ยังไม่ได้ระบุตำแหน่ง</div>
        <div class="row" style="gap:6px;margin-top:6px;">
          <button type="button" class="btn btn-sm" id="btn-disc-open-map" style="margin:0;background:#be185d;">🗺️ ปักหมุด / ขีดเส้นบนภาพทางอากาศ</button>
          <button type="button" class="btn btn-sec btn-sm" id="btn-disc-gps-here" style="margin:0;flex:0 0 auto;">📍 ปัก GPS ฉัน</button>
        </div>
      </div>
      <label for="disc-title">ชื่อจุดสังเกต / ชื่อถนนใหม่</label>
      <input id="disc-title" placeholder="เช่น ป้ายขายติดวัด / ซอยตัดใหม่เชื่อมทางหลวง" />

      <div id="disc-sale-fields">
        <div class="row" style="gap:8px;">
          <div style="flex:1;">
            <label for="disc-price">ราคาประกาศขาย (บาท)</label>
            <input id="disc-price" type="number" inputmode="decimal" min="0" placeholder="เช่น 2500000" />
          </div>
          <div style="flex:1;">
            <label for="disc-price-unit">หน่วยราคา</label>
            <select id="disc-price-unit">
              <option value="total">ราคารวมทั้งแปลง</option>
              <option value="per_rai">บาท / ไร่</option>
              <option value="per_wah">บาท / ตร.วา</option>
            </select>
          </div>
        </div>
        <div class="row" style="gap:8px;">
          <div style="flex:1;">
            <label for="disc-area">เนื้อที่ตามป้าย</label>
            <input id="disc-area" placeholder="เช่น 2 ไร่ 1 งาน" />
          </div>
          <div style="flex:1;">
            <label for="disc-phone">เบอร์โทรผู้ขาย (ไม่ใส่ในชื่อไฟล์)</label>
            <input id="disc-phone" type="tel" inputmode="tel" placeholder="เช่น 08x-xxx-xxxx" />
          </div>
        </div>
        <div class="row" style="gap:8px;">
          <div style="flex:1;">
            <label for="disc-land-cond">สภาพที่ดิน</label>
            <select id="disc-land-cond">
              <option value="">— เลือก —</option>
              <option value="ถมแล้ว">ถมแล้ว</option>
              <option value="ยังไม่ถม">ยังไม่ถม</option>
              <option value="ที่นา/เกษตร">ที่นา/เกษตร</option>
              <option value="บ่อ/ที่ลุ่ม">บ่อ/ที่ลุ่ม</option>
            </select>
          </div>
          <div style="flex:1;">
            <label for="disc-constr-status">สิ่งปลูกสร้าง</label>
            <select id="disc-constr-status">
              <option value="">— เลือก —</option>
              <option value="ที่ดินเปล่า">ที่ดินเปล่า</option>
              <option value="มีสิ่งปลูกสร้าง">มีสิ่งปลูกสร้าง</option>
              <option value="กำลังก่อสร้าง">กำลังก่อสร้าง</option>
            </select>
          </div>
        </div>
      </div>

      <div id="disc-road-fields" hidden>
        <label for="disc-surface">ชนิดผิวทาง</label>
        <select id="disc-surface">
          <option value="">— เลือกชนิดผิวทาง —</option>
          <option value="คอนกรีต">คอนกรีต</option>
          <option value="ลาดยาง">ลาดยาง</option>
          <option value="หินคลุก/ลูกรัง">หินคลุก/ลูกรัง</option>
          <option value="ดิน">ดิน</option>
        </select>
        <div class="row" style="gap:8px;">
          <div style="flex:1;">
            <label for="disc-cw">ผิวจราจรโดยประมาณ (ม.)</label>
            <input id="disc-cw" type="number" inputmode="decimal" step="0.1" min="0" max="500" placeholder="เช่น 6" />
          </div>
          <div style="flex:1;">
            <label for="disc-row">เขตทางโดยประมาณ (ม.)</label>
            <input id="disc-row" type="number" inputmode="decimal" step="0.1" min="0" max="500" placeholder="ไม่ทราบเว้นว่าง" />
          </div>
        </div>
      </div>

      <div class="row" style="justify-content:space-between;align-items:center;margin-top:10px;margin-bottom:4px;">
        <label for="disc-note" style="margin:0;">รายละเอียดเพิ่มเติม (พิมพ์หรือกดพูดใส่ได้)</label>
        <button type="button" class="btn btn-sec btn-sm" id="btn-disc-voice" style="flex:0 0 auto;padding:6px 10px;">🎤 พูดใส่ข้อความ</button>
      </div>
      <textarea id="disc-note" rows="3" style="width:100%;font:inherit;font-size:16px;padding:10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;resize:vertical;" placeholder="เช่น ป้ายขายติดถนนใหญ่ หน้ากว้าง 20 ม. / ถนนคอนกรีตตัดใหม่เชื่อมซอย..."></textarea>
      <div class="muted" id="disc-voice-status" hidden style="margin-top:3px;"></div>

      <div class="photo-box" id="disc-photo-box" style="margin-top:10px;">
        <div class="row" style="margin-bottom:4px;">
          <strong style="font-size:13.5px;color:#9d174d;">📷 ภาพถ่ายประกอบ (ถ่ายเอง / คลังภาพ / แคปทางอากาศ)</strong>
        </div>
        <div class="row">
          <label class="btn btn-sm" for="in-photo-cam" style="margin:0;color:#fff;cursor:pointer;">📷 ถ่ายภาพจากกล้อง</label>
          <label class="btn btn-sec btn-sm" for="in-photo-gal" style="margin:0;color:#0f4c3a;cursor:pointer;">🖼️ เลือกจากคลังภาพ</label>
          <button type="button" class="btn btn-sec btn-sm" id="btn-disc-aerial" style="margin:0;">🛰️ แคปทางอากาศ</button>
        </div>
        <div id="disc-photo-count" class="muted" style="margin-top:6px;">ยังไม่มีภาพ</div>
        <div id="disc-photo-grid" class="photo-grid"></div>
      </div>

      <div id="disc-save-msg" class="ok-box" hidden style="margin-top:8px;"></div>
      <div class="row" style="gap:6px;margin-top:10px;">
        <button type="button" class="btn btn-sec" id="btn-disc-save-draft">บันทึกร่าง</button>
        <button type="button" class="btn" id="btn-disc-save-ready" style="background:#be185d;">เสร็จหน้างาน</button>
        <button type="button" class="btn btn-sec btn-sm" id="btn-disc-delete" style="flex:0 0 auto;color:#dc2626;">🗑️ ลบ</button>
      </div>
    </div>
  </section>

  <section id="photo-export-parts" class="card" hidden></section>
</div>

<div id="aerial-modal" class="aerial-modal" hidden>
  <canvas id="aerial-canvas"></canvas>
  <div class="aerial-top-left">
    <div id="aerial-toast" class="aerial-toast" hidden></div>
    <div class="aerial-layers" id="aerial-layers">
      <label><input type="checkbox" id="aerial-layer-roads" checked> <span style="display:inline-block;width:12px;border-top:3px solid #facc15" aria-hidden="true"></span> หน่วยที่ดิน</label>
      <label><input type="checkbox" id="aerial-layer-sales" checked> <span style="display:inline-block;width:12px;border-top:3px solid #67e8f9" aria-hidden="true"></span> แปลงซื้อขาย</label>
      <label id="aerial-layer-grid-wrap" hidden><input type="checkbox" id="aerial-layer-grid" checked> <span style="display:inline-block;width:12px;border-top:1.5px solid #cbd5e1" aria-hidden="true"></span> ระวาง</label>
      <label id="aerial-layer-ex-a-wrap" hidden><input type="checkbox" id="aerial-layer-ex-a"> <span style="display:inline-block;width:12px;border-top:2px dashed #fb923c" aria-hidden="true"></span> ซอยทาง</label>
      <label id="aerial-layer-ex-w-wrap" hidden><input type="checkbox" id="aerial-layer-ex-w"> <span style="display:inline-block;width:12px;border-top:2px dashed #38bdf8" aria-hidden="true"></span> แหล่งน้ำ</label>
      <label id="aerial-layer-ex-o-wrap" hidden><input type="checkbox" id="aerial-layer-ex-o"> <span style="display:inline-block;width:12px;border-top:2px dashed #c084fc" aria-hidden="true"></span> ยกเว้นอื่น</label>
      <label><input type="checkbox" id="aerial-layer-gps" checked> <span style="display:inline-block;width:9px;height:9px;border-radius:99px;background:#2563eb;border:1.5px solid #fff" aria-hidden="true"></span> GPS ฉัน</label>
      <label id="aerial-save-dl-wrap"><input type="checkbox" id="aerial-save-dl"> 💾 เซฟลงเครื่องด้วย</label>
    </div>
    <div class="aerial-layers" id="aerial-road-tools" hidden>
      <button type="button" class="btn btn-sm" id="btn-draw-tap" style="min-height:44px;padding:3px 8px;font-size:11.5px;margin:0;background:#be185d;">📍 แตะจุด</button>
      <button type="button" class="btn btn-sec btn-sm" id="btn-draw-free" style="min-height:44px;padding:3px 8px;font-size:11.5px;margin:0;">✏️ ขีดเส้น</button>
      <button type="button" class="btn btn-sec btn-sm" id="btn-draw-gps" style="min-height:44px;padding:3px 8px;font-size:11.5px;margin:0;">🚗 เก็บ GPS</button>
      <button type="button" class="btn btn-sec btn-sm" id="btn-aerial-undo" style="min-height:44px;padding:3px 8px;font-size:11.5px;margin:0;">↩️ ย้อน</button>
      <button type="button" class="btn btn-sec btn-sm" id="btn-aerial-clear" style="min-height:44px;padding:3px 8px;font-size:11.5px;margin:0;">🗑️ ล้าง</button>
    </div>
  </div>
  <div class="aerial-ctrl-top">
    <button type="button" class="map-ctrl-btn" id="btn-aerial-close" aria-label="ปิดภาพถ่ายทางอากาศ">✕ ปิด</button>
    <button type="button" class="map-ctrl-btn" id="btn-aerial-zin" aria-label="ซูมเข้า">+</button>
    <button type="button" class="map-ctrl-btn" id="btn-aerial-zout" aria-label="ซูมออก">−</button>
    <button type="button" class="map-ctrl-btn" id="btn-aerial-center" aria-label="จัดกึ่งกลาง">⌖</button>
    <button type="button" class="map-ctrl-btn" id="btn-aerial-me" aria-label="ซูมมาตำแหน่งฉัน (GPS)">🎯</button>
  </div>
  <div class="aerial-ctrl-bottom">
    <button type="button" class="btn" id="btn-aerial-capture">📸 แคปภาพถ่ายทางอากาศ (มีแผนที่)</button>
    <button type="button" class="btn btn-sec" id="btn-aerial-gpspin" hidden>📍 ปักที่ GPS ฉัน</button>
    <button type="button" class="btn" id="btn-aerial-disc-done" hidden style="background:#be185d;">✓ ใช้ตำแหน่ง/แนวนี้</button>
  </div>
</div>

<div id="photo-lightbox" class="photo-lightbox" hidden>
  <div class="lb-head">
    <div id="lb-title" class="lb-title"></div>
    <button type="button" class="lb-close" id="lb-close">✕ ปิด</button>
  </div>
  <div class="lb-stage" id="lb-stage">
    <button type="button" class="lb-nav lb-prev" id="lb-prev" aria-label="ภาพก่อนหน้า">◀</button>
    <img id="lb-img" alt="" />
    <button type="button" class="lb-nav lb-next" id="lb-next" aria-label="ภาพถัดไป">▶</button>
  </div>
  <div id="lb-foot" class="lb-foot"></div>
</div>

<script>
(function () {
  var localStorage = (${createSurveyStorage.toString()})(window.localStorage);
  var EMBEDDED_PACK = ${safePackJson};
  var PACK_KEY = 'road_mobile_pack_v1';
  var PACK_STATE_KEY = 'road_mobile_pack_state_v1';
  var SURVEY_PREFIX = 'road_mobile_surveys_v1_';
  var DISCOVERY_PREFIX = 'road_mobile_discoveries_v1_';
  var REVIEWER_KEY = 'road_mobile_reviewer_v1';
  var DEVICE_ID_KEY = 'road_mobile_device_id_v1';
  function getDeviceId() {
    try {
      var id = localStorage.getItem(DEVICE_ID_KEY) || '';
      if (/^[a-zA-Z0-9._-]{3,80}$/.test(id)) return id;
      var rand = (window.crypto && typeof window.crypto.randomUUID === 'function')
        ? window.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
        : (Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
      id = 'dev-' + rand;
      localStorage.setItem(DEVICE_ID_KEY, id);
      return id;
    } catch (e) {
      return 'dev-local';
    }
  }
  var showDiscoveryLayer = true;

  var pack = null;
  var companionPack = null;
  var COMPANION_KEY = 'road_mobile_companion_v1';
  var showRoadLayer = true, showSalesLayer = true, showGridLayer = true, showGpsLayer = true;
  var redrawAerialIfOpen = function () {};
  var openAerialModalRef = null;
  var openAerialEditRef = null;
  var closeAerialModalRef = null;
  var aerialEditSession = null;
  var refreshDiscoveryPhotoGrid = function () {};
  var drawDiscoveriesOnCtx = function () {};
  var getDiscoveriesSnapshot = function () { return {}; };
  var findDiscoveryById = function () { return null; };
  var reloadDiscoveries = function () {};
  var mergeRestoredDiscoveries = function () { return 0; };
  var flushDiscoveryAutoSave = function () { return true; };
  var onGpsFixForDiscovery = function () {};
  var ensureCurrentDiscoverySaved = function () {};
  var showExcludedCats = { a: false, w: false, o: false };
  var overlayGrid4000 = [];
  var overlayExcludedUnits = [];
  var gridMercatorCache = new WeakMap();
  var ringBoxCache = new WeakMap();
  function excludedCatOf(u) {
    if (u && (u.cat === 'a' || u.cat === 'w' || u.cat === 'o')) return u.cat;
    var s = String((u && u.name) || '');
    if (/ห้วย|ลำ|คลอง|แม่น้ำ|อ่าง|หนอง|บึง|สระ|ฝาย|เหมือง|น้ำ/.test(s)) return 'w';
    if (/ซอย|ทาง|ถนน|ตรอก/.test(s)) return 'a';
    return s ? 'o' : 'a';
  }
  function excludedCatCounts() {
    var list = activeExcludedUnits();
    var c = { a: 0, w: 0, o: 0 };
    for (var i = 0; i < list.length; i++) c[excludedCatOf(list[i])]++;
    return c;
  }
  function syncExcludedCheckboxes() {
    var c = excludedCatCounts();
    var hasGrid = activeGrid4000().length > 0;
    if ($('layer-grid-wrap')) $('layer-grid-wrap').hidden = !hasGrid;
    if ($('mini-layer-grid-wrap')) $('mini-layer-grid-wrap').hidden = !hasGrid;
    if ($('layer-ex-a-wrap')) $('layer-ex-a-wrap').hidden = c.a === 0;
    if ($('layer-ex-w-wrap')) $('layer-ex-w-wrap').hidden = c.w === 0;
    if ($('layer-ex-o-wrap')) $('layer-ex-o-wrap').hidden = c.o === 0;
    if ($('mini-layer-ex-a-wrap')) $('mini-layer-ex-a-wrap').hidden = c.a === 0;
    if ($('mini-layer-ex-w-wrap')) $('mini-layer-ex-w-wrap').hidden = c.w === 0;
    if ($('mini-layer-ex-o-wrap')) $('mini-layer-ex-o-wrap').hidden = c.o === 0;
  }
  function projectedUnitRingsWithBoxes(u) {
    if (!u) return [];
    var cached = ringBoxCache.get(u);
    if (cached) return cached;
    var rawRings = unitRings(u);
    var out = [];
    for (var ri = 0; ri < rawRings.length; ri++) {
      var r = rawRings[ri];
      var n = r.length;
      if (n < 2) continue;
      var pts = new Float64Array(n * 2);
      var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
      for (var k = 0; k < n; k++) {
        var rx = lngToWorldX(r[k][0], 0);
        var ry = latToWorldY(r[k][1], 0);
        pts[k * 2] = rx;
        pts[k * 2 + 1] = ry;
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
        if (ry < minY) minY = ry;
        if (ry > maxY) maxY = ry;
      }
      out.push({ pts: pts, len: n * 2, minX: minX, minY: minY, maxX: maxX, maxY: maxY });
    }
    ringBoxCache.set(u, out);
    return out;
  }
  function saveOverlaysToIdb(grid, excluded) {
    openPhotoDb().then(function (db) {
      if (!db || !db.objectStoreNames || !db.objectStoreNames.contains('exports')) return;
      try {
        var tx = db.transaction('exports', 'readwrite');
        var st = tx.objectStore('exports');
        if (Array.isArray(grid) && grid.length) st.put({ id: 'overlay:grid4000', data: grid });
        if (Array.isArray(excluded) && excluded.length) st.put({ id: 'overlay:excludedUnits', data: excluded });
      } catch (e) {}
    });
  }
  function savePacksToIdb(primary, companion) {
    openPhotoDb().then(function (db) {
      if (!db || !db.objectStoreNames || !db.objectStoreNames.contains('exports')) return;
      try {
        var tx = db.transaction('exports', 'readwrite');
        var st = tx.objectStore('exports');
        if (primary) st.put({ id: 'pack:primary', data: primary });
        if (companion) st.put({ id: 'pack:companion', data: companion });
        else st.delete('pack:companion');
      } catch (e) {}
    });
  }
  function loadPacksFromIdb(cb) {
    openPhotoDb().then(function (db) {
      if (!db || !db.objectStoreNames || !db.objectStoreNames.contains('exports')) { cb(null, null, null, null); return; }
      try {
        var tx = db.transaction('exports', 'readonly');
        var st = tx.objectStore('exports');
        var rp = st.get('pack:primary');
        var rc = st.get('pack:companion');
        var rg = st.get('overlay:grid4000');
        var re = st.get('overlay:excludedUnits');
        tx.oncomplete = function () {
          cb(
            rp && rp.result ? rp.result.data : null,
            rc && rc.result ? rc.result.data : null,
            rg && rg.result && Array.isArray(rg.result.data) ? rg.result.data : null,
            re && re.result && Array.isArray(re.result.data) ? re.result.data : null
          );
        };
        tx.onerror = tx.onabort = function () { cb(null, null, null, null); };
      } catch (e) { cb(null, null, null, null); }
    });
  }
  function loadOverlaysFromIdb() {
    openPhotoDb().then(function (db) {
      if (!db || !db.objectStoreNames || !db.objectStoreNames.contains('exports')) return;
      try {
        var tx = db.transaction('exports', 'readonly');
        var st = tx.objectStore('exports');
        var r1 = st.get('overlay:grid4000');
        var r2 = st.get('overlay:excludedUnits');
        tx.oncomplete = function () {
          var changed = false;
          if (!overlayGrid4000.length && r1 && r1.result && Array.isArray(r1.result.data)) { overlayGrid4000 = r1.result.data; changed = true; }
          if (!overlayExcludedUnits.length && r2 && r2.result && Array.isArray(r2.result.data)) { overlayExcludedUnits = r2.result.data; changed = true; }
          if (changed) {
            vectorCacheRev++;
            if ($('layer-grid-wrap')) $('layer-grid-wrap').hidden = activeGrid4000().length === 0;
            syncExcludedCheckboxes();
            drawOverviewMap();
          }
        };
      } catch (e) {}
    });
  }
  function activeExcludedUnits() {
    if (overlayExcludedUnits.length) return overlayExcludedUnits;
    if (pack && Array.isArray(pack.excludedUnits) && pack.excludedUnits.length) return pack.excludedUnits;
    if (companionPack && Array.isArray(companionPack.excludedUnits) && companionPack.excludedUnits.length) return companionPack.excludedUnits;
    return [];
  }
  var EXCLUDED_STYLES = {
    a: { fill: 'rgba(251, 146, 60, 0.14)', stroke: '#fb923c', wide: 'rgba(251, 146, 60, 0.78)' },
    w: { fill: 'rgba(56, 189, 248, 0.16)', stroke: '#38bdf8', wide: 'rgba(56, 189, 248, 0.78)' },
    o: { fill: 'rgba(192, 132, 252, 0.14)', stroke: '#c084fc', wide: 'rgba(192, 132, 252, 0.78)' }
  };
  function drawMobileExcludedUnits(ctx, zoom, scale, topLeftX, topLeftY, w, h, viewWest, viewEast, viewNorth, viewSouth, enabledCats, fastMode) {
    if (!enabledCats || (!enabledCats.a && !enabledCats.w && !enabledCats.o)) return;
    var list = activeExcludedUnits();
    if (!list.length) return;
    var minStep = (zoom >= 17 ? 0.9 : (zoom >= 15 ? 1.8 : 3.0)) * (fastMode ? 1.5 : 1);
    var vMinX = (topLeftX - 16) / scale, vMaxX = (topLeftX + w + 16) / scale;
    var vMinY = (topLeftY - 16) / scale, vMaxY = (topLeftY + h + 16) / scale;
    var cats = ['w', 'o', 'a'];
    for (var ci = 0; ci < cats.length; ci++) {
      var cat = cats[ci];
      if (!enabledCats[cat]) continue;
      ctx.beginPath();
      var hasAny = false;
      for (var i = 0; i < list.length; i++) {
        var u = list[i];
        if (excludedCatOf(u) !== cat) continue;
        var b = u.bbox;
        if (!b || b[3] < viewWest || b[1] > viewEast || b[2] < viewSouth || b[0] > viewNorth) continue;
        var rBoxes = projectedUnitRingsWithBoxes(u);
        for (var ri = 0; ri < rBoxes.length; ri++) {
          var rb = rBoxes[ri];
          if (rb.maxX < vMinX || rb.minX > vMaxX || rb.maxY < vMinY || rb.minY > vMaxY) continue;
          var pts = rb.pts, len = rb.len;
          hasAny = true;
          var lx = pts[0] * scale - topLeftX;
          var ly = pts[1] * scale - topLeftY;
          ctx.moveTo(lx, ly);
          for (var k = 2; k < len; k += 2) {
            var px = pts[k] * scale - topLeftX;
            var py = pts[k + 1] * scale - topLeftY;
            if (Math.abs(px - lx) < minStep && Math.abs(py - ly) < minStep) continue;
            ctx.lineTo(px, py);
            lx = px; ly = py;
          }
          ctx.closePath();
        }
      }
      if (!hasAny) continue;
      var st = EXCLUDED_STYLES[cat];
      ctx.save();
      ctx.fillStyle = st.fill;
      ctx.fill('evenodd');
      if (zoom >= 14 && !fastMode) {
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.62)';
        ctx.stroke();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = st.stroke;
        ctx.stroke();
      } else {
        ctx.lineWidth = zoom >= 14 ? 1.8 : 1.3;
        ctx.strokeStyle = zoom >= 14 ? st.stroke : st.wide;
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  function activeGrid4000() {
    if (overlayGrid4000.length) return overlayGrid4000;
    if (pack && Array.isArray(pack.grid4000) && pack.grid4000.length) return pack.grid4000;
    if (companionPack && Array.isArray(companionPack.grid4000) && companionPack.grid4000.length) return companionPack.grid4000;
    return [];
  }
  function projectedGridCell(cell) {
    var cached = gridMercatorCache.get(cell);
    if (cached) return cached;
    var pts = (cell.r || []).map(function (pt) { return [lngToWorldX(pt[0], 0), latToWorldY(pt[1], 0)]; });
    var c = cell.c && cell.c.length === 2 ? [lngToWorldX(cell.c[0], 0), latToWorldY(cell.c[1], 0)] : null;
    cached = { pts: pts, c: c };
    gridMercatorCache.set(cell, cached);
    return cached;
  }
  function drawMobileGrid4000(ctx, scale, topLeftX, topLeftY, viewWest, viewEast, viewNorth, viewSouth, isDarkBg) {
    var cells = activeGrid4000();
    if (!cells.length) return;
    var labels = [];
    ctx.beginPath();
    var hasAny = false;
    for (var gi = 0; gi < cells.length; gi++) {
      var cell = cells[gi];
      var b = cell.b;
      if (!b || b[3] < viewWest || b[1] > viewEast || b[2] < viewSouth || b[0] > viewNorth) continue;
      var projCell = projectedGridCell(cell);
      var pts = projCell.pts;
      if (pts.length < 3) continue;
      hasAny = true;
      ctx.moveTo(pts[0][0] * scale - topLeftX, pts[0][1] * scale - topLeftY);
      for (var k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0] * scale - topLeftX, pts[k][1] * scale - topLeftY);
      ctx.closePath();
      if (cell.u3 && projCell.c) {
        var xMin = lngToWorldX(b[1], 0) * scale;
        var xMax = lngToWorldX(b[3], 0) * scale;
        if (Math.abs(xMax - xMin) >= 24) {
          labels.push({ t: cell.u3, x: projCell.c[0] * scale - topLeftX, y: projCell.c[1] * scale - topLeftY });
        }
      }
    }
    if (!hasAny) return;
    ctx.lineWidth = 1;
    ctx.strokeStyle = isDarkBg ? 'rgba(255, 255, 255, 0.38)' : 'rgba(71, 85, 105, 0.40)';
    ctx.stroke();
    if (labels.length) {
      ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (var li = 0; li < labels.length; li++) {
        var lb = labels[li];
        if (isDarkBg) {
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
          ctx.strokeText(lb.t, lb.x, lb.y);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
          ctx.fillText(lb.t, lb.x, lb.y);
        } else {
          ctx.fillStyle = 'rgba(51, 65, 85, 0.76)';
          ctx.fillText(lb.t, lb.x, lb.y);
        }
      }
    }
  }
  var ovHitChoices = [];
  function scopeOf(p) {
    if (!p) return null;
    var branch = String(p.branch == null ? '' : p.branch).trim();
    var province = String(p.province == null ? '' : p.province).trim();
    if (!/^[0-9]{8}$/.test(branch)) return null;
    if (!province) province = branch.slice(0,2);
    if (province !== branch.slice(0,2)) return null;
    if (p.units.some(function(u) { return (u.br && String(u.br).trim() !== branch) || (u.prov && String(u.prov).trim() !== province); })) return null;
    return {branch:branch,province:province};
  }
  function sameScope(a, b) { var x=scopeOf(a),y=scopeOf(b); return Boolean(x && y && x.province === y.province && x.branch === y.branch); }
  function salesPack(p) { return !!(p && p.packType === 'sales_parcels'); }
  var mapUnitCache=null, companionUnitSet=new Set(), companionSurveyCache={};
  function mapUnits() {
    if(mapUnitCache && mapUnitCache.p===pack && mapUnitCache.c===companionPack && mapUnitCache.r===showRoadLayer && mapUnitCache.s===showSalesLayer)return mapUnitCache.units;
    var units=[pack,companionPack].filter(function(p){return p && (salesPack(p)?showSalesLayer:showRoadLayer);}).reduce(function(all,p){return all.concat(p.units);},[]);
    mapUnitCache={p:pack,c:companionPack,r:showRoadLayer,s:showSalesLayer,units:units,set:new Set(units)};
    return units;
  }
  function activateMapUnit(u) {
    if (companionUnitSet.has(u)) {
      var view = Object.assign({}, ovView), next = companionPack;
      setPack(next, true); ovView = view;
      localStorage.setItem(PACK_STATE_KEY, JSON.stringify({ mode: 'manual', packId: next.packId || '' }));
      refreshPhotoCounts(function() { renderList(); });
    }
    openUnit(u.id);
  }
  var surveys = {};
  var currentUnit = null;
  var bootViewRestored = false;
  var currentTab = 'none';
  var showLimit = 40;
  var gpsPos = null;
  var gpsWatchId = null;
  var gpsFollow = false;
  function setGpsFollow(enabled) { gpsFollow=Boolean(enabled);$('btn-map-me').textContent=gpsFollow?'📍 กำลังตาม GPS':'🎯 ตามตำแหน่งฉัน';$('btn-map-me').setAttribute('aria-pressed',String(gpsFollow)); }
  var mapBgMode = navigator.onLine === false ? 'plain' : 'sat'; // 'sat' | 'road' | 'plain'
  var tileCache = {};
  var tileKeys = [];
  var ovView = { lat: 15.24, lng: 104.85, zoom: 14 };
  var ovPickedUnit = null;
  var ovDrag = null;
  var ovPinch = null;
  var miniView = null;
  var miniDrag = null;
  var miniPinch = null;
  var customPin = null;
  var pinDropMode = false;
  var fieldBundleTools = (${createFieldBundleTools.toString()})();
  var lbPhotos = [], lbIndex = 0, lbObjectUrl = '';
  function closePhotoLightbox() {
    var box = $('photo-lightbox');
    if (box) box.hidden = true;
    if (lbObjectUrl) { URL.revokeObjectURL(lbObjectUrl); lbObjectUrl = ''; }
    if ($('lb-img')) $('lb-img').src = '';
  }
  function showLightboxIndex(idx) {
    if (!lbPhotos.length) return;
    lbIndex = ((idx % lbPhotos.length) + lbPhotos.length) % lbPhotos.length;
    var p = lbPhotos[lbIndex];
    if ($('lb-title')) $('lb-title').textContent = (lbIndex + 1) + ' / ' + lbPhotos.length + ' · ' + (p.filename || '');
    if ($('lb-foot')) $('lb-foot').textContent = p.takenAt ? ('บันทึกเมื่อ ' + new Date(p.takenAt).toLocaleString('th-TH')) : '';
    if ($('lb-prev')) $('lb-prev').hidden = lbPhotos.length < 2;
    if ($('lb-next')) $('lb-next').hidden = lbPhotos.length < 2;
    mobilePhotos.original(p.id).then(function (blob) {
      if (lbObjectUrl) URL.revokeObjectURL(lbObjectUrl);
      lbObjectUrl = URL.createObjectURL(blob);
      if ($('lb-img')) { $('lb-img').src = lbObjectUrl; $('lb-img').alt = p.filename || ''; }
    }).catch(function (e) { alert('เปิดภาพไม่ได้: ' + e.message); });
  }
  function openPhotoLightbox(list, startIndex) {
    if (!$('photo-lightbox') || !Array.isArray(list) || !list.length) return;
    lbPhotos = list.slice();
    $('photo-lightbox').hidden = false;
    showLightboxIndex(startIndex || 0);
  }
  if ($('lb-close')) $('lb-close').onclick = closePhotoLightbox;
  if ($('lb-prev')) $('lb-prev').onclick = function () { showLightboxIndex(lbIndex - 1); };
  if ($('lb-next')) $('lb-next').onclick = function () { showLightboxIndex(lbIndex + 1); };
  if ($('lb-stage')) {
    var lbTouchX = null;
    $('lb-stage').addEventListener('touchstart', function (ev) { if (ev.touches && ev.touches.length === 1) lbTouchX = ev.touches[0].clientX; }, { passive: true });
    $('lb-stage').addEventListener('touchend', function (ev) {
      if (lbTouchX == null || lbPhotos.length < 2) { lbTouchX = null; return; }
      var endX = ev.changedTouches && ev.changedTouches[0] ? ev.changedTouches[0].clientX : lbTouchX;
      var dx = endX - lbTouchX;
      lbTouchX = null;
      if (Math.abs(dx) > 40) showLightboxIndex(dx > 0 ? lbIndex - 1 : lbIndex + 1);
    }, { passive: true });
  }
  window.addEventListener('keydown', function (ev) {
    if (!$('photo-lightbox') || $('photo-lightbox').hidden) return;
    if (ev.key === 'Escape') closePhotoLightbox();
    else if (ev.key === 'ArrowLeft') showLightboxIndex(lbIndex - 1);
    else if (ev.key === 'ArrowRight') showLightboxIndex(lbIndex + 1);
  });
  var localBackupBusy = false;
  var f6EvidenceDetails = (${f6EvidenceInfo.toString()});
  var f7EvidenceDetails = (${f7EvidenceInfo.toString()});
  var mobilePhotos = (${mobilePhotoRuntime.toString()})();
  var mobileBackup = (${mobileBackupRuntime.toString()})((${createLocalBackupTools.toString()})(fieldBundleTools));
  var photoDbPromise = null;
  var photoCountsByUnit = {};
  var autoSaveTimer = null;
  var draftNeedsSave = false;

  function openPhotoDb() {
    if (photoDbPromise) return photoDbPromise;
    photoDbPromise = new Promise(function (resolve) {
      if (!window.indexedDB) { resolve(null); return; }
      try {
        var req = indexedDB.open('road_mobile_photos_v1', 2);
        req.onupgradeneeded = function (ev) {
          var db = ev.target.result;
          if (!db.objectStoreNames.contains('originals')) db.createObjectStore('originals', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('exports')) db.createObjectStore('exports', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('photos')) {
            var store = db.createObjectStore('photos', { keyPath: 'id' });
            store.createIndex('by_unit', 'unitId', { unique: false });
          }
        };
        req.onsuccess = function (ev) { var db = ev.target.result; db.onversionchange = function () { db.close(); photoDbPromise = null; }; resolve(db); };
        req.onblocked = function () { alert('กรุณาปิดชุดสำรวจแท็บอื่นแล้วเปิดใหม่เพื่ออัปเกรดที่เก็บภาพ'); resolve(null); };
        req.onerror = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
    return photoDbPromise;
  }

  function getUnitPhotos(unitId, cb) {
    mobilePhotos.catalog(unitId).then(function(photos){photos.sort(function(a,b){return (a.seq||0)-(b.seq||0);});cb(photos);},function(){cb([]);});
  }

  function getAllPhotos(cb) { mobilePhotos.catalog().then(function(p){cb(p,false);},function(){cb([],true);}); }

  var photoCountToken = 0;
  function photoMatchesUnit(photo,u) {
    return Boolean(u && Number(photo.geometryVersion) === Number(u.gv) && (!u.gh || photo.geometryHash === u.gh) && (!photo.branch || String(photo.branch) === String(u.br || pack.branch)));
  }
  function refreshPhotoCounts(cb) {
    var token=++photoCountToken, units={};
    [pack,companionPack].forEach(function(p){if(p)p.units.forEach(function(u){units[u.id]=u;});});
    getAllPhotos(function(all,failed) {
      if(token !== photoCountToken)return;
      var counts={};
      all.forEach(function(ph){
        if(photoMatchesUnit(ph,units[ph.unitId])) counts[ph.unitId]=(counts[ph.unitId]||0)+1;
        else if(findDiscoveryById(ph.unitId) && (!ph.branch || !pack || ph.branch===pack.branch)) counts[ph.unitId]=(counts[ph.unitId]||0)+1;
      });
      if(!failed){photoCountsByUnit=counts;vectorCacheRev++;}
      if(cb)cb();else {renderList();drawOverviewMap();}
    });
  }

  function renderUnitPhotos(unitId) { mobilePhotos.render(unitId); }
  function handlePhotoFiles(files) { mobilePhotos.saveFiles(files); }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function f4Score(m) {
    if (m === '' || m == null) return '';
    var n = Number(m);
    if (!isFinite(n) || n < 0) return '';
    if (n === 0) return '0 คะแนน (อื่นๆ)';
    if (n <= 1) return '1 คะแนน (≤ 1 ม.)';
    if (n <= 2) return '2 คะแนน (>1–2 ม.)';
    if (n <= 3) return '3 คะแนน (>2–3 ม.)';
    if (n <= 4) return '4 คะแนน (>3–4 ม.)';
    if (n <= 6) return '5 คะแนน (>4–6 ม.)';
    if (n <= 8) return '6 คะแนน (>6–8 ม.)';
    if (n <= 10) return '7 คะแนน (>8–10 ม.)';
    if (n <= 20) return '8 คะแนน (>10–20 ม.)';
    if (n <= 30) return '9 คะแนน (>20–30 ม.)';
    return '10 คะแนน (> 30 ม.)';
  }
  function f5Score(m) {
    if (m === '' || m == null) return '';
    var n = Number(m);
    if (!isFinite(n) || n <= 0) return '';
    if (n <= 2) return '1 คะแนน (≤ 2 ม.)';
    if (n < 6) return '2 คะแนน (>2–<6 ม.)';
    if (n < 10) return '3 คะแนน (6–<10 ม.)';
    if (n < 18) return '4 คะแนน (10–<18 ม.)';
    return '5 คะแนน (≥ 18 ม.)';
  }
  function haversineM(lat1, lng1, lat2, lng2) {
    var R = 6371000;
    var r = Math.PI / 180;
    var dLat = (lat2 - lat1) * r;
    var dLng = (lng2 - lng1) * r;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function unitRings(u) {
    if (u && u.rs && u.rs.length) return u.rs;
    if (u && u.r && u.r.length) return [u.r];
    return [];
  }
  function distToUnitM(lat, lng, u) {
    var rings = unitRings(u);
    if (rings.length) {
      var minSq = Infinity;
      var mx = 111320 * Math.cos(lat * Math.PI / 180);
      var my = 111132;
      for (var ri = 0; ri < rings.length; ri++) {
        var ring = rings[ri];
        for (var i = 1; i < ring.length; i++) {
          var ax = (ring[i - 1][0] - lng) * mx, ay = (ring[i - 1][1] - lat) * my;
          var bx = (ring[i][0] - lng) * mx, by = (ring[i][1] - lat) * my;
          var dx = bx - ax, dy = by - ay;
          var t = dx * dx + dy * dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
          var px = ax + t * dx, py = ay + t * dy;
          minSq = Math.min(minSq, px * px + py * py);
        }
      }
      if (Number.isFinite(minSq)) return Math.round(Math.sqrt(minSq));
    }
    if (u.c && u.c.length === 2) return Math.round(haversineM(lat, lng, u.c[1], u.c[0]));
    return 999999;
  }
  function surveyKey() {
    return SURVEY_PREFIX + (pack ? (pack.province + '_' + pack.branch) : 'default');
  }
  function readPackSurveys(p) {
    var result = {}, scope=scopeOf(p);
    var keys = [SURVEY_PREFIX + p.province + '_' + p.branch];
    if (scope) keys = [SURVEY_PREFIX + '_' + scope.branch, SURVEY_PREFIX + scope.province + '_' + scope.branch].concat(keys);
    keys.forEach(function(key) {
      try { var values=JSON.parse(localStorage.getItem(key) || '{}');
        Object.keys(values).forEach(function(id) {
          var old=result[id], next=values[id];
          if (next && (!old || String(next.updatedAt || next.surveyedAt || '') >= String(old.updatedAt || old.surveyedAt || ''))) result[id]=next;
        });
      } catch(e) {}
    });
    return result;
  }
  function loadSurveys() { surveys = pack ? readPackSurveys(pack) : {}; companionSurveyCache=companionPack?readPackSurveys(companionPack):{};companionUnitSet=new Set(companionPack?companionPack.units:[]); }
  function persistSurveys() {
    vectorCacheRev++;
    try {
      var key = surveyKey();
      // Another open tab can save a different unit while this tab holds an older
      // in-memory snapshot. Merge by updatedAt instead of replacing the whole key,
      // otherwise the other tab's record vanishes with no warning.
      var merged = Object.assign({}, surveys);
      var latest = null;
      try { latest = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { latest = null; }
      if (latest && typeof latest === 'object' && !Array.isArray(latest)) {
        Object.keys(latest).forEach(function (id) {
          var incoming = latest[id];
          if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
          var current = merged[id];
          if (!current) { merged[id] = incoming; return; }
          var currentMs = Date.parse(current.updatedAt || current.surveyedAt || '') || 0;
          var incomingMs = Date.parse(incoming.updatedAt || incoming.surveyedAt || '') || 0;
          if (incomingMs > currentMs) merged[id] = incoming;
        });
      }
      surveys = merged;
      var value = JSON.stringify(surveys);
      localStorage.setItem(key, value);
      var ok = localStorage.getItem(key) === value;
      if (ok && typeof refreshBackupReminder === 'function') refreshBackupReminder();
      if (ok && typeof scheduleGdriveJsonSync === 'function') scheduleGdriveJsonSync();
      return ok;
    } catch (e) { return false; }
  }
  function isSalesPack() {
    return Boolean(pack && pack.packType === 'sales_parcels');
  }
  function countFilled(rec) {
    if (!rec) return 0;
    if (isSalesPack()) {
      var sc = 0;
      if (rec.landCondition) sc++;
      if (rec.constrStatus) sc++;
      if (rec.marketPricePWah !== '' && rec.marketPricePWah != null && isFinite(Number(rec.marketPricePWah))) sc++;
      return sc;
    }
    var c = 0;
    if (rec.f1) c++;
    if (rec.f2) c++;
    if (rec.f3) c++;
    if (rec.f4 !== '' && rec.f4 != null && isFinite(Number(rec.f4))) c++;
    if (rec.f5 !== '' && rec.f5 != null && isFinite(Number(rec.f5))) c++;
    if (rec.f6) c++;
    if (rec.f7) c++;
    return c;
  }
  function unitProgress(u, saved, photos) {
    var rec=surveyMatchesUnit(saved,u)?saved:null, count=0, total=u.sales?2:7;
    if(rec) {
      if(u.sales){if(rec.landCondition)count++;if(rec.constrStatus)count++;}
      else {['f1','f2','f3','f6','f7'].forEach(function(k){if(rec[k])count++;});['f4','f5'].forEach(function(k){if(rec[k]!=='' && rec[k]!=null && Number.isFinite(Number(rec[k])))count++;});}
    }
    var other=Boolean(rec && (rec.note || (u.sales && rec.marketPricePWah!=='' && rec.marketPricePWah!=null)));
    var kind= count===0 && !other ? (photos>0?'photo':'todo') : (rec && rec.surveyStatus==='ready' ? (count===total?'ready':'partial') : 'draft');
    var colors={todo:u.sales?'#67e8f9':'#facc15',photo:'#60a5fa',draft:'#fb923c',partial:'#f472b6',ready:'#22c55e'};
    var fills={todo:u.sales?'rgba(103,232,249,.10)':'rgba(250,204,21,.10)',photo:'rgba(96,165,250,.15)',draft:'rgba(251,146,60,.15)',partial:'rgba(244,114,182,.15)',ready:'rgba(34,197,94,.17)'};
    var label=kind==='todo'?'ยังไม่เริ่ม':kind==='photo'?'มีเฉพาะภาพ':kind==='draft'?'ร่าง':kind==='partial'?'เสร็จหน้างาน · ข้อมูลบางส่วน':'เสร็จครบ';
    return {kind:kind,group:kind==='partial'?'ready':kind,label:label,stroke:colors[kind],fill:fills[kind],count:count,total:total,photos:photos||0};
  }
  function updateFormProgress(u) { var p=progressForUnit(u);$('f-work-status').textContent=p.label+' · ข้อมูล '+p.count+'/'+p.total+' · ภาพ '+p.photos+(u.sales?' (ราคาตลาดเป็นข้อมูลเสริม)':''); }
  function progressForUnit(u) {
    var saved=surveys[u.id];
    if(companionUnitSet.has(u))saved=companionSurveyCache[u.id];
    return unitProgress(u,saved,photoCountsByUnit[u.id]||0);
  }
  function effectiveCount(u) {
    var s = surveys[u.id];
    return surveyMatchesUnit(s, u) ? countFilled(s) : 0;
  }
  function surveyMatchesUnit(saved, u) {
    return Boolean(saved && u && Number(saved.geometryVersion) === Number(u.gv) &&
      (!u.gh || saved.geometryHash === u.gh));
  }
  function validatePack(nextPack) {
    if (!nextPack || nextPack.format !== 'road-field-pack-v1' || !Array.isArray(nextPack.units) || !nextPack.units.length) {
      throw new Error('ไฟล์ชุดสำรวจไม่มีรายการหน่วยที่ดิน');
    }
    if ((nextPack.unitCount != null && nextPack.unitCount !== nextPack.units.length) ||
        (nextPack.schemaVersion >= 2 && !nextPack.packId)) {
      throw new Error('จำนวนหน่วยหรือรหัสชุดสำรวจไม่ครบ');
    }
    var seen = Object.create(null);
    for (var i = 0; i < nextPack.units.length; i++) {
      var u = nextPack.units[i];
      if (!u.id || seen[u.id] || !Number.isInteger(Number(u.gv)) || Number(u.gv) < 1 || !unitRings(u).length ||
          (nextPack.branch && u.br !== nextPack.branch) ||
          (nextPack.schemaVersion >= 2 && !/^[a-f0-9]{64}$/.test(String(u.gh || '')))) {
        throw new Error('ชุดสำรวจมีรหัสหน่วยซ้ำ ข้อมูลแนวเขตไม่ครบ หรือสาขาไม่ตรง');
      }
      seen[u.id] = true;
    }
  }
  function workspaceResetValues(state, includeReviewer) {
    var changes = {};
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key === COMPANION_KEY || key === PACK_KEY || (includeReviewer && key === REVIEWER_KEY) ||
          key.indexOf(SURVEY_PREFIX) === 0 || key.indexOf(DISCOVERY_PREFIX) === 0 ||
          key.indexOf('road_mobile_last_export_v1_') === 0) changes[key] = null;
    }
    changes[PACK_STATE_KEY] = JSON.stringify(state);
    return changes;
  }
  async function commitWorkspaceChange(state, primary, companion) {
    localBackupBusy = true;
    try {
      var db = await openPhotoDb();
      if (!db) throw new Error('เปิดที่เก็บข้อมูลไม่ได้ จึงยังไม่ลบข้อมูลเดิม');
      var changes = workspaceResetValues(state, !primary);
      await mobileBackup.commitStorageChange(db, changes, function (tx) {
        tx.objectStore('photos').clear();
        tx.objectStore('originals').clear();
        var store = tx.objectStore('exports');
        store.clear();
        if (primary) store.put({ id: 'pack:primary', data: primary });
        if (companion) store.put({ id: 'pack:companion', data: companion });
      });
      if (autoSaveTimer) clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
      draftNeedsSave = false;
    } finally {
      localBackupBusy = mobileBackup.hasPendingRestore();
    }
  }
  function clearMobileData(cb) {
    if (mobilePhotos.isBusy() || gdriveBusy || packImportBusy) {
      cb(new Error('กรุณารอให้งานภาพ นำเข้า ส่งออก หรือ Drive เสร็จก่อน'));
      return;
    }
    var state = { mode: 'cleared', embeddedPackId: (EMBEDDED_PACK && EMBEDDED_PACK.packId) || '' };
    commitWorkspaceChange(state).then(function () {
      mobilePhotos.reset();
      mobileBackup.reset();
      cb(null);
    }, function (error) { cb(new Error('ล้างข้อมูลในเครื่องไม่สำเร็จ: ' + error.message)); });
  }
  async function replaceImportedPacks(primary, companion) {
    validatePack(primary);
    if (companion) {
      validatePack(companion);
      var ids = new Set(primary.units.map(function(u) { return u.id; }));
      if (!sameScope(primary, companion) || salesPack(primary) === salesPack(companion) || companion.units.some(function(u) { return ids.has(u.id); })) throw new Error('สองไฟล์ต้องเป็นชุดหน่วยและชุดแปลงของสำนักงานเดียวกัน โดยรหัสรายการไม่ซ้ำกัน');
    }
    if (mobilePhotos.isBusy() || gdriveBusy) throw new Error('กรุณารอให้เก็บภาพหรือส่งไฟล์เสร็จก่อนนำเข้า JSON');
    await commitWorkspaceChange({ mode: 'manual', storage: 'idb', packId: primary.packId || '' }, primary, companion);
    pack=null; companionPack=null; surveys={}; companionSurveyCache={}; currentUnit=null;
    overlayGrid4000=[]; overlayExcludedUnits=[]; photoCountsByUnit={};
    mobilePhotos.reset();
    mobileBackup.reset();
    setPack(primary, false, companion);
  }
  function setPack(nextPack, saveToStorage, incomingCompanion) {
    if (!flushAutoSave()) throw new Error('ยังบันทึกฟอร์มปัจจุบันไม่สำเร็จ กรุณาตรวจข้อมูลและพื้นที่เก็บก่อนเปลี่ยนชุด');
    validatePack(nextPack);

    if (pack && pack !== nextPack && mobilePhotos.isBusy()) throw new Error('กรุณารอให้เก็บภาพหรือเตรียมชุดส่งออกเสร็จก่อนสลับงาน');
    var candidateCompanion = companionPack;
    if (pack && sameScope(pack, nextPack) && salesPack(pack) !== salesPack(nextPack)) candidateCompanion = pack;
    if (!candidateCompanion) { try { candidateCompanion = JSON.parse(localStorage.getItem(COMPANION_KEY) || 'null'); } catch(e) {} }
    if (candidateCompanion && (!sameScope(candidateCompanion, nextPack) || salesPack(candidateCompanion) === salesPack(nextPack))) candidateCompanion = null;
    if (incomingCompanion) candidateCompanion = incomingCompanion;
    if (candidateCompanion) {
      validatePack(candidateCompanion);
      var ids = new Set(nextPack.units.map(function(u) { return u.id; }));
      if (candidateCompanion.units.some(function(u) { return ids.has(u.id); })) throw new Error('รหัสหน่วยและแปลงซ้ำกัน กรุณาสร้างชุดข้อมูลใหม่ก่อนใช้งานร่วมกัน');
    }
    if (saveToStorage) {
      // Offload large optional overlays (grid4000, excludedUnits) to IndexedDB so localStorage never hits 5MB quota
      var pickBestOverlay = function (a, b, prev) {
        var cands = [a, b, prev].filter(function (x) { return Array.isArray(x) && x.length > 0; });
        if (!cands.length) return null;
        cands.sort(function (x, y) { return y.length - x.length; });
        return cands[0];
      };
      var sameBranchPrev = pack && sameScope(pack, nextPack);
      var nextGrid = pickBestOverlay(nextPack.grid4000, candidateCompanion && candidateCompanion.grid4000, sameBranchPrev ? overlayGrid4000 : null);
      var nextExcl = pickBestOverlay(nextPack.excludedUnits, candidateCompanion && candidateCompanion.excludedUnits, sameBranchPrev ? overlayExcludedUnits : null);
      var stripOverlays = function (p) {
        if (!p || (!p.grid4000 && !p.excludedUnits)) return p;
        var copy = Object.assign({}, p);
        delete copy.grid4000;
        delete copy.excludedUnits;
        return copy;
      };
      var slimNext = stripOverlays(nextPack);
      var slimComp = stripOverlays(candidateCompanion);
      var hasIdb = typeof indexedDB !== 'undefined' && !!indexedDB;
      if (hasIdb) savePacksToIdb(slimNext, slimComp);
      var keys = [PACK_KEY, COMPANION_KEY, PACK_STATE_KEY];
      var oldValues = keys.map(function(k) { return localStorage.getItem(k); });
      try {
        localStorage.setItem(PACK_KEY, JSON.stringify(slimNext));
        if (slimComp) localStorage.setItem(COMPANION_KEY, JSON.stringify(slimComp));
        else if (localStorage.getItem(COMPANION_KEY)) localStorage.removeItem(COMPANION_KEY);
        localStorage.setItem(PACK_STATE_KEY, JSON.stringify({mode:'manual',packId:nextPack.packId || '',storage:'ls'}));
      } catch(e) {
        if (!hasIdb) {
          keys.forEach(function(k,i) { try { if(oldValues[i] === null) localStorage.removeItem(k); else localStorage.setItem(k,oldValues[i]); } catch(ignore) {} });
          throw new Error('เก็บชุดข้อมูลไม่สำเร็จ อาจมีพื้นที่ไม่พอ ชุดเดิมยังเปิดอยู่: ' + e.message);
        }
        // localStorage full (5MB cap): free PACK_KEY/COMPANION_KEY so surveys always have room; IndexedDB holds the packs
        try { localStorage.removeItem(PACK_KEY); } catch(ignore) {}
        try { localStorage.removeItem(COMPANION_KEY); } catch(ignore) {}
        try { localStorage.setItem(PACK_STATE_KEY, JSON.stringify({mode:'manual',packId:nextPack.packId || '',storage:'idb'})); } catch(ignore) {}
      }
      if (nextGrid) overlayGrid4000 = nextGrid;
      if (nextExcl) overlayExcludedUnits = nextExcl;
      if (nextGrid || nextExcl) saveOverlaysToIdb(nextGrid, nextExcl);
    } else {
      if (Array.isArray(nextPack.grid4000) && nextPack.grid4000.length) overlayGrid4000 = nextPack.grid4000;
      if (Array.isArray(nextPack.excludedUnits) && nextPack.excludedUnits.length) overlayExcludedUnits = nextPack.excludedUnits;
      if (!overlayGrid4000.length || !overlayExcludedUnits.length) loadOverlaysFromIdb();
    }
    pack = nextPack;
    companionPack = candidateCompanion;
    vectorCacheRev++;
    ovPickedUnit = null;
    if ($('layer-grid-wrap')) $('layer-grid-wrap').hidden = activeGrid4000().length === 0;
    syncExcludedCheckboxes();
    $('map-pick-banner').hidden = true;
    currentUnit = null;
    $('view-form').hidden = true;
    $('view-list').hidden = false;
    loadSurveys();
    reloadDiscoveries();
    photoCountsByUnit = {};
    var unitLabel = isSalesPack() ? 'แปลงซื้อขาย' : 'หน่วย';
    $('head-sub').textContent = (pack.scopeLabel || ('จังหวัด ' + (pack.province || '-') + ' · สาขา ' + (pack.branch || '-'))) + ' · ' + pack.units.length + ' ' + unitLabel + ' · ' + (pack.schemaVersion >= 2 ? 'ชุด ' + pack.packId.slice(0, 8) : 'ชุดเก่า: ตรวจแนวเขตก่อนใช้');
    if ($('q-search')) $('q-search').placeholder = isSalesPack() ? 'ค้นหารหัส UTM, เลขโฉนด, ตำบล หรืออำเภอ…' : 'ค้นหารหัสหน่วย หรือชื่อถนน…';
    if ($('btn-map-pick-open')) $('btn-map-pick-open').textContent = 'เปิดแบบ';
    $('joint-pack-status').textContent = companionPack ? 'มีหน่วยและแปลงพร้อมกัน · รายการ/ส่งออกปัจจุบัน: ' + unitLabel + ' · ส่งออกแยกตามประเภทงาน' : 'มีเฉพาะ' + unitLabel + ' · หากต้องการทั้งสองประเภท ให้เลือก JSON สองไฟล์พร้อมกัน (การนำเข้าใหม่จะแทนที่งานเดิม)';
    $('switch-survey-kind').disabled = !companionPack;
    if ($('list-kind-tabs')) {
      $('list-kind-tabs').hidden = !companionPack;
      if (companionPack) {
        var roadPackObj = isSalesPack() ? companionPack : pack;
        var salesPackObj = isSalesPack() ? pack : companionPack;
        if ($('btn-kind-road')) {
          $('btn-kind-road').textContent = '🛣️ หน่วยที่ดิน (' + (roadPackObj && roadPackObj.units ? roadPackObj.units.length : 0) + ')';
          $('btn-kind-road').className = 'tab-btn' + (!isSalesPack() ? ' active' : '');
        }
        if ($('btn-kind-sales')) {
          $('btn-kind-sales').textContent = '🏷️ แปลงซื้อขาย (' + (salesPackObj && salesPackObj.units ? salesPackObj.units.length : 0) + ')';
          $('btn-kind-sales').className = 'tab-btn' + (isSalesPack() ? ' active' : '');
        }
      }
    }
    $('pack-loader-card').hidden = true;
    fitOverviewToBranch();
    renderList();
    if (typeof refreshBackupReminder === 'function') refreshBackupReminder();
    refreshPhotoCounts(function(){renderList();drawOverviewMap();});
  }

  function renderList() {
    if (!pack || !pack.units) {
      $('pack-loader-card').hidden = false;
      $('unit-list').innerHTML = '';
      $('progress-text').textContent = 'ยังไม่ได้โหลดไฟล์ข้อมูลสาขา';
      return;
    }
    if (!bootViewRestored) {
      bootViewRestored = true;
      var viewMatch = /(?:^|[?&])unit=([^&]+)/.exec(String(typeof location !== 'undefined' ? (location.search || '') : ''));
      if (viewMatch) {
        try { openUnit(decodeURIComponent(viewMatch[1])); } catch (e) { /* invalid/deleted unit -> list */ }
      }
    }
    var q = ($('q-search').value || '').trim().toLowerCase();
    var total = pack.units.length;
    var doneCount = 0;
    var draftCount = 0;
    var progressCounts={todo:0,photo:0,draft:0,partial:0,ready:0};
    var list = [];
    for (var i = 0; i < total; i++) {
      var u = pack.units[i];
      var saved = surveyMatchesUnit(surveys[u.id], u) ? surveys[u.id] : null;
      var progress = unitProgress(u,saved,photoCountsByUnit[u.id]||0);
      progressCounts[progress.kind]++;
      var status = progress.group;
      if (status === 'ready') doneCount++;
      if (status === 'draft') draftCount++;
      var cnt = effectiveCount(u);
      if (currentTab !== 'none' && currentTab !== 'all' && currentTab !== status) continue;
      if (q) {
        var hay = (u.code + ' ' + u.name + ' ' + u.id).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      } else if (currentTab === 'none') {
        continue;
      }
      var dist = gpsPos ? distToUnitM(gpsPos.lat, gpsPos.lng, u) : null;
      list.push({ u: u, cnt: cnt, status: status, progress:progress, dist: dist });
    }
    if (gpsPos) {
      list.sort(function (a, b) { return a.dist - b.dist; });
    }
    var salesMode = isSalesPack();
    var itemWord = salesMode ? 'แปลง' : 'หน่วย';
    var summaryLine = 'ทั้งหมด ' + total + ' ' + itemWord + ' · ยังไม่เริ่ม ' + progressCounts.todo + ' · เฉพาะภาพ ' + progressCounts.photo + ' · ร่าง ' + progressCounts.draft + ' · เสร็จบางส่วน ' + progressCounts.partial + ' · เสร็จครบ ' + progressCounts.ready;
    if (currentTab === 'none' && !q) {
      $('progress-text').textContent = summaryLine + ' (แตะเลือกหมวดด้านบนหรือพิมพ์ค้นหาเพื่อแสดงรายการ)';
      $('unit-list').innerHTML = '';
      $('btn-show-more').hidden = true;
      return;
    }
    $('progress-text').textContent = summaryLine;

    var visible = list.slice(0, showLimit);
    var html = [];
    for (var j = 0; j < visible.length; j++) {
      var item = visible[j];
      var u2 = item.u;
      var cls = item.status === 'ready' ? 'is-done' : (item.status === 'draft' ? 'is-part' : '');
      var pillCls = item.status === 'ready' ? 'p-done' : (item.status === 'draft' ? 'p-part' : 'p-none');
      var pillTxt = item.progress.label + ' · ' + item.progress.count + '/' + item.progress.total + (item.progress.photos ? ' · 📷 ' + item.progress.photos : '');
      var distHtml = item.dist != null ? '<span class="pill p-gps">📍 ' + (item.dist < 1000 ? (item.dist + ' ม.') : ((item.dist / 1000).toFixed(2) + ' กม.')) + '</span> ' : '';
      var phCount = photoCountsByUnit[u2.id] || 0;
      var phHtml = phCount > 0 ? '<span class="pill p-part">📷 ' + phCount + '</span> ' : '';
      var mobHtml = item.status !== 'todo' ? '<span class="pill p-part">📱 บันทึกบนมือถือ</span> ' : '';
      var metaLine = salesMode && u2.sales
        ? ('วันจด ' + (u2.sales.regDate || '—') + (u2.sales.regAmtPWah != null ? (' · ' + Number(u2.sales.regAmtPWah).toLocaleString('th-TH') + ' บ./ตร.ว.') : ''))
        : ('แนวเขตรุ่น ' + u2.gv);
      html.push(
        '<button type="button" class="unit-item ' + cls + '" style="border-left-color:' + item.progress.stroke + '" data-uid="' + esc(u2.id) + '">' +
        '<div class="unit-item-top"><span class="unit-code">' + esc(u2.code || u2.id) + '</span><span>' + distHtml + phHtml + mobHtml + '<span class="pill ' + pillCls + '" style="background:' + item.progress.fill + ';color:#0f172a">' + pillTxt + '</span></span></div>' +
        '<div class="unit-name">' + esc(u2.name || (salesMode ? 'แปลงข้อมูลซื้อขาย' : 'ไม่ระบุชื่อถนน')) + '</div>' +
        '<div class="unit-meta">' + esc(metaLine) + '</div>' +
        '</button>'
      );
    }
    if (!html.length) {
      html.push('<div class="card muted" style="text-align:center;">ไม่พบ' + (salesMode ? 'แปลงซื้อขาย' : 'หน่วยที่ดิน') + 'ในตัวกรองนี้</div>');
    }
    $('unit-list').innerHTML = html.join('');
    $('btn-show-more').hidden = visible.length >= list.length;
  }

  function lngToWorldX(lng, zoom) {
    return ((lng + 180) / 360) * 256 * Math.pow(2, zoom);
  }
  function latToWorldY(lat, zoom) {
    var rad = Math.max(-85, Math.min(85, lat)) * Math.PI / 180;
    return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 256 * Math.pow(2, zoom);
  }
  function worldXToLng(wx, zoom) {
    return (wx / (256 * Math.pow(2, zoom))) * 360 - 180;
  }
  function worldYToLat(wy, zoom) {
    var n = Math.PI - 2 * Math.PI * (wy / (256 * Math.pow(2, zoom)));
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function getMapTile(mode, z, x, y, onReady) {
    var key = mode + '/' + z + '/' + x + '/' + y;
    var entry = tileCache[key];
    if (entry) return entry;
    var img = new Image();
    img.crossOrigin = 'anonymous';
    entry = { img: img, loaded: false, failed: false };
    tileCache[key] = entry;
    tileKeys.push(key);
    if (tileKeys.length > 320) {
      var oldKey = tileKeys.shift();
      delete tileCache[oldKey];
    }
    activeTileLoads++;
    img.onload = function () { activeTileLoads = Math.max(0, activeTileLoads - 1); entry.loaded = true; if (onReady) onReady(); };
    img.onerror = function () { activeTileLoads = Math.max(0, activeTileLoads - 1); entry.failed = true; };
    var lyrs = mode === 'road' ? 'm' : 'y';
    var scaleParam = mode === 'sat_hd' ? '&scale=2' : '';
    img.src = 'https://mt' + ((x + y) & 3) + '.google.com/vt/lyrs=' + lyrs + scaleParam + '&hl=th&x=' + x + '&y=' + y + '&z=' + z;
    return entry;
  }

  var projectedGeometryCache=new WeakMap(), pendingMapFrames=new WeakMap(), progressCache=new WeakMap(), vectorLayerCache=new WeakMap();
  var vectorCacheRev = 0, mapInteracting = false, activeTileLoads = 0, lastMapInteractAt = 0;
  function projectedUnitRings(u) {
    if(!u)return [];
    var cached=projectedGeometryCache.get(u);if(cached)return cached;
    var rings=unitRings(u).map(function(ring){return ring.map(function(pt){return [lngToWorldX(pt[0],0),latToWorldY(pt[1],0)];});});
    projectedGeometryCache.set(u,rings);return rings;
  }
  function cachedUnitProgress(u,saved,photos) {
    var c=progressCache.get(u);if(c && c.saved===saved && c.photos===photos)return c.progress;
    var p=unitProgress(u,saved,photos);progressCache.set(u,{saved:saved,photos:photos,progress:p});return p;
  }
  function renderMercatorMap(canvas, view, highlightUnit, redrawFn) {
    if(!canvas)return;
    if(typeof window.requestAnimationFrame!=='function')return renderMercatorMapNow(canvas,view,highlightUnit,redrawFn);
    var pending=pendingMapFrames.get(canvas);
    if(pending){pending.view=view;pending.selected=highlightUnit;pending.redraw=redrawFn;return;}
    pending={view:view,selected:highlightUnit,redraw:redrawFn};pendingMapFrames.set(canvas,pending);
    window.requestAnimationFrame(function(){pendingMapFrames.delete(canvas);renderMercatorMapNow(canvas,pending.view,pending.selected,pending.redraw);});
  }
  function clampZoom(z) {
    var n = Number(z);
    return Math.max(7, Math.min(20, Number.isFinite(n) ? n : 14));
  }
  function renderMercatorMapNow(canvas, view, highlightUnit, redrawFn) {
    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    var w = canvas.clientWidth || 340;
    var h = canvas.clientHeight || 240;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    var zoom = clampZoom(view.zoom);
    var scale = Math.pow(2,zoom);
    var cx = lngToWorldX(view.lng, zoom);
    var cy = latToWorldY(view.lat, zoom);
    var topLeftX = cx - w / 2;
    var topLeftY = cy - h / 2;

    ctx.fillStyle = mapBgMode === 'plain' ? '#e8f1ee' : '#1e293b';
    ctx.fillRect(0, 0, w, h);

    if (mapInteracting) lastMapInteractAt = Date.now();
    // 1. Satellite / Road Tiles (crisp supersampled fractional zoom + parent-tile fallback)
    if (mapBgMode !== 'plain') {
      var tileZ = Math.max(7, Math.min(20, mapInteracting ? Math.round(zoom) : Math.ceil(zoom)));
      var tilePx = 256 * Math.pow(2, zoom - tileZ);
      var drawSz = Math.ceil(tilePx) + 1;
      var maxTile = Math.pow(2, tileZ);
      var tx0 = Math.floor(topLeftX / tilePx);
      var tx1 = Math.floor((topLeftX + w) / tilePx);
      var ty0 = Math.floor(topLeftY / tilePx);
      var ty1 = Math.floor((topLeftY + h) / tilePx);
      for (var tx = tx0; tx <= tx1; tx++) {
        for (var ty = ty0; ty <= ty1; ty++) {
          if (ty < 0 || ty >= maxTile) continue;
          var wxTile = ((tx % maxTile) + maxTile) % maxTile;
          var dxTile = Math.floor(tx * tilePx - topLeftX);
          var dyTile = Math.floor(ty * tilePx - topLeftY);
          var tile = getMapTile(mapBgMode, tileZ, wxTile, ty, redrawFn);
          if (tile.loaded) {
            ctx.drawImage(tile.img, dxTile, dyTile, drawSz, drawSz);
          } else {
            // Instant parent-tile fallback from memory cache so zooming never flashes blank dark tiles
            for (var d = 1; d <= 3 && tileZ - d >= 7; d++) {
              var sub = 1 << d;
              var pz = tileZ - d;
              var pTile = tileCache[mapBgMode + '/' + pz + '/' + Math.floor(wxTile / sub) + '/' + Math.floor(ty / sub)];
              if (pTile && pTile.loaded) {
                var iw = pTile.img.naturalWidth || pTile.img.width || 256;
                var ih = pTile.img.naturalHeight || pTile.img.height || 256;
                var sw = iw / sub, sh = ih / sub;
                ctx.drawImage(pTile.img, (wxTile % sub) * sw, (ty % sub) * sh, sw, sh, dxTile, dyTile, drawSz, drawSz);
                break;
              }
            }
          }
        }
      }
    }

    function proj(lng, lat) {
      return [lngToWorldX(lng, zoom) - topLeftX, latToWorldY(lat, zoom) - topLeftY];
    }

    // Offscreen Vector Layer Cache: when 12-16 satellite tiles finish loading one-by-one,
    // reuse the already-rendered vector overlay in <1ms instead of re-drawing all polygons every time
    var vKey = w + '|' + h + '|' + view.lng.toFixed(7) + '|' + view.lat.toFixed(7) + '|' + zoom.toFixed(3) +
      '|' + (mapBgMode === 'plain' ? 1 : 0) +
      '|' + (showRoadLayer ? 1 : 0) + (showSalesLayer ? 1 : 0) + (showGridLayer ? 1 : 0) +
      (showExcludedCats.a ? 1 : 0) + (showExcludedCats.w ? 1 : 0) + (showExcludedCats.o ? 1 : 0) +
      '|' + (highlightUnit ? highlightUnit.id : '') +
      '|' + (mapInteracting ? 1 : 0) +
      '|' + vectorCacheRev;
    var vEntry = vectorLayerCache.get(canvas);
    var vCtx = ctx;
    var usingCache = false;
    if (typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof ctx.drawImage === 'function') {
      if (!vEntry) {
        var off = document.createElement('canvas');
        var octx = off && typeof off.getContext === 'function' ? off.getContext('2d') : null;
        if (octx && typeof octx.clearRect === 'function') {
          vEntry = { canvas: off, ctx: octx, key: '' };
          vectorLayerCache.set(canvas, vEntry);
        }
      }
      if (vEntry) {
        usingCache = true;
        if (vEntry.key === vKey && vEntry.canvas.width === w && vEntry.canvas.height === h) {
          ctx.drawImage(vEntry.canvas, 0, 0);
          vCtx = null;
        } else {
          if (vEntry.canvas.width !== w || vEntry.canvas.height !== h) {
            vEntry.canvas.width = w;
            vEntry.canvas.height = h;
          }
          vEntry.ctx.clearRect(0, 0, w, h);
          vCtx = vEntry.ctx;
        }
      }
    }

    if (vCtx) {
      // Viewport geographic bounds for fast culling
      var viewWest = worldXToLng(topLeftX - 32, zoom);
      var viewEast = worldXToLng(topLeftX + w + 32, zoom);
      var viewNorth = worldYToLat(topLeftY - 32, zoom);
      var viewSouth = worldYToLat(topLeftY + h + 32, zoom);

      // 1b. Optional 1:4000 UTM Grid (subtle lines + compact UTMMAP3 label)
      if (showGridLayer) {
        drawMobileGrid4000(vCtx, scale, topLeftX, topLeftY, viewWest, viewEast, viewNorth, viewSouth, mapBgMode !== 'plain');
      }
      // 1c. Optional Excluded Road Units by category (ซอยทาง=orange, แหล่งน้ำ=blue, อื่น=purple)
      drawMobileExcludedUnits(vCtx, zoom, scale, topLeftX, topLeftY, w, h, viewWest, viewEast, viewNorth, viewSouth, showExcludedCats, mapInteracting);

      // 2. Batched Road & Parcel layers (grouped by fill/stroke style for 60fps mobile panning)
      if (pack && pack.units) {
        var companionSurveys = companionSurveyCache;
        var visibleMapUnits = mapUnits();
        var buckets = Object.create(null);
        var bucketOrder = [];
        var vMinX = (topLeftX - 16) / scale, vMaxX = (topLeftX + w + 16) / scale;
        var vMinY = (topLeftY - 16) / scale, vMaxY = (topLeftY + h + 16) / scale;
        for (var i = 0; i < visibleMapUnits.length; i++) {
          var u = visibleMapUnits[i];
          if (highlightUnit && u.id === highlightUnit.id) continue;
          if (!u.bbox || u.bbox[3] < viewWest || u.bbox[1] > viewEast || u.bbox[2] < viewSouth || u.bbox[0] > viewNorth) continue;
          var rBoxes = projectedUnitRingsWithBoxes(u);
          if (!rBoxes.length) continue;
          var savedMapSurvey = (companionUnitSet.has(u)) ? companionSurveys[u.id] : surveys[u.id];
          var progress = cachedUnitProgress(u, savedMapSurvey, photoCountsByUnit[u.id] || 0);
          var bKey = progress.fill + '|' + progress.stroke;
          var bucket = buckets[bKey];
          for (var ri = 0; ri < rBoxes.length; ri++) {
            var rb = rBoxes[ri];
            if (rb.maxX < vMinX || rb.minX > vMaxX || rb.maxY < vMinY || rb.minY > vMaxY) continue;
            if (!bucket) {
              bucket = { fill: progress.fill, stroke: progress.stroke, rings: [] };
              buckets[bKey] = bucket;
              bucketOrder.push(bucket);
            }
            bucket.rings.push(rb);
          }
        }
        var drawHalo = !mapInteracting && zoom >= 14;
        var minStep = (zoom >= 17 ? 0.8 : (zoom >= 15 ? 1.4 : 2.2)) * (mapInteracting ? 1.5 : 1);
        for (var bi = 0; bi < bucketOrder.length; bi++) {
          var b = bucketOrder[bi];
          vCtx.beginPath();
          for (var rIdx = 0; rIdx < b.rings.length; rIdx++) {
            var rbItem = b.rings[rIdx];
            var pts = rbItem.pts, len = rbItem.len;
            var lx = pts[0] * scale - topLeftX;
            var ly = pts[1] * scale - topLeftY;
            vCtx.moveTo(lx, ly);
            for (var k = 2; k < len; k += 2) {
              var px = pts[k] * scale - topLeftX;
              var py = pts[k + 1] * scale - topLeftY;
              if (Math.abs(px - lx) < minStep && Math.abs(py - ly) < minStep) continue;
              vCtx.lineTo(px, py);
              lx = px; ly = py;
            }
            vCtx.closePath();
          }
          vCtx.fillStyle = b.fill;
          vCtx.fill('evenodd');
          if (drawHalo) {
            vCtx.lineWidth = 3.5;
            vCtx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
            vCtx.stroke();
          }
          vCtx.lineWidth = drawHalo ? 2 : 1.6;
          vCtx.strokeStyle = b.stroke;
          vCtx.stroke();
        }
      }

      // 3. Highlighted / selected unit (all MultiPolygon parts)
      var hBoxes = highlightUnit ? projectedUnitRingsWithBoxes(highlightUnit) : [];
      if (highlightUnit && hBoxes.length) {
        for (var hri = 0; hri < hBoxes.length; hri++) {
          var hPts = hBoxes[hri].pts, hLen = hBoxes[hri].len;
          if (hLen < 4) continue;
          vCtx.beginPath();
          vCtx.moveTo(hPts[0] * scale - topLeftX, hPts[1] * scale - topLeftY);
          for (var j = 2; j < hLen; j += 2) {
            vCtx.lineTo(hPts[j] * scale - topLeftX, hPts[j + 1] * scale - topLeftY);
          }
          vCtx.closePath();
          vCtx.fillStyle = 'rgba(255,59,48,0.18)';
          vCtx.fill();
          vCtx.lineWidth = 9;
          vCtx.strokeStyle = 'rgba(15,23,42,0.85)';
          vCtx.stroke();
          vCtx.lineWidth = 6;
          vCtx.strokeStyle = '#ffffff';
          vCtx.stroke();
          vCtx.lineWidth = 3.5;
          vCtx.setLineDash([]);
          vCtx.strokeStyle = '#ff3b30';
          vCtx.stroke();
          vCtx.setLineDash([]);
        }
      }

      if (usingCache && vEntry) {
        vEntry.key = vKey;
        ctx.drawImage(vEntry.canvas, 0, 0);
      }
    }

    // 4. Officer live GPS beacon ("📍 คุณอยู่ที่นี่")
    if (showGpsLayer && gpsPos) {
      var gp = proj(gpsPos.lng, gpsPos.lat);
      var gx = gp[0], gy = gp[1];
      if (gx >= -24 && gx <= w + 24 && gy >= -24 && gy <= h + 24) {
        ctx.beginPath();
        ctx.arc(gx, gy, 18, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(37, 99, 235, 0.28)';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(96, 165, 250, 0.9)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(gx, gy, 7.5, 0, Math.PI * 2);
        ctx.fillStyle = '#2563eb';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        var lbl = 'คุณอยู่ที่นี่';
        ctx.font = '700 12px -apple-system, BlinkMacSystemFont, "Sarabun", sans-serif';
        var tw = ctx.measureText(lbl).width;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.fillRect(Math.round(gx - tw / 2 - 6), Math.round(gy - 30), Math.round(tw + 12), 18);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, gx, gy - 21);
      }
    }

    // 4b. Field Discoveries layer (new sale parcels & new cut roads)
    if (showDiscoveryLayer) {
      drawDiscoveriesOnCtx(ctx, zoom, topLeftX, topLeftY, w, h, null);
    }

    // 5. Officer manually dropped pin (red/amber pin for navigation / Street View)
    if (customPin) {
      var cp = proj(customPin.lng, customPin.lat);
      var cxp = cp[0], cyp = cp[1];
      if (cxp >= -24 && cxp <= w + 24 && cyp >= -24 && cyp <= h + 24) {
        ctx.beginPath();
        ctx.arc(cxp, cyp - 12, 8, 0, Math.PI * 2);
        ctx.fillStyle = '#ef4444';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cxp, cyp);
        ctx.lineTo(cxp - 5, cyp - 9);
        ctx.lineTo(cxp + 5, cyp - 9);
        ctx.closePath();
        ctx.fillStyle = '#ef4444';
        ctx.fill();
      }
    }
  }

  function fitZoomForBbox(canvas, s, west, n, east, maxZ) {
    var w = (canvas && canvas.clientWidth) ? canvas.clientWidth : 340;
    var h = (canvas && canvas.clientHeight) ? canvas.clientHeight : 240;
    var availW = Math.max(80, Math.min(w - 72, w * 0.78));
    var availH = Math.max(80, Math.min(h - 92, h * 0.74));
    var dxFrac = Math.max(1e-6, Math.abs(east - west) / 360);
    var dyFrac = Math.max(1e-6, Math.abs(latToWorldY(s, 0) - latToWorldY(n, 0)) / 256);
    var fitX = Math.log(availW / (256 * dxFrac)) / Math.LN2;
    var fitY = Math.log(availH / (256 * dyFrac)) / Math.LN2;
    var raw = Math.min(fitX, fitY);
    var snapped = Math.floor(raw * 10) / 10;
    return Math.max(7, Math.min(maxZ || 18, snapped));
  }

  function fitOverviewToBranch() {
    if (!pack || !pack.units || !pack.units.length) {
      if ($('overview-map-card')) $('overview-map-card').hidden = true;
      return;
    }
    if ($('overview-map-card')) $('overview-map-card').hidden = false;
    var minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
    var allMapUnits = mapUnits();
    for (var i = 0; i < allMapUnits.length; i++) {
      var b = allMapUnits[i].bbox;
      if (!b) continue;
      if (b[0] < minLat) minLat = b[0];
      if (b[2] > maxLat) maxLat = b[2];
      if (b[1] < minLng) minLng = b[1];
      if (b[3] > maxLng) maxLng = b[3];
    }
    if (minLat < maxLat && minLng < maxLng) {
      ovView.lat = (minLat + maxLat) / 2;
      ovView.lng = (minLng + maxLng) / 2;
      ovView.zoom = fitZoomForBbox($('overview-map'), minLat, minLng, maxLat, maxLng, 17);
    }
    setTimeout(drawOverviewMap, 30);
  }

  function clearOverviewSelection() { ovPickedUnit=null;ovHitChoices=[];$('map-pick-banner').hidden=true;drawOverviewMap(); }
  function selectedOverviewUnit() {
    var selected = ovPickedUnit;
    mapUnits();
    return selected && mapUnitCache.set.has(selected) ? selected : null;
  }
  function centerOverviewSelection() {
    var u = selectedOverviewUnit();
    if (!u || !u.bbox || u.bbox.length !== 4 || !u.bbox.every(Number.isFinite)) return;
    var b = u.bbox;
    ovView.lat = (b[0] + b[2]) / 2;
    ovView.lng = (b[1] + b[3]) / 2;
    ovView.zoom = fitZoomForBbox($('overview-map'), b[0], b[1], b[2], b[3], 18);
    drawOverviewMap();
  }
  function drawOverviewMap() {
    $('btn-map-center').disabled = !selectedOverviewUnit();
    if(ovPickedUnit){var p=progressForUnit(ovPickedUnit);$('map-pick-text').textContent=(ovPickedUnit.sales?'แปลง · '+(ovPickedUnit.code||ovPickedUnit.id):'หน่วย · '+(ovPickedUnit.name||ovPickedUnit.id))+' · '+p.label+' '+p.count+'/'+p.total+' · ภาพ '+p.photos;}
    var canvas = $('overview-map');
    if (!canvas || $('view-list').hidden || $('overview-map-card').hidden) return;
    renderMercatorMap(canvas, ovView, ovPickedUnit, drawOverviewMap);
  }

  function fitMiniMapToViewport() {
    var canvas = $('mini-map');
    if (!canvas || !canvas.style || !$('view-form') || $('view-form').hidden) return;
    if (typeof window === 'undefined' || typeof canvas.getBoundingClientRect !== 'function') return;
    var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 0;
    if (!vh) return;
    canvas.style.height = '';
    var naturalH = canvas.getBoundingClientRect().height || 0;
    var headerEl = document.querySelector ? document.querySelector('header') : null;
    var stickyEl = document.querySelector ? document.querySelector('#view-form .sticky-save') : null;
    var titleEl = $('mini-title-block');
    var layerEl = $('mini-layer-box');
    var headerH = headerEl && headerEl.getBoundingClientRect ? headerEl.getBoundingClientRect().height : 56;
    var stickyH = stickyEl && stickyEl.getBoundingClientRect ? stickyEl.getBoundingClientRect().height : 96;
    var titleH = titleEl && titleEl.getBoundingClientRect ? titleEl.getBoundingClientRect().height : 46;
    var layerH = layerEl && layerEl.getBoundingClientRect ? layerEl.getBoundingClientRect().height : 64;
    var avail = Math.floor(vh - headerH - titleH - layerH - stickyH - 34);
    if (naturalH > 0 && avail < naturalH) {
      canvas.style.height = Math.max(180, avail) + 'px';
    }
  }
  function drawMiniMap(u, resetView) {
    var canvas = $('mini-map');
    if (!canvas || !u || !u.bbox) return;
    if (resetView || !miniView || miniView.uid !== u.id) {
      var s = u.bbox[0], west = u.bbox[1], n = u.bbox[2], east = u.bbox[3];
      var z = fitZoomForBbox(canvas, s, west, n, east, 18);
      miniView = { uid: u.id, lat: (s + n) / 2, lng: (west + east) / 2, zoom: z };
    }
    renderMercatorMap(canvas, miniView, u, function () { if (currentUnit && currentUnit.id === u.id) drawMiniMap(u, false); });
  }

  function pointToSegDist(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function findUnitAtOverviewTap(px, py) {
    var canvas = $('overview-map');
    if (!canvas || !pack || !pack.units) return null;
    var w = canvas.width || canvas.clientWidth || 340;
    var h = canvas.height || canvas.clientHeight || 320;
    var zoom = clampZoom(ovView.zoom);
    var topLeftX = lngToWorldX(ovView.lng, zoom) - w / 2;
    var topLeftY = latToWorldY(ovView.lat, zoom) - h / 2;
    var best = null, bestDist = 22;
    ovHitChoices = [];
    var candidates = mapUnits();
    for (var i = 0; i < candidates.length; i++) {
      var u = candidates[i];
      var rings = unitRings(u);
      var inside = false, candidateDistance = 22;
      for (var ri = 0; ri < rings.length; ri++) {
        var ring = rings[ri];
        for (var k = 0; k < ring.length; k++) {
          var ax = lngToWorldX(ring[k][0], zoom) - topLeftX;
          var ay = latToWorldY(ring[k][1], zoom) - topLeftY;
          var d = Math.hypot(ax - px, ay - py);
          if (k + 1 < ring.length) {
            var bx = lngToWorldX(ring[k + 1][0], zoom) - topLeftX;
            var by = latToWorldY(ring[k + 1][1], zoom) - topLeftY;
            d = Math.min(d, pointToSegDist(px, py, ax, ay, bx, by));
          }
          candidateDistance = Math.min(candidateDistance,d);
          var next = ring[(k+1)%ring.length];
          var nx = lngToWorldX(next[0], zoom) - topLeftX, ny = latToWorldY(next[1], zoom) - topLeftY;
          if ((ay > py) !== (ny > py) && px < (nx-ax)*(py-ay)/(ny-ay)+ax) inside = !inside;
          if (d < bestDist) { bestDist = d; best = u; }
        }
      }
      if (inside || candidateDistance < 22) ovHitChoices.push(u);
      if (inside) { best = u; bestDist = 0; }
    }
    return best;
  }

  function updateScoresAndSanity() {
    var v4 = $('in-f4').value;
    var v5 = $('in-f5').value;
    $('hint-f4').textContent = f4Score(v4);
    $('hint-f5').textContent = f5Score(v5);
    var n4 = Number(v4), n5 = Number(v5);
    if (v4 !== '' && v5 !== '' && isFinite(n4) && isFinite(n5) && n4 > 0 && n5 > 0 && n5 + 0.2 < n4) {
      $('sanity-warn').textContent = '⚠️ เขตทางข้อ 5 (' + n5 + ' ม.) แคบกว่าผิวจราจรข้อ 4 (' + n4 + ' ม.) — กรุณาตรวจทาน';
      $('sanity-warn').hidden = false;
    } else {
      $('sanity-warn').hidden = true;
    }
  }

  function setMobileViewUrl(uid) {
    try {
      if (typeof history === 'undefined' || !history.replaceState || typeof location === 'undefined') return;
      var path = location.pathname || '/mobile-survey';
      history.replaceState(null, '', path + (uid ? '?unit=' + encodeURIComponent(uid) : ''));
    } catch (e) { /* URL state is best-effort */ }
  }
  function openUnit(uid) {
    if (!pack || !pack.units) return;
    if (currentUnit && currentUnit.id !== uid && !flushAutoSave()) { alert('ยังบันทึกฟอร์มเดิมไม่สำเร็จ กรุณาตรวจข้อมูลก่อนเปลี่ยนรายการ'); return; }
    var u = null;
    for (var i = 0; i < pack.units.length; i++) {
      if (pack.units[i].id === uid) { u = pack.units[i]; break; }
    }
    if (!u) return;
    setMobileViewUrl(u.id);
    currentUnit = u;
    var saved = surveys[u.id] || null;
    if (saved && !surveyMatchesUnit(saved, u)) {
      alert('ผลสำรวจที่เก็บบนเครื่องนี้อ้างแนวเขตคนละรุ่น กรุณาตรวจหน่วยใหม่ก่อนบันทึก');
      saved = null;
    }
    if (saved && !saved.surveyStatus) {
      alert('รายการนี้บันทึกด้วยชุดสำรวจรุ่นเก่าที่อาจเติมค่าจาก PC ไว้ก่อน กรุณาตรวจคำตอบทุกข้ออีกครั้ง');
    }
    $('f-code').textContent = (u.code || u.id);
    $('f-name').textContent = u.name || (isSalesPack() ? 'แปลงข้อมูลซื้อขาย' : 'ไม่ระบุชื่อถนน');
    var salesMode = isSalesPack();
    if ($('road-factors-block')) $('road-factors-block').hidden = salesMode;
    if ($('sales-parcel-block')) $('sales-parcel-block').hidden = !salesMode;
    if (salesMode) {
      var sInfo = u.sales || {};
      var areaText = (sInfo.nrai != null || sInfo.nnhan != null || sInfo.nwah != null)
        ? ((sInfo.nrai || 0) + ' ไร่ ' + (sInfo.nnhan || 0) + ' งาน ' + (sInfo.nwah != null ? sInfo.nwah : 0) + ' ตร.ว.')
        : '—';
      var fmtNum = function (v) { return (v != null && v !== '' && isFinite(Number(v))) ? Number(v).toLocaleString('th-TH') : '—'; };
      var lines = [
        '📍 ต.' + (sInfo.tumbon || '—') + ' อ.' + (sInfo.amphur || '—'),
        '📄 โฉนดเลขที่: ' + (sInfo.chanodNo || '—') + ' · หน้าสำรวจ: ' + (sInfo.surveyNo || '—'),
        '📐 เนื้อที่: ' + areaText + ' · วันจดทะเบียน: ' + (sInfo.regDate || '—'),
        '💰 ราคาจดทะเบียน: ' + fmtNum(sInfo.regAmt) + ' บาท · ต่อตร.ว.: ' + fmtNum(sInfo.regAmtPWah) + ' บาท/ตร.ว.',
        '🏠 สิ่งปลูกสร้าง: ' + (sInfo.constrCode || sInfo.constrCodeTrd || 'ไม่มี/ไม่ระบุ') +
          (sInfo.constrYear ? (' (ปี ' + sInfo.constrYear + ')') : '') +
          (sInfo.areaConstr ? (' · พื้นที่ ' + fmtNum(sInfo.areaConstr) + ' ตร.ม.') : '') +
          (sInfo.constrAmt ? (' · มูลค่า ' + fmtNum(sInfo.constrAmt) + ' บาท') : '')
      ];
      if ($('sales-info-card')) $('sales-info-card').textContent = lines.join('\\n');
      if ($('f-context')) { $('f-context').textContent = ''; $('f-context').hidden = true; }
    } else {
      if ($('f-context')) { $('f-context').textContent = ''; $('f-context').hidden = true; }
    }

    var defRev = '';
    try { defRev = localStorage.getItem(REVIEWER_KEY) || ''; } catch (e) {}
    var curRev = ($('in-reviewer').value || '').trim() || defRev;
    if (!curRev && saved && saved.reviewer) curRev = saved.reviewer;
    $('in-reviewer').value = curRev;
    if ($('in-sales-land-cond')) $('in-sales-land-cond').value = (saved && saved.landCondition) || '';
    if ($('in-sales-constr-status')) $('in-sales-constr-status').value = (saved && saved.constrStatus) || '';
    if ($('in-sales-market-price')) $('in-sales-market-price').value = (saved && saved.marketPricePWah != null) ? saved.marketPricePWah : '';
    $('in-f1').value = (saved && saved.f1) || '';
    $('in-f2').value = (saved && saved.f2) || '';
    $('in-f3').value = (saved && saved.f3) || '';
    $('in-f4').value = saved && saved.f4 != null ? saved.f4 : '';
    $('in-f5').value = saved && saved.f5 != null ? saved.f5 : '';
    $('in-f6').value = (saved && saved.f6) || '';
    $('in-f7').value = (saved && saved.f7) || '';
    $('in-note').value = (saved && saved.note) || '';
    $('f-save-msg').hidden = true;
    updateScoresAndSanity();

    var pinPt = (u.c && u.c.length === 2) ? u.c : null;
    var uRings = unitRings(u);
    if (uRings.length && pinPt) {
      var bestP = uRings[0][0], bestDistSq = 1e9;
      for (var ri = 0; ri < uRings.length; ri++) {
        for (var pi = 0; pi < uRings[ri].length; pi++) {
          var pt = uRings[ri][pi];
          var dSq = (pt[0] - pinPt[0]) * (pt[0] - pinPt[0]) + (pt[1] - pinPt[1]) * (pt[1] - pinPt[1]);
          if (dSq < bestDistSq) { bestDistSq = dSq; bestP = pt; }
        }
      }
      if (bestP) pinPt = bestP;
    }
    function updateNavLinks(lat, lng) {
      if (lat != null && lng != null) {
        $('btn-open-gmaps').href = 'https://www.google.com/maps/dir/?api=1&destination=' + lat + ',' + lng + '&travelmode=driving';
        $('btn-open-gmaps').hidden = false;
        $('btn-open-sv').href = 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + lat + ',' + lng;
        $('btn-open-sv').hidden = false;
      } else {
        $('btn-open-gmaps').hidden = true;
        $('btn-open-sv').hidden = true;
      }
    }
    customPin = (saved && saved.pinLat != null && saved.pinLng != null) ? { lat: saved.pinLat, lng: saved.pinLng } : null;
    pinDropMode = false;
    $('btn-mini-pin').textContent = '📌 ปักหมุดเอง';
    if (customPin) {
      $('mini-pin-text').textContent = '📌 หมุดปักเอง: ' + Number(customPin.lat).toFixed(5) + ', ' + Number(customPin.lng).toFixed(5);
      $('mini-pin-banner').hidden = false;
      updateNavLinks(customPin.lat, customPin.lng);
    } else {
      $('mini-pin-banner').hidden = true;
      if (pinPt) updateNavLinks(pinPt[1], pinPt[0]);
      else updateNavLinks(null, null);
    }
    $('f-gps-info').textContent = gpsPos
      ? ('📍 พิกัดปัจจุบัน: ' + gpsPos.lat.toFixed(6) + ', ' + gpsPos.lng.toFixed(6) + ' (±' + Math.round(gpsPos.acc || 0) + ' ม.; ห่างแนวหน่วยนี้ ~' + distToUnitM(gpsPos.lat, gpsPos.lng, u) + ' ม.)')
      : 'ยังไม่ได้จับพิกัด GPS (กดปุ่ม “📍 GPS” ด้านล่างได้)';

    $('view-list').hidden = true;
    $('view-form').hidden = false;
    renderUnitPhotos(u.id);
    updateFormProgress(u);
    window.scrollTo(0, 0);
    setTimeout(function () { fitMiniMapToViewport(); drawMiniMap(u, true); }, 40);
  }

  function saveCurrentUnit(goBack, ready, quiet) {
    if (!currentUnit) return;
    var reviewer = ($('in-reviewer').value || '').trim();
    if (reviewer) try { localStorage.setItem(REVIEWER_KEY, reviewer); } catch (e) {}
    var gpsFresh = gpsPos && Date.now() - Date.parse(gpsPos.at) < 5 * 60 * 1000;
    var previous = surveys[currentUnit.id];
    var now = new Date().toISOString();
    var salesMode = isSalesPack();
    var rawF4 = salesMode ? '' : ($('in-f4').value || '').trim();
    var rawF5 = salesMode ? '' : ($('in-f5').value || '').trim();
    var numF4 = rawF4 !== '' ? Number(rawF4) : '';
    var numF5 = rawF5 !== '' ? Number(rawF5) : '';
    if (!salesMode && numF4 !== '' && (!isFinite(numF4) || numF4 < 0 || numF4 > 500)) {
      if (!quiet) alert('ความกว้างผิวจราจร (ข้อ 4) ต้องอยู่ระหว่าง 0 ถึง 500 เมตร');
      return;
    }
    if (!salesMode && numF5 !== '' && (!isFinite(numF5) || numF5 <= 0 || numF5 > 500)) {
      if (!quiet) alert('ความกว้างเขตทาง (ข้อ 5) ต้องมากกว่า 0 และไม่เกิน 500 เมตร');
      return;
    }
    var rawMarket = ($('in-sales-market-price') && $('in-sales-market-price').value || '').trim();
    var numMarket = rawMarket !== '' ? Number(rawMarket) : '';
    if (salesMode && numMarket !== '' && (!isFinite(numMarket) || numMarket < 0)) {
      if (!quiet) alert('ราคาตลาดต่อ ตร.ว. ต้องเป็นตัวเลขไม่ติดลบ');
      return;
    }
    var prevEdited = (previous && previous.editedFields && typeof previous.editedFields === 'object') ? Object.assign({}, previous.editedFields) : {};
    var trackedPairs = salesMode
      ? [['landCondition', salesMode && $('in-sales-land-cond') ? $('in-sales-land-cond').value : ''], ['constrStatus', salesMode && $('in-sales-constr-status') ? $('in-sales-constr-status').value : ''], ['marketPricePWah', salesMode ? numMarket : '']]
      : [['f1', $('in-f1').value], ['f2', $('in-f2').value], ['f3', $('in-f3').value], ['f4', numF4], ['f5', numF5], ['f6', $('in-f6').value], ['f7', $('in-f7').value]];
    for (var ti = 0; ti < trackedPairs.length; ti++) {
      var tk = trackedPairs[ti][0], tv = trackedPairs[ti][1];
      var pv = previous ? previous[tk] : '';
      var hasVal = tv !== '' && tv != null;
      var hadVal = pv !== '' && pv != null;
      if (hasVal && (!hadVal || String(pv) !== String(tv) || !prevEdited[tk])) {
        prevEdited[tk] = { state: 'set', at: now, reviewer: reviewer };
      } else if (!hasVal && hadVal) {
        prevEdited[tk] = { state: 'cleared', at: now, reviewer: reviewer };
      }
    }
    var rec = {
      unitId: currentUnit.id,
      deviceId: (previous && previous.originDeviceId) ? previous.originDeviceId : getDeviceId(),
      editedByDeviceId: getDeviceId(),
      editedFields: prevEdited,
      photoBase: currentUnit.photoBase || '',
      geometryVersion: currentUnit.gv,
      geometryHash: currentUnit.gh || '',
      packId: pack ? pack.packId || '' : '',
      packExportedAt: pack ? pack.exportedAt || '' : '',
      surveyStatus: ready ? 'ready' : (quiet && previous && previous.surveyStatus === 'ready' ? 'ready' : 'draft'),
      code: currentUnit.code,
      name: currentUnit.name,
      reviewer: reviewer,
      f1: salesMode ? '' : $('in-f1').value,
      f2: salesMode ? '' : $('in-f2').value,
      f3: salesMode ? '' : $('in-f3').value,
      f4: numF4,
      f5: numF5,
      f6: salesMode ? '' : $('in-f6').value,
      f7: salesMode ? '' : $('in-f7').value,
      f6Evidence: !salesMode && previous && previous.f6 === ($('in-f6').value || '') ? f6EvidenceDetails(previous).evidence : '',
      f7Evidence: !salesMode && previous && previous.f7 === ($('in-f7').value || '') ? f7EvidenceDetails(previous).evidence : '',
      landCondition: salesMode && $('in-sales-land-cond') ? $('in-sales-land-cond').value : '',
      constrStatus: salesMode && $('in-sales-constr-status') ? $('in-sales-constr-status').value : '',
      marketPricePWah: salesMode ? numMarket : '',
      note: ($('in-note').value || '').trim(),
      gpsLat: gpsFresh ? Number(gpsPos.lat.toFixed(6)) : (previous && previous.gpsLat != null ? previous.gpsLat : null),
      gpsLng: gpsFresh ? Number(gpsPos.lng.toFixed(6)) : (previous && previous.gpsLng != null ? previous.gpsLng : null),
      gpsAccuracyM: gpsFresh && Number.isFinite(gpsPos.acc) ? Math.round(gpsPos.acc) : (previous && previous.gpsAccuracyM != null ? previous.gpsAccuracyM : null),
      gpsCapturedAt: gpsFresh ? gpsPos.at : (previous && previous.gpsCapturedAt ? previous.gpsCapturedAt : null),
      pinLat: customPin ? Number(customPin.lat.toFixed(6)) : null,
      pinLng: customPin ? Number(customPin.lng.toFixed(6)) : null,
      startedAt: previous && previous.startedAt ? previous.startedAt : (previous && previous.surveyedAt ? previous.surveyedAt : now),
      completedAt: ready ? now : (previous && previous.completedAt ? previous.completedAt : ''),
      updatedAt: now,
      surveyedAt: ready ? now : (previous && previous.surveyedAt ? previous.surveyedAt : now)
    };
    if (ready && !countFilled(rec) && !rec.note && !(photoCountsByUnit[currentUnit.id] > 0)) {
      alert('กรุณากรอกอย่างน้อยหนึ่งข้อ หมายเหตุ หรือถ่ายภาพก่อนบันทึก');
      return;
    }
    rec.f6EvidenceStatus = f6EvidenceDetails(rec).status;
    rec.f7EvidenceStatus = f7EvidenceDetails(rec).status;
    surveys[currentUnit.id] = rec;
    if (!persistSurveys()) {
      if (previous) surveys[currentUnit.id] = previous;
      else delete surveys[currentUnit.id];
      $('f-save-msg').className = 'warn-box';
      $('f-save-msg').textContent = '✕ บันทึกลงเครื่องไม่สำเร็จ กรุณาตรวจพื้นที่ว่างหรือส่งออกข้อมูลที่บันทึกไว้ก่อน';
      $('f-save-msg').hidden = false;
      if (!quiet) alert('บันทึกผลสำรวจลงเครื่องไม่สำเร็จ ข้อมูลในฟอร์มยังอยู่ กรุณาตรวจพื้นที่ว่างแล้วลองอีกครั้ง');
      return;
    }
    draftNeedsSave = false;
    updateFormProgress(currentUnit);
    drawMiniMap(currentUnit,false);
    $('f-save-msg').className = 'ok-box';
    $('f-save-msg').textContent = quiet ? '✓ บันทึกร่างอัตโนมัติแล้ว' : (salesMode
      ? ('✓ ' + (ready ? 'เสร็จหน้างาน' : 'บันทึกร่าง') + 'แปลง ' + (currentUnit.code || currentUnit.id) + ' ลงเครื่องแล้ว')
      : ('✓ ' + (ready ? 'เสร็จหน้างาน' : 'บันทึกร่าง') + 'หน่วย ' + (currentUnit.code || currentUnit.id) + ' ลงเครื่องแล้ว (' + countFilled(rec) + '/7 ข้อ)'));
    $('f-save-msg').hidden = false;
    if (rec.f6EvidenceStatus === 'pending') { $('f-save-msg').className = 'warn-box'; $('f-save-msg').textContent += ' · ข้อ 6 รอตรวจสอบหลักฐาน (ส่งออกข้อมูลและภาพได้)'; }
    if (rec.f7EvidenceStatus === 'pending') { $('f-save-msg').className = 'warn-box'; $('f-save-msg').textContent += ' · ข้อ 7 เก็บสถานะที่เลือกไว้ รอตรวจสอบหลักฐาน (ส่งออกได้)'; }
    if (goBack) {
      ovPickedUnit=currentUnit;
      setMobileViewUrl('');
      $('view-form').hidden = true;
      if ($('view-discovery')) $('view-discovery').hidden = true;
      $('view-list').hidden = false;
      reloadDiscoveries();
      renderList();
      drawOverviewMap();
    }
    return true;
  }

  function applyGpsPosition(pos, recenter) {
    gpsPos = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy, at: new Date().toISOString() };
    $('gps-status').textContent = '✓ GPS สด: ' + gpsPos.lat.toFixed(5) + ', ' + gpsPos.lng.toFixed(5) + ' (±' + Math.round(gpsPos.acc || 0) + ' ม.) · แสดงจุดสีฟ้าบนแผนที่และเรียงถนนใกล้ตัวแล้ว';
    if (recenter || gpsFollow) {
      ovView.lat = gpsPos.lat;
      ovView.lng = gpsPos.lng;
      if (recenter && ovView.zoom < 16) ovView.zoom = 17;
    }
    onGpsFixForDiscovery(gpsPos);
    if (currentUnit && !$('view-form').hidden) {
      $('f-gps-info').textContent = '📍 พิกัดปัจจุบัน: ' + gpsPos.lat.toFixed(6) + ', ' + gpsPos.lng.toFixed(6) + ' (±' + Math.round(gpsPos.acc || 0) + ' ม.; ห่างแนวหน่วยนี้ ~' + distToUnitM(gpsPos.lat, gpsPos.lng, currentUnit) + ' ม.)' + (gpsPos.acc > 50 ? ' ⚠️ ค่าคลาดเคลื่อนสูง ควรรอ GPS นิ่งขึ้น' : '');
      drawMiniMap(currentUnit);
    } else {
      if (recenter) {
        showLimit = 40;
        renderList();
      }
      drawOverviewMap();
    }
    redrawAerialIfOpen();
  }

  function requestGps(recenterOnFirst) {
    if (!navigator.geolocation) {
      setGpsFollow(false);
      $('gps-status').textContent = 'อุปกรณ์นี้ไม่รองรับ GPS — สามารถค้นหาชื่อถนนหรือรหัสหน่วยด้านล่างได้';
      return;
    }
    if(recenterOnFirst)setGpsFollow(true);
    $('gps-status').textContent = 'กำลังจับสัญญาณดาวเทียม GPS… (อาจใช้เวลา 3–10 วินาทีกลางแจ้ง)';
    var didFirst = false;
    var onSuccess = function (pos) {
      var shouldCenter = Boolean(recenterOnFirst && !didFirst);
      didFirst = true;
      applyGpsPosition(pos, shouldCenter);
    };
    var onError = function (err) {
      setGpsFollow(false);
      var msg = 'จับ GPS ไม่สำเร็จ';
      if (err && err.code === 1) msg = 'ไม่ได้รับอนุญาตใช้ตำแหน่ง GPS (ตรวจสิทธิ์ Location ของ Safari/Chrome)';
      else if (err && err.code === 2) msg = 'ไม่พบสัญญาณดาวเทียม GPS (ลองออกไปที่โล่งกลางแจ้ง)';
      else if (err && err.code === 3) msg = 'จับสัญญาณ GPS เกินเวลา ลองกดใหม่อีกครั้ง';
      $('gps-status').textContent = '⚠️ ' + msg + ' — ยังค้นหาชื่อถนนและบันทึกได้ตามปกติ';
    };
    navigator.geolocation.getCurrentPosition(onSuccess, onError, { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
    if (gpsWatchId == null && navigator.geolocation.watchPosition) {
      gpsWatchId = navigator.geolocation.watchPosition(
        function (pos) { applyGpsPosition(pos, false); },
        function () {},
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 }
      );
      $('btn-gps-find').textContent = '📍 GPS สดกำลังทำงาน (อัปเดตตำแหน่ง)';
    }
  }

  function nextExportIdentity() {
    var key = 'road_mobile_export_rev_v1_' + getDeviceId();
    var revision = 0;
    try {
      var raw = localStorage.getItem(key);
      revision = raw ? ((parseInt(raw, 10) || 0) + 1) : Date.now();
      localStorage.setItem(key, String(revision));
    } catch (e) {
      revision = Date.now();
    }
    var exportId = '';
    try { if (typeof crypto !== 'undefined' && crypto.randomUUID) exportId = crypto.randomUUID(); } catch (e) {}
    if (!exportId) exportId = 'exp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    return { exportId: exportId, sourceRevision: revision };
  }
  function exportResultsJson() {
    if(mobilePhotos.isBusy()){alert('กรุณารอให้เก็บภาพหรือเตรียมชุดส่งออกเสร็จก่อน');return;}
    if (!flushAutoSave()) { alert('ยังบันทึกฟอร์มปัจจุบันไม่สำเร็จ กรุณาตรวจข้อมูลก่อนส่งออก'); return; }
    if (!pack || !pack.units) { alert('กรุณาโหลดชุดสำรวจปัจจุบันก่อนส่งออก'); return; }
    getAllPhotos(function (allPhotos, photoReadFailed) {
      if (photoReadFailed) {
        alert('อ่านภาพที่บันทึกไว้ไม่ได้ ระบบจะไม่ส่งออกไฟล์ที่อาจขาดภาพ กรุณาตรวจพื้นที่เก็บข้อมูลของเบราว์เซอร์');
        return;
      }
      var photosByUnit = {};
      var photoUnits = {};
      var includedPhotoCount = 0;
      var currentUnits = {};
      for (var u = 0; u < pack.units.length; u++) currentUnits[pack.units[u].id] = pack.units[u];
      var skippedOld = 0;
      for (var p = 0; p < allPhotos.length; p++) {
        var ph = allPhotos[p];
        var currentPhotoUnit = currentUnits[ph.unitId];
        if (!currentPhotoUnit || (pack.branch && ph.branch !== pack.branch) ||
            Number(ph.geometryVersion) !== Number(currentPhotoUnit.gv) ||
            (currentPhotoUnit.gh && ph.geometryHash !== currentPhotoUnit.gh)) { skippedOld++; continue; }
        includedPhotoCount++;
        if (!photosByUnit[ph.unitId]) photosByUnit[ph.unitId] = [];
        photosByUnit[ph.unitId].push({
          filename: ph.filename,
          geometryVersion: ph.geometryVersion,
          geometryHash: ph.geometryHash || '',
          packId: ph.packId || '',
          seq: ph.seq,
          captureKind: ph.captureKind || '',
          takenAt: ph.takenAt,
          gpsLat: ph.gpsLat,
          gpsLng: ph.gpsLng,
          gpsAccuracyM: ph.gpsAccuracyM,
          locationSource: ph.locationSource || (ph.gpsLat != null && ph.gpsLng != null ? 'device_gps' : 'none'),
          pinLat: ph.pinLat != null ? ph.pinLat : null,
          pinLng: ph.pinLng != null ? ph.pinLng : null,
          _photoId: ph.id,
          originalSha256: ph.originalSha256,
          bytes: ph.bytes,
          mime: ph.mime
        });
        photoUnits[ph.unitId] = ph;
      }
      var keyMap = {};
      var sKeys = Object.keys(surveys);
      for (var i = 0; i < sKeys.length; i++) {
        var surveyUnit = currentUnits[sKeys[i]];
        if (surveyMatchesUnit(surveys[sKeys[i]], surveyUnit)) keyMap[sKeys[i]] = true;
        else skippedOld++;
      }
      var pKeys = Object.keys(photosByUnit);
      for (var j = 0; j < pKeys.length; j++) keyMap[pKeys[j]] = true;
      var allUnitIds = Object.keys(keyMap);
      if (!allUnitIds.length) {
        alert('ยังไม่มีรายการของชุดสำรวจปัจจุบันที่บันทึกหรือภาพถ่ายบนมือถือ');
        return;
      }
      if (skippedOld) alert('ข้ามผลสำรวจหรือภาพเก่าที่ไม่ตรงชุดปัจจุบัน ' + skippedOld + ' รายการ');
      var lastExpKey = 'road_mobile_last_export_v1_' + ((pack && pack.province) || 'p') + '_' + ((pack && pack.branch) || 'b');
      var lastExportIso = '';
      try { lastExportIso = localStorage.getItem(lastExpKey) || ''; } catch (e) {}
      var lastExportMs = lastExportIso ? Date.parse(lastExportIso) : NaN;
      var incrementalMode = false;
      // JSON imports replace a snapshot: always export complete current records and photos.
      var items = [];
      var exportedPhotoCount = 0;
      for (var k = 0; k < allUnitIds.length; k++) {
        var uid = allUnitIds[k];
        var sRec = surveys[uid];
        var unitPhotos = photosByUnit[uid] || [];
        if (incrementalMode && isFinite(lastExportMs)) {
          var sMs = sRec ? Date.parse(sRec.updatedAt || sRec.surveyedAt || '') : NaN;
          var filteredPhotos = [];
          for (var fp = 0; fp < unitPhotos.length; fp++) {
            var fMs = Date.parse(unitPhotos[fp].takenAt || '');
            if (!isFinite(fMs) || fMs > lastExportMs) filteredPhotos.push(unitPhotos[fp]);
          }
          var surveyChanged = isFinite(sMs) && sMs > lastExportMs;
          if (!surveyChanged && !filteredPhotos.length) continue;
          unitPhotos = filteredPhotos;
        }
        var base = sRec ? Object.assign({}, sRec) : {
          unitId: uid,
          geometryVersion: photoUnits[uid] ? photoUnits[uid].geometryVersion : null,
          geometryHash: photoUnits[uid] ? photoUnits[uid].geometryHash || '' : '',
          packId: photoUnits[uid] ? photoUnits[uid].packId || '' : '',
          surveyStatus: 'draft',
          code: photoUnits[uid] ? photoUnits[uid].code : '',
          name: photoUnits[uid] ? photoUnits[uid].name : '',
          reviewer: (function () { try { return localStorage.getItem(REVIEWER_KEY) || ''; } catch (e) { return ''; } })(),
          photosOnly: true,
          surveyedAt: new Date().toISOString()
        };
        base.f6Evidence = f6EvidenceDetails(base).evidence;
        base.f6EvidenceStatus = f6EvidenceDetails(base).status;
        base.f7Evidence = f7EvidenceDetails(base).evidence;
        base.f7EvidenceStatus = f7EvidenceDetails(base).status;
        base.code=currentUnits[uid].code || base.code || '';
        base.name=currentUnits[uid].name || base.name || '';
        base.deviceId = base.deviceId || getDeviceId();
        if (currentUnits[uid].photoBase) base.photoBase = currentUnits[uid].photoBase;
        if (unitPhotos.length) {
          base.photos = unitPhotos;
          exportedPhotoCount += unitPhotos.length;
        }
        items.push(base);
      }
      var exportNow = new Date().toISOString();
      var exportIdentity = nextExportIdentity();
      var payload = {
        format: 'road-field-results-v1',
        packType: (pack && pack.packType) || 'road_units',
        schemaVersion: 2,
        deviceId: getDeviceId(),
        exportId: exportIdentity.exportId,
        sourceRevision: exportIdentity.sourceRevision,
        exportMode: incrementalMode ? 'incremental' : 'full',
        packId: pack ? pack.packId || '' : '',
        packExportedAt: pack ? pack.exportedAt || '' : '',
        exportedAt: exportNow,
        province: pack ? pack.province : '',
        branch: pack ? pack.branch : '',
        count: items.length,
        photoCount: exportedPhotoCount,
        results: items
      };
      mobilePhotos.makePlan(payload).catch(function(e){alert('เตรียมชุดส่งออกไม่สำเร็จ: '+e.message);});
    });
  }

  mobilePhotos.restore();

  // Event bindings
  $('btn-gps-find').onclick = function () { closeToolsMenu(); requestGps(true); };
  $('btn-form-gps').onclick = function () { requestGps(false); };
  $('btn-map-bg').onclick = function () {
    mapBgMode = mapBgMode === 'sat' ? 'road' : (mapBgMode === 'road' ? 'plain' : 'sat');
    $('btn-map-bg').textContent = mapBgMode === 'sat' ? '🛰️ ดาวเทียม' : (mapBgMode === 'road' ? '🗺️ ถนน' : '⬜ พื้นเรียบ');
    drawOverviewMap();
    if (currentUnit && !$('view-form').hidden) drawMiniMap(currentUnit);
  };
  if (mapBgMode === 'plain') $('btn-map-bg').textContent = '⬜ พื้นเรียบ';
  window.addEventListener('offline', function () {
    mapBgMode = 'plain';
    $('btn-map-bg').textContent = '⬜ พื้นเรียบ';
    drawOverviewMap();
    if (currentUnit) drawMiniMap(currentUnit);
  });
  $('btn-map-me').onclick = function () {
    if(gpsFollow){setGpsFollow(false);return;}
    requestGps(true);
  };
  $('btn-map-center').onclick = function(){setGpsFollow(false);centerOverviewSelection();};
  $('btn-map-fit').onclick = function(){setGpsFollow(false);fitOverviewToBranch();};
  $('btn-map-zin').onclick = function () { ovView.zoom = Math.min(20, Math.round((clampZoom(ovView.zoom) + 0.5) * 2) / 2); drawOverviewMap(); };
  $('btn-map-zout').onclick = function () { ovView.zoom = Math.max(7, Math.round((clampZoom(ovView.zoom) - 0.5) * 2) / 2); drawOverviewMap(); };
  $('btn-map-pick-open').onclick = function () { if (ovPickedUnit) { try { activateMapUnit(ovPickedUnit); } catch(e) { alert(e.message); } } };

  // Touch & Mouse Pan + 2-Finger Pinch-to-Zoom + Tap-to-pick road on Overview Map
  (function () {
    function touchDist(t0, t1) {
      var dx = t1.clientX - t0.clientX;
      var dy = t1.clientY - t0.clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }
    function bindCanvasNav(canvas, getView, onRedraw, onTap) {
      if (!canvas) return;
      var drag = null;
      var pinch = null, pendingTap=null, tapTimer=null, suppressMouseUntil=0;
      function cancelPendingTap(){if(tapTimer)clearTimeout(tapTimer);tapTimer=null;pendingTap=null;}
      function zoomAt(p,step){
        var view=getView();if(!view)return;
        var oldZ=clampZoom(view.zoom),newZ=clampZoom(oldZ+step);
        if(newZ===oldZ)return;
        var w=canvas.clientWidth || canvas.width || 340,h=canvas.clientHeight || canvas.height || 240;
        var dx=p.x-w/2,dy=p.y-h/2,factor=Math.pow(2,newZ-oldZ);
        view.lng=worldXToLng((lngToWorldX(view.lng,oldZ)+dx)*factor-dx,newZ);
        view.lat=worldYToLat((latToWorldY(view.lat,oldZ)+dy)*factor-dy,newZ);view.zoom=newZ;
        if(canvas.id==='overview-map')setGpsFollow(false);
        onRedraw();
      }
      function commitTap(tap){
        if(!tap)return;
        if(tap.count===2)zoomAt(tap,1);else if(onTap)onTap(tap.x,tap.y);
      }
      function tapped(p){
        if(canvas.id==='mini-map' && pinDropMode){cancelPendingTap();if(onTap)onTap(p.x,p.y);return;}
        if(canvas.id==='aerial-canvas' && aerialEditSession && (aerialEditSession.mode==='pin' || aerialEditSession.drawMode==='tap')){cancelPendingTap();if(onTap)onTap(p.x,p.y);return;}
        var now=Date.now();
        if(pendingTap && now-pendingTap.at<=300 && Math.hypot(p.x-pendingTap.x,p.y-pendingTap.y)<=28){
          pendingTap.count++;pendingTap.at=now;pendingTap.x=p.x;pendingTap.y=p.y;
          if(pendingTap.count===3){var triple=pendingTap;cancelPendingTap();zoomAt(triple,-1);return;}
          if(tapTimer)clearTimeout(tapTimer);
        }else{
          if(pendingTap){var prior=pendingTap;cancelPendingTap();commitTap(prior);}
          pendingTap={x:p.x,y:p.y,at:now,count:1};
        }
        tapTimer=setTimeout(function(){var tap=pendingTap;pendingTap=null;tapTimer=null;commitTap(tap);},300);
      }
      function getPt(ev) {
        var rect = canvas.getBoundingClientRect();
        var src = ev.touches && ev.touches.length ? ev.touches[0] : (ev.changedTouches && ev.changedTouches.length ? ev.changedTouches[0] : ev);
        return { x: src.clientX - rect.left, y: src.clientY - rect.top };
      }
      canvas.addEventListener('touchstart', function (ev) {
        suppressMouseUntil=Date.now()+800;
        var view = getView();
        if (!view) return;
        if (ev.touches.length >= 2) {
          cancelPendingTap();
          if(canvas.id==='overview-map')setGpsFollow(false);
          drag = null;
          var rect = canvas.getBoundingClientRect();
          var mx = ((ev.touches[0].clientX + ev.touches[1].clientX) / 2) - rect.left;
          var my = ((ev.touches[0].clientY + ev.touches[1].clientY) / 2) - rect.top;
          var w = canvas.clientWidth || canvas.width || 340, h = canvas.clientHeight || canvas.height || 240;
          var sz = clampZoom(view.zoom);
          pinch = {
            dist: touchDist(ev.touches[0], ev.touches[1]),
            startZoom: sz,
            anchorLng: worldXToLng(lngToWorldX(view.lng, sz) + (mx - w / 2), sz),
            anchorLat: worldYToLat(latToWorldY(view.lat, sz) + (my - h / 2), sz)
          };
          return;
        }
        if (ev.touches.length === 1) {
          pinch = null;
          var p = getPt(ev);
          drag = { x: p.x, y: p.y, startX: p.x, startY: p.y, moved: false };
        }
      }, { passive: true });
      canvas.addEventListener('touchmove', function (ev) {
        var view = getView();
        if (!view) return;
        if (ev.touches.length === 2 && pinch) {
          ev.preventDefault();
          mapInteracting = true;
          var d = touchDist(ev.touches[0], ev.touches[1]);
          if (pinch.dist > 10 && d > 10) {
            var deltaZ = Math.log(d / pinch.dist) / Math.LN2;
            var nextZ = clampZoom(pinch.startZoom + deltaZ);
            var rect = canvas.getBoundingClientRect();
            var mx = ((ev.touches[0].clientX + ev.touches[1].clientX) / 2) - rect.left;
            var my = ((ev.touches[0].clientY + ev.touches[1].clientY) / 2) - rect.top;
            var w = canvas.clientWidth || canvas.width || 340, h = canvas.clientHeight || canvas.height || 240;
            view.zoom = nextZ;
            view.lng = worldXToLng(lngToWorldX(pinch.anchorLng, nextZ) - (mx - w / 2), nextZ);
            view.lat = worldYToLat(latToWorldY(pinch.anchorLat, nextZ) - (my - h / 2), nextZ);
            onRedraw();
          }
          return;
        }
        if (ev.touches.length === 1 && drag) {
          ev.preventDefault();
          var p = getPt(ev);
          var dx = p.x - drag.x;
          var dy = p.y - drag.y;
          if (Math.abs(p.x - drag.startX) > 6 || Math.abs(p.y - drag.startY) > 6) {drag.moved = true;mapInteracting = true;cancelPendingTap();if(canvas.id==='overview-map')setGpsFollow(false);}
          drag.x = p.x;
          drag.y = p.y;
          var zoom = clampZoom(view.zoom);
          view.lng = worldXToLng(lngToWorldX(view.lng, zoom) - dx, zoom);
          view.lat = worldYToLat(latToWorldY(view.lat, zoom) - dy, zoom);
          onRedraw();
        }
      }, { passive: false });
      canvas.addEventListener('touchend', function (ev) {
        if (pinch) {
          if (ev.touches.length < 2) {
            pinch = null;
            if (mapInteracting) { mapInteracting = false; onRedraw(); }
          }
          return;
        }
        if (!drag) return;
        var wasMoved = drag.moved;
        var p = getPt(ev);
        drag = null;
        if (mapInteracting) { mapInteracting = false; onRedraw(); }
        if (!wasMoved) tapped(p);
      }, { passive: true });
      canvas.addEventListener('touchcancel',function(){drag=null;pinch=null;cancelPendingTap();if(mapInteracting){mapInteracting=false;onRedraw();}});
      canvas.addEventListener('mousedown', function (ev) {
        if(Date.now()<suppressMouseUntil)return;
        var view = getView();
        if (!view) return;
        var p = getPt(ev);
        drag = { x: p.x, y: p.y, startX: p.x, startY: p.y, moved: false };
      });
      window.addEventListener('mousemove', function (ev) {
        if (!drag) return;
        var view = getView();
        if (!view) return;
        var p = getPt(ev);
        var dx = p.x - drag.x;
        var dy = p.y - drag.y;
        if (Math.abs(p.x - drag.startX) > 6 || Math.abs(p.y - drag.startY) > 6) { drag.moved = true; mapInteracting = true; }
        drag.x = p.x;
        drag.y = p.y;
        var zoom = clampZoom(view.zoom);
        view.lng = worldXToLng(lngToWorldX(view.lng, zoom) - dx, zoom);
        view.lat = worldYToLat(latToWorldY(view.lat, zoom) - dy, zoom);
        onRedraw();
      });
      window.addEventListener('mouseup', function (ev) {
        if (!drag) return;
        var wasMoved = drag.moved;
        var p = getPt(ev);
        drag = null;
        if (mapInteracting) { mapInteracting = false; onRedraw(); }
        if (!wasMoved && onTap) onTap(p.x, p.y);
      });
    }

    bindCanvasNav($('overview-map'), function () { return ovView; }, drawOverviewMap, function (x, y) {
      var hit = findUnitAtOverviewTap(x, y);
      if (hit) {
        ovPickedUnit = hit;
        $('map-pick-text').textContent = hit.sales ? ((hit.code || hit.id) + ' · ' + (hit.name || 'แปลงซื้อขาย')) : (hit.name || hit.id || 'ไม่ระบุชื่อ');
        $('map-pick-banner').hidden = false;
        drawOverviewMap();
      } else {
        clearOverviewSelection();
      }
    });
    bindCanvasNav($('mini-map'), function () { return miniView; }, function () {
      if (currentUnit) drawMiniMap(currentUnit, false);
    }, function (x, y) {
      if (!miniView || !pinDropMode) return;
      var canvas = $('mini-map');
      var w = canvas.width || canvas.clientWidth || 340;
      var h = canvas.height || canvas.clientHeight || 240;
      var zoom = clampZoom(miniView.zoom);
      var topLeftX = lngToWorldX(miniView.lng, zoom) - w / 2;
      var topLeftY = latToWorldY(miniView.lat, zoom) - h / 2;
      var lng = Number(worldXToLng(topLeftX + x, zoom).toFixed(6));
      var lat = Number(worldYToLat(topLeftY + y, zoom).toFixed(6));
      customPin = { lat: lat, lng: lng };
      pinDropMode = false;
      $('btn-mini-pin').textContent = '📌 ปักหมุดใหม่';
      $('mini-pin-text').textContent = '📌 ปักหมุดแล้ว: ' + lat.toFixed(5) + ', ' + lng.toFixed(5) + ' (กดนำทาง / Street View ด้านบนได้เลย)';
      $('mini-pin-banner').hidden = false;
      $('btn-open-gmaps').href = 'https://www.google.com/maps/dir/?api=1&destination=' + lat + ',' + lng + '&travelmode=driving';
      $('btn-open-gmaps').hidden = false;
      $('btn-open-sv').href = 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + lat + ',' + lng;
      $('btn-open-sv').hidden = false;
      if (currentUnit) drawMiniMap(currentUnit, false);
    });
    $('btn-mini-pin').onclick = function () {
      pinDropMode = !pinDropMode;
      $('btn-mini-pin').textContent = pinDropMode ? '📌 แตะจุดบนแผนที่…' : '📌 ปักหมุดเอง';
      $('mini-pin-text').textContent = 'แตะตรงจุดใดก็ได้บนแผนที่เพื่อปักหมุดสีแดง';
      $('mini-pin-banner').hidden = !pinDropMode && !customPin;
    };
    $('btn-mini-pin-clear').onclick = function () {
      customPin = null;
      pinDropMode = false;
      $('btn-mini-pin').textContent = '📌 ปักหมุดเอง';
      $('mini-pin-banner').hidden = true;
      if (currentUnit && currentUnit.c && currentUnit.c.length >= 2) {
        $('btn-open-gmaps').href = 'https://www.google.com/maps/dir/?api=1&destination=' + currentUnit.c[1] + ',' + currentUnit.c[0] + '&travelmode=driving';
        $('btn-open-sv').href = 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + currentUnit.c[1] + ',' + currentUnit.c[0];
      }
      if (currentUnit) drawMiniMap(currentUnit, false);
    };
    $('btn-mini-center').onclick = function () { if (currentUnit) drawMiniMap(currentUnit, true); };
    $('btn-mini-zin').onclick = function () { if (miniView) { miniView.zoom = Math.min(20, Math.round((clampZoom(miniView.zoom) + 0.5) * 2) / 2); if (currentUnit) drawMiniMap(currentUnit, false); } };
    $('btn-mini-zout').onclick = function () { if (miniView) { miniView.zoom = Math.max(7, Math.round((clampZoom(miniView.zoom) - 0.5) * 2) / 2); if (currentUnit) drawMiniMap(currentUnit, false); } };

    // Full-screen clean aerial capture (Google Earth style, 100% free)
    var aerialView = null;
    var aerialShowRoads = true;
    var aerialShowSales = true;
    var aerialShowGrid = true;
    var aerialShowExcludedCats = { a: false, w: false, o: false };
    var aerialShowGps = true;
    var lastAerialRenderHadMap = false;
    function renderAerialNow(fitUnit, captureCanvas) {
      var displayCanvas = $('aerial-canvas');
      var canvas = captureCanvas || displayCanvas;
      if (!canvas || !canvas.getContext || (!currentUnit && !aerialEditSession)) return;
      var w = displayCanvas.clientWidth || window.innerWidth || 360;
      var h = displayCanvas.clientHeight || window.innerHeight || 640;
      var dpr = Math.max(2, Math.min(3, window.devicePixelRatio || 2));
      var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
      if (fitUnit || !aerialView) {
        if (aerialEditSession) {
          var tg = aerialEditSession.tempGeom;
          if (tg && tg.type === 'Point') {
            aerialView = { lat: tg.coordinates[1], lng: tg.coordinates[0], zoom: 18 };
          } else if (tg && tg.type === 'LineString' && tg.coordinates.length) {
            var sMinLat = Infinity, sMinLng = Infinity, sMaxLat = -Infinity, sMaxLng = -Infinity;
            for (var si = 0; si < tg.coordinates.length; si++) {
              var sp = tg.coordinates[si];
              if (sp[1] < sMinLat) sMinLat = sp[1]; if (sp[1] > sMaxLat) sMaxLat = sp[1];
              if (sp[0] < sMinLng) sMinLng = sp[0]; if (sp[0] > sMaxLng) sMaxLng = sp[0];
            }
            var sz = tg.coordinates.length >= 2 ? fitZoomForBbox({ clientWidth: w, clientHeight: h }, sMinLat, sMinLng, sMaxLat, sMaxLng, 18.5) : 18;
            aerialView = { lat: (sMinLat + sMaxLat) / 2, lng: (sMinLng + sMaxLng) / 2, zoom: sz };
          } else if (aerialEditSession.disc && aerialEditSession.disc.passbyLat != null && aerialEditSession.disc.passbyLng != null) {
            aerialView = { lat: aerialEditSession.disc.passbyLat, lng: aerialEditSession.disc.passbyLng, zoom: 18 };
          } else if (gpsPos) {
            aerialView = { lat: gpsPos.lat, lng: gpsPos.lng, zoom: 18 };
          } else {
            aerialView = { lat: ovView.lat, lng: ovView.lng, zoom: Math.max(16, ovView.zoom) };
          }
        } else {
          var b = currentUnit.bbox;
          if (b && b.length === 4) {
            var z = fitZoomForBbox({ clientWidth: w, clientHeight: h }, b[0], b[1], b[2], b[3], 19);
            aerialView = { lat: (b[0] + b[2]) / 2, lng: (b[1] + b[3]) / 2, zoom: z };
          } else if (currentUnit.c && currentUnit.c.length === 2) {
            aerialView = { lat: currentUnit.c[1], lng: currentUnit.c[0], zoom: 18 };
          } else if (gpsPos) {
            aerialView = { lat: gpsPos.lat, lng: gpsPos.lng, zoom: 18 };
          } else {
            aerialView = { lat: ovView.lat, lng: ovView.lng, zoom: Math.max(16, ovView.zoom) };
          }
        }
      }
      var ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var zoom = clampZoom(aerialView.zoom);
      var scale = Math.pow(2, zoom);
      var cx = lngToWorldX(aerialView.lng, zoom);
      var cy = latToWorldY(aerialView.lat, zoom);
      var topLeftX = cx - w / 2;
      var topLeftY = cy - h / 2;
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      var tileZ = Math.max(7, Math.min(20, mapInteracting ? Math.round(zoom) : Math.ceil(zoom)));
      var tilePx = 256 * Math.pow(2, zoom - tileZ);
      var drawSz = Math.ceil(tilePx) + 1;
      var maxTile = Math.pow(2, tileZ);
      var tx0 = Math.floor(topLeftX / tilePx), tx1 = Math.floor((topLeftX + w) / tilePx);
      var ty0 = Math.floor(topLeftY / tilePx), ty1 = Math.floor((topLeftY + h) / tilePx);
      var drewMap = false;
      for (var tx = tx0; tx <= tx1; tx++) {
        for (var ty = ty0; ty <= ty1; ty++) {
          if (ty < 0 || ty >= maxTile) continue;
          var wxTile = ((tx % maxTile) + maxTile) % maxTile;
          var dxTile = Math.floor(tx * tilePx - topLeftX);
          var dyTile = Math.floor(ty * tilePx - topLeftY);
          var tile = getMapTile('sat_hd', tileZ, wxTile, ty, function () { if ($('aerial-modal') && !$('aerial-modal').hidden) renderAerialNow(false); });
          if (tile.loaded) {
            ctx.drawImage(tile.img, dxTile, dyTile, drawSz, drawSz);
            drewMap = true;
          } else {
            for (var d = 1; d <= 3 && tileZ - d >= 7; d++) {
              var sub = 1 << d;
              var pz = tileZ - d;
              var pTile = tileCache['sat_hd/' + pz + '/' + Math.floor(wxTile / sub) + '/' + Math.floor(ty / sub)];
              if (pTile && pTile.loaded) {
                var iw = pTile.img.naturalWidth || pTile.img.width || 256;
                var ih = pTile.img.naturalHeight || pTile.img.height || 256;
                var sw = iw / sub, sh = ih / sub;
                ctx.drawImage(pTile.img, (wxTile % sub) * sw, (ty % sub) * sh, sw, sh, dxTile, dyTile, drawSz, drawSz);
                drewMap = true;
                break;
              }
            }
          }
        }
      }
      lastAerialRenderHadMap = drewMap;
      // Surrounding context layers (roads & other parcels, batched for speed)
      var viewWest = worldXToLng(topLeftX - 32, zoom);
      var viewEast = worldXToLng(topLeftX + w + 32, zoom);
      var viewNorth = worldYToLat(topLeftY - 32, zoom);
      var viewSouth = worldYToLat(topLeftY + h + 32, zoom);
      if (aerialShowGrid) {
        drawMobileGrid4000(ctx, scale, topLeftX, topLeftY, viewWest, viewEast, viewNorth, viewSouth, true);
      }
      drawMobileExcludedUnits(ctx, zoom, scale, topLeftX, topLeftY, w, h, viewWest, viewEast, viewNorth, viewSouth, aerialShowExcludedCats);
      var ctxPacks = [pack, companionPack].filter(function (p) { return p && Array.isArray(p.units); });
      var drawHalo = zoom >= 14;
      for (var pi = 0; pi < ctxPacks.length; pi++) {
        var cp = ctxPacks[pi];
        var isSalesLayer = salesPack(cp);
        if (isSalesLayer && !aerialShowSales) continue;
        if (!isSalesLayer && !aerialShowRoads) continue;
        ctx.beginPath();
        var hasAny = false;
        for (var ui = 0; ui < cp.units.length; ui++) {
          var u = cp.units[ui];
          if (u.id === currentUnit.id) continue;
          if (!u.bbox || u.bbox[3] < viewWest || u.bbox[1] > viewEast || u.bbox[2] < viewSouth || u.bbox[0] > viewNorth) continue;
          var uRings = projectedUnitRings(u);
          for (var uri = 0; uri < uRings.length; uri++) {
            var ur = uRings[uri];
            if (ur.length < 2) continue;
            hasAny = true;
            ctx.moveTo(ur[0][0] * scale - topLeftX, ur[0][1] * scale - topLeftY);
            for (var uk = 1; uk < ur.length; uk++) ctx.lineTo(ur[uk][0] * scale - topLeftX, ur[uk][1] * scale - topLeftY);
            ctx.closePath();
          }
        }
        if (hasAny) {
          ctx.fillStyle = isSalesLayer ? 'rgba(103, 232, 249, 0.16)' : 'rgba(250, 204, 21, 0.15)';
          ctx.fill('evenodd');
          if (drawHalo) {
            ctx.lineWidth = 3.2;
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
            ctx.stroke();
          }
          ctx.lineWidth = drawHalo ? 2 : 1.5;
          ctx.strokeStyle = isSalesLayer ? '#67e8f9' : '#facc15';
          ctx.stroke();
        }
      }
      // Highlight selected unit/parcel in bright red + white halo so it stands out from all neighbors
      var hRings = projectedUnitRings(currentUnit);
      for (var ri = 0; ri < hRings.length; ri++) {
        var r = hRings[ri];
        if (r.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(r[0][0] * scale - topLeftX, r[0][1] * scale - topLeftY);
        for (var k = 1; k < r.length; k++) ctx.lineTo(r[k][0] * scale - topLeftX, r[k][1] * scale - topLeftY);
        ctx.closePath();
        ctx.fillStyle = 'rgba(255, 59, 48, 0.24)';
        ctx.fill();
        ctx.lineWidth = 8;
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.stroke();
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#ff3b30';
        ctx.stroke();
      }
      if (aerialEditSession) {
        var edDisc = aerialEditSession.disc;
        var edGeom = aerialEditSession.tempGeom;
        if (edDisc && edDisc.passbyLat != null && edDisc.passbyLng != null) {
          var p0x = lngToWorldX(edDisc.passbyLng, zoom) - topLeftX;
          var p0y = latToWorldY(edDisc.passbyLat, zoom) - topLeftY;
          ctx.beginPath(); ctx.arc(p0x, p0y, 7, 0, Math.PI * 2);
          ctx.fillStyle = '#f59e0b'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
          if (edGeom && edGeom.type === 'Point') {
            var p1x = lngToWorldX(edGeom.coordinates[0], zoom) - topLeftX;
            var p1y = latToWorldY(edGeom.coordinates[1], zoom) - topLeftY;
            ctx.save(); ctx.setLineDash([5, 5]); ctx.beginPath(); ctx.moveTo(p0x, p0y); ctx.lineTo(p1x, p1y);
            ctx.lineWidth = 2; ctx.strokeStyle = '#fde047'; ctx.stroke(); ctx.restore();
          }
        }
        if (edGeom) {
          drawDiscoveriesOnCtx(ctx, zoom, topLeftX, topLeftY, w, h, { geometry: edGeom });
          if (edGeom.type === 'LineString') {
            for (var evi = 0; evi < edGeom.coordinates.length; evi++) {
              var evx = lngToWorldX(edGeom.coordinates[evi][0], zoom) - topLeftX;
              var evy = latToWorldY(edGeom.coordinates[evi][1], zoom) - topLeftY;
              ctx.beginPath(); ctx.arc(evx, evy, 5, 0, Math.PI * 2);
              ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#be185d'; ctx.stroke();
            }
          }
        }
      } else if (currentUnit && currentUnit._isDiscovery) {
        drawDiscoveriesOnCtx(ctx, zoom, topLeftX, topLeftY, w, h, currentUnit._discovery);
      }
      // Officer live GPS position marker (so Point A / Point B along long roads is clearly visible in capture)
      if (aerialShowGps && gpsPos) {
        var gx = lngToWorldX(gpsPos.lng, zoom) - topLeftX;
        var gy = latToWorldY(gpsPos.lat, zoom) - topLeftY;
        if (gx >= -24 && gx <= w + 24 && gy >= -24 && gy <= h + 24) {
          ctx.beginPath();
          ctx.arc(gx, gy, 18, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(37, 99, 235, 0.28)';
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(96, 165, 250, 0.9)';
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(gx, gy, 7.5, 0, Math.PI * 2);
          ctx.fillStyle = '#2563eb';
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        }
      }
    }
    function openAerialModal(editOpts) {
      if (!currentUnit && !editOpts) return;
      if (!$('aerial-modal')) return;
      aerialEditSession = editOpts || null;
      var isEdit = Boolean(aerialEditSession);
      var isSalesTarget = Boolean((currentUnit && currentUnit.sales) || salesPack(pack));
      aerialShowRoads = true;
      aerialShowSales = isEdit ? true : isSalesTarget;
      aerialShowGrid = activeGrid4000().length > 0;
      aerialShowExcludedCats = Object.assign({}, showExcludedCats);
      aerialShowGps = showGpsLayer;
      var exC = excludedCatCounts();
      if ($('aerial-layer-roads')) $('aerial-layer-roads').checked = aerialShowRoads;
      if ($('aerial-layer-sales')) $('aerial-layer-sales').checked = aerialShowSales;
      if ($('aerial-layer-grid-wrap')) $('aerial-layer-grid-wrap').hidden = activeGrid4000().length === 0;
      if ($('aerial-layer-grid')) $('aerial-layer-grid').checked = aerialShowGrid;
      if ($('aerial-layer-ex-a-wrap')) $('aerial-layer-ex-a-wrap').hidden = exC.a === 0;
      if ($('aerial-layer-ex-w-wrap')) $('aerial-layer-ex-w-wrap').hidden = exC.w === 0;
      if ($('aerial-layer-ex-o-wrap')) $('aerial-layer-ex-o-wrap').hidden = exC.o === 0;
      if ($('aerial-layer-ex-a')) $('aerial-layer-ex-a').checked = aerialShowExcludedCats.a;
      if ($('aerial-layer-ex-w')) $('aerial-layer-ex-w').checked = aerialShowExcludedCats.w;
      if ($('aerial-layer-ex-o')) $('aerial-layer-ex-o').checked = aerialShowExcludedCats.o;
      if ($('aerial-layer-gps')) $('aerial-layer-gps').checked = aerialShowGps;
      if ($('aerial-save-dl-wrap')) $('aerial-save-dl-wrap').hidden = isEdit;
      if ($('aerial-road-tools')) $('aerial-road-tools').hidden = !(isEdit && aerialEditSession.mode === 'road');
      if ($('btn-aerial-capture')) $('btn-aerial-capture').hidden = isEdit;
      if ($('btn-aerial-gpspin')) $('btn-aerial-gpspin').hidden = !(isEdit && aerialEditSession.mode === 'pin');
      if ($('btn-aerial-disc-done')) $('btn-aerial-disc-done').hidden = !isEdit;
      var aerialSaveDlKey = 'road_mobile_aerial_dl_v1';
      var aerialSaveDl = false;
      try {
        var savedDlPref = localStorage.getItem(aerialSaveDlKey);
        if (savedDlPref === '1' || savedDlPref === '0') aerialSaveDl = savedDlPref === '1';
      } catch (e) {}
      if ($('aerial-save-dl')) {
        $('aerial-save-dl').checked = aerialSaveDl;
        $('aerial-save-dl').onchange = function () {
          aerialSaveDl = this.checked;
          if ($('photo-save-dl')) $('photo-save-dl').checked = aerialSaveDl;
          try { localStorage.setItem(aerialSaveDlKey, aerialSaveDl ? '1' : '0'); } catch (e) {}
        };
      }
      aerialView = null;
      $('aerial-modal').hidden = false;
      if (isEdit && typeof aerialEditSession.onRefreshToast === 'function') {
        aerialEditSession.onRefreshToast();
      } else if ($('aerial-toast')) {
        $('aerial-toast').textContent = ((currentUnit && (currentUnit.code || currentUnit.id)) || '') + ' · จัดมุมแล้วกดแคป';
        $('aerial-toast').hidden = false;
      }
      renderAerialNow(true);
    }
    function closeAerialModal() {
      if (aerialEditSession && typeof aerialEditSession.onClose === 'function') aerialEditSession.onClose();
      aerialEditSession = null;
      if ($('aerial-modal')) $('aerial-modal').hidden = true;
    }
    redrawAerialIfOpen = function () {
      if ($('aerial-modal') && !$('aerial-modal').hidden) renderAerialNow(false);
    };
    if ($('aerial-layer-roads')) $('aerial-layer-roads').onchange = function () { aerialShowRoads = this.checked; renderAerialNow(false); };
    if ($('aerial-layer-sales')) $('aerial-layer-sales').onchange = function () { aerialShowSales = this.checked; renderAerialNow(false); };
    if ($('aerial-layer-grid')) $('aerial-layer-grid').onchange = function () { aerialShowGrid = this.checked; renderAerialNow(false); };
    if ($('aerial-layer-ex-a')) $('aerial-layer-ex-a').onchange = function () { aerialShowExcludedCats.a = this.checked; renderAerialNow(false); };
    if ($('aerial-layer-ex-w')) $('aerial-layer-ex-w').onchange = function () { aerialShowExcludedCats.w = this.checked; renderAerialNow(false); };
    if ($('aerial-layer-ex-o')) $('aerial-layer-ex-o').onchange = function () { aerialShowExcludedCats.o = this.checked; renderAerialNow(false); };
    if ($('aerial-layer-gps')) $('aerial-layer-gps').onchange = function () { aerialShowGps = this.checked; renderAerialNow(false); };
    function aerialXYToLngLat(x, y) {
      var canvas = $('aerial-canvas');
      if (!canvas || !aerialView) return null;
      var w = canvas.clientWidth || window.innerWidth || 360;
      var h = canvas.clientHeight || window.innerHeight || 640;
      var zoom = clampZoom(aerialView.zoom);
      var topLeftX = lngToWorldX(aerialView.lng, zoom) - w / 2;
      var topLeftY = latToWorldY(aerialView.lat, zoom) - h / 2;
      return [worldXToLng(topLeftX + x, zoom), worldYToLat(topLeftY + y, zoom)];
    }
    // Freehand drawing interceptor on #aerial-canvas (ONLY active in road + freehand mode with 1 finger; 2-finger pinch still zooms!)
    (function () {
      var ac = $('aerial-canvas');
      if (!ac) return;
      var drawing = false;
      function clientToPt(clientX, clientY) {
        var r = ac.getBoundingClientRect();
        return aerialXYToLngLat(clientX - r.left, clientY - r.top);
      }
      function isFreeRoad() { return Boolean(aerialEditSession && aerialEditSession.mode === 'road' && aerialEditSession.drawMode === 'free'); }
      ac.addEventListener('touchstart', function (ev) {
        if (!isFreeRoad() || ev.touches.length !== 1) { drawing = false; return; }
        ev.preventDefault(); ev.stopImmediatePropagation();
        drawing = true;
        var pt = clientToPt(ev.touches[0].clientX, ev.touches[0].clientY);
        if (pt && aerialEditSession.onFreePoint) aerialEditSession.onFreePoint(pt, true);
      }, { passive: false, capture: true });
      ac.addEventListener('touchmove', function (ev) {
        if (!drawing || !isFreeRoad() || ev.touches.length !== 1) { drawing = false; return; }
        ev.preventDefault(); ev.stopImmediatePropagation();
        var pt = clientToPt(ev.touches[0].clientX, ev.touches[0].clientY);
        if (pt && aerialEditSession.onFreePoint) aerialEditSession.onFreePoint(pt, false);
      }, { passive: false, capture: true });
      ac.addEventListener('touchend', function (ev) {
        if (!drawing) return;
        drawing = false;
        if (aerialEditSession && aerialEditSession.onFreeEnd) aerialEditSession.onFreeEnd();
      }, { capture: true });
      ac.addEventListener('mousedown', function (ev) {
        if (!isFreeRoad() || ev.button !== 0) return;
        ev.preventDefault(); ev.stopImmediatePropagation();
        drawing = true;
        var pt = clientToPt(ev.clientX, ev.clientY);
        if (pt && aerialEditSession.onFreePoint) aerialEditSession.onFreePoint(pt, true);
      }, true);
      window.addEventListener('mousemove', function (ev) {
        if (!drawing || !isFreeRoad()) return;
        var pt = clientToPt(ev.clientX, ev.clientY);
        if (pt && aerialEditSession.onFreePoint) aerialEditSession.onFreePoint(pt, false);
      });
      window.addEventListener('mouseup', function () {
        if (!drawing) return;
        drawing = false;
        if (aerialEditSession && aerialEditSession.onFreeEnd) aerialEditSession.onFreeEnd();
      });
    })();
    bindCanvasNav($('aerial-canvas'), function () { return aerialView; }, function () { renderAerialNow(false); }, function (x, y) {
      if (!aerialEditSession || !aerialEditSession.onTapLngLat) return;
      var pt = aerialXYToLngLat(x, y);
      if (pt) aerialEditSession.onTapLngLat(pt);
    });
    if ($('btn-open-aerial')) $('btn-open-aerial').onclick = function () { openAerialModal(null); };
    if ($('btn-open-aerial-2')) $('btn-open-aerial-2').onclick = function () { openAerialModal(null); };
    openAerialModalRef = function () { openAerialModal(null); };
    openAerialEditRef = function (opts) { openAerialModal(opts); };
    closeAerialModalRef = closeAerialModal;
    if ($('btn-aerial-close')) $('btn-aerial-close').onclick = closeAerialModal;
    if ($('btn-aerial-center')) $('btn-aerial-center').onclick = function () { renderAerialNow(true); };
    if ($('btn-aerial-me')) $('btn-aerial-me').onclick = function () {
      if (gpsPos) {
        aerialView = { lat: gpsPos.lat, lng: gpsPos.lng, zoom: Math.max(17, Math.min(19, Math.round((aerialView && aerialView.zoom) || 18))) };
        renderAerialNow(false);
      } else {
        requestGps(false);
        if ($('aerial-toast')) { $('aerial-toast').textContent = 'กำลังจับสัญญาณ GPS… กด 🎯 อีกครั้งเมื่อพบตำแหน่ง'; $('aerial-toast').hidden = false; }
      }
    };
    if ($('btn-aerial-zin')) $('btn-aerial-zin').onclick = function () { if (aerialView) { aerialView.zoom = Math.min(20, Math.round((clampZoom(aerialView.zoom) + 0.5) * 2) / 2); renderAerialNow(false); } };
    if ($('btn-aerial-zout')) $('btn-aerial-zout').onclick = function () { if (aerialView) { aerialView.zoom = Math.max(7, Math.round((clampZoom(aerialView.zoom) - 0.5) * 2) / 2); renderAerialNow(false); } };
    var AERIAL_CAPTURE_LABEL = '📸 แคปภาพถ่ายทางอากาศ (มีแผนที่)';
    if ($('btn-aerial-capture')) $('btn-aerial-capture').onclick = function () {
      var capBtn = $('btn-aerial-capture');
      var canvas = $('aerial-canvas');
      if (!canvas || !currentUnit) return;
      capBtn.disabled = true;
      capBtn.textContent = 'กำลังรอแผนที่และบันทึกภาพ…';
      // RULE: aerial evidence photos must always include the Google basemap.
      renderAerialNow(false);
      if (!lastAerialRenderHadMap) {
        capBtn.disabled = false; capBtn.textContent = AERIAL_CAPTURE_LABEL;
        alert('ภาพถ่ายทางอากาศต้องมีแผนที่ Google กรุณารอให้แผนที่โหลดสักครู่แล้วกดบันทึกอีกครั้ง');
        return;
      }
      try {
        canvas.toBlob(function (blob) {
          if (!blob) {
            capBtn.disabled = false; capBtn.textContent = AERIAL_CAPTURE_LABEL;
            alert('สร้างไฟล์ภาพถ่ายทางอากาศไม่สำเร็จ กรุณาลองใหม่');
            return;
          }
          mobilePhotos.saveCapturedBlob(blob, { suffixTag: 'ภาพถ่ายทางอากาศ', captureKind: 'aerial' }).then(function (rec) {
            capBtn.disabled = false; capBtn.textContent = AERIAL_CAPTURE_LABEL;
            if ($('aerial-save-dl') && $('aerial-save-dl').checked) {
              try {
                var dlUrl = URL.createObjectURL(blob);
                var dlA = document.createElement('a');
                dlA.href = dlUrl;
                dlA.download = rec.filename || 'aerial.jpg';
                document.body.appendChild(dlA);
                dlA.click();
                dlA.remove();
                setTimeout(function () { try { URL.revokeObjectURL(dlUrl); } catch (e) {} }, 2500);
              } catch (e) {}
            }
            if ($('aerial-toast')) { $('aerial-toast').textContent = '✓ บันทึกแล้ว: ' + rec.filename; $('aerial-toast').hidden = false; }
            refreshDiscoveryPhotoGrid();
            setTimeout(closeAerialModal, 700);
          }).catch(function (err) {
            capBtn.disabled = false; capBtn.textContent = AERIAL_CAPTURE_LABEL;
            alert('บันทึกภาพทางอากาศไม่สำเร็จ: ' + err.message);
          });
        }, 'image/jpeg', 0.95);
      } catch (e) {
        capBtn.disabled = false; capBtn.textContent = AERIAL_CAPTURE_LABEL;
        alert('ไม่สามารถแคปภาพได้: ' + e.message);
      }
    };
  })();
  function syncLayerControlsUi() {
    if ($('layer-roads')) $('layer-roads').checked = showRoadLayer;
    if ($('mini-layer-roads')) $('mini-layer-roads').checked = showRoadLayer;
    if ($('layer-sales')) $('layer-sales').checked = showSalesLayer;
    if ($('mini-layer-sales')) $('mini-layer-sales').checked = showSalesLayer;
    if ($('layer-grid')) $('layer-grid').checked = showGridLayer;
    if ($('mini-layer-grid')) $('mini-layer-grid').checked = showGridLayer;
    if ($('layer-gps')) $('layer-gps').checked = showGpsLayer;
    if ($('mini-layer-gps')) $('mini-layer-gps').checked = showGpsLayer;
    ['a', 'w', 'o'].forEach(function (cat) {
      if ($('layer-ex-' + cat)) $('layer-ex-' + cat).checked = Boolean(showExcludedCats[cat]);
      if ($('mini-layer-ex-' + cat)) $('mini-layer-ex-' + cat).checked = Boolean(showExcludedCats[cat]);
    });
  }
  function redrawBothMaps() {
    drawOverviewMap();
    if (currentUnit && !$('view-form').hidden) drawMiniMap(currentUnit, false);
  }
  function bindLayerPair(mainId, miniId, setter) {
    var onToggle = function () { setter(this.checked); syncLayerControlsUi(); redrawBothMaps(); };
    if ($(mainId)) $(mainId).onchange = onToggle;
    if ($(miniId)) $(miniId).onchange = onToggle;
  }
  bindLayerPair('layer-roads', 'mini-layer-roads', function (v) { showRoadLayer = v; ovPickedUnit = null; $('map-pick-banner').hidden = true; });
  bindLayerPair('layer-sales', 'mini-layer-sales', function (v) { showSalesLayer = v; ovPickedUnit = null; $('map-pick-banner').hidden = true; });
  bindLayerPair('layer-grid', 'mini-layer-grid', function (v) { showGridLayer = v; });
  bindLayerPair('layer-gps', 'mini-layer-gps', function (v) { showGpsLayer = v; });
  ['a', 'w', 'o'].forEach(function (cat) {
    bindLayerPair('layer-ex-' + cat, 'mini-layer-ex-' + cat, function (v) { showExcludedCats[cat] = v; });
  });
  $('switch-survey-kind').onclick = function() {
    if (!companionPack) return;
    var view = Object.assign({}, ovView);
    try { setPack(companionPack, true); } catch(e) { alert(e.message); return; }
    ovView = view;
    refreshPhotoCounts(function() { renderList(); drawOverviewMap(); });
  };
  if ($('btn-kind-road')) $('btn-kind-road').onclick = function () { if (companionPack && isSalesPack()) $('switch-survey-kind').onclick(); };
  if ($('btn-kind-sales')) $('btn-kind-sales').onclick = function () { if (companionPack && !isSalesPack()) $('switch-survey-kind').onclick(); };
  function closeToolsMenu() { $('mobile-tools-menu').removeAttribute('open'); }
  if ($('btn-app-refresh')) $('btn-app-refresh').onclick = function () {
    if (mobilePhotos.isBusy() || localBackupBusy || gdriveBusy) {
      alert('กรุณารอให้งานบันทึกภาพหรือสำรองข้อมูลเสร็จก่อนรีเฟรช');
      return;
    }
    if (!flushAutoSave()) { alert('ยังบันทึกข้อมูลไม่สำเร็จ กรุณาบันทึกให้สำเร็จก่อนรีเฟรช'); return; }
    var btn = $('btn-app-refresh');
    if (btn) { btn.disabled = true; btn.textContent = '⏳'; }
    var doReload = function () { window.location.reload(); };
    if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
      Promise.race([
        navigator.serviceWorker.getRegistration().then(function (reg) { return reg ? reg.update() : null; }).catch(function () {}),
        new Promise(function (resolve) { setTimeout(resolve, 600); })
      ]).then(doReload, doReload);
    } else {
      doReload();
    }
  };
  $('mobile-tools-menu').onclick = function(ev) { if(ev.target === this) closeToolsMenu(); };
  window.addEventListener('keydown',function(ev){ if(ev.key === 'Escape') { closeToolsMenu(); if ($('backup-reminder-bar')) $('backup-reminder-bar').hidden = true; } });
  $('btn-export-top').onclick = function() { closeToolsMenu(); exportResultsJson(); };
  function backupKey() {
    return 'road_mobile_last_backup_v1_' + ((pack && pack.branch) || 'default');
  }
  function markBackupDoneNow() {
    try { localStorage.setItem(backupKey(), new Date().toISOString()); } catch (e) {}
    refreshBackupReminder();
  }
  function refreshBackupReminder() {
    var bar = $('backup-reminder-bar');
    var badge = $('backup-head-badge');
    var badgeCount = $('backup-head-count');
    var txt = $('backup-reminder-text');
    var st = $('backup-status-text');
    if (!pack || !pack.units) {
      if (bar) bar.hidden = true;
      if (badge) badge.hidden = true;
      return;
    }
    var lastIso = '';
    try { lastIso = localStorage.getItem(backupKey()) || ''; } catch (e) {}
    var lastMs = lastIso ? Date.parse(lastIso) : 0;
    var allRecs = Object.assign({}, companionSurveyCache || {}, surveys || {}, getDiscoveriesSnapshot());
    var totalSaved = 0, unsaved = 0;
    for (var id in allRecs) {
      var r = allRecs[id];
      if (!r || typeof r !== 'object') continue;
      totalSaved++;
      var rMs = Date.parse(r.updatedAt || r.surveyedAt || r.createdAt || '') || 0;
      if (!lastMs || rMs > lastMs) unsaved++;
    }
    var minsSince = lastMs ? Math.floor((Date.now() - lastMs) / 60000) : 9999;
    if (st) {
      var lastLabel = lastIso ? ('สำรองล่าสุด ' + new Date(lastIso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })) : 'ยังไม่เคยสำรองออกนอกเครื่อง';
      st.textContent = lastLabel + ' · บันทึกไว้ ' + totalSaved + ' รายการ' + (unsaved > 0 ? (' (ใหม่ ' + unsaved + ')') : ' (ครบแล้ว)');
    }
    var shouldWarn = unsaved >= 3 || (unsaved >= 1 && minsSince >= 60);
    if (badge) {
      badge.hidden = !shouldWarn;
      if (badgeCount) badgeCount.textContent = String(unsaved);
    }
    if (txt && shouldWarn) {
      txt.textContent = '⚠️ มีงานใหม่ ' + unsaved + ' รายการยังไม่ได้สำรองออกนอกเบราว์เซอร์';
    }
    if (!shouldWarn && bar) bar.hidden = true;
  }
  function buildBackupJsonFile(quiet) {
    if (!flushAutoSave()) { if (!quiet) alert('ยังบันทึกฟอร์มปัจจุบันไม่สำเร็จ กรุณาตรวจข้อมูลก่อนสำรอง'); return null; }
    if (!pack || !pack.units) { if (!quiet) alert('ยังไม่ได้โหลดไฟล์ข้อมูลสาขา'); return null; }
    var allRecs = Object.assign({}, companionSurveyCache || {}, surveys || {});
    var allDiscs = getDiscoveriesSnapshot();
    var count = Object.keys(allRecs).length;
    var discCount = Object.keys(allDiscs).length;
    if (!count && !discCount) { if (!quiet) alert('ยังไม่มีข้อมูลผลสำรวจให้สำรอง'); return null; }
    var now = new Date();
    var pad2 = function (n) { return String(n).padStart(2, '0'); };
    var stamp = now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) + '-' + pad2(now.getHours()) + pad2(now.getMinutes());
    var branch = (pack && pack.branch) || 'branch';
    var filename = 'survey-backup-' + branch + '-' + stamp + '.json';
    var payload = {
      format: 'mobile-survey-backup-v1',
      province: (pack && pack.province) || '',
      branch: branch,
      deviceId: getDeviceId(),
      reviewer: (function () { try { return localStorage.getItem(REVIEWER_KEY) || ''; } catch (e) { return ''; } })(),
      exportedAt: now.toISOString(),
      recordCount: count,
      surveys: allRecs
    };
    if (discCount) payload.discoveries = allDiscs;
    return { filename: filename, json: JSON.stringify(payload), count: count + discCount };
  }
  function downloadBackupJson() {
    return mobileBackup.prepare().catch(function(e){alert('เตรียม ZIP สำรองไม่สำเร็จ: '+e.message);});
  }
  function shareBackupJson() {
    return downloadBackupJson();
  }
  function restoreBackupJsonText(text) {
    if (!pack || !pack.units) { alert('กรุณาโหลดไฟล์ข้อมูลสาขา (.json) ก่อนกู้คืนผลสำรวจ'); return false; }
    var data;
    try { data = JSON.parse(String(text || '')); } catch (e) { alert('อ่านไฟล์สำรองไม่ได้: ไม่ใช่ไฟล์ JSON ที่ถูกต้อง'); return false; }
    if (!data || typeof data !== 'object') { alert('รูปแบบไฟล์สำรองไม่ถูกต้อง'); return false; }
    var fileBranch = String(data.branch || '').trim();
    var curBranch = String((pack && pack.branch) || '').trim();
    if (fileBranch && curBranch && fileBranch !== curBranch) {
      alert('รหัสสาขาไม่ตรงกัน (ไฟล์สำรอง ' + fileBranch + ' / ชุดปัจจุบัน ' + curBranch + ') ยกเลิกการกู้คืนเพื่อป้องกันข้อมูลปนกัน');
      return false;
    }
    var incoming = {};
    if (data.format === 'mobile-survey-backup-v1' && data.surveys && typeof data.surveys === 'object' && !Array.isArray(data.surveys)) {
      incoming = data.surveys;
    } else if (Array.isArray(data.results)) {
      for (var rIdx = 0; rIdx < data.results.length; rIdx++) {
        var rIt = data.results[rIdx];
        var rId = rIt && (rIt.unitId || rIt.parcelId || rIt.id);
        if (rId) incoming[rId] = rIt;
      }
    } else if (Array.isArray(data.items)) {
      for (var i = 0; i < data.items.length; i++) {
        var it = data.items[i];
        var id = it && (it.unitId || it.parcelId || it.id);
        if (id) incoming[id] = it;
      }
    } else {
      alert('ไฟล์นี้ไม่ใช่ไฟล์สำรองหรือไฟล์ผลสำรวจของระบบ');
      return false;
    }
    if (!window.confirm('กู้คืนผลสำรวจจาก JSON ใช่หรือไม่?\\n\\nรายการเดิมที่ตรงกันอาจถูกแทนที่ถาวรโดยไม่มีการสำรอง รายการที่ใหม่กว่าในเครื่องจะคงอยู่')) return null;
    var restored = 0, skippedNewer = 0, unmatched = 0;
    var previousSurveys = surveys; surveys = Object.assign({},surveys);
    for (var uid in incoming) {
      var rec = incoming[uid];
      var match=findPackUnitById(uid);
      if (!rec || typeof rec !== 'object' || !match || !surveyMatchesUnit(rec,match.unit)) { unmatched++; continue; }
      var cur = surveys[uid];
      var curTs = cur ? Date.parse(cur.updatedAt || cur.surveyedAt || '') : NaN;
      var recTs = Date.parse(rec.updatedAt || rec.surveyedAt || '');
      if (!cur || !Number.isFinite(curTs) || (Number.isFinite(recTs) && recTs >= curTs)) {
        var restoredRec = Object.assign({}, rec);
        if (restoredRec.deviceId && !restoredRec.originDeviceId) restoredRec.originDeviceId = restoredRec.deviceId;
        surveys[uid] = restoredRec;
        restored++;
      } else {
        skippedNewer++;
      }
    }
    var restoredDiscs = (data.discoveries && typeof data.discoveries === 'object' && !Array.isArray(data.discoveries))
      ? mergeRestoredDiscoveries(data.discoveries) : 0;
    if (restored > 0 || restoredDiscs > 0) {
      if (restored > 0 && !persistSurveys()) { surveys=previousSurveys; alert('บันทึกข้อมูลที่กู้คืนไม่สำเร็จ อาจมีพื้นที่ไม่พอ'); return false; }
      loadSurveys();
      reloadDiscoveries();
      vectorCacheRev++;
      renderList();
      drawOverviewMap();
    }
    alert('กู้คืนผลสำรวจ ' + restored + ' รายการ' + (restoredDiscs ? ' · พบใหม่ ' + restoredDiscs + ' รายการ' : '') + (skippedNewer ? ' · คงงานในเครื่องที่ใหม่กว่า '+skippedNewer+' รายการ' : '') + (unmatched ? ' · ข้ามรายการที่ไม่ตรงชุดงานหรือรุ่นแนวเขต '+unmatched+' รายการ' : ''));
    return {restored:restored,restoredDiscoveries:restoredDiscs,skippedNewer:skippedNewer,unmatched:unmatched};
  }
  if ($('btn-backup-dl')) $('btn-backup-dl').onclick = function () { closeToolsMenu(); return downloadBackupJson(); };
  if ($('btn-backup-share')) $('btn-backup-share').onclick = function () { closeToolsMenu(); return shareBackupJson(); };
  if ($('backup-head-badge')) $('backup-head-badge').onclick = function () {
    refreshBackupReminder();
    if ($('backup-reminder-bar')) $('backup-reminder-bar').hidden = false;
  };
  if ($('btn-remind-dl')) $('btn-remind-dl').onclick = function () {
    if ($('backup-reminder-bar')) $('backup-reminder-bar').hidden = true;
    return downloadBackupJson();
  };
  if ($('btn-remind-share')) $('btn-remind-share').onclick = function () {
    if ($('backup-reminder-bar')) $('backup-reminder-bar').hidden = true;
    return shareBackupJson();
  };
  var closeBackupModal = function () { if ($('backup-reminder-bar')) $('backup-reminder-bar').hidden = true; };
  if ($('btn-backup-dismiss')) $('btn-backup-dismiss').onclick = closeBackupModal;
  if ($('btn-backup-later')) $('btn-backup-later').onclick = closeBackupModal;
  if ($('backup-reminder-bar')) $('backup-reminder-bar').onclick = function (ev) { if (ev.target === this) closeBackupModal(); };
  if ($('btn-restore-json')) $('btn-restore-json').onclick = function () { if ($('restore-results-input')) $('restore-results-input').click(); };
  function matchUnitForFilename(filename, folderHint) {
    var fname = String(filename || '').normalize('NFC').trim();
    var fhint = String(folderHint || '').normalize('NFC').trim();
    var packs = [pack, companionPack].filter(function (p) { return p && Array.isArray(p.units); });
    var best = null, bestLen = 0;
    for (var pi = 0; pi < packs.length; pi++) {
      var p = packs[pi];
      for (var ui = 0; ui < p.units.length; ui++) {
        var u = p.units[ui];
        if (!u) continue;
        var keys = [];
        if (u.photoBase) keys.push(String(u.photoBase));
        if (u.code && u.name) {
          var rawFull = String(u.code) + '_' + String(u.name);
          keys.push(rawFull);
          try { keys.push(fieldBundleTools.component(rawFull)); } catch (e) {}
          keys.push(rawFull.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80));
        }
        if (u.code) keys.push(String(u.code));
        if (u.id) keys.push(String(u.id));
        for (var ki = 0; ki < keys.length; ki++) {
          var k = keys[ki].normalize('NFC').trim();
          if (!k || k.length <= bestLen) continue;
          if (fname === k || fname.indexOf(k + '_') === 0 || fname.indexOf(k + '.') === 0 ||
              fhint === k || fhint.indexOf(k + '_') === 0) {
            best = { unit: u, pack: p };
            bestLen = k.length;
          }
        }
      }
    }
    return best;
  }
  if ($('btn-restore-photos')) $('btn-restore-photos').onclick = function () {
    if (!pack || !pack.units) { alert('กรุณาโหลดไฟล์ข้อมูลสาขา (.json) ก่อนกู้คืนภาพ'); return; }
    if ($('restore-photos-input')) $('restore-photos-input').click();
  };
  if ($('restore-photos-input')) $('restore-photos-input').onchange = async function (ev) {
    var fs = Array.from((ev.target && ev.target.files) || []);
    ev.target.value = '';
    if (!fs.length || !pack || !pack.units) return;
    closeToolsMenu();
    try {
      var existing = await mobilePhotos.catalog();
      var existSet = new Set(existing.map(function (p) { return (p.unitId || '') + '|' + (p.filename || ''); }));
      var okCount = 0, skipDup = 0, unmatched = 0;
      for (var i = 0; i < fs.length; i++) {
        var f = fs[i];
        var m = matchUnitForFilename(f.name, '');
        if (!m) { unmatched++; continue; }
        var key = m.unit.id + '|' + f.name;
        if (existSet.has(key)) { skipDup++; continue; }
        await mobilePhotos.restorePhotoBlob(m.unit, m.pack, f, f.name);
        existSet.add(key);
        okCount++;
      }
      refreshPhotoCounts(function () { renderList(); drawOverviewMap(); if (currentUnit) renderUnitPhotos(currentUnit.id); });
      alert('✓ กู้คืนภาพเข้าแอปสำเร็จ ' + okCount + ' ภาพ' + (skipDup ? (' (ข้ามภาพซ้ำ ' + skipDup + ')') : '') + (unmatched ? (' (จับคู่ชื่อหน่วย/แปลงไม่ได้ ' + unmatched + ' ภาพ)') : ''));
    } catch (e) {
      alert('กู้คืนภาพไม่สำเร็จ: ' + (e && e.message ? e.message : e));
    }
  };
  if ($('restore-results-input')) $('restore-results-input').onchange = async function (ev) {
    var files = Array.from(ev.target && ev.target.files || []);
    ev.target.value = '';
    if (!files.length) return;
    closeToolsMenu();
    if (files.some(function(f){return /\.zip$/i.test(f.name) || f.type==='application/zip';})) {
      try { if(files.some(function(f){return !/\.zip$/i.test(f.name) && f.type!=='application/zip';}))throw Error('กรุณาเลือกเฉพาะ ZIP จากรอบสำรองเดียวกันให้ครบทุกชุด');await mobileBackup.restore(files); }
      catch(e){alert('กู้คืน ZIP ไม่สำเร็จ: '+e.message);}return;
    }
    if(files.length!==1){alert('JSON รุ่นเก่าให้กู้คืนครั้งละหนึ่งไฟล์ ภาพต้องเลือกกู้คืนแยก');return;}
    var f=files[0];
    var reader = new FileReader();
    reader.onload = function () { restoreBackupJsonText(reader.result); };
    reader.onerror = function () { alert('อ่านไฟล์สำรองไม่สำเร็จ'); };
    reader.readAsText(f);
  };

  // Phase 2: Optional Google Drive Auto-Sync (drive.file scope — officer's own Drive, idle-aware zero-lag queue)
  var GDRIVE_CLIENT_ID = '417405781462-1pb0b91fvhpd0bdldubgq2rsdgi9nf9i.apps.googleusercontent.com';
  var GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
  var GDRIVE_AUTO_PHOTO_KEY = 'road_mobile_gdrive_auto_photos_v1';
  var GDRIVE_SYNCED_PHOTOS_KEY = 'road_mobile_gdrive_synced_photos_v1';
  var GDRIVE_RESTORE_PENDING_KEY = 'road_mobile_gdrive_restore_pending_v1';
  var gdriveToken = '';
  var gdriveTokenExp = 0;
  var gdriveTokenClient = null;
  var gdriveGisPromise = null;
  var gdriveFolderCache = Object.create(null);
  var gdriveJsonDirty = false;
  var gdriveJsonRevision = 0;
  var gdriveAccountId = '';
  var gdriveBusy = false;
  var gdriveAutoPhotos = true;
  var gdriveIdleTimer = null;
  try {
    var savedAutoPh = localStorage.getItem(GDRIVE_AUTO_PHOTO_KEY);
    if (savedAutoPh === '0') gdriveAutoPhotos = false;
  } catch (e) {}
  if ($('gdrive-auto-photos')) {
    $('gdrive-auto-photos').checked = gdriveAutoPhotos;
    $('gdrive-auto-photos').onchange = function () {
      gdriveAutoPhotos = this.checked;
      try { localStorage.setItem(GDRIVE_AUTO_PHOTO_KEY, gdriveAutoPhotos ? '1' : '0'); } catch (e) {}
    };
  }
  function setGdriveStatus(msg) {
    if ($('gdrive-status-text')) $('gdrive-status-text').textContent = msg;
    var connected = Boolean(gdriveToken && Date.now() < gdriveTokenExp - 30000);
    if ($('btn-gdrive-connect')) $('btn-gdrive-connect').textContent = connected ? '✓ เชื่อมต่อ Drive แล้ว' : '☁️ เชื่อมต่อ Google Drive';
    if ($('btn-gdrive-sync')) $('btn-gdrive-sync').hidden = !connected;
    if ($('btn-gdrive-disconnect')) $('btn-gdrive-disconnect').hidden = !connected;
  }
  function pendingGdriveRestore() {
    try {
      var value = localStorage.getItem(GDRIVE_RESTORE_PENDING_KEY);
      return value ? JSON.parse(value) : null;
    } catch (e) { return { invalid: true }; }
  }
  function beginGdriveRestore(branch, accountId, fileId) {
    var pending = pendingGdriveRestore();
    if (pending) {
      if (pending.invalid || pending.branch !== branch || pending.accountId !== accountId || !pending.fileId) {
        throw new Error('มีงานกู้คืน Drive ค้างจากอีกบัญชีหรือสาขา กรุณากลับไปกู้คืนด้วยบัญชีและสาขาเดิม');
      }
      return pending.fileId;
    }
    if (!fileId) throw new Error('ไม่พบไฟล์ข้อมูลผลสำรวจสำหรับเริ่มกู้คืน');
    localStorage.setItem(GDRIVE_RESTORE_PENDING_KEY, JSON.stringify({ branch: branch, accountId: accountId, fileId: fileId, startedAt: new Date().toISOString() }));
    return fileId;
  }
  function finishGdriveRestore() {
    localStorage.removeItem(GDRIVE_RESTORE_PENDING_KEY);
  }
  function getSyncedPhotoMap() {
    if (!gdriveAccountId || !pack || !pack.branch) return {};
    try { return JSON.parse(localStorage.getItem(gdrivePhotoStateKey()) || '{}') || {}; } catch (e) { return {}; }
  }
  function gdrivePhotoStateKey() {
    return GDRIVE_SYNCED_PHOTOS_KEY + ':v2:' + gdriveAccountId + ':' + (pack && pack.branch || '');
  }
  function markPhotoSynced(photoId, fileId) {
    if (!fileId) throw new Error('ยังยืนยันไฟล์บน Drive ไม่ได้ จึงไม่ทำเครื่องหมายว่าส่งภาพแล้ว');
    try {
      var m = getSyncedPhotoMap();
      m[photoId] = { fileId: fileId, at: Date.now() };
      localStorage.setItem(gdrivePhotoStateKey(), JSON.stringify(m));
    } catch (e) { throw new Error('บันทึกสถานะส่งภาพไม่สำเร็จ กรุณาตรวจพื้นที่เก็บข้อมูล'); }
  }
  async function reconcileDeletedDrivePhotos() {
    gdriveFolderCache = Object.create(null);
    var stateKey = gdrivePhotoStateKey();
    var synced = getSyncedPhotoMap();
    var keys = Object.keys(synced);
    if (!keys.length) return 0;
    var liveIds = new Set();
    var pageToken = '';
    for (var pg = 0; pg < 10; pg++) {
      var url = "https://www.googleapis.com/drive/v3/files?q=" + encodeURIComponent("trashed=false and mimeType!='application/vnd.google-apps.folder'") + "&fields=nextPageToken,files(id)&pageSize=1000" + (pageToken ? ("&pageToken=" + encodeURIComponent(pageToken)) : "");
      var res = await gdriveFetch(url);
      var data = await res.json();
      var files = (data && Array.isArray(data.files)) ? data.files : [];
      for (var i = 0; i < files.length; i++) if (files[i] && files[i].id) liveIds.add(files[i].id);
      pageToken = data && data.nextPageToken ? data.nextPageToken : '';
      if (!pageToken) break;
    }
    if (pageToken) throw new Error('ตรวจรายการ Drive ยังไม่ครบ กรุณาลองใหม่ โดยยังไม่เปลี่ยนสถานะภาพ');
    if (stateKey !== gdrivePhotoStateKey()) throw new Error('บัญชีหรือสาขาเปลี่ยนระหว่างตรวจ Drive กรุณาเริ่มใหม่');
    var removed = 0;
    for (var k = 0; k < keys.length; k++) {
      var rec = synced[keys[k]];
      var fid = rec && typeof rec === 'object' ? rec.fileId : '';
      if (!fid || !liveIds.has(fid)) {
        delete synced[keys[k]];
        removed++;
      }
    }
    if (removed > 0) {
      localStorage.setItem(stateKey, JSON.stringify(synced));
    }
    return removed;
  }
  function loadGoogleGis() {
    if (typeof window !== 'undefined' && window.google && window.google.accounts && window.google.accounts.oauth2) {
      return Promise.resolve();
    }
    if (gdriveGisPromise) return gdriveGisPromise;
    gdriveGisPromise = new Promise(function (resolve, reject) {
      if (typeof document === 'undefined' || !document.head) { reject(new Error('เบราว์เซอร์ไม่รองรับ')); return; }
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { gdriveGisPromise = null; reject(new Error('โหลด Google Sign-In ไม่สำเร็จ (ตรวจอินเทอร์เน็ต)')); };
      document.head.appendChild(s);
    });
    return gdriveGisPromise;
  }
  function requestGdriveToken(interactive) {
    if (gdriveToken && Date.now() < gdriveTokenExp - 60000) return Promise.resolve(gdriveToken);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.reject(new Error('ไม่มีอินเทอร์เน็ต'));
    return loadGoogleGis().then(function () {
      return new Promise(function (resolve, reject) {
        if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
          reject(new Error('Google Sign-In ไม่พร้อมใช้งาน'));
          return;
        }
        gdriveTokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: GDRIVE_CLIENT_ID,
          scope: GDRIVE_SCOPE,
          callback: async function (resp) {
            if (resp && resp.access_token) {
              try {
                var accountResponse = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(permissionId)', { headers: { Authorization: 'Bearer ' + resp.access_token } });
                if (!accountResponse.ok) throw new Error('ยืนยันบัญชี Drive ไม่สำเร็จ');
                var account = await accountResponse.json();
                if (!account.user || !account.user.permissionId) throw new Error('ไม่พบตัวระบุบัญชี Drive');
                gdriveAccountId = account.user.permissionId;
                gdriveFolderCache = Object.create(null);
              gdriveToken = resp.access_token;
              gdriveTokenExp = Date.now() + (Number(resp.expires_in || 3600) * 1000);
              setGdriveStatus('✓ เชื่อมต่อ Google Drive แล้ว พร้อมซิงก์เบื้องหลัง');
              startGdriveIdleLoop();
              resolve(gdriveToken);
              } catch (error) { gdriveToken = ''; gdriveTokenExp = 0; gdriveAccountId = ''; reject(error); }
            } else {
              reject(new Error((resp && (resp.error_description || resp.error)) || 'ไม่ได้รับสิทธิ์ Google Drive'));
            }
          },
          error_callback: function (err) {
            reject(new Error((err && (err.message || err.type)) || 'ยกเลิกการเชื่อมต่อ Google Drive'));
          }
        });
        gdriveTokenClient.requestAccessToken({ prompt: interactive ? 'select_account' : '' });
      });
    });
  }
  async function gdriveFetch(url, opts) {
    var token = await requestGdriveToken(false);
    var headers = Object.assign({}, (opts && opts.headers) || {}, { Authorization: 'Bearer ' + token });
    var options = Object.assign({}, opts || {}, { headers: headers });
    if (!options.signal) {
      // A stalled request used to keep gdriveBusy=true forever and block backup/restore
      // until the app was restarted. Bound every call; large photo uploads get 2 minutes.
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        options.signal = AbortSignal.timeout(120000);
      } else if (typeof AbortController === 'function') {
        var controller = new AbortController();
        setTimeout(function () { controller.abort(); }, 120000);
        options.signal = controller.signal;
      }
    }
    var res;
    try { res = await fetch(url, options); }
    catch (error) {
      if (error && (error.name === 'AbortError' || error.name === 'TimeoutError')) throw new Error('Google Drive ตอบช้าเกิน 2 นาที กรุณาลองใหม่เมื่อสัญญาณดี');
      throw error;
    }
    if (res.status === 401) {
      gdriveToken = '';
      gdriveTokenExp = 0;
      setGdriveStatus('🔑 สิทธิ์ Google Drive หมดอายุ (1 ชม.) กดปุ่มเชื่อมต่ออีกครั้งเพื่อซิงก์ต่อ');
      throw new Error('สิทธิ์ Google Drive หมดอายุ กรุณากดเชื่อมต่อใหม่');
    }
    if (!res.ok) throw new Error('Google Drive ตอบกลับ ' + res.status);
    return res;
  }
  async function ensureGdriveFolder(name, parentId) {
    var cacheKey = (parentId || 'root') + '/' + name;
    if (gdriveFolderCache[cacheKey]) return gdriveFolderCache[cacheKey];
    var q = "mimeType='application/vnd.google-apps.folder' and trashed=false and name='" + String(name).replace(/'/g, "\\'") + "'" + (parentId ? (" and '" + parentId + "' in parents") : " and 'root' in parents");
    var res = await gdriveFetch('https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) + '&fields=files(id,name)&pageSize=1');
    var data = await res.json();
    if (data && data.files && data.files.length) {
      gdriveFolderCache[cacheKey] = data.files[0].id;
      return data.files[0].id;
    }
    var meta = { name: name, mimeType: 'application/vnd.google-apps.folder' };
    if (parentId) meta.parents = [parentId];
    var createRes = await gdriveFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(meta)
    });
    var created = await createRes.json();
    gdriveFolderCache[cacheKey] = created.id;
    return created.id;
  }
  async function syncJsonToGdrive() {
    if (!pack || !pack.branch) return false;
    var branch = pack.branch, revision = gdriveJsonRevision;
    var built = buildBackupJsonFile(true);
    if (!flushAutoSave()) throw new Error('ฟอร์มยังบันทึกไม่สำเร็จ จึงยังไม่สำรองข้อมูลเก่าทับไฟล์บน Drive');
    var activePack=pack;
    var photoMetadata=await mobilePhotos.catalog();
    if(pack!==activePack) throw new Error('ชุดงานเปลี่ยนระหว่างเตรียมสำรอง กรุณาเริ่มใหม่');
    if(!built && !photoMetadata.length) { gdriveJsonDirty=false; return false; }
    if(!built) built={json:JSON.stringify({format:'mobile-survey-backup-v1',branch:branch,province:pack.province||'',recordCount:0,surveys:{},exportedAt:new Date().toISOString()})};
    var backupPayload=JSON.parse(built.json);
    // Only list photos that already have an upload receipt. A manifest that points at
    // a photo not yet on Drive makes the newest backup unrestorable.
    var receipts=getSyncedPhotoMap();
    backupPayload.photoMetadata=photoMetadata.filter(function(ph){
      if(!receipts[ph.id]) return false;
      if(ph.branch!==branch) return false;
      var match=findPackUnitById(ph.unitId);
      if(match) return Number(ph.geometryVersion)===Number(match.unit.gv) && (!ph.geometryHash || ph.geometryHash===match.unit.gh);
      return Boolean(typeof findDiscoveryById==='function' && findDiscoveryById(ph.unitId));
    });
    built.json=JSON.stringify(backupPayload);
    var rootId = await ensureGdriveFolder('RoadSurvey_Backup', null);
    var branchId = await ensureGdriveFolder(String(branch), rootId);
    var device = getDeviceId();
    if (device === 'dev-local') throw new Error('ระบุเครื่องนี้ไม่ได้ ระบบยังไม่เขียนทับ JSON บน Drive');
    var fileName = 'survey-backup-' + branch + '-' + device + '.json';
    var q = "trashed=false and name='" + fileName.replace(/'/g, "\\'") + "' and '" + branchId + "' in parents";
    var findRes = await gdriveFetch('https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) + '&fields=files(id)&pageSize=1');
    var found = await findRes.json();
    var blob = new Blob([built.json], { type: 'application/json;charset=utf-8' });
    if (found && found.files && found.files.length) {
      await gdriveFetch('https://www.googleapis.com/upload/drive/v3/files/' + found.files[0].id + '?uploadType=media', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json;charset=utf-8' },
        body: blob
      });
    } else {
      var form = new FormData();
      form.append('metadata', new Blob([JSON.stringify({ name: fileName, parents: [branchId], appProperties: { surveyBackup: 'device-json' } })], { type: 'application/json' }));
      form.append('file', blob);
      await gdriveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body: form });
    }
    if (pack && pack.branch === branch && revision === gdriveJsonRevision) gdriveJsonDirty = false;
    return true;
  }
  function findPackUnitById(uid) {
    var packs = [pack, companionPack];
    for (var pi = 0; pi < packs.length; pi++) {
      var p = packs[pi];
      if (!p || !Array.isArray(p.units)) continue;
      for (var ui = 0; ui < p.units.length; ui++) {
        if (p.units[ui] && p.units[ui].id === uid) return { unit: p.units[ui], pack: p, isSales: Boolean(p.units[ui].sales || salesPack(p)) };
      }
    }
    return null;
  }
  async function syncOnePhotoToGdrive() {
    if (!pack || !pack.branch || !mobilePhotos || typeof mobilePhotos.catalog !== 'function') return { uploaded: false, remaining: 0 };
    var activePack = pack;
    var all = await mobilePhotos.catalog();
    if (pack !== activePack) throw new Error('ชุดงานเปลี่ยนระหว่างส่งภาพ กรุณาเริ่มส่งใหม่');
    var synced = getSyncedPhotoMap();
    var pending = [];
    for (var i = 0; i < all.length; i++) {
      var photo = all[i], match = photo && photo.unitId ? findPackUnitById(photo.unitId) : null;
      var discMatch = !match && photo && photo.unitId && typeof findDiscoveryById === 'function' ? findDiscoveryById(photo.unitId) : null;
      if (photo && (match || discMatch) && !photo.branch) throw new Error('ภาพเก่าไม่มีรหัสสาขา กรุณาตรวจและส่งออกภาพด้วยตนเองก่อนแจ้งว่าสำรองครบ');
      if (photo && photo.id && !synced[photo.id] && photo.branch === activePack.branch) {
        if (match && photo.geometryVersion === match.unit.gv && (!photo.geometryHash || photo.geometryHash === match.unit.gh)) pending.push(photo);
        else if (discMatch) pending.push(photo);
      }
    }
    if (!pending.length) return { uploaded: false, remaining: 0 };
    var item = pending[0];
    var blob = await mobilePhotos.original(item.id);
    if (!blob) throw new Error('ไม่พบต้นฉบับภาพ ' + (item.filename || item.id) + ' — ยังไม่ได้ส่งภาพนี้');
    var rootId = await ensureGdriveFolder('RoadSurvey_Backup', null);
    var branchId = await ensureGdriveFolder(String(activePack.branch), rootId);
    var photosId = await ensureGdriveFolder('photos', branchId);
    var hit = item.unitId ? findPackUnitById(item.unitId) : null;
    var discHit = !hit && item.unitId && typeof findDiscoveryById === 'function' ? findDiscoveryById(item.unitId) : null;
    var fname = item.filename || (item.id + '.jpg');
    var looksSales = hit ? hit.isSales : (!discHit && /^\d+_\d+_\d+/.test(fname));
    var typeFolderName = discHit ? 'พบใหม่หน้างาน' : (looksSales ? 'แปลงซื้อขาย' : 'หน่วยที่ดิน');
    var typeId = await ensureGdriveFolder(typeFolderName, photosId);
    var unitRaw = discHit
      ? discHit.unit.id
      : (hit && hit.unit
        ? (hit.isSales ? (hit.unit.code || hit.unit.id) : ((hit.unit.code || '') + (hit.unit.name ? '_' + hit.unit.name : '') || hit.unit.id))
        : String(item.unitId || fname.replace(/_(ภาพถ่ายทางอากาศ|\d+).*$/i, '') || 'อื่นๆ'));
    var unitFolderName = String(unitRaw).replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'อื่นๆ';
    var targetFolderId = await ensureGdriveFolder(unitFolderName, typeId);
    var form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({ name: fname, parents: [targetFolderId] })], { type: 'application/json' }));
    form.append('file', blob);
    if (pack !== activePack) throw new Error('ชุดงานเปลี่ยนระหว่างส่งภาพ กรุณาเริ่มส่งใหม่');
    var upRes = await gdriveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body: form });
    var upData = await upRes.json().catch(function () { return {}; });
    if (pack !== activePack) throw new Error('ส่งภาพแล้วแต่ชุดงานเปลี่ยน กรุณาตรวจ Drive ก่อนส่งซ้ำ');
    markPhotoSynced(item.id, (upData && upData.id) || '');
    // The JSON manifest must be rewritten to include this newly uploaded photo.
    if (typeof scheduleGdriveJsonSync === 'function') scheduleGdriveJsonSync();
    return { uploaded: true, remaining: pending.length - 1 };
  }
  function isMapIdleForPhotoSync() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    if (mapInteracting || activeTileLoads > 0) return false;
    if (Date.now() - lastMapInteractAt < 4000) return false;
    if ($('aerial-modal') && !$('aerial-modal').hidden) return false;
    return true;
  }
  async function runGdriveSyncPass(forceAllPhotos) {
    if (packImportBusy) return;
    if (gdriveBusy || !gdriveToken || Date.now() >= gdriveTokenExp - 30000) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    gdriveBusy = true;
    var syncPack = pack;
    try {
      var uploadedAny = false;
      if (forceAllPhotos) {
        setGdriveStatus('☁️ กำลังตรวจเช็กภาพที่ขาดหายใน Google Drive…');
        await reconcileDeletedDrivePhotos();
        if (pack !== syncPack) throw new Error('ชุดงานเปลี่ยนระหว่างสำรอง กรุณาเริ่มส่งใหม่');
        var guard = 0, st;
        while (guard++ < 500) {
          st = await syncOnePhotoToGdrive();
          if (pack !== syncPack) throw new Error('ชุดงานเปลี่ยนระหว่างสำรอง กรุณาเริ่มส่งใหม่');
          if (st.uploaded) uploadedAny = true;
          if (!st.uploaded && st.remaining === 0) break;
          setGdriveStatus('☁️ กำลังส่งภาพขึ้น Drive… เหลือ ' + st.remaining + ' ภาพ');
        }
        // Photos first, manifest last: the JSON never references a photo that is not
        // on Drive yet, and a run interrupted before this point leaves the previous
        // (complete) manifest untouched.
        if (gdriveJsonDirty || uploadedAny || st.uploaded) {
          setGdriveStatus('☁️ กำลังซิงก์ข้อมูลผลสำรวจ (.json)…');
          await syncJsonToGdrive();
          if (pack !== syncPack) throw new Error('ชุดงานเปลี่ยนระหว่างสำรอง กรุณาเริ่มส่งใหม่');
        }
        if (pack !== syncPack) throw new Error('ชุดงานเปลี่ยนระหว่างสำรอง กรุณาเริ่มส่งใหม่');
        if (st && st.remaining > 0) setGdriveStatus('⏳ ส่งรอบนี้แล้ว ยังเหลือ ' + st.remaining + ' ภาพ กดส่งต่อหรือรอส่งเบื้องหลัง');
        else if (gdriveJsonDirty) setGdriveStatus('⏳ ส่งภาพแล้ว แต่มีข้อมูลที่แก้ระหว่างส่ง กำลังรอส่งข้อมูลล่าสุด');
        else { markBackupDoneNow(); setGdriveStatus('✓ สำรองข้อมูลและภาพของชุดงานปัจจุบันแล้ว (' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ')'); }
      } else if (gdriveAutoPhotos && isMapIdleForPhotoSync()) {
        var r = await syncOnePhotoToGdrive();
        if (r.remaining > 0) setGdriveStatus('⏳ ซิงก์ภาพเบื้องหลังตอนแผนที่ว่าง · เหลือ ' + r.remaining + ' ภาพ');
        else if (gdriveJsonDirty) setGdriveStatus('⏳ รอส่งข้อมูลล่าสุดที่แก้ระหว่างส่งภาพ');
        else { markBackupDoneNow(); setGdriveStatus('✓ สำรองข้อมูลและภาพของชุดงานปัจจุบันแล้ว (' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ')'); }
      } else if (gdriveJsonDirty) {
        setGdriveStatus('☁️ กำลังซิงก์ข้อมูลผลสำรวจ (.json)…');
        await syncJsonToGdrive();
        setGdriveStatus('✓ ซิงก์ข้อมูล .json แล้ว (' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ')');
      } else {
        setGdriveStatus('✓ ข้อมูล .json เป็นรุ่นล่าสุดอยู่แล้ว');
      }
    } catch (e) {
      setGdriveStatus('⚠️ ซิงก์ไม่สำเร็จ: ' + (e && e.message ? e.message : 'ลองใหม่เมื่อมีเน็ต'));
    } finally {
      gdriveBusy = false;
    }
  }
  function scheduleGdriveJsonSync() {
    gdriveJsonRevision++;
    gdriveJsonDirty = true;
    if (gdriveToken && Date.now() < gdriveTokenExp - 30000) {
      setTimeout(function () { runGdriveSyncPass(false); }, 1800);
    }
  }
  function startGdriveIdleLoop() {
    if (gdriveIdleTimer) return;
    gdriveIdleTimer = setInterval(function () {
      if (!gdriveToken || Date.now() >= gdriveTokenExp - 30000) return;
      if (gdriveJsonDirty || (gdriveAutoPhotos && isMapIdleForPhotoSync())) {
        runGdriveSyncPass(false);
      }
    }, 6000);
  }
  if ($('btn-gdrive-connect')) $('btn-gdrive-connect').onclick = function () {
    setGdriveStatus('กำลังเปิดหน้าล็อกอิน Google Drive…');
    requestGdriveToken(true).then(function () {
      gdriveJsonDirty = true;
      runGdriveSyncPass(false);
    }).catch(function (e) {
      setGdriveStatus('ยังไม่ได้เชื่อมต่อ: ' + (e && e.message ? e.message : ''));
    });
  };
  if ($('btn-gdrive-sync')) $('btn-gdrive-sync').onclick = function () {
    gdriveJsonDirty = true;
    runGdriveSyncPass(true);
  };
  if ($('btn-gdrive-disconnect')) $('btn-gdrive-disconnect').onclick = function () {
    if (gdriveBusy) { setGdriveStatus('กรุณารอให้การส่งรอบนี้เสร็จก่อนตัดการเชื่อมต่อ'); return; }
    gdriveToken = '';
    gdriveAccountId = '';
    gdriveTokenExp = 0;
    gdriveFolderCache = Object.create(null);
    setGdriveStatus('ตัดการเชื่อมต่อ Google Drive แล้ว (ข้อมูลในเครื่องยังอยู่ครบ)');
  };
  async function listGdriveChildren(parentId) {
    var out = [];
    var pageToken = '';
    for (var pg = 0; pg < 10; pg++) {
      var q = "trashed=false and '" + parentId + "' in parents";
      var url = 'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) + '&fields=nextPageToken,files(id,name,mimeType,modifiedTime)&pageSize=1000' + (pageToken ? ('&pageToken=' + encodeURIComponent(pageToken)) : '');
      var res = await gdriveFetch(url);
      var data = await res.json();
      var fs = (data && Array.isArray(data.files)) ? data.files : [];
      for (var i = 0; i < fs.length; i++) out.push(fs[i]);
      pageToken = data && data.nextPageToken ? data.nextPageToken : '';
      if (!pageToken) break;
    }
    if (pageToken) throw new Error('รายการไฟล์ Drive มีมากกว่าที่อ่านได้ในรอบนี้ ยังไม่เริ่มกู้คืนภาพ');
    return out;
  }
  function selectGdriveBackupFile(files, branch, deviceId) {
    var prefix = 'survey-backup-' + branch;
    var candidates = (files || []).filter(function(file) {
      return file && file.id && file.mimeType !== 'application/vnd.google-apps.folder' &&
        (file.name === prefix + '.json' || file.name.indexOf(prefix + '-') === 0 && /\.json$/i.test(file.name));
    }).sort(function(a,b) { return String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || '')); });
    var own = candidates.find(function(file) { return file.name === prefix + '-' + deviceId + '.json'; });
    if (own) return { file: own, otherDevice: false };
    var legacy = candidates.find(function(file) { return file.name === prefix + '.json'; });
    if (legacy) return { file: legacy, otherDevice: false };
    if (candidates.length > 1) throw new Error('พบไฟล์สำรองหลายเครื่องใน Drive แต่ไม่มีไฟล์ของเครื่องนี้ กรุณากู้คืนจาก ZIP ของเจ้าหน้าที่แต่ละคน ห้ามใช้ไฟล์ล่าสุดของสาขาแทน');
    return candidates.length ? { file: candidates[0], otherDevice: true } : null;
  }
  async function restorePhotosFromGdrive(branchId, manifest) {
    var children = await listGdriveChildren(branchId);
    var photosFolders = [];
    for (var i = 0; i < children.length; i++) {
      if (children[i].name === 'photos' && children[i].mimeType === 'application/vnd.google-apps.folder') { photosFolders.push(children[i]); }
    }
    if (!photosFolders.length) return { restored: 0, skipped: 0, unmatched: 0, missing: Array.isArray(manifest) ? manifest.length : null };
    var driveFiles = [];
    var queue = photosFolders.map(function (pf) { return { id: pf.id, folder: '', depth: 0 }; });
    while (queue.length) {
      var curDir = queue.shift();
      var entries = await listGdriveChildren(curDir.id);
      for (var ei0 = 0; ei0 < entries.length; ei0++) {
        var entry = entries[ei0];
        if (entry.mimeType === 'application/vnd.google-apps.folder') {
          if (curDir.depth < 5) queue.push({ id: entry.id, folder: entry.name, depth: curDir.depth + 1 });
        } else {
          driveFiles.push({ file: entry, folder: curDir.folder });
        }
      }
    }
    if (!driveFiles.length) return { restored: 0, skipped: 0, unmatched: 0, missing:Array.isArray(manifest)?manifest.length:null };
    var existing = await mobilePhotos.catalog();
    var existSet = new Set(), brokenPhotos=new Map();
    for(var ei=0;ei<existing.length;ei++) {
      var ep=existing[ei], key=(ep.unitId || '')+'|'+(ep.filename || ''), original=null;
      try { original=await mobilePhotos.original(ep.id); }
      catch(error) { if(!String(error.message).startsWith('ไม่พบภาพต้นฉบับ')) throw error; }
      if(original && (!ep.originalSha256 || await fieldBundleTools.sha(original)===ep.originalSha256)) existSet.add(key);
      else brokenPhotos.set(key,ep.id);
    }
    var restored = 0, skipped = 0, unmatched = 0;
    for (var di = 0; di < driveFiles.length; di++) {
      var df = driveFiles[di].file;
      var folderName = driveFiles[di].folder || '';
      var meta = null;
      var m = null;
      if (Array.isArray(manifest)) {
        var cands = manifest.filter(function (ph) { return ph && ph.filename === df.name; });
        var lookupUnit = function (uid) {
          var u = typeof findPackUnitById === 'function' ? findPackUnitById(uid) : null;
          if (!u && typeof findDiscoveryById === 'function') u = findDiscoveryById(uid);
          return u;
        };
        if (cands.length === 1) {
          var exact = lookupUnit(cands[0].unitId);
          if (exact) { m = exact; meta = cands[0]; }
        } else if (cands.length > 1) {
          var byFolder = matchUnitForFilename(df.name, folderName);
          var picked = byFolder ? cands.find(function (ph) { return ph.unitId === byFolder.unit.id; }) : cands[0];
          if (picked) {
            var exact2 = lookupUnit(picked.unitId);
            if (exact2) { m = exact2; meta = picked; }
          }
        }
      }
      if (!m) {
        m = matchUnitForFilename(df.name, folderName);
        if (m && Array.isArray(manifest)) {
          meta = manifest.find(function (ph) { return ph && ph.unitId === m.unit.id && ph.filename === df.name; }) || null;
        }
      }
      if (!m) { unmatched++; continue; }
      var key = m.unit.id + '|' + df.name;
      if (existSet.has(key)) { skipped++; continue; }
      setGdriveStatus('📥 กำลังกู้คืนภาพจาก Drive… (' + (di + 1) + '/' + driveFiles.length + ')');
      var blobRes = await gdriveFetch('https://www.googleapis.com/drive/v3/files/' + df.id + '?alt=media');
      var blob = await blobRes.blob();
      var rec = await mobilePhotos.restorePhotoBlob(m.unit, m.pack, blob, df.name, Object.assign({},meta || {},{replaceId:brokenPhotos.get(key)}));
      if(!rec) throw new Error('ไฟล์ภาพว่างหรือกู้คืนไม่สำเร็จ: '+df.name);
      if (rec && rec.id) markPhotoSynced(rec.id, df.id);
      existSet.add(key);
      restored++;
    }
    var missing=Array.isArray(manifest)?manifest.filter(function(ph){return !existSet.has(ph.unitId+'|'+ph.filename);}).length:null;
    return { restored: restored, skipped: skipped, unmatched: unmatched, missing:missing };
  }
  async function restoreGdriveAtomically(data, branchId, fileId) {
    if (!Array.isArray(data.photoMetadata)) throw new Error('ไฟล์ Drive รุ่นนี้ไม่มีบัญชีภาพสำหรับตรวจความครบ กรุณาใช้ไฟล์ ZIP สำรองแทน');
    if (data.format !== 'mobile-survey-backup-v1' || !data.surveys || typeof data.surveys !== 'object' || Array.isArray(data.surveys)) throw new Error('ไฟล์ Drive ไม่ใช่ชุดสำรองที่รองรับการกู้คืนแบบครบชุด');
    var incomingDiscs = data.discoveries && typeof data.discoveries === 'object' && !Array.isArray(data.discoveries) ? data.discoveries : {};
    var records = Object.assign({}, readPackSurveys(pack), companionPack ? readPackSurveys(companionPack) : {});
    for (var uid of Object.keys(data.surveys)) {
      var rec = data.surveys[uid], match = findPackUnitById(uid);
      if (!rec || typeof rec !== 'object' || !match || !surveyMatchesUnit(rec, match.unit)) throw new Error('ผลสำรวจไม่ตรงชุดงานหรือรุ่นแนวเขต: ' + uid);
      var old = records[uid], oldTime = old ? Date.parse(old.updatedAt || old.surveyedAt || '') : NaN;
      var nextTime = Date.parse(rec.updatedAt || rec.surveyedAt || '');
      if (!old || !Number.isFinite(oldTime) || (Number.isFinite(nextTime) && nextTime >= oldTime)) {
        records[uid] = Object.assign({}, rec);
        if (records[uid].deviceId && !records[uid].originDeviceId) records[uid].originDeviceId = records[uid].deviceId;
      }
    }
    var discoveryRecords = Object.assign({}, getDiscoveriesSnapshot());
    for (var discId of Object.keys(incomingDiscs)) {
      var disc = incomingDiscs[discId];
      if (!disc || typeof disc !== 'object' || !disc.kind || (disc.branchCode && String(disc.branchCode) !== String(pack.branch))) throw new Error('รายการพบใหม่ไม่ตรงสาขา: ' + discId);
      var prev = discoveryRecords[discId], prevTime = prev ? Date.parse(prev.updatedAt || prev.createdAt || '') : NaN;
      var discTime = Date.parse(disc.updatedAt || disc.createdAt || '');
      if (!prev || !Number.isFinite(prevTime) || (Number.isFinite(discTime) && discTime >= prevTime)) discoveryRecords[discId] = Object.assign({}, disc);
    }
    var photoIds = new Set();
    for (var ph of data.photoMetadata) {
      if (!ph || typeof ph.id !== 'string' || !ph.id || photoIds.has(ph.id) || typeof ph.filename !== 'string' || !ph.filename ||
        !/^[a-f0-9]{64}$/.test(ph.originalSha256 || '') || !Number.isInteger(ph.bytes) || ph.bytes < 1 ||
        (ph.branch && String(ph.branch) !== String(pack.branch))) throw new Error('บัญชีภาพ Drive ไม่ถูกต้องหรือมี ID ซ้ำ');
      photoIds.add(ph.id);
      var target = findPackUnitById(ph.unitId);
      if (target && (Number(ph.geometryVersion) !== Number(target.unit.gv) || (ph.geometryHash && ph.geometryHash !== target.unit.gh))) throw new Error('ภาพสำรองเป็นแนวเขตคนละรุ่น: ' + ph.filename);
      if (!target && !discoveryRecords[ph.unitId]) throw new Error('ภาพสำรองไม่ตรงหน่วยหรือรายการพบใหม่: ' + ph.filename);
    }
    if (!window.confirm('กู้คืนผลสำรวจ ' + Object.keys(data.surveys).length + ' รายการ และภาพจริง ' + data.photoMetadata.length + ' ภาพจาก Drive ใช่หรือไม่? รายการเดิมที่ตรงกันจะถูกแทนที่ถาวรโดยไม่มีการสำรองก่อนกู้คืน')) return null;
    beginGdriveRestore(pack.branch, gdriveAccountId, fileId);
    var children = await listGdriveChildren(branchId), photoFolders = children.filter(function(x){return x.name === 'photos' && x.mimeType === 'application/vnd.google-apps.folder';});
    var queue = photoFolders.map(function(x){return {id:x.id,depth:0};}), filesByName = new Map();
    while (queue.length) {
      var folder = queue.shift(), entries = await listGdriveChildren(folder.id);
      for (var entry of entries) {
        if (entry.mimeType === 'application/vnd.google-apps.folder') { if (folder.depth < 5) queue.push({id:entry.id,depth:folder.depth+1}); }
        else { var list = filesByName.get(entry.name) || []; list.push(entry); filesByName.set(entry.name,list); }
      }
    }
    var db = await openPhotoDb();
    if (!db) throw new Error('เปิดที่เก็บข้อมูลมือถือไม่ได้');
    var existing = await mobilePhotos.catalog(), byKey = new Map(), byId = new Map();
    for (var item of existing) {
      byId.set(item.id,item);
      if (item.branch && String(item.branch) !== String(pack.branch)) continue;
      var key = item.unitId + '|' + item.filename, list = byKey.get(key) || [];
      list.push(item); byKey.set(key,list);
    }
    var stageIds = [], restored = 0, skipped = 0, restoredReceipts = [];
    for (var index = 0; index < data.photoMetadata.length; index++) {
      var meta = data.photoMetadata[index], key = meta.unitId + '|' + meta.filename, local = byKey.get(key) || [], matching = false, replaceId = '', reusableBlob = null;
      for (var current of local) {
        var original = null;
        try { original = await mobilePhotos.original(current.id); } catch (e) { if (!String(e.message).startsWith('ไม่พบภาพต้นฉบับ')) throw e; }
        if (original && await fieldBundleTools.sha(original) === meta.originalSha256) {
          if (String(current.branch) === String(pack.branch) && Number(current.geometryVersion) === Number(meta.geometryVersion) && (!meta.geometryHash || current.geometryHash === meta.geometryHash)) matching = true;
          else { replaceId = current.id; reusableBlob = original; }
          break;
        }
        if (!original) replaceId = current.id;
        else throw new Error('ภาพชื่อเดียวกันในเครื่องมีเนื้อหาต่างจาก Drive: ' + meta.filename);
      }
      if (matching) { skipped++; continue; }
      if (byId.has(meta.id) && ((byId.get(meta.id).branch && String(byId.get(meta.id).branch) !== String(pack.branch)) || byId.get(meta.id).unitId + '|' + byId.get(meta.id).filename !== key)) throw new Error('ID ภาพในเครื่องชนกับภาพของอีกสาขาหรือหน่วย: ' + meta.filename);
      var candidates = filesByName.get(meta.filename) || [], chosenBlob = reusableBlob, chosenDriveId = '';
      for (var candidate of candidates) {
        var response = await gdriveFetch('https://www.googleapis.com/drive/v3/files/' + candidate.id + '?alt=media');
        var candidateBlob = await response.blob();
        if (candidateBlob.size === meta.bytes && await fieldBundleTools.sha(candidateBlob) === meta.originalSha256) { chosenBlob = candidateBlob; chosenDriveId = candidate.id; break; }
      }
      if (!chosenBlob) throw new Error('ภาพใน Drive ขาดหรือ hash ไม่ตรง: ' + meta.filename);
      var mime = await fieldBundleTools.imageType(chosenBlob);
      if (meta.mime && meta.mime !== mime) throw new Error('ชนิดภาพใน Drive ไม่ตรงบัญชี: ' + meta.filename);
      var blob = chosenBlob.slice(0,chosenBlob.size,mime);
      var record = Object.assign({},meta,{id:replaceId || meta.id,branch:pack.branch,bytes:blob.size,mime:mime,thumbnailBlob:await mobilePhotos.thumbnail(blob),restoredAt:new Date().toISOString()});
      delete record.dataUrl; delete record.path; delete record.sha256;
      var stageId = 'drive-restore:' + fileId + ':' + meta.id;
      await new Promise(function(resolve,reject){var tx=db.transaction('exports','readwrite');tx.objectStore('exports').put({id:stageId,record:record,blob:blob});tx.oncomplete=resolve;tx.onabort=tx.onerror=function(){reject(tx.error || Error('พื้นที่พักภาพ Drive ไม่พอ'));};});
      stageIds.push(stageId); restored++;
      if (chosenDriveId) restoredReceipts.push({ photoId: record.id, fileId: chosenDriveId });
      setGdriveStatus('📥 ตรวจและพักภาพจาก Drive ' + (index+1) + '/' + data.photoMetadata.length + ' ภาพ · ยังไม่เปลี่ยนข้อมูลเดิม');
    }
    var values = {}, surveyStorageKey = SURVEY_PREFIX + pack.province + '_' + pack.branch;
    values[surveyStorageKey] = JSON.stringify(records);
    values[DISCOVERY_PREFIX + (pack.province || 'p') + '_' + (pack.branch || 'b')] = JSON.stringify(discoveryRecords);
    await mobileBackup.commitStorageChange(db,values,function(tx){
      var stage = tx.objectStore('exports'), photos = tx.objectStore('photos'), originals = tx.objectStore('originals');
      for (var stageId of stageIds) {
        let request = stage.get(stageId);
        request.onsuccess = function(){
          if (!request.result) { try { tx.abort(); } catch(e) {} return; }
          try {
            photos.put(request.result.record);
            originals.put({id:request.result.record.id,blob:request.result.blob});
            stage.delete(request.result.id);
          } catch(e) { try { tx.abort(); } catch(ignore) {} }
        };
      }
    });
    // A restored photo is already on Drive. Record the receipt, otherwise the next
    // JSON manifest would omit it (and the next sync would upload a duplicate).
    for (var receipt of restoredReceipts) {
      try { markPhotoSynced(receipt.photoId, receipt.fileId); } catch (e) { /* quota/keyring; photo still exists locally */ }
    }
    finishGdriveRestore();
    try {
      loadSurveys();
      if (typeof reloadDiscoveries === 'function') reloadDiscoveries();
      refreshPhotoCounts(function(){renderList();drawOverviewMap();if(currentUnit)renderUnitPhotos(currentUnit.id);});
    } catch (e) {
      // Storage committed; a failed redraw must not report the restore as rolled back.
      setGdriveStatus('✓ กู้คืนข้อมูลครบแล้ว กรุณาเปิดแอปใหม่เพื่อแสดงผลล่าสุด');
    }
    return {restored:restored,skipped:skipped,unmatched:0,missing:0};
  }
  function gdriveRestoreSummary(hasJson, jsonStats, phStats) {
    var complete = Boolean(hasJson && jsonStats && phStats.missing === 0 && phStats.unmatched === 0 && !jsonStats.unmatched);
    var details = 'ภาพใหม่ ' + phStats.restored + ' ภาพ' + (phStats.skipped ? ' · มีอยู่แล้ว ' + phStats.skipped + ' ภาพ' : '')
      + (phStats.unmatched ? ' · จับคู่หน่วยไม่ได้ ' + phStats.unmatched + ' ภาพ' : '')
      + (jsonStats && jsonStats.unmatched ? ' · ผลสำรวจไม่ตรงชุดงาน ' + jsonStats.unmatched + ' รายการ' : '')
      + (phStats.missing > 0 ? ' · ขาดตามบัญชีสำรอง ' + phStats.missing + ' ภาพ' : '')
      + (phStats.missing === null ? ' · ไม่มีบัญชีภาพให้ยืนยันความครบ' : '')
      + (!hasJson ? ' · ไม่พบไฟล์ข้อมูลผลสำรวจ' : '');
    return { complete: complete, message: (complete ? '✓ กู้คืนจาก Drive ครบตามบัญชีสำรอง: ' : '⚠️ กู้คืนได้บางส่วนหรือยังยืนยันความครบไม่ได้: ') + details };
  }
  if (typeof window !== 'undefined') {
    window.uploadExportZipToGdrive = async function (blob, filename, options) {
      if (!blob || !blob.size) throw new Error('ไม่พบไฟล์ ZIP');
      await requestGdriveToken(true);
      var branch = (pack && pack.branch) || 'branch';
      var rootId = await ensureGdriveFolder('RoadSurvey_Backup', null);
      var branchId = await ensureGdriveFolder(String(branch), rootId);
      var exportsId = await ensureGdriveFolder('exports', branchId);
      var form = new FormData();
      form.append('metadata', new Blob([JSON.stringify({ name: filename || 'export.zip', parents: [exportsId], appProperties: { surveyExport: 'field-results', branch: String(branch) } })], { type: 'application/json' }));
      form.append('file', blob);
      var uploaded = await gdriveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body: form });
      var info = await uploaded.json().catch(function () { return {}; });
      if (!options || !options.quiet) alert('✓ ส่งไฟล์ ' + (filename || 'ZIP') + ' ขึ้น Google Drive (RoadSurvey_Backup/' + branch + '/exports/) เรียบร้อยแล้ว');
      return info.id || '';
    };
  }
  if ($('btn-gdrive-restore')) $('btn-gdrive-restore').onclick = function () {
    if (!pack || !pack.branch) { alert('กรุณาโหลดไฟล์ข้อมูลสาขา (.json) ก่อนกู้คืนจาก Google Drive'); return; }
    if (gdriveBusy || mobilePhotos.isBusy() || packImportBusy) { setGdriveStatus('กรุณารอให้งานปัจจุบันเสร็จก่อนกู้คืน'); return; }
    if (!flushAutoSave()) { alert('บันทึกร่างปัจจุบันไม่สำเร็จ จึงยังไม่เริ่มกู้คืน'); return; }
    gdriveBusy = true;
    setGdriveStatus('กำลังค้นหาข้อมูลและภาพใน Google Drive…');
    requestGdriveToken(true).then(async function () {
      gdriveFolderCache = Object.create(null);
      var pending = pendingGdriveRestore();
      if (pending && (pending.invalid || pending.branch !== pack.branch || pending.accountId !== gdriveAccountId)) {
        throw new Error('มีงานกู้คืน Drive ค้างจากอีกบัญชีหรือสาขา กรุณากลับไปกู้คืนด้วยบัญชีและสาขาเดิม');
      }
      var rootId = await ensureGdriveFolder('RoadSurvey_Backup', null);
      var branchId = await ensureGdriveFolder(String(pack.branch), rootId);
      var selectedBackup = pending ? null : selectGdriveBackupFile(await listGdriveChildren(branchId), pack.branch, getDeviceId());
      var jsonFileId = pending?.fileId || (selectedBackup && selectedBackup.file.id) || '';
      if (!jsonFileId) throw new Error('ไม่พบไฟล์ข้อมูลสำรองของสาขา ' + pack.branch + ' ใน Google Drive นี้');
      if (selectedBackup && selectedBackup.otherDevice && !window.confirm('พบไฟล์สำรองของเครื่องอื่นเพียงเครื่องเดียว: ' + selectedBackup.file.name + ' การกู้คืนนี้ไม่ใช่การรวมผลสำรวจของทั้งทีม ต้องนำไฟล์ของแต่ละเครื่องเข้า PC แยกกัน ยืนยันกู้คืนไฟล์นี้หรือไม่?')) {
        setGdriveStatus('ยกเลิกกู้คืน ข้อมูลเดิมยังอยู่'); return;
      }
      setGdriveStatus('📥 กำลังตรวจข้อมูลสำรองจาก Drive…');
      var dlRes = await gdriveFetch('https://www.googleapis.com/drive/v3/files/' + jsonFileId + '?alt=media');
      var restoreData = JSON.parse(await dlRes.text());
      if (restoreData.branch && String(restoreData.branch) !== String(pack.branch)) throw new Error('ไฟล์ Drive เป็นคนละสาขา');
      var phStats = await restoreGdriveAtomically(restoreData,branchId,jsonFileId);
      if (phStats === null) { setGdriveStatus('ยกเลิกกู้คืน ข้อมูลเดิมยังอยู่'); return; }
      closeToolsMenu();
      var message = '✓ กู้คืนจาก Drive ครบตามบัญชีสำรอง: ภาพใหม่ ' + phStats.restored + ' ภาพ' + (phStats.skipped ? ' · มีอยู่แล้ว ' + phStats.skipped + ' ภาพ' : '');
      setGdriveStatus(message);
      alert(message);
    }).catch(function (e) {
      if (!mobileBackup.hasPendingRestore()) finishGdriveRestore();
      var errorMessage = (mobileBackup.hasPendingRestore() ? 'กู้คืนค้างหลังบันทึกภาพ กรุณาเปิดแอปใหม่เพื่อดำเนินการต่อ: ' : 'กู้คืนจาก Google Drive ไม่สำเร็จ ข้อมูลเดิมยังอยู่: ') + (e && e.message ? e.message : '');
      setGdriveStatus(errorMessage);
      alert(errorMessage);
    }).finally(function () { gdriveBusy = false; });
  };
  $('btn-load-pack-toggle').onclick = function () { closeToolsMenu(); $('pack-loader-card').hidden = !$('pack-loader-card').hidden; if (!$('pack-loader-card').hidden) window.scrollTo(0,0); };
  var packImportBusy = false;
  $('pack-file-input').onchange = function (ev) {
    var input = ev.target, files = Array.from(input.files || []);
    if (!files.length || packImportBusy) return;
    if (files.length > 2) { alert('เลือกได้ครั้งละสองไฟล์: ชุดหน่วยหนึ่งไฟล์และชุดแปลงหนึ่งไฟล์'); input.value=''; return; }
    packImportBusy = true; input.disabled = true;
    Promise.all(files.map(function(file) {
      return new Promise(function(resolve,reject) {
        var reader = new FileReader();
        reader.onload = function() { try { var p=JSON.parse(String(reader.result || '')); validatePack(p); if(!scopeOf(p)) throw new Error('รหัสสำนักงานหรือจังหวัดของชุดข้อมูลขัดกัน/ไม่ครบ'); resolve(p); } catch(e) { reject(new Error((file.name || 'ไฟล์ JSON') + ': ' + e.message)); } };
        reader.onerror = reader.onabort = function() { reject(new Error('อ่านไฟล์ไม่ได้: ' + (file.name || 'JSON'))); };
        reader.readAsText(file);
      });
    })).then(async function(packs) {
      if (packs.length === 2 && (salesPack(packs[0]) === salesPack(packs[1]) || !sameScope(packs[0],packs[1]))) throw new Error('สองไฟล์ต้องเป็นชุดหน่วยและชุดแปลงของสำนักงานเดียวกัน');
      var selected = packs.find(function(p) { return !salesPack(p); }) || packs[0];
      var other = packs.length === 2 ? packs.find(function(p) { return p !== selected; }) : null;
      if (other) {
        var ids = new Set(selected.units.map(function(u) { return u.id; }));
        if (other.units.some(function(u) { return ids.has(u.id); })) throw new Error('รหัสหน่วยและแปลงซ้ำกัน กรุณาตรวจไฟล์ ข้อมูลเดิมยังอยู่');
      }
      if (!window.confirm('นำเข้า JSON ชุดงานใหม่ใช่หรือไม่?\\n\\nชุดงาน ผลสำรวจ และภาพเดิมทั้งหมดในแอปมือถือนี้จะถูกลบถาวรและแทนที่ด้วยไฟล์ที่เลือก โดยไม่มีการสำรองก่อนนำเข้า\\nระบบสำรอง/กู้คืนและไฟล์บน Drive ยังคงเดิม\\n\\nกด “ตกลง” เพื่อนำเข้า หรือ “ยกเลิก” เพื่อเก็บข้อมูลเดิมไว้')) return;
      await replaceImportedPacks(selected,other);
      refreshPhotoCounts(function() { renderList(); });
      if ($('reviewer-prompt-card')) {
        var prevRev = '';
        try { prevRev = ($('in-reviewer') && $('in-reviewer').value.trim()) || localStorage.getItem(REVIEWER_KEY) || ''; } catch (e) {}
        if ($('in-reviewer-prompt')) $('in-reviewer-prompt').value = prevRev;
        $('reviewer-prompt-card').hidden = false;
        window.scrollTo(0, 0);
      }
    }).catch(function(e) { alert('โหลดชุดสำรวจไม่สำเร็จ: ' + e.message); })
      .finally(function() { packImportBusy=false; input.disabled=false; input.value=''; });
  };
  $('btn-clear-mobile').onclick = function () {
    var existingSurveyCount = Object.keys(surveys || {}).length;
    var existingPhotoTotal = 0;
    for (var pk in photoCountsByUnit) existingPhotoTotal += (photoCountsByUnit[pk] || 0);
    if (!window.confirm('ยืนยันล้างข้อมูลชุดสำรวจ (' + existingSurveyCount + ' หน่วย) และภาพถ่าย (' + existingPhotoTotal + ' ภาพ) ทั้งหมดในแอปมือถือโดยไม่สำรอง?')) {
      return;
    }
    clearMobileData(function (error) {
      if (error) { alert(error.message); return; }
      pack = null;
      companionPack = null;
      overlayGrid4000 = [];
      overlayExcludedUnits = [];
      surveys = {};
      currentUnit = null;
      photoCountsByUnit = {};
      $('view-form').hidden = true;
      if ($('view-discovery')) $('view-discovery').hidden = true;
      $('view-list').hidden = false;
      reloadDiscoveries();
      renderList();
      alert('ล้างข้อมูลชุดสำรวจและภาพในแอปมือถือเรียบร้อยแล้ว');
    });
  };
  $('q-search').oninput = function () { showLimit = 40; renderList(); };
  $('filter-tabs').onclick = function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-tab]') : null;
    if (!btn) return;
    var clicked = btn.getAttribute('data-tab');
    currentTab = (currentTab === clicked) ? 'none' : clicked;
    var allTabs = $('filter-tabs').querySelectorAll('[data-tab]');
    for (var i = 0; i < allTabs.length; i++) {
      allTabs[i].className = 'tab-btn' + (allTabs[i].getAttribute('data-tab') === currentTab ? ' active' : '');
    }
    showLimit = 40;
    renderList();
  };
  $('unit-list').onclick = function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-uid]') : null;
    if (btn) openUnit(btn.getAttribute('data-uid'));
  };
  $('btn-show-more').onclick = function () { showLimit += 40; renderList(); };
  $('btn-back').onclick = function () {
    if (!flushAutoSave()) { alert('ยังบันทึกฟอร์มไม่สำเร็จ กรุณาตรวจข้อมูลก่อนกลับ'); return; }
    ovPickedUnit=currentUnit;
    setMobileViewUrl('');
    $('view-form').hidden = true;
    $('view-list').hidden = false;
    renderList();
    setTimeout(drawOverviewMap, 30);
  };
  $('in-f4').oninput = updateScoresAndSanity;
  $('in-f5').oninput = updateScoresAndSanity;
  function scheduleDraftSave() {
    if (packImportBusy) return;
    if (!currentUnit) return;
    draftNeedsSave = true;
    var uid = currentUnit.id;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(function () {
      autoSaveTimer = null;
      if (currentUnit && currentUnit.id === uid) saveCurrentUnit(false, false, true);
    }, 500);
  }
  function flushAutoSave() {
    var discOk = flushDiscoveryAutoSave();
    if (!draftNeedsSave) return discOk;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    return saveCurrentUnit(false, false, true) === true && discOk;
  }
  window.addEventListener('pagehide', flushAutoSave);
  if ($('in-reviewer')) {
    try { $('in-reviewer').value = localStorage.getItem(REVIEWER_KEY) || ''; } catch (e) {}
    var persistReviewer = function () {
      var v = ($('in-reviewer').value || '').trim();
      try { if (v) localStorage.setItem(REVIEWER_KEY, v); else localStorage.removeItem(REVIEWER_KEY); } catch (e) {}
      if (v && $('reviewer-prompt-card')) $('reviewer-prompt-card').hidden = true;
    };
    $('in-reviewer').addEventListener('input', persistReviewer);
    $('in-reviewer').addEventListener('change', persistReviewer);
  }
  if ($('btn-reviewer-confirm')) $('btn-reviewer-confirm').onclick = function () {
    var v = ($('in-reviewer-prompt') ? $('in-reviewer-prompt').value : '').trim();
    if (!v) { alert('กรุณากรอกชื่อผู้สำรวจก่อนกดยืนยัน'); if ($('in-reviewer-prompt')) $('in-reviewer-prompt').focus(); return; }
    if ($('in-reviewer')) $('in-reviewer').value = v;
    try { localStorage.setItem(REVIEWER_KEY, v); } catch (e) {}
    if ($('reviewer-prompt-card')) $('reviewer-prompt-card').hidden = true;
  };
  ['in-reviewer','in-f1','in-f2','in-f3','in-f4','in-f5','in-f6','in-f7','in-sales-land-cond','in-sales-constr-status','in-sales-market-price','in-note'].forEach(function (id) {
    if (!$(id)) return;
    $(id).addEventListener('input', scheduleDraftSave);
    $(id).addEventListener('change', scheduleDraftSave);
  });
  function bindVoiceInput(voiceBtn, targetInput, voiceStatus, onAfterAppend) {
    var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    var activeRec = null;
    function setVoiceUi(listening, msg) {
      if (voiceBtn) {
        voiceBtn.textContent = listening ? '⏹ กำลังฟัง... (แตะหยุด)' : '🎤 พูดใส่ข้อความ';
        voiceBtn.style.background = listening ? '#dc2626' : '';
        voiceBtn.style.color = listening ? '#fff' : '';
        voiceBtn.style.borderColor = listening ? '#dc2626' : '';
      }
      if (voiceStatus) {
        voiceStatus.textContent = msg || '';
        voiceStatus.hidden = !msg;
      }
    }
    if (!voiceBtn || !targetInput) return;
    voiceBtn.onclick = function () {
      if (!SpeechRec) {
        setVoiceUi(false, 'เบราว์เซอร์นี้ไม่รองรับปุ่มไมค์ในหน้าเว็บ — แตะในช่องข้อความแล้วกดปุ่มไมค์ 🎤 บนแป้นพิมพ์มือถือเพื่อพูดใส่ได้เลย');
        targetInput.focus();
        return;
      }
      if (activeRec) {
        try { activeRec.stop(); } catch (e) {}
        activeRec = null;
        setVoiceUi(false, '');
        return;
      }
      try {
        var rec = new SpeechRec();
        rec.lang = 'th-TH';
        rec.interimResults = false;
        rec.continuous = false;
        activeRec = rec;
        setVoiceUi(true, 'กำลังฟังเสียงภาษาไทย... พูดได้เลยครับ');
        rec.onresult = function (ev) {
          var parts = [];
          for (var ri = 0; ri < ev.results.length; ri++) {
            if (ev.results[ri] && ev.results[ri][0] && ev.results[ri][0].transcript) {
              parts.push(ev.results[ri][0].transcript.trim());
            }
          }
          var spoken = parts.join(' ').trim();
          if (spoken) {
            var cur = (targetInput.value || '').trim();
            targetInput.value = cur ? (cur + ' ' + spoken) : spoken;
            if (typeof onAfterAppend === 'function') onAfterAppend();
            setVoiceUi(false, '✓ เพิ่มข้อความจากเสียงแล้ว');
          }
        };
        rec.onerror = function (ev) {
          activeRec = null;
          var errCode = ev && ev.error ? ev.error : '';
          var msg = errCode === 'not-allowed'
            ? 'ยังไม่ได้อนุญาตไมโครโฟน กรุณากดอนุญาตหรือใช้ปุ่มไมค์ 🎤 บนแป้นพิมพ์มือถือแทน'
            : 'ไม่ได้ยินเสียงหรือเกิดข้อผิดพลาด (' + (errCode || 'unknown') + ') ลองกดพูดใหม่หรือใช้ไมค์บนแป้นพิมพ์มือถือได้';
          setVoiceUi(false, msg);
        };
        rec.onend = function () {
          if (activeRec === rec) {
            activeRec = null;
            if (voiceBtn && voiceBtn.textContent.indexOf('กำลังฟัง') >= 0) setVoiceUi(false, '');
          }
        };
        rec.start();
      } catch (e) {
        activeRec = null;
        setVoiceUi(false, 'เปิดไมโครโฟนไม่ได้ — แตะในช่องข้อความแล้วกดไมค์ 🎤 บนแป้นพิมพ์มือถือแทนได้ครับ');
      }
    };
  }
  bindVoiceInput($('btn-note-voice'), $('in-note'), $('note-voice-status'), scheduleDraftSave);

  // =========================================================================
  // Field Discoveries (New Sale Parcels [Pin] & New Cut Roads [Draw/GPS])
  // =========================================================================
  (function () {
    var discoveries = {};
    var currentDisc = null;
    var discMapView = null;
    var discDrawMode = 'free'; // 'free' | 'tap' | 'pan' | 'gps'
    var discTempGeom = null;
    var discDrawingStroke = false;
    var discGpsWatchId = null;
    var discWakeLock = null;
    var discThumbUrls = [];
    var discLightboxUrl = null;
    var discMapRaf = 0;
    var discExportBusy = false;
    var discAutoSaveTimer = null;

    function discStorageKey() {
      return DISCOVERY_PREFIX + ((pack && pack.province) || 'p') + '_' + ((pack && pack.branch) || 'b');
    }
    function loadDiscoveries() {
      discoveries = {};
      try {
        var raw = localStorage.getItem(discStorageKey());
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') discoveries = parsed;
        }
      } catch (e) {}
      renderDiscoveryList();
    }
    getDiscoveriesSnapshot = function () {
      var out = {};
      Object.keys(discoveries).forEach(function (k) { out[k] = Object.assign({}, discoveries[k]); });
      return out;
    };
    findDiscoveryById = function (id) {
      if (!id || !discoveries[id]) return null;
      return { unit: makeVirtualDiscoveryUnit(discoveries[id]), pack: pack || { branch: discoveries[id].branchCode || '' }, isDiscovery: true };
    };
    reloadDiscoveries = function () {
      loadDiscoveries();
    };
    flushDiscoveryAutoSave = function () {
      if (!currentDisc || !discAutoSaveTimer) return true;
      clearTimeout(discAutoSaveTimer);
      discAutoSaveTimer = null;
      saveCurrentDiscovery(false, true);
      return true;
    };
    ensureCurrentDiscoverySaved = function () {
      if (!currentDisc) return;
      if (!discoveries[currentDisc.id]) saveCurrentDiscovery(false, true);
    };
    onGpsFixForDiscovery = function (pos) {
      if (!pos || !currentDisc) return;
      if (currentDisc.locationOrigin === 'driveby_pending' && currentDisc.passbyLat == null) {
        currentDisc.passbyLat = Number(pos.lat.toFixed(6));
        currentDisc.passbyLng = Number(pos.lng.toFixed(6));
        currentDisc.passbyAccuracyM = isFinite(pos.acc) ? Math.round(pos.acc) : null;
        currentDisc.passbyAt = pos.at || new Date().toISOString();
        currentUnit = makeVirtualDiscoveryUnit(currentDisc);
        updateDiscPosSummary(currentDisc);
        saveCurrentDiscovery(false, true);
      }
    };
    mergeRestoredDiscoveries = function (incomingMap) {
      if (!incomingMap || typeof incomingMap !== 'object' || Array.isArray(incomingMap)) return 0;
      var count = 0;
      Object.keys(incomingMap).forEach(function (id) {
        var rec = incomingMap[id];
        if (!rec || typeof rec !== 'object' || !rec.kind) return;
        var cur = discoveries[id];
        var curTs = cur ? Date.parse(cur.updatedAt || cur.createdAt || '') : NaN;
        var recTs = Date.parse(rec.updatedAt || rec.createdAt || '');
        if (!cur || !Number.isFinite(curTs) || (Number.isFinite(recTs) && recTs >= curTs)) {
          discoveries[id] = Object.assign({}, rec);
          count++;
        }
      });
      if (count > 0) saveDiscoveries();
      return count;
    };
    function saveDiscoveries() {
      try {
        localStorage.setItem(discStorageKey(), JSON.stringify(discoveries));
        return true;
      } catch (e) {
        alert('บันทึกรายการพบใหม่ลงเครื่องไม่สำเร็จ พื้นที่เก็บข้อมูลอาจเต็ม');
        return false;
      }
    }
    function haversineM(lat1, lng1, lat2, lng2) {
      var R = 6371000;
      var toRad = function (d) { return d * Math.PI / 180; };
      var dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
      var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
      return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }
    function lineLenM(coords) {
      if (!coords || coords.length < 2) return 0;
      var s = 0;
      for (var i = 1; i < coords.length; i++) s += haversineM(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
      return Math.round(s * 10) / 10;
    }
    function simplifyRoadLine(coords, tolDeg) {
      if (!coords || coords.length <= 2) return coords || [];
      var maxDist = 0, idx = 0;
      var x1 = coords[0][0], y1 = coords[0][1];
      var x2 = coords[coords.length - 1][0], y2 = coords[coords.length - 1][1];
      var dx = x2 - x1, dy = y2 - y1;
      var lenSq = dx * dx + dy * dy;
      for (var i = 1; i < coords.length - 1; i++) {
        var px = coords[i][0], py = coords[i][1];
        var t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq)) : 0;
        var dist = Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
        if (dist > maxDist) { maxDist = dist; idx = i; }
      }
      if (maxDist > tolDeg) {
        var left = simplifyRoadLine(coords.slice(0, idx + 1), tolDeg);
        var right = simplifyRoadLine(coords.slice(idx), tolDeg);
        return left.slice(0, -1).concat(right);
      }
      return [coords[0], coords[coords.length - 1]];
    }
    function makeDiscId(kind) {
      var prefix = kind === 'new_road_unit' ? 'NEW-ROAD' : 'NEW-SALE';
      var dev = getDeviceId().replace(/[^a-zA-Z0-9]/g, '').slice(-5) || 'dev';
      var rand = Math.random().toString(36).slice(2, 6);
      return prefix + '-' + dev + '-' + Date.now().toString(36) + '-' + rand;
    }
    function makeVirtualDiscoveryUnit(disc) {
      var bbox = null, center = null;
      if (disc.geometry && disc.geometry.type === 'Point') {
        var lng = disc.geometry.coordinates[0], lat = disc.geometry.coordinates[1];
        center = [lng, lat];
        bbox = [lat - 0.0005, lng - 0.0005, lat + 0.0005, lng + 0.0005];
      } else if (disc.geometry && disc.geometry.type === 'LineString' && disc.geometry.coordinates.length) {
        var minLat = Infinity, minLng = Infinity, maxLat = -Infinity, maxLng = -Infinity;
        for (var i = 0; i < disc.geometry.coordinates.length; i++) {
          var pt = disc.geometry.coordinates[i];
          if (pt[1] < minLat) minLat = pt[1]; if (pt[1] > maxLat) maxLat = pt[1];
          if (pt[0] < minLng) minLng = pt[0]; if (pt[0] > maxLng) maxLng = pt[0];
        }
        bbox = [minLat, minLng, maxLat, maxLng];
        center = [(minLng + maxLng) / 2, (minLat + maxLat) / 2];
      } else if (disc.passbyLat != null && disc.passbyLng != null) {
        center = [disc.passbyLng, disc.passbyLat];
        bbox = [disc.passbyLat - 0.0006, disc.passbyLng - 0.0006, disc.passbyLat + 0.0006, disc.passbyLng + 0.0006];
      }
      return {
        id: disc.id,
        code: disc.id,
        name: disc.title || (disc.kind === 'new_road_unit' ? 'ถนนตัดใหม่' : 'แปลงประกาศขายใหม่'),
        photoBase: disc.id,
        gv: 1,
        gh: '',
        bbox: bbox,
        c: center,
        rings: [],
        _isDiscovery: true,
        _discovery: disc
      };
    }

    drawDiscoveriesOnCtx = function (ctx, zoom, topLeftX, topLeftY, w, h, singleDisc) {
      var items = singleDisc ? [singleDisc] : Object.keys(discoveries).map(function (k) { return discoveries[k]; });
      var salePoints = [];
      for (var i = 0; i < items.length; i++) {
        var d = items[i];
        if (!d) continue;
        if (d.geometry && d.geometry.type === 'Point') {
          salePoints.push(d.geometry.coordinates);
        } else if (d.geometry && d.geometry.type === 'LineString' && d.geometry.coordinates.length >= 2) {
          ctx.beginPath();
          for (var j = 0; j < d.geometry.coordinates.length; j++) {
            var lx = lngToWorldX(d.geometry.coordinates[j][0], zoom) - topLeftX;
            var ly = latToWorldY(d.geometry.coordinates[j][1], zoom) - topLeftY;
            if (j === 0) ctx.moveTo(lx, ly);
            else ctx.lineTo(lx, ly);
          }
          ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(15,23,42,0.75)'; ctx.stroke();
          ctx.lineWidth = 5; ctx.strokeStyle = '#ffffff'; ctx.stroke();
          ctx.lineWidth = 3; ctx.strokeStyle = '#d946ef'; ctx.stroke();
        } else if (d.passbyLat != null && d.passbyLng != null) {
          var bx = lngToWorldX(d.passbyLng, zoom) - topLeftX;
          var by = latToWorldY(d.passbyLat, zoom) - topLeftY;
          if (bx >= -24 && bx <= w + 24 && by >= -24 && by <= h + 24) {
            ctx.beginPath();
            ctx.arc(bx, by, 10, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(245, 158, 11, 0.9)';
            ctx.fill();
            ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
            ctx.fillStyle = '#fff'; ctx.font = '700 12px sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText('?', bx, by + 0.5);
          }
        }
      }
      // Keep sale tags visible where they overlap a newly drawn road.
      for (var pi = 0; pi < salePoints.length; pi++) {
        var px = lngToWorldX(salePoints[pi][0], zoom) - topLeftX;
        var py = latToWorldY(salePoints[pi][1], zoom) - topLeftY;
        if (px >= -24 && px <= w + 24 && py >= -24 && py <= h + 24) {
          ctx.save();
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(px, py - 6);
          ctx.lineTo(px, py);
          ctx.lineWidth = 4;
          ctx.strokeStyle = '#0f172a';
          ctx.stroke();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#fff';
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(px - 12, py - 21);
          ctx.lineTo(px + 5, py - 21);
          ctx.lineTo(px + 13, py - 13.5);
          ctx.lineTo(px + 5, py - 6);
          ctx.lineTo(px - 12, py - 6);
          ctx.closePath();
          ctx.lineWidth = 5;
          ctx.strokeStyle = '#0f172a';
          ctx.stroke();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = '#fff';
          ctx.stroke();
          ctx.fillStyle = '#6d28d9';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(px + 6, py - 13.5, 2.1, 0, Math.PI * 2);
          ctx.fillStyle = '#fff';
          ctx.fill();
          ctx.restore();
        }
      }
    };

    function renderDiscoveryList() {
      var list = Object.keys(discoveries).map(function (k) { return discoveries[k]; });
      list.sort(function (a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); });
      if ($('disc-count-badge')) $('disc-count-badge').textContent = String(list.length);
      var body = $('disc-list-body');
      if (!body) return;
      if (!list.length) {
        body.innerHTML = '<div class="muted">ยังไม่มีรายการพบใหม่หน้างาน กด "📌 จดไว้ก่อน" ตอนขับผ่าน หรือ "➕ พบใหม่หน้างาน" เพื่อเริ่มเก็บ</div>';
        return;
      }
      body.innerHTML = list.map(function (d) {
        var icon = d.kind === 'new_road_unit' ? '🛣️ ถนนตัดใหม่' : '🏷️ แปลงขายใหม่';
        var st = d.status === 'pending_location' ? '<span style="color:#d97706;font-weight:700;">⏳ รอระบุตำแหน่ง</span>'
          : (d.status === 'ready' ? '<span style="color:#16a34a;font-weight:700;">✓ เสร็จหน้างาน</span>' : '<span style="color:#64748b;">ร่าง</span>');
        var pCount = photoCountsByUnit[d.id] || 0;
        var extra = d.kind === 'new_road_unit' && d.lengthM ? (' · ยาว ~' + Math.round(d.lengthM) + ' ม.') : (d.askingPrice ? (' · ' + Number(d.askingPrice).toLocaleString('th-TH') + ' บ.') : '');
        return '<div class="unit-card" data-disc-id="' + esc(d.id) + '" style="margin:4px 0;padding:8px 10px;border:1px solid #fbcfe8;background:#fff;border-radius:10px;cursor:pointer;">'
          + '<div style="display:flex;justify-content:space-between;gap:6px;font-size:12.5px;"><strong>' + icon + '</strong>' + st + '</div>'
          + '<div style="font-size:13px;font-weight:700;margin-top:2px;">' + esc(d.title || '(ยังไม่ใส่ชื่อจุดสังเกต)') + '</div>'
          + '<div class="muted" style="font-size:11.5px;">📷 ' + pCount + ' ภาพ' + esc(extra) + (d.note ? ' · ' + esc(d.note.slice(0, 40)) : '') + '</div>'
          + '</div>';
      }).join('');
      var cards = body.querySelectorAll('[data-disc-id]');
      for (var i = 0; i < cards.length; i++) {
        cards[i].onclick = function () {
          var id = this.getAttribute('data-disc-id');
          if (discoveries[id]) openDiscoveryForm(discoveries[id]);
        };
      }
    }

    refreshDiscoveryPhotoGrid = function () {
      if (!currentDisc || !$('disc-photo-grid')) return;
      openPhotoDb().then(function (db) {
        if (!db || !currentDisc) return;
        var discId = currentDisc.id;
        var tx = db.transaction('photos', 'readonly');
        var idx = tx.objectStore('photos').index('by_unit');
        var req = idx.getAll(discId);
        req.onsuccess = function () {
          var list = req.result || [];
          photoCountsByUnit[discId] = list.length;
          if ($('disc-photo-count')) $('disc-photo-count').textContent = list.length ? ('บันทึกแล้ว ' + list.length + ' ภาพ (เก็บต้นฉบับครบ)') : 'ยังไม่มีภาพ';
          for (var u = 0; u < discThumbUrls.length; u++) { try { URL.revokeObjectURL(discThumbUrls[u]); } catch (e) {} }
          discThumbUrls = [];
          var grid = $('disc-photo-grid');
          grid.innerHTML = '';
          for (var i = 0; i < list.length; i++) {
            (function (ph) {
              var wrap = document.createElement('div');
              wrap.className = 'photo-card';
              wrap.style.position = 'relative';
              var img = document.createElement('img');
              if (ph.thumbnailBlob) {
                var uUrl = URL.createObjectURL(ph.thumbnailBlob);
                discThumbUrls.push(uUrl);
                img.src = uUrl;
              } else {
                img.src = ph.thumbDataUrl || ph.dataUrl || '';
              }
              img.alt = ph.filename || 'photo';
              img.style.cursor = 'pointer';
              img.onclick = function () {
                mobilePhotos.original(ph.id).then(function (origBlob) {
                  if (discLightboxUrl) { try { URL.revokeObjectURL(discLightboxUrl); } catch (e) {} discLightboxUrl = null; }
                  discLightboxUrl = URL.createObjectURL(origBlob);
                  var lb = $('photo-lightbox'), lbImg = $('lb-img'), lbTitle = $('lb-title'), lbFoot = $('lb-foot');
                  if (lb && lbImg) {
                    lbImg.src = discLightboxUrl;
                    if (lbTitle) lbTitle.textContent = ph.filename || 'ภาพถ่าย';
                    if (lbFoot) lbFoot.textContent = (ph.captureKind === 'aerial' ? '🛰️ ภาพถ่ายทางอากาศ' : '📷 ภาพภาคสนาม') + (ph.takenAt ? (' · ' + ph.takenAt) : '');
                    lb.hidden = false;
                    if ($('lb-close')) $('lb-close').onclick = function () {
                      lb.hidden = true;
                      if (discLightboxUrl) { try { URL.revokeObjectURL(discLightboxUrl); } catch (e) {} discLightboxUrl = null; }
                    };
                  }
                }).catch(function (e) { alert('เปิดภาพต้นฉบับไม่ได้: ' + e.message); });
              };
              var del = document.createElement('button');
              del.type = 'button';
              del.textContent = '×';
              del.title = 'ลบภาพนี้';
              del.style.cssText = 'position:absolute;top:2px;right:2px;width:24px;height:24px;border-radius:99px;border:0;background:rgba(220,38,38,0.9);color:#fff;font-weight:700;cursor:pointer;';
              del.onclick = function (ev) {
                ev.stopPropagation();
                if (!window.confirm('ยืนยันลบภาพนี้ถาวร (ไม่มีการสำรองอัตโนมัติ)?')) return;
                openPhotoDb().then(function (pdb) {
                  if (!pdb) return;
                  var dtx = pdb.transaction(['photos', 'originals'], 'readwrite');
                  dtx.objectStore('photos').delete(ph.id);
                  dtx.objectStore('originals').delete(ph.id);
                  dtx.oncomplete = function () { refreshPhotoCounts(); refreshDiscoveryPhotoGrid(); };
                });
              };
              var cap = document.createElement('div');
              cap.className = 'muted';
              cap.style.cssText = 'font-size:10.5px;padding:4px 6px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
              cap.textContent = (ph.captureKind === 'aerial' ? '🛰️ ' : '📷 ') + (ph.filename || '').slice(-18);
              wrap.appendChild(img);
              wrap.appendChild(del);
              wrap.appendChild(cap);
              grid.appendChild(wrap);
            })(list[i]);
          }
          renderDiscoveryList();
        };
      });
    };

    function updateDiscKindUi(kind) {
      var isRoad = kind === 'new_road_unit';
      if ($('btn-disc-kind-sale')) { $('btn-disc-kind-sale').className = isRoad ? 'btn btn-sec btn-sm' : 'btn btn-sm'; $('btn-disc-kind-sale').style.background = isRoad ? '' : '#be185d'; }
      if ($('btn-disc-kind-road')) { $('btn-disc-kind-road').className = isRoad ? 'btn btn-sm' : 'btn btn-sec btn-sm'; $('btn-disc-kind-road').style.background = isRoad ? '#be185d' : ''; }
      if ($('disc-sale-fields')) $('disc-sale-fields').hidden = isRoad;
      if ($('disc-road-fields')) $('disc-road-fields').hidden = !isRoad;
      if ($('btn-disc-open-map')) $('btn-disc-open-map').textContent = isRoad ? '🗺️ ขีดเส้นแนวถนนบนภาพทางอากาศ' : '🗺️ ปักหมุดแปลงบนภาพทางอากาศ';
      if ($('btn-disc-gps-here')) $('btn-disc-gps-here').hidden = isRoad;
    }

    function updateDiscPosSummary(disc) {
      var el = $('disc-pos-summary');
      if (!el || !disc) return;
      if (disc.geometry && disc.geometry.type === 'Point') {
        var origLabel = disc.locationOrigin === 'field_gps' ? '📍 GPS หน้างาน' : (disc.locationOrigin === 'driveby_adjusted' ? '📌 จดตอนขับผ่าน → ปรับในภาพ' : '🛰️ ระบุจากภาพทางอากาศ');
        var distTxt = disc.adjustDistanceM != null ? (' (ห่างจุดผ่าน ' + Math.round(disc.adjustDistanceM) + ' ม.)') : '';
        el.textContent = origLabel + ': ' + disc.geometry.coordinates[1].toFixed(5) + ', ' + disc.geometry.coordinates[0].toFixed(5) + distTxt;
      } else if (disc.geometry && disc.geometry.type === 'LineString') {
        el.textContent = '🛣️ วาดเส้นถนนแล้ว ' + disc.geometry.coordinates.length + ' จุด · ยาวประมาณ ' + Math.round(disc.lengthM || lineLenM(disc.geometry.coordinates)) + ' ม.';
      } else if (disc.passbyLat != null && disc.passbyLng != null) {
        el.textContent = '⏳ รอระบุตำแหน่ง (จดตอนขับผ่านที่ ' + disc.passbyLat.toFixed(5) + ', ' + disc.passbyLng.toFixed(5) + ') — กดปุ่มแผนที่เพื่อระบุตำแหน่งจริง';
      } else {
        el.textContent = '⚠️ ยังไม่ได้ระบุตำแหน่ง — กดปุ่มแผนที่เพื่อปักหมุดหรือขีดเส้น';
      }
    }

    function openDiscoveryForm(disc) {
      setMobileViewUrl('');
      currentDisc = Object.assign({}, disc);
      currentUnit = makeVirtualDiscoveryUnit(currentDisc);
      $('view-list').hidden = true;
      $('view-form').hidden = true;
      $('view-discovery').hidden = false;
      window.scrollTo(0, 0);
      $('disc-form-title').textContent = currentDisc.kind === 'new_road_unit' ? '🛣️ หน่วยที่ดิน / ถนนตัดใหม่' : '🏷️ แปลงประกาศขายใหม่';
      updateDiscKindUi(currentDisc.kind);
      updateDiscPosSummary(currentDisc);
      $('disc-title').value = currentDisc.title || '';
      $('disc-price').value = currentDisc.askingPrice != null ? currentDisc.askingPrice : '';
      $('disc-price-unit').value = currentDisc.priceUnit || 'total';
      $('disc-area').value = currentDisc.areaText || '';
      $('disc-phone').value = currentDisc.sellerPhone || '';
      $('disc-land-cond').value = currentDisc.landCondition || '';
      $('disc-constr-status').value = currentDisc.constrStatus || '';
      $('disc-surface').value = currentDisc.roadSurface || '';
      $('disc-cw').value = currentDisc.estCarriagewayM != null ? currentDisc.estCarriagewayM : '';
      $('disc-row').value = currentDisc.estRowM != null ? currentDisc.estRowM : '';
      $('disc-note').value = currentDisc.note || '';
      $('disc-save-msg').hidden = true;
      refreshDiscoveryPhotoGrid();
    }

    function saveCurrentDiscovery(ready, quiet) {
      if (!currentDisc) return;
      var now = new Date().toISOString();
      var reviewer = '';
      try { reviewer = localStorage.getItem(REVIEWER_KEY) || ''; } catch (e) {}
      currentDisc.reviewer = reviewer || currentDisc.reviewer || '';
      currentDisc.deviceId = currentDisc.deviceId || getDeviceId();
      currentDisc.branchCode = (pack && pack.branch) || currentDisc.branchCode || '';
      currentDisc.provinceCode = (pack && pack.province) || currentDisc.provinceCode || '';
      var rawPrice = ($('disc-price').value || '').trim();
      var numPrice = rawPrice !== '' ? Number(rawPrice) : null;
      if (numPrice != null && (!isFinite(numPrice) || numPrice < 0)) {
        if (!quiet) alert('ราคาประกาศขายต้องเป็นตัวเลขไม่ติดลบ');
        return;
      }
      var rawCw = ($('disc-cw').value || '').trim();
      var numCw = rawCw !== '' ? Number(rawCw) : null;
      if (numCw != null && (!isFinite(numCw) || numCw < 0 || numCw > 500)) {
        if (!quiet) alert('ความกว้างผิวจราจรโดยประมาณต้องอยู่ระหว่าง 0 ถึง 500 เมตร');
        return;
      }
      var rawRow = ($('disc-row').value || '').trim();
      var numRow = rawRow !== '' ? Number(rawRow) : null;
      if (numRow != null && (!isFinite(numRow) || numRow < 0 || numRow > 500)) {
        if (!quiet) alert('ความกว้างเขตทางโดยประมาณต้องอยู่ระหว่าง 0 ถึง 500 เมตร');
        return;
      }
      currentDisc.title = ($('disc-title').value || '').trim();
      currentDisc.askingPrice = numPrice;
      currentDisc.priceUnit = $('disc-price-unit').value || 'total';
      currentDisc.areaText = ($('disc-area').value || '').trim();
      currentDisc.sellerPhone = ($('disc-phone').value || '').trim();
      currentDisc.landCondition = $('disc-land-cond').value || '';
      currentDisc.constrStatus = $('disc-constr-status').value || '';
      currentDisc.roadSurface = $('disc-surface').value || '';
      currentDisc.estCarriagewayM = numCw;
      currentDisc.estRowM = numRow;
      currentDisc.note = ($('disc-note').value || '').trim();
      if (currentDisc.geometry && currentDisc.geometry.type === 'LineString') {
        currentDisc.lengthM = lineLenM(currentDisc.geometry.coordinates);
      }
      if (ready && !currentDisc.geometry) {
        alert('ยังไม่ได้ระบุตำแหน่งจริงบนแผนที่ กรุณาปักหมุดหรือขีดเส้นก่อนกดเสร็จหน้างาน (หรือกด "บันทึกร่าง" ไว้ระบุทีหลัง)');
        return;
      }
      currentDisc.status = !currentDisc.geometry ? 'pending_location' : (ready ? 'ready' : 'draft');
      currentDisc.updatedAt = now;
      if (!currentDisc.createdAt) currentDisc.createdAt = now;
      discoveries[currentDisc.id] = Object.assign({}, currentDisc);
      currentUnit = makeVirtualDiscoveryUnit(currentDisc);
      if (!saveDiscoveries()) return;
      renderDiscoveryList();
      drawOverviewMap();
      if (typeof refreshBackupReminder === 'function') refreshBackupReminder();
      if (!quiet) {
        $('disc-save-msg').textContent = ready ? '✓ บันทึกเสร็จหน้างานแล้ว' : '✓ บันทึกร่างแล้ว';
        $('disc-save-msg').hidden = false;
      }
    }

    // --- Reuse the proven full-screen #aerial-modal (pinch-zoom, pan, layers, exact center) ---
    function stopDiscGpsTrack() {
      if (discGpsWatchId != null && navigator.geolocation) {
        try { navigator.geolocation.clearWatch(discGpsWatchId); } catch (e) {}
        discGpsWatchId = null;
      }
      if (discWakeLock) {
        try { discWakeLock.release(); } catch (e) {}
        discWakeLock = null;
      }
    }

    function updateDrawModeButtons() {
      var map = { tap: 'btn-draw-tap', free: 'btn-draw-free', gps: 'btn-draw-gps' };
      Object.keys(map).forEach(function (k) {
        var b = $(map[k]);
        if (!b) return;
        var active = discDrawMode === k;
        b.className = active ? 'btn btn-sm' : 'btn btn-sec btn-sm';
        b.style.background = active ? (k === 'gps' ? '#dc2626' : '#be185d') : '';
      });
      if ($('aerial-toast') && currentDisc && aerialEditSession) {
        $('aerial-toast').hidden = false;
        if (currentDisc.kind === 'new_sale_parcel') {
          $('aerial-toast').textContent = discTempGeom
            ? ('📍 หมุดแปลง: ' + discTempGeom.coordinates[1].toFixed(5) + ', ' + discTempGeom.coordinates[0].toFixed(5) + ' · แตะเพื่อย้าย · หุบ/กางซูมได้')
            : 'แตะจุดที่ต้องการปักหมุดแปลงขาย (เลื่อนและหุบ/กางนิ้วซูมได้เหมือนแผนที่ปกติ)';
        } else {
          var len = discTempGeom && discTempGeom.coordinates ? Math.round(lineLenM(discTempGeom.coordinates)) : 0;
          var cnt = discTempGeom && discTempGeom.coordinates ? discTempGeom.coordinates.length : 0;
          var hint = discDrawMode === 'free' ? '✏️ ลาก 1 นิ้วขีดเส้น (2 นิ้วหุบ/กางซูม)'
            : (discDrawMode === 'gps' ? '🚗 กำลังเก็บเส้น GPS (เปิดจอค้างไว้)' : '📍 แตะทีละจุดตามแนวถนน (ลากเลื่อน/หุบ-กางซูมได้)');
          $('aerial-toast').textContent = hint + (cnt >= 2 ? (' · ยาว ~' + len + ' ม. (' + cnt + ' จุด)') : '');
        }
      }
    }

    function openDiscMapModal() {
      if (!currentDisc || typeof openAerialEditRef !== 'function') return;
      discTempGeom = currentDisc.geometry ? JSON.parse(JSON.stringify(currentDisc.geometry)) : null;
      var isRoad = currentDisc.kind === 'new_road_unit';
      discDrawMode = isRoad ? 'tap' : 'tap';
      var session = {
        mode: isRoad ? 'road' : 'pin',
        drawMode: discDrawMode,
        disc: currentDisc,
        tempGeom: discTempGeom,
        onRefreshToast: updateDrawModeButtons,
        onClose: stopDiscGpsTrack,
        onTapLngLat: function (pt) {
          if (currentDisc.kind === 'new_sale_parcel') {
            discTempGeom = { type: 'Point', coordinates: pt };
            session.tempGeom = discTempGeom;
            updateDrawModeButtons();
            redrawAerialIfOpen();
          } else if (currentDisc.kind === 'new_road_unit' && discDrawMode === 'tap') {
            if (!discTempGeom || discTempGeom.type !== 'LineString') discTempGeom = { type: 'LineString', coordinates: [pt] };
            else discTempGeom.coordinates.push(pt);
            session.tempGeom = discTempGeom;
            updateDrawModeButtons();
            redrawAerialIfOpen();
          }
        },
        onFreePoint: function (pt, isStart) {
          if (!discTempGeom || discTempGeom.type !== 'LineString') discTempGeom = { type: 'LineString', coordinates: [pt] };
          else {
            var coords = discTempGeom.coordinates;
            var last = coords[coords.length - 1];
            if (isStart || !last || haversineM(last[1], last[0], pt[1], pt[0]) >= 2) coords.push(pt);
          }
          session.tempGeom = discTempGeom;
          updateDrawModeButtons();
          redrawAerialIfOpen();
        },
        onFreeEnd: function () {
          if (discTempGeom && discTempGeom.type === 'LineString' && discTempGeom.coordinates.length > 3) {
            discTempGeom.coordinates = simplifyRoadLine(discTempGeom.coordinates, 0.000022);
            session.tempGeom = discTempGeom;
          }
          updateDrawModeButtons();
          redrawAerialIfOpen();
        }
      };
      openAerialEditRef(session);
    }

    if ($('btn-draw-tap')) $('btn-draw-tap').onclick = function () {
      stopDiscGpsTrack(); discDrawMode = 'tap';
      if (aerialEditSession) aerialEditSession.drawMode = 'tap';
      updateDrawModeButtons();
    };
    if ($('btn-draw-free')) $('btn-draw-free').onclick = function () {
      stopDiscGpsTrack(); discDrawMode = 'free';
      if (aerialEditSession) aerialEditSession.drawMode = 'free';
      updateDrawModeButtons();
    };
    if ($('btn-draw-gps')) $('btn-draw-gps').onclick = function () {
      if (discDrawMode === 'gps') {
        stopDiscGpsTrack(); discDrawMode = 'tap';
        if (aerialEditSession) aerialEditSession.drawMode = 'tap';
        updateDrawModeButtons(); return;
      }
      if (!navigator.geolocation) { alert('อุปกรณ์นี้ไม่รองรับ GPS'); return; }
      discDrawMode = 'gps';
      if (aerialEditSession) aerialEditSession.drawMode = 'gps';
      if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
        navigator.wakeLock.request('screen').then(function (wl) { discWakeLock = wl; }).catch(function () {});
      }
      discGpsWatchId = navigator.geolocation.watchPosition(function (pos) {
        var pt = [pos.coords.longitude, pos.coords.latitude];
        if (!discTempGeom || discTempGeom.type !== 'LineString') discTempGeom = { type: 'LineString', coordinates: [pt] };
        else {
          var last = discTempGeom.coordinates[discTempGeom.coordinates.length - 1];
          if (!last || haversineM(last[1], last[0], pt[1], pt[0]) >= 5) discTempGeom.coordinates.push(pt);
        }
        if (aerialEditSession) aerialEditSession.tempGeom = discTempGeom;
        updateDrawModeButtons();
        redrawAerialIfOpen();
      }, function () {}, { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 });
      updateDrawModeButtons();
    };
    if ($('btn-aerial-undo')) $('btn-aerial-undo').onclick = function () {
      if (discTempGeom && discTempGeom.type === 'LineString' && discTempGeom.coordinates.length) {
        discTempGeom.coordinates.pop();
        if (!discTempGeom.coordinates.length) discTempGeom = null;
        if (aerialEditSession) aerialEditSession.tempGeom = discTempGeom;
        updateDrawModeButtons(); redrawAerialIfOpen();
      }
    };
    if ($('btn-aerial-clear')) $('btn-aerial-clear').onclick = function () {
      discTempGeom = null;
      if (aerialEditSession) aerialEditSession.tempGeom = null;
      updateDrawModeButtons(); redrawAerialIfOpen();
    };
    if ($('btn-aerial-gpspin')) $('btn-aerial-gpspin').onclick = function () {
      if (!gpsPos) { requestGps(false); alert('กำลังรับสัญญาณ GPS กรุณารอสักครู่แล้วกดอีกครั้ง'); return; }
      discTempGeom = { type: 'Point', coordinates: [Number(gpsPos.lng.toFixed(6)), Number(gpsPos.lat.toFixed(6))] };
      currentDisc.locationOrigin = 'field_gps';
      if (aerialEditSession) aerialEditSession.tempGeom = discTempGeom;
      updateDrawModeButtons();
      if ($('btn-aerial-me')) $('btn-aerial-me').click();
      else redrawAerialIfOpen();
    };
    if ($('btn-aerial-disc-done')) $('btn-aerial-disc-done').onclick = function () {
      if (!currentDisc) return;
      if (currentDisc.kind === 'new_road_unit' && (!discTempGeom || discTempGeom.coordinates.length < 2)) {
        alert('กรุณาแตะหรือขีดเส้นอย่างน้อย 2 จุดสำหรับแนวถนนใหม่');
        return;
      }
      if (currentDisc.kind === 'new_sale_parcel' && (!discTempGeom || discTempGeom.type !== 'Point')) {
        alert('กรุณาแตะบนแผนที่เพื่อปักหมุดแปลงขาย');
        return;
      }
      currentDisc.geometry = discTempGeom;
      if (currentDisc.passbyLat != null && currentDisc.passbyLng != null) {
        currentDisc.locationOrigin = 'driveby_adjusted';
        var refPt = discTempGeom.type === 'Point' ? discTempGeom.coordinates : discTempGeom.coordinates[Math.floor(discTempGeom.coordinates.length / 2)];
        currentDisc.adjustDistanceM = Math.round(haversineM(currentDisc.passbyLat, currentDisc.passbyLng, refPt[1], refPt[0]) * 10) / 10;
      } else if (currentDisc.locationOrigin !== 'field_gps') {
        currentDisc.locationOrigin = 'aerial_pin';
      }
      if (discTempGeom.type === 'LineString') currentDisc.lengthM = lineLenM(discTempGeom.coordinates);
      currentUnit = makeVirtualDiscoveryUnit(currentDisc);
      updateDiscPosSummary(currentDisc);
      saveCurrentDiscovery(false, true);
      if (typeof closeAerialModalRef === 'function') closeAerialModalRef();
    };

    // Quick buttons on Overview Map
    if ($('btn-disc-passby')) $('btn-disc-passby').onclick = function () {
      var now = new Date().toISOString();
      var d = {
        id: makeDiscId('new_sale_parcel'),
        kind: 'new_sale_parcel',
        status: 'pending_location',
        locationOrigin: 'driveby_pending',
        geometry: null,
        passbyLat: gpsPos ? Number(gpsPos.lat.toFixed(6)) : null,
        passbyLng: gpsPos ? Number(gpsPos.lng.toFixed(6)) : null,
        passbyAccuracyM: gpsPos && isFinite(gpsPos.acc) ? Math.round(gpsPos.acc) : null,
        passbyAt: now,
        title: '',
        note: '',
        createdAt: now,
        updatedAt: now
      };
      if (!gpsPos) requestGps(false);
      discoveries[d.id] = d;
      saveDiscoveries();
      renderDiscoveryList();
      openDiscoveryForm(d);
    };
    if ($('btn-disc-new')) $('btn-disc-new').onclick = function () {
      var now = new Date().toISOString();
      var d = {
        id: makeDiscId('new_sale_parcel'),
        kind: 'new_sale_parcel',
        status: 'draft',
        locationOrigin: 'aerial_pin',
        geometry: null,
        title: '',
        note: '',
        createdAt: now,
        updatedAt: now
      };
      openDiscoveryForm(d);
    };
    if ($('btn-disc-list-toggle')) $('btn-disc-list-toggle').onclick = function () {
      if ($('disc-list-card')) $('disc-list-card').hidden = !$('disc-list-card').hidden;
      renderDiscoveryList();
    };
    if ($('disc-drawer')) $('disc-drawer').addEventListener('toggle', function () {
      if (this.open) {
        renderDiscoveryList();
        if ($('disc-list-card') && Object.keys(discoveries).length > 0) $('disc-list-card').hidden = false;
      }
    });
    if ($('btn-disc-kind-sale')) $('btn-disc-kind-sale').onclick = function () {
      if (!currentDisc) return;
      if (currentDisc.kind !== 'new_sale_parcel') {
        currentDisc.kind = 'new_sale_parcel';
        if (currentDisc.geometry && currentDisc.geometry.type !== 'Point') currentDisc.geometry = null;
        updateDiscKindUi('new_sale_parcel');
        updateDiscPosSummary(currentDisc);
      }
    };
    if ($('btn-disc-kind-road')) $('btn-disc-kind-road').onclick = function () {
      if (!currentDisc) return;
      if (currentDisc.kind !== 'new_road_unit') {
        currentDisc.kind = 'new_road_unit';
        if (currentDisc.geometry && currentDisc.geometry.type !== 'LineString') currentDisc.geometry = null;
        updateDiscKindUi('new_road_unit');
        updateDiscPosSummary(currentDisc);
      }
    };
    if ($('btn-disc-open-map')) $('btn-disc-open-map').onclick = openDiscMapModal;
    if ($('btn-disc-gps-here')) $('btn-disc-gps-here').onclick = function () {
      if (!currentDisc) return;
      if (!gpsPos) { requestGps(false); alert('กำลังรับสัญญาณ GPS กรุณารอสักครู่แล้วกดอีกครั้ง'); return; }
      currentDisc.geometry = { type: 'Point', coordinates: [Number(gpsPos.lng.toFixed(6)), Number(gpsPos.lat.toFixed(6))] };
      currentDisc.locationOrigin = 'field_gps';
      currentDisc.gpsLat = Number(gpsPos.lat.toFixed(6));
      currentDisc.gpsLng = Number(gpsPos.lng.toFixed(6));
      currentDisc.gpsAccuracyM = isFinite(gpsPos.acc) ? Math.round(gpsPos.acc) : null;
      currentUnit = makeVirtualDiscoveryUnit(currentDisc);
      updateDiscPosSummary(currentDisc);
      saveCurrentDiscovery(false, true);
    };
    if ($('btn-disc-aerial')) $('btn-disc-aerial').onclick = function () {
      if (!currentDisc) return;
      saveCurrentDiscovery(false, true);
      currentUnit = makeVirtualDiscoveryUnit(currentDisc);
      if (typeof openAerialModalRef === 'function') openAerialModalRef();
    };
    if ($('btn-disc-save-draft')) $('btn-disc-save-draft').onclick = function () { saveCurrentDiscovery(false, false); };
    if ($('btn-disc-save-ready')) $('btn-disc-save-ready').onclick = function () { saveCurrentDiscovery(true, false); };
    if ($('btn-disc-delete')) $('btn-disc-delete').onclick = function () {
      if (!currentDisc) return;
      if (!window.confirm('ยืนยันลบรายการพบใหม่นี้และภาพถ่ายทั้งหมดของรายการนี้ถาวร (ไม่มีการสำรองอัตโนมัติ)?')) return;
      var delId = currentDisc.id;
      delete discoveries[delId];
      saveDiscoveries();
      delete photoCountsByUnit[delId];
      openPhotoDb().then(function (db) {
        if (!db) return;
        var tx = db.transaction(['photos', 'originals'], 'readwrite');
        var idx = tx.objectStore('photos').index('by_unit');
        var req = idx.getAllKeys(delId);
        req.onsuccess = function () {
          var keys = req.result || [];
          for (var k = 0; k < keys.length; k++) {
            tx.objectStore('photos').delete(keys[k]);
            tx.objectStore('originals').delete(keys[k]);
          }
        };
        tx.oncomplete = function () { refreshPhotoCounts(); };
      });
      currentDisc = null; currentUnit = null;
      setMobileViewUrl('');
      $('view-discovery').hidden = true;
      $('view-list').hidden = false;
      window.scrollTo(0, 0);
      renderDiscoveryList();
      drawOverviewMap();
    };
    if ($('btn-disc-back')) $('btn-disc-back').onclick = function () {
      if (discAutoSaveTimer) { clearTimeout(discAutoSaveTimer); discAutoSaveTimer = null; }
      if (currentDisc) {
        var hasContent = Boolean(
          discoveries[currentDisc.id] ||
          currentDisc.geometry ||
          currentDisc.passbyLat != null ||
          ($('disc-title') && $('disc-title').value.trim()) ||
          ($('disc-note') && $('disc-note').value.trim()) ||
          ($('disc-price') && $('disc-price').value.trim()) ||
          ($('disc-surface') && $('disc-surface').value) ||
          (photoCountsByUnit[currentDisc.id] > 0)
        );
        if (hasContent) saveCurrentDiscovery(false, true);
      }
      currentDisc = null; currentUnit = null;
      setMobileViewUrl('');
      $('view-discovery').hidden = true;
      $('view-list').hidden = false;
      window.scrollTo(0, 0);
      renderDiscoveryList();
      drawOverviewMap();
    };
    if ($('layer-discoveries')) $('layer-discoveries').onchange = function () {
      showDiscoveryLayer = this.checked;
      drawOverviewMap();
    };

    // Reuse exact same voice-to-text helper for discovery note!
    bindVoiceInput($('btn-disc-voice'), $('disc-note'), $('disc-voice-status'), function () {
      saveCurrentDiscovery(false, true);
    });

    // Export Field Discoveries JSON (self-contained with original photos; auto-splits parts if >24MB so PC import never exceeds 64MB body limit)
    function blobToDataUrl(blob) {
      return new Promise(function (resolve, reject) {
        var r = new FileReader();
        r.onload = function () { resolve(r.result); };
        r.onerror = function () { reject(r.error || new Error('อ่านไฟล์ภาพไม่สำเร็จ')); };
        r.readAsDataURL(blob);
      });
    }
    // Auto-save discovery draft on input so closing/navigating away never silently loses field notes
    ['disc-title', 'disc-price', 'disc-price-unit', 'disc-area', 'disc-phone', 'disc-land-cond', 'disc-constr-status', 'disc-surface', 'disc-cw', 'disc-row', 'disc-note'].forEach(function (id) {
      if (!$(id)) return;
      var onChange = function () {
        if (!currentDisc) return;
        if (discAutoSaveTimer) clearTimeout(discAutoSaveTimer);
        discAutoSaveTimer = setTimeout(function () { discAutoSaveTimer = null; saveCurrentDiscovery(false, true); }, 600);
      };
      $(id).addEventListener('input', onChange);
      $(id).addEventListener('change', onChange);
    });

    if ($('btn-disc-export')) $('btn-disc-export').onclick = function () {
      if (discExportBusy) return;
      var list = Object.keys(discoveries).map(function (k) { return Object.assign({}, discoveries[k]); });
      if (!list.length) { alert('ยังไม่มีรายการพบใหม่หน้างานให้ส่งออก'); return; }
      discExportBusy = true;
      var expBtn = $('btn-disc-export');
      if (expBtn) { expBtn.disabled = true; expBtn.textContent = 'กำลังเตรียมไฟล์…'; }
      var missingOriginals = 0;
      openPhotoDb().then(function (db) {
        var tasks = list.map(function (d) {
          if (!db) return Promise.resolve(d);
          return new Promise(function (resolve) {
            var tx = db.transaction(['photos', 'originals'], 'readonly');
            var req = tx.objectStore('photos').index('by_unit').getAll(d.id);
            req.onsuccess = function () {
              var recs = req.result || [];
              if (!recs.length) { resolve(d); return; }
              Promise.all(recs.map(function (p) {
                return new Promise(function (resP) {
                  if (p.dataUrl && p.dataUrl.indexOf('data:image/') === 0) {
                    resP({ filename: p.filename, captureKind: p.captureKind || 'field', takenAt: p.takenAt || '', gpsLat: p.gpsLat, gpsLng: p.gpsLng, gpsAccuracyM: p.gpsAccuracyM, locationSource: p.locationSource || 'none', reviewer: p.reviewer || d.reviewer || '', deviceId: getDeviceId(), dataUrl: p.dataUrl });
                    return;
                  }
                  var oReq = tx.objectStore('originals').get(p.id);
                  oReq.onsuccess = function () {
                    var orig = oReq.result;
                    if (!orig || !orig.blob) { missingOriginals++; resP(null); return; }
                    blobToDataUrl(orig.blob).then(function (dataUrl) {
                      resP({ filename: p.filename, captureKind: p.captureKind || 'field', takenAt: p.takenAt || '', gpsLat: p.gpsLat, gpsLng: p.gpsLng, gpsAccuracyM: p.gpsAccuracyM, locationSource: p.locationSource || 'none', reviewer: p.reviewer || d.reviewer || '', deviceId: getDeviceId(), dataUrl: dataUrl });
                    }, function () { missingOriginals++; resP(null); });
                  };
                  oReq.onerror = function () { missingOriginals++; resP(null); };
                });
              })).then(function (photos) {
                d.photos = photos.filter(Boolean);
                resolve(d);
              });
            };
            req.onerror = function () { resolve(d); };
          });
        });
        return Promise.all(tasks).then(function (outList) {
          var MAX_PART_CHARS = 24 * 1024 * 1024;
          var chunks = [[]], curChars = 0;
          for (var ci = 0; ci < outList.length; ci++) {
            var est = JSON.stringify(outList[ci]).length;
            if (chunks[chunks.length - 1].length > 0 && curChars + est > MAX_PART_CHARS) {
              chunks.push([]); curChars = 0;
            }
            chunks[chunks.length - 1].push(outList[ci]);
            curChars += est;
          }
          var dt = new Date().toISOString().slice(0, 10);
          var br = (pack && pack.branch) || 'branch';
          var rev = (function () { try { return localStorage.getItem(REVIEWER_KEY) || ''; } catch (e) { return ''; } })();
          chunks.forEach(function (chunk, idx) {
            var payload = {
              format: 'road-field-discoveries-v1',
              schemaVersion: 1,
              part: idx + 1,
              totalParts: chunks.length,
              deviceId: getDeviceId(),
              branch: (pack && pack.branch) || '',
              province: (pack && pack.province) || '',
              reviewer: rev,
              exportedAt: new Date().toISOString(),
              count: chunk.length,
              discoveries: chunk
            };
            var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'field-discoveries-' + br + '-' + dt + (chunks.length > 1 ? ('-part' + (idx + 1) + 'of' + chunks.length) : '') + '.json';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 3000);
          });
          if (missingOriginals > 0) {
            alert('คำเตือน: มีภาพต้นฉบับหายไป ' + missingOriginals + ' ภาพ ไม่สามารถรวมในไฟล์ส่งออกได้ กรุณาตรวจสอบก่อนล้างข้อมูล');
          }
        });
      }).catch(function (err) {
        alert('ส่งออกรายการพบใหม่ไม่สำเร็จ: ' + (err && err.message ? err.message : err));
      }).finally(function () {
        discExportBusy = false;
        if (expBtn) { expBtn.disabled = false; expBtn.textContent = '📤 ส่งออกพบใหม่'; }
      });
    };

    loadDiscoveries();
  })();
  $('btn-save-unit').onclick = function () { if (autoSaveTimer) clearTimeout(autoSaveTimer); autoSaveTimer = null; saveCurrentUnit(false, false, false); };
  $('btn-save-back').onclick = function () { if (autoSaveTimer) clearTimeout(autoSaveTimer); autoSaveTimer = null; saveCurrentUnit(true, false, false); };
  $('btn-ready-unit').onclick = function () { if (autoSaveTimer) clearTimeout(autoSaveTimer); autoSaveTimer = null; saveCurrentUnit(true, true, false); };
  (function () {
    var dlKey = 'road_mobile_aerial_dl_v1';
    var pref = false;
    try {
      var sv = localStorage.getItem(dlKey);
      if (sv === '1' || sv === '0') pref = sv === '1';
    } catch (e) {}
    if ($('photo-save-dl')) {
      $('photo-save-dl').checked = pref;
      $('photo-save-dl').onchange = function () {
        var on = this.checked;
        if ($('aerial-save-dl')) $('aerial-save-dl').checked = on;
        try { localStorage.setItem(dlKey, on ? '1' : '0'); } catch (e) {}
      };
    }
  })();
  $('in-photo-cam').onchange = function (ev) {
    var fs = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (!fs.length) return;
    var shouldDl = Boolean($('photo-save-dl') && $('photo-save-dl').checked && currentUnit && currentUnit.id);
    if (!shouldDl || !mobilePhotos || typeof mobilePhotos.catalog !== 'function') {
      handlePhotoFiles(fs);
      return;
    }
    var uid = currentUnit.id;
    mobilePhotos.catalog(uid).then(function (before) {
      var seen = Object.create(null);
      for (var i = 0; i < before.length; i++) if (before[i] && before[i].id) seen[before[i].id] = true;
      return Promise.resolve(mobilePhotos.saveFiles(fs)).then(function () {
        return mobilePhotos.catalog(uid);
      }).then(async function (after) {
        for (var j = 0; j < after.length; j++) {
          var rec = after[j];
          if (!rec || !rec.id || seen[rec.id]) continue;
          try {
            var blob = await mobilePhotos.original(rec.id);
            if (!blob) continue;
            var dlUrl = URL.createObjectURL(blob);
            var dlA = document.createElement('a');
            dlA.href = dlUrl;
            dlA.download = rec.filename || 'photo.jpg';
            document.body.appendChild(dlA);
            dlA.click();
            dlA.remove();
            setTimeout((function (u) { return function () { try { URL.revokeObjectURL(u); } catch (e) {} }; })(dlUrl), 2500);
          } catch (e) {}
        }
      });
    }).catch(function () { handlePhotoFiles(fs); });
  };
  $('in-photo-gal').onchange = function (ev) { var fs = Array.from(ev.target.files || []); ev.target.value = ''; if (fs.length) handlePhotoFiles(fs); };
  refreshPhotoCounts(function () { if (pack) renderList(); });

  // Register Service Worker when served over HTTP/HTTPS (PWA offline shell)
  if (${isPwaRoute ? 'true' : 'false'} && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
    try { navigator.serviceWorker.register(${JSON.stringify(swHref)}); } catch (e) {}
  }

  // Request persistent storage on supported browsers to reduce ITP/quota eviction risk
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(function () {});
    }
  } catch (e) {}

  try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch(e) {}
  window.addEventListener('pageshow', function() { if (!$('view-list').hidden) window.scrollTo(0,0); });
  window.addEventListener('resize', function () {
    if (currentUnit && $('view-form') && !$('view-form').hidden) {
      fitMiniMapToViewport();
      drawMiniMap(currentUnit, false);
    }
  });

  function bootSurvey() {
  // Respect explicit user state (manual pack or cleared) before falling back to EMBEDDED_PACK.
  var bootState = null;
  var storedPack = null;
  try { bootState = JSON.parse(localStorage.getItem(PACK_STATE_KEY) || 'null'); } catch (e) {}
  try { storedPack = JSON.parse(localStorage.getItem(PACK_KEY) || 'null'); } catch (e) {}

  if (bootState && bootState.mode === 'manual' && bootState.storage !== 'idb' && storedPack && storedPack.units) {
    try { setPack(storedPack, false); }
    catch (e) { alert('ชุดสำรวจที่เคยเก็บในเครื่องอ่านไม่ได้ กรุณาโหลดไฟล์ชุดสำรวจอีกครั้ง'); $('pack-loader-card').hidden = false; renderList(); }
  } else if (bootState && bootState.mode === 'manual' && (!storedPack || bootState.storage === 'idb')) {
    loadPacksFromIdb(function (idbPrimary, idbComp, idbGrid, idbExcl) {
      if (idbGrid) overlayGrid4000 = idbGrid;
      if (idbExcl) overlayExcludedUnits = idbExcl;
      if (idbPrimary && idbPrimary.units) {
        try { setPack(idbPrimary, false, idbComp || undefined); }
        catch (e) { alert('ชุดสำรวจที่เคยเก็บในเครื่องอ่านไม่ได้ กรุณาโหลดไฟล์ชุดสำรวจอีกครั้ง'); $('pack-loader-card').hidden = false; renderList(); }
      } else {
        $('pack-loader-card').hidden = false;
        renderList();
      }
    });
  } else if (bootState && bootState.mode === 'cleared' && (!EMBEDDED_PACK || !EMBEDDED_PACK.packId || EMBEDDED_PACK.packId === bootState.embeddedPackId)) {
    $('pack-loader-card').hidden = false;
    renderList();
  } else if (EMBEDDED_PACK && EMBEDDED_PACK.units) {
    try {
      validatePack(EMBEDDED_PACK);
      if (storedPack && !sameScope(storedPack, EMBEDDED_PACK)) {
        setPack(storedPack, false);
        alert('ชุดที่เปิดมาเป็นคนละสำนักงาน ระบบคงงานเดิมไว้ กรุณาส่งออกและตรวจรับก่อนล้างข้อมูลเพื่อเปลี่ยนสำนักงาน');
      } else {
        if (storedPack && salesPack(storedPack) !== salesPack(EMBEDDED_PACK)) setPack(storedPack, false);
        setPack(EMBEDDED_PACK, true);
        refreshPhotoCounts(function() { renderList(); });
      }
    } catch (e) { alert('ชุดสำรวจที่ฝังมากับไฟล์ไม่ถูกต้อง: ' + e.message); $('pack-loader-card').hidden = false; renderList(); }
  } else if (storedPack && storedPack.units) {
    try { setPack(storedPack, false); }
    catch (e) { alert('ชุดสำรวจที่เคยเก็บในเครื่องอ่านไม่ได้ กรุณาโหลดไฟล์ชุดสำรวจอีกครั้ง'); $('pack-loader-card').hidden = false; renderList(); }
  } else {
    $('pack-loader-card').hidden = false;
    renderList();
  }
  }
  if (mobileBackup.hasPendingRestore()) {
    localBackupBusy = true;
    mobileBackup.recoverPendingRestore().then(function () {
      localBackupBusy = false;
      bootSurvey();
    }).catch(function (error) {
      alert('กู้คืนข้อมูลที่ค้างยังไม่สำเร็จ กรุณาเพิ่มพื้นที่ว่างแล้วเปิดแอปใหม่: ' + error.message);
    });
  } else {
    bootSurvey();
  }
  if (pendingGdriveRestore()) {
    setGdriveStatus('⚠️ มีงานกู้คืน Drive ค้าง กรุณาเชื่อมต่อบัญชีเดิมและกดกู้คืนซ้ำจนตรวจภาพครบ');
  }
})();
</script>
</body>
</html>`;
}
