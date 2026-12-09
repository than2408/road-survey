import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { bounds, createPointInUnitTester, distanceToUnit } from './geo.mjs';
import { interpretFactor2Osm, interpretOsm, matchRoadNameScore } from './osm.mjs';
import { suggestLandUse, supportLandUseWithPoi } from './server.mjs';

const DEFAULT_DB_PATH = fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url));
const DATA_DIR = fileURLToPath(new URL('./data/', import.meta.url));
const LEGACY_UBON_POI_CACHE = fileURLToPath(new URL('./data/osm-ubon-pois-cache.json', import.meta.url));
const LEGACY_UBON_ROAD_CACHE = fileURLToPath(new URL('./data/osm-ubon-roads-cache.json', import.meta.url));
const YEAR = String(new Date().getFullYear() + 543);

function parseArgs(argv = process.argv.slice(2)) {
  const opts = { db: DEFAULT_DB_PATH, province: '', branch: '', includeExcluded: false, offline: false, idsStdin: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db' && argv[i + 1]) opts.db = argv[++i];
    else if (a === '--province' && argv[i + 1]) opts.province = String(argv[++i]).trim();
    else if (a === '--branch' && argv[i + 1]) opts.branch = String(argv[++i]).trim();
    else if (a === '--include-excluded') opts.includeExcluded = true;
    else if (a === '--offline') opts.offline = true;
    else if (a === '--ids-stdin') opts.idsStdin = true;
  }
  return opts;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '', inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

async function fetchArcGisGeoJson(layerUrl) {
  const res = await fetch(`${layerUrl}/query?where=1%3D1&outFields=*&outSR=4326&f=geojson`, { signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw Error(`ArcGIS HTTP ${res.status} for ${layerUrl}`);
  const data = await res.json();
  if (data.error) throw Error(data.error.message || 'ArcGIS error');
  if (!data.exceededTransferLimit && !data.properties?.exceededTransferLimit) return data;
  // Paginate cleanly via returnIdsOnly + chunked objectIds when server truncates results
  const idRes = await fetch(`${layerUrl}/query?where=1%3D1&returnIdsOnly=true&f=json`, { signal: AbortSignal.timeout(25000) });
  if (!idRes.ok) return data;
  const idJson = await idRes.json();
  const ids = Array.isArray(idJson.objectIds) ? idJson.objectIds : [];
  if (!ids.length) return data;
  const allFeatures = [];
  for (let i = 0; i < ids.length; i += 350) {
    const chunk = ids.slice(i, i + 350);
    const body = new URLSearchParams({ objectIds: chunk.join(','), outFields: '*', outSR: '4326', f: 'geojson' });
    const cRes = await fetch(`${layerUrl}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(30000)
    });
    if (!cRes.ok) throw Error(`ArcGIS chunk HTTP ${cRes.status} for ${layerUrl}`);
    const cJson = await cRes.json();
    if (cJson.error) throw Error(cJson.error.message || 'ArcGIS chunk error');
    if (Array.isArray(cJson.features)) allFeatures.push(...cJson.features);
  }
  return { type: 'FeatureCollection', features: allFeatures };
}

async function discoverDptLayers(provinceCode) {
  const serviceUrl = `https://dptgis.dpt.go.th/arcgis/rest/services/dds2/PLLU${provinceCode}/MapServer`;
  const res = await fetch(`${serviceUrl}?f=json`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw Error(`DPT MapServer HTTP ${res.status} for PLLU${provinceCode}`);
  const meta = await res.json();
  if (meta.error) throw Error(meta.error.message || `DPT MapServer error for PLLU${provinceCode}`);
  const layers = Array.isArray(meta.layers) ? meta.layers : [];
  const plrcLayers = layers.filter(l => /^PLRC(?:_|$)/i.test(String(l.name || '').trim()));
  const lawLayers = layers.filter(l => /^LAW/i.test(String(l.name || '').trim()));
  return { serviceUrl, plrcLayers, lawLayers };
}

async function fetchDgaCitizenInfo(url, kind, bbox) {
  const [south, west, north, east] = bbox;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Error(`DGA HTTP ${res.status}`);
  const text = (await res.text()).replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map(h => h.trim().toLowerCase());
  const idx = names => headers.findIndex(h => names.some(n => h.includes(n)));
  const iLat = idx(['ละติจูด', 'latitude', 'lat']);
  const iLng = idx(['ลองติจูด', 'ลองจิจูด', 'longitude', 'lng', 'lon']);
  const iName = idx(['หน่วยงาน', 'orgname', 'name_th', 'location_name', 'hname', 'name']);
  const iType = idx(['กระทรวง', 'กรม', 'orgtype', 'type', 'category', 'ministry', 'dept']);
  const iValid = idx(['หมุดที่ไม่พบความผิดปกติ']);
  const iAddr = idx(['ที่อยู่จุดบริการ', 'province', 'changwat', 'จังหวัด']);

  const features = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = parseCsvLine(lines[i]);
    if (iValid >= 0 && String(cols[iValid] || '').trim().toUpperCase() === 'N') continue;
    const lat = Number(cols[iLat]);
    const lng = Number(cols[iLng]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < south || lat > north || lng < west || lng > east) continue;
    const name = String(cols[iName] || '').trim();
    const orgType = iType >= 0 ? String(cols[iType] || '').trim() : '';
    const prov = iAddr >= 0 ? String(cols[iAddr] || '').trim() : '';
    if (!name) continue;
    features.push({
      type: 'Feature',
      id: `${kind}:${i}`,
      properties: { name, kind, orgType, province: prov, source: 'DGA CITIZENinfo' },
      geometry: { type: 'Point', coordinates: [lng, lat] }
    });
  }
  return features;
}

async function fetchOverpassBulk(query, cachePath, label) {
  if (existsSync(cachePath)) {
    const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (Array.isArray(cached.elements) && cached.elements.length > 0) {
      console.log(`[${label}] Loaded ${cached.elements.length} elements from cache`);
      return cached;
    }
  }
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ];
  let lastErr;
  for (const ep of endpoints) {
    try {
      console.log(`[${label}] Querying ${ep}...`);
      const res = await fetch(ep, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
          'User-Agent': 'road-data-workbench/1.0 (local GIS valuation QA)'
        },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(90000)
      });
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json?.elements) || json.remark) {
        throw Error(`Overpass incomplete response${json?.remark ? `: ${json.remark}` : ''}`);
      }
      writeFileSync(cachePath, JSON.stringify(json));
      console.log(`[${label}] Downloaded ${json.elements.length} elements`);
      return json;
    } catch (e) {
      lastErr = e;
      console.log(`[${label}] Failed on ${ep}: ${e.message}`);
    }
  }
  throw lastErr;
}

function upsertRefDataset(db, { title, category, provider, versionLabel, sourceUrl, provinceCode, geojson, note }) {
  const now = new Date().toISOString();
  const existing = db.prepare(`SELECT id FROM reference_datasets WHERE category=? AND province_code=?`).get(category, provinceCode);
  const count = geojson.features?.length || 0;
  if (existing) {
    db.prepare(`UPDATE reference_datasets SET title=?, provider=?, version_label=?, source_url=?, imported_at=?, feature_count=?, geojson=?, note=? WHERE id=?`)
      .run(title, provider, versionLabel, sourceUrl, now, count, JSON.stringify(geojson), note, existing.id);
    return existing.id;
  }
  const res = db.prepare(`INSERT INTO reference_datasets(title,category,provider,version_label,published_date,source_url,imported_at,feature_count,geojson,note,province_code)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(title, category, provider, versionLabel, '', sourceUrl, now, count, JSON.stringify(geojson), note, provinceCode);
  return res.lastInsertRowid;
}

function dgaPoiCode(feat) {
  const kind = feat.properties?.kind;
  const n = String(feat.properties?.name || '');
  if (kind === 'health') {
    if (/รพ\.สต|ส่งเสริมสุขภาพตำบล|สถานีอนามัย|ศูนย์บริการสาธารณสุข/u.test(n)) return 'H02';
    return 'H01';
  }
  if (/สถานีตำรวจ|สภ\./u.test(n)) return 'G04';
  if (/โรงเรียน|วิทยาลัย|มหาวิทยาลัย/u.test(n)) return 'E01';
  if (/ที่ว่าการอำเภอ|ศาลากลาง|เทศบาล|อบต\.|องค์การบริหาร|สำนักงานที่ดิน|ศาล/u.test(n)) return 'G01';
  return 'G02';
}

function dgaOsmTag(feat) {
  const kind = feat.properties?.kind;
  const n = String(feat.properties?.name || '');
  if (kind === 'health') return /รพ\.สต|ส่งเสริมสุขภาพตำบล|สถานีอนามัย/u.test(n) ? 'amenity=clinic' : 'amenity=hospital';
  if (/สถานีตำรวจ|สภ\./u.test(n)) return 'amenity=police';
  if (/โรงเรียน/u.test(n)) return 'amenity=school';
  if (/ศาลากลาง|เทศบาล|อบต\.|ที่ว่าการอำเภอ/u.test(n)) return 'amenity=townhall';
  return 'office=government';
}

async function enrichProvinceGroup(db, provinceCode, units, opts) {
  let minS = Infinity, minW = Infinity, maxN = -Infinity, maxE = -Infinity;
  for (const u of units) {
    const [s, w, n, e] = u.bbox;
    if (s < minS) minS = s; if (w < minW) minW = w;
    if (n > maxN) maxN = n; if (e > maxE) maxE = e;
  }
  // +2.2 km buffer (~0.022 deg) for Factor 7 2 km POI rings
  const pad = 0.022;
  const scopeBbox = [minS - pad, minW - pad, maxN + pad, maxE + pad];
  const provLabel = provinceCode || 'unknown';
  console.log(`[Prov ${provLabel}] Scope: ${units.length} units, bbox=${scopeBbox.map(v => v.toFixed(4)).join(',')}`);

  // === STEP 1: Official DPT PLRC + LAW + DGA CITIZENinfo ===
  let plrcGeo = { type: 'FeatureCollection', features: [] };
  let lawGeo = { type: 'FeatureCollection', features: [] };
  let dgaFeats = [];

  if (!opts.offline && /^\d{2}$/.test(provinceCode)) {
    try {
      const { serviceUrl, plrcLayers, lawLayers } = await discoverDptLayers(provinceCode);

      if (plrcLayers.length) {
        const plrcAll = [];
        for (const l of plrcLayers) {
          try {
            const fc = await fetchArcGisGeoJson(`${serviceUrl}/${l.id}`);
            if (Array.isArray(fc.features)) plrcAll.push(...fc.features);
          } catch (e) { console.log(`[Prov ${provLabel}] DPT PLRC layer ${l.id} (${l.name}) skip:`, e.message); }
        }
        plrcGeo = { type: 'FeatureCollection', features: plrcAll };
        if (plrcAll.length) {
          upsertRefDataset(db, {
            title: `แนวถนนโครงการผังเมืองรวมจังหวัดรหัส ${provinceCode} (PLRC · PR_ROW)`,
            category: 'dpt_road_plan',
            provider: 'กรมโยธาธิการและผังเมือง (DPT)',
            versionLabel: `PLLU${provinceCode}/${plrcLayers.map(l => l.id).join(',')}`,
            sourceUrl: serviceUrl,
            provinceCode,
            geojson: plrcGeo,
            note: `แผนผังแสดงโครงการคมนาคมและขนส่ง (${plrcLayers.map(l => l.name).join(', ')})`
          });
        }
        console.log(`[Prov ${provLabel}] Saved DPT PLRC (${plrcLayers.length} layers): ${plrcGeo.features.length} features`);
      } else {
        console.log(`[Prov ${provLabel}] DPT PLRC: no PLRC_* layers published in PLLU${provinceCode}`);
      }

      if (lawLayers.length) {
        const lawAll = [];
        for (const l of lawLayers) {
          try {
            const fc = await fetchArcGisGeoJson(`${serviceUrl}/${l.id}`);
            if (Array.isArray(fc.features)) lawAll.push(...fc.features);
          } catch (e) { console.log(`[Prov ${provLabel}] DPT LAW layer ${l.id} (${l.name}) skip:`, e.message); }
        }
        lawGeo = { type: 'FeatureCollection', features: lawAll };
        if (lawAll.length) {
          upsertRefDataset(db, {
            title: `ขอบเขตกฎกระทรวงผังเมืองรวมจังหวัดรหัส ${provinceCode} (LAW${provinceCode})`,
            category: 'dpt_zoning_law',
            provider: 'กรมโยธาธิการและผังเมือง (DPT)',
            versionLabel: `PLLU${provinceCode}/${lawLayers.map(l => l.id).join(',')}`,
            sourceUrl: serviceUrl,
            provinceCode,
            geojson: lawGeo,
            note: `ขอบเขตกฎกระทรวงผังเมืองรวมที่บังคับใช้ (${lawLayers.map(l => l.name).join(', ')})`
          });
        }
        console.log(`[Prov ${provLabel}] Saved DPT LAW${provinceCode} (${lawLayers.length} layers): ${lawGeo.features.length} features`);
      } else {
        console.log(`[Prov ${provLabel}] DPT LAW: no LAW* layers published in PLLU${provinceCode}`);
      }
    } catch (e) { console.log(`[Prov ${provLabel}] DPT MapServer discovery skip:`, e.message); }
  }

  if (!opts.offline) {
    try {
      const [govFeats, healthFeats] = await Promise.all([
        fetchDgaCitizenInfo('https://data.go.th/dataset/e025d3c7-03d5-47d2-a670-54478089337d/resource/31e7fa35-3a78-4436-8d39-a2c570f7443d/download/citizeninfo_publicdata_20200314.csv', 'gov', scopeBbox),
        fetchDgaCitizenInfo('https://data.go.th/dataset/00170665-bda1-4f4a-ad7c-52dac7abc7a5/resource/2d45b0c6-75e9-4463-888d-ef364ad164fb/download/citizeninfo_health_20200314.csv', 'health', scopeBbox)
      ]);
      dgaFeats = [...govFeats, ...healthFeats];
      if (dgaFeats.length) {
        upsertRefDataset(db, {
          title: `พิกัดจุดบริการภาครัฐและสถานพยาบาลของรัฐ (DGA CITIZENinfo · จังหวัดรหัส ${provLabel})`,
          category: 'official_poi_dga',
          provider: 'สำนักงานพัฒนารัฐบาลดิจิทัล (DGA / data.go.th)',
          versionLabel: 'CITIZENinfo 2563',
          sourceUrl: 'https://data.go.th/dataset/health-citizeninfo',
          provinceCode: provinceCode || '',
          geojson: { type: 'FeatureCollection', features: dgaFeats },
          note: `จุดบริการภาครัฐ ${govFeats.length} จุด + สถานพยาบาลของรัฐ ${healthFeats.length} จุด ในขอบเขตหน่วยที่ดิน`
        });
      }
      console.log(`[Prov ${provLabel}] Saved DGA CITIZENinfo: ${govFeats.length} gov + ${healthFeats.length} health = ${dgaFeats.length} features`);
    } catch (e) { console.log(`[Prov ${provLabel}] DGA CITIZENinfo skip:`, e.message); }
  }

  // === STEP 2: Bulk OSM POIs + Roads for province/branch bbox ===
  const cacheTag = `${provLabel}${opts.branch ? `-${opts.branch}` : ''}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const poiCachePath = (provinceCode === '34' && existsSync(LEGACY_UBON_POI_CACHE))
    ? LEGACY_UBON_POI_CACHE
    : `${DATA_DIR}osm-pois-cache-${cacheTag}.json`;
  const roadCachePath = (provinceCode === '34' && existsSync(LEGACY_UBON_ROAD_CACHE))
    ? LEGACY_UBON_ROAD_CACHE
    : `${DATA_DIR}osm-roads-cache-${cacheTag}.json`;

  const bboxStr = scopeBbox.map(v => v.toFixed(5)).join(',');
  const poiQuery = `[out:json][timeout:45];(nw["amenity"](${bboxStr});nw["shop"](${bboxStr});nw["office"](${bboxStr});nw["healthcare"](${bboxStr});nw["tourism"](${bboxStr});nw["leisure"](${bboxStr});nw["industrial"](${bboxStr}););out center tags;`;
  const roadQuery = `[out:json][timeout:45];(way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential)$"](${bboxStr}););out body geom;`;

  let osmPoiRaw = { elements: [] };
  let osmRoadRaw = { elements: [] };
  if (opts.offline) {
    if (existsSync(poiCachePath)) { try { osmPoiRaw = JSON.parse(readFileSync(poiCachePath, 'utf8')); } catch {} }
    if (existsSync(roadCachePath)) { try { osmRoadRaw = JSON.parse(readFileSync(roadCachePath, 'utf8')); } catch {} }
  } else {
    osmPoiRaw = await fetchOverpassBulk(poiQuery, poiCachePath, `OSM Bulk POIs (${provLabel})`).catch(e => {
      console.log(`[OSM Bulk POIs (${provLabel})] Continuing with DGA official POIs only:`, e.message);
      return { elements: [] };
    });
    osmRoadRaw = await fetchOverpassBulk(roadQuery, roadCachePath, `OSM Bulk Roads (${provLabel})`).catch(e => {
      console.log(`[OSM Bulk Roads (${provLabel})] Continuing without bulk OSM roads:`, e.message);
      return { elements: [] };
    });
  }

  // Index OSM POIs into 2D grid (0.01 deg ~ 1.1 km)
  const CELL = 0.01;
  const poiGrid = new Map();
  const addPoiToGrid = item => {
    const gx = Math.floor(item.lng / CELL);
    const gy = Math.floor(item.lat / CELL);
    const k = `${gx},${gy}`;
    if (!poiGrid.has(k)) poiGrid.set(k, []);
    poiGrid.get(k).push(item);
  };

  let osmPoiCount = 0;
  for (const el of osmPoiRaw.elements || []) {
    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !el.tags) continue;
    addPoiToGrid({
      id: `${el.type}/${el.id}`,
      lat, lng,
      tags: el.tags,
      source: 'osm'
    });
    osmPoiCount++;
  }
  for (const f of dgaFeats) {
    const [lng, lat] = f.geometry.coordinates;
    addPoiToGrid({
      id: `dga/${f.id}`,
      lat, lng,
      tags: { name: f.properties.name, __dgaKind: f.properties.kind, __dgaCode: dgaPoiCode(f), __dgaTag: dgaOsmTag(f) },
      source: 'dga'
    });
  }
  console.log(`Indexed ${osmPoiCount} OSM POIs + ${dgaFeats.length} DGA official POIs into ${poiGrid.size} grid cells`);

  // Index OSM Roads into 2D grid
  const roadGrid = new Map();
  let osmRoadCount = 0;
  for (const el of osmRoadRaw.elements || []) {
    if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
    const coords = [];
    for (const pt of el.geometry) {
      coords.push([pt.lon, pt.lat]);
      if (pt.lon < minLng) minLng = pt.lon;
      if (pt.lon > maxLng) maxLng = pt.lon;
      if (pt.lat < minLat) minLat = pt.lat;
      if (pt.lat > maxLat) maxLat = pt.lat;
    }
    const item = { id: `way/${el.id}`, tags: el.tags || {}, coords, minLng, maxLng, minLat, maxLat };
    const x0 = Math.floor(minLng / CELL), x1 = Math.floor(maxLng / CELL);
    const y0 = Math.floor(minLat / CELL), y1 = Math.floor(maxLat / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`;
        if (!roadGrid.has(k)) roadGrid.set(k, []);
        roadGrid.get(k).push(item);
      }
    }
    osmRoadCount++;
  }
  console.log(`Indexed ${osmRoadCount} OSM Roads into ${roadGrid.size} grid cells`);

  // Prepare DPT PLRC & LAW34 for fast matching
  const plrcFeats = (plrcGeo.features || []).map(f => {
    const lines = f.geometry?.type === 'LineString' ? [f.geometry.coordinates] : f.geometry?.type === 'MultiLineString' ? f.geometry.coordinates : [];
    let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const l of lines) for (const [x, y] of l) {
      if (x < minLng) minLng = x; if (x > maxLng) maxLng = x;
      if (y < minLat) minLat = y; if (y > maxLat) maxLat = y;
    }
    return { props: f.properties || {}, lines, minLng, maxLng, minLat, maxLat };
  });
  const lawFeats = (lawGeo.features || []).map(f => ({
    props: f.properties || {},
    bbox: bounds(f.geometry),
    tester: createPointInUnitTester(f.geometry)
  }));

  // === STEP 3: Enrich all 1,107 units ===
  const nowIso = new Date().toISOString();
  const osmAsOf = osmPoiRaw.osm3s?.timestamp_osm_base || nowIso;

  const existingF7 = new Set(db.prepare(`SELECT unit_id, geometry_version FROM runs WHERE run_kind!='land_use_poi_200'`).all().map(r => `${r.unit_id}|${r.geometry_version}`));
  const existingF2Osm = new Set(db.prepare(`SELECT unit_id, geometry_version FROM runs WHERE run_kind='land_use_poi_200'`).all().map(r => `${r.unit_id}|${r.geometry_version}`));
  const insRun = db.prepare(`INSERT INTO runs(unit_id,geometry_version,run_kind,fetched_at,source,source_url,osm_as_of) VALUES(?,?,?,?,?,?,?)`);
  const insPoi = db.prepare(`INSERT INTO poi_points(run_id,osm_id,poi_code,osm_tag,name,distance_m,ring,lat,lng,osm_updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`);

  const getF2 = db.prepare(`SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND assessment_year=?`);
  const updF2 = db.prepare(`UPDATE unit_landuse_assessments SET suggested_use=?, evidence=?, updated_at=? WHERE unit_id=? AND assessment_year=?`);
  const getF1 = db.prepare(`SELECT * FROM unit_access_assessments WHERE unit_id=? AND assessment_year=?`);
  const updF1 = db.prepare(`UPDATE unit_access_assessments SET evidence=?, updated_at=? WHERE unit_id=? AND assessment_year=?`);
  const getZ = db.prepare(`SELECT result FROM zoning_results WHERE unit_id=? AND geometry_version=?`);
  const updZ = db.prepare(`UPDATE zoning_results SET result=? WHERE unit_id=? AND geometry_version=?`);

  const osmSurfaceTh = raw => {
    const s = String(raw || '').toLowerCase().trim();
    if (!s) return '';
    if (/concrete|paving_stones/.test(s)) return 'คอนกรีต (OSM)';
    if (/asphalt|paved|bitumen/.test(s)) return 'ลาดยาง (OSM)';
    if (/gravel|compacted|fine_gravel|pebblestone/.test(s)) return 'หินคลุก/ลูกรัง (OSM)';
    if (/dirt|earth|ground|unpaved|sand|mud/.test(s)) return 'ดิน/ลูกรัง (OSM)';
    return `${s} (OSM)`;
  };

  let f7Done = 0, f2Unlocked = 0, f2OsmDone = 0, f1OsmEnriched = 0, f5PlrcHits = 0, f6LawHits = 0;

  const tEnrich = Date.now();
  db.exec('BEGIN');
  try {
    for (const u of units) {
      const [south, west, north, east] = u.bbox;
      const centerLat = (south + north) / 2;
      const centerLng = (west + east) / 2;

      // Gather candidate POIs within 2 km (+0.02 deg)
      const px0 = Math.floor((west - 0.02) / CELL), px1 = Math.floor((east + 0.02) / CELL);
      const py0 = Math.floor((south - 0.02) / CELL), py1 = Math.floor((north + 0.02) / CELL);
      const candPois = [];
      for (let x = px0; x <= px1; x++) {
        for (let y = py0; y <= py1; y++) {
          const arr = poiGrid.get(`${x},${y}`);
          if (arr) for (const it of arr) candPois.push(it);
        }
      }

      // 3A. Factor 7 (2 km POI rings 1-4) + Factor 2 (200 m POIs)
      const needF7 = !existingF7.has(`${u.id}|${u.geometry_version}`);
      const needF2Osm = !existingF2Osm.has(`${u.id}|${u.geometry_version}`);
      const f2Nearby = [];
      const f7Points = [];

      if (needF7 || needF2Osm) {
        const seenF7 = new Set();
        const seenF2 = new Set();
        const osmElems2km = [];
        const osmElems200 = [];
        for (const it of candPois) {
          if (it.lng < west - 0.02 || it.lng > east + 0.02 || it.lat < south - 0.02 || it.lat > north + 0.02) continue;
          if (it.source === 'dga') {
            const distM = distanceToUnit(it.lng, it.lat, u.geom);
            if (distM > 2000) continue;
            if (needF7 && !seenF7.has(it.id)) {
              seenF7.add(it.id);
              const ring = distM <= 500 ? 1 : distM <= 1000 ? 2 : distM <= 1500 ? 3 : 4;
              f7Points.push({ osm_id: it.id, poi_code: it.tags.__dgaCode, osm_tag: it.tags.__dgaTag, name: it.tags.name, distance_m: Math.round(distM), ring, lat: it.lat, lng: it.lng });
            }
            if (needF2Osm && distM <= 200 && !seenF2.has(it.id)) {
              seenF2.add(it.id);
              f2Nearby.push({ osm_id: it.id, poi_code: it.tags.__dgaCode, osm_tag: it.tags.__dgaTag, name: it.tags.name, distance_m: Math.round(distM), lat: it.lat, lng: it.lng });
            }
          } else {
            const idParts = String(it.id || '').split('/');
            const elType = idParts.length === 2 ? idParts[0] : 'node';
            const elId = idParts.length === 2 ? idParts[1] : it.id;
            const rawEl = { type: elType, id: elId, lat: it.lat, lon: it.lng, tags: it.tags };
            if (needF7) osmElems2km.push(rawEl);
            if (needF2Osm && it.lng >= west - 0.0025 && it.lng <= east + 0.0025 && it.lat >= south - 0.0025 && it.lat <= north + 0.0025) {
              osmElems200.push(rawEl);
            }
          }
        }
        if (needF7 && osmElems2km.length) {
          const parsed = interpretOsm(u.geom, { elements: osmElems2km });
          for (const p of parsed.places || []) {
            const oid = String(p.osmId ?? p.id ?? `${p.lat},${p.lng}`);
            const pCode = p.code ?? p.poiCode ?? '';
            if (p.distance > 2000 || !pCode || seenF7.has(oid)) continue;
            seenF7.add(oid);
            const ring = p.distance <= 500 ? 1 : p.distance <= 1000 ? 2 : p.distance <= 1500 ? 3 : 4;
            f7Points.push({ osm_id: oid, poi_code: String(pCode), osm_tag: String(p.osmTag || ''), name: String(p.name || ''), distance_m: Math.round(p.distance), ring, lat: Number(p.lat), lng: Number(p.lng) });
          }
        }
        if (needF2Osm && osmElems200.length) {
          const parsed2 = interpretFactor2Osm(u.geom, { elements: osmElems200 });
          for (const p of parsed2.places || []) {
            const oid = String(p.osmId ?? p.id ?? `${p.lat},${p.lng}`);
            const pCode = p.code ?? p.poiCode ?? '';
            if (p.distance > 200 || seenF2.has(oid)) continue;
            seenF2.add(oid);
            f2Nearby.push({ osm_id: oid, poi_code: String(pCode), osm_tag: String(p.osmTag || ''), name: String(p.name || ''), distance_m: Math.round(p.distance), lat: Number(p.lat), lng: Number(p.lng) });
          }
        }
      }

      if (needF7) {
        const runId = insRun.run(u.id, u.geometry_version, 'osm_dga_poi_2km', nowIso, 'OpenStreetMap (Bulk) + DGA CITIZENinfo', 'https://overpass-api.de/api/interpreter', osmAsOf).lastInsertRowid;
        for (const p of f7Points) {
          insPoi.run(runId, p.osm_id, p.poi_code, p.osm_tag, p.name, p.distance_m, p.ring, p.lat, p.lng, osmAsOf);
        }
        f7Done++;
      }

      if (needF2Osm) {
        const runId2 = insRun.run(u.id, u.geometry_version, 'land_use_poi_200', nowIso, 'OpenStreetMap (Bulk 200m) + DGA CITIZENinfo', 'https://overpass-api.de/api/interpreter', osmAsOf).lastInsertRowid;
        for (const p of f2Nearby) {
          insPoi.run(runId2, p.osm_id, p.poi_code, p.osm_tag, p.name, p.distance_m, 1, p.lat, p.lng, osmAsOf);
        }
        f2OsmDone++;
        // Re-evaluate Factor 2 suggestion with 200m POIs (never overwriting reviewer-confirmed selected_use!)
        const f2Row = getF2.get(u.id, YEAR);
        if (f2Row && f2Row.status !== 'reviewed') {
          const ev = JSON.parse(f2Row.evidence || '{}');
          const lddGroups = ev.ldd?.groups || [];
          const baseSugg = suggestLandUse(lddGroups, ev.ldd?.adjacent || []);
          const poiAss = supportLandUseWithPoi(baseSugg, f2Row.previous_use || '', f2Nearby, true);
          const newVal = poiAss.suggestion?.value || '';
          if (!f2Row.suggested_use && newVal) f2Unlocked++;
          ev.suggestion = poiAss.suggestion;
          ev.poiSupport = poiAss.support;
          ev.nearbyOsm = { runId: runId2, fetchedAt: nowIso, asOf: osmAsOf, places: f2Nearby.slice(0, 40) };
          updF2.run(newVal, JSON.stringify(ev), nowIso, u.id, YEAR);
        }
      }

      // 3B. Factor 1 / 3 / 4 / 5: Enrich with OSM local road surface/lanes/highway + DPT PLRC (PR_ROW)
      const f1Row = getF1.get(u.id, YEAR);
      if (f1Row) {
        const ev = JSON.parse(f1Row.evidence || '{}');
        const rx0 = Math.floor((west - 0.001) / CELL), rx1 = Math.floor((east + 0.001) / CELL);
        const ry0 = Math.floor((south - 0.001) / CELL), ry1 = Math.floor((north + 0.001) / CELL);
        const seenR = new Set();
        const osmMatchedRoads = [];
        const ptTester = createPointInUnitTester(u.geom);
        for (let x = rx0; x <= rx1; x++) {
          for (let y = ry0; y <= ry1; y++) {
            const arr = roadGrid.get(`${x},${y}`);
            if (!arr) continue;
            for (const rw of arr) {
              if (seenR.has(rw.id)) continue;
              if (rw.maxLng < west || rw.minLng > east || rw.maxLat < south || rw.minLat > north) continue;
              seenR.add(rw.id);
              // Quick check: does any vertex/midpoint lie inside unit?
              let insidePts = 0;
              for (const [lx, ly] of rw.coords) {
                if (lx >= west && lx <= east && ly >= south && ly <= north && ptTester(lx, ly)) { insidePts++; break; }
              }
              if (!insidePts) continue;
              const nameScore = matchRoadNameScore(u.name, rw.tags.name || '', rw.tags.ref || '');
              const lanesRaw = String(rw.tags.lanes ?? '').trim();
              const widthRaw = String(rw.tags.width ?? '').replace(/[^\d.]/g, '').trim();
              osmMatchedRoads.push({
                osm_id: rw.id,
                name: rw.tags.name || '',
                highway: rw.tags.highway || '',
                surface: osmSurfaceTh(rw.tags.surface),
                lanes: lanesRaw !== '' && Number.isFinite(Number(lanesRaw)) ? Number(lanesRaw) : null,
                width: widthRaw !== '' && Number.isFinite(Number(widthRaw)) && Number(widthRaw) > 0 ? Number(widthRaw) : null,
                nameScore
              });
            }
          }
        }
        osmMatchedRoads.sort((a, b) => b.nameScore - a.nameScore || Number(Boolean(b.surface)) - Number(Boolean(a.surface)));

        // DPT PLRC match
        const plrcMatches = [];
        for (const pf of plrcFeats) {
          if (pf.maxLng < west - 0.0005 || pf.minLng > east + 0.0005 || pf.maxLat < south - 0.0005 || pf.minLat > north + 0.0005) continue;
          let hit = false;
          for (const line of pf.lines) {
            for (const [lx, ly] of line) {
              if (lx >= west - 0.0005 && lx <= east + 0.0005 && ly >= south - 0.0005 && ly <= north + 0.0005) { hit = true; break; }
            }
            if (hit) break;
          }
          if (hit && pf.props.PR_ROW > 0) {
            plrcMatches.push({ category: String(pf.props.PR_CAT || pf.props.CATNUM || '').trim(), rowM: Number(pf.props.PR_ROW), cbId: String(pf.props.CB_ID || '') });
          }
        }

        if (osmMatchedRoads.length || plrcMatches.length) {
          ev.osmLocalRoad = osmMatchedRoads.slice(0, 6);
          if (plrcMatches.length) { ev.dptRoadPlan = plrcMatches.slice(0, 4); f5PlrcHits++; }
          updF1.run(JSON.stringify(ev), nowIso, u.id, YEAR);
          if (osmMatchedRoads.length) f1OsmEnriched++;
        }
      }

      // 3C. Factor 6: Attach DPT LAW34 ministry regulation reference
      const zRow = getZ.get(u.id, u.geometry_version);
      if (zRow) {
        const z = JSON.parse(zRow.result);
        const lawHit = lawFeats.find(lf => {
          const [ls, lw, ln, le] = lf.bbox;
          return centerLng >= lw && centerLng <= le && centerLat >= ls && centerLat <= ln && lf.tester(centerLng, centerLat);
        });
        if (lawHit) {
          z.dptLaw = {
            bookId: String(lawHit.props.BOOK_ID || '').trim(),
            lawType: String(lawHit.props.LAW_TYPE || '').trim(),
            ggId: String(lawHit.props.GGIDOGN || lawHit.props.GG_ID || '').trim(),
            cbId: String(lawHit.props.CB_ID || '').trim()
          };
          updZ.run(JSON.stringify(z), u.id, u.geometry_version);
          f6LawHits++;
        }
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  console.log(`[Prov ${provLabel}] Enrichment complete in ${Date.now() - tEnrich} ms:`, {
    f7Done, f2OsmDone, f2Unlocked, f1OsmEnriched, f5PlrcHits, f6LawHits
  });
}

async function main() {
  const opts = parseArgs();
  const selectedIds = opts.idsStdin ? new Set(JSON.parse(readFileSync(0, 'utf8')).map(String)) : null;
  const db = new DatabaseSync(opts.db);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=15000;');

  const where = [];
  const params = [];
  if (opts.province) { where.push('province_code=?'); params.push(opts.province); }
  if (opts.branch) { where.push('branch_code=?'); params.push(opts.branch); }
  if (!opts.includeExcluded) { where.push('COALESCE(excluded_from_auto, 0) != 1'); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const allUnits = db.prepare(`SELECT id, code, name, province_code, branch_code, geometry, geometry_version FROM units ${whereSql} ORDER BY province_code, branch_code, code, id`).all(...params)
    .filter(u => !selectedIds || selectedIds.has(String(u.id)))
    .map(u => {
      const geom = JSON.parse(u.geometry);
      return { ...u, geom, bbox: bounds(geom), geometry_version: u.geometry_version || 1 };
    });

  if (!allUnits.length) {
    console.log('No units matched enrichment scope.');
    return;
  }

  const byProv = new Map();
  for (const u of allUnits) {
    const p = String(u.province_code || '').trim();
    if (!byProv.has(p)) byProv.set(p, []);
    byProv.get(p).push(u);
  }
  for (const [prov, provUnits] of byProv.entries()) {
    await enrichProvinceGroup(db, prov, provUnits, opts);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
