import { importSalesFieldSnapshot } from './sales-field-import.mjs';
import { normalizeDeviceId, sessionRecordId, sanitizeEditedFields, mergeUnitDeviceSurveys, mergeSalesDeviceSurveys } from './field-merge.mjs';
import { DISCOVERY_PC_STATUSES, importFieldDiscoveries, listFieldDiscoveries, exportDiscoveriesGeoJson, exportDiscoveriesCsv } from './field-discoveries.mjs';
import { f6EvidenceInfo, f7EvidenceInfo } from './field-survey-evidence.mjs';
import { allocatePhotoId } from './photo-id.mjs';
import { createPhotoJournal, recoverPhotoJournals } from './photo-import-journal.mjs';
import { uploadAsset, resolveImportPhoto, readAsset } from './field-photo-assets.mjs';
import { createFieldBundleTools } from './field-bundle.mjs';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { backup, DatabaseSync } from 'node:sqlite';
import { bounds, createPointInUnitTester, distanceToUnit, lineDistanceToUnit, nearBoundaryMargin, pointInUnit, polygonDistanceM, polygons, ringOf } from './geo.mjs';
import { drrSupportSources, downloadDrrSupport, matchDrrSupport } from './drr-support.mjs';
import { fetchOsm, interpretFactor2Osm, interpretOsm, matchRoadNameScore, osmLicence, osmSource, overpassUrl } from './osm.mjs';
import { createAreaComparison, classifyDptPdfGroup, downloadDptProvinceZoning, loadDptZoning } from './zoning.mjs';
import { classifyFactor2Poi } from './factor2-poi-groups.mjs';
import { matchesBulkUnitFilter } from './bulk-unit-filter.mjs';
import { currentServerBuild, projectIdentity } from './build-version.mjs';
import { csvCell } from './csv-safe.mjs';
import { assessmentYear } from './assessment-year.mjs';
import { FACTOR_REVIEW_OPTIONS } from './village-factor-fields.mjs';
import { createVillageTables, filterOutVillageRoadImports, listVillageUnits, readConvertedVillages,
  saveVillageSurvey, splitVillageRoads, storeConvertedVillages, villageDetails } from './village-surveys.mjs';
import { driveFileIdFromUrl, driveDownloadUrl } from './gdrive-link.mjs';
import { validatePolygonTopology } from './geometry-validation.mjs';
import { analyzeFactorDifferences, buildComparisonReportHtml } from './comparison-report.mjs';
import { analyzeDisjointUnits, buildAnomaliesGeoPackage, buildDisjointReportHtml, detectPolygonSpurs } from './disjoint-report.mjs';
import { buildGeoPackageBuffer, buildFieldDiscoveriesGpkg, readGpkgParcelsInBbox } from './gpkg-writer.mjs';
import { findLatestSellExcel, joinSalesWithGpkgParcels, loadAndJoinSellExcelFile, parseXlsxBuffer } from './sales-parcels.mjs';
import { discoverGdb, inspectGdb, branchCodes, convertGdb, listConvertedBranches, readConvertedRoad, pickGdbFolder, locateGdb, cleanupStagedGdb, stageGdbFilePath, inspectBasemapGridGdb, extractBasemapGridGdb } from './gdb-converter.mjs';
import { analyseParcelWidth, analyseParcelWidthBatch, latestBranchGpkg, latestBranchGpkgSync } from './parcel-width.mjs';
import { downloadLddProvince, provinceNames } from './ldd-province.mjs';
import { buildMobileManifest, buildMobileServiceWorker, buildMobileSurveyHtml, buildMobileSurveyPack, buildSalesSurveyPack, buildSingleFileZip } from './mobile-survey.mjs';

const serverBuild = await currentServerBuild();
const bundleTools = createFieldBundleTools();

const materials = new Map([['/field-bundle.mjs', ['field-bundle.mjs', 'text/javascript']], ['/field-bundle-import.mjs', ['field-bundle-import.mjs', 'text/javascript']], ['/', ['index.html', 'text/html']], ['/ui.mjs', ['ui.mjs', 'text/javascript']],
  ['/gdb-converter-ui.mjs', ['gdb-converter-ui.mjs', 'text/javascript']],
  ['/parcel-width-ui.mjs', ['parcel-width-ui.mjs', 'text/javascript']],
  ['/field-discoveries-ui.mjs', ['field-discoveries-ui.mjs', 'text/javascript']],
  ['/village-ui.mjs', ['village-ui.mjs', 'text/javascript']],
  ['/village-factor-fields.mjs', ['village-factor-fields.mjs', 'text/javascript']],
  ['/factor2-poi-groups.mjs', ['factor2-poi-groups.mjs', 'text/javascript']],
  ['/bulk-unit-filter.mjs', ['bulk-unit-filter.mjs', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/PDF-FACTOR-TRACEABILITY.md', ['PDF-FACTOR-TRACEABILITY.md', 'text/markdown']],
  ['/ONLINE-ROW-EVIDENCE.md', ['ONLINE-ROW-EVIDENCE.md', 'text/markdown']],
  ['/POI-OSM-COVERAGE.md', ['POI-OSM-COVERAGE.md', 'text/markdown']]]);
const providers = new Set(['doh', 'drr', 'local', 'other']);
const alignmentStatuses = new Set(['pending', 'offset_found', 'verified']);
const catalog = new URL('../../shp/road.geojson', import.meta.url);
const catalogSource = 'shp/road.geojson';
const previousCatalogSource = 'ชุดแนวเขต road.geojson';
const dohWfs = 'https://onemap-layers.doh.go.th/geoserver/dohonemap/wfs';
// The published layer name carries the data year; keep it in one place so the stored version
// label cannot drift from the layer actually queried.
const DOHSurfaceLayer = 'dohonemap:hods_road_surface_line_2568';
const DOHHierarchyLayer = 'dohonemap:hgds_road_hierarchy_line_2568';
const DOHTransferLayer = 'dohonemap:hgds_road_acquisition_line_2568';
const DOHAadtPointLayer = 'dohonemap:hgds_aadt_pnt_2568';
const DOHJunctionLayer = 'dohonemap:hgds_junction_pnt_2568';
const DOHMedianLayer = 'dohonemap:hgds_road_medians_line_2568';
const DOHSidewalkLayer = 'dohonemap:hgds_sidewalk_line_2568';
const DOHRoadsideLayer = 'dohonemap:hgds_roadside_line_2568';
const DOHDrainageLayer = 'dohonemap:hgds_drainage_line_2568';
const drrLayer = 'https://gis.drr.go.th/arcgis/rest/services/DRR_Feature/FeatureServer/2';
const drrTrafficCsv = 'https://dataportal.drr.go.th/dataset/3833590c-a0f4-4c99-baf1-8c540aadebb5/resource/a752cb78-3ad1-4019-a8ad-80a930993370/download/untitled.csv';
const drrSurfaceCsv = 'https://dataportal.drr.go.th/dataset/5fff1eb7-3fec-4822-9fd6-91767a5eaa70/resource/894def2d-5be5-485e-8ba9-7a37c57dbf31/download/2570_surveyed_iri_drr.csv';
const dohTrafficCsv = 'https://opendata.doh.go.th/dataset/ed101df4-f0a1-4d7f-b9d9-76859b2ca73e/resource/f88f9c4e-b32e-4cd1-bf51-4e1f84ba7b16/download/aadt-68.csv';
const lddIndex = new URL('./data/reference-cache/ldd-landuse-ubn-2565.ndjson', import.meta.url);
const lddSource = 'https://tswc.ldd.go.th/DownloadGIS/web_LU/DataLu/NE/Landuse_ubn.zip';
const convertedGpkgDir = fileURLToPath(new URL('data/converted-gpkg/', import.meta.url));

function fitUnitPhotoPath(photosRoot, branchFolder, unitBase, unitTag, sessionTag, rawFilename, maxTotalLen = 235) {
  const filename = String(rawFilename || '');
  if (!filename || filename !== basename(filename) || /[\\/:*?"<>|]/.test(filename)) {
    throw Error('ชื่อภาพหรือพาธไม่ปลอดภัย กรุณาตรวจชื่อหน่วย');
  }
  const makeRel = (folderBase, fname) => {
    const unitDir = folderBase ? `${folderBase}__${unitTag}` : unitTag;
    return sessionTag ? join(branchFolder, unitDir, sessionTag, fname) : join(branchFolder, unitDir, fname);
  };
  let folderBase = String(unitBase || '').slice(0, 80);
  let diskFilename = filename;
  let rel = makeRel(folderBase, diskFilename);
  let abs = resolve(photosRoot, rel);
  if (abs.length <= maxTotalLen) {
    return { folderBase, filename: diskFilename, relPath: rel, absPath: abs };
  }
  const excess = abs.length - maxTotalLen;
  if (folderBase.length > 0) {
    const keepLen = Math.max(0, folderBase.length - excess);
    folderBase = keepLen > 0 ? folderBase.slice(0, keepLen).replace(/[._\s-]+$/g, '') : '';
    rel = makeRel(folderBase, diskFilename);
    abs = resolve(photosRoot, rel);
  }
  if (abs.length <= maxTotalLen) {
    return { folderBase, filename: diskFilename, relPath: rel, absPath: abs };
  }
  const dot = diskFilename.lastIndexOf('.');
  const ext = dot > 0 ? diskFilename.slice(dot) : '';
  const stem = dot > 0 ? diskFilename.slice(0, dot) : diskFilename;
  const fnameHash = createHash('sha256').update(filename).digest('hex').slice(0, 8);
  const suffix = `_${fnameHash}${ext}`;
  const overhead = resolve(photosRoot, makeRel('', suffix)).length;
  const stemBudget = maxTotalLen - overhead;
  if (stemBudget < 4) {
    throw Error('โฟลเดอร์ระบบบน PC ลึกเกินกำหนด กรุณาย้ายโฟลเดอร์ระบบไปพาธที่สั้นลง');
  }
  const shortStem = stem.slice(0, stemBudget).replace(/[._\s-]+$/g, '') || 'img';
  diskFilename = `${shortStem}${suffix}`;
  rel = makeRel('', diskFilename);
  abs = resolve(photosRoot, rel);
  if (abs.length > maxTotalLen) {
    throw Error('โฟลเดอร์ระบบบน PC ลึกเกินกำหนด กรุณาย้ายโฟลเดอร์ระบบไปพาธที่สั้นลง');
  }
  return { folderBase: '', filename: diskFilename, relPath: rel, absPath: abs };
}

export function isSkippedParcelWidthName(name = '') {
  const s = String(name || '').trim();
  if (!s) return true;
  return /^(?:ซอย\s*ทาง(?:\s*(?:\(\d+\)|\d+))?$|ลำ|ห้วย)/u.test(s);
}

export function buddhistYearFromSource(source) {
  const name = String(source).split(/[/?#]/).filter(Boolean).at(-1) || '';
  const match = name.match(/(?:^|[^\d])(?:25(\d{2})|(6\d|7\d))(?=\D|$)/);
  return match ? match[1] ? `25${match[1]}` : String(2500 + Number(match[2])) : '';
}

function iterateCsvRows(text, onRow) {
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) { row.push(field); field = ''; }
    else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(value => value.trim())) onRow(row);
      row = [];
    } else field += c;
  }
  if (quoted) throw Error('CSV มีเครื่องหมายคำพูดไม่ครบ');
  row.push(field);
  if (row.some(value => value.trim())) onRow(row);
}

function parseCsvRows(text) {
  const rows = [];
  iterateCsvRows(text, row => rows.push(row));
  return rows;
}

const drrSurfaceLabels = new Map([
  ['ASPHALT CONCRETE', 'ลาดยางแอสฟัลต์คอนกรีต (ASPHALT CONCRETE)'],
  ['CONCRETE', 'คอนกรีต (CONCRETE)'],
  ['CAPE SEAL', 'ลาดยางแคปซีล (CAPE SEAL)'],
  ['GRAVEL', 'ลูกรัง (GRAVEL)'],
  ['POROUS', 'แอสฟัลต์พรุน (Porous)'],
  ['SST', 'ลาดยางผิวทางชั้นเดียว (SST)'],
  ['DST', 'ลาดยางผิวทางสองชั้น (DST)'],
  ['SS', 'เซอร์เฟซซีล (SS)']
]);

export function translateDrrSurface(rawSurface) {
  const raw = String(rawSurface ?? '').trim();
  if (!raw || raw === '-' || raw === "'-") return '';
  const known = drrSurfaceLabels.get(raw.toUpperCase());
  if (known) return known;
  if (/^\d+$/.test(raw)) return `รหัสผิวทางดิบ "${raw}" (รอตรวจนิยาม ทช.)`;
  return raw;
}

export function drrKmMeters(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const text = String(value ?? '').trim().replace(/,/g, '');
  if (!text) return null;
  const plusMatch = text.match(/^(\d+)\+(\d{1,3})$/);
  if (plusMatch) return Number(plusMatch[1]) * 1000 + Number(plusMatch[2]);
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
}

export function matchDrrSurfaceSegments(surfaceRows = [], kmStartValue = null, kmEndValue = null) {
  if (!Array.isArray(surfaceRows) || !surfaceRows.length) return null;
  const startM = drrKmMeters(kmStartValue);
  const endM = drrKmMeters(kmEndValue);
  const hasSegRange = startM != null && endM != null;
  const segMin = hasSegRange ? Math.min(startM, endM) : null;
  const segMax = hasSegRange ? Math.max(startM, endM) : null;
  let matched = hasSegRange
    ? surfaceRows.filter(row => row.km_start != null && row.km_end != null
        && Math.max(row.km_start, row.km_end) > segMin && Math.min(row.km_start, row.km_end) < segMax)
    : [];
  let matchLevel = matched.length ? 'ช่วง กม. ซ้อนกับทะเบียนผิวทาง ทช.' : '';
  if (!matched.length) {
    matched = surfaceRows;
    matchLevel = hasSegRange
      ? 'รหัสสายทางตรงกัน (ช่วง กม. ไม่ซ้อนใน CSV ผิวทาง — ใช้ภาพรวมทั้งสายรอตรวจเทียบ)'
      : 'รหัสสายทางตรงกัน (ชั้นเส้นทางไม่ระบุ กม. — ใช้ภาพรวมทั้งสายรอตรวจเทียบ)';
  }
  const bySurface = new Map();
  let surveyedDates = new Set();
  for (const row of matched) {
    const label = row.surface_th || translateDrrSurface(row.surface_name_en);
    if (!label) continue;
    const span = row.km_start != null && row.km_end != null
      ? (hasSegRange && matchLevel.startsWith('ช่วง กม.')
        ? Math.max(0, Math.min(Math.max(row.km_start, row.km_end), segMax) - Math.max(Math.min(row.km_start, row.km_end), segMin))
        : Math.abs(row.km_end - row.km_start))
      : 1;
    bySurface.set(label, (bySurface.get(label) || 0) + (span || 1));
    if (row.surveyed_date) surveyedDates.add(row.surveyed_date);
  }
  const ordered = [...bySurface.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label);
  if (!ordered.length) return null;
  return {
    surface: ordered.join(' / '),
    primarySurface: ordered[0],
    matchLevel,
    surveyedDates: [...surveyedDates].slice(0, 3),
    matchedRows: matched.length
  };
}

export function roadKilometerMeters(value) {
  const text = String(value ?? '').trim().replace(/,/g, '');
  const match = text.match(/^(\d+)\+(\d{1,3})$/);
  if (match) return Number(match[1]) * 1000 + Number(match[2]);
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) * 1000 : null;
}

export function broadUrbanLandUse(item) {
  return String(item?.code || '').toUpperCase() === 'U101' || /ตัวเมืองและย่านการค้า/u.test(item?.name || '');
}

export function ambiguousUrbanSuggestion(item, context = '') {
  if (!broadUrbanLandUse(item)) return null;
  return { value: '', confidence: 'review',
    reason: `${context ? `${context}; ` : ''}LDD รหัส U101 “ตัวเมืองและย่านการค้า” เป็นกลุ่มพื้นที่เมืองที่ยังแยกอาคารราชการออกจากพาณิชยกรรมไม่ได้ จึงไม่เสนอประเภทข้อ 2 อัตโนมัติ ต้องตรวจการใช้จริงและพื้นที่ส่วนใหญ่ของหน่วย ณ วันสำรวจตามคู่มือ` };
}

export function supportLandUseWithPoi(suggestion, previousUse, places, hasOsmRun = false) {
  if (!hasOsmRun) return { suggestion, support: null };
  places = places.filter(row => Number.isFinite(row.distance_m) && row.distance_m <= 200);
  const unique = rows => [...new Map(rows.map(row => [row.osm_id || `${row.name}|${row.poi_code}`, row])).values()];
  const deduped = unique(places);
  const categorized = deduped.map(row => ({ row, role: classifyFactor2Poi(row) }));
  const allGovernment = categorized.filter(item => item.role.key === 'gov').map(item => item.row);
  const offices = allGovernment.filter(row => String(row.correction?.correctedName || row.name || '').trim());
  const unnamedOffices = allGovernment.filter(row => !String(row.correction?.correctedName || row.name || '').trim());
  const commercial = categorized.filter(item => item.role.key === 'com').map(item => item.row);
  const industrial = categorized.filter(item => item.role.key === 'ind').map(item => item.row);
  const residential = categorized.filter(item => item.role.key === 'res').map(item => item.row);
  const agricultural = categorized.filter(item => item.role.key === 'agri').map(item => item.row);
  const publicService = categorized.filter(item => item.role.key === 'pub').map(item => item.row);
  const removed = categorized.filter(item => item.role.key === 'removed').map(item => item.row);
  const poiSummary = row => ({
    osmId: row.osm_id, name: row.correction?.correctedName || row.name, poiCode: row.poi_code, osmTag: row.osm_tag,
    distanceM: row.distance_m, lat: row.lat, lng: row.lng,
    correctedByReviewer: Boolean(row.correction)
  });
  const conflicts = [];
  if (suggestion.value) {
    const govNamed = offices.length;
    const govUnnamed = unnamedOffices.length;
    const govLabel = `${govNamed}${govUnnamed ? ` (+${govUnnamed} ไม่ระบุชื่อ)` : ''}`;
    if (suggestion.value === 'ส่วนราชการ' && (commercial.length > govNamed + govUnnamed || commercial.length >= 3)) {
      conflicts.push(`OSM 200 ม. พบพาณิชยกรรม ${commercial.length} รายการ เทียบกับส่วนราชการ ${govLabel} รายการ`);
    } else if (suggestion.value === 'ที่อยู่อาศัย' && (commercial.length >= 3 || industrial.length >= 2 || govNamed >= 3)) {
      const parts = [
        commercial.length ? `พาณิชยกรรม ${commercial.length}` : '',
        industrial.length ? `อุตสาหกรรม ${industrial.length}` : '',
        govNamed ? `ส่วนราชการ ${govNamed}` : ''
      ].filter(Boolean);
      conflicts.push(`OSM 200 ม. พบบริบทอื่น (${parts.join(', ')} รายการ)`);
    } else if (suggestion.value === 'เกษตรกรรม' && (commercial.length >= 2 || industrial.length >= 2 || residential.length >= 2 || govNamed >= 2)) {
      const parts = [
        commercial.length ? `พาณิชยกรรม ${commercial.length}` : '',
        residential.length ? `ที่อยู่อาศัย ${residential.length}` : '',
        industrial.length ? `อุตสาหกรรม ${industrial.length}` : '',
        govNamed ? `ส่วนราชการ ${govNamed}` : ''
      ].filter(Boolean);
      conflicts.push(`OSM 200 ม. พบสิ่งปลูกสร้าง/กิจกรรมที่ไม่ใช่เกษตร (${parts.join(', ')} รายการ)`);
    } else if (suggestion.value === 'อุตสาหกรรม' && !industrial.length && (residential.length >= 3 || commercial.length >= 4)) {
      conflicts.push(`OSM 200 ม. ไม่พบแหล่งอุตสาหกรรม แต่พบที่อยู่อาศัย ${residential.length} และพาณิชยกรรม ${commercial.length} รายการ`);
    } else if (suggestion.value === 'พาณิชยกรรม' && govNamed >= 3 && govNamed > commercial.length) {
      conflicts.push(`OSM 200 ม. พบส่วนราชการมีชื่อ ${govNamed} รายการ มากกว่าพาณิชยกรรม (${commercial.length} รายการ)`);
    }
  }
  const support = { radiusM: 200, governmentOfficeCount: offices.length,
    unnamedGovernmentOfficeCount: unnamedOffices.length,
    commercialPoiCount: commercial.length, industrialPoiCount: industrial.length,
    residentialPoiCount: residential.length,
    agriculturalPoiCount: agricultural.length,
    publicServicePoiCount: publicService.length,
    removedPoiCount: removed.length,
    conflicts,
    governmentOffices: offices.map(poiSummary),
    unnamedGovernmentOffices: unnamedOffices.map(poiSummary),
    commercialPois: commercial.map(poiSummary),
    industrialPois: industrial.map(poiSummary),
    residentialPois: residential.map(poiSummary),
    agriculturalPois: agricultural.map(poiSummary),
    publicServicePois: publicService.map(poiSummary),
    removedPois: removed.map(poiSummary),
    note: 'ข้อมูล OSM ภายใน 200 ม. จัดกลุ่มตามคำนิยามข้อ 2 (ส่วนราชการ/พาณิชยกรรม/อุตสาหกรรม/ที่อยู่อาศัย/เกษตรกรรม) · จุดที่ไม่มีชื่อแสดงในกลุ่มเดียวกันแต่ยังไม่นับเข้าเกณฑ์เสนออัตโนมัติ · แยกจากยอด POI ข้อ 7' };
  if (!suggestion.value && previousUse === 'ส่วนราชการ' && offices.length >= 3 &&
      offices.length > 2 * (commercial.length + industrial.length)) {
    return { support, suggestion: { value: 'ส่วนราชการ', confidence: 'review',
      reason: `ค่าเดิมเป็นส่วนราชการ และ OSM ชุดข้อ 2 พบสำนักงานราชการที่ระบุชื่อ ${offices.length} แห่ง เทียบกับ POI พาณิชย์ ${commercial.length} และอุตสาหกรรม ${industrial.length} จุด ภายใน 200 ม.; LDD/จุดข้างแนวยังแยกการใช้พื้นที่ส่วนใหญ่ไม่ได้ จึงเป็นข้อเสนอให้ผู้ตรวจตรวจสภาพจริง ณ วันสำรวจ ไม่ใช่การยืนยันจากจำนวน POI` } };
  }
  if (conflicts.length) {
    return {
      support,
      suggestion: {
        ...suggestion,
        confidence: 'review',
        reason: `${suggestion.reason}; ข้อสังเกต: ${conflicts.join('; ')}`
      }
    };
  }
  return { suggestion, support };
}

export function analyzeRoadTopology(unit, adjacentUnits = []) {
  const geom = unit?.geometry;
  if (!geom) return null;
  const pts = [];
  for (const poly of polygons(geom)) {
    const outer = poly[0] || [];
    const step = Math.max(1, Math.floor(outer.length / 80));
    for (let i = 0; i < outer.length; i += step) {
      const p = outer[i];
      if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) pts.push(p);
    }
  }
  if (pts.length < 2) return null;
  const avgLat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const xScale = 111320 * Math.cos(avgLat * Math.PI / 180);
  const distM = (a, b) => Math.hypot((a[0] - b[0]) * xScale, (a[1] - b[1]) * 111320);

  // Two-pass farthest-pair approximation to locate the two physical endpoints of the road unit
  let pA = pts[0], pB = pts[0], maxD = -1;
  for (const p of pts) {
    const d = distM(pts[0], p);
    if (d > maxD) { maxD = d; pA = p; }
  }
  maxD = -1;
  for (const p of pts) {
    const d = distM(pA, p);
    if (d > maxD) { maxD = d; pB = p; }
  }
  const lengthM = Math.round(maxD);
  const isMajorName = name => /^(?:ทล\.|ทช\.|ทางหลวง|ถนน(?!ซอย))/u.test(String(name || '').trim());

  const endA = [], endB = [], midBranches = [];
  for (const adj of adjacentUnits || []) {
    if (!adj?.geometry || !Number.isFinite(adj.distanceM) || adj.distanceM > 35) continue;
    const dA = distanceToUnit(pA[0], pA[1], adj.geometry);
    const dB = distanceToUnit(pB[0], pB[1], adj.geometry);
    const item = {
      id: adj.id,
      code: adj.code || adj.id,
      name: adj.name || '',
      sameCorridor: Boolean(adj.sameCorridor),
      isMajor: isMajorName(adj.name),
      distanceM: Math.round(adj.distanceM)
    };
    const endThresh = Math.min(35, Math.max(18, lengthM * 0.18));
    if (dA <= endThresh && dA <= dB) {
      endA.push(item);
    } else if (dB <= endThresh && dB < dA) {
      endB.push(item);
    } else if (adj.distanceM <= 25 && !adj.sameCorridor) {
      midBranches.push(item);
    }
  }

  const hasA = endA.length > 0;
  const hasB = endB.length > 0;
  const majorEnds = (endA.some(x => x.isMajor) ? 1 : 0) + (endB.some(x => x.isMajor) ? 1 : 0);
  let pattern = 'isolated';
  let patternLabel = 'ไม่พบถนนเชื่อมต่อในชั้น ROAD';
  let hint = 'ไม่พบหน่วยถนนเชื่อมต่อในรัศมี 35 ม. (ตรวจภาพดาวเทียมว่ามีทางเข้าออกจริง หรืออยู่ติดขอบเขตสาขา)';
  if (hasA && hasB) {
    pattern = 'through_road';
    patternLabel = 'ทะลุเชื่อม 2 ปลาย (ทางผ่าน)';
    hint = majorEnds >= 2
      ? 'ปลายทั้ง 2 ด้านเชื่อมต่อถนนสายหลัก/ทางหลวง (มีบทบาททางผ่านชัดเจน · สอดคล้องกับ ถนนรอง หรือ ซอยเชื่อม)'
      : 'ปลายทั้ง 2 ด้านเชื่อมต่อถนนอื่น (ทะลุออกได้ 2 ทาง · สอดคล้องกับ ซอยเชื่อม หรือ ถนนรอง ขึ้นกับความกว้างและสภาพจริง)';
  } else if ((hasA || hasB) && midBranches.length > 0) {
    pattern = 'branching_soi';
    patternLabel = `ซอยมีกิ่งแยกออก (${midBranches.length} สาย)`;
    hint = `เชื่อมต่อถนนที่ปลายด้านเดียวและมีซอยแยกแตกออกตามแนว ${midBranches.length} สาย (สอดคล้องกับ ซอยหลัก · ตรวจสภาพจริงประกอบ)`;
  } else if (hasA || hasB) {
    pattern = 'dead_end';
    patternLabel = 'ปลายตัน / กิ่งแยก (เชื่อมด้านเดียว)';
    hint = 'เชื่อมต่อถนนที่ปลายด้านเดียวและไม่มีซอยแยกแตกออก (มีลักษณะซอยตัน · สอดคล้องกับ ซอยแยก หรือ ทางเดิน ขึ้นกับความกว้างผิวจราจร)';
  }

  return {
    lengthM,
    pattern,
    patternLabel,
    hint,
    endACount: endA.length,
    endBCount: endB.length,
    midBranchCount: midBranches.length,
    endA: endA.slice(0, 4),
    endB: endB.slice(0, 4),
    midBranches: midBranches.slice(0, 6)
  };
}

export function suggestLandUse(groups, adjacent) {
  const transport = groups.filter(item => /^(ถนน|ทางรถไฟ|สนามบิน)$/u.test(item.name || ''))
    .reduce((sum, item) => sum + item.percent, 0);
  const useAdjacent = transport > 50 && adjacent?.matchedSamples >= 8 && adjacent?.groups?.[0]?.percent >= 70
    && adjacent.matchedSamples / adjacent.totalSamples >= 0.5;
  if (transport > 50 && !useAdjacent) return { value: '', confidence: 'review',
    reason: `LDD จัดพื้นที่ในแนวหน่วยเป็นทางคมนาคม ${transport.toFixed(1)}%; หลักฐานพื้นที่ติดสองข้างยังไม่ชัดพอ ต้องตรวจสภาพจริง` };
  const top = useAdjacent ? adjacent.groups[0]
    : groups.find(item => !/^(ถนน|ทางรถไฟ|สนามบิน)$/u.test(item.name || '')) || groups[0];
  if (!top) return { value: '', confidence: 'no_data', reason: 'ไม่มีชั้น LDD ซ้อนกับแนวเขตหน่วย' };
  const label = top.name || '';
  const isAbandoned = /ร้าง/u.test(label);
  const adjacentTop = adjacent?.groups?.[0];
  const adjacentDiffers = !useAdjacent && adjacent?.matchedSamples >= 8 && adjacentTop && adjacentTop.name !== label;
  const borderlineInside = !useAdjacent && (transport >= 40 || top.percent < 40);
  const contextParts = [];
  if (useAdjacent) {
    contextParts.push(`หลักฐานประกอบจากจุดตัวอย่าง LDD นอกขอบหน่วย 30 ม. ${top.percent.toFixed(1)}% ของจุดที่พบ`);
  } else {
    contextParts.push(`LDD ในหน่วย: ${label} ${top.percent.toFixed(1)}%${transport >= 10 ? ` (มีทางคมนาคม ${transport.toFixed(1)}%)` : ''}`);
    if (adjacentDiffers && borderlineInside) {
      contextParts.push(`ข้างทาง 30 ม. อันดับ 1 พบ ${adjacentTop.name} ${adjacentTop.percent.toFixed(1)}%`);
    }
  }
  const context = contextParts.join('; ');
  const pool = (useAdjacent ? adjacent.groups : groups).filter(item => !/^(ถนน|ทางรถไฟ|สนามบิน)$/u.test(item.name || ''));
  const poolTotal = pool.reduce((sum, item) => sum + item.percent, 0);
  if (poolTotal >= 20) {
    const agriPct = pool.filter(g => g.classCode === 'A' || /\+A/u.test(g.classCode || '')).reduce((s, g) => s + g.percent, 0);
    const resPct = pool.filter(g => /(หมู่บ้าน|ที่อยู่อาศัย|บ้าน)/u.test(g.name || '')).reduce((s, g) => s + g.percent, 0);
    const comPct = pool.filter(g => !broadUrbanLandUse(g) && /(ย่านการค้า|พาณิชย)/u.test(g.name || '')).reduce((s, g) => s + g.percent, 0);
    if (comPct > 0 && resPct > 0 && Math.min(comPct, resPct) / Math.max(comPct, resPct) >= 0.45 && (comPct + resPct) / poolTotal >= 0.65) {
      return { value: 'พาณิชยกรรมและที่อยู่อาศัย', confidence: 'review',
        reason: `LDD พบสัดส่วนพาณิชยกรรม (${comPct.toFixed(1)}%) และที่อยู่อาศัย (${resPct.toFixed(1)}%) ใกล้เคียงกันตามคู่มือ; ต้องยืนยันภาคสนาม` };
    }
    if (resPct > 0 && agriPct > 0 && Math.min(resPct, agriPct) / Math.max(resPct, agriPct) >= 0.45 && (resPct + agriPct) / poolTotal >= 0.65) {
      return { value: 'ที่อยู่อาศัยและเกษตรกรรม', confidence: 'review',
        reason: `LDD พบสัดส่วนที่อยู่อาศัย (${resPct.toFixed(1)}%) และเกษตรกรรม (${agriPct.toFixed(1)}%) ใกล้เคียงกันตามคู่มือ; ต้องยืนยันภาคสนาม` };
    }
  }
  // LDD is evidence of current physical use. Mapping remains conservative;
  // exact business/residential splits require field confirmation.
  const ambiguousUrban = ambiguousUrbanSuggestion(top, context);
  if (ambiguousUrban) return ambiguousUrban;
  const reviewNeeded = useAdjacent || isAbandoned || borderlineInside;
  if (top.classCode === 'A' || /\+A/u.test(top.classCode || '')) return { value: 'เกษตรกรรม', confidence: 'review', reason: `${context}; ต้องตรวจสัดส่วนการใช้จริง ณ วันสำรวจ` };
  if (/(ย่านการค้า|พาณิชย|โรงแรม|รีสอร์ท|เกสต์เฮ้าส์|สถานีบริการน้ำมัน|ปั๊มน้ำมัน)/u.test(label)) return { value: 'พาณิชยกรรม', confidence: 'review', reason: `${context}; ยืนยันกับสภาพอาคารและ POI ภาคสนาม` };
  if (/(โรงงาน|อุตสาหกรรม)/u.test(label)) return { value: 'อุตสาหกรรม', confidence: reviewNeeded ? 'review' : 'evidence', reason: `${context}${isAbandoned ? '; สถานะร้างใน LDD ต้องตรวจสภาพจริง ณ วันสำรวจ' : borderlineInside ? '; สัดส่วนยังไม่เด่นชัด ต้องตรวจยืนยันภาคสนาม' : ''}` };
  if (/(สถานที่ราชการ|หน่วยงานราชการ)/u.test(label)) {
    const includesInstitutions = /สถาบัน/u.test(label);
    return { value: 'ส่วนราชการ', confidence: reviewNeeded || includesInstitutions ? 'review' : 'evidence',
      reason: `${context}${isAbandoned ? '; สถานะร้างใน LDD ต้องตรวจสภาพจริง ณ วันสำรวจ' : includesInstitutions ? '; LDD รวมสถาบันต่าง ๆ ด้วย ต้องตรวจว่าเป็นศูนย์บริการ/ที่ทำการของรัฐและรัฐวิสาหกิจเป็นส่วนใหญ่ตามคู่มือ' : borderlineInside ? '; สัดส่วนยังไม่เด่นชัด ต้องตรวจยืนยันภาคสนาม' : ''}` };
  }
  if (/(หมู่บ้าน|ที่อยู่อาศัย|บ้าน)/u.test(label)) return { value: 'ที่อยู่อาศัย', confidence: 'review', reason: `${context}; ต้องยืนยันสภาพและการค้าหน้าถนน` };
  if (top.classCode === 'F' || /^ป่า/u.test(label)) {
    return { value: '', confidence: 'review',
      reason: `LDD ระบุเป็นพื้นที่ป่าไม้ (${label} ${top.percent.toFixed(1)}%); ตามคู่มือ PDF ต้องมีกฎหมายกำหนดเขตป่าสงวนหรืออุทยาน จึงจะเลือก “พื้นที่ป่าสงวนหรือพื้นที่อุทยาน” ได้` };
  }
  return { value: '', confidence: 'review', reason: `LDD ครอบคลุมมากสุด ${top.percent.toFixed(1)}%: ${label}; ยังไม่จับคู่เป็นประเภทประเมินอัตโนมัติ` };
}

// The AADT CSV identifies a survey kilometre, not a GPS coordinate. Locate it
// approximately on a DOH line whose route, control section and km range match.
export function estimateTrafficPoint(features, route, section, sampleKm) {
  if (!Number.isFinite(sampleKm) || !/^\d+$/.test(String(section || ''))) return null;
  const candidates = [];
  for (const feature of features || []) {
    const p = feature.properties || {};
    if (String(Number(p.highway_code)) !== String(Number(route)) ||
        String(Number(p.road_code)) !== String(Number(section))) continue;
    const start = roadKilometerMeters(p.km_start), end = roadKilometerMeters(p.km_end);
    if (start == null || end == null || end <= start || sampleKm < start || sampleKm > end) continue;
    const lines = feature.geometry?.type === 'LineString' ? [feature.geometry.coordinates]
      : feature.geometry?.type === 'MultiLineString' ? feature.geometry.coordinates : [];
    if (lines.length !== 1 || lines[0].length < 2) continue;
    const line = lines[0];
    const lengths = line.slice(1).map((point, i) => {
      const previous = line[i], lat = (point[1] + previous[1]) * Math.PI / 360;
      return Math.hypot((point[0] - previous[0]) * Math.cos(lat), point[1] - previous[1]) * Math.PI / 180 * 6371000;
    });
    const geometricLength = lengths.reduce((sum, value) => sum + value, 0);
    const kmLength = end - start;
    // Refuse interpolation when the geometry is clipped or its direction/scale is suspect.
    if (!geometricLength || Math.abs(geometricLength - kmLength) / kmLength > 0.15) continue;
    let remaining = geometricLength * (sampleKm - start) / kmLength;
    let index = 0;
    while (index < lengths.length - 1 && remaining > lengths[index]) remaining -= lengths[index++];
    const fraction = Math.min(1, Math.max(0, remaining / lengths[index]));
    const lng = line[index][0] + (line[index + 1][0] - line[index][0]) * fraction;
    const lat = line[index][1] + (line[index + 1][1] - line[index][1]) * fraction;
    candidates.push({ lng, lat, method: 'interpolated_km', geometryGid: p.gid ?? null,
      kmStart: p.km_start, kmEnd: p.km_end, geometryUpdatedAt: p.updated_date || null,
      note: 'ตำแหน่งประมาณจากหลัก กม. บนแนวถนน ทล. ไม่ใช่พิกัด GPS ของจุดนับรถ' });
  }
  return candidates.length === 1 ? candidates[0] : null;
}

function splitEnvelope([west, south, east, north]) {
  const middleLng = (west + east) / 2, middleLat = (south + north) / 2;
  return [[west, south, middleLng, middleLat], [middleLng, south, east, middleLat],
    [west, middleLat, middleLng, north], [middleLng, middleLat, east, north]];
}

function uniqueFeatures(features, provider) {
  const seen = new Map();
  for (const feature of features) {
    const id = provider === 'doh' ? feature.properties?.gid : feature.properties?.OBJECTID;
    if (id == null) throw Error(`ชั้นถนน ${provider === 'doh' ? 'ทล.' : 'ทช.'} ไม่มีรหัสระเบียนสำหรับตรวจข้อมูลซ้ำ`);
    seen.set(String(id), feature);
  }
  return [...seen.values()];
}

export async function downloadDohByBounds(envelope, depth = 0, typeName = DOHSurfaceLayer) {
  // WFS ของ ทล. ไม่รองรับ startIndex เมื่อใช้ BBOX จึงแบ่งกริดและรวมด้วย gid
  const query = new URLSearchParams({ service: 'WFS', version: '2.0.0', request: 'GetFeature',
    typeNames: typeName, outputFormat: 'application/json',
    bbox: `${envelope.join(',')},EPSG:4326`, count: '500' });
  const response = await fetch(`${dohWfs}?${query}`, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`กรมทางหลวงตอบ HTTP ${response.status}`);
  const page = await response.json();
  if (!Array.isArray(page.features)) throw Error('กรมทางหลวงส่งข้อมูลผิดรูปแบบ');
  const total = Number(page.numberMatched ?? page.totalFeatures ?? page.features.length);
  if (!Number.isFinite(total) || total < page.features.length) throw Error('กรมทางหลวงส่งจำนวนระเบียนไม่ถูกต้อง');
  if (total > page.features.length || page.features.length >= 500) {
    if (depth >= 8) throw Error('ชั้นถนน ทล. หนาแน่นเกินกว่าจะแบ่งพื้นที่โหลดให้ครบได้');
    const parts = await Promise.all(splitEnvelope(envelope).map(box => downloadDohByBounds(box, depth + 1, typeName)));
    return { type: 'FeatureCollection', features: uniqueFeatures(parts.flatMap(part => part.features), 'doh') };
  }
  // WFS สร้าง feature.id ชั่วคราวต่างกันในแต่ละคำขอ จึงใช้ gid ของกรมทางหลวงเป็นรหัสคงที่ก่อนทำ hash เทียบรุ่น.
  return { type: 'FeatureCollection', features: page.features.map((feature, index) => ({ ...feature,
    id: String(feature.properties?.gid ?? index + 1) })) };
}

export async function downloadDrrByBounds(envelope, depth = 0) {
  const query = new URLSearchParams({ f: 'json', where: '1=1', geometry: envelope.join(','), geometryType: 'esriGeometryEnvelope',
    inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: 'true', outSR: '4326' });
  const countQuery = new URLSearchParams({ f: 'json', where: '1=1', geometry: envelope.join(','), geometryType: 'esriGeometryEnvelope',
    inSR: '4326', spatialRel: 'esriSpatialRelIntersects', returnCountOnly: 'true' });
  const countResponse = await fetch(`${drrLayer}/query?${countQuery}`, { signal: AbortSignal.timeout(60000) });
  if (!countResponse.ok) throw Error(`กรมทางหลวงชนบทตอบ HTTP ${countResponse.status} ขณะตรวจจำนวน`);
  const countPage = await countResponse.json();
  const expected = Number(countPage.count);
  if (countPage.error || !Number.isInteger(expected) || expected < 0) throw Error('กรมทางหลวงชนบทไม่แจ้งจำนวนระเบียนสำหรับตรวจความครบ');
  const response = await fetch(`${drrLayer}/query?${query}`, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw Error(`กรมทางหลวงชนบทตอบ HTTP ${response.status}`);
  const page = await response.json();
  if (page.error || !Array.isArray(page.features)) throw Error('ข้อมูลกรมทางหลวงชนบทส่งมาไม่ครบ');
  if (page.exceededTransferLimit || page.features.length < expected) {
    if (depth >= 8) throw Error('ชั้นถนน ทช. หนาแน่นเกินกว่าจะแบ่งพื้นที่โหลดให้ครบได้');
    const parts = await Promise.all(splitEnvelope(envelope).map(box => downloadDrrByBounds(box, depth + 1)));
    return { type: 'FeatureCollection', features: uniqueFeatures(parts.flatMap(part => part.features), 'drr') };
  }
  if (page.features.length !== expected) throw Error('จำนวนระเบียน ทช. ไม่ตรงกับจำนวนที่บริการแจ้ง');
  return { type: 'FeatureCollection', features: page.features.map(feature => {
    const paths = feature.geometry?.paths;
    if (!Array.isArray(paths) || !paths.length || feature.attributes?.OBJECTID == null)
      throw Error('ชั้นถนน ทช. มีระเบียนที่ไม่มีแนวถนนหรือรหัสระเบียน ตรวจแหล่งข้อมูลก่อนบันทึก');
    return { type: 'Feature', id: feature.attributes.OBJECTID, properties: feature.attributes,
      geometry: paths.length === 1 ? { type: 'LineString', coordinates: paths[0] } : { type: 'MultiLineString', coordinates: paths } };
  }) };
}

async function loadDohOnline(route, units, selectedId) {
  const signal = AbortSignal.timeout(20000);
  const records = [];
  let total;
  do {
    const query = new URLSearchParams({ service: 'WFS', version: '2.0.0', request: 'GetFeature',
      typeNames: DOHSurfaceLayer, outputFormat: 'application/json',
      CQL_FILTER: `highway_code='${route.padStart(4, '0')}'`, count: '500', startIndex: String(records.length),
      sortBy: 'gid A' });
    const response = await fetch(`${dohWfs}?${query}`, { signal });
    if (!response.ok) throw Error(`กรมทางหลวงตอบ HTTP ${response.status}`);
    const page = await response.json();
    if (!Array.isArray(page.features)) throw Error('กรมทางหลวงส่งข้อมูลผิดรูปแบบ');
    total = Number(page.numberMatched ?? page.totalFeatures);
    if (!Number.isInteger(total) || total < 0 || (!page.features.length && records.length < total)) {
      throw Error('ข้อมูลออนไลน์ส่งมาไม่ครบ');
    }
    for (const feature of page.features) {
      const p = feature.properties;
      const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
      const geometry = feature.geometry;
      const lines = geometry?.type === 'LineString' ? [geometry.coordinates]
        : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
      records.push({
        id: feature.id, gid: p.gid, section: p.road_code, name: p.road_name,
        kmStart: p.km_start, kmEnd: p.km_end, type: p.road_type_name, character: p.character_name,
        surface: p.road_sf_type_name, lanes: number(p.no_lane), laneWidth: number(p.pave_width),
        left: number(p.row_width_left), right: number(p.row_width_right), updated: p.updated_date?.slice(0, 10), lines
      });
    }
  } while (records.length < total);
  if (records.length !== total || new Set(records.map(record => record.id)).size !== total) {
    throw Error('จำนวนระเบียนออนไลน์ไม่ตรงกับบัญชีกรมทางหลวง');
  }
  records.sort((a,b) => String(a.section).localeCompare(String(b.section)) ||
    String(a.kmStart).localeCompare(String(b.kmStart), 'en', { numeric: true }) || a.gid - b.gid);
  const roadName = new RegExp(`^ทางหลวง(?:แผ่นดิน)?หมายเลข\\s*0*${route}(?![0-9])`, 'u');
  const matches = matchOnlineRoads(records, units.filter(unit => unit.id === selectedId || roadName.test(unit.name.trim())));
  return { records, matches, fetchedAt: new Date().toISOString(), source: { title: `บัญชีลักษณะผิวทางของทางหลวง ปี ${buddhistYearFromSource(DOHSurfaceLayer) || 'ไม่ระบุ'}`, url: dohWfs } };
}

function matchOnlineRoads(records, units) {
  return units.map(({ code, name, geometry }) => {
    const area = JSON.parse(geometry);
    const overlaps = records.flatMap(record => {
      const overlap = record.lines.reduce((total, line) => total + lineDistanceToUnit(line, area).insideMeters, 0);
      return overlap > 0 ? [{ id: record.id, overlap }] : [];
    });
    return { code: code.trim(), name: name.trim(), overlaps };
  });
}

export function enrichDrrRecordsWithSurface(records, surfaceInfo = null) {
  if (!surfaceInfo?.rows?.length) return records;
  return records.map(record => {
    const matched = matchDrrSurfaceSegments(surfaceInfo.rows, record.kmStartM ?? record.kmStart, record.kmEndM ?? record.kmEnd);
    if (!matched) return record;
    return {
      ...record,
      surface: record.surface || matched.surface,
      surfaceNote: `${matched.matchLevel} · ผิวทาง ทช. ปีงบประมาณตาม CSV ${surfaceInfo.dataset.data_year}`,
      surfaceSource: surfaceInfo.dataset.source_url
    };
  });
}

async function loadDrrOnline(route, units, selectedId, surfaceInfo = null) {
  const query = new URLSearchParams({ f: 'json', where: `road_code='${route}'`, outSR: '4326',
    outFields: 'OBJECTID,road_code,route_name,km_start,km_end,budget_year,lane_count,lane_width',
    orderByFields: 'km_start,OBJECTID', returnGeometry: 'true' });
  const response = await fetch(`${drrLayer}/query?${query}`, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(`กรมทางหลวงชนบทตอบ HTTP ${response.status}`);
  const data = await response.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features)) throw Error('บริการกรมทางหลวงชนบทส่งผลไม่ครบ');
  const km = meters => meters == null || !Number.isFinite(Number(meters)) ? '—'
    : `${Math.trunc(Number(meters) / 1000)}+${String(Math.round(Number(meters)) % 1000).padStart(3, '0')}`;
  const rawRecords = data.features.map(({ attributes: a, geometry }) => ({
    id: String(a.OBJECTID), gid: a.OBJECTID, section: a.road_code, name: a.route_name,
    kmStartM: drrKmMeters(a.km_start), kmEndM: drrKmMeters(a.km_end),
    kmStart: km(a.km_start), kmEnd: km(a.km_end), type: a.budget_year ? `ทช. ปี ${a.budget_year}` : 'ทช.',
    lanes: Number(a.lane_count) > 0 ? Number(a.lane_count) : null,
    reportedWidth: Number(a.lane_width) > 0 ? Number(a.lane_width) : null,
    lines: geometry?.paths || []
  }));
  const records = enrichDrrRecordsWithSurface(rawRecords, surfaceInfo);
  const matches = matchOnlineRoads(records, units.filter(unit => unit.id === selectedId ||
    unit.name.replace(/\s+/g, '').startsWith(`ทางหลวงชนบท${route}`)));
  return { records, matches, fetchedAt: new Date().toISOString(), provider: 'drr',
    source: { title: 'โครงข่ายสายทางกรมทางหลวงชนบท', url: drrLayer },
    surfaceDataset: surfaceInfo?.dataset || null };
}

export const manual92Codes = new Set([
  '7373','7327','9546','7378','9920','9922','9921','9925','7315','7314','7321','7377','9560','9537','9987',
  '9927','9988','9995','5132','9996','9590','9535','9567','7326','7311','7310','9940','9926','9126','9137',
  '9924','9102','9963','9141','7329','7312','9568','9986','9965','7324','5183','9950','9139','7331','7394',
  '7352','7380','9955','9954','7374','9124','7338','7320','9118','9961','9140','7384','7340','7383','7356',
  '9593','7369','7375','7364','7366','7376','7317','7316','9120','7318','7385','9101','9113','9110','7313',
  '7370','9112','7372','7386','7325','9709','7363','9958','9956','9957','7339','7322','7390','7392','9974',
  '7367','7323'
]);

function send(res, status, value, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(type === 'application/json' ? JSON.stringify(value) : value);
}

async function readBody(req, maxBytes = 32 * 1024 * 1024) {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw Error('ต้องส่งข้อมูล JSON');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw Error(`ไฟล์เกิน ${Math.round(maxBytes / (1024 * 1024))} MB`);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw Error('รูปแบบข้อมูล JSON ไม่ถูกต้อง');
  }
}

// Every POST route reads fields off the parsed body.  Without this, a body of `null` or a
// missing `id` reached either a raw property access ("Cannot read properties of null")
// or the SQLite driver ("Provided value cannot be bound to SQLite parameter 1.").
function requestBody(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('ต้องส่งข้อมูลเป็น JSON object');
  return value;
}

const txDepths = new WeakMap();
function transact(db, write) {
  const depth = txDepths.get(db) || 0;
  const savepoint = depth > 0 ? `sp_${depth}` : null;
  db.exec(savepoint ? `SAVEPOINT ${savepoint}` : 'BEGIN');
  txDepths.set(db, depth + 1);
  try {
    const result = write();
    db.exec(savepoint ? `RELEASE ${savepoint}` : 'COMMIT');
    return result;
  } catch (error) {
    try {
      if (savepoint) {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } else {
        db.exec('ROLLBACK');
      }
    } catch { /* keep the original error */ }
    throw error;
  } finally {
    if (depth === 0) txDepths.delete(db);
    else txDepths.set(db, depth);
  }
}

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function extractProvincialSnapshot(props = {}, fallbackCode = '', fallbackName = '') {
  const fields = {
    STREET_RN: props.STREET_RN,
    STREET_COD: props.STREET_CODE ?? props.STREET_COD ?? fallbackCode,
    STREET_NAM: props.STREET_NAME ?? props.STREET_NAM ?? fallbackName,
    STREET_NO: props.STREET_NO,
    STREET_DEP: props.STREET_DEPTH ?? props.STREET_DEP,
    LAND_USE: props.LAND_USE,
    STREET_TYP: props.STREET_TYPE ?? props.STREET_TYP,
    STREET_WID: props.STREET_WIDTH ?? props.STREET_WID,
    STREET_ARE: props.STREET_AREA ?? props.STREET_ARE,
    STREET_VAL: props.STREET_VALUE ?? props.STREET_VAL,
    CHANGWAT_C: props.CHANGWAT_CODE ?? props.CHANGWAT_C,
    BRANCH_COD: props.BRANCH_COD ?? props.BRANCH_CODE,
    DATE_CREAT: props.DATE_CREAT,
    DATE_UPDAT: props.DATE_UPDAT
  };
  const hasDetail = [fields.STREET_RN, fields.STREET_VAL, fields.LAND_USE, fields.STREET_TYP,
    fields.STREET_WID, fields.STREET_ARE, fields.STREET_NO, fields.STREET_DEP]
    .some(v => v != null && String(v).trim() !== '');
  return {
    hasDetail,
    sourceCreatedAt: String(props.DATE_CREAT || '').trim() || null,
    sourceUpdatedAt: String(props.DATE_UPDAT || '').trim() || null,
    fields
  };
}

function snapshotToRoadAttributes(payload) {
  if (!payload || payload.missing || !payload.fields) return null;
  const p = payload.fields;
  const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  return {
    carriageway: positive(p.STREET_WID),
    rightOfWay: positive(p.right_of_way_width),
    streetAre: positive(p.STREET_ARE),
    landUse: String(p.LAND_USE || '').trim() || null,
    surface: String(p.STREET_TYP || '').trim() || null,
    streetType: String(p.STREET_DEP || '').trim() || null,
    streetNo: p.STREET_NO == null ? null : String(p.STREET_NO).trim(),
    provinceCode: String(p.CHANGWAT_C || '').trim() || null,
    branchCode: String(p.BRANCH_COD ?? p.BRANCH_CODE ?? '').trim() || null,
    sourceCreatedAt: payload.sourceCreatedAt || String(p.DATE_CREAT || '').trim() || null,
    sourceUpdatedAt: payload.sourceUpdatedAt || String(p.DATE_UPDAT || '').trim() || null,
    sourceFields: p
  };
}

export function factor5RowBracket(widthM) {
  const value = Number(widthM);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value <= 2) return { score: 1, label: 'น้อยกว่าหรือเท่ากับ 2 ม.' };
  if (value < 6) return { score: 2, label: '> 2 – < 6 ม.' };
  if (value < 10) return { score: 3, label: '6 – < 10 ม.' };
  if (value < 18) return { score: 4, label: '10 – < 18 ม.' };
  return { score: 5, label: 'มากกว่าหรือเท่ากับ 18 ม.' };
}

function checkFactorReviewValue(factor, value) {
  if (factor === 4 || factor === 5) {
    const n = Number(value);
    if (value === '' || !Number.isFinite(n) || n < 0 || (factor === 5 && n === 0) || n > 500) {
      throw Error(factor === 4 ? 'ข้อ 4 ต้องอยู่ระหว่าง 0–500 เมตร' : 'ข้อ 5 ต้องมากกว่า 0 และไม่เกิน 500 เมตร');
    }
  } else if (!FACTOR_REVIEW_OPTIONS[factor]?.includes(value)) {
    throw Error(`ค่าปัจจัยข้อ ${factor} ไม่อยู่ในรายการตามคู่มือ`);
  }
}

export function buildParcelWidthComparison({ result, roadAttrs = null, officialSpecs = [], registerRows = [] } = {}) {
  const pos = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const oldRoadWidthM = pos(roadAttrs?.rightOfWay) ?? pos(roadAttrs?.streetAre);
  const oldRoadField = pos(roadAttrs?.rightOfWay) != null ? 'right_of_way_width' : pos(roadAttrs?.streetAre) != null ? 'STREET_ARE' : null;
  const oldCarriagewayM = pos(roadAttrs?.carriageway);
  const estimateM = result?.status === 'estimate_review' ? pos(result?.estimateM) : null;
  const suggestedWholeM = estimateM != null ? Math.floor(estimateM) : null;
  const pdfBracket = suggestedWholeM != null ? factor5RowBracket(suggestedWholeM) : null;
  const rawPdfBracket = estimateM != null ? factor5RowBracket(estimateM) : null;
  const oldPdfBracket = oldRoadWidthM != null ? factor5RowBracket(oldRoadWidthM) : null;
  const diffM = estimateM != null && oldRoadWidthM != null ? Number((estimateM - oldRoadWidthM).toFixed(2)) : null;
  const sameBracket = pdfBracket && oldPdfBracket ? pdfBracket.score === oldPdfBracket.score : null;

  const agencyLabel = { doh: 'ทล.', drr: 'ทช.', local: 'อปท.' };
  const regWithRow = (registerRows || []).find(r => pos(r?.right_of_way_m) != null && (!r.verify_status || r.verify_status === 'verified'));
  const specWithRow = (officialSpecs || []).find(m => pos(m?.rightOfWayM) != null && (m.codeMatch === true || m.matchMethod === 'รหัสสายทางตรงและแนวซ้อนหน่วย'));
  const officialRightOfWayM = regWithRow ? pos(regWithRow.right_of_way_m) : specWithRow ? pos(specWithRow.rightOfWayM) : null;
  const officialSource = regWithRow
    ? [agencyLabel[regWithRow.provider] || regWithRow.provider, regWithRow.road_code, regWithRow.source].filter(Boolean).join(' · ')
    : specWithRow ? [specWithRow.owner, specWithRow.code].filter(Boolean).join(' ') : null;
  const officialEvidence = regWithRow ? {
    kind: 'register', provider: agencyLabel[regWithRow.provider] || regWithRow.provider,
    roadCode: regWithRow.road_code || '', segment: regWithRow.segment || '',
    sourceUrl: regWithRow.source_url || '', sourceDate: regWithRow.source_date || '',
    verification: regWithRow.verify_status || 'รอตรวจ',
    note: 'ระเบียนที่ผูกกับหน่วยนี้; ตรวจชื่อท่อนและช่วง กม. กับเอกสาร'
  } : specWithRow ? {
    kind: 'gis', provider: specWithRow.owner || '', roadCode: specWithRow.code || '',
    segment: specWithRow.segment || '', recordIds: specWithRow.recordIds || (specWithRow.id ? [specWithRow.id] : []),
    sourceUrl: specWithRow.sourceUrl || '', sourceDate: specWithRow.sourceUpdatedAt || specWithRow.sourceSurveyDate || specWithRow.version || '',
    importedAt: specWithRow.importedAt || '', insideM: specWithRow.insideM ?? null,
    rowLeft: specWithRow.rowLeft ?? null, rowRight: specWithRow.rowRight ?? null,
    note: 'รหัสสายทางตรงและแนวข้อมูลซ้อนหน่วย; ตรวจช่วง กม. ก่อนรับรอง'
  } : null;
  const officialDifferenceM = estimateM != null && officialRightOfWayM != null
    ? Number((estimateM - officialRightOfWayM).toFixed(2)) : null;
  const incompleteOfficial = (officialSpecs || []).filter(m => m.rowNote && pos(m.rightOfWayM) == null)
    .map(m => ({ roadCode: m.code || '', segment: m.segment || '', note: m.rowNote,
      sourceUrl: m.sourceUrl || '' })).slice(0, 3);

  return {
    oldRoadWidthM,
    oldRoadField,
    oldCarriagewayM,
    suggestedWholeM,
    pdfBracket,
    rawPdfBracket,
    oldPdfBracket,
    diffM,
    sameBracket,
    officialRightOfWayM,
    officialSource,
    officialEvidence,
    officialDifferenceM,
    incompleteOfficial
  };
}

export function extractOfficialRouteInfo(unitName = '') {
  const mainRoadName = String(unitName || '')
    .replace(/^(?:ST|S)\s*\d+(?:\.\d+)*[\s·:\-]+/i, '')
    .split(/\s*ช่วง(?:ที่)?\s*\d+|\s*\(จาก/u)[0]
    .trim();
  const routeMatch = mainRoadName.match(/^(?:ถนน)?(?:ทางหลวง(?:แผ่นดิน)?(?:หมายเลข)?|ทล\.?)\s*0*(\d{1,4})(?!\d)/u);
  const drrCodeMatch = mainRoadName.match(/^(?:ถนน)?(?:ทางหลวงชนบท|ทช\.?)\s*([ก-ฮ]{1,4})\.?\s*(\d{3,4})(?!\d)/u);
  return {
    mainRoadName,
    route: routeMatch?.[1] || '',
    drrCode: drrCodeMatch ? `${drrCodeMatch[1]}.${drrCodeMatch[2]}` : ''
  };
}

export function importUnits(db, data, source) {
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) || !data.features.length) {
    throw Error('ต้องเป็น GeoJSON FeatureCollection ที่มีขอบเขตอย่างน้อยหนึ่งหน่วย');
  }
  const put = db.prepare('INSERT OR IGNORE INTO units (id,code,name,geometry,source,province_code,branch_code,province_code_source,geometry_version,alignment_status,min_lng,min_lat,max_lng,max_lat) VALUES (?,?,?,?,?,?,?,?,1,\'pending\',?,?,?,?)');
  const putVer = db.prepare('INSERT OR IGNORE INTO unit_geometry_versions (unit_id,version,geometry,source,created_at) VALUES (?,1,?,?,?)');
  const putOriginal = db.prepare(`INSERT INTO source_snapshots(unit_id,geometry_version,snapshot_kind,source_title,source_url,captured_at,payload)
    VALUES(?,1,'provincial_original',?,?,?,?)`);
  const nowIso = new Date().toISOString();
  return transact(db, () => {
    let added = 0, skipped = 0;
    for (const feature of data.features) {
      const props = feature.properties || {};
      const branchCode = String(props.BRANCH_COD ?? props.BRANCH_CODE ?? props.branch_code ?? '').trim();
      const explicitProvince = String(props.CHANGWAT_C ?? props.CHANGWAT_CODE ?? props.province_code ?? '').trim();
      if (explicitProvince && /^\d{8}$/.test(branchCode) && explicitProvince !== branchCode.slice(0, 2))
        throw Error(`หน่วย ${String(feature.id ?? props.STREET_COD ?? '')} มีรหัสจังหวัด ${explicitProvince} ไม่ตรงกับสองหลักแรกของรหัสสำนักงาน ${branchCode}`);
      const provinceCode = explicitProvince
        || (/^\d{8}$/.test(branchCode) ? branchCode.slice(0, 2) : '');
      const provinceCodeSource = explicitProvince ? 'source_field' : provinceCode ? 'branch_prefix' : '';
      const code = String(props.STREET_COD ?? props.STREET_CODE ?? props.unit_code ?? '').trim();
      const name = String(props.STREET_NAM ?? props.STREET_NAME ?? props.name ?? code ?? 'ไม่ระบุชื่อ').trim();
      const id = String(feature.id ?? props.id ?? (code && props.OGR_FID != null ? code + ':' + props.OGR_FID : code));
      if (!id.trim()) throw Error('ทุกหน่วยต้องมี feature.id, properties.id หรือรหัสสายทาง');
      const normalizedGeom = feature.geometry?.type === 'GeometryCollection'
        ? { type: 'MultiPolygon', coordinates: polygons(feature.geometry) }
        : feature.geometry;
      const [south, west, north, east] = bounds(normalizedGeom);
      try {
        validatePolygonTopology(normalizedGeom);
      } catch (topoErr) {
        // Warn-only during bulk GDB/GeoJSON import so minor source GIS quirks (e.g. ซอยทาง/ลำห้วย) never block the entire province
        console.warn(`[topology-warning] หน่วย ${code || id} (${name || '-'}): ${topoErr.message}`);
      }
      const existing = db.prepare('SELECT geometry FROM units WHERE id=?').get(id);
      const geometry = JSON.stringify(normalizedGeom);
      if (existing) {
        if (existing.geometry !== geometry) throw Error(`รหัสหน่วย ${id} มีแนวเขตต่างจากที่อยู่ในฐาน ให้ใช้รหัสเวอร์ชันใหม่ก่อนนำเข้า`);
        skipped++;
      } else {
        put.run(id, code, name, geometry, source, provinceCode, branchCode, provinceCodeSource, west, south, east, north);
        putVer.run(id, geometry, source, nowIso);
        const snap = extractProvincialSnapshot(props, code, name);
        putOriginal.run(id, `นำเข้าจาก ${source}`, source, nowIso,
          snap.hasDetail
            ? JSON.stringify({ sourceCreatedAt: snap.sourceCreatedAt, sourceUpdatedAt: snap.sourceUpdatedAt, fields: snap.fields })
            : JSON.stringify({ missing: true, code, name, fields: {} }));
        added++;
      }
    }
    return { added, skipped };
  });
}

export async function importConvertedBranch(db, gpkgPath, branchCode) {
  const branch = String(branchCode || '').trim();
  if (!/^\d{8}$/.test(branch)) throw Error('รหัสสำนักงานใน GPKG ต้องมี 8 หลัก');
  createVillageTables(db);
  const existing = db.prepare('SELECT count(*) AS n FROM units WHERE branch_code=?').get(branch).n;
  if (existing || db.prepare('SELECT 1 FROM village_units WHERE branch_code=?').get(branch)) {
    return { branchCode: branch, added: 0, skipped: existing, reason: 'existing_office' };
  }
  const project = await prepareConvertedProject(gpkgPath, branch);
  return { branchCode: branch, ...transact(db, () => importConvertedProject(db, project, gpkgPath)), reason: 'imported' };
}

function prepareConvertedRoad(data, branch) {
  let filteredBlankName = 0;
  const namedFeatures = [];
  for (const feature of data.features || []) {
    const p = feature.properties || {};
    const foundBranch = String(p.BRANCH_COD ?? p.BRANCH_CODE ?? '').trim();
    if (foundBranch !== branch) throw Error(`ชั้น road มีรหัสสำนักงาน ${foundBranch || '(ว่าง)'} ไม่ตรงกับ ${branch}`);
    const streetName = String(p.STREET_NAME ?? p.STREET_NAM ?? '').trim();
    if (!streetName) {
      filteredBlankName += 1;
      continue;
    }
    namedFeatures.push(feature);
  }
  if (!namedFeatures.length) {
    throw Error(`ชั้น road ของสาขา ${branch} ไม่มีหน่วยที่มีชื่อ (STREET_NAME) ให้ใช้งาน`);
  }
  const keys = namedFeatures.map(feature => {
    const p = feature.properties || {};
    const rn = String(p.STREET_RN ?? '').trim();
    const fingerprint = createHash('sha256').update(JSON.stringify([p.STREET_CODE ?? p.STREET_COD, p.STREET_NAME ?? p.STREET_NAM, feature.geometry])).digest('hex').slice(0, 20);
    return { rn, fingerprint };
  });
  const rnCounts = new Map();
  for (const { rn } of keys) if (rn) rnCounts.set(rn, (rnCounts.get(rn) || 0) + 1);
  const ids = new Set();
  const features = namedFeatures.map((feature, index) => {
    const { rn, fingerprint } = keys[index];
    const id = `gdb:${branch}:${rn && rnCounts.get(rn) === 1 ? rn : `${rn || 'unit'}:${fingerprint}`}`;
    if (ids.has(id)) throw Error(`รหัสหน่วยซ้ำใน GPKG: ${id}`);
    ids.add(id);
    return { ...feature, id };
  });
  return { type: 'FeatureCollection', features, filteredBlankName };
}

async function prepareConvertedProject(gpkgPath, branch) {
  const road = prepareConvertedRoad(await readConvertedRoad(gpkgPath), branch);
  const villages = readConvertedVillages(gpkgPath, branch);
  return { ...splitVillageRoads(road, villages), villages };
}

function importConvertedProject(db, project, gpkgPath) {
  const { ordinary, villages, links, internalCount, boundaryCount } = project;
  if (villages.length) {
    createVillageTables(db);
    storeConvertedVillages(db, villages, links);
  }
  const result = ordinary.features.length ? importUnits(db, ordinary, gpkgPath) : { added: 0, skipped: 0 };
  return { ...result, villages: villages.length, internalRoads: internalCount, boundaryRoads: boundaryCount };
}

function ensureProjectState(db) {
  db.exec("CREATE TABLE IF NOT EXISTS project_lifecycle (id INTEGER PRIMARY KEY CHECK(id=1), keep_gpkg TEXT, cleanup_pending INTEGER NOT NULL)");
}

function replaceProjectRows(db, load, keepGpkg) {
  ensureProjectState(db);
  return transact(db, () => {
    db.exec('PRAGMA defer_foreign_keys=ON');
    for (const { name } of db.prepare(`SELECT name FROM sqlite_master
      WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name<>'project_lifecycle'`).all()) {
      db.exec(`DELETE FROM "${name.replaceAll('"', '""')}"`);
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'").get()) db.exec('DELETE FROM sqlite_sequence');
    const result = load();
    db.prepare(`INSERT INTO project_lifecycle (id, keep_gpkg, cleanup_pending) VALUES (1, ?, 1)
      ON CONFLICT(id) DO UPDATE SET keep_gpkg=excluded.keep_gpkg, cleanup_pending=1`).run(keepGpkg);
    return result;
  });
}

async function completeProjectCleanup(db, database, keepGpkg) {
  if (database === ':memory:') return [];
  const dataDir = dirname(database);
  const failedFiles = [];
  const track = async (name, operation, fallback) => {
    try { return await operation(); }
    catch (error) { failedFiles.push({ name, error: error.message }); return fallback; }
  };
  // Never delete backups that the user created manually (backup-database.mjs writes
  // data/backups by default; legacy builds used ../project-backups).
  const excluded = new Set([basename(database), basename(database) + '-wal', basename(database) + '-shm', '.keep', '.gdb-only', 'backups']);
  for (const name of await track('.', () => readdir(dataDir), [])) {
    if (excluded.has(name)) continue;
    const path = join(dataDir, name);
    if (keepGpkg && name === 'converted-gpkg') {
      for (const old of await track(name, () => readdir(path), [])) {
        if (old !== keepGpkg) await track(`${name}/${old}`, () => rm(join(path, old), { recursive: true, force: true }));
      }
    } else {
      await track(name, () => rm(path, { recursive: true, force: true }));
    }
  }
  await track('.gdb-only', () => writeFile(join(dataDir, '.gdb-only'), ''));
  if (!failedFiles.length) await track('project_lifecycle', () => db.exec('UPDATE project_lifecycle SET cleanup_pending=0 WHERE id=1'));
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM'); }
  catch (error) { console.warn('จัดการข้อมูลสำเร็จ แต่ย่อไฟล์ SQLite ไม่สำเร็จ: ' + error.message); }
  return failedFiles;
}

export async function clearProjectData(db, { database }) {
  replaceProjectRows(db, () => null, null);
  const failedFiles = await completeProjectCleanup(db, database, null);
  return { ok: !failedFiles.length, units: 0, backup: null, failedFiles };
}

export async function replaceProjectWithConvertedBranch(db, { database, gpkgPath, branchCode }) {
  const branch = String(branchCode || '').trim();
  if (!/^\d{8}$/.test(branch)) throw Error('รหัสสำนักงานใน GPKG ต้องมี 8 หลัก');
  if (database !== ':memory:' && resolve(gpkgPath) !== resolve(join(dirname(database), 'converted-gpkg', basename(gpkgPath)))) {
    throw Error('ไฟล์ GPKG ใหม่ไม่ได้อยู่ในโฟลเดอร์งานนี้');
  }
  const keepGpkg = basename(gpkgPath);
  const project = await prepareConvertedProject(gpkgPath, branch);
  const result = replaceProjectRows(db, () => importConvertedProject(db, project, gpkgPath), keepGpkg);
  const failedFiles = await completeProjectCleanup(db, database, keepGpkg);
  return { branchCode: branch, ...result, ok: !failedFiles.length, backup: null, failedFiles,
    filteredBlankName: project.ordinary.filteredBlankName || 0, reason: failedFiles.length ? 'new_project_cleanup_incomplete' : 'new_project' };
}

async function recoverConvertedBranches(db, directory) {
  const results = [];
  for (const item of await listConvertedBranches(directory)) {
    results.push(await importConvertedBranch(db, join(directory, item.fileName), item.branchCode));
  }
  return results;
}

export function readCatalogFeatures(data) {
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) || !data.features.length) {
    throw Error('ไฟล์ shp/road.geojson ต้องเป็น GeoJSON FeatureCollection');
  }
  const counts = new Map();
  for (const feature of data.features) {
    const fid = String(feature.properties?.STREET_RN ?? feature.properties?.OGR_FID ?? feature.id ?? '');
    counts.set(fid, (counts.get(fid) || 0) + 1);
  }
  return data.features.map(feature => {
    const props = feature.properties || {};
    const code = String(props.STREET_COD ?? '').trim();
    const name = String(props.STREET_NAM ?? '').trim();
    const fid = String(props.STREET_RN ?? props.OGR_FID ?? feature.id ?? '');
    const id = counts.get(fid) === 1 && fid ? fid : JSON.stringify([fid, code, name]);
    const geometry = feature.geometry?.type === 'GeometryCollection'
      ? { type: 'MultiPolygon', coordinates: feature.geometry.geometries.flatMap(polygons) }
      : feature.geometry;
    return { ...feature, id, geometry, properties: { ...props, STREET_COD: code, STREET_NAM: name } };
  });
}

function useSourceCatalog(db, features) {
  if (!db.prepare('SELECT 1 FROM units LIMIT 1').get()) {
    return importUnits(db, { type: 'FeatureCollection', features }, catalogSource);
  }
  const legacy = db.prepare('SELECT * FROM units WHERE source=? AND geometry_version=1').all(previousCatalogSource);
  if (!legacy.length) return;
  const keys = (code, name) => JSON.stringify([code.trim(), name.trim()]);
  const sourceByName = new Map();
  for (const feature of features) {
    const key = keys(feature.properties.STREET_COD, feature.properties.STREET_NAM);
    if (sourceByName.has(key)) throw Error('พบชื่อและรหัสซ้ำในไฟล์ต้นทาง กรุณาตรวจการจับคู่หน่วย');
    sourceByName.set(key, feature.geometry);
  }
  const now = new Date().toISOString();
  const insert = db.prepare('INSERT INTO unit_geometry_versions (unit_id,version,geometry,source,note,created_at) VALUES (?,?,?,?,?,?)');
    const update = db.prepare(`UPDATE units SET geometry=?,geometry_version=?,source=?,alignment_status='pending',
    alignment_reviewer='',alignment_date='',alignment_source='',alignment_note=?,min_lng=?,min_lat=?,max_lng=?,max_lat=? WHERE id=?`);
  const maxVersion = db.prepare('SELECT COALESCE(MAX(version),1)+1 AS version FROM unit_geometry_versions WHERE unit_id=?');
  transact(db, () => {
    for (const unit of legacy) {
      const geometry = sourceByName.get(keys(unit.code, unit.name));
      if (!geometry) throw Error('จับคู่ไฟล์ต้นทางไม่ได้สำหรับ ' + unit.code + ' · ' + unit.name);
      const [south, west, north, east] = bounds(geometry);
      const version = maxVersion.get(unit.id).version;
      const value = JSON.stringify(geometry);
      insert.run(unit.id, version, value, catalogSource, 'ใช้แนวจากไฟล์ต้นทางที่ผู้ใช้ระบุ', now);
      update.run(value, version, catalogSource, '', west, south, east, north, unit.id);
    }
  });
}

export function compareSourceCatalog(db, features) {
  const provinces = [...new Set(features.map(f => String(f.properties?.CHANGWAT_C || '').trim()).filter(Boolean))];
  const sql = provinces.length
    ? 'SELECT id,code,name,geometry FROM units WHERE province_code IN (' + provinces.map(() => '?').join(',') + ')'
    : 'SELECT id,code,name,geometry FROM units';
  const scoped = db.prepare(sql).all(...provinces);
  const byId = new Map(scoped.map(row => [String(row.id), row]));
  const sourceIds = new Set(features.map(f => String(f.id)));
  const missing = [];
  const shifted = [];
  for (const feature of features) {
    const id = String(feature.id);
    const stored = byId.get(id);
    if (!stored) {
      missing.push({ id, code: feature.properties?.STREET_COD || '', name: feature.properties?.STREET_NAM || '' });
      continue;
    }
    const [s, w, n, e] = bounds(feature.geometry);
    const [s2, w2, n2, e2] = bounds(JSON.parse(stored.geometry));
    const latitude = (s + n + s2 + n2) / 4;
    const centerShiftM = Math.hypot(
      ((w + e) - (w2 + e2)) / 2 * 111320 * Math.cos(latitude * Math.PI / 180),
      ((s + n) - (s2 + n2)) / 2 * 110540
    );
    if (centerShiftM > 5) shifted.push({ id, code: stored.code, name: stored.name, centerShiftM: Math.round(centerShiftM * 10) / 10 });
  }
  const extra = scoped.filter(row => !sourceIds.has(String(row.id)))
    .map(({ id, code, name }) => ({ id, code, name }));
  return { sourceCount: features.length, databaseCount: scoped.length, missing, extra, shifted,
    needsReview: Boolean(missing.length || extra.length || shifted.length) };
}

function width(value, { allowZero = false } = {}) {
  if (value == null || value === '') return null;
  if (!['string', 'number'].includes(typeof value)) throw Error('ความกว้างต้องเป็นตัวเลขเมตร');
  const meters = Number(value);
  if (!Number.isFinite(meters) || (allowZero ? meters < 0 : meters <= 0)) {
    throw Error(allowZero ? 'ความกว้างต้องเป็นจำนวนเมตรตั้งแต่ 0 ขึ้นไป' : 'ความกว้างต้องเป็นจำนวนเมตรมากกว่า 0');
  }
  return meters;
}

function normalizeAgencyRow(raw) {
  if (!raw || typeof raw !== 'object') throw Error('รูปแบบรายการทะเบียนถนนไม่ถูกต้อง');
  const pick = keys => {
    for (const k of keys) {
      if (raw[k] !== undefined && raw[k] !== null && String(raw[k]).trim() !== '') return raw[k];
      const found = Object.keys(raw).find(ak => ak.toLowerCase() === k.toLowerCase());
      if (found && raw[found] !== undefined && raw[found] !== null && String(raw[found]).trim() !== '') return raw[found];
    }
    return '';
  };
  let provider = String(pick(['provider', 'agency', 'owner', 'หน่วยงาน', 'อปท.', 'องค์กรปกครองส่วนท้องถิ่น']) || '').toLowerCase();
  if (provider === 'ทล.' || provider === 'กรมทางหลวง') provider = 'doh';
  else if (provider === 'ทช.' || provider === 'กรมทางหลวงชนบท') provider = 'drr';
  else if (/ทถ|อปท|เทศบาล|อบต|อบจ|ท้องถิ่น/.test(provider)) provider = 'local';
  if (!providers.has(provider)) {
    if (raw.ROUTE_CODE || raw.CONTROL_SE || raw.DOH_ROUTE) provider = 'doh';
    else if (raw.DRR_CODE || raw.ROAD_CODE_DRR) provider = 'drr';
    else if (raw.LOCAL_CODE || raw.MUNI_ROAD || raw['รหัสทางหลวงท้องถิ่น']) provider = 'local';
  }
  const roadCode = String(pick(['roadCode', 'road_code', 'ROUTE_CODE', 'DRR_CODE', 'LOCAL_CODE', 'STREET_COD', 'รหัสสายทาง', 'รหัสทางหลวงท้องถิ่น']) || '').trim();
  const kmStart = pick(['kmStart', 'km_start', 'KM_START', 'กม.เริ่มต้น']);
  const kmEnd = pick(['kmEnd', 'km_end', 'KM_END', 'กม.สิ้นสุด']);
  let segment = String(pick(['segment', 'SECTION_NAME', 'ROAD_NAME', 'STREET_NAM', 'STREET_NAME', 'NAME', 'ช่วงถนน', 'ชื่อสายทาง', 'ชื่อถนน']) || '').trim();
  if (!segment && (kmStart !== '' || kmEnd !== '')) {
    segment = `กม. ${kmStart || '0'} – ${kmEnd || ''}`.trim();
  }
  const surface = String(pick(['surface', 'SURFACE_TYPE', 'PAVEMENT', 'STREET_TYP', 'ชนิดผิวทาง', 'ผิวทาง', 'ชนิดผิวจราจร']) || '').trim();
  const laneWidth = width(pick(['laneWidth', 'lane_width_m', 'LANE_WIDTH', 'ผิวจราจรต่อช่อง']));
  const carriageway = width(pick(['carriageway', 'carriageway_m', 'CARRIAGEWAY_W', 'ROAD_WIDTH', 'WIDTH', 'STREET_WID', 'ความกว้างผิวจราจร', 'ผิวจราจร (ม.)', 'ผิวจราจร']));
  const shoulder = width(pick(['shoulder', 'shoulder_m', 'SHOULDER_W', 'ไหล่ทาง', 'ไหล่ทาง (ม.)']), { allowZero: true });
  const rightOfWay = width(pick(['rightOfWay', 'right_of_way_m', 'ROW_WIDTH', 'RIGHT_OF_WAY', 'ความกว้างเขตทาง', 'เขตทาง (ม.)', 'เขตทาง']));
  const source = String(pick(['source', 'SOURCE_DOC', 'DATASET', 'แหล่งอ้างอิง', 'เอกสารอ้างอิง']) || '').trim();
  const date = String(pick(['date', 'source_date', 'DATA_DATE', 'SURVEY_YEAR']) || '').trim();
  const url = String(pick(['url', 'source_url', 'URL']) || '').trim();
  const verifyStatus = String(pick(['verifyStatus', 'verify_status', 'status']) || 'verified').trim();
  return {
    provider, roadCode, segment,
    kmStart: kmStart !== '' && Number.isFinite(Number(kmStart)) ? Number(kmStart) : null,
    kmEnd: kmEnd !== '' && Number.isFinite(Number(kmEnd)) ? Number(kmEnd) : null,
    surface, laneWidth, carriageway, shoulder, rightOfWay,
    source, date, url, verifyStatus
  };
}

function registerRoad(db, unitId, rawRow) {
  const row = normalizeAgencyRow(rawRow);
  if (row.url) {
    let parsedUrl;
    try { parsedUrl = new URL(row.url); } catch { throw Error('รูปแบบลิงก์เอกสารไม่ถูกต้อง'); }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw Error('ลิงก์ต้องเป็น HTTP หรือ HTTPS');
  }
  if (!providers.has(row.provider) || !row.source || !row.segment ||
      (!row.surface && row.carriageway === null && row.rightOfWay === null && row.laneWidth === null)) {
    throw Error('ระบุหน่วยงาน ช่วงถนน แหล่งอ้างอิง และข้อมูลถนนอย่างน้อยหนึ่งช่อง');
  }
  db.prepare(`INSERT INTO road_register
    (unit_id,provider,road_code,segment,km_start,km_end,surface,lane_width_m,carriageway_m,shoulder_m,right_of_way_m,source,source_date,source_url,verify_status,recorded_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      unitId, row.provider, row.roadCode, row.segment, row.kmStart, row.kmEnd,
      row.surface, row.laneWidth, row.carriageway, row.shoulder, row.rightOfWay,
      row.source, row.date, row.url, row.verifyStatus, new Date().toISOString()
    );
}

export function parseRegisterCsv(text, fallbackSource = 'ทะเบียนถนน CSV') {
  const rows = parseCsvRows(String(text || '').replace(/^\uFEFF/, ''));
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => String(h || '').trim());
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i];
    if (!cells.some(c => String(c || '').trim())) continue;
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = String(cells[idx] ?? '').trim();
    });
    if (!obj.provider && !obj.agency && !obj.owner && !obj['หน่วยงาน'] && !obj['อปท.']) {
      obj.provider = 'local';
    }
    if (!obj.source && !obj.SOURCE_DOC && !obj.DATASET && !obj['แหล่งอ้างอิง']) {
      obj.source = fallbackSource;
    }
    out.push(obj);
  }
  return out;
}

export function extractLocalRoadRegisterFromGeojson(geojson, units = [], { fallbackSource = 'LTAX GIS / GeoJSON' } = {}) {
  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  if (!features.length || !units.length) return [];
  const normText = s => String(s || '').toLowerCase().replace(/[\s\-_.·()]+/g, '');
  const matched = [];
  const parsedUnits = units.map(u => {
    const geom = typeof u.geometry === 'string' ? JSON.parse(u.geometry) : u.geometry;
    return { ...u, parsedGeom: geom, bbox: bounds(geom), normName: normText(u.name), normCode: normText(u.code) };
  });

  for (const feature of features) {
    const geom = feature?.geometry;
    if (!geom?.coordinates) continue;
    const lines = geom.type === 'LineString' ? [geom.coordinates]
      : geom.type === 'MultiLineString' ? geom.coordinates : [];
    const isPoly = geom.type === 'Polygon' || geom.type === 'MultiPolygon';
    if (!lines.length && !isPoly) continue;
    let fBounds;
    if (isPoly) {
      fBounds = bounds(geom, 0);
    } else {
      let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
      for (const line of lines) {
        for (const [lng, lat] of line) {
          if (lng < minLng) minLng = lng; if (lat < minLat) minLat = lat;
          if (lng > maxLng) maxLng = lng; if (lat > maxLat) maxLat = lat;
        }
      }
      if (!Number.isFinite(minLng)) continue;
      fBounds = [minLat, minLng, maxLat, maxLng];
    }
    const props = feature.properties || {};
    const rawName = String(props.STREET_NAME || props.STREET_NAM || props.ROAD_NAME || props.NAME || props['ชื่อถนน'] || props['ชื่อสายทาง'] || '').trim();
    const rawCode = String(props.LOCAL_CODE || props.ROAD_CODE || props.STREET_COD || props['รหัสสายทาง'] || '').trim();

    for (const unit of parsedUnits) {
      if (fBounds[2] < unit.bbox[0] - 0.0005 || fBounds[0] > unit.bbox[2] + 0.0005 ||
          fBounds[3] < unit.bbox[1] - 0.0005 || fBounds[1] > unit.bbox[3] + 0.0005) continue;
      let hit = false;
      if (lines.length) {
        const inside = lines.reduce((sum, line) => sum + lineDistanceToUnit(line, unit.parsedGeom).insideMeters, 0);
        const minLineDist = Math.min(...lines.map(line => lineDistanceToUnit(line, unit.parsedGeom).lineDistance));
        hit = inside >= 5 || minLineDist <= 10;
      } else if (isPoly) {
        hit = polygonDistanceM(geom, unit.parsedGeom) <= 10;
      }
      if (!hit) continue;
      const candidateRow = {
        provider: 'local',
        roadCode: rawCode,
        segment: rawName || unit.name,
        source: String(props.SOURCE_DOC || props.DATASET || props['แหล่งอ้างอิง'] || fallbackSource).trim(),
        ...props
      };
      if (!candidateRow.segment) candidateRow.segment = unit.name;
      try {
        const norm = normalizeAgencyRow(candidateRow);
        if (!norm.surface && norm.carriageway === null && norm.rightOfWay === null && norm.laneWidth === null) continue;
        matched.push({ unitId: unit.id, row: candidateRow });
      } catch {
        // Skip geometry features whose non-numeric width tags cannot parse as meters.
      }
    }
  }
  return matched;
}

export function summarizeDohRoadsideSpecs(officialRoadside = [], expectedRoute = '') {
  if (!officialRoadside.length) return [];
  const bySection = new Map();
  for (const rs of officialRoadside) {
    if (rs.rowWidth == null) continue;
    if (expectedRoute && String(Number(rs.highwayCode)) !== String(Number(expectedRoute))) continue;
    const key = `${rs.highwayCode || ''}|${rs.roadCode || ''}|${rs.kmStart || ''}|${rs.kmEnd || ''}`;
    let entry = bySection.get(key);
    if (!entry) {
      entry = {
        owner: 'เขตทางริมถนน ทล.',
        code: rs.highwayCode ? `ทล.${rs.highwayCode}${rs.roadCode ? ` (${rs.roadCode})` : ''}` : 'ทล.',
        segment: [rs.roadName, (rs.kmStart || rs.kmEnd) ? `กม. ${rs.kmStart || '—'}–${rs.kmEnd || '—'}` : ''].filter(Boolean).join(' · '),
        leftWidths: [],
        rightWidths: [],
        recordIds: [],
        insideM: 0,
        sourceUrl: rs.sourceUrl || '',
        version: rs.version || '',
        importedAt: rs.importedAt || ''
      };
      bySection.set(key, entry);
    }
    if (rs.id) entry.recordIds.push(rs.id);
    entry.insideM = Math.max(entry.insideM, Number(rs.insideM) || 0);
    if (/ซ้าย/.test(rs.direction || '')) entry.leftWidths.push(rs.rowWidth);
    else if (/ขวา/.test(rs.direction || '')) entry.rightWidths.push(rs.rowWidth);
  }
  const specs = [];
  for (const entry of bySection.values()) {
    const stableWidth = list => {
      if (!list.length || Math.max(...list) - Math.min(...list) > 0.25) return null;
      return Number((list.reduce((a, b) => a + b, 0) / list.length).toFixed(2));
    };
    const leftM = stableWidth(entry.leftWidths);
    const rightM = stableWidth(entry.rightWidths);
    const totalM = leftM != null && rightM != null ? Number((leftM + rightM).toFixed(2)) : null;
    const note = totalM == null
      ? `ยังสรุปเขตทางรวมไม่ได้: ${!entry.leftWidths.length ? 'ไม่มีฝั่งซ้าย; ' : ''}${!entry.rightWidths.length ? 'ไม่มีฝั่งขวา; ' : ''}${entry.leftWidths.length && leftM == null ? 'ค่าฝั่งซ้ายต่างกัน; ' : ''}${entry.rightWidths.length && rightM == null ? 'ค่าฝั่งขวาต่างกัน; ' : ''}ตรวจระเบียนต้นทาง`
      : '';
    specs.push({
      owner: entry.owner,
      code: entry.code,
      segment: entry.segment,
      surface: '',
      lanes: null,
      carriagewayM: null,
      rightOfWayM: totalM,
      rowLeft: leftM != null ? `${leftM}` : 'ไม่ระบุ',
      rowRight: rightM != null ? `${rightM}` : 'ไม่ระบุ',
      rowNote: note,
      recordIds: [...new Set(entry.recordIds)],
      insideM: Math.round(entry.insideM),
      sourceUrl: entry.sourceUrl,
      version: entry.version,
      importedAt: entry.importedAt,
      matchMethod: 'รหัสสายทางตรงและแนวซ้อนหน่วย'
    });
  }
  return specs;
}

// Results saved by an earlier build carry the groups but not the coverage fields, so the
// overlap warning silently stayed off and factor 2 could inherit `coverageExceeds100:
// false` for a plan that really does add up past 100%.  Derive the missing fields from the
// stored groups on read; the percentages themselves are left exactly as recorded.
export function withZoningCoverage(result) {
  if (!result || result.coverageTotalPercent !== undefined) return result;
  return { ...result, ...zoningCoverageNote(result.groups || []) };
}

// A single published layer can mix several vintages (the Ubon provincial layer carries
// blank, 2562 and 2567 features), so zones from different years overlap each other and
// the percentages add up past 100.  The rules forbid hiding that by scaling the numbers
// down, so the total is reported as-is together with an explicit overlap warning that
// travels into the saved evidence and the export.
export function zoningCoverageNote(groups) {
  const total = groups.reduce((sum, item) => sum + (item.percent || 0), 0);
  const years = [...new Set(groups.flatMap(item => item.dataYears || []))].sort();
  const overlaps = total > 100.5;
  return {
    coverageTotalPercent: Number(total.toFixed(2)),
    coverageExceeds100: overlaps,
    coverageYears: years,
    coverageNote: overlaps
      ? `พื้นที่ผังเมืองรวม ${total.toFixed(1)}% เกิน 100% พบ polygon ซ้อนกัน อาจเป็นคนละปี คนละแผน หรือข้อมูลซ้ำ`
        + (years.length ? ` (ปีในชั้น GIS: ${years.join(', ')})` : '')
        + ' ต้องตรวจว่าแผนใดมีผลใช้บังคับก่อนใช้ตัวเลข ห้ามนำไปบวกกันเอง'
      : ''
  };
}
export function computeAdjacentLandUse(db, unitGeometry, datasetId) {
  const [south, west, north, east] = bounds(unitGeometry, 40);
  const candidates = db.prepare(`SELECT use_code,use_name,class_code,min_lng,min_lat,max_lng,max_lat,geometry
    FROM land_use_features WHERE dataset_id=? AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=?`)
    .all(datasetId, west, east, south, north)
    .map(row => ({ ...row, geometry: JSON.parse(row.geometry) }));
  const grouped = new Map();
  let total = 0, matched = 0;
  const cos = Math.cos(((south + north) / 2) * Math.PI / 180);
  // A single LDD parcel can carry a quarter of a million vertices, so a plain
  // point-in-polygon scan costs about 5 ms per sample and this loop needed nine seconds.
  // The indexed tester gives the same answer for a fraction of the cost.
  const testers = new Map();
  const testerFor = row => {
    let tester = testers.get(row);
    if (!tester) { tester = createPointInUnitTester(row.geometry); testers.set(row, tester); }
    return tester;
  };
  const inUnit = createPointInUnitTester(unitGeometry);
  for (const polygon of polygons(unitGeometry)) {
    const ring = polygon[0] || [];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      const dx = (b[0] - a[0]) * 111320 * cos, dy = (b[1] - a[1]) * 110574;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const count = Math.min(150, Math.max(1, Math.ceil(length / 40)));
      for (let k = 0; k < count; k++) {
        const t = (k + 0.5) / count;
        const lng = a[0] + (b[0] - a[0]) * t, lat = a[1] + (b[1] - a[1]) * t;
        for (const sign of [-1, 1]) {
          const sampleLng = lng + sign * (-dy / length) * 30 / (111320 * cos);
          const sampleLat = lat + sign * (dx / length) * 30 / 110574;
          if (inUnit(sampleLng, sampleLat)) continue;
          total++;
          const found = candidates.find(row => sampleLng >= row.min_lng && sampleLng <= row.max_lng
            && sampleLat >= row.min_lat && sampleLat <= row.max_lat && testerFor(row)(sampleLng, sampleLat));
          if (!found) continue;
          matched++;
          const key = `${found.use_code}|${found.use_name}`;
          const item = grouped.get(key) || { code: found.use_code, name: found.use_name, classCode: found.class_code, samples: 0 };
          item.samples++; grouped.set(key, item);
        }
      }
    }
  }
  return { distanceM: 30, spacingM: 40, totalSamples: total, matchedSamples: matched,
    method: 'จุดตัวอย่างนอกขอบ polygon ระยะ 30 ม. สองข้าง ทุกประมาณ 40 ม.; เป็นบริบทระบบ ไม่ใช่ระยะที่คู่มือกำหนด',
    groups: [...grouped.values()].map(item => ({ ...item, percent: matched ? item.samples * 100 / matched : 0 }))
      .sort((a, b) => b.samples - a.samples) };
}

export async function createWorkbench({ database = ':memory:', initialCatalog = catalog, lookup = fetchOsm,
  gpkgDirectory = database === ':memory:' ? convertedGpkgDir : join(dirname(database), 'converted-gpkg'),
  recoverGpkg = true, archiveDirectory = '', salesDirectory = fileURLToPath(new URL('sell/', import.meta.url)) } = {}) {
  async function resolveParcelSource(value) {
    const branch = String(value ?? '').trim();
    if (branch) return { branch, path: await latestBranchGpkg(gpkgDirectory, branch) };
    const available = await listConvertedBranches(gpkgDirectory);
    if (available.length > 1) throw Error('พบ GPKG หลายสาขา กรุณาเลือกสำนักงานที่ดินก่อนนำเข้า');
    const [only] = available;
    return only ? { branch: only.branchCode, path: join(gpkgDirectory, only.fileName) } : null;
  }

  // A copied provincial project starts empty even when a legacy road.geojson happens
  // to exist next to the project folder on the same computer.
  let gdbOnlyProject = database !== ':memory:' && await stat(join(dirname(database), '.gdb-only'))
    .then(() => true, error => { if (error?.code === 'ENOENT') return false; throw error; });
  const db = new DatabaseSync(database);
  createVillageTables(db);
  function parcelFileRevision(path) {
    const file = statSync(path, { bigint: true });
    return { key: [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':'), modifiedAt: Number(file.mtimeNs / 1000000n) };
  }
  function currentParcelWidth(unit, path) {
    if (!path) return null;
    const row = db.prepare(`SELECT result,gpkg_path,computed_at FROM parcel_width_results
      WHERE unit_id=? AND geometry_version=? AND gpkg_path=? ORDER BY computed_at DESC LIMIT 1`).get(unit.id, unit.geometry_version || 1, path);
    if (!row) return null;
    let revision;
    try { revision = parcelFileRevision(path); } catch { return null; }
    const recorded = JSON.parse(row.result).gpkgRevision;
    return (recorded ? recorded === revision.key : revision.modifiedAt <= Date.parse(row.computed_at)) ? row : null;
  }
  function surveyGrid(south, west, north, east) {
    if (![south, west, north, east].every(Number.isFinite)) return [];
    return db.prepare(`SELECT utmmap3, utmmap1, utmmap2, min_lat, min_lng, max_lat, max_lng, center_lat, center_lng, geometry
      FROM utm_grid_4000 WHERE max_lat>=? AND max_lng>=? AND min_lat<=? AND min_lng<=?
      ORDER BY utmmap1, utmmap2, utmmap3, min_lat, min_lng LIMIT 3000`).all(south, west, north, east);
  }
  if (database !== ':memory:') {
    ensureProjectState(db);
  const projectState = db.prepare('SELECT keep_gpkg, cleanup_pending FROM project_lifecycle WHERE id=1').get();
  if (projectState) gdbOnlyProject = true;
  if (database !== ':memory:' && projectState?.cleanup_pending) {
    const pendingFiles = await completeProjectCleanup(db, database, projectState.keep_gpkg);
    if (pendingFiles.length) {
      db.close();
      throw Error('ลบไฟล์เดิมยังไม่ครบ กรุณาปิดโปรแกรมที่เปิดไฟล์เหล่านี้แล้วเริ่มระบบใหม่: ' + pendingFiles.map(file => file.name).join(', '));
    }
  }
  db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 15000;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -65536;
    `);
  }
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS units(id TEXT PRIMARY KEY, code TEXT, name TEXT, geometry TEXT NOT NULL, source TEXT NOT NULL,
      province_code TEXT DEFAULT '', branch_code TEXT DEFAULT '', province_code_source TEXT DEFAULT '',
      geometry_version INTEGER DEFAULT 1, alignment_status TEXT DEFAULT 'pending', alignment_reviewer TEXT DEFAULT '',
      alignment_date TEXT DEFAULT '', alignment_source TEXT DEFAULT '', alignment_note TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS unit_geometry_versions(id INTEGER PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id),
      version INTEGER NOT NULL, geometry TEXT NOT NULL, source TEXT NOT NULL, reviewer TEXT DEFAULT '', note TEXT DEFAULT '',
      created_at TEXT NOT NULL, UNIQUE(unit_id, version));
    CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id),
      fetched_at TEXT NOT NULL, source TEXT NOT NULL, source_url TEXT NOT NULL, osm_as_of TEXT,
      geometry_version INTEGER DEFAULT 1, run_kind TEXT DEFAULT 'osm_candidates', dataset_version TEXT DEFAULT '', coverage_note TEXT DEFAULT '');
    CREATE INDEX IF NOT EXISTS runs_by_unit ON runs(unit_id,id);
    CREATE TABLE IF NOT EXISTS poi_points(run_id INTEGER REFERENCES runs(id), osm_id TEXT, name TEXT, poi_code TEXT,
      osm_tag TEXT, lng REAL, lat REAL, distance_m REAL, ring INTEGER, coordinate_method TEXT, osm_updated_at TEXT DEFAULT '', PRIMARY KEY(run_id,osm_id));
    CREATE TABLE IF NOT EXISTS poi_field_corrections(osm_id TEXT PRIMARY KEY, corrected_name TEXT NOT NULL,
      factor2_key TEXT NOT NULL, source TEXT NOT NULL, reviewer TEXT NOT NULL, note TEXT DEFAULT '',
      lng REAL, lat REAL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS osm_roads(run_id INTEGER REFERENCES runs(id), osm_id TEXT, name TEXT, road_ref TEXT, surface TEXT,
      carriageway_tag TEXT, width_tag TEXT, highway_tag TEXT DEFAULT '', nearest_vertex_m REAL, line_distance_m REAL, intersects INTEGER DEFAULT 0,
      inside_m REAL DEFAULT 0, total_m REAL DEFAULT 0, name_matched INTEGER DEFAULT 0, geometry TEXT, PRIMARY KEY(run_id,osm_id));
    CREATE TABLE IF NOT EXISTS road_register(id INTEGER PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id), provider TEXT,
      road_code TEXT, segment TEXT, km_start REAL, km_end REAL, surface TEXT, lane_width_m REAL, carriageway_m REAL,
      shoulder_m REAL, right_of_way_m REAL, source TEXT, source_date TEXT, source_url TEXT, verify_status TEXT DEFAULT 'verified',
      recorded_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS road_register_by_unit ON road_register(unit_id,id);
    CREATE TABLE IF NOT EXISTS zoning_results(unit_id TEXT NOT NULL REFERENCES units(id), geometry_version INTEGER NOT NULL,
      result TEXT NOT NULL, PRIMARY KEY(unit_id, geometry_version));
    CREATE TABLE IF NOT EXISTS source_snapshots(id INTEGER PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id),
      geometry_version INTEGER NOT NULL, snapshot_kind TEXT NOT NULL, source_title TEXT NOT NULL, source_url TEXT NOT NULL,
      captured_at TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS source_snapshots_by_unit ON source_snapshots(unit_id, geometry_version, snapshot_kind, id DESC);
    CREATE TABLE IF NOT EXISTS reference_datasets(id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL,
      provider TEXT NOT NULL, province_code TEXT DEFAULT '', version_label TEXT DEFAULT '', published_date TEXT DEFAULT '', source_url TEXT DEFAULT '',
      imported_at TEXT NOT NULL, geojson TEXT NOT NULL, feature_count INTEGER NOT NULL, note TEXT DEFAULT '', content_hash TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS traffic_datasets(id INTEGER PRIMARY KEY, provider TEXT NOT NULL, data_year TEXT NOT NULL,
      source_url TEXT NOT NULL, downloaded_at TEXT NOT NULL, content_hash TEXT NOT NULL UNIQUE, raw_csv TEXT NOT NULL, record_count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS traffic_records(dataset_id INTEGER NOT NULL REFERENCES traffic_datasets(id), row_index INTEGER NOT NULL,
      road_code TEXT NOT NULL, road_name TEXT NOT NULL, aadt REAL NOT NULL, raw_json TEXT NOT NULL,
      PRIMARY KEY(dataset_id,row_index));
    CREATE INDEX IF NOT EXISTS traffic_records_road ON traffic_records(dataset_id,road_code);
    CREATE TABLE IF NOT EXISTS drr_surface_datasets(id INTEGER PRIMARY KEY, provider TEXT NOT NULL, data_year TEXT NOT NULL,
      source_url TEXT NOT NULL, downloaded_at TEXT NOT NULL, content_hash TEXT NOT NULL UNIQUE, record_count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS drr_surface_records(dataset_id INTEGER NOT NULL REFERENCES drr_surface_datasets(id), row_index INTEGER NOT NULL,
      budget_year TEXT NOT NULL, road_code TEXT NOT NULL, road_name TEXT NOT NULL, km_start REAL, km_end REAL,
      surface_name_en TEXT NOT NULL, surface_th TEXT NOT NULL, lane_name TEXT DEFAULT '', lane_no TEXT DEFAULT '',
      surveyed_date TEXT DEFAULT '', updated_date TEXT DEFAULT '', PRIMARY KEY(dataset_id,row_index));
    CREATE INDEX IF NOT EXISTS drr_surface_records_road ON drr_surface_records(dataset_id,road_code);
    CREATE TABLE IF NOT EXISTS land_use_features(dataset_id INTEGER NOT NULL REFERENCES reference_datasets(id), source_id TEXT NOT NULL,
      use_code TEXT, use_name TEXT, class_code TEXT, min_lng REAL NOT NULL, min_lat REAL NOT NULL, max_lng REAL NOT NULL, max_lat REAL NOT NULL,
      geometry TEXT NOT NULL, PRIMARY KEY(dataset_id, source_id));
    CREATE INDEX IF NOT EXISTS land_use_features_bbox ON land_use_features(dataset_id,min_lng,max_lng,min_lat,max_lat);
    CREATE TABLE IF NOT EXISTS unit_landuse_assessments(unit_id TEXT NOT NULL REFERENCES units(id), assessment_year TEXT NOT NULL,
      geometry_version INTEGER NOT NULL, previous_use TEXT DEFAULT '', suggested_use TEXT DEFAULT '', selected_use TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending_evidence', evidence TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL,
      PRIMARY KEY(unit_id,assessment_year));
    CREATE TABLE IF NOT EXISTS unit_access_assessments(unit_id TEXT NOT NULL REFERENCES units(id), assessment_year TEXT NOT NULL,
      geometry_version INTEGER NOT NULL, previous_type TEXT DEFAULT '', suggested_type TEXT DEFAULT '', selected_type TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'suggested', evidence TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL,
      PRIMARY KEY(unit_id,assessment_year));
    CREATE TABLE IF NOT EXISTS assessment_revisions(id INTEGER PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id),
      factor INTEGER NOT NULL, assessment_year TEXT NOT NULL, geometry_version INTEGER NOT NULL,
      archived_at TEXT NOT NULL, assessment_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS assessment_revisions_by_unit ON assessment_revisions(unit_id,factor,assessment_year,id DESC);
    CREATE TABLE IF NOT EXISTS zoning_features(dataset_id INTEGER NOT NULL REFERENCES reference_datasets(id),
      feature_id TEXT NOT NULL, min_lng REAL NOT NULL, min_lat REAL NOT NULL, max_lng REAL NOT NULL, max_lat REAL NOT NULL,
      geometry TEXT NOT NULL, properties TEXT NOT NULL, PRIMARY KEY(dataset_id, feature_id));
    CREATE INDEX IF NOT EXISTS zoning_features_bbox ON zoning_features(dataset_id,min_lng,max_lng,min_lat,max_lat);
    CREATE TABLE IF NOT EXISTS parcel_width_results(unit_id TEXT NOT NULL REFERENCES units(id),
      geometry_version INTEGER NOT NULL, gpkg_path TEXT NOT NULL, computed_at TEXT NOT NULL,
      result TEXT NOT NULL, PRIMARY KEY(unit_id,geometry_version,gpkg_path));
    CREATE TABLE IF NOT EXISTS unit_factor_confirmations(unit_id TEXT NOT NULL REFERENCES units(id),
      assessment_year TEXT NOT NULL, geometry_version INTEGER DEFAULT 1,
      f3_surface TEXT DEFAULT '', f3_source TEXT DEFAULT '',
      f4_width_m REAL, f4_source TEXT DEFAULT '',
      f5_row_m REAL, f5_source TEXT DEFAULT '',
      f6_group TEXT DEFAULT '', f6_note TEXT DEFAULT '',
      f7_status TEXT DEFAULT '', f7_note TEXT DEFAULT '',
      reviewer TEXT DEFAULT '', reason TEXT DEFAULT '', confirmed_at TEXT NOT NULL,
      PRIMARY KEY(unit_id,assessment_year));
    CREATE TABLE IF NOT EXISTS unit_field_photos(id INTEGER PRIMARY KEY,
      unit_id TEXT NOT NULL REFERENCES units(id),
      branch_code TEXT DEFAULT '',
      filename TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      taken_at TEXT DEFAULT '',
      gps_lat REAL, gps_lng REAL, gps_accuracy_m REAL,
      location_source TEXT DEFAULT 'none', pin_lat REAL, pin_lng REAL,
      reviewer TEXT DEFAULT '',
      sha256 TEXT DEFAULT '', bytes INTEGER,
      imported_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_unit_field_photos_unit ON unit_field_photos(unit_id);
    CREATE TABLE IF NOT EXISTS unit_field_surveys(id INTEGER PRIMARY KEY,
      unit_id TEXT NOT NULL REFERENCES units(id),
      geometry_version INTEGER NOT NULL,
      round_no INTEGER NOT NULL,
      surveyed_at TEXT DEFAULT '',
      reviewer TEXT DEFAULT '',
      f1 TEXT DEFAULT '', f2 TEXT DEFAULT '', f3 TEXT DEFAULT '',
      f4 REAL, f5 REAL, f6 TEXT DEFAULT '', f7 TEXT DEFAULT '',
      f6_evidence TEXT DEFAULT '', f7_evidence TEXT DEFAULT '',
      note TEXT DEFAULT '',
      gps_lat REAL, gps_lng REAL,
      photo_count INTEGER DEFAULT 0,
      new_photo_count INTEGER DEFAULT 0,
      payload_hash TEXT DEFAULT '',
      imported_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_unit_field_surveys_unit
      ON unit_field_surveys(unit_id, geometry_version, round_no);
    CREATE TABLE IF NOT EXISTS unit_factor_confirmation_revisions(id INTEGER PRIMARY KEY,
      unit_id TEXT NOT NULL REFERENCES units(id), assessment_year TEXT NOT NULL,
      geometry_version INTEGER NOT NULL, event_kind TEXT NOT NULL, payload TEXT NOT NULL,
      recorded_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS unit_factor_confirmation_revisions_by_unit
      ON unit_factor_confirmation_revisions(unit_id, assessment_year, id);
    CREATE TABLE IF NOT EXISTS bulk_factor_reviews(id INTEGER PRIMARY KEY, factor INTEGER NOT NULL,
      value TEXT NOT NULL, source TEXT NOT NULL, reviewer TEXT NOT NULL, reason TEXT NOT NULL,
      unit_ids TEXT NOT NULL, before_json TEXT NOT NULL, reviewed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sales_parcels(
      id TEXT PRIMARY KEY,
      branch_code TEXT DEFAULT '',
      province_code TEXT DEFAULT '',
      utmmap1 TEXT NOT NULL, utmmap2 TEXT NOT NULL, utmmap3 TEXT NOT NULL,
      utmmap4 TEXT NOT NULL, utmscale TEXT NOT NULL, land_no TEXT NOT NULL,
      amphur_name TEXT DEFAULT '', tumbon_name TEXT DEFAULT '',
      chanod_no TEXT DEFAULT '', survey_no TEXT DEFAULT '',
      nrai REAL DEFAULT 0, nnhan REAL DEFAULT 0, nwah REAL DEFAULT 0,
      reg_date TEXT DEFAULT '', reg_date_iso TEXT DEFAULT '', reg_year_be TEXT DEFAULT '',
      constr_code TEXT DEFAULT '', constr_code_trd TEXT DEFAULT '', constr_year TEXT DEFAULT '',
      area_constr REAL, reg_amt REAL, reg_amt_p_wah REAL, constr_amt REAL,
      geometry TEXT NOT NULL,
      min_lat REAL, min_lng REAL, max_lat REAL, max_lng REAL,
      source_file TEXT DEFAULT '', imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sales_parcels_branch ON sales_parcels(branch_code, amphur_name, tumbon_name);
    CREATE TABLE IF NOT EXISTS sales_field_surveys(
      id INTEGER PRIMARY KEY,
      parcel_id TEXT NOT NULL REFERENCES sales_parcels(id),
      round_no INTEGER NOT NULL,
      surveyed_at TEXT DEFAULT '',
      reviewer TEXT DEFAULT '',
      survey_status TEXT DEFAULT 'ready',
      land_condition TEXT DEFAULT '',
      constr_status TEXT DEFAULT '',
      market_price_p_wah REAL,
      note TEXT DEFAULT '',
      gps_lat REAL, gps_lng REAL, pin_lat REAL, pin_lng REAL,
      photo_count INTEGER DEFAULT 0,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sales_field_surveys_parcel ON sales_field_surveys(parcel_id, round_no);
    CREATE TABLE IF NOT EXISTS sales_field_photos(
      id INTEGER PRIMARY KEY,
      parcel_id TEXT NOT NULL REFERENCES sales_parcels(id),
      branch_code TEXT DEFAULT '',
      filename TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      taken_at TEXT DEFAULT '',
      gps_lat REAL, gps_lng REAL, gps_accuracy_m REAL,
      location_source TEXT DEFAULT 'none', pin_lat REAL, pin_lng REAL,
      reviewer TEXT DEFAULT '',
      sha256 TEXT DEFAULT '', bytes INTEGER,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sales_field_photos_parcel ON sales_field_photos(parcel_id);
    CREATE TABLE IF NOT EXISTS utm_grid_4000(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      utmmap3 TEXT DEFAULT '', utmmap1 TEXT DEFAULT '', utmmap2 TEXT DEFAULT '',
      utmmap TEXT DEFAULT '', utmscale TEXT DEFAULT '4000',
      min_lat REAL NOT NULL, min_lng REAL NOT NULL, max_lat REAL NOT NULL, max_lng REAL NOT NULL,
      center_lat REAL NOT NULL, center_lng REAL NOT NULL,
      geometry TEXT NOT NULL,
      source_file TEXT DEFAULT '', source_layer TEXT DEFAULT '', src_crs TEXT DEFAULT '', imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_utm_grid_4000_bbox ON utm_grid_4000(min_lat, max_lat, min_lng, max_lng);
  `);

  // Safe migrations for existing SQLite databases
  ensureColumn(db, 'units', 'geometry_version', 'INTEGER DEFAULT 1');
  ensureColumn(db, 'units', 'province_code', "TEXT DEFAULT ''");
  ensureColumn(db, 'units', 'branch_code', "TEXT DEFAULT ''");
  ensureColumn(db, 'units', 'province_code_source', "TEXT DEFAULT ''");
  ensureColumn(db, 'units', 'excluded_from_auto', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'units', 'alignment_status', "TEXT DEFAULT 'pending'");
  ensureColumn(db, 'units', 'alignment_reviewer', "TEXT DEFAULT ''");
  ensureColumn(db, 'units', 'alignment_date', "TEXT DEFAULT ''");
  ensureColumn(db, 'units', 'alignment_source', "TEXT DEFAULT ''");
  ensureColumn(db, 'units', 'alignment_note', "TEXT DEFAULT ''");
  ensureColumn(db, 'units', 'min_lng', 'REAL');
  ensureColumn(db, 'units', 'min_lat', 'REAL');
  ensureColumn(db, 'units', 'max_lng', 'REAL');
  ensureColumn(db, 'units', 'max_lat', 'REAL');
  ensureColumn(db, 'unit_field_photos', 'gps_accuracy_m', 'REAL');
  ensureColumn(db, 'unit_field_photos', 'location_source', "TEXT DEFAULT 'none'");
  ensureColumn(db, 'unit_field_photos', 'pin_lat', 'REAL');
  ensureColumn(db, 'unit_field_photos', 'pin_lng', 'REAL');
  ensureColumn(db, 'unit_field_photos', 'device_id', "TEXT DEFAULT ''");
  ensureColumn(db, 'unit_field_surveys', 'device_id', "TEXT DEFAULT ''");
  ensureColumn(db, 'unit_field_surveys', 'edited_fields_json', "TEXT DEFAULT ''");
  ensureColumn(db, 'sales_field_photos', 'device_id', "TEXT DEFAULT ''");
  ensureColumn(db, 'unit_field_photos', 'sha256', "TEXT DEFAULT ''");
  ensureColumn(db, 'unit_field_photos', 'bytes', 'INTEGER');
  ensureColumn(db, 'sales_field_photos', 'sha256', "TEXT DEFAULT ''");
  ensureColumn(db, 'sales_field_photos', 'bytes', 'INTEGER');
  ensureColumn(db, 'sales_field_surveys', 'device_id', "TEXT DEFAULT ''");
  ensureColumn(db, 'sales_field_surveys', 'edited_fields_json', "TEXT DEFAULT ''");
  db.exec(`
    CREATE TABLE IF NOT EXISTS field_discoveries(
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      branch_code TEXT DEFAULT '',
      province_code TEXT DEFAULT '',
      device_id TEXT DEFAULT '',
      reviewer TEXT DEFAULT '',
      status TEXT DEFAULT 'draft',
      pc_status TEXT DEFAULT 'received',
      pc_note TEXT DEFAULT '',
      title TEXT DEFAULT '',
      note TEXT DEFAULT '',
      location_origin TEXT DEFAULT 'aerial_pin',
      geometry_type TEXT DEFAULT 'None',
      geometry_json TEXT DEFAULT '',
      length_m REAL,
      passby_lat REAL, passby_lng REAL, passby_accuracy_m REAL, passby_at TEXT DEFAULT '',
      adjust_distance_m REAL,
      gps_lat REAL, gps_lng REAL, gps_accuracy_m REAL,
      asking_price REAL, price_unit TEXT DEFAULT 'total', area_text TEXT DEFAULT '',
      seller_phone TEXT DEFAULT '', land_condition TEXT DEFAULT '', constr_status TEXT DEFAULT '',
      road_surface TEXT DEFAULT '', est_carriageway_m REAL, est_row_m REAL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_field_discoveries_branch ON field_discoveries(branch_code, kind, pc_status);
    CREATE TABLE IF NOT EXISTS field_discovery_photos(
      id INTEGER PRIMARY KEY,
      discovery_id TEXT NOT NULL REFERENCES field_discoveries(id),
      branch_code TEXT DEFAULT '',
      device_id TEXT DEFAULT '',
      filename TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      capture_kind TEXT DEFAULT 'field',
      taken_at TEXT DEFAULT '',
      gps_lat REAL, gps_lng REAL, gps_accuracy_m REAL,
      location_source TEXT DEFAULT 'none',
      reviewer TEXT DEFAULT '',
      sha256 TEXT DEFAULT '', bytes INTEGER,
      imported_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_field_discovery_photos_disc ON field_discovery_photos(discovery_id);
    CREATE INDEX IF NOT EXISTS idx_unit_field_photos_dev ON unit_field_photos(unit_id, device_id);
    CREATE INDEX IF NOT EXISTS idx_unit_field_surveys_dev ON unit_field_surveys(unit_id, device_id);
    CREATE INDEX IF NOT EXISTS idx_sales_field_photos_dev ON sales_field_photos(parcel_id, device_id);
    CREATE INDEX IF NOT EXISTS idx_sales_field_surveys_dev ON sales_field_surveys(parcel_id, device_id);
  `);
  ensureColumn(db, 'field_discovery_photos', 'sha256', "TEXT DEFAULT ''");
  ensureColumn(db, 'field_discovery_photos', 'bytes', 'INTEGER');
  db.exec('CREATE TABLE IF NOT EXISTS field_bundle_receipts(bundle_id TEXT, part INTEGER, total INTEGER, manifest_hash TEXT, imported_at TEXT, PRIMARY KEY(bundle_id,part))');
  db.exec('CREATE TABLE IF NOT EXISTS json_import_sessions(kind TEXT, record_id TEXT, session_key TEXT, imported_at TEXT, PRIMARY KEY(kind,record_id))');
  ensureColumn(db, 'json_import_sessions', 'source_exported_at', "TEXT DEFAULT ''");
  ensureColumn(db, 'json_import_sessions', 'source_export_id', "TEXT DEFAULT ''");
  ensureColumn(db, 'json_import_sessions', 'source_revision', 'INTEGER DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS field_import_decisions(
    id INTEGER PRIMARY KEY,
    stage_id TEXT NOT NULL,
    unit_id TEXT NOT NULL,
    factor INTEGER NOT NULL,
    incoming TEXT DEFAULT '',
    current_value TEXT DEFAULT '',
    decision TEXT NOT NULL,
    pc_reviewer TEXT DEFAULT '',
    field_reviewer TEXT DEFAULT '',
    device_id TEXT DEFAULT '',
    decided_at TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_import_decisions_stage ON field_import_decisions(stage_id,unit_id)');
  db.exec(`CREATE TABLE IF NOT EXISTS json_import_history(kind TEXT, record_id TEXT, session_key TEXT, PRIMARY KEY(kind,record_id,session_key));
    INSERT OR IGNORE INTO json_import_history SELECT kind,record_id,session_key FROM json_import_sessions;`);
  db.exec('CREATE TABLE IF NOT EXISTS runtime_sequences(name TEXT PRIMARY KEY,value INTEGER NOT NULL)');
  ensureColumn(db,'field_bundle_receipts','expected_photos','INTEGER DEFAULT 0');
  ensureColumn(db,'field_bundle_receipts','accepted_photos','INTEGER DEFAULT 0');
  ensureColumn(db,'field_bundle_receipts','status',"TEXT DEFAULT 'unverified'");
  db.exec('CREATE INDEX IF NOT EXISTS units_bbox ON units(min_lng,max_lng,min_lat,max_lat)');
  const unboxedUnits = db.prepare('SELECT id, geometry FROM units WHERE min_lng IS NULL OR max_lng IS NULL').all();
  if (unboxedUnits.length) {
    const setBox = db.prepare('UPDATE units SET min_lng=?,min_lat=?,max_lng=?,max_lat=? WHERE id=?');
    transact(db, () => {
      for (const row of unboxedUnits) {
        try {
          const [south, west, north, east] = bounds(JSON.parse(row.geometry));
          setBox.run(west, south, east, north, row.id);
        } catch { /* ignore invalid legacy geometry */ }
      }
    });
  }
  ensureColumn(db, 'runs', 'geometry_version', 'INTEGER DEFAULT 1');
  ensureColumn(db, 'runs', 'run_kind', "TEXT DEFAULT 'osm_candidates'");
  // Older offline road-only batches were stored as POI runs. Keep their road evidence,
  // but stop an empty road-only run from replacing a previous factor-7 POI result.
  db.prepare(`UPDATE runs SET run_kind='osm_roads_only'
    WHERE run_kind='osm_candidates' AND coverage_note LIKE 'แคช OSM ออฟไลน์ครอบคลุมเฉพาะถนน%'`).run();
  ensureColumn(db, 'runs', 'dataset_version', "TEXT DEFAULT ''");
  ensureColumn(db, 'runs', 'coverage_note', "TEXT DEFAULT ''");
  ensureColumn(db, 'poi_points', 'osm_updated_at', "TEXT DEFAULT ''");
  ensureColumn(db, 'osm_roads', 'line_distance_m', 'REAL');
  ensureColumn(db, 'osm_roads', 'intersects', 'INTEGER DEFAULT 0');
  ensureColumn(db, 'osm_roads', 'inside_m', 'REAL DEFAULT 0');
  ensureColumn(db, 'osm_roads', 'total_m', 'REAL DEFAULT 0');
  ensureColumn(db, 'osm_roads', 'name_matched', 'INTEGER DEFAULT 0');
  ensureColumn(db, 'osm_roads', 'highway_tag', "TEXT DEFAULT ''");
  ensureColumn(db, 'osm_roads', 'lanes', "TEXT DEFAULT ''");
  ensureColumn(db, 'osm_roads', 'oneway', "TEXT DEFAULT ''");
  ensureColumn(db, 'osm_roads', 'maxspeed', "TEXT DEFAULT ''");
  ensureColumn(db, 'osm_roads', 'bus_routes', "TEXT DEFAULT ''");
  ensureColumn(db, 'road_register', 'km_start', 'REAL');
  ensureColumn(db, 'road_register', 'km_end', 'REAL');
  ensureColumn(db, 'road_register', 'lane_width_m', 'REAL');
  ensureColumn(db, 'road_register', 'shoulder_m', 'REAL');
  ensureColumn(db, 'road_register', 'verify_status', "TEXT DEFAULT 'verified'");
  ensureColumn(db, 'reference_datasets', 'content_hash', "TEXT DEFAULT ''");
  ensureColumn(db, 'reference_datasets', 'province_code', "TEXT DEFAULT ''");
  db.exec(`UPDATE reference_datasets SET province_code='34' WHERE category='land_use' AND source_url='${lddSource}' AND (province_code IS NULL OR province_code='')`);
  ensureColumn(db, 'unit_geometry_versions', 'review_status', "TEXT DEFAULT ''");
  ensureColumn(db, 'unit_geometry_versions', 'reviewed_at', "TEXT DEFAULT ''");

  // Ensure every existing unit has its initial v1 geometry recorded
  db.exec(`INSERT OR IGNORE INTO unit_geometry_versions (unit_id, version, geometry, source, created_at)
    SELECT id, COALESCE(geometry_version, 1), geometry, source, datetime('now') FROM units`);
  backfillZoningIndex();
  backfillReferenceVersions();
  const roadAttributes = new Map();
  let sourceCatalogFeatures = null;
  if (initialCatalog === catalog && !gdbOnlyProject) {
    let rawCatalogText = null;
    try {
      rawCatalogText = await readFile(catalog, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (rawCatalogText !== null) {
    const features = readCatalogFeatures(JSON.parse(rawCatalogText));
    useSourceCatalog(db, features);
    sourceCatalogFeatures = features;
    for (const { properties: p } of features) {
      const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
      roadAttributes.set(JSON.stringify([p.STREET_COD, p.STREET_NAM]), {
        carriageway: positive(p.STREET_WID),
        rightOfWay: positive(p.right_of_way_width),
        streetAre: positive(p.STREET_ARE),
        landUse: String(p.LAND_USE || '').trim() || null,
        surface: String(p.STREET_TYP || '').trim() || null,
        streetType: String(p.STREET_DEP || '').trim() || null,
        streetNo: p.STREET_NO == null ? null : String(p.STREET_NO).trim(),
        provinceCode: String(p.CHANGWAT_C || '').trim() || null,
        branchCode: String(p.BRANCH_COD ?? p.BRANCH_CODE ?? '').trim() || null,
        sourceCreatedAt: String(p.DATE_CREAT || '').trim() || null,
        sourceUpdatedAt: String(p.DATE_UPDAT || '').trim() || null,
        sourceFields: {
          STREET_RN: p.STREET_RN, STREET_COD: p.STREET_CODE ?? p.STREET_COD, STREET_NAM: p.STREET_NAME ?? p.STREET_NAM, STREET_NO: p.STREET_NO, STREET_DEP: p.STREET_DEPTH ?? p.STREET_DEP,
          LAND_USE: p.LAND_USE, STREET_TYP: p.STREET_TYPE ?? p.STREET_TYP, STREET_WID: p.STREET_WIDTH ?? p.STREET_WID,
          STREET_ARE: p.STREET_AREA ?? p.STREET_ARE, STREET_VAL: p.STREET_VALUE ?? p.STREET_VAL, CHANGWAT_C: p.CHANGWAT_C, BRANCH_COD: p.BRANCH_COD ?? p.BRANCH_CODE,
          DATE_CREAT: p.DATE_CREAT, DATE_UPDAT: p.DATE_UPDAT
        }
      });
    }
    // เก็บสำเนาค่าที่มากับชั้นจังหวัดครั้งแรกเท่านั้น ไม่เขียนและไม่แก้ road.geojson ต้นฉบับ
    const hasOriginal = db.prepare(`SELECT 1 FROM source_snapshots WHERE unit_id=?
      AND snapshot_kind='provincial_original' LIMIT 1`);
    const addOriginal = db.prepare(`INSERT INTO source_snapshots(unit_id,geometry_version,snapshot_kind,source_title,source_url,captured_at,payload)
      VALUES(?,?,?,?,?,?,?)`);
    const backfillProvince = db.prepare(`UPDATE units SET province_code=?, province_code_source='source_field' WHERE id=?
      AND (province_code IS NULL OR province_code='')`);
    const backfillBranch = db.prepare(`UPDATE units SET branch_code=? WHERE id=?
      AND (branch_code IS NULL OR branch_code='')`);
    const backfillProvinceSource = db.prepare(`UPDATE units SET province_code_source='source_field' WHERE id=?
      AND province_code=? AND (province_code_source IS NULL OR province_code_source='')`);
    const originalUnits = db.prepare('SELECT id,code,name,geometry_version FROM units').all();
    const capturedAt = new Date().toISOString();
    transact(db, () => {
      for (const unit of originalUnits) {
        const attrs = roadAttributes.get(JSON.stringify([String(unit.code || '').trim(), String(unit.name || '').trim()]));
        if (attrs?.provinceCode) {
          backfillProvince.run(attrs.provinceCode, unit.id);
          backfillProvinceSource.run(unit.id, attrs.provinceCode);
        }
        if (attrs?.branchCode) backfillBranch.run(attrs.branchCode, unit.id);
        if (hasOriginal.get(unit.id)) continue;
        if (!attrs) {
          // The unit is not in the current road.geojson (for example it was imported
          // through /api/units).  Record that the provincial values are absent instead of
          // leaving the "ค่าเดิม" column silently blank in the assessment screen.
          addOriginal.run(unit.id, unit.geometry_version || 1, 'provincial_original',
            'ไม่พบหน่วยนี้ในชั้นข้อมูลจังหวัด (road.geojson)', catalogSource, capturedAt,
            JSON.stringify({ missing: true, code: unit.code || '', name: unit.name || '', fields: {} }));
          continue;
        }
        addOriginal.run(unit.id, unit.geometry_version || 1, 'provincial_original', 'ชั้นข้อมูลหน่วยที่ดินของจังหวัด (road.geojson)', catalogSource,
          capturedAt, JSON.stringify({ sourceCreatedAt: attrs.sourceCreatedAt, sourceUpdatedAt: attrs.sourceUpdatedAt,
            fields: attrs.sourceFields }));
      }
    });
    }
  }
  else if (initialCatalog && !gdbOnlyProject && !db.prepare('SELECT 1 FROM units LIMIT 1').get()) {
    importUnits(db, JSON.parse(await readFile(initialCatalog, 'utf8')), previousCatalogSource);
  }
  if (recoverGpkg && database !== ':memory:') await recoverConvertedBranches(db, gpkgDirectory);

  // A stored version label that only names the download day hides the year the agency
  // actually published.  Rows written before the label included the data year are upgraded
  // here, deriving the year from the layer that was queried (or from the records themselves).
  function backfillReferenceVersions() {
    const update = db.prepare('UPDATE reference_datasets SET version_label=? WHERE id=?');
    const dohYear = /_(\d{4})$/.exec(DOHSurfaceLayer)?.[1] || '';
    let changed = 0;
    for (const row of db.prepare(`SELECT id,category,version_label,geojson FROM reference_datasets
      WHERE category IN ('road_doh','road_drr') AND version_label LIKE 'ดาวน์โหลด%'`).all()) {
      let label = '';
      if (row.category === 'road_doh' && dohYear) {
        label = `บัญชีผิวทาง ทล. ปี ${dohYear}`;
      } else if (row.category === 'road_drr') {
        try {
          const years = [...new Set((JSON.parse(row.geojson).features || [])
            .map(f => String(f.properties?.budget_year ?? '').trim()).filter(Boolean))].sort();
          if (years.length) label = `โครงข่าย ทช. ปีงบประมาณ ${years.join(', ')}`;
        } catch { /* leave the label as it is when the stored copy cannot be read */ }
      }
      if (!label) continue;
      update.run(label, row.id);
      changed++;
    }
    return changed;
  }

  // One-time backfill: zoning layers stored before the bbox index existed are indexed
  // here so the overlay never has to re-parse a multi-megabyte blob per selection.
  function backfillZoningIndex() {
    const pending = db.prepare(`SELECT id, geojson, content_hash FROM reference_datasets WHERE category='zoning'
      AND NOT EXISTS (SELECT 1 FROM zoning_features z WHERE z.dataset_id=reference_datasets.id)`).all();
    for (const row of pending) {
      try { indexZoningFeatures(row.id, JSON.parse(row.geojson)); }
      catch { /* An unreadable legacy blob is left for the fallback scan. */ }
    }
    // Older rows predate the content_hash column; fill it so duplicate layers can be
    // recognised without re-hashing a multi-megabyte blob on every request.
    const unhashed = db.prepare(`SELECT id, geojson FROM reference_datasets WHERE content_hash IS NULL OR content_hash=''`).all();
    const setHash = db.prepare('UPDATE reference_datasets SET content_hash=? WHERE id=?');
    for (const row of unhashed) setHash.run(createHash('sha256').update(row.geojson).digest('hex'), row.id);
    return { indexed: pending.length, hashed: unhashed.length };
  }

  function getUnit(id) {
    // A missing or non-scalar id used to reach the SQLite driver and surface as
    // "Provided value cannot be bound to SQLite parameter 1." instead of telling
    // the caller which request was wrong.
    if (typeof id !== 'string' && typeof id !== 'number' && typeof id !== 'bigint') {
      throw Error('ต้องระบุรหัสหน่วยที่ดิน (id) ของหน่วยที่ต้องการ');
    }
    const unit = db.prepare('SELECT * FROM units WHERE id=?').get(id);
    if (!unit) throw Error('ไม่พบหน่วยที่เลือก');
    return {
      ...unit,
      geometry_version: unit.geometry_version || 1,
      alignment_status: unit.alignment_status || 'pending',
      geometry: JSON.parse(unit.geometry)
    };
  }

  function computeAlignmentSummary(unit, roads) {
    if (!roads.length) return null;
    const matchedRoads = roads.filter(r => r.name_matched);
    const pool = matchedRoads.length ? matchedRoads : roads;
    const closest = pool.reduce((best, r) => (r.line_distance_m < best.line_distance_m ? r : best), pool[0]);
    const intersectingCount = pool.filter(r => r.intersects).length;
    const totalInsideM = Number(pool.reduce((s, r) => s + (r.inside_m || 0), 0).toFixed(2));
    return {
      candidateCount: roads.length,
      nameMatchedCount: matchedRoads.length,
      intersectingCount,
      totalInsideMeters: totalInsideM,
      closestRoadId: closest.osm_id,
      closestRoadName: closest.name || closest.road_ref || closest.osm_id,
      closestLineDistanceM: closest.line_distance_m,
      closestVertexDistanceM: closest.nearest_vertex_m,
      suspectedOffset: matchedRoads.length > 0 && intersectingCount === 0 && closest.line_distance_m > 15
    };
  }

  function compareRuns(currentRun, currentPlaces, previousRun, previousPlaces) {
    if (!currentRun || !previousRun) return null;
    const prevMap = new Map(previousPlaces.map(p => [p.osm_id, p]));
    const currMap = new Map(currentPlaces.map(p => [p.osm_id, p]));
    const ringChanged = [];
    const enteredBuffer = [];
    const exitedBuffer = [];
    for (const [id, curr] of currMap) {
      const prev = prevMap.get(id);
      if (!prev) {
        enteredBuffer.push({ id, name: curr.name, toRing: curr.ring, distanceM: curr.distance_m });
      } else if (prev.ring !== curr.ring) {
        ringChanged.push({
          id, name: curr.name, fromRing: prev.ring, toRing: curr.ring,
          prevDistanceM: prev.distance_m, currDistanceM: curr.distance_m
        });
      }
    }
    for (const [id, prev] of prevMap) {
      if (!currMap.has(id)) {
        exitedBuffer.push({ id, name: prev.name, fromRing: prev.ring, prevDistanceM: prev.distance_m });
      }
    }
    return {
      comparedAgainstRunId: previousRun.id,
      comparedAgainstGeometryVersion: previousRun.geometry_version || 1,
      ringChangedCount: ringChanged.length,
      enteredCount: enteredBuffer.length,
      exitedCount: exitedBuffer.length,
      ringChanged: ringChanged.slice(0, 50),
      enteredBuffer: enteredBuffer.slice(0, 50),
      exitedBuffer: exitedBuffer.slice(0, 50)
    };
  }

  function findAdjacentUnits(unit, limit = 12) {
    const [south, west, north, east] = bounds(unit.geometry, 50);
    const candidates = db.prepare(`SELECT id,code,name,geometry,geometry_version,alignment_status,excluded_from_auto
      FROM units WHERE id!=? AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=?`)
      .all(unit.id, west, east, south, north);
    const unitBaseCode = String(unit.code || '').trim().split('.')[0].toUpperCase();
    const unitBaseName = String(unit.name || '').replace(/ช่วง(?:ที่)?\s*\d+.*|\(.*$/gu, '').replace(/\s+/g, '').toLowerCase();
    const nearby = [];
    for (const candidate of candidates) {
      if (Number(candidate.excluded_from_auto) === 1) continue;
      let geom;
      try { geom = JSON.parse(candidate.geometry); } catch { continue; }
      const distanceM = polygonDistanceM(unit.geometry, geom);
      if (!Number.isFinite(distanceM) || distanceM > 50) continue;
      const candVer = candidate.geometry_version || 1;
      const candBaseCode = String(candidate.code || '').trim().split('.')[0].toUpperCase();
      const candBaseName = String(candidate.name || '').replace(/ช่วง(?:ที่)?\s*\d+.*|\(.*$/gu, '').replace(/\s+/g, '').toLowerCase();
      const sameCorridor = Boolean((unitBaseCode && unitBaseCode === candBaseCode) || (unitBaseName && candBaseName && unitBaseName === candBaseName));
      const orig = db.prepare(`SELECT payload FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original' ORDER BY id LIMIT 1`).get(candidate.id);
      const originalFields = orig ? JSON.parse(orig.payload)?.fields || {} : {};
      const previousUse = String(originalFields.LAND_USE || '');
      const f1 = db.prepare(`SELECT suggested_type,selected_type,status FROM unit_access_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(candidate.id, candVer);
      const f2 = db.prepare(`SELECT previous_use,suggested_use,selected_use,status FROM unit_landuse_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(candidate.id, candVer);
      nearby.push({
        id: candidate.id,
        code: candidate.code || '',
        name: candidate.name || '',
        streetName: String(originalFields.STREET_NAME ?? originalFields.STREET_NAM ?? candidate.name ?? '').trim(),
        streetValue: originalFields.STREET_VALUE ?? originalFields.STREET_VAL ?? null,
        distanceM,
        sameCorridor,
        geometryVersion: candVer,
        alignmentStatus: candidate.alignment_status || 'pending',
        geometry: geom,
        access: f1 ? { suggestedType: f1.suggested_type || '', selectedType: f1.selected_type || '', status: f1.status || '' } : null,
        landUse: {
          previousUse: f2?.previous_use ?? previousUse,
          suggestedUse: f2?.suggested_use || '',
          selectedUse: f2?.selected_use || '',
          status: f2?.status || ''
        }
      });
    }
    return nearby.sort((a, b) => Number(b.sameCorridor) - Number(a.sameCorridor)
      || a.distanceM - b.distanceM
      || String(a.code).localeCompare(String(b.code), 'en', { numeric: true })).slice(0, limit);
  }

  const extraFactor2Cache = new Map();
  function parseExtraFactor2Dataset(ds) {
    const cacheKey = `${ds.id}:${ds.imported_at || ''}:${ds.feature_count || 0}`;
    const cached = extraFactor2Cache.get(cacheKey);
    if (cached) return cached;
    let fc;
    try { fc = JSON.parse(ds.geojson); } catch { return []; }
    const items = [];
    for (const feat of fc?.features || []) {
      const g = feat?.geometry;
      if (!g) continue;
      const p = feat.properties || {};
      const label = String(p.name || p.NAME || p.NAME_TH || p.FOREST_NAM || p.PARK_NAME || p.FAC_NAME || p.FNAME || p.SCHOOL_NAM || p.title || '').trim();
      if (ds.category === 'protected_forest' && (g.type === 'Polygon' || g.type === 'MultiPolygon')) {
        items.push({ kind: 'poly', label, geom: g, bbox: bounds(g) });
      } else if ((ds.category === 'factory_diw' || ds.category === 'official_school') && g.type === 'Point' && Array.isArray(g.coordinates)) {
        const [lng, lat] = g.coordinates;
        if (Number.isFinite(lng) && Number.isFinite(lat)) {
          items.push({ kind: 'point', label, lng, lat });
        }
      }
    }
    if (extraFactor2Cache.size > 24) extraFactor2Cache.clear();
    extraFactor2Cache.set(cacheKey, items);
    return items;
  }

  function summarizeExtraFactor2Layers(unit) {
    const prov = String(unit.province_code || '').trim();
    const rows = db.prepare(`SELECT id, title, category, provider, version_label, imported_at, feature_count, geojson
      FROM reference_datasets
      WHERE category IN ('protected_forest', 'factory_diw', 'official_school')
        AND (province_code = ? OR COALESCE(province_code, '') = '')
      ORDER BY id DESC`).all(prov);
    const out = { protectedForests: [], factories: [], schools: [], datasetsChecked: rows.length };
    if (!rows.length) return out;
    const [south, west, north, east] = bounds(unit.geometry, 200);
    const [uS, uW, uN, uE] = bounds(unit.geometry);
    const uCenterLng = (uW + uE) / 2;
    const uCenterLat = (uS + uN) / 2;
    const seenDatasets = new Set();
    for (const ds of rows) {
      const dsKey = `${ds.category}:${ds.title}`;
      if (seenDatasets.has(dsKey)) continue;
      seenDatasets.add(dsKey);
      const items = parseExtraFactor2Dataset(ds);
      for (const item of items) {
        if (item.kind === 'poly') {
          const [fs, fw, fn, fe] = item.bbox;
          if (fe < uW || fw > uE || fn < uS || fs > uN) continue;
          const tester = createPointInUnitTester(item.geom);
          if (tester(uCenterLng, uCenterLat) || polygonDistanceM(unit.geometry, item.geom) <= 5) {
            out.protectedForests.push({
              name: item.label || ds.title,
              dataset: ds.title,
              provider: ds.provider || 'กรมป่าไม้/กรมอุทยานฯ',
              version: ds.version_label || ''
            });
          }
        } else if (item.kind === 'point') {
          if (item.lng < west || item.lng > east || item.lat < south || item.lat > north) continue;
          const distM = Math.round(distanceToUnit(item.lng, item.lat, unit.geometry));
          if (distM > 200) continue;
          const target = ds.category === 'factory_diw' ? out.factories : out.schools;
          target.push({
            name: item.label || (ds.category === 'factory_diw' ? 'โรงงานอุตสาหกรรม' : 'สถานศึกษา'),
            distanceM: distM,
            dataset: ds.title,
            provider: ds.provider || ''
          });
        }
      }
    }
    out.factories.sort((a, b) => a.distanceM - b.distanceM);
    out.schools.sort((a, b) => a.distanceM - b.distanceM);
    out.protectedForests = out.protectedForests.slice(0, 6);
    out.factories = out.factories.slice(0, 12);
    out.schools = out.schools.slice(0, 12);
    return out;
  }

  function withPoiCorrections(rows) {
    if (!rows.length) return [];
    const lookup = db.prepare(`SELECT osm_id,corrected_name,factor2_key,source,reviewer,note,updated_at
      FROM poi_field_corrections WHERE osm_id=?`);
    return rows.map(row => {
      const corr = lookup.get(row.osm_id);
      return {
        ...row,
        correction: corr ? {
          correctedName: corr.corrected_name,
          factor2Key: corr.factor2_key,
          source: corr.source,
          reviewer: corr.reviewer,
          note: corr.note || '',
          updatedAt: corr.updated_at
        } : null
      };
    });
  }

  function dataFor(unit) {
    const runs = db.prepare(`SELECT * FROM runs WHERE unit_id=? AND run_kind!='land_use_poi_200' ORDER BY id DESC LIMIT 10`).all(unit.id);
    const lastRun = db.prepare(`SELECT * FROM runs WHERE unit_id=? AND geometry_version=?
      AND run_kind IN ('official_verified','osm_dga_poi_2km')
      ORDER BY CASE run_kind WHEN 'official_verified' THEN 0 ELSE 1 END,id DESC LIMIT 1`)
      .get(unit.id, unit.geometry_version || 1)
      || db.prepare(`SELECT * FROM runs WHERE unit_id=? AND geometry_version=?
        AND run_kind='osm_candidates' ORDER BY id DESC LIMIT 1`)
        .get(unit.id, unit.geometry_version || 1) || null;
    const lastRoadRun = db.prepare(`SELECT * FROM runs WHERE unit_id=? AND geometry_version=?
      AND run_kind IN ('osm_candidates','osm_roads_only') ORDER BY id DESC LIMIT 1`)
      .get(unit.id, unit.geometry_version || 1) || null;
    const landUsePoiRun = db.prepare(`SELECT * FROM runs WHERE unit_id=? AND geometry_version=?
      AND run_kind='land_use_poi_200' ORDER BY id DESC LIMIT 1`).get(unit.id, unit.geometry_version || 1) || null;
    const landUsePois = withPoiCorrections(landUsePoiRun ? db.prepare(`SELECT * FROM poi_points WHERE run_id=? AND distance_m<=200 ORDER BY distance_m`)
      .all(landUsePoiRun.id) : []);
    const rawPlaces = withPoiCorrections(lastRun ? db.prepare('SELECT * FROM poi_points WHERE run_id=? ORDER BY distance_m').all(lastRun.id) : []);
    const places = rawPlaces.map(p => {
      const boundaryMargin = nearBoundaryMargin(p.distance_m, 50);
      return { ...p, nearBoundary: boundaryMargin };
    });
    const rawRoads = lastRoadRun ? db.prepare('SELECT * FROM osm_roads WHERE run_id=?').all(lastRoadRun.id) : [];
    const roads = rawRoads.map(row => {
      const geom = JSON.parse(row.geometry);
      let lineDist = row.line_distance_m;
      let intersects = Boolean(row.intersects);
      let insideM = row.inside_m || 0;
      let totalM = row.total_m || 0;
      let nameMatched = Boolean(row.name_matched);
      if (lineDist == null && Array.isArray(geom?.coordinates)) {
        const metrics = lineDistanceToUnit(geom.coordinates, unit.geometry);
        lineDist = metrics.lineDistance;
        intersects = metrics.intersects;
        insideM = metrics.insideMeters;
        totalM = metrics.totalMeters;
        nameMatched = matchRoadNameScore(unit.name, row.name, row.road_ref);
      }
      return {
        ...row,
        line_distance_m: lineDist ?? row.nearest_vertex_m,
        intersects,
        inside_m: insideM,
        total_m: totalM,
        name_matched: nameMatched,
        geometry: geom
      };
    }).sort((a, b) => a.line_distance_m - b.line_distance_m || a.nearest_vertex_m - b.nearest_vertex_m);

    const register = db.prepare('SELECT * FROM road_register WHERE unit_id=? ORDER BY id DESC').all(unit.id);
    const zoning = db.prepare('SELECT result FROM zoning_results WHERE unit_id=? AND geometry_version=?')
      .get(unit.id, unit.geometry_version);
    const parsedZoning = zoning ? withZoningCoverage(JSON.parse(zoning.result)) : null;
    const zoningResult = parsedZoning ? {
      ...parsedZoning,
      groups: (parsedZoning.groups || []).map(item => item.pdfGroup ? item : { ...item, pdfGroup: classifyDptPdfGroup(item.typeName) })
    } : null;
    let zoningNeedsRefresh = false;
    if (zoningResult) {
      const [south, west, north, east] = bounds(unit.geometry);
      const latest = db.prepare(`SELECT MAX(d.imported_at) AS imported_at
        FROM reference_datasets d JOIN zoning_features f ON f.dataset_id=d.id
        WHERE d.category='zoning' AND f.max_lng>=? AND f.min_lng<=?
          AND f.max_lat>=? AND f.min_lat<=?`).get(west, east, south, north)?.imported_at;
      zoningNeedsRefresh = Boolean(latest && (!zoningResult.checkedAt || Date.parse(latest) > Date.parse(zoningResult.checkedAt)));
    }
    const snapshots = db.prepare(`SELECT id,snapshot_kind,source_title,source_url,captured_at,payload
      FROM source_snapshots WHERE unit_id=? AND (geometry_version=? OR snapshot_kind='provincial_original') ORDER BY id DESC LIMIT 50`)
      .all(unit.id, unit.geometry_version).map(row => ({ ...row, payload: JSON.parse(row.payload) }));
    const geometryVersions = db.prepare(`SELECT id,unit_id,version,source,reviewer,note,created_at,review_status,reviewed_at,geometry
      FROM unit_geometry_versions WHERE unit_id=? ORDER BY version DESC`).all(unit.id)
      .map(v => ({ ...v, geometry: JSON.parse(v.geometry) }));
    const landUseAssessment = db.prepare(`SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, unit.geometry_version);
    const accessAssessment = db.prepare(`SELECT * FROM unit_access_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, unit.geometry_version);
    // The zoning result already warned when it predates a newer copy of the plan.  Factor 2
    // and factor 1 depend on reference layers that can be re-imported just as well, and
    // their stored evidence would otherwise be presented as if it matched the current data.
    const newestReferenceImport = category => db.prepare(`SELECT MAX(imported_at) AS imported_at
      FROM reference_datasets WHERE category=?
        AND (province_code=? OR province_code IS NULL OR province_code='')`)
      .get(category, unit.province_code || '')?.imported_at;
    const landUseNeedsRefresh = (() => {
      if (!landUseAssessment) return false;
      const newestLdd = newestReferenceImport('land_use');
      const newestOsm = landUsePoiRun?.fetched_at;
      const newestCorr = landUsePoiRun ? db.prepare(`SELECT MAX(c.updated_at) AS updated_at
        FROM poi_points p JOIN poi_field_corrections c ON c.osm_id=p.osm_id WHERE p.run_id=?`).get(landUsePoiRun.id)?.updated_at : null;
      return [newestLdd, newestOsm, newestCorr].some(date => date && Date.parse(date) > Date.parse(landUseAssessment.updated_at));
    })();
    const accessNeedsRefresh = (() => {
      if (!accessAssessment) return false;
      const newestRef = ['road_doh', 'road_drr', 'road_doh_hierarchy', 'road_local_transfer', 'traffic_doh_points', 'road_doh_junctions', 'road_doh_medians', 'road_doh_sidewalks', 'road_doh_roadside', 'road_doh_drainage']
        .map(newestReferenceImport).filter(Boolean).sort().pop();
      const newestSurface = db.prepare('SELECT MAX(downloaded_at) AS downloaded_at FROM drr_surface_datasets').get()?.downloaded_at;
      const newest = [newestRef, newestSurface].filter(Boolean).sort().pop();
      return Boolean(newest && Date.parse(newest) > Date.parse(accessAssessment.updated_at));
    })();
    const assessmentRevisions = db.prepare(`SELECT factor,assessment_year,geometry_version,archived_at,assessment_json
      FROM assessment_revisions WHERE unit_id=? ORDER BY id DESC`).all(unit.id)
      .map(row => ({ ...row, assessment: JSON.parse(row.assessment_json), assessment_json: undefined }));

    let runComparison = null;
    if (lastRun && runs.length > 1) {
      const sameKindRuns = runs.filter(r => r.run_kind === lastRun.run_kind);
      const prevRun = sameKindRuns.find(r => r.id < lastRun.id && r.geometry_version !== lastRun.geometry_version)
        || sameKindRuns.find(r => r.id < lastRun.id);
      if (prevRun) {
        const prevPlaces = db.prepare('SELECT * FROM poi_points WHERE run_id=?').all(prevRun.id);
        runComparison = compareRuns(lastRun, places, prevRun, prevPlaces);
      }
    }

    const alignmentSummary = computeAlignmentSummary(unit, roads);
    const countsStatus = !lastRun ? 'unsearched'
      : (lastRun.run_kind === 'official_verified' && unit.alignment_status === 'verified') ? 'official_verified'
      : lastRun.run_kind || 'osm_candidates';

    const original = snapshots.find(s => s.snapshot_kind === 'provincial_original')?.payload || null;
    const roadAttrs = roadAttributes.get(JSON.stringify([String(unit.code ?? '').trim(), String(unit.name ?? '').trim()]))
      ?? snapshotToRoadAttributes(original);
    const officialRoadSpecs = [];
    const parsedAccessEvidence = accessAssessment ? JSON.parse(accessAssessment.evidence) : null;
    for (const category of ['road_doh', 'road_drr']) {
      for (const m of parsedAccessEvidence?.official?.find(o => o.category === category)?.matches || []) {
        if (m.codeMatch || m.insideM >= 15) officialRoadSpecs.push(m);
      }
    }
    for (const m of parsedAccessEvidence?.localTransfer || []) {
      if (m.insideM >= 15 && (m.surface || m.lanes != null)) {
        officialRoadSpecs.push({
          owner: `ทางหลวงถ่ายโอน (${m.bureau || 'อปท.'})`,
          code: m.assignName || `GID ${m.id}`,
          segment: [m.kmStart, m.kmEnd].filter(Boolean).join('–'),
          surface: m.surface,
          lanes: m.lanes,
          carriagewayM: null,
          rightOfWayM: null,
          insideM: m.insideM
        });
      }
    }
    for (const j of parsedAccessEvidence?.officialJunctions || []) {
      if (j.rowDoh || j.rowOther) {
        officialRoadSpecs.push({
          owner: 'จุดตัด ทล.',
          code: j.junctionName || j.featureType || `ทล.${j.highwayCode || '—'}`,
          segment: j.km ? `กม. ${j.km}` : '',
          surface: j.intersectType || '',
          lanes: null,
          carriagewayM: null,
          rightOfWayM: j.rowDoh || j.rowOther,
          rowLeft: j.rowDoh ? `ทล.${j.rowDoh}` : '—',
          rowRight: j.rowOther ? `เชื่อม ${j.rowOther}` : '—'
        });
      }
    }
    for (const med of parsedAccessEvidence?.officialMedians || []) {
      if (med.medianType || med.width != null) {
        officialRoadSpecs.push({
          owner: 'เกาะกลาง ทล.',
          code: med.dividedName || `ทล.${med.code || '—'}`,
          segment: med.width != null ? `กว้าง ${med.width} ม.` : '',
          surface: med.medianType || '',
          lanes: null,
          carriagewayM: null,
          rightOfWayM: null
        });
      }
    }
    for (const sw of parsedAccessEvidence?.officialSidewalks || []) {
      if (sw.material || sw.width != null) {
        officialRoadSpecs.push({
          owner: 'ทางเท้า ทล.',
          code: [sw.direction, sw.width != null ? `กว้าง ${sw.width} ม.` : ''].filter(Boolean).join(' ') || `ทล.${sw.code || '—'}`,
          segment: '',
          surface: sw.material || '',
          lanes: null,
          carriagewayM: null,
          rightOfWayM: null
        });
      }
    }
    officialRoadSpecs.push(...summarizeDohRoadsideSpecs(parsedAccessEvidence?.officialRoadside || [], extractOfficialRouteInfo(unit.name).route));
    for (const dr of parsedAccessEvidence?.officialDrainage || []) {
      if (dr.drainageType || dr.distance != null) {
        officialRoadSpecs.push({
          owner: 'ระบายน้ำริมทาง ทล.',
          code: [dr.position, dr.distance != null ? `ห่างแกน ${dr.distance} ม.` : ''].filter(Boolean).join(' · ') || `ทล.${dr.highwayCode || '—'}`,
          segment: (dr.kmStart || dr.kmEnd) ? `กม. ${dr.kmStart || '—'}–${dr.kmEnd || '—'}` : '',
          surface: [dr.drainageType, dr.width != null ? `กว้าง ${dr.width} ม.` : ''].filter(Boolean).join(' · '),
          lanes: null,
          carriagewayM: null,
          rightOfWayM: null
        });
      }
    }

    const currentGpkg = latestBranchGpkgSync(gpkgDirectory, unit.branch_code);
    const parcelWidthRow = currentParcelWidth(unit, currentGpkg);
    const parcelWidthResult = parcelWidthRow ? JSON.parse(parcelWidthRow.result) : null;
    const drrSupportDatasets = [];
    const drrSupportEvidence = drrSupportSources.flatMap(source => {
      const dataset = db.prepare(`SELECT * FROM reference_datasets WHERE category=? AND province_code=? ORDER BY id DESC LIMIT 1`)
        .get(source.category, unit.province_code || '');
      if (!dataset) return [];
      drrSupportDatasets.push({ title: dataset.title, featureCount: dataset.feature_count, downloadedAt: dataset.imported_at });
      return matchDrrSupport(unit, dataset, JSON.parse(dataset.geojson).features || [], extractOfficialRouteInfo(unit.name));
    });
    const spurAnalysis = (() => {
      try { return detectPolygonSpurs(unit.geometry, 15, { includeMedium: true }); }
      catch { return { spurM: 0, ratio: 0, branchCount: 0, strictBranchCount: 0, tier: 'none', spurPoints: [], branchGeoms: [] }; }
    })();
    return {
      unit,
      spurAnalysis,
      drrSupportEvidence,
      drrSupportDatasets,
      factor5ParcelWidth: parcelWidthResult ? {
        ...parcelWidthResult,
        measuredMedianM: parcelWidthResult.estimateM ?? null,
        proposedWholeM: parcelWidthResult.status === 'estimate_review' && parcelWidthResult.estimateM != null
          ? Math.floor(parcelWidthResult.estimateM) : null,
        conversion: 'ตัดเศษทศนิยมลงเป็นเมตรเต็ม',
        source: parcelWidthRow.gpkg_path,
        computedAt: parcelWidthRow.computed_at
      } : null,
      roadAttributes: roadAttrs,
      officialRoadSpecs,
      lastRun,
      osmRoadRun: lastRoadRun ? {
        id: lastRoadRun.id, fetchedAt: lastRoadRun.fetched_at, osmAsOf: lastRoadRun.osm_as_of,
        sourceUrl: lastRoadRun.source_url, coverageNote: lastRoadRun.coverage_note || ''
      } : null,
      runs: runs.map(({ id, fetched_at, source, geometry_version, run_kind, dataset_version }) => ({
        id, fetched_at, source, geometry_version: geometry_version || 1, run_kind: run_kind || 'osm_candidates', dataset_version
      })),
      places,
      landUsePoiRun,
      landUsePois,
      roads,
      register,
      zoning: zoningResult,
      zoningNeedsRefresh,
      landUseNeedsRefresh,
      accessNeedsRefresh,
      snapshots,
      landUseAssessment: landUseAssessment ? { ...landUseAssessment, evidence: JSON.parse(landUseAssessment.evidence) } : null,
      accessAssessment: accessAssessment ? { ...accessAssessment, evidence: JSON.parse(accessAssessment.evidence) } : null,
      assessmentRevisions,
      geometryVersions,
      alignmentSummary,
      adjacentUnits: (() => {
        const adjAll = findAdjacentUnits(unit, 48);
        unit._adjacentCache = adjAll;
        return adjAll.slice(0, 12);
      })(),
      roadTopology: analyzeRoadTopology(unit, unit._adjacentCache || []),
      extraFactor2Evidence: summarizeExtraFactor2Layers(unit),
      fieldPhotos: db.prepare(`SELECT id, unit_id, branch_code, device_id, filename, rel_path, taken_at, gps_lat, gps_lng,
        gps_accuracy_m, location_source, pin_lat, pin_lng, reviewer, imported_at
        FROM unit_field_photos WHERE unit_id=? ORDER BY id`).all(unit.id),
      fieldSurveySummary: summarizeFieldSurveys(unit.id, unit.geometry_version || 1),
      runComparison,
      countsStatus,
      previousGeometryHasResults: !lastRun && runs.length > 0,
      osmLicence,
      counts: lastRun ? [1, 2, 3, 4].map(ring => places.filter(place => place.ring === ring).length) : null
    };
  }

  function summarizeFieldSurveys(unitId, gv) {
    const rounds = db.prepare(`SELECT id, unit_id, geometry_version, round_no, surveyed_at, reviewer, device_id, edited_fields_json,
      f1, f2, f3, f4, f5, f6, f7, f6_evidence, f7_evidence, note, gps_lat, gps_lng,
      photo_count, new_photo_count, payload_hash, imported_at
      FROM unit_field_surveys WHERE unit_id=? AND geometry_version=? ORDER BY round_no ASC, id ASC`).all(unitId, gv);
    if (!rounds.length) return null;
    const mergedDevices = mergeUnitDeviceSurveys(rounds);
    const latest = {
      f1: '', f2: '', f3: '', f4: null, f5: null, f6: '', f7: '',
      f6Evidence: '', f7Evidence: '',
      factorRounds: {},
      reviewers: [],
      notes: [],
      lastSurveyedAt: '',
      lastImportedAt: ''
    };
    const revSet = new Set();
    for (const r of rounds) {
      if (r.reviewer) revSet.add(r.reviewer);
      if (r.surveyed_at) latest.lastSurveyedAt = r.surveyed_at;
      if (r.imported_at) latest.lastImportedAt = r.imported_at;
      if (r.f1) { latest.f1 = r.f1; latest.factorRounds[1] = r.round_no; }
      if (r.f2) { latest.f2 = r.f2; latest.factorRounds[2] = r.round_no; }
      if (r.f3) { latest.f3 = r.f3; latest.factorRounds[3] = r.round_no; }
      if (r.f4 != null && r.f4 !== '') { latest.f4 = Number(r.f4); latest.factorRounds[4] = r.round_no; }
      if (r.f5 != null && r.f5 !== '') { latest.f5 = Number(r.f5); latest.factorRounds[5] = r.round_no; }
      if (r.f6) { latest.f6 = r.f6; latest.factorRounds[6] = r.round_no; latest.f6Evidence = r.f6_evidence || ''; }
      if (r.f7) { latest.f7 = r.f7; latest.factorRounds[7] = r.round_no; latest.f7Evidence = r.f7_evidence || ''; }
      if (r.note) latest.notes.push({ roundNo: r.round_no, note: r.note, reviewer: r.reviewer, surveyedAt: r.surveyed_at || r.imported_at });
    }
    latest.reviewers = [...revSet];
    latest.f6EvidenceStatus = f6EvidenceInfo(latest).status;
    latest.f6ReviewStatus = latest.f6EvidenceStatus;
    latest.f7EvidenceStatus = f7EvidenceInfo(latest).status;
    latest.f7ReviewStatus = latest.f7EvidenceStatus;
    if (latest.f6EvidenceStatus === 'pending') {
      const reviewed = db.prepare(`SELECT f6_group,f6_note,confirmed_at FROM unit_factor_confirmations
        WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC,confirmed_at DESC LIMIT 1`).get(unitId,gv);
      if (reviewed?.f6_group === latest.f6 && reviewed.f6_note && reviewed.confirmed_at >= latest.lastImportedAt) {
        latest.f6ReviewStatus = 'provided'; latest.f6ReviewedEvidence = reviewed.f6_note;
      }
    }
    if (latest.f7EvidenceStatus === 'pending') {
      const reviewed = db.prepare(`SELECT f7_status,f7_note,confirmed_at FROM unit_factor_confirmations
        WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC,confirmed_at DESC LIMIT 1`).get(unitId,gv);
      if (reviewed?.f7_status === latest.f7 && reviewed.f7_note && reviewed.confirmed_at >= latest.lastImportedAt) {
        latest.f7ReviewStatus = 'provided'; latest.f7ReviewedEvidence = reviewed.f7_note;
      }
    }
    return { roundCount: rounds.length, latest, rounds, mergedDevices };
  }

  // The newest stored copy of each distinct zoning layer.  The old code used
  // `ORDER BY id DESC LIMIT 2`, which only happened to return one copy of each of the two
  // known layers and would silently drop a third one; it also re-parsed ~13.5 MB of JSON
  // on every selection change.
  function currentZoningDatasets(provinceCode = '') {
    // Return the newest usable copy of each *plan*, not each distinct byte sequence.
    // Redownloading the same plan stores a new row whose content hash differs slightly
    // (attribute order, refreshed geometry), so hashing alone kept both versions and the
    // area comparison summed them: one unit reported 197.6% zoning coverage.
    // Older rows stay in the database (AGENTS.md: never delete an old version); they are
    // simply not used for the area arithmetic or the overlay.
    const rows = db.prepare(`SELECT id,title,province_code,imported_at,source_url FROM reference_datasets
      WHERE category='zoning' ORDER BY id DESC`).all();
    const newestPerPlan = new Map();
    for (const row of rows) {
      const datasetProvince = String(row.province_code || '').trim() || (/จังหวัดรหัส\s*(\d{2})/u.exec(row.title)?.[1] || '');
      if (provinceCode && datasetProvince && datasetProvince !== provinceCode) continue;
      // The plan identity is the set of zoning block codes (CB_ID) the layer carries;
      // fall back to the layer title when a layer has no codes at all.
      const codes = db.prepare(`SELECT DISTINCT json_extract(properties,'$.CB_ID') cb
        FROM zoning_features WHERE dataset_id=?`).all(row.id)
        .map(item => String(item.cb ?? '').trim()).filter(Boolean).sort();
      const key = `${datasetProvince}|${codes.length ? `cb:${codes.join(',')}` : `title:${row.title}`}`;
      if (!newestPerPlan.has(key)) newestPerPlan.set(key, row);
    }
    return [...newestPerPlan.values()];
  }

  function zoningOverlayFor(unit) {
    const [south, west, north, east] = bounds(unit.geometry);
    const zoningResult = db.prepare('SELECT result FROM zoning_results WHERE unit_id=? AND geometry_version=?')
      .get(unit.id, unit.geometry_version);
    const knownColors = new Map((zoningResult ? JSON.parse(zoningResult.result).groups || [] : [])
      .filter(group => Array.isArray(group.symbol?.color))
      .map(group => [String(group.useCode).trim(), group.symbol.color]));
    const colorFor = properties => {
      const code = String(properties.PL_USE ?? properties.useCode ?? '').trim();
      if (Array.isArray(properties.__fillColor)) return properties.__fillColor;
      if (knownColors.has(code)) return knownColors.get(code);
      // Legacy local copies precede renderer metadata. These two codes are
      // confirmed by the DPT legend for the Ubon provincial plan.
      if (code === '4400') return [245, 105, 135, 255];
      if (code === '7380') return [80, 210, 240, 255];
      return [168, 85, 247, 255];
    };
    const datasets = currentZoningDatasets(unit.province_code || '');
    const visible = [];
    const select = db.prepare(`SELECT feature_id,geometry,properties FROM zoning_features
      WHERE dataset_id=? AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=? LIMIT 400`);
    const hasIndex = db.prepare('SELECT 1 FROM zoning_features WHERE dataset_id=? LIMIT 1');
    for (const row of datasets) {
      // An empty result is only "not indexed" when the dataset has no indexed rows at all;
      // a unit simply being far from that layer must not trigger a full blob scan.
      const indexed = hasIndex.get(row.id) ? select.all(row.id, west, east, south, north) : null;
      if (!indexed) {
        // A dataset whose features could not be indexed: read its blob and scan it once.
        const blob = db.prepare('SELECT geojson FROM reference_datasets WHERE id=?').get(row.id);
        if (!blob) continue;
        const data = JSON.parse(blob.geojson);
        for (const feature of data.features || []) {
          try {
            const [fs, fw, fn, fe] = bounds(feature.geometry);
            if (fe < west || fw > east || fn < south || fs > north) continue;
          const properties = feature.properties || {};
          visible.push({ ...feature, properties: { ...properties, __fillColor: colorFor(properties),
            __dataset: row.title, __importedAt: row.imported_at, __sourceUrl: row.source_url } });
          } catch { /* Ignore an invalid feature but retain the source dataset itself. */ }
        }
        continue;
      }
      for (const item of indexed) {
        let geometry, properties;
        try { geometry = JSON.parse(item.geometry); properties = JSON.parse(item.properties); }
        catch { continue; }
        visible.push({ type: 'Feature', id: item.feature_id, geometry,
          properties: { ...properties, __fillColor: colorFor(properties),
            __dataset: row.title, __importedAt: row.imported_at, __sourceUrl: row.source_url } });
      }
    }
    return { type: 'FeatureCollection', features: visible.slice(0, 120) };
  }

  function coverageEnvelope(provinceCode) {
    let south = 90, west = 180, north = -90, east = -180;
    for (const row of db.prepare('SELECT code,name,province_code,geometry FROM units').all()) {
      const attrs = roadAttributes.get(JSON.stringify([String(row.code || '').trim(), String(row.name || '').trim()]));
      if ((attrs?.provinceCode || row.province_code) !== provinceCode) continue;
      const [s, w, n, e] = bounds(JSON.parse(row.geometry));
      south = Math.min(south, s); west = Math.min(west, w); north = Math.max(north, n); east = Math.max(east, e);
    }
    if (north < south) throw Error(`ยังไม่มีแนวเขตหน่วยที่ดินจังหวัดรหัส ${provinceCode}`);
    return [west, south, east, north];
  }

  function storeReferenceDataset({ title, category, provider, sourceUrl, data, note, versionLabel = '', publishedDate = '', provinceCode = '' }) {
    const now = new Date().toISOString();
    const geojson = JSON.stringify(data);
    const contentHash = createHash('sha256').update(geojson).digest('hex');
    const candidates = db.prepare(`SELECT id,title,feature_count,content_hash,geojson FROM reference_datasets
      WHERE category=? AND source_url=? AND province_code=? ORDER BY id DESC`).all(category, sourceUrl, String(provinceCode || '').trim());
    for (const item of candidates) {
      const oldHash = item.content_hash || createHash('sha256').update(item.geojson).digest('hex');
      if (!item.content_hash) db.prepare('UPDATE reference_datasets SET content_hash=? WHERE id=?').run(oldHash, item.id);
      if (oldHash === contentHash) return { id: item.id, title: item.title, featureCount: item.feature_count, unchanged: true };
    }
    const result = db.prepare(`INSERT INTO reference_datasets(title,category,provider,province_code,version_label,published_date,source_url,imported_at,geojson,feature_count,note)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(title, category, provider, String(provinceCode || '').trim(), versionLabel || `ดาวน์โหลด ${now.slice(0, 10)}`, publishedDate || '', sourceUrl, now,
      geojson, data.features.length, note);
    const datasetId = Number(result.lastInsertRowid);
    db.prepare('UPDATE reference_datasets SET content_hash=? WHERE id=?').run(contentHash, datasetId);
    if (category === 'zoning') indexZoningFeatures(datasetId, data);
    if (category === 'land_use') indexLandUseFeatures(datasetId, data.features || []);
    return { id: datasetId, title, featureCount: data.features.length, unchanged: false };
  }

  function indexLandUseFeatures(datasetId, features = []) {
    if (!Array.isArray(features) || !features.length) return 0;
    const insert = db.prepare(`INSERT OR REPLACE INTO land_use_features
      (dataset_id,source_id,use_code,use_name,class_code,min_lng,min_lat,max_lng,max_lat,geometry) VALUES(?,?,?,?,?,?,?,?,?,?)`);
    let stored = 0;
    transact(db, () => {
      for (const [position, feature] of features.entries()) {
        try {
          if (!feature?.geometry) continue;
          const p = feature.properties || {};
          const [south, west, north, east] = bounds(feature.geometry);
          const sourceId = String(feature.source_id ?? feature.id ?? p.OBJECTID ?? p.FID ?? position);
          const useCode = String(p.LU_CODE ?? p.lu_code ?? p.use_code ?? '').trim();
          const useName = String(p.LU_DES_TH ?? p.lu_des_th ?? p.use_name ?? '').trim();
          const classCode = String(p.LUL1_CODE ?? p.lul1_code ?? p.class_code ?? (useCode ? useCode[0] : '')).trim();
          insert.run(datasetId, sourceId, useCode, useName, classCode, west, south, east, north, JSON.stringify(feature.geometry));
          stored++;
        } catch { /* Skip unreadable land-use geometry cleanly. */ }
      }
    });
    return stored;
  }

  // Store each zoning polygon with its bounding box so a later overlay can be answered by
  // an indexed query instead of parsing the whole layer blob for every selection.
  function indexZoningFeatures(datasetId, data) {
    if (!Array.isArray(data?.features) || !data.features.length) return 0;
    const insert = db.prepare(`INSERT OR REPLACE INTO zoning_features
      (dataset_id,feature_id,min_lng,min_lat,max_lng,max_lat,geometry,properties) VALUES(?,?,?,?,?,?,?,?)`);
    let stored = 0;
    transact(db, () => {
      for (const [position, feature] of data.features.entries()) {
        try {
          const [south, west, north, east] = bounds(feature.geometry);
          insert.run(datasetId, String(feature.id ?? position), west, south, east, north,
            JSON.stringify(feature.geometry), JSON.stringify(feature.properties || {}));
          stored++;
        } catch { /* Keep the dataset even when one feature has an unusable geometry. */ }
      }
    });
    return stored;
  }

  async function importProvinceLdd(provinceCode) {
    if (!provinceNames[provinceCode]) throw Error('กรุณาเลือกรหัสจังหวัดที่ถูกต้องก่อนโหลด LDD');
    const existing = db.prepare(`SELECT id,feature_count,source_url FROM reference_datasets
      WHERE category='land_use' AND province_code=? AND feature_count>0 ORDER BY id DESC LIMIT 1`).get(provinceCode);
    if (existing && db.prepare('SELECT 1 FROM land_use_features WHERE dataset_id=? LIMIT 1').get(existing.id)) {
      return { id: existing.id, provinceCode, featureCount: existing.feature_count, sourceUrl: existing.source_url, unchanged: true };
    }
    const downloaded = await downloadLddProvince(provinceCode, fileURLToPath(new URL('./data/reference-cache/', import.meta.url)));
    try {
      const insert = db.prepare(`INSERT INTO land_use_features(dataset_id,source_id,use_code,use_name,class_code,min_lng,min_lat,max_lng,max_lat,geometry)
        VALUES(?,?,?,?,?,?,?,?,?,?)`);
      const datasetId = transact(db, () => Number(db.prepare(`INSERT INTO reference_datasets
        (title,category,provider,province_code,version_label,published_date,source_url,imported_at,geojson,feature_count,note,content_hash)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(`การใช้ประโยชน์ที่ดิน LDD จังหวัด${downloaded.name}`, 'land_use',
        'กรมพัฒนาที่ดิน', provinceCode, 'ตรวจปีจากไฟล์ต้นทาง', '', downloaded.sourceUrl,
        new Date().toISOString(), '{"type":"FeatureCollection","features":[]}', 0,
        'ดาวน์โหลด Shapefile จังหวัดจาก LDD และแปลงเป็น WGS84; ปีข้อมูลไม่ระบุบนหน้าดาวน์โหลด', downloaded.contentHash).lastInsertRowid));
      let count = 0;
      const batch = [];
      const flushBatch = () => {
        if (!batch.length) return;
        transact(db, () => {
          for (const row of batch) insert.run(...row);
        });
        batch.length = 0;
      };
      try {
        for await (const line of createInterface({ input: createReadStream(downloaded.indexPath), crlfDelay: Infinity })) {
          if (!line.trim()) continue;
          const item = JSON.parse(line);
          const p = item.properties || {};
          batch.push([datasetId, String(item.source_id), String(p.LU_CODE ?? p.lu_code ?? ''),
            String(p.LU_DES_TH ?? p.lu_des_th ?? ''), String(p.LUL1_CODE ?? p.lul1_code ?? ''),
            item.min_lng, item.min_lat, item.max_lng, item.max_lat, JSON.stringify(item.geometry)]);
          count++;
          if (batch.length >= 2000) flushBatch();
        }
        flushBatch();
        if (!count) throw Error('ไฟล์ LDD ไม่มีพื้นที่ที่นำเข้าได้');
        transact(db, () => db.prepare('UPDATE reference_datasets SET feature_count=? WHERE id=?').run(count, datasetId));
        return { id: datasetId, provinceCode, featureCount: count, sourceUrl: downloaded.sourceUrl, unchanged: false };
      } catch (error) {
        transact(db, () => {
          db.prepare('DELETE FROM land_use_features WHERE dataset_id=?').run(datasetId);
          db.prepare('DELETE FROM reference_datasets WHERE id=?').run(datasetId);
        });
        throw error;
      }
    } finally {
      await rm(downloaded.workDir, { recursive: true, force: true });
    }
  }

  async function importBundledLddLandUse() {
    const existing = db.prepare(`SELECT id,feature_count,note FROM reference_datasets WHERE category='land_use'
      AND source_url=? ORDER BY id DESC LIMIT 1`).get(lddSource);
    if (existing && db.prepare('SELECT 1 FROM land_use_features WHERE dataset_id=? LIMIT 1').get(existing.id)) {
      // Count distinct valid source_ids in the NDJSON index so neither a truncated import
      // nor an over-imported mojibake tail is presented as complete.
      const expectedIds = new Set();
      try {
        for await (const line of createInterface({ input: createReadStream(lddIndex), crlfDelay: Infinity })) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed?.geometry && parsed?.properties) expectedIds.add(String(parsed.source_id));
          } catch { /* an unreadable line is not an importable feature */ }
        }
      } catch { expectedIds.clear(); }
      const expected = expectedIds.size;
      const actualCount = db.prepare('SELECT count(*) AS count FROM land_use_features WHERE dataset_id=?').get(existing.id).count;
      const hasMojibake = Boolean(db.prepare("SELECT 1 FROM land_use_features WHERE dataset_id=? AND use_name LIKE '%เธ%' LIMIT 1").get(existing.id));
      const complete = !hasMojibake && (expected === 0 || actualCount === expected);
      if (!complete) {
        db.prepare('UPDATE reference_datasets SET note=? WHERE id=?')
          .run(`สำเนาออฟไลน์ไม่ตรงต้นทาง: มี ${actualCount} จาก ${expected} Feature กำลังนำเข้าใหม่`, existing.id);
        console.warn(`LDD snapshot mismatch (${actualCount}/${expected}, mojibake=${hasMojibake}); re-importing`);
      } else {
        if (actualCount !== existing.feature_count) db.prepare('UPDATE reference_datasets SET feature_count=? WHERE id=?').run(actualCount, existing.id);
        return { id: existing.id, featureCount: actualCount, expected: expected || actualCount, unchanged: true, year: '2565' };
      }
    }
    await stat(lddIndex);
    const now = new Date().toISOString();
    const datasetId = existing?.id || Number(db.prepare(`INSERT INTO reference_datasets
      (title,category,provider,province_code,version_label,published_date,source_url,imported_at,geojson,feature_count,note,content_hash)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run('การใช้ประโยชน์ที่ดิน LDD จังหวัดอุบลราชธานี', 'land_use', 'กรมพัฒนาที่ดิน', '34',
      'ชุดข้อมูล พ.ศ. 2565', '', lddSource, now, '{"type":"FeatureCollection","features":[]}', 0,
      'สำเนาออฟไลน์จาก Shapefile สาธารณะ; เก็บเรขาคณิตเป็นดัชนีราย Feature ในฐานข้อมูล', 'ldd-ubn-2565').lastInsertRowid);
    db.prepare('DELETE FROM land_use_features WHERE dataset_id=?').run(datasetId);
    const insert = db.prepare(`INSERT INTO land_use_features(dataset_id,source_id,use_code,use_name,class_code,min_lng,min_lat,max_lng,max_lat,geometry)
      VALUES(?,?,?,?,?,?,?,?,?,?)`);
    let count = 0;
    let skipped = 0;
    let duplicates = 0;
    let malformed = 0;
    let read = 0;
    const seenIds = new Set();
    const batch = [];
    const flushBatch = () => {
      if (!batch.length) return;
      transact(db, () => {
        for (const row of batch) insert.run(...row);
      });
      batch.length = 0;
    };
    try {
      for await (const line of createInterface({ input: createReadStream(lddIndex), crlfDelay: Infinity })) {
        if (!line.trim()) continue;
        read++;
        let item;
        try { item = JSON.parse(line); }
        catch { malformed++; continue; }
        if (!item?.geometry || !item?.properties) { skipped++; continue; }
        const sourceId = String(item.source_id);
        if (seenIds.has(sourceId)) { duplicates++; continue; }
        seenIds.add(sourceId);
        const p = item.properties || {};
        batch.push([datasetId, sourceId, String(p.LU_CODE || ''), String(p.LU_DES_TH || ''), String(p.LUL1_CODE || ''),
          item.min_lng, item.min_lat, item.max_lng, item.max_lat, JSON.stringify(item.geometry)]);
        count++;
        if (batch.length >= 2000) flushBatch();
      }
      flushBatch();
    } catch (error) {
      transact(db, () => db.prepare('DELETE FROM land_use_features WHERE dataset_id=?').run(datasetId));
      throw error;
    }
    // Only now, after a complete import, is it honest to record a feature count.
    const unreadable = malformed + skipped;
    const note = `สำเนาออฟไลน์จาก Shapefile สาธารณะ; เก็บเรขาคณิตเป็นดัชนีราย Feature ในฐานข้อมูล`
      + (unreadable ? `; ข้าม ${unreadable} รายการที่อ่านไม่ได้ (จาก ${read} บรรทัด)` : '');
    db.prepare('UPDATE reference_datasets SET feature_count=?, imported_at=?, note=? WHERE id=?').run(count, now, note, datasetId);
    return { id: datasetId, featureCount: count, skipped: unreadable, malformed, duplicates, read, unchanged: false, year: '2565', complete: true };
  }

  function adjacentLandUse(unit, datasetId) {
    return computeAdjacentLandUse(db, unit.geometry, datasetId);
  }

  function computeOfflineZoning(unit, provinceCode = '') {
    const datasets = currentZoningDatasets(provinceCode);
    if (!datasets.length) return null;
    const [south, west, north, east] = bounds(unit.geometry);
    const compare = createAreaComparison(unit.geometry);
    const select = db.prepare(`SELECT feature_id,geometry,properties FROM zoning_features
      WHERE dataset_id=? AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=?`);
    const groups = new Map();
    let serviceUrl = '';
    for (const ds of datasets) {
      serviceUrl = serviceUrl || ds.source_url || '';
      for (const row of select.all(ds.id, west, east, south, north)) {
        let geom, props;
        try { geom = JSON.parse(row.geometry); props = JSON.parse(row.properties); } catch { continue; }
        const area = compare.overlapGeometry(geom);
        if (area < 0.01) continue;
        const useCode = String(props.PL_USE ?? '').trim();
        const planCode = String(props.CB_ID ?? '').trim();
        const key = JSON.stringify([planCode, useCode]);
        const item = groups.get(key) ?? {
          planCode, useCode, planName: ds.title, typeName: useCode ? `รหัสผังเมือง ${useCode} (สำเนาออฟไลน์)` : ds.title,
          blocks: [], zoneIds: [], dataYears: [], area: 0, source: ds.source_url || 'สำเนาผังเมืองในเครื่อง',
          symbol: Array.isArray(props.__fillColor) ? { color: props.__fillColor, style: 'esriSFSSolid' } : null
        };
        const block = String(props.PL_BLOCK ?? '').trim();
        if (block && !item.blocks.includes(block)) item.blocks.push(block);
        // The offline copy keeps the layer's own Year attribute; carrying it through means a
        // unit analysed from the local copy no longer reports "GIS ไม่ระบุปี" when the layer
        // does state one.  It is the year in the data, never the legal effective date.
        const dataYear = String(props.Year ?? '').trim();
        if (/^25\d{2}$/.test(dataYear) && !item.dataYears.includes(dataYear)) item.dataYears.push(dataYear);
        item.zoneIds.push(props.FID ?? row.feature_id);
        item.area += area;
        groups.set(key, item);
      }
    }
    const sorted = [...groups.values()]
      .map(item => ({ ...item, pdfGroup: classifyDptPdfGroup(item.typeName), percent: 100 * item.area / compare.area }))
      .sort((a, b) => b.percent - a.percent);
    return {
      checkedAt: new Date().toISOString(),
      viewer: 'https://landuseplan.dpt.go.th/map/',
      provinceCode: String(provinceCode || ''),
      service: serviceUrl || 'สำเนาผังเมืองออฟไลน์ในเครื่อง',
      offlineFallback: true,
      ...zoningCoverageNote(sorted),
      groups: sorted
    };
  }


  function loadDohOfflineFallback(route, units, selectedId) {
    const provinceCode = db.prepare('SELECT province_code FROM units WHERE id=?').get(selectedId)?.province_code
      || (units.length === 1 ? db.prepare('SELECT province_code FROM units WHERE id=?').get(units[0].id)?.province_code : '');
    if (!provinceCode) return null;
    const row = db.prepare("SELECT geojson, imported_at, source_url FROM reference_datasets WHERE category='road_doh' AND province_code=? ORDER BY id DESC LIMIT 1").get(provinceCode);
    if (!row) return null;
    const fc = JSON.parse(row.geojson);
    const padded = route.padStart(4, '0');
    const number = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
    const records = (fc.features || [])
      .filter(f => String(f.properties?.highway_code ?? '').padStart(4, '0') === padded)
      .map(feature => {
        const p = feature.properties || {};
        const geometry = feature.geometry;
        const lines = geometry?.type === 'LineString' ? [geometry.coordinates]
          : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
        return {
          id: String(feature.id ?? p.gid), gid: p.gid, section: p.road_code, name: p.road_name,
          kmStart: p.km_start, kmEnd: p.km_end, type: p.road_type_name, character: p.character_name,
          surface: p.road_sf_type_name, lanes: number(p.no_lane), laneWidth: number(p.pave_width),
          left: number(p.row_width_left), right: number(p.row_width_right), updated: p.updated_date?.slice(0, 10), lines
        };
      })
      .sort((a, b) => String(a.section).localeCompare(String(b.section)) ||
        String(a.kmStart).localeCompare(String(b.kmStart), 'en', { numeric: true }) || a.gid - b.gid);
    if (!records.length) return null;
    const roadName = new RegExp(`^ทางหลวง(?:แผ่นดิน)?หมายเลข\\s*0*${route}(?![0-9])`, 'u');
    const matches = matchOnlineRoads(records, units.filter(unit =>
      (unit.id === selectedId || roadName.test(unit.name.trim()))
      && db.prepare('SELECT province_code FROM units WHERE id=?').get(unit.id)?.province_code === provinceCode));
    return {
      records, matches, fetchedAt: row.imported_at, offlineFallback: true,
      source: { title: `บัญชีลักษณะผิวทางของทางหลวง ปี ${buddhistYearFromSource(DOHSurfaceLayer) || 'ไม่ระบุ'} (สำเนาออฟไลน์ในเครื่อง)`, url: row.source_url || dohWfs }
    };
  }

  function latestDrrSurfaceInfo(roadCodes = []) {
    const dataset = db.prepare('SELECT id,provider,data_year,source_url,downloaded_at,record_count FROM drr_surface_datasets ORDER BY id DESC LIMIT 1').get();
    if (!dataset) return { dataset: null, byCode: new Map() };
    const normalized = [...new Set(roadCodes.map(c => String(c || '').replace(/\s+/g, '')).filter(Boolean))];
    const byCode = new Map();
    if (!normalized.length) return { dataset, byCode };
    const stmt = db.prepare(`SELECT road_code,budget_year,km_start,km_end,surface_name_en,surface_th,lane_name,lane_no,surveyed_date,updated_date
      FROM drr_surface_records WHERE dataset_id=? AND road_code=? ORDER BY row_index`);
    for (const code of normalized) {
      const rows = stmt.all(dataset.id, code);
      if (rows.length) byCode.set(code, rows);
    }
    return { dataset, byCode };
  }

  function loadDrrOfflineFallback(route, units, selectedId) {
    const row = db.prepare("SELECT geojson, imported_at, source_url FROM reference_datasets WHERE category='road_drr' ORDER BY id DESC LIMIT 1").get();
    if (!row) return null;
    const fc = JSON.parse(row.geojson);
    const km = meters => meters == null || !Number.isFinite(Number(meters)) ? '—'
      : `${Math.trunc(Number(meters) / 1000)}+${String(Math.round(Number(meters)) % 1000).padStart(3, '0')}`;
    const rawRecords = (fc.features || [])
      .filter(f => String(f.properties?.road_code ?? '').replace(/\s+/g, '') === route)
      .map(feature => {
        const a = feature.properties || {};
        const g = feature.geometry;
        const lines = g?.type === 'LineString' ? [g.coordinates]
          : g?.type === 'MultiLineString' ? g.coordinates : (g?.paths || []);
        return {
          id: String(a.OBJECTID ?? feature.id), gid: a.OBJECTID ?? feature.id, section: a.road_code, name: a.route_name,
          kmStartM: drrKmMeters(a.km_start), kmEndM: drrKmMeters(a.km_end),
          kmStart: km(a.km_start), kmEnd: km(a.km_end), type: a.budget_year ? `ทช. ปี ${a.budget_year}` : 'ทช.',
          lanes: Number(a.lane_count) > 0 ? Number(a.lane_count) : null,
          reportedWidth: Number(a.lane_width) > 0 ? Number(a.lane_width) : null,
          lines
        };
      });
    if (!rawRecords.length) return null;
    const { dataset, byCode } = latestDrrSurfaceInfo([route]);
    const records = enrichDrrRecordsWithSurface(rawRecords, { dataset, rows: byCode.get(route) || [] });
    const matches = matchOnlineRoads(records, units.filter(unit => unit.id === selectedId ||
      unit.name.replace(/\s+/g, '').startsWith(`ทางหลวงชนบท${route}`)));
    return {
      records, matches, fetchedAt: row.imported_at, provider: 'drr', offlineFallback: true,
      source: { title: 'โครงข่ายสายทางกรมทางหลวงชนบท (สำเนาออฟไลน์ในเครื่อง)', url: row.source_url || drrLayer },
      surfaceDataset: dataset
    };
  }

  function findLandUseDatasetForUnit(unit, provinceCode = '') {
    const datasets = db.prepare(`SELECT * FROM reference_datasets WHERE category='land_use' ORDER BY id DESC`).all();
    if (!datasets.length) throw Error('ยังไม่มีชุดข้อมูลการใช้ประโยชน์ที่ดิน LDD ในเครื่อง กรุณากดอัปเดตหรือนำเข้าข้อมูล LDD ก่อน');
    const [south, west, north, east] = bounds(unit.geometry);
    const hasOverlap = datasetId => Boolean(db.prepare(`SELECT 1 FROM land_use_features
      WHERE dataset_id=? AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=? LIMIT 1`).get(datasetId, west, east, south, north));
    const prov = String(provinceCode || '').trim();
    const byProvince = prov ? datasets.filter(d => String(d.province_code || '').trim() === prov) : [];
    if (byProvince.length) return byProvince.find(d => hasOverlap(d.id)) || byProvince[0];
    const overlapping = datasets.find(d => {
      const dp = String(d.province_code || '').trim();
      if (prov && dp && dp !== prov) return false;
      return hasOverlap(d.id);
    });
    if (overlapping) return overlapping;
    if (prov) {
      throw Error(`ยังไม่มีชุดข้อมูลการใช้ประโยชน์ที่ดิน (LDD) สำหรับจังหวัดรหัส ${prov} ในเครื่อง กรุณานำเข้า LDD GeoJSON ของจังหวัดนั้นก่อนวิเคราะห์`);
    }
    return datasets[0];
  }

  function analyseLandUse(unit, year) {
    const attrs = roadAttributes.get(JSON.stringify([String(unit.code || '').trim(), String(unit.name || '').trim()]));
    const provinceCode = attrs?.provinceCode || unit.province_code;
    const dataset = findLandUseDatasetForUnit(unit, provinceCode);
    const [south, west, north, east] = bounds(unit.geometry);
    const candidates = db.prepare(`SELECT * FROM land_use_features WHERE dataset_id=? AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=?`)
      .all(dataset.id, west, east, south, north);
    const compare = createAreaComparison(unit.geometry), groups = new Map();
    for (const row of candidates) {
      const geometry = JSON.parse(row.geometry);
      const area = compare.overlapGeometry(geometry);
      if (area < 0.01) continue;
      const key = `${row.use_code}|${row.use_name}`;
      const item = groups.get(key) || { code: row.use_code, name: row.use_name, classCode: row.class_code, area: 0 };
      item.area += area; groups.set(key, item);
    }
    const overlapGroups = [...groups.values()].map(item => ({ ...item, percent: item.area * 100 / compare.area }))
      .sort((a, b) => b.area - a.area);
    const adjacent = adjacentLandUse(unit, dataset.id);
    let suggestion = suggestLandUse(overlapGroups, adjacent);
    const original = db.prepare(`SELECT payload FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original' ORDER BY id LIMIT 1`).get(unit.id);
    const originalPayload = original ? JSON.parse(original.payload) : null;
    const previousUse = originalPayload?.missing ? '' : String(originalPayload?.fields?.LAND_USE || '');
    const zoning = db.prepare('SELECT result FROM zoning_results WHERE unit_id=? AND geometry_version=?').get(unit.id, unit.geometry_version);
    // Route the stored result through withZoningCoverage as well: a result saved by an
    // earlier build has no coverage fields, and reading it raw made factor 2 record
    // coverageTotalPercent: null and coverageExceeds100: false even for a plan that
    // really does add up past 100%.
    const zoningSource = zoning ? withZoningCoverage(JSON.parse(zoning.result)) : computeOfflineZoning(unit, provinceCode || '');
    const zoningGroups = zoningSource?.groups || [];
    const lastOsmRun = db.prepare(`SELECT id,fetched_at,source,source_url,osm_as_of FROM runs
      WHERE unit_id=? AND geometry_version=? AND run_kind='land_use_poi_200' ORDER BY id DESC LIMIT 1`).get(unit.id, unit.geometry_version);
    const nearbyOsm = withPoiCorrections(lastOsmRun ? db.prepare(`SELECT osm_id,poi_code,osm_tag,name,distance_m,lat,lng,osm_updated_at FROM poi_points
      WHERE run_id=? AND distance_m<=200 ORDER BY distance_m`).all(lastOsmRun.id) : []);
    const poiAssessment = supportLandUseWithPoi(suggestion, previousUse, nearbyOsm, Boolean(lastOsmRun));
    suggestion = poiAssessment.suggestion;
    if (previousUse) {
      if (!suggestion.value) {
        suggestion = { ...suggestion, reason: `${suggestion.reason}; ค่าเดิมในไฟล์จังหวัดคือ “${previousUse}” ใช้เทียบประกอบ ไม่ใช่ข้อสรุปปีใหม่` };
      } else if (previousUse !== suggestion.value) {
        suggestion = { ...suggestion, confidence: 'review', reason: `${suggestion.reason}; ค่าเดิมในไฟล์จังหวัดคือ “${previousUse}” (ต่างจากข้อเสนอ)` };
      }
    }
    const evidence = { ldd: { datasetId: dataset.id, title: dataset.title, version: dataset.version_label, sourceUrl: dataset.source_url, importedAt: dataset.imported_at, groups: overlapGroups, adjacent },
      zoning: zoningGroups,
      zoningCoverage: zoningSource ? {
        checkedAt: zoningSource.checkedAt || null,
        offlineFallback: Boolean(zoningSource.offlineFallback),
        coverageTotalPercent: zoningSource.coverageTotalPercent ?? null,
        coverageExceeds100: Boolean(zoningSource.coverageExceeds100),
        coverageYears: zoningSource.coverageYears || [],
        coverageNote: zoningSource.coverageNote || ''
      } : null,
      suggestion,
      poiSupport: poiAssessment.support,
      nearbyOsm: { runId: lastOsmRun?.id || null, fetchedAt: lastOsmRun?.fetched_at || null,
        asOf: lastOsmRun?.osm_as_of || null, sourceUrl: lastOsmRun?.source_url || null,
        note: 'จุด OSM ชุดข้อ 2 ภายใน 200 เมตรจากขอบหน่วยเป็นหลักฐานช่วยเสนอประเภท แยกจากยอดข้อ 7 และไม่ใช่ตัวแทนสัดส่วนพื้นที่หรือผลยืนยัน', places: nearbyOsm },
      // Tell the reviewer why "ค่าเดิม" is empty rather than leaving the cell blank.
      previousUseMissing: Boolean(originalPayload?.missing),
      previousUseNote: originalPayload?.missing ? 'ไม่พบหน่วยนี้ในชั้นข้อมูลจังหวัด road.geojson จึงไม่มีค่าเดิมให้เทียบ' : '' };
    const prior = db.prepare('SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
    const sameGeometry = prior?.geometry_version === unit.geometry_version;
    const priorReview = sameGeometry && prior?.evidence ? JSON.parse(prior.evidence)?.review : null;
    if (priorReview) evidence.review = priorReview;
    transact(db, () => {
      if (prior && !sameGeometry) db.prepare(`INSERT INTO assessment_revisions
        (unit_id,factor,assessment_year,geometry_version,archived_at,assessment_json) VALUES(?,?,?,?,?,?)`)
        .run(unit.id, 2, year, prior.geometry_version, new Date().toISOString(), JSON.stringify(prior));
      db.prepare(`INSERT INTO unit_landuse_assessments(unit_id,assessment_year,geometry_version,previous_use,suggested_use,selected_use,status,evidence,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(unit_id,assessment_year) DO UPDATE SET geometry_version=excluded.geometry_version,
        previous_use=excluded.previous_use,suggested_use=excluded.suggested_use,selected_use=excluded.selected_use,
        status=excluded.status,evidence=excluded.evidence,updated_at=excluded.updated_at`)
        .run(unit.id, year, unit.geometry_version, previousUse, suggestion.value, sameGeometry ? prior.selected_use : '',
          sameGeometry ? prior.status : 'suggested', JSON.stringify(evidence), new Date().toISOString());
    });
    return db.prepare('SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
  }

  function confirmLandUseAssessment(unit, year, body) {
    const selectedUse = String(body.selectedUse ?? '').trim();
    const reviewer = String(body.reviewer ?? '').trim();
    const reason = String(body.reason ?? body.note ?? '').trim();
    if (!selectedUse || !reviewer || !reason) {
      throw Error('ระบุประเภทการใช้ประโยชน์ที่ผู้ตรวจยืนยัน ชื่อผู้ตรวจ และเหตุผลประกอบ');
    }
    let current = db.prepare('SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
    if (!current || current.geometry_version !== unit.geometry_version) {
      try { current = analyseLandUse(unit, year); }
      catch {
        const original = db.prepare(`SELECT payload FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original' ORDER BY id LIMIT 1`).get(unit.id);
        const originalPayload = original ? JSON.parse(original.payload) : null;
        const previousUse = originalPayload?.missing ? '' : String(originalPayload?.fields?.LAND_USE || '');
        const now = new Date().toISOString();
        db.prepare(`INSERT INTO unit_landuse_assessments(unit_id,assessment_year,geometry_version,previous_use,suggested_use,selected_use,status,evidence,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(unit_id,assessment_year) DO UPDATE SET geometry_version=excluded.geometry_version,
          previous_use=excluded.previous_use,selected_use=excluded.selected_use,status=excluded.status,evidence=excluded.evidence,updated_at=excluded.updated_at`)
          .run(unit.id, year, unit.geometry_version, previousUse, '', selectedUse, 'reviewed',
            JSON.stringify({ previousUseMissing: Boolean(originalPayload?.missing) }), now);
        current = db.prepare('SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
      }
    }
    const now = new Date().toISOString();
    const evidence = current.evidence ? JSON.parse(current.evidence) : {};
    evidence.review = { reviewer, reason, reviewedAt: now };
    transact(db, () => {
      if (current.selected_use && current.selected_use !== selectedUse) db.prepare(`INSERT INTO assessment_revisions
        (unit_id,factor,assessment_year,geometry_version,archived_at,assessment_json) VALUES(?,?,?,?,?,?)`)
        .run(unit.id, 2, year, current.geometry_version, now, JSON.stringify(current));
      db.prepare(`UPDATE unit_landuse_assessments SET selected_use=?, status='reviewed', evidence=?, updated_at=? WHERE unit_id=? AND assessment_year=?`)
        .run(selectedUse, JSON.stringify(evidence), now, unit.id, year);
    });
    return db.prepare('SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
  }

  function analyseAccess(unit, year) {
    const original = db.prepare(`SELECT payload FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original' ORDER BY id LIMIT 1`).get(unit.id);
    const fields = original ? JSON.parse(original.payload)?.fields || {} : {};
    // The provincial fields describe the owner and geometry; none is a verified
    // factor-1 main/secondary/soi classification.
    const previousType = '';
    const { route, drrCode } = extractOfficialRouteInfo(unit.name);
    const [south, west, north, east] = bounds(unit.geometry, 50);
    const official = [];
    for (const category of ['road_doh', 'road_drr']) {
      const dataset = db.prepare('SELECT * FROM reference_datasets WHERE category=? ORDER BY id DESC').all(category)
        .find(row => {
          if (unit.province_code && row.province_code && row.province_code !== unit.province_code) return false;
          const match = String(row.note || '').match(/ขอบเขต\s+(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/u);
          if (!match) return true; // legacy dataset without a recorded envelope
          const [left, bottom, right, top] = match.slice(1).map(Number);
          const midLng = (west + east) / 2, midLat = (south + north) / 2;
          return midLng >= left && midLng <= right && midLat >= bottom && midLat <= top;
        });
      if (!dataset) continue;
      const matches = [];
      for (const feature of JSON.parse(dataset.geojson).features || []) {
        const p = feature.properties || {};
        const lines = feature.geometry?.type === 'LineString' ? [feature.geometry.coordinates]
          : feature.geometry?.type === 'MultiLineString' ? feature.geometry.coordinates : [];
        const insideM = lines.reduce((sum, line) => {
          if (!Array.isArray(line) || !line.length) return sum;
          let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
          for (const [lng, lat] of line) {
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
          }
          if (minLng > east || maxLng < west || minLat > north || maxLat < south) return sum;
          return sum + lineDistanceToUnit(line, unit.geometry).insideMeters;
        }, 0);
        if (insideM < 10) continue;
        const code = category === 'road_doh' ? String(p.highway_code || '').replace(/^0+/, '') : String(p.road_code || '');
        const cleanCode = code.replace(/\s+/g, '');
        const codeMatch = category === 'road_doh' ? Boolean(route && route === code) : Boolean(drrCode && drrCode === cleanCode);
        const numPos = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
        const rowLeft = category === 'road_doh' ? numPos(p.row_width_left) : null;
        const rowRight = category === 'road_doh' ? numPos(p.row_width_right) : null;
        const lanes = category === 'road_doh' ? numPos(p.no_lane) : numPos(p.lane_count);
        const laneWidth = category === 'road_doh' ? numPos(p.pave_width) : numPos(p.lane_width);
        const carriagewayM = category === 'road_doh'
          ? (laneWidth != null && lanes != null ? Number((laneWidth * lanes).toFixed(2)) : laneWidth)
          : null;
        const rightOfWayM = rowLeft != null && rowRight != null ? Number((rowLeft + rowRight).toFixed(2)) : null;
        matches.push({ id: String(p.gid ?? p.OBJECTID ?? feature.id ?? ''), code, name: String(p.highway_name || p.route_name || ''),
          segment: String(p.road_name || ''), controlSection: String(p.road_code || ''),
          kmStart: String(p.km_start ?? ''), kmEnd: String(p.km_end ?? ''), insideM: Math.round(insideM), codeMatch,
          owner: category === 'road_doh' ? 'กรมทางหลวง' : 'กรมทางหลวงชนบท',
          roadType: String(p.road_type_name || ''),
          surface: String(p.road_sf_type_name || ''),
          lanes, laneWidth, carriagewayM, rowLeft, rowRight, rightOfWayM,
          ...(category === 'road_drr' ? {
            widthNote: laneWidth != null
              ? 'ฟิลด์ lane_width ของ ทช. ในพจนานุกรมเรียกว่า "ความกว้างเลนจราจร" แต่ค่าจริงหลายสายบันทึกเป็นความกว้างผิวจราจรรวม (เช่น 7 ม. สำหรับ 2 ช่อง) จึงไม่คูณจำนวนช่องอัตโนมัติ'
              : '',
            rowNote: 'บริการเปิดสาธารณะของ ทช. ไม่มีข้อมูลความกว้างเขตทาง (อยู่ใน DRR WEB ROW เฉพาะเจ้าหน้าที่) — ตรวจจากระวาง/เอกสารแขวง ทช.'
          } : {}),
          sourceUpdatedAt: Number.isFinite(Number(p.updated_date)) && Number(p.updated_date) > 1e12
            ? new Date(Number(p.updated_date)).toISOString() : String(p.updated_date || ''),
          sourceSurveyDate: String(p.survey_date || '') });
      }
      matches.sort((a, b) => Number(b.codeMatch) - Number(a.codeMatch) || b.insideM - a.insideM);
      const topMatches = matches.slice(0, 12);
      if (category === 'road_drr' && topMatches.length) {
        const { dataset: surfaceDs, byCode } = latestDrrSurfaceInfo(topMatches.map(m => m.code));
        if (surfaceDs) {
          for (const m of topMatches) {
            const matched = matchDrrSurfaceSegments(byCode.get(String(m.code || '').replace(/\s+/g, '')), m.kmStart, m.kmEnd);
            if (!matched) continue;
            if (!m.surface) m.surface = matched.surface;
            m.surfaceNote = `${matched.matchLevel} · ผิวทาง ทช. ปีงบประมาณตาม CSV ${surfaceDs.data_year}`;
            m.surfaceSource = surfaceDs.source_url;
          }
        }
      }
      official.push({ category, datasetId: dataset.id, title: dataset.title, sourceUrl: dataset.source_url,
        importedAt: dataset.imported_at, version: dataset.version_label, matches: topMatches, totalMatches: matches.length });
    }
    const osmRun = db.prepare(`SELECT id,fetched_at,source_url,osm_as_of FROM runs
      WHERE unit_id=? AND geometry_version=? AND run_kind IN ('osm_candidates','osm_roads_only') ORDER BY id DESC LIMIT 1`).get(unit.id, unit.geometry_version);
    const osmRoads = osmRun ? db.prepare(`SELECT osm_id,name,road_ref,highway_tag,lanes,oneway,maxspeed,bus_routes,inside_m,line_distance_m,name_matched FROM osm_roads
      WHERE run_id=? AND (inside_m>=10 OR line_distance_m<=30) ORDER BY name_matched DESC,inside_m DESC LIMIT 12`).all(osmRun.id) : [];

    // Extra DOH / transferred local road / official AADT GPS datasets stored locally
    const findCoveringDataset = cat => db.prepare('SELECT * FROM reference_datasets WHERE category=? ORDER BY id DESC').all(cat)
      .find(row => {
        if (unit.province_code && row.province_code && row.province_code !== unit.province_code) return false;
        const match = String(row.note || '').match(/ขอบเขต\s+(-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)/u);
        if (!match) return true;
        const [left, bottom, right, top] = match.slice(1).map(Number);
        const midLng = (west + east) / 2, midLat = (south + north) / 2;
        return midLng >= left && midLng <= right && midLat >= bottom && midLat <= top;
      });
    const measureLinesInside = feature => {
      const lines = feature.geometry?.type === 'LineString' ? [feature.geometry.coordinates]
        : feature.geometry?.type === 'MultiLineString' ? feature.geometry.coordinates : [];
      return lines.reduce((sum, line) => {
        if (!Array.isArray(line) || !line.length) return sum;
        let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
        for (const [lng, lat] of line) {
          if (lng < minLng) minLng = lng; if (lng > maxLng) maxLng = lng;
          if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
        }
        if (minLng > east || maxLng < west || minLat > north || maxLat < south) return sum;
        return sum + lineDistanceToUnit(line, unit.geometry).insideMeters;
      }, 0);
    };
    const hierarchyDs = findCoveringDataset('road_doh_hierarchy');
    const officialHierarchy = [];
    if (hierarchyDs) {
      for (const f of JSON.parse(hierarchyDs.geojson).features || []) {
        const insideM = measureLinesInside(f);
        if (insideM < 10) continue;
        const p = f.properties || {};
        officialHierarchy.push({
          id: String(p.gid ?? f.id ?? ''),
          code: String(p.highway_code || '').replace(/^0+/, ''),
          controlSection: String(p.road_code || ''),
          linkRole: String(p.link_role || ''),
          hierarchyName: String(p.hierarchy_name || ''),
          kmStart: String(p.km_start || ''),
          kmEnd: String(p.km_end || ''),
          insideM: Math.round(insideM)
        });
      }
      officialHierarchy.sort((a, b) => b.insideM - a.insideM);
    }
    const transferDs = findCoveringDataset('road_local_transfer');
    const localTransfer = [];
    if (transferDs) {
      for (const f of JSON.parse(transferDs.geojson).features || []) {
        const insideM = measureLinesInside(f);
        if (insideM < 10) continue;
        const p = f.properties || {};
        const lanes = Number.isFinite(Number(p.lane_count)) && Number(p.lane_count) > 0 ? Number(p.lane_count) : null;
        localTransfer.push({
          id: String(p.gid ?? f.id ?? ''),
          assignName: String(p.road_assign_name || ''),
          bureau: String(p.bureau_name || ''),
          subbureau: String(p.subbureau || ''),
          surface: String(p.road_sf_type_name || ''),
          lanes,
          shoulderWidth: Number.isFinite(Number(p.shoulder_width)) && Number(p.shoulder_width) > 0 ? Number(p.shoulder_width) : null,
          kmStart: String(p.km_start || ''),
          kmEnd: String(p.km_end || ''),
          insideM: Math.round(insideM)
        });
      }
      localTransfer.sort((a, b) => b.insideM - a.insideM);
    }
    const aadtPntDs = findCoveringDataset('traffic_doh_points');
    const officialTrafficPoints = [];
    if (aadtPntDs) {
      for (const f of JSON.parse(aadtPntDs.geojson).features || []) {
        const p = f.properties || {};
        const lng = Number(f.geometry?.coordinates?.[0] ?? p.longitude);
        const lat = Number(f.geometry?.coordinates?.[1] ?? p.latitude);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        const pCode = String(p.highway_code || '').replace(/^0+/, '');
        const nearBox = lng >= west - 0.01 && lng <= east + 0.01 && lat >= south - 0.01 && lat <= north + 0.01;
        if (!((route && route === pCode) || nearBox)) continue;
        const aadt = Number(p.vehcat_aadt_all);
        if (!Number.isFinite(aadt)) continue;
        officialTrafficPoints.push({
          stationId: p.station_id ?? '',
          stationType: String(p.station_type || ''),
          roadCode: pCode,
          controlSection: String(p.road_code || ''),
          roadName: String(p.road_name || p.highway_name || ''),
          km: String(p.km || ''),
          lanes: Number.isFinite(Number(p.lane_count)) && Number(p.lane_count) > 0 ? Number(p.lane_count) : null,
          aadt,
          dataYear: String(p.traffic_year ? Number(p.traffic_year) + 543 : ''),
          lng, lat,
          sourceUrl: aadtPntDs.source_url
        });
      }
    }

    const junctionDs = findCoveringDataset('road_doh_junctions');
    const officialJunctions = [];
    if (junctionDs) {
      for (const f of JSON.parse(junctionDs.geojson).features || []) {
        const p = f.properties || {};
        const lng = Number(f.geometry?.coordinates?.[0] ?? p.longitude);
        const lat = Number(f.geometry?.coordinates?.[1] ?? p.latitude);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        if (lng < west - 0.002 || lng > east + 0.002 || lat < south - 0.002 || lat > north + 0.002) continue;
        const distanceM = distanceToUnit(lng, lat, unit.geometry);
        if (distanceM > 180) continue;
        officialJunctions.push({
          id: String(p.gid ?? f.id ?? ''),
          highwayCode: String(p.highway_code || '').replace(/^0+/, ''),
          roadCode: String(p.road_code || ''),
          roadName: String(p.road_name || p.highway_name || ''),
          junctionName: String(p.junction_name_t || ''),
          featureType: String(p.feature_type_name || ''),
          intersectType: String(p.intersect_type_name || p.junction_type_name || ''),
          roadCode2: String(p.road_code2 || ''),
          rowDoh: String(p.row || ''),
          rowOther: String(p.row2 || ''),
          km: String(p.km || ''),
          distanceM: Math.round(distanceM),
          lng, lat
        });
      }
      officialJunctions.sort((a, b) => a.distanceM - b.distanceM);
    }

    const medianDs = findCoveringDataset('road_doh_medians');
    const officialMedians = [];
    if (medianDs) {
      for (const f of JSON.parse(medianDs.geojson).features || []) {
        const insideM = measureLinesInside(f);
        if (insideM < 5) continue;
        const p = f.properties || {};
        officialMedians.push({
          id: String(p.gid ?? f.id ?? ''),
          code: String(p.highway_code || '').replace(/^0+/, ''),
          dividedName: String(p.divided_name || ''),
          medianType: String(p.median_type_name || ''),
          width: Number.isFinite(Number(p.width)) && Number(p.width) > 0 ? Number(p.width) : null,
          insideM: Math.round(insideM)
        });
      }
      officialMedians.sort((a, b) => b.insideM - a.insideM);
    }

    const sidewalkDs = findCoveringDataset('road_doh_sidewalks');
    const officialSidewalks = [];
    if (sidewalkDs) {
      for (const f of JSON.parse(sidewalkDs.geojson).features || []) {
        const insideM = measureLinesInside(f);
        if (insideM < 5) continue;
        const p = f.properties || {};
        officialSidewalks.push({
          id: String(p.gid ?? f.id ?? ''),
          code: String(p.highway_code || '').replace(/^0+/, ''),
          direction: String(p.position_direction_name || ''),
          material: String(p.sidewalk_material_name || ''),
          width: Number.isFinite(Number(p.width)) && Number(p.width) > 0 ? Number(p.width) : null,
          insideM: Math.round(insideM)
        });
      }
      officialSidewalks.sort((a, b) => b.insideM - a.insideM);
    }

    const roadsideDs = findCoveringDataset('road_doh_roadside');
    const officialRoadside = [];
    if (roadsideDs) {
      for (const f of JSON.parse(roadsideDs.geojson).features || []) {
        const insideM = measureLinesInside(f);
        const p = f.properties || {};
        const pCode = String(p.highway_code || '').replace(/^0+/, '');
        if (!(insideM >= 5 || (route && pCode === route && insideM > 0))) continue;
        const rowW = Number(p.row_width);
        const rampW = Number(p.ramp_width);
        officialRoadside.push({
          id: String(p.gid ?? f.id ?? ''),
          highwayCode: pCode,
          roadCode: String(p.road_code || ''),
          roadName: String(p.road_name || p.highway_name || ''),
          kmStart: String(p.km_start || ''),
          kmEnd: String(p.km_end || ''),
          direction: String(p.position_direction_name || ''),
          rowWidth: Number.isFinite(rowW) && rowW > 0 ? rowW : null,
          rampWidth: Number.isFinite(rampW) && rampW > 0 ? rampW : null,
          insideM: Math.round(insideM),
          sourceUrl: roadsideDs.source_url || '',
          version: roadsideDs.version_label || '',
          importedAt: roadsideDs.imported_at || ''
        });
      }
      officialRoadside.sort((a, b) => b.insideM - a.insideM);
    }

    const drainageDs = findCoveringDataset('road_doh_drainage');
    const officialDrainage = [];
    if (drainageDs) {
      for (const f of JSON.parse(drainageDs.geojson).features || []) {
        const insideM = measureLinesInside(f);
        if (insideM < 5) continue;
        const p = f.properties || {};
        const dist = Number(p.distance);
        const w = Number(p.width);
        officialDrainage.push({
          id: String(p.gid ?? f.id ?? ''),
          highwayCode: String(p.highway_code || '').replace(/^0+/, ''),
          roadName: String(p.road_name || p.highway_name || ''),
          kmStart: String(p.km_start || ''),
          kmEnd: String(p.km_end || ''),
          drainageType: String(p.drainage_type_name || ''),
          position: String(p.position_name || ''),
          distance: Number.isFinite(dist) && dist > 0 ? dist : null,
          width: Number.isFinite(w) && w > 0 ? w : null,
          insideM: Math.round(insideM)
        });
      }
      officialDrainage.sort((a, b) => b.insideM - a.insideM);
    }

    const dohMatch = official.find(x => x.category === 'road_doh')?.matches.find(x => x.codeMatch);
    const drrMatch = official.find(x => x.category === 'road_drr')?.matches.find(x => x.codeMatch);
    const trafficSources = db.prepare(`SELECT id,provider,data_year,source_url,downloaded_at FROM traffic_datasets
      WHERE id IN (SELECT MAX(id) FROM traffic_datasets GROUP BY provider) ORDER BY provider`).all();
    const dohDatasetId = official.find(x => x.category === 'road_doh')?.datasetId;
    const dohTrafficGeometry = dohDatasetId ? JSON.parse(db.prepare('SELECT geojson FROM reference_datasets WHERE id=?').get(dohDatasetId).geojson).features : [];
    const trafficRows = [];
    for (const pt of officialTrafficPoints) {
      trafficRows.push({
        provider: 'กรมทางหลวง (จุด GPS ทางการ)',
        roadCode: pt.roadCode,
        roadName: `${pt.roadName} · สถานี ${pt.stationId || '—'}`.trim(),
        aadt: pt.aadt,
        raw: pt,
        surveyPoint: {
          lng: pt.lng, lat: pt.lat, method: 'official_gps',
          km: pt.km, stationId: pt.stationId,
          note: `พิกัด GPS สถานีนับรถทางการ ทล. (${pt.stationType || 'WFS'})`
        },
        matchLevel: `พิกัดจุดนับรถทางการ GPS · ตอน ${pt.controlSection || '—'} · กม. ${pt.km || '—'}${pt.lanes ? ` · ${pt.lanes} ช่อง` : ''}`,
        sourceUrl: pt.sourceUrl,
        dataYear: pt.dataYear || '2568',
        downloadedAt: aadtPntDs.imported_at
      });
    }
    for (const source of trafficSources) {
      if (source.provider === 'กรมทางหลวงชนบท' && drrCode) {
        const records = db.prepare(`SELECT road_code,road_name,aadt,raw_json FROM traffic_records
          WHERE dataset_id=? AND road_code=? ORDER BY row_index`).all(source.id, drrCode);
        for (const record of records) trafficRows.push({ provider: source.provider, roadCode: record.road_code,
          roadName: record.road_name, aadt: record.aadt, raw: JSON.parse(record.raw_json),
          matchLevel: 'รหัสสายทางตรงกัน', sourceUrl: source.source_url, dataYear: source.data_year, downloadedAt: source.downloaded_at });
      }
      if (source.provider === 'กรมทางหลวง' && route) {
        const matchedDohSegments = (official.find(x => x.category === 'road_doh')?.matches || [])
          .filter(x => x.codeMatch && /^\d+$/.test(String(x.controlSection || '').trim()));
        const sections = new Set(matchedDohSegments.map(x => String(Number(x.controlSection))));
        const records = db.prepare(`SELECT road_code,road_name,aadt,raw_json FROM traffic_records
          WHERE dataset_id=? AND road_code=? ORDER BY row_index`).all(source.id, route);
        for (const record of records) {
          const raw = JSON.parse(record.raw_json);
          const rawSection = String(raw['ตอนควบคุม'] || '').trim();
          const hasSectionKey = /^\d+$/.test(rawSection);
          if (sections.size && (!hasSectionKey || !sections.has(String(Number(rawSection))))) continue;
          const sampleKm = roadKilometerMeters(raw['จุดสำรวจ']);
          const sameSectionSegments = hasSectionKey
            ? matchedDohSegments.filter(x => String(Number(x.controlSection)) === String(Number(rawSection)))
            : [];
          const withinSegment = sampleKm != null && sameSectionSegments.some(segment => {
            const start = roadKilometerMeters(segment.kmStart), end = roadKilometerMeters(segment.kmEnd);
            return start != null && end != null && sampleKm >= Math.min(start, end) && sampleKm <= Math.max(start, end);
          });
          const knownSegmentRange = sameSectionSegments.some(segment =>
            roadKilometerMeters(segment.kmStart) != null && roadKilometerMeters(segment.kmEnd) != null);
          const sampleNote = !sections.size ? 'รหัสสายทางตรงกัน (ยังไม่มีตอนควบคุมจากชั้นแนวทาง ทล. มาเทียบช่วง กม.)'
            : withinSegment ? 'กม.จุดสำรวจอยู่ในระเบียนทางที่ซ้อนหน่วย'
            : sampleKm != null && knownSegmentRange ? 'กม.จุดสำรวจอยู่นอกระเบียนทางที่ซ้อนหน่วย'
            : 'ยังเทียบ กม.จุดสำรวจกับระเบียนทางไม่ได้';
          trafficRows.push({ provider: source.provider, roadCode: record.road_code,
            roadName: record.road_name, aadt: record.aadt, raw,
            surveyPoint: estimateTrafficPoint(dohTrafficGeometry, route, rawSection, sampleKm),
            matchLevel: `${sections.size ? 'สายและตอนควบคุมตรงกัน' : 'สายทางตรงกัน'} · จุดสำรวจ กม. ${raw['จุดสำรวจ'] || 'ไม่ระบุ'} · ${sampleNote}`,
            sourceUrl: source.source_url, dataYear: source.data_year, downloadedAt: source.downloaded_at });
        }
      }
    }
    const registerDocs = db.prepare(`SELECT provider,road_code,segment,km_start,km_end,surface,carriageway_m,right_of_way_m,source,source_date,source_url,verify_status
      FROM road_register WHERE unit_id=? ORDER BY id DESC LIMIT 12`).all(unit.id);
    const crossRoles = [...new Set(osmRoads.filter(r => !r.name_matched && r.highway_tag).map(r => r.highway_tag))];
    const matchedOsmBus = [...new Set(osmRoads.flatMap(r => String(r.bus_routes || '').split(',').map(s => s.trim()).filter(Boolean)))];
    const matchedOsmRoles = [...new Set(osmRoads.filter(r => r.name_matched && r.highway_tag).map(r => r.highway_tag))];
    const osmRoadContext = osmRoads.length ? {
      matchedRoles: matchedOsmRoles,
      crossRoles,
      busRoutes: matchedOsmBus
    } : null;
    let suggestion = { value: '', confidence: 'insufficient', reason: 'ยังไม่มีหลักฐานแนวทางและบทบาทการสัญจรที่พอเสนอประเภทตามคู่มือ' };
    if (dohMatch) suggestion = { value: 'ถนนหลัก', confidence: 'review',
      reason: `รหัส ทล.${dohMatch.code} ตรงชื่อหน่วยและแนวกรมทางหลวงซ้อน ${dohMatch.insideM} ม.${officialHierarchy[0] ? ` (${officialHierarchy[0].linkRole}: ${officialHierarchy[0].hierarchyName})` : ''}; คู่มือระบุทางหลวงแผ่นดินเป็นตัวอย่างถนนหลัก ต้องตรวจการเข้าออกจริง ณ วันสำรวจ` };
    else if (drrMatch) suggestion = { value: '', confidence: 'review',
      reason: `พบแนว ทช.${drrMatch.code} ตรงรหัสและซ้อน ${drrMatch.insideM} ม. แต่คู่มือไม่ได้กำหนดว่า ทช. ทุกสายเป็นถนนรอง ต้องดูบทบาทในโครงข่ายจริง` };
    else if (localTransfer.length) suggestion = { value: '', confidence: 'review',
      reason: `พบข้อมูลทางหลวงถ่ายโอนให้ ${localTransfer[0].subbureau || localTransfer[0].bureau || 'อปท.'} (${localTransfer[0].assignName || 'ทถ.'}) ซ้อน ${localTransfer[0].insideM} ม.; ตรวจบทบาทการเข้าออกจริง ณ วันสำรวจ` };
    else if (registerDocs.length) suggestion = { value: '', confidence: 'review',
      reason: `มีเอกสารทะเบียนทางที่บันทึกไว้ ${registerDocs.length} รายการ (${registerDocs[0].source || 'ไม่ระบุแหล่ง'}); ให้ผู้ตรวจพิจารณาบทบาทการสัญจรและทางเข้าออก ณ วันสำรวจ` };
    const originalAttrs = roadAttributes.get(JSON.stringify([String(unit.code ?? '').trim(), String(unit.name ?? '').trim()]))
      ?? snapshotToRoadAttributes(original ? JSON.parse(original.payload) : null);
    const evidence = { official, officialHierarchy: officialHierarchy.slice(0, 6), localTransfer: localTransfer.slice(0, 8),
      officialJunctions: officialJunctions.slice(0, 8), officialMedians: officialMedians.slice(0, 6), officialSidewalks: officialSidewalks.slice(0, 6),
      officialRoadside: officialRoadside.slice(0, 8), officialDrainage: officialDrainage.slice(0, 6),
      register: registerDocs, osm: { runId: osmRun?.id || null, fetchedAt: osmRun?.fetched_at || null,
      asOf: osmRun?.osm_as_of || null, sourceUrl: osmRun?.source_url || null, roads: osmRoads, context: osmRoadContext },
      traffic: { sources: trafficSources, unit: 'คัน/วัน (AADT)', rows: trafficRows,
        note: 'AADT ทล. แบบจุด GPS มาจาก WFS ทางการ ทล.; ส่วนค่าจาก CSV เป็นจุดตาม กม.และตอนควบคุม ไม่ใช่เกณฑ์ตัดสินถนนหลัก/รองโดยอัตโนมัติ' },
      original: { source: catalogSource, fields: { STREET_COD: fields.STREET_COD || '', STREET_NAM: fields.STREET_NAM || '',
        STREET_NO: originalAttrs?.streetNo ?? fields.STREET_NO ?? '', STREET_DEP: fields.STREET_DEP || '' },
        note: 'เก็บ STREET_NO เป็นค่าดิบ รอเอกสารนิยามฟิลด์; STREET_DEP ไม่ใช่ประเภทถนนหลัก/รองตามปัจจัย 1' }, suggestion };
    const prior = db.prepare('SELECT * FROM unit_access_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
    const sameGeometry = prior?.geometry_version === unit.geometry_version;
    const priorReview = sameGeometry && prior?.evidence ? JSON.parse(prior.evidence)?.review : null;
    if (priorReview) evidence.review = priorReview;
    transact(db, () => {
      if (prior && !sameGeometry) db.prepare(`INSERT INTO assessment_revisions
        (unit_id,factor,assessment_year,geometry_version,archived_at,assessment_json) VALUES(?,?,?,?,?,?)`)
        .run(unit.id, 1, year, prior.geometry_version, new Date().toISOString(), JSON.stringify(prior));
      db.prepare(`INSERT INTO unit_access_assessments(unit_id,assessment_year,geometry_version,previous_type,suggested_type,selected_type,status,evidence,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(unit_id,assessment_year) DO UPDATE SET geometry_version=excluded.geometry_version,
        previous_type=excluded.previous_type,suggested_type=excluded.suggested_type,selected_type=excluded.selected_type,
        status=excluded.status,evidence=excluded.evidence,updated_at=excluded.updated_at`)
        .run(unit.id, year, unit.geometry_version, previousType, suggestion.value, sameGeometry ? prior.selected_type : '',
          sameGeometry ? prior.status : 'suggested', JSON.stringify(evidence), new Date().toISOString());
    });
    return db.prepare('SELECT * FROM unit_access_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
  }

  const assessmentReviewTargets = {
    access: { table: 'unit_access_assessments', column: 'selected_type', factor: 1 },
    land_use: { table: 'unit_landuse_assessments', column: 'selected_use', factor: 2 }
  };

  function clearAssessmentReview(kind, unit, year) {
    const target = assessmentReviewTargets[kind];
    if (!target) throw Error('ไม่รู้จักประเภทผลการประเมิน');
    const current = db.prepare(`SELECT * FROM ${target.table} WHERE unit_id=? AND assessment_year=?`).get(unit.id, year);
    if (!current) throw Error('ยังไม่มีผลการประเมินของหน่วยนี้');
    const now = new Date().toISOString();
    const evidence = current.evidence ? JSON.parse(current.evidence) : {};
    if (current.status === 'reviewed' || evidence.review) {
      transact(db, () => {
        db.prepare(`INSERT INTO assessment_revisions
          (unit_id,factor,assessment_year,geometry_version,archived_at,assessment_json) VALUES(?,?,?,?,?,?)`)
          .run(unit.id, target.factor, current.assessment_year, current.geometry_version, now, JSON.stringify(current));
        delete evidence.review;
        db.prepare(`UPDATE ${target.table} SET ${target.column}='', status='suggested', evidence=?, updated_at=? WHERE unit_id=? AND assessment_year=?`)
          .run(JSON.stringify(evidence), now, unit.id, current.assessment_year);
      });
    }
    return db.prepare(`SELECT * FROM ${target.table} WHERE unit_id=? AND assessment_year=?`).get(unit.id, current.assessment_year);
  }

  function confirmAccessAssessment(unit, year, body) {
    const selectedType = String(body.selectedType ?? '').trim();
    const reviewer = String(body.reviewer ?? '').trim();
    const reason = String(body.reason ?? body.note ?? '').trim();
    if (!selectedType || !reviewer || !reason) {
      throw Error('ระบุประเภทหน่วยที่ดินที่ผู้ตรวจยืนยัน ชื่อผู้ตรวจ และเหตุผลประกอบ');
    }
    let current = db.prepare('SELECT * FROM unit_access_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
    if (!current || current.geometry_version !== unit.geometry_version) {
      current = analyseAccess(unit, year);
    }
    const now = new Date().toISOString();
    const evidence = current.evidence ? JSON.parse(current.evidence) : {};
    evidence.review = { reviewer, reason, reviewedAt: now };
    transact(db, () => {
      if (current.selected_type && current.selected_type !== selectedType) db.prepare(`INSERT INTO assessment_revisions
        (unit_id,factor,assessment_year,geometry_version,archived_at,assessment_json) VALUES(?,?,?,?,?,?)`)
        .run(unit.id, 1, year, current.geometry_version, now, JSON.stringify(current));
      db.prepare(`UPDATE unit_access_assessments SET selected_type=?, status='reviewed', evidence=?, updated_at=? WHERE unit_id=? AND assessment_year=?`)
        .run(selectedType, JSON.stringify(evidence), now, unit.id, year);
    });
    return db.prepare('SELECT * FROM unit_access_assessments WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
  }

  async function updateDrrTraffic() {
    const response = await fetch(drrTrafficCsv, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error(`ข้อมูลจราจร ทช. ตอบ HTTP ${response.status}`);
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer());
    const hash = createHash('sha256').update(raw).digest('hex');
    const existing = db.prepare('SELECT id,record_count,data_year FROM traffic_datasets WHERE content_hash=?').get(hash);
    if (existing) return { id: existing.id, recordCount: existing.record_count, dataYear: existing.data_year, unchanged: true };
    const [rawHeader, ...rows] = parseCsvRows(raw);
    const header = rawHeader?.map(value => value.replace(/^\uFEFF/, '').trim());
    const required = ['budget_year','road_code','road_name','sum_AADT'];
    if (!header || required.some(field => !header.includes(field))) throw Error('คอลัมน์ CSV ปริมาณจราจร ทช. ไม่ครบ');
    const records = rows.map((cells, index) => {
      if (cells.length !== header.length) throw Error(`CSV ปริมาณจราจรแถว ${index + 2} มีจำนวนคอลัมน์ไม่ถูกต้อง`);
      const item = Object.fromEntries(header.map((name, position) => [name, cells[position]]));
      const year = String(item.budget_year || '').trim(), roadCode = String(item.road_code || '').trim();
      const aadt = Number(item.sum_AADT);
      if (!/^25\d{2}$/.test(year) || !roadCode || !Number.isFinite(aadt) || aadt < 0) throw Error(`CSV ปริมาณจราจรแถว ${index + 2} มีค่าที่ใช้ไม่ได้`);
      return { year, roadCode, roadName: String(item.road_name || '').trim(), aadt, raw: item };
    });
    if (!records.length) throw Error('CSV ปริมาณจราจร ทช. ไม่มีข้อมูล');
    const years = [...new Set(records.map(item => item.year))];
    const id = transact(db, () => {
      const result = db.prepare(`INSERT INTO traffic_datasets(provider,data_year,source_url,downloaded_at,content_hash,raw_csv,record_count)
        VALUES(?,?,?,?,?,?,?)`).run('กรมทางหลวงชนบท', years.join(', '), drrTrafficCsv, new Date().toISOString(), hash, raw, records.length);
      const datasetId = Number(result.lastInsertRowid);
      const insert = db.prepare(`INSERT INTO traffic_records(dataset_id,row_index,road_code,road_name,aadt,raw_json) VALUES(?,?,?,?,?,?)`);
      records.forEach((item, index) => insert.run(datasetId, index, item.roadCode, item.roadName, item.aadt, JSON.stringify(item.raw)));
      return datasetId;
    });
    return { id, recordCount: records.length, dataYear: years.join(', '), unchanged: false };
  }

  async function updateDohTraffic() {
    const dataYear = buddhistYearFromSource(dohTrafficCsv);
    if (!dataYear) throw Error('ไม่พบปีข้อมูลในชื่อไฟล์จราจร ทล. ต้องตรวจแหล่งข้อมูลก่อนนำเข้า');
    const response = await fetch(dohTrafficCsv, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error(`ข้อมูลจราจร ทล. ตอบ HTTP ${response.status}`);
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer());
    const hash = createHash('sha256').update(raw).digest('hex');
    const existing = db.prepare('SELECT id,record_count,data_year FROM traffic_datasets WHERE content_hash=?').get(hash);
    if (existing) return { id: existing.id, recordCount: existing.record_count, dataYear: existing.data_year, unchanged: true };
    const [rawHeader, ...rows] = parseCsvRows(raw);
    const header = rawHeader?.map(value => value.replace(/^\uFEFF/, '').trim());
    const required = ['ทางหลวงสาย','ตอนควบคุม','ชื่อสายทาง','จุดสำรวจ','จังหวัด','รวม'];
    if (!header || required.some(field => !header.includes(field))) throw Error('คอลัมน์ CSV ปริมาณจราจร ทล. ไม่ครบ');
    const records = rows.map((cells, index) => {
      if (cells.length !== header.length) throw Error(`CSV จราจร ทล. แถว ${index + 2} มีจำนวนคอลัมน์ไม่ถูกต้อง`);
      const item = Object.fromEntries(header.map((name, position) => [name, cells[position].trim()]));
      const roadCode = String(item['ทางหลวงสาย'] || '').replace(/^0+/, '');
      const aadt = Number(String(item['รวม'] || '').replace(/,/g, ''));
      if (!/^\d{1,4}$/.test(roadCode) || !Number.isFinite(aadt) || aadt < 0) throw Error(`CSV จราจร ทล. แถว ${index + 2} มีค่าที่ใช้ไม่ได้`);
      return { roadCode, roadName: String(item['ชื่อสายทาง'] || ''), aadt, raw: item };
    });
    if (!records.length) throw Error('CSV ปริมาณจราจร ทล. ไม่มีข้อมูล');
    const id = transact(db, () => {
      const result = db.prepare(`INSERT INTO traffic_datasets(provider,data_year,source_url,downloaded_at,content_hash,raw_csv,record_count)
        VALUES(?,?,?,?,?,?,?)`).run('กรมทางหลวง', dataYear, dohTrafficCsv, new Date().toISOString(), hash, raw, records.length);
      const datasetId = Number(result.lastInsertRowid);
      const insert = db.prepare(`INSERT INTO traffic_records(dataset_id,row_index,road_code,road_name,aadt,raw_json) VALUES(?,?,?,?,?,?)`);
      records.forEach((item, index) => insert.run(datasetId, index, item.roadCode, item.roadName, item.aadt, JSON.stringify(item.raw)));
      return datasetId;
    });
    return { id, recordCount: records.length, dataYear, unchanged: false };
  }

  async function updateDrrSurface() {
    const response = await fetch(drrSurfaceCsv, { signal: AbortSignal.timeout(90000) });
    if (!response.ok) throw Error(`ข้อมูลชนิดผิวทาง ทช. ตอบ HTTP ${response.status}`);
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer()).replace(/^\uFEFF/, '');
    const hash = createHash('sha256').update(raw).digest('hex');
    const existing = db.prepare('SELECT id,record_count,data_year FROM drr_surface_datasets WHERE content_hash=?').get(hash);
    if (existing) return { id: existing.id, recordCount: existing.record_count, dataYear: existing.data_year, unchanged: true };

    let header = null;
    const records = [];
    const years = new Set();
    let idx = {};
    const required = ['budget_year', 'road_code', 'road_name', 'km_start', 'km_end', 'surface_name_en'];
    iterateCsvRows(raw, cells => {
      if (!header) {
        header = cells.map(v => v.trim());
        if (required.some(field => !header.includes(field))) throw Error('คอลัมน์ CSV ชนิดผิวทาง ทช. ไม่ครบ');
        for (const col of header) idx[col] = header.indexOf(col);
        return;
      }
      if (cells.length !== header.length) return;
      const budgetYear = String(cells[idx.budget_year] ?? '').trim();
      const roadCode = String(cells[idx.road_code] ?? '').trim().replace(/\s+/g, '');
      const roadName = String(cells[idx.road_name] ?? '').trim();
      const surfaceEn = String(cells[idx.surface_name_en] ?? '').trim();
      const kmStart = drrKmMeters(cells[idx.km_start]);
      const kmEnd = drrKmMeters(cells[idx.km_end]);
      if (!roadCode) return;
      if (/^25\d{2}$/.test(budgetYear)) years.add(budgetYear);
      records.push({
        budgetYear, roadCode, roadName, kmStart, kmEnd,
        surfaceEn, surfaceTh: translateDrrSurface(surfaceEn),
        laneName: idx.lane_name >= 0 ? String(cells[idx.lane_name] ?? '').trim() : '',
        laneNo: idx.lane_no >= 0 ? String(cells[idx.lane_no] ?? '').trim() : '',
        surveyedDate: idx.surveyed_date >= 0 ? String(cells[idx.surveyed_date] ?? '').trim() : '',
        updatedDate: idx.updated_date >= 0 ? String(cells[idx.updated_date] ?? '').trim() : ''
      });
    });
    if (!header || !records.length) throw Error('CSV ชนิดผิวทาง ทช. ไม่มีข้อมูล');
    const fallbackYear = buddhistYearFromSource(drrSurfaceCsv);
    const dataYear = years.size ? [...years].sort().join(', ') : (fallbackYear || 'ไม่ระบุ');
    const id = transact(db, () => {
      const result = db.prepare(`INSERT INTO drr_surface_datasets(provider,data_year,source_url,downloaded_at,content_hash,record_count)
        VALUES(?,?,?,?,?,?)`).run('กรมทางหลวงชนบท', dataYear, drrSurfaceCsv, new Date().toISOString(), hash, records.length);
      const datasetId = Number(result.lastInsertRowid);
      const insert = db.prepare(`INSERT INTO drr_surface_records(dataset_id,row_index,budget_year,road_code,road_name,km_start,km_end,
        surface_name_en,surface_th,lane_name,lane_no,surveyed_date,updated_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      records.forEach((item, rowIndex) => insert.run(
        datasetId, rowIndex, item.budgetYear, item.roadCode, item.roadName, item.kmStart, item.kmEnd,
        item.surfaceEn, item.surfaceTh, item.laneName, item.laneNo, item.surveyedDate, item.updatedDate
      ));
      return datasetId;
    });
    return { id, recordCount: records.length, dataYear, unchanged: false };
  }

  let fetching = false;
  async function updateOsm(unit) {
    if (fetching) throw Error('กำลังค้น OSM อยู่ กรุณารอให้เสร็จก่อน');
    fetching = true;
    try {
      const payload = await lookup(unit.geometry);
      const { places, roads } = interpretOsm(unit.geometry, payload, { name: unit.name, code: unit.code });
      transact(db, () => {
        const run = db.prepare('INSERT INTO runs (unit_id,fetched_at,source,source_url,osm_as_of,geometry_version,run_kind,coverage_note) VALUES (?,?,?,?,?,?,?,?)')
          .run(unit.id, new Date().toISOString(), osmSource, payload.sourceUrl || overpassUrl,
            String(payload.osm3s?.timestamp_osm_base || ''), unit.geometry_version || 1,
            payload.roadsOnly ? 'osm_roads_only' : 'osm_candidates', String(payload.coverageNote || '')).lastInsertRowid;
        const point = db.prepare(`INSERT INTO poi_points
          (run_id,osm_id,name,poi_code,osm_tag,lng,lat,distance_m,ring,coordinate_method,osm_updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
        for (const p of places) point.run(run, p.id, p.name, p.code, p.osmTag, p.lng, p.lat, p.distance, p.ring, p.coordinateMethod, p.osmUpdatedAt || '');
        const road = db.prepare(`INSERT INTO osm_roads
          (run_id,osm_id,name,road_ref,surface,carriageway_tag,width_tag,highway_tag,lanes,oneway,maxspeed,bus_routes,nearest_vertex_m,line_distance_m,intersects,inside_m,total_m,name_matched,geometry)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        for (const r of roads) {
          road.run(
            run, r.id, r.name, r.ref, r.surface, r.carriagewayTag, r.widthTag, r.highway,
            r.lanes || '', r.oneway || '', r.maxspeed || '', r.busRoutes || '',
            r.vertexDistance, r.lineDistance, r.intersects ? 1 : 0, r.insideMeters, r.totalMeters, r.nameMatched ? 1 : 0,
            JSON.stringify(r.geometry)
          );
        }
      });
    } finally {
      fetching = false;
    }
  }

  async function updateLandUsePois(unit) {
    if (fetching) throw Error('กำลังค้น OSM อยู่ กรุณารอให้เสร็จก่อน');
    fetching = true;
    try {
      // Fetch a separate, smaller OSM snapshot for factor 2 using Factor 2 land-use rules.
      // Its points never enter the 2 km run or the official factor-7 counts.
      const payload = await lookup(unit.geometry, 200);
      const { places } = interpretFactor2Osm(unit.geometry, payload);
      const nearby = places.filter(place => place.distance <= 200);
      transact(db, () => {
        const run = db.prepare(`INSERT INTO runs
          (unit_id,fetched_at,source,source_url,osm_as_of,geometry_version,run_kind)
          VALUES (?,?,?,?,?,?,?)`).run(unit.id, new Date().toISOString(), osmSource,
          payload.sourceUrl || overpassUrl, String(payload.osm3s?.timestamp_osm_base || ''),
          unit.geometry_version || 1, 'land_use_poi_200').lastInsertRowid;
        const point = db.prepare(`INSERT INTO poi_points
          (run_id,osm_id,name,poi_code,osm_tag,lng,lat,distance_m,ring,coordinate_method,osm_updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
        for (const p of nearby) point.run(run, p.id, p.name, p.code, p.osmTag,
          p.lng, p.lat, p.distance, p.ring, p.coordinateMethod, p.osmUpdatedAt || '');
      });
      if (db.prepare(`SELECT id FROM reference_datasets WHERE category='land_use' LIMIT 1`).get()) {
        const existing = db.prepare(`SELECT assessment_year FROM unit_landuse_assessments
          WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, unit.geometry_version);
        try { analyseLandUse(unit, existing?.assessment_year || assessmentYear()); }
        catch { /* Keep the POI snapshot; an older assessment is marked for refresh. */ }
      }
    } finally {
      fetching = false;
    }
  }

  function updateAlignmentAndGeometry(unit, body) {
    const status = String(body.status || unit.alignment_status || 'pending').trim();
    if (!alignmentStatuses.has(status)) throw Error('สถานะแนวเขตต้องเป็น pending, offset_found หรือ verified');
    const reviewer = String(body.reviewer ?? unit.alignment_reviewer ?? '').trim();
    const date = String(body.date ?? unit.alignment_date ?? new Date().toISOString().slice(0, 10)).trim();
    const source = String(body.source ?? unit.alignment_source ?? '').trim();
    const note = String(body.note ?? unit.alignment_note ?? '').trim();
    if (status !== 'pending' && (!reviewer || !source)) {
      throw Error('ระบุชื่อผู้ตรวจและแหล่งอ้างอิงเมื่อบันทึกผลตรวจแนวเขต');
    }

    return transact(db, () => {
      let nextVersion = unit.geometry_version || 1;
      let nextGeometryStr = JSON.stringify(unit.geometry);
      let nextStatus = status, nextReviewer = reviewer, nextDate = date, nextSource = source, nextNote = note;

      if (body.geometry) {
        const rawGeom = body.geometry.type === 'Feature' ? body.geometry.geometry : body.geometry;
        const candidateGeom = rawGeom?.type === 'GeometryCollection'
          ? { type: 'MultiPolygon', coordinates: polygons(rawGeom) }
          : rawGeom;
        bounds(candidateGeom);
        validatePolygonTopology(candidateGeom);
        const candidateStr = JSON.stringify(candidateGeom);
        if (candidateStr !== nextGeometryStr) {
          const maxVer = db.prepare('SELECT MAX(version) AS maxVer FROM unit_geometry_versions WHERE unit_id=?').get(unit.id)?.maxVer || nextVersion;
          nextVersion = maxVer + 1;
          nextGeometryStr = candidateStr;
          // Record the review state with the version, so restoring it later can report the
          // state that version was actually reviewed under.
          const reviewedAt = status === 'pending' ? '' : new Date().toISOString().slice(0, 10);
          db.prepare('INSERT INTO unit_geometry_versions (unit_id,version,geometry,source,reviewer,note,created_at,review_status,reviewed_at) VALUES (?,?,?,?,?,?,?,?,?)')
            .run(unit.id, nextVersion, nextGeometryStr, source || 'แนวเขตฉบับแก้ไข', reviewer, note, new Date().toISOString(), status, reviewedAt);
        }
      } else if (body.restoreVersion != null) {
        const targetVer = Number(body.restoreVersion);
        const found = db.prepare('SELECT * FROM unit_geometry_versions WHERE unit_id=? AND version=?').get(unit.id, targetVer);
        if (!found) throw Error('ไม่พบเวอร์ชันเรขาคณิตที่เลือก');
        nextVersion = found.version;
        nextGeometryStr = found.geometry;
        // Switching back to an older geometry must not inherit the review state of the
        // version being left behind: a version nobody reviewed would otherwise be
        // relabelled "ยืนยันแนวแล้ว" under the current form's reviewer name.  An explicit
        // status in the request still wins, so a reviewer can re-affirm an old version.
        nextStatus = body.status ? status : (found.review_status || (found.reviewer ? 'verified' : 'pending'));
        // When the reviewer explicitly re-affirms this version, keep the name they entered;
        // otherwise fall back to whoever reviewed that version originally.
        nextReviewer = body.reviewer ? reviewer : (found.reviewer || '');
        nextSource = found.source || nextSource;
        nextNote = found.note || '';
        nextDate = found.reviewed_at || (found.created_at ? String(found.created_at).slice(0, 10) : nextDate);
      } else {
        const reviewedAt = nextStatus === 'pending' ? '' : nextDate;
        const reviewStatus = nextStatus === 'pending' && !nextReviewer ? '' : nextStatus;
        db.prepare(`UPDATE unit_geometry_versions
          SET reviewer=?, note=?, review_status=?, reviewed_at=?, source=COALESCE(NULLIF(?,''), source)
          WHERE unit_id=? AND version=?`)
          .run(nextReviewer, nextNote, reviewStatus, reviewedAt, nextSource, unit.id, nextVersion);
      }

      const [nextSouth, nextWest, nextNorth, nextEast] = bounds(JSON.parse(nextGeometryStr));
      db.prepare(`UPDATE units SET geometry=?, geometry_version=?, alignment_status=?, alignment_reviewer=?,
        alignment_date=?, alignment_source=?, alignment_note=?, min_lng=?, min_lat=?, max_lng=?, max_lat=? WHERE id=?`)
        .run(nextGeometryStr, nextVersion, nextStatus, nextReviewer, nextDate, nextSource, nextNote, nextWest, nextSouth, nextEast, nextNorth, unit.id);
    });
  }

  function importOfficialPois(unit, body) {
    const source = String(body.source || '').trim();
    const datasetVersion = String(body.datasetVersion || body.version || '').trim();
    const datasetDate = String(body.datasetDate || body.date || '').trim();
    const coverageNote = String(body.coverage || '').trim();
    const verified = Boolean(body.verified);
    if (!source || !datasetVersion) throw Error('ระบุชื่อชุดข้อมูล POI และเวอร์ชันข้อมูล');

    const rawFeatures = body.data?.type === 'FeatureCollection' ? body.data.features
      : Array.isArray(body.points) ? body.points : Array.isArray(body.data) ? body.data : null;
    if (!Array.isArray(rawFeatures) || !rawFeatures.length) throw Error('ต้องส่งรายการจุด POI หรือ GeoJSON FeatureCollection');

    const deduped = new Map();
    let duplicatesSkipped = 0;

    for (const [idx, item] of rawFeatures.entries()) {
      // A null entry used to throw "Cannot read properties of null (reading 'properties')".
      if (!item || typeof item !== 'object') throw Error(`รายการที่ ${idx + 1} ไม่ใช่จุดหรือพื้นที่ที่อ่านได้`);
      const props = item.properties || item;
      const code = String(props.poi_code ?? props.code ?? props.POI_CODE ?? '').trim();
      if (!manual92Codes.has(code)) throw Error(`รหัส POI "${code}" ไม่อยู่ในบัญชีคู่มือ 92 รหัส`);
      const name = String(props.name_th ?? props.name ?? props.NAME_TH ?? props.NAME ?? '').trim() || `POI ${code}`;
      let lng, lat, coordMethod = 'point';
      if (item.geometry?.type === 'Point' && Array.isArray(item.geometry.coordinates)) {
        [lng, lat] = item.geometry.coordinates;
      } else if (item.geometry && ['Polygon', 'MultiPolygon'].includes(item.geometry.type)) {
        const [s, w, n, e] = bounds(item.geometry, 0);
        lat = (s + n) / 2;
        lng = (w + e) / 2;
        coordMethod = 'polygon_centroid';
      } else {
        lng = Number(props.lng ?? props.lon ?? props.LONGITUDE);
        lat = Number(props.lat ?? props.LATITUDE);
      }
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) throw Error(`พิกัดของรายการที่ ${idx + 1} ไม่ถูกต้อง`);

      const distance = Number(distanceToUnit(lng, lat, unit.geometry).toFixed(2));
      const ring = ringOf(distance);
      if (!ring) continue;

      const placeId = String(item.id ?? props.id ?? props.place_id ?? `${code}:${name}:${lng.toFixed(5)}:${lat.toFixed(5)}`).trim();
      // Check spatial+name+code duplicate across point and area features (within ~25m)
      const normName = name.normalize('NFC').replace(/\s+/g, '').toLowerCase();
      let isDup = deduped.has(placeId);
      if (!isDup && normName) {
        for (const existing of deduped.values()) {
          if (existing.code === code && existing.normName === normName &&
              Math.hypot((existing.lng - lng) * 111320, (existing.lat - lat) * 111320) <= 30) {
            isDup = true;
            break;
          }
        }
      }
      if (isDup) {
        duplicatesSkipped++;
        continue;
      }
      deduped.set(placeId, {
        id: placeId, name, normName, code, osmTag: `official:${code}`,
        lng, lat, distance, ring, coordinateMethod: coordMethod
      });
    }

    const places = [...deduped.values()].sort((a, b) => a.distance - b.distance);
    const runKind = verified ? 'official_verified' : 'official_imported';
    transact(db, () => {
      const run = db.prepare(`INSERT INTO runs
        (unit_id,fetched_at,source,source_url,osm_as_of,geometry_version,run_kind,dataset_version,coverage_note)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(
          unit.id, new Date().toISOString(), source, String(body.sourceUrl || ''),
          datasetDate, unit.geometry_version || 1, runKind, datasetVersion, coverageNote
        ).lastInsertRowid;
      const point = db.prepare(`INSERT INTO poi_points
        (run_id,osm_id,name,poi_code,osm_tag,lng,lat,distance_m,ring,coordinate_method,osm_updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      for (const p of places) {
        point.run(run, p.id, p.name, p.code, p.osmTag, p.lng, p.lat, p.distance, p.ring, p.coordinateMethod, datasetDate || '');
      }
      // Preserve road candidates from the previous run if available so alignment view remains populated
      const prevRoadRun = db.prepare('SELECT id FROM runs WHERE unit_id=? AND id<? ORDER BY id DESC LIMIT 1').get(unit.id, run);
      if (prevRoadRun) {
        db.prepare(`INSERT INTO osm_roads
          (run_id,osm_id,name,road_ref,surface,carriageway_tag,width_tag,highway_tag,lanes,oneway,maxspeed,bus_routes,nearest_vertex_m,line_distance_m,intersects,inside_m,total_m,name_matched,geometry)
          SELECT ?,osm_id,name,road_ref,surface,carriageway_tag,width_tag,highway_tag,lanes,oneway,maxspeed,bus_routes,nearest_vertex_m,line_distance_m,intersects,inside_m,total_m,name_matched,geometry
          FROM osm_roads WHERE run_id=?`).run(run, prevRoadRun.id);
      }
    });
    return { imported: places.length, duplicatesSkipped };
  }

  const correctionKeys = new Set(['gov', 'com', 'ind', 'res', 'agri', 'pub', 'other', 'removed']);
  function savePoiCorrection(body) {
    const osmId = String(body.osmId ?? '').trim();
    if (!osmId) throw Error('ต้องระบุรหัสจุด (osmId) ที่ต้องการบันทึกผลตรวจ');
    if (body.remove) {
      db.prepare('DELETE FROM poi_field_corrections WHERE osm_id=?').run(osmId);
    } else {
      const factor2Key = String(body.factor2Key ?? '').trim();
      if (!correctionKeys.has(factor2Key)) throw Error('หมวดการใช้ประโยชน์ข้อ 2 ที่เลือกไม่ถูกต้อง');
      const correctedName = String(body.correctedName ?? '').trim()
        || (factor2Key === 'removed' ? 'ยืนยันไม่พบสถานที่นี้แล้ว' : '');
      const reviewer = String(body.reviewer ?? '').trim();
      const source = String(body.source ?? '').trim();
      const note = String(body.note ?? '').trim();
      if (!correctedName || !reviewer || !source) {
        throw Error('ระบุชื่อสถานที่จริงที่ตรวจพบ ชื่อผู้ตรวจ และแหล่งยืนยัน');
      }
      const lng = Number.isFinite(Number(body.lng)) ? Number(body.lng) : null;
      const lat = Number.isFinite(Number(body.lat)) ? Number(body.lat) : null;
      db.prepare(`INSERT INTO poi_field_corrections (osm_id,corrected_name,factor2_key,source,reviewer,note,lng,lat,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(osm_id) DO UPDATE SET corrected_name=excluded.corrected_name,
        factor2_key=excluded.factor2_key, source=excluded.source, reviewer=excluded.reviewer,
        note=excluded.note, updated_at=excluded.updated_at`)
        .run(osmId, correctedName, factor2Key, source, reviewer, note, lng, lat, new Date().toISOString());
    }
    if (body.unitId != null && db.prepare(`SELECT id FROM reference_datasets WHERE category='land_use' LIMIT 1`).get()) {
      const unit = getUnit(body.unitId);
      const existing = db.prepare(`SELECT assessment_year FROM unit_landuse_assessments
        WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, unit.geometry_version);
      try { analyseLandUse(unit, existing?.assessment_year || assessmentYear()); }
      catch { /* Keep the field correction even when LDD is unavailable for this province. */ }
    }
  }

  const parcelWidthJobs = new Map();
  const batchChildren = new Map();
  const stagedGdbSessions = new Set();
  let pickingGdb = false;
  const stagedGdbRoot = fileURLToPath(new URL('data/staged-gdb/', import.meta.url));
  const isPathInside = (rootDir, targetPath) => {
    const prefix = resolve(rootDir) + sep;
    const target = resolve(targetPath);
    return process.platform === 'win32'
      ? target.toLowerCase().startsWith(prefix.toLowerCase())
      : target.startsWith(prefix);
  };
  const unitRoadComparison = (unit, result) => {
    const snapshots = db.prepare('SELECT snapshot_kind,payload FROM source_snapshots WHERE unit_id=? ORDER BY id DESC').all(unit.id);
    const original = snapshots.find(s => s.snapshot_kind === 'provincial_original')?.payload;
    const roadAttrs = roadAttributes.get(JSON.stringify([String(unit.code ?? '').trim(), String(unit.name ?? '').trim()]))
      ?? snapshotToRoadAttributes(original ? JSON.parse(original) : null);
    const registerRows = db.prepare('SELECT * FROM road_register WHERE unit_id=? ORDER BY id DESC').all(unit.id);
    const accessRow = db.prepare(`SELECT evidence,updated_at FROM unit_access_assessments
      WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, unit.geometry_version);
    const parsedAccess = accessRow ? JSON.parse(accessRow.evidence) : null;
    const latestOfficialImport = db.prepare(`SELECT MAX(imported_at) AS imported_at FROM reference_datasets
      WHERE category IN ('road_doh','road_drr','road_doh_roadside')
        AND (province_code=? OR province_code IS NULL OR province_code='')`).get(unit.province_code || '')?.imported_at;
    const officialNeedsRefresh = Boolean(parsedAccess && latestOfficialImport &&
      (!accessRow.updated_at || Date.parse(latestOfficialImport) > Date.parse(accessRow.updated_at)));
    const officialSpecs = [
      ...['road_doh', 'road_drr']
        .flatMap(cat => {
          const source = parsedAccess?.official?.find(o => o.category === cat);
          return (source?.matches || []).filter(m => m.codeMatch).map(m => ({ ...m,
            sourceUrl: source?.sourceUrl || '', version: source?.version || '', importedAt: source?.importedAt || '' }));
        }),
      ...summarizeDohRoadsideSpecs(parsedAccess?.officialRoadside || [], extractOfficialRouteInfo(unit.name).route)
    ];
    return { ...buildParcelWidthComparison({ result, roadAttrs, officialSpecs, registerRows }),
      officialNeedsRefresh, officialEvidenceCheckedAt: accessRow?.updated_at || null };
  };
  const saveParcelWidth = (unit, gpkg, result, inputRevision) => {
    const revision = parcelFileRevision(gpkg).key;
    if (revision !== inputRevision || getUnit(unit.id).geometry_version !== unit.geometry_version) {
      throw Error('แนวเขตหรือไฟล์ GPKG เปลี่ยนระหว่างวิเคราะห์ กรุณาเริ่มวิเคราะห์ใหม่');
    }
    const computedAt = new Date().toISOString();
    db.prepare(`INSERT INTO parcel_width_results(unit_id,geometry_version,gpkg_path,computed_at,result)
      VALUES(?,?,?,?,?) ON CONFLICT(unit_id,geometry_version,gpkg_path) DO UPDATE SET
      computed_at=excluded.computed_at,result=excluded.result`)
      .run(unit.id, unit.geometry_version, gpkg, computedAt, JSON.stringify({ ...result, gpkgRevision: revision }));
    return { ...result, source: gpkg, computedAt, roadComparison: unitRoadComparison(unit, result) };
  };
  const reviewSignature = unit => createHash('sha256').update(JSON.stringify({
    geometry: unit.geometry, version: unit.geometry_version || 1,
    access: db.prepare('SELECT * FROM unit_access_assessments WHERE unit_id=? ORDER BY assessment_year').all(unit.id),
    landUse: db.prepare('SELECT * FROM unit_landuse_assessments WHERE unit_id=? ORDER BY assessment_year').all(unit.id),
    confirmations: db.prepare('SELECT * FROM unit_factor_confirmations WHERE unit_id=? ORDER BY assessment_year').all(unit.id),
    revision: db.prepare('SELECT MAX(id) AS id FROM unit_factor_confirmation_revisions WHERE unit_id=?').get(unit.id).id
  })).digest('hex');
  const saveFactorConfirmation = (unit, year, fields, reviewer, reason, nowIso) => {
    const current = db.prepare('SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
    const revision = db.prepare(`INSERT INTO unit_factor_confirmation_revisions
      (unit_id,assessment_year,geometry_version,event_kind,payload,recorded_at) VALUES(?,?,?,?,?,?)`);
    if (current) revision.run(unit.id, year, current.geometry_version || 1, 'before', JSON.stringify(current), nowIso);
    db.prepare(`INSERT INTO unit_factor_confirmations(unit_id,assessment_year,geometry_version,
      f3_surface,f3_source,f4_width_m,f4_source,f5_row_m,f5_source,f6_group,f6_note,f7_status,f7_note,reviewer,reason,confirmed_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(unit_id,assessment_year) DO UPDATE SET
      geometry_version=excluded.geometry_version,f3_surface=excluded.f3_surface,f3_source=excluded.f3_source,
      f4_width_m=excluded.f4_width_m,f4_source=excluded.f4_source,f5_row_m=excluded.f5_row_m,f5_source=excluded.f5_source,
      f6_group=excluded.f6_group,f6_note=excluded.f6_note,f7_status=excluded.f7_status,f7_note=excluded.f7_note,
      reviewer=excluded.reviewer,reason=excluded.reason,confirmed_at=excluded.confirmed_at`)
      .run(unit.id,year,unit.geometry_version || 1,fields.f3_surface,fields.f3_source,fields.f4_width_m,fields.f4_source,
        fields.f5_row_m,fields.f5_source,fields.f6_group,fields.f6_note,fields.f7_status,fields.f7_note,reviewer,reason,nowIso);
    const saved = db.prepare('SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND assessment_year=?').get(unit.id, year);
    revision.run(unit.id, year, saved.geometry_version || 1, 'after', JSON.stringify(saved), nowIso);
  };
  let projectBusy = false;
  let activeWrites = 0;
  let fieldImportBusy = false;
  const referenceDownloadErrors = new Map();
  const explainFetchError = error => {
    const code = error?.cause?.code || error?.code || '';
    const msg = String(error?.message || '').trim();
    if (code === 'CERT_HAS_EXPIRED' || /certificate has expired/i.test(msg)) {
      return 'ใบรับรอง SSL ของเซิร์ฟเวอร์ต้นทางหมดอายุ (รอหน่วยงานต้นทางต่ออายุ)';
    }
    if (['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_NOT_YET_VALID'].includes(code)) {
      return `ใบรับรอง SSL ของเซิร์ฟเวอร์ต้นทางไม่ผ่านการตรวจสอบ (${code})`;
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      return 'ไม่พบเซิร์ฟเวอร์ต้นทาง (ตรวจอินเทอร์เน็ตหรือ DNS)';
    }
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET') {
      return 'เซิร์ฟเวอร์ต้นทางปฏิเสธหรือตัดการเชื่อมต่อ';
    }
    if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      return 'เซิร์ฟเวอร์ต้นทางตอบช้าเกินกำหนด (หมดเวลาเชื่อมต่อ)';
    }
    return code && msg === 'fetch failed' ? `เชื่อมต่อเซิร์ฟเวอร์ต้นทางไม่ได้ (${code})` : (msg || 'โหลดข้อมูลไม่สำเร็จ');
  };
  const setRefError = (prov, key, error) => {
    const reason = explainFetchError(error);
    referenceDownloadErrors.set(`${prov || '*'}:${key}`, { reason, at: new Date().toISOString() });
    return reason;
  };
  const clearRefError = (prov, key) => { referenceDownloadErrors.delete(`${prov || '*'}:${key}`); };
  const getRefError = (prov, key) => referenceDownloadErrors.get(`${prov || '*'}:${key}`) || referenceDownloadErrors.get(`*:${key}`) || null;
  const photoJournalRoot=join(database===':memory:'?dirname(convertedGpkgDir):dirname(database),database===':memory:'?'field-photo-journals-'+randomUUID():'field-photo-journals');
  const recoveryPhotosRoot=database===':memory:'?join(dirname(convertedGpkgDir),'field-photos-mem'):join(dirname(database),'field-photos');
  const registeredPhoto=relative=>Boolean(db.prepare('SELECT 1 FROM unit_field_photos WHERE rel_path IN (?,?)').get(relative.replace(/\\/g,'/'),relative.replace(/\\/g,'/').replace(/\.thumb\.jpg$/,'')));
  const salesPhotosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'sales-photos-mem') : join(dirname(database), 'sales-photos');
  const salesJournalRoot = join(dirname(salesPhotosRoot), 'sales-photo-journals');
  const registeredSalePhoto = relative => Boolean(db.prepare('SELECT 1 FROM sales_field_photos WHERE rel_path=?')
    .get(relative.replace(/\\/g, '/').replace(/\.thumb\.jpg$/, '')));
  async function recoverSurveyPhotos() {
    const units = await recoverPhotoJournals(photoJournalRoot, recoveryPhotosRoot, registeredPhoto);
    if (database === ':memory:') return units;
    const sales = await recoverPhotoJournals(salesJournalRoot, salesPhotosRoot, registeredSalePhoto);
    return { pending: units.pending + sales.pending, problems: [...units.problems, ...sales.problems] };
  }
  // Import staging is a waiting room, not permanent storage. Clean only parked files:
  // never the committed photos, never the database.
  const stagingImportsRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-imports-mem') : join(dirname(database), 'field-imports');
  const stagingAssetsRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-import-assets') : join(dirname(database), 'field-import-assets');
  const stagingTtlDays = (() => {
    const value = Number(process.env.ROAD_DATA_STAGING_TTL_DAYS || 30);
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 30;
  })();
  const stagingDayMs = 24 * 60 * 60 * 1000;
  function protectedStagingAssets(payload) {
    const names = new Set();
    for (const row of (Array.isArray(payload?.results) ? payload.results : [])) {
      for (const photo of (Array.isArray(row?.photos) ? row.photos : [])) {
        if (photo?.assetHash) names.add(String(photo.assetHash));
        if (photo?.thumbnailAssetHash) names.add(String(photo.thumbnailAssetHash));
      }
    }
    return names;
  }
  async function stagingStatus() {
    const read = async (root, { stagesOnly = false } = {}) => {
      const entries = await readdir(root).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
      let count = 0, bytes = 0, oldest = null;
      for (const name of entries) {
        if (stagesOnly && name.endsWith('.meta.json')) continue;
        const info = await stat(join(root, name)).catch(() => null);
        if (!info?.isFile()) continue;
        count++; bytes += info.size;
        if (oldest == null || info.mtimeMs < oldest) oldest = info.mtimeMs;
      }
      return { count, bytes, oldestAt: oldest == null ? null : new Date(oldest).toISOString() };
    };
    return {
      ttlDays: stagingTtlDays,
      imports: await read(stagingImportsRoot, { stagesOnly: true }),
      assets: await read(stagingAssetsRoot)
    };
  }
  async function cleanupStaging({ olderThanDays = stagingTtlDays, dryRun = false } = {}) {
    if (database === ':memory:') return { skipped: true, olderThanDays, deletedStages: 0, deletedAssets: 0, freedBytes: 0 };
    const days = Number.isFinite(Number(olderThanDays)) && Number(olderThanDays) >= 1 ? Math.floor(Number(olderThanDays)) : stagingTtlDays;
    const cutoff = Date.now() - days * stagingDayMs;
    const stageFiles = (await readdir(stagingImportsRoot).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)))
      .filter(name => /^[0-9a-f-]{36}\.json$/i.test(name));
    let deletedStages = 0, deletedAssets = 0, freedBytes = 0;
    const remainingStages = [];
    for (const name of stageFiles) {
      const full = join(stagingImportsRoot, name);
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      if (info.mtimeMs < cutoff) {
        if (!dryRun) {
          await unlink(full).catch(() => {});
          await unlink(join(stagingImportsRoot, name.replace(/\.json$/i, '.meta.json'))).catch(() => {});
        }
        deletedStages++; freedBytes += info.size;
      } else {
        remainingStages.push(full);
      }
    }
    const protectedAssets = new Set();
    for (const stagePath of remainingStages) {
      try { const record = JSON.parse(await readFile(stagePath, 'utf8')); for (const name of protectedStagingAssets(record.payload)) protectedAssets.add(name); }      catch { /* an unreadable stage protects nothing; it is reported as parked */ }
    }
    const assetFiles = await readdir(stagingAssetsRoot).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
    for (const name of assetFiles) {
      const full = join(stagingAssetsRoot, name);
      const info = await stat(full).catch(() => null);
      if (!info?.isFile() || info.mtimeMs >= cutoff) continue;
      const hash = name.split('.')[0];
      if (protectedAssets.has(hash)) continue;
      if (!dryRun) await unlink(full).catch(() => {});
      deletedAssets++; freedBytes += info.size;
    }
    const result = { olderThanDays: days, deletedStages, deletedAssets, freedBytes, keptStages: remainingStages.length, dryRun };
    if (!dryRun && (deletedStages || deletedAssets)) console.log(`ล้างไฟล์พักนำเข้า: ${deletedStages} ชุด · ${deletedAssets} ภาพ · ${(freedBytes / 1048576).toFixed(1)} MB (เก่ากว่า ${days} วัน)`);
    return result;
  }
  const stagingCleanup = await cleanupStaging({ olderThanDays: stagingTtlDays }).catch(error => ({ error: error.message, olderThanDays: stagingTtlDays, deletedStages: 0, deletedAssets: 0, freedBytes: 0 }));
  let photoRecovery = await recoverSurveyPhotos();
  let shuttingDown = false;
  const server = createServer(async (req, res) => {
    let releaseWrite = null;
    let ownsFieldImport = false;
    try {
      const host = req.headers.host || '';
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
        return send(res, 403, { error: 'ใช้ระบบผ่าน localhost เท่านั้น' });
      }
      const url = new URL(req.url, 'http://' + host);
      const path = url.pathname;
      const isExtStreetView = path === '/api/streetview-pos' && /^(chrome|edge)-extension:\/\/[a-z]{32}$/i.test(req.headers.origin || '');
      if (req.headers.origin && req.headers.origin !== 'http://' + host && !isExtStreetView) {
        return send(res, 403, { error: 'ใช้ระบบผ่าน localhost เท่านั้น' });
      }
      if (req.method === 'POST') {
        if (shuttingDown) return send(res, 409, { error: 'กำลังปิดเซิร์ฟเวอร์ กรุณารอให้เปิดใหม่ก่อนบันทึก' });
        if(fieldImportBusy)return send(res,409,{error:'กำลังนำเข้าหรือกู้คืนภาพ กรุณารอให้เสร็จก่อนบันทึกงานอื่น'});
        const replacesProject = path === '/api/project/reset' || path === '/api/gdb/convert';
        if (projectBusy || (replacesProject && activeWrites > 0)) return send(res, 409, { error: 'มีงานบันทึกหรือเปลี่ยนโครงการกำลังทำอยู่ กรุณารอให้เสร็จ' });
        activeWrites++;
        if (replacesProject) projectBusy = true;
        let released = false;
        releaseWrite = () => {
          if (released) return;
          released = true;
          activeWrites = Math.max(0, activeWrites - 1);
          if (replacesProject) projectBusy = false;
        };
      }
      if (req.method === 'GET' && materials.has(path)) {
        const [file, type] = materials.get(path);
        return send(res, 200, await readFile(new URL(file, import.meta.url), 'utf8'), type);
      }
      if (req.method === 'GET' && path === '/api/health') {
        return send(res, 200, { app: 'road-data-workbench', build: serverBuild, project: projectIdentity });
      }
      if (req.method === 'POST' && path === '/api/shutdown') {
        if (activeWrites > 1 || [...parcelWidthJobs.values()].some(job => ['running', 'cancelling'].includes(job.status))) {
          return send(res, 409, { error: 'ยังมีงานบันทึกหรือวิเคราะห์กำลังทำอยู่' });
        }
        shuttingDown = true;
        send(res, 200, { ok: true, shuttingDown: true });
        setTimeout(() => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); }, 30).unref();
        return;
      }
      if (req.method === 'GET' && path === '/api/source-reconciliation') {
        return send(res, 200, sourceCatalogFeatures
          ? { available: true, ...compareSourceCatalog(db, sourceCatalogFeatures) }
          : { available: false });
      }
      if (req.method === 'GET' && path === '/api/gdb/gpkgs') {
        const gpkgDir = gpkgDirectory;
        const branches = await listConvertedBranches(gpkgDir);
        const count = db.prepare('SELECT count(*) AS n FROM units WHERE branch_code=?');
        const villageCount = db.prepare('SELECT count(*) AS n FROM village_units WHERE branch_code=?');
        return send(res, 200, { branches: branches.map(item => ({
          ...item, unitCount: count.get(item.branchCode).n, villageCount: villageCount.get(item.branchCode).n
        })) });
      }
      if (req.method === 'GET' && path === '/api/villages') {
        if (projectBusy) return send(res, 409, { error: 'กำลังเปลี่ยนโครงการ กรุณารอให้นำเข้าเสร็จ' });
        const year = assessmentYear(url.searchParams.get('year'));
        const id = url.searchParams.get('id');
        if (!id) {
          const offices = db.prepare(`
            SELECT branch_code FROM units WHERE branch_code<>''
            UNION SELECT branch_code FROM village_units ORDER BY branch_code
          `).all().map(row => row.branch_code);
          return send(res, 200, { year, offices, villages: listVillageUnits(db, year) });
        }
        const details = villageDetails(db, id, year);
        return details ? send(res, 200, details) : send(res, 404, { error: 'ไม่พบหน่วยหมู่บ้านในโครงการปัจจุบัน' });
      }
      if (req.method === 'POST' && path === '/api/villages/surveys') {
        const body = requestBody(await readBody(req, 96 * 1024));
        return send(res, 201, { survey: transact(db, () => saveVillageSurvey(db, body)) });
      }
      if (req.method === 'POST' && path === '/api/gdb/browse') {
        return send(res, 200, { paths: await discoverGdb(fileURLToPath(new URL('../', import.meta.url))) });
      }
      if (req.method === 'POST' && path === '/api/gdb/pick') {
        if (pickingGdb) throw Error('หน้าต่างเลือกโฟลเดอร์เปิดอยู่แล้ว กรุณาเลือกในหน้าต่างที่แสดง');
        const body = requestBody(await readBody(req));
        pickingGdb = true;
        try {
          return send(res, 200, await pickGdbFolder(body.initialPath));
        } finally {
          pickingGdb = false;
        }
      }
      if (req.method === 'POST' && path === '/api/gdb/locate') {
        const body = requestBody(await readBody(req));
        return send(res, 200, await locateGdb(body, [fileURLToPath(new URL('../', import.meta.url))]));
      }
      if (req.method === 'POST' && path === '/api/gdb/stage-start') {
        const body = requestBody(await readBody(req));
        const sessionId = randomUUID();
        stagedGdbSessions.clear();
        stagedGdbSessions.add(sessionId);
        await cleanupStagedGdb(stagedGdbRoot, sessionId);
        const { gdbDir } = stageGdbFilePath(stagedGdbRoot, sessionId, body.folderName, 'gdb');
        await mkdir(gdbDir, { recursive: true });
        return send(res, 200, { sessionId, path: gdbDir });
      }
      if (req.method === 'POST' && path === '/api/gdb/stage-file') {
        const sessionId = decodeURIComponent(String(req.headers['x-gdb-session'] || ''));
        if (!stagedGdbSessions.has(sessionId)) return send(res, 403, { error: 'เซสชันอัปโหลด GDB ไม่ถูกต้องหรือหมดอายุ กรุณาเลือกโฟลเดอร์ใหม่' });
        const folderName = decodeURIComponent(String(req.headers['x-gdb-folder'] || ''));
        const fileName = decodeURIComponent(String(req.headers['x-gdb-file'] || ''));
        const { gdbDir, filePath } = stageGdbFilePath(stagedGdbRoot, sessionId, folderName, fileName);
        await mkdir(gdbDir, { recursive: true });
        const maxStageFileBytes = 1024 * 1024 * 1024; // 1 GB per GDB file
        let written = 0;
        const limiter = new Transform({
          transform(chunk, _enc, cb) {
            written += chunk.length;
            if (written > maxStageFileBytes) return cb(new Error('ไฟล์ใน GDB มีขนาดเกิน 1 GB'));
            cb(null, chunk);
          }
        });
        try {
          await pipeline(req, limiter, createWriteStream(filePath));
        } catch (error) {
          await unlink(filePath).catch(() => {});
          throw error;
        }
        return send(res, 200, { ok: true, fileName });
      }
      if (req.method === 'POST' && path === '/api/gdb/inspect') {
        const body = requestBody(await readBody(req));
        return send(res, 200, await inspectGdb(body.path));
      }
      if (req.method === 'POST' && path === '/api/gdb/branches') {
        const body = requestBody(await readBody(req));
        return send(res, 200, { codes: await branchCodes(body.path, body.layer) });
      }
      if (req.method === 'POST' && path === '/api/project/reset') {
        const body = requestBody(await readBody(req));
        if (body.replaceConfirmed !== true) throw Error('ต้องยืนยันการล้างข้อมูลถาวรโดยไม่มีการสำรองก่อนเริ่ม');
        if ([...parcelWidthJobs.values()].some(job => job.status === 'running' || job.status === 'cancelling')) {
          throw Error('มีงานวิเคราะห์กำลังทำอยู่ กรุณารอให้เสร็จหรือกดหยุดก่อนล้างข้อมูล');
        }
        const cleared = await clearProjectData(db, { database });
        stagedGdbSessions.clear();
        referenceDownloadErrors.clear();
        gdbOnlyProject = true;
        sourceCatalogFeatures = null;
        roadAttributes.clear();
        return send(res, cleared.ok === false ? 500 : 200, cleared);
      }
      if (req.method === 'POST' && path === '/api/gdb/convert') {
        const body = requestBody(await readBody(req));
        if (body.replaceConfirmed !== true) throw Error('ต้องยืนยันการแทนที่ข้อมูลถาวรโดยไม่มีการสำรองก่อนเริ่ม');
        if ([...parcelWidthJobs.values()].some(job => job.status === 'running' || job.status === 'cancelling'))
          throw Error('มีงานวิเคราะห์กำลังทำอยู่ กรุณารอให้เสร็จหรือกดหยุดก่อนเริ่มโปรเจกต์ใหม่');
        const converted = await convertGdb({
          path: body.path, roadLayer: body.roadLayer, parcelLayer: body.parcelLayer,
          blockLayer: body.blockLayer, branchCode: body.branchCode, outputDir: gpkgDirectory
        });
        let imported;
        try {
          imported = await replaceProjectWithConvertedBranch(db, {
            database, gpkgPath: converted.path, branchCode: converted.branchCode
          });
        } catch (error) {
          await unlink(converted.path).catch(() => {});
          throw error;
        }
        stagedGdbSessions.clear();
        referenceDownloadErrors.clear();
        gdbOnlyProject = true;
        sourceCatalogFeatures = null;
        roadAttributes.clear();
        return send(res, imported.ok === false ? 500 : 201, { ...converted, imported });
      }
      if (req.method === 'GET' && path === '/api/parcel-width') {
        const unit = getUnit(url.searchParams.get('id'));
        const gpkg = latestBranchGpkgSync(gpkgDirectory, unit.branch_code);
        const row = currentParcelWidth(unit, gpkg);
        if (!row) {
          return send(res, 200, { status: 'not_computed', canAnalyze: Boolean(gpkg) && database !== ':memory:', roadComparison: unitRoadComparison(unit, null) });
        }
        const parsed = JSON.parse(row.result);
        return send(res, 200, { ...parsed, source: row.gpkg_path, computedAt: row.computed_at, roadComparison: unitRoadComparison(unit, parsed) });
      }
      if (req.method === 'POST' && path === '/api/parcel-width') {
        const body = requestBody(await readBody(req));
        const unit = getUnit(body.id);
        const gpkg = await latestBranchGpkg(gpkgDirectory, unit.branch_code);
        if (database === ':memory:') throw Error('ต้องใช้ฐานข้อมูลในเครื่องเพื่อวิเคราะห์รูปแปลง');
        const inputRevision = parcelFileRevision(gpkg).key;
        const result = await analyseParcelWidth({ database, gpkg, unitId: unit.id });
        return send(res, 201, saveParcelWidth(unit, gpkg, result, inputRevision));
      }
      if (req.method === 'POST' && (path === '/api/parcel-width/batch' || path === '/api/analyze-all-7/batch')) {
        const body = requestBody(await readBody(req));
        const isAll7Route = path === '/api/analyze-all-7/batch';
        const branchCode = String(body.branchCode || '').trim();
        const provinceCode = String(body.provinceCode || '').trim();
        if (isAll7Route && !branchCode) throw Error('กรุณาเลือกสำนักงานที่ดินก่อนวิเคราะห์ทั้ง 7 ปัจจัย งานนี้ทำทีละสาขา');
        const runAllFactors = isAll7Route ? true : body.allFactors !== false;
        const ensureReference = body.ensureReference !== false;
        const offline = Boolean(body.offline);
        if (database === ':memory:') throw Error('ต้องใช้ฐานข้อมูลในเครื่องเพื่อวิเคราะห์แบบกลุ่ม');
        if ([...parcelWidthJobs.values()].some(job => job.status === 'running' || job.status === 'cancelling')) throw Error('มีงานวิเคราะห์กำลังทำอยู่แล้ว กรุณารอสักครู่หรือกดหยุดก่อน');

        if (!runAllFactors) {
          await latestBranchGpkg(gpkgDirectory, branchCode);
        }

        const where = [];
        const params = [];
        if (branchCode) { where.push('branch_code=?'); params.push(branchCode); }
        if (provinceCode) { where.push('province_code=?'); params.push(provinceCode); }
        const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const scopedUnits = db.prepare(`SELECT id,name,province_code,branch_code,geometry_version,excluded_from_auto FROM units ${whereSql} ORDER BY province_code,branch_code,id`).all(...params);
        const skippedCount = scopedUnits.filter(u => Number(u.excluded_from_auto) === 1).length;
        const activeUnits = scopedUnits.filter(u => Number(u.excluded_from_auto) !== 1);
        const limit = !isAll7Route && Number.isInteger(body.limit) && body.limit > 0
          ? Math.min(body.limit, activeUnits.length) : activeUnits.length;
        const units = activeUnits.slice(0, limit);
        if (!units.length) throw Error('ไม่พบหน่วยที่ดินที่ต้องวิเคราะห์ในขอบเขตที่เลือก');

        const provinceCodes = [...new Set(units.map(u => String(u.province_code || '').trim()).filter(p => /^\d{2}$/.test(p)))];
        const unitsByBranch = new Map();
        for (const u of units) {
          const b = String(u.branch_code || '').trim();
          if (!unitsByBranch.has(b)) unitsByBranch.set(b, []);
          unitsByBranch.get(b).push(u);
        }
        const branchesWithGpkg = [];
        const branchesWithoutGpkg = [];
        for (const [b, bUnits] of unitsByBranch.entries()) {
          const gpkgPath = b ? latestBranchGpkgSync(gpkgDirectory, b) : null;
          if (gpkgPath) branchesWithGpkg.push({ branchCode: b, gpkg: gpkgPath, units: bUnits });
          else branchesWithoutGpkg.push({ branchCode: b, count: bUnits.length });
        }
        const parcelTotal = branchesWithGpkg.reduce((sum, item) => sum + item.units.length, 0);

        const job = {
          id: String(Date.now()),
          scopeLabel: branchCode ? `สาขา ${branchCode}` : provinceCode ? `จังหวัดรหัส ${provinceCode}` : 'ทุกหน่วยในฐานข้อมูล',
          branchCode,
          provinceCode,
          totalUnits: units.length,
          total: parcelTotal || units.length,
          parcelTotal,
          skipped: skippedCount,
          done: 0,
          estimated: 0,
          review: 0,
          reused: 0,
          warnings: [],
          errors: [],
          stage: runAllFactors && ensureReference && !offline ? 'reference' : 'parcel_width',
          stageIndex: 1,
          stageTotal: runAllFactors ? 4 : 1,
          stageLabel: runAllFactors && ensureReference && !offline
            ? 'เตรียมชั้นข้อมูลอ้างอิง (ผังเมือง DPT / ถนน ทล.-ทช. / LDD)'
            : 'ข้อ 5 · วัดความกว้างเขตทางจากรูปแปลง (GPKG)',
          status: 'running',
          startedAt: new Date().toISOString()
        };
        if (runAllFactors && sourceCatalogFeatures) {
          const sourceCheck = compareSourceCatalog(db, sourceCatalogFeatures);
          if (sourceCheck.needsReview) job.warnings.push(
            'แนวหน่วยยังไม่ตรงกับไฟล์ต้นทาง: ขาด ' + sourceCheck.missing.length
            + ' หน่วย, เพิ่ม ' + sourceCheck.extra.length
            + ' หน่วย, แนวต่างเกิน 5 ม. ' + sourceCheck.shifted.length + ' หน่วย'
          );
        }
        if (branchesWithoutGpkg.length && runAllFactors) {
          const missingCount = branchesWithoutGpkg.reduce((s, x) => s + x.count, 0);
          job.warnings.push(`ข้ามการวัดเขตทางจากรูปแปลง ${missingCount} หน่วย (ยังไม่มี GPKG ของสาขานั้น — ปัจจัยอื่นวิเคราะห์ครบปกติ)`);
        }
        parcelWidthJobs.set(job.id, job);
        while (parcelWidthJobs.size > 20) {
          const oldestKey = parcelWidthJobs.keys().next().value;
          if (!oldestKey || oldestKey === job.id) break;
          const oldestJob = parcelWidthJobs.get(oldestKey);
          if (oldestJob && (oldestJob.status === 'running' || oldestJob.status === 'cancelling')) break;
          parcelWidthJobs.delete(oldestKey);
        }

        const execNodeScript = (scriptFile, extraArgs = []) => new Promise((resolveScript, rejectScript) => {
          const args = [fileURLToPath(new URL(scriptFile, import.meta.url)), '--db', database];
          if (provinceCode) args.push('--province', provinceCode);
          if (branchCode) args.push('--branch', branchCode);
          args.push(...extraArgs, '--ids-stdin');
          const child = execFile(process.execPath, args, { maxBuffer: 20 * 1024 * 1024 }, (err, _out, stderr) => {
            batchChildren.delete(job.id);
            if (err) rejectScript(new Error(stderr?.trim() || err.message));
            else resolveScript();
          });
          batchChildren.set(job.id, child);
          child.stdin.on('error', () => {});
          child.stdin.end(JSON.stringify(units.map(unit => unit.id)));
        });

        setImmediate(async () => {
          try {
          // Stage 1: Ensure reference datasets for each target province (only downloads what's missing)
          if (runAllFactors && ensureReference && !offline && job.status === 'running') {
            job.stage = 'reference';
            job.stageIndex = 1;
            job.stageLabel = 'ขั้น 1/4 · ตรวจและเตรียมข้อมูลอ้างอิง (DPT / ทล. / ทช. / LDD)';
            for (const pCode of provinceCodes) {
              if (job.status !== 'running') break;
              try {
                const hasZoning = db.prepare(`SELECT 1 FROM reference_datasets WHERE category='zoning' AND province_code=? LIMIT 1`).get(pCode);
                if (!hasZoning) {
                  job.stageLabel = `ขั้น 1/4 · โหลดผังเมือง DPT จังหวัดรหัส ${pCode}…`;
                  const download = await downloadDptProvinceZoning(pCode);
                  if (job.status !== 'running') break;
                  transact(db, () => download.layers.forEach(layer => {
                    storeReferenceDataset({
                      title: `ผังเมือง ${layer.title} จังหวัดรหัส ${download.provinceCode}`,
                      category: 'zoning',
                      provider: 'กรมโยธาธิการและผังเมือง',
                      provinceCode: download.provinceCode,
                      sourceUrl: download.service,
                      data: { type: 'FeatureCollection', features: layer.features },
                      note: 'ระบบดาวน์โหลดอัตโนมัติระหว่างวิเคราะห์ทั้ง 7 ปัจจัย'
                    });
                  }));
                  clearRefError(pCode, 'zoning');
                }
              } catch (error) {
                const reason = setRefError(pCode, 'zoning', error);
                job.warnings.push(`ผังเมือง DPT (${pCode}): ${reason}`);
              }
              if (job.status !== 'running') break;
              try {
                const hasDoh = db.prepare(`SELECT 1 FROM reference_datasets WHERE category='road_doh' AND province_code=? LIMIT 1`).get(pCode);
                const hasDrr = db.prepare(`SELECT 1 FROM reference_datasets WHERE category='road_drr' AND province_code=? LIMIT 1`).get(pCode);
                if (!hasDoh || !hasDrr) {
                  job.stageLabel = `ขั้น 1/4 · โหลดโครงข่ายถนน ทล./ทช. จังหวัดรหัส ${pCode}…`;
                  const envelope = coverageEnvelope(pCode);
                  const dohLayerYear = /_(\d{4})$/.exec(DOHSurfaceLayer)?.[1] || '';
                  const [doh, drr] = await Promise.all([downloadDohByBounds(envelope), downloadDrrByBounds(envelope)]);
                  const [hierarchyRes, transferRes, roadsideRes] = await Promise.allSettled([
                    downloadDohByBounds(envelope, 0, DOHHierarchyLayer),
                    downloadDohByBounds(envelope, 0, DOHTransferLayer),
                    downloadDohByBounds(envelope, 0, DOHRoadsideLayer)
                  ]);
                  if (job.status !== 'running') break;
                  const drrYears = [...new Set((drr.features || []).map(f => String(f.properties?.budget_year ?? '').trim()).filter(Boolean))].sort();
                  transact(db, () => {
                    storeReferenceDataset({ title: 'ชั้นผิวทางและเขตทาง ทล. ในขอบเขตหน่วย', category: 'road_doh', provider: 'กรมทางหลวง', provinceCode: pCode, sourceUrl: dohWfs, data: doh, note: `ระบบดาวน์โหลดอัตโนมัติตามขอบเขต ${envelope.join(', ')}`, versionLabel: dohLayerYear ? `บัญชีผิวทาง ทล. ปี ${dohLayerYear}` : '' });
                    storeReferenceDataset({ title: 'โครงข่ายถนน ทช. ในขอบเขตหน่วย', category: 'road_drr', provider: 'กรมทางหลวงชนบท', provinceCode: pCode, sourceUrl: drrLayer, data: drr, note: `ระบบดาวน์โหลดอัตโนมัติตามขอบเขต ${envelope.join(', ')}`, versionLabel: drrYears.length ? `โครงข่าย ทช. ปีงบประมาณ ${drrYears.join(', ')}` : '' });
                    if (hierarchyRes.status === 'fulfilled') {
                      storeReferenceDataset({ title: 'ชั้นลำดับศักดิ์และบทบาทสายทาง ทล. (HGDS) ในขอบเขตหน่วย', category: 'road_doh_hierarchy', provider: 'กรมทางหลวง', provinceCode: pCode, sourceUrl: dohWfs, data: hierarchyRes.value, note: `ระบบดาวน์โหลดอัตโนมัติชั้น ${DOHHierarchyLayer}`, versionLabel: dohLayerYear ? `โครงข่ายลำดับศักดิ์ ทล. ปี ${dohLayerYear}` : '' });
                    }
                    if (transferRes.status === 'fulfilled') {
                      storeReferenceDataset({ title: 'ชั้นทางหลวงถ่ายโอน อปท. (ทถ. ที่บันทึกในระบบ ทล.)', category: 'road_local_transfer', provider: 'กรมทางหลวง / อปท.', provinceCode: pCode, sourceUrl: dohWfs, data: transferRes.value, note: `ระบบดาวน์โหลดอัตโนมัติชั้น ${DOHTransferLayer}`, versionLabel: dohLayerYear ? `ทางหลวงถ่ายโอน ปี ${dohLayerYear}` : '' });
                    }
                    if (roadsideRes.status === 'fulfilled') {
                      storeReferenceDataset({ title: 'ชั้นเขตทางริมถนน ทล. (HGDS Roadside ROW)', category: 'road_doh_roadside', provider: 'กรมทางหลวง', provinceCode: pCode, sourceUrl: dohWfs, data: roadsideRes.value, note: `ระบบดาวน์โหลดอัตโนมัติชั้น ${DOHRoadsideLayer}`, versionLabel: dohLayerYear ? `เขตทางริมถนน ทล. ปี ${dohLayerYear}` : '' });
                    }
                  });
                  clearRefError(pCode, 'roads');
                }
              } catch (error) {
                const reason = setRefError(pCode, 'roads', error);
                job.warnings.push(`ถนน ทล./ทช. (${pCode}): ${reason}`);
              }
              if (job.status !== 'running') break;
              try {
                if (!db.prepare(`SELECT 1 FROM reference_datasets WHERE category='land_use' AND province_code=? AND feature_count>0 LIMIT 1`).get(pCode)) {
                  job.stageLabel = `ขั้น 1/4 · โหลดชั้นการใช้ที่ดิน LDD จังหวัดรหัส ${pCode}…`;
                  await importProvinceLdd(pCode);
                  clearRefError(pCode, 'landUse');
                }
              } catch (error) {
                const reason = setRefError(pCode, 'landUse', error);
                job.warnings.push(`LDD (${pCode}): ${reason}`);
              }
            }
            if (job.status === 'running') {
              try {
                const hasDrrSurf = db.prepare(`SELECT 1 FROM drr_surface_datasets LIMIT 1`).get();
                if (!hasDrrSurf) { await updateDrrSurface(); clearRefError('*', 'surfaceDrr'); }
              } catch (error) {
                const reason = setRefError('*', 'surfaceDrr', error);
                job.warnings.push(`ผิวทาง ทช.: ${reason}`);
              }
            }
          }

          // Stage 2: Factor 5 Parcel Width (for all branches that have a GPKG)
          if (job.status === 'running' && branchesWithGpkg.length) {
            job.stage = 'parcel_width';
            job.stageIndex = runAllFactors ? 2 : 1;
            job.stageLabel = runAllFactors
              ? 'ขั้น 2/4 · วิเคราะห์ข้อ 5 (ความกว้างเขตทางจากรูปแปลง GPKG)'
              : 'วิเคราะห์ข้อ 5 (ความกว้างเขตทางจากรูปแปลง GPKG)';
            for (const bGroup of branchesWithGpkg) {
              if (job.status !== 'running') break;
              const pendingIds = [];
              const pendingUnits = new Map();
              for (const item of bGroup.units) {
                if (job.status !== 'running') break;
                try {
                  const current = getUnit(item.id);
                  const saved = currentParcelWidth(current, bGroup.gpkg);
                  const parsedSaved = saved ? JSON.parse(saved.result) : null;
                  if (parsedSaved && parsedSaved.method === 'gpkg_road_chanote_corridor_median') {
                    job.reused++;
                    if (parsedSaved.status === 'estimate_review') job.estimated++;
                    else job.review++;
                    job.done++;
                  } else {
                    pendingIds.push(current.id);
                    pendingUnits.set(current.id, current);
                  }
                } catch (error) {
                  job.errors.push({ unitId: item.id, message: error.message });
                  job.done++;
                }
              }
              if (pendingIds.length && job.status === 'running') {
                try {
                  const inputRevision = parcelFileRevision(bGroup.gpkg).key;
                  await analyseParcelWidthBatch({
                    database,
                    gpkg: bGroup.gpkg,
                    unitIds: pendingIds,
                    shouldCancel: () => job.status !== 'running',
                    onResult: (unitId, result) => {
                      saveParcelWidth(pendingUnits.get(unitId), bGroup.gpkg, result, inputRevision);
                      if (result.status === 'estimate_review') job.estimated++;
                      else job.review++;
                      job.done++;
                    },
                    onError: (unitId, error) => {
                      job.errors.push({ unitId, message: error.message });
                      job.done++;
                    }
                  });
                } catch (error) {
                  job.errors.push({ unitId: `batch:${bGroup.branchCode}`, message: error.message });
                }
              }
            }
          }

          // Stage 3: Factors 1, 2, 3–5 official, 6
          if (runAllFactors && job.status === 'running') {
            try {
              job.stage = 'factors_126';
              job.stageIndex = 3;
              job.stageLabel = 'ขั้น 3/4 · วิเคราะห์ข้อ 1, 2, 6 (ทล./ทช./LDD/ผังเมือง DPT)';
              await execNodeScript('./batch-analyze-offline.mjs');
            } catch (error) {
              job.errors.push({ unitId: 'factors_126', message: error.message });
            }
          }

          // Stage 4: Factors 1/3/4 OSM, 2 OSM 200m, 5/6 DPT PLRC/LAW, 7 POI 2km
          if (runAllFactors && job.status === 'running') {
            try {
              job.stage = 'factors_347';
              job.stageIndex = 4;
              job.stageLabel = 'ขั้น 4/4 · วิเคราะห์ข้อ 3–4 และ 7 (OSM + DGA POI 2 กม.)';
              await execNodeScript('./enrich-all-7-factors.mjs', offline ? ['--offline'] : []);
            } catch (error) {
              job.errors.push({ unitId: 'factors_347', message: error.message });
            }
          }

          if (job.status === 'running') {
            job.stage = 'done';
            const incomplete = job.errors.length > 0 || job.warnings.length > 0 || (runAllFactors && branchesWithoutGpkg.length > 0);
            job.stageLabel = incomplete ? 'วิเคราะห์เสร็จบางส่วน · ตรวจข้อผิดพลาดและหลักฐานที่ขาด' : 'วิเคราะห์ครบทั้ง 7 ปัจจัยแล้ว';
            job.status = incomplete ? 'partial' : 'complete';
          } else if (job.status === 'cancelling') {
            job.stageLabel = 'หยุดงานวิเคราะห์แล้ว';
            job.status = 'cancelled';
          }
          job.finishedAt = new Date().toISOString();
          } catch (fatalError) {
            job.errors.push({ unitId: 'batch', message: fatalError?.message || String(fatalError) });
            job.stageLabel = 'งานวิเคราะห์หยุดทำงานเนื่องจากข้อผิดพลาด';
            job.status = 'failed';
            job.finishedAt = new Date().toISOString();
          }
        });
        return send(res, 202, job);
      }
      if (req.method === 'GET' && (path === '/api/parcel-width/batch' || path === '/api/analyze-all-7/batch')) {
        const id = url.searchParams.get('id');
        const job = id
          ? parcelWidthJobs.get(id)
          : [...parcelWidthJobs.values()].at(-1) || null;
        if (!id && !job) return send(res, 200, { active: false, job: null });
        return send(res, job ? 200 : 404, job || { error: 'ไม่พบงานวิเคราะห์นี้ (อาจมีการรีสตาร์ตเซิร์ฟเวอร์)' });
      }
      if (req.method === 'POST' && (path === '/api/parcel-width/batch/cancel' || path === '/api/analyze-all-7/batch/cancel')) {
        const body = requestBody(await readBody(req));
        const job = parcelWidthJobs.get(String(body.id || ''));
        if (!job) throw Error('ไม่พบงานวิเคราะห์');
        if (job.status === 'running') {
          job.status = 'cancelling';
          job.stageLabel = 'กำลังหยุดงานวิเคราะห์…';
          batchChildren.get(job.id)?.kill();
        }
        return send(res, 200, job);
      }
      const dohRoute = path.match(/^\/api\/doh-route-(23|231)$/)?.[1];
      const onlineRoute = path.match(/^\/api\/doh-route-([1-9][0-9]{0,3})\/online$/)?.[1];
      if (req.method === 'GET' && onlineRoute) {
        const selectedId = url.searchParams.get('id') || '';
        const units = db.prepare(`SELECT id,code,name,geometry FROM units
          WHERE instr(name, 'ทางหลวง') > 0 OR instr(name, 'ทล') > 0 OR id=?`).all(selectedId);
        try {
          return send(res, 200, await loadDohOnline(onlineRoute, units, selectedId));
        } catch (error) {
          const fallback = loadDohOfflineFallback(onlineRoute, units, selectedId);
          if (fallback) return send(res, 200, fallback);
          return send(res, 502, { error: error.message });
        }
      }
      if (req.method === 'GET' && path === '/api/drr-route/online') {
        const route = (url.searchParams.get('route') || '').replace(/\s+/g, '');
        if (!/^[ก-ฮ]{1,4}\.[0-9]{4}$/u.test(route)) return send(res, 400, { error: 'ระบุรหัส ทช. เช่น อบ.4005' });
        const selectedId = url.searchParams.get('id') || '';
        const units = db.prepare(`SELECT id,code,name,geometry FROM units
          WHERE instr(name, 'ทางหลวงชนบท') > 0 OR instr(name, 'ทช') > 0 OR id=?`).all(selectedId);
        const { dataset: surfaceDs, byCode } = latestDrrSurfaceInfo([route]);
        try {
          return send(res, 200, await loadDrrOnline(route, units, selectedId, { dataset: surfaceDs, rows: byCode.get(route) || [] }));
        } catch (error) {
          const fallback = loadDrrOfflineFallback(route, units, selectedId);
          if (fallback) return send(res, 200, fallback);
          return send(res, 502, { error: error.message });
        }
      }
      if (req.method === 'GET' && dohRoute) {
        const raw = await readFile(new URL(`./doh-route-${dohRoute}.json`, import.meta.url), 'utf8').catch(error => {
          if (error?.code === 'ENOENT') return null;
          throw error;
        });
        if (raw === null) return send(res, 404, { error: 'ชุดข้อมูลรายช่วงนี้ไม่ได้อยู่ในชุดติดตั้ง กรุณาโหลดจากกรมทางหลวงออนไลน์' });
        const dataset = JSON.parse(raw);
        return send(res, 200, dataset);
      }
      if (path === '/api/streetview-pos') {
        if (req.headers.origin) {
          res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
          res.setHeader('Vary', 'Origin');
        }
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
        if (req.method === 'POST') {
          const body = requestBody(await readBody(req));
          const lat = Number(body.lat), lng = Number(body.lng);
          const heading = body.heading != null && Number.isFinite(Number(body.heading)) ? Number(body.heading) : null;
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
            return send(res, 400, { error: 'พิกัด Street View ไม่ถูกต้อง' });
          }
          globalThis.__latestStreetViewPos = { lat, lng, heading, updatedAt: Date.now() };
          return send(res, 200, { ok: true });
        }
        if (req.method === 'GET') {
          return send(res, 200, { pos: globalThis.__latestStreetViewPos || null });
        }
      }
      if (req.method === 'GET' && path === '/api/map-units') {
        const provinceScope = url.searchParams.get('scope') === 'province';
        const bbox = (url.searchParams.get('bbox') || '').split(',').map(Number);
        if (!provinceScope && (bbox.length !== 4 || bbox.some(v => !Number.isFinite(v)) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3])) {
          throw Error('ต้องระบุกรอบแผนที่ bbox เป็น west,south,east,north');
        }
        const province = (url.searchParams.get('province') || '').trim();
        if (provinceScope && !/^\d{2}$/.test(province)) throw Error('ต้องระบุรหัสจังหวัดเพื่อแสดงทุกท่อน');
        const owner = (url.searchParams.get('owner') || '').trim();
        const search = (url.searchParams.get('search') || '').trim();
        if (!['', 'doh', 'drr', 'other'].includes(owner)) throw Error('ตัวกรองประเภทถนนไม่ถูกต้อง');
        const rows = db.prepare(`SELECT id,code,name,geometry,geometry_version,province_code,branch_code
          FROM units WHERE excluded_from_auto=0
            ${provinceScope ? 'AND province_code=?' : 'AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=? AND (province_code=? OR ?=\'\')'}
          ORDER BY code,name,id`)
          .all(...(provinceScope ? [province] : [bbox[0], bbox[2], bbox[1], bbox[3], province, province]))
          .filter(unit => matchesBulkUnitFilter(unit, { owner, search }));
        const visibleIds = rows.map(unit => unit.id);
        const forVisible = (sql, order) => {
          const records = [];
          for (let i = 0; i < visibleIds.length; i += 400) {
            const ids = visibleIds.slice(i, i + 400);
            records.push(...db.prepare(`${sql} WHERE unit_id IN (${ids.map(() => '?').join(',')}) ${order}`).all(...ids));
          }
          return records;
        };
        const f1Map = new Map();
        for (const r of forVisible(`SELECT unit_id,geometry_version,selected_type FROM unit_access_assessments`,
          'ORDER BY assessment_year DESC,updated_at DESC')) {
          const key = `${r.unit_id}:${r.geometry_version}`;
          if (!f1Map.has(key)) f1Map.set(key, r);
        }
        const f2Map = new Map();
        for (const r of forVisible(`SELECT unit_id,geometry_version,selected_use FROM unit_landuse_assessments`,
          'ORDER BY assessment_year DESC,updated_at DESC')) {
          const key = `${r.unit_id}:${r.geometry_version}`;
          if (!f2Map.has(key)) f2Map.set(key, r);
        }
        const fcMap = new Map();
        for (const r of forVisible(`SELECT unit_id, geometry_version, f3_surface, f4_width_m, f5_row_m, f6_group, f7_status, reviewer FROM unit_factor_confirmations`,
          'ORDER BY assessment_year DESC, confirmed_at DESC')) {
          const key = `${r.unit_id}:${r.geometry_version}`;
          if (!fcMap.has(key)) fcMap.set(key, r);
        }
        const photoMap = new Map();
        for (const p of forVisible(`SELECT unit_id, gps_lat, gps_lng, pin_lat, pin_lng, location_source FROM unit_field_photos`, 'ORDER BY id DESC')) {
          const key = String(p.unit_id);
          if (!photoMap.has(key)) photoMap.set(key, { count: 0, pins: [] });
          const entry = photoMap.get(key);
          entry.count++;
          const isPin = p.location_source === 'manual_pin';
          const lat = isPin ? p.pin_lat : (p.gps_lat ?? p.pin_lat);
          const lng = isPin ? p.pin_lng : (p.gps_lng ?? p.pin_lng);
          if (Number.isFinite(lat) && Number.isFinite(lng) && entry.pins.length < 30) {
            entry.pins.push({ lat, lng, source: p.location_source || 'device_gps' });
          }
        }
        const surveyMap = new Map();
        for (const s of forVisible(`SELECT unit_id, geometry_version, f1, f2, f3, f4, f5, f6, f7 FROM unit_field_surveys`, 'ORDER BY round_no DESC, id DESC')) {
          const key = `${s.unit_id}:${s.geometry_version || 1}`;
          if (!surveyMap.has(key)) surveyMap.set(key, { rounds: 0, factors: new Set() });
          const entry = surveyMap.get(key);
          entry.rounds++;
          if (s.f1) entry.factors.add(1);
          if (s.f2) entry.factors.add(2);
          if (s.f3) entry.factors.add(3);
          if (s.f4 !== '' && s.f4 != null) entry.factors.add(4);
          if (s.f5 !== '' && s.f5 != null) entry.factors.add(5);
          if (s.f6) entry.factors.add(6);
          if (s.f7) entry.factors.add(7);
        }
        return send(res, 200, {
          units: rows.map(u => {
            const key = `${u.id}:${u.geometry_version || 1}`;
            const fc = fcMap.get(key);
            const confirmedFactors = [];
            if (f1Map.get(key)?.selected_type) confirmedFactors.push(1);
            if (f2Map.get(key)?.selected_use) confirmedFactors.push(2);
            if (fc?.f3_surface) confirmedFactors.push(3);
            if (fc?.f4_width_m != null) confirmedFactors.push(4);
            if (fc?.f5_row_m != null) confirmedFactors.push(5);
            if (fc?.f6_group) confirmedFactors.push(6);
            if (fc?.f7_status) confirmedFactors.push(7);
            const ph = photoMap.get(String(u.id));
            const sv = surveyMap.get(key);
            return {
              ...u,
              confirmed_count: confirmedFactors.length,
              confirmed_factors: confirmedFactors,
              confirmed_reviewer: fc?.reviewer || '',
              field_photo_count: ph?.count || 0,
              field_photo_pins: ph?.pins || [],
              field_round_count: sv?.rounds || 0,
              field_factors: sv ? [...sv.factors].sort((a, b) => a - b) : [],
              geometry: JSON.parse(u.geometry)
            };
          }),
          truncated: false
        });
      }
      if (req.method === 'GET' && path === '/api/units') {
        const search = (url.searchParams.get('q') || '').trim();
        const province = (url.searchParams.get('province') || '').trim();
        const branch = (url.searchParams.get('branch') || '').trim();
        const statusFilter = (url.searchParams.get('status') || '').trim();
        const rows = db.prepare(`
          SELECT u.id, u.code, u.name, u.province_code, u.branch_code, u.geometry_version, u.alignment_status, u.excluded_from_auto,
            (SELECT status FROM unit_access_assessments a WHERE a.unit_id=u.id AND a.geometry_version=u.geometry_version ORDER BY a.assessment_year DESC LIMIT 1) AS f1_status,
            (SELECT selected_type FROM unit_access_assessments a WHERE a.unit_id=u.id AND a.geometry_version=u.geometry_version ORDER BY a.assessment_year DESC LIMIT 1) AS f1_selected,
            (SELECT suggested_type FROM unit_access_assessments a WHERE a.unit_id=u.id AND a.geometry_version=u.geometry_version ORDER BY a.assessment_year DESC LIMIT 1) AS f1_suggested,
            (SELECT status FROM unit_landuse_assessments l WHERE l.unit_id=u.id AND l.geometry_version=u.geometry_version ORDER BY l.assessment_year DESC LIMIT 1) AS f2_status,
            (SELECT previous_use FROM unit_landuse_assessments l WHERE l.unit_id=u.id AND l.geometry_version=u.geometry_version ORDER BY l.assessment_year DESC LIMIT 1) AS f2_previous,
            (SELECT suggested_use FROM unit_landuse_assessments l WHERE l.unit_id=u.id AND l.geometry_version=u.geometry_version ORDER BY l.assessment_year DESC LIMIT 1) AS f2_suggested,
            (SELECT selected_use FROM unit_landuse_assessments l WHERE l.unit_id=u.id AND l.geometry_version=u.geometry_version ORDER BY l.assessment_year DESC LIMIT 1) AS f2_selected,
            (SELECT count(*) FROM unit_field_photos fp WHERE fp.unit_id=u.id) AS field_photo_count,
            (SELECT count(*) FROM unit_field_surveys fs WHERE fs.unit_id=u.id AND fs.geometry_version=u.geometry_version) AS field_round_count
          FROM units u
          WHERE (instr(lower(u.code || ' ' || u.name || ' ' || u.id), lower(?)) > 0 OR ?='')
            AND (u.province_code=? OR ?='')
            AND (u.branch_code=? OR ?='')
          ORDER BY u.province_code, u.branch_code, u.code, u.name, u.id
        `).all(search, search, province, province, branch, branch);
        const filtered = rows.filter(r => {
          if (statusFilter === 'alignment_pending') return (r.alignment_status || 'pending') === 'pending';
          if (statusFilter === 'alignment_verified') return r.alignment_status === 'verified';
          if (statusFilter === 'f1_pending') return r.f1_status !== 'reviewed';
          if (statusFilter === 'f2_pending') return r.f2_status !== 'reviewed';
          if (statusFilter === 'needs_review') return (r.alignment_status || 'pending') !== 'verified' || r.f1_status !== 'reviewed' || r.f2_status !== 'reviewed';
          if (statusFilter === 'reviewed_all') return r.f1_status === 'reviewed' && r.f2_status === 'reviewed';
          if (statusFilter === 'has_field_data') return (Number(r.field_photo_count) || 0) > 0 || (Number(r.field_round_count) || 0) > 0;
          if (statusFilter === 'has_field_photos') return (Number(r.field_photo_count) || 0) > 0;
          return true;
        });
        const branchCounts = new Map();
        for (const r of rows) {
          if (!r.branch_code) continue;
          const k = `${r.province_code}|${r.branch_code}`;
          const prev = branchCounts.get(k) || { provinceCode: r.province_code, branchCode: r.branch_code, unitCount: 0 };
          prev.unitCount++;
          branchCounts.set(k, prev);
        }
        return send(res, 200, {
          total: db.prepare('SELECT count(*) AS total FROM units').get().total,
          filteredTotal: filtered.length,
          stats: {
            inScope: rows.length,
            alignmentVerified: rows.filter(r => r.alignment_status === 'verified').length,
            f1Reviewed: rows.filter(r => r.f1_status === 'reviewed').length,
            f2Reviewed: rows.filter(r => r.f2_status === 'reviewed').length
          },
          branches: [...branchCounts.values()],
          units: filtered
        });
      }
      if (req.method === 'GET' && path === '/api/province-readiness') {
        const prov = (url.searchParams.get('province') || '').trim();
        const refs = db.prepare(`SELECT category, province_code, title, version_label, feature_count, imported_at FROM reference_datasets ORDER BY id DESC`).all();
        const zoningProv = refs.filter(r => r.category === 'zoning' && (!prov || r.province_code === prov || r.title.includes(`จังหวัดรหัส ${prov}`)));
        const lddProv = refs.filter(r => r.category === 'land_use' && (!prov || r.province_code === prov));
        const forProvince = category => refs.filter(r => r.category === category && (!prov || r.province_code === prov));
        const roadsDoh = forProvince('road_doh');
        const roadsDrr = forProvince('road_drr');
        const dohHierarchy = forProvince('road_doh_hierarchy');
        const localTransfer = forProvince('road_local_transfer');
        const trafficDohPoints = forProvince('traffic_doh_points');
        const dohJunctions = forProvince('road_doh_junctions');
        const dohMedians = forProvince('road_doh_medians');
        const dohSidewalks = forProvince('road_doh_sidewalks');
        const dohRoadside = forProvince('road_doh_roadside');
        const dohDrainage = forProvince('road_doh_drainage');
        const trafficDoh = db.prepare(`SELECT data_year, record_count, downloaded_at FROM traffic_datasets WHERE provider='กรมทางหลวง' ORDER BY id DESC LIMIT 1`).get() || null;
        const trafficDrr = db.prepare(`SELECT data_year, record_count, downloaded_at FROM traffic_datasets WHERE provider='กรมทางหลวงชนบท' ORDER BY id DESC LIMIT 1`).get() || null;
        const surfaceDrr = db.prepare(`SELECT data_year, record_count, downloaded_at FROM drr_surface_datasets ORDER BY id DESC LIMIT 1`).get() || null;
        return send(res, 200, {
          provinceCode: prov,
          evidenceProgress: db.prepare(`SELECT count(*) total,
            sum(CASE WHEN u.alignment_status='verified' THEN 1 ELSE 0 END) alignmentVerified,
            sum(CASE WHEN EXISTS(SELECT 1 FROM runs r JOIN osm_roads o ON o.run_id=r.id WHERE r.unit_id=u.id AND r.geometry_version=u.geometry_version) THEN 1 ELSE 0 END) osmRoadUnits,
            sum(CASE WHEN EXISTS(SELECT 1 FROM road_register rr WHERE rr.unit_id=u.id) THEN 1 ELSE 0 END) registerUnits,
            sum(CASE WHEN EXISTS(SELECT 1 FROM unit_access_assessments a WHERE a.unit_id=u.id AND a.geometry_version=u.geometry_version) THEN 1 ELSE 0 END) analyzedF1,
            sum(CASE WHEN EXISTS(SELECT 1 FROM unit_landuse_assessments a WHERE a.unit_id=u.id AND a.geometry_version=u.geometry_version) THEN 1 ELSE 0 END) analyzedF2
            FROM units u WHERE (?='' OR u.province_code=?) AND coalesce(u.excluded_from_auto,0)=0`).get(prov, prov),
          zoning: { ready: zoningProv.length > 0, layers: zoningProv.length, latestAt: zoningProv[0]?.imported_at || null, lastError: zoningProv.length ? null : getRefError(prov, 'zoning') },
          landUse: { ready: lddProv.length > 0, title: lddProv[0]?.title || '', version: lddProv[0]?.version_label || '', featureCount: lddProv[0]?.feature_count || 0, lastError: lddProv.length ? null : getRefError(prov, 'landUse') },
          roadsDoh: { ready: roadsDoh.length > 0, latestAt: roadsDoh[0]?.imported_at || null, lastError: roadsDoh.length ? null : getRefError(prov, 'roads') },
          roadsDrr: { ready: roadsDrr.length > 0, latestAt: roadsDrr[0]?.imported_at || null, lastError: roadsDrr.length ? null : getRefError(prov, 'roads') },
          lastErrors: {
            zoning: zoningProv.length ? null : getRefError(prov, 'zoning'),
            roads: (roadsDoh.length && roadsDrr.length) ? null : getRefError(prov, 'roads'),
            trafficDoh: (trafficDoh || trafficDohPoints.length) ? null : getRefError('*', 'trafficDoh'),
            trafficDrr: trafficDrr ? null : getRefError('*', 'trafficDrr'),
            surfaceDrr: surfaceDrr ? null : getRefError('*', 'surfaceDrr'),
            landUse: lddProv.length ? null : getRefError(prov, 'landUse')
          },
          dohHierarchy: { ready: dohHierarchy.length > 0, latestAt: dohHierarchy[0]?.imported_at || null },
          localTransfer: { ready: localTransfer.length > 0, latestAt: localTransfer[0]?.imported_at || null },
          trafficDohPoints: { ready: trafficDohPoints.length > 0, latestAt: trafficDohPoints[0]?.imported_at || null },
          dohJunctions: { ready: dohJunctions.length > 0, latestAt: dohJunctions[0]?.imported_at || null },
          dohMedians: { ready: dohMedians.length > 0, latestAt: dohMedians[0]?.imported_at || null },
          dohSidewalks: { ready: dohSidewalks.length > 0, latestAt: dohSidewalks[0]?.imported_at || null },
          dohRoadside: { ready: dohRoadside.length > 0, latestAt: dohRoadside[0]?.imported_at || null },
          dohDrainage: { ready: dohDrainage.length > 0, latestAt: dohDrainage[0]?.imported_at || null },
          trafficDoh,
          trafficDrr,
          surfaceDrr
        });
      }
      if (req.method === 'GET' && path === '/api/export-summary') {
        const unitId = (url.searchParams.get('id') || '').trim();
        const search = (url.searchParams.get('q') || '').trim();
        const province = (url.searchParams.get('province') || '').trim();
        const branch = (url.searchParams.get('branch') || '').trim();
        const format = (url.searchParams.get('format') || 'csv').toLowerCase();
        const includeExcluded = url.searchParams.get('includeExcluded') === '1';
        const units = unitId
          ? db.prepare(`SELECT * FROM units WHERE id=?`).all(unitId)
          : db.prepare(`SELECT * FROM units
            WHERE (instr(lower(code || ' ' || name || ' ' || id), lower(?)) > 0 OR ?='')
              AND (province_code=? OR ?='')
              AND (branch_code=? OR ?='')
              ${includeExcluded ? '' : 'AND COALESCE(excluded_from_auto, 0) != 1'}
            ORDER BY province_code, branch_code, code, name, id`).all(search, search, province, province, branch, branch);
        const currentGpkgByBranch = new Map([...new Set(units.map(u => u.branch_code))]
          .map(code => [code, latestBranchGpkgSync(gpkgDirectory, code)]));
        const rows = units.map(u => {
          const origRow = db.prepare(`SELECT payload FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original' ORDER BY id LIMIT 1`).get(u.id);
          const origPayload = origRow ? JSON.parse(origRow.payload) : null;
          const origFields = origPayload?.fields || {};
          const f1 = db.prepare(`SELECT * FROM unit_access_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(u.id, u.geometry_version || 1);
          const f1Ev = f1?.evidence ? JSON.parse(f1.evidence) : {};
          const f2 = db.prepare(`SELECT * FROM unit_landuse_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(u.id, u.geometry_version || 1);
          const f2Ev = f2?.evidence ? JSON.parse(f2.evidence) : {};
          const fc = db.prepare(`SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC, confirmed_at DESC LIMIT 1`).get(u.id, u.geometry_version || 1) || null;
          const confirmedCount = [
            Boolean(f1?.selected_type),
            Boolean(f2?.selected_use),
            Boolean(fc?.f3_surface),
            fc?.f4_width_m != null && Number.isFinite(Number(fc.f4_width_m)),
            fc?.f5_row_m != null && Number.isFinite(Number(fc.f5_row_m)),
            Boolean(fc?.f6_group),
            Boolean(fc?.f7_status)
          ].filter(Boolean).length;
          const confirmedReviewer = fc?.reviewer || f2Ev?.review?.reviewer || f1Ev?.review?.reviewer || '';
          const confirmedAt = fc?.confirmed_at || f2Ev?.review?.reviewedAt || f1Ev?.review?.reviewedAt || '';
          const zr = db.prepare(`SELECT result FROM zoning_results WHERE unit_id=? AND geometry_version=?`).get(u.id, u.geometry_version || 1);
          const z = zr ? withZoningCoverage(JSON.parse(zr.result)) : null;
          const topZ = z?.groups?.[0] || null;
          const reg = db.prepare(`SELECT surface, carriageway_m, right_of_way_m, provider, source FROM road_register WHERE unit_id=? ORDER BY id DESC LIMIT 1`).get(u.id);
          const regProviderLabel = reg ? ({ doh: 'เอกสาร ทล.', drr: 'เอกสาร ทช.', local: 'เอกสาร ทถ.' }[reg.provider] || (reg.source ? `เอกสาร (${reg.source})` : 'เอกสารทะเบียนทาง')) : '';
          const currentGpkg = currentGpkgByBranch.get(u.branch_code);
          const f5row = currentParcelWidth(u, currentGpkg);
          const f5 = f5row ? JSON.parse(f5row.result) : null;
          const lastPoiRun = db.prepare(`SELECT id, run_kind FROM runs WHERE unit_id=? AND geometry_version=?
            AND run_kind IN ('official_verified','osm_dga_poi_2km')
            ORDER BY CASE run_kind WHEN 'official_verified' THEN 0 ELSE 1 END,id DESC LIMIT 1`)
            .get(u.id, u.geometry_version || 1)
            || db.prepare(`SELECT id, run_kind FROM runs WHERE unit_id=? AND geometry_version=?
              AND run_kind='osm_candidates' ORDER BY id DESC LIMIT 1`)
              .get(u.id, u.geometry_version || 1) || null;
          const ringCounts = [1, 2, 3, 4].map(ring => lastPoiRun
            ? db.prepare(`SELECT count(*) AS c FROM poi_points WHERE run_id=? AND ring=?`).get(lastPoiRun.id, ring).c : '');
          const officialMatches = ['road_doh', 'road_drr']
            .flatMap(cat => f1Ev?.official?.find(o => o.category === cat)?.matches || [])
            .filter(m => m.codeMatch || m.insideM >= 15);
          const roadsideMatches = summarizeDohRoadsideSpecs(f1Ev?.officialRoadside || [], extractOfficialRouteInfo(u.name).route);
          const officialSurfaceMatch = officialMatches.find(m => m.surface) || null;
          const officialSurface = officialSurfaceMatch?.surface || '';
          const officialCarriagewayMatch = officialMatches.find(m => m.carriagewayM != null) || null;
          const officialCarriageway = officialCarriagewayMatch?.carriagewayM ?? '';
          const officialRowMatch = officialMatches.find(m => m.rightOfWayM != null) || null;
          const roadsideRowMatch = roadsideMatches.find(m => m.rightOfWayM != null) || null;
          const officialRow = officialRowMatch?.rightOfWayM ?? roadsideRowMatch?.rightOfWayM ?? '';
          const ownerShort = owner => owner === 'กรมทางหลวง' ? 'กรมทางหลวง (ทล.)' : owner === 'กรมทางหลวงชนบท' ? 'กรมทางหลวงชนบท (ทช.)' : (owner || 'หน่วยงานเจ้าของทาง');
          const f3SourceLabel = reg?.surface ? regProviderLabel : (officialSurfaceMatch ? ownerShort(officialSurfaceMatch.owner) : '');
          const f4SourceLabel = reg?.carriageway_m != null ? regProviderLabel : (officialCarriagewayMatch ? ownerShort(officialCarriagewayMatch.owner) : '');
          const f5DocSourceLabel = reg?.right_of_way_m != null ? regProviderLabel : (officialRowMatch ? ownerShort(officialRowMatch.owner) : (roadsideRowMatch ? 'กรมทางหลวง (ทล.)' : ''));
          const matchedF5Widths = Array.isArray(f5?.samples)
            ? f5.samples.filter(s => s?.quality === 'matched' && Number.isFinite(Number(s.widthM))).map(s => Number(s.widthM)).sort((a, b) => a - b)
            : [];
          const f5P25 = matchedF5Widths.length >= 4 ? matchedF5Widths[Math.floor(0.25 * (matchedF5Widths.length - 1))] : null;
          const f5P75 = matchedF5Widths.length >= 4 ? matchedF5Widths[Math.floor(0.75 * (matchedF5Widths.length - 1))] : null;
          const topLdd = Array.isArray(f2Ev?.ldd?.groups) && f2Ev.ldd.groups.length ? f2Ev.ldd.groups[0] : null;
          const f2LddTop = topLdd
            ? `${topLdd.name || topLdd.code}${topLdd.percent != null ? ` (${Number(topLdd.percent).toFixed(0)}%)` : ''}`
            : '';
          const osmRoadTop = Array.isArray(f1Ev?.osmLocalRoad) && f1Ev.osmLocalRoad.length ? f1Ev.osmLocalRoad[0] : null;
          const osmRoadSurface = f1Ev?.osmLocalRoad?.find(r => r.surface)?.surface || '';
          const osmRoadLanes = f1Ev?.osmLocalRoad?.find(r => r.lanes != null)?.lanes ?? '';
          const osmRoadWidth = f1Ev?.osmLocalRoad?.find(r => r.width != null)?.width ?? '';
          const dptPlanRow = Array.isArray(f1Ev?.dptRoadPlan) && f1Ev.dptRoadPlan.length ? f1Ev.dptRoadPlan[0] : null;
          const dptLaw = z?.dptLaw || null;
          const f1OfficialLabel = officialMatches[0]
            ? `ซ้อนแนว ${officialMatches[0].owner === 'กรมทางหลวง' ? 'ทล.' : 'ทช.'}${officialMatches[0].code || ''} ยาว ${Number(officialMatches[0].insideM).toLocaleString('th-TH')} ม.`.trim()
            : (f1Ev?.localTransfer?.[0] ? `ซ้อนแนวถ่ายโอน ${f1Ev.localTransfer[0].assignName || 'อปท.'}` : '');
          const fieldPhotoCount = Number(db.prepare(`SELECT count(*) AS c FROM unit_field_photos WHERE unit_id=?`).get(u.id)?.c || 0);
          const fieldSurveys = db.prepare(`SELECT f1,f2,f3,f4,f5,f6,f7,note FROM unit_field_surveys WHERE unit_id=? AND geometry_version=? ORDER BY round_no DESC, id DESC`).all(u.id, u.geometry_version || 1);
          const fieldRoundCount = fieldSurveys.length;
          const fieldFactorSet = new Set();
          let fieldNote = '';
          for (const fsRow of fieldSurveys) {
            if (!fieldNote && fsRow.note) fieldNote = fsRow.note;
            if (fsRow.f1) fieldFactorSet.add(1);
            if (fsRow.f2) fieldFactorSet.add(2);
            if (fsRow.f3) fieldFactorSet.add(3);
            if (fsRow.f4 !== '' && fsRow.f4 != null) fieldFactorSet.add(4);
            if (fsRow.f5 !== '' && fsRow.f5 != null) fieldFactorSet.add(5);
            if (fsRow.f6) fieldFactorSet.add(6);
            if (fsRow.f7) fieldFactorSet.add(7);
          }
          const fieldFactors = [...fieldFactorSet].sort((a, b) => a - b);
          const confirmedFactorSet = new Set();
          if (f1?.selected_type) confirmedFactorSet.add(1);
          if (f2?.selected_use) confirmedFactorSet.add(2);
          if (fc?.f3_surface) confirmedFactorSet.add(3);
          if (fc?.f4_width_m != null) confirmedFactorSet.add(4);
          if (fc?.f5_row_m != null) confirmedFactorSet.add(5);
          if (fc?.f6_group) confirmedFactorSet.add(6);
          if (fc?.f7_status) confirmedFactorSet.add(7);
          const hasFieldData = fieldRoundCount > 0 || fieldPhotoCount > 0;
          const pcOnlyFactorCount = [...confirmedFactorSet].filter(f => !fieldFactorSet.has(f)).length;
          const dataSourceMode = hasFieldData && confirmedCount > 0
            ? (pcOnlyFactorCount === 0 ? 'field_only' : 'hybrid')
            : hasFieldData
              ? 'field_pending'
              : confirmedCount > 0
                ? 'pc_only'
                : 'pending';
          return {
            csvRow: {
              unit_id: u.id,
              code: u.code || '',
              name: u.name || '',
              province_code: u.province_code || '',
              branch_code: u.branch_code || '',
              geometry_version: u.geometry_version || 1,
              review_signature: reviewSignature({ ...u, geometry: JSON.parse(u.geometry) }),
              review_year: assessmentYear(),
              alignment_status: u.alignment_status || 'pending',
              alignment_reviewer: u.alignment_reviewer || '',
              f1_suggested: f1?.suggested_type || '',
              f1_selected: f1?.selected_type || '',
              f1_status: f1?.status || '',
              f1_reviewer: f1Ev.review?.reviewer || '',
              f2_previous_use: f2?.previous_use || origFields.LAND_USE || '',
              f2_suggested_use: f2?.suggested_use || '',
              f2_selected_use: f2?.selected_use || '',
              f2_status: f2?.status || '',
              f2_reviewer: f2Ev.review?.reviewer || '',
              gis_surface: origFields.STREET_TYP || '',
              gis_width_m: origFields.STREET_WID ?? '',
              doc_surface: reg?.surface || '',
              doc_carriageway_m: reg?.carriageway_m ?? '',
              doc_row_m: reg?.right_of_way_m ?? '',
              f5_status: f5?.status || 'not_computed',
              f5_measured_median_m: f5?.status === 'estimate_review' ? f5.estimateM : '',
              f5_proposed_whole_m: f5?.status === 'estimate_review' && f5.estimateM != null ? Math.floor(f5.estimateM) : '',
              f5_conversion: f5?.status === 'estimate_review' ? 'ตัดเศษทศนิยมลงเป็นเมตรเต็ม' : '',
              f5_computed_at: f5row?.computed_at || '',
              f5_source_gpkg: f5row?.gpkg_path || '',
              zoning_top_type: topZ ? (topZ.typeName || topZ.useCode) : '',
              zoning_top_pdf_group: topZ ? (topZ.pdfGroup || classifyDptPdfGroup(topZ.typeName))?.label || '' : '',
              zoning_top_percent: topZ ? Number(topZ.percent).toFixed(2) : '',
              zoning_coverage_exceeds_100: z?.coverageExceeds100 ? 'yes' : (z ? 'no' : ''),
              poi_counts_status: lastPoiRun ? lastPoiRun.run_kind : 'unsearched',
              poi_ring_1: ringCounts[0],
              poi_ring_2: ringCounts[1],
              poi_ring_3: ringCounts[2],
              poi_ring_4: ringCounts[3],
              confirmed_count: confirmedCount,
              confirmed_reviewer: confirmedReviewer,
              confirmed_at: confirmedAt,
              f3_confirmed: fc?.f3_surface || '',
              f4_confirmed_m: fc?.f4_width_m ?? '',
              f5_confirmed_m: fc?.f5_row_m ?? '',
              f6_confirmed_group: fc?.f6_group || '',
              f7_confirmed_status: fc?.f7_status || '',
              data_source_mode: dataSourceMode,
              field_round_count: fieldRoundCount,
              field_photo_count: fieldPhotoCount
            },
            htmlExtra: {
              street_rn: origFields.STREET_RN != null && origFields.STREET_RN !== '' ? String(origFields.STREET_RN) : '',
              street_value: origFields.STREET_VALUE ?? origFields.STREET_VAL ?? '',
              f1_previous_raw: origFields.STREET_DEP ?? '',
              f1_checked: Boolean(f1),
              f1_official_label: f1OfficialLabel,
              f1_osm_highway: osmRoadTop?.highway || '',
              f2_checked: Boolean(f2),
              f2_ldd_top: f2LddTop,
              f2_ldd_version: f2Ev?.ldd?.version || '',
              gis_row_m: origFields.right_of_way_width ?? origFields.STREET_ARE ?? '',
              gis_row_field: origFields.right_of_way_width != null && origFields.right_of_way_width !== '' ? 'right_of_way_width' : 'STREET_ARE',
              official_surface: officialSurface,
              official_carriageway_m: officialCarriageway,
              official_row_m: officialRow,
              f3_source_label: f3SourceLabel,
              f4_source_label: f4SourceLabel,
              f5_doc_source_label: f5DocSourceLabel,
              osm_surface: osmRoadSurface,
              osm_lanes: osmRoadLanes,
              osm_width_m: osmRoadWidth,
              dpt_plan_row_m: dptPlanRow?.rowM ?? '',
              dpt_plan_cat: dptPlanRow?.category || '',
              dpt_law_ref: dptLaw?.bookId ? `${dptLaw.lawType || 'L'} · ${dptLaw.bookId}` : '',
              f5_candidate_m: f5?.candidateM ?? '',
              f5_coverage: f5?.coverage ?? null,
              f5_p25_m: f5P25,
              f5_p75_m: f5P75,
              confirmed_count: confirmedCount,
              confirmed_reviewer: confirmedReviewer,
              confirmed_at: confirmedAt,
              confirmed_reason: fc?.reason || '',
              f3_confirmed: fc?.f3_surface || '',
              f3_confirmed_source: fc?.f3_source || '',
              f4_confirmed_m: fc?.f4_width_m ?? '',
              f4_confirmed_source: fc?.f4_source || '',
              f5_confirmed_m: fc?.f5_row_m ?? '',
              f5_confirmed_source: fc?.f5_source || '',
              f6_confirmed_group: fc?.f6_group || '',
              f6_confirmed_note: fc?.f6_note || '',
              f7_confirmed_status: fc?.f7_status || '',
              f7_confirmed_note: fc?.f7_note || '',
              data_source_mode: dataSourceMode,
              field_round_count: fieldRoundCount,
              field_photo_count: fieldPhotoCount,
              field_factors: fieldFactors,
              field_note: fieldNote
            }
          };
        });
        if (format === 'html') {
          const htmlRows = rows.map(item => ({ ...item.csvRow, ...item.htmlExtra }));
          const scopeFilters = unitId && htmlRows[0]
            ? { province: htmlRows[0].province_code, branch: htmlRows[0].branch_code, search: `${htmlRows[0].code || unitId} ${htmlRows[0].name || ''}`.trim() }
            : { search, province, branch };
          return send(res, 200, buildComparisonReportHtml({ rows: htmlRows, filters: scopeFilters }), 'text/html');
        }
        if (format === 'compare') {
          const photoStmt = db.prepare(`SELECT id, unit_id, branch_code, filename, rel_path, taken_at, gps_lat, gps_lng,
            gps_accuracy_m, location_source, pin_lat, pin_lng, reviewer, imported_at
            FROM unit_field_photos WHERE unit_id=? ORDER BY id`);
          const compareRows = rows.map(item => {
            const merged = { ...item.csvRow, ...item.htmlExtra };
            const gv = Number(merged.geometry_version) || 1;
            return {
              ...merged,
              _cmp: analyzeFactorDifferences(merged),
              fieldSurveySummary: summarizeFieldSurveys(merged.unit_id, gv),
              fieldPhotos: photoStmt.all(merged.unit_id)
            };
          });
          return send(res, 200, { generatedAt: new Date().toISOString(), count: compareRows.length, rows: compareRows });
        }
        const exportRows = rows.map(item => item.csvRow);
        if (format === 'json') {
          res.setHeader('Content-Disposition', 'attachment; filename="road-units-summary.json"');
          return send(res, 200, { exportedAt: new Date().toISOString(), count: exportRows.length, rows: exportRows });
        }
        const headers = exportRows.length ? Object.keys(exportRows[0]) : ['unit_id', 'code', 'name', 'province_code', 'branch_code'];
        const csv = '\uFEFF' + [headers.join(','), ...exportRows.map(r => headers.map(h => csvCell(r[h])).join(','))].join('\r\n');
        res.setHeader('Content-Disposition', 'attachment; filename="road-units-summary.csv"');
        return send(res, 200, csv, 'text/csv');
      }
      if (req.method === 'POST' && path === '/api/bulk-factor-review') {
        const body = requestBody(await readBody(req));
        const ids = [...new Set(Array.isArray(body.unitIds) ? body.unitIds : [])];
        const changes = (Array.isArray(body.changes) ? body.changes : [{ factor: body.factor, value: body.value }])
          .map(item => ({ factor: Number(item?.factor), value: String(item?.value ?? '').trim() }));
        const source = String(body.source ?? '').trim();
        const reason = String(body.reason ?? '').trim();
        const reviewer = String(body.reviewer ?? '').trim();
        const year = assessmentYear(body.year);
        if (!ids.length || ids.length > 200 || ids.some(id => typeof id !== 'string' || !id.trim())) throw Error('เลือกหน่วย 1–200 หน่วยต่อครั้ง');
        if (!changes.length || changes.length > 7 || new Set(changes.map(c => c.factor)).size !== changes.length ||
          changes.some(c => !Number.isInteger(c.factor) || c.factor < 1 || c.factor > 7)) throw Error('เลือกปัจจัย 1–7 โดยไม่ซ้ำกัน');
        for (const { factor, value } of changes) checkFactorReviewValue(factor, value);
        if (body.action === 'commit' && (!reviewer || !reason || !source)) throw Error('ระบุผู้ตรวจ เหตุผล และแหล่งหลักฐานก่อนบันทึก');
        const getCurrent = (unit, { factor, value }) => {
          const version = unit.geometry_version || 1;
          const a = db.prepare(`SELECT selected_type,suggested_type FROM unit_access_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, version);
          const l = db.prepare(`SELECT selected_use,suggested_use FROM unit_landuse_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, version);
          const fc = db.prepare(`SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, version);
          const confirmed = { 1: a?.selected_type || '', 2: l?.selected_use || '', 3: fc?.f3_surface || '',
            4: fc?.f4_width_m ?? '', 5: fc?.f5_row_m ?? '', 6: fc?.f6_group || '', 7: fc?.f7_status || '' };
          return { unitId: unit.id, code: unit.code, name: unit.name, geometryVersion: version, factor, value,
            current: String(confirmed[factor]), proposal: factor === 1 ? a?.suggested_type || '' : factor === 2 ? l?.suggested_use || '' : '',
            source: factor === 3 ? fc?.f3_source || '' : factor === 4 ? fc?.f4_source || '' : factor === 5 ? fc?.f5_source || '' : '',
            conflict: confirmed[factor] !== '' && String(confirmed[factor]) !== value };
        };
        const units = ids.map(id => getUnit(id));
        if (units.some(unit => Number(unit.excluded_from_auto) === 1)) {
          throw Error('ชุดที่เลือกมีหน่วยที่ยกเว้น กรุณานำออกจากรายการก่อนตรวจหรือบันทึก');
        }
        const rows = units.flatMap(unit => changes.map(change => getCurrent(unit, change)));
        const signature = createHash('sha256').update(JSON.stringify({ changes, rows, source, reason, reviewer, year })).digest('hex');
        if (body.action === 'preview') return send(res, 200, { rows, changes, count: units.length, conflictCount: rows.filter(r => r.conflict).length, signature });
        if (body.action !== 'commit') throw Error('action ต้องเป็น preview หรือ commit');
        if (body.signature !== signature) throw Error('ข้อมูลหน่วยเปลี่ยนหลังตรวจตัวอย่าง กรุณากดตรวจตัวอย่างใหม่');
        if (rows.some(r => r.conflict) && body.overwriteConfirmed !== true) throw Error('มีผลยืนยันเดิมต่างจากค่าชุดนี้ กรุณาตรวจรายการและเลือกอนุญาตให้แทนที่');
        const nowIso = new Date().toISOString();
        const auditIds = transact(db, () => {
          const savedIds = [];
          for (const { factor, value } of changes) {
            const factorRows = rows.filter(row => row.factor === factor);
            const result = db.prepare(`INSERT INTO bulk_factor_reviews(factor,value,source,reviewer,reason,unit_ids,before_json,reviewed_at)
              VALUES(?,?,?,?,?,?,?,?)`).run(factor,value,source,reviewer,reason,JSON.stringify(ids),JSON.stringify(factorRows),nowIso);
            savedIds.push(Number(result.lastInsertRowid));
            for (const unit of units) {
            const reviewReason = `${reason} · หลักฐาน: ${source} · ชุด #${result.lastInsertRowid}`;
            if (factor === 1) confirmAccessAssessment(unit, year, { selectedType: value, reviewer, reason: reviewReason });
            else if (factor === 2) confirmLandUseAssessment(unit, year, { selectedUse: value, reviewer, reason: reviewReason });
            else {
              const latest = db.prepare(`SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND geometry_version=?
                ORDER BY assessment_year DESC, confirmed_at DESC LIMIT 1`).get(unit.id, unit.geometry_version || 1);
              const saved = latest || {};
              const fields = {
                f3_surface: factor === 3 ? value : saved.f3_surface || '', f3_source: factor === 3 ? source : saved.f3_source || '',
                f4_width_m: factor === 4 ? Number(value) : saved.f4_width_m ?? null, f4_source: factor === 4 ? source : saved.f4_source || '',
                f5_row_m: factor === 5 ? Number(value) : saved.f5_row_m ?? null, f5_source: factor === 5 ? source : saved.f5_source || '',
                f6_group: factor === 6 ? value : saved.f6_group || '', f6_note: factor === 6 ? source : saved.f6_note || '',
                f7_status: factor === 7 ? value : saved.f7_status || '', f7_note: factor === 7 ? source : saved.f7_note || ''
              };
              saveFactorConfirmation(unit, year, fields, reviewer, reviewReason, nowIso);
            }
            }
          }
          return savedIds;
        });
        return send(res, 200, { ok: true, batchId: auditIds[0], batchIds: auditIds, count: units.length,
          changes, factor: changes.length === 1 ? changes[0].factor : null, value: changes.length === 1 ? changes[0].value : null });
      }
      if (req.method === 'POST' && path === '/api/unit-factor-confirmations') {
        const body = requestBody(await readBody(req));
        const unit = getUnit(body.unitId ?? body.id);
        const year = assessmentYear(body.year);
        const reviewer = String(body.reviewer || '').trim();
        if (!reviewer) throw Error('กรุณาระบุชื่อผู้ตรวจก่อนบันทึกผลยืนยัน');
        const reason = String(body.reason || '').trim();
        const f1Selected = String(body.f1Selected || '').trim();
        const f2Selected = String(body.f2Selected || '').trim();
        const f3Surface = String(body.f3Surface || '').trim();
        const f3Source = String(body.f3Source || '').trim();
        const parseWidth = (v, factor) => {
          if (v == null) return null;
          const trimmed = String(v).trim();
          if (trimmed === '') return null;
          checkFactorReviewValue(factor, trimmed);
          return Number(trimmed);
        };
        const f4WidthM = parseWidth(body.f4WidthM, 4);
        const f4Source = String(body.f4Source || '').trim();
        const f5RowM = parseWidth(body.f5RowM, 5);
        const f5Source = String(body.f5Source || '').trim();
        const f6Group = String(body.f6Group || '').trim();
        const f6Note = String(body.f6Note || '').trim();
        const f7Status = String(body.f7Status || '').trim();
        const f7Note = String(body.f7Note || '').trim();
        for (const [factor, value] of [[1,f1Selected],[2,f2Selected],[3,f3Surface],[6,f6Group],[7,f7Status]]) {
          if (value) checkFactorReviewValue(factor, value);
        }
        if (f6Group && !f6Note) throw Error('กรุณาระบุหลักฐาน/แหล่งอ้างอิงผังเมือง (ข้อ 6) ก่อนบันทึกผลยืนยัน');
        if (f7Status === 'ยืนยันยอด POI ทางการแล้ว' && !f7Note) throw Error('กรุณาระบุหลักฐานอ้างอิงยอด POI ทางการ (ข้อ 7) ก่อนบันทึกผลยืนยัน');
        const nowIso = new Date().toISOString();
        const reviewReason = reason || 'ยืนยันจากตารางเทียบ 7 ปัจจัย';
        transact(db, () => {
          if (Number(body.geometryVersion) !== (unit.geometry_version || 1) ||
              typeof body.reviewSignature !== 'string' || body.reviewSignature !== reviewSignature(unit)) {
            const error = Error('ข้อมูลเปลี่ยนหรือรายงานเป็นรุ่นเก่า กรุณาโหลดข้อมูลล่าสุดและตรวจหลักฐานใหม่ก่อนยืนยัน');
            error.statusCode = 409;
            throw error;
          }
          if (f1Selected) {
            confirmAccessAssessment(unit, year, { selectedType: f1Selected, reviewer, reason: reviewReason });
          }
          if (f2Selected) {
            confirmLandUseAssessment(unit, year, { selectedUse: f2Selected, reviewer, reason: reviewReason });
          }
          saveFactorConfirmation(unit, year, {
            f3_surface: f3Surface, f3_source: f3Source, f4_width_m: f4WidthM, f4_source: f4Source,
            f5_row_m: f5RowM, f5_source: f5Source, f6_group: f6Group, f6_note: f6Note,
            f7_status: f7Status, f7_note: f7Note
          }, reviewer, reviewReason, nowIso);
        });
        const f1Cur = db.prepare(`SELECT selected_type FROM unit_access_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, unit.geometry_version || 1);
        const f2Cur = db.prepare(`SELECT selected_use FROM unit_landuse_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(unit.id, unit.geometry_version || 1);
        const confirmedCount = [
          Boolean(f1Cur?.selected_type),
          Boolean(f2Cur?.selected_use),
          Boolean(f3Surface),
          f4WidthM != null,
          f5RowM != null,
          Boolean(f6Group),
          Boolean(f7Status)
        ].filter(Boolean).length;
        return send(res, 200, {
          ok: true,
          unitId: unit.id,
          year,
          confirmedCount,
          totalFactors: 7,
          reviewer,
          reason,
          confirmedAt: nowIso,
          reviewSignature: reviewSignature(unit),
          f1Selected: f1Cur?.selected_type || '',
          f2Selected: f2Cur?.selected_use || '',
          f3Surface, f3Source, f4WidthM, f4Source, f5RowM, f5Source, f6Group, f6Note, f7Status, f7Note
        });
      }
      if (req.method === 'GET' && path === '/mobile-survey') {
        return send(res, 200, buildMobileSurveyHtml({ pack: null, isPwaRoute: true }), 'text/html');
      }
      if (req.method === 'GET' && path === '/mobile-survey/manifest.json') {
        return send(res, 200, buildMobileManifest(), 'application/manifest+json');
      }
      if (req.method === 'GET' && path === '/mobile-survey/sw.js') {
        res.setHeader('Service-Worker-Allowed', '/mobile-survey');
        return send(res, 200, buildMobileServiceWorker(), 'text/javascript');
      }
      // --- Sales Parcels (ข้อมูลซื้อขาย Reg_code='ข' & Num_reg=1 เชื่อมกับ GPKG parcels) ---
      if (req.method === 'GET' && path === '/api/sales/files') {
        const sellDir = salesDirectory;
        const files = await findLatestSellExcel(sellDir);
        return send(res, 200, { files: files.map(f => ({ name: f.name, bytes: f.bytes, updatedAt: new Date(f.mtimeMs).toISOString() })) });
      }
      if (req.method === 'POST' && path === '/api/sales/import') {
        const body = requestBody(await readBody(req, 64 * 1024 * 1024));
        const parcelSource = await resolveParcelSource(body.branch);
        const gpkgPath = parcelSource?.path;
        if (!gpkgPath) throw Error('ยังไม่มีไฟล์ GPKG รูปแปลง (กรุณาแปลง GDB → GPKG ก่อนเชื่อมไฟล์ซื้อขาย)');
        let joined;
        let sourceName = '';
        if (typeof body.base64 === 'string' && body.base64.trim()) {
          sourceName = basename(String(body.fileName || 'uploaded.xlsx'));
          const buf = Buffer.from(body.base64, 'base64');
          joined = joinSalesWithGpkgParcels(parseXlsxBuffer(buf), gpkgPath);
        } else {
          const sellDir = salesDirectory;
          const files = await findLatestSellExcel(sellDir);
          if (!files.length) throw Error('ไม่พบไฟล์ Excel (.xlsx) ในโฟลเดอร์ app/sell/');
          const chosen = body.fileName ? files.find(f => f.name === body.fileName) : files[0];
          if (!chosen) throw Error('ไม่พบไฟล์ Excel ที่ระบุในโฟลเดอร์ app/sell/');
          sourceName = chosen.name;
          joined = await loadAndJoinSellExcelFile(chosen.path, gpkgPath);
        }
        if (joined.matched.some(parcel => parcel.branchCode && parcel.branchCode !== parcelSource.branch)) {
          throw Error('ข้อมูลรูปแปลงใน GPKG มีรหัสสำนักงานที่ดินไม่ตรงกับสาขาที่เลือก');
        }
        const nowIso = new Date().toISOString();
        let addedCount = 0, updatedCount = 0, unchangedCount = 0;
        transact(db, () => {
          const existingMap = new Map(
            db.prepare(`SELECT id, branch_code, reg_date, reg_date_iso, reg_amt, reg_amt_p_wah, constr_amt, chanod_no, nrai, nnhan, nwah FROM sales_parcels`).all()
              .map(r => [r.id, r])
          );
          const upsert = db.prepare(`INSERT INTO sales_parcels(
            id,branch_code,province_code,utmmap1,utmmap2,utmmap3,utmmap4,utmscale,land_no,
            amphur_name,tumbon_name,chanod_no,survey_no,nrai,nnhan,nwah,
            reg_date,reg_date_iso,reg_year_be,constr_code,constr_code_trd,constr_year,
            area_constr,reg_amt,reg_amt_p_wah,constr_amt,geometry,min_lat,min_lng,max_lat,max_lng,source_file,imported_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            branch_code=excluded.branch_code, province_code=excluded.province_code,
            utmmap1=excluded.utmmap1, utmmap2=excluded.utmmap2, utmmap3=excluded.utmmap3,
            utmmap4=excluded.utmmap4, utmscale=excluded.utmscale, land_no=excluded.land_no,
            amphur_name=excluded.amphur_name, tumbon_name=excluded.tumbon_name,
            chanod_no=excluded.chanod_no, survey_no=excluded.survey_no,
            nrai=excluded.nrai, nnhan=excluded.nnhan, nwah=excluded.nwah,
            reg_date=excluded.reg_date, reg_date_iso=excluded.reg_date_iso, reg_year_be=excluded.reg_year_be,
            constr_code=excluded.constr_code, constr_code_trd=excluded.constr_code_trd, constr_year=excluded.constr_year,
            area_constr=excluded.area_constr, reg_amt=excluded.reg_amt, reg_amt_p_wah=excluded.reg_amt_p_wah,
            constr_amt=excluded.constr_amt, geometry=excluded.geometry,
            min_lat=excluded.min_lat, min_lng=excluded.min_lng, max_lat=excluded.max_lat, max_lng=excluded.max_lng,
            source_file=excluded.source_file, imported_at=excluded.imported_at`);
          for (const p of joined.matched) {
            const prev = existingMap.get(p.key);
            if (prev?.branch_code && prev.branch_code !== parcelSource.branch) {
              throw Error(`รหัสแปลง ${p.key} ซ้ำกับข้อมูลสาขา ${prev.branch_code} กรุณาใช้โครงการของสำนักงานที่ดินที่เลือก`);
            }
            if (!prev) {
              addedCount++;
            } else {
              const eqNum = (a, b) => (a ?? null) === (b ?? null);
              const same = String(prev.reg_date || '') === String(p.regDate || '')
                && String(prev.reg_date_iso || '') === String(p.regDateIso || '')
                && eqNum(prev.reg_amt, p.regAmt)
                && eqNum(prev.reg_amt_p_wah, p.regAmtPWah)
                && eqNum(prev.constr_amt, p.constrAmt)
                && String(prev.chanod_no || '') === String(p.chanodNo || '')
                && eqNum(prev.nrai ?? 0, p.nrai ?? 0)
                && eqNum(prev.nnhan ?? 0, p.nnhan ?? 0)
                && eqNum(prev.nwah ?? 0, p.nwah ?? 0);
              if (same) unchangedCount++;
              else updatedCount++;
            }
            upsert.run(
              p.key, p.branchCode || parcelSource.branch, p.provinceCode || parcelSource.branch.slice(0, 2), p.utmmap1, p.utmmap2, p.utmmap3, p.utmmap4, p.utmscale, p.landNo,
              p.amphurName, p.tumbonName, p.chanodNo, p.surveyNo, p.nrai, p.nnhan, p.nwah,
              p.regDate, p.regDateIso, p.regYearBe, p.constrCode, p.constrCodeTrd, p.constrYear,
              p.areaConstr, p.regAmt, p.regAmtPWah, p.constrAmt, JSON.stringify(p.geometry),
              p.minLat, p.minLng, p.maxLat, p.maxLng, sourceName, nowIso
            );
          }
        });
        const preservedPhotos = Number(db.prepare(`SELECT count(*) AS n FROM sales_field_photos`).get()?.n || 0);
        const preservedSurveys = Number(db.prepare(`SELECT count(*) AS n FROM sales_field_surveys`).get()?.n || 0);
        return send(res, 200, {
          ok: true,
          sourceFile: sourceName,
          gpkgFile: basename(gpkgPath),
          merge: { addedCount, updatedCount, unchangedCount, preservedPhotos, preservedSurveys },
          stats: joined.stats,
          unmatchedSample: joined.unmatched.slice(0, 20).map(u => ({ key: u.key, chanodNo: u.chanodNo, amphurName: u.amphurName, tumbonName: u.tumbonName, regDate: u.regDate, reviewReason: u.reviewReason }))
        });
      }
      if (req.method === 'GET' && path === '/api/sales/parcels') {
        const amphur = (url.searchParams.get('amphur') || '').trim();
        const tumbon = (url.searchParams.get('tumbon') || '').trim();
        const year = (url.searchParams.get('year') || '').trim();
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const limit = Math.min(2000, Math.max(20, Number(url.searchParams.get('limit') || 200)));
        const all = db.prepare(`SELECT p.id,p.branch_code,p.province_code,p.utmmap1,p.utmmap2,p.utmmap3,p.utmmap4,p.utmscale,p.land_no,
          p.amphur_name,p.tumbon_name,p.chanod_no,p.survey_no,p.nrai,p.nnhan,p.nwah,
          p.reg_date,p.reg_date_iso,p.reg_year_be,p.constr_code,p.constr_code_trd,p.constr_year,
          p.area_constr,p.reg_amt,p.reg_amt_p_wah,p.constr_amt,p.source_file,p.imported_at,
          (SELECT count(*) FROM sales_field_photos fp WHERE fp.parcel_id=p.id) AS photo_count,
          (SELECT count(*) FROM sales_field_surveys fs WHERE fs.parcel_id=p.id) AS survey_count,
          (SELECT fs.note FROM sales_field_surveys fs WHERE fs.parcel_id=p.id ORDER BY fs.round_no DESC, fs.id DESC LIMIT 1) AS latest_note
          FROM sales_parcels p ORDER BY p.reg_date_iso DESC, p.id`).all();
        const amphurs = [...new Set(all.map(r => r.amphur_name).filter(Boolean))].sort();
        const tumbons = [...new Set(all.filter(r => !amphur || r.amphur_name === amphur).map(r => r.tumbon_name).filter(Boolean))].sort();
        const years = [...new Set(all.map(r => r.reg_year_be).filter(Boolean))].sort().reverse();
        const filtered = all.filter(r => {
          if (amphur && r.amphur_name !== amphur) return false;
          if (tumbon && r.tumbon_name !== tumbon) return false;
          if (year && r.reg_year_be !== year) return false;
          if (q && !`${r.id} ${r.chanod_no} ${r.survey_no} ${r.amphur_name} ${r.tumbon_name}`.toLowerCase().includes(q)) return false;
          return true;
        });
        const page = filtered.slice(0, limit);
        const photoStmt = db.prepare(`SELECT id, filename, taken_at, reviewer, device_id FROM sales_field_photos WHERE parcel_id=? ORDER BY COALESCE(NULLIF(taken_at,''), imported_at), id`);
        const surveyAllStmt = db.prepare(`SELECT id, round_no, surveyed_at, reviewer, device_id, edited_fields_json, survey_status, land_condition, constr_status, market_price_p_wah, note, photo_count FROM sales_field_surveys WHERE parcel_id=? ORDER BY id ASC`);
        const enriched = page.map(r => {
          const allSurveys = r.survey_count > 0 ? surveyAllStmt.all(r.id) : [];
          return {
            ...r,
            photos: r.photo_count > 0 ? photoStmt.all(r.id) : [],
            latest_survey: allSurveys.length ? allSurveys[allSurveys.length - 1] : null,
            merged_devices: allSurveys.length ? mergeSalesDeviceSurveys(allSurveys) : null
          };
        });
        return send(res, 200, {
          total: all.length,
          filteredCount: filtered.length,
          withPhotos: all.filter(r => r.photo_count > 0).length,
          withSurveys: all.filter(r => r.survey_count > 0).length,
          sourceFile: all[0]?.source_file || '',
          lastImportedAt: all[0]?.imported_at || '',
          branchCode: all[0]?.branch_code || '',
          amphurs, tumbons, years,
          parcels: enriched
        });
      }
      if (req.method === 'GET' && path === '/api/sales/export-pack') {
        const amphur = (url.searchParams.get('amphur') || '').trim();
        const tumbon = (url.searchParams.get('tumbon') || '').trim();
        const year = (url.searchParams.get('year') || '').trim();
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const all = db.prepare(`SELECT * FROM sales_parcels ORDER BY amphur_name, tumbon_name, id`).all();
        const filtered = all.filter(r => {
          if (amphur && r.amphur_name !== amphur) return false;
          if (tumbon && r.tumbon_name !== tumbon) return false;
          if (year && r.reg_year_be !== year) return false;
          if (q && !`${r.id} ${r.chanod_no} ${r.survey_no} ${r.amphur_name} ${r.tumbon_name}`.toLowerCase().includes(q)) return false;
          return true;
        }).map(r => ({ ...r, geometry: JSON.parse(r.geometry) }));
        if (!filtered.length) throw Error('ไม่พบแปลงซื้อขายที่ตรงตัวกรองสำหรับส่งออกชุดมือถือ');
        const branch = filtered[0].branch_code || 'sales';
        const province = filtered[0].province_code || branch.slice(0, 2);
        const scopeLabel = [branch ? `สาขา ${branch}` : '', amphur ? `อ.${amphur}` : '', tumbon ? `ต.${tumbon}` : '', year ? `ปี ${year}` : ''].filter(Boolean).join(' · ');
        let gMinLat = Infinity, gMinLng = Infinity, gMaxLat = -Infinity, gMaxLng = -Infinity;
        for (const f of filtered) {
          if (Number.isFinite(f.min_lat)) gMinLat = Math.min(gMinLat, f.min_lat);
          if (Number.isFinite(f.min_lng)) gMinLng = Math.min(gMinLng, f.min_lng);
          if (Number.isFinite(f.max_lat)) gMaxLat = Math.max(gMaxLat, f.max_lat);
          if (Number.isFinite(f.max_lng)) gMaxLng = Math.max(gMaxLng, f.max_lng);
        }
        const grid4000 = surveyGrid(gMinLat, gMinLng, gMaxLat, gMaxLng);
        const excludedUnits = db.prepare(`SELECT id, code, name, geometry FROM units
          WHERE COALESCE(excluded_from_auto, 0) = 1 AND (branch_code=? OR ?='') ORDER BY code, id`)
          .all(branch, branch)
          .map(u => ({ id: u.id, code: u.code || '', name: u.name || '', geometry: JSON.parse(u.geometry) }));
        const pack = buildSalesSurveyPack({ parcels: filtered, grid4000, excludedUnits, meta: { province, branch, scopeLabel } });
        const safeBranch = String(branch || 'sales').replace(/[^a-zA-Z0-9_-]/g, '') || 'sales';
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="sales-pack-${safeBranch}.json"`,
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(JSON.stringify(pack));
      }
      if (req.method === 'GET' && path === '/api/sales/export-csv') {
        const rows = db.prepare(`SELECT p.*,
          (SELECT count(*) FROM sales_field_photos fp WHERE fp.parcel_id=p.id) AS photo_count,
          (SELECT fs.land_condition FROM sales_field_surveys fs WHERE fs.parcel_id=p.id ORDER BY fs.round_no DESC, fs.id DESC LIMIT 1) AS land_condition,
          (SELECT fs.constr_status FROM sales_field_surveys fs WHERE fs.parcel_id=p.id ORDER BY fs.round_no DESC, fs.id DESC LIMIT 1) AS constr_status,
          (SELECT fs.market_price_p_wah FROM sales_field_surveys fs WHERE fs.parcel_id=p.id ORDER BY fs.round_no DESC, fs.id DESC LIMIT 1) AS market_price_p_wah,
          (SELECT fs.note FROM sales_field_surveys fs WHERE fs.parcel_id=p.id ORDER BY fs.round_no DESC, fs.id DESC LIMIT 1) AS survey_note
          FROM sales_parcels p ORDER BY p.amphur_name, p.tumbon_name, p.id`).all();
        const cols = ['id', 'branch_code', 'utmmap1', 'utmmap2', 'utmmap3', 'utmmap4', 'utmscale', 'land_no', 'amphur_name', 'tumbon_name', 'chanod_no', 'survey_no', 'nrai', 'nnhan', 'nwah', 'reg_date', 'constr_code', 'constr_code_trd', 'constr_year', 'area_constr', 'reg_amt', 'reg_amt_p_wah', 'constr_amt', 'photo_count', 'land_condition', 'constr_status', 'market_price_p_wah', 'survey_note'];
        const csv = '\uFEFF' + [cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\r\n');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="sales-parcels-joined.csv"',
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(csv);
      }
      if (req.method === 'GET' && path === '/api/sales/export-gpkg') {
        const rows = db.prepare(`SELECT * FROM sales_parcels ORDER BY id`).all();
        if (!rows.length) throw Error('ยังไม่มีข้อมูลแปลงซื้อขายที่เชื่อมแล้ว');
        const features = rows.map(r => ({
          geometry: JSON.parse(r.geometry),
          properties: {
            PARCEL_KEY: r.id,
            UTMMAP1: r.utmmap1, UTMMAP2: r.utmmap2, UTMMAP3: r.utmmap3, UTMMAP4: r.utmmap4,
            UTMSCALE: r.utmscale, LAND_NO: r.land_no,
            Amphur_name: r.amphur_name, Tumbon_name: r.tumbon_name,
            Chanod_no: r.chanod_no, Survey_no: r.survey_no,
            Nrai: r.nrai, Nnhan: r.nnhan, Nwah: r.nwah,
            Reg_date: r.reg_date,
            constr_code: r.constr_code, constr_code_trd: r.constr_code_trd,
            constr_year: r.constr_year, Area_constr: r.area_constr,
            Reg_amt: r.reg_amt, Reg_amt_p_wah: r.reg_amt_p_wah, constr_amt: r.constr_amt
          }
        }));
        const buf = buildGeoPackageBuffer([{
          name: 'sales_parcels',
          geometryType: 'MULTIPOLYGON',
          description: 'แปลงข้อมูลซื้อขาย (Reg_code=ข, Num_reg=1) เชื่อมกับ PARCEL_TYPE=1',
          columns: [
            { name: 'PARCEL_KEY', type: 'TEXT' }, { name: 'UTMMAP1', type: 'TEXT' }, { name: 'UTMMAP2', type: 'TEXT' }, { name: 'UTMMAP3', type: 'TEXT' },
            { name: 'UTMMAP4', type: 'TEXT' }, { name: 'UTMSCALE', type: 'TEXT' }, { name: 'LAND_NO', type: 'TEXT' },
            { name: 'Amphur_name', type: 'TEXT' }, { name: 'Tumbon_name', type: 'TEXT' }, { name: 'Chanod_no', type: 'TEXT' }, { name: 'Survey_no', type: 'TEXT' },
            { name: 'Nrai', type: 'REAL' }, { name: 'Nnhan', type: 'REAL' }, { name: 'Nwah', type: 'REAL' }, { name: 'Reg_date', type: 'TEXT' },
            { name: 'constr_code', type: 'TEXT' }, { name: 'constr_code_trd', type: 'TEXT' }, { name: 'constr_year', type: 'TEXT' },
            { name: 'Area_constr', type: 'REAL' }, { name: 'Reg_amt', type: 'REAL' }, { name: 'Reg_amt_p_wah', type: 'REAL' }, { name: 'constr_amt', type: 'REAL' }
          ],
          features
        }]);
        res.writeHead(200, {
          'Content-Type': 'application/geopackage+sqlite3',
          'Content-Disposition': `attachment; filename="sales-parcels-${rows[0].branch_code || 'joined'}.gpkg"`,
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(buf);
      }
      if (req.method === 'GET' && path === '/api/sales/photos/file') {
        const photoId = Number(url.searchParams.get('id'));
        if (!Number.isInteger(photoId) || photoId <= 0) return send(res, 400, { error: 'รหัสภาพไม่ถูกต้อง' });
        const row = db.prepare(`SELECT filename, rel_path FROM sales_field_photos WHERE id=?`).get(photoId);
        if (!row) return send(res, 404, { error: 'ไม่พบภาพนี้' });
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'sales-photos-mem') : join(dirname(database), 'sales-photos');
        const fullPath = resolve(photosRoot, row.rel_path);
        if (!isPathInside(photosRoot, fullPath)) return send(res, 403, { error: 'ไม่อนุญาตเข้าถึงไฟล์นี้' });
        const preview = url.searchParams.get('thumbnail') === '1';
        let buf = await readFile(preview ? fullPath + '.thumb.jpg' : fullPath).catch(e => (preview && e.code === 'ENOENT' ? null : Promise.reject(e)));
        let servedOriginal = !preview;
        if (!buf && preview) {
          buf = await readFile(fullPath).catch(() => null);
          servedOriginal = Boolean(buf);
        }
        if (!buf) { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e2e8f0"/><text x="30" y="90" font-size="18">คลิกดูภาพต้นฉบับ</text></svg>'); }
        const photoType = !servedOriginal ? 'image/jpeg' : /\.png$/i.test(row.filename) ? 'image/png' : /\.webp$/i.test(row.filename) ? 'image/webp' : 'image/jpeg';
        res.writeHead(200, { 'Content-Type': photoType, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
        return res.end(buf);
      }
      if (req.method === 'POST' && path === '/api/sales/import-field') {
        const body=requestBody(await readBody(req,64*1024*1024));
        if(activeWrites>1) return send(res,409,{error:'มีงานบันทึกอื่น กรุณารอก่อนนำเข้า JSON'});
        fieldImportBusy=true; ownsFieldImport=true;
        const result=await importSalesFieldSnapshot({db,payload:body.data||body,confirmed:body.replaceConfirmed,
          assetRoot:join(database===':memory:'?dirname(convertedGpkgDir):dirname(database),'field-import-assets'),
          photosRoot:database===':memory:'?join(dirname(convertedGpkgDir),'sales-photos-mem'):join(dirname(database),'sales-photos')});
        return send(res,200,result);
      }
      if (req.method === 'POST' && path === '/api/sales/parcel-update') {
        const body = requestBody(await readBody(req, 64 * 1024 * 1024));
        const pid = String(body.parcelId || '').trim();
        const parcel = db.prepare(`SELECT id, branch_code, utmmap1, utmmap2, utmmap3, utmmap4, utmscale, land_no FROM sales_parcels WHERE id=?`).get(pid);
        if (!parcel) return send(res, 404, { error: 'ไม่พบรหัสแปลงซื้อขายนี้ในฐานข้อมูล' });
        const assetRoot = join(database === ':memory:' ? dirname(convertedGpkgDir) : dirname(database), 'field-import-assets');
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'sales-photos-mem') : join(dirname(database), 'sales-photos');
        const nowIso = new Date().toISOString();
        const branchFolder = bundleTools.component(String(parcel.branch_code || 'sales').replace(/[\\/:*?"<>|]+/g, '_'));
        const photoPrefix = `${parcel.utmmap1}_${parcel.utmmap2}_${parcel.utmmap3}_${parcel.utmmap4}_${parcel.utmscale}_${parcel.land_no}`;
        const existingRows = db.prepare(`SELECT filename, rel_path FROM sales_field_photos WHERE parcel_id=?`).all(pid);
        const knownHashes = new Set();
        let normalSeq = 0, aerialCount = 0;
        for (const er of existingRows) {
          if (/_ภาพถ่ายทางอากาศ|_แคป/i.test(String(er.filename || ''))) aerialCount++;
          else normalSeq++;
          const b = await readFile(resolve(photosRoot, er.rel_path)).catch(() => null);
          if (b) knownHashes.add(createHash('sha256').update(b).digest('hex'));
        }
        let savedPhotos = 0, skippedPhotos = 0;
        const candidatePhotos = Array.isArray(body.photos) ? body.photos.filter(p => p && (p.assetHash || (typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')))) : [];
        // Validate every value and decode every image BEFORE any file or row is written.
        const marketRaw = body.marketPricePWah;
        const marketNum = marketRaw !== '' && marketRaw != null && Number.isFinite(Number(marketRaw)) ? Number(marketRaw) : null;
        if (marketNum != null && marketNum < 0) throw Error('ราคาตลาดต่อ ตร.ว. ต้องไม่ติดลบ');
        const prepared = [];
        for (const ph of candidatePhotos) {
          const { buf, extension } = await resolveImportPhoto(ph, assetRoot);
          const hash = createHash('sha256').update(buf).digest('hex');
          if (knownHashes.has(hash)) { skippedPhotos++; continue; }
          knownHashes.add(hash);
          const isAerial = ph.captureKind === 'aerial' || /_ภาพถ่ายทางอากาศ|_แคป/i.test(String(ph.filename || ''));
          let renamed;
          if (isAerial) {
            aerialCount++;
            renamed = aerialCount === 1
              ? `${photoPrefix}_ภาพถ่ายทางอากาศ.${extension}`
              : `${photoPrefix}_ภาพถ่ายทางอากาศ_${aerialCount}.${extension}`;
          } else {
            normalSeq++;
            renamed = `${photoPrefix}_${String(normalSeq).padStart(3, '0')}.${extension}`;
          }
          const relPath = `${branchFolder}/${photoPrefix}/${renamed}`;
          const dest = resolve(photosRoot, relPath);
          if (!isPathInside(photosRoot, dest)) throw Error('พาธภาพแปลงไม่ปลอดภัย');
          prepared.push({ buf, renamed, relPath, dest, takenAt: String(ph.takenAt || nowIso), sha256: hash, bytes: buf.length });
        }
        const journal = await createPhotoJournal(salesJournalRoot, salesPhotosRoot);
        try {
          for (const ph of prepared) {
            await mkdir(dirname(ph.dest), { recursive: true });
            await journal.write(ph.relPath, ph.buf);
          }
          transact(db, () => {
            for (const ph of prepared) {
              db.prepare(`INSERT INTO sales_field_photos(id,parcel_id,branch_code,filename,rel_path,taken_at,location_source,reviewer,sha256,bytes,imported_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
                allocatePhotoId(db),pid, parcel.branch_code || '', ph.renamed, ph.relPath, ph.takenAt,
                'pc_upload', String(body.reviewer || ''), ph.sha256, ph.bytes, nowIso
              );
            }
            const roundNo = Number(db.prepare(`SELECT COALESCE(MAX(round_no),0) AS m FROM sales_field_surveys WHERE parcel_id=?`).get(pid)?.m || 0) + 1;
            db.prepare(`INSERT INTO sales_field_surveys(parcel_id,round_no,surveyed_at,reviewer,survey_status,land_condition,constr_status,market_price_p_wah,note,photo_count,imported_at)
              VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
              pid, roundNo, nowIso, String(body.reviewer || ''), String(body.surveyStatus || 'ready'),
              String(body.landCondition || ''), String(body.constrStatus || ''), marketNum,
              String(body.note || ''), prepared.length, nowIso
            );
          });
        } catch (error) {
          await journal.rollback(relative => Boolean(db.prepare('SELECT 1 FROM sales_field_photos WHERE rel_path=?').get(relative))).catch(() => {});
          throw error;
        }
        await journal.finish().catch(() => {});
        for (const ph of prepared) {
          const takenMs = Date.parse(ph.takenAt);
          if (Number.isFinite(takenMs)) {
            const dt = new Date(takenMs);
            await utimes(ph.dest, dt, dt).catch(() => {});
          }
          savedPhotos++;
        }
        return send(res, 200, { ok: true, parcelId: pid, savedPhotos, skippedPhotos });
      }
      if (req.method === 'POST' && path === '/api/sales/photos/delete') {
        const body = requestBody(await readBody(req));
        const photoId = Number(body.photoId);
        if (!Number.isInteger(photoId) || photoId <= 0) throw Error('รหัสภาพแปลงไม่ถูกต้อง');
        const row = db.prepare(`SELECT id, parcel_id, filename, rel_path FROM sales_field_photos WHERE id=?`).get(photoId);
        if (!row) return send(res, 404, { error: 'ไม่พบภาพแปลงนี้' });
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'sales-photos-mem') : join(dirname(database), 'sales-photos');
        const fullPath = resolve(photosRoot, row.rel_path);
        if (!isPathInside(photosRoot, fullPath)) return send(res, 403, { error: 'ไม่อนุญาตลบไฟล์นี้' });
        db.prepare(`DELETE FROM sales_field_photos WHERE id=?`).run(photoId);
        await unlink(fullPath).catch(err => { if (err.code !== 'ENOENT') throw err; });
        await unlink(fullPath + '.thumb.jpg').catch(err => { if (err.code !== 'ENOENT') throw err; });
        return send(res, 200, { ok: true, deletedId: photoId, parcelId: row.parcel_id, filename: row.filename });
      }

      // --- Basemap 1:4000 UTM Grid (SHP_4000_47 / SHP_4000_48) ---
      if (req.method === 'POST' && path === '/api/basemap-grid/inspect') {
        const body = requestBody(await readBody(req));
        const info = await inspectBasemapGridGdb(body.path);
        return send(res, 200, info);
      }
      if (req.method === 'POST' && path === '/api/basemap-grid/import') {
        const body = requestBody(await readBody(req));
        const gpkgPath = (await resolveParcelSource(body.branch))?.path;
        const extracted = await extractBasemapGridGdb({ path: body.path, layer: body.layer, gpkgTarget: gpkgPath || '' });
        const nowIso = new Date().toISOString();
        const sourceFile = basename(String(body.path || 'basemap.gdb'));
        transact(db, () => {
          db.exec('DELETE FROM utm_grid_4000');
          const ins = db.prepare(`INSERT INTO utm_grid_4000(
            utmmap3,utmmap1,utmmap2,utmmap,utmscale,min_lat,min_lng,max_lat,max_lng,center_lat,center_lng,geometry,source_file,source_layer,src_crs,imported_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
          for (const r of extracted.records || []) {
            ins.run(
              r.utmmap3 || '', r.utmmap1 || '', r.utmmap2 || '', r.utmmap || '', r.utmscale || '4000',
              r.minLat, r.minLng, r.maxLat, r.maxLng, r.centerLat, r.centerLng,
              JSON.stringify(r.geometry), sourceFile, extracted.layer || body.layer, extracted.srcCrs || '', nowIso
            );
          }
        });
        return send(res, 200, {
          ok: true,
          count: Number(extracted.count || 0),
          totalInGdb: Number(extracted.totalInGdb || extracted.count || 0),
          filteredByGpkg: Boolean(extracted.filteredByGpkg),
          layer: extracted.layer || body.layer,
          srcCrs: extracted.srcCrs || '',
          sourceFile,
          addedToGpkg: Boolean(extracted.addedToGpkg),
          gpkgFile: gpkgPath ? basename(gpkgPath) : ''
        });
      }
      if (req.method === 'GET' && path === '/api/basemap-grid') {
        const meta = db.prepare(`SELECT count(*) AS total, max(source_file) AS sourceFile, max(source_layer) AS sourceLayer, max(src_crs) AS srcCrs, max(imported_at) AS importedAt FROM utm_grid_4000`).get();
        const bounds = ['south', 'west', 'north', 'east'].map(key => url.searchParams.get(key));
        if (bounds.some(value => value !== null)) {
          const [south, west, north, east] = bounds.map(Number);
          if (bounds.some(value => !value?.trim()) || ![south, west, north, east].every(Number.isFinite)) {
            throw Error('ต้องระบุพิกัดขอบเขตระวางให้ครบทั้งสี่ด้าน');
          }
          const minLat = Math.min(south, north), maxLat = Math.max(south, north);
          const minLng = Math.min(west, east), maxLng = Math.max(west, east);
          const rows = db.prepare(`SELECT utmmap3, utmmap1, utmmap2, min_lat, min_lng, max_lat, max_lng, center_lat, center_lng, geometry
            FROM utm_grid_4000 WHERE max_lat >= ? AND min_lat <= ? AND max_lng >= ? AND min_lng <= ? LIMIT 600`)
            .all(minLat, maxLat, minLng, maxLng);
          return send(res, 200, {
            total: Number(meta?.total || 0),
            sourceFile: meta?.sourceFile || '',
            sourceLayer: meta?.sourceLayer || '',
            srcCrs: meta?.srcCrs || '',
            cells: rows.map(r => ({
              u3: r.utmmap3, u1: r.utmmap1, u2: r.utmmap2,
              bbox: [r.min_lat, r.min_lng, r.max_lat, r.max_lng],
              c: [r.center_lng, r.center_lat],
              geometry: JSON.parse(r.geometry)
            }))
          });
        }
        return send(res, 200, {
          total: Number(meta?.total || 0),
          sourceFile: meta?.sourceFile || '',
          sourceLayer: meta?.sourceLayer || '',
          srcCrs: meta?.srcCrs || '',
          importedAt: meta?.importedAt || ''
        });
      }

      if (req.method === 'GET' && path === '/api/field-survey/export') {
        const format = (url.searchParams.get('format') || 'html').toLowerCase();
        const province = (url.searchParams.get('province') || '').trim();
        const branch = (url.searchParams.get('branch') || '').trim();
        if (!/^\d{8}$/.test(branch)) throw Error('กรุณาเลือกสำนักงานที่ดิน 8 หลักก่อนสร้างชุดสำรวจมือถือ');
        if (province && branch.slice(0, 2) !== province) throw Error('รหัสจังหวัดไม่ตรงกับสำนักงานที่ดิน');
        const onlyUnconfirmed = url.searchParams.get('onlyUnconfirmed') === '1';
        const includeExcluded = url.searchParams.get('includeExcluded') === '1';
        const rows = db.prepare(`SELECT id, code, name, province_code, branch_code, geometry, geometry_version
          FROM units
          WHERE (?=1 OR COALESCE(excluded_from_auto, 0) != 1)
            AND (province_code=? OR ?='')
            AND (branch_code=? OR ?='')
          ORDER BY code, name, id`).all(includeExcluded ? 1 : 0, province, province, branch, branch);
        if (!rows.length) throw Error('ไม่พบหน่วยที่ดินของสำนักงานที่เลือก');
        const packedUnits = [];
        for (const u of rows) {
          const gv = u.geometry_version || 1;
          if (onlyUnconfirmed) {
            const f1 = db.prepare(`SELECT selected_type FROM unit_access_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(u.id, gv);
            const f2 = db.prepare(`SELECT selected_use FROM unit_landuse_assessments WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC LIMIT 1`).get(u.id, gv);
            const fc = db.prepare(`SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND geometry_version=? ORDER BY assessment_year DESC, confirmed_at DESC LIMIT 1`).get(u.id, gv);
            if ([Boolean(f1?.selected_type), Boolean(f2?.selected_use), Boolean(fc?.f3_surface),
              fc?.f4_width_m != null, fc?.f5_row_m != null, Boolean(fc?.f6_group), Boolean(fc?.f7_status)].every(Boolean)) continue;
          }
          packedUnits.push({
            id: u.id,
            code: u.code || '',
            name: u.name || '',
            province_code: u.province_code || '',
            branch_code: u.branch_code || '',
            geometry_version: gv,
            geometry: JSON.parse(u.geometry)
          });
        }
        const scopeTag = (branch || province || 'all').replace(/[^a-zA-Z0-9_-]/g, '_');
        const scopeLabel = [province ? `จังหวัด ${province}` : '', branch ? `สาขา ${branch}` : ''].filter(Boolean).join(' · ') || 'ทุกหน่วยในฐาน';
        if (format === 'preview') {
          return send(res, 200, { branch, province: province || branch.slice(0, 2), units: packedUnits.length,
            excluded: db.prepare('SELECT count(*) AS n FROM units WHERE branch_code=? AND excluded_from_auto=1').get(branch).n,
            onlyUnconfirmed });
        }
        if (!packedUnits.length) throw Error('ตัวกรองนี้ไม่มีหน่วยที่จะส่งออก กรุณาตรวจจำนวนหน่วยก่อนสร้างชุดสำรวจ');
        let uMinLat = Infinity, uMinLng = Infinity, uMaxLat = -Infinity, uMaxLng = -Infinity;
        for (const u of packedUnits) {
          try {
            const b = bounds(u.geometry);
            uMinLat = Math.min(uMinLat, b[0]); uMinLng = Math.min(uMinLng, b[1]);
            uMaxLat = Math.max(uMaxLat, b[2]); uMaxLng = Math.max(uMaxLng, b[3]);
          } catch {}
        }
        const grid4000 = surveyGrid(uMinLat, uMinLng, uMaxLat, uMaxLng);
        const excludedUnits = includeExcluded ? [] : db.prepare(`SELECT id, code, name, geometry FROM units
          WHERE COALESCE(excluded_from_auto, 0) = 1 AND (province_code=? OR ?='') AND (branch_code=? OR ?='') ORDER BY code, id`)
          .all(province, province, branch, branch)
          .map(u => ({ id: u.id, code: u.code || '', name: u.name || '', geometry: JSON.parse(u.geometry) }));
        const pack = buildMobileSurveyPack({ units: packedUnits, grid4000, excludedUnits, meta: { province, branch, scopeLabel } });
        if (format === 'json') {
          res.setHeader('Content-Disposition', `attachment; filename="field-pack-${scopeTag}.json"`);
          return send(res, 200, pack);
        }
        const htmlText = buildMobileSurveyHtml({ pack, title: `ชุดสำรวจมือถือ · ${scopeLabel}`, isPwaRoute: false });
        if (format === 'zip') {
          const zipBuf = buildSingleFileZip(`field-survey-${scopeTag}.html`, htmlText);
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="field-survey-${scopeTag}.zip"`,
            'Content-Length': zipBuf.length
          });
          return res.end(zipBuf);
        }
        res.setHeader('Content-Disposition', `attachment; filename="field-survey-${scopeTag}.html"`);
        return send(res, 200, htmlText, 'text/html');
      }
      if (req.method === 'POST' && path === '/api/field-survey/photo-asset') {
        const assetRoot = join(database === ':memory:' ? dirname(convertedGpkgDir) : dirname(database), 'field-import-assets');
        await uploadAsset(req, assetRoot, url.searchParams.get('sha256'), url.searchParams.get('mime'));
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && path === '/api/field-photos/file') {
        const photoId = Number(url.searchParams.get('photoId'));
        if (!Number.isInteger(photoId) || photoId <= 0) throw Error('รหัสภาพถ่ายไม่ถูกต้อง');
        const row = db.prepare(`SELECT id, filename, rel_path FROM unit_field_photos WHERE id=?`).get(photoId);
        if (!row) return send(res, 404, { error: 'ไม่พบภาพถ่ายนี้' });
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-photos-mem') : join(dirname(database), 'field-photos');
        const fullPath = resolve(photosRoot, row.rel_path);
        if (!isPathInside(photosRoot, fullPath)) return send(res, 403, { error: 'ไม่อนุญาตเข้าถึงไฟล์นี้' });
        const preview = url.searchParams.get('thumbnail') === '1';
        let buf = await readFile(preview ? fullPath + '.thumb.jpg' : fullPath).catch(error => {
          if (!preview || error.code !== 'ENOENT') throw error;
          return null;
        });
        let servedOriginal = !preview;
        if (!buf && preview) {
          buf = await readFile(fullPath).catch(() => null);
          servedOriginal = Boolean(buf);
        }
        if (!buf) { res.writeHead(200, {'Content-Type':'image/svg+xml','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e2e8f0"/><text x="30" y="90" font-size="18">คลิกเพื่อดูภาพต้นฉบับ</text></svg>'); }
        const photoType = !servedOriginal ? 'image/jpeg' : /\.png$/i.test(row.filename) ? 'image/png' : /\.webp$/i.test(row.filename) ? 'image/webp' : 'image/jpeg';
        res.writeHead(200, { 'Content-Type': photoType, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        return res.end(buf);
      }
      if (req.method === 'POST' && path === '/api/field-photos/delete') {
        const body = requestBody(await readBody(req));
        const photoId = Number(body.photoId);
        if (!Number.isInteger(photoId) || photoId <= 0) throw Error('รหัสภาพถ่ายไม่ถูกต้อง');
        const row = db.prepare(`SELECT id, unit_id, filename, rel_path FROM unit_field_photos WHERE id=?`).get(photoId);
        if (!row) return send(res, 404, { error: 'ไม่พบภาพถ่ายนี้' });
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-photos-mem') : join(dirname(database), 'field-photos');
        const fullPath = resolve(photosRoot, row.rel_path);
        if (!isPathInside(photosRoot, fullPath)) return send(res, 403, { error: 'ไม่อนุญาตลบไฟล์นี้' });
        db.prepare(`DELETE FROM unit_field_photos WHERE id=?`).run(photoId);
        await unlink(fullPath).catch(err => { if (err.code !== 'ENOENT') throw err; });
        await unlink(fullPath + '.thumb.jpg').catch(err => { if (err.code !== 'ENOENT') throw err; });
        return send(res, 200, { ok: true, deletedId: photoId, unitId: row.unit_id, filename: row.filename });
      }
      if (req.method === 'POST' && path === '/api/field-photos/upload') {
        const body = requestBody(await readBody(req, 64 * 1024 * 1024));
        const unit = getUnit(body.unitId);
        const photos = Array.isArray(body.photos) ? body.photos.filter(p => p && typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')) : [];
        if (!photos.length) throw Error('กรุณาเลือกไฟล์ภาพ (JPG/PNG/WebP) อย่างน้อย 1 ภาพ');
        const assetRoot = join(database === ':memory:' ? dirname(convertedGpkgDir) : dirname(database), 'field-import-assets');
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-photos-mem') : join(dirname(database), 'field-photos');
        const branchFolder = bundleTools.component(String(unit.branch_code || 'branch').replace(/[\\/:*?"<>|]+/g, '_'));
        const unitBase = bundleTools.component(String([unit.code || unit.id, unit.name || ''].filter(Boolean).join('_')).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80));
        const unitTag = createHash('sha256').update(String(unit.id)).digest('hex').slice(0, 12);
        const existingRows = db.prepare(`SELECT filename, rel_path FROM unit_field_photos WHERE unit_id=?`).all(unit.id);
        const knownHashes = new Set();
        let normalSeq = 0, aerialCount = 0;
        for (const er of existingRows) {
          if (/_ภาพถ่ายทางอากาศ|_แคป/i.test(String(er.filename || ''))) aerialCount++;
          else normalSeq++;
          const b = await readFile(resolve(photosRoot, er.rel_path)).catch(() => null);
          if (b) knownHashes.add(createHash('sha256').update(b).digest('hex'));
        }
        const nowIso = new Date().toISOString();
        const reviewer = String(body.reviewer || '').trim();
        let savedPhotos = 0, skippedPhotos = 0;
        const added = [];
        const prepared = [];
        for (const ph of photos) {
          const { buf, extension } = await resolveImportPhoto(ph, assetRoot);
          const hash = createHash('sha256').update(buf).digest('hex');
          if (knownHashes.has(hash)) { skippedPhotos++; continue; }
          knownHashes.add(hash);
          const isAerial = ph.captureKind === 'aerial' || /_ภาพถ่ายทางอากาศ|_แคป/i.test(String(ph.filename || ''));
          let filename;
          if (isAerial) {
            aerialCount++;
            filename = aerialCount === 1
              ? `${unitBase}_ภาพถ่ายทางอากาศ.${extension}`
              : `${unitBase}_ภาพถ่ายทางอากาศ_${aerialCount}.${extension}`;
          } else {
            normalSeq++;
            filename = `${unitBase}_${String(normalSeq).padStart(3, '0')}.${extension}`;
          }
          const fitted = fitUnitPhotoPath(photosRoot, branchFolder, unitBase, unitTag, '', filename);
          filename = fitted.filename;
          const relPath = fitted.relPath.replace(/\\/g, '/');
          const dest = fitted.absPath;
          if (!isPathInside(photosRoot, dest)) throw Error('พาธภาพหน่วยไม่ปลอดภัย');
          prepared.push({ buf, filename, relPath, dest, takenAt: String(ph.takenAt || nowIso), sha256: hash, bytes: buf.length });
        }
        // Publish files through the journal, then write every row in one transaction:
        // a failure cannot leave rows without files (or partial photo sets).
        const journal = await createPhotoJournal(photoJournalRoot, photosRoot);
        try {
          for (const item of prepared) {
            await mkdir(dirname(item.dest), { recursive: true });
            await journal.write(item.relPath, item.buf);
          }
          transact(db, () => {
            for (const item of prepared) {
              const info = db.prepare(`INSERT INTO unit_field_photos(id,unit_id,branch_code,filename,rel_path,taken_at,location_source,reviewer,sha256,bytes,imported_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
                allocatePhotoId(db),unit.id, unit.branch_code || '', item.filename, item.relPath, item.takenAt,
                'pc_upload', reviewer, item.sha256, item.bytes, nowIso
              );
              added.push({ id: Number(info.lastInsertRowid), filename: item.filename, relPath: item.relPath });
            }
          });
        } catch (error) {
          await journal.rollback(registeredPhoto).catch(() => {});
          throw error;
        }
        await journal.finish().catch(() => {});
        for (const item of prepared) {
          const takenMs = Date.parse(item.takenAt);
          if (Number.isFinite(takenMs)) {
            const dt = new Date(takenMs);
            await utimes(item.dest, dt, dt).catch(() => {});
          }
        }
        savedPhotos = prepared.length;
        return send(res, 200, { ok: true, unitId: unit.id, savedPhotos, skippedPhotos, added });
      }
      if(req.method==='GET' && path==='/api/field-survey/recovery'){
        if(!fieldImportBusy && activeWrites===0){fieldImportBusy=true;ownsFieldImport=true;photoRecovery=await recoverSurveyPhotos();}
        return send(res,200,{...photoRecovery,busy:fieldImportBusy});
      }
      if (req.method === 'GET' && path === '/api/staging/status') {
        return send(res, 200, { ok: true, ...(await stagingStatus()), lastCleanup: stagingCleanup });
      }
      if (req.method === 'POST' && path === '/api/staging/cleanup') {
        const body = requestBody(await readBody(req));
        const dryRun = body.dryRun === true;
        if (!dryRun && body.confirmed !== true) throw Error('ต้องยืนยันการลบไฟล์พักก่อน才能真正ลบ');
        const result = await cleanupStaging({ olderThanDays: body.olderThanDays, dryRun });
        return send(res, 200, { ok: true, ...result });
      }
      if (req.method === 'GET' && path === '/api/field-survey/staged') {
        const stagedRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-imports-mem') : join(dirname(database), 'field-imports');
        const files = await readdir(stagedRoot).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
        const staged = [];
        for (const name of files) {
          if (!/^[0-9a-f-]{36}\.json$/i.test(name)) continue;
          const info = await stat(join(stagedRoot, name));
          const id = name.slice(0, -5);
          const meta = await readFile(join(stagedRoot, `${id}.meta.json`), 'utf8').then(JSON.parse, () => ({}));
          staged.push({ id, createdAt: info.birthtime.toISOString(), bytes: info.size, branch: meta.branch || '', count: meta.count || 0 });
        }
        return send(res, 200, { staged: staged.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
      }
      if (req.method === 'GET' && path === '/api/field-survey/staged-file') {
        const id = String(url.searchParams.get('id') || '');
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw Error('รหัสชุดผลสำรวจไม่ถูกต้อง');
        const stagedRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-imports-mem') : join(dirname(database), 'field-imports');
        const raw = await readFile(join(stagedRoot, `${id}.json`), 'utf8');
        return send(res, 200, JSON.parse(raw));
      }
      if (req.method === 'POST' && path === '/api/gdrive/fetch') {
        const body = requestBody(await readBody(req, 16 * 1024));
        const fileId = driveFileIdFromUrl(body.url);
        const response = await fetch(driveDownloadUrl(fileId), { redirect: 'follow', signal: AbortSignal.timeout(120000), headers: { accept: 'application/zip,application/octet-stream,*/*' } });
        const finalHost = (() => { try { return new URL(response.url).hostname.toLowerCase(); } catch { return ''; } })();
        if (!['drive.google.com', 'drive.usercontent.google.com', 'docs.google.com'].includes(finalHost)) {
          throw Error('Google Drive เปลี่ยนเส้นทางไปยังโดเมนที่ไม่ได้รับอนุญาต');
        }
        if (!response.ok) throw Error(`Google Drive ตอบกลับ ${response.status}: ไฟล์อาจเป็นส่วนตัวหรือถูกลบ`);
        const declared = Number(response.headers.get('content-length') || 0);
        if (declared > 256 * 1024 * 1024) throw Error('ไฟล์ ZIP จาก Drive ใหญ่เกิน 256 MB');
        const buf = Buffer.from(await response.arrayBuffer());
        if (buf.length > 256 * 1024 * 1024) throw Error('ไฟล์ ZIP จาก Drive ใหญ่เกิน 256 MB');
        if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
          const head = buf.slice(0, 4096).toString('utf8');
          if (/accounts\.google|sign in|เข้าสู่ระบบ/i.test(head)) throw Error('ไฟล์นี้ไม่ได้แชร์ให้ดาวน์โหลดสาธารณะ กรุณาแชร์ลิงก์หรือดาวน์โหลด ZIP แล้วเลือกไฟล์');
          throw Error('ไฟล์ที่ดาวน์โหลดไม่ใช่ ZIP (อาจเป็น Google Docs/โฟลเดอร์)');
        }
        const disposition = response.headers.get('content-disposition') || '';
        const nameMatch = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
        let name = nameMatch ? decodeURIComponent(nameMatch[1].replace(/"/g, '')) : '';
        name = basename(name || `gdrive-${fileId}.zip`).replace(/[^\w.\-ก-๙ ]+/g, '_');
        if (!/\.zip$/i.test(name)) name += '.zip';
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="gdrive.zip"; filename*=UTF-8''${encodeURIComponent(name)}`,
          'Content-Length': buf.length,
          'X-File-Name': encodeURIComponent(name)
        });
        return res.end(buf);
      }
      if (req.method === 'POST' && path === '/api/field-survey/import') {
        if (fieldImportBusy) return send(res, 409, { error: 'มีการนำเข้าผลสำรวจกำลังทำอยู่ กรุณารอให้เสร็จ' });
        const body = requestBody(await readBody(req, 64 * 1024 * 1024));
        const action = String(body.action || 'preview').trim();
        if (fieldImportBusy) return send(res, 409, { error: 'มีการนำเข้าผลสำรวจกำลังทำอยู่ กรุณารอให้เสร็จ' });
        if (action === 'commit') {
          if ([...parcelWidthJobs.values()].some(job => job.status === 'running' || job.status === 'cancelling')) {
            return send(res, 409, { error: 'มีงานวิเคราะห์แบบชุดกำลังทำอยู่ กรุณารอให้เสร็จหรือหยุดก่อนนำเข้าผลสำรวจ' });
          }
          if (activeWrites > 1) return send(res, 409, { error: 'มีงานบันทึกอื่นกำลังทำอยู่ กรุณารอแล้วนำเข้าอีกครั้ง' });
          fieldImportBusy = true; ownsFieldImport = true;
        }
        const stagedRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-imports-mem') : join(dirname(database), 'field-imports');
        const stageId = String(body.stageId || '');
        if (action === 'commit' && !/^[0-9a-f-]{36}$/i.test(stageId)) throw Error('ต้องเลือกชุดผลสำรวจที่พักไว้บน PC ก่อนบันทึก');
        const stagedRecord = action === 'commit' ? JSON.parse(await readFile(join(stagedRoot, `${stageId}.json`), 'utf8')) : null;
        const payload = stagedRecord ? stagedRecord.payload : body.data;
        const assetRoot = join(database === ':memory:' ? dirname(convertedGpkgDir) : dirname(database), 'field-import-assets');
        if (!payload || payload.format !== 'road-field-results-v1' || !Array.isArray(payload.results)) {
          throw Error('ไฟล์นี้ไม่ใช่ผลสำรวจจากชุดมือถือ (road-field-results-v1)');
        }
        const bundle=payload.bundle;
        const payloadDeviceId = normalizeDeviceId(payload.deviceId || '');
        const sourceExportedAt = payload.exportedAt ? new Date(payload.exportedAt) : null;
        if (sourceExportedAt && !Number.isFinite(sourceExportedAt.getTime())) throw Error('เวลาส่งออกผลสำรวจไม่ถูกต้อง');
        const sourceExportIso = sourceExportedAt ? sourceExportedAt.toISOString() : '';
        const sourceExportId = typeof payload.exportId === 'string' ? payload.exportId.trim() : '';
        if (sourceExportId && !/^[a-zA-Z0-9-]{8,80}$/.test(sourceExportId)) throw Error('รหัสชุดส่งออกไม่ถูกต้อง');
        const sourceRevision = Number.isInteger(payload.sourceRevision) && payload.sourceRevision >= 0 ? payload.sourceRevision : 0;
        const manifestHash=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
        const importSessionKey = bundle ? 'bundle:' + bundle.id : 'json:' + manifestHash;
        const previousSession = db.prepare("SELECT session_key,source_exported_at,source_export_id,source_revision FROM json_import_sessions WHERE kind='unit' AND record_id=?");
        const seenSession = db.prepare("SELECT 1 FROM json_import_history WHERE kind='unit' AND record_id=? AND session_key=?");
        const replacesUnit = (id, devId = '') => previousSession.get(sessionRecordId(id, devId))?.session_key !== importSessionKey;
        if(bundle){
          if(payload.schemaVersion!==3 || !/^[a-zA-Z0-9-]{8,80}$/.test(bundle.id || '') || !Number.isInteger(bundle.part) || !Number.isInteger(bundle.total) || bundle.part<1 || bundle.part>bundle.total || bundle.total>10000)throw Error('หมายเลขชุดส่งออกไม่ถูกต้อง');
          const receipt=db.prepare('SELECT * FROM field_bundle_receipts WHERE bundle_id=? AND part=?').get(bundle.id,bundle.part);
          const prior=db.prepare('SELECT total FROM field_bundle_receipts WHERE bundle_id=? LIMIT 1').get(bundle.id);
          if((receipt && receipt.manifest_hash!==manifestHash) || (prior && prior.total!==bundle.total))throw Error('ชุดส่งออกหมายเลขเดิมมีข้อมูลต่างกัน กรุณาตรวจไฟล์');
          if(payload.photoStorage!=='files' || payload.count!==payload.results.length || payload.photoCount!==payload.results.reduce((n,r)=>n+(Array.isArray(r.photos)?r.photos.length:0),0))throw Error('จำนวนภาพหรือหน่วยในชุดไม่ครบ');
          for(const row of payload.results)for(const ph of row.photos || []){
            if(!ph || ph.dataUrl || ph.assetHash!==ph.sha256 || !/^[a-f0-9]{64}$/.test(ph.assetHash || '') || !Number.isInteger(ph.bytes) || ph.bytes<1 || ph.bytes>bundleTools.MAX_PHOTO || bundleTools.component(ph.filename)!==ph.filename || (ph.thumbnailPath && ph.thumbnailAssetHash!==ph.thumbnailSha256))throw Error('รายการไฟล์ภาพในชุดไม่ถูกต้อง');
            bundleTools.safePath(ph.path);
          }
        }
        const sanitizeFsName = s => String(s || '').trim()
          .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
          .replace(/\s+/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_+|_+$/g, '')
          || 'unit';
        const fallbackYear = String(stagedRecord ? stagedRecord.fallbackYear : body.year || '').trim();
        if (fallbackYear && !/^25\d{2}$/.test(fallbackYear)) throw Error('ปี พ.ศ. สำรองไม่ถูกต้อง');
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-photos-mem') : join(dirname(database), 'field-photos');
        const existingPhotoHashesByUnit = new Map();
        const getExistingPhotoHashes = async (unitId, devId = '') => {
          const cacheKey = `${unitId}::${devId}`;
          if (existingPhotoHashesByUnit.has(cacheKey)) return existingPhotoHashesByUnit.get(cacheKey);
          const hashes = new Set();
          // Always keep SHA-256 of OTHER devices' photos; keep own device's photos only if NOT replacing this device's slot
          const replacingOwn = replacesUnit(unitId, devId);
          const rowsToKeep = replacingOwn
            ? db.prepare('SELECT rel_path FROM unit_field_photos WHERE unit_id=? AND device_id<>?').all(unitId, devId)
            : db.prepare('SELECT rel_path FROM unit_field_photos WHERE unit_id=?').all(unitId);
          for (const old of rowsToKeep) {
            const oldBytes = await readFile(join(photosRoot, old.rel_path)).catch(() => null);
            if (oldBytes) hashes.add(createHash('sha256').update(oldBytes).digest('hex'));
          }
          existingPhotoHashesByUnit.set(cacheKey, hashes);
          return hashes;
        };
        const previewRows = [];
        const seenIds = new Set();
        const missingIds = [];
        const staleUnits = [];
        const draftUnits = [];
        let conflictCount = 0;
        let totalPhotoCount = 0;
        let newPhotoCount = 0;
        let duplicatePhotoCount = 0;
        let stalePhotoCount = 0;
        let noNewDataCount = 0;
        for (const item of payload.results) {
          const uid = String(item?.unitId || '').trim();
          const itemDeviceId = normalizeDeviceId(item?.deviceId || payloadDeviceId);
          const sessId = sessionRecordId(uid, itemDeviceId);
          const priorImport = previousSession.get(sessId);
          if (priorImport?.session_key !== importSessionKey) {
            const priorRevision = Number(priorImport?.source_revision) || 0;
            if (sourceRevision > 0 && priorRevision > 0) {
              if (sourceRevision < priorRevision) {
                throw Error(`ผลสำรวจชุดเก่าของเครื่องนี้อาจแทนข้อมูลใหม่: ${uid} (revision ${sourceRevision} < ${priorRevision}) กรุณาใช้ไฟล์ส่งออกล่าสุด`);
              }
              if (sourceRevision === priorRevision && sourceExportId && priorImport.source_export_id && sourceExportId !== priorImport.source_export_id) {
                throw Error(`ผลสำรวจ revision เท่ากันแต่เป็นคนละชุดส่งออก: ${uid} กรุณาตรวจไฟล์ก่อนนำเข้า`);
              }
            } else if (priorImport?.source_exported_at && (!sourceExportIso || sourceExportIso < priorImport.source_exported_at)) {
              throw Error(`ผลสำรวจชุดเก่าของเครื่องนี้อาจแทนข้อมูลใหม่: ${uid} กรุณาใช้ไฟล์ส่งออกล่าสุด`);
            }
          }
          if (replacesUnit(uid, itemDeviceId) && seenSession.get(sessId, importSessionKey)) throw Error('ผลสำรวจชุดเก่านี้มีฉบับใหม่มาแทนที่แล้ว');
          if (bundle && previousSession.get(sessId) && replacesUnit(uid, itemDeviceId) && db.prepare('SELECT 1 FROM field_bundle_receipts WHERE bundle_id=? LIMIT 1').get(bundle.id)) throw Error('ชุดภาพนี้เคยรับเข้าแล้ว แต่มี JSON ชุดใหม่มาแทนที่ กรุณาอย่านำส่วนไฟล์เก่ามาปะปนกับชุดปัจจุบัน');
          if (!uid) continue;
          if (seenIds.has(uid)) throw Error(`ไฟล์มีผลสำรวจรหัสหน่วยซ้ำ: ${uid}`);
          seenIds.add(uid);
          const rawUnit = db.prepare(`SELECT * FROM units WHERE id=?`).get(uid);
          if (!rawUnit) { missingIds.push(uid); continue; }
          if (payload.branch && rawUnit.branch_code && String(payload.branch).trim() !== String(rawUnit.branch_code).trim()) {
            throw Error(`รหัสสาขาของผลสำรวจไม่ตรงกับหน่วย: ${uid}`);
          }
          const unit = { ...rawUnit, geometry: JSON.parse(rawUnit.geometry) };
          const gv = unit.geometry_version || 1;
          const currentHash = createHash('sha256').update(JSON.stringify(unit.geometry)).digest('hex');
          if (typeof item.geometryVersion === 'boolean' || !Number.isInteger(Number(item.geometryVersion)) || Number(item.geometryVersion) !== gv ||
              (item.geometryHash && item.geometryHash !== currentHash)) {
            staleUnits.push({ unitId: uid, code: unit.code || uid, fileVersion: item.geometryVersion ?? null, currentVersion: gv });
            continue;
          }
          // ผู้สำรวจกรอกครบหรือไม่ครบก็ได้ — รับทุกค่าที่กรอกมาและทุกภาพ ทั้งสถานะร่างและเสร็จหน้างาน
          if (item.surveyStatus && item.surveyStatus !== 'ready' && item.surveyStatus !== 'draft') throw Error(`สถานะผลสำรวจไม่ถูกต้อง: ${uid}`);
          if (item.surveyStatus === 'draft') draftUnits.push({ unitId: uid, code: unit.code || uid });
          const surveyDate = item.surveyedAt ? new Date(item.surveyedAt) : null;
          if (item.surveyedAt && (!surveyDate || !Number.isFinite(surveyDate.getTime()))) throw Error(`วันสำรวจไม่ถูกต้อง: ${uid}`);
          const surveyCalendarYear = surveyDate ? Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Bangkok', year: 'numeric' }).format(surveyDate)) : null;
          const year = surveyCalendarYear ? String(surveyCalendarYear + 543) : fallbackYear;
          if (!year) throw Error(`ผลสำรวจ ${uid} ไม่มีวันสำรวจ กรุณาระบุปี พ.ศ. ก่อนนำเข้า`);
          const f1Cur = db.prepare(`SELECT selected_type FROM unit_access_assessments WHERE unit_id=? AND geometry_version=? AND assessment_year<=? ORDER BY assessment_year DESC LIMIT 1`).get(uid, gv, year);
          const f2Cur = db.prepare(`SELECT selected_use FROM unit_landuse_assessments WHERE unit_id=? AND geometry_version=? AND assessment_year<=? ORDER BY assessment_year DESC LIMIT 1`).get(uid, gv, year);
          const fcCur = db.prepare(`SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND geometry_version=? AND assessment_year<=? ORDER BY assessment_year DESC, confirmed_at DESC LIMIT 1`).get(uid, gv, year);
          const hasExisting = Boolean(f1Cur?.selected_type || f2Cur?.selected_use || fcCur?.f3_surface || fcCur?.f4_width_m != null || fcCur?.f5_row_m != null || fcCur?.f6_group || fcCur?.f7_status);
          const reviewer = String(item.reviewer || '').trim() || 'เจ้าหน้าที่ภาคสนาม';
          const editedFields = sanitizeEditedFields(item.editedFields);
          const f1 = String(item.f1 || '').trim();
          const f2 = String(item.f2 || '').trim();
          const f3 = String(item.f3 || '').trim();
          const f4Str = item.f4 == null ? '' : String(item.f4).trim();
          const f5Str = item.f5 == null ? '' : String(item.f5).trim();
          const f4 = f4Str !== '' ? Number(f4Str) : null;
          const f5 = f5Str !== '' ? Number(f5Str) : null;
          const f6 = String(item.f6 || '').trim();
          const f7 = String(item.f7 || '').trim();
          const { evidence: f6Evidence, status: f6EvidenceStatus } = f6EvidenceInfo(item);
          const { evidence: f7Evidence, status: f7EvidenceStatus } = f7EvidenceInfo(item);
          const rawNote = String(item.note || '').trim();
          const hasAnyFactor = Boolean(f1 || f2 || f3 || f4 != null || f5 != null || f6 || f7);
          const candidatePhotos = Array.isArray(item.photos) ? item.photos.filter(p => p && (p.assetHash || (typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')))) : [];
          const photos = candidatePhotos.filter(p => Number(p.geometryVersion) === gv && (!p.geometryHash || p.geometryHash === currentHash));
          stalePhotoCount += candidatePhotos.length - photos.length;
          totalPhotoCount += photos.length;
          const knownHashes = await getExistingPhotoHashes(uid, itemDeviceId);
          const seenInFile = new Set();
          let rowNewPhotos = 0;
          let rowDupPhotos = 0;
          for (const ph of photos) {
            const {buf, extension: photoExtension} = await resolveImportPhoto(ph, assetRoot);
            if(ph.assetHash && (buf.length!==ph.bytes || !String(ph.filename).endsWith('.'+photoExtension)))throw Error('ขนาดหรือชื่อไฟล์ภาพไม่ตรงรายการ');
            if(ph.assetHash){
              const branch=bundleTools.component(sanitizeFsName(unit.branch_code || payload.branch || 'branch'));
              const base=bundleTools.component(sanitizeFsName([unit.code || uid,unit.name || ''].filter(Boolean).join('_')).slice(0, 80));
              const tag=createHash('sha256').update(String(uid)).digest('hex').slice(0,12);
              const sessionTag=createHash('sha256').update(importSessionKey).digest('hex').slice(0,12);
              fitUnitPhotoPath(photosRoot, branch, base, tag, sessionTag, ph.filename);
            }
            if (ph.thumbnailAssetHash) await readAsset(assetRoot,ph.thumbnailAssetHash,'image/jpeg',true);
            const h = createHash('sha256').update(buf).digest('hex');
            if (knownHashes.has(h) || seenInFile.has(h)) rowDupPhotos += 1;
            else { seenInFile.add(h); rowNewPhotos += 1; }
          }
          newPhotoCount += rowNewPhotos;
          duplicatePhotoCount += rowDupPhotos;
          const current = { 1: f1Cur?.selected_type || '', 2: f2Cur?.selected_use || '',
            3: fcCur?.f3_surface || '', 4: fcCur?.f4_width_m ?? null, 5: fcCur?.f5_row_m ?? null,
            6: fcCur?.f6_group || '', 7: fcCur?.f7_status || '' };
          const incoming = { 1: f1, 2: f2, 3: f3, 4: f4, 5: f5, 6: f6, 7: f7 };
          const factors = Object.entries(incoming).filter(([, value]) => value !== '' && value != null)
            .map(([factor, value]) => ({ factor: Number(factor), current: current[factor], incoming: value,
              confirmationAllowed: (Number(factor) !== 6 || f6EvidenceStatus !== 'pending') && (Number(factor) !== 7 || f7EvidenceStatus !== 'pending'),
              status: current[factor] === '' || current[factor] == null ? 'new' : String(current[factor]) === String(value) ? 'same' : 'conflict' }));
          conflictCount += factors.filter(f => f.status === 'conflict').length;
          for (const [factor, val] of [[1, f1], [2, f2], [3, f3], [6, f6], [7, f7]]) {
            if (val) checkFactorReviewValue(factor, val);
          }
          if (f4 != null) checkFactorReviewValue(4, String(f4));
          if (f5 != null) checkFactorReviewValue(5, String(f5));
          const gpsLat = item.gpsLat != null && item.gpsLat !== '' && Number.isFinite(Number(item.gpsLat)) ? Number(item.gpsLat) : null;
          const gpsLng = item.gpsLng != null && item.gpsLng !== '' && Number.isFinite(Number(item.gpsLng)) ? Number(item.gpsLng) : null;
          const gpsTag = gpsLat != null && gpsLng != null ? `GPS ${gpsLat.toFixed(5)},${gpsLng.toFixed(5)}` : '';
          const noteParts = [rawNote, 'สำรวจภาคสนาม (มือถือ)', gpsTag,
            f6 ? `หลักฐานข้อ 6: ${f6Evidence || 'ไม่ระบุ'}` : '',
            f7 === 'ยืนยันยอด POI ทางการแล้ว' ? `หลักฐานข้อ 7: ${f7Evidence || 'ไม่ระบุ'}` : ''].filter(Boolean);
          const prevRounds = db.prepare(`SELECT round_no, note, payload_hash, reviewer FROM unit_field_surveys WHERE unit_id=? AND geometry_version=? AND device_id=? ORDER BY round_no DESC, id DESC LIMIT 1`).get(uid, gv, itemDeviceId);
          const deviceReviewerChanged = Boolean(prevRounds?.reviewer && reviewer && String(prevRounds.reviewer).trim() !== String(reviewer).trim());
          const otherDeviceSurveys = db.prepare(`SELECT * FROM unit_field_surveys WHERE unit_id=? AND geometry_version=? AND device_id<>? ORDER BY id ASC`).all(uid, gv, itemDeviceId);
          const otherDeviceCount = new Set(otherDeviceSurveys.map(s => String(s.device_id || ''))).size;
          const previewMerge = otherDeviceSurveys.length ? mergeUnitDeviceSurveys([
            ...otherDeviceSurveys,
            { id: Number.MAX_SAFE_INTEGER, device_id: itemDeviceId, reviewer, surveyed_at: String(item.surveyedAt || ''), edited_fields_json: Object.keys(editedFields).length ? JSON.stringify(editedFields) : '', f1, f2, f3, f4, f5, f6, f7, note: rawNote }
          ]) : null;
          const existingRoundCount = prevRounds ? Number(prevRounds.round_no) || 0 : 0;
          const roundPayloadHash = createHash('sha256').update(JSON.stringify({
            f1, f2, f3, f4, f5, f6, f7, f6Evidence, f7Evidence, rawNote, gpsLat, gpsLng, deviceId: itemDeviceId
          })).digest('hex');
          const hasNewNote = Boolean(rawNote && rawNote !== (prevRounds?.note || ''));
          const hasFactorDiffOrNew = factors.some(f => f.status === 'new' || f.status === 'conflict');
          const isSameAsLastRound = Boolean(prevRounds && prevRounds.payload_hash === roundPayloadHash);
          const noNewData = !hasFactorDiffOrNew && !hasNewNote && rowNewPhotos === 0 && (isSameAsLastRound || (!hasAnyFactor && !rawNote));
          if (noNewData) noNewDataCount += 1;
          previewRows.push({
            unit,
            replacesExisting: replacesUnit(uid, itemDeviceId),
            deviceId: itemDeviceId,
            sessionRecId: sessId,
            editedFields,
            otherDeviceCount,
            multiDeviceConflicts: previewMerge ? previewMerge.conflictFactors : [],
            deviceReviewerChanged,
            unitId: uid,
            code: unit.code || uid,
            name: unit.name || '',
            reviewer,
            hasExisting: Boolean(hasExisting && hasAnyFactor),
            hasAnyFactor,
            factors,
            year,
            photos,
            newPhotoCount: rowNewPhotos,
            duplicatePhotoCount: rowDupPhotos,
            rawNote,
            hasNewNote,
            existingRoundCount,
            roundPayloadHash,
            isSameAsLastRound,
            noNewData,
            gpsLat,
            gpsLng,
            f1, f2, f3, f4, f5, f6, f7, f6Evidence, f6EvidenceStatus, f7Evidence, f7EvidenceStatus,
            reason: noteParts.join(' · '),
            surveyedAt: String(item.surveyedAt || '')
          });
        }
        const missingF6Evidence = previewRows.filter(r => r.f6EvidenceStatus === 'pending').map(r => ({unitId:r.unitId,code:r.code,name:r.name,value:r.f6,status:'pending',message:'รอตรวจสอบหลักฐาน'}));
        const missingF7Evidence = previewRows.filter(r => r.f7EvidenceStatus === 'pending').map(r => ({unitId:r.unitId,code:r.code,name:r.name,value:r.f7,status:'pending',message:'รอตรวจสอบหลักฐาน'}));
        const signature = createHash('sha256').update(JSON.stringify({ payload, fallbackYear,
          rows: previewRows.map(r => ({ unitId: r.unitId, deviceId: r.deviceId, geometryVersion: r.unit.geometry_version, year: r.year, factors: r.factors, newPhotoCount: r.newPhotoCount, rawNote: r.rawNote,
            previousSession: previousSession.get(r.sessionRecId)?.session_key || '', oldPhotos: db.prepare('SELECT id,rel_path FROM unit_field_photos WHERE unit_id=? AND device_id=? ORDER BY id').all(r.unitId, r.deviceId) })),
          missingIds, staleUnits, draftUnits })).digest('hex');
        if (action === 'preview' || action === 'stage') {
          let newStageId = '';
          if (action === 'stage') {
            await mkdir(stagedRoot, { recursive: true });
            const stagedText = JSON.stringify({ payload, fallbackYear });
            const stagedHash = createHash('sha256').update(stagedText).digest('hex');
            for (const name of await readdir(stagedRoot)) {
              if (!/^[0-9a-f-]{36}\.meta\.json$/i.test(name)) continue;
              const meta = await readFile(join(stagedRoot, name), 'utf8').then(JSON.parse, () => ({}));
              if (meta.hash === stagedHash) { newStageId = name.slice(0, -10); break; }
            }
            if (!newStageId) {
              newStageId = randomUUID();
              await writeFile(join(stagedRoot, `${newStageId}.json`), stagedText, { flag: 'wx' });
              await writeFile(join(stagedRoot, `${newStageId}.meta.json`), JSON.stringify({ hash: stagedHash, branch: String(payload.branch || ''), count: payload.results.length }), { flag: 'wx' });
            }
          }
          return send(res, 200, {
            ok: true,
            deviceId: payloadDeviceId,
            totalInFile: payload.results.length,
            matchedCount: previewRows.length,
            replacementUnits: previewRows.filter(r => r.replacesExisting).length,
            replacementPhotos: previewRows.filter(r => r.replacesExisting).reduce((n,r) => n + db.prepare('SELECT count(*) AS n FROM unit_field_photos WHERE unit_id=? AND device_id=?').get(r.unitId, r.deviceId).n, 0),
            preservedOtherDeviceUnits: previewRows.filter(r => r.otherDeviceCount > 0).length,
            deviceReviewerChangedUnits: previewRows.filter(r => r.deviceReviewerChanged).length,
            multiDeviceConflictUnits: previewRows.filter(r => r.multiDeviceConflicts.length > 0).map(r => ({ unitId: r.unitId, code: r.code, name: r.name, conflictFactors: r.multiDeviceConflicts })),
            photoCount: totalPhotoCount,
            newPhotoCount,
            duplicatePhotoCount,
            stalePhotoCount,
            noNewDataCount,
            missingIds,
            staleUnits,
            draftUnits,
            missingF6Evidence,
            missingF7Evidence,
            conflictCount,
            signature,
            stageId: newStageId,
            rows: previewRows.map(({ unit: _u, photos: _p, roundPayloadHash: _h, ...rest }) => ({ ...rest, photoCount: _p.length }))
          });
        }
        if (action !== 'commit') throw Error('action ต้องเป็น preview, stage หรือ commit');
        if (body.replaceConfirmed !== true) throw Error('ต้องยืนยันคำเตือนแทนที่ผลสำรวจและภาพเดิมก่อนนำเข้า JSON โดยไม่มีการสำรองก่อนนำเข้า');
        if (body.signature !== signature) throw Error('ข้อมูลเปลี่ยนหลังตรวจตัวอย่าง กรุณาตรวจไฟล์ใหม่ก่อนบันทึก');
        const pcReviewer = String(body.pcReviewer || '').trim();
        if (!pcReviewer) throw Error('ระบุชื่อผู้ตรวจบน PC ก่อนบันทึก');
        const selections = body.selections;
        if (!selections || typeof selections !== 'object' || Array.isArray(selections)) throw Error('กรุณาเลือกปัจจัยที่จะรับจากมือถือ');
        const selectedByUnit = new Map();
        for (const [uid, selected] of Object.entries(selections)) {
          const row = previewRows.find(r => r.unitId === uid);
          if (!row || !Array.isArray(selected) || selected.some(f => !Number.isInteger(f) || !row.factors.some(x => x.factor === f)) || new Set(selected).size !== selected.length) {
            throw Error(`รายการปัจจัยที่เลือกไม่ถูกต้อง: ${uid}`);
          }
          selectedByUnit.set(uid, selected.filter(f => row.factors.find(item => item.factor === f).confirmationAllowed !== false));
        }
        let importedCount = 0;
        let recordedRounds = 0;
        let skippedConflicts = 0;
        let savedPhotos = 0;
        const savedPhotosByUnit = new Map();
        const nowIso = new Date().toISOString();
        const insertPhoto = db.prepare(`INSERT INTO unit_field_photos(id,unit_id, branch_code, device_id, filename, rel_path, taken_at,
          gps_lat, gps_lng, gps_accuracy_m, location_source, pin_lat, pin_lng, reviewer, sha256, bytes, imported_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        const insertFieldRound = db.prepare(`INSERT INTO unit_field_surveys(unit_id, geometry_version, round_no,
          surveyed_at, reviewer, device_id, edited_fields_json, f1, f2, f3, f4, f5, f6, f7, f6_evidence, f7_evidence, note,
          gps_lat, gps_lng, photo_count, new_photo_count, payload_hash, imported_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        const insertDecision = db.prepare(`INSERT INTO field_import_decisions(
          stage_id, unit_id, factor, incoming, current_value, decision, pc_reviewer, field_reviewer, device_id, decided_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)`);

        // Save photos to organized folders: field-photos/<branch>/<code_name>/<code_name>_01.jpg
        const eligibleRows = previewRows;
        const replacingRows = eligibleRows.filter(r => r.replacesExisting);
        const removedPhotoRows = replacingRows.flatMap(r => db.prepare('SELECT rel_path FROM unit_field_photos WHERE unit_id=? AND device_id=?').all(r.unitId, r.deviceId));
        skippedConflicts = previewRows.filter(r => r.factors.some(f => f.status === 'conflict' && !selectedByUnit.get(r.unitId)?.includes(f.factor))).length;
        const savedPhotoRecords = [];
        const knownPhotoHashes = new Map();
        const nextPhotoSeq = new Map();
        const photoJournal=await createPhotoJournal(photoJournalRoot,photosRoot);
        try {
        for (const r of eligibleRows) {
          if (!r.photos.length) continue;
          const branchFolder = bundleTools.component(sanitizeFsName(r.unit.branch_code || payload.branch || 'branch'));
          const unitBase = bundleTools.component(sanitizeFsName([r.unit.code || r.unitId, r.unit.name || ''].filter(Boolean).join('_')).slice(0, 80));
          const unitTag = createHash('sha256').update(String(r.unitId)).digest('hex').slice(0,12);
          const sessionTag = createHash('sha256').update(importSessionKey).digest('hex').slice(0,12);
          if (!knownPhotoHashes.has(r.unitId)) {
            const hashes = new Set();
            const keptOld = r.replacesExisting
              ? db.prepare('SELECT rel_path FROM unit_field_photos WHERE unit_id=? AND device_id<>?').all(r.unitId, r.deviceId)
              : db.prepare('SELECT rel_path FROM unit_field_photos WHERE unit_id=?').all(r.unitId);
            for (const old of keptOld) {
              const oldBytes = await readFile(join(photosRoot, old.rel_path)).catch(() => null);
              if (oldBytes) hashes.add(createHash('sha256').update(oldBytes).digest('hex'));
            }
            knownPhotoHashes.set(r.unitId, hashes);
          }
          const hashes = knownPhotoHashes.get(r.unitId);
          let seq = nextPhotoSeq.get(r.unitId) ?? (db.prepare(`SELECT count(*) AS c FROM unit_field_photos WHERE unit_id=?`).get(r.unitId)?.c || 0);
          for (const ph of r.photos) {
            const {buf, extension: photoExtension} = await resolveImportPhoto(ph, assetRoot);
            if (ph.thumbnailAssetHash) await readAsset(assetRoot,ph.thumbnailAssetHash,'image/jpeg',true);
            const hash = createHash('sha256').update(buf).digest('hex');
            if (hashes.has(hash)) continue;
            let filename, relPath;
            for (;;) {
              seq += 1;
              const extension = photoExtension;
              const rawFilename = ph.assetHash ? String(ph.filename) : `${unitBase}_${String(seq).padStart(3, '0')}.${extension}`;
              const fitted = fitUnitPhotoPath(photosRoot, branchFolder, unitBase, unitTag, sessionTag, rawFilename);
              filename = fitted.filename;
              if (seq > 1000000) throw Error('ชื่อภาพซ้ำมากเกินไป');
              relPath = fitted.relPath;
              await mkdir(dirname(fitted.absPath), { recursive: true });
              try { await photoJournal.write(relPath,buf); break; }
              catch (error) { if (error.code !== 'EEXIST') throw error; if(ph.assetHash) throw Error('ชื่อภาพซ้ำกับไฟล์อื่น กรุณาตรวจข้อมูลก่อนนำเข้า'); }
            }
            hashes.add(hash);
            savedPhotoRecords.push({
              unitId: r.unitId,
              branchCode: r.unit.branch_code || '',
              deviceId: normalizeDeviceId(ph.deviceId || r.deviceId),
              filename,
              relPath: relPath.replace(/\\/g, '/'),
              takenAt: String(ph.takenAt || ''),
              gpsLat: ph.gpsLat != null && ph.gpsLat !== '' && Number.isFinite(Number(ph.gpsLat)) ? Number(ph.gpsLat) : null,
              gpsLng: ph.gpsLng != null && ph.gpsLng !== '' && Number.isFinite(Number(ph.gpsLng)) ? Number(ph.gpsLng) : null,
              gpsAccuracyM: ph.gpsAccuracyM != null && Number.isFinite(Number(ph.gpsAccuracyM)) ? Number(ph.gpsAccuracyM) : null,
              locationSource: ph.locationSource === 'manual_pin' ? 'manual_pin' : ph.gpsLat != null && ph.gpsLng != null ? 'device_gps' : 'none',
              pinLat: ph.pinLat != null && Number.isFinite(Number(ph.pinLat)) ? Number(ph.pinLat) : null,
              pinLng: ph.pinLng != null && Number.isFinite(Number(ph.pinLng)) ? Number(ph.pinLng) : null,
              reviewer: String(ph.reviewer || r.reviewer),
              sha256: hash,
              bytes: buf.length
            });
            if(ph.thumbnailAssetHash) { const thumb = await readAsset(assetRoot,ph.thumbnailAssetHash,'image/jpeg',true); await photoJournal.write(relPath+'.thumb.jpg',thumb.buf); }
            savedPhotos += 1;
            savedPhotosByUnit.set(r.unitId, (savedPhotosByUnit.get(r.unitId) || 0) + 1);
          }
          nextPhotoSeq.set(r.unitId, seq);
        }

        transact(db, () => {
          for (const r of replacingRows) {
            db.prepare('DELETE FROM unit_field_photos WHERE unit_id=? AND device_id=?').run(r.unitId, r.deviceId);
            db.prepare('DELETE FROM unit_field_surveys WHERE unit_id=? AND device_id=?').run(r.unitId, r.deviceId);
          }
          for (const rec of savedPhotoRecords) {
            insertPhoto.run(allocatePhotoId(db),rec.unitId, rec.branchCode, rec.deviceId, rec.filename, rec.relPath, rec.takenAt, rec.gpsLat, rec.gpsLng,
              rec.gpsAccuracyM, rec.locationSource, rec.pinLat, rec.pinLng, rec.reviewer, rec.sha256, rec.bytes, nowIso);
          }
          for (const r of eligibleRows) {
            const gv = r.unit.geometry_version || 1;
            const unitNewPhotos = savedPhotosByUnit.get(r.unitId) || 0;
            const shouldRecordRound = (r.hasAnyFactor || r.rawNote || unitNewPhotos > 0)
              && (r.replacesExisting || !(r.isSameAsLastRound && unitNewPhotos === 0));
            if (shouldRecordRound) {
              const nextRound = r.replacesExisting ? 1 : r.existingRoundCount + 1;
              insertFieldRound.run(r.unitId, gv, nextRound, r.surveyedAt || nowIso, r.reviewer, r.deviceId,
                Object.keys(r.editedFields || {}).length ? JSON.stringify(r.editedFields) : '',
                r.f1, r.f2, r.f3, r.f4, r.f5, r.f6, r.f7, r.f6Evidence, r.f7Evidence, r.rawNote,
                r.gpsLat, r.gpsLng, r.photos.length, unitNewPhotos, r.roundPayloadHash, nowIso);
              recordedRounds += 1;
            }
            const selected = selectedByUnit.get(r.unitId) || [];
            for (const factor of r.factors) {
              insertDecision.run(String(body.stageId || ''), r.unitId, factor.factor,
                String(factor.incoming ?? ''), String(factor.current ?? ''),
                selected.includes(factor.factor) ? 'accepted' : 'rejected',
                pcReviewer, r.reviewer, r.deviceId, nowIso);
            }
            if (!selected.length) continue;
            const prevFc = db.prepare(`SELECT * FROM unit_factor_confirmations WHERE unit_id=? AND geometry_version=? AND assessment_year<=? ORDER BY assessment_year DESC, confirmed_at DESC LIMIT 1`).get(r.unitId, gv, r.year) || {};
            const reason = `${r.reason} · ผู้สำรวจ: ${r.reviewer}`;
            if (selected.includes(1)) confirmAccessAssessment(r.unit, r.year, { selectedType: r.f1, reviewer: pcReviewer, reason });
            if (selected.includes(2)) confirmLandUseAssessment(r.unit, r.year, { selectedUse: r.f2, reviewer: pcReviewer, reason });
            if (selected.some(f => f >= 3)) saveFactorConfirmation(r.unit, r.year, {
              f3_surface: selected.includes(3) ? r.f3 : prevFc.f3_surface || '',
              f3_source: selected.includes(3) ? 'สำรวจภาคสนาม (มือถือ)' : (prevFc.f3_source || ''),
              f4_width_m: selected.includes(4) ? r.f4 : (prevFc.f4_width_m ?? null),
              f4_source: selected.includes(4) ? 'สำรวจภาคสนาม (มือถือ)' : (prevFc.f4_source || ''),
              f5_row_m: selected.includes(5) ? r.f5 : (prevFc.f5_row_m ?? null),
              f5_source: selected.includes(5) ? 'สำรวจภาคสนาม (มือถือ)' : (prevFc.f5_source || ''),
              f6_group: selected.includes(6) ? r.f6 : prevFc.f6_group || '',
              f6_note: selected.includes(6) ? `สำรวจภาคสนาม (มือถือ) · ${r.f6Evidence}` : (prevFc.f6_note || ''),
              f7_status: selected.includes(7) ? r.f7 : prevFc.f7_status || '',
              f7_note: selected.includes(7) ? (r.f7Evidence ? `สำรวจภาคสนาม (มือถือ) · ${r.f7Evidence}` : '') : (prevFc.f7_note || '')
            }, pcReviewer, reason, nowIso);
            importedCount++;
          }
          for (const r of eligibleRows) {
            db.prepare("INSERT INTO json_import_sessions(kind,record_id,session_key,imported_at,source_exported_at,source_export_id,source_revision) VALUES('unit',?,?,?,?,?,?) ON CONFLICT(kind,record_id) DO UPDATE SET session_key=excluded.session_key,imported_at=excluded.imported_at,source_exported_at=excluded.source_exported_at,source_export_id=excluded.source_export_id,source_revision=excluded.source_revision").run(r.sessionRecId,importSessionKey,nowIso,sourceExportIso,sourceExportId,sourceRevision);
            db.prepare("INSERT OR IGNORE INTO json_import_history(kind,record_id,session_key) VALUES('unit',?,?)").run(r.sessionRecId,importSessionKey);
          }
          if(bundle){
            const complete=totalPhotoCount===payload.photoCount && !missingIds.length && !staleUnits.length && !stalePhotoCount;
            db.prepare(`INSERT INTO field_bundle_receipts(bundle_id,part,total,manifest_hash,imported_at,expected_photos,accepted_photos,status) VALUES(?,?,?,?,?,?,?,?)
              ON CONFLICT(bundle_id,part) DO UPDATE SET imported_at=excluded.imported_at,expected_photos=excluded.expected_photos,
              accepted_photos=max(field_bundle_receipts.accepted_photos,excluded.accepted_photos),
              status=CASE WHEN field_bundle_receipts.status='complete' OR excluded.status='complete' THEN 'complete' ELSE 'partial' END`)
              .run(bundle.id,bundle.part,bundle.total,manifestHash,nowIso,payload.photoCount,totalPhotoCount,complete?'complete':'partial');
          }
        });
        } catch (error) {
          await photoJournal.rollback(registeredPhoto).catch(cleanup=>console.warn('งานนำเข้าภาพต้องกู้คืน: '+cleanup.message));
          throw error;
        }
        await photoJournal.finish().catch(error=>console.warn('บันทึกภาพสำเร็จ รอเก็บกวาด journal: '+error.message));
        const cleanupWarnings=[];
        for (const old of removedPhotoRows) {
          if (db.prepare('SELECT 1 FROM unit_field_photos WHERE rel_path=?').get(old.rel_path)) continue;
          const file=resolve(photosRoot,old.rel_path);
          if (!isPathInside(photosRoot,file)) { cleanupWarnings.push('พาธภาพเดิมไม่ปลอดภัย'); continue; }
          for (const target of [file,file+'.thumb.jpg']) await unlink(target).catch(error=>{if(error.code!=='ENOENT')cleanupWarnings.push('ลบภาพเดิมบางไฟล์ไม่สำเร็จ');});
        }
        for (const rec of savedPhotoRecords) {
          const takenMs = Date.parse(String(rec.takenAt || ''));
          if (Number.isFinite(takenMs)) {
            const dt = new Date(takenMs);
            await utimes(resolve(photosRoot, rec.relPath), dt, dt).catch(() => {});
          }
        }
        photoRecovery=await recoverSurveyPhotos().catch(error=>({pending:0,problems:[error.message]}));
        return send(res, 200, { ok: true, deviceId: payloadDeviceId, replacedUnits: replacingRows.length, preservedOtherDeviceUnits: eligibleRows.filter(r => r.otherDeviceCount > 0).length, multiDeviceConflictUnits: eligibleRows.filter(r => r.multiDeviceConflicts.length > 0).map(r => ({ unitId: r.unitId, code: r.code, name: r.name, conflictFactors: r.multiDeviceConflicts })), removedPhotos: removedPhotoRows.length, cleanupWarnings, bundleProgress: bundle ? { ...db.prepare(`SELECT count(*) processed,sum(CASE WHEN status='complete' THEN 1 ELSE 0 END) received,
          sum(expected_photos) expectedPhotos,sum(accepted_photos) acceptedPhotos,sum(max(0,expected_photos-accepted_photos)) skippedPhotos,
          sum(CASE WHEN status<>'complete' THEN 1 ELSE 0 END) incompleteParts FROM field_bundle_receipts WHERE bundle_id=?`).get(bundle.id), total: bundle.total, id: bundle.id } : null, importedCount, recordedRounds, skippedConflicts, savedPhotos, duplicatePhotos: duplicatePhotoCount, photosFolder: photosRoot, missingIds, staleUnits, draftUnits, stalePhotoCount, missingF6Evidence, missingF7Evidence });
      }

      // --- Team Progress & Multi-Device Conflicts Summary ---
      if (req.method === 'GET' && path === '/api/team-progress') {
        const branch = (url.searchParams.get('branch') || '').trim();
        const unitRows = branch
          ? db.prepare(`SELECT id, code, name, geometry_version FROM units WHERE branch_code=? AND COALESCE(excluded_from_auto,0)=0`).all(branch)
          : db.prepare(`SELECT id, code, name, geometry_version FROM units WHERE COALESCE(excluded_from_auto,0)=0`).all();
        const unitSurveysAll = db.prepare(`SELECT * FROM unit_field_surveys ORDER BY id ASC`).all();
        const unitSurveysByUnit = new Map();
        for (const s of unitSurveysAll) {
          if (!unitSurveysByUnit.has(s.unit_id)) unitSurveysByUnit.set(s.unit_id, []);
          unitSurveysByUnit.get(s.unit_id).push(s);
        }
        const officers = new Map();
        const ensureOfficer = (reviewer, deviceId) => {
          const rev = String(reviewer || 'เจ้าหน้าที่ภาคสนาม').trim() || 'เจ้าหน้าที่ภาคสนาม';
          const dev = String(deviceId || '').trim();
          const key = `${rev}::${dev}`;
          if (!officers.has(key)) {
            officers.set(key, { reviewer: rev, deviceId: dev, unitIds: new Set(), unitPhotos: 0, parcelIds: new Set(), parcelPhotos: 0, discoveryCount: 0 });
          }
          return officers.get(key);
        };
        const unitConflicts = [];
        let surveyedUnits = 0;
        let multiDeviceUnits = 0;
        for (const u of unitRows) {
          const gv = u.geometry_version || 1;
          const sList = (unitSurveysByUnit.get(u.id) || []).filter(s => Number(s.geometry_version) === gv);
          if (!sList.length) continue;
          surveyedUnits++;
          const merged = mergeUnitDeviceSurveys(sList);
          if (merged.deviceCount > 1) multiDeviceUnits++;
          for (const d of merged.devices) ensureOfficer(d.reviewer, d.deviceId).unitIds.add(u.id);
          if (merged.conflictFactors.length) {
            unitConflicts.push({ unitId: u.id, code: u.code || u.id, name: u.name || '', conflictFactors: merged.conflictFactors, factors: merged.factors, deviceCount: merged.deviceCount });
          }
        }
        const unitPhotoRows = branch
          ? db.prepare(`SELECT unit_id, reviewer, device_id FROM unit_field_photos WHERE branch_code=?`).all(branch)
          : db.prepare(`SELECT unit_id, reviewer, device_id FROM unit_field_photos`).all();
        for (const p of unitPhotoRows) {
          const o = ensureOfficer(p.reviewer, p.device_id);
          o.unitPhotos++;
          o.unitIds.add(p.unit_id);
        }

        const salesRows = branch
          ? db.prepare(`SELECT id, land_no, utmmap1, utmmap3 FROM sales_parcels WHERE branch_code=?`).all(branch)
          : db.prepare(`SELECT id, land_no, utmmap1, utmmap3 FROM sales_parcels`).all();
        const salesSurveysAll = db.prepare(`SELECT * FROM sales_field_surveys ORDER BY id ASC`).all();
        const salesByParcel = new Map();
        for (const s of salesSurveysAll) {
          if (!salesByParcel.has(s.parcel_id)) salesByParcel.set(s.parcel_id, []);
          salesByParcel.get(s.parcel_id).push(s);
        }
        const salesConflicts = [];
        let surveyedParcels = 0;
        let multiDeviceParcels = 0;
        for (const sp of salesRows) {
          const sList = salesByParcel.get(sp.id) || [];
          if (!sList.length) continue;
          surveyedParcels++;
          const merged = mergeSalesDeviceSurveys(sList);
          if (merged.deviceCount > 1) multiDeviceParcels++;
          for (const d of merged.devices) ensureOfficer(d.reviewer, d.deviceId).parcelIds.add(sp.id);
          if (merged.conflictFields.length) {
            salesConflicts.push({ parcelId: sp.id, landNo: sp.land_no, utm: `${sp.utmmap1}-${sp.utmmap3}`, conflictFields: merged.conflictFields, fields: merged.fields, deviceCount: merged.deviceCount });
          }
        }
        const salesPhotoRows = branch
          ? db.prepare(`SELECT parcel_id, reviewer, device_id FROM sales_field_photos WHERE branch_code=?`).all(branch)
          : db.prepare(`SELECT parcel_id, reviewer, device_id FROM sales_field_photos`).all();
        for (const p of salesPhotoRows) {
          const o = ensureOfficer(p.reviewer, p.device_id);
          o.parcelPhotos++;
          o.parcelIds.add(p.parcel_id);
        }
        const discRows = branch
          ? db.prepare(`SELECT id, reviewer, device_id FROM field_discoveries WHERE branch_code=?`).all(branch)
          : db.prepare(`SELECT id, reviewer, device_id FROM field_discoveries`).all();
        for (const d of discRows) ensureOfficer(d.reviewer, d.device_id).discoveryCount++;

        return send(res, 200, {
          ok: true,
          branch,
          totalUnits: unitRows.length,
          surveyedUnits,
          unsurveyedUnits: Math.max(0, unitRows.length - surveyedUnits),
          multiDeviceUnits,
          unitConflicts,
          totalParcels: salesRows.length,
          surveyedParcels,
          unsurveyedParcels: Math.max(0, salesRows.length - surveyedParcels),
          multiDeviceParcels,
          salesConflicts,
          discoveryCount: discRows.length,
          officers: [...officers.values()].map(o => ({
            reviewer: o.reviewer,
            deviceId: o.deviceId,
            unitCount: o.unitIds.size,
            unitPhotos: o.unitPhotos,
            parcelCount: o.parcelIds.size,
            parcelPhotos: o.parcelPhotos,
            discoveryCount: o.discoveryCount
          })).sort((a, b) => (b.unitCount + b.parcelCount + b.discoveryCount) - (a.unitCount + a.parcelCount + a.discoveryCount))
        });
      }

      // --- Field Discoveries (New Sale Parcels & New Cut Roads) ---
      if (req.method === 'GET' && path === '/api/field-discoveries') {
        const branch = (url.searchParams.get('branch') || '').trim();
        const kind = (url.searchParams.get('kind') || '').trim();
        const pcStatus = (url.searchParams.get('pcStatus') || '').trim();
        const items = listFieldDiscoveries(db, { branch, kind, pcStatus });
        return send(res, 200, {
          ok: true,
          count: items.length,
          newSaleCount: items.filter(i => i.kind === 'new_sale_parcel').length,
          newRoadCount: items.filter(i => i.kind === 'new_road_unit').length,
          pendingLocationCount: items.filter(i => i.status === 'pending_location' || i.location_origin === 'driveby_pending').length,
          items
        });
      }
      if (req.method === 'POST' && path === '/api/field-discoveries/import') {
        if (fieldImportBusy) return send(res, 409, { error: 'มีการนำเข้าผลสำรวจกำลังทำอยู่ กรุณารอให้เสร็จ' });
        if ([...parcelWidthJobs.values()].some(job => job.status === 'running' || job.status === 'cancelling')) {
          return send(res, 409, { error: 'มีงานวิเคราะห์แบบชุดกำลังทำอยู่ กรุณารอให้เสร็จหรือหยุดก่อนนำเข้า' });
        }
        if (activeWrites > 1) return send(res, 409, { error: 'มีงานบันทึกอื่นกำลังทำอยู่ กรุณารอแล้วนำเข้าอีกครั้ง' });
        fieldImportBusy = true; ownsFieldImport = true;
        const body = requestBody(await readBody(req, 64 * 1024 * 1024));
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-discovery-photos-mem') : join(dirname(database), 'field-discovery-photos');
        const assetRoot = join(database === ':memory:' ? dirname(convertedGpkgDir) : dirname(database), 'field-import-assets');
        const result = await importFieldDiscoveries({
          db,
          payload: body.data || body,
          confirmed: body.replaceConfirmed === true || body.confirmed === true,
          photosRoot,
          assetRoot
        });
        return send(res, 200, result);
      }
      if (req.method === 'POST' && path === '/api/field-discoveries/update') {
        const body = requestBody(await readBody(req));
        const id = String(body.id || '').trim();
        const row = db.prepare('SELECT id FROM field_discoveries WHERE id=?').get(id);
        if (!row) return send(res, 404, { error: 'ไม่พบรายการพบใหม่นี้' });
        const pcStatus = String(body.pcStatus || body.pc_status || 'received').trim();
        if (!DISCOVERY_PC_STATUSES.has(pcStatus)) throw Error('สถานะตรวจรับไม่ถูกต้อง');
        const pcNote = String(body.pcNote ?? body.pc_note ?? '').trim();
        db.prepare('UPDATE field_discoveries SET pc_status=?, pc_note=?, updated_at=? WHERE id=?').run(pcStatus, pcNote, new Date().toISOString(), id);
        return send(res, 200, { ok: true, id, pcStatus, pcNote });
      }
      if (req.method === 'GET' && path === '/api/field-discoveries/photos/file') {
        const photoId = Number(url.searchParams.get('id') || 0);
        const wantThumb = url.searchParams.get('thumb') === '1';
        const row = db.prepare('SELECT id, filename, rel_path FROM field_discovery_photos WHERE id=?').get(photoId);
        if (!row) return send(res, 404, { error: 'ไม่พบภาพรายการพบใหม่' });
        const photosRoot = database === ':memory:' ? join(dirname(convertedGpkgDir), 'field-discovery-photos-mem') : join(dirname(database), 'field-discovery-photos');
        const fullPath = resolve(photosRoot, row.rel_path);
        if (!isPathInside(photosRoot, fullPath)) return send(res, 403, { error: 'พาธภาพไม่ถูกต้อง' });
        const target = wantThumb ? fullPath + '.thumb.jpg' : fullPath;
        const buf = await readFile(target).catch(async err => {
          if (wantThumb && err.code === 'ENOENT') return readFile(fullPath);
          throw err;
        });
        const ext = (wantThumb ? 'jpg' : row.filename.split('.').pop() || 'jpg').toLowerCase();
        const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        return res.end(buf);
      }
      if (req.method === 'GET' && path === '/api/field-discoveries/export-geojson') {
        const branch = (url.searchParams.get('branch') || '').trim();
        const safeBranch = branch.replace(/[^a-zA-Z0-9_-]/g, '');
        const includePhone = url.searchParams.get('includePhone') === '1';
        const items = listFieldDiscoveries(db, { branch });
        const fc = exportDiscoveriesGeoJson(items, { includePhone });
        const fname = `field-discoveries${safeBranch ? '-' + safeBranch : ''}.geojson`;
        res.writeHead(200, { 'Content-Type': 'application/geo+json; charset=utf-8', 'Content-Disposition': `attachment; filename="${fname}"`, 'X-Content-Type-Options': 'nosniff' });
        return res.end(JSON.stringify(fc, null, 2));
      }
      if (req.method === 'GET' && path === '/api/field-discoveries/export-csv') {
        const branch = (url.searchParams.get('branch') || '').trim();
        const safeBranch = branch.replace(/[^a-zA-Z0-9_-]/g, '');
        const includePhone = url.searchParams.get('includePhone') === '1';
        const items = listFieldDiscoveries(db, { branch });
        const csv = exportDiscoveriesCsv(items, { includePhone });
        const fname = `field-discoveries${safeBranch ? '-' + safeBranch : ''}.csv`;
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${fname}"`, 'X-Content-Type-Options': 'nosniff' });
        return res.end(csv);
      }
      if (req.method === 'GET' && path === '/api/field-discoveries/export-gpkg') {
        const branch = (url.searchParams.get('branch') || '').trim();
        const safeBranch = branch.replace(/[^a-zA-Z0-9_-]/g, '');
        const includePhone = url.searchParams.get('includePhone') === '1';
        const items = listFieldDiscoveries(db, { branch });
        const buf = buildFieldDiscoveriesGpkg(items, { includePhone });
        const fname = `field-discoveries${safeBranch ? '-' + safeBranch : ''}.gpkg`;
        res.writeHead(200, { 'Content-Type': 'application/geopackage+sqlite3', 'Content-Disposition': `attachment; filename="${fname}"`, 'X-Content-Type-Options': 'nosniff' });
        return res.end(buf);
      }
      if (req.method === 'GET' && path === '/api/unit-exclusions') {
        const province = (url.searchParams.get('province') || '').trim();
        const branch = (url.searchParams.get('branch') || '').trim();
        const rows = db.prepare(`SELECT id, code, name, province_code, branch_code, excluded_from_auto
          FROM units
          WHERE (province_code=? OR ?='')
            AND (branch_code=? OR ?='')
          ORDER BY code, name, id`).all(province, province, branch, branch);
        const excludedCount = rows.reduce((n, r) => n + (Number(r.excluded_from_auto) === 1 ? 1 : 0), 0);
        return send(res, 200, {
          province,
          branch,
          total: rows.length,
          excludedCount,
          includedCount: rows.length - excludedCount,
          units: rows.map(r => ({
            id: r.id,
            code: r.code || '',
            name: r.name || '',
            province_code: r.province_code || '',
            branch_code: r.branch_code || '',
            excluded: Number(r.excluded_from_auto) === 1
          }))
        });
      }
      if (req.method === 'POST' && path === '/api/unit-exclusions') {
        const body = requestBody(await readBody(req));
        const unitIds = Array.isArray(body.unitIds) ? body.unitIds.map(id => String(id || '').trim()).filter(Boolean) : [];
        const excluded = body.excluded ? 1 : 0;
        const clearScope = Boolean(body.clearScope);
        const province = String(body.province || '').trim();
        const branch = String(body.branch || '').trim();
        if (!clearScope && (province || branch)) {
          // A stale tab or a bulk list can hold ids from another branch. Never change
          // exclusions outside the scope that the caller is looking at.
          const inScope = db.prepare(`SELECT 1 FROM units WHERE id=?
            AND (province_code=? OR ?='') AND (branch_code=? OR ?='')`);
          const outside = unitIds.filter(id => !inScope.get(id, province, province, branch, branch));
          if (outside.length) throw Error('มีหน่วยที่ไม่ได้อยู่ในสาขา/จังหวัดที่เลือก ' + outside.length + ' หน่วย กรุณาโหลดรายการใหม่ก่อนแก้ไข');
        }
        const changed = transact(db, () => {
          let count = 0;
          if (clearScope) {
            const info = db.prepare(`UPDATE units SET excluded_from_auto=0
              WHERE (province_code=? OR ?='') AND (branch_code=? OR ?='')`).run(province, province, branch, branch);
            count = info.changes;
          } else {
            const stmt = db.prepare('UPDATE units SET excluded_from_auto=? WHERE id=?');
            for (const id of unitIds) {
              const info = stmt.run(excluded, id);
              count += info.changes;
            }
          }
          return count;
        });
        const summary = db.prepare(`SELECT count(*) AS total,
          sum(CASE WHEN excluded_from_auto=1 THEN 1 ELSE 0 END) AS excludedCount
          FROM units WHERE (province_code=? OR ?='') AND (branch_code=? OR ?='')`)
          .get(province, province, branch, branch);
        const total = Number(summary?.total || 0);
        const excludedCount = Number(summary?.excludedCount || 0);
        return send(res, 200, { ok: true, changed, total, excludedCount, includedCount: total - excludedCount });
      }
      if (req.method === 'GET' && path === '/api/disjoint-units') {
        const search = (url.searchParams.get('q') || '').trim();
        const province = (url.searchParams.get('province') || '').trim();
        const branch = (url.searchParams.get('branch') || '').trim();
        const format = (url.searchParams.get('format') || 'html').toLowerCase();
        const includeExcluded = url.searchParams.get('includeExcluded') === '1';
        const snapMetaByUnit = new Map();
        for (const r of db.prepare(`SELECT unit_id, payload FROM source_snapshots WHERE snapshot_kind='provincial_original' ORDER BY id`).all()) {
          if (snapMetaByUnit.has(r.unit_id)) continue;
          try {
            const f = JSON.parse(r.payload)?.fields || {};
            snapMetaByUnit.set(r.unit_id, {
              street_rn: f.STREET_RN != null && f.STREET_RN !== '' ? String(f.STREET_RN) : '',
              street_value: f.STREET_VALUE ?? f.STREET_VAL ?? ''
            });
          } catch {}
        }
        const units = db.prepare(`SELECT id, code, name, province_code, branch_code, geometry, excluded_from_auto FROM units
          WHERE (instr(lower(code || ' ' || name || ' ' || id), lower(?)) > 0 OR ?='')
            AND (province_code=? OR ?='')
            AND (branch_code=? OR ?='')
          ORDER BY province_code, branch_code, code, name, id`).all(search, search, province, province, branch, branch)
          .map(u => {
            const m = snapMetaByUnit.get(u.id);
            return { ...u, street_rn: m?.street_rn || '', street_value: m?.street_value ?? '' };
          });
        if (format === 'gpkg') {
          const minGapRaw = url.searchParams.get('minGap');
          const minGapM = minGapRaw != null && minGapRaw !== '' && Number.isFinite(Number(minGapRaw)) ? Number(minGapRaw) : 20;
          const includeMediumSpurs = (url.searchParams.get('spurTier') || 'strict') !== 'strict';
          const buf = buildAnomaliesGeoPackage(units, { minGapM, includeMediumSpurs, manualExclusions: true, includeExcluded });
          const tag = (branch || province || 'all').replace(/[^a-zA-Z0-9_-]/g, '_') || 'all';
          res.writeHead(200, {
            'Content-Type': 'application/geopackage+sqlite3',
            'Content-Disposition': `attachment; filename="road-anomalies-${tag}.gpkg"`,
            'Content-Length': buf.length
          });
          return res.end(buf);
        }
        const analysis = analyzeDisjointUnits(units, { manualExclusions: true, includeExcluded });
        if (format === 'json') {
          return send(res, 200, { filters: { search, province, branch, includeExcluded }, ...analysis });
        }
        return send(res, 200, buildDisjointReportHtml({ analysis, filters: { search, province, branch, includeExcluded } }), 'text/html');
      }
      if (req.method === 'GET' && path === '/api/provinces') {
        return send(res, 200, { provinces: db.prepare(`SELECT province_code AS code, count(*) AS unitCount,
          count(DISTINCT NULLIF(branch_code,'')) AS officeCount,
          sum(CASE WHEN province_code_source='branch_prefix' THEN 1 ELSE 0 END) AS inferredCount
          FROM units WHERE province_code GLOB '[0-9][0-9]'
          GROUP BY province_code ORDER BY province_code`).all() });
      }
      if (req.method === 'POST' && path === '/api/units') {
        const body = requestBody(await readBody(req));
        const data = filterOutVillageRoadImports(db, body.data);
        const excluded = (body.data?.features?.length || 0) - (data?.features?.length || 0);
        if (excluded && !data.features.length) return send(res, 201, { added: 0, skipped: 0, excludedVillageRoads: excluded });
        const result = importUnits(db, data, String(body.source || 'GeoJSON นำเข้า'));
        return send(res, 201, excluded ? { ...result, excludedVillageRoads: excluded } : result);
      }
      if (req.method === 'GET' && path === '/api/reference-datasets') {
        return send(res, 200, { datasets: db.prepare(`SELECT id,title,category,provider,version_label,published_date,source_url,
          imported_at,feature_count,note FROM reference_datasets ORDER BY id DESC`).all(),
          trafficDatasets: db.prepare(`SELECT id,provider,data_year,source_url,downloaded_at,record_count FROM traffic_datasets ORDER BY id DESC`).all(),
          drrSurfaceDatasets: db.prepare(`SELECT id,provider,data_year,source_url,downloaded_at,record_count FROM drr_surface_datasets ORDER BY id DESC`).all() });
      }
      if (req.method === 'POST' && path === '/api/reference-datasets') {
        const body = requestBody(await readBody(req));
        let data = body.data;
        if (!data && typeof body.ndjson === 'string') {
          const features = body.ndjson.split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
          data = { type: 'FeatureCollection', features };
        }
        if (!data && typeof body.csv === 'string') {
          const rows = parseCsvRows(body.csv.replace(/^\uFEFF/, ''));
          if (rows.length < 2) throw Error('ไฟล์ CSV ไม่มีแถวข้อมูล');
          const headers = rows[0].map(h => h.trim());
          const lower = headers.map(h => h.toLowerCase());
          const latIdx = lower.findIndex(h => ['lat', 'latitude', 'y', 'ละติจูด'].includes(h) || h.includes('latitude'));
          const lngIdx = lower.findIndex(h => ['lng', 'lon', 'long', 'longitude', 'x', 'ลองจิจูด'].includes(h) || h.includes('longitude'));
          if (latIdx < 0 || lngIdx < 0) throw Error('ไฟล์ CSV ต้องมีคอลัมน์พิกัด lat/latitude/ละติจูด และ lng/lon/longitude/ลองจิจูด');
          const features = [];
          for (const cols of rows.slice(1)) {
            const lat = Number(String(cols[latIdx] ?? '').trim());
            const lng = Number(String(cols[lngIdx] ?? '').trim());
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0 || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
            const properties = {};
            headers.forEach((h, i) => { if (h) properties[h] = String(cols[i] ?? '').trim(); });
            features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties });
          }
          if (!features.length) throw Error('ไม่พบแถวพิกัด WGS84 ที่ใช้งานได้ในไฟล์ CSV');
          data = { type: 'FeatureCollection', features };
        }
        if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw Error('ชั้นอ้างอิงต้องเป็น GeoJSON FeatureCollection, NDJSON หรือ CSV พิกัด');
        if (!String(body.title || '').trim() || !String(body.provider || '').trim()) throw Error('ต้องระบุชื่อชุดข้อมูลและหน่วยงานเจ้าของข้อมูล');
        const sourceUrl = String(body.sourceUrl || '').trim();
        if (!/^https?:\/\/\S+$/i.test(sourceUrl)) throw Error('ต้องระบุ URL แหล่งเผยแพร่ของชุดข้อมูล');
        for (const feature of data.features) if (!feature?.geometry) throw Error('พบรายการชั้นอ้างอิงที่ไม่มี geometry');
        const category = String(body.category || 'other').trim();
        const provinceCode = String(body.provinceCode || '').trim().padStart(2, '0').replace(/^00$/, '');
        if (category === 'land_use' && provinceCode && !/^\d{2}$/.test(provinceCode)) {
          throw Error('รหัสจังหวัดสำหรับชุดข้อมูล LDD ต้องเป็นตัวเลข 2 หลัก');
        }
        const storePayload = category === 'land_use'
          ? JSON.stringify({ type: 'FeatureCollection', features: [] })
          : JSON.stringify(data);
        const contentHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
        const result = transact(db, () => {
          const existing = db.prepare(`SELECT id,feature_count FROM reference_datasets
            WHERE category=? AND source_url=? AND province_code=? AND content_hash=? LIMIT 1`)
            .get(category, sourceUrl, provinceCode, contentHash);
          if (existing) return { id: existing.id, unchanged: true, featureCount: existing.feature_count };
          const inserted = db.prepare(`INSERT INTO reference_datasets(title,category,provider,province_code,version_label,published_date,source_url,imported_at,geojson,feature_count,note,content_hash)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(String(body.title).trim(), category, String(body.provider).trim(),
            provinceCode, String(body.versionLabel || '').trim(), String(body.publishedDate || '').trim(), sourceUrl,
            new Date().toISOString(), storePayload, data.features.length, String(body.note || '').trim(), contentHash);
          const datasetId = Number(inserted.lastInsertRowid);
          if (category === 'zoning') indexZoningFeatures(datasetId, data);
          if (category === 'land_use') indexLandUseFeatures(datasetId, data.features);
          return { id: datasetId, unchanged: false, featureCount: data.features.length };
        });
        return send(res, result.unchanged ? 200 : 201, { ...result, provinceCode });
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/dpt-zoning') {
        const body = requestBody(await readBody(req));
        const explicit = String(body.provinceCode || '').trim();
        const selectedUnit = body.id == null ? null : getUnit(body.id);
        const selectedAttrs = selectedUnit && roadAttributes.get(JSON.stringify([String(selectedUnit.code || '').trim(), String(selectedUnit.name || '').trim()]));
        const provinceCode = explicit || selectedAttrs?.provinceCode || selectedUnit?.province_code;
        if (!/^\d{2}$/.test(provinceCode || '')) throw Error('เลือกหน่วยที่มีรหัสจังหวัด CHANGWAT_C หรือระบุรหัสจังหวัดก่อนโหลดผังเมือง');
        try {
          const download = await downloadDptProvinceZoning(provinceCode);
          const saved = transact(db, () => download.layers.map(layer => {
            const data = { type: 'FeatureCollection', features: layer.features };
            return storeReferenceDataset({ title: `ผังเมือง ${layer.title} จังหวัดรหัส ${download.provinceCode}`, category: 'zoning',
              provider: 'กรมโยธาธิการและผังเมือง', provinceCode: download.provinceCode, sourceUrl: download.service, data,
              note: 'ระบบดาวน์โหลดจาก ArcGIS Service และเก็บสำเนาออฟไลน์' });
          }));
          clearRefError(download.provinceCode, 'zoning');
          return send(res, 201, { provinceCode: download.provinceCode, downloadedAt: download.downloadedAt, saved });
        } catch (error) { return send(res, 502, { error: setRefError(provinceCode, 'zoning', error) }); }
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/drr-support') {
        const body = requestBody(await readBody(req));
        const provinceCode = String(body.provinceCode || '').trim();
        if (!/^\d{2}$/.test(provinceCode)) throw Error('เลือกจังหวัดก่อนโหลดข้อมูลเสริม ทช.');
        const envelope = coverageEnvelope(provinceCode);
        const results = await Promise.allSettled(drrSupportSources.map(source => downloadDrrSupport(source, envelope)));
        const warnings = [];
        const saved = transact(db, () => results.flatMap((result, index) => {
          const source = drrSupportSources[index];
          if (result.status === 'rejected') { warnings.push(`${source.title}: ${result.reason?.message}`); return []; }
          return [storeReferenceDataset({ title: source.title, category: source.category, provider: 'กรมทางหลวงชนบท (ผู้เผยแพร่บริการ)',
            provinceCode, sourceUrl: source.url, data: result.value, versionLabel: 'รุ่นเนื้อหาจากบริการ GIS; ปีสำรวจยังไม่ยืนยัน',
            note: `ขอบเขต ${envelope.join(', ')}; ค่าดิบรอยืนยันนิยาม ไม่ใช้แทนเขตทางอัตโนมัติ` })];
        }));
        return send(res, saved.length ? 201 : 502, { provinceCode, saved, warnings, ...(saved.length ? {} : { error: warnings.join('; ') }) });
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/official-roads') {
        let provinceCode = '';
        try {
          const body = requestBody(await readBody(req));
          const selectedUnit = body.id == null ? null : getUnit(body.id);
          const attrs = selectedUnit && roadAttributes.get(JSON.stringify([String(selectedUnit.code || '').trim(), String(selectedUnit.name || '').trim()]));
          provinceCode = String(body.provinceCode || attrs?.provinceCode || selectedUnit?.province_code || '').trim();
          if (!/^\d{2}$/.test(provinceCode)) throw Error('กรุณาเลือกจังหวัดที่มีรหัสจังหวัดสำหรับโหลดชั้นถนน');
          const envelope = coverageEnvelope(provinceCode);
          // The published layer name carries the data year (…_2568); keep it as the version.
          const dohLayerYear = /_(\d{4})$/.exec(DOHSurfaceLayer)?.[1] || '';
          const [doh, drr] = await Promise.all([downloadDohByBounds(envelope), downloadDrrByBounds(envelope)]);
          const [hierarchyRes, transferRes, aadtRes, junctionRes, medianRes, sidewalkRes, roadsideRes, drainageRes] = await Promise.allSettled([
            downloadDohByBounds(envelope, 0, DOHHierarchyLayer),
            downloadDohByBounds(envelope, 0, DOHTransferLayer),
            downloadDohByBounds(envelope, 0, DOHAadtPointLayer),
            downloadDohByBounds(envelope, 0, DOHJunctionLayer),
            downloadDohByBounds(envelope, 0, DOHMedianLayer),
            downloadDohByBounds(envelope, 0, DOHSidewalkLayer),
            downloadDohByBounds(envelope, 0, DOHRoadsideLayer),
            downloadDohByBounds(envelope, 0, DOHDrainageLayer)
          ]);
          const drrYears = [...new Set((drr.features || []).map(f => String(f.properties?.budget_year ?? '').trim()).filter(Boolean))].sort();
          const hierarchyYear = /_(\d{4})$/.exec(DOHHierarchyLayer)?.[1] || dohLayerYear;
          const transferYear = /_(\d{4})$/.exec(DOHTransferLayer)?.[1] || dohLayerYear;
          const aadtPointYear = /_(\d{4})$/.exec(DOHAadtPointLayer)?.[1] || dohLayerYear;
          const junctionYear = /_(\d{4})$/.exec(DOHJunctionLayer)?.[1] || dohLayerYear;
          const medianYear = /_(\d{4})$/.exec(DOHMedianLayer)?.[1] || dohLayerYear;
          const sidewalkYear = /_(\d{4})$/.exec(DOHSidewalkLayer)?.[1] || dohLayerYear;
          const roadsideYear = /_(\d{4})$/.exec(DOHRoadsideLayer)?.[1] || dohLayerYear;
          const drainageYear = /_(\d{4})$/.exec(DOHDrainageLayer)?.[1] || dohLayerYear;
          const warnings = [];
          const supportResults = await Promise.allSettled(drrSupportSources.map(source => downloadDrrSupport(source, envelope)));
          supportResults.forEach((result, index) => {
            if (result.status === 'rejected') warnings.push(`${drrSupportSources[index].title}: ${result.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          });
          if (hierarchyRes.status === 'rejected') warnings.push(`ลำดับศักดิ์สายทาง ทล.: ${hierarchyRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          if (transferRes.status === 'rejected') warnings.push(`ทางหลวงถ่ายโอน อปท.: ${transferRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          if (aadtRes.status === 'rejected') warnings.push(`จุดนับรถ GPS ทล.: ${aadtRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          if (junctionRes.status === 'rejected') warnings.push(`ทางแยก/จุดตัด ทล.: ${junctionRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          if (medianRes.status === 'rejected') warnings.push(`เกาะกลางถนน ทล.: ${medianRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          if (sidewalkRes.status === 'rejected') warnings.push(`ทางเท้า ทล.: ${sidewalkRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          if (roadsideRes.status === 'rejected') warnings.push(`เขตทางริมถนน ทล.: ${roadsideRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);
          if (drainageRes.status === 'rejected') warnings.push(`ระบายน้ำริมทาง ทล.: ${drainageRes.reason?.message || 'ดาวน์โหลดไม่สำเร็จ'}`);

          const saved = transact(db, () => {
            const list = [
              storeReferenceDataset({ title: 'ชั้นผิวทางและเขตทาง ทล. ในขอบเขตหน่วย', category: 'road_doh', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: doh, note: `ระบบดาวน์โหลดตามขอบเขต ${envelope.join(', ')} เพื่อใช้ออฟไลน์`,
                // The year belongs to the layer the agency publishes, not to the day we
                // downloaded it; recording the download date as the version hid that distinction.
                versionLabel: dohLayerYear ? `บัญชีผิวทาง ทล. ปี ${dohLayerYear}` : '' }),
              storeReferenceDataset({ title: 'โครงข่ายถนน ทช. ในขอบเขตหน่วย', category: 'road_drr', provider: 'กรมทางหลวงชนบท',
                provinceCode, sourceUrl: drrLayer, data: drr, note: `ระบบดาวน์โหลดตามขอบเขต ${envelope.join(', ')} เพื่อใช้ออฟไลน์`,
                versionLabel: drrYears.length ? `โครงข่าย ทช. ปีงบประมาณ ${drrYears.join(', ')}` : '' })
            ];
            if (hierarchyRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นลำดับศักดิ์และบทบาทสายทาง ทล. (HGDS) ในขอบเขตหน่วย', category: 'road_doh_hierarchy', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: hierarchyRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHHierarchyLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: hierarchyYear ? `โครงข่ายลำดับศักดิ์ ทล. ปี ${hierarchyYear}` : ''
              }));
            }
            if (transferRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นทางหลวงถ่ายโอน อปท. (ทถ. ที่บันทึกในระบบ ทล.)', category: 'road_local_transfer', provider: 'กรมทางหลวง / อปท.',
                provinceCode, sourceUrl: dohWfs, data: transferRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHTransferLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: transferYear ? `ทางหลวงถ่ายโอน ปี ${transferYear}` : ''
              }));
            }
            if (aadtRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นพิกัดจุดนับปริมาณจราจรทางการ ทล. (GPS AADT)', category: 'traffic_doh_points', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: aadtRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHAadtPointLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: aadtPointYear ? `จุดนับรถ GPS ทล. ปี ${aadtPointYear}` : ''
              }));
            }
            if (junctionRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นทางแยกและจุดตัดเชื่อมสายทาง ทล. (พร้อมเขตทางแยก)', category: 'road_doh_junctions', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: junctionRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHJunctionLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: junctionYear ? `ทางแยก ทล. ปี ${junctionYear}` : ''
              }));
            }
            if (medianRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นเกาะกลางถนน ทล. (HGDS Medians)', category: 'road_doh_medians', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: medianRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHMedianLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: medianYear ? `เกาะกลางถนน ทล. ปี ${medianYear}` : ''
              }));
            }
            if (sidewalkRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นทางเท้าริมทางหลวง ทล. (HGDS Sidewalks)', category: 'road_doh_sidewalks', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: sidewalkRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHSidewalkLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: sidewalkYear ? `ทางเท้า ทล. ปี ${sidewalkYear}` : ''
              }));
            }
            if (roadsideRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นเขตทางริมถนน ทล. (HGDS Roadside ROW)', category: 'road_doh_roadside', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: roadsideRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHRoadsideLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: roadsideYear ? `เขตทางริมถนน ทล. ปี ${roadsideYear}` : ''
              }));
            }
            if (drainageRes.status === 'fulfilled') {
              list.push(storeReferenceDataset({
                title: 'ชั้นระบบระบายน้ำริมทาง ทล. (HGDS Drainage)', category: 'road_doh_drainage', provider: 'กรมทางหลวง',
                provinceCode, sourceUrl: dohWfs, data: drainageRes.value, note: `ระบบดาวน์โหลดชั้น ${DOHDrainageLayer} ตามขอบเขต ${envelope.join(', ')}`,
                versionLabel: drainageYear ? `ระบายน้ำริมทาง ทล. ปี ${drainageYear}` : ''
              }));
            }
            supportResults.forEach((result, index) => {
              if (result.status !== 'fulfilled') return;
              const source = drrSupportSources[index];
              list.push(storeReferenceDataset({ title: source.title, category: source.category, provider: 'กรมทางหลวงชนบท (ผู้เผยแพร่บริการ)',
                provinceCode, sourceUrl: source.url, data: result.value,
                versionLabel: 'รุ่นเนื้อหาจากบริการ GIS; ปีสำรวจยังไม่ยืนยัน',
                note: `ขอบเขต ${envelope.join(', ')}; ค่าดิบรอยืนยันนิยาม ห้ามใช้ความกว้างสะพานหรือฟิลด์เขตทางที่ยังไม่ยืนยันแทนเขตทางหน่วย` }));
            });
            return list;
          });
          clearRefError(provinceCode, 'roads');
          return send(res, 201, { envelope, downloadedAt: new Date().toISOString(), saved, warnings });
        } catch (error) { return send(res, 502, { error: setRefError(provinceCode, 'roads', error) }); }
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/drr-traffic') {
        try { const out = await updateDrrTraffic(); clearRefError('*', 'trafficDrr'); return send(res, 201, out); }
        catch (error) { return send(res, 502, { error: setRefError('*', 'trafficDrr', error) }); }
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/drr-surface') {
        try { const out = await updateDrrSurface(); clearRefError('*', 'surfaceDrr'); return send(res, 201, out); }
        catch (error) { return send(res, 502, { error: setRefError('*', 'surfaceDrr', error) }); }
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/doh-traffic') {
        try { const out = await updateDohTraffic(); clearRefError('*', 'trafficDoh'); return send(res, 201, out); }
        catch (error) { return send(res, 502, { error: setRefError('*', 'trafficDoh', error) }); }
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/ldd-landuse') {
        const body = requestBody(await readBody(req));
        if (body.provinceCode != null && String(body.provinceCode).trim() !== '34')
          throw Error(`ไฟล์ LDD ที่เตรียมไว้เป็นจังหวัดอุบลราชธานี ไม่ใช่จังหวัดรหัส ${String(body.provinceCode).trim()}`);
        if (body.id != null) {
          const unit = getUnit(body.id);
          const attrs = roadAttributes.get(JSON.stringify([String(unit.code || '').trim(), String(unit.name || '').trim()]));
          const provinceCode = attrs?.provinceCode || unit.province_code;
          if (provinceCode && provinceCode !== '34') throw Error(`ไฟล์ LDD ที่เตรียมไว้เป็นจังหวัดอุบลราชธานี ไม่ใช่จังหวัดรหัส ${provinceCode}`);
        }
        try { return send(res, 201, await importBundledLddLandUse()); }
        catch (error) { return send(res, 502, { error: error.message }); }
      }
      if (req.method === 'POST' && path === '/api/reference-datasets/ldd-province') {
        const body = requestBody(await readBody(req));
        const provinceCode = String(body.provinceCode || '').trim();
        if (!/^\d{2}$/.test(provinceCode)) throw Error('เลือกจังหวัดก่อนโหลด LDD');
        try { const out = await importProvinceLdd(provinceCode); clearRefError(provinceCode, 'landUse'); return send(res, 201, out); }
        catch (error) { return send(res, 502, { error: setRefError(provinceCode, 'landUse', error) }); }
      }
      if (req.method === 'GET' && path === '/api/unit') {
        return send(res, 200, dataFor(getUnit(url.searchParams.get('id'))));
      }
      if (req.method === 'POST' && path === '/api/land-use-assessment') {
        const body = requestBody(await readBody(req));
        const unit = getUnit(body.id);
        const year = assessmentYear(body.year);
        const assessment = body.clearReview
          ? clearAssessmentReview('land_use', unit, year)
          : body.selectedUse !== undefined
            ? confirmLandUseAssessment(unit, year, body)
            : analyseLandUse(unit, year);
        return send(res, 200, { assessment: { ...assessment, evidence: JSON.parse(assessment.evidence) } });
      }
      if (req.method === 'POST' && path === '/api/access-assessment') {
        const body = requestBody(await readBody(req));
        const unit = getUnit(body.id);
        const year = assessmentYear(body.year);
        const assessment = body.clearReview
          ? clearAssessmentReview('access', unit, year)
          : body.selectedType !== undefined
            ? confirmAccessAssessment(unit, year, body)
            : analyseAccess(unit, year);
        return send(res, 200, { assessment: { ...assessment, evidence: JSON.parse(assessment.evidence) } });
      }
      if (req.method === 'GET' && path === '/api/zoning-overlay') {
        return send(res, 200, zoningOverlayFor(getUnit(url.searchParams.get('id'))));
      }
      if (req.method === 'GET' && path === '/api/ldd-overlay') {
        const unit = getUnit(url.searchParams.get('id'));
        const prov = String(unit.province_code || '').trim().padStart(2, '0').replace(/^00$/, '');
        const ds = prov
          ? db.prepare(`SELECT id, title, version_label FROM reference_datasets WHERE category='land_use' AND province_code=? ORDER BY id DESC LIMIT 1`).get(prov)
          : null;
        if (!ds) return send(res, 200, { type: 'FeatureCollection', features: [], available: false, count: 0 });
        const [south, west, north, east] = bounds(unit.geometry, 200);
        const rows = db.prepare(`SELECT source_id, use_code, use_name, class_code, geometry
          FROM land_use_features
          WHERE dataset_id=? AND max_lng>=? AND min_lng<=? AND max_lat>=? AND min_lat<=?
          LIMIT 250`).all(ds.id, west, east, south, north);
        const features = [];
        for (const row of rows) {
          try {
            features.push({
              type: 'Feature',
              id: row.source_id,
              properties: { useCode: row.use_code || '', useName: row.use_name || '', classCode: row.class_code || '' },
              geometry: JSON.parse(row.geometry)
            });
          } catch {}
        }
        return send(res, 200, { type: 'FeatureCollection', available: true, title: ds.title || '', versionLabel: ds.version_label || '', count: features.length, features });
      }
      if (req.method === 'GET' && path === '/api/parcel-overlay') {
        const unit = getUnit(url.searchParams.get('id'));
        const gpkgPath = latestBranchGpkgSync(gpkgDirectory, unit.branch_code);
        if (!gpkgPath) return send(res, 200, { type: 'FeatureCollection', features: [], available: false, truncated: false });
        try {
          const origRow = db.prepare(`SELECT payload FROM source_snapshots WHERE unit_id=? AND snapshot_kind='provincial_original' ORDER BY id LIMIT 1`).get(unit.id);
          const streetRn = origRow ? (JSON.parse(origRow.payload)?.fields?.STREET_RN ?? '') : '';
          const unitBbox = bounds(unit.geometry);
          const bbox = bounds(unit.geometry, 60);
          const { features, truncated, datumShift } = readGpkgParcelsInBbox(gpkgPath, bbox, {
            limit: 1500, unitCode: unit.code || '', streetRn, unitBbox
          });
          return send(res, 200, { type: 'FeatureCollection', features, available: true, truncated, count: features.length, datumShift });
        } catch (error) {
          return send(res, 500, { error: `อ่านชั้นรูปแปลงจาก GPKG ไม่สำเร็จ: ${error.message}` });
        }
      }
      if (req.method === 'POST' && path === '/api/zoning') {
        const unit = getUnit(requestBody(await readBody(req)).id);
        const attrs = roadAttributes.get(JSON.stringify([String(unit.code ?? '').trim(), String(unit.name ?? '').trim()]));
        const provinceCode = attrs?.provinceCode || unit.province_code;
        try {
          let result;
          try {
            if (!/^\d{2}$/.test(provinceCode || '')) throw Error('ไม่มีรหัสจังหวัดสำหรับเรียกบริการผังเมือง');
            result = await loadDptZoning(unit.geometry, provinceCode);
          } catch (onlineErr) {
            result = computeOfflineZoning(unit, provinceCode);
            if (!result) throw onlineErr;
          }
          db.prepare(`INSERT INTO zoning_results(unit_id,geometry_version,result) VALUES(?,?,?)
            ON CONFLICT(unit_id,geometry_version) DO UPDATE SET result=excluded.result`)
            .run(unit.id, unit.geometry_version, JSON.stringify(result));
          db.prepare(`INSERT INTO source_snapshots(unit_id,geometry_version,snapshot_kind,source_title,source_url,captured_at,payload)
            VALUES(?,?,?,?,?,?,?)`).run(unit.id, unit.geometry_version, 'zoning',
            result.offlineFallback ? 'ผังเมืองกรมโยธาธิการและผังเมือง (คำนวณจากสำเนาออฟไลน์)' : 'ผังเมืองกรมโยธาธิการและผังเมือง',
            result.service, result.checkedAt, JSON.stringify(result));
          return send(res, 200, { result, geometryVersion: unit.geometry_version });
        } catch (error) {
          return send(res, 502, { error: error.message });
        }
      }
      if (req.method === 'GET' && path === '/api/export') {
        const data = dataFor(getUnit(url.searchParams.get('id')));
        res.setHeader('Content-Disposition', 'attachment; filename="road-unit-data.json"');
        return send(res, 200, {
          format: 'road-unit-workbench',
          version: 1,
          exportedAt: new Date().toISOString(),
          unitId: data.unit.id,
          geometryVersion: data.unit.geometry_version || 1,
          alignmentStatus: data.unit.alignment_status || 'pending',
          countsStatus: data.countsStatus,
          ...data
        });
      }
      if (req.method === 'POST' && path === '/api/osm') {
        const unit = getUnit(requestBody(await readBody(req)).id);
        await updateOsm(unit);
        return send(res, 200, dataFor(getUnit(unit.id)));
      }
      if (req.method === 'POST' && path === '/api/land-use-pois') {
        const unit = getUnit(requestBody(await readBody(req)).id);
        await updateLandUsePois(unit);
        return send(res, 200, dataFor(getUnit(unit.id)));
      }
      if (req.method === 'POST' && path === '/api/poi-correction') {
        const body = requestBody(await readBody(req));
        savePoiCorrection(body);
        const unit = body.unitId != null ? getUnit(body.unitId) : null;
        return send(res, 200, unit ? dataFor(unit) : { ok: true });
      }
      if (req.method === 'POST' && path === '/api/alignment') {
        const body = requestBody(await readBody(req));
        if (body.rescanOsm && fetching) throw Error('กำลังค้น OSM อยู่ กรุณารอให้เสร็จก่อน');
        const unit = getUnit(body.id);
        updateAlignmentAndGeometry(unit, body);
        const updatedUnit = getUnit(unit.id);
        if (body.rescanOsm) {
          await updateOsm(updatedUnit);
        }
        return send(res, 200, dataFor(getUnit(unit.id)));
      }
      if (req.method === 'POST' && path === '/api/pois') {
        const body = requestBody(await readBody(req));
        const unit = getUnit(body.id);
        const stats = importOfficialPois(unit, body);
        return send(res, 201, { ...dataFor(getUnit(unit.id)), importStats: stats });
      }
      if (req.method === 'POST' && path === '/api/register') {
        const { id, rows } = requestBody(await readBody(req));
        const unit = getUnit(id);
        if (!Array.isArray(rows) || !rows.length) throw Error('ต้องมีข้อมูลทะเบียนอย่างน้อยหนึ่งรายการ');
        transact(db, () => rows.forEach(row => registerRoad(db, unit.id, row)));
        return send(res, 201, dataFor(unit));
      }
      if (req.method === 'POST' && path === '/api/register/import-file') {
        const { id, fileName = '', kind = 'csv', text = '' } = requestBody(await readBody(req));
        const unit = getUnit(id);
        if (typeof text !== 'string' || !text.trim()) throw Error('ไฟล์ว่างเปล่า ไม่มีข้อมูลให้นำเข้า');
        const safeName = String(fileName || 'ไฟล์นำเข้า').trim();
        let entries = [];
        if (kind === 'geojson') {
          const parsedGeojson = JSON.parse(text);
          const scopeUnits = unit.branch_code
            ? db.prepare('SELECT id,code,name,geometry FROM units WHERE branch_code=?').all(unit.branch_code)
            : db.prepare('SELECT id,code,name,geometry FROM units WHERE province_code=?').all(unit.province_code);
          entries = extractLocalRoadRegisterFromGeojson(parsedGeojson, scopeUnits.length ? scopeUnits : [unit], {
            fallbackSource: `LTAX GIS / แนวถนน อปท. (${safeName})`
          });
        } else {
          const rows = parseRegisterCsv(text, `ทะเบียนถนน CSV (${safeName})`);
          if (!rows.length) throw Error('ไม่พบแถวข้อมูลในไฟล์ CSV');
          const norm = s => String(s || '').toLowerCase().replace(/[\s\-_.·()]+/g, '');
          const allUnits = unit.branch_code
            ? db.prepare('SELECT id,code,name FROM units WHERE branch_code=?').all(unit.branch_code)
            : db.prepare('SELECT id,code,name FROM units WHERE province_code=?').all(unit.province_code);
          const byId = new Map(allUnits.map(u => [String(u.id), u.id]));
          const unmatched = [];
          for (const [index, row] of rows.entries()) {
            const requestedId = String(row.unitId ?? row.unit_id ?? row.id ?? '').trim();
            const codeKey = norm(row.unitCode || row.unit_code || row.STREET_COD || row['รหัสหน่วย'] || '');
            const nameKey = norm(row.segment || row.ROAD_NAME || row.STREET_NAM || row['ชื่อถนน'] || row['ชื่อสายทาง'] || '');
            const candidates = requestedId ? [byId.get(requestedId)].filter(Boolean)
              : codeKey ? allUnits.filter(u => norm(u.code) === codeKey).map(u => u.id)
              : nameKey.length >= 3 ? allUnits.filter(u => norm(u.name) === nameKey).map(u => u.id) : [];
            if (candidates.length !== 1) {
              unmatched.push({ row: index + 2, reason: candidates.length ? 'พบหลายหน่วยที่ตรงกัน' : 'ไม่พบหน่วยที่ตรงกัน' });
              continue;
            }
            entries.push({ unitId: candidates[0], row });
          }
          if (unmatched.length) throw Error(`ทะเบียน CSV มี ${unmatched.length} แถวที่จับคู่หน่วยไม่ได้หรือกำกวม (แถว ${unmatched.slice(0, 10).map(x => x.row).join(', ')}) กรุณาระบุรหัสหน่วยหรือ ID ให้ตรงก่อนนำเข้า`);
        }
        if (!entries.length) throw Error('ไม่พบรายการที่จับคู่กับหน่วยถนนและมีข้อมูลผิวทาง/ผิวจราจร/เขตทาง');
        transact(db, () => entries.forEach(item => registerRoad(db, item.unitId, item.row)));
        const matchedUnits = new Set(entries.map(e => e.unitId)).size;
        return send(res, 201, { ...dataFor(unit), importStats: { mode: kind, insertedRows: entries.length, matchedUnits } });
      }
      send(res, 404, { error: 'ไม่พบหน้านี้' });
    } catch (error) {
      if (!res.headersSent) send(res, error.statusCode || 400, { error: error.message });
      else try { res.end(); } catch {}
    } finally {
      if(ownsFieldImport)fieldImportBusy=false;
      if (releaseWrite) releaseWrite();
    }
  });
  // Closing twice (a second server.close(), or a future SIGINT handler) threw
  // "database is not open" out of the 'close' event.
  let databaseClosed = false;
  server.on('close', () => {
    if (databaseClosed) return;
    databaseClosed = true;
    try { if (database !== ':memory:') db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
    try { db.close(); } catch { /* already closed */ }
  });
  return server;
}

const localUrl = 'http://127.0.0.1:8090/';

function openInBrowser() {
  if (process.platform !== 'win32' || !process.argv.includes('--open')) return;
  execFile('cmd.exe', ['/d', '/c', 'start "" ' + localUrl], { windowsVerbatimArguments: true, windowsHide: true }, error => {
    if (error) console.error('Could not open the browser. Open ' + localUrl + ' manually.');
  });
}

async function isWorkbenchRunning() {
  const signal = AbortSignal.timeout(2500);
  try {
    const response = await fetch(localUrl + 'api/health', { signal, redirect: 'error' });
    if (response.ok) return (await response.json()).app === 'road-data-workbench';
    if (response.status !== 404) return false;
    const page = await fetch(localUrl, { signal, redirect: 'error' });
    return page.ok && (await page.text()).includes('<title>ฐานข้อมูลประกอบหน่วยที่ดิน</title>');
  } catch {
    return false;
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase()) {
  const data = new URL('data/', import.meta.url);
  await mkdir(data, { recursive: true });
  const server = await createWorkbench({ database: fileURLToPath(new URL('road-data.sqlite', data)) });
  server.on('error', async error => {
    try {
      if (error.code === 'EADDRINUSE' && await isWorkbenchRunning()) {
        try {
          const response = await fetch(localUrl + 'api/health', { signal: AbortSignal.timeout(2500) });
          if (response.ok && (await response.json()).build === serverBuild) {
            console.log('Road Data is already running at ' + localUrl);
            openInBrowser();
            return;
          }
        } catch { /* A running older server may not expose this endpoint. */ }
        console.error('เซิร์ฟเวอร์ 8090 ที่เปิดอยู่เป็นรุ่นเก่า กรุณาปิดหน้าต่างเซิร์ฟเวอร์เดิม แล้วกด Start-Road-Data.cmd ใหม่');
        process.exitCode = 1;
        return;
      }
      console.error(error.code === 'EADDRINUSE'
        ? 'Port 8090 is already in use by another service.'
        : 'Could not start Road Data: ' + error.message);
      process.exitCode = 1;
    } catch (err) {
      console.error('Server error handler failed:', err?.message || err);
      process.exitCode = 1;
    }
  });
  server.listen(8090, '127.0.0.1', () => {
    console.log('Road Data is running at ' + localUrl);
    openInBrowser();
  });
  const gracefulClose = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', gracefulClose);
  process.on('SIGTERM', gracefulClose);
}
