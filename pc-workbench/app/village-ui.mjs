import { commonAreaPercent, fieldsForVillageFactor, villageFactorProgress, villageFactors } from './village-factor-fields.mjs';

const $ = id => document.getElementById(id);
const panel = $('village-workspace');
const branch = $('village-branch');
const year = $('village-year');
const query = $('village-query');
const unit = $('village-unit');
const form = $('village-form');
const history = $('village-history');
const save = $('village-save');
const status = $('village-selection-status');
const saveStatus = $('village-save-status');
const fieldInputs = new Map();
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Bangkok' }).format(new Date());
const number = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 });
let activeYear = String(Number(today().slice(0, 4)) + 543);
let activeBranch = '';
let rows = [];
let opened = null;
let requestNumber = 0;
let dirty = false;
let initialized = false;
let inputsLocked = false;
year.value = activeYear;

const roadBasis = {
  inside_point: 'จุด INSIDE อยู่ในเขตหมู่บ้านและชื่อตรง',
  inside_point_similar: 'จุด INSIDE อยู่ในเขตหมู่บ้านและชื่อใกล้เคียง',
  inside_point_outside: 'จุด INSIDE ของถนนอยู่นอกเขตหมู่บ้าน รอตรวจ',
  name_review: 'จุด INSIDE อยู่ในเขต แต่ชื่อยังเทียบไม่ได้ รอตรวจ',
  contained: 'รูปถนนส่วนใหญ่อยู่ในแนวหมู่บ้าน',
  aligned_edge: 'แนวถนนชิดขอบหมู่บ้านตลอดช่วง',
  name: 'ตำแหน่งสอดคล้องและชื่อตรง',
  interior_points: 'จุดภายในรูปถนนอยู่ในหมู่บ้านและชื่อสอดคล้องกัน',
  similar_name: 'ตำแหน่งสอดคล้องและชื่อสะกดใกล้เคียง',
  ambiguous: 'ซ้อนกับหมู่บ้านหลายหน่วย รอตรวจ',
  competing_names: 'พบถนนหลายชื่อในแนวเดียวกัน รอตรวจความเป็นถนนของหมู่บ้าน',
  boundary_geometry: 'รูปถนนซ้อนแนวหมู่บ้าน แต่ชื่อยังไม่สนับสนุนการจับคู่ รอตรวจ',
  through_road: 'แนวถนนยื่นออกนอกหมู่บ้านทั้งสองด้าน รอตรวจ',
  crossing: 'คร่อมแนวเขต รอตรวจ',
  near_edge: 'อยู่ชิดแนวเขต รอตรวจ'
};

for (const factor of villageFactors) {
  const group = document.createElement('div');
  group.className = 'village-factor';
  const fields = fieldsForVillageFactor(factor);
  if (fields[0].key !== `f${factor.number}`) {
    const title = document.createElement('strong');
    title.textContent = `${factor.number}. ${factor.title}`;
    group.append(title);
  }
  for (const [index, field] of fields.entries()) {
    const label = document.createElement('label');
    label.textContent = index === 0 && field.key === `f${factor.number}` ? `${factor.number}. ${field.label}` : field.label;
    const input = document.createElement(field.options ? 'select' : 'input');
    input.id = `village-factor-${field.key}`;
    if (field.options) input.append(new Option('ยังไม่ระบุ', ''), ...field.options.map(value => new Option(value, value)));
    else if (field.min != null) {
      input.type = 'number';
      input.step = 'any';
      input.min = field.min;
      if (field.max != null) input.max = field.max;
    } else input.maxLength = 2000;
    label.append(input);
    group.append(label);
    fieldInputs.set(field.key, input);
  }
  if (factor.hint) {
    const hint = document.createElement('small');
    hint.textContent = factor.hint;
    group.append(hint);
  }
  if (factor.number === 10) {
    const output = document.createElement('output');
    output.id = 'village-common-area';
    output.setAttribute('for', 'village-factor-projectArea village-factor-soldArea');
    group.append(output);
  }
  $(factor.number <= 7 ? 'village-common-fields' : 'village-specific-fields').append(group);
}

function currentValues() {
  return Object.fromEntries(Array.from(fieldInputs, ([key, input]) => [key, input.value.trim()]));
}

function updateArea() {
  const values = currentValues();
  const area = commonAreaPercent(values);
  $('village-common-area').textContent = area != null ? `พื้นที่ส่วนกลาง ${number.format(area)}%`
    : values.projectArea && values.soldArea ? 'ตรวจสอบตัวเลขพื้นที่โครงการและพื้นที่แปลงจำหน่าย' : 'กรอกพื้นที่ทั้งสองช่องเพื่อคำนวณร้อยละ';
}

async function api(path, body) {
  const response = await fetch(path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  } : {});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'เปิดข้อมูลหมู่บ้านไม่สำเร็จ');
  return data;
}

function displayName(row) {
  return row.name || row.code || `BLOCK_FIX #${row.source_fid}`;
}

function renderUnits() {
  const term = query.value.trim().toLocaleLowerCase('th');
  const activeId = opened?.unit.id || '';
  const filtered = rows.filter(row => (!activeBranch || row.branch_code === activeBranch) &&
    `${row.name} ${row.code} ${row.source_ref} ${row.source_fid}`.toLocaleLowerCase('th').includes(term));
  unit.replaceChildren(new Option('เลือกหน่วยหมู่บ้าน', ''));
  for (const row of filtered) {
    unit.append(new Option(`${displayName(row)} · ${row.branch_code} · ${row.filled}/14`, row.id));
  }
  if (opened && !filtered.some(row => row.id === activeId)) {
    unit.append(new Option(`${displayName(opened.unit)} · หน่วยที่กำลังเปิด`, activeId));
  }
  unit.value = activeId;
  unit.disabled = inputsLocked || (!filtered.length && !opened);
  const scopeHasVillages = rows.some(row => !activeBranch || row.branch_code === activeBranch);
  status.textContent = scopeHasVillages ? `พบ ${number.format(filtered.length)} หน่วยในตัวกรอง`
    : activeBranch ? `สำนักงาน ${activeBranch} ไม่มีหน่วย BLOCK_FIX ในโครงการนี้`
      : 'ยังไม่มีหน่วยหมู่บ้านในโครงการ';
  const missing = rows.filter(row => (!activeBranch || row.branch_code === activeBranch) && row.internal_roads === 0);
  $('village-unmatched-report').hidden = !missing.length;
  $('village-unmatched-summary').textContent = `รายงานหมู่บ้านที่ยังไม่พบถนนจับคู่ · ${missing.length} แห่ง`;
  $('village-unmatched-list').replaceChildren(...missing.map(row => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary small';
    button.textContent = displayName(row);
    button.disabled = inputsLocked;
    button.addEventListener('click', () => {
      if (!Array.from(unit.options).some(option => option.value === row.id)) {
        unit.append(new Option(displayName(row), row.id));
      }
      unit.value = row.id;
      unit.dispatchEvent(new Event('change'));
    });
    item.append(button, document.createTextNode(` · สำนักงาน ${row.branch_code} · รหัสต้นทาง ${row.source_ref || row.source_fid} · ${row.pending_roads
      ? 'มีถนนใกล้แนวเขตที่ยังต้องตรวจสอบ' : 'ยังไม่พบถนนที่สอดคล้องในชุดข้อมูลนำเข้า'}`));
    return item;
  }));
}

function polygons(geometry) {
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  if (geometry.type === 'GeometryCollection') return geometry.geometries.flatMap(polygons);
  return [];
}

function renderMap(geometry, roads) {
  const canvas = $('village-map');
  const ctx = canvas.getContext('2d');
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const part of polygons(geometry)) {
    for (const ring of part) {
      for (const [x, y] of ring) {
        west = Math.min(west, x);
        east = Math.max(east, x);
        south = Math.min(south, y);
        north = Math.max(north, y);
      }
    }
  }
  const { width, height } = canvas;
  const ratio = Math.cos((south + north) * Math.PI / 360);
  const scale = Math.min((width - 60) / ((east - west) * ratio || 1e-9), (height - 48) / (north - south || 1e-9));
  const xCenter = (west + east) / 2;
  const yCenter = (south + north) / 2;
  ctx.clearRect(0, 0, width, height);
  function draw(shape, fill, stroke, dashed = false) {
    ctx.beginPath();
    for (const part of polygons(shape)) {
      for (const ring of part) {
        ring.forEach(([x, y], i) => {
          const px = width / 2 + (x - xCenter) * ratio * scale;
          const py = height / 2 - (y - yCenter) * scale;
          if (i) ctx.lineTo(px, py);
          else ctx.moveTo(px, py);
        });
        ctx.closePath();
      }
    }
    ctx.fillStyle = fill;
    ctx.fill('evenodd');
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.stroke();
  }
  draw(geometry, '#dbeafe', '#1d4ed8');
  for (const road of roads) {
    draw(road.geometry, road.internal ? '#86efac' : '#fed7aa', road.internal ? '#166534' : '#9a3412', !road.internal);
  }
  draw(geometry, 'transparent', '#1d4ed8');
}

function renderSurvey(survey, readOnly = false) {
  $('village-date').value = survey?.surveyed_on || today();
  $('village-reviewer').value = survey?.reviewer || '';
  $('village-note').value = survey?.note || '';
  const controls = [$('village-date'), $('village-reviewer'), $('village-note')];
  for (const [key, input] of fieldInputs) {
    input.value = survey?.factors[key] ?? '';
    controls.push(input);
  }
  for (const input of controls) input.disabled = readOnly;
  save.disabled = readOnly;
  const filled = survey?.filled ?? 0;
  saveStatus.textContent = survey
    ? `${readOnly ? 'ดูประวัติ' : 'บันทึกล่าสุด'} · กรอกครบ ${filled}/14 ข้อ`
    : 'บันทึกที่กรอกบางส่วนได้';
  updateArea();
  dirty = false;
}

function renderDetails(data) {
  opened = data;
  $('village-detail').hidden = !data;
  if (!data) return;
  $('village-name').textContent = displayName(data.unit);
  $('village-source').textContent = [
    `สำนักงาน ${data.unit.branch_code}`, data.unit.code, data.unit.source_ref && `รหัสต้นทาง ${data.unit.source_ref}`,
    `แถว ${data.unit.source_fid} ใน block_fix`, data.unit.source
  ].filter(Boolean).join(' · ');
  const internal = data.roads.filter(road => road.internal).length;
  $('village-counts').textContent = `ถนนที่แยกเข้าหมู่บ้าน ${internal} หน่วย · ถนนรอตรวจแนวเขต ${data.roads.length - internal} หน่วย`;
  $('village-roads').hidden = !data.roads.length;
  $('village-road-list').replaceChildren(...data.roads.map(road => {
    const item = document.createElement('li');
    item.textContent = `${road.name || road.code} · ซ้อน ${number.format(100 * road.overlap)}% · ${roadBasis[road.basis]}`;
    return item;
  }));
  renderMap(data.unit.geometry, data.roads);
  history.replaceChildren(new Option(`ฉบับปัจจุบัน · พ.ศ. ${activeYear}`, ''), ...data.history.map(survey =>
    new Option(`พ.ศ. ${survey.assessment_year} · ${survey.surveyed_on} · ${survey.reviewer} · ฉบับ ${survey.id}`, survey.id)));
  renderSurvey(data.current);
}

async function loadList() {
  const request = ++requestNumber;
  status.textContent = 'กำลังโหลดหน่วยหมู่บ้าน…';
  try {
    const data = await api(`/api/villages?year=${activeYear}`);
    if (request !== requestNumber) return;
    rows = data.villages;
    const offices = data.offices;
    branch.replaceChildren(new Option('ทุกสำนักงาน', ''), ...offices.map(code => new Option(code, code)));
    if (!offices.includes(activeBranch)) activeBranch = offices.length === 1 ? offices[0] : '';
    branch.value = activeBranch;
    renderUnits();
    initialized = true;
  } catch (error) {
    if (request === requestNumber) status.textContent = error.message;
  }
}

function discardAllowed() {
  return !dirty || window.confirm('มีข้อมูลหมู่บ้านที่ยังไม่ได้บันทึก ต้องการเปลี่ยนรายการหรือไม่?');
}

$('open-village-workspace').addEventListener('click', () => { panel.open = true; });
if (location.hash === '#village-workspace') panel.open = true;
panel.addEventListener('toggle', () => {
  if (panel.open && !initialized) void loadList();
});
if (panel.open) void loadList();
query.addEventListener('input', renderUnits);
branch.addEventListener('change', () => {
  if (!discardAllowed()) { branch.value = activeBranch; return; }
  requestNumber++;
  activeBranch = branch.value;
  dirty = false;
  renderDetails(null);
  renderUnits();
});
year.addEventListener('change', () => {
  if (!year.reportValidity() || !/^25\d{2}$/.test(year.value) || !discardAllowed()) {
    year.value = activeYear;
    return;
  }
  activeYear = year.value;
  dirty = false;
  renderDetails(null);
  void loadList();
});
unit.addEventListener('change', async () => {
  if (!discardAllowed()) { unit.value = opened?.unit.id || ''; return; }
  const id = unit.value;
  const request = ++requestNumber;
  dirty = false;
  renderDetails(null);
  if (!id) return;
  status.textContent = 'กำลังเปิดหน่วยหมู่บ้าน…';
  try {
    const data = await api(`/api/villages?id=${encodeURIComponent(id)}&year=${activeYear}`);
    if (request === requestNumber) { renderDetails(data); renderUnits(); }
  } catch (error) {
    if (request === requestNumber) { renderUnits(); status.textContent = error.message; }
  }
});
history.addEventListener('change', () => {
  if (!discardAllowed()) { history.value = ''; return; }
  const match = opened.history.find(survey => String(survey.id) === history.value);
  renderSurvey(match || opened.current, !!match);
});
form.addEventListener('input', event => {
  if (event.target === history) return;
  dirty = true;
  updateArea();
  saveStatus.textContent = `ยังไม่ได้บันทึก · กรอกครบ ${villageFactorProgress(currentValues())}/14 ข้อ`;
});
window.addEventListener('beforeunload', event => {
  if (dirty) { event.preventDefault(); event.returnValue = ''; }
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!opened || inputsLocked || history.value) return;
  const payload = { id: opened.unit.id, year: activeYear, revision: opened.current?.id ?? 0,
    surveyedOn: $('village-date').value, reviewer: $('village-reviewer').value,
    factors: currentValues(), note: $('village-note').value };
  inputsLocked = true;
  const controls = [branch, year, query, unit, ...Array.from(form.elements).filter(el => 'disabled' in el)];
  const prior = controls.map(el => el.disabled);
  controls.forEach(el => { el.disabled = true; });
  saveStatus.textContent = 'กำลังบันทึก…';
  try {
    const { survey } = await api('/api/villages/surveys', payload);
    const row = rows.find(item => item.id === payload.id);
    if (row) row.filled = survey.filled;
    renderDetails({ ...opened, current: survey, history: [survey, ...opened.history] });
    saveStatus.textContent = `บันทึกแล้ว · กรอกครบ ${survey.filled}/14 ข้อ`;
  } catch (error) { saveStatus.textContent = error.message; }
  finally {
    inputsLocked = false;
    controls.forEach((el, index) => { el.disabled = prior[index]; });
    renderUnits();
  }
});
