import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { basename } from 'node:path';
import { assessmentYear } from './assessment-year.mjs';
import { bounds, pointInUnit, polygons } from './geo.mjs';
import { decodeGpkgBlob } from './gpkg-writer.mjs';
import { createAreaComparison } from './zoning.mjs';
import { commonAreaPercent, fieldsForVillageFactor, villageFactorProgress, villageFactors } from './village-factor-fields.mjs';

export function createVillageTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS village_units(
      id TEXT PRIMARY KEY, branch_code TEXT NOT NULL, source_fid INTEGER NOT NULL,
      code TEXT NOT NULL, name TEXT NOT NULL, source_ref TEXT NOT NULL, geometry TEXT NOT NULL, source TEXT NOT NULL,
      UNIQUE(branch_code, source, source_fid)
    );
    CREATE TABLE IF NOT EXISTS village_road_links(
      village_id TEXT NOT NULL REFERENCES village_units(id), road_id TEXT NOT NULL,
      code TEXT NOT NULL, name TEXT NOT NULL, geometry TEXT NOT NULL,
      overlap REAL NOT NULL, internal INTEGER NOT NULL CHECK(internal IN (0,1)),
      basis TEXT NOT NULL,
      PRIMARY KEY(village_id, road_id)
    );
    CREATE TABLE IF NOT EXISTS village_surveys(
      id INTEGER PRIMARY KEY AUTOINCREMENT, village_id TEXT NOT NULL REFERENCES village_units(id),
      assessment_year TEXT NOT NULL, surveyed_on TEXT NOT NULL, reviewer TEXT NOT NULL,
      note TEXT NOT NULL, recorded_at TEXT NOT NULL, factors TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS village_surveys_lookup
      ON village_surveys(village_id, assessment_year, id DESC);
  `);
}

export function readConvertedVillages(path, branch) {
  const gpkg = new DatabaseSync(path, { readOnly: true });
  try {
    const geometryColumn = gpkg.prepare("SELECT column_name,srs_id FROM gpkg_geometry_columns WHERE table_name='block_fix'").get();
    if (!geometryColumn) return [];
    if (geometryColumn.srs_id !== 4326) throw Error('ชั้น block_fix ต้องเป็น EPSG:4326');
    const getText = (row, keys) => keys.map(key => String(row[key] ?? '').trim()).find(Boolean) || '';
    return gpkg.prepare('SELECT rowid AS __village_fid, * FROM block_fix ORDER BY rowid').all().map(row => {
      const fields = Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toUpperCase(), value]));
      const fid = row.__village_fid;
      if (getText(fields, ['BRANCH_CODE', 'BRANCH_COD']) !== branch) {
        throw Error(`พบ BLOCK_FIX แถว ${fid} ที่รหัสสำนักงานไม่ตรงกับ ${branch}`);
      }
      const geometry = decodeGpkgBlob(row[geometryColumn.column_name]);
      if (!geometry) throw Error(`BLOCK_FIX แถว ${fid} ไม่มีรูปขอบเขต Polygon ที่อ่านได้`);
      const bbox = bounds(geometry);
      return {
        id: randomUUID(), branch, fid, source: basename(path), geometry, bbox,
        code: getText(fields, ['BLOCK_CODE', 'BLOCK_COD', 'STREET_CODE', 'STREET_COD', 'BLOCK_NO']),
        name: getText(fields, ['BLOCK_NAME', 'BLOCK_NAM', 'STREET_NAME', 'STREET_NAM', 'VILLAGE_NAME', 'PROJECT_NAME', 'MUBAN_NAME', 'NAME']),
        sourceRef: getText(fields, ['BLOCK_FIX_RN', 'BLOCK_ID', 'BLOCK_RN'])
      };
    });
  } finally {
    gpkg.close();
  }
}

function normalizedLabel(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50))
    .replace(/(?<=\d)[\s\p{P}]+(?=\d)/gu, '\u001f')
    .replace(/[\s\p{P}\u200B-\u200D\uFEFF]+/gu, '')
    .replace(/^(?:ถนน(?:ภายใน)?(?:โครงการ)?(?:หมู่บ้าน(?:จัดสรร)?)?|โครงการ(?:หมู่บ้าน(?:จัดสรร)?)?|หมู่บ้าน(?:จัดสรร)?)/u, '');
}

const nameSegmenter = new Intl.Segmenter('th', { granularity: 'grapheme' });

function similarLabel(left, right) {
  if (!left || !right) return false;
  // Keep project and phase numbers significant, including Thai numerals.
  if ((left.match(/\d+/g) || []).join('/') !== (right.match(/\d+/g) || []).join('/')) return false;
  const phase = value => value.match(/(?:เฟส|ระยะ|phase|ตอน)([a-z]|\d+)/u)?.[1] ?? '';
  if (phase(left) !== phase(right)) return false;
  let a = Array.from(nameSegmenter.segment(left), item => item.segment);
  let b = Array.from(nameSegmenter.segment(right), item => item.segment);
  if (a.length > b.length) [a, b] = [b, a];
  if (a.length < 8 || b.length - a.length > 1) return false;
  const difference = a.findIndex((letter, index) => letter !== b[index]);
  if (difference < 0) return b.length === a.length + 1;
  const offset = b.length - a.length;
  return a.slice(difference + (offset ? 0 : 1)).every((letter, index) =>
    letter === b[difference + index + 1]);
}

// Return one point on the polygon surface. A horizontal scanline is placed
// between vertex levels around the bounding-box centre. Its widest interior
// span gives a point inside a polygon, including concave outlines and holes.
export function roadInsidePoint(geometry) {
  let selected = null;
  let widest = -Infinity;
  for (const part of polygons(geometry)) {
    const levels = [...new Set(part.flatMap(ring => ring.map(point => point[1])))].sort((a, b) => a - b);
    if (levels.length < 2) continue;
    const middle = (levels[0] + levels[levels.length - 1]) / 2;
    const lower = levels.filter(y => y <= middle).at(-1);
    const upper = levels.find(y => y > middle);
    if (upper == null) continue;
    const y = (lower + upper) / 2;
    const crossings = [];
    for (const ring of part) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1], b = ring[i];
        if ((a[1] > y) === (b[1] > y)) continue;
        crossings.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 1; i < crossings.length; i += 2) {
      const width = crossings[i] - crossings[i - 1];
      const point = [(crossings[i] + crossings[i - 1]) / 2, y];
      if (width > widest && pointInUnit(...point, geometry)) {
        selected = point;
        widest = width;
      }
    }
  }
  return selected;
}

function assessVillageRoad(feature, villages) {
  if (!villages.length) return { internal: null, context: [] };
  const { geometry, properties: p = {} } = feature;
  const [s, w, n, e] = bounds(geometry);
  const nearby = villages.filter(({ bbox: [bs, bw, bn, be] }) => bs < n && bw < e && bn > s && be > w);
  if (!nearby.length) return { internal: null, context: [] };
  const compare = createAreaComparison(geometry);
  const point = roadInsidePoint(geometry);
  const name = normalizedLabel(p.STREET_NAME ?? p.STREET_NAM ?? p.name);
  const context = [];
  for (const village of nearby) {
    const share = compare.overlapGeometry(village.geometry) / compare.area;
    if (share <= 1e-9) continue;
    const villageName = normalizedLabel(village.name);
    const sameName = !!name && name === villageName;
    const nearName = !sameName && similarLabel(name, villageName);
    const inside = point && pointInUnit(...point, village.geometry);
    context.push({ village, share, roadName: name, sameName, nearName,
      basis: inside ? 'name_review' : 'inside_point_outside', insidePoint: point, inside });
  }
  const exact = context.filter(match => match.inside && match.sameName);
  const candidates = exact.length ? exact : context.filter(match => match.inside && match.nearName);
  if (candidates.length === 1) {
    return { internal: { ...candidates[0], basis: candidates[0].sameName ? 'inside_point' : 'inside_point_similar' }, context: [] };
  }
  return { internal: null, context: context.map(match => ({
    ...match, basis: candidates.length > 1 ? 'ambiguous' : match.basis
  })) };
}

function hasNameEvidence(match) {
  return ['inside_point', 'inside_point_similar'].includes(match.basis);
}

export function splitVillageRoads(road, villages) {
  const ordinary = [];
  const links = [];
  let internalCount = 0;
  let boundaryCount = 0;
  const classified = road.features.map(feature => ({ feature, ...assessVillageRoad(feature, villages) }));
  const villageNames = new Map();
  for (const { internal } of classified) {
    if (!internal) continue;
    const id = internal.village.id;
    if (!villageNames.has(id)) villageNames.set(id, { corroborated: new Set(), candidates: new Set() });
    const group = villageNames.get(id);
    group.candidates.add(internal.roadName);
    if (hasNameEvidence(internal)) group.corroborated.add(internal.roadName);
  }
  for (const { feature, internal, context } of classified) {
    const group = internal && villageNames.get(internal.village.id);
    const supported = internal && (hasNameEvidence(internal) ||
      (group.corroborated.size ? group.corroborated.has(internal.roadName) : group.candidates.size === 1));
    if (supported) {
      links.push({ ...internal, feature, internal: true });
      internalCount++;
    } else {
      ordinary.push(feature);
      const pending = internal ? [{ ...internal, basis: 'competing_names' }] : context;
      links.push(...pending.map(match => ({ ...match, feature, internal: false })));
      if (pending.length) boundaryCount++;
    }
  }
  return { ordinary: { ...road, features: ordinary }, links, internalCount, boundaryCount };
}

export function storeConvertedVillages(db, villages, links) {
  const insert = db.prepare('INSERT INTO village_units VALUES (?,?,?,?,?,?,?,?)');
  const insertRoad = db.prepare('INSERT INTO village_road_links VALUES (?,?,?,?,?,?,?,?)');
  for (const village of villages) {
    const { id, branch, fid, code, name, sourceRef, geometry, source } = village;
    insert.run(id, branch, fid, code, name, sourceRef, JSON.stringify(geometry), source);
  }
  for (const { village, feature, share, internal, basis } of links) {
    const p = feature.properties;
    insertRoad.run(village.id, feature.id, String(p.STREET_CODE ?? p.STREET_COD ?? ''),
      String(p.STREET_NAME ?? p.STREET_NAM ?? ''), JSON.stringify(feature.geometry), share, Number(internal), basis);
  }
}

export function filterOutVillageRoadImports(db, data) {
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) return data;
  const villages = db.prepare('SELECT id,branch_code,name,geometry FROM village_units').all().map(row => {
    const geometry = JSON.parse(row.geometry);
    return { id: row.id, branch: row.branch_code, name: row.name, geometry, bbox: bounds(geometry), roadNames: new Set() };
  });
  if (!villages.length) return data;
  const assignedRoad = db.prepare(`
    SELECT 1 FROM village_road_links r
    JOIN village_units v ON v.id=r.village_id
    WHERE r.road_id=? AND r.internal=1 AND v.branch_code=?
  `);
  const byId = new Map(villages.map(village => [village.id, village]));
  for (const row of db.prepare('SELECT village_id,name FROM village_road_links WHERE internal=1').iterate()) {
    byId.get(row.village_id)?.roadNames.add(normalizedLabel(row.name));
  }
  return { ...data, features: data.features.filter(feature => {
    const p = feature?.properties ?? {};
    const branch = String(p.BRANCH_COD ?? p.BRANCH_CODE ?? p.branch_code ?? '').trim();
    if (feature.id != null && assignedRoad.get(String(feature.id), branch)) return false;
    // Preserve malformed features for the regular unit importer to validate.
    try {
      const candidate = assessVillageRoad(feature, villages.filter(v => v.branch === branch)).internal;
      return !candidate || (!hasNameEvidence(candidate) && !candidate.village.roadNames.has(candidate.roadName));
    } catch {
      return true;
    }
  }) };
}

function formatSurvey(row) {
  if (!row) return null;
  const factors = JSON.parse(row.factors);
  return { ...row, factors, commonAreaPercent: commonAreaPercent(factors), filled: villageFactorProgress(factors) };
}

export function listVillageUnits(db, year) {
  const rows = db.prepare(`
    SELECT v.id,v.branch_code,v.source_fid,v.code,v.name,v.source_ref,
           s.surveyed_on,s.factors,
           (SELECT COUNT(*) FROM village_road_links r WHERE r.village_id=v.id AND r.internal=1) AS internal_roads
           ,(SELECT COUNT(*) FROM village_road_links r WHERE r.village_id=v.id AND r.internal=0) AS pending_roads
    FROM village_units v
    LEFT JOIN village_surveys s ON s.id=(
      SELECT id FROM village_surveys WHERE village_id=v.id AND assessment_year=? ORDER BY id DESC LIMIT 1
    )
    ORDER BY v.branch_code,v.name,v.code,v.source_fid
  `).all(year);
  return rows.map(({ factors, ...row }) => ({ ...row, filled: factors ? villageFactorProgress(JSON.parse(factors)) : 0 }));
}

export function villageDetails(db, id, year) {
  const row = db.prepare('SELECT * FROM village_units WHERE id=?').get(id);
  if (!row) return null;
  const surveys = db.prepare(`
    SELECT * FROM village_surveys WHERE village_id=? ORDER BY assessment_year DESC,id DESC
  `).all(id).map(formatSurvey);
  const roads = db.prepare(`
    SELECT * FROM village_road_links WHERE village_id=? ORDER BY internal DESC,name,road_id
  `).all(id).map(road => ({ ...road, geometry: JSON.parse(road.geometry) }));
  return { unit: { ...row, geometry: JSON.parse(row.geometry) }, roads,
    current: surveys.find(survey => survey.assessment_year === year) ?? null, history: surveys };
}

function textValue(value, label, max) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) throw Error(`${label} ต้องเป็นข้อความไม่เกิน ${max} ตัวอักษร`);
  return value.trim();
}

export function saveVillageSurvey(db, body) {
  const id = String(body.id ?? '');
  if (!db.prepare('SELECT 1 FROM village_units WHERE id=?').get(id)) throw Error('ไม่พบหน่วยหมู่บ้านในโครงการปัจจุบัน');
  const year = assessmentYear(body.year);
  const previous = db.prepare('SELECT id FROM village_surveys WHERE village_id=? AND assessment_year=? ORDER BY id DESC LIMIT 1').get(id, year);
  if (body.revision !== (previous?.id ?? 0)) throw Error('มีการบันทึกรุ่นใหม่ กรุณาโหลดข้อมูลล่าสุดก่อนแก้ไข');
  const surveyedOn = textValue(body.surveyedOn, 'วันที่สำรวจ', 10);
  const date = new Date(surveyedOn + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(surveyedOn) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== surveyedOn) throw Error('กรุณาระบุวันที่สำรวจที่ถูกต้อง');
  const reviewer = textValue(body.reviewer, 'ผู้สำรวจหรือผู้บันทึก', 160);
  if (!reviewer) throw Error('กรุณาระบุชื่อผู้สำรวจหรือผู้บันทึก');
  const input = body.factors;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('กรุณาระบุค่าปัจจัยหมู่บ้าน');
  const factors = {};
  for (const factor of villageFactors) {
    for (const field of fieldsForVillageFactor(factor)) {
      const raw = input[field.key];
      if (raw == null || raw === '') continue;
      if (field.min != null) {
        if (!['string', 'number'].includes(typeof raw) || String(raw).trim() === '' || !Number.isFinite(Number(raw)) ||
          Number(raw) < field.min || (field.positive && Number(raw) <= 0) || (field.max != null && Number(raw) > field.max)) {
          throw Error(`ค่าของ “${field.label}” อยู่นอกช่วงที่รับได้`);
        }
        factors[field.key] = Number(raw);
      } else {
        const value = textValue(raw, field.label, 2000);
        if (value && field.options && !field.options.includes(value)) throw Error(`ค่าของ “${field.label}” ไม่อยู่ในรายการ`);
        if (value) factors[field.key] = value;
      }
    }
  }
  if (factors.projectArea != null && factors.soldArea != null && commonAreaPercent(factors) === null) {
    throw Error('พื้นที่รวมแปลงจำหน่ายต้องไม่เกินพื้นที่โครงการในเฟสเดียวกัน');
  }
  const note = textValue(body.note, 'หมายเหตุ', 4000);
  const row = db.prepare(`
    INSERT INTO village_surveys(village_id,assessment_year,surveyed_on,reviewer,note,recorded_at,factors)
    VALUES(?,?,?,?,?,?,?) RETURNING *
  `).get(id, year, surveyedOn, reviewer, note, new Date().toISOString(), JSON.stringify(factors));
  return formatSurvey(row);
}
