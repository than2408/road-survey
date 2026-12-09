import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bounds, createPointInUnitTester } from './geo.mjs';
import { classifyDptPdfGroup, createAreaComparison } from './zoning.mjs';
import { computeAdjacentLandUse, extractOfficialRouteInfo, matchDrrSurfaceSegments, suggestLandUse, withZoningCoverage } from './server.mjs';

const DEFAULT_DB_PATH = fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url));
const YEAR = String(new Date().getFullYear() + 543);

function parseArgs(argv = process.argv.slice(2)) {
  const opts = { db: DEFAULT_DB_PATH, province: '', branch: '', includeExcluded: false, idsStdin: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db' && argv[i + 1]) opts.db = argv[++i];
    else if (a === '--province' && argv[i + 1]) opts.province = String(argv[++i]).trim();
    else if (a === '--branch' && argv[i + 1]) opts.branch = String(argv[++i]).trim();
    else if (a === '--include-excluded') opts.includeExcluded = true;
    else if (a === '--ids-stdin') opts.idsStdin = true;
  }
  return opts;
}

function lineTouchesBbox(line, south, west, north, east) {
  for (let i = 0; i < line.length; i++) {
    const [lng, lat] = line[i];
    if (lng >= west && lng <= east && lat >= south && lat <= north) return true;
    if (i > 0) {
      const [lng0, lat0] = line[i - 1];
      if (Math.max(lng0, lng) >= west && Math.min(lng0, lng) <= east &&
          Math.max(lat0, lat) >= south && Math.min(lat0, lat) <= north) {
        return true;
      }
    }
  }
  return false;
}

function measureLinesInsideFast(lines, pointTester, south, west, north, east) {
  const cosLat = Math.cos(((south + north) / 2) * Math.PI / 180);
  let total = 0;
  for (const line of lines) {
    if (!Array.isArray(line) || line.length < 2) continue;
    for (let i = 1; i < line.length; i++) {
      const [x0, y0] = line[i - 1], [x1, y1] = line[i];
      if (Math.max(x0, x1) < west || Math.min(x0, x1) > east ||
          Math.max(y0, y1) < south || Math.min(y0, y1) > north) continue;
      const dx = (x1 - x0) * 111320 * cosLat;
      const dy = (y1 - y0) * 111320;
      const segLen = Math.hypot(dx, dy);
      if (segLen < 0.01) continue;
      const steps = Math.max(1, Math.min(200, Math.ceil(segLen / 5)));
      const stepLen = segLen / steps;
      for (let s = 0; s < steps; s++) {
        const t = (s + 0.5) / steps;
        const lng = x0 + (x1 - x0) * t;
        const lat = y0 + (y1 - y0) * t;
        if (lng >= west && lng <= east && lat >= south && lat <= north && pointTester(lng, lat)) {
          total += stepLen;
        }
      }
    }
  }
  return total;
}

function parseLineFeatures(dataset) {
  if (!dataset?.geojson) return [];
  const out = [];
  for (const f of JSON.parse(dataset.geojson).features || []) {
    const lines = f.geometry?.type === 'LineString' ? [f.geometry.coordinates]
      : f.geometry?.type === 'MultiLineString' ? f.geometry.coordinates : [];
    if (!lines.length) continue;
    let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const line of lines) {
      for (const [lng, lat] of line) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
    out.push({ id: f.id, props: f.properties || {}, lines, minLng, maxLng, minLat, maxLat });
  }
  return out;
}

async function fetchDptTitles(pairs) {
  const map = new Map();
  await Promise.all([...pairs].map(async key => {
    const [cbid, usecode] = key.split('|');
    if (!cbid || !usecode) return;
    try {
      const url = new URL('https://plludds.dpt.go.th/landuse/maps/script/querydb_landuse_title.php');
      url.search = new URLSearchParams({ cbid, usecode });
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return;
      const data = await res.json();
      map.set(key, {
        planName: String(data?.planname || '').trim(),
        typeName: String(data?.description || '').trim()
      });
    } catch {
      // Fallback to offline label if DPT title endpoint is unreachable
    }
  }));
  return map;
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

  const units = db.prepare(`SELECT id, code, name, province_code, branch_code, geometry, geometry_version
    FROM units ${whereSql} ORDER BY province_code, branch_code, code, id`).all(...params)
    .filter(u => !selectedIds || selectedIds.has(String(u.id)))
    .map(u => {
      const geom = JSON.parse(u.geometry);
      return { ...u, geom, bbox: bounds(geom), bbox50: bounds(geom, 50), geometry_version: u.geometry_version || 1 };
    });

  console.log(`Loaded ${units.length} units from ${opts.db}`);
  if (!units.length) return;

  // 1. FACTOR 6: Offline DPT Zoning (with official DPT Thai titles fetched once per unique pair)
  const t6 = Date.now();
  const zDatasets = db.prepare(`SELECT id, title, province_code, source_url FROM reference_datasets WHERE category='zoning' ORDER BY id DESC`).all();
  const zDsById = new Map(zDatasets.map(d => [d.id, d]));
  const zRows = db.prepare(`SELECT dataset_id, feature_id, min_lng, min_lat, max_lng, max_lat, geometry, properties FROM zoning_features`).all()
    .map(r => {
      const props = JSON.parse(r.properties);
      const ds = zDsById.get(r.dataset_id);
      return { ...r, props, geom: JSON.parse(r.geometry), ds };
    });

  const uniqueDptPairs = new Set();
  for (const r of zRows) {
    const cbid = String(r.props.CB_ID ?? '').trim();
    const usecode = String(r.props.PL_USE ?? '').trim();
    if (cbid && usecode) uniqueDptPairs.add(`${cbid}|${usecode}`);
  }
  const dptTitles = await fetchDptTitles(uniqueDptPairs);
  console.log(`Fetched ${dptTitles.size}/${uniqueDptPairs.size} official DPT Thai zone titles`);

  const existingOnlineZ = new Set(
    db.prepare(`SELECT unit_id, geometry_version FROM zoning_results`).all()
      .map(r => `${r.unit_id}|${r.geometry_version}`)
  );

  const upsertZ = db.prepare(`INSERT INTO zoning_results(unit_id,geometry_version,result) VALUES(?,?,?)
    ON CONFLICT(unit_id,geometry_version) DO UPDATE SET result=excluded.result`);

  let zDone = 0;
  const nowIso = new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (const u of units) {
      if (existingOnlineZ.has(`${u.id}|${u.geometry_version}`)) continue;
      const [south, west, north, east] = u.bbox;
      const cands = zRows.filter(z =>
        (!u.province_code || !z.ds?.province_code || z.ds.province_code === u.province_code) &&
        z.max_lng >= west && z.min_lng <= east && z.max_lat >= south && z.min_lat <= north
      );
      if (!cands.length) continue;
      const compare = createAreaComparison(u.geom);
      const groups = new Map();
      let serviceUrl = '';
      for (const row of cands) {
        const area = compare.overlapGeometry(row.geom);
        if (area < 0.01) continue;
        const useCode = String(row.props.PL_USE ?? '').trim();
        const planCode = String(row.props.CB_ID ?? '').trim();
        const titleInfo = dptTitles.get(`${planCode}|${useCode}`);
        const typeName = titleInfo?.typeName || (useCode ? `รหัสผังเมือง ${useCode} (สำเนาออฟไลน์)` : row.ds?.title || '');
        const planName = titleInfo?.planName || row.ds?.title || '';
        serviceUrl = serviceUrl || row.ds?.source_url || '';
        const key = JSON.stringify([planCode, useCode]);
        const item = groups.get(key) ?? {
          planCode, useCode, planName, typeName,
          blocks: [], zoneIds: [], dataYears: [], area: 0,
          source: row.ds?.source_url || 'สำเนาผังเมืองในเครื่อง',
          symbol: Array.isArray(row.props.__fillColor) ? { color: row.props.__fillColor, style: 'esriSFSSolid' } : null
        };
        const block = String(row.props.PL_BLOCK ?? '').trim();
        if (block && !item.blocks.includes(block)) item.blocks.push(block);
        const dataYear = String(row.props.Year ?? '').trim();
        if (/^25\d{2}$/.test(dataYear) && !item.dataYears.includes(dataYear)) item.dataYears.push(dataYear);
        item.zoneIds.push(row.props.FID ?? row.feature_id);
        item.area += area;
        groups.set(key, item);
      }
      const sorted = [...groups.values()]
        .map(item => ({ ...item, pdfGroup: classifyDptPdfGroup(item.typeName), percent: 100 * item.area / compare.area }))
        .sort((a, b) => b.percent - a.percent);
      if (!sorted.length) continue;
      const totalPercent = Number(sorted.reduce((s, g) => s + g.percent, 0).toFixed(2));
      const payload = {
        checkedAt: nowIso,
        viewer: 'https://landuseplan.dpt.go.th/map/',
        provinceCode: String(u.province_code || ''),
        service: serviceUrl || 'สำเนาผังเมืองออฟไลน์ในเครื่อง',
        offlineFallback: true,
        coverageTotalPercent: totalPercent,
        coverageExceeds100: totalPercent > 102,
        coverageYears: [...new Set(sorted.flatMap(g => g.dataYears))],
        coverageNote: totalPercent > 102 ? 'พบหลายผังซ้อนทับในพื้นที่เดียวกัน' : '',
        groups: sorted
      };
      upsertZ.run(u.id, u.geometry_version, JSON.stringify(payload));
      zDone++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`Factor 6 (DPT Zoning): updated ${zDone} units in ${Date.now() - t6} ms`);

  // 2. FACTOR 1 + 3 + 4 + 5 Official (DOH / DRR / Roadside / Hierarchy / Transfer) — per province
  const t1 = Date.now();
  const latestDsByCatProv = (cat, prov) => {
    const p = String(prov || '').trim();
    if (p) {
      const exact = db.prepare(`SELECT * FROM reference_datasets WHERE category=? AND province_code=? ORDER BY id DESC LIMIT 1`).get(cat, p);
      if (exact) return exact;
    }
    return db.prepare(`SELECT * FROM reference_datasets WHERE category=? AND COALESCE(province_code,'')='' ORDER BY id DESC LIMIT 1`).get(cat) || null;
  };
  const roadCacheByProv = new Map();
  const getRoadDatasetsForProv = prov => {
    const key = String(prov || '').trim();
    if (roadCacheByProv.has(key)) return roadCacheByProv.get(key);
    const dohDs = latestDsByCatProv('road_doh', key);
    const drrDs = latestDsByCatProv('road_drr', key);
    const roadsideDs = latestDsByCatProv('road_doh_roadside', key);
    const hierarchyDs = latestDsByCatProv('road_doh_hierarchy', key);
    const transferDs = latestDsByCatProv('road_local_transfer', key);
    const bundle = {
      dohDs, drrDs, roadsideDs, hierarchyDs, transferDs,
      dohFeats: parseLineFeatures(dohDs),
      drrFeats: parseLineFeatures(drrDs),
      roadsideFeats: parseLineFeatures(roadsideDs),
      hierarchyFeats: parseLineFeatures(hierarchyDs),
      transferFeats: parseLineFeatures(transferDs)
    };
    roadCacheByProv.set(key, bundle);
    return bundle;
  };

  const drrSurfaceDs = db.prepare(`SELECT * FROM drr_surface_datasets ORDER BY id DESC LIMIT 1`).get();
  const drrSurfaceByCode = new Map();
  if (drrSurfaceDs) {
    for (const r of db.prepare(`SELECT road_code,km_start,km_end,surface_th,surface_name_en FROM drr_surface_records WHERE dataset_id=?`).all(drrSurfaceDs.id)) {
      const k = String(r.road_code || '').replace(/\s+/g, '');
      if (!drrSurfaceByCode.has(k)) drrSurfaceByCode.set(k, []);
      drrSurfaceByCode.get(k).push(r);
    }
  }

  const existingF1 = new Set(
    db.prepare(`SELECT unit_id, geometry_version FROM unit_access_assessments WHERE assessment_year=?`).all(YEAR)
      .map(r => `${r.unit_id}|${r.geometry_version}`)
  );
  const origByUnit = new Map();
  for (const r of db.prepare(`SELECT unit_id, payload FROM source_snapshots WHERE snapshot_kind='provincial_original'`).all()) {
    if (!origByUnit.has(r.unit_id)) {
      try { origByUnit.set(r.unit_id, JSON.parse(r.payload)); } catch {}
    }
  }
  const upsertF1 = db.prepare(`INSERT INTO unit_access_assessments(unit_id,assessment_year,geometry_version,previous_type,suggested_type,selected_type,status,evidence,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(unit_id,assessment_year) DO UPDATE SET
      geometry_version=excluded.geometry_version,
      suggested_type=excluded.suggested_type,
      evidence=excluded.evidence,
      updated_at=excluded.updated_at
    WHERE unit_access_assessments.status != 'reviewed'`);

  const numPos = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  let f1Done = 0, f1OfficialHits = 0;

  db.exec('BEGIN');
  try {
    for (const u of units) {
      if (existingF1.has(`${u.id}|${u.geometry_version}`)) continue;
      const { dohDs, drrDs, dohFeats, drrFeats, roadsideFeats, hierarchyFeats, transferFeats } = getRoadDatasetsForProv(u.province_code);
      const [south, west, north, east] = u.bbox50;
      const pointTester = createPointInUnitTester(u.geom);
      const { route, drrCode } = extractOfficialRouteInfo(u.name);
      const official = [];

      for (const [category, ds, feats] of [['road_doh', dohDs, dohFeats], ['road_drr', drrDs, drrFeats]]) {
        if (!ds) continue;
        const matches = [];
        for (const f of feats) {
          if (f.minLng > east || f.maxLng < west || f.minLat > north || f.maxLat < south) continue;
          const insideM = measureLinesInsideFast(f.lines, pointTester, south, west, north, east);
          if (insideM < 10) continue;
          const p = f.props;
          const code = category === 'road_doh' ? String(p.highway_code || '').replace(/^0+/, '') : String(p.road_code || '');
          const cleanCode = code.replace(/\s+/g, '');
          const codeMatch = category === 'road_doh' ? Boolean(route && route === code) : Boolean(drrCode && drrCode === cleanCode);
          const rowLeft = category === 'road_doh' ? numPos(p.row_width_left) : null;
          const rowRight = category === 'road_doh' ? numPos(p.row_width_right) : null;
          const lanes = category === 'road_doh' ? numPos(p.no_lane) : numPos(p.lane_count);
          const laneWidth = category === 'road_doh' ? numPos(p.pave_width) : numPos(p.lane_width);
          const carriagewayM = category === 'road_doh'
            ? (laneWidth != null && lanes != null ? Number((laneWidth * lanes).toFixed(2)) : laneWidth)
            : null;
          const rightOfWayM = rowLeft != null && rowRight != null ? Number((rowLeft + rowRight).toFixed(2)) : null;
          matches.push({
            id: String(p.gid ?? p.OBJECTID ?? f.id ?? ''), code,
            name: String(p.highway_name || p.route_name || ''),
            segment: String(p.road_name || ''), controlSection: String(p.road_code || ''),
            kmStart: String(p.km_start ?? ''), kmEnd: String(p.km_end ?? ''),
            insideM: Math.round(insideM), codeMatch,
            owner: category === 'road_doh' ? 'กรมทางหลวง' : 'กรมทางหลวงชนบท',
            roadType: String(p.road_type_name || ''),
            surface: String(p.road_sf_type_name || ''),
            lanes, laneWidth, carriagewayM, rowLeft, rowRight, rightOfWayM
          });
        }
        matches.sort((a, b) => Number(b.codeMatch) - Number(a.codeMatch) || b.insideM - a.insideM);
        const topMatches = matches.slice(0, 12);
        if (category === 'road_drr' && topMatches.length && drrSurfaceDs) {
          for (const m of topMatches) {
            const matched = matchDrrSurfaceSegments(drrSurfaceByCode.get(String(m.code || '').replace(/\s+/g, '')), m.kmStart, m.kmEnd);
            if (matched && !m.surface) {
              m.surface = matched.surface;
              m.surfaceNote = `${matched.matchLevel} · ผิวทาง ทช. ปีงบประมาณตาม CSV ${drrSurfaceDs.data_year}`;
            }
          }
        }
        official.push({ category, datasetId: ds.id, title: ds.title, sourceUrl: ds.source_url, importedAt: ds.imported_at, version: ds.version_label, matches: topMatches, totalMatches: matches.length });
      }

      const officialRoadside = [];
      for (const f of roadsideFeats) {
        if (f.minLng > east || f.maxLng < west || f.minLat > north || f.maxLat < south) continue;
        const insideM = measureLinesInsideFast(f.lines, pointTester, south, west, north, east);
        if (insideM < 5) continue;
        const p = f.props;
        officialRoadside.push({
          id: String(p.gid ?? f.id ?? ''),
          highwayCode: String(p.highway_code || '').replace(/^0+/, ''),
          roadName: String(p.road_name || p.highway_name || ''),
          position: String(p.position_name || ''),
          rowWidth: numPos(p.row_width),
          insideM: Math.round(insideM)
        });
      }
      officialRoadside.sort((a, b) => b.insideM - a.insideM);

      const officialHierarchy = [];
      for (const f of hierarchyFeats) {
        if (f.minLng > east || f.maxLng < west || f.minLat > north || f.maxLat < south) continue;
        const insideM = measureLinesInsideFast(f.lines, pointTester, south, west, north, east);
        if (insideM < 10) continue;
        const p = f.props;
        officialHierarchy.push({
          id: String(p.gid ?? f.id ?? ''),
          code: String(p.highway_code || '').replace(/^0+/, ''),
          linkRole: String(p.link_role || ''),
          hierarchyName: String(p.hierarchy_name || ''),
          insideM: Math.round(insideM)
        });
      }
      officialHierarchy.sort((a, b) => b.insideM - a.insideM);

      const localTransfer = [];
      for (const f of transferFeats) {
        if (f.minLng > east || f.maxLng < west || f.minLat > north || f.maxLat < south) continue;
        const insideM = measureLinesInsideFast(f.lines, pointTester, south, west, north, east);
        if (insideM < 10) continue;
        const p = f.props;
        localTransfer.push({
          id: String(p.gid ?? f.id ?? ''),
          assignName: String(p.road_assign_name || ''),
          bureau: String(p.bureau_name || ''),
          subbureau: String(p.subbureau || ''),
          surface: String(p.road_sf_type_name || ''),
          lanes: numPos(p.lane_count),
          insideM: Math.round(insideM)
        });
      }
      localTransfer.sort((a, b) => b.insideM - a.insideM);

      const dohMatch = official.find(x => x.category === 'road_doh')?.matches.find(x => x.codeMatch);
      const drrMatch = official.find(x => x.category === 'road_drr')?.matches.find(x => x.codeMatch);
      let suggestion = { value: '', confidence: 'insufficient', reason: 'ตรวจแนว ทล./ทช./ถ่ายโอน ในเครื่องแล้ว ไม่พบแนวทางหลวงซ้อนทับ' };
      if (dohMatch) {
        suggestion = { value: 'ถนนหลัก', confidence: 'review', reason: `รหัส ทล.${dohMatch.code} ตรงชื่อหน่วยและแนวกรมทางหลวงซ้อน ${dohMatch.insideM} ม.` };
      } else if (drrMatch) {
        suggestion = { value: '', confidence: 'review', reason: `พบแนว ทช.${drrMatch.code} ตรงรหัสและซ้อน ${drrMatch.insideM} ม. (ตรวจบทบาทจริง ณ วันสำรวจ)` };
      } else if (localTransfer.length) {
        suggestion = { value: '', confidence: 'review', reason: `พบแนวทางหลวงถ่ายโอน อปท. (${localTransfer[0].assignName || 'ทถ.'}) ซ้อน ${localTransfer[0].insideM} ม.` };
      }
      if (dohMatch || drrMatch || localTransfer.length || official.some(o => o.matches.length > 0)) f1OfficialHits++;

      const fields = origByUnit.get(u.id)?.fields || {};
      const evidence = {
        official,
        officialHierarchy: officialHierarchy.slice(0, 6),
        localTransfer: localTransfer.slice(0, 8),
        officialRoadside: officialRoadside.slice(0, 8),
        batchOffline: true,
        original: { fields: { STREET_COD: fields.STREET_COD || '', STREET_NAM: fields.STREET_NAM || '' } },
        suggestion
      };
      upsertF1.run(u.id, YEAR, u.geometry_version, '', suggestion.value, '', 'suggested', JSON.stringify(evidence), nowIso);
      f1Done++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  console.log(`Factor 1/3/4/5 Official: updated ${f1Done} units (${f1OfficialHits} overlapped official roads) in ${Date.now() - t1} ms`);

  // 3. FACTOR 2: LDD Land Use Overlap — strictly per province (never apply Ubon LDD to another province)
  const t2 = Date.now();
  const existingF2 = new Set(
    db.prepare(`SELECT unit_id, geometry_version FROM unit_landuse_assessments WHERE assessment_year=?`).all(YEAR)
      .map(r => `${r.unit_id}|${r.geometry_version}`)
  );
  const getLddGeom = db.prepare(`SELECT rowid AS feature_id, use_code, use_name, class_code, min_lng, min_lat, max_lng, max_lat, geometry FROM land_use_features WHERE rowid=?`);
  const upsertF2 = db.prepare(`INSERT INTO unit_landuse_assessments(unit_id,assessment_year,geometry_version,previous_use,suggested_use,selected_use,status,evidence,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(unit_id,assessment_year) DO UPDATE SET
      geometry_version=excluded.geometry_version,
      previous_use=excluded.previous_use,
      suggested_use=excluded.suggested_use,
      evidence=excluded.evidence,
      updated_at=excluded.updated_at
    WHERE unit_landuse_assessments.status != 'reviewed'`);

  const testerCache = new Map();
  const getTester = (fid, geom) => {
    let t = testerCache.get(fid);
    if (!t) {
      if (testerCache.size > 400) testerCache.clear();
      t = createPointInUnitTester(geom);
      testerCache.set(fid, t);
    }
    return t;
  };
  const sampleUnitPoints = (u, target = 64) => {
    const [s, w, n, e] = u.bbox;
    const tester = createPointInUnitTester(u.geom);
    const cols = Math.max(5, Math.ceil(Math.sqrt(target * Math.max(1, (e - w) / Math.max(1e-7, n - s)))));
    const rows = Math.max(5, Math.ceil(target / cols));
    const pts = [];
    for (let r = 0; r < rows; r++) {
      const lat = s + (n - s) * ((r + 0.5) / rows);
      for (let c = 0; c < cols; c++) {
        const lng = w + (e - w) * ((c + 0.5) / cols);
        if (tester(lng, lat)) pts.push([lng, lat]);
      }
    }
    return pts;
  };

  let f2Done = 0, f2Suggested = 0;
  const unitsByProv = new Map();
  for (const u of units) {
    const p = String(u.province_code || '').trim();
    if (!unitsByProv.has(p)) unitsByProv.set(p, []);
    unitsByProv.get(p).push(u);
  }

  for (const [prov, provUnits] of unitsByProv.entries()) {
    const lddDs = prov
      ? db.prepare(`SELECT * FROM reference_datasets WHERE category='land_use' AND province_code=? ORDER BY id DESC LIMIT 1`).get(prov)
      : null;

    const CELL = 0.02; // ~2.2 km grid cell
    const grid = new Map();
    if (lddDs) {
      const lddMeta = db.prepare(`SELECT rowid AS id, min_lng, min_lat, max_lng, max_lat FROM land_use_features WHERE dataset_id=?`).all(lddDs.id);
      for (const m of lddMeta) {
        const x0 = Math.floor(m.min_lng / CELL), x1 = Math.floor(m.max_lng / CELL);
        const y0 = Math.floor(m.min_lat / CELL), y1 = Math.floor(m.max_lat / CELL);
        for (let x = x0; x <= x1; x++) {
          for (let y = y0; y <= y1; y++) {
            const k = `${x},${y}`;
            let arr = grid.get(k);
            if (!arr) { arr = []; grid.set(k, arr); }
            arr.push(m);
          }
        }
      }
      console.log(`[Prov ${prov || '-'}] Indexed ${lddMeta.length} LDD bboxes into ${grid.size} grid cells`);
    }

    db.exec('BEGIN');
    try {
      for (const u of provUnits) {
        if (existingF2.has(`${u.id}|${u.geometry_version}`)) continue;
        let overlapGroups = [];
        if (lddDs) {
          const [south, west, north, east] = u.bbox;
          const x0 = Math.floor(west / CELL), x1 = Math.floor(east / CELL);
          const y0 = Math.floor(south / CELL), y1 = Math.floor(north / CELL);
          const candIds = new Set();
          for (let x = x0; x <= x1; x++) {
            for (let y = y0; y <= y1; y++) {
              const arr = grid.get(`${x},${y}`);
              if (!arr) continue;
              for (const m of arr) {
                if (m.max_lng >= west && m.min_lng <= east && m.max_lat >= south && m.min_lat <= north) {
                  candIds.add(m.id);
                }
              }
            }
          }
          const unitPts = sampleUnitPoints(u, 64);
          const groups = new Map();
          if (unitPts.length) {
            for (const fid of candIds) {
              const row = getLddGeom.get(fid);
              if (!row) continue;
              let g;
              try { g = JSON.parse(row.geometry); } catch { continue; }
              const tester = getTester(fid, g);
              let hits = 0;
              for (const [lng, lat] of unitPts) {
                if (lng >= row.min_lng && lng <= row.max_lng && lat >= row.min_lat && lat <= row.max_lat && tester(lng, lat)) hits++;
              }
              if (!hits) continue;
              const key = `${row.use_code}|${row.use_name}`;
              const item = groups.get(key) || { code: row.use_code, name: row.use_name, classCode: row.class_code, area: 0 };
              item.area += hits;
              groups.set(key, item);
            }
          }
          const totalHits = [...groups.values()].reduce((s, g) => s + g.area, 0) || 1;
          overlapGroups = [...groups.values()]
            .map(item => ({ ...item, percent: Number((item.area * 100 / totalHits).toFixed(2)) }))
            .sort((a, b) => b.area - a.area);
        }
        // Factor 2 needs the 30 m outside-boundary LDD evidence when the unit polygon is a
        // road; passing [] here made batch results disagree with the interactive path
        // (proven: unit 34020764 got "" in batch but "ส่วนราชการ" when analysed normally).
        const adjacent = lddDs ? computeAdjacentLandUse(db, u.geom, lddDs.id) : [];
        const suggestion = suggestLandUse(overlapGroups, adjacent);
        const origPayload = origByUnit.get(u.id);
        const previousUse = origPayload?.missing ? '' : String(origPayload?.fields?.LAND_USE || '');
        if (suggestion.value) f2Suggested++;
        // Carry the same zoning-overlap summary the interactive path records, so a factor-2
        // row computed in batch does not silently omit 100%+ coverage.
        const zoningRow = db.prepare('SELECT result FROM zoning_results WHERE unit_id=? AND geometry_version=?').get(u.id, u.geometry_version);
        let zoningCoverage = null;
        if (zoningRow) {
          try { zoningCoverage = withZoningCoverage(JSON.parse(zoningRow.result)); } catch { zoningCoverage = null; }
        }
        const evidence = {
          ldd: lddDs
            ? { datasetId: lddDs.id, title: lddDs.title, version: lddDs.version_label, groups: overlapGroups.slice(0, 8), adjacent }
            : { datasetId: null, title: '', version: '', groups: [], adjacent: [], note: 'ยังไม่มีชั้น LDD ของจังหวัดนี้ในเครื่อง' },
          suggestion,
          zoningCoverage: zoningCoverage ? {
            checkedAt: zoningCoverage.checkedAt || null,
            offlineFallback: Boolean(zoningCoverage.offlineFallback),
            coverageTotalPercent: zoningCoverage.coverageTotalPercent ?? null,
            coverageExceeds100: Boolean(zoningCoverage.coverageExceeds100),
            coverageYears: zoningCoverage.coverageYears || [],
            coverageNote: zoningCoverage.coverageNote || ''
          } : null,
          batchOffline: true
        };
        upsertF2.run(u.id, YEAR, u.geometry_version, previousUse, suggestion.value || '', '', 'suggested', JSON.stringify(evidence), nowIso);
        f2Done++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  console.log(`Factor 2 (LDD Land Use): updated ${f2Done} units (${f2Suggested} auto-suggested, ${f2Done - f2Suggested} urban/mixed/no-LDD awaiting OSM 200m) in ${Date.now() - t2} ms`);
}

main().catch(err => { console.error(err); process.exit(1); });
