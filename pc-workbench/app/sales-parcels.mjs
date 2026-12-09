import { inflateRawSync } from 'node:zlib';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decodeGpkgBlob } from './gpkg-writer.mjs';
import { bounds } from './geo.mjs';

const ROMAN_TO_NUM = { I: '1', II: '2', III: '3', IV: '4', V: '5', VI: '6', VII: '7', VIII: '8', IX: '9', X: '10' };
const NUM_TO_ROMAN = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV' };
const MAX_XLSX_BYTES = 64 * 1024 * 1024;
const MAX_XML_BYTES = 128 * 1024 * 1024;
const MAX_TOTAL_XML_BYTES = 192 * 1024 * 1024;
const MAX_SHEET_ROWS = 250000;

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function readZipEntries(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes.length > MAX_XLSX_BYTES) throw Error('ไฟล์ Excel ต้องมีขนาดไม่เกิน 64 MB');
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw Error('ไฟล์ Excel (.xlsx) ไม่ถูกต้องหรือไม่ใช่รูปแบบ ZIP');
  const cdCount = bytes.readUInt16LE(eocd + 10);
  if (cdCount > 2048) throw Error('ไฟล์ Excel มีรายการภายในมากเกินกำหนด');
  let expandedBytes = 0;
  let off = bytes.readUInt32LE(eocd + 16);
  const map = new Map();
  for (let i = 0; i < cdCount; i++) {
    if (off + 46 > bytes.length || bytes.readUInt32LE(off) !== 0x02014b50) throw Error('สารบัญ ZIP ในไฟล์ Excel เสีย');
    const method = bytes.readUInt16LE(off + 10);
    const compSize = bytes.readUInt32LE(off + 20);
    const plainSize = bytes.readUInt32LE(off + 24);
    if (plainSize > MAX_XML_BYTES) throw Error('ข้อมูลภายใน Excel ใหญ่เกินกำหนดหลังคลายบีบอัด');
    const nameLen = bytes.readUInt16LE(off + 28);
    const extraLen = bytes.readUInt16LE(off + 30);
    const commLen = bytes.readUInt16LE(off + 32);
    const localOff = bytes.readUInt32LE(off + 42);
    const name = bytes.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    off += 46 + nameLen + extraLen + commLen;
    if (off > bytes.length || map.has(name)) throw Error('สารบัญ Excel เสียหรือมีชื่อไฟล์ซ้ำ');
    if (localOff + 30 > bytes.length || bytes.readUInt32LE(localOff) !== 0x04034b50) throw Error('ส่วนหัว ZIP ในไฟล์ Excel เสีย');
    const lNameLen = bytes.readUInt16LE(localOff + 26);
    const lExtraLen = bytes.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > bytes.length) throw Error('ข้อมูล ZIP ในไฟล์ Excel ไม่ครบ');
    const raw = bytes.subarray(dataStart, dataStart + compSize);
    let cached;
    map.set(name, () => {
      if (cached) return cached;
      const budget = Math.min(MAX_XML_BYTES, MAX_TOTAL_XML_BYTES - expandedBytes);
      if (budget <= 0 || plainSize > budget) throw Error('ข้อมูล Excel รวมใหญ่เกินกำหนดหลังคลายบีบอัด');
      let decoded;
      if (method === 0) decoded = raw;
      else if (method === 8) {
        try { decoded = inflateRawSync(raw, { maxOutputLength: budget }); }
        catch { throw Error('คลายบีบอัด Excel ไม่สำเร็จหรือข้อมูลใหญ่เกินกำหนด'); }
      } else throw Error(`ไม่รองรับวิธีบีบอัด ZIP ในไฟล์ Excel (method ${method})`);
      if (decoded.length > budget || decoded.length !== plainSize) throw Error('ขนาดข้อมูล Excel ไม่ตรงสารบัญหรือใหญ่เกินกำหนด');
      expandedBytes += decoded.length;
      cached = decoded;
      return cached;
    });
  }
  return map;
}

export function parseXlsxBuffer(buf) {
  const entries = readZipEntries(buf);
  const sharedStrings = [];
  if (entries.has('xl/sharedStrings.xml')) {
    const sstXml = entries.get('xl/sharedStrings.xml')().toString('utf8');
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(sstXml))) {
      let text = '';
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(m[1]))) text += decodeXmlEntities(tm[1]);
      sharedStrings.push(text);
    }
  }
  const sheetName = [...entries.keys()]
    .filter(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0))[0];
  if (!sheetName) throw Error('ไม่พบแผ่นงาน (worksheet) ในไฟล์ Excel');
  const sheetXml = entries.get(sheetName)().toString('utf8');

  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
  let rm;
  while ((rm = rowRe.exec(sheetXml))) {
    if (rows.length >= MAX_SHEET_ROWS) throw Error('ไฟล์ Excel มีแถวมากเกิน 250,000 แถว กรุณาแบ่งไฟล์');
    const rowObj = {};
    let cm;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1];
      const body = cm[2];
      const refM = /\br="([A-Z]+)\d+"/i.exec(attrs);
      if (!refM) continue;
      const col = refM[1].toUpperCase();
      const typeM = /\bt="([^"]+)"/i.exec(attrs);
      const t = typeM ? typeM[1] : '';
      let val = '';
      if (t === 'inlineStr') {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(body))) val += decodeXmlEntities(tm[1]);
      } else {
        const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body);
        if (vm) {
          const raw = decodeXmlEntities(vm[1]);
          val = (t === 's' && /^\d+$/.test(raw)) ? (sharedStrings[Number(raw)] ?? '') : raw;
        }
      }
      rowObj[col] = val.trim();
    }
    if (Object.keys(rowObj).length) rows.push(rowObj);
  }
  if (!rows.length) return [];
  const headerMap = {};
  for (const [col, name] of Object.entries(rows[0])) {
    if (name) headerMap[col] = name.trim();
  }
  const records = [];
  for (let i = 1; i < rows.length; i++) {
    const rec = {};
    for (const [col, name] of Object.entries(headerMap)) {
      rec[name] = rows[i][col] ?? '';
    }
    records.push(rec);
  }
  return records;
}

function getField(rec, ...names) {
  for (const n of names) {
    if (Object.hasOwn(rec, n) && rec[n] !== undefined) return rec[n];
  }
  const lower = Object.fromEntries(Object.entries(rec).map(([k, v]) => [k.toLowerCase(), v]));
  for (const n of names) {
    const hit = lower[n.toLowerCase()];
    if (hit !== undefined) return hit;
  }
  return '';
}

export function normalizeUtmPart2(value, preferRoman = false) {
  const s = String(value ?? '').trim().toUpperCase();
  if (!s) return '';
  if (preferRoman) {
    if (ROMAN_TO_NUM[s]) return s;
    const n = Number(s);
    if (Number.isInteger(n) && NUM_TO_ROMAN[String(n)]) return NUM_TO_ROMAN[String(n)];
    return s;
  }
  if (ROMAN_TO_NUM[s]) return ROMAN_TO_NUM[s];
  const n = Number(s);
  return Number.isFinite(n) ? String(Math.trunc(n)) : s;
}

export function buildParcelUtmKey({ u1, u2, u3, u4, scale, landNo }, { preferRomanUtm2 = false } = {}) {
  const s1 = String(u1 ?? '').trim();
  const s2 = normalizeUtmPart2(u2, preferRomanUtm2);
  const s3 = String(u3 ?? '').trim();
  let s4 = String(u4 ?? '').trim();
  if (/^\d+$/.test(s4)) s4 = s4.padStart(2, '0');
  const scNum = Number(String(scale ?? '').trim());
  const ssc = Number.isFinite(scNum) && scNum > 0 ? String(Math.trunc(scNum)) : String(scale ?? '').trim();
  const lnNum = Number(String(landNo ?? '').trim());
  const sln = Number.isFinite(lnNum) && lnNum > 0 ? String(Math.trunc(lnNum)) : String(landNo ?? '').trim();
  if (!s1 || !s2 || !s3 || !s4 || !ssc || !sln) return null;
  return {
    key: `${s1}_${s2}_${s3}_${s4}_${ssc}_${sln}`,
    utmmap1: s1, utmmap2: s2, utmmap3: s3, utmmap4: s4, utmscale: ssc, landNo: sln
  };
}

export function parseRegDateToMs(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return { ms: -Infinity, iso: '', yearBe: '' };
  // Excel serial date number (e.g. 45292)
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const serial = Number(s);
    const ms = Math.round((serial - 25569) * 86400 * 1000);
    const d = new Date(ms);
    if (Number.isFinite(d.getTime())) {
      const y = d.getUTCFullYear();
      const iso = `${y}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      return { ms, iso, yearBe: String(y + 543) };
    }
  }
  // DD/MM/YYYY or DD-MM-YYYY (CE or Buddhist Era > 2400)
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (dmy) {
    const day = Number(dmy[1]), mon = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year > 2400) year -= 543;
    const ms = Date.UTC(year, mon - 1, day);
    if (Number.isFinite(ms) && new Date(ms).getUTCMonth() === mon - 1 && new Date(ms).getUTCDate() === day) {
      const iso = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { ms, iso, yearBe: String(year + 543) };
    }
    return { ms: -Infinity, iso: '', yearBe: '' };
  }
  // YYYY-MM-DD
  const ymd = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s);
  if (ymd) {
    let year = Number(ymd[1]);
    if (year > 2400) year -= 543;
    const mon = Number(ymd[2]), day = Number(ymd[3]);
    const ms = Date.UTC(year, mon - 1, day);
    if (Number.isFinite(ms) && new Date(ms).getUTCMonth() === mon - 1 && new Date(ms).getUTCDate() === day) {
      const iso = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { ms, iso, yearBe: String(year + 543) };
    }
    return { ms: -Infinity, iso: '', yearBe: '' };
  }
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) {
    const d = new Date(parsed);
    const y = d.getUTCFullYear();
    return { ms: parsed, iso: d.toISOString().slice(0, 10), yearBe: String(y + 543) };
  }
  return { ms: -Infinity, iso: '', yearBe: '' };
}

function toNumOrNull(val) {
  const s = String(val ?? '').replace(/,/g, '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function cleanSalesExcelRecords(rawRecords, { preferRomanUtm2 = false } = {}) {
  const totalRows = rawRecords.length;
  let regCodeKhRows = 0;
  let eligibleRows = 0;
  let skippedBlankKey = 0;
  let duplicateReplaced = 0;
  const byKey = new Map();

  for (let idx = 0; idx < rawRecords.length; idx++) {
    const r = rawRecords[idx];
    const regCode = String(getField(r, 'Reg_code')).trim();
    if (regCode !== 'ข') continue;
    regCodeKhRows++;
    const numReg = Number(String(getField(r, 'Num_reg')).trim());
    if (numReg !== 1) continue;
    eligibleRows++;

    const keyObj = buildParcelUtmKey({
      u1: getField(r, 'Utm_code'),
      u2: getField(r, 'Utm_no_p'),
      u3: getField(r, 'Utm_no'),
      u4: getField(r, 'Utm_page'),
      scale: getField(r, 'Utm_ratio'),
      landNo: getField(r, 'Utm_landno')
    }, { preferRomanUtm2 });
    if (!keyObj) { skippedBlankKey++; continue; }

    const rawRegDate = String(getField(r, 'Reg_date')).trim();
    const dt = parseRegDateToMs(rawRegDate);
    const orderNo = toNumOrNull(getField(r, 'Order_no')) ?? 0;

    const nwahBase = toNumOrNull(getField(r, 'Nwah')) ?? 0;
    const dremain = toNumOrNull(getField(r, 'Dremain')) ?? 0;
    const nwahTotal = Number((nwahBase + dremain).toFixed(2));

    const item = {
      ...keyObj,
      branchCode: String(getField(r, 'Branch', 'Branch_code')).trim(),
      amphurName: String(getField(r, 'Amphur_name')).trim(),
      tumbonName: String(getField(r, 'Tumbon_name')).trim(),
      chanodNo: String(getField(r, 'Chanod_no')).trim(),
      surveyNo: String(getField(r, 'Survey_no')).trim(),
      nrai: toNumOrNull(getField(r, 'Nrai')) ?? 0,
      nnhan: toNumOrNull(getField(r, 'Nnhan')) ?? 0,
      nwah: nwahTotal,
      regDate: rawRegDate,
      regDateIso: dt.iso,
      regDateMs: dt.ms,
      regYearBe: dt.yearBe,
      orderNo,
      constrCode: String(getField(r, 'constr_code')).trim(),
      constrCodeTrd: String(getField(r, 'constr_code_trd')).trim(),
      constrYear: String(getField(r, 'constr_year')).trim(),
      areaConstr: toNumOrNull(getField(r, 'Area_constr')),
      regAmt: toNumOrNull(getField(r, 'Reg_amt')),
      regAmtPWah: toNumOrNull(getField(r, 'Reg_amt_p_wah')),
      constrAmt: toNumOrNull(getField(r, 'constr_amt')),
      _rowIdx: idx
    };

    const prev = byKey.get(keyObj.key);
    if (!prev) {
      byKey.set(keyObj.key, item);
    } else {
      duplicateReplaced++;
      const newer = item.regDateMs > prev.regDateMs
        || (item.regDateMs === prev.regDateMs && item.orderNo > prev.orderNo)
        || (item.regDateMs === prev.regDateMs && item.orderNo === prev.orderNo && item._rowIdx > prev._rowIdx);
      if (newer) byKey.set(keyObj.key, item);
    }
  }

  return {
    records: [...byKey.values()],
    stats: {
      totalRows,
      regCodeKhRows,
      eligibleRows,
      skippedBlankKey,
      duplicateReplaced,
      uniqueExcelParcels: byKey.size
    }
  };
}

export function joinSalesWithGpkgParcels(rawExcelRecords, gpkgPath) {
  const db = new DatabaseSync(gpkgPath, { readOnly: true });
  try {
    const gc = db.prepare(`SELECT column_name FROM gpkg_geometry_columns WHERE table_name='parcels'`).get();
    const geomCol = gc?.column_name || 'Shape';
    // Detect whether parcels.UTMMAP2 stores Roman numerals or Arabic digits
    const sampleU2 = db.prepare(`SELECT UTMMAP2 FROM parcels WHERE UTMMAP2 IS NOT NULL AND TRIM(CAST(UTMMAP2 AS TEXT)) != '' LIMIT 20`).all();
    const preferRomanUtm2 = sampleU2.some(r => /^[IVX]+$/i.test(String(r.UTMMAP2).trim()));

    const cleaned = cleanSalesExcelRecords(rawExcelRecords, { preferRomanUtm2 });
    const wanted = new Map(cleaned.records.map(r => [r.key, r]));

    const columns = db.prepare('PRAGMA table_info(parcels)').all();
    const hasDeedNumber = columns.some(column => column.name.toUpperCase() === 'CHANOD_NO');
    const rows = db.prepare(`SELECT "${geomCol.replaceAll('"', '""')}" AS __geom, PARCEL_TYPE, UTMMAP1, UTMMAP2, UTMMAP3, UTMMAP4, UTMSCALE, LAND_NO, BRANCH_CODE, CHANGWAT_CODE,
      ${hasDeedNumber ? 'CHANOD_NO' : 'NULL'} AS deed_number
      FROM parcels
      WHERE CAST(PARCEL_TYPE AS INTEGER) = 1
        AND CAST(LAND_NO AS INTEGER) BETWEEN 1 AND 9999`).all();

    const matchedByKey = new Map();
    const seenKeys = new Set();
    const conflicts = new Map();
    const normalizeDeed = value => String(value ?? '').trim().replace(/^0+(?=\d)/, '');
    for (const row of rows) {
      const kObj = buildParcelUtmKey({
        u1: row.UTMMAP1, u2: row.UTMMAP2, u3: row.UTMMAP3,
        u4: row.UTMMAP4, scale: row.UTMSCALE, landNo: row.LAND_NO
      }, { preferRomanUtm2 });
      if (!kObj || !wanted.has(kObj.key)) continue;
      if (seenKeys.has(kObj.key)) {
        matchedByKey.delete(kObj.key);
        conflicts.set(kObj.key, 'duplicate_gpkg_key');
        continue;
      }
      seenKeys.add(kObj.key);
      const ex = wanted.get(kObj.key);
      const gpkgDeed = normalizeDeed(row.deed_number), excelDeed = normalizeDeed(ex.chanodNo);
      if (gpkgDeed && gpkgDeed !== '0' && excelDeed && excelDeed !== '0' && gpkgDeed !== excelDeed) {
        conflicts.set(kObj.key, 'deed_number_mismatch');
        continue;
      }
      const geom = decodeGpkgBlob(row.__geom);
      if (!geom) continue;
      let box;
      try { box = bounds(geom); } catch { continue; }
      matchedByKey.set(kObj.key, {
        ...ex,
        parcelType: 1,
        branchCode: String(row.BRANCH_CODE || ex.branchCode || '').trim(),
        provinceCode: String(row.CHANGWAT_CODE || String(row.BRANCH_CODE || ex.branchCode || '').slice(0, 2)).trim(),
        geometry: geom,
        minLat: box[0], minLng: box[1], maxLat: box[2], maxLng: box[3]
      });
    }

    const matched = [...matchedByKey.values()];
    const unmatched = cleaned.records.filter(r => !matchedByKey.has(r.key))
      .map(row => ({ ...row, reviewReason: conflicts.get(row.key) || '' }));
    return {
      matched,
      unmatched,
      stats: {
        ...cleaned.stats,
        gpkgEligibleParcels: rows.length,
        matchedCount: matched.length,
        unmatchedCount: unmatched.length,
        reviewCount: conflicts.size,
        preferRomanUtm2
      }
    };
  } finally {
    db.close();
  }
}

export async function findLatestSellExcel(sellDir) {
  const entries = await readdir(sellDir).catch(() => []);
  const xlsxFiles = [];
  for (const name of entries) {
    if (!/\.xlsx$/i.test(name) || name.startsWith('~$')) continue;
    const full = join(sellDir, name);
    const info = await stat(full).catch(() => null);
    if (info?.isFile()) xlsxFiles.push({ name, path: full, mtimeMs: info.mtimeMs, bytes: info.size });
  }
  xlsxFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return xlsxFiles;
}

export async function loadAndJoinSellExcelFile(xlsxPath, gpkgPath) {
  const buf = await readFile(xlsxPath);
  const rawRecords = parseXlsxBuffer(buf);
  return joinSalesWithGpkgParcels(rawRecords, gpkgPath);
}
