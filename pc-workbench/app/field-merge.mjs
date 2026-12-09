// Deterministic, order-independent per-field merge across multiple officers/devices.
// Never uses device clocks to resolve conflicts; conflicting values are surfaced for PC reviewer choice.

export function normalizeDeviceId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (!/^[a-zA-Z0-9._-]{3,80}$/.test(raw)) {
    throw Error('รหัสเครื่องผู้สำรวจไม่ถูกต้อง');
  }
  return raw;
}

export function sessionRecordId(recordId, deviceId = '') {
  const id = String(recordId || '').trim();
  const dev = normalizeDeviceId(deviceId);
  return dev ? `${id}::${dev}` : id;
}

export function parseEditedFields(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export function sanitizeEditedFields(raw) {
  const obj = parseEditedFields(raw);
  const out = {};
  for (const [key, entry] of Object.entries(obj)) {
    if (!/^[a-zA-Z0-9_]{1,32}$/.test(key)) continue;
    if (!entry || typeof entry !== 'object') continue;
    const state = entry.state === 'cleared' ? 'cleared' : entry.state === 'set' ? 'set' : '';
    if (!state) continue;
    out[key] = {
      state,
      at: String(entry.at || '').slice(0, 40),
      reviewer: String(entry.reviewer || '').trim().slice(0, 80)
    };
  }
  return out;
}

function normText(v) {
  return v == null ? '' : String(v).trim();
}

function normNum(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function mergeFieldContributions(contributions) {
  if (!contributions.length) {
    return { status: 'empty', value: null, contributors: [], options: [], conflict: false };
  }
  const byVal = new Map();
  for (const c of contributions) {
    const key = typeof c.value === 'number' ? String(c.value) : String(c.value);
    if (!byVal.has(key)) byVal.set(key, { value: c.value, contributors: [] });
    byVal.get(key).contributors.push({
      deviceId: c.deviceId,
      reviewer: c.reviewer,
      surveyedAt: c.surveyedAt
    });
  }
  // Sort deterministically so import order NEVER changes output
  const options = [...byVal.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'th'))
    .map(([, entry]) => ({
      value: entry.value,
      contributors: entry.contributors.sort((a, b) =>
        a.reviewer.localeCompare(b.reviewer, 'th') || a.deviceId.localeCompare(b.deviceId)
      )
    }));
  if (options.length === 1) {
    const only = options[0];
    return {
      status: only.contributors.length > 1 ? 'agreed' : 'single',
      value: only.value,
      contributors: only.contributors,
      options,
      conflict: false
    };
  }
  return {
    status: 'conflict',
    value: null,
    contributors: options.flatMap(o => o.contributors),
    options,
    conflict: true
  };
}

function latestPerDevice(rows) {
  // Keep latest row per device_id (for legacy rows with empty device_id, group under '')
  const map = new Map();
  for (const row of rows || []) {
    const devKey = String(row.device_id || '').trim();
    const prev = map.get(devKey);
    if (!prev || (Number(row.id) || 0) >= (Number(prev.id) || 0)) {
      map.set(devKey, row);
    }
  }
  return [...map.values()].sort((a, b) =>
    String(a.reviewer || '').localeCompare(String(b.reviewer || ''), 'th')
    || String(a.device_id || '').localeCompare(String(b.device_id || ''))
  );
}

export function mergeUnitDeviceSurveys(rows) {
  const latest = latestPerDevice(rows);
  const factors = {};
  const conflictFactors = [];
  const filledFactors = [];
  const factorDefs = [
    [1, 'f1', 'text'],
    [2, 'f2', 'text'],
    [3, 'f3', 'text'],
    [4, 'f4', 'num'],
    [5, 'f5', 'num'],
    [6, 'f6', 'text'],
    [7, 'f7', 'text']
  ];

  for (const [num, col, kind] of factorDefs) {
    const contributions = [];
    for (const row of latest) {
      const edited = parseEditedFields(row.edited_fields_json);
      if (edited[col]?.state === 'cleared') continue;
      const val = kind === 'num' ? normNum(row[col]) : normText(row[col]);
      if (val === '' || val == null) continue;
      contributions.push({
        value: val,
        deviceId: String(row.device_id || ''),
        reviewer: String(row.reviewer || 'เจ้าหน้าที่ภาคสนาม'),
        surveyedAt: String(row.surveyed_at || '')
      });
    }
    const merged = mergeFieldContributions(contributions);
    factors[num] = merged;
    if (merged.conflict) conflictFactors.push(num);
    if (merged.status !== 'empty') filledFactors.push(num);
  }

  const notes = latest
    .map(r => ({
      deviceId: String(r.device_id || ''),
      reviewer: String(r.reviewer || 'เจ้าหน้าที่ภาคสนาม'),
      note: normText(r.note),
      surveyedAt: String(r.surveyed_at || '')
    }))
    .filter(n => n.note);

  const devices = latest.map(r => ({
    deviceId: String(r.device_id || ''),
    reviewer: String(r.reviewer || 'เจ้าหน้าที่ภาคสนาม'),
    surveyedAt: String(r.surveyed_at || ''),
    roundNo: Number(r.round_no) || 1,
    photoCount: Number(r.photo_count) || 0,
    f1: normText(r.f1),
    f2: normText(r.f2),
    f3: normText(r.f3),
    f4: normNum(r.f4),
    f5: normNum(r.f5),
    f6: normText(r.f6),
    f7: normText(r.f7),
    note: normText(r.note)
  }));

  return {
    deviceCount: devices.length,
    devices,
    factors,
    notes,
    conflictFactors,
    filledFactors,
    allSevenFilled: filledFactors.length === 7 && conflictFactors.length === 0
  };
}

export function mergeSalesDeviceSurveys(rows) {
  const latest = latestPerDevice(rows);
  const fieldDefs = [
    ['landCondition', 'land_condition', 'text'],
    ['constrStatus', 'constr_status', 'text'],
    ['marketPricePWah', 'market_price_p_wah', 'num']
  ];
  const fields = {};
  const conflictFields = [];

  for (const [key, col, kind] of fieldDefs) {
    const contributions = [];
    for (const row of latest) {
      const edited = parseEditedFields(row.edited_fields_json);
      if (edited[key]?.state === 'cleared' || edited[col]?.state === 'cleared') continue;
      const val = kind === 'num' ? normNum(row[col]) : normText(row[col]);
      if (val === '' || val == null) continue;
      contributions.push({
        value: val,
        deviceId: String(row.device_id || ''),
        reviewer: String(row.reviewer || 'เจ้าหน้าที่ภาคสนาม'),
        surveyedAt: String(row.surveyed_at || '')
      });
    }
    const merged = mergeFieldContributions(contributions);
    fields[key] = merged;
    if (merged.conflict) conflictFields.push(key);
  }

  const notes = latest
    .map(r => ({
      deviceId: String(r.device_id || ''),
      reviewer: String(r.reviewer || 'เจ้าหน้าที่ภาคสนาม'),
      note: normText(r.note),
      surveyedAt: String(r.surveyed_at || '')
    }))
    .filter(n => n.note);

  const devices = latest.map(r => ({
    deviceId: String(r.device_id || ''),
    reviewer: String(r.reviewer || 'เจ้าหน้าที่ภาคสนาม'),
    surveyedAt: String(r.surveyed_at || ''),
    surveyStatus: String(r.survey_status || 'ready'),
    landCondition: normText(r.land_condition),
    constrStatus: normText(r.constr_status),
    marketPricePWah: normNum(r.market_price_p_wah),
    note: normText(r.note),
    photoCount: Number(r.photo_count) || 0
  }));

  return {
    deviceCount: devices.length,
    devices,
    fields,
    notes,
    conflictFields
  };
}
