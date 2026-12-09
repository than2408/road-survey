import { factor5RowBracket } from './server.mjs';

const esc = value => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const normText = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
const lddSourceLabel = version => {
  const value = String(version || '').trim();
  const year = value.match(/(?:25|26)\d{2}/u)?.[0];
  return year ? `LDD ปี ${year}` : value ? `LDD ${value}` : 'LDD';
};

function surfaceGroup(label) {
  const s = normText(label);
  if (!s) return '';
  const hasConcrete = /คอนกรีต|คสล|ค\.ส\.ล|concrete/.test(s);
  const hasAsphalt = /ลาดยาง|แอสฟัล|asphalt|cape|sst|dst|\bac\b/.test(s);
  if (hasConcrete && hasAsphalt) return 'คอนกรีต/ลาดยาง';
  if (hasConcrete) return 'คอนกรีต';
  if (hasAsphalt) return 'ลาดยาง';
  if (/หินคลุก|ลูกรัง|gravel|อิฐตัวหนอน/.test(s)) return 'หินคลุก/ลูกรัง';
  if (/ดิน|น้ำ|ไม้/.test(s)) return 'ดิน/น้ำ/ไม้';
  return s;
}

function surfacesDiffer(oldLabel, newLabel) {
  const g1 = surfaceGroup(oldLabel);
  const g2 = surfaceGroup(newLabel);
  if (!g1 || !g2 || g1 === g2) return false;
  if ((g1 === 'คอนกรีต/ลาดยาง' && (g2 === 'คอนกรีต' || g2 === 'ลาดยาง')) ||
      (g2 === 'คอนกรีต/ลาดยาง' && (g1 === 'คอนกรีต' || g1 === 'ลาดยาง'))) return false;
  return true;
}

export function analyzeFactorDifferences(row) {
  const diffs = [];
  const nearBoundaries = [2, 6, 10, 18];

  // Factor 1 (ชั้น road ไม่มีฟิลด์ที่สัมพันธ์กับประเภทหน่วยที่ดิน)
  const newF1 = row.f1_selected || row.f1_suggested || '';
  const f1ReviewedOrSuggested = Boolean(newF1);

  // Factor 2
  const oldF2 = String(row.f2_previous_use || '').trim();
  const newF2 = String(row.f2_selected_use || row.f2_suggested_use || '').trim();
  const f2Changed = Boolean(oldF2 && newF2 && normText(oldF2) !== normText(newF2));
  if (f2Changed) {
    diffs.push({ factor: 2, level: 'high', text: `ข้อ 2: เดิม "${oldF2}" → ใหม่ "${newF2}"` });
  }

  // Factor 3
  const oldF3 = String(row.gis_surface || '').trim();
  const newF3 = String(row.doc_surface || row.official_surface || '').trim();
  const f3Changed = Boolean(oldF3 && newF3 && surfacesDiffer(oldF3, newF3));
  if (f3Changed) {
    diffs.push({ factor: 3, level: 'high', text: `ข้อ 3: เดิม "${oldF3}" → ทางการ "${newF3}"` });
  }

  // Factor 4
  const oldF4Num = Number.isFinite(Number(row.gis_width_m)) && Number(row.gis_width_m) > 0 ? Number(row.gis_width_m) : null;
  const newF4Num = Number.isFinite(Number(row.doc_carriageway_m)) && Number(row.doc_carriageway_m) > 0
    ? Number(row.doc_carriageway_m)
    : Number.isFinite(Number(row.official_carriageway_m)) && Number(row.official_carriageway_m) > 0
      ? Number(row.official_carriageway_m) : null;
  const f4Diff = (oldF4Num != null && newF4Num != null) ? Number((newF4Num - oldF4Num).toFixed(2)) : null;
  const f4Changed = Boolean(f4Diff != null && Math.abs(f4Diff) >= 0.5);
  if (f4Changed) {
    diffs.push({ factor: 4, level: Math.abs(f4Diff) >= 2 ? 'high' : 'medium', text: `ข้อ 4: เดิม ${oldF4Num} ม. → ทางการ ${newF4Num} ม. (${f4Diff > 0 ? '+' : ''}${f4Diff} ม.)` });
  }

  // Factor 5
  const posNum = v => (v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) > 0) ? Number(v) : null;
  const oldRowNum = posNum(row.gis_row_m);
  const parcelM = row.f5_status === 'estimate_review' ? posNum(row.f5_measured_median_m) : null;
  const docRowNum = posNum(row.doc_row_m) ?? posNum(row.official_row_m);
  const newRowM = docRowNum ?? parcelM;
  const oldBracket = oldRowNum != null ? factor5RowBracket(oldRowNum) : null;
  const newBracket = newRowM != null ? factor5RowBracket(newRowM) : null;
  const f5BracketChanged = Boolean(oldBracket && newBracket && oldBracket.score !== newBracket.score);
  const f5Diff = (oldRowNum != null && newRowM != null) ? Number((newRowM - oldRowNum).toFixed(2)) : null;
  const f5ValueDiff = Boolean(!f5BracketChanged && f5Diff != null && Math.abs(f5Diff) >= 2);

  if (f5BracketChanged) {
    diffs.push({
      factor: 5, level: 'high',
      text: `ข้อ 5: เดิม ${oldRowNum} ม. (${oldBracket.score} คะแนน) → ใหม่ ${newRowM} ม. (${newBracket.score} คะแนน · ต่าง ${f5Diff > 0 ? '+' : ''}${f5Diff} ม.)`
    });
  } else if (f5ValueDiff) {
    diffs.push({
      factor: 5, level: 'medium',
      text: `ข้อ 5: ช่วงเดียวกัน (${newBracket.score} คะแนน) แต่ค่าต่าง ${f5Diff > 0 ? '+' : ''}${f5Diff} ม. (เดิม ${oldRowNum} vs ใหม่ ${newRowM})`
    });
  }

  const p25 = posNum(row.f5_p25_m);
  const p75 = posNum(row.f5_p75_m);
  const p25Bracket = p25 != null ? factor5RowBracket(p25) : null;
  const p75Bracket = p75 != null ? factor5RowBracket(p75) : null;
  const f5NearBoundary = Boolean(
    parcelM != null && (
      nearBoundaries.some(b => Math.abs(parcelM - b) <= 0.5) ||
      (p25Bracket && p75Bracket && p25Bracket.score !== p75Bracket.score)
    )
  );

  // Geometric sanity check: Right-of-Way (Factor 5) should not be narrower than Carriageway (Factor 4)
  const effF4 = row.f4_confirmed_m !== '' && row.f4_confirmed_m != null && Number.isFinite(Number(row.f4_confirmed_m)) && Number(row.f4_confirmed_m) > 0
    ? Number(row.f4_confirmed_m) : (newF4Num ?? oldF4Num);
  const effF5 = row.f5_confirmed_m !== '' && row.f5_confirmed_m != null && Number.isFinite(Number(row.f5_confirmed_m)) && Number(row.f5_confirmed_m) > 0
    ? Number(row.f5_confirmed_m) : (newRowM ?? oldRowNum);
  const f5NarrowerThanF4 = Boolean(effF4 != null && effF5 != null && effF5 + 0.2 < effF4);
  if (f5NarrowerThanF4) {
    diffs.push({
      factor: 5,
      level: 'medium',
      text: `⚠️ เขตทางข้อ 5 (${effF5} ม.) แคบกว่าผิวจราจรข้อ 4 (${effF4} ม.) — ตรวจทานก่อนยืนยัน`
    });
  }

  // Factor 6 / 7 presence
  const hasF6 = Boolean(row.zoning_top_type);
  const hasF7 = row.poi_counts_status && row.poi_counts_status !== 'unsearched';

  const highDiffCount = diffs.filter(d => d.level === 'high').length;
  const anyMajorDiff = f2Changed || f3Changed || f4Changed || f5BracketChanged || f5NarrowerThanF4;
  const anyDiff = anyMajorDiff || f5ValueDiff;

  return {
    diffs,
    diffFactors: [...new Set(diffs.map(d => d.factor))],
    highDiffCount,
    anyMajorDiff,
    anyDiff,
    f1Analyzed: f1ReviewedOrSuggested,
    f2Changed,
    f3Changed,
    f4Changed,
    f4Diff,
    f5BracketChanged,
    f5ValueDiff,
    f5Diff,
    f5NearBoundary,
    f5NarrowerThanF4,
    oldRowNum,
    newRowM,
    oldBracket,
    newBracket,
    hasF6,
    hasF7
  };
}

export function buildComparisonReportHtml({ rows = [], filters = {}, generatedAt = new Date().toISOString() } = {}) {
  const enriched = rows.map(row => ({ ...row, _cmp: analyzeFactorDifferences(row) }));
  // Put units with major / bracket / multi-factor differences at the very top
  enriched.sort((a, b) =>
    (b._cmp.highDiffCount - a._cmp.highDiffCount) ||
    (Number(b._cmp.f5BracketChanged) - Number(a._cmp.f5BracketChanged)) ||
    (b._cmp.diffs.length - a._cmp.diffs.length) ||
    String(a.code || a.unit_id).localeCompare(String(b.code || b.unit_id), 'th', { numeric: true })
  );

  const total = enriched.length;
  const majorDiffUnits = enriched.filter(r => r._cmp.anyMajorDiff).length;
  const f5BracketDiffUnits = enriched.filter(r => r._cmp.f5BracketChanged).length;
  const f5BoundaryUnits = enriched.filter(r => r._cmp.f5NearBoundary).length;
  const f5PassUnits = enriched.filter(r => r.f5_status === 'estimate_review').length;
  const f5InsufficientUnits = enriched.filter(r => r.f5_status === 'insufficient_evidence' || r.f5_status === 'no_parcel_edges').length;
  const f1Done = enriched.filter(r => r._cmp.f1Analyzed || r.f1_checked).length;
  const f2Done = enriched.filter(r => r.f2_suggested_use || r.f2_selected_use || r.f2_checked).length;
  const f2Diff = enriched.filter(r => r._cmp.f2Changed).length;
  const f3Diff = enriched.filter(r => r._cmp.f3Changed).length;
  const f4Diff = enriched.filter(r => r._cmp.f4Changed).length;
  const f6Done = enriched.filter(r => r._cmp.hasF6).length;
  const f7Done = enriched.filter(r => r._cmp.hasF7).length;

  const scopeParts = [
    filters.province ? `จังหวัดรหัส ${filters.province}` : 'ทุกจังหวัด',
    filters.branch ? `สำนักงานที่ดิน ${filters.branch}` : 'ทุกสำนักงาน',
    filters.search ? `คำค้น "${filters.search}"` : ''
  ].filter(Boolean).join(' · ');

  const clientRows = enriched.map(r => ({
    id: r.unit_id,
    geometryVersion: r.geometry_version,
    reviewSignature: r.review_signature || '',
    reviewYear: r.review_year || '',
    streetRn: r.street_rn != null && r.street_rn !== '' ? String(r.street_rn) : '',
    streetValue: r.street_value != null && r.street_value !== '' && Number.isFinite(Number(r.street_value)) ? Number(r.street_value) : null,
    code: r.code || r.unit_id,
    name: r.name,
    branch: r.branch_code,
    province: r.province_code || '',
    oldF1: r.f1_previous_raw || '',
    newF1: r.f1_selected || r.f1_suggested || '',
    f1Checked: Boolean(r.f1_checked),
    f1Official: r.f1_official_label || '',
    f1OsmHw: r.f1_osm_highway || '',
    f1Status: r.f1_selected ? 'ยืนยันแล้ว' : r.f1_suggested ? 'ระบบเสนอ' : '',
    oldF2: r.f2_previous_use || '',
    newF2: r.f2_selected_use || r.f2_suggested_use || '',
    f2Checked: Boolean(r.f2_checked),
    f2LddTop: r.f2_ldd_top || '',
    f2LddSource: lddSourceLabel(r.f2_ldd_version),
    f2Changed: r._cmp.f2Changed,
    oldF3: r.gis_surface || '',
    newF3: r.doc_surface || r.official_surface || '',
    osmF3: r.osm_surface || '',
    f3Source: r.f3_source_label || (r.doc_surface ? 'เอกสารทะเบียนทาง' : r.official_surface ? 'ทล./ทช.' : ''),
    f3Changed: r._cmp.f3Changed,
    oldF4: r.gis_width_m,
    newF4: (r.doc_carriageway_m != null && r.doc_carriageway_m !== '') ? r.doc_carriageway_m : r.official_carriageway_m,
    osmLanes: r.osm_lanes !== '' && r.osm_lanes != null ? r.osm_lanes : null,
    osmWidth: r.osm_width_m !== '' && r.osm_width_m != null ? r.osm_width_m : null,
    f4Source: r.f4_source_label || ((r.doc_carriageway_m != null && r.doc_carriageway_m !== '') ? 'เอกสารทะเบียนทาง' : (r.official_carriageway_m != null && r.official_carriageway_m !== '') ? 'ทล./ทช.' : ''),
    f4Diff: r._cmp.f4Diff,
    f4Changed: r._cmp.f4Changed,
    oldF5: r._cmp.oldRowNum,
    oldF5Field: r.gis_row_field || 'STREET_ARE',
    oldF5Score: r._cmp.oldBracket?.score ?? null,
    oldF5Label: r._cmp.oldBracket?.label ?? '',
    f5Status: r.f5_status,
    f5Median: r.f5_measured_median_m,
    f5Candidate: r.f5_candidate_m,
    f5Doc: (r.doc_row_m != null && r.doc_row_m !== '') ? r.doc_row_m : r.official_row_m,
    f5DocSource: r.f5_doc_source_label || ((r.doc_row_m != null && r.doc_row_m !== '') ? 'เอกสารทะเบียนทาง' : (r.official_row_m != null && r.official_row_m !== '') ? 'กรมทางหลวง (ทล.)' : ''),
    dptPlanRow: r.dpt_plan_row_m !== '' && r.dpt_plan_row_m != null ? r.dpt_plan_row_m : null,
    dptPlanCat: r.dpt_plan_cat || '',
    f5Coverage: r.f5_coverage,
    f5P25: r.f5_p25_m,
    f5P75: r.f5_p75_m,
    newF5: r._cmp.newRowM,
    newF5Score: r._cmp.newBracket?.score ?? null,
    newF5Label: r._cmp.newBracket?.label ?? '',
    f5BracketDiff: r._cmp.f5BracketChanged,
    f5ValueDiff: r._cmp.f5ValueDiff,
    f5Diff: r._cmp.f5Diff,
    f5NearB: r._cmp.f5NearBoundary,
    zType: r.zoning_top_type || '',
    zGroup: r.zoning_top_pdf_group || '',
    zPct: r.zoning_top_percent || '',
    zLaw: r.dpt_law_ref || '',
    zWarn: r.zoning_coverage_exceeds_100 === 'yes',
    poiStatus: r.poi_counts_status || 'unsearched',
    poiRings: [r.poi_ring_1, r.poi_ring_2, r.poi_ring_3, r.poi_ring_4],
    f5WholeM: r.f5_proposed_whole_m !== '' && r.f5_proposed_whole_m != null ? Number(r.f5_proposed_whole_m) : null,
    confirmedCount: Number(r.confirmed_count || 0),
    confirmedReviewer: r.confirmed_reviewer || '',
    confirmedAt: r.confirmed_at || '',
    confirmedReason: r.confirmed_reason || '',
    f1Confirmed: r.f1_selected || '',
    f2Confirmed: r.f2_selected_use || '',
    f3Confirmed: r.f3_confirmed || '',
    f3ConfirmedSource: r.f3_confirmed_source || '',
    f4ConfirmedM: r.f4_confirmed_m !== '' && r.f4_confirmed_m != null ? Number(r.f4_confirmed_m) : null,
    f4ConfirmedSource: r.f4_confirmed_source || '',
    f5ConfirmedM: r.f5_confirmed_m !== '' && r.f5_confirmed_m != null ? Number(r.f5_confirmed_m) : null,
    f5ConfirmedSource: r.f5_confirmed_source || '',
    f6ConfirmedGroup: r.f6_confirmed_group || '',
    f6ConfirmedNote: r.f6_confirmed_note || '',
    f7ConfirmedStatus: r.f7_confirmed_status || '',
    f7ConfirmedNote: r.f7_confirmed_note || '',
    dataSourceMode: r.data_source_mode || 'pending',
    fieldRoundCount: Number(r.field_round_count || 0),
    fieldPhotoCount: Number(r.field_photo_count || 0),
    fieldFactors: Array.isArray(r.field_factors) ? r.field_factors : [],
    fieldNote: r.field_note || '',
    diffs: r._cmp.diffs,
    diffFactors: r._cmp.diffFactors,
    anyMajorDiff: r._cmp.anyMajorDiff,
    anyDiff: r._cmp.anyDiff
  }));

  const jsonData = JSON.stringify(clientRows).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const generatedLabel = new Date(generatedAt).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });

  return `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>รายงานเปรียบเทียบ 7 ปัจจัย (${esc(scopeParts)})</title>
  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --surface-soft: #f8fafc;
      --ink: #0f172a;
      --ink-2: #334155;
      --muted: #475569;
      --border: #e2e8f0;
      --border-soft: #f1f5f9;
      --accent: #0f766e;
      --accent-soft: #f0fdfa;
      --danger: #b91c1c;
      --danger-soft: #fef2f2;
      --warn: #b45309;
      --warn-soft: #fffbeb;
      --ok: #15803d;
      --ok-soft: #f0fdf4;
      --info: #0369a1;
      --info-soft: #f0f9ff;
      --radius: 14px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 20px 48px;
      background: var(--bg);
      color: var(--ink);
      font-family: "Sarabun", "Noto Sans Thai", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 14px;
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 1714px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }

    /* Minimal Header */
    .header {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 22px 26px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
    }
    .header-left { display: flex; flex-direction: column; gap: 4px; }
    .kicker {
      display: inline-flex; align-items: center; gap: 6px;
      font-size: 12px; font-weight: 700; color: var(--accent);
      letter-spacing: .01em;
    }
    .kicker::before {
      content: ""; width: 8px; height: 8px; border-radius: 999px; background: var(--accent);
    }
    h1 { margin: 0; font-size: 21px; line-height: 1.3; font-weight: 800; color: var(--ink); letter-spacing: -.01em; }
    .subtitle { margin: 0; font-size: 13px; color: var(--muted); }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .btn {
      padding: 8px 14px; border-radius: 10px; border: 1px solid var(--border);
      background: var(--surface); color: var(--ink-2);
      font-weight: 600; font-size: 13px; cursor: pointer; font-family: inherit;
      transition: background .15s, border-color .15s, color .15s;
    }
    .btn:hover { background: var(--surface-soft); border-color: #cbd5e1; color: var(--ink); }
    .btn.primary { background: var(--ink); color: #fff; border-color: var(--ink); }
    .btn.primary:hover { background: #1e293b; border-color: #1e293b; color: #fff; }

    /* Minimal Clickable KPI Strip */
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
    .kpi {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px 20px;
      text-align: left;
      font-family: inherit;
      cursor: pointer;
      transition: border-color .15s, box-shadow .15s, transform .12s;
    }
    .kpi:hover { border-color: #cbd5e1; box-shadow: 0 4px 14px rgba(15,23,42,.05); transform: translateY(-1px); }
    .kpi.is-active { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(15,118,110,.1); }
    .kpi-top { display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 600; color: var(--muted); }
    .kpi-dot { width: 8px; height: 8px; border-radius: 999px; background: var(--accent); flex: 0 0 auto; }
    .kpi.danger .kpi-dot { background: var(--danger); }
    .kpi.warn .kpi-dot { background: var(--warn); }
    .kpi.ok .kpi-dot { background: var(--ok); }
    .kpi-val {
      font-size: 30px; font-weight: 800; margin: 6px 0 2px;
      font-variant-numeric: tabular-nums; letter-spacing: -.02em; color: var(--ink);
    }
    .kpi.danger .kpi-val { color: var(--danger); }
    .kpi.warn .kpi-val { color: var(--warn); }
    .kpi.ok .kpi-val { color: var(--ok); }
    .kpi-sub { font-size: 12px; color: var(--muted); }
    .boundary-note {
      padding: 13px 16px; border: 1px solid #fcd34d; border-radius: 10px;
      background: #fffbeb; color: var(--ink-2); font-size: 13px; line-height: 1.6;
    }
    .boundary-note strong { color: #92400e; }

    /* Card & Collapsible Summary */
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px 24px;
    }
    details.summary-card { padding: 0; overflow: hidden; }
    details.summary-card > summary {
      list-style: none; cursor: pointer; padding: 15px 22px;
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      font-weight: 700; font-size: 14px; color: var(--ink-2);
      user-select: none;
    }
    details.summary-card > summary::-webkit-details-marker { display: none; }
    details.summary-card > summary::after { content: "ดูรายละเอียด ▾"; font-size: 12px; font-weight: 600; color: var(--muted); }
    details.summary-card[open] > summary::after { content: "ซ่อนรายละเอียด ▴"; }
    details.summary-card[open] > summary { border-bottom: 1px solid var(--border-soft); }
    .summary-body { padding: 16px 22px 20px; }

    .matrix-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .matrix-table th, .matrix-table td { padding: 10px 12px; border-bottom: 1px solid var(--border-soft); text-align: left; }
    .matrix-table th { font-weight: 700; color: var(--muted); font-size: 12px; background: var(--surface-soft); }
    .matrix-table tbody tr:last-child td { border-bottom: none; }
    .matrix-table code { font-size: 11.5px; background: #f1f5f9; padding: 1px 5px; border-radius: 4px; color: var(--ink-2); }

    /* Toolbar */
    .toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 14px; }
    .pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .pill {
      padding: 6px 13px; border-radius: 999px; border: 1px solid var(--border);
      background: var(--surface); font-size: 12.5px; font-weight: 600;
      cursor: pointer; font-family: inherit; color: var(--ink-2);
      transition: all .12s;
    }
    .pill:hover { background: var(--surface-soft); color: var(--ink); }
    .pill.active { background: var(--ink); color: #fff; border-color: var(--ink); }
    .pill.danger-pill.active { background: var(--danger); border-color: var(--danger); color: #fff; }

    .filters-right { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .input, select {
      padding: 8px 12px; border-radius: 10px; border: 1px solid var(--border);
      font-family: inherit; font-size: 13px; background: var(--surface); color: var(--ink);
    }
    .input:focus, select:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(15,118,110,.12); }
    .input { min-width: 240px; }

    .meta-strip {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px;
      margin-bottom: 12px; font-size: 12.5px; color: var(--muted);
    }
    .legend-inline { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
    .legend-item { display: inline-flex; align-items: center; gap: 6px; }
    .dot { width: 8px; height: 8px; border-radius: 999px; display: inline-block; }
    .dot-danger { background: var(--danger); }
    .dot-warn { background: var(--warn); }
    .dot-ok { background: var(--ok); }

    /* Clean Minimal Table */
    .table-scroll { overflow-x: auto; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
    .cmp-scroll { overflow-x: auto; }
    table.cmp { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
    table.cmp thead th {
      position: sticky; top: 0; z-index: 3;
      background: var(--surface-soft);
      border-bottom: 1px solid var(--border);
      padding: 12px 12px; text-align: left;
      font-weight: 700; color: var(--ink-2); font-size: 12.5px; white-space: nowrap;
    }
    table.cmp thead th:first-child { position: sticky; left: 0; z-index: 4; background: var(--surface-soft); }
    table.cmp tbody td {
      padding: 13px 12px;
      border-bottom: 1px solid var(--border-soft);
      vertical-align: top;
    }
    table.cmp tbody tr:last-child td { border-bottom: none; }
    table.cmp tbody td:first-child {
      position: sticky; left: 0; z-index: 1; background: var(--surface);
      border-right: 1px solid var(--border-soft);
    }
    table.cmp tbody tr:hover td { background: #f8fafc; }
    table.cmp tbody td.cell-diff-high { background: #fff8f8; }
    table.cmp tbody td.cell-diff-med { background: #fffdf5; }
    table.cmp tbody td.cell-ok { background: #f9fefb; }

    .unit-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; }
    .unit-code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: var(--accent); font-weight: 700; }
    .unit-rn { font-size: 11.5px; color: var(--muted); }
    .unit-title { font-weight: 700; color: var(--ink); font-size: 14px; margin-top: 2px; line-height: 1.35; }
    .unit-link { color: inherit; text-decoration: none; }
    .unit-link:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    .unit-link-hint { font-size: 11px; color: var(--accent); font-weight: 600; margin-left: 6px; opacity: .85; }
    .unit-preview-toggle { border: 0; padding: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
    .unit-preview-toggle:hover, .unit-preview-toggle[aria-expanded="true"] { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    .unit-code.unit-preview-toggle { font: 700 12px ui-monospace, SFMono-Regular, Consolas, monospace; }
    .unit-title .unit-preview-toggle { font-family: inherit; font-size: 14px; font-weight: 700; line-height: 1.35; }
    table.cmp tbody tr.unit-preview-row { scroll-margin-top: 48px; }
    table.cmp tbody tr.unit-preview-row td { position: static; padding: 0; background: #f8fafc; border-right: 0; }
    .unit-preview-panel { padding: 14px; border-top: 2px solid var(--accent); }
    .unit-preview-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-bottom: 10px; }
    .unit-preview-head strong { font-size: 14px; color: var(--ink); }
    .unit-preview-actions { display: flex; align-items: center; gap: 10px; }
    .unit-preview-close { border: 1px solid var(--border); border-radius: 7px; padding: 6px 10px; background: #fff; color: var(--ink); font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
    .unit-preview-close:hover { border-color: var(--accent); color: var(--accent); }
    .unit-preview-map {
      display: block;
      width: min(100%, calc(100vw - 80px));
      height: calc(clamp(460px, 72vh, 760px) + 86px);
      border: 1px solid var(--border);
      border-radius: 10px;
      background: #e8f1ee;
    }
    @media (min-width: 1400px) {
      .unit-preview-map { height: calc(clamp(460px, 72vh, 760px) + 48px); }
    }
    .unit-price { font-size: 12px; color: var(--muted); margin-top: 3px; }

    .cell-old { font-size: 12px; color: var(--muted); line-height: 1.4; }
    .cell-new { font-size: 13px; font-weight: 600; color: var(--ink); margin-top: 4px; line-height: 1.4; }
    .cell-sub { font-size: 11.5px; color: var(--muted); margin-top: 2px; line-height: 1.35; }
    .cell-empty { font-size: 12.5px; color: #64748b; }

    .badge {
      display: inline-block; padding: 2px 8px; border-radius: 999px;
      font-size: 11.5px; font-weight: 600; margin: 2px 4px 2px 0; line-height: 1.4;
    }
    .b-danger { background: var(--danger-soft); color: var(--danger); }
    .b-warn { background: var(--warn-soft); color: var(--warn); }
    .b-ok { background: var(--ok-soft); color: var(--ok); }
    .b-info { background: var(--info-soft); color: var(--info); }
    .b-muted { background: #f1f5f9; color: var(--muted); }
    .b-confirmed { background: #dcfce7; color: #166534; }
    .review-toggle-btn {
      display: inline-flex; align-items: center; gap: 5px; margin-top: 6px;
      padding: 4px 10px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--surface); color: var(--ink-2); font-family: inherit;
      font-size: 12px; font-weight: 600; cursor: pointer; transition: all .14s;
    }
    .review-toggle-btn:hover { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
    .review-toggle-btn.is-open { background: var(--ink); color: #fff; border-color: var(--ink); }
    .review-drawer-row td {
      background: #f8fafc !important; padding: 10px 10px 12px !important;
      border-bottom: 2px solid var(--accent); vertical-align: top;
    }
    .review-drawer-row td:first-child {
      position: sticky; left: 0; z-index: 2; background: #f1f5f9 !important;
      border-right: 1px solid var(--border);
    }
    .review-cell { display: flex; flex-direction: column; gap: 6px; }
    .review-cell-label { font-size: 11px; font-weight: 700; color: var(--accent); }
    .review-cell select, .review-cell input {
      width: 100%; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--border);
      font-family: inherit; font-size: 12.5px; background: var(--surface); color: var(--ink);
    }
    .review-cell select:focus, .review-cell input:focus {
      outline: none; border-color: var(--accent); box-shadow: 0 0 0 2px rgba(15,118,110,.14);
    }
    .review-hint { font-size: 11px; color: var(--muted); line-height: 1.35; }
    .review-actions-col { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
    .review-actions-col .btn { padding: 6px 10px; font-size: 12px; }
    .review-status-msg { font-size: 11.5px; font-weight: 600; color: var(--ok); margin-top: 4px; }
    .review-status-msg.is-err { color: var(--danger); }
    .cell-confirmed { font-size: 11.5px; font-weight: 700; color: #166534; margin-top: 4px; }

    .footer-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
    .muted { color: var(--muted); font-size: 12.5px; margin: 0; }

    @media (max-width: 768px) {
      body { padding: 14px 10px 32px; }
      table.cmp thead th:first-child, table.cmp tbody td:first-child, .review-drawer-row td:first-child { position: static; }
      .btn, .pill, .review-toggle-btn, .unit-preview-close, select, input { min-height: 44px; }
      .filters-right, .filters-right .input { width: 100%; min-width: 0; }
    }

    :focus-visible { outline: 3px solid #0f766e; outline-offset: 3px; }
    @media print {
      @page { size: landscape; margin: 10mm; }
      body { padding: 0; background: #fff; font-size: 11px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .no-print { display: none !important; }
      .card, .header, .kpi { box-shadow: none; border-color: #cbd5e1; break-inside: avoid; }
      .table-scroll { max-height: none; overflow: visible; border: none; }
      table.cmp thead th { position: static; min-width: auto !important; }
      table.cmp thead th:first-child, table.cmp tbody td:first-child { position: static; }
      table.cmp tbody tr { break-inside: avoid; }
      table.cmp { font-size: 10.5px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="header">
      <div class="header-left">
        <span class="kicker">รายงานเปรียบเทียบ 7 ปัจจัย</span>
        <h1>เทียบข้อมูลเดิมกับผลวิเคราะห์ใหม่ทั้ง 7 ปัจจัย</h1>
        <p class="subtitle">${esc(scopeParts)} · สร้างเมื่อ ${esc(generatedLabel)} · เรียงหน่วยที่พบความต่างไว้ด้านบน</p>
      </div>
      <div class="actions no-print">
        <button type="button" class="btn" id="btn-export-csv">ส่งออก CSV</button>
        <button type="button" class="btn primary" id="btn-print-report">พิมพ์ / บันทึก PDF</button>
      </div>
    </header>

    <section class="kpis">
      <button type="button" class="kpi" data-kpi-mode="all">
        <div class="kpi-top"><span class="kpi-dot"></span>หน่วยที่ดินทั้งหมด</div>
        <div class="kpi-val">${total.toLocaleString('th-TH')}</div>
        <div class="kpi-sub">คลิกเพื่อดูทุกหน่วยในขอบเขต</div>
      </button>
      <button type="button" class="kpi danger" data-kpi-mode="diff">
        <div class="kpi-top"><span class="kpi-dot"></span>พบปัจจัยต่างจากค่าเดิม</div>
        <div class="kpi-val">${majorDiffUnits.toLocaleString('th-TH')}</div>
        <div class="kpi-sub">ต่างช่วงเขตทาง (ข้อ 5) หรือต่างข้อ 2–4</div>
      </button>
      <button type="button" class="kpi warn" data-kpi-mode="f5diff">
        <div class="kpi-top"><span class="kpi-dot"></span>ข้อ 5 คนละช่วงคะแนน</div>
        <div class="kpi-val">${f5BracketDiffUnits.toLocaleString('th-TH')}</div>
        <div class="kpi-sub">ความกว้างใกล้เกณฑ์คะแนนข้อ 5: ${f5BoundaryUnits.toLocaleString('th-TH')} หน่วย</div>
      </button>
      <button type="button" class="kpi ok" data-kpi-mode="f5pass">
        <div class="kpi-top"><span class="kpi-dot"></span>วัดเขตทางจากโฉนดผ่านเกณฑ์</div>
        <div class="kpi-val">${f5PassUnits.toLocaleString('th-TH')}</div>
        <div class="kpi-sub">หลักฐานยังไม่พอ ${f5InsufficientUnits.toLocaleString('th-TH')} หน่วย</div>
      </button>
    </section>

    <div class="boundary-note">
      <strong>“ใกล้เกณฑ์คะแนนข้อ 5” หมายถึงอะไร?</strong>
      คะแนนความกว้างเขตทางแบ่งที่ 2, 6, 10 และ 18 เมตร หากค่ากลางที่วัดจากแนวโฉนดห่างจากจุดเปลี่ยนคะแนนไม่เกิน 0.5 เมตร หรือช่วงกลางของค่าที่วัดได้คร่อมจุดนั้น ระบบจะเตือนให้ตรวจทานก่อนยืนยันคะแนน เช่น วัดได้ 5.8 เมตร อยู่ใกล้เกณฑ์ 6 เมตร ซึ่งเป็นจุดเปลี่ยนจาก 2 เป็น 3 คะแนน คำเตือนนี้ไม่ได้หมายความว่าคะแนนเปลี่ยนไปแล้ว
    </div>

    <details class="card summary-card">
      <summary>สรุปภาพรวมความคืบหน้าทั้ง 7 ปัจจัย และที่มาข้อมูล</summary>
      <div class="summary-body">
        <div class="table-scroll">
          <table class="matrix-table">
            <thead>
              <tr>
                <th>ปัจจัย</th>
                <th>น้ำหนัก (ทั่วไป / จัดสรร)</th>
                <th>ข้อมูลเดิม</th>
                <th>แหล่งวิเคราะห์ใหม่</th>
                <th>วิเคราะห์แล้ว</th>
                <th>พบต่างชัดเจน</th>
              </tr>
            </thead>
            <tbody>
              <tr><td><strong>1. ประเภทหน่วยที่ดิน</strong></td><td>15 / 9</td><td>ไม่มีในชั้นเดิม</td><td>แนวทาง ทล. / ทช. / ถ่ายโอน + OSM</td><td>${f1Done.toLocaleString('th-TH')} หน่วย</td><td>—</td></tr>
              <tr><td><strong>2. การใช้ประโยชน์ส่วนใหญ่</strong></td><td>20 / 12</td><td><code>LAND_USE</code></td><td>LDD + จุดสถานที่ 200 ม.</td><td>${f2Done.toLocaleString('th-TH')} หน่วย</td><td>${f2Diff ? `<span class="badge b-danger">${f2Diff.toLocaleString('th-TH')} หน่วย</span>` : '0'}</td></tr>
              <tr><td><strong>3. พื้นผิวจราจร</strong></td><td>5 / 3</td><td><code>STREET_TYP</code></td><td>ทะเบียนทาง / ทล. / ทช. / OSM</td><td>ตามสายทาง</td><td>${f3Diff ? `<span class="badge b-danger">${f3Diff.toLocaleString('th-TH')} หน่วย</span>` : '0'}</td></tr>
              <tr><td><strong>4. ความกว้างผิวจราจร</strong></td><td>10 / 6</td><td><code>STREET_WID</code></td><td>ทะเบียนทาง / ทล. / ทช. / OSM</td><td>ตามสายทาง</td><td>${f4Diff ? `<span class="badge b-danger">${f4Diff.toLocaleString('th-TH')} หน่วย</span>` : '0'}</td></tr>
              <tr><td><strong>5. ความกว้างเขตทาง (บนแผนที่)</strong></td><td>10 / 6</td><td><code>STREET_ARE</code></td><td>วัดจากแนวโฉนด + ทล. + ทะเบียนทาง</td><td>${(f5PassUnits + f5InsufficientUnits).toLocaleString('th-TH')} หน่วย (ผ่าน ${f5PassUnits.toLocaleString('th-TH')})</td><td><span class="badge b-danger">${f5BracketDiffUnits.toLocaleString('th-TH')} หน่วย</span></td></tr>
              <tr><td><strong>6. ผังเมืองกำหนดการใช้ประโยชน์</strong></td><td>10 / 6</td><td>ไม่มีในชั้นเดิม</td><td>ผังเมืองกรมโยธาธิการและผังเมือง (DPT)</td><td>${f6Done.toLocaleString('th-TH')} หน่วย</td><td>—</td></tr>
              <tr><td><strong>7. ความหนาแน่น POI (2 กม.)</strong></td><td>30 / 18</td><td>ไม่มีในชั้นเดิม</td><td>จุด POI 4 ช่วงระยะ (500–2,000 ม.)</td><td>${f7Done.toLocaleString('th-TH')} หน่วย</td><td>—</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </details>

    <section class="card">
      <div id="source-summary-strip" class="muted" style="display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;padding:8px 12px;margin-bottom:10px;background:var(--surface-soft);border:1px solid var(--border-soft);border-radius:10px;font-size:12.5px;"></div>
      <div class="toolbar no-print">
        <div class="pills" id="mode-pills">
          <button type="button" class="pill danger-pill active" data-mode="diff">ต่างจากเดิม (${majorDiffUnits.toLocaleString('th-TH')})</button>
          <button type="button" class="pill" data-mode="all">ทั้งหมด (${total.toLocaleString('th-TH')})</button>
          <button type="button" class="pill" data-mode="f5diff">ต่างข้อ 5 เขตทาง (${f5BracketDiffUnits.toLocaleString('th-TH')})</button>
          <button type="button" class="pill" data-mode="boundary">ใกล้เกณฑ์คะแนนข้อ 5 (${f5BoundaryUnits.toLocaleString('th-TH')})</button>
          <button type="button" class="pill" data-mode="assessed">วิเคราะห์แล้ว</button>
          <button type="button" class="pill" data-mode="unconfirmed" id="pill-unconfirmed">ยังไม่ยืนยัน</button>
          <button type="button" class="pill" data-mode="confirmed" id="pill-confirmed">ยืนยันครบ 7 ข้อ</button>
          <button type="button" class="pill" data-mode="src_field" id="pill-src-field">📱 ลงพื้นที่/ผสม</button>
          <button type="button" class="pill" data-mode="src_pc" id="pill-src-pc">🖥️ PC อย่างเดียว</button>
          <button type="button" class="pill" data-mode="src_photos" id="pill-src-photos">📷 มีภาพถ่าย</button>
          <button type="button" class="pill" data-mode="f5insufficient">ข้อ 5 หลักฐานไม่พอ (${f5InsufficientUnits.toLocaleString('th-TH')})</button>
        </div>
        <div class="filters-right">
          <select id="factor-filter" aria-label="กรองตามปัจจัย">
            <option value="">ทุกปัจจัย (1–7)</option>
            <option value="5">มีความต่างข้อ 5 เขตทาง</option>
            <option value="4">มีความต่างข้อ 4 ผิวจราจร</option>
            <option value="3">มีความต่างข้อ 3 พื้นผิว</option>
            <option value="2">มีความต่างข้อ 2 การใช้ประโยชน์</option>
            <option value="1">มีข้อเสนอ/ยืนยันข้อ 1 (ไม่มีค่าเดิมให้เทียบ)</option>
          </select>
          <select id="sort-order" aria-label="เรียงลำดับหน่วย">
            <option value="priority">เรียง: ความต่างสำคัญก่อน</option>
            <option value="code">เรียง: รหัสหน่วย</option>
            <option value="pending">เรียง: ยืนยันน้อยก่อน</option>
          </select>
          <input id="q-box" type="search" class="input" aria-label="ค้นหารหัสหน่วย หรือชื่อถนน" placeholder="ค้นหารหัสหน่วย หรือชื่อถนน…" />
        </div>
      </div>

      <div class="meta-strip">
        <span id="showing-label" role="status" aria-live="polite"></span>
        <div class="legend-inline">
          <span class="legend-item"><span class="dot dot-danger"></span>ต่างจากเดิม</span>
          <span class="legend-item"><span class="dot dot-warn"></span>ใกล้เกณฑ์คะแนนข้อ 5 / รอตรวจ</span>
          <span class="legend-item"><span class="dot dot-ok"></span>ตรงช่วงเดิม</span>
        </div>
      </div>
      <p class="muted" style="margin:0 0 10px;font-size:12px;">คำอธิบาย: <strong>เดิม</strong> = ค่าจากชั้น ROAD ของจังหวัด · <strong>ซ้อนแนว ทล./ทช. ยาว ... ม.</strong> = ความยาวเส้นทางหลวงที่วิ่งซ้อนอยู่ในช่วงหน่วยนี้ (ใช้ยืนยันสายทาง ไม่ใช่ความกว้างถนน) · <strong>โฉนด</strong> = ความกว้างเขตทางประมาณการจากแนวโฉนดสองฝั่ง</p>

      <div class="table-scroll cmp-scroll" role="region" aria-label="ตารางเทียบผลสำรวจ 7 ปัจจัย เลื่อนแนวนอนเพื่อดูทุกข้อ" tabindex="0">
        <table class="cmp">
          <thead>
            <tr>
              <th style="min-width:250px;">หน่วยที่ดิน</th>
              <th style="min-width:140px;">1. ประเภทหน่วย</th>
              <th style="min-width:165px;">2. การใช้ประโยชน์</th>
              <th style="min-width:135px;">3. ผิวทาง</th>
              <th style="min-width:140px;">4. ผิวจราจร</th>
              <th style="min-width:230px;">5. เขตทาง</th>
              <th style="min-width:160px;">6. ผังเมือง</th>
              <th style="min-width:135px;">7. POI 2 กม.</th>
            </tr>
          </thead>
          <tbody id="rows-body"></tbody>
        </table>
      </div>

      <div class="footer-bar no-print">
        <span class="muted" id="page-info"></span>
        <div class="actions">
          <button type="button" class="btn" id="btn-more" hidden>แสดงเพิ่มอีก 150 หน่วย</button>
          <button type="button" class="btn" id="btn-all" hidden>แสดงทั้งหมด</button>
        </div>
      </div>
    </section>
  </div>

  <script>
    const DATA = ${jsonData};
    let mode = DATA.length === 1 ? "all" : (DATA.some(r => r.anyMajorDiff) ? "diff" : "all");
    let showLimit = 120;
    let openPreviewId = null;
    let openReviewId = null;
    const reviewDrafts = new Map();
    let savingReview = false;
    let printLimit = null;
    function captureReviewDraft() {
      const panel = document.querySelector('[data-review-form]');
      if (!panel) return;
      const draft = {};
      panel.querySelectorAll('[name]').forEach(el => { draft[el.name] = el.value; });
      reviewDrafts.set(panel.dataset.reviewForm, draft);
    }
    function restoreReviewDraft() {
      const labels = {reviewer:'ชื่อผู้ตรวจ',reason:'เหตุผลหรือหมายเหตุ',f1Selected:'ข้อ 1 ประเภทหน่วย',f2Selected:'ข้อ 2 การใช้ประโยชน์',f3Surface:'ข้อ 3 ผิวทาง',f3Source:'แหล่งอ้างอิงข้อ 3',f4Preset:'เลือกแหล่งข้อมูลข้อ 4',f4WidthM:'ข้อ 4 ความกว้างผิวจราจร เมตร',f5Preset:'เลือกแหล่งข้อมูลข้อ 5',f5RowM:'ข้อ 5 เขตทาง เมตร',f6Group:'ข้อ 6 กลุ่มผังเมือง',f6Note:'ข้อ 6 หมายเหตุและฉบับกฎหมาย',f7Status:'ข้อ 7 สถานะ POI',f7Note:'ข้อ 7 หมายเหตุ'};
      document.querySelectorAll('[data-review-form]').forEach(panel => {
        const draft = reviewDrafts.get(panel.dataset.reviewForm);
        panel.querySelectorAll('[name]').forEach(el => {
          if (labels[el.name]) el.setAttribute('aria-label', labels[el.name]);
          if (draft && Object.hasOwn(draft, el.name)) el.value = draft[el.name];
        });
      });
    }

    // Official PDF factor options from ตารางปัจจัยการคำนวณหน่วยที่ดิน.pdf (Factors 1–7)
    const F1_OPTIONS = [
      ["ถนนหลัก", "ถนนหลัก (7 คะแนน)"],
      ["ถนนรอง", "ถนนรอง (6 คะแนน)"],
      ["ซอยเชื่อม", "ซอยเชื่อม (5 คะแนน)"],
      ["ซอยหลัก", "ซอยหลัก (4 คะแนน)"],
      ["ซอยแยก", "ซอยแยก (3 คะแนน)"],
      ["ทางเดิน", "ทางเดิน (1 คะแนน)"],
      ["ไม่มีทางเข้าออก", "ไม่มีทางเข้าออก (0 คะแนน)"]
    ];
    const F2_OPTIONS = [
      ["พาณิชยกรรม", "พาณิชยกรรม (7 คะแนน)"],
      ["อุตสาหกรรม", "อุตสาหกรรม (6 คะแนน)"],
      ["พาณิชยกรรมและที่อยู่อาศัย", "พาณิชยกรรมและที่อยู่อาศัย (5 คะแนน)"],
      ["ที่อยู่อาศัย", "ที่อยู่อาศัย (4 คะแนน)"],
      ["ที่อยู่อาศัยและเกษตรกรรม", "ที่อยู่อาศัยและเกษตรกรรม (3 คะแนน)"],
      ["ส่วนราชการ", "ส่วนราชการ (2 คะแนน)"],
      ["เกษตรกรรม", "เกษตรกรรม (1 คะแนน)"],
      ["พื้นที่ป่าสงวนหรือพื้นที่อุทยาน", "พื้นที่ป่าสงวนหรือพื้นที่อุทยาน (0 คะแนน)"]
    ];
    const F3_OPTIONS = [
      ["คอนกรีต/ลาดยาง", "คอนกรีต/ลาดยาง (7 คะแนน)"],
      ["หินคลุก/ลูกรัง", "หินคลุก/ลูกรัง (4 คะแนน)"],
      ["ดิน/น้ำ/ไม้", "ดิน/น้ำ/ไม้ (2 คะแนน)"],
      ["อื่นๆ", "อื่นๆ (0 คะแนน)"]
    ];
    const F6_OPTIONS = [
      ["พาณิชยกรรม", "พาณิชยกรรม (6 คะแนน)"],
      ["ที่อยู่อาศัยหนาแน่นมาก", "ที่อยู่อาศัยหนาแน่นมาก (5 คะแนน)"],
      ["อุตสาหกรรม", "อุตสาหกรรม (4 คะแนน)"],
      ["ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย", "ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย (3 คะแนน)"],
      ["ชนบทและเกษตรกรรม", "ชนบทและเกษตรกรรม (2 คะแนน)"],
      ["อื่นๆ", "อื่นๆ (1 คะแนน)"]
    ];
    const F7_OPTIONS = [
      "รอข้อมูลระบบกลางกรมธนารักษ์",
      "ตรวจเทียบ OSM เบื้องต้นแล้ว",
      "ยืนยันยอด POI ทางการแล้ว"
    ];

    function f4ScoreText(m) {
      if (m === "" || m == null) return "";
      const n = Number(m);
      if (!Number.isFinite(n) || n < 0) return "";
      if (n === 0) return "0 คะแนน (อื่นๆ)";
      if (n <= 1) return "1 คะแนน (≤ 1 ม.)";
      if (n <= 2) return "2 คะแนน (>1–2 ม.)";
      if (n <= 3) return "3 คะแนน (>2–3 ม.)";
      if (n <= 4) return "4 คะแนน (>3–4 ม.)";
      if (n <= 6) return "5 คะแนน (>4–6 ม.)";
      if (n <= 8) return "6 คะแนน (>6–8 ม.)";
      if (n <= 10) return "7 คะแนน (>8–10 ม.)";
      if (n <= 20) return "8 คะแนน (>10–20 ม.)";
      if (n <= 30) return "9 คะแนน (>20–30 ม.)";
      return "10 คะแนน (> 30 ม.)";
    }

    function f5ScoreText(m) {
      const n = Number(m);
      if (!Number.isFinite(n) || n <= 0) return "";
      if (n <= 2) return "1 คะแนน (≤ 2 ม.)";
      if (n < 6) return "2 คะแนน (>2–<6 ม.)";
      if (n < 10) return "3 คะแนน (6–<10 ม.)";
      if (n < 18) return "4 คะแนน (10–<18 ม.)";
      return "5 คะแนน (≥ 18 ม.)";
    }

    function escJs(s) {
      return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
    }

    function optionHtml(list, currentVal, placeholder = "— เลือก —") {
      const items = ['<option value="">' + escJs(placeholder) + '</option>'];
      const pairs = list.map(item => Array.isArray(item) ? item : [item, item]);
      const hasVal = currentVal && pairs.some(([v]) => v === currentVal);
      if (currentVal && !hasVal) {
        items.push('<option value="' + escJs(currentVal) + '" selected>' + escJs(currentVal) + '</option>');
      }
      for (const [v, label] of pairs) {
        items.push('<option value="' + escJs(v) + '"' + (v === currentVal ? ' selected' : '') + '>' + escJs(label) + '</option>');
      }
      return items.join('');
    }

    function normSurfaceChoice(raw) {
      const s = String(raw || '').toLowerCase();
      if (!s) return '';
      if (/คอนกรีต|คสล|concrete|ลาดยาง|แอสฟัล|asphalt|cape|sst|dst/.test(s)) return 'คอนกรีต/ลาดยาง';
      if (/หินคลุก|ลูกรัง|อิฐตัวหนอน|gravel|paving/.test(s)) return 'หินคลุก/ลูกรัง';
      if (/ดิน|น้ำ|ไม้|dirt|earth|water|wood/.test(s)) return 'ดิน/น้ำ/ไม้';
      return 'อื่นๆ';
    }

    function normF6Choice(raw) {
      const s = String(raw || '').trim();
      if (!s || /รอตรวจ/.test(s)) return '';
      if (s === 'อื่น ๆ') return 'อื่นๆ';
      return s;
    }

    function renderReviewDrawerHtml(r) {
      const savedReviewer = (() => { try { return localStorage.getItem('road_workbench_reviewer') || ''; } catch { return ''; } })();
      const reviewerVal = r.confirmedReviewer || savedReviewer;
      const f1Val = r.f1Confirmed || r.newF1 || '';
      const f2Val = r.f2Confirmed || r.newF2 || r.oldF2 || '';
      const f3Val = r.f3Confirmed || normSurfaceChoice(r.newF3 || r.oldF3 || r.osmF3);
      const f3SrcVal = r.f3ConfirmedSource || (r.newF3 ? (r.f3Source || 'หน่วยงานเจ้าของทาง') : r.oldF3 ? 'ค่าเดิม (ROAD)' : 'สำรวจภาคสนาม');
      const f4Val = r.f4ConfirmedM != null ? r.f4ConfirmedM : (r.newF4 !== '' && r.newF4 != null ? r.newF4 : (r.oldF4 !== '' && r.oldF4 != null ? r.oldF4 : ''));
      const f4SrcVal = r.f4ConfirmedSource || (r.newF4 !== '' && r.newF4 != null ? (r.f4Source || 'หน่วยงานเจ้าของทาง') : (r.oldF4 !== '' && r.oldF4 != null ? 'ค่าเดิม (ROAD)' : 'สำรวจภาคสนาม'));
      const f5Val = r.f5ConfirmedM != null ? r.f5ConfirmedM : (r.f5Doc !== '' && r.f5Doc != null ? r.f5Doc : (r.f5WholeM != null ? r.f5WholeM : (r.oldF5 != null ? r.oldF5 : '')));
      const f5SrcVal = r.f5ConfirmedSource || (r.f5Doc !== '' && r.f5Doc != null ? (r.f5DocSource || 'หน่วยงานเจ้าของทาง') : (r.f5WholeM != null ? 'วัดจากโฉนด (ตัดเศษ)' : (r.oldF5 != null ? 'ค่าเดิม (ROAD)' : 'สำรวจภาคสนาม')));
      const f6Val = normF6Choice(r.f6ConfirmedGroup || r.zGroup || '');
      const f7Val = r.f7ConfirmedStatus || (r.poiStatus === 'official_verified' ? 'ยืนยันยอด POI ทางการแล้ว' : 'รอข้อมูลระบบกลางกรมธนารักษ์');

      const f4Presets = [
        ['', 'เลือกแหล่งข้อมูล / กรอกเอง'],
        ...(r.oldF4 !== '' && r.oldF4 != null ? [['ค่าเดิม (ROAD)|' + r.oldF4, 'ใช้ค่าเดิม (' + r.oldF4 + ' ม.)']] : []),
        ...(r.newF4 !== '' && r.newF4 != null ? [[(r.f4Source || 'หน่วยงานเจ้าของทาง') + '|' + r.newF4, 'ใช้ ' + (r.f4Source || 'หน่วยงาน') + ' (' + r.newF4 + ' ม.)']] : []),
        ['สำรวจภาคสนาม|', 'กรอกค่าจากภาคสนามเอง']
      ];
      const f5Presets = [
        ['', 'เลือกแหล่งข้อมูล / กรอกเอง'],
        ...(r.oldF5 != null ? [['ค่าเดิม (ROAD)|' + r.oldF5, 'ใช้ค่าเดิม (' + r.oldF5 + ' ม.)']] : []),
        ...(r.f5Doc !== '' && r.f5Doc != null ? [[(r.f5DocSource || 'หน่วยงานเจ้าของทาง') + '|' + r.f5Doc, 'ใช้ ' + (r.f5DocSource || 'หน่วยงาน') + ' (' + r.f5Doc + ' ม.)']] : []),
        ...(r.f5WholeM != null ? [['วัดจากโฉนด (ตัดเศษ)|' + r.f5WholeM, 'ใช้โฉนดตัดเศษ (' + r.f5WholeM + ' ม.)']] : []),
        ['สำรวจภาคสนาม|', 'กรอกค่าจากภาคสนามเอง']
      ];

      return '<tr class="review-drawer-row no-print" id="unit-review-drawer" data-review-form="' + escJs(r.id) + '">'
        + '<td><div class="review-cell">'
        + '<span class="review-cell-label">ยืนยันผลทั้ง 7 ข้อ · ' + escJs(r.code) + '</span>'
        + '<input name="reviewer" required placeholder="ชื่อผู้ตรวจ *" value="' + escJs(reviewerVal) + '">'
        + '<input name="reason" placeholder="เหตุผล / หมายเหตุ (ถ้ามี)" value="' + escJs(r.confirmedReason || '') + '">'
        + '<button type="button" class="btn" style="font-size:11px;padding:4px 8px;text-align:left;" data-quick-reason="เข้าพื้นที่ไม่ได้ — ตรวจอัปเดตจาก PC/ภาพดาวเทียม/Street View">📍 เติมหมายเหตุ: เข้าพื้นที่ไม่ได้ (ตรวจผ่าน PC)</button>'
        + '<div class="review-actions-col">'
        + '<button type="button" class="btn primary" data-save-review="stay">บันทึก</button>'
        + '<button type="button" class="btn" data-save-review="next">บันทึก &amp; ถัดไป ▶</button>'
        + '<button type="button" class="btn" data-close-review>ปิด</button>'
        + '</div><div class="review-status-msg" role="status" aria-live="polite" data-review-msg></div>'
        + '</div></td>'
        + '<td><div class="review-cell"><span class="review-cell-label">ยืนยันข้อ 1</span><select name="f1Selected">' + optionHtml(F1_OPTIONS, f1Val, '— เลือกประเภท —') + '</select></div></td>'
        + '<td><div class="review-cell"><span class="review-cell-label">ยืนยันข้อ 2</span><select name="f2Selected">' + optionHtml(F2_OPTIONS, f2Val, '— เลือกการใช้ประโยชน์ —') + '</select></div></td>'
        + '<td><div class="review-cell"><span class="review-cell-label">ยืนยันข้อ 3</span><select name="f3Surface">' + optionHtml(F3_OPTIONS, f3Val, '— เลือกผิวทาง —') + '</select><select name="f3Source">' + optionHtml(['ค่าเดิม (ROAD)', r.f3Source || 'หน่วยงานเจ้าของทาง', 'สำรวจภาคสนาม'], f3SrcVal, 'แหล่งอ้างอิง') + '</select></div></td>'
        + '<td><div class="review-cell"><span class="review-cell-label">ยืนยันข้อ 4 (ม.)</span><select name="f4Preset" data-preset-for="f4WidthM">' + f4Presets.map(([v, l]) => '<option value="' + escJs(v) + '">' + escJs(l) + '</option>').join('') + '</select><input name="f4WidthM" type="number" step="0.1" min="0" placeholder="ความกว้าง (ม.)" value="' + escJs(f4Val) + '"><input type="hidden" name="f4Source" value="' + escJs(f4SrcVal) + '"><span class="review-hint"><span data-f4-score>' + escJs(f4ScoreText(f4Val)) + '</span> · <span data-src-label="f4">' + escJs(f4SrcVal) + '</span></span></div></td>'
        + '<td><div class="review-cell"><span class="review-cell-label">ยืนยันข้อ 5 (ม.)</span><select name="f5Preset" data-preset-for="f5RowM">' + f5Presets.map(([v, l]) => '<option value="' + escJs(v) + '">' + escJs(l) + '</option>').join('') + '</select><input name="f5RowM" type="number" step="0.1" min="0" placeholder="เขตทาง (ม.)" value="' + escJs(f5Val) + '"><input type="hidden" name="f5Source" value="' + escJs(f5SrcVal) + '"><span class="review-hint"><span data-f5-score>' + escJs(f5ScoreText(f5Val)) + '</span> · <span data-src-label="f5">' + escJs(f5SrcVal) + '</span></span></div></td>'
        + '<td><div class="review-cell"><span class="review-cell-label">ยืนยันข้อ 6</span><select name="f6Group">' + optionHtml(F6_OPTIONS, f6Val, '— กลุ่มผังเมือง —') + '</select><input name="f6Note" placeholder="หมายเหตุ/ฉบับกฎหมาย" value="' + escJs(r.f6ConfirmedNote || r.zLaw || '') + '"></div></td>'
        + '<td><div class="review-cell"><span class="review-cell-label">ยืนยันข้อ 7</span><select name="f7Status">' + optionHtml(F7_OPTIONS, f7Val, '— สถานะ POI —') + '</select><input name="f7Note" placeholder="หมายเหตุ" value="' + escJs(r.f7ConfirmedNote || '') + '"></div></td>'
        + '</tr>';
    }

    function filteredRows() {
      const q = document.getElementById("q-box").value.trim().toLowerCase();
      const f = document.getElementById("factor-filter").value;
      const filtered = DATA.filter(r => {
        if (mode === "diff" && !r.anyMajorDiff) return false;
        if (mode === "f5diff" && !r.f5BracketDiff) return false;
        if (mode === "boundary" && !r.f5NearB) return false;
        if (mode === "assessed" && !(r.newF1 || r.newF2 || r.zType)) return false;
        if (mode === "f5pass" && r.f5Status !== "estimate_review") return false;
        if (mode === "unconfirmed" && r.confirmedCount >= 7) return false;
        if (mode === "confirmed" && r.confirmedCount < 7) return false;
        if (mode === "src_field" && !(r.fieldRoundCount > 0 || r.fieldPhotoCount > 0)) return false;
        if (mode === "src_pc" && r.dataSourceMode !== "pc_only") return false;
        if (mode === "src_photos" && !(r.fieldPhotoCount > 0)) return false;
        if (mode === "f5insufficient" && !["insufficient_evidence","no_parcel_edges"].includes(r.f5Status)) return false;
        if (f && f !== "1" && !r.diffFactors.includes(Number(f))) return false;
        if (f === "1" && !r.newF1) return false;
        if (q) {
          const hay = [r.streetRn, r.code, r.id, r.name, r.streetValue, r.oldF2, r.newF2, r.oldF3, r.newF3, r.oldF5, r.newF5, r.zType, r.diffs.map(d => d.text).join(" ")].join(" ").toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const order = document.getElementById('sort-order').value;
      if (order === 'code') filtered.sort((a,b) => String(a.code).localeCompare(String(b.code), 'th', {numeric:true}));
      if (order === 'pending') filtered.sort((a,b) => a.confirmedCount - b.confirmedCount || String(a.code).localeCompare(String(b.code), 'th', {numeric:true}));
      return filtered;
    }

    function f5CellHtml(r) {
      const oldPart = r.oldF5 != null
        ? '<div class="cell-old">เดิม: ' + escJs(r.oldF5) + ' ม. (' + escJs(r.oldF5Score) + ' คะแนน)</div>'
        : '<div class="cell-old">เดิม: —</div>';
      let newPart = '';
      if (r.f5Doc != null && r.f5Doc !== "") {
        newPart += '<div class="cell-new">' + escJs(r.f5DocSource || 'หน่วยงานเจ้าของทาง') + ': <span class="badge b-ok">' + escJs(r.f5Doc) + ' ม.</span></div>';
      }
      if (r.dptPlanRow != null) {
        newPart += '<div class="cell-sub">ผังถนน DPT: ' + escJs(r.dptPlanRow) + ' ม.</div>';
      }
      if (r.f5Status === "estimate_review" && r.f5Median !== "") {
        const covPct = r.f5Coverage != null ? Math.round(r.f5Coverage * 100) + "%" : "";
        const badge = r.f5BracketDiff
          ? '<span class="badge b-danger">คนละช่วงคะแนน</span>'
          : (r.f5Diff != null && r.f5Diff !== 0 ? '<span class="badge b-ok">ช่วงเดียวกัน</span>' : '');
        const bound = r.f5NearB ? '<span class="badge b-warn">ใกล้เกณฑ์คะแนนข้อ 5</span>' : '';
        newPart += '<div class="cell-new">โฉนด: ' + escJs(r.f5Median) + ' ม. (' + escJs(r.newF5Score ?? '—') + ' คะแนน)</div>'
          + (badge || bound ? '<div>' + badge + bound + '</div>' : '')
          + (r.f5P25 !== "" && r.f5P25 != null ? '<div class="cell-sub">ช่วง p25–p75: ' + escJs(r.f5P25) + '–' + escJs(r.f5P75) + ' ม.' + (covPct ? ' · ครอบคลุม ' + escJs(covPct) : '') + '</div>' : '');
      } else if (r.f5Status === "insufficient_evidence") {
        newPart += '<div class="cell-new"><span class="badge b-warn">หลักฐานโฉนดไม่พอ</span></div>' + (r.f5Candidate ? '<div class="cell-sub">ค่าดิบประมาณ ' + escJs(r.f5Candidate) + ' ม.</div>' : '');
      } else if (r.f5Status === "no_parcel_edges") {
        newPart += '<div class="cell-sub">ไม่พบโฉนดใกล้ถนน</div>';
      } else {
        newPart += '<div class="cell-empty">ยังไม่วัดจากโฉนด</div>';
      }
      return oldPart + newPart;
    }

    function recomputeSourceMode(r) {
      const hasField = r.fieldRoundCount > 0 || r.fieldPhotoCount > 0;
      const confFactors = [];
      if (r.f1Confirmed) confFactors.push(1);
      if (r.f2Confirmed) confFactors.push(2);
      if (r.f3Confirmed) confFactors.push(3);
      if (r.f4ConfirmedM != null && r.f4ConfirmedM !== '') confFactors.push(4);
      if (r.f5ConfirmedM != null && r.f5ConfirmedM !== '') confFactors.push(5);
      if (r.f6ConfirmedGroup) confFactors.push(6);
      if (r.f7ConfirmedStatus) confFactors.push(7);
      const fSet = new Set(r.fieldFactors || []);
      const pcExtra = confFactors.filter(f => !fSet.has(f)).length;
      if (hasField && r.confirmedCount > 0) return pcExtra === 0 ? 'field_only' : 'hybrid';
      if (hasField) return 'field_pending';
      if (r.confirmedCount > 0) return 'pc_only';
      return 'pending';
    }

    function sourceBadgeHtml(r) {
      const m = r.dataSourceMode || 'pending';
      const photoPart = r.fieldPhotoCount > 0 ? '<span class="badge b-info">📷 ' + r.fieldPhotoCount + ' ภาพ</span>' : '';
      if (m === 'field_only') return '<span class="badge b-ok">📱 ภาคสนาม (มือถือ)</span>' + photoPart;
      if (m === 'hybrid') return '<span class="badge b-info">📱+🖥️ ผสม (มือถือ+PC)</span>' + photoPart;
      if (m === 'pc_only') return '<span class="badge b-warn">🖥️ PC อย่างเดียว</span>';
      if (m === 'field_pending') return '<span class="badge b-info">📱 มีผลมือถือรอตรวจ</span>' + photoPart;
      return '';
    }

    function render(forPrint = false) {
      if (savingReview && !forPrint) return;
      captureReviewDraft();
      const confirmedTotal = DATA.filter(r => r.confirmedCount >= 7).length;
      const unconfirmedTotal = DATA.length - confirmedTotal;
      const srcFieldOnly = DATA.filter(r => r.dataSourceMode === 'field_only').length;
      const srcHybrid = DATA.filter(r => r.dataSourceMode === 'hybrid').length;
      const srcPcOnly = DATA.filter(r => r.dataSourceMode === 'pc_only').length;
      const srcFieldPending = DATA.filter(r => r.dataSourceMode === 'field_pending').length;
      const srcAnyField = DATA.filter(r => r.fieldRoundCount > 0 || r.fieldPhotoCount > 0).length;
      const srcPhotos = DATA.filter(r => r.fieldPhotoCount > 0).length;
      const pillUnconf = document.getElementById("pill-unconfirmed");
      const pillConf = document.getElementById("pill-confirmed");
      if (pillUnconf) pillUnconf.textContent = "ยังไม่ยืนยัน (" + unconfirmedTotal.toLocaleString("th-TH") + ")";
      if (pillConf) pillConf.textContent = "ยืนยันครบ 7 ข้อ (" + confirmedTotal.toLocaleString("th-TH") + ")";
      const pField = document.getElementById("pill-src-field");
      const pPc = document.getElementById("pill-src-pc");
      const pPh = document.getElementById("pill-src-photos");
      if (pField) pField.textContent = "📱 ลงพื้นที่/ผสม (" + srcAnyField.toLocaleString("th-TH") + ")";
      if (pPc) pPc.textContent = "🖥️ PC อย่างเดียว (" + srcPcOnly.toLocaleString("th-TH") + ")";
      if (pPh) pPh.textContent = "📷 มีภาพถ่าย (" + srcPhotos.toLocaleString("th-TH") + ")";
      const strip = document.getElementById("source-summary-strip");
      if (strip) {
        strip.innerHTML = '<strong>ที่มาของข้อมูล:</strong>'
          + '<span>📱 ภาคสนามครบ <strong>' + srcFieldOnly.toLocaleString("th-TH") + '</strong></span>'
          + '<span>📱+🖥️ ผสม (มือถือ+PC) <strong>' + srcHybrid.toLocaleString("th-TH") + '</strong></span>'
          + '<span>🖥️ PC อย่างเดียว (เข้าไม่ถึง/ตรวจในระบบ) <strong>' + srcPcOnly.toLocaleString("th-TH") + '</strong></span>'
          + '<span>📱 มีผลมือถือรอตรวจ <strong>' + srcFieldPending.toLocaleString("th-TH") + '</strong></span>'
          + '<span>📷 มีภาพถ่าย <strong>' + srcPhotos.toLocaleString("th-TH") + '</strong> หน่วย</span>';
      }
      document.querySelectorAll("#mode-pills .pill").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.mode === mode);
      });
      document.querySelectorAll(".kpi[data-kpi-mode]").forEach(btn => {
        btn.classList.toggle("is-active", btn.dataset.kpiMode === mode);
      });
      const list = filteredRows();
      const visible = list.slice(0, showLimit);
      if (openPreviewId && !visible.some(r => r.id === openPreviewId)) openPreviewId = null;
      const tbody = document.getElementById("rows-body");
      if (!visible.length) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:28px;color:var(--muted);">ไม่พบรายการที่ตรงกับเงื่อนไขที่เลือก</td></tr>';
        document.getElementById("showing-label").textContent = 'แสดง 0 จาก 0 รายการ (ทั้งหมด ' + DATA.length.toLocaleString("th-TH") + ' หน่วย)';
        document.getElementById('page-info').textContent = 'ไม่พบหน่วยในตัวกรองนี้';
        document.getElementById("btn-more").hidden = true;
        document.getElementById("btn-all").hidden = true;
        return;
      }
      tbody.innerHTML = visible.map(r => {
        const diffPills = r.diffs.length
          ? '<div style="margin-top:6px;">' + r.diffs.map(d => '<span class="badge ' + (d.level === "high" ? "b-danger" : d.level === "medium" ? "b-warn" : "b-info") + '">' + escJs(d.text) + '</span>').join("") + '</div>'
          : '';

        const c1 = r.newF1
          ? '<div class="cell-new"><span class="badge b-info">' + escJs(r.newF1) + '</span></div>' + (r.f1Official ? '<div class="cell-sub">' + escJs(r.f1Official) + '</div>' : '<div class="cell-sub">' + escJs(r.f1Status) + '</div>')
          : r.f1Official
            ? '<div class="cell-new"><span class="badge b-warn">' + escJs(r.f1Official) + '</span></div><div class="cell-sub">รอตรวจบทบาทจริง</div>'
            : r.f1OsmHw
              ? '<div class="cell-sub">OSM: ' + escJs(r.f1OsmHw) + '</div>'
              : '<div class="cell-empty">' + (r.f1Checked ? 'ไม่ซ้อน ทล./ทช.' : 'รอตรวจ') + '</div>';

        const isRawLddTransport = /^(ถนน|ทางรถไฟ|สนามบิน)/u.test(String(r.f2LddTop || '').trim());
        const c2 = '<div class="cell-old">เดิม: ' + escJs(r.oldF2 || "—") + '</div>'
          + (r.newF2
            ? '<div class="cell-new"><span class="badge ' + (r.f2Changed ? 'b-danger' : 'b-ok') + '">' + escJs(r.newF2) + '</span></div>' + (r.f2LddTop ? '<div class="cell-sub">' + escJs(r.f2LddSource) + ': ' + escJs(r.f2LddTop) + '</div>' : '')
            : r.f2LddTop
              ? '<div class="cell-new"><span class="badge b-warn">รอผู้ตรวจยืนยัน</span></div><div class="cell-sub">ชั้น ' + escJs(r.f2LddSource) + ' พบ “' + escJs(r.f2LddTop) + '”' + (isRawLddTransport ? ' (ไม่ใช่หมวดข้อ 2 ในคู่มือ)' : ' (ต้องแยกประเภทจากสภาพจริง)') + '</div>'
              : '<div class="cell-empty">รอวิเคราะห์</div>');

        const c3 = '<div class="cell-old">เดิม: ' + escJs(r.oldF3 || "—") + '</div>'
          + (r.newF3
            ? '<div class="cell-new"><span class="badge ' + (r.f3Changed ? 'b-danger' : 'b-ok') + '">' + escJs(r.newF3) + '</span></div>' + (r.f3Source ? '<div class="cell-sub">ที่มา: ' + escJs(r.f3Source) + '</div>' : '')
            : r.osmF3
              ? '<div class="cell-sub">OSM: ' + escJs(r.osmF3) + '</div>'
              : '');

        const c4 = '<div class="cell-old">เดิม: ' + (r.oldF4 !== "" && r.oldF4 != null ? escJs(r.oldF4) + ' ม.' : '—') + '</div>'
          + (r.newF4 !== "" && r.newF4 != null
            ? '<div class="cell-new"><span class="badge ' + (r.f4Changed ? 'b-danger' : 'b-ok') + '">' + escJs(r.newF4) + ' ม.' + (r.f4Diff != null && r.f4Changed ? ' (' + (r.f4Diff > 0 ? '+' : '') + r.f4Diff + ')' : '') + '</span></div>' + (r.f4Source ? '<div class="cell-sub">ที่มา: ' + escJs(r.f4Source) + '</div>' : '')
            : (r.osmWidth > 0 || r.osmLanes > 0)
              ? '<div class="cell-sub">OSM: ' + [r.osmWidth > 0 ? r.osmWidth + ' ม.' : '', r.osmLanes > 0 ? r.osmLanes + ' ช่อง' : ''].filter(Boolean).join(' · ') + '</div>'
              : '');

        const c5Class = r.f5BracketDiff ? "cell-diff-high" : r.f5ValueDiff || r.f5NearB ? "cell-diff-med" : (r.f5Status === "estimate_review" ? "cell-ok" : "");
        const c6 = r.zType
          ? '<div class="cell-new">' + escJs(r.zType) + '</div><div class="cell-sub">' + escJs(r.zGroup) + (r.zPct ? ' · ' + escJs(r.zPct) + '%' : '') + '</div>' + (r.zLaw ? '<div class="cell-sub">กฎฯ ' + escJs(r.zLaw) + '</div>' : '') + (r.zWarn ? '<span class="badge b-warn">รวม >100%</span>' : '')
          : '<div class="cell-empty">รอซ้อนผังเมือง</div>';

        const ringSum = r.poiRings.every(v => v === "" || v == null) ? null : r.poiRings.reduce((a, b) => a + (Number(b) || 0), 0);
        const c7 = ringSum != null
          ? '<div class="cell-new">' + ringSum.toLocaleString("th-TH") + ' จุด</div><div class="cell-sub">ช่วง 1–4: ' + escJs(r.poiRings.join(" / ")) + '</div>'
          : '<div class="cell-empty">' + (r.poiStatus === "unsearched" ? "ยังไม่ค้น" : escJs(r.poiStatus)) + '</div>';

        const unitHref = '/?unit=' + encodeURIComponent(r.id) + '&expand=1';
        const previewHref = '/?unit=' + encodeURIComponent(r.id) + '&mapOnly=1';
        const isPreviewOpen = openPreviewId === r.id;
        const isReviewOpen = openReviewId === r.id;
        const previewAttrs = ' data-preview-id="' + escJs(r.id) + '" aria-expanded="' + isPreviewOpen + '" aria-controls="unit-map-preview"';
        const rnPart = r.streetRn ? '<span class="unit-rn">RN ' + escJs(r.streetRn) + '</span>' : '';
        const valLine = r.streetValue != null ? '<div class="unit-price">ราคาเดิม ' + r.streetValue.toLocaleString("th-TH") + ' บ./ตร.ว.</div>' : '';
        const confirmBadge = r.confirmedCount >= 7
          ? '<span class="badge b-confirmed">✓ ยืนยันครบ 7/7' + (r.confirmedReviewer ? ' · ' + escJs(r.confirmedReviewer) : '') + '</span>'
          : r.confirmedCount > 0
            ? '<span class="badge b-warn">ยืนยันแล้ว ' + r.confirmedCount + '/7' + (r.confirmedReviewer ? ' · ' + escJs(r.confirmedReviewer) : '') + '</span>'
            : '<span class="badge b-muted">ยังไม่ยืนยัน</span>';
        const reviewBtn = '<button type="button" class="review-toggle-btn no-print' + (isReviewOpen ? ' is-open' : '') + '" data-review-id="' + escJs(r.id) + '">' + (isReviewOpen ? 'ปิดแผงยืนยัน ▴' : '✓ ตรวจ / ยืนยัน ▾') + '</button>';
        const c3Conf = r.f3Confirmed ? '<div class="cell-confirmed">✓ ยืนยัน: ' + escJs(r.f3Confirmed) + '</div>' : '';
        const c4Conf = r.f4ConfirmedM != null ? '<div class="cell-confirmed">✓ ยืนยัน: ' + r.f4ConfirmedM + ' ม.</div>' : '';
        const c5Conf = r.f5ConfirmedM != null ? '<div class="cell-confirmed">✓ ยืนยัน: ' + r.f5ConfirmedM + ' ม.</div>' : '';
        const c6Conf = r.f6ConfirmedGroup ? '<div class="cell-confirmed">✓ ยืนยัน: ' + escJs(r.f6ConfirmedGroup) + '</div>' : '';
        const c7Conf = r.f7ConfirmedStatus ? '<div class="cell-confirmed">✓ ' + escJs(r.f7ConfirmedStatus) + '</div>' : '';
        return '<tr>'
          + '<td><div class="unit-head"><button type="button" class="unit-code unit-preview-toggle"' + previewAttrs + '>' + escJs(r.code) + '</button>' + rnPart + '</div>'
          + '<div class="unit-title"><button type="button" class="unit-preview-toggle"' + previewAttrs + '>' + escJs(r.name) + '</button><a class="unit-link-hint no-print" href="' + unitHref + '" target="road-data-workbench">เปิดหน้าแผนที่ ↗</a></div>'
          + valLine
          + '<div style="margin-top:5px;">' + confirmBadge + sourceBadgeHtml(r) + '</div>'
          + (r.confirmedReason ? '<div class="cell-sub" style="color:var(--ink-2);">📝 ' + escJs(r.confirmedReason) + '</div>' : '')
          + diffPills
          + '<div>' + reviewBtn + '</div></td>'
          + '<td>' + c1 + '</td>'
          + '<td class="' + (r.f2Changed ? 'cell-diff-high' : '') + '">' + c2 + '</td>'
          + '<td class="' + (r.f3Changed ? 'cell-diff-high' : '') + '">' + c3 + c3Conf + '</td>'
          + '<td class="' + (r.f4Changed ? 'cell-diff-high' : '') + '">' + c4 + c4Conf + '</td>'
          + '<td class="' + c5Class + '">' + f5CellHtml(r) + c5Conf + '</td>'
          + '<td>' + c6 + c6Conf + '</td>'
          + '<td>' + c7 + c7Conf + '</td>'
          + '</tr>'
          + (isReviewOpen ? renderReviewDrawerHtml(r) : '')
          + (isPreviewOpen ? '<tr class="unit-preview-row no-print" id="unit-map-preview"><td colspan="8"><div class="unit-preview-panel">'
            + '<div class="unit-preview-head"><strong>แผนที่หน่วย ' + escJs(r.code) + ' · ' + escJs(r.name) + '</strong><div class="unit-preview-actions"><button type="button" class="unit-preview-close" data-close-preview aria-label="ปิดแผนที่หน่วย ' + escJs(r.code) + '">✕ ปิดแผนที่</button><a href="' + unitHref + '" target="road-data-workbench">เปิดหน้าแผนที่เต็ม ↗</a></div></div>'
            + '<iframe class="unit-preview-map" src="' + previewHref + '" title="แผนที่หน่วย ' + escJs(r.code) + '" loading="lazy"></iframe>'
            + '</div></td></tr>' : '');
      }).join("");

      restoreReviewDraft();
      document.getElementById("showing-label").textContent =
        "แสดง " + visible.length.toLocaleString("th-TH") + " จาก " + list.length.toLocaleString("th-TH") + " หน่วย";
      document.getElementById("page-info").textContent =
        visible.length < list.length ? "เหลืออีก " + (list.length - visible.length).toLocaleString("th-TH") + " หน่วย" : "แสดงครบทั้งหมดในตัวกรองนี้แล้ว";
      document.getElementById("btn-more").hidden = visible.length >= list.length;
      document.getElementById("btn-all").hidden = visible.length >= list.length;
    }

    document.querySelectorAll("#mode-pills .pill").forEach(btn => {
      btn.addEventListener("click", () => { mode = btn.dataset.mode; showLimit = 120; render(); });
    });
    document.querySelectorAll(".kpi[data-kpi-mode]").forEach(btn => {
      btn.addEventListener("click", () => { mode = btn.dataset.kpiMode; showLimit = 120; render(); });
    });
    document.getElementById("q-box").addEventListener("input", () => { showLimit = 120; render(); });
    document.getElementById("factor-filter").addEventListener("change", () => { showLimit = 120; render(); });
    document.getElementById("btn-more").addEventListener("click", () => { showLimit += 150; render(); });
    document.getElementById('sort-order').addEventListener('change', () => { showLimit = 120; render(); });
    window.addEventListener('beforeprint', () => {
      if (printLimit !== null) return;
      printLimit = showLimit; showLimit = DATA.length; render(true);
    });
    window.addEventListener('afterprint', () => {
      if (printLimit === null) return;
      showLimit = printLimit; printLimit = null; render();
    });
    document.getElementById('btn-print-report').addEventListener('click', () => window.print());
    document.getElementById("btn-all").addEventListener("click", () => { showLimit = DATA.length; render(); });
    document.getElementById("rows-body").addEventListener("change", event => {
      const preset = event.target.closest("[data-preset-for]");
      if (preset && preset.value) {
        const panel = preset.closest("[data-review-form]");
        const [srcLabel, valStr] = preset.value.split("|");
        const targetName = preset.dataset.presetFor;
        const input = panel?.querySelector('input[name="' + targetName + '"]');
        if (input && valStr !== undefined && valStr !== '') input.value = valStr;
        const isF5 = targetName === 'f5RowM';
        const srcInput = panel?.querySelector('input[name="' + (isF5 ? 'f5Source' : 'f4Source') + '"]');
        const srcSpan = panel?.querySelector('[data-src-label="' + (isF5 ? 'f5' : 'f4') + '"]');
        if (srcInput) srcInput.value = srcLabel || 'สำรวจภาคสนาม';
        if (srcSpan) srcSpan.textContent = srcLabel || 'สำรวจภาคสนาม';
        if (isF5) {
          const scoreEl = panel?.querySelector('[data-f5-score]');
          if (scoreEl) scoreEl.textContent = f5ScoreText(input?.value);
        } else {
          const scoreEl = panel?.querySelector('[data-f4-score]');
          if (scoreEl) scoreEl.textContent = f4ScoreText(input?.value);
        }
      }
    });
    document.getElementById("rows-body").addEventListener("input", event => {
      if (event.target.matches('input[name="f5RowM"]')) {
        const panel = event.target.closest("[data-review-form]");
        const scoreEl = panel?.querySelector('[data-f5-score]');
        if (scoreEl) scoreEl.textContent = f5ScoreText(event.target.value);
        const srcIn = panel?.querySelector('input[name="f5Source"]');
        if (srcIn) srcIn.value = 'สำรวจภาคสนาม';
      } else if (event.target.matches('input[name="f4WidthM"]')) {
        const panel = event.target.closest("[data-review-form]");
        const scoreEl = panel?.querySelector('[data-f4-score]');
        if (scoreEl) scoreEl.textContent = f4ScoreText(event.target.value);
        const srcIn = panel?.querySelector('input[name="f4Source"]');
        if (srcIn) srcIn.value = 'สำรวจภาคสนาม';
      }
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && (openReviewId || openPreviewId)) {
        openReviewId = null;
        openPreviewId = null;
        render();
      }
    });
    document.getElementById("rows-body").addEventListener("click", async event => {
      const quickReason = event.target.closest("[data-quick-reason]");
      if (quickReason) {
        const panel = quickReason.closest("[data-review-form]");
        const input = panel?.querySelector('input[name="reason"]');
        if (input) { input.value = quickReason.dataset.quickReason || ''; input.focus(); }
        return;
      }
      if (event.target.closest("[data-close-review]")) {
        openReviewId = null;
        render();
        return;
      }
      const saveBtn = event.target.closest("[data-save-review]");
      if (saveBtn) {
        if (savingReview) return;
        const panel = saveBtn.closest("[data-review-form]");
        const unitId = panel?.dataset.reviewForm;
        const msgEl = panel?.querySelector("[data-review-msg]");
        const val = name => panel?.querySelector('[name="' + name + '"]')?.value?.trim() || '';
        const reviewer = val("reviewer");
        if (!reviewer) {
          if (msgEl) { msgEl.className = "review-status-msg is-err"; msgEl.textContent = "กรุณาระบุชื่อผู้ตรวจก่อนบันทึก"; }
          panel?.querySelector('[name="reviewer"]')?.focus();
          return;
        }
        try { localStorage.setItem('road_workbench_reviewer', reviewer); } catch {}
        const panelBtns = [...(panel?.querySelectorAll('[data-save-review],[data-close-review]') || [])];
        captureReviewDraft();
        savingReview = true;
        panelBtns.forEach(b => { b.disabled = true; });
        const beforeList = filteredRows();
        const beforeIdx = beforeList.findIndex(item => item.id === unitId);
        const nextRowId = (beforeIdx >= 0 && beforeIdx + 1 < beforeList.length) ? beforeList[beforeIdx + 1].id : null;
        if (msgEl) { msgEl.className = "review-status-msg"; msgEl.textContent = "กำลังบันทึกผลยืนยัน…"; }
        try {
          const res = await fetch('/api/unit-factor-confirmations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              unitId,
              geometryVersion: DATA.find(item => item.id === unitId)?.geometryVersion,
              reviewSignature: DATA.find(item => item.id === unitId)?.reviewSignature,
              year: DATA.find(item => item.id === unitId)?.reviewYear,
              reviewer,
              reason: val("reason"),
              f1Selected: val("f1Selected"),
              f2Selected: val("f2Selected"),
              f3Surface: val("f3Surface"),
              f3Source: val("f3Source"),
              f4WidthM: val("f4WidthM"),
              f4Source: val("f4Source"),
              f5RowM: val("f5RowM"),
              f5Source: val("f5Source"),
              f6Group: val("f6Group"),
              f6Note: val("f6Note"),
              f7Status: val("f7Status"),
              f7Note: val("f7Note")
            })
          });
          const rawText = await res.text();
          let saved = {};
          try { saved = JSON.parse(rawText); } catch {}
          if (!res.ok) throw Error(saved.error || ('บันทึกไม่สำเร็จ (HTTP ' + res.status + ')'));
          const rowObj = DATA.find(item => item.id === unitId);
          if (rowObj) {
            rowObj.confirmedCount = saved.confirmedCount;
            rowObj.reviewSignature = saved.reviewSignature;
            rowObj.confirmedReviewer = saved.reviewer;
            rowObj.confirmedAt = saved.confirmedAt;
            rowObj.confirmedReason = saved.reason;
            rowObj.f1Confirmed = saved.f1Selected;
            if (saved.f1Selected) { rowObj.newF1 = saved.f1Selected; rowObj.f1Status = 'ยืนยันแล้ว'; }
            rowObj.f2Confirmed = saved.f2Selected;
            if (saved.f2Selected) { rowObj.newF2 = saved.f2Selected; }
            rowObj.f3Confirmed = saved.f3Surface;
            rowObj.f3ConfirmedSource = saved.f3Source;
            rowObj.f4ConfirmedM = saved.f4WidthM;
            rowObj.f4ConfirmedSource = saved.f4Source;
            rowObj.f5ConfirmedM = saved.f5RowM;
            rowObj.f5ConfirmedSource = saved.f5Source;
            rowObj.f6ConfirmedGroup = saved.f6Group;
            rowObj.f6ConfirmedNote = saved.f6Note;
            rowObj.f7ConfirmedStatus = saved.f7Status;
            rowObj.f7ConfirmedNote = saved.f7Note;
            rowObj.dataSourceMode = recomputeSourceMode(rowObj);
          }
          reviewDrafts.delete(unitId);
          document.querySelector('[data-review-form]')?.removeAttribute('data-review-form');
          savingReview = false;
          if (saveBtn.dataset.saveReview === 'next') {
            openReviewId = nextRowId;
          } else {
            openReviewId = null;
          }
          render();
          if (openReviewId) document.getElementById("unit-review-drawer")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        } catch (err) {
          if (msgEl) { msgEl.className = "review-status-msg is-err"; msgEl.textContent = err.message; }
        } finally {
          savingReview = false;
          panelBtns.forEach(b => { b.disabled = false; });
        }
        return;
      }
      const reviewToggle = event.target.closest("[data-review-id]");
      if (reviewToggle) {
        openReviewId = openReviewId === reviewToggle.dataset.reviewId ? null : reviewToggle.dataset.reviewId;
        render();
        if (openReviewId) document.getElementById("unit-review-drawer")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      if (event.target.closest("[data-close-preview]")) {
        const unitId = openPreviewId;
        openPreviewId = null;
        render();
        [...document.querySelectorAll("[data-preview-id]")].find(button => button.dataset.previewId === unitId)?.focus({ preventScroll: true });
        return;
      }
      const toggle = event.target.closest("[data-preview-id]");
      if (!toggle) return;
      openPreviewId = openPreviewId === toggle.dataset.previewId ? null : toggle.dataset.previewId;
      render();
      if (openPreviewId) document.getElementById("unit-map-preview")?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
    document.getElementById("btn-export-csv").addEventListener("click", () => {
      const list = filteredRows();
      const headers = ["STREET_RN", "STREET_CODE", "name", "STREET_VALUE", "branch", "dataSourceMode", "fieldRoundCount", "fieldPhotoCount", "confirmedCount", "confirmedReviewer", "confirmedReason", "f1Confirmed", "f2Confirmed", "f3Confirmed", "f4ConfirmedM", "f5ConfirmedM", "f6ConfirmedGroup", "f7ConfirmedStatus", "oldF2", "newF2", "oldF3", "newF3", "oldF4", "newF4", "oldF5", "oldF5Score", "f5Median", "newF5Score", "f5BracketDiff", "diffs"];
      const csvCell = v => '"' + (/^[=+@-]/u.test(String(v ?? "").trimStart()) ? "'" : "") + String(v ?? "").replace(/"/g, '""') + '"';
      const valFor = (r, h) => h === "STREET_RN" ? r.streetRn : h === "STREET_CODE" ? r.code : h === "STREET_VALUE" ? (r.streetValue ?? "") : h === "diffs" ? r.diffs.map(d => d.text).join(" | ") : r[h];
      const lines = [headers.join(","), ...list.map(r => headers.map(h => csvCell(valFor(r, h))).join(","))];
      const blob = new Blob(["\\uFEFF" + lines.join("\\r\\n")], { type: "text/csv;charset=utf-8;" });
      const a = document.createElement("a");
      const csvUrl = URL.createObjectURL(blob);
      a.href = csvUrl;
      a.download = "factor-7-comparison-filtered.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(csvUrl), 2000);
    });

    render();
  </script>
</body>
</html>`;
}
