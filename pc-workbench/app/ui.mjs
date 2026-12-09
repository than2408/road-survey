import { importFieldBundle } from './field-bundle-import.mjs';
import { classifyFactor2Poi, describeFactor2OsmTag } from './factor2-poi-groups.mjs';
import { matchesBulkUnitFilter } from './bulk-unit-filter.mjs';

const $ = selector => document.querySelector(selector);
const ranges = ['≤ 500 ม.', '> 500–1,000 ม.', '> 1,000–1,500 ม.', '> 1,500–2,000 ม.'];
const agencies = { doh: 'ทล.', drr: 'ทช.', local: 'ทถ.', other: 'อื่น ๆ' };
const alignmentLabels = { pending: 'รอตรวจแนว', offset_found: 'พบแนวเยื้อง', verified: 'ยืนยันแนวแล้ว' };
const countsStatusLabels = {
  unsearched: 'ยังไม่ได้ค้นข้อมูล',
  osm_candidates: 'ผลเบื้องต้นจาก OSM (ใช้ช่วยตรวจเทียบ)',
  official_imported: 'นำเข้าชุด POI หน่วยงานแล้ว (รอยืนยันแนวเขต)',
  official_verified: 'ชุด POI หน่วยงานที่ตรวจความครบถ้วนและยืนยันแนวเขตแล้ว'
};
const poiCodeNames = {
  '7373':'ศูนย์การค้า','7327':'ห้างสรรพสินค้า','9546':'ห้างขายส่งขนาดใหญ่','7378':'อาคารสำนักงาน','9920':'บริษัท',
  '9922':'ซุปเปอร์มาร์เก็ต','9921':'ตลาด','9925':'ร้านค้าทั่วไป','7315':'ร้านอาหาร','7314':'โรงแรม',
  '7321':'โรงพยาบาล/โพลีคลินิค','7377':'มหาวิทยาลัย','9560':'เฟอร์นิเจอร์','9537':'เครื่องแต่งกาย','9987':'เครื่องใช้ไฟฟ้า',
  '9927':'มือถือ','9988':'เครื่องใช้สำนักงาน','9995':'ร้านหนังสือ','5132':'บาร์หรือผับ','9996':'ร้านกาแฟ',
  '9590':'ที่พัก (แฟลต/คอนโด/อพาร์ทเม้นท์)','9535':'ร้านสะดวกซื้อ','9567':'สุขภาพและความงาม','7326':'ขายยา','7311':'ปั๊มน้ำมัน',
  '7310':'อู่ซ่อมรถ','9940':'คาร์แคร์/ล้างรถ','9926':'ประดับยนต์','9126':'โชว์รูมรถยนต์','9137':'โชว์รูมรถมอเตอร์ไซด์',
  '9924':'คอมพิวเตอร์','9102':'เอทีเอ็ม','9963':'ที่แลกเปลี่ยนเงินตรา','9141':'เกสท์เฮ้าส์','7329':'บริษัทท่องเที่ยว',
  '7312':'ร้านเช่ารถ','9568':'เครื่องกีฬา','9986':'ร้านจำหน่ายวัสดุก่อสร้างขนาดใหญ่','9965':'ตู้จำหน่ายสินค้าอัตโนมัติ','7324':'ไปรษณีย์',
  '5183':'คลินิค/สถานีอนามัย','9950':'โรงงาน','9139':'นิคมอุตสาหกรรม','7331':'โกดัง/คลังสินค้า','7394':'อู่ต่อเรือ',
  '7352':'ท่าเรือข้ามฟาก','7380':'สถานีรถไฟ (รฟท.)','9955':'สนามฝึกซ้อมกอล์ฟ','9954':'สวนสัตว์','7374':'สนามกีฬา',
  '9124':'ศูนย์กีฬา (ฟิตเนส)','7338':'สระว่ายน้ำ','7320':'ศูนย์กีฬา (มอเตอร์ไซด์, ขี่ม้า)','9118':'สถานประกอบการโบว์ลิ่ง','9961':'สถานีวิทยุ/โทรทัศน์',
  '9140':'ศูนย์แสดงและจำหน่ายรถยนต์','7384':'สถานีรถประจำทาง','7340':'สถานีขนส่งผู้โดยสาร','7383':'ท่าอากาศยาน/สนามบิน','7356':'บริษัทให้บริการเดินทางทางอากาศ',
  '9593':'ศูนย์ตรวจสภาพรถโดยสาร','7369':'จุดพักรถทางพิเศษ','7375':'ด่านเก็บค่าผ่านทาง','7364':'ด่านตรวจคนเข้าเมือง/ศุลกากร','7366':'ด่านพรมแดน',
  '7376':'สถานที่ท่องเที่ยว','7317':'พิพิธภัณฑ์','7316':'ศูนย์บริการข้อมูลนักท่องเที่ยว','9120':'โรงภาพยนตร์','7318':'โรงละคร',
  '7385':'ศูนย์แสดงนิทรรศการ','9101':'สนามกอล์ฟ','9113':'อนุสาวรีย์ประวัติศาสตร์','9110':'สถานีรถไฟฟ้า','7313':'อาคารจอดรถ',
  '7370':'สวนสาธารณะ','9112':'สนามเด็กเล่น','7372':'โรงเรียนสามัญ','7386':'โรงเรียนอนุบาล','7325':'ศูนย์บริการสาธารณสุข',
  '9709':'หมู่บ้าน/ย่าน','7363':'ศูนย์ชุมชน','9958':'วัดพุทธ','9956':'โบสถ์คริสต์','9957':'มัสยิด',
  '7339':'ศาสนสถาน','7322':'สถานีตำรวจ','7390':'สถานีฉุกเฉิน','7392':'สถานีดับเพลิง','9974':'สถานพยาบาลสัตว์',
  '7367':'หน่วยงานราชการ','7323':'ศาลาว่าการเมือง'
};
let selected, limit = 50, selectionRequest = 0, mapZoomOffset = 0, lastIframeSrc = '';
let mapPan = { x: 0, y: 0 };
let drawnMapZoom = 15;
let trafficMapPoint = null;
let focusedLandUsePoi = null;
let activeCrossSection = null;
let drawnPoiHitTargets = [];
let pinnedMapPoi = null;
let pinnedMapUnit = null;
let drawnUnitHitTargets = [];
let drawnUnitProject = null;
let drawnMapUnproject = null;
let streetViewPickMode = false;
let streetViewPin = null;
let streetViewWindow = null;
let measureMode = false;
let measurePoints = [];
let measureHoverPoint = null;
let lastLoadedUnits = [];
let bulkMode = false;
let bulkBoxSelectMode = false;
let pendingBulkMapOpen = false;
let openBulkMapMode = () => {};
let bulkVisibleUnits = [];
let mapStatusFilter = 'all';
let bulkViewportKey = '';
let bulkMapRequest = 0;
let bulkPreview = null;
const bulkSelected = new Map();
let bulkQueuedChanges = [];
const REVIEWER_KEY = 'road_workbench_reviewer';
const SPLIT_MAP_KEY = 'road_workbench_split_map';

function isSplitMapVisible() {
  return window.innerWidth >= 980 && document.body.classList.contains('split-map-active');
}

function applySplitMapMode(enabled) {
  document.body.classList.toggle('split-map-active', Boolean(enabled));
  const btn = $('#toggle-split-map');
  if (btn) {
    btn.setAttribute('aria-pressed', String(Boolean(enabled)));
    btn.textContent = enabled ? '📌 แผนที่คู่ข้างซ้าย: เปิดอยู่' : '📌 เปิดดูแผนที่คู่ข้างซ้าย';
  }
  try { localStorage.setItem(SPLIT_MAP_KEY, enabled ? '1' : '0'); } catch { /* ignore */ }
  if (selected) requestAnimationFrame(() => drawMap(selected));
}

let pendingFocusMap = false;
let savedScrollBeforeExpand = null;

function setMapExpanded(expanded) {
  const willExpand = Boolean(expanded);
  if (willExpand) savedScrollBeforeExpand = window.scrollY;
  document.body.classList.toggle('map-expanded', willExpand);
  syncPageStateUrl(undefined, willExpand);
  const btn = $('#map-expand-toggle');
  if (btn) {
    btn.setAttribute('aria-pressed', String(willExpand));
    btn.textContent = willExpand ? '⤡ หดแผนที่กลับ' : '⤢ ขยายแผนที่';
  }
  requestAnimationFrame(() => {
    if (selected) drawMap(selected, true);
    if (willExpand) {
      $('#map-stage')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (savedScrollBeforeExpand != null) {
      window.scrollTo({ top: savedScrollBeforeExpand, behavior: 'smooth' });
      savedScrollBeforeExpand = null;
    }
  });
}
if ($('#map-expand-toggle')) {
  $('#map-expand-toggle').addEventListener('click', () => {
    setMapExpanded(!document.body.classList.contains('map-expanded'));
  });
}
if ($('#nav-goto-map')) {
  $('#nav-goto-map').addEventListener('click', event => {
    event.preventDefault();
    focusMapStage(true);
  });
}
window.addEventListener('road:focus-cross-section', async event => {
  const detail = event.detail;
  if (!detail?.sample || !selected) return;
  activeCrossSection = detail;
  if ($('#map-parcels')) {
    $('#map-parcels').checked = true;
    await ensureParcelOverlay(selected);
  }
  const [dLng, dLat] = selected.parcelOverlay?.datumShift || [0, 0];
  const pt = detail.sample.point || detail.sample.line?.[0];
  if (Array.isArray(pt) && pt.length >= 2) {
    const lng = Number(pt[0]) + dLng;
    const lat = Number(pt[1]) + dLat;
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      const stage = $('#map-stage');
      mapPan = { x: 0, y: 0 };
      mapZoomOffset = 3;
      const base = computeMapView(selected, stage.clientWidth || 1000, stage.clientHeight || 440);
      mapPan = {
        x: mercatorX(lng) - mercatorX(base.centerLng),
        y: mercatorY(lat) - mercatorY(base.centerLat)
      };
    }
  }
  drawMap(selected, true);
  focusMapStage();
});

window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.body.classList.contains('map-expanded')) {
    setMapExpanded(false);
  }
});

function focusMapStage(forceScroll = false) {
  const stage = $('#map-stage');
  if (!stage) return;
  stage.classList.remove('map-updated-flash');
  void stage.offsetWidth;
  stage.classList.add('map-updated-flash');
  setTimeout(() => stage.classList.remove('map-updated-flash'), 1100);
  if (forceScroll) {
    const controls = stage.previousElementSibling;
    const nav = $('.section-links');
    const navBottom = (nav?.getBoundingClientRect().height || 0) + 16;
    const target = controls?.classList.contains('map-options') ? controls : stage;
    window.scrollTo({
      top: window.scrollY + target.getBoundingClientRect().top - navBottom,
      behavior: 'smooth'
    });
  } else if (!isSplitMapVisible()) {
    stage.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function getSavedReviewer() {
  try { return localStorage.getItem(REVIEWER_KEY) || ''; } catch { return ''; }
}
function rememberReviewer(name) {
  const cleaned = String(name || '').trim();
  if (!cleaned) return;
  try { localStorage.setItem(REVIEWER_KEY, cleaned); } catch { /* ignore */ }
  for (const sel of ['#align-reviewer', '#access-reviewer', '#land-use-reviewer']) {
    const input = $(sel);
    if (input && !input.value.trim()) input.value = cleaned;
  }
}

const dohDatasets = new Map();
let dohDownloadObjectUrl = null;
let dohRoute;
let dohRecord;
let onlineDohResult;

function showStatus(message = '', error = false) {
  $('#status').textContent = message;
  $('#status').classList.toggle('error', error);
}

async function api(path, payload, timeoutMs = 0) {
  const options = payload === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  };
  if (timeoutMs) options.signal = AbortSignal.timeout(timeoutMs);
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.error || `HTTP ${response.status}`);
  return data;
}

function unitUrl(route, id) {
  return `/api/${route}?${new URLSearchParams({ id })}`;
}

async function loadUnits(query = $('#query')?.value || '') {
  const province = $('#filter-province')?.value || '';
  const branch = $('#filter-branch')?.value || '';
  const status = $('#filter-status')?.value || '';
  const params = new URLSearchParams({ q: query });
  if (province) params.set('province', province);
  if (branch) params.set('branch', branch);
  if (status) params.set('status', status);
  const result = await api(`/api/units?${params}`);
  lastLoadedUnits = result.units || [];
  const branchSelect = $('#filter-branch');
  if (branchSelect) {
    const prevBranch = branchSelect.value;
    const branches = result.branches || [];
    branchSelect.replaceChildren(
      new Option('ทุกสำนักงาน', ''),
      ...branches.map(b => new Option(`${b.branchCode} (${b.unitCount.toLocaleString('th-TH')})`, b.branchCode))
    );
    if (branches.some(b => b.branchCode === prevBranch)) branchSelect.value = prevBranch;
  }
  const select = $('#units');
  const previousId = select.value;
  const groups = new Map([['ST', []], ['S', []], ['อื่น ๆ', []]]);
  for (const unit of result.units) {
    const prefix = /^(ST|S)(?=[0-9])/i.exec(unit.code?.trim())?.[1].toUpperCase();
    groups.get(prefix || 'อื่น ๆ').push(unit);
  }
  const options = document.createDocumentFragment();
  options.append(new Option(result.units.length ? 'เลือกหน่วยจากรายการ' : 'ไม่พบหน่วยที่ตรงกับคำค้น', ''));
  for (const [name, units] of groups) {
    if (!units.length) continue;
    const group = document.createElement('optgroup');
    group.label = `${name} (${units.length.toLocaleString('th-TH')})`;
    for (const unit of units) {
      const state = alignmentLabels[unit.alignment_status] || 'รอตรวจแนว';
      const f1Mark = unit.f1_status === 'reviewed' ? 'ข้อ1✓' : 'ข้อ1รอ';
      const f2Mark = unit.f2_status === 'reviewed' ? 'ข้อ2✓' : 'ข้อ2รอ';
      const fieldMarks = [
        Number(unit.field_photo_count) > 0 ? `📷${unit.field_photo_count}` : '',
        Number(unit.field_round_count) > 0 ? `📱${unit.field_round_count}รอบ` : ''
      ].filter(Boolean).join(' ');
      const label = [unit.code, unit.name, `[v${unit.geometry_version || 1} · ${state} · ${f1Mark} · ${f2Mark}${fieldMarks ? ` · ${fieldMarks}` : ''}]`].filter(Boolean).join(' · ');
      group.append(new Option(label, unit.id));
    }
    options.append(group);
  }
  select.replaceChildren(options);
  if (previousId && result.units.some(unit => unit.id === previousId)) select.value = previousId;
  else if (previousId) select.dispatchEvent(new Event('change'));
  const counts = [...groups].filter(([, units]) => units.length)
    .map(([name, units]) => `${name} ${units.length.toLocaleString('th-TH')}`).join(' · ');
  $('#catalog-status').textContent = `แสดง ${result.units.length.toLocaleString('th-TH')} จาก ${result.total.toLocaleString('th-TH')} หน่วย${counts ? ' · ' + counts : ''}`;
  if (result.stats && $('#unit-progress-summary')) {
    const st = result.stats;
    $('#unit-progress-summary').textContent = `ความคืบหน้า (${st.inScope.toLocaleString('th-TH')} หน่วย): แนวเขต ${st.alignmentVerified.toLocaleString('th-TH')} · ข้อ 1 ยืนยัน ${st.f1Reviewed.toLocaleString('th-TH')} · ข้อ 2 ยืนยัน ${st.f2Reviewed.toLocaleString('th-TH')}`;
  }
  const expParams = new URLSearchParams();
  if (query.trim()) expParams.set('q', query.trim());
  if (province) expParams.set('province', province);
  if (branch) expParams.set('branch', branch);
  if ($('#export-summary-html')) $('#export-summary-html').href = `/api/export-summary?${new URLSearchParams([...expParams, ['format', 'html']])}`;
  if ($('#export-disjoint-html')) $('#export-disjoint-html').href = `/api/disjoint-units?${new URLSearchParams([...expParams, ['format', 'html']])}`;
  if ($('#export-summary-csv')) $('#export-summary-csv').href = `/api/export-summary?${new URLSearchParams([...expParams, ['format', 'csv']])}`;
  if ($('#export-summary-json')) $('#export-summary-json').href = `/api/export-summary?${new URLSearchParams([...expParams, ['format', 'json']])}`;
  refreshScopeBadge();
}

async function loadProvinceReadiness(provinceCode = $('#reference-province')?.value || '') {
  const bar = $('#province-readiness');
  if (!bar) return;
  const bundledLddButton = $('#download-ldd-landuse');
  if (bundledLddButton) {
    bundledLddButton.disabled = !provinceCode;
    bundledLddButton.title = 'ดาวน์โหลดชั้นการใช้ที่ดิน LDD จากกรมพัฒนาที่ดินของจังหวัดที่เลือก';
  }
  try {
    const r = await api(`/api/province-readiness?${new URLSearchParams({ province: provinceCode })}`);
    const errs = r.lastErrors || {};
    const items = [
      ['ผังเมือง DPT', r.zoning?.ready, r.zoning?.ready ? `${r.zoning.layers} ชั้น` : (errs.zoning?.reason ? `โหลดไม่ได้ (${errs.zoning.reason})` : 'ยังไม่ได้โหลด')],
      ['ถนน ทล./ทช.', r.roadsDoh?.ready && r.roadsDrr?.ready, r.roadsDoh?.ready && r.roadsDrr?.ready ? 'พร้อมใช้' : (errs.roads?.reason ? `โหลดไม่ได้ (${errs.roads.reason})` : 'ยังไม่ได้โหลด')],
      ['ลำดับศักดิ์/ถ่ายโอน/ทางแยก', Boolean(r.dohHierarchy?.ready || r.localTransfer?.ready || r.dohJunctions?.ready), (r.dohHierarchy?.ready || r.localTransfer?.ready || r.dohJunctions?.ready) ? 'พร้อมใช้' : 'ยังไม่ได้โหลด'],
      ['โครงสร้างถนน (เกาะกลาง/ทางเท้า)', Boolean(r.dohMedians?.ready || r.dohSidewalks?.ready), (r.dohMedians?.ready || r.dohSidewalks?.ready) ? 'พร้อมใช้' : 'ยังไม่ได้โหลด'],
      ['จราจร ทล.', Boolean(r.trafficDoh || r.trafficDohPoints?.ready), r.trafficDoh ? `ปี ${r.trafficDoh.data_year}${r.trafficDohPoints?.ready ? ' + GPS' : ''}` : r.trafficDohPoints?.ready ? 'มีจุด GPS ทล.' : (errs.trafficDoh?.reason ? `โหลดไม่ได้ (${errs.trafficDoh.reason})` : 'ยังไม่มี')],
      ['จราจร ทช.', Boolean(r.trafficDrr), r.trafficDrr ? `ปี ${r.trafficDrr.data_year}` : (errs.trafficDrr?.reason ? `โหลดไม่ได้ (${errs.trafficDrr.reason})` : 'ยังไม่มี')],
      ['ผิวทาง ทช.', Boolean(r.surfaceDrr), r.surfaceDrr ? `ปีงบประมาณตาม CSV ${r.surfaceDrr.data_year}` : (errs.surfaceDrr?.reason ? `โหลดไม่ได้ (${errs.surfaceDrr.reason})` : 'ยังไม่มี')],
      ['LDD พื้นที่', r.landUse?.ready, r.landUse?.ready ? (r.landUse.version || 'พร้อมใช้') : (errs.landUse?.reason ? `โหลดไม่ได้ (${errs.landUse.reason})` : 'ยังไม่มีของจังหวัดนี้')]
    ];
    bar.replaceChildren(...items.map(([label, ok, note]) => {
      const span = document.createElement('span');
      span.className = `readiness-pill ${ok ? 'ok' : 'miss'}`;
      span.textContent = `${ok ? '✓' : '!'} ${label}: ${note}`;
      return span;
    }));
    const failedNotes = [
      errs.zoning && !r.zoning?.ready ? `ผังเมือง DPT: ${errs.zoning.reason}` : '',
      errs.roads && !(r.roadsDoh?.ready && r.roadsDrr?.ready) ? `ถนน ทล./ทช.: ${errs.roads.reason}` : '',
      errs.trafficDoh && !(r.trafficDoh || r.trafficDohPoints?.ready) ? `จราจร ทล.: ${errs.trafficDoh.reason}` : '',
      errs.trafficDrr && !r.trafficDrr ? `จราจร ทช.: ${errs.trafficDrr.reason}` : '',
      errs.surfaceDrr && !r.surfaceDrr ? `ผิวทาง ทช.: ${errs.surfaceDrr.reason}` : '',
      errs.landUse && !r.landUse?.ready ? `LDD พื้นที่: ${errs.landUse.reason}` : ''
    ].filter(Boolean);
    if (failedNotes.length) {
      const warnBox = document.createElement('p');
      warnBox.className = 'muted';
      warnBox.style.cssText = 'color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:6px 10px;margin:6px 0 0;width:100%;';
      warnBox.textContent = `⚠️ หมายเหตุชั้นข้อมูลที่โหลดไม่สำเร็จ — ${failedNotes.join(' · ')}`;
      bar.append(warnBox);
    }
    if (r.evidenceProgress) {
      const p = r.evidenceProgress;
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = `หน่วยใช้งาน ${p.total} หน่วย · วิเคราะห์ข้อ 1: ${p.analyzedF1 || 0} · ข้อ 2: ${p.analyzedF2 || 0} · ยืนยันแนวแล้ว ${p.alignmentVerified || 0}/${p.total} · มีถนน OSM ${p.osmRoadUnits || 0}/${p.total} · มีทะเบียนรายช่วง ${p.registerUnits || 0}/${p.total} — จำนวนที่วิเคราะห์ไม่ใช่จำนวนที่ผู้ตรวจรับรอง หากแนวยังไม่ยืนยัน ยอด POI ตามระยะยังเป็นผลเบื้องต้น`;
      bar.append(note);
    }
    bar.hidden = false;
  } catch { bar.textContent = 'ตรวจความพร้อมข้อมูลไม่สำเร็จ กรุณาลองเลือกจังหวัดอีกครั้ง'; bar.hidden = false; }
}

async function loadProvinces() {
  const select = $('#reference-province');
  const filterSelect = $('#filter-province');
  try {
    const { provinces } = await api('/api/provinces', undefined, 8000);
    if (!Array.isArray(provinces)) throw Error('รายการจังหวัดไม่ถูกต้อง');
    if (provinces.some(item => !Object.hasOwn(item, 'officeCount'))) throw Error('เซิร์ฟเวอร์รุ่นเก่า');
    const previous = select.value;
    select.replaceChildren(new Option('เลือกจังหวัด', ''), ...provinces.map(item =>
      new Option(`จังหวัดรหัส ${item.code} · ${item.unitCount.toLocaleString('th-TH')} หน่วย · ${Number(item.officeCount ?? 0).toLocaleString('th-TH')} สำนักงาน${item.inferredCount ? ' · มีรหัสจังหวัดอนุมานจากรหัสสำนักงาน' : ''}`, item.code)));
    if (provinces.some(item => item.code === previous)) select.value = previous;
    else if (provinces.length === 1) select.value = provinces[0].code;
    if (filterSelect) {
      const prevFilter = filterSelect.value;
      filterSelect.replaceChildren(new Option('ทุกจังหวัด', ''), ...provinces.map(item =>
        new Option(`จังหวัดรหัส ${item.code} (${item.unitCount.toLocaleString('th-TH')})`, item.code)));
      if (provinces.some(item => item.code === prevFilter)) filterSelect.value = prevFilter;
    }
    if (!provinces.length) $('#download-dpt-status').textContent = 'ยังไม่มีหน่วยที่ดินที่ระบุรหัสจังหวัดในฐานข้อมูล';
    await loadProvinceReadiness(select.value || filterSelect?.value || '');
  } catch (error) {
    select.replaceChildren(new Option('อ่านจังหวัดไม่ได้ — เปิดเซิร์ฟเวอร์ใหม่', ''));
    $('#download-dpt-status').textContent = error.message.includes('HTTP 404') || error.message.includes('ไม่พบหน้านี้') || error.message.includes('เซิร์ฟเวอร์รุ่นเก่า')
      ? 'เซิร์ฟเวอร์ 8090 ยังเป็นรุ่นเก่า: ปิดหน้าต่างคำสั่งเดิม แล้วเปิด Start-Road-Data.cmd ใหม่ จากนั้นรีเฟรชหน้านี้'
      : `อ่านรายชื่อจังหวัดไม่สำเร็จ (${error.name === 'TimeoutError' ? 'เซิร์ฟเวอร์ไม่ตอบภายใน 8 วินาที' : error.message}) กรุณาตรวจเซิร์ฟเวอร์แล้วกดรีเฟรช`;
  }
}

async function loadReferenceDatasets() {
  const { datasets, trafficDatasets = [], drrSurfaceDatasets = [] } = await api('/api/reference-datasets');
  const categoryNames = {
    zoning: 'ผังเมือง',
    land_use: 'การใช้ที่ดิน',
    road_doh: 'ถนนกรมทางหลวง',
    road_drr: 'ถนนกรมทางหลวงชนบท',
    road_doh_hierarchy: 'ลำดับศักดิ์สายทาง ทล.',
    road_local_transfer: 'ทางหลวงถ่ายโอน อปท.',
    traffic_doh_points: 'จุดนับรถ GPS ทล.',
    road_doh_junctions: 'ทางแยก/จุดตัด ทล.',
    road_doh_medians: 'เกาะกลางถนน ทล.',
    road_doh_sidewalks: 'ทางเท้า ทล.',
    road_doh_roadside: 'เขตทางริมถนน ทล.',
    road_doh_drainage: 'ระบบระบายน้ำริมทาง ทล.',
    road: 'โครงข่ายถนน',
    other: 'อื่น ๆ'
  };
  const layerRows = datasets.map(item => {
    const dateLabel = item.published_date ? `เผยแพร่ ${item.published_date}`
      : item.category === 'zoning' ? 'ยังไม่ระบุปีประกาศในบริการ GIS'
      : item.version_label || 'ไม่ระบุปีข้อมูล';
    return [item.title, categoryNames[item.category] || item.category, sourceEvidence(item.provider, dateLabel, item.source_url),
      new Date(item.imported_at).toLocaleString('th-TH'), item.feature_count.toLocaleString('th-TH')];
  });
  const trafficRows = trafficDatasets.map(item => [
    `${item.provider === 'กรมทางหลวง' ? 'ชุดข้อมูลจุดนับรถ ทล.' : 'ชุดข้อมูลจราจรรายสาย ทช.'} (AADT: รถเฉลี่ยต่อวันตลอดปี) ปี ${item.data_year}`, 'จราจร',
    sourceEvidence(item.provider, `${item.provider === 'กรมทางหลวง' ? 'ปีข้อมูล' : 'ปีงบประมาณ'} ${item.data_year}`, item.source_url),
    new Date(item.downloaded_at).toLocaleString('th-TH'), item.record_count.toLocaleString('th-TH')
  ]);
  const drrSurfaceRows = drrSurfaceDatasets.map(item => [
    `ชนิดผิวจราจร ทช. รายช่วง กม. ปีงบประมาณตาม CSV ${item.data_year}`, 'ผิวจราจร ทช.',
    sourceEvidence(item.provider, `ปีงบประมาณ ${item.data_year}`, item.source_url),
    new Date(item.downloaded_at).toLocaleString('th-TH'), item.record_count.toLocaleString('th-TH')
  ]);
  fillRows('#reference-dataset-rows', [...drrSurfaceRows, ...trafficRows, ...layerRows], 'ยังไม่มีชุดข้อมูลอ้างอิงในเครื่อง');
}

function fillRows(selector, rows, empty) {
  const tbody = $(selector);
  const fragment = document.createDocumentFragment();
  for (const values of rows.length ? rows : [[empty]]) {
    const row = fragment.appendChild(document.createElement('tr'));
    for (const value of values) {
      const cell = row.appendChild(document.createElement('td'));
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value === '' || value == null ? '—' : value;
    }
    if (!rows.length) row.firstElementChild.colSpan = tbody.closest('table').tHead.rows[0].cells.length;
  }
  tbody.replaceChildren(fragment);
}

function geometryAnchor(geometry) {
  const parts = geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.coordinates || [];
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const part of parts) {
    for (const [lng, lat] of part[0] || []) {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
      minLng = Math.min(minLng, lng); maxLng = Math.max(maxLng, lng);
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
    }
  }
  return Number.isFinite(minLng) ? [(minLng + maxLng) / 2, (minLat + maxLat) / 2] : null;
}

function visiblePolygonAnchor(geometry, unitCenter, project, width, height) {
  const parts = geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.coordinates || [];
  let best = null, bestDist = Infinity;
  for (const part of parts) {
    for (const [lng, lat] of part[0] || []) {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
      const [x, y] = project(lng, lat);
      if (x < 16 || x > width - 16 || y < 16 || y > height - 16) continue;
      const d = unitCenter ? Math.hypot(lng - unitCenter[0], lat - unitCenter[1]) : 0;
      if (d < bestDist) { bestDist = d; best = [lng, lat]; }
    }
  }
  return best || geometryAnchor(geometry);
}

function drawPolygonGeometry(ctx, geometry, project) {
  const parts = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  ctx.beginPath();
  for (const part of parts) {
    for (const ring of part) {
      ring.forEach(([lng, lat], index) => index ? ctx.lineTo(...project(lng, lat)) : ctx.moveTo(...project(lng, lat)));
      ctx.closePath();
    }
  }
}

function mercatorX(lng) {
  return (lng + 180) / 360;
}

function mercatorY(lat) {
  const sin = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

const GOOGLE_NATIVE_MAX_ZOOM = 19;
let drawnGoogleScale = 1;

function maxMapZoom() {
  return 21;
}

function computeMapView(data, width, height) {
  const zoomRoadOnly = $('#map-zoom-road')?.checked;
  const parts = data.unit.geometry.type === 'Polygon' ? [data.unit.geometry.coordinates] : data.unit.geometry.coordinates;
  let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity;
  function include(lng, lat) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    left = Math.min(left, lng); right = Math.max(right, lng);
    top = Math.max(top, lat); bottom = Math.min(bottom, lat);
  }
  const focusDohSegment = dohRecord && $('#map-doh-segment').checked;
  if (focusDohSegment) {
    for (const line of dohRecord.lines) for (const [lng, lat] of line) include(lng, lat);
  } else {
    for (const part of parts) for (const ring of part) for (const [lng, lat] of ring) include(lng, lat);
    if (trafficMapPoint) include(trafficMapPoint.lng, trafficMapPoint.lat);

    for (const ver of $('#map-history').checked ? data.geometryVersions || [] : []) {
      if (ver.version === data.unit.geometry_version) continue;
      const vParts = ver.geometry.type === 'Polygon' ? [ver.geometry.coordinates] : ver.geometry.coordinates;
      for (const part of vParts) for (const ring of part) for (const [lng, lat] of ring) include(lng, lat);
    }

    if (!zoomRoadOnly) {
      for (const road of data.roads) {
        for (const [lng, lat] of road.geometry?.coordinates || []) include(lng, lat);
      }
      for (const place of data.places) include(place.lng, place.lat);
    }
  }

  const dxFrac = Math.max(1e-6, mercatorX(right) - mercatorX(left));
  const dyFrac = Math.max(1e-6, mercatorY(bottom) - mercatorY(top));
  const availW = Math.max(120, width - 96);
  const availH = Math.max(120, height - 96);
  const fitZoomX = Math.log2(availW / (256 * dxFrac));
  const fitZoomY = Math.log2(availH / (256 * dyFrac));
  const baseZoom = Math.max(9, Math.min(18, Math.floor(Math.min(fitZoomX, fitZoomY))));
  const zoom = Math.max(9, Math.min(maxMapZoom(), baseZoom + mapZoomOffset));
  const centerX = ((mercatorX((left + right) / 2) + mapPan.x) % 1 + 1) % 1;
  const centerY = Math.max(0, Math.min(1, mercatorY((top + bottom) / 2) + mapPan.y));
  const centerLng = Number((centerX * 360 - 180).toFixed(6));
  const centerLat = Number((Math.atan(Math.sinh(Math.PI * (1 - 2 * centerY))) * 180 / Math.PI).toFixed(6));
  return { centerLng, centerLat, zoom };
}

function drawMap(data, forceReloadIframe = false) {
  const stage = $('#map-stage');
  const iframe = $('#google-bg');
  const canvas = $('#map');
  const bgMode = $('#map-bg-mode')?.value || 'google_sat';
  $('#map-style-toggle span').textContent = bgMode === 'google_road' ? 'ดาวเทียม' : 'ถนน';
  const showGoogle = bgMode !== 'plain' && navigator.onLine;
  stage.classList.toggle('plain', !showGoogle);

  const width = stage.clientWidth;
  const height = stage.clientHeight;
  if (!width || !height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const { centerLng, centerLat, zoom } = computeMapView(data, width, height);
  drawnMapZoom = zoom;
  const googleLink = $('#open-google-map');
  const svLink = $('#open-google-streetview');
  googleLink.hidden = !showGoogle;
  if (svLink) {
    svLink.hidden = false;
    svLink.href = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${centerLat.toFixed(6)},${centerLng.toFixed(6)}`;
  }
  if (showGoogle) {
    const mapType = bgMode === 'google_road' ? 'm' : 'h';
    const iframeZoom = Math.min(GOOGLE_NATIVE_MAX_ZOOM, zoom);
    drawnGoogleScale = Math.pow(2, Math.max(0, zoom - GOOGLE_NATIVE_MAX_ZOOM));
    iframe.style.transformOrigin = '50% 50%';
    iframe.style.transform = drawnGoogleScale > 1 ? `scale(${drawnGoogleScale})` : '';
    const targetSrc = `https://maps.google.com/maps?ll=${centerLat.toFixed(6)},${centerLng.toFixed(6)}&t=${mapType}&z=${iframeZoom}&hl=th&output=embed`;
    const mapParams = new URLSearchParams({ api: '1', map_action: 'map', center: `${centerLat},${centerLng}`, zoom, basemap: mapType === 'h' ? 'satellite' : 'roadmap' });
    googleLink.href = `https://www.google.com/maps/@?${mapParams}`;
    if (forceReloadIframe || lastIframeSrc !== targetSrc) {
      lastIframeSrc = targetSrc;
      stage.classList.add('loading');
      iframe.src = targetSrc;
    }
  } else {
    drawnGoogleScale = 1;
    iframe.style.transform = '';
    lastIframeSrc = '';
    stage.classList.remove('loading');
  }

  if ($('#zoom-in')) $('#zoom-in').disabled = zoom >= maxMapZoom();
  $('#map-coord-info').textContent = showGoogle
    ? `ศูนย์กลางภาพ Google: ${centerLat.toFixed(6)}, ${centerLng.toFixed(6)} · ซูมระดับ ${zoom}${drawnGoogleScale > 1 ? ` (ขยายดิจิทัล ${drawnGoogleScale}x จากภาพระดับ ${GOOGLE_NATIVE_MAX_ZOOM})` : ''} · ลากเพื่อเลื่อนภาพ · หมุนล้อเมาส์เพื่อซูม`
    : `ศูนย์กลางแผนที่พื้นเรียบ: ${centerLat.toFixed(6)}, ${centerLng.toFixed(6)} · ซูมระดับ ${zoom} · หมุนล้อเมาส์เพื่อซูม`;

  const worldSize = 256 * Math.pow(2, zoom);
  const cx = mercatorX(centerLng) * worldSize;
  const cy = mercatorY(centerLat) * worldSize;
  const project = (lng, lat) => [
    width / 2 + (mercatorX(lng) * worldSize - cx),
    height / 2 + (mercatorY(lat) * worldSize - cy)
  ];
  drawnUnitProject = project;
  drawnMapUnproject = (px, py) => {
    const mx = (cx + (px - width / 2)) / worldSize;
    const my = (cy + (py - height / 2)) / worldSize;
    const lng = mx * 360 - 180;
    const lat = (2 * Math.atan(Math.exp((0.5 - my) * 2 * Math.PI)) - Math.PI / 2) * 180 / Math.PI;
    return [lng, lat];
  };
  const drawStreetViewPin = () => {
    if (!streetViewPin) return;
    const [sx, sy] = project(streetViewPin.lng, streetViewPin.lat);
    if (sx < -40 || sx > width + 40 || sy < -40 || sy > height + 40) return;
    const hasHeading = streetViewPin.heading != null && Number.isFinite(Number(streetViewPin.heading));
    const rad = hasHeading ? (Number(streetViewPin.heading) - 90) * Math.PI / 180 : -Math.PI / 2;
    ctx.save();
    // Vision cone (bright cyan/blue radar beam)
    if (hasHeading) {
      const spread = 30 * Math.PI / 180;
      const grad = ctx.createRadialGradient(sx, sy, 6, sx, sy, 42);
      grad.addColorStop(0, 'rgba(6, 182, 212, 0.58)');
      grad.addColorStop(1, 'rgba(6, 182, 212, 0.04)');
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.arc(sx, sy, 42, rad - spread, rad + spread);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.9)';
      ctx.stroke();
    }
    // Outer dark halo + cyan ring (stands out from all Google Maps shop icons)
    ctx.beginPath();
    ctx.arc(sx, sy, 12, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#22d3ee';
    ctx.stroke();
    // Crisp white directional navigation arrow inside
    ctx.translate(sx, sy);
    ctx.rotate(rad + Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5.5, 5.5);
    ctx.lineTo(0, 2.5);
    ctx.lineTo(-5.5, 5.5);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
  };
  const drawMeasureOverlay = () => {
    const pts = measurePoints.length === 1 && measureHoverPoint ? [measurePoints[0], measureHoverPoint] : measurePoints;
    if (!pts.length) return;
    ctx.save();
    const screenPts = pts.map(p => project(p.lng, p.lat));
    if (screenPts.length >= 2) {
      const [x1, y1] = screenPts[0];
      const [x2, y2] = screenPts[1];
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.stroke();
      ctx.setLineDash([7, 5]);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#fbbf24';
      ctx.stroke();
      ctx.setLineDash([]);
      const distM = measureDistanceMeters(pts[0], pts[1]);
      const label = `${distM.toFixed(1)} ม.`;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      ctx.font = '700 12px "Sarabun", system-ui, sans-serif';
      const tw = ctx.measureText(label).width;
      const pw = tw + 16;
      const ph = 22;
      const segLen = Math.hypot(x2 - x1, y2 - y1);
      let nx = 0, ny = -1;
      if (segLen > 1) {
        nx = -(y2 - y1) / segLen;
        ny = (x2 - x1) / segLen;
        if (ny > 0 || (Math.abs(ny) < 1e-6 && nx < 0)) { nx = -nx; ny = -ny; }
      }
      const clearance = 22 + Math.abs(nx) * (pw / 2) + Math.abs(ny) * (ph / 2);
      const lx = Math.max(pw / 2 + 6, Math.min(width - pw / 2 - 6, mx + nx * clearance));
      const ly = Math.max(ph / 2 + 6, Math.min(height - ph / 2 - 6, my + ny * clearance));
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.beginPath();
      ctx.roundRect(lx - pw / 2, ly - ph / 2, pw, ph, 6);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#fbbf24';
      ctx.stroke();
      ctx.fillStyle = '#fef3c7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx, ly);
    }
    for (let i = 0; i < screenPts.length; i += 1) {
      const [px, py] = screenPts[i];
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 ? '#f59e0b' : '#22c55e';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#0f172a';
      ctx.stroke();
    }
    ctx.restore();
  };
  const showAllUnits = bulkMode || Boolean($('#map-all-units')?.checked);
  if (showAllUnits) requestBulkViewport(cx, cy, worldSize, width, height, data.unit.province_code);
  if ($('#map-grid-4000')?.checked) requestBasemapGridViewport(cx, cy, worldSize, width, height);
  const originalFields = data.snapshots?.find(snapshot => snapshot.snapshot_kind === 'provincial_original')?.payload?.fields || {};
  const allUnitsForHit = showAllUnits && !bulkMode
    ? filteredBulkMapUnits().filter(u => u.id !== data.unit.id && u.geometry).map(u => ({ ...u, current: false }))
    : [];
  drawnUnitHitTargets = bulkMode ? filteredBulkMapUnits() : [
    ...(data.isOverviewOnly ? [] : [{ id: data.unit.id, code: data.unit.code, geometry: data.unit.geometry, streetName: originalFields.STREET_NAME ?? originalFields.STREET_NAM ?? data.unit.name, streetValue: originalFields.STREET_VALUE ?? originalFields.STREET_VAL ?? null, current: true }]),
    ...allUnitsForHit,
    ...(data.isOverviewOnly ? [] : ($('#map-adjacent-units')?.checked ? data.adjacentUnits || [] : []).filter(unit => unit.geometry && !allUnitsForHit.some(u => u.id === unit.id)).map(unit => ({ ...unit, current: false })))
  ];

  ctx.clearRect(0, 0, width, height);

  if (bulkMode) {
    drawnPoiHitTargets = [];
    hideMapTooltip();
    if ($('#map-grid-4000')?.checked) drawBasemapGrid4000(ctx, project, showGoogle);
    const showBulkParcels = Boolean($('#map-parcels')?.checked && data.parcelOverlay?.features?.length);
    for (const id of ['map-adjacent-legend', 'map-zoning-legend',
      'map-spurs-legend', 'map-spurs-explanation', 'map-doh-legend']) {
      const element = $(`#${id}`);
      if (element) element.hidden = true;
    }
    if ($('#map-parcels-legend')) $('#map-parcels-legend').hidden = !showBulkParcels;
    if (showBulkParcels) {
      for (const feature of data.parcelOverlay.features) {
        if (!feature?.geometry) continue;
        const pType = Number(feature.properties?.parcelType ?? feature.properties?.parcel_type);
        const isChanote = pType === 1;
        const isPub = pType === 4 || pType === 5;
        ctx.save();
        ctx.lineWidth = isChanote ? 1.15 : 1;
        if (isPub) ctx.setLineDash([4, 3]);
        ctx.strokeStyle = isChanote ? (showGoogle ? '#fb923c' : '#ea580c') : isPub ? (showGoogle ? '#38bdf8' : '#0284c7') : 'rgba(148,163,184,0.85)';
        ctx.fillStyle = isChanote ? 'rgba(249,115,22,0.10)' : isPub ? 'rgba(56,189,248,0.12)' : 'rgba(148,163,184,0.08)';
        drawPolygonGeometry(ctx, feature.geometry, project);
        ctx.fill('evenodd');
        ctx.stroke();
        ctx.restore();
      }
    }
    const drawOrder = [...drawnUnitHitTargets].sort((a, b) => {
      const rank = u => bulkSelected.has(u.id) ? 4 : ((u.confirmed_count || 0) >= 7 ? 3 : ((u.confirmed_count || 0) > 0 ? 2 : ((u.field_photo_count || 0) > 0 || (u.field_round_count || 0) > 0 ? 1 : 0)));
      return rank(a) - rank(b);
    });
    for (const unit of drawOrder) {
      ctx.save();
      const chosen = bulkSelected.has(unit.id);
      const cCount = Number(unit.confirmed_count || 0);
      const hasField = Number(unit.field_photo_count || 0) > 0 || Number(unit.field_round_count || 0) > 0;
      drawPolygonGeometry(ctx, unit.geometry, project);
      if (chosen) {
        ctx.fillStyle = 'rgba(217, 70, 239, 0.34)';
        ctx.fill('evenodd');
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.lineWidth = 8;
        ctx.stroke();
        ctx.strokeStyle = '#c026d3';
        ctx.lineWidth = 4.2;
        ctx.stroke();
        if (cCount >= 7) {
          ctx.setLineDash([6, 5]);
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 2.2;
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else if (cCount >= 7) {
        ctx.fillStyle = 'rgba(34, 197, 94, 0.30)';
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 5.5;
        ctx.stroke();
        ctx.strokeStyle = showGoogle ? '#22c55e' : '#15803d';
        ctx.lineWidth = 3.4;
        ctx.stroke();
      } else if (cCount > 0) {
        ctx.fillStyle = 'rgba(168, 85, 247, 0.26)';
        ctx.fill('evenodd');
        ctx.strokeStyle = showGoogle ? '#c084fc' : '#7e22ce';
        ctx.lineWidth = 3.2;
        ctx.stroke();
      } else if (hasField) {
        ctx.fillStyle = 'rgba(37, 99, 235, 0.28)';
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.strokeStyle = showGoogle ? '#38bdf8' : '#2563eb';
        ctx.lineWidth = 3.2;
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.12)';
        ctx.fill('evenodd');
        ctx.strokeStyle = showGoogle ? '#facc15' : '#b45309';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
      ctx.restore();
    }
    drawFieldUnitOverlays(ctx, drawOrder, project, zoom, width, height);
    drawStreetViewPin();
    drawMeasureOverlay();
    return;
  }

  // 1. Draw older geometry versions if present (dashed outline)
  for (const ver of $('#map-history').checked ? data.geometryVersions || [] : []) {
    if (ver.version === data.unit.geometry_version) continue;
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = showGoogle ? '#f8fafc' : '#7c8f87';
    drawPolygonGeometry(ctx, ver.geometry, project);
    ctx.stroke();
    ctx.restore();
  }

  // 1a. Draw all units in province/view (status-colored) when "แสดงทุกท่อน (ดูสถานะ)" is checked
  if (showAllUnits && !bulkMode && allUnitsForHit.length) {
    const viewOrder = [...allUnitsForHit].sort((a, b) => {
      const rank = u => (u.confirmed_count || 0) >= 7 ? 3 : ((u.confirmed_count || 0) > 0 ? 2 : ((u.field_photo_count || 0) > 0 || (u.field_round_count || 0) > 0 ? 1 : 0));
      return rank(a) - rank(b);
    });
    for (const unit of viewOrder) {
      ctx.save();
      const cCount = Number(unit.confirmed_count || 0);
      const hasField = Number(unit.field_photo_count || 0) > 0 || Number(unit.field_round_count || 0) > 0;
      drawPolygonGeometry(ctx, unit.geometry, project);
      if (cCount >= 7) {
        ctx.fillStyle = 'rgba(34, 197, 94, 0.28)';
        ctx.fill('evenodd');
        ctx.strokeStyle = showGoogle ? '#22c55e' : '#15803d';
        ctx.lineWidth = 3.2;
        ctx.stroke();
      } else if (cCount > 0) {
        ctx.fillStyle = 'rgba(168, 85, 247, 0.24)';
        ctx.fill('evenodd');
        ctx.strokeStyle = showGoogle ? '#c084fc' : '#7e22ce';
        ctx.lineWidth = 2.8;
        ctx.stroke();
      } else if (hasField) {
        ctx.fillStyle = 'rgba(37, 99, 235, 0.28)';
        ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 4.6;
        ctx.stroke();
        ctx.strokeStyle = showGoogle ? '#38bdf8' : '#2563eb';
        ctx.lineWidth = 3;
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.11)';
        ctx.fill('evenodd');
        ctx.strokeStyle = showGoogle ? '#facc15' : '#b45309';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }
    drawFieldUnitOverlays(ctx, viewOrder, project, zoom, width, height);
  }

  // 1a-highlight: highlight the unit currently clicked/inspected on the map (e.g., ST001.4 in overview mode)
  if (pinnedMapUnit?.geometry && !bulkMode && pinnedMapUnit.id !== data.unit.id) {
    ctx.save();
    drawPolygonGeometry(ctx, pinnedMapUnit.geometry, project);
    ctx.fillStyle = 'rgba(217, 70, 239, 0.34)';
    ctx.fill('evenodd');
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.strokeStyle = '#c026d3';
    ctx.lineWidth = 4.2;
    ctx.stroke();
    ctx.restore();
  }

  // 1b. Draw adjacent/continuous units (≤ 50m) if enabled
  const adjacentList = !bulkMode && $('#map-adjacent-units')?.checked ? (data.adjacentUnits || []) : [];
  if ($('#map-adjacent-legend')) $('#map-adjacent-legend').hidden = !adjacentList.length || !$('#map-adjacent-units')?.checked;
  const currentCenter = geometryAnchor(data.unit.geometry);
  for (const adj of adjacentList) {
    if (!adj.geometry) continue;
    ctx.save();
    ctx.setLineDash([8, 4]);
    ctx.lineWidth = showGoogle ? 3 : 2.2;
    ctx.strokeStyle = showGoogle ? '#38bdf8' : '#0284c7';
    ctx.fillStyle = showGoogle ? 'rgba(56, 189, 248, 0.22)' : 'rgba(2, 132, 199, 0.14)';
    drawPolygonGeometry(ctx, adj.geometry, project);
    ctx.fill('evenodd');
    ctx.stroke();
    ctx.setLineDash([]);
    const anchor = visiblePolygonAnchor(adj.geometry, currentCenter, project, width, height);
    if (anchor) {
      const [ax, ay] = project(anchor[0], anchor[1]);
      if (ax >= -20 && ax <= width + 20 && ay >= -20 && ay <= height + 20) {
        const tag = `${adj.code || adj.id}`;
        ctx.font = 'bold 13px system-ui, sans-serif';
        const tx = Math.max(6, Math.min(width - ctx.measureText(tag).width - 6, ax - ctx.measureText(tag).width / 2));
        const ty = Math.max(16, Math.min(height - 8, ay));
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = '#fff';
        ctx.strokeText(tag, tx, ty);
        ctx.fillStyle = '#0369a1';
        ctx.fillText(tag, tx, ty);
      }
    }
    ctx.restore();
  }

  // 2. Draw current unit Polygon (magenta/purple — never collides with green "confirmed 7/7")
  if (!data.isOverviewOnly) {
    ctx.lineWidth = showGoogle ? 3.2 : 2.4;
    ctx.strokeStyle = showGoogle ? '#e879f9' : '#a21caf';
    ctx.fillStyle = showGoogle ? 'rgba(217, 70, 239, 0.28)' : 'rgba(192, 38, 211, 0.22)';
    if (!bulkMode) {
      drawPolygonGeometry(ctx, data.unit.geometry, project);
      ctx.fill('evenodd');
      ctx.stroke();
    }
  }
  // 3a. Draw LDD Land Use polygons (Factor 2 evidence) when enabled
  const lddFeatures = $('#map-ldd')?.checked ? (data.lddOverlay?.features || []) : [];
  if ($('#map-ldd-legend')) {
    $('#map-ldd-legend').hidden = !lddFeatures.length || !$('#map-ldd')?.checked;
    if ($('#map-ldd-count')) $('#map-ldd-count').textContent = lddFeatures.length ? `(${lddFeatures.length} แปลง)` : '';
  }
  const lddStyle = code => {
    const c = String(code || '').toUpperCase();
    if (c.startsWith('U1')) return { stroke: '#e11d48', fill: 'rgba(244, 63, 94, 0.22)' };
    if (c.startsWith('U2')) return { stroke: '#d97706', fill: 'rgba(245, 158, 11, 0.20)' };
    if (c.startsWith('U3')) return { stroke: '#4f46e5', fill: 'rgba(99, 102, 241, 0.22)' };
    if (c.startsWith('U5')) return { stroke: '#9333ea', fill: 'rgba(168, 85, 247, 0.22)' };
    if (c.startsWith('U4')) return { stroke: '#475569', fill: 'rgba(100, 116, 139, 0.22)' };
    if (c.startsWith('A')) return { stroke: '#16a34a', fill: 'rgba(34, 197, 94, 0.18)' };
    if (c.startsWith('F')) return { stroke: '#15803d', fill: 'rgba(21, 128, 61, 0.22)' };
    if (c.startsWith('W')) return { stroke: '#0284c7', fill: 'rgba(14, 165, 233, 0.20)' };
    return { stroke: '#64748b', fill: 'rgba(148, 163, 184, 0.18)' };
  };
  const lddLabeled = new Set();
  for (const feature of lddFeatures) {
    if (!feature?.geometry) continue;
    const st = lddStyle(feature.properties?.useCode);
    ctx.save();
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = st.stroke;
    ctx.fillStyle = st.fill;
    drawPolygonGeometry(ctx, feature.geometry, project);
    ctx.fill('evenodd');
    ctx.stroke();
    ctx.setLineDash([]);
    const lbl = [feature.properties?.useCode, feature.properties?.useName].filter(Boolean).join(' · ');
    if (lbl && !lddLabeled.has(lbl)) {
      const anchor = visiblePolygonAnchor(feature.geometry, currentCenter, project, width, height);
      if (anchor) {
        const [ax, ay] = project(anchor[0], anchor[1]);
        if (ax >= 16 && ax <= width - 16 && ay >= 16 && ay <= height - 16) {
          lddLabeled.add(lbl);
          ctx.font = '700 11.5px system-ui, sans-serif';
          const tw = Math.min(220, ctx.measureText(lbl).width + 10);
          const bx = Math.max(6, Math.min(width - tw - 6, ax - tw / 2));
          const by = Math.max(6, Math.min(height - 22, ay - 9));
          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.strokeStyle = st.stroke;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(bx, by, tw, 18, 4);
          else ctx.rect(bx, by, tw, 18);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#0f172a';
          ctx.textBaseline = 'middle';
          ctx.fillText(lbl, bx + 5, by + 9.5, tw - 10);
        }
      }
    }
    ctx.restore();
  }

  // 3. Draw archived zoning data beneath roads and the selected unit outline.
  const zoningFeatures = $('#map-zoning').checked ? data.zoningOverlay?.features || [] : [];
  $('#map-zoning-legend').hidden = !zoningFeatures.length || !$('#map-zoning').checked;
  for (const feature of zoningFeatures) {
    ctx.save();
    ctx.lineWidth = 1.15;
    const rgb = feature.properties?.__fillColor || [168, 85, 247, 255];
    ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.95)`;
    ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${showGoogle ? 0.32 : 0.24})`;
    drawPolygonGeometry(ctx, feature.geometry, project);
    ctx.fill('evenodd');
    ctx.stroke();
    ctx.restore();
  }
  // 3b. Draw PARCEL_xx_xx polygons from branch GPKG when toggled on
  if ($('#map-grid-4000')?.checked) drawBasemapGrid4000(ctx, project, showGoogle);
  const showParcels = Boolean($('#map-parcels')?.checked);
  const parcelFeatures = showParcels ? (data.parcelOverlay?.features || []) : [];
  if ($('#map-parcels-legend')) {
    $('#map-parcels-legend').hidden = !showParcels || !parcelFeatures.length;
    if ($('#map-parcels-count')) {
      const trunc = data.parcelOverlay?.truncated ? '+' : '';
      $('#map-parcels-count').textContent = parcelFeatures.length ? `(${parcelFeatures.length.toLocaleString('th-TH')}${trunc} แปลง)` : '';
    }
  }
  for (const feature of parcelFeatures) {
    const pt = feature.properties?.parcelType;
    const isPub = pt === 7 || pt === 13;
    const isChanote = pt === 1;
    ctx.save();
    ctx.lineWidth = isChanote ? 1.15 : 1;
    if (isPub) ctx.setLineDash([4, 3]);
    ctx.strokeStyle = isChanote ? (showGoogle ? '#fb923c' : '#ea580c') : isPub ? (showGoogle ? '#38bdf8' : '#0284c7') : 'rgba(148,163,184,0.85)';
    ctx.fillStyle = isChanote ? 'rgba(249,115,22,0.10)' : isPub ? 'rgba(56,189,248,0.12)' : 'rgba(148,163,184,0.08)';
    drawPolygonGeometry(ctx, feature.geometry, project);
    ctx.fill('evenodd');
    ctx.stroke();
    ctx.restore();
  }
  // 3c. Draw active Factor-5 cross-section pair when clicked from the sample table
  if (activeCrossSection?.sample) {
    const s = activeCrossSection.sample;
    const [dLng, dLat] = data.parcelOverlay?.datumShift || [0, 0];
    const hasLine = Array.isArray(s.line) && s.line.length >= 2;
    const pt = Array.isArray(s.point) && s.point.length >= 2 ? [Number(s.point[0]) + dLng, Number(s.point[1]) + dLat] : null;
    const isUsed = s.quality === 'matched';
    const isReview = s.quality === 'review';
    const lineColor = isUsed ? '#06b6d4' : isReview ? '#f97316' : '#ef4444';
    const badgeBg = isUsed ? 'rgba(21, 128, 61, 0.96)' : isReview ? 'rgba(180, 83, 9, 0.96)' : 'rgba(185, 28, 28, 0.96)';
    ctx.save();
    if (hasLine) {
      const [ax, ay] = project(Number(s.line[0][0]) + dLng, Number(s.line[0][1]) + dLat);
      const [bx, by] = project(Number(s.line[1][0]) + dLng, Number(s.line[1][1]) + dLat);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(255,255,255,0.96)'; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      if (!isUsed) ctx.setLineDash([8, 4]);
      ctx.lineWidth = 4.2; ctx.strokeStyle = lineColor; ctx.stroke();
      ctx.setLineDash([]);
      for (const [ex, ey] of [[ax, ay], [bx, by]]) {
        ctx.beginPath(); ctx.arc(ex, ey, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#facc15'; ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = '#0f172a'; ctx.stroke();
      }
    }
    if (pt) {
      const [px, py] = project(pt[0], pt[1]);
      if (!hasLine) {
        ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.fillStyle = lineColor; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      }
      const qLabel = isUsed ? 'ใช้คำนวณ' : isReview ? 'ไม่ได้ใช้ · เหลื่อม/รอตรวจ' : 'ไม่ได้ใช้ · จับคู่ไม่ได้';
      const label = `หน้าตัด #${activeCrossSection.index} · ${s.widthM != null ? `${s.widthM} ม.` : '—'} (${qLabel})`;
      ctx.font = '700 12.5px "Sarabun", "Noto Sans Thai", sans-serif';
      const tw = ctx.measureText(label).width + 14;
      const lx = Math.min(width - tw - 8, Math.max(8, px - tw / 2));
      const ly = Math.max(26, py - 16);
      ctx.fillStyle = badgeBg;
      ctx.beginPath(); ctx.roundRect(lx, ly - 17, tw, 23, 6); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(label, lx + 7, ly - 1);
    }
    ctx.restore();
  }
  // Repaint the selected boundary on top so the zoning fill never hides the unit being reviewed.
  ctx.save();
  ctx.lineWidth = showGoogle ? 3.2 : 2.4;
  ctx.strokeStyle = showGoogle ? '#e879f9' : '#a21caf';
  if (!bulkMode && !data.isOverviewOnly) {
    drawPolygonGeometry(ctx, data.unit.geometry, project);
    ctx.stroke();
  }
  ctx.restore();

  // 3d. Draw protruding spurs (Case 2 anomaly) directly on the map
  const spurBranches = data.spurAnalysis?.branchGeoms || [];
  const hasSpurs = spurBranches.length > 0;
  if ($('#map-spurs-control')) $('#map-spurs-control').hidden = !hasSpurs;
  if ($('#map-spurs-count')) $('#map-spurs-count').textContent = String(spurBranches.length);
  const showSpurs = hasSpurs && Boolean($('#map-spurs')?.checked);
  if ($('#map-spurs-legend')) $('#map-spurs-legend').hidden = !showSpurs;
  if ($('#map-spurs-explanation')) $('#map-spurs-explanation').hidden = !showSpurs;
  if (showSpurs) {
    ctx.save();
    for (const branch of spurBranches) {
      if (!branch.geometry) continue;
      if (showGoogle) {
        ctx.lineWidth = 5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        drawPolygonGeometry(ctx, branch.geometry, project);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(220, 38, 38, 0.48)';
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 2.4;
      drawPolygonGeometry(ctx, branch.geometry, project);
      ctx.fill();
      ctx.stroke();

      // Keep the badge outside the projected spur outline.
      let sx = 0, sy = 0, sc = 0;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const coordsList = branch.geometry.type === 'MultiPolygon' ? branch.geometry.coordinates : [branch.geometry.coordinates];
      for (const poly of coordsList) {
        const ring = poly?.[0] || [];
        for (const [lng, lat] of ring) {
          const [px, py] = project(lng, lat);
          sx += px; sy += py; sc++;
          minX = Math.min(minX, px); minY = Math.min(minY, py);
          maxX = Math.max(maxX, px); maxY = Math.max(maxY, py);
        }
      }
      if (sc > 0) {
        const cx = sx / sc, cy = sy / sc;
        const label = `แง่ง #${branch.branchNo} · ${Number(branch.spurM || 0).toLocaleString('th-TH')} ม.`;
        ctx.font = '700 12px "Sarabun", "Noto Sans Thai", sans-serif';
        const tw = ctx.measureText(label).width + 14;
        const badgeHeight = 22;
        const gap = 10;
        const candidates = [
          [maxX + gap, cy - badgeHeight / 2],
          [minX - tw - gap, cy - badgeHeight / 2],
          [cx - tw / 2, minY - badgeHeight - gap],
          [cx - tw / 2, maxY + gap]
        ];
        const fits = ([x, y]) => x >= 8 && x + tw <= width - 8 && y >= 8 && y + badgeHeight <= height - 8;
        const clamp = ([x, y]) => [
          Math.max(8, Math.min(width - tw - 8, x)),
          Math.max(8, Math.min(height - badgeHeight - 8, y))
        ];
        const overlap = ([x, y]) => Math.max(0, Math.min(x + tw, maxX + 4) - Math.max(x, minX - 4))
          * Math.max(0, Math.min(y + badgeHeight, maxY + 4) - Math.max(y, minY - 4));
        const position = candidates.find(fits)
          || candidates.map(clamp).find(candidate => overlap(candidate) === 0);
        if (!position) continue;
        const [lx, ly] = position;
        ctx.fillStyle = 'rgba(185, 28, 28, 0.95)';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(lx, ly, tw, badgeHeight, 6);
        else ctx.rect(lx, ly, tw, badgeHeight);
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.fillText(label, lx + 7, ly + 15);
      }
    }
    ctx.restore();
  }
  // 4. Draw non-matching OSM roads
  for (const road of $('#map-osm-roads').checked ? data.roads : []) {
    if (road.name_matched) continue;
    const coords = road.geometry?.coordinates || [];
    if (coords.length < 2) continue;
    ctx.beginPath();
    coords.forEach(([lng, lat], i) => i ? ctx.lineTo(...project(lng, lat)) : ctx.moveTo(...project(lng, lat)));
    ctx.lineWidth = showGoogle ? 2.2 : 1.8;
    ctx.strokeStyle = showGoogle ? 'rgba(226, 232, 240, 0.78)' : 'rgba(140, 155, 165, 0.65)';
    ctx.stroke();
  }

  // 5. Draw name-matched OSM roads prominently
  for (const road of $('#map-osm-roads').checked ? data.roads : []) {
    if (!road.name_matched) continue;
    const coords = road.geometry?.coordinates || [];
    if (coords.length < 2) continue;
    ctx.beginPath();
    coords.forEach(([lng, lat], i) => i ? ctx.lineTo(...project(lng, lat)) : ctx.moveTo(...project(lng, lat)));
    if (showGoogle) {
      ctx.lineWidth = 5.5;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.stroke();
    }
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = '#ea580c';
    ctx.stroke();
  }

  // 6. Factor 7 and factor 2 are independent POI snapshots and map switches.
  drawnPoiHitTargets = [];
  const yellowPoiIds = $('#map-land-use-pois').checked
    ? new Set((data.landUsePois || []).map(place => place.osm_id)) : new Set();
  for (const place of $('#map-pois').checked ? data.places : []) {
    if (yellowPoiIds.has(place.osm_id)) continue;
    const [px, py] = project(place.lng, place.lat);
    if (px < -10 || px > width + 10 || py < -10 || py > height + 10) continue;
    const radius = place.nearBoundary ? 4.5 : 3.2;
    ctx.beginPath();
    ctx.fillStyle = place.nearBoundary ? '#ef4444' : '#38bdf8';
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
    drawnPoiHitTargets.push({ kind: 'factor7', place, x: px, y: py, r: radius });
  }
  for (const place of $('#map-land-use-pois').checked ? data.landUsePois || [] : []) {
    const [px, py] = project(place.lng, place.lat);
    if (px < -10 || px > width + 10 || py < -10 || py > height + 10) continue;
    ctx.beginPath();
    ctx.fillStyle = '#facc15';
    ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
    drawnPoiHitTargets.push({ kind: 'land_use', place, x: px, y: py, r: 5.5 });
  }

  if (pinnedMapPoi) {
    const matched = drawnPoiHitTargets.find(t => t.kind === pinnedMapPoi.kind && t.place.osm_id === pinnedMapPoi.place?.osm_id);
    if (matched) {
      pinnedMapPoi = matched;
      renderMapTooltip(matched, true);
    } else {
      pinnedMapPoi = null;
      hideMapTooltip();
    }
  }

  const activeHighlight = pinnedMapPoi || (focusedLandUsePoi && $('#map-land-use-pois').checked
    ? { kind: 'land_use', place: focusedLandUsePoi } : null);
  if (activeHighlight?.place) {
    const [px, py] = project(activeHighlight.place.lng, activeHighlight.place.lat);
    if (px >= -20 && px <= width + 20 && py >= -20 && py <= height + 20) {
      const isF2 = activeHighlight.kind === 'land_use';
      ctx.save();
      ctx.beginPath(); ctx.arc(px, py, 12, 0, Math.PI * 2);
      ctx.strokeStyle = isF2 ? '#ca8a04' : (activeHighlight.place.nearBoundary ? '#dc2626' : '#0284c7');
      ctx.lineWidth = 3; ctx.stroke();
      ctx.beginPath(); ctx.arc(px, py, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = isF2 ? '#facc15' : (activeHighlight.place.nearBoundary ? '#ef4444' : '#38bdf8');
      ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#0f172a'; ctx.stroke();
      ctx.restore();
    }
  }

  if ($('#map-poi-labels')?.checked !== false && drawnPoiHitTargets.length) {
    const activeOsmId = activeHighlight?.place?.osm_id;
    const placedBoxes = [];
    const sortedTargets = [...drawnPoiHitTargets].sort((a, b) => {
      const aAct = activeOsmId && a.place.osm_id === activeOsmId ? 0 : 1;
      const bAct = activeOsmId && b.place.osm_id === activeOsmId ? 0 : 1;
      if (aAct !== bAct) return aAct - bAct;
      const aKind = a.kind === 'land_use' ? 0 : (a.place.nearBoundary ? 1 : 2);
      const bKind = b.kind === 'land_use' ? 0 : (b.place.nearBoundary ? 1 : 2);
      if (aKind !== bKind) return aKind - bKind;
      return Number(a.place.distance_m ?? 9999) - Number(b.place.distance_m ?? 9999);
    });
    const maxLabels = 28;
    let drawnCount = 0;
    ctx.save();
    for (const item of sortedTargets) {
      const isFocus = activeOsmId && item.place.osm_id === activeOsmId;
      if (!isFocus && drawnCount >= maxLabels) break;
      const text = poiCanvasLabel(item.place, item.kind === 'land_use');
      if (!text) continue;
      ctx.font = isFocus || item.kind === 'land_use' ? '700 11.5px system-ui, sans-serif' : '600 11px system-ui, sans-serif';
      const padX = 5, boxH = 18;
      const boxW = Math.min(220, ctx.measureText(text).width + padX * 2);
      const candidates = [
        [item.x + 8, item.y - boxH / 2],
        [item.x - boxW / 2, item.y - boxH - 8],
        [item.x - boxW / 2, item.y + 8],
        [item.x - boxW - 8, item.y - boxH / 2]
      ];
      let chosen = null;
      for (const [cx, cy] of candidates) {
        const bx = Math.max(4, Math.min(width - boxW - 4, cx));
        const by = Math.max(4, Math.min(height - boxH - 4, cy));
        const overlapsBox = placedBoxes.some(b => !(bx + boxW + 2 < b.x || bx > b.x + b.w + 2 || by + boxH + 2 < b.y || by > b.y + b.h + 2));
        if (!overlapsBox) {
          chosen = { x: bx, y: by, w: boxW, h: boxH };
          break;
        }
      }
      if (!chosen && isFocus) {
        chosen = {
          x: Math.max(4, Math.min(width - boxW - 4, item.x + 10)),
          y: Math.max(4, Math.min(height - boxH - 4, item.y - boxH - 6)),
          w: boxW,
          h: boxH
        };
      }
      if (!chosen) continue;
      placedBoxes.push(chosen);
      drawnCount += 1;
      const borderColor = item.kind === 'land_use' ? '#ca8a04' : (item.place.nearBoundary ? '#dc2626' : '#0284c7');
      ctx.fillStyle = isFocus ? '#fefce8' : 'rgba(255, 255, 255, 0.92)';
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = isFocus ? 1.8 : 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(chosen.x, chosen.y, chosen.w, chosen.h, 4);
      else ctx.rect(chosen.x, chosen.y, chosen.w, chosen.h);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = item.place.correction?.factor2Key === 'removed' ? '#991b1b' : '#0f172a';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, chosen.x + padX, chosen.y + chosen.h / 2 + 0.5, chosen.w - padX * 2);
    }
    ctx.restore();
  }

  if (trafficMapPoint) {
    const [px, py] = project(trafficMapPoint.lng, trafficMapPoint.lat);
    if (px >= 0 && px <= width && py >= 0 && py <= height) {
      ctx.save();
      ctx.beginPath(); ctx.arc(px, py, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b'; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
      ctx.fillStyle = '#172e29'; ctx.font = 'bold 13px system-ui, sans-serif';
      const label = trafficMapPoint.method === 'official_gps'
        ? `จุดนับรถ GPS ${trafficMapPoint.km ? `กม.${trafficMapPoint.km} ` : ''}(ทางการ ทล.)`
        : `จุดนับรถ กม.${trafficMapPoint.km} (ประมาณ)`;
      const labelX = Math.max(4, Math.min(width - ctx.measureText(label).width - 4, px + 16));
      ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.strokeText(label, labelX, py - 15);
      ctx.fillText(label, labelX, py - 15);
      ctx.restore();
    }
  }

  const showDohSegment = Boolean(dohRecord && $('#map-doh-segment').checked);
  $('#map-doh-legend').hidden = !showDohSegment;
  if (showDohSegment) {
    const validLines = (dohRecord.lines || []).filter(line => Array.isArray(line) && line.length > 0);
    if (validLines.length) {
      ctx.save();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 8;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const line of validLines) {
        ctx.moveTo(...project(...line[0]));
        for (const point of line.slice(1)) ctx.lineTo(...project(...point));
      }
      ctx.stroke();
      ctx.strokeStyle = '#c026d3';
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.font = 'bold 13px system-ui, sans-serif';
      for (const [point, label, labelOffset] of [
        [validLines[0][0], `ต้นแนว กม.${dohRecord.kmStart}`, -12],
        [validLines.at(-1).at(-1), `ปลายแนว กม.${dohRecord.kmEnd}`, 22]
      ]) {
        const [x, y] = project(...point);
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.fillStyle = '#a21caf';
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
        const textX = Math.max(5, Math.min(width - ctx.measureText(label).width - 5, x + 10));
        ctx.lineWidth = 4;
        ctx.strokeText(label, textX, y + labelOffset);
        ctx.fillStyle = '#701a75';
        ctx.fillText(label, textX, y + labelOffset);
      }
      ctx.restore();
    }
  }
  drawStreetViewPin();
  drawMeasureOverlay();
}

function drawFieldUnitOverlays(ctx, units, project, zoom, width, height) {
  ctx.save();
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (const unit of units) {
    const photoCnt = Number(unit.field_photo_count || 0);
    const roundCnt = Number(unit.field_round_count || 0);
    if (!photoCnt && !roundCnt) continue;
    // Draw individual photo pins when zoomed in enough
    if (zoom >= 15 && Array.isArray(unit.field_photo_pins)) {
      for (const pin of unit.field_photo_pins) {
        const [px, py] = project(pin.lng, pin.lat);
        if (px < -10 || px > width + 10 || py < -10 || py > height + 10) continue;
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, Math.PI * 2);
        ctx.fillStyle = pin.source === 'manual_pin' ? '#ea580c' : '#0284c7';
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }
    const anchor = geometryAnchor(unit.geometry);
    if (!anchor) continue;
    const [ax, ay] = project(anchor[0], anchor[1]);
    if (ax < -40 || ax > width + 40 || ay < -20 || ay > height + 20) continue;
    const label = photoCnt > 0 ? `📷 ${photoCnt}` : `📱 ${roundCnt}`;
    const tw = ctx.measureText(label).width;
    const bw = tw + 10, bh = 18;
    const bx = ax - bw / 2, by = ay - bh / 2;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, 9) : ctx.rect(bx, by, bw, bh);
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = photoCnt > 0 ? '#38bdf8' : '#a78bfa';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, bx + 5, ay + 0.5);
  }
  ctx.restore();
}

function updateMapStatusBar() {
  const bar = $('#map-field-status-bar');
  if (!bar) return;
  const active = bulkMode || Boolean($('#map-all-units')?.checked);
  bar.hidden = !active;
  if (!active) return;
  const base = bulkVisibleUnits.filter(u => Number(u.excluded_from_auto) !== 1 && matchesBulkUnitFilter(u, {
    owner: $('#bulk-map-owner')?.value || '', search: $('#bulk-map-search')?.value || ''
  }));
  const counts = { all: base.length, field: 0, photos: 0, partial: 0, done: 0, todo: 0 };
  for (const u of base) {
    const c = Number(u.confirmed_count || 0);
    const ph = Number(u.field_photo_count || 0);
    const rd = Number(u.field_round_count || 0);
    if (ph > 0) counts.photos++;
    if (c >= 7) counts.done++;
    else if (c > 0) counts.partial++;
    else if (ph > 0 || rd > 0) counts.field++;
    else counts.todo++;
  }
  for (const [k, v] of Object.entries(counts)) {
    const el = bar.querySelector(`[data-ms-cnt="${k}"]`);
    if (el) el.textContent = v.toLocaleString('th-TH');
  }
  for (const btn of bar.querySelectorAll('[data-map-status]')) {
    const on = btn.dataset.mapStatus === mapStatusFilter;
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.style.fontWeight = on ? '700' : '500';
    btn.style.boxShadow = on ? 'inset 0 0 0 2px currentColor' : '';
  }
}

function matchesBulkFilter(unit) {
  if (Number(unit.excluded_from_auto) === 1) return false;
  if (!matchesBulkUnitFilter(unit, {
    owner: $('#bulk-map-owner')?.value || '', search: $('#bulk-map-search')?.value || ''
  })) return false;
  if (mapStatusFilter === 'all') return true;
  const c = Number(unit.confirmed_count || 0);
  const ph = Number(unit.field_photo_count || 0);
  const rd = Number(unit.field_round_count || 0);
  if (mapStatusFilter === 'field') return c < 7 && (ph > 0 || rd > 0);
  if (mapStatusFilter === 'photos') return ph > 0;
  if (mapStatusFilter === 'partial') return c > 0 && c < 7;
  if (mapStatusFilter === 'done') return c >= 7;
  if (mapStatusFilter === 'todo') return c === 0 && ph === 0 && rd === 0;
  return true;
}

function filteredBulkMapUnits() { return bulkVisibleUnits.filter(matchesBulkFilter); }

async function requestBulkViewport(cx, cy, worldSize, width, height, province) {
  const lng = x => x / worldSize * 360 - 180;
  const lat = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / worldSize))) * 180 / Math.PI;
  const owner = $('#bulk-map-owner')?.value || '';
  const search = $('#bulk-map-search')?.value?.trim() || '';
  const bbox = [lng(cx - width / 2), lat(cy + height / 2), lng(cx + width / 2), lat(cy - height / 2)];
  const key = province ? `${province}|${owner}|${search}` : `bbox|${bbox.map(v => v.toFixed(5)).join(',')}|${owner}|${search}`;
  if (key === bulkViewportKey) return;
  bulkViewportKey = key;
  const request = ++bulkMapRequest;
  try {
    const params = province ? { scope: 'province', province, owner, search } : { bbox: bbox.join(','), owner, search };
    const result = await api(`/api/map-units?${new URLSearchParams(params)}`);
    if ((!bulkMode && !$('#map-all-units')?.checked) || request !== bulkMapRequest) return;
    bulkVisibleUnits = result.units || [];
    updateMapStatusBar();
    $('#bulk-map-count').textContent = province
      ? `โหลด ${bulkVisibleUnits.length.toLocaleString('th-TH')} หน่วยที่ตรงตัวกรองทั้งจังหวัดแล้ว · ซูม/เลื่อนได้โดยแนวไม่หาย`
      : `แสดง ${bulkVisibleUnits.length.toLocaleString('th-TH')} หน่วยที่ตรงตัวกรองในภาพ`;
    if (selected) drawMap(selected);
  } catch (error) {
    if (request === bulkMapRequest) {
      bulkViewportKey = '';
      $('#bulk-map-count').textContent = `โหลดแนวหน่วยในภาพไม่สำเร็จ: ${error.message}`;
    }
  }
}

function invalidateBulkPreview() {
  bulkPreview = null;
  const result = $('#bulk-preview-result');
  if (result) { result.hidden = true; result.replaceChildren(); }
}

function renderBulkSelected() {
  const box = $('#bulk-selected-list');
  if (box) {
    box.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = `เลือกแล้ว ${bulkSelected.size.toLocaleString('th-TH')} หน่วย`;
    box.append(title);
    for (const unit of bulkSelected.values()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'bulk-unit-chip secondary';
      button.textContent = `${unit.code || unit.id} · ${unit.name || ''} ×`;
      button.title = 'นำหน่วยนี้ออกจากชุด';
      button.onclick = () => { bulkSelected.delete(unit.id); invalidateBulkPreview(); renderBulkSelected(); if (selected) drawMap(selected); };
      box.append(button);
    }
  }
  const floatCount = $('#bulk-floating-count');
  const floatList = $('#bulk-floating-list');
  const floatFoot = $('#bulk-floating-foot');
  if (floatCount) floatCount.textContent = bulkSelected.size.toLocaleString('th-TH');
  if (floatFoot) floatFoot.hidden = bulkSelected.size === 0;
  if (bulkSelected.size === 0 && (bulkMode || selected?.isOverviewOnly)) {
    renderUnitFactorCompareRow(null);
    renderUnitFieldPhotos([]);
  }
  if (floatList) {
    floatList.replaceChildren();
    if (!bulkSelected.size) {
      const empty = document.createElement('div');
      empty.className = 'bulk-floating-empty';
      empty.textContent = 'ยังไม่ได้เลือกหน่วย · คลิกหรือลากครอบบนแผนที่';
      floatList.append(empty);
    } else {
      let idx = 0;
      for (const unit of bulkSelected.values()) {
        idx += 1;
        const row = document.createElement('div');
        row.className = 'bulk-floating-item';
        const text = document.createElement('div');
        text.className = 'bulk-floating-item-text';
        text.style.cursor = 'pointer';
        text.title = 'คลิกเพื่อดูตารางเทียบ 7 ปัจจัยของหน่วยนี้ด้านล่างแผนที่';
        text.onclick = () => loadUnitFactorCompare(unit.id, false);
        const code = document.createElement('span');
        code.className = 'bulk-floating-item-code';
        code.textContent = `${idx}. ${unit.code || unit.id}`;
        const name = document.createElement('span');
        name.className = 'bulk-floating-item-name';
        name.textContent = unit.name || unit.streetName || '';
        text.append(code, name);
        const cCount = Number(unit.confirmed_count || 0);
        if (cCount > 0) {
          const badge = document.createElement('span');
          badge.className = `bulk-floating-badge ${cCount >= 7 ? 'is-done' : 'is-part'}`;
          badge.textContent = cCount >= 7 ? '✓ 7/7' : `${cCount}/7`;
          text.append(badge);
        }
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'bulk-floating-remove';
        rm.textContent = '×';
        rm.title = 'นำหน่วยนี้ออกจากชุด';
        rm.setAttribute('aria-label', `นำ ${unit.code || unit.id} ออกจากชุด`);
        rm.onclick = () => {
          bulkSelected.delete(unit.id);
          invalidateBulkPreview();
          renderBulkSelected();
          if (selected) drawMap(selected);
        };
        row.append(text, rm);
        floatList.append(row);
      }
      floatList.scrollTop = floatList.scrollHeight;
    }
  }
}

function addBulkUnits(units) {
  const next = units.filter(unit => unit?.id && Number(unit.excluded_from_auto) !== 1 && !bulkSelected.has(unit.id));
  if (bulkSelected.size + next.length > 200) {
    $('#bulk-map-count').textContent = 'เลือกได้ไม่เกิน 200 หน่วยต่อชุด กรุณากรองสายทางหรือเลือกทีละช่วง';
    const hint = $('#bulk-floating-hint');
    if (hint) hint.textContent = 'เลือกได้สูงสุด 200 หน่วยต่อชุด กรุณาซูมเข้าหรือกรองก่อน';
    return 0;
  }
  for (const unit of next) bulkSelected.set(unit.id, unit);
  invalidateBulkPreview();
  renderBulkSelected();
  if (next.length) loadUnitFactorCompare(next.at(-1).id, false);
  if (selected) drawMap(selected);
  return next.length;
}

function bulkF4ScoreText(m) {
  if (m === '' || m == null) return '';
  const n = Number(m);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n === 0) return '0 คะแนน (อื่นๆ/ไม่มีทางเข้าออก)';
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

function bulkF5ScoreText(m) {
  if (m === '' || m == null) return '';
  const n = Number(m);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n <= 2) return '1 คะแนน (≤ 2 ม.)';
  if (n < 6) return '2 คะแนน (>2–<6 ม.)';
  if (n < 10) return '3 คะแนน (6–<10 ม.)';
  if (n < 18) return '4 คะแนน (10–<18 ม.)';
  return '5 คะแนน (≥ 18 ม.)';
}

function bulkFormPayload(action) {
  const changes = [];
  for (let factor = 1; factor <= 7; factor += 1) {
    const val = ($(`#bulk-f${factor}`)?.value || '').trim();
    if (val) changes.push({ factor, value: val });
  }
  return {
    action,
    unitIds: [...bulkSelected.keys()],
    changes,
    source: ($('#bulk-source')?.value || '').trim(),
    reviewer: ($('#bulk-reviewer')?.value || '').trim(),
    reason: ($('#bulk-reason')?.value || '').trim()
  };
}

if ($('#bulk-mode-toggle')) {
  const setBulkBoxSelect = enabled => {
    bulkBoxSelectMode = Boolean(enabled);
    document.body.classList.toggle('bulk-box-select-active', bulkBoxSelectMode);
    const btn = $('#bulk-box-select-toggle');
    if (btn) {
      btn.setAttribute('aria-pressed', String(bulkBoxSelectMode));
      btn.textContent = bulkBoxSelectMode ? '✓ ลากครอบอยู่' : '⬚ ลากครอบ';
    }
    const hint = $('#bulk-floating-hint');
    if (hint) {
      hint.innerHTML = bulkBoxSelectMode
        ? '<strong>โหมดลากครอบเปิดอยู่:</strong> ลากครอบเพื่อเลือกเพิ่ม · กด <strong>Ctrl+คลิก/ลาก</strong> เพื่อยกเลิกเลือก'
        : '<strong>Shift+คลิก/ลาก</strong> เลือกเพิ่ม · <strong>Ctrl+คลิก/ลาก</strong> ยกเลิกเลือก · หรือกดปุ่ม <strong>⬚ ลากครอบ</strong>';
    }
  };
  const setBulkMode = enabled => {
    bulkMode = Boolean(enabled);
    document.body.classList.toggle('bulk-map-active', bulkMode);
    $('#bulk-mode-toggle').setAttribute('aria-pressed', String(bulkMode));
    $('#bulk-mode-toggle').textContent = bulkMode ? '✓ กำลังเลือกหลายหน่วย · กดเพื่อจบ' : '☐ เลือกหลายหน่วยบนแผนที่';
    $('#bulk-review-panel').hidden = !bulkMode;
    const floatBox = $('#bulk-floating-box');
    if (floatBox) floatBox.hidden = !bulkMode;
    if (bulkMode) { bulkViewportKey = ''; setMapExpanded(true); renderBulkSelected(); }
    else { setBulkBoxSelect(false); ++bulkMapRequest; bulkVisibleUnits = []; }
    updateMapStatusBar();
    if (selected) drawMap(selected);
  };
  const openAllUnitsViewOnly = () => {
    setBulkMode(false);
    if ($('#map-all-units')) $('#map-all-units').checked = true;
    bulkViewportKey = '';
    updateMapStatusBar();
    setMapExpanded(true);
    if (selected) drawMap(selected);
    requestAnimationFrame(() => $('#map-stage')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  openBulkMapMode = openAllUnitsViewOnly;
  $('#bulk-mode-toggle').onclick = () => setBulkMode(!bulkMode);
  if ($('#map-all-units')) {
    $('#map-all-units').onchange = () => {
      bulkViewportKey = '';
      if (!$('#map-all-units').checked && !bulkMode) { ++bulkMapRequest; bulkVisibleUnits = []; }
      updateMapStatusBar();
      if (selected) drawMap(selected);
    };
  }
  if ($('#map-field-status-bar')) {
    $('#map-field-status-bar').addEventListener('click', event => {
      const btn = event.target.closest('[data-map-status]');
      if (!btn) return;
      mapStatusFilter = btn.dataset.mapStatus || 'all';
      updateMapStatusBar();
      if (selected) drawMap(selected);
    });
  }
  if ($('#open-all-units-map')) {
    $('#open-all-units-map').onclick = async () => {
      if (selected && !selected.isOverviewOnly) {
        openAllUnitsViewOnly();
        return;
      }
      try {
        const prov = ($('#filter-province')?.value || '').trim()
          || (lastLoadedUnits.find(u => u.province_code)?.province_code || '').trim()
          || ($('#reference-province')?.value || '').trim();
        const params = prov ? { scope: 'province', province: prov } : { bbox: '97.0,5.5,106.0,21.0' };
        const res = await api(`/api/map-units?${new URLSearchParams(params)}`);
        const list = res.units || [];
        if (!list.length) {
          $('#catalog-status').textContent = 'ยังไม่มีหน่วยที่ดินในฐานข้อมูล กรุณานำเข้า GDB ก่อน';
          return;
        }
        let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
        for (const u of list) {
          const pts = u.geometry?.type === 'Polygon'
            ? u.geometry.coordinates.flat()
            : (u.geometry?.coordinates || []).flat(2);
          for (const pt of pts) {
            if (!Array.isArray(pt) || pt.length < 2) continue;
            if (pt[0] < minLng) minLng = pt[0];
            if (pt[0] > maxLng) maxLng = pt[0];
            if (pt[1] < minLat) minLat = pt[1];
            if (pt[1] > maxLat) maxLat = pt[1];
          }
        }
        if (!Number.isFinite(minLng)) return;
        const padX = Math.max(0.002, (maxLng - minLng) * 0.05);
        const padY = Math.max(0.002, (maxLat - minLat) * 0.05);
        const bboxPoly = {
          type: 'Polygon',
          coordinates: [[[minLng - padX, minLat - padY], [maxLng + padX, minLat - padY], [maxLng + padX, maxLat + padY], [minLng - padX, maxLat + padY], [minLng - padX, minLat - padY]]]
        };
        document.body.classList.add('map-overview-only');
        $('#workspace').hidden = false;
        $('#unit-code').textContent = 'ภาพรวมทุกท่อน';
        $('#unit-version').textContent = `${list.length.toLocaleString('th-TH')} หน่วย`;
        $('#unit-alignment-badge').textContent = 'ยังไม่ได้เลือกหน่วย';
        $('#unit-name').textContent = 'แผนที่แสดงทุกท่อน (คลิกท่อนถนนเพื่อเปิดดู หรือกด “เลือกหลายหน่วยบนแผนที่”)';
        $('#unit-office').textContent = prov ? `จังหวัดรหัส ${prov}` : '';
        mapZoomOffset = 0;
        mapPan = { x: 0, y: 0 };
        lastIframeSrc = '';
        bulkVisibleUnits = list;
        bulkViewportKey = prov ? `${prov}||` : '';
        selected = {
          isOverviewOnly: true,
          unit: { id: '__overview__', code: 'ภาพรวม', name: 'แผนที่แสดงทุกท่อน', province_code: prov, geometry: bboxPoly, geometry_version: 1 },
          places: [],
          landUsePois: [],
          roads: [],
          adjacentUnits: [],
          snapshots: [],
          zoningOverlay: { type: 'FeatureCollection', features: [] }
        };
        openAllUnitsViewOnly();
      } catch (error) {
        $('#catalog-status').textContent = error.message;
      }
    };
  }
  if ($('#bulk-box-select-toggle')) {
    $('#bulk-box-select-toggle').onclick = () => setBulkBoxSelect(!bulkBoxSelectMode);
  }
  if ($('#bulk-floating-collapse')) {
    $('#bulk-floating-collapse').onclick = () => {
      const box = $('#bulk-floating-box');
      if (!box) return;
      const collapsed = box.classList.toggle('is-collapsed');
      const btn = $('#bulk-floating-collapse');
      btn.textContent = collapsed ? '+' : '−';
      btn.setAttribute('aria-expanded', String(!collapsed));
    };
  }
  if ($('#bulk-floating-clear')) {
    $('#bulk-floating-clear').onclick = () => {
      bulkSelected.clear();
      invalidateBulkPreview();
      renderBulkSelected();
      if (selected) drawMap(selected);
    };
  }
  if ($('#bulk-floating-goto')) {
    $('#bulk-floating-goto').onclick = () => {
      $('#bulk-review-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }
  const floatHead = $('#bulk-floating-head');
  const floatBox = $('#bulk-floating-box');
  if (floatHead && floatBox) {
    let boxDrag = null;
    floatHead.addEventListener('pointerdown', event => {
      if (event.target.closest('button') || event.button !== 0) return;
      event.stopPropagation();
      const stageRect = $('#map-stage').getBoundingClientRect();
      const boxRect = floatBox.getBoundingClientRect();
      boxDrag = {
        id: event.pointerId,
        offsetX: event.clientX - boxRect.left,
        offsetY: event.clientY - boxRect.top,
        stageRect
      };
      floatHead.setPointerCapture(event.pointerId);
    });
    floatHead.addEventListener('pointermove', event => {
      if (!boxDrag || boxDrag.id !== event.pointerId) return;
      event.stopPropagation();
      const maxL = Math.max(8, boxDrag.stageRect.width - floatBox.offsetWidth - 8);
      const maxT = Math.max(8, boxDrag.stageRect.height - floatBox.offsetHeight - 8);
      const left = Math.max(8, Math.min(maxL, event.clientX - boxDrag.stageRect.left - boxDrag.offsetX));
      const top = Math.max(8, Math.min(maxT, event.clientY - boxDrag.stageRect.top - boxDrag.offsetY));
      floatBox.style.left = `${Math.round(left)}px`;
      floatBox.style.top = `${Math.round(top)}px`;
    });
    const endBoxDrag = event => {
      if (boxDrag && boxDrag.id === event.pointerId) boxDrag = null;
    };
    floatHead.addEventListener('pointerup', endBoxDrag);
    floatHead.addEventListener('lostpointercapture', endBoxDrag);
  }
  for (const id of ['bulk-map-owner','bulk-map-search']) {
    $(id.startsWith('#') ? id : `#${id}`).addEventListener(id === 'bulk-map-owner' ? 'change' : 'input', () => {
      invalidateBulkPreview();
      $('#bulk-map-count').textContent = 'กำลังโหลดหน่วยที่ตรงตัวกรองในภาพ…';
      bulkViewportKey = '';
      if (selected) drawMap(selected);
    });
  }
  $('#bulk-add-visible').onclick = () => addBulkUnits(findUnitsInBox(0, 0, $('#map-stage').clientWidth, $('#map-stage').clientHeight));
  $('#bulk-add-matching').onclick = async () => {
    if (!$('#bulk-map-owner').value && !$('#bulk-map-search').value.trim()) {
      $('#bulk-map-count').textContent = 'กรองเจ้าของทางหรือชื่อสายก่อนเพิ่มทุกช่วง'; return;
    }
    try {
      const province = selected?.unit?.province_code || $('#filter-province')?.value || '';
      const params = new URLSearchParams();
      if (province) params.set('province', province);
      const result = await api(`/api/units${params.size ? `?${params}` : ''}`);
      addBulkUnits((result.units || []).filter(matchesBulkFilter));
    } catch (error) { $('#bulk-map-count').textContent = error.message; }
  };
  $('#bulk-clear').onclick = () => { bulkSelected.clear(); invalidateBulkPreview(); renderBulkSelected(); if (selected) drawMap(selected); };
  const updateBulkWidthHints = () => {
    const f4Hint = $('#bulk-f4-score');
    const f5Hint = $('#bulk-f5-score');
    if (f4Hint) f4Hint.textContent = bulkF4ScoreText($('#bulk-f4')?.value);
    if (f5Hint) f5Hint.textContent = bulkF5ScoreText($('#bulk-f5')?.value);
  };
  for (let factor = 1; factor <= 7; factor += 1) {
    const el = $(`#bulk-f${factor}`);
    if (!el) continue;
    el.addEventListener(factor === 4 || factor === 5 ? 'input' : 'change', () => {
      invalidateBulkPreview();
      if (factor === 4 || factor === 5) updateBulkWidthHints();
    });
  }
  if ($('#bulk-reset-factors')) {
    $('#bulk-reset-factors').onclick = () => {
      for (let factor = 1; factor <= 7; factor += 1) {
        const el = $(`#bulk-f${factor}`);
        if (el) el.value = '';
      }
      updateBulkWidthHints();
      invalidateBulkPreview();
    };
  }
  if ($('#bulk-reviewer') && !$('#bulk-reviewer').value) {
    try { $('#bulk-reviewer').value = localStorage.getItem(REVIEWER_KEY) || ''; } catch {}
  }
  $('#bulk-preview').onclick = async () => {
    const payload = bulkFormPayload('preview');
    if (!payload.unitIds.length || !payload.changes.length) { $('#bulk-map-count').textContent = 'เลือกหน่วยและค่าปัจจัยก่อนตรวจรายการ'; return; }
    if (!payload.source || !payload.reviewer || !payload.reason) {
      $('#bulk-map-count').textContent = 'ระบุแหล่งหลักฐาน ชื่อผู้ตรวจ และเหตุผลก่อนตรวจรายการ'; return;
    }
    try {
      bulkPreview = await api('/api/bulk-factor-review', payload);
      const result = $('#bulk-preview-result');
      result.hidden = false;
      result.replaceChildren();
      const heading = document.createElement('p');
      heading.textContent = `จะกำหนด ${payload.changes.map(c => `ข้อ ${c.factor}: “${c.value}”`).join(' · ')} ให้ ${bulkPreview.count} หน่วย · ผลยืนยันเดิมที่ต่าง ${bulkPreview.conflictCount} รายการ`;
      result.append(heading);
      const table = document.createElement('table');
      table.className = 'bulk-preview-table';
      const thead = document.createElement('thead');
      thead.innerHTML = '<tr><th>หน่วย</th><th>ปัจจัย</th><th>ผลยืนยันเดิม</th><th>ข้อเสนอเดิม</th><th>หลังบันทึก</th></tr>';
      table.append(thead);
      const tbody = document.createElement('tbody');
      for (const row of bulkPreview.rows) {
        const tr = document.createElement('tr');
        if (row.conflict) tr.className = 'bulk-conflict';
        for (const value of [`${row.code || row.unitId} · ${row.name || ''}`, `ข้อ ${row.factor}`, row.current || 'ยังไม่ยืนยัน', row.proposal || '—', row.value]) {
          const td = document.createElement('td'); td.textContent = value; tr.append(td);
        }
        tbody.append(tr);
      }
      table.append(tbody); result.append(table);
      const overwrite = document.createElement('label');
      overwrite.className = 'inline-check';
      overwrite.innerHTML = '<input type="checkbox" id="bulk-overwrite"> อนุญาตให้แทนที่ผลยืนยันเดิมที่ต่างกัน';
      if (bulkPreview.conflictCount) result.append(overwrite);
      const saveRow = document.createElement('div');
      saveRow.className = 'bulk-save-row';
      const save = document.createElement('button');
      save.type = 'button';
      save.textContent = `ยืนยันบันทึก ${bulkPreview.count} หน่วย`;
      const saveMsg = document.createElement('span');
      saveMsg.className = 'bulk-save-msg';
      saveMsg.setAttribute('role', 'status');
      saveMsg.setAttribute('aria-live', 'polite');
      save.onclick = async () => {
        const commit = bulkFormPayload('commit');
        const missing = [];
        let firstMissingEl = null;
        if (!commit.source) { missing.push('แหล่งหลักฐาน'); firstMissingEl ||= $('#bulk-source'); }
        if (!commit.reviewer) { missing.push('ชื่อผู้ตรวจ'); firstMissingEl ||= $('#bulk-reviewer'); }
        if (!commit.reason) { missing.push('เหตุผลประกอบ'); firstMissingEl ||= $('#bulk-reason'); }
        if (missing.length) {
          const msg = `กรุณากรอกให้ครบก่อนบันทึก: ${missing.join(', ')}`;
          saveMsg.className = 'bulk-save-msg is-err';
          saveMsg.textContent = msg;
          $('#bulk-map-count').textContent = msg;
          firstMissingEl?.focus();
          return;
        }
        try { localStorage.setItem(REVIEWER_KEY, commit.reviewer); } catch {}
        commit.signature = bulkPreview.signature;
        commit.overwriteConfirmed = Boolean(result.querySelector('#bulk-overwrite')?.checked);
        save.disabled = true;
        save.textContent = 'กำลังบันทึก…';
        saveMsg.className = 'bulk-save-msg';
        saveMsg.textContent = '';
        try {
          const saved = await api('/api/bulk-factor-review', commit, 120000);
          const okText = `✓ บันทึกสำเร็จ ${saved.count} หน่วย (ชุด #${saved.batchIds.join(', #')}) · ${saved.changes.map(c => `ข้อ ${c.factor}: ${c.value}`).join(' · ')}`;
          $('#bulk-map-count').textContent = okText;
          const floatHint = $('#bulk-floating-hint');
          if (floatHint) floatHint.textContent = `✓ บันทึกแล้ว ${saved.count} หน่วย — เส้นบนแผนที่เปลี่ยนเป็นสีเขียว (ครบ 7/7) หรือสีฟ้า (บางข้อ) แล้ว`;
          bulkSelected.clear();
          renderBulkSelected();
          bulkPreview = null;
          result.hidden = false;
          result.replaceChildren();
          const okBanner = document.createElement('p');
          okBanner.className = 'bulk-save-ok-banner';
          okBanner.textContent = okText;
          result.append(okBanner);
          bulkViewportKey = '';
          if (selected) drawMap(selected);
          await loadUnits();
          if (selected) loadUnitFactorCompare(selected.unit.id, true);
        } catch (error) {
          saveMsg.className = 'bulk-save-msg is-err';
          saveMsg.textContent = error.message;
          $('#bulk-map-count').textContent = error.message;
          save.disabled = false;
          save.textContent = `ยืนยันบันทึก ${bulkPreview.count} หน่วย`;
        }
      };
      saveRow.append(save, saveMsg);
      result.append(saveRow);
    } catch (error) { $('#bulk-map-count').textContent = error.message; }
  };
  updateBulkWidthHints();
  renderBulkSelected();
}

function poiTypeLabel(place) {
  const label = poiCodeNames[place.poi_code] || place.osm_tag || 'สถานที่สำคัญ';
  if (place.poi_code === '9126') return `${label} · อาจเป็น 9140 (รอตรวจ)`;
  if (place.poi_code === '7340') return `${label} · อาจเป็น 7384 (รอตรวจ)`;
  return label;
}

function poiRawNameParts(place, isFactor2 = false) {
  const raw = String(place.name || '').trim();
  const tag = place.osm_tag ?? place.osmTag ?? '';
  const isRawTag = !raw || raw === tag || /^(amenity|shop|tourism|leisure|aeroway|landuse|building|office|man_made|place)=/.test(raw);
  const typeText = isFactor2 ? describeFactor2OsmTag(tag) : poiTypeLabel(place);
  return { raw, tag, isRawTag, typeText, fallbackLabel: isRawTag ? `${typeText} (ไม่ระบุชื่อ OSM)` : raw };
}

function truncateLabel(text, maxLen = 26) {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function poiCanvasLabel(place, isFactor2 = false) {
  const { raw, isRawTag, fallbackLabel } = poiRawNameParts(place, isFactor2);
  if (place.correction?.correctedName) {
    const prefix = place.correction.factor2Key === 'removed' ? '✕ ' : '✓ ';
    const orig = isRawTag ? 'ไม่ระบุ' : truncateLabel(raw, 14);
    return `${prefix}${truncateLabel(place.correction.correctedName, 20)} (เดิม: ${orig})`;
  }
  const ts = Date.parse(String(place.osm_updated_at ?? place.osmUpdatedAt ?? '').trim());
  const year = Number.isFinite(ts) ? new Date(ts).getUTCFullYear() : null;
  const stale = year && (new Date().getUTCFullYear() - year) >= 3 ? ` · เก่า ${year + 543}` : '';
  return `${truncateLabel(fallbackLabel, 24)}${stale}`;
}

function poiDisplayName(place) {
  if (place.correction?.correctedName) {
    return `${place.correction.correctedName} (ผู้ตรวจยืนยัน · OSM เดิม: ${String(place.name || '').trim() || 'ไม่ระบุ'})`;
  }
  const { isRawTag, typeText, raw } = poiRawNameParts(place, false);
  return isRawTag ? `${typeText} (ไม่ระบุชื่อใน OSM)` : raw;
}

function osmFreshnessNode(osmUpdatedAt) {
  const raw = String(osmUpdatedAt || '').trim();
  if (!raw) {
    const span = document.createElement('span');
    span.className = 'poi-fresh-note';
    span.textContent = 'ยังไม่มีปีแก้ไขของจุด OSM (กดค้นใหม่เพื่อดึงปีอัปเดต)';
    return span;
  }
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return null;
  const year = new Date(ts).getUTCFullYear();
  const beYear = year + 543;
  const ageYears = new Date().getUTCFullYear() - year;
  const span = document.createElement('span');
  if (ageYears >= 3) {
    span.className = 'poi-stale-badge';
    span.textContent = `OSM พ.ศ. ${beYear} (เก่า ${ageYears} ปี · ควรเทียบภาพจริง)`;
  } else {
    span.className = 'poi-fresh-note';
    span.textContent = `อัปเดต OSM พ.ศ. ${beYear}`;
  }
  return span;
}

function filteredPlaces() {
  if (!selected) return [];
  const ringFilter = Number($('#poi-ring-filter')?.value || 0);
  const boundaryOnly = Boolean($('#poi-boundary-only')?.checked);
  const query = ($('#poi-search')?.value || '').trim().toLowerCase();
  return selected.places.filter(p => {
    if (ringFilter && p.ring !== ringFilter) return false;
    if (boundaryOnly && !p.nearBoundary) return false;
    if (query) {
      const hay = `${poiDisplayName(p)} ${poiTypeLabel(p)} ${p.poi_code} ${p.osm_tag}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function coordActionCell(p) {
  const wrap = document.createElement('span');
  wrap.className = 'inline';
  wrap.style.flexWrap = 'wrap';
  wrap.style.gap = '6px';
  const focusBtn = document.createElement('button');
  focusBtn.type = 'button';
  focusBtn.className = 'secondary small';
  focusBtn.textContent = 'ดูบนแผนที่';
  focusBtn.onclick = () => {
    if (!Number.isFinite(Number(p.lng)) || !Number.isFinite(Number(p.lat))) return;
    pinnedMapPoi = null;
    hideMapTooltip();
    $('#map-pois').checked = true;
    $('#map-doh-segment').checked = false;
    highlightDohMapRecord();
    mapZoomOffset = 2;
    if (selected) {
      const stage = $('#map-stage');
      const base = computeMapView(selected, stage.clientWidth || 1000, stage.clientHeight || 440);
      mapPan = {
        x: mercatorX(Number(p.lng)) - mercatorX(base.centerLng),
        y: mercatorY(Number(p.lat)) - mercatorY(base.centerLat)
      };
      pinnedMapPoi = { kind: 'poi', place: p };
      drawMap(selected, true);
    }
    focusMapStage();
  };
  const link = document.createElement('a');
  link.href = `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = '[Google]';
  wrap.append(`${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`, focusBtn, link);
  return wrap;
}

function renderPlaces() {
  const list = filteredPlaces();
  fillRows('#places', list.slice(0, limit).map(p => {
    const nb = p.nearBoundary
      ? `ใกล้ขอบ ${p.nearBoundary.boundaryM.toLocaleString('th-TH')} ม. (${p.nearBoundary.deltaM > 0 ? '+' : ''}${p.nearBoundary.deltaM} ม.)`
      : 'ปกติ';
    const freshness = p.osm_updated_at ? osmFreshnessNode(p.osm_updated_at)?.textContent || '' : '';
    return [
      poiDisplayName(p),
      `${poiTypeLabel(p)} (${p.poi_code})${freshness ? ` · ${freshness}` : ''}`,
      `ช่วง ${p.ring} (${ranges[p.ring - 1]})`,
      `${Number(p.distance_m).toLocaleString('th-TH', { maximumFractionDigits: 1 })} ม.`,
      nb,
      coordActionCell(p)
    ];
  }), selected.lastRun ? 'ไม่พบจุดที่ตรงตามตัวกรอง' : 'ยังไม่ได้ค้นข้อมูล');
  $('#more').hidden = limit >= list.length;
}

function safeHttpUrl(url) {
  const raw = String(url || '').trim();
  return /^https?:\/\//i.test(raw) ? raw : '';
}

function sourceCell(row) {
  const label = [row.source, row.source_date, row.verify_status ? `[${row.verify_status}]` : ''].filter(Boolean).join(' · ');
  const href = safeHttpUrl(row.source_url);
  if (!href) return label;
  const link = document.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = label;
  return link;
}

function renderAlignmentSection(data) {
  const st = data.unit.alignment_status || 'pending';
  const badge = $('#unit-alignment-badge');
  badge.textContent = alignmentLabels[st] || st;
  badge.className = `badge ${st === 'verified' ? 'ok' : st === 'offset_found' ? 'warn' : ''}`;
  $('#unit-version').textContent = `เรขาคณิต v${data.unit.geometry_version || 1} (${data.unit.source})`;

  $('#align-status').value = st;
  $('#align-reviewer').value = data.unit.alignment_reviewer || '';
  $('#align-source').value = data.unit.alignment_source || data.unit.source || '';
  $('#align-date').value = data.unit.alignment_date || new Date().toISOString().slice(0, 10);
  $('#align-note').value = data.unit.alignment_note || '';

  const sumBox = $('#alignment-summary');
  const sum = data.alignmentSummary;
  if (!sum) {
    sumBox.className = 'notice';
    const searched = data.runs?.some(run => run.run_kind === 'osm_candidates' || run.run_kind === 'osm_roads_only');
    sumBox.textContent = searched
      ? 'ค้น OSM แล้ว แต่ไม่พบเส้นถนนที่ใช้สรุปแนวของหน่วยนี้'
      : 'ยังไม่ได้ค้นเส้นถนน OSM สำหรับหน่วยนี้ · กด "ค้นจาก OpenStreetMap (OSM)" เพื่อดึงข้อมูลมาตรวจเทียบแนวเขต';
  } else {
    sumBox.className = `notice ${sum.suspectedOffset ? 'warn' : ''}`;
    const matchInfo = sum.nameMatchedCount
      ? `พบเส้น OSM ชื่อตรงกับหน่วย ${sum.nameMatchedCount} เส้นย่อย (ตัด/อยู่ในพื้นที่หน่วย ${sum.intersectingCount} เส้น · ความยาวในรูปหน่วยรวม ${sum.totalInsideMeters} ม.)`
      : `ไม่พบเส้น OSM ที่ชื่อตรงโดยตรง จึงเทียบจากเส้นใกล้สุดในรัศมี 120 ม. (${sum.candidateCount} เส้น)`;
    const offsetInfo = `เส้นที่ใกล้สุด (${sum.closestRoadName}) ห่างขอบหน่วย ${sum.closestLineDistanceM} ม. (ระยะจุดยอดใกล้สุด ${sum.closestVertexDistanceM} ม.)`;
    const auditInfo = data.unit.alignment_reviewer
      ? ` · ผู้ตรวจล่าสุด: ${data.unit.alignment_reviewer} (${data.unit.alignment_date || '—'}) อ้างอิง: ${data.unit.alignment_source || '—'}`
      : '';
    sumBox.textContent = `${matchInfo} · ${offsetInfo}${auditInfo}`;
  }
  const coverageNote = data.osmRoadRun?.coverageNote || '';
  if (coverageNote) sumBox.textContent += ` · ${coverageNote}`;
  const roadCoverage = $('#osm-road-coverage');
  if (roadCoverage) roadCoverage.textContent = coverageNote || (data.osmRoadRun
    ? 'ค้นถนน OSM สำหรับหน่วยนี้แล้ว; ใช้เป็นหลักฐานประกอบการตรวจแนว ไม่ใช่ผลยืนยัน'
    : 'ยังไม่ได้ค้นถนน OSM สำหรับหน่วยนี้');

  fillRows('#geometry-versions', (data.geometryVersions || []).map(v => {
    const isCurrent = v.version === (data.unit.geometry_version || 1);
    let actionNode = 'ใช้อยู่ปัจจุบัน';
    if (!isCurrent) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary small';
      btn.textContent = `สลับใช้ v${v.version}`;
      btn.onclick = () => run(async () => {
        // Switching versions must not stamp the current form's status and reviewer onto
        // the version being restored; the server restores that version's own audit state.
        const res = await api('/api/alignment', {
          id: data.unit.id,
          restoreVersion: v.version
        });
        render(res);
        const state = alignmentLabels[res.unit.alignment_status] || res.unit.alignment_status;
        showStatus(`สลับกลับมาใช้แนวเขตเวอร์ชัน v${v.version} แล้ว · สถานะการตรวจของเวอร์ชันนั้น: ${state}`);
      });
      actionNode = btn;
    }
    return [
      `v${v.version}`,
      v.source,
      v.reviewer || '—',
      v.note || '—',
      v.created_at ? new Date(v.created_at).toLocaleString('th-TH') : '—',
      actionNode
    ];
  }), 'ไม่มีประวัติเวอร์ชัน');
}

function renderRunComparison(data) {
  const box = $('#run-comparison');
  const cmp = data.runComparison;
  if (!cmp) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.className = `notice ${(cmp.ringChangedCount || cmp.enteredCount || cmp.exitedCount) ? 'warn' : ''}`;
  box.textContent = `เทียบกับรอบค้นก่อนหน้า (#${cmp.comparedAgainstRunId} · แนวเขต v${cmp.comparedAgainstGeometryVersion}): ` +
    `เปลี่ยนช่วงระยะ ${cmp.ringChangedCount} จุด · เข้ามาในระยะ 2 กม. ใหม่ ${cmp.enteredCount} จุด · ออกนอกระยะ 2 กม. ${cmp.exitedCount} จุด`;
}

function updateFactor1Compare(assessment) {
  const prev = $('#f1-cmp-prev'), sugg = $('#f1-cmp-sugg'), reason = $('#f1-cmp-reason');
  const rev = $('#f1-cmp-rev'), revNote = $('#f1-cmp-rev-note'), revBox = $('#f1-cmp-rev-box');
  if (!prev || !sugg || !rev) return;
  if (!assessment) {
    prev.textContent = '—';
    sugg.textContent = 'รอตรวจ';
    reason.textContent = 'กด “รวบรวมหลักฐานถนน” เพื่อเทียบแนว ทล./ทช./OSM';
    rev.textContent = 'ยังไม่ยืนยัน';
    revNote.textContent = 'ยืนยันตามบทบาทการสัญจร ณ วันสำรวจ';
    revBox.className = 'compare-box pending';
    return;
  }
  const ev = assessment.evidence || {}, review = ev.review;
  const stTyp = ev.original?.fields?.STREET_TYP || ev.original?.fields?.STREET_DEP || '';
  prev.textContent = assessment.previous_type || (stTyp ? `ค่าดิบ: ${stTyp}` : 'ไม่มีค่าเดิมชัดเจน');
  sugg.textContent = assessment.suggested_type || 'รอผู้ตรวจจัดประเภท';
  reason.textContent = ev.suggestion?.reason || 'ยังไม่มีหลักฐานแนวทาง';
  const reviewed = assessment.status === 'reviewed' && assessment.selected_type;
  rev.textContent = assessment.selected_type || 'ยังไม่ยืนยัน';
  revNote.textContent = reviewed ? `ยืนยันโดย ${review?.reviewer || 'ผู้ตรวจ'}` : 'รอผู้ตรวจยืนยันสภาพจริง';
  revBox.className = `compare-box ${reviewed ? 'highlight' : 'pending'}`;
}

function updateFactor2Compare(assessment) {
  const prev = $('#f2-cmp-prev'), sugg = $('#f2-cmp-sugg'), reason = $('#f2-cmp-reason');
  const rev = $('#f2-cmp-rev'), revNote = $('#f2-cmp-rev-note'), revBox = $('#f2-cmp-rev-box');
  if (!prev || !sugg || !rev) return;
  if (!assessment) {
    prev.textContent = selected?.roadAttributes?.landUse || '—';
    sugg.textContent = 'รอวิเคราะห์';
    reason.textContent = 'กดค้นข้อมูล 200 ม. แล้วกดวิเคราะห์จากหลักฐาน';
    rev.textContent = 'รอยืนยัน';
    revNote.textContent = 'พิจารณาพื้นที่ส่วนใหญ่ของหน่วย ณ วันสำรวจ';
    revBox.className = 'compare-box pending';
    return;
  }
  const ev = assessment.evidence || {}, review = ev.review;
  prev.textContent = assessment.previous_use || (ev.previousUseMissing ? 'ไม่มีค่าเดิม' : 'ไม่ระบุ');
  sugg.textContent = assessment.suggested_use || 'ยังไม่เสนออัตโนมัติ';
  reason.textContent = ev.suggestion?.reason || 'รอหลักฐานเพิ่มเติม';
  reason.classList.toggle('f2-reason-highlight', !assessment.suggested_use && Boolean(ev.suggestion?.reason));
  const reviewed = assessment.status === 'reviewed' && assessment.selected_use;
  rev.textContent = assessment.selected_use || 'รอยืนยัน';
  revNote.textContent = reviewed ? `ยืนยันโดย ${review?.reviewer || 'ผู้ตรวจ'}` : 'รอผู้ตรวจยืนยัน ณ วันสำรวจ';
  revBox.className = `compare-box ${reviewed ? 'highlight' : 'pending'}`;
}

function buildCommitteeBriefData(data) {
  if (!data?.unit) return null;
  const u = data.unit;
  const f1 = data.accessAssessment;
  const f1Ev = f1?.evidence || {};
  const f2 = data.landUseAssessment;
  const f2Ev = f2?.evidence || {};
  const z = data.zoning;
  const zTop = z?.groups?.[0];
  const widths = data.roadAttributes || {};
  const specs = (data.officialRoadSpecs || []).slice(0, 3).map(m =>
    [m.owner, m.code, m.surface ? `ผิว ${m.surface}` : '', m.lanes ? `${m.lanes} ช่อง` : '',
      m.carriagewayM != null ? `ผิวจราจร ${m.carriagewayM} ม.`
        : m.laneWidth != null ? `lane_width ${m.laneWidth} ม. (ตรวจเทียบต่อช่อง/รวม)` : '',
      m.rightOfWayM != null ? `เขตทาง ${m.rightOfWayM} ม.`
        : m.rowNote ? 'เขตทาง: ไม่เปิดสาธารณะ (ดู DRR WEB ROW/ระวาง)' : ''
    ].filter(Boolean).join(' · ')
  );
  const f1EvidenceNotes = [
    ...(f1Ev.official || []).flatMap(d => (d.matches || []).slice(0, 2).map(m => `${m.owner} ${m.code || ''} ซ้อน ${m.insideM} ม.`)),
    ...(f1Ev.officialHierarchy || []).slice(0, 1).map(h => `ลำดับศักดิ์ ทล.: ${h.linkRole || '—'} (${h.hierarchyName || '—'})`),
    ...(f1Ev.localTransfer || []).slice(0, 1).map(t => `ถ่ายโอน: ${t.assignName || 'ทถ.'} (${t.bureau || 'อปท.'})`),
    ...(f1Ev.officialJunctions || []).slice(0, 2).map(j => `เชื่อมทางแยก: ${j.junctionName || j.featureType} (เขตทาง ${j.rowDoh || '—'})`),
    ...(f1Ev.officialRoadside || []).slice(0, 2).map(rs => `เขตทางริมถนน ทล. (${rs.direction || '—'}): ${rs.rowWidth ?? '—'} ม.`),
    ...(f1Ev.traffic?.rows || []).slice(0, 2).map(r => `AADT ${Number(r.aadt).toLocaleString('th-TH')} คัน/วัน (${r.provider} ปี ${r.dataYear})`)
  ];
  const f2LddTop = (f2Ev.ldd?.groups || []).slice(0, 2).map(g => `${g.code} ${g.name} (${g.percent.toFixed(1)}%)`).join(', ');
  const poi200mCount = (data.landUsePois || []).length;
  const counts = data.counts || [0, 0, 0, 0];
  const f7Source = data.lastRun
    ? `${data.lastRun.source}${data.lastRun.dataset_version ? ` รุ่น ${data.lastRun.dataset_version}` : ''}`
    : 'ยังไม่ได้ค้น';
  return {
    header: `${u.code || u.id} · ${u.name} (สำนักงาน ${u.branch_code || '—'} · จังหวัด ${u.province_code || '—'} · แนวเขต v${u.geometry_version || 1} [${alignmentLabels[u.alignment_status] || 'รอตรวจแนว'}])`,
    boxes: [
      {
        theme: 'theme-f1',
        title: 'ข้อ 1 · ประเภทหน่วยที่ดิน / ทางเข้าออก',
        main: f1?.selected_type ? `ยืนยัน: ${f1.selected_type}` : (f1?.suggested_type ? `ระบบเสนอ: ${f1.suggested_type} (รอยืนยัน)` : 'รอยืนยันผู้ตรวจ'),
        items: [
          `เหตุผล/ข้อเสนอ: ${f1?.evidence?.review?.reason || f1?.evidence?.suggestion?.reason || 'ยังไม่ได้วิเคราะห์ข้อ 1'}`,
          ...(f1EvidenceNotes.length ? f1EvidenceNotes : ['ยังไม่มีหลักฐานถนนทางการ/จราจรที่รวบรวม'])
        ]
      },
      {
        theme: 'theme-f2',
        title: 'ข้อ 2 · การใช้ประโยชน์ส่วนใหญ่',
        main: f2?.selected_use ? `ยืนยัน: ${f2.selected_use}` : (f2?.suggested_use ? `ระบบเสนอ: ${f2.suggested_use} (รอยืนยัน)` : 'รอยืนยันผู้ตรวจ'),
        items: [
          `ค่าเดิมไฟล์จังหวัด: ${f2?.previous_use || 'ไม่ระบุ'} · ข้อเสนอ: ${f2?.suggested_use || 'รอตรวจ'}`,
          f2LddTop ? `LDD ที่ซ้อน: ${f2LddTop}` : 'ยังไม่มีผลซ้อน LDD',
          `POI ข้อ 2 รัศมี 200 ม.: ${poi200mCount} จุด · ผังเมือง: ${zTop ? `${zTop.typeName || zTop.useCode} (${Number(zTop.percent).toFixed(1)}%)` : 'ยังไม่ได้ตรวจ'}`
        ]
      },
      {
        theme: 'theme-f35',
        title: 'ข้อ 3–5 · ผิวทาง ผิวจราจร เขตทาง',
        main: specs[0] || (widths.carriageway != null || widths.rightOfWay != null
          ? `ไฟล์จังหวัด: ผิวจราจร ${widths.carriageway ?? '—'} ม. · เขตทาง ${widths.rightOfWay ?? '—'} ม.`
          : 'รอหลักฐาน/ทะเบียนถนน'),
        items: [
          `ค่าเดิมไฟล์จังหวัด: ผิวจราจร(STREET_WID)=${widths.carriageway ?? '—'} ม. · เขตทาง(RoW)=${widths.rightOfWay ?? '—'} ม.`,
          ...(specs.length ? specs : ['ยังไม่มีสเปกจากชั้นถนนทางการที่ซ้อน (กดรวบรวมหลักฐานข้อ 1)']),
          ...(data.register?.length ? [`เอกสารที่บันทึกไว้ ${data.register.length} รายการ (ล่าสุด: ${data.register[0].surface || '—'} กว้าง ${data.register[0].carriageway_m ?? '—'} / เขตทาง ${data.register[0].right_of_way_m ?? '—'} ม.)`] : [])
        ]
      },
      {
        theme: 'theme-f6',
        title: 'ข้อ 6 · ผังเมืองกำหนดการใช้ประโยชน์ (DPT)',
        main: zTop ? `${zTop.typeName || zTop.useCode} (${Number(zTop.percent).toFixed(1)}%)` : 'ยังไม่ได้ตรวจผังเมือง',
        items: [
          zTop?.pdfGroup ? `กลุ่มคะแนน PDF ข้อ 6: ${zTop.pdfGroup.label}${zTop.pdfGroup.score != null ? ` (คะแนน ${zTop.pdfGroup.score})` : ''}` : 'รอโหลด/เทียบกลุ่มผังตาม PDF',
          z ? `ตรวจเมื่อ ${new Date(z.checkedAt).toLocaleDateString('th-TH')} · ต้องตรวจฉบับประกาศใช้บังคับที่ landuseplan.dpt.go.th` : 'กด "โหลดผังเมืองจากกรมโยธาฯ"'
        ]
      },
      {
        theme: 'theme-f7',
        title: 'ข้อ 7 · สิ่งอำนวยความสะดวก (POI 2 กม.)',
        main: data.lastRun ? `รวม ${data.places.length} จุด (500/1000/1500/2000 ม. = ${counts.join(' / ')})` : 'ยังไม่ได้ค้น POI 2 กม.',
        items: [
          `สถานะ: ${countsStatusLabels[data.countsStatus] || data.countsStatus} · แหล่ง: ${f7Source}`,
          `จุดใกล้เส้นแบ่งช่วงระยะ ±50 ม.: ${data.places.filter(p => p.nearBoundary).length} จุด`
        ],
        wide: true
      }
    ]
  };
}

function renderCommitteeBrief(data) {
  const body = $('#committee-brief-body');
  if (!body) return;
  const brief = buildCommitteeBriefData(data);
  if (!brief) { body.replaceChildren(); return; }
  const head = document.createElement('div');
  head.className = 'brief-box wide';
  head.innerHTML = '';
  const headTitle = head.appendChild(document.createElement('div'));
  headTitle.className = 'brief-title';
  headTitle.textContent = 'ข้อมูลหน่วยที่ดินที่นำเสนอ';
  const headMain = head.appendChild(document.createElement('div'));
  headMain.className = 'brief-main';
  headMain.textContent = brief.header;

  const nodes = [head, ...brief.boxes.map(box => {
    const el = document.createElement('div');
    el.className = `brief-box ${box.theme}${box.wide ? ' wide' : ''}`;
    const t = el.appendChild(document.createElement('div'));
    t.className = 'brief-title';
    t.textContent = box.title;
    const m = el.appendChild(document.createElement('div'));
    m.className = 'brief-main';
    m.textContent = box.main;
    const ul = el.appendChild(document.createElement('ul'));
    ul.className = 'brief-list';
    for (const item of box.items) {
      const li = ul.appendChild(document.createElement('li'));
      li.textContent = item;
    }
    return el;
  })];
  body.replaceChildren(...nodes);
}

function updateOverviewStrip(data) {
  if (!data) return;
  const ovAlign = $('#ov-align'), ovAlignSub = $('#ov-align-sub');
  const st = data.unit.alignment_status || 'pending';
  if (ovAlign) {
    ovAlign.textContent = alignmentLabels[st] || st;
    ovAlignSub.textContent = `เรขาคณิต v${data.unit.geometry_version || 1}${data.unit.alignment_reviewer ? ` · ${data.unit.alignment_reviewer}` : ''}`;
    ovAlign.closest('.overview-tile').className = `overview-tile theme-map ${st === 'verified' ? 'done' : st === 'offset_found' ? 'review' : ''}`;
  }
  const f1 = data.accessAssessment;
  const ovF1 = $('#ov-f1'), ovF1Sub = $('#ov-f1-sub');
  if (ovF1) {
    ovF1.textContent = f1?.selected_type || (f1?.suggested_type ? `เสนอ ${f1.suggested_type}` : 'รอตรวจ');
    ovF1Sub.textContent = f1?.status === 'reviewed' ? 'ยืนยันแล้ว' : f1 ? 'รอยืนยันผู้ตรวจ' : 'กดรวบรวมหลักฐาน';
    ovF1.closest('.overview-tile').className = `overview-tile theme-f1 ${f1?.status === 'reviewed' ? 'done' : f1 ? 'review' : ''}`;
  }
  const f2 = data.landUseAssessment;
  const ovF2 = $('#ov-f2'), ovF2Sub = $('#ov-f2-sub');
  if (ovF2) {
    ovF2.textContent = f2?.selected_use || (f2?.suggested_use ? `เสนอ ${f2.suggested_use}` : 'รอตรวจ');
    ovF2Sub.textContent = f2?.status === 'reviewed' ? 'ยืนยันแล้ว'
      : f2?.previous_use ? `เดิม: ${f2.previous_use}` : 'รอยืนยันผู้ตรวจ';
    ovF2.closest('.overview-tile').className = `overview-tile theme-f2 ${f2?.status === 'reviewed' ? 'done' : f2 ? 'review' : ''}`;
  }
  const z = data.zoning;
  const ovF6 = $('#ov-f6'), ovF6Sub = $('#ov-f6-sub');
  if (ovF6) {
    const topZ = z?.groups?.[0];
    ovF6.textContent = topZ ? `${topZ.typeName || topZ.useCode} (${Number(topZ.percent).toFixed(1)}%)` : 'ยังไม่ได้ตรวจ';
    ovF6Sub.textContent = z?.coverageExceeds100 ? 'พื้นที่ซ้อนเกิน 100% · รอตรวจ' : z ? (z.offlineFallback ? 'สำเนาออฟไลน์' : 'จากกรมโยธาฯ') : 'กดโหลดผังเมือง';
    ovF6.closest('.overview-tile').className = `overview-tile theme-f6 ${topZ ? (z.coverageExceeds100 ? 'review' : 'done') : ''}`;
  }
  const ovF7 = $('#ov-f7'), ovF7Sub = $('#ov-f7-sub');
  if (ovF7) {
    ovF7.textContent = data.lastRun ? `${data.places.length} จุด` : 'ยังไม่ได้ค้น';
    ovF7Sub.textContent = countsStatusLabels[data.countsStatus] || 'กดค้น OSM / นำเข้า';
    ovF7.closest('.overview-tile').className = `overview-tile theme-f7 ${data.countsStatus === 'official_verified' ? 'done' : data.lastRun ? 'review' : ''}`;
  }
  renderCommitteeBrief(data);
}

function renderZoning(result, needsRefresh = false) {
  if (selected) {
    selected.zoning = result;
    updateOverviewStrip(selected);
  }
  $('#zoning-results').hidden = !result?.groups.length;
  if (!result) {
    $('#zoning-status').textContent = 'ยังไม่ได้ตรวจผังเมืองของแนวเขตเวอร์ชันนี้';
    return;
  }
  const { groups } = result;
  const date = new Date(result.checkedAt).toLocaleString('th-TH');
  const plans = new Set(groups.map(item => item.planCode));
  const coverage = groups.reduce((total, item) => total + item.percent, 0);
  const percent = value => `${value.toLocaleString('th-TH', { maximumFractionDigits: 2 })}%`;
  let summary = 'ไม่พบประเภทจากชั้นผังเมืองที่ซ้อนกับหน่วย';
  if (plans.size > 1) summary = 'พบมากกว่าหนึ่งผัง ให้ตรวจฉบับที่ใช้บังคับก่อนเลือกประเภท';
  else if (result.coverageExceeds100 && result.coverageNote) summary = result.coverageNote;
  else if (groups.length && (coverage < 99.9 || coverage > 100.1)) summary = 'ข้อมูลครอบคลุมไม่ครบหรือมีพื้นที่ซ้ำ ให้ตรวจแนวเขตและฉบับที่ใช้บังคับ';
  else if (groups.length > 1 && groups[0].percent - groups[1].percent < 0.01) summary = 'พื้นที่ของสองประเภทใกล้เคียงกัน ให้ตรวจทานก่อนเลือกประเภท';
  else if (groups.length) summary = `พื้นที่มากที่สุด ${groups[0].typeName || `รหัส ${groups[0].useCode || 'ไม่ระบุ'}`} (${percent(groups[0].percent)}) · รอตรวจทาน`;
  const dataYears = [...new Set(groups.flatMap(item => item.dataYears || []))];
  const yearNote = dataYears.length ? `ปีในแอตทริบิวต์ชั้น GIS ${dataYears.join(', ')} (ไม่ใช่ปีประกาศใช้)`
    : 'ไม่พบปีในแอตทริบิวต์ชั้น GIS';
  const legalNote = 'ยังไม่ยืนยันปีประกาศ/ฉบับกฎหมายล่าสุดจากบริการ GIS';
  const refreshNote = needsRefresh ? 'มีชั้นผังเมืองที่ดาวน์โหลดใหม่กว่าผลนี้ กรุณากดโหลดผังเมืองเพื่อตรวจใหม่ · ' : '';
  $('#zoning-status').textContent = `${refreshNote}${summary} · ${yearNote} · ${legalNote} · จังหวัดรหัส ${result.provinceCode || '—'} · ดาวน์โหลด/ตรวจ GIS เมื่อ ${date}`;
  fillRows('#zoning-rows', groups.map(item => {
    const type = document.createElement('span');
    const icon = document.createElement('i');
    const color = item.symbol?.color;
    if (color?.length === 4 && color[3]) {
      icon.className = 'swatch';
      const fill = `rgba(${color.slice(0, 3).join(',')},${color[3] / 255})`;
      if (item.symbol.style === 'esriSFSSolid') icon.style.backgroundColor = fill;
      else {
        const angle = { esriSFSBackwardDiagonal: 135, esriSFSForwardDiagonal: 45,
          esriSFSHorizontal: 0, esriSFSVertical: 90 }[item.symbol.style];
        if (angle !== undefined) icon.style.backgroundImage = `repeating-linear-gradient(${angle}deg, ${fill} 0 1px, transparent 1px 4px)`;
      }
      type.append(icon);
    }
    type.append([item.typeName, item.useCode].filter(Boolean).join(' · ') || 'ไม่ระบุประเภท');
    const sourceHref = safeHttpUrl(item.source);
    const source = sourceHref ? document.createElement('a') : document.createElement('span');
    if (sourceHref) {
      source.href = sourceHref;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
    }
    source.textContent = 'ชั้น GIS กรมโยธาฯ';
    const pdfGroup = item.pdfGroup?.label
      ? `${item.pdfGroup.label}${item.pdfGroup.score != null ? ` (${item.pdfGroup.score} คะแนน)` : ''}`
      : 'รอตรวจเทียบกลุ่ม PDF';
    return [type, pdfGroup, [item.planName, item.planCode, item.dataYears?.length ? `GIS ปี ${item.dataYears.join(', ')}` : 'GIS ไม่ระบุปี'].filter(Boolean).join(' · '), item.blocks.join(', '), percent(item.percent), source];
  }), 'ไม่พบข้อมูล');
}

function renderSnapshots(snapshots = []) {
  fillRows('#snapshot-rows', snapshots.map(item => {
    const snapHref = safeHttpUrl(item.source_url);
    const source = snapHref ? document.createElement('a') : document.createElement('span');
    if (snapHref) {
      source.href = snapHref;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
    }
    source.textContent = item.source_title;
    const payload = item.payload || {};
    const detail = item.snapshot_kind === 'zoning'
      ? `${payload.groups?.length || 0} ประเภท · จังหวัดรหัส ${payload.provinceCode || '—'}`
      : item.snapshot_kind === 'provincial_original'
        ? `การใช้ที่ดินเดิม (LAND_USE): ${payload.fields?.LAND_USE || '—'} · ชนิดผิวทางเดิม (STREET_TYP): ${payload.fields?.STREET_TYP || '—'} · ช่อง STREET_WID: ${payload.fields?.STREET_WID || '—'} · ช่อง STREET_ARE: ${payload.fields?.STREET_ARE || '—'} (สองช่องหลังรอเจ้าของข้อมูลยืนยันนิยาม)`
        : 'เก็บสำเนาข้อมูลแล้ว';
    const type = item.snapshot_kind === 'zoning' ? 'ผังเมือง'
      : item.snapshot_kind === 'provincial_original' ? 'ข้อมูลเดิมจังหวัด' : item.snapshot_kind;
    return [type, new Date(item.captured_at).toLocaleString('th-TH'), source, detail];
  }), 'ยังไม่มีข้อมูลอ้างอิงที่บันทึกไว้');
}

$('#load-zoning').onclick = async event => {
  if (!selected) return;
  const request = selectionRequest;
  const unit = selected.unit;
  const button = event.currentTarget;
  button.disabled = true;
  $('#zoning-status').textContent = 'กำลังโหลดและซ้อนพื้นที่ผังเมือง…';
  try {
    const { result, geometryVersion } = await api('/api/zoning', { id: unit.id });
    if (request !== selectionRequest || selected?.unit.geometry_version !== geometryVersion) return;
    selected.zoning = result;
    selected.zoningNeedsRefresh = false;
    renderZoning(result, false);
    const [refreshed, zoningOverlay] = await Promise.all([
      api(unitUrl('unit', unit.id)),
      api(`/api/zoning-overlay?${new URLSearchParams({ id: unit.id })}`).catch(() => selected?.zoningOverlay)
    ]);
    if (request === selectionRequest && selected?.unit.id === unit.id) {
      selected.snapshots = refreshed.snapshots;
      if (zoningOverlay) selected.zoningOverlay = zoningOverlay;
      renderSnapshots(refreshed.snapshots);
      drawMap(selected);
    }
  } catch (error) {
    if (request !== selectionRequest) return;
    const previous = selected?.zoning ? ' · ตารางยังแสดงผลจากครั้งก่อน' : '';
    $('#zoning-status').textContent = `โหลดผังเมืองไม่สำเร็จ · ${error.message}${previous}`;
  } finally {
    button.disabled = false;
  }
};

function syncPageStateUrl(unitId, expand) {
  try {
    const url = new URL(window.location.href);
    if (unitId !== undefined) {
      if (unitId) url.searchParams.set('unit', String(unitId));
      else url.searchParams.delete('unit');
    }
    if (expand === true) url.searchParams.set('expand', '1');
    else if (expand === false) url.searchParams.delete('expand');
    window.history.replaceState(null, '', url);
  } catch { /* URL state is best-effort; do not break selection */ }
}

function switchToUnit(unitId, { scrollToMap = true } = {}) {
  syncPageStateUrl(unitId);
  run(async () => {
    const select = $('#units');
    if (![...select.options].some(opt => opt.value === unitId)) {
      $('#query').value = '';
      await loadUnits('');
    }
    pendingFocusMap = scrollToMap;
    select.value = unitId;
    select.dispatchEvent(new Event('change'));
  });
}

function adjacentUnitActionCell(adj, note) {
  const wrap = document.createElement('span');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'secondary small';
  btn.textContent = `สลับไปดู ${adj.code || adj.id}`;
  btn.onclick = () => switchToUnit(adj.id);
  wrap.append(btn, ` · ${note}`);
  return wrap;
}

function renderAdjacentUnitsBar(adjacentUnits = []) {
  const bar = $('#adjacent-units-bar');
  if (!bar) return;
  if (!adjacentUnits.length) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  const title = document.createElement('strong');
  title.textContent = `หน่วยต่อเนื่อง/ข้างเคียงที่พบ (${adjacentUnits.length} หน่วย · เส้นประสีฟ้าบนแผนที่): `;
  const list = document.createElement('div');
  list.className = 'adjacent-units-list';
  for (const adj of adjacentUnits) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary small';
    const f1 = adj.access?.selectedType || adj.access?.suggestedType || 'ข้อ 1: รอตรวจ';
    const f2 = adj.landUse?.selectedUse || adj.landUse?.suggestedUse || (adj.landUse?.previousUse ? `เดิม ${adj.landUse.previousUse}` : 'ข้อ 2: รอตรวจ');
    btn.textContent = `${adj.code || adj.id} · ข้อ 1: ${f1} · ข้อ 2: ${f2}`;
    btn.title = adj.name || '';
    btn.onclick = () => switchToUnit(adj.id);
    list.append(btn);
  }
  bar.replaceChildren(title, list);
}

const osmHighwayThai = {
  motorway: 'ทางพิเศษ/มอเตอร์เวย์',
  trunk: 'ทางหลวงแผ่นดินหลัก (trunk)',
  primary: 'ถนนหลักระดับจังหวัด/เมือง (primary)',
  secondary: 'ถนนรอง/เชื่อมย่าน (secondary)',
  tertiary: 'ถนนเชื่อมชุมชน/ซอยหลัก (tertiary)',
  unclassified: 'ถนนท้องถิ่น (unclassified)',
  residential: 'ถนนในย่านพักอาศัย (residential)',
  service: 'ทางบริการ/ซอยย่อย (service)',
  living_street: 'ซอยคนเดิน/ชุมชน (living_street)'
};

function osmRoadDetailSummary(road) {
  const roleLabel = osmHighwayThai[road.highway_tag] || road.highway_tag || 'ไม่ระบุประเภท';
  const specs = [
    road.lanes ? `${road.lanes} ช่องจราจร` : '',
    road.maxspeed ? `จำกัด ${road.maxspeed} กม./ชม.` : '',
    road.oneway === 'yes' ? 'เดินรถทางเดียว' : '',
    road.bus_routes ? `สายรถโดยสาร: ${road.bus_routes}` : ''
  ].filter(Boolean);
  return `${roleLabel}${specs.length ? ` · ${specs.join(' · ')}` : ''}`;
}

function renderAccess(assessment, needsRefresh = false) {
  updateFactor1Compare(assessment);
  if (selected && !suppressAutoUnitCompareRefresh) loadUnitFactorCompare(selected.unit.id);
  if (selected) {
    selected.accessAssessment = assessment;
    updateOverviewStrip(selected);
  }
  const panel = $('#access-results');
  if (!assessment) {
    panel.hidden = true;
    $('#access-status').textContent = 'ยังไม่ได้รวบรวมหลักฐานของหน่วยนี้';
    if ($('#access-selected-type')) $('#access-selected-type').value = '';
    if ($('#access-reason')) $('#access-reason').value = '';
    if ($('#access-clear-review')) $('#access-clear-review').hidden = true;
    return;
  }
  panel.hidden = false;
  if ($('#access-clear-review')) $('#access-clear-review').hidden = assessment.status !== 'reviewed';
  const evidence = assessment.evidence || {}, suggestion = evidence.suggestion || {}, review = evidence.review || null;
  if ($('#access-selected-type')) $('#access-selected-type').value = assessment.selected_type || assessment.suggested_type || '';
  if ($('#access-reviewer')) $('#access-reviewer').value = review?.reviewer || getSavedReviewer();
  if ($('#access-reason')) $('#access-reason').value = review?.reason || '';
  renderOfficialRoadSpecs(selected);
  $('#access-status').textContent = `ข้อมูลปี ${assessment.assessment_year} · ${suggestion.value ? `ระบบเสนอ ${suggestion.value}` : 'ยังเสนอประเภทไม่ได้'} · ${assessment.status === 'reviewed' ? 'ผู้ตรวจยืนยันแล้ว' : 'รอยืนยันสภาพจริง'}` + (needsRefresh ? ' · ชั้นถนนในเครื่องใหม่กว่าผลนี้ กรุณากดตรวจใหม่' : '');
  const reviewNote = assessment.status === 'reviewed'
    ? `ผู้ตรวจยืนยันแล้ว${review?.reviewer ? ` โดย ${review.reviewer}` : ''}${review?.reason ? ` · เหตุผล: ${review.reason}` : ''}`
    : 'รอตรวจภาคสนาม';
  const rows = [
    ['ค่าเดิมประเภทถนน', assessment.previous_type || 'ยังแปลค่าเดิมไม่ได้', evidence.original?.note || 'ไฟล์จังหวัด'],
    ['ค่าดิบไฟล์จังหวัด', `ช่อง STREET_NO=${evidence.original?.fields?.STREET_NO || '—'} · ช่อง STREET_DEP=${evidence.original?.fields?.STREET_DEP || '—'} · ยังรอนิยามจากเจ้าของข้อมูล`, evidence.original?.source || 'road.geojson'],
    ['ข้อเสนอระบบ', assessment.suggested_type || 'รอผู้ตรวจจัดประเภท', suggestion.reason || 'ยังไม่มีหลักฐาน'],
    ...(selected?.roadTopology ? [[
      'โครงข่ายการเชื่อมต่อ (แนวคิด Space Syntax)',
      (() => {
        const topo = selected.roadTopology;
        const wrap = document.createElement('div');
        wrap.className = 'topology-summary';
        const badge = document.createElement('span');
        badge.className = `topology-badge is-${topo.pattern}`;
        badge.textContent = topo.patternLabel;
        const stats = document.createElement('span');
        stats.className = 'topology-stats';
        stats.textContent = `ยาวประมาณ ${Number(topo.lengthM || 0).toLocaleString('th-TH')} ม. · เชื่อมปลาย A: ${topo.endACount} · ปลาย B: ${topo.endBCount} · ซอยแยกข้างทาง: ${topo.midBranchCount}`;
        wrap.append(badge, stats);
        return wrap;
      })(),
      `${selected.roadTopology.hint} (หลักฐานโครงสร้างประกอบการตัดสินใจ ไม่ใช่การยืนยันอัตโนมัติ)`
    ]] : []),
    ['ผลยืนยัน', assessment.selected_type || 'ยังไม่ยืนยัน', reviewNote],
    ...(selected?.adjacentUnits || []).slice(0, 6).map(adj => [
      `หน่วยต่อเนื่อง (${adj.sameCorridor ? 'สายทางเดียวกัน' : 'ข้างเคียง'}) · ${adj.code || adj.id}`,
      `${adj.name || '—'} · ห่างขอบ ${adj.distanceM} ม. · ประเภทข้อ 1: ${adj.access?.selectedType ? `${adj.access.selectedType} (ยืนยันแล้ว)` : adj.access?.suggestedType ? `เสนอ ${adj.access.suggestedType} (รอตรวจ)` : 'ยังไม่มีผลวิเคราะห์'}`,
      adjacentUnitActionCell(adj, 'บริบทความต่อเนื่องสายทางตามคู่มือข้อ 1')
    ]),
    ...(evidence.register || []).map(doc => [
      `ทะเบียนที่บันทึก · ${agencies[doc.provider] || doc.provider || 'เอกสาร'} ${doc.road_code || ''}`.trim(),
      `${doc.segment || 'ไม่ระบุช่วง'} · ผิว=${doc.surface || '—'} · ผิวจราจร=${doc.carriageway_m ?? '—'} ม. · เขตทาง=${doc.right_of_way_m ?? '—'} ม.`,
      sourceEvidence(doc.source || 'เอกสารเจ้าของทาง', doc.source_date || doc.verify_status, doc.source_url)
    ]),
    ...(evidence.official || []).flatMap(dataset => dataset.matches.map(road => [
      `${road.owner} · ${road.code || 'ไม่ระบุรหัส'} · รหัสระเบียน GID ${road.id}`,
      [
        road.name || road.segment || 'ไม่ระบุชื่อ',
        `ซ้อนแนว ${road.insideM} ม.`,
        road.codeMatch ? 'รหัสตรงชื่อหน่วย' : 'รหัสไม่ตรงชื่อหน่วย',
        road.roadType ? `ประเภทในทะเบียน ${road.roadType}` : '',
        road.surface ? `ผิวทาง: ${road.surface}${road.surfaceNote ? ` (${road.surfaceNote})` : ''}` : '',
        road.rowNote || ''
      ].filter(Boolean).join(' · '),
      sourceEvidence(dataset.title, road.sourceUpdatedAt || road.sourceSurveyDate || dataset.version || dataset.importedAt, dataset.sourceUrl)
    ])),
    ...(evidence.officialHierarchy || []).map(h => [
      `ลำดับศักดิ์สายทาง ทล. (HGDS) · ${h.roadCode || h.highwayCode || `GID ${h.id}`}`,
      `${h.roadName || h.highwayName || 'ไม่ระบุชื่อ'} · บทบาท ${h.linkRole || '—'} · ระดับ ${h.hierarchyName || h.hierarchyId || '—'} · ซ้อน ${h.insideM} ม. (กม. ${h.kmStart || '—'}–${h.kmEnd || '—'})`,
      sourceEvidence('กรมทางหลวง · HGDS โครงข่ายสายทาง', 'ปี 2568', 'https://onemap-layers.doh.go.th/geoserver/dohonemap/wfs')
    ]),
    ...(evidence.localTransfer || []).map(tr => [
      `ทางหลวงถ่ายโอน อปท. (ทถ. ในทะเบียน ทล.) · GID ${tr.id}`,
      `${tr.assignName || 'ไม่ระบุชื่อสาย'} · หน่วยงาน ${[tr.bureau, tr.subbureau].filter(Boolean).join(' / ') || '—'} · ผิว=${tr.surface || '—'}${tr.lanes ? ` · ${tr.lanes} ช่อง` : ''}${tr.shoulderWidth ? ` · ไหล่ทาง ${tr.shoulderWidth} ม.` : ''} · ซ้อน ${tr.insideM} ม.`,
      sourceEvidence('กรมทางหลวง / อปท. · สายทางถ่ายโอน', 'ปี 2568', 'https://onemap-layers.doh.go.th/geoserver/dohonemap/wfs')
    ]),
    ...(evidence.officialJunctions || []).map(j => [
      `ทางแยก/จุดตัด ทล. · ${j.junctionName || j.featureType || `GID ${j.id}`}`,
      `${j.featureType || 'ทางแยก'} (${j.intersectType || '—'}) · ทล.${j.highwayCode || '—'}${j.roadCode2 ? ` เชื่อมสาย ${j.roadCode2}` : ''} · ห่าง ${j.distanceM} ม.${j.km ? ` (กม. ${j.km})` : ''} · เขตทางแยก ทล.${j.rowDoh || '—'} / ทางเชื่อม ${j.rowOther || '—'}`,
      sourceEvidence('กรมทางหลวง · HGDS จุดทางแยก', 'ปี 2568', 'https://onemap-layers.doh.go.th/geoserver/dohonemap/wfs')
    ]),
    ...(evidence.officialMedians || []).map(m => [
      `เกาะกลางถนน ทล. · ทล.${m.code || '—'}`,
      `${m.medianType || 'เกาะกลาง'}${m.dividedName ? ` (${m.dividedName})` : ''}${m.width != null ? ` · กว้าง ${m.width} ม.` : ''} · ซ้อน ${m.insideM} ม.`,
      sourceEvidence('กรมทางหลวง · HGDS เกาะกลางถนน', 'ปี 2568', 'https://onemap-layers.doh.go.th/geoserver/dohonemap/wfs')
    ]),
    ...(evidence.officialSidewalks || []).map(sw => [
      `ทางเท้าริมทางหลวง ทล. · ทล.${sw.code || '—'}`,
      `${sw.direction || 'ริมทาง'} · วัสดุ ${sw.material || '—'}${sw.width != null ? ` · กว้าง ${sw.width} ม.` : ''} · ซ้อน ${sw.insideM} ม.`,
      sourceEvidence('กรมทางหลวง · HGDS ทางเท้า', 'ปี 2568', 'https://onemap-layers.doh.go.th/geoserver/dohonemap/wfs')
    ]),
    ...(evidence.osm?.roads || []).map(road => [
      `OpenStreetMap (OSM) · ${road.osm_id}`,
      `${road.name || road.road_ref || 'ไม่ระบุชื่อ'} · ${osmRoadDetailSummary(road)} · ซ้อน ${Number(road.inside_m || 0).toFixed(0)} ม.`,
      sourceEvidence('OSM · หลักฐานชุมชน ใช้ตรวจเทียบ', evidence.osm?.asOf || evidence.osm?.fetchedAt, evidence.osm?.sourceUrl)
    ]),
    ...(evidence.osm?.context && (evidence.osm.context.busRoutes?.length || evidence.osm.context.crossRoles?.length) ? [[
      'บริบทโครงข่ายและขนส่งมวลชน (OSM)',
      [
        evidence.osm.context.busRoutes?.length ? `มีเส้นทางรถโดยสารสาธารณะพาดผ่าน (${evidence.osm.context.busRoutes.join(', ')})` : '',
        evidence.osm.context.matchedRoles?.length ? `ระดับสายทางที่ตรงชื่อ: ${evidence.osm.context.matchedRoles.map(r => osmHighwayThai[r] || r).join(', ')}` : '',
        evidence.osm.context.crossRoles?.length ? `ถนนใกล้เคียง/ตัดผ่าน: ${evidence.osm.context.crossRoles.map(r => osmHighwayThai[r] || r).join(', ')}` : ''
      ].filter(Boolean).join(' · '),
      sourceEvidence('OSM · บริบทการสัญจร (ไม่ใช่คำตัดสิน)', evidence.osm?.asOf || evidence.osm?.fetchedAt, evidence.osm?.sourceUrl)
    ]] : []),
    ...(evidence.traffic?.rows || []).map(row => [
      `${row.provider.includes('GPS') ? 'จุดนับรถ GPS ทล.' : row.provider === 'กรมทางหลวง' ? 'จุดนับรถ ทล.' : 'จราจรรายสาย ทช.'} ${row.roadCode} (AADT; ไม่ใช่ค่าตลอดทุกท่อน)`,
      `${Number(row.aadt).toLocaleString('th-TH')} คัน/วัน · ${row.roadName || 'ไม่ระบุชื่อสาย'} · ${row.matchLevel}`,
      trafficSourceCell(row)
    ])
  ];
  fillRows('#access-rows', rows, 'ไม่พบแนวถนนซ้อนในชุดข้อมูลที่เก็บไว้');
}

function trafficSourceCell(row) {
  const span = sourceEvidence(`${row.provider} · ข้อมูลจราจร`, `ปีข้อมูล ${row.dataYear} · ดาวน์โหลด ${row.downloadedAt}`, row.sourceUrl);
  if (!row.surveyPoint) {
    span.append(' · ยังไม่มีพิกัดจุดนับที่ตรวจสอบได้');
    return span;
  }
  span.append(' · ', row.surveyPoint.note, ' · ');
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'secondary small';
  button.textContent = row.surveyPoint.method === 'official_gps' ? 'ดูจุดนับ GPS ทางการบนแผนที่' : 'ดูจุดนับโดยประมาณบนแผนที่';
  button.onclick = () => {
    trafficMapPoint = { ...row.surveyPoint, km: row.surveyPoint.km || row.raw?.['จุดสำรวจ'] || '' };
    mapPan = { x: 0, y: 0 }; mapZoomOffset = 0;
    $('#map-doh-segment').checked = false;
    if (selected) drawMap(selected, true);
    focusMapStage();
  };
  span.append(button);
  return span;
}

function sourceEvidence(title, date, url) {
  const span = document.createElement('span');
  span.append(document.createTextNode(`${title || 'แหล่งข้อมูล'} · ${date || 'ไม่ระบุวันที่'} · `));
  if (/^https:\/\//i.test(url || '')) {
    const link = document.createElement('a');
    link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'เปิดแหล่งข้อมูล ↗';
    span.append(link);
  } else span.append(document.createTextNode(url || 'ไม่ระบุ URL'));
  return span;
}

function factor2DisplayName(place) {
  const raw = String(place.name || '').trim();
  const tag = place.osm_tag ?? place.osmTag ?? '';
  const isRawTag = !raw || raw === tag || /^(amenity|shop|tourism|leisure|aeroway|landuse|building|office|man_made|place)=/.test(raw);
  return isRawTag ? `${describeFactor2OsmTag(tag)} (ไม่ระบุชื่อใน OSM)` : raw;
}

function focusLandUsePoiOnMap(place) {
  const lng = Number(place.lng);
  const lat = Number(place.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
  pinnedMapPoi = null;
  hideMapTooltip();
  focusedLandUsePoi = { ...place, lng, lat };
  $('#map-land-use-pois').checked = true;
  $('#map-doh-segment').checked = false;
  highlightDohMapRecord();
  mapPan = { x: 0, y: 0 };
  mapZoomOffset = 2;
  if (selected) {
    const stage = $('#map-stage');
    const base = computeMapView(selected, stage.clientWidth || 1000, stage.clientHeight || 440);
    mapPan = {
      x: mercatorX(lng) - mercatorX(base.centerLng),
      y: mercatorY(lat) - mercatorY(base.centerLat)
    };
    drawMap(selected, true);
  }
  focusMapStage();
}

function buildLandUsePoiBrowser(places = [], runMeta = null) {
  const wrap = document.createElement('div');
  if (!places.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'ไม่พบจุด POI ในระยะ 200 ม. จาก OSM (ควรตรวจสภาพจริงภาคสนาม)';
    wrap.append(empty);
    return wrap;
  }
  const items = places.map(place => ({
    place,
    role: classifyFactor2Poi(place),
    dist: Number(place.distance_m ?? place.distanceM ?? 0)
  }));
  const counts = {
    all: items.length,
    gov: items.filter(x => x.role.key === 'gov').length,
    com: items.filter(x => x.role.key === 'com').length,
    ind: items.filter(x => x.role.key === 'ind').length,
    res: items.filter(x => x.role.key === 'res').length,
    agri: items.filter(x => x.role.key === 'agri').length,
    pub: items.filter(x => x.role.key === 'pub').length,
    other: items.filter(x => x.role.key === 'other').length,
    removed: items.filter(x => x.role.key === 'removed').length
  };
  let activeFilter = 'all';

  const chips = document.createElement('div');
  chips.className = 'poi-filter-chips';
  const tableWrap = document.createElement('div');
  tableWrap.className = 'table-wrap scroll-table';
  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th>ชื่อสถานที่ / พื้นที่ (OSM 200 ม.)</th><th>หมวดการใช้ประโยชน์ (ข้อ 2)</th><th>ลักษณะการใช้ / ปีข้อมูล OSM</th><th>ระยะ</th><th>พิกัด / ตรวจสอบ</th></tr></thead>';
  const tbody = table.createTBody();
  tableWrap.append(table);

  const openCorrectionForm = (tr, place, role) => {
    const next = tr.nextElementSibling;
    if (next?.classList.contains('poi-edit-drawer')) {
      next.remove();
      return;
    }
    const drawer = document.createElement('tr');
    drawer.className = 'poi-edit-drawer';
    const td = drawer.appendChild(document.createElement('td'));
    td.colSpan = 5;
    const form = document.createElement('form');
    form.className = 'register';
    form.innerHTML = `
      <label>ชื่อสถานที่จริงที่ตรวจพบ *
        <input name="correctedName" required placeholder="เช่น สำนักงานที่ดินจังหวัดอุบลราชธานี / ศาลปกครอง">
      </label>
      <label>หมวดการใช้ประโยชน์ข้อ 2 *
        <select name="factor2Key" required>
          <option value="gov">ส่วนราชการ</option>
          <option value="com">พาณิชยกรรม</option>
          <option value="ind">อุตสาหกรรม</option>
          <option value="res">ที่อยู่อาศัย</option>
          <option value="agri">เกษตรกรรม</option>
          <option value="pub">ศึกษา/สาธารณสุข (ตรวจ: รัฐ=ส่วนราชการ / เอกชน=พาณิชยกรรม)</option>
          <option value="other">บริบทอื่น</option>
          <option value="removed">ไม่พบแล้ว / ย้ายออก</option>
        </select>
      </label>
      <label>แหล่งยืนยัน *
        <input name="source" required placeholder="เช่น สำรวจภาคสนาม / ภาพถ่ายและป้ายบน Google">
      </label>
      <label>ชื่อผู้ตรวจ *
        <input name="reviewer" required placeholder="ชื่อเจ้าหน้าที่ / ผู้ตรวจ">
      </label>
      <label class="wide">หมายเหตุเพิ่มเติม
        <input name="note" placeholder="เช่น อาคารสร้างใหม่แทนโรงเรียนเดิม">
      </label>
    `;
    const corr = place.correction;
    form.elements.correctedName.value = corr?.correctedName || place.name || '';
    form.elements.factor2Key.value = corr?.factor2Key || role.key || 'gov';
    form.elements.source.value = corr?.source || 'สำรวจภาคสนาม / ตรวจเทียบภาพจริง';
    form.elements.reviewer.value = corr?.reviewer || $('#land-use-reviewer')?.value || $('#align-reviewer')?.value || '';
    form.elements.note.value = corr?.note || '';

    const actions = document.createElement('div');
    actions.className = 'wide poi-edit-actions';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'small';
    saveBtn.textContent = 'บันทึกผลตรวจจุดนี้ (ไม่ทับ OSM ดิบ)';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'secondary small';
    cancelBtn.textContent = 'ยกเลิก';
    cancelBtn.onclick = () => drawer.remove();
    actions.append(saveBtn, cancelBtn);
    if (corr) {
      const revertBtn = document.createElement('button');
      revertBtn.type = 'button';
      revertBtn.className = 'secondary small';
      revertBtn.textContent = 'กลับไปใช้ค่า OSM เดิม';
      revertBtn.onclick = () => run(async () => {
        revertBtn.disabled = true;
        try {
          const updated = await api('/api/poi-correction', { osmId: place.osm_id, unitId: selected?.unit.id, remove: true });
          if (selected && updated?.unit) render(updated);
          showStatus('ลบการแก้ไขของผู้ตรวจแล้ว กลับไปใช้ข้อมูล OSM เดิม');
        } finally { revertBtn.disabled = false; }
      });
      actions.append(revertBtn);
    }
    form.append(actions);
    form.onsubmit = event => {
      event.preventDefault();
      run(async () => {
        saveBtn.disabled = true;
        try {
          const updated = await api('/api/poi-correction', {
            osmId: place.osm_id,
            unitId: selected?.unit.id,
            correctedName: form.elements.correctedName.value,
            factor2Key: form.elements.factor2Key.value,
            source: form.elements.source.value,
            reviewer: form.elements.reviewer.value,
            note: form.elements.note.value,
            lng: place.lng,
            lat: place.lat
          });
          if (selected && updated?.unit) render(updated);
          showStatus('บันทึกผลยืนยัน/แก้ไขจุดภาคสนามแล้ว (เก็บแยกจาก OSM ดิบ)');
        } finally { saveBtn.disabled = false; }
      });
    };
    td.append(form);
    tr.after(drawer);
  };

  const renderBody = () => {
    const visible = activeFilter === 'all' ? items : items.filter(x => x.role.key === activeFilter);
    const fragment = document.createDocumentFragment();
    if (!visible.length) {
      const tr = fragment.appendChild(document.createElement('tr'));
      const td = tr.appendChild(document.createElement('td'));
      td.colSpan = 5;
      td.textContent = 'ไม่มีรายการในกลุ่มที่เลือก';
    } else {
      for (const { place, role, dist } of visible) {
        const tr = fragment.appendChild(document.createElement('tr'));
        if (place.osm_id) tr.dataset.osmId = place.osm_id;
        const nameCell = tr.appendChild(document.createElement('td'));
        if (place.correction) {
          const strong = document.createElement('strong');
          strong.textContent = place.correction.correctedName;
          const vBadge = document.createElement('span');
          vBadge.className = 'poi-role-badge verified-local';
          vBadge.textContent = 'ผู้ตรวจยืนยัน/แก้แล้ว';
          const orig = document.createElement('span');
          orig.className = 'poi-role-sub';
          orig.textContent = `OSM เดิม: ${factor2DisplayName(place)} · โดย ${place.correction.reviewer} (${place.correction.source})`;
          nameCell.append(strong, vBadge, orig);
        } else {
          nameCell.textContent = factor2DisplayName(place);
        }

        const roleCell = tr.appendChild(document.createElement('td'));
        const badge = document.createElement('span');
        badge.className = `poi-role-badge ${role.key}`;
        badge.textContent = role.label;
        roleCell.append(badge);
        if (!place.correction && (role.note || (role.key === 'gov' && role.unnamed))) {
          const sub = document.createElement('span');
          sub.className = 'poi-role-sub';
          sub.textContent = role.note || 'ไม่ระบุชื่อใน OSM (ยังไม่นับเข้าเกณฑ์เสนออัตโนมัติ)';
          roleCell.append(sub);
        }

        const typeCell = tr.appendChild(document.createElement('td'));
        const tag = place.osm_tag ?? place.osmTag ?? '';
        typeCell.append(tag ? `${describeFactor2OsmTag(tag)} (${tag})` : poiTypeLabel(place));
        const freshNode = osmFreshnessNode(place.osm_updated_at ?? place.osmUpdatedAt);
        if (freshNode) typeCell.append(freshNode);

        const distCell = tr.appendChild(document.createElement('td'));
        distCell.textContent = `${dist.toLocaleString('th-TH', { maximumFractionDigits: 1 })} ม.`;

        const locCell = tr.appendChild(document.createElement('td'));
        const lat = Number(place.lat), lng = Number(place.lng);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          locCell.append(coordActionCell({ lat, lng }), ' ');
          const mapBtn = document.createElement('button');
          mapBtn.type = 'button';
          mapBtn.className = 'secondary small';
          mapBtn.textContent = 'ชี้บนแผนที่';
          mapBtn.onclick = event => {
            event.stopPropagation();
            focusLandUsePoiOnMap({ ...place, lat, lng });
          };
          locCell.append(mapBtn, ' ');
        }
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'secondary small';
        editBtn.textContent = place.correction ? 'แก้บันทึก' : 'แก้ไข/ยืนยันจุดนี้';
        editBtn.onclick = event => {
          event.stopPropagation();
          openCorrectionForm(tr, place, role);
        };
        locCell.append(editBtn);
      }
    }
    tbody.replaceChildren(fragment);
  };

  const chipDefs = [
    ['all', `ทั้งหมด (${counts.all})`],
    ['gov', `ส่วนราชการ (${counts.gov})`],
    ['com', `พาณิชยกรรม (${counts.com})`],
    ['ind', `อุตสาหกรรม (${counts.ind})`],
    ['res', `ที่อยู่อาศัย (${counts.res})`],
    ['agri', `เกษตรกรรม (${counts.agri})`],
    ['pub', `ศึกษา/สาธารณสุข (${counts.pub})`],
    ['other', `บริบทอื่น (${counts.other})`],
    ...(counts.removed ? [['removed', `ไม่พบแล้ว (${counts.removed})`]] : [])
  ];
  for (const [key, label] of chipDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'secondary small';
    btn.textContent = label;
    btn.setAttribute('aria-pressed', String(activeFilter === key));
    btn.onclick = event => {
      event.stopPropagation();
      activeFilter = key;
      for (const child of chips.children) child.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-pressed', 'true');
      renderBody();
    };
    chips.append(btn);
  }

  wrap.append(chips, tableWrap);
  if (runMeta?.fetchedAt || runMeta?.fetched_at) {
    const meta = document.createElement('p');
    meta.className = 'muted';
    const dt = new Date(runMeta.fetchedAt || runMeta.fetched_at).toLocaleString('th-TH');
    meta.append(`ค้นเมื่อ ${dt} · `, sourceEvidence('OSM · ชุดข้อ 2 ระยะ 200 ม.', runMeta.asOf || runMeta.osm_as_of || dt, runMeta.sourceUrl || runMeta.source_url));
    wrap.append(meta);
  }
  renderBody();
  return wrap;
}

function renderLandUsePoiDetails(places = [], runMeta = null) {
  const details = $('#land-use-poi-details');
  const summary = $('#land-use-poi-summary');
  const browser = $('#land-use-poi-browser');
  if (!details || !browser) return;
  if (!runMeta && !places.length) {
    details.hidden = true;
    details.open = false;
    browser.replaceChildren();
    return;
  }
  details.hidden = false;
  summary.textContent = `ดูรายชื่อ POI ข้อ 2 ระยะ 200 ม. (${places.length.toLocaleString('th-TH')} จุด)`;
  browser.replaceChildren(buildLandUsePoiBrowser(places, runMeta));
}

function renderLandUse(assessment, needsRefresh = false) {
  updateFactor2Compare(assessment);
  if (selected && !suppressAutoUnitCompareRefresh) loadUnitFactorCompare(selected.unit.id);
  if (selected) {
    selected.landUseAssessment = assessment;
    updateOverviewStrip(selected);
  }
  const panel = $('#land-use-results');
  if (!assessment) {
    panel.hidden = true;
    $('#land-use-status').textContent = 'ยังไม่ได้วิเคราะห์; LDD ที่มีในเครื่องใช้เป็นข้อมูลฐานสำหรับเทียบ';
    if ($('#land-use-selected-use')) $('#land-use-selected-use').value = '';
    if ($('#land-use-reason')) $('#land-use-reason').value = '';
    if ($('#land-use-clear-review')) $('#land-use-clear-review').hidden = true;
    return;
  }
  if ($('#land-use-clear-review')) $('#land-use-clear-review').hidden = assessment.status !== 'reviewed';
  const evidence = assessment.evidence || {}, ldd = evidence.ldd || {}, suggestion = evidence.suggestion || {}, review = evidence.review || null;
  const rawSelectedUse = assessment.selected_use || assessment.suggested_use || '';
  if ($('#land-use-selected-use')) {
    $('#land-use-selected-use').value = rawSelectedUse === 'ป่าสงวน' ? 'พื้นที่ป่าสงวนหรือพื้นที่อุทยาน' : rawSelectedUse;
  }
  if ($('#land-use-reviewer')) $('#land-use-reviewer').value = review?.reviewer || getSavedReviewer();
  if ($('#land-use-reason')) $('#land-use-reason').value = review?.reason || '';
  const lddYear = String(ldd.version || '').match(/25\d{2}/)?.[0] || 'ไม่ระบุปี';
  $('#land-use-status').textContent = `LDD ปี ${lddYear} เป็นข้อมูลฐานสำหรับเทียบ · ` + (assessment.status === 'reviewed'
    ? 'ผู้ตรวจยืนยันผลแล้ว' : 'ผลนี้เป็นข้อเสนอจากข้อมูลฐาน ยังต้องตรวจยืนยันภาคสนาม')
    // Say it plainly instead of letting old evidence look current: the LDD copy in the
    // database was replaced after this result was computed.
    + (needsRefresh ? ' · หลักฐาน LDD หรือ OSM ในเครื่องใหม่กว่าผลนี้ กรุณากดวิเคราะห์ใหม่ก่อนใช้ผล' : '');
  panel.hidden = false;
  const zoningRows = (evidence.zoning || []).slice(0, 4).map(item => [
    'ผังเมืองที่ซ้อนแนวเขต (ข้อกำหนด)',
    `${item.typeName || item.useCode || 'ไม่ระบุ'} · ${Number(item.percent || 0).toFixed(1)}%`
      + (item.dataYears?.length ? ` · ปีในชั้น GIS ${item.dataYears.join(', ')}` : ''),
    [item.planName, item.planCode].filter(Boolean).join(' · ') || 'กรมโยธาธิการและผังเมือง'
  ]);
  // Carry the overlap warning into the factor-2 table too: the same zoning evidence is shown
  // here, and a total above 100% must not look like a clean single-category answer.
  if (evidence.zoningCoverage?.coverageExceeds100 && evidence.zoningCoverage.coverageNote) {
    zoningRows.unshift(['พื้นที่ผังเมืองรวม (ข้อสังเกต)', evidence.zoningCoverage.coverageNote, 'ระบบตรวจพื้นที่ซ้อน']);
  }
  const reviewDetail = assessment.status === 'reviewed'
    ? `ยืนยันแล้ว${review?.reviewer ? ` โดย ${review.reviewer}` : ''}${review?.reason ? ` · เหตุผล: ${review.reason}` : ''}`
    : 'ยังไม่ยืนยัน (รอยืนยันภาคสนาม/ผู้ตรวจ)';
  const all200mPois = selected?.landUsePois?.length
    ? selected.landUsePois
    : (evidence.nearbyOsm?.places || []);
  const supportSummaryNode = evidence.poiSupport ? (() => {
    const box = document.createElement('div');
    box.className = 'poi-support-cell';
    const unnamedGov = evidence.poiSupport.unnamedGovernmentOfficeCount || 0;
    const resCount = evidence.poiSupport.residentialPoiCount || 0;
    const agriCount = evidence.poiSupport.agriculturalPoiCount || 0;
    const pubCount = evidence.poiSupport.publicServicePoiCount || 0;
    const summaryText = document.createElement('span');
    summaryText.textContent = `ส่วนราชการ มีชื่อ ${evidence.poiSupport.governmentOfficeCount}${unnamedGov ? ` (+${unnamedGov} ไม่ระบุชื่อใน OSM)` : ''} · พาณิชยกรรม ${evidence.poiSupport.commercialPoiCount} · อุตสาหกรรม ${evidence.poiSupport.industrialPoiCount}${resCount ? ` · ที่อยู่อาศัย ${resCount}` : ''}${agriCount ? ` · เกษตรกรรม ${agriCount}` : ''}${pubCount ? ` · ศึกษา/สาธารณสุข ${pubCount}` : ''} รายการ ภายใน ${evidence.poiSupport.radiusM} ม. (รวม ${all200mPois.length} รายการ)`;
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'secondary small';
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.textContent = all200mPois.length
      ? `ดูรายชื่อ POI 200 ม. (${all200mPois.length} จุด) ▾`
      : 'ไม่พบ POI 200 ม. ▾';
    box.append(summaryText, toggleBtn);
    return { box, toggleBtn };
  })() : null;
  const reasonBox = document.createElement('div');
  const isManualReview = !assessment.suggested_use;
  reasonBox.className = `f2-reason-callout${isManualReview ? '' : ' is-ok'}`;
  const reasonTitle = document.createElement('span');
  reasonTitle.className = 'f2-reason-callout-title';
  reasonTitle.textContent = isManualReview
    ? '⚠ เหตุผลที่ยังไม่เสนออัตโนมัติ (กรุณาตรวจสภาพจริงก่อนยืนยัน):'
    : '✓ เหตุผลประกอบข้อเสนอจากข้อมูลฐาน:';
  reasonBox.append(reasonTitle);
  const reasonParts = String(suggestion.reason || 'รอหลักฐาน').split(/\s*;\s*/).filter(Boolean);
  if (reasonParts.length > 1) {
    const ul = document.createElement('ul');
    for (const part of reasonParts) {
      const li = document.createElement('li');
      li.textContent = part;
      ul.append(li);
    }
    reasonBox.append(ul);
  } else {
    const p = document.createElement('div');
    p.textContent = reasonParts[0] || 'รอหลักฐาน';
    reasonBox.append(p);
  }
  const rows = [
    ['ค่าเดิมจากไฟล์จังหวัด', assessment.previous_use || (evidence.previousUseMissing ? 'ไม่มีค่าเดิม (ไม่พบหน่วยในไฟล์จังหวัด)' : 'ไม่ระบุ'),
      evidence.previousUseNote || 'road.geojson · เก็บเป็นค่าตั้งต้นเพื่อเทียบเท่านั้น'],
    [`ข้อเสนอสำหรับงานปี ${assessment.assessment_year} จากข้อมูลฐาน`, assessment.suggested_use || 'ยังไม่เสนออัตโนมัติ', reasonBox],
    ...(evidence.poiSupport ? [[
      'POI ช่วยตรวจข้อเสนอข้อ 2',
      supportSummaryNode.box,
      evidence.poiSupport.note
    ]] : []),
    ['ผลยืนยันผู้ตรวจ', assessment.selected_use || 'รอยืนยันจากผู้ตรวจ', reviewDetail],
    ...(() => {
      const ps = evidence.poiSupport;
      const extra = selected?.extraFactor2Evidence || {};
      const out = [];
      if (ps) {
        const comm = Number(ps.commercialPoiCount || 0);
        const gov = Number(ps.governmentOfficeCount || 0) + Number(ps.publicServicePoiCount || 0) + (extra.schools?.length || 0);
        const ind = Number(ps.industrialPoiCount || 0) + (extra.factories?.length || 0);
        const res = Number(ps.residentialPoiCount || 0);
        const agri = Number(ps.agriculturalPoiCount || 0);
        const tot = comm + gov + ind + res + agri;
        if (tot > 0) {
          const pct = n => Math.round((n * 100) / tot);
          const card = document.createElement('div');
          card.className = 'u101-bars';
          const items = [
            ['🏪 พาณิชยกรรม/ร้านค้า', comm, '#d97706'],
            ['🏛️ ส่วนราชการ/ศึกษา/รพ.', gov, '#2563eb'],
            ['🏭 อุตสาหกรรม/โรงงาน', ind, '#7c3aed'],
            ['🏠 ที่อยู่อาศัย/ชุมชน', res, '#059669'],
            ['🌾 เกษตรกรรม', agri, '#65a30d']
          ].filter(([, count]) => count > 0);
          for (const [label, count, color] of items) {
            const p = pct(count);
            const rowEl = document.createElement('div');
            rowEl.className = 'u101-bar-row';
            rowEl.innerHTML = `<span class="u101-bar-lbl">${escHtml(label)}</span><span class="u101-bar-track"><span class="u101-bar-fill" style="width:${Math.max(4, p)}%;background:${color}"></span></span><span class="u101-bar-val">${count} จุด (${p}%)</span>`;
            card.append(rowEl);
          }
          const guide = comm >= gov && comm >= ind && pct(comm) >= 55
            ? 'สัดส่วนจุดพาณิชยกรรมเด่นชัด (>55% ของจุดกิจกรรม · ไม่ใช่สัดส่วนพื้นที่ดิน) · แนะนำเปิด Street View ตรวจว่าร้านค้าต่อเนื่องตลอดแนว (พาณิชยกรรม 7) หรือสลับบ้านพัก (พาณิชยกรรมและที่อยู่อาศัย 5)'
            : gov > comm && pct(gov) >= 50
              ? 'สัดส่วนหน่วยงานรัฐ/สถานศึกษา/รพ. เด่นชัด (นับจากจุดกิจกรรม ไม่ใช่สัดส่วนพื้นที่ดิน) · ตรวจขอบเขตอาคารจริงว่าส่วนใหญ่เป็น ส่วนราชการ (2) หรือไม่'
              : ind > 0 && pct(ind) >= 40
                ? 'พบกลุ่มโรงงาน/คลังสินค้าเด่นชัด (นับจากจุดกิจกรรม ไม่ใช่สัดส่วนพื้นที่ดิน) · ตรวจสภาพจริงว่าเข้าเกณฑ์ อุตสาหกรรม (6) หรือไม่'
                : 'สัดส่วนจุดกิจกรรมคละกัน (นับจากจุดกิจกรรม ไม่ใช่สัดส่วนพื้นที่ดิน) · ใช้ Street View และภาพดาวเทียมดูการใช้ประโยชน์พื้นที่ส่วนใหญ่ประกอบการตัดสินใจ';
          out.push(['สัดส่วนจุดกิจกรรม 200 ม. (ช่วยแยก U101)', card, guide]);
        }
      }
      if (extra.protectedForests?.length) {
        out.push([
          '🌲 แนวเขตป่าสงวน / อุทยานฯ (ชั้นอ้างอิงรัฐ)',
          extra.protectedForests.map(f => f.name).join(', '),
          `ซ้อนทับแนวเขตชั้นอ้างอิง (${extra.protectedForests[0].provider}) · ตรวจสอบสิทธิ์ที่ดินและหมวด พื้นที่ป่าสงวนหรือพื้นที่อุทยาน (0 คะแนน)`
        ]);
      }
      if (extra.factories?.length) {
        out.push([
          `🏭 ทะเบียนโรงงาน DIW ภายใน 200 ม. (${extra.factories.length} แห่ง)`,
          extra.factories.slice(0, 5).map(f => `${f.name} (${f.distanceM} ม.)`).join(' · '),
          'หลักฐานทะเบียนโรงงานอุตสาหกรรมประกอบการพิจารณาหมวด อุตสาหกรรม (6 คะแนน)'
        ]);
      }
      if (extra.schools?.length) {
        out.push([
          `🏫 โรงเรียน / สถานศึกษา สพฐ. ภายใน 200 ม. (${extra.schools.length} แห่ง)`,
          extra.schools.slice(0, 5).map(s => `${s.name} (${s.distanceM} ม.)`).join(' · '),
          'หลักฐานพิกัดสถานศึกษาประกอบการพิจารณาหมวด ส่วนราชการ (2 คะแนน) และข้อ 7'
        ]);
      }
      return out;
    })(),
    ...(selected?.adjacentUnits || []).slice(0, 6).map(adj => [
      `บริบทหน่วยต่อเนื่อง (${adj.sameCorridor ? 'สายทางเดียวกัน' : 'ข้างเคียง'}) · ${adj.code || adj.id}`,
      `${adj.name || '—'} · ห่างขอบ ${adj.distanceM} ม. · ค่าเดิม: ${adj.landUse?.previousUse || '—'} · ข้อเสนอข้อ 2: ${adj.landUse?.suggestedUse || '—'}${adj.landUse?.selectedUse ? ` · ยืนยัน: ${adj.landUse.selectedUse}` : ''}`,
      adjacentUnitActionCell(adj, 'บริบทดูรอยต่อย่าน (ไม่ใช้คำนวณแทนพื้นที่หน่วยนี้)')
    ]),
    ['วิธีดูพื้นที่ติดขอบ', `พบ LDD ${ldd.adjacent?.matchedSamples || 0}/${ldd.adjacent?.totalSamples || 0} จุดตัวอย่าง`, ldd.adjacent?.method || 'ยังไม่มีผล'],
    ...zoningRows,
    ...(ldd.groups || []).slice(0, 8).map(item => ['LDD ที่ซ้อนแนวเขต', `${item.code || '—'} · ${item.name || 'ไม่ระบุ'} · ${item.percent.toFixed(1)}%`, sourceEvidence(ldd.title || 'กรมพัฒนาที่ดิน', ldd.version || ldd.importedAt, ldd.sourceUrl)]),
    ...(ldd.adjacent?.groups || []).slice(0, 8).map(item => ['LDD ติดขอบสองข้าง', `${item.code || '—'} · ${item.name || 'ไม่ระบุ'} · ${item.samples} จุด (${item.percent.toFixed(1)}% ของจุดที่พบ)`, sourceEvidence(ldd.title || 'กรมพัฒนาที่ดิน', ldd.version || ldd.importedAt, ldd.sourceUrl)]),
    ...(evidence.nearbyOsm?.places || []).map(item => {
      const role = classifyFactor2Poi(item);
      return [
        `OSM ใกล้ขอบหน่วย ${Number(item.distance_m || 0).toFixed(0)} ม. · ${role.label}`,
        `${factor2DisplayName(item)} · ${describeFactor2OsmTag(item.osm_tag || '')}`
          + (Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng))
            ? ` · พิกัด ${Number(item.lat).toFixed(6)}, ${Number(item.lng).toFixed(6)}` : ''),
        sourceEvidence('OSM · บริบทข้อ 2 ไม่ใช่สัดส่วนพื้นที่', evidence.nearbyOsm.asOf || evidence.nearbyOsm.fetchedAt, evidence.nearbyOsm.sourceUrl)
      ];
    })
  ];
  fillRows('#land-use-rows', rows, 'ไม่พบชั้น LDD ซ้อนกับแนวเขต');
  if (supportSummaryNode) {
    const tbody = $('#land-use-rows');
    const supportRow = tbody.rows[2];
    if (supportRow) {
      supportRow.classList.add('poi-support-row');
      const drawerRow = document.createElement('tr');
      drawerRow.className = 'poi-inline-drawer';
      drawerRow.hidden = true;
      const drawerCell = drawerRow.appendChild(document.createElement('td'));
      drawerCell.colSpan = 3;
      let built = false;
      const toggleDrawer = () => {
        const nextOpen = drawerRow.hidden;
        if (nextOpen && !built) {
          drawerCell.replaceChildren(buildLandUsePoiBrowser(all200mPois, selected?.landUsePoiRun || evidence.nearbyOsm));
          built = true;
        }
        drawerRow.hidden = !nextOpen;
        supportSummaryNode.toggleBtn.setAttribute('aria-expanded', String(nextOpen));
        supportSummaryNode.toggleBtn.textContent = all200mPois.length
          ? `${nextOpen ? 'ซ่อน' : 'ดู'}รายชื่อ POI 200 ม. (${all200mPois.length} จุด) ${nextOpen ? '▴' : '▾'}`
          : `${nextOpen ? 'ซ่อน' : 'ดู'}ผล POI 200 ม. ${nextOpen ? '▴' : '▾'}`;
      };
      supportSummaryNode.toggleBtn.onclick = event => {
        event.stopPropagation();
        toggleDrawer();
      };
      supportRow.onclick = event => {
        if (event.target.closest('a, button')) return;
        toggleDrawer();
      };
      supportRow.after(drawerRow);
    }
  }
}

function renderOfficialRoadSpecs(data) {
  renderDrrSupport(data);
  const box = $('#official-road-specs');
  if (!box) return;
  const fromEvidence = (data?.accessAssessment?.evidence?.official || [])
    .flatMap(d => d.matches || [])
    .filter(m => m.codeMatch || m.insideM >= 15);
  const specs = (data?.officialRoadSpecs?.length ? data.officialRoadSpecs : fromEvidence)
    .filter(m => m.surface || m.carriagewayM != null || m.rightOfWayM != null || m.lanes != null || m.laneWidth != null || m.rowNote);
  if (!specs.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  const lines = specs.slice(0, 4).map(m => {
    const parts = [
      `${m.owner || 'หน่วยงานทาง'} ${m.code || ''}`.trim(),
      m.segment ? `ตอน/ช่วง ${m.segment}` : '',
      m.surface ? `ผิวทาง: ${m.surface}${m.surfaceNote ? ` (${m.surfaceNote})` : ''}` : '',
      m.lanes ? `${m.lanes} ช่อง` : '',
      m.carriagewayM != null ? `ผิวจราจร: ${m.carriagewayM} ม.`
        : m.laneWidth != null ? `ความกว้างตามฟิลด์ lane_width: ${m.laneWidth} ม. (ตรวจเทียบต่อช่องหรือรวม)` : '',
      m.rightOfWayM != null ? `เขตทาง: ${m.rightOfWayM} ม. (ซ้าย ${m.rowLeft} / ขวา ${m.rowRight})`
        : m.rowNote ? `เขตทาง: ${m.rowNote}` : ''
    ].filter(Boolean);
    return parts.join(' · ');
  });
  box.textContent = `ค่าจากชั้นข้อมูลทางการในเครื่องที่ซ้อนกับหน่วยนี้ (ใช้ตรวจเทียบข้อ 3–5): ${lines.join(' | ')}`;
}

function renderDrrSupport(data) {
  const box = $('#drr-support-evidence');
  if (!box) return;
  box.replaceChildren();
  const rows = data?.drrSupportEvidence || [];
  const datasets = data?.drrSupportDatasets || [];
  box.hidden = !rows.length && !datasets.length;
  if (box.hidden) return;
  const heading = document.createElement('h3');
  heading.textContent = 'หลักฐานเพิ่มเติมจาก GIS ทช. (ข้อ 1 และข้อ 3–5)';
  const intro = document.createElement('p');
  intro.textContent = 'จับคู่ด้วยแนวซ้อนหน่วยและตรวจรหัสสายทาง แสดงแยกตามช่วง ไม่เฉลี่ยแทนถนนทั้งหน่วย';
  box.append(heading, intro);
  const coverage = document.createElement('p');
  coverage.className = 'muted';
  coverage.textContent = datasets.map(s => `${s.title}: เก็บ ${s.featureCount} ระเบียนในกรอบพื้นที่จังหวัด · โหลด ${s.downloadedAt}`).join(' | ');
  box.append(coverage);
  if (!rows.length) {
    const empty = document.createElement('p'); empty.className = 'notice';
    empty.textContent = 'ยังไม่พบระเบียนที่แนวซ้อนหน่วยและมีรหัสหรือรายละเอียดใช้ประกอบได้ ระเบียนเส้นเชื่อมที่เว้นข้อมูลและความกว้างเป็นศูนย์ยังเก็บในฐาน แต่ไม่ใช้ยืนยันค่าปัจจัย';
    box.append(empty);
  }
  for (const row of rows) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `${row.title} · ${row.code || 'ไม่ระบุรหัส'} · ${row.codeMatch ? 'รหัสตรงและแนวซ้อน' : 'แนวซ้อน แต่ยังจับรหัสไม่ได้/อาจเป็นทางตัด'} · ซ้อน ${row.insideM} ม.`;
    const p = row.raw || {};
    const bridge = row.category === 'road_drr_bridges';
    const fields = bridge ? [
      ['ชื่อสะพาน', 'NameT'], ['ความกว้างสะพานตามฟิลด์ต้นทาง', 'Width'], ['ชนิดพื้นผิวสะพาน', 'Major_Surface_type'],
      ['กม.เริ่มต้น (ค่าดิบ)', 'KMBegin'], ['กม.สิ้นสุด (ค่าดิบ)', 'KMEnd'], ['วันแก้ไขต้นทาง (ค่าดิบ)', 'ModifiedDate']
    ] : [
      ['ตอนควบคุม', 'control'], ['กม.เริ่มต้น (ค่าดิบ)', 'km_start'], ['กม.สิ้นสุด (ค่าดิบ)', 'km_end'],
      ['ชนิดผิวทางตามรหัสต้นทาง', 'surface_na'], ['จำนวนช่องจราจร', 'lane_count'],
      ['ความกว้างผิวทางตามฟิลด์ต้นทาง (รอยืนยันต่อช่อง/รวม)', 'pave_width'], ['ความกว้างไหล่ทางตามฟิลด์ต้นทาง', 'shoulder_w'],
      ['ฟิลด์เขตทางเดิม (รอยืนยันนิยาม)', 'row_width'], ['ฟิลด์เขตทางเพิ่มเติม 1 (รอยืนยันนิยาม)', 'row_width_'],
      ['ฟิลด์เขตทางเพิ่มเติม 2 (รอยืนยันนิยาม)', 'row_widt_1'], ['ชั้นโครงข่ายต้นทาง', 'grade_name']
    ];
    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    for (const [label, key] of fields) {
      const tr = document.createElement('tr');
      const th = document.createElement('th'); th.textContent = `${label} (${key})`;
      const td = document.createElement('td');
      const rawValue = p[key] == null ? '' : String(p[key]).trim();
      const widthField = /^(Width|lane_count|pave_width|shoulder_w|row_width|row_width_|row_widt_1)$/.test(key);
      td.textContent = !rawValue ? 'ไม่ระบุ' : widthField && Number(rawValue) === 0
        ? '0 (ค่าดิบต้นทาง; ยังไม่ยืนยันว่าเป็นศูนย์จริงหรือไม่ได้ระบุ)' : rawValue;
      tr.append(th, td); tbody.append(tr);
    }
    table.append(tbody);
    const note = document.createElement('p'); note.className = 'notice warn'; note.textContent = row.note;
    const provenance = document.createElement('p'); provenance.className = 'muted';
    provenance.textContent = `ระเบียน ${row.id} · ${row.version} · ดาวน์โหลด ${row.downloadedAt} · ชุดข้อมูลในเครื่อง #${row.datasetId}`;
    const drrHref = safeHttpUrl(row.sourceUrl);
    const link = drrHref ? document.createElement('a') : document.createElement('span');
    if (drrHref) { link.href = drrHref; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
    link.textContent = 'เปิดชั้นข้อมูลต้นทาง ทช.';
    details.append(summary, table, note, provenance, link); box.append(details);
  }
}

let unitCompareRequest = 0;
let suppressAutoUnitCompareRefresh = false;
const ucReviewDrafts = new Map();
const ucReviewDraftKey = id => `road_uc_review_draft_v1_${id}`;
window.addEventListener('beforeunload', event => {
  if (!ucReviewDrafts.size) return;
  event.preventDefault();
  event.returnValue = '';
});

function readUcReviewDraft(row) {
  const id = String(row.unit_id);
  let draft = ucReviewDrafts.get(id);
  if (!draft) {
    try { draft = JSON.parse(sessionStorage.getItem(ucReviewDraftKey(id)) || 'null'); } catch { draft = null; }
  }
  if (!draft || draft.signature !== row.review_signature || Number(draft.geometryVersion) !== Number(row.geometry_version)) return null;
  ucReviewDrafts.set(id, draft);
  return draft;
}

function saveUcReviewDraft(row, reviewRow, bar) {
  const fields = {};
  for (const control of [...reviewRow.querySelectorAll('[name]'), ...bar.querySelectorAll('[name]')]) fields[control.name] = control.value;
  const draft = { signature: row.review_signature, geometryVersion: row.geometry_version, fields };
  const id = String(row.unit_id);
  ucReviewDrafts.set(id, draft);
  try { sessionStorage.setItem(ucReviewDraftKey(id), JSON.stringify(draft)); return true; }
  catch { return false; }
}

function clearUcReviewDraft(id) {
  ucReviewDrafts.delete(String(id));
  try { sessionStorage.removeItem(ucReviewDraftKey(String(id))); } catch {}
}

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function posNumOrNull(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function lddVersionLabel(version) {
  const m = String(version || '').match(/25\d{2}/);
  return m ? `LDD ${m[0]}` : 'LDD';
}

function renderUnitFactorCompareRow(r) {
  const box = $('#unit-factor-compare');
  const meta = $('#unit-factor-compare-meta');
  const diffsEl = $('#unit-factor-compare-diffs');
  const tbody = $('#unit-factor-compare-body');
  const fullLink = $('#unit-factor-compare-full');
  if (!box || !tbody) return;
  if (!r) {
    box.hidden = true;
    tbody.replaceChildren();
    if (diffsEl) diffsEl.replaceChildren();
    renderUnitCompareReviewBar(null);
    if (selected?.isOverviewOnly) renderUnitFieldPhotos([]);
    return;
  }
  const cmp = r._cmp || {};
  const streetValNum = r.street_value != null && r.street_value !== '' && Number.isFinite(Number(r.street_value))
    ? Number(r.street_value) : null;
  if (meta) {
    const parts = [
      `${r.code || r.unit_id} · ${r.name || ''}`,
      r.street_rn ? `STREET_RN: ${r.street_rn}` : '',
      streetValNum != null ? `STREET_VALUE: ${streetValNum.toLocaleString('th-TH')} บาท/ตร.ว.` : '',
      `ยืนยันแล้ว ${Number(r.confirmed_count) || 0}/7 ปัจจัย`
    ].filter(Boolean);
    meta.textContent = parts.join(' · ');
  }
  if (fullLink) {
    fullLink.href = `/api/export-summary?${new URLSearchParams({ id: r.unit_id, format: 'html' })}`;
  }
  if (diffsEl) {
    const diffs = cmp.diffs || [];
    diffsEl.innerHTML = diffs.length
      ? diffs.map(d => `<span class="uc-badge ${d.level === 'high' ? 'b-danger' : d.level === 'medium' ? 'b-warn' : 'b-info'}">${escHtml(d.text)}</span>`).join('')
      : '<span class="uc-badge b-muted">ยังไม่พบความต่างที่ยืนยัน (ตรวจรายละเอียดรายข้อด้านล่าง)</span>';
  }

  const newF1 = r.f1_selected || r.f1_suggested || '';
  const f1Status = r.f1_selected ? 'ยืนยันแล้ว' : r.f1_suggested ? 'ระบบเสนอ' : '';
  const c1 = newF1
    ? `<div class="uc-new"><span class="uc-badge b-info">${escHtml(newF1)}</span></div><div class="uc-sub">${escHtml(r.f1_official_label || f1Status)}</div>`
    : r.f1_official_label
      ? `<div class="uc-new"><span class="uc-badge b-warn">${escHtml(r.f1_official_label)}</span></div><div class="uc-sub">รอตรวจบทบาทจริง</div>`
      : r.f1_osm_highway
        ? `<div class="uc-sub">OSM: ${escHtml(r.f1_osm_highway)}</div>`
        : `<div class="uc-empty">${r.f1_checked ? 'ไม่ซ้อน ทล./ทช.' : 'รอตรวจ'}</div>`;

  const oldF2 = r.f2_previous_use || '';
  const newF2 = r.f2_selected_use || r.f2_suggested_use || '';
  const lddTag = lddVersionLabel(r.f2_ldd_version);
  const isRawLddTransport = /^(ถนน|ทางรถไฟ|สนามบิน)/u.test(String(r.f2_ldd_top || '').trim());
  const c2 = `<div class="uc-old">เดิม: ${escHtml(oldF2 || '—')}</div>`
    + (newF2
      ? `<div class="uc-new"><span class="uc-badge ${cmp.f2Changed ? 'b-danger' : 'b-ok'}">${escHtml(newF2)}</span></div>${r.f2_ldd_top ? `<div class="uc-sub">${escHtml(lddTag)}: ${escHtml(r.f2_ldd_top)}</div>` : ''}`
      : r.f2_ldd_top
        ? `<div class="uc-new"><span class="uc-badge b-warn">รอผู้ตรวจยืนยัน</span></div><div class="uc-sub">ชั้น ${escHtml(lddTag)} พบ “${escHtml(r.f2_ldd_top)}”${isRawLddTransport ? ' (ไม่ใช่หมวดข้อ 2 ในคู่มือ)' : ' (ต้องแยกประเภทจากสภาพจริง)'}</div>`
        : '<div class="uc-empty">รอวิเคราะห์</div>')
    + (r.f2_selected_use ? '<div class="uc-confirmed">✓ ผู้ตรวจยืนยันแล้ว</div>' : '');

  const oldF3 = r.gis_surface || '';
  const newF3 = r.doc_surface || r.official_surface || '';
  const c3 = `<div class="uc-old">เดิม: ${escHtml(oldF3 || '—')}</div>`
    + (newF3
      ? `<div class="uc-new"><span class="uc-badge ${cmp.f3Changed ? 'b-danger' : 'b-ok'}">${escHtml(newF3)}</span></div>${r.f3_source_label ? `<div class="uc-sub">ที่มา: ${escHtml(r.f3_source_label)}</div>` : ''}`
      : r.osm_surface
        ? `<div class="uc-sub">OSM: ${escHtml(r.osm_surface)}</div>`
        : '')
    + (r.f3_confirmed ? `<div class="uc-confirmed">✓ ยืนยัน: ${escHtml(r.f3_confirmed)}${r.f3_confirmed_source ? ` · ${escHtml(r.f3_confirmed_source)}` : ''}</div>` : '');

  const oldF4 = posNumOrNull(r.gis_width_m);
  const newF4 = posNumOrNull(r.doc_carriageway_m) ?? posNumOrNull(r.official_carriageway_m);
  const confirmedF4 = r.f4_confirmed_m !== '' && r.f4_confirmed_m != null && Number.isFinite(Number(r.f4_confirmed_m))
    ? Number(r.f4_confirmed_m) : null;
  const osmW = posNumOrNull(r.osm_width_m);
  const osmL = posNumOrNull(r.osm_lanes);
  const c4 = `<div class="uc-old">เดิม: ${oldF4 != null ? `${oldF4} ม.` : '—'}</div>`
    + (newF4 != null
      ? `<div class="uc-new"><span class="uc-badge ${cmp.f4Changed ? 'b-danger' : 'b-ok'}">${newF4} ม.${cmp.f4Diff != null && cmp.f4Changed ? ` (${cmp.f4Diff > 0 ? '+' : ''}${cmp.f4Diff})` : ''}</span></div>${r.f4_source_label ? `<div class="uc-sub">ที่มา: ${escHtml(r.f4_source_label)}</div>` : ''}`
      : (osmW != null || osmL != null)
        ? `<div class="uc-sub">OSM: ${[osmW != null ? `${osmW} ม.` : '', osmL != null ? `${osmL} ช่อง` : ''].filter(Boolean).join(' · ')}</div>`
        : '')
    + (confirmedF4 != null ? `<div class="uc-confirmed">✓ ยืนยัน: ${confirmedF4} ม. (${bulkF4ScoreText(confirmedF4)})${r.f4_confirmed_source ? ` · ${escHtml(r.f4_confirmed_source)}` : ''}</div>` : '');

  const f5Doc = posNumOrNull(r.doc_row_m) ?? posNumOrNull(r.official_row_m);
  const dptPlanRow = posNumOrNull(r.dpt_plan_row_m);
  const f5Median = posNumOrNull(r.f5_measured_median_m);
  const f5Whole = posNumOrNull(r.f5_proposed_whole_m);
  const f5Cand = posNumOrNull(r.f5_candidate_m);
  let c5 = cmp.oldRowNum != null
    ? `<div class="uc-old">เดิม: ${cmp.oldRowNum} ม. (${cmp.oldBracket?.score ?? '—'} คะแนน)</div>`
    : '<div class="uc-old">เดิม: —</div>';
  if (f5Doc != null) {
    c5 += `<div class="uc-new">${escHtml(r.f5_doc_source_label || 'หน่วยงานเจ้าของทาง')}: <span class="uc-badge b-ok">${f5Doc} ม.</span></div>`;
  }
  if (dptPlanRow != null) {
    c5 += `<div class="uc-sub">ผังถนน DPT: ${dptPlanRow} ม.</div>`;
  }
  if (r.f5_status === 'estimate_review' && f5Median != null) {
    const covPct = r.f5_coverage != null ? `${Math.round(r.f5_coverage * 100)}%` : '';
    const diffBadge = cmp.f5BracketChanged
      ? '<span class="uc-badge b-danger">คนละช่วงคะแนน</span>'
      : (cmp.f5Diff != null && cmp.f5Diff !== 0 ? '<span class="uc-badge b-ok">ช่วงเดียวกัน</span>' : '');
    const boundBadge = cmp.f5NearBoundary ? '<span class="uc-badge b-warn">ใกล้เกณฑ์คะแนนข้อ 5</span>' : '';
    const wholePart = f5Whole != null ? ` · ข้อเสนอตัดเศษ ${f5Whole} ม.` : '';
    c5 += `<div class="uc-new">โฉนด (ค่ากลาง): ${f5Median} ม. (${cmp.newBracket?.score ?? '—'} คะแนน)</div>`
      + (wholePart ? `<div class="uc-sub">${escHtml(wholePart.replace(/^ · /, ''))}</div>` : '')
      + (diffBadge || boundBadge ? `<div>${diffBadge}${boundBadge}</div>` : '')
      + (r.f5_p25_m !== '' && r.f5_p25_m != null ? `<div class="uc-sub">p25–p75: ${escHtml(r.f5_p25_m)}–${escHtml(r.f5_p75_m)} ม.${covPct ? ` · ${covPct}` : ''}</div>` : '');
  } else if (r.f5_status === 'insufficient_evidence') {
    c5 += `<div class="uc-new"><span class="uc-badge b-warn">หลักฐานโฉนดไม่พอ</span></div>${f5Cand != null ? `<div class="uc-sub">ค่าดิบประมาณ ${f5Cand} ม.</div>` : ''}`;
  } else if (r.f5_status === 'no_parcel_edges') {
    c5 += '<div class="uc-sub">ไม่พบโฉนดใกล้ถนน</div>';
  } else {
    c5 += '<div class="uc-empty">ยังไม่วัดจากโฉนด</div>';
  }
  if (posNumOrNull(r.f5_confirmed_m) != null) {
    c5 += `<div class="uc-confirmed">✓ ยืนยัน: ${posNumOrNull(r.f5_confirmed_m)} ม.${r.f5_confirmed_source ? ` · ${escHtml(r.f5_confirmed_source)}` : ''}</div>`;
  }
  const c5Class = cmp.f5BracketChanged ? 'cell-diff-high' : cmp.f5ValueDiff || cmp.f5NearBoundary ? 'cell-diff-med' : (r.f5_status === 'estimate_review' ? 'cell-ok' : '');

  const c6 = (r.zoning_top_type
    ? `<div class="uc-new">${escHtml(r.zoning_top_type)}</div><div class="uc-sub">${escHtml(r.zoning_top_pdf_group || '')}${r.zoning_top_percent ? ` · ${escHtml(r.zoning_top_percent)}%` : ''}</div>${r.dpt_law_ref ? `<div class="uc-sub">กฎฯ ${escHtml(r.dpt_law_ref)}</div>` : ''}${r.zoning_coverage_exceeds_100 === 'yes' ? '<span class="uc-badge b-warn">รวม >100%</span>' : ''}`
    : '<div class="uc-empty">รอซ้อนผังเมือง</div>')
    + (r.f6_confirmed_group ? `<div class="uc-confirmed">✓ ยืนยัน: ${escHtml(r.f6_confirmed_group)}${r.f6_confirmed_note ? ` · ${escHtml(r.f6_confirmed_note)}` : ''}</div>` : '');

  const rings = [r.poi_ring_1, r.poi_ring_2, r.poi_ring_3, r.poi_ring_4];
  const ringSum = rings.every(v => v === '' || v == null) ? null : rings.reduce((a, b) => a + (Number(b) || 0), 0);
  const c7 = (ringSum != null
    ? `<div class="uc-new">${ringSum.toLocaleString('th-TH')} จุด</div><div class="uc-sub">ช่วง 1–4: ${escHtml(rings.join(' / '))}</div>`
    : `<div class="uc-empty">${!r.poi_counts_status || r.poi_counts_status === 'unsearched' ? 'ยังไม่ค้น' : escHtml(r.poi_counts_status)}</div>`)
    + (r.f7_confirmed_status ? `<div class="uc-confirmed">✓ ยืนยัน: ${escHtml(r.f7_confirmed_status)}${r.f7_confirmed_note ? ` · ${escHtml(r.f7_confirmed_note)}` : ''}</div>` : '');

  tbody.innerHTML = `<tr>
    <td>${c1}</td>
    <td class="${cmp.f2Changed ? 'cell-diff-high' : ''}">${c2}</td>
    <td class="${cmp.f3Changed ? 'cell-diff-high' : ''}">${c3}</td>
    <td class="${cmp.f4Changed ? 'cell-diff-high' : ''}">${c4}</td>
    <td class="${c5Class}">${c5}</td>
    <td>${c6}</td>
    <td>${c7}</td>
  </tr>${renderUnitFieldSurveyRows(r)}${renderUnitCompareReviewRow(r)}`;
  const jumpBtn = tbody.querySelector('.uc-jump-photos');
  if (jumpBtn) {
    jumpBtn.addEventListener('click', () => {
      const photos = (Array.isArray(r.fieldPhotos) && r.fieldPhotos.length)
        ? r.fieldPhotos
        : (selected?.unit?.id === r.unit_id ? (selected.fieldPhotos || []) : []);
      if (photos.length) {
        openFieldPhotoLightbox(photos, 0);
        return;
      }
      const sec = $('#unit-field-photos');
      if (sec) {
        sec.hidden = false;
        sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }
  const fillBtn = tbody.querySelector('.uc-fill-from-field');
  if (fillBtn) {
    fillBtn.addEventListener('click', () => {
      const summary = r.fieldSurveySummary || (selected?.unit?.id === r.unit_id ? selected.fieldSurveySummary : null);
      const latest = summary?.latest;
      const reviewRow = tbody.querySelector('tr.uc-review-row');
      if (!latest || !reviewRow) return;
      const setVal = (sel, val) => {
        const el = reviewRow.querySelector(sel);
        if (!el || val === '' || val == null) return false;
        el.value = String(val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      };
      let filled = 0;
      if (setVal('select[name="f1Selected"]', latest.f1)) filled++;
      if (setVal('select[name="f2Selected"]', latest.f2)) filled++;
      if (setVal('select[name="f3Surface"]', latest.f3)) { setVal('select[name="f3Source"]', 'สำรวจภาคสนาม'); filled++; }
      if (latest.f4 != null && latest.f4 !== '' && setVal('input[name="f4WidthM"]', latest.f4)) {
        setVal('input[name="f4Source"]', 'สำรวจภาคสนาม');
        const srcEl = reviewRow.querySelector('[data-uc-src="f4"]');
        if (srcEl) srcEl.textContent = 'สำรวจภาคสนาม';
        filled++;
      }
      if (latest.f5 != null && latest.f5 !== '' && setVal('input[name="f5RowM"]', latest.f5)) {
        setVal('input[name="f5Source"]', 'สำรวจภาคสนาม');
        const srcEl = reviewRow.querySelector('[data-uc-src="f5"]');
        if (srcEl) srcEl.textContent = 'สำรวจภาคสนาม';
        filled++;
      }
      if (setVal('select[name="f6Group"]', latest.f6)) {
        if (latest.f6Evidence) setVal('input[name="f6Note"]', latest.f6Evidence);
        filled++;
      }
      if (setVal('select[name="f7Status"]', latest.f7)) {
        if (latest.f7Evidence) setVal('input[name="f7Note"]', latest.f7Evidence);
        filled++;
      }
      const origTxt = fillBtn.textContent;
      fillBtn.textContent = filled ? `✓ เติมแล้ว ${filled} ข้อ (กดบันทึกยืนยันด้านล่าง)` : 'ไม่มีค่าปัจจัยให้เติม';
      setTimeout(() => { fillBtn.textContent = origTxt; }, 2600);
    });
  }
  renderUnitCompareReviewBar(r);
  box.hidden = false;
}

function renderUnitFieldSurveyRows(row) {
  const unitId = typeof row === 'string' ? row : row?.unit_id;
  const fallbackSelected = selected && selected.unit?.id === unitId ? selected : null;
  const summary = (row && typeof row === 'object' ? row.fieldSurveySummary : null) || fallbackSelected?.fieldSurveySummary || null;
  const photos = (row && typeof row === 'object' && Array.isArray(row.fieldPhotos) ? row.fieldPhotos : null) || fallbackSelected?.fieldPhotos || [];
  if (!summary && !photos.length) return '';
  const latest = summary?.latest || {};
  const rounds = summary?.rounds || [];
  const fRounds = latest.factorRounds || {};
  const cellVal = (val, factor, extra = '') => {
    if (val === '' || val == null) return '<div class="uc-empty">—</div>';
    const rTag = fRounds[factor] ? ` <span class="uc-sub">(รอบ ${fRounds[factor]})</span>` : '';
    const unitSuffix = (factor === 4 || factor === 5) ? ' ม.' : '';
    return `<div class="uc-new"><span class="uc-badge ${(factor === 6 && latest.f6ReviewStatus === 'pending') || (factor === 7 && latest.f7ReviewStatus === 'pending') ? 'b-warn' : 'b-ok'}">${escHtml(String(val))}${unitSuffix}</span>${rTag}</div>`
      + (extra ? `<div class="uc-sub">${escHtml(extra)}</div>` : '');
  };
  const revText = latest.reviewers?.length ? ` · ผู้สำรวจ: ${escHtml(latest.reviewers.join(', '))}` : '';
  const dateText = latest.lastSurveyedAt ? ` · ล่าสุด ${escHtml(new Date(latest.lastSurveyedAt).toLocaleDateString('th-TH'))}` : '';
  const hasAnyFieldFactor = Boolean(latest.f1 || latest.f2 || latest.f3 || (latest.f4 != null && latest.f4 !== '') || (latest.f5 != null && latest.f5 !== '') || latest.f6 || latest.f7);
  const fillBtnHtml = hasAnyFieldFactor
    ? ` <button type="button" class="secondary small uc-fill-from-field" style="margin-left:6px;padding:2px 8px;font-size:12px">⬇ เติมค่ามือถือลงช่องยืนยัน</button>`
    : '';
  const photoBtn = photos.length
    ? ` <button type="button" class="secondary small uc-jump-photos" style="margin-left:8px;padding:2px 8px;font-size:12px">📷 ดูภาพถ่าย (${photos.length} ภาพ)</button>`
    : '';
  const roundsHtml = rounds.length
    ? `<details style="margin-top:4px;font-size:12px"><summary style="cursor:pointer;color:#0f766e">ดูประวัติการลงพื้นที่รายรอบ (${rounds.length} รอบ)</summary><ul style="margin:4px 0 0;padding-left:18px">${rounds.map(rd => {
      const filled = [];
      if (rd.f1) filled.push(`ข้อ 1: ${rd.f1}`);
      if (rd.f2) filled.push(`ข้อ 2: ${rd.f2}`);
      if (rd.f3) filled.push(`ข้อ 3: ${rd.f3}`);
      if (rd.f4 != null && rd.f4 !== '') filled.push(`ข้อ 4: ${rd.f4} ม.`);
      if (rd.f5 != null && rd.f5 !== '') filled.push(`ข้อ 5: ${rd.f5} ม.`);
      if (rd.f6) filled.push(`ข้อ 6: ${rd.f6}${!rd.f6_evidence ? ' (ค่าดิบ · รอตรวจสอบหลักฐาน)' : ''}`);
      if (rd.f7) filled.push(`ข้อ 7: ${rd.f7}`);
      const dt = rd.surveyed_at ? new Date(rd.surveyed_at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '';
      const phPart = rd.new_photo_count ? ` · 📷 +${rd.new_photo_count} ภาพใหม่` : '';
      const notePart = rd.note ? ` · หมายเหตุ: ${rd.note}` : '';
      return `<li><strong>รอบที่ ${rd.round_no}</strong> (${escHtml(dt)}${rd.reviewer ? ` · ${escHtml(rd.reviewer)}` : ''}): ${escHtml(filled.length ? filled.join(', ') : 'ไม่ได้กรอกปัจจัย')}${escHtml(phPart)}${escHtml(notePart)}</li>`;
    }).join('')}</ul></details>`
    : '';
  const headerTr = `<tr style="background:#f0fdfa;border-top:2px solid #0f766e"><td colspan="7" style="padding:6px 8px;text-align:left">`
    + `<strong style="color:#0f4c3a">📱 ผลสำรวจภาคสนาม (มือถือ)</strong>`
    + (summary ? ` · รวม ${summary.roundCount} รอบ${revText}${dateText}` : ' · มีภาพถ่ายภาคสนาม')
    + photoBtn + fillBtnHtml + roundsHtml + `</td></tr>`;
  if (!summary) return headerTr;
  const dataTr = `<tr style="background:#f8fffd">`
    + `<td>${cellVal(latest.f1, 1)}</td>`
    + `<td>${cellVal(latest.f2, 2)}</td>`
    + `<td>${cellVal(latest.f3, 3)}</td>`
    + `<td>${cellVal(latest.f4, 4)}</td>`
    + `<td>${cellVal(latest.f5, 5)}</td>`
    + `<td>${cellVal(latest.f6, 6, latest.f6ReviewStatus === 'pending' ? 'ค่าดิบ · รอตรวจสอบหลักฐาน · เติมหลักฐานในช่องยืนยันข้อ 6 ได้ภายหลัง' : latest.f6Evidence || latest.f6ReviewedEvidence)}</td>`
    + `<td>${cellVal(latest.f7, 7, latest.f7ReviewStatus === 'pending' ? 'ค่าดิบ · รอตรวจสอบหลักฐาน' : latest.f7Evidence || latest.f7ReviewedEvidence)}</td>`
    + `</tr>`;
  return headerTr + dataTr;
}

const UC_F1_OPTS = [
  ['ถนนหลัก', 'ถนนหลัก (7 คะแนน)'], ['ถนนรอง', 'ถนนรอง (6 คะแนน)'],
  ['ซอยเชื่อม', 'ซอยเชื่อม (5 คะแนน)'], ['ซอยหลัก', 'ซอยหลัก (4 คะแนน)'],
  ['ซอยแยก', 'ซอยแยก (3 คะแนน)'], ['ทางเดิน', 'ทางเดิน (1 คะแนน)'],
  ['ไม่มีทางเข้าออก', 'ไม่มีทางเข้าออก (0 คะแนน)']
];
const UC_F2_OPTS = [
  ['พาณิชยกรรม', 'พาณิชยกรรม (7 คะแนน)'], ['อุตสาหกรรม', 'อุตสาหกรรม (6 คะแนน)'],
  ['พาณิชยกรรมและที่อยู่อาศัย', 'พาณิชยกรรมและที่อยู่อาศัย (5 คะแนน)'],
  ['ที่อยู่อาศัย', 'ที่อยู่อาศัย (4 คะแนน)'], ['ที่อยู่อาศัยและเกษตรกรรม', 'ที่อยู่อาศัยและเกษตรกรรม (3 คะแนน)'],
  ['ส่วนราชการ', 'ส่วนราชการ (2 คะแนน)'], ['เกษตรกรรม', 'เกษตรกรรม (1 คะแนน)'],
  ['พื้นที่ป่าสงวนหรือพื้นที่อุทยาน', 'พื้นที่ป่าสงวนหรือพื้นที่อุทยาน (0 คะแนน)']
];
const UC_F3_OPTS = [
  ['คอนกรีต/ลาดยาง', 'คอนกรีต/ลาดยาง (7 คะแนน)'],
  ['หินคลุก/ลูกรัง', 'หินคลุก/ลูกรัง (4 คะแนน)'],
  ['ดิน/น้ำ/ไม้', 'ดิน/น้ำ/ไม้ (2 คะแนน)'],
  ['อื่นๆ', 'อื่นๆ (0 คะแนน)']
];
const UC_F6_OPTS = [
  ['พาณิชยกรรม', 'พาณิชยกรรม (6 คะแนน)'], ['ที่อยู่อาศัยหนาแน่นมาก', 'ที่อยู่อาศัยหนาแน่นมาก (5 คะแนน)'],
  ['อุตสาหกรรม', 'อุตสาหกรรม (4 คะแนน)'], ['ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย', 'ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย (3 คะแนน)'],
  ['ชนบทและเกษตรกรรม', 'ชนบทและเกษตรกรรม (2 คะแนน)'], ['อื่นๆ', 'อื่นๆ (1 คะแนน)']
];
const UC_F7_OPTS = [
  'รอข้อมูลระบบกลางกรมธนารักษ์', 'ตรวจเทียบ OSM เบื้องต้นแล้ว', 'ยืนยันยอด POI ทางการแล้ว'
];

function ucOptionHtml(list, currentVal, placeholder = '— เลือก —') {
  const pairs = list.map(item => Array.isArray(item) ? item : [item, item]);
  const items = [`<option value="">${escHtml(placeholder)}</option>`];
  if (currentVal && !pairs.some(([v]) => v === currentVal)) {
    items.push(`<option value="${escHtml(currentVal)}" selected>${escHtml(currentVal)}</option>`);
  }
  for (const [v, label] of pairs) {
    items.push(`<option value="${escHtml(v)}"${v === currentVal ? ' selected' : ''}>${escHtml(label)}</option>`);
  }
  return items.join('');
}

function ucNormSurface(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s) return '';
  if (/คอนกรีต|คสล|concrete|ลาดยาง|แอสฟัล|asphalt|cape|sst|dst/.test(s)) return 'คอนกรีต/ลาดยาง';
  if (/หินคลุก|ลูกรัง|อิฐตัวหนอน|gravel|paving/.test(s)) return 'หินคลุก/ลูกรัง';
  if (/ดิน|น้ำ|ไม้|dirt|earth|water|wood/.test(s)) return 'ดิน/น้ำ/ไม้';
  return 'อื่นๆ';
}

function ucNormF6(raw) {
  const s = String(raw || '').trim();
  if (!s || /รอตรวจ/.test(s)) return '';
  return s === 'อื่น ๆ' ? 'อื่นๆ' : s;
}

function renderUnitCompareReviewRow(r) {
  const posNum = v => (v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const nonnegativeNum = v => (v !== '' && v != null && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null);
  const f1Val = r.f1_selected || r.f1_suggested || '';
  const f2Val = r.f2_selected || r.f2_suggested || r.f2_previous || '';
  const f3Val = r.f3_confirmed || ucNormSurface(r.f3_official_surface || r.f3_previous_street_typ || r.osm_surface);
  const f3SrcVal = r.f3_confirmed_source || (r.f3_official_surface ? (r.f3_source_label || 'หน่วยงานเจ้าของทาง') : r.f3_previous_street_typ ? 'ค่าเดิม (ROAD)' : 'สำรวจภาคสนาม');
  const oldF4 = posNum(r.f4_previous_street_wid);
  const newF4 = posNum(r.f4_official_width_m);
  const f4Val = nonnegativeNum(r.f4_confirmed_m) ?? newF4 ?? oldF4 ?? '';
  const f4SrcVal = r.f4_confirmed_source || (newF4 != null ? (r.f4_source_label || 'หน่วยงานเจ้าของทาง') : oldF4 != null ? 'ค่าเดิม (ROAD)' : 'สำรวจภาคสนาม');
  const oldF5 = posNum(r.f5_previous_street_are);
  const docF5 = posNum(r.f5_official_doc_row_m);
  const wholeF5 = posNum(r.f5_proposed_whole_m);
  const f5Val = posNum(r.f5_confirmed_m) ?? docF5 ?? wholeF5 ?? oldF5 ?? '';
  const f5SrcVal = r.f5_confirmed_source || (docF5 != null ? (r.f5_doc_source_label || 'หน่วยงานเจ้าของทาง') : wholeF5 != null ? 'วัดจากโฉนด (ตัดเศษ)' : oldF5 != null ? 'ค่าเดิม (ROAD)' : 'สำรวจภาคสนาม');
  const f6Val = ucNormF6(r.f6_confirmed_group || r.zoning_top_pdf_group || '');
  const f7Val = r.f7_confirmed_status || (r.poi_counts_status === 'official_verified' ? 'ยืนยันยอด POI ทางการแล้ว' : 'รอข้อมูลระบบกลางกรมธนารักษ์');

  const f4Presets = [
    ['', 'เลือกแหล่งข้อมูล / กรอกเอง'],
    ...(oldF4 != null ? [[`ค่าเดิม (ROAD)|${oldF4}`, `ใช้ค่าเดิม (${oldF4} ม.)`]] : []),
    ...(newF4 != null ? [[`${r.f4_source_label || 'หน่วยงานเจ้าของทาง'}|${newF4}`, `ใช้ ${r.f4_source_label || 'หน่วยงาน'} (${newF4} ม.)`]] : []),
    ['สำรวจภาคสนาม|', 'กรอกค่าจากภาคสนามเอง']
  ];
  const f5Presets = [
    ['', 'เลือกแหล่งข้อมูล / กรอกเอง'],
    ...(oldF5 != null ? [[`ค่าเดิม (ROAD)|${oldF5}`, `ใช้ค่าเดิม (${oldF5} ม.)`]] : []),
    ...(docF5 != null ? [[`${r.f5_doc_source_label || 'หน่วยงานเจ้าของทาง'}|${docF5}`, `ใช้ ${r.f5_doc_source_label || 'หน่วยงาน'} (${docF5} ม.)`]] : []),
    ...(wholeF5 != null ? [[`วัดจากโฉนด (ตัดเศษ)|${wholeF5}`, `ใช้โฉนดตัดเศษ (${wholeF5} ม.)`]] : []),
    ['สำรวจภาคสนาม|', 'กรอกค่าจากภาคสนามเอง']
  ];

  return `<tr class="uc-review-row" data-uc-review="${escHtml(r.unit_id)}">
    <td><div class="uc-review-cell"><span class="uc-review-label">ยืนยันข้อ 1</span><select name="f1Selected">${ucOptionHtml(UC_F1_OPTS, f1Val, '— เลือกประเภท —')}</select></div></td>
    <td><div class="uc-review-cell"><span class="uc-review-label">ยืนยันข้อ 2</span><select name="f2Selected">${ucOptionHtml(UC_F2_OPTS, f2Val, '— เลือกการใช้ประโยชน์ —')}</select></div></td>
    <td><div class="uc-review-cell"><span class="uc-review-label">ยืนยันข้อ 3</span><select name="f3Surface">${ucOptionHtml(UC_F3_OPTS, f3Val, '— เลือกผิวทาง —')}</select><select name="f3Source">${ucOptionHtml(['ค่าเดิม (ROAD)', r.f3_source_label || 'หน่วยงานเจ้าของทาง', 'สำรวจภาคสนาม'], f3SrcVal, 'แหล่งอ้างอิง')}</select></div></td>
    <td><div class="uc-review-cell"><span class="uc-review-label">ยืนยันข้อ 4 (ม.)</span><select name="f4Preset" data-uc-preset="f4WidthM">${f4Presets.map(([v, l]) => `<option value="${escHtml(v)}">${escHtml(l)}</option>`).join('')}</select><input name="f4WidthM" type="number" step="0.1" min="0" placeholder="ความกว้าง (ม.)" value="${escHtml(f4Val)}"><input type="hidden" name="f4Source" value="${escHtml(f4SrcVal)}"><span class="uc-review-hint"><span data-uc-f4-score>${escHtml(bulkF4ScoreText(f4Val))}</span> · <span data-uc-src="f4">${escHtml(f4SrcVal)}</span></span></div></td>
    <td><div class="uc-review-cell"><span class="uc-review-label">ยืนยันข้อ 5 (ม.)</span><select name="f5Preset" data-uc-preset="f5RowM">${f5Presets.map(([v, l]) => `<option value="${escHtml(v)}">${escHtml(l)}</option>`).join('')}</select><input name="f5RowM" type="number" step="0.1" min="0" placeholder="เขตทาง (ม.)" value="${escHtml(f5Val)}"><input type="hidden" name="f5Source" value="${escHtml(f5SrcVal)}"><span class="uc-review-hint"><span data-uc-f5-score>${escHtml(bulkF5ScoreText(f5Val))}</span> · <span data-uc-src="f5">${escHtml(f5SrcVal)}</span></span></div></td>
    <td><div class="uc-review-cell"><span class="uc-review-label">ยืนยันข้อ 6</span><select name="f6Group">${ucOptionHtml(UC_F6_OPTS, f6Val, '— กลุ่มผังเมือง —')}</select><input name="f6Note" placeholder="ฉบับกฎหมาย / หมายเหตุ" value="${escHtml(r.f6_confirmed_note || r.dpt_law_ref || '')}"></div></td>
    <td><div class="uc-review-cell"><span class="uc-review-label">ยืนยันข้อ 7</span><select name="f7Status">${ucOptionHtml(UC_F7_OPTS, f7Val, '— สถานะ POI —')}</select><input name="f7Note" placeholder="หมายเหตุ" value="${escHtml(r.f7_confirmed_note || '')}"></div></td>
  </tr>`;
}

function renderUnitCompareReviewBar(r) {
  const bar = $('#unit-factor-review-bar');
  if (!bar) return;
  if (!r) { bar.hidden = true; bar.replaceChildren(); return; }
  let savedReviewer = '';
  try { savedReviewer = localStorage.getItem(REVIEWER_KEY) || ''; } catch {}
  const reviewerVal = r.confirmed_reviewer || savedReviewer;
  bar.hidden = false;
  bar.innerHTML = `
    <strong style="font-size:.82rem;color:#0f172a;">ยืนยันผลหน่วย ${escHtml(r.code || r.unit_id)}:</strong>
    <input name="reviewer" required placeholder="ชื่อผู้ตรวจ *" value="${escHtml(reviewerVal)}">
    <input name="reason" placeholder="เหตุผล / หมายเหตุ (ถ้ามี)" value="${escHtml(r.confirmed_reason || '')}">
    <button type="button" class="small" id="uc-save-btn">บันทึกผลยืนยันหน่วยนี้</button>
    <span class="uc-review-msg" id="uc-save-msg" role="status" aria-live="polite"></span>
  `;
  const tbody = $('#unit-factor-compare-body');
  const row = tbody?.querySelector('[data-uc-review]');
  if (row) {
    row.addEventListener('change', event => {
      const preset = event.target.closest('[data-uc-preset]');
      if (!preset || !preset.value) return;
      const [srcLabel, valStr] = preset.value.split('|');
      const targetName = preset.dataset.ucPreset;
      const input = row.querySelector(`input[name="${targetName}"]`);
      if (input && valStr !== undefined && valStr !== '') input.value = valStr;
      const isF5 = targetName === 'f5RowM';
      const srcInput = row.querySelector(`input[name="${isF5 ? 'f5Source' : 'f4Source'}"]`);
      const srcSpan = row.querySelector(`[data-uc-src="${isF5 ? 'f5' : 'f4'}"]`);
      if (srcInput) srcInput.value = srcLabel || 'สำรวจภาคสนาม';
      if (srcSpan) srcSpan.textContent = srcLabel || 'สำรวจภาคสนาม';
      const scoreEl = row.querySelector(isF5 ? '[data-uc-f5-score]' : '[data-uc-f4-score]');
      if (scoreEl) scoreEl.textContent = (isF5 ? bulkF5ScoreText : bulkF4ScoreText)(input?.value);
    });
    const checkUcSanity = () => {
      const f4v = Number(row.querySelector('input[name="f4WidthM"]')?.value);
      const f5v = Number(row.querySelector('input[name="f5RowM"]')?.value);
      const warnEl = bar.querySelector('#uc-save-msg');
      if (Number.isFinite(f4v) && f4v > 0 && Number.isFinite(f5v) && f5v > 0 && f5v + 0.2 < f4v) {
        if (warnEl) {
          warnEl.className = 'uc-review-msg is-err';
          warnEl.textContent = `⚠️ เขตทางข้อ 5 (${f5v} ม.) แคบกว่าผิวจราจรข้อ 4 (${f4v} ม.) — กรุณาตรวจทานก่อนบันทึก`;
        }
      } else if (warnEl && warnEl.textContent.startsWith('⚠️ เขตทางข้อ 5')) {
        warnEl.textContent = '';
      }
    };
    row.addEventListener('input', event => {
      if (event.target.matches('input[name="f4WidthM"]')) {
        const el = row.querySelector('[data-uc-f4-score]');
        if (el) el.textContent = bulkF4ScoreText(event.target.value);
        checkUcSanity();
      } else if (event.target.matches('input[name="f5RowM"]')) {
        const el = row.querySelector('[data-uc-f5-score]');
        if (el) el.textContent = bulkF5ScoreText(event.target.value);
        checkUcSanity();
      }
    });
  }
  const saveBtn = bar.querySelector('#uc-save-btn');
  const msgEl = bar.querySelector('#uc-save-msg');
  if (saveBtn && row) {
    const draft = readUcReviewDraft(r);
    if (draft) {
      for (const control of [...row.querySelectorAll('[name]'), ...bar.querySelectorAll('[name]')]) {
        if (Object.hasOwn(draft.fields, control.name)) control.value = draft.fields[control.name];
      }
      for (const factor of ['f4', 'f5']) {
        const source = row.querySelector(`[name="${factor}Source"]`)?.value || '';
        const sourceLabel = row.querySelector(`[data-uc-src="${factor}"]`);
        if (sourceLabel) sourceLabel.textContent = source;
      }
      if (msgEl) { msgEl.className = 'uc-review-msg'; msgEl.textContent = 'ร่างที่ยังไม่ได้บันทึกถูกกู้คืนแล้ว'; }
    }
    const captureDraft = () => {
      const saved = saveUcReviewDraft(r, row, bar);
      if (msgEl) { msgEl.className = saved ? 'uc-review-msg' : 'uc-review-msg is-err'; msgEl.textContent = saved ? 'ร่างยังไม่ได้บันทึกผลยืนยัน' : 'เก็บร่างในแท็บไม่สำเร็จ กรุณาบันทึกผลก่อนเปลี่ยนหน้า'; }
    };
    row.addEventListener('input', captureDraft);
    row.addEventListener('change', captureDraft);
    bar.addEventListener('input', captureDraft);
    bar.addEventListener('change', captureDraft);
    saveBtn.onclick = async () => {
      const val = (root, name) => (root.querySelector(`[name="${name}"]`)?.value || '').trim();
      const reviewer = val(bar, 'reviewer');
      if (!reviewer) {
        if (msgEl) { msgEl.className = 'uc-review-msg is-err'; msgEl.textContent = 'กรุณาระบุชื่อผู้ตรวจก่อนบันทึก'; }
        bar.querySelector('[name="reviewer"]')?.focus();
        return;
      }
      try { localStorage.setItem(REVIEWER_KEY, reviewer); } catch {}
      const payload = {
        unitId: r.unit_id,
        geometryVersion: r.geometry_version,
        reviewSignature: r.review_signature,
        year: r.review_year,
        reviewer,
        reason: val(bar, 'reason'),
        f1Selected: val(row, 'f1Selected'),
        f2Selected: val(row, 'f2Selected'),
        f3Surface: val(row, 'f3Surface'),
        f3Source: val(row, 'f3Source'),
        f4WidthM: val(row, 'f4WidthM'),
        f4Source: val(row, 'f4Source'),
        f5RowM: val(row, 'f5RowM'),
        f5Source: val(row, 'f5Source'),
        f6Group: val(row, 'f6Group'),
        f6Note: val(row, 'f6Note'),
        f7Status: val(row, 'f7Status'),
        f7Note: val(row, 'f7Note')
      };
      saveBtn.disabled = true;
      saveBtn.textContent = 'กำลังบันทึก…';
      if (msgEl) { msgEl.className = 'uc-review-msg'; msgEl.textContent = ''; }
      try {
        const res = await api('/api/unit-factor-confirmations', payload);
        clearUcReviewDraft(r.unit_id);
        await loadUnitFactorCompare(r.unit_id, false);
        const freshMsg = $('#uc-save-msg');
        if (freshMsg) {
          freshMsg.className = 'uc-review-msg is-ok';
          freshMsg.textContent = `✓ บันทึกแล้ว (${res.confirmedCount}/7 ข้อ)`;
        }
        const visHit = bulkVisibleUnits.find(u => String(u.id) === String(r.unit_id));
        if (visHit) {
          visHit.confirmed_count = res.confirmedCount;
          visHit.confirmed_reviewer = res.reviewer || '';
        }
        bulkViewportKey = '';
        if (selected) drawMap(selected);
        loadUnits();
      } catch (error) {
        if (msgEl) { msgEl.className = 'uc-review-msg is-err'; msgEl.textContent = error.message; }
        saveBtn.disabled = false;
        saveBtn.textContent = 'บันทึกผลยืนยันหน่วยนี้';
      }
    };
  }
}

async function loadUnitFactorCompare(unitId, clearFirst = false) {
  const reqId = ++unitCompareRequest;
  const box = $('#unit-factor-compare');
  if (!box || !unitId) return;
  if (clearFirst) renderUnitFactorCompareRow(null);
  try {
    const res = await fetch(`/api/export-summary?${new URLSearchParams({ id: unitId, format: 'compare' })}`);
    if (!res.ok) {
      if (reqId === unitCompareRequest) renderUnitFactorCompareRow(null);
      return;
    }
    const payload = await res.json();
    if (reqId !== unitCompareRequest || (!selected?.isOverviewOnly && !bulkMode && selected?.unit?.id !== unitId)) return;
    const row = payload.rows?.[0] || null;
    renderUnitFactorCompareRow(row);
    if (row && Array.isArray(row.fieldPhotos) && (selected?.isOverviewOnly || bulkMode || selected?.unit?.id !== unitId)) {
      renderUnitFieldPhotos(row.fieldPhotos);
    }
  } catch {
    if (reqId === unitCompareRequest && clearFirst) renderUnitFactorCompareRow(null);
  }
}

function render(data) {
  document.body.classList.remove('map-overview-only');
  const sameUnit = selected?.unit?.id === data.unit.id;
  if (!sameUnit) {
    pinnedMapPoi = null;
    pinnedMapUnit = null;
    measurePoints = [];
    measureHoverPoint = null;
    renderMeasureBar();
    focusedLandUsePoi = null;
    activeCrossSection = null;
    hideMapTooltip();
    renderUnitFactorCompareRow(null);
  } else if (pinnedMapPoi?.place?.osm_id) {
    const list = pinnedMapPoi.kind === 'land_use' ? (data.landUsePois || []) : (data.places || []);
    const refreshed = list.find(p => p.osm_id === pinnedMapPoi.place.osm_id);
    if (refreshed) pinnedMapPoi = { ...pinnedMapPoi, place: refreshed };
    else { pinnedMapPoi = null; hideMapTooltip(); }
  }
  if (!data.zoningOverlay && selected?.zoningOverlay && sameUnit) {
    data.zoningOverlay = selected.zoningOverlay;
    if (selected.unit?.geometry_version !== data.unit.geometry_version) {
      const id = data.unit.id, ver = data.unit.geometry_version;
      api(`/api/zoning-overlay?${new URLSearchParams({ id })}`).then(overlay => {
        if (selected?.unit.id === id && selected?.unit.geometry_version === ver) {
          selected.zoningOverlay = overlay;
          drawMap(selected);
        }
      }).catch(() => {});
    }
  }
  selected = data;
  $('#land-use-poi-status').textContent = data.landUsePoiRun
    ? `POI ข้อ 2 ในระยะ 200 ม. ${data.landUsePois.length} จุด · ค้นเมื่อ ${new Date(data.landUsePoiRun.fetched_at).toLocaleString('th-TH')} · แหล่ง: ${data.landUsePoiRun.source} · แยกจากยอดข้อ 7`
    : 'ยังไม่ได้ค้น POI ชุดข้อ 2 ระยะ 200 ม. สำหรับแนวเขตหน่วยนี้';
  renderLandUsePoiDetails(data.landUsePois || [], data.landUsePoiRun);
  renderUnitFieldPhotos(data.fieldPhotos || []);
  renderZoning(data.zoning, data.zoningNeedsRefresh);
  suppressAutoUnitCompareRefresh = true;
  try {
    renderLandUse(data.landUseAssessment, data.landUseNeedsRefresh);
    renderAccess(data.accessAssessment, data.accessNeedsRefresh);
  } finally {
    suppressAutoUnitCompareRefresh = false;
  }
  updateOverviewStrip(data);
  renderSnapshots(data.snapshots);
  limit = 50;
  $('#workspace').hidden = false;
  $('#unit-name').textContent = data.unit.name;
  $('#unit-code').textContent = data.unit.code || data.unit.id;
  if ($('#sticky-unit-pill')) {
    const unitLabel = `${data.unit.code || data.unit.id} · ${data.unit.name}`;
    $('#sticky-unit-pill').textContent = unitLabel;
    $('#sticky-unit-pill').title = `${unitLabel} (คลิกเพื่อกลับไปเลือกหน่วยที่ดิน)`;
  }
  if ($('#unit-compare-html')) {
    $('#unit-compare-html').href = `/api/export-summary?${new URLSearchParams({ id: data.unit.id, format: 'html' })}`;
  }
  loadUnitFactorCompare(data.unit.id);
  $('#unit-office').textContent = `รหัสสำนักงานที่ดิน ${data.unit.branch_code || 'ไม่ระบุ'} · รหัสจังหวัด ${data.unit.province_code || 'ไม่ระบุ'}${data.unit.province_code_source === 'branch_prefix' ? ' (อนุมานจาก 2 หลักแรกของรหัสสำนักงาน)' : ''}`;
  const widths = data.roadAttributes;
  $('#road-gis-widths').hidden = !widths || (widths.carriageway == null && widths.rightOfWay == null && widths.streetAre == null);
  $('#gis-carriageway').textContent = widths?.carriageway != null ? `${widths.carriageway} ม. (ช่อง STREET_WID ในไฟล์จังหวัด; ตรวจนิยามก่อนใช้)` : 'ยังไม่มีข้อมูล';
  $('#gis-right-of-way').textContent = widths?.rightOfWay != null ? `${widths.rightOfWay} ม. (right_of_way_width)` : 'ยังไม่มีค่าที่ตรวจสอบได้';
  $('#gis-street-are').hidden = widths?.streetAre == null || widths?.rightOfWay != null;
  $('#gis-street-are').textContent = `ช่อง STREET_ARE ในไฟล์จังหวัดมีค่า ${widths?.streetAre ?? ''} รอยืนยันความหมายจากเจ้าของข้อมูลก่อนใช้เป็นเขตทาง`;
  const roadSearch = new URL('https://www.google.com/search');
  const roadName = data.unit.name.replace(/^(?:ST|S)\s*\d+(?:\.\d+)*[\s·:\-]+/i, '')
    .replace(/\s*ช่วง(?:ที่)?\s*\d+.*$/u, '')
    .replace(/\s*\(จาก[^)]*\)\s*$/u, '')
    .replace(/(หมายเลข)\s*(\d+)/g, '$1 $2').replace(/\s+/g, ' ').trim();
  roadSearch.searchParams.set('q', `${roadName} เขตทาง ความกว้างผิวจราจร`);
  $('#search-road-web').href = roadSearch.href;
  const highway = roadName.match(/^(?:ถนน)?(?:ทางหลวง(?:แผ่นดิน)?(?:หมายเลข)?|ทล\.?)\s*0*(\d{1,4})(?!\d)/u);
  const detectedRoute = highway ? String(Number(highway[1])) : null;
  const drrCode = roadName.match(/^(?:ถนน)?(?:ทางหลวงชนบท|ทช\.?)\s*([ก-ฮ]{1,4})\.?\s*(\d{3,4})(?!\d)/u);
  renderOfficialRoadSpecs(data);
  if ($('#align-reviewer') && !$('#align-reviewer').value.trim()) $('#align-reviewer').value = getSavedReviewer();
  dohRoute = onlineDohResult?.route || (['23', '231'].includes(detectedRoute) ? detectedRoute : null);
  $('#road-23-references').hidden = data.unit.code !== 'ST001.1' || dohRoute !== '23';
  $('#map-doh-control').hidden = !dohRecord;
  configureDohTable();
  if (dohRoute) updateDohTable(data.unit, dohRoute);
  const registerForm = $('#register');
  if (registerForm.dataset.unitId !== String(data.unit.id)) {
    registerForm.reset();
    registerForm.dataset.unitId = String(data.unit.id);
    $('#doh-online-number').value = detectedRoute || '';
    $('#drr-online-number').value = drrCode ? `${drrCode[1]}.${drrCode[2]}` : '';
    if (highway) {
      registerForm.elements.namedItem('provider').value = 'doh';
      registerForm.elements.namedItem('roadCode').value = `ทล.${highway[1]}`;
      const segment = data.unit.name.match(/\((จาก[^()]+)\)\s*$/u)?.[1];
      registerForm.elements.namedItem('segment').value = (segment || '')
        .replace(/(หมายเลข)\s*(\d+)/g, '$1 $2');
    }
  }
  $('#export').href = unitUrl('export', data.unit.id);
  $('#counts-status-label').textContent = countsStatusLabels[data.countsStatus] || data.countsStatus;

  const boundarySensitiveCount = data.places.filter(p => p.nearBoundary).length;
  $('#fetched').textContent = data.lastRun
    ? `ค้นล่าสุด ${new Date(data.lastRun.fetched_at).toLocaleString('th-TH')} (ผูกกับแนวเขต v${data.lastRun.geometry_version || 1} · แหล่ง: ${data.lastRun.source}${data.lastRun.dataset_version ? ' รุ่น ' + data.lastRun.dataset_version : ''}) · รวม ${data.places.length} จุด (ใกล้เส้นแบ่งช่วง ±50 ม. จำนวน ${boundarySensitiveCount} จุด)`
    : data.previousGeometryHasResults
      ? 'มีผล POI ของแนวเขตในประวัติ กดดึงข้อมูลเพื่อค้นตามแนวปัจจุบัน'
      : 'กดดึงข้อมูลเพื่อค้นรอบขอบเขตของหน่วยที่เลือก';

  $('#rings').replaceChildren(...ranges.map((label, index) => {
    const tile = document.createElement('div');
    const count = tile.appendChild(document.createElement('strong'));
    count.textContent = data.counts?.[index] ?? '—';
    tile.append(label);
    return tile;
  }));

  const catSummary = $('#poi-category-summary');
  if (catSummary) {
    if (!data.places?.length) {
      catSummary.hidden = true;
      catSummary.replaceChildren();
    } else {
      const catCounts = { gov: 0, com: 0, pub: 0, ind: 0, transit: 0 };
      for (const p of data.places) {
        if (['7340', '7380', '7383', '7352', '9110', '7384'].includes(String(p.poi_code || ''))) catCounts.transit++;
        const role = classifyFactor2Poi(p).key;
        if (Object.hasOwn(catCounts, role)) catCounts[role]++;
      }
      const chipSpecs = [
        ['ค้าขาย/บริการ', catCounts.com, false],
        ['ส่วนราชการ', catCounts.gov, false],
        ['ศึกษา/สาธารณสุข/สาธารณะ', catCounts.pub, false],
        ['ขนส่งมวลชน', catCounts.transit, false],
        ['อุตสาหกรรม', catCounts.ind, false],
        ['ใกล้เส้นแบ่ง ±50 ม.', boundarySensitiveCount, boundarySensitiveCount > 0]
      ].filter(([, count]) => count > 0);
      catSummary.hidden = !chipSpecs.length;
      catSummary.replaceChildren(...chipSpecs.map(([label, count, isWarn]) => {
        const span = document.createElement('span');
        span.className = `poi-cat-chip${isWarn ? ' warn' : ''}`;
        span.textContent = `${label}: ${count.toLocaleString('th-TH')}`;
        return span;
      }));
    }
  }

  renderAlignmentSection(data);
  renderAdjacentUnitsBar(data.adjacentUnits || []);
  renderRunComparison(data);
  drawMap(data);
  renderPlaces();

  fillRows('#roads', data.roads.map(row => [
    [row.name, row.road_ref, `(${row.osm_id})`].filter(Boolean).join(' · '),
    `${row.name_matched ? 'ตรงชื่อหน่วย' : 'สายอื่นใกล้เคียง'}${row.highway_tag ? ` · ${osmHighwayThai[row.highway_tag] || row.highway_tag}` : ''}`,
    row.intersects ? `0 ม. (ตัด/อยู่ในหน่วย)` : `${Number(row.line_distance_m).toLocaleString('th-TH', { maximumFractionDigits: 2 })} ม.`,
    `${Number(row.nearest_vertex_m).toLocaleString('th-TH', { maximumFractionDigits: 2 })} ม.`,
    row.surface,
    [row.carriageway_tag, row.lanes ? `${row.lanes} ช่อง` : '', row.maxspeed ? `${row.maxspeed} กม./ชม.` : '', row.bus_routes ? `รถเมล์: ${row.bus_routes}` : ''].filter(Boolean).join(' · '),
    row.width_tag
  ]), data.runs?.some(run => run.run_kind === 'osm_candidates' || run.run_kind === 'osm_roads_only')
    ? 'ค้น OSM แล้ว แต่ไม่พบเส้นถนนใกล้แนวเขต'
    : 'ยังไม่ได้ค้นเส้นถนน OSM สำหรับหน่วยนี้');

  const registerRows = data.register.map(row => {
    const kmInfo = (row.km_start != null || row.km_end != null) ? `(กม. ${row.km_start ?? 0}–${row.km_end ?? ''})` : '';
    return [
      [agencies[row.provider], row.road_code, row.segment, kmInfo].filter(Boolean).join(' · '),
      row.surface,
      row.carriageway_m,
      widths?.carriageway,
      row.right_of_way_m,
      widths?.rightOfWay,
      row.lane_width_m,
      row.shoulder_m,
      sourceCell(row)
    ];
  });
  if (!registerRows.length && widths) {
    registerRows.push([data.unit.code || data.unit.name, null, 'ยังไม่มีเอกสาร', widths.carriageway,
      'ยังไม่มีเอกสาร', widths.rightOfWay, null, null, null]);
  }
  fillRows('#register-results', registerRows, 'ยังไม่มีข้อมูลจากเอกสารสำหรับหน่วยนี้');
}

async function run(work) {
  try { await work(); } catch (error) { showStatus(error.message, true); }
}

async function loadDohDataset(route) {
  if (onlineDohResult?.route === route) return onlineDohResult.dataset;
  if (!dohDatasets.has(route)) {
    let dataset;
    try { dataset = await api(`/api/doh-route-${route}`); }
    catch (error) {
      if (!selected?.unit?.id) throw error;
      dataset = await api(`/api/doh-route-${route}/online?${new URLSearchParams({ id: selected.unit.id })}`);
    }
    dohDatasets.set(route, dataset);
  }
  return dohDatasets.get(route);
}

function configureDohTable() {
  $('#doh-route').hidden = !dohRoute;
  $('#open-doh-route').hidden = !dohRoute;
  if (!dohRoute) return;
  const label = dohRoute.includes('.') ? `ทช. ${dohRoute}` : `ทล.${dohRoute}`;
  $('#open-doh-route').textContent = dohRoute.includes('.') ? `ดูช่วง ${label}` : `ดูช่วงทางหลวง ${dohRoute}`;
  $('#doh-route-title').textContent = `${label} แยกตามช่วงกิโลเมตร`;
  const download = $('#doh-route-download');
  download.hidden = true;
  if (dohDownloadObjectUrl) { URL.revokeObjectURL(dohDownloadObjectUrl); dohDownloadObjectUrl = null; }
}

function showDohRecord(record) {
  dohRecord = record;
  $('#map-doh-control').hidden = false;
  const label = dohRoute.includes('.') ? `ทช. ${dohRoute}` : `ทล.${dohRoute}`;
  $('#map-doh-label').textContent = `แนว ${label} กม.${record.kmStart}–${record.kmEnd} · ${record.gid}`;
  $('#map-doh-segment').checked = true;
  highlightDohMapRecord();
  resetMapView();
  focusMapStage();
}

function highlightDohMapRecord() {
  const activeId = $('#map-doh-segment').checked ? String(dohRecord?.id) : null;
  for (const row of $('#doh-route-rows').rows) {
    const active = row.dataset.recordId === activeId;
    row.classList.toggle('selected-map-record', active);
    const button = row.querySelector('button');
    if (!button) continue;
    button.setAttribute('aria-pressed', String(active));
    row.querySelector('.shown-map-mark').hidden = !active;
  }
}

async function renderDohRecords(unit, route) {
  const dataset = await loadDohDataset(route);
  if (selected?.unit.id !== unit.id || route !== dohRoute) return;
  const download = $('#doh-route-download');
  if (download && ['23', '231'].includes(route)) {
    if (dohDownloadObjectUrl) URL.revokeObjectURL(dohDownloadObjectUrl);
    dohDownloadObjectUrl = URL.createObjectURL(new Blob([JSON.stringify(dataset)], { type: 'application/json' }));
    download.href = dohDownloadObjectUrl;
    download.download = `doh-route-${route}.json`;
    download.hidden = false;
  }
  const scope = $('#doh-route-scope').value;
  const overlaps = new Map();
  const activeUnit = dataset.matches.find(match => match.code === unit.code && match.name === unit.name.trim());
  const unitRecordIds = new Set((activeUnit?.overlaps || []).map(match => match.id));
  const codeCounts = new Map();
  for (const { code } of dataset.matches) codeCounts.set(code, (codeCounts.get(code) || 0) + 1);
  for (const { code, name, overlaps: matches } of dataset.matches) {
    if (scope === 'unit' && (code !== unit.code || name !== unit.name.trim())) continue;
    const segment = codeCounts.get(code) > 1 ? name.match(/ช่วง(?:ที่)?\s*\d+/u)?.[0] : '';
    const label = [code, segment].filter(Boolean).join(' ');
    for (const { id, overlap } of matches) {
      if (!overlaps.has(id)) overlaps.set(id, []);
      overlaps.get(id).push({ label, overlap });
    }
  }
  const records = scope === 'all' ? dataset.records : dataset.records.filter(row => overlaps.has(row.id));
  const coverage = { all: 'ทั้งสายตามไฟล์ต้นทาง', local: 'ที่ซ้อนกับหน่วยของสายนี้ในพื้นที่', unit: `ที่ซ้อนกับหน่วย ${unit.code}` };
  const complete = records.filter(row => row.left != null && row.right != null && row.laneWidth > 0 && row.lanes > 0).length;
  const drr = dataset.provider === 'drr';
  const provenance = drr ? 'โหลดจากกรมทางหลวงชนบทออนไลน์'
    : dataset.fetchedAt ? 'โหลดจากกรมทางหลวงออนไลน์' : 'สำเนาข้อมูลถนนรายช่วงจากกรมทางหลวงในเครื่อง';
  const surfaceMatched = drr ? records.filter(row => row.surface).length : 0;
  $('#doh-route-status').textContent = drr
    ? `${provenance} · ${records.length} ระเบียน ${coverage[scope]} · ${surfaceMatched ? `เทียบชนิดผิวทางจาก CSV ทช. แล้ว ${surfaceMatched} ระเบียน` : 'ยังไม่มีข้อมูลชนิดผิวทาง ทช. (กดโหลด “ผิวทาง ทช. (ราย กม.)” ได้)'}`
    : `${provenance} · ${records.length} ระเบียน ${coverage[scope]} · มีตัวเลขเขตทางและผิวจราจรครบ ${complete} ระเบียน`;
  $('#doh-selected-unit').textContent = `หน่วยที่เลือก ${unit.code} · ${unit.name}${unitRecordIds.size ? ` · ${unitRecordIds.size} แถวที่ซ้อนกับหน่วย` : ' · ยังไม่มีระเบียนที่ซ้อนกับหน่วย'}`;
  const source = $('#doh-route-source');
  const dohHref = safeHttpUrl(dataset.source.catalogUrl || dataset.source.url);
  if (dohHref) source.href = dohHref;
  else source.removeAttribute('href');
  source.textContent = dataset.source.title;
  $('#doh-route-width-note').textContent = drr
    ? 'ทช. แสดง lane_width ตามฟิลด์ที่เผยแพร่ (ในพจนานุกรมเรียกว่าความกว้างเลน แต่ค่าจริงหลายสายเป็นความกว้างรวม เช่น 7 ม. สำหรับ 2 ช่อง จึงไม่คูณจำนวนช่อง) และบริการสาธารณะไม่มีความกว้างเขตทาง (อยู่ใน DRR WEB ROW เฉพาะเจ้าหน้าที่)'
    : 'ผิวจราจรรวมคิดจากความกว้างต่อช่อง × จำนวนช่อง เครื่องหมาย — หมายถึงต้นทางไม่ได้ระบุค่า';
  $('#doh-route-coverage').hidden = unit.code !== 'ST001.1' || route !== '23' || Boolean(dataset.fetchedAt);
  const format = value => value == null ? '—' : Number(value.toFixed(2)).toLocaleString('th-TH');
  fillRows('#doh-route-rows', records.map(record => {
    const rightOfWay = record.left != null && record.right != null ? record.left + record.right : null;
    const carriageway = record.laneWidth > 0 && record.lanes > 0 ? record.laneWidth * record.lanes : null;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary small';
    button.textContent = `ดูบนแผนที่ · รหัสระเบียน GID ${record.gid}`;
    button.disabled = !record.lines.length;
    button.onclick = () => showDohRecord(record);
    const actions = document.createElement('div');
    const activeUnitMark = document.createElement('span');
    activeUnitMark.className = 'selected-unit-mark';
    activeUnitMark.textContent = 'ซ้อนกับหน่วยที่เลือก';
    activeUnitMark.hidden = !unitRecordIds.has(record.id);
    const mapMark = document.createElement('span');
    mapMark.className = 'shown-map-mark';
    mapMark.textContent = 'กำลังดูบนแผนที่';
    mapMark.hidden = true;
    actions.append(button, activeUnitMark, mapMark);
    return [
      `${record.section} · ${record.name} · กม.${record.kmStart}–${record.kmEnd}`,
      [record.type, record.character, record.surface].filter(Boolean).join(' · '),
      drr ? 'ไม่เปิดสาธารณะ (ดูระวาง/DRR WEB ROW)' : [record.left, record.right, rightOfWay].map(format).join(' / '),
      drr ? `${format(record.lanes)} ช่อง · lane_width ${format(record.reportedWidth)} ม.`
        : `${format(record.lanes)} ช่อง / ${format(record.laneWidth)} ม. ต่อช่อง / ${format(carriageway)} ม. รวม`,
      (overlaps.get(record.id) || []).map(({ label, overlap }) => `${label} (${format(overlap)} ม.)`).join(' · '),
      actions
    ];
  }), 'ไม่มีระเบียนที่แนวซ้อนกับหน่วยที่เลือก');
  const rows = $('#doh-route-rows').rows;
  records.forEach((record, index) => {
    rows[index].dataset.recordId = String(record.id);
    rows[index].classList.toggle('matches-selected-unit', unitRecordIds.has(record.id));
  });
  highlightDohMapRecord();
}

async function updateDohTable(unit, route) {
  const status = $('#doh-route-status');
  if (!dohDatasets.has(route) && onlineDohResult?.route !== route) status.textContent = `กำลังเปิดข้อมูลถนนรายช่วงจากกรมทางหลวง ทล.${route}…`;
  try {
    await renderDohRecords(unit, route);
  } catch (error) {
    if (selected?.unit.id === unit.id && dohRoute === route) {
      status.textContent = `เปิดข้อมูล ทล.${route} ไม่สำเร็จ (${error.message}) ลองกดโหลดจากกรมทางหลวงออนไลน์`;
    }
  }
}

async function openDohTable(event) {
  event.preventDefault();
  if (!selected || !dohRoute) return;
  const request = selectionRequest;
  $('#doh-route').scrollIntoView({ block: 'start' });
  await updateDohTable(selected.unit, dohRoute);
  if (selectionRequest !== request) return;
  const row = $('#doh-route-rows tr.matches-selected-unit');
  if (!row) return;
  const table = $('#doh-route .route-table');
  const header = table.querySelector('thead');
  const offset = row.getBoundingClientRect().top - table.getBoundingClientRect().top - header.offsetHeight;
  table.scrollTop += offset;
}

$('#search').onsubmit = event => {
  event.preventDefault();
  run(() => loadUnits($('#query').value));
};
for (const sel of ['#filter-province', '#filter-branch', '#filter-status']) {
  if ($(sel)) $(sel).onchange = () => run(() => loadUnits($('#query').value));
}
if ($('#reference-province')) {
  $('#reference-province').onchange = () => loadProvinceReadiness($('#reference-province').value);
}
if ($('#next-pending-unit')) {
  $('#next-pending-unit').onclick = () => {
    const isPending = u => (u.alignment_status || 'pending') !== 'verified' || u.f1_status !== 'reviewed' || u.f2_status !== 'reviewed';
    const currentIdx = lastLoadedUnits.findIndex(u => u.id === selected?.unit?.id);
    const ordered = currentIdx >= 0
      ? [...lastLoadedUnits.slice(currentIdx + 1), ...lastLoadedUnits.slice(0, currentIdx)]
      : lastLoadedUnits;
    const next = ordered.find(isPending) || ordered[0];
    if (!next) { showStatus('ไม่พบหน่วยที่รอตรวจในรายการปัจจุบัน'); return; }
    switchToUnit(next.id);
  };
}

$('#units').onchange = () => {
  const id = $('#units').value;
  syncPageStateUrl(id);
  const request = ++selectionRequest;
  selected = null;
  trafficMapPoint = null;
  focusedLandUsePoi = null;
  $('#map-history').checked = false;
  $('#poi-results').open = false;
  $('#poi-fetch-status').textContent = '';
  $('#map-doh-segment').checked = false;
  dohRecord = null;
  dohRoute = null;
  onlineDohResult = null;
  $('#doh-online-status').textContent = '';
  $('#doh-route-status').textContent = '';
  $('#doh-route-rows').replaceChildren();
  mapZoomOffset = 0;
  mapPan = { x: 0, y: 0 };
  lastIframeSrc = '';
  $('#workspace').hidden = true;
  showStatus();
  if (id) run(async () => {
    const [data, zoningOverlay] = await Promise.all([
      api(unitUrl('unit', id)),
      api(`/api/zoning-overlay?${new URLSearchParams({ id })}`).catch(() => ({ type: 'FeatureCollection', features: [] }))
    ]);
    if (request === selectionRequest) {
      render({ ...data, zoningOverlay });
      if (pendingBulkMapOpen) {
        pendingBulkMapOpen = false;
        openBulkMapMode(true);
      }
      if ($('#map-parcels')?.checked) ensureParcelOverlay(selected);
      if ($('#map-ldd')?.checked) ensureLddOverlay(selected);
      pendingFocusMap = false;
      requestAnimationFrame(() => focusMapStage(true));
      const year = String(new Date().getFullYear() + 543);
      if (data.accessAssessment?.assessment_year !== year ||
          data.accessAssessment?.geometry_version !== data.unit.geometry_version) {
        $('#access-status').textContent = 'กำลังรวบรวมหลักฐานถนนที่มีในเครื่องสำหรับหน่วยนี้…';
        api('/api/access-assessment', { id, year }).then(result => {
          if (request === selectionRequest && selected?.unit.id === id) {
            selected.accessAssessment = result.assessment;
            renderAccess(result.assessment);
            renderCommitteeBrief(selected);
          }
        }).catch(error => {
          if (request === selectionRequest) $('#access-status').textContent = error.message === 'ไม่พบหน้านี้'
            ? 'เซิร์ฟเวอร์รุ่นเก่ายังเปิดค้างอยู่ กรุณาปิดแล้วเปิด Start-Road-Data.cmd ใหม่'
            : `รวบรวมไม่ได้ (${error.message})`;
        });
      }
      if (data.landUseAssessment?.assessment_year !== year ||
          data.landUseAssessment?.geometry_version !== data.unit.geometry_version) {
        $('#land-use-status').textContent = 'กำลังวิเคราะห์การใช้ประโยชน์ที่ดิน (ข้อ 2) อัตโนมัติ…';
        api('/api/land-use-assessment', { id, year }).then(result => {
          if (request === selectionRequest && selected?.unit.id === id) {
            selected.landUseAssessment = result.assessment;
            renderLandUse(result.assessment);
            renderCommitteeBrief(selected);
          }
        }).catch(error => {
          if (request === selectionRequest) $('#land-use-status').textContent = `วิเคราะห์ข้อ 2 อัตโนมัติไม่ได้ (${error.message})`;
        });
      }
      if (!data.zoning) {
        $('#zoning-status').textContent = 'กำลังซ้อนผังเมือง (ข้อ 6) อัตโนมัติ…';
        api('/api/zoning', { id }).then(result => {
          if (request === selectionRequest && selected?.unit.id === id) {
            selected.zoning = result.result;
            renderZoning(result.result);
            renderCommitteeBrief(selected);
            drawMap(selected);
          }
        }).catch(error => {
          if (request === selectionRequest) $('#zoning-status').textContent = `โหลดผังเมืองอัตโนมัติไม่ได้ (${error.message})`;
        });
      }
    }
  });
};

async function ensureLddOverlay(target) {
  const uid = target?.isOverviewOnly ? pinnedMapUnit?.id : target?.unit?.id;
  if (!uid || !$('#map-ldd')?.checked) return;
  if (target.lddOverlayLoaded && target.lddOverlayUnitId === uid) return;
  target.lddOverlayLoaded = true;
  target.lddOverlayUnitId = uid;
  try {
    const overlay = await api(`/api/ldd-overlay?${new URLSearchParams({ id: uid })}`);
    const curUid = selected?.isOverviewOnly ? pinnedMapUnit?.id : selected?.unit?.id;
    if (curUid === uid) {
      selected.lddOverlay = overlay;
      drawMap(selected);
    }
  } catch {
    if (selected?.lddOverlayUnitId === uid) selected.lddOverlayLoaded = false;
  }
}

async function ensureParcelOverlay(target) {
  if (!target?.unit?.id || !$('#map-parcels')?.checked) return;
  if (target.parcelOverlayLoaded) return;
  target.parcelOverlayLoaded = true;
  const uid = target.unit.id;
  try {
    const overlay = await api(`/api/parcel-overlay?${new URLSearchParams({ id: uid })}`);
    if (selected?.unit.id === uid) {
      selected.parcelOverlay = overlay;
      drawMap(selected);
    }
  } catch {
    if (selected?.unit.id === uid) selected.parcelOverlayLoaded = false;
  }
}

$('#map-bg-mode').onchange = () => { if (selected) drawMap(selected, true); };
$('#map-style-toggle').onclick = () => {
  const mode = $('#map-bg-mode');
  mode.value = mode.value === 'google_road' ? 'google_sat' : 'google_road';
  mode.dispatchEvent(new Event('change'));
};
$('#map-pan-pad').addEventListener('click', event => {
  const direction = event.target.closest('button[data-pan]')?.dataset.pan;
  if (!selected || !direction) return;
  if (direction === 'center') {
    mapPan = { x: 0, y: 0 };
  } else {
    const step = Math.min(mapStage.clientWidth, mapStage.clientHeight) / (4 * 256 * 2 ** drawnMapZoom);
    const delta = { up: [0, -step], down: [0, step], left: [-step, 0], right: [step, 0] }[direction];
    mapPan = { x: mapPan.x + delta[0], y: mapPan.y + delta[1] };
  }
  drawMap(selected);
});
$('#map-history').onchange = () => { if (selected) drawMap(selected); };
if ($('#map-ldd')) {
  $('#map-ldd').onchange = () => {
    if (!selected) return;
    if ($('#map-ldd').checked && !selected.lddOverlayLoaded) ensureLddOverlay(selected);
    else drawMap(selected);
  };
}
if ($('#map-parcels')) {
  $('#map-parcels').onchange = () => {
    if (!selected) return;
    if ($('#map-parcels').checked && !selected.parcelOverlayLoaded) ensureParcelOverlay(selected);
    else drawMap(selected);
  };
}
for (const selector of ['#map-adjacent-units', '#map-zoning', '#map-osm-roads', '#map-pois', '#map-land-use-pois', '#map-poi-labels']) $(selector).onchange = () => { if (selected) drawMap(selected); };
function hideMapTooltip() {
  const tip = $('#map-poi-tooltip');
  if (!tip) return;
  tip.hidden = true;
  tip.classList.remove('pinned');
  tip.replaceChildren();
}

function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function findUnitAtPointer(clientX, clientY) {
  if (!drawnUnitProject) return null;
  const rect = mapStage.getBoundingClientRect();
  const px = clientX - rect.left, py = clientY - rect.top;
  let best = null, bestDistance = Infinity;
  for (const unit of drawnUnitHitTargets) {
    const parts = unit.geometry?.type === 'Polygon' ? [unit.geometry.coordinates] : unit.geometry?.coordinates || [];
    let inside = false, nearest = Infinity;
    for (const part of parts) {
      for (const ring of part) {
        const points = ring.map(([lng, lat]) => drawnUnitProject(lng, lat));
        let ringInside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
          const [ax, ay] = points[j], [bx, by] = points[i];
          nearest = Math.min(nearest, distanceToSegment(px, py, ax, ay, bx, by));
          if ((ay > py) !== (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax) ringInside = !ringInside;
        }
        if (ringInside) inside = !inside;
      }
    }
    const distance = inside ? 0 : nearest;
    if (distance <= 9 && distance < bestDistance) { best = unit; bestDistance = distance; }
  }
  return best ? { ...best, x: px, y: py } : null;
}

function renderMapUnitTooltip(unit) {
  const tip = $('#map-poi-tooltip');
  const stage = $('#map-stage');
  if (!tip || !stage || !unit) return;
  const head = document.createElement('div');
  head.className = 'map-poi-tooltip-head';
  const badge = document.createElement('strong');
  badge.textContent = `${unit.code || unit.id} · ${unit.current ? 'หน่วยที่เลือก' : (selected?.isOverviewOnly ? 'หน่วยที่คลิกดู' : 'หน่วยข้างเคียง')}`;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'map-poi-tooltip-close';
  close.textContent = '×';
  close.title = 'ปิดข้อมูลหน่วยที่ดิน';
  close.setAttribute('aria-label', 'ปิดข้อมูลหน่วยที่ดิน');
  close.onclick = event => {
    event.stopPropagation();
    pinnedMapUnit = null;
    hideMapTooltip();
    if (selected?.isOverviewOnly) { renderUnitFactorCompareRow(null); renderUnitFieldPhotos([]); }
    if (selected) drawMap(selected);
  };
  head.append(badge, close);
  const name = document.createElement('div');
  name.textContent = `ชื่อหน่วยที่ดิน (STREET_NAME): ${String(unit.streetName || unit.name || '').trim() || 'ไม่พบข้อมูลต้นทาง'}`;
  if (selected?.isOverviewOnly && unit.id) {
    loadUnitFactorCompare(unit.id, false);
    if ($('#map-ldd')?.checked) {
      selected.lddOverlayLoaded = false;
      ensureLddOverlay(selected);
    }
  }
  const value = document.createElement('div');
  const numericValue = Number(unit.streetValue);
  value.textContent = `STREET_VALUE: ${unit.streetValue != null && String(unit.streetValue).trim() !== '' && Number.isFinite(numericValue) ? `${numericValue.toLocaleString('th-TH')} บาท/ตร.ว.` : 'ไม่พบข้อมูลต้นทาง'}`;

  const extraNodes = [];
  const confirmedSet = new Set(Array.isArray(unit.confirmed_factors) ? unit.confirmed_factors : []);
  const fieldSet = new Set(Array.isArray(unit.field_factors) ? unit.field_factors : []);
  const phCnt = Number(unit.field_photo_count || 0);
  const rdCnt = Number(unit.field_round_count || 0);
  if (confirmedSet.size || fieldSet.size || phCnt || rdCnt || unit.confirmed_count != null) {
    const chips = document.createElement('div');
    chips.style.cssText = 'display:flex;align-items:center;gap:3px;flex-wrap:wrap;margin-top:6px;';
    const lbl = document.createElement('span');
    lbl.style.cssText = 'font-size:11px;color:#475569;margin-right:2px;';
    lbl.textContent = '7 ปัจจัย:';
    chips.append(lbl);
    for (let f = 1; f <= 7; f++) {
      const chip = document.createElement('span');
      const isConf = confirmedSet.has(f);
      const isField = fieldSet.has(f);
      chip.textContent = String(f);
      chip.title = isConf ? `ข้อ ${f}: ยืนยันบน PC แล้ว` : isField ? `ข้อ ${f}: มือถือส่งมาแล้ว (รอตรวจรับ)` : `ข้อ ${f}: ยังไม่มีข้อมูล`;
      chip.style.cssText = `display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:5px;font-size:11px;font-weight:700;${
        isConf ? 'background:#16a34a;color:#fff;' : isField ? 'background:#2563eb;color:#fff;' : 'background:#e2e8f0;color:#64748b;'
      }`;
      chips.append(chip);
    }
    extraNodes.push(chips);
    const fieldLine = document.createElement('div');
    fieldLine.style.cssText = 'font-size:11.5px;margin-top:4px;color:#0f172a;';
    fieldLine.textContent = (phCnt || rdCnt)
      ? `📱 ผลมือถือ: ${rdCnt} รอบ · 📷 ภาพถ่าย: ${phCnt} ภาพ · ยืนยัน PC: ${Number(unit.confirmed_count || 0)}/7`
      : `ยังไม่ลงพื้นที่มือถือ · ยืนยัน PC: ${Number(unit.confirmed_count || 0)}/7`;
    extraNodes.push(fieldLine);
  }

  tip.replaceChildren(head, name, value, ...extraNodes);
  tip.classList.add('pinned');
  tip.hidden = false;
  const tipW = tip.offsetWidth || 260, tipH = tip.offsetHeight || 110;
  tip.style.left = `${Math.max(8, Math.min(stage.clientWidth - tipW - 8, unit.x + 12))}px`;
  tip.style.top = `${unit.y + tipH + 14 > stage.clientHeight ? Math.max(8, unit.y - tipH - 12) : Math.max(8, unit.y + 12)}px`;
}

function renderMapTooltip(target, pinned = false) {
  const tip = $('#map-poi-tooltip');
  const stage = $('#map-stage');
  if (!tip || !stage || !target?.place) return;
  const place = target.place;
  const isF2 = target.kind === 'land_use';
  const { raw, tag, isRawTag, fallbackLabel } = poiRawNameParts(place, isF2);

  const head = document.createElement('div');
  head.className = 'map-poi-tooltip-head';
  const badgeGroup = document.createElement('span');
  badgeGroup.style.display = 'inline-flex';
  badgeGroup.style.flexWrap = 'wrap';
  badgeGroup.style.gap = '4px';
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = isF2 ? 'ข้อ 2 · 200 ม.' : (place.nearBoundary ? 'ข้อ 7 · ใกล้เส้นแบ่ง ±50 ม.' : 'ข้อ 7 · 2 กม.');
  const role = classifyFactor2Poi(place);
  const roleBadge = document.createElement('span');
  roleBadge.className = `poi-role-badge ${role.key}`;
  roleBadge.textContent = role.label;
  badgeGroup.append(badge, roleBadge);
  head.append(badgeGroup);
  if (pinned) {
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'map-poi-tooltip-close';
    closeBtn.textContent = '×';
    // Screen readers and touch users get no hover tooltip, so name the control explicitly.
    closeBtn.title = 'ปิดหน้าต่างข้อมูลจุดนี้';
    closeBtn.setAttribute('aria-label', 'ปิดหน้าต่างข้อมูลจุดนี้');
    closeBtn.onclick = event => {
      event.stopPropagation();
      pinnedMapPoi = null;
      hideMapTooltip();
      if (selected) drawMap(selected);
    };
    head.append(closeBtn);
  }

  const title = document.createElement('div');
  title.style.fontWeight = '700';
  title.style.marginTop = '4px';
  title.textContent = place.correction?.correctedName ? place.correction.correctedName : fallbackLabel;

  const tagDesc = tag ? (isF2 ? describeFactor2OsmTag(tag) : poiTypeLabel(place)) : 'สถานที่สำคัญ';
  const typeLine = document.createElement('div');
  typeLine.style.fontSize = '.77rem';
  typeLine.style.marginTop = '2px';
  typeLine.textContent = `ประเภท: ${tagDesc}${tag ? ` (${tag})` : ''} · หมวดข้อ 2: ${role.label}`;

  const orig = document.createElement('div');
  orig.className = 'muted';
  orig.style.fontSize = '.76rem';
  orig.textContent = `ชื่อเดิมใน OSM: ${isRawTag ? '(ไม่ระบุชื่อใน OSM)' : raw}`;

  const meta = document.createElement('div');
  meta.className = 'muted';
  meta.style.fontSize = '.76rem';
  const dist = Number(place.distance_m ?? place.distanceM ?? 0);
  meta.textContent = `ระยะจากหน่วย ~${Math.round(dist).toLocaleString('th-TH')} ม.`;
  const freshNode = osmFreshnessNode(place.osm_updated_at ?? place.osmUpdatedAt);

  tip.replaceChildren(head, title, typeLine, orig, meta);
  if (freshNode) tip.append(freshNode);

  if (pinned) {
    const actions = document.createElement('div');
    actions.className = 'map-poi-tooltip-actions';
    if (isF2) {
      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'secondary small';
      jumpBtn.textContent = place.correction ? 'แก้บันทึกในข้อ 2' : 'แก้ไข/ยืนยันชื่อจริงในข้อ 2';
      jumpBtn.onclick = event => {
        event.stopPropagation();
        const details = $('#land-use-poi-details');
        if (details) details.open = true;
        const row = place.osm_id ? $('#land-use-poi-browser')?.querySelector(`tr[data-osm-id="${CSS.escape(place.osm_id)}"]`) : null;
        if (row) {
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const editBtn = row.querySelector('button:last-of-type');
          if (editBtn && !row.nextElementSibling?.classList.contains('poi-edit-drawer')) editBtn.click();
        } else {
          details?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      };
      actions.append(jumpBtn);
    }
    const gLink = document.createElement('a');
    gLink.href = `https://www.google.com/maps/search/?api=1&query=${Number(place.lat).toFixed(6)},${Number(place.lng).toFixed(6)}`;
    gLink.target = '_blank';
    gLink.rel = 'noopener';
    gLink.textContent = 'ดูบน Google ↗';
    actions.append(gLink);
    tip.append(actions);
  } else {
    const hint = document.createElement('div');
    hint.className = 'muted';
    hint.style.fontSize = '.72rem';
    hint.style.marginTop = '4px';
    hint.textContent = 'คลิกที่จุดนี้เพื่อตรึงข้อมูล / แก้ไขชื่อจริง';
    tip.append(hint);
  }

  tip.classList.toggle('pinned', pinned);
  tip.hidden = false;
  const stageW = stage.clientWidth || 1000;
  const stageH = stage.clientHeight || 440;
  const tipW = tip.offsetWidth || 260;
  const tipH = tip.offsetHeight || 110;
  const left = Math.max(8, Math.min(stageW - tipW - 8, target.x + 12));
  const top = target.y + tipH + 14 > stageH ? Math.max(8, target.y - tipH - 12) : Math.max(8, target.y + 12);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function resetMapView() {
  mapZoomOffset = 0;
  mapPan = { x: 0, y: 0 };
  trafficMapPoint = null;
  focusedLandUsePoi = null;
  activeCrossSection = null;
  pinnedMapPoi = null;
  pinnedMapUnit = null;
  hideMapTooltip();
  if (selected) drawMap(selected, true);
}

function clampMapZoomOffset(data, nextOffset) {
  if (!data) return Math.max(-10, Math.min(12, nextOffset));
  const prev = mapZoomOffset;
  mapZoomOffset = 0;
  const base = computeMapView(data, mapStage.clientWidth, mapStage.clientHeight).zoom;
  mapZoomOffset = prev;
  return Math.max(9 - base, Math.min(maxMapZoom() - base, nextOffset));
}
$('#map-zoom-road').onchange = resetMapView;
$('#zoom-in').onclick = () => { mapZoomOffset = clampMapZoomOffset(selected, mapZoomOffset + 1); if (selected) drawMap(selected, true); };
$('#zoom-out').onclick = () => { mapZoomOffset = clampMapZoomOffset(selected, mapZoomOffset - 1); if (selected) drawMap(selected, true); };
$('#zoom-reset').onclick = () => {
  $('#map-doh-segment').checked = false;
  highlightDohMapRecord();
  resetMapView();
};
$('#map-doh-segment').onchange = () => {
  highlightDohMapRecord();
  resetMapView();
};
$('#map-spurs')?.addEventListener('change', () => {
  if (selected) drawMap(selected, false);
});
$('#open-doh-route').onclick = openDohTable;
$('#doh-route-scope').onchange = () => { if (selected && dohRoute) updateDohTable(selected.unit, dohRoute); };
async function loadOnlineRoad(event, provider) {
  event.preventDefault();
  if (!selected) return;
  const unit = selected.unit;
  const request = selectionRequest;
  const drr = provider === 'drr';
  const route = drr ? $('#drr-online-number').value.trim().replace(/\s+/g, '') : String(Number($('#doh-online-number').value));
  const agency = drr ? 'กรมทางหลวงชนบท' : 'กรมทางหลวง';
  const label = drr ? `ทช. ${route}` : `ทล.${route}`;
  const status = $('#doh-online-status');
  if (drr ? !/^[ก-ฮ]{1,4}\.[0-9]{4}$/u.test(route) : !/^[1-9][0-9]{0,3}$/.test(route)) {
    status.textContent = drr ? 'กรุณาระบุรหัส ทช. เช่น อบ.4005' : 'กรุณาระบุหมายเลขทางหลวงที่มากกว่า 0';
    return;
  }
  const buttons = [$('#doh-online-load'), $('#drr-online-load')];
  for (const button of buttons) button.disabled = true;
  status.textContent = `กำลังโหลด ${label} จาก${agency}…`;
  try {
    const url = drr ? '/api/drr-route/online' : `/api/doh-route-${route}/online`;
    const params = new URLSearchParams({ id: unit.id, route });
    const dataset = await api(`${url}?${params}`);
    if (selectionRequest !== request) return;
    onlineDohResult = { route, dataset };
    if (dohRecord) {
      dohRecord = null;
      $('#map-doh-control').hidden = true;
      $('#map-doh-segment').checked = false;
      resetMapView();
    }
    dohRoute = route;
    configureDohTable();
    $('#doh-route-scope').value = dataset.matches.some(match => match.overlaps.length) ? 'local' : 'all';
    await renderDohRecords(unit, route);
    status.textContent = dataset.matches.some(match => match.code === unit.code && match.name === unit.name.trim() && match.overlaps.length)
      ? `โหลดข้อมูลออนไลน์แล้ว ${dataset.records.length} ระเบียน`
      : `โหลดข้อมูลออนไลน์แล้ว ${dataset.records.length} ระเบียน · ยังไม่พบช่วงที่ซ้อนกับหน่วยที่เลือก`;
    $('#doh-route').scrollIntoView({ block: 'start' });
  } catch (error) {
    if (selectionRequest === request) status.textContent = `โหลดข้อมูลออนไลน์ไม่สำเร็จ (${error.message})`;
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}
$('#doh-online-form').onsubmit = event => loadOnlineRoad(event, 'doh');
$('#drr-online-form').onsubmit = event => loadOnlineRoad(event, 'drr');
$('#local-road-search').onsubmit = () => {
  const place = $('#local-road-area').value.trim();
  const name = selected?.unit.name.split('ช่วงที่')[0].trim() || '';
  $('#local-road-query').value = `${name} ${place} ทะเบียนทางหลวงท้องถิ่น ความกว้างผิวจราจร site:go.th`;
};
$('#show-doh-segment').onclick = () => run(async () => {
  const unitId = selected?.unit.id;
  const dataset = await loadDohDataset('23');
  if (selected?.unit.id === unitId) showDohRecord(dataset.records.find(record => record.gid === 135990));
});
$('#google-bg').addEventListener('load', () => $('#map-stage').classList.remove('loading'));
const mapStage = $('#map-stage');
let dragStart = null;
let marqueeStart = null;
let wheelDelta = 0;

function previewMapPan(dx = 0, dy = 0) {
  const offset = dx || dy ? `translate3d(${dx}px, ${dy}px, 0)` : '';
  const scalePart = drawnGoogleScale > 1 ? `scale(${drawnGoogleScale})` : '';
  $('#google-bg').style.transform = [offset, scalePart].filter(Boolean).join(' ');
  $('#map').style.transform = offset;
}

function segmentIntersectsBox(ax, ay, bx, by, minX, minY, maxX, maxY) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const checks = [[-dx, ax - minX], [dx, maxX - ax], [-dy, ay - minY], [dy, maxY - ay]];
  for (const [p, q] of checks) {
    if (p === 0) { if (q < 0) return false; }
    else {
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return t0 <= t1;
}

function findUnitsInBox(minX, minY, maxX, maxY) {
  if (!drawnUnitProject) return [];
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const hits = [];
  for (const unit of drawnUnitHitTargets) {
    const parts = unit.geometry?.type === 'Polygon' ? [unit.geometry.coordinates] : unit.geometry?.coordinates || [];
    let matched = false;
    let centerInside = false;
    for (const part of parts) {
      for (const ring of part) {
        const points = ring.map(([lng, lat]) => drawnUnitProject(lng, lat));
        let ringInside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
          const [ax, ay] = points[j], [bx, by] = points[i];
          if ((ax >= minX && ax <= maxX && ay >= minY && ay <= maxY)
            || segmentIntersectsBox(ax, ay, bx, by, minX, minY, maxX, maxY)) {
            matched = true;
            break;
          }
          if ((ay > cy) !== (by > cy) && cx < (bx - ax) * (cy - ay) / (by - ay) + ax) ringInside = !ringInside;
        }
        if (matched) break;
        if (ringInside) centerInside = !centerInside;
      }
      if (matched) break;
    }
    if (matched || centerInside) hits.push(unit);
  }
  return hits;
}

mapStage.addEventListener('wheel', event => {
  if (!selected || event.target.closest('#map-toolbar, #map-poi-tooltip, #map-style-toggle, #map-pan-pad, #bulk-floating-box')) return;
  event.preventDefault();
  const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? mapStage.clientHeight : 1);
  wheelDelta += pixels;
  const steps = Math.min(4, Math.floor(Math.abs(wheelDelta) / 80));
  if (!steps) return;
  const direction = Math.sign(wheelDelta);
  wheelDelta -= direction * steps * 80;
  const oldZoom = drawnMapZoom;
  const nextOffset = clampMapZoomOffset(selected, mapZoomOffset - direction * steps);
  if (nextOffset === mapZoomOffset) { wheelDelta = 0; return; }
  mapZoomOffset = nextOffset;
  hideMapTooltip();
  const newZoom = computeMapView(selected, mapStage.clientWidth, mapStage.clientHeight).zoom;
  if (newZoom === oldZoom) return;
  const rect = mapStage.getBoundingClientRect();
  const dx = event.clientX - rect.left - rect.width / 2;
  const dy = event.clientY - rect.top - rect.height / 2;
  const shift = 1 / (256 * 2 ** oldZoom) - 1 / (256 * 2 ** newZoom);
  mapPan = { x: mapPan.x + dx * shift, y: mapPan.y + dy * shift };
  drawMap(selected);
}, { passive: false });
function findPoiAtPointer(clientX, clientY) {
  if (!drawnPoiHitTargets.length) return null;
  const rect = mapStage.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  for (let i = drawnPoiHitTargets.length - 1; i >= 0; i -= 1) {
    const t = drawnPoiHitTargets[i];
    if (Math.hypot(px - t.x, py - t.y) <= Math.max(11, t.r + 5)) return t;
  }
  return null;
}
function measureDistanceMeters(a, b) {
  if (!a || !b) return 0;
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s1 = Math.sin(dLat / 2);
  const s2 = Math.sin(dLng / 2);
  const h = s1 * s1 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * s2 * s2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function renderMeasureBar() {
  const bar = $('#map-measure-bar');
  if (!bar) return;
  if (!measureMode && !measurePoints.length) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  if (measurePoints.length === 0) {
    bar.innerHTML = '<span>📏 <strong>โหมดวัดระยะ</strong> · คลิกจุดที่ 1 (ขอบถนนด้านที่ 1)</span><button type="button" class="measure-bar-btn" data-measure-act="close">ปิด</button>';
    return;
  }
  if (measurePoints.length === 1) {
    const live = measureHoverPoint ? `${measureDistanceMeters(measurePoints[0], measureHoverPoint).toFixed(1)} ม.` : '…';
    bar.innerHTML = `<span>📏 คลิกจุดที่ 2 (ขอบถนนอีกฝั่ง) · ระยะปัจจุบัน <strong>${live}</strong></span><button type="button" class="measure-bar-btn" data-measure-act="clear">เริ่มใหม่</button><button type="button" class="measure-bar-btn" data-measure-act="close">ปิด</button>`;
    return;
  }
  const distM = Number(measureDistanceMeters(measurePoints[0], measurePoints[1]).toFixed(1));
  const f4Txt = bulkF4ScoreText(distM);
  const f5Txt = bulkF5ScoreText(distM);
  const canFillUnit = Boolean(!$('#unit-factor-compare')?.hidden && $('#unit-factor-compare')?.querySelector('input[name="f4WidthM"]'));
  bar.innerHTML = `<span>📏 วัดได้ <strong>${distM} ม.</strong> · ข้อ 4: <em>${escHtml(f4Txt)}</em> · ข้อ 5: <em>${escHtml(f5Txt)}</em></span>`
    + (canFillUnit ? `<button type="button" class="measure-bar-btn is-primary" data-measure-act="fill-f4" data-val="${distM}">ใส่ข้อ 4</button><button type="button" class="measure-bar-btn is-primary" data-measure-act="fill-f5" data-val="${distM}">ใส่ข้อ 5</button>` : '')
    + `<button type="button" class="measure-bar-btn" data-measure-act="clear">วัดใหม่</button><button type="button" class="measure-bar-btn" data-measure-act="close">ปิด</button>`;
}

  if ($('#map-measure-toggle')) {
    const setMeasureMode = enabled => {
      measureMode = Boolean(enabled);
      if (measureMode && streetViewPickMode) {
        streetViewPickMode = false;
        document.body.classList.remove('streetview-pick-active');
        const svBtn = $('#map-streetview-toggle');
        if (svBtn) { svBtn.setAttribute('aria-pressed', 'false'); svBtn.textContent = '🚶 Street View'; }
      }
      if (!measureMode) { measurePoints = []; measureHoverPoint = null; }
      document.body.classList.toggle('measure-mode-active', measureMode);
      const btn = $('#map-measure-toggle');
      if (btn) {
        btn.setAttribute('aria-pressed', String(measureMode));
        btn.textContent = measureMode ? '📏 กำลังวัดระยะ…' : '📏 วัดระยะ';
      }
      renderMeasureBar();
      if (selected) drawMap(selected);
    };
    $('#map-measure-toggle').onclick = () => setMeasureMode(!measureMode);
    $('#map-measure-bar')?.addEventListener('click', event => {
      const btn = event.target.closest('[data-measure-act]');
      if (!btn) return;
      const act = btn.dataset.measureAct;
      if (act === 'close') { setMeasureMode(false); return; }
      if (act === 'clear') { measurePoints = []; measureHoverPoint = null; renderMeasureBar(); if (selected) drawMap(selected); return; }
      if (act === 'fill-f4' || act === 'fill-f5') {
        const val = btn.dataset.val;
        const fieldName = act === 'fill-f4' ? 'f4WidthM' : 'f5RowM';
        const srcField = act === 'fill-f4' ? 'f4Source' : 'f5Source';
        const srcTag = act === 'fill-f4' ? 'f4' : 'f5';
        const input = $('#unit-factor-compare')?.querySelector(`input[name="${fieldName}"]`);
        if (input) {
          input.value = val;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const srcIn = $('#unit-factor-compare')?.querySelector(`input[name="${srcField}"]`);
          const srcSpan = $('#unit-factor-compare')?.querySelector(`[data-uc-src="${srcTag}"]`);
          if (srcIn) srcIn.value = 'วัดจากภาพดาวเทียมบนแผนที่';
          if (srcSpan) srcSpan.textContent = 'วัดจากภาพดาวเทียมบนแผนที่';
          input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    });
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape' && measureMode) setMeasureMode(false);
    });
  }

  if ($('#map-streetview-toggle')) {
    const setStreetViewPick = enabled => {
      streetViewPickMode = Boolean(enabled);
      if (streetViewPickMode && measureMode) {
        measureMode = false;
        measurePoints = [];
        measureHoverPoint = null;
        document.body.classList.remove('measure-mode-active');
        const mBtn = $('#map-measure-toggle');
        if (mBtn) { mBtn.setAttribute('aria-pressed', 'false'); mBtn.textContent = '📏 วัดระยะ'; }
        renderMeasureBar();
      }
      document.body.classList.toggle('streetview-pick-active', streetViewPickMode);
      const btn = $('#map-streetview-toggle');
      if (btn) {
        btn.setAttribute('aria-pressed', String(streetViewPickMode));
        btn.textContent = streetViewPickMode ? '🚶 คลิกจุดบนแผนที่…' : '🚶 Street View';
      }
    };
    $('#map-streetview-toggle').onclick = () => setStreetViewPick(!streetViewPickMode);
  }

  let lastSyncedSvAt = 0;
  let svPollBusy = false;
  setInterval(async () => {
    if (svPollBusy || !selected || document.visibilityState !== 'visible') return;
    svPollBusy = true;
    try {
      const res = await fetch('/api/streetview-pos');
      if (res.ok) {
        const data = await res.json();
        const pos = data?.pos;
        if (pos && pos.updatedAt && pos.updatedAt > lastSyncedSvAt && Number.isFinite(pos.lat) && Number.isFinite(pos.lng)) {
          lastSyncedSvAt = pos.updatedAt;
          streetViewPin = { lng: pos.lng, lat: pos.lat, heading: pos.heading ?? null };
          if (selected) drawMap(selected);
        }
      }
    } catch {}
    svPollBusy = false;
  }, 450);

  function openStreetViewAt(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    streetViewPin = { lng, lat };
    const url = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(6)},${lng.toFixed(6)}`;
    try {
      if (streetViewWindow && !streetViewWindow.closed) {
        streetViewWindow.location.href = url;
        streetViewWindow.focus();
      } else {
        streetViewWindow = window.open(url, 'road-street-view', 'width=920,height=700,resizable=yes,scrollbars=yes');
      }
    } catch {
      streetViewWindow = window.open(url, 'road-street-view', 'width=920,height=700,resizable=yes,scrollbars=yes');
    }
    if (selected) drawMap(selected);
    const info = $('#map-coord-info');
    if (info) info.textContent = `🚶 เปิด Street View ที่พิกัด ${lat.toFixed(6)}, ${lng.toFixed(6)} (คลิกขวาจุดอื่นบนแผนที่เพื่อย้ายมุมมองได้เลย)`;
  }
  $('#open-google-streetview').addEventListener('click', event => {
    event.preventDefault();
    const link = event.currentTarget;
    const position = /viewpoint=([\d.-]+),([\d.-]+)/.exec(link.href);
    if (position) openStreetViewAt(Number(position[1]), Number(position[2]));
  });

  mapStage.addEventListener('contextmenu', event => {
    if (!selected || !drawnMapUnproject || event.target.closest('#map-toolbar, #map-poi-tooltip, #map-measure-bar, #map-style-toggle, #map-pan-pad, #bulk-floating-box')) return;
    event.preventDefault();
    const rect = mapStage.getBoundingClientRect();
    const [lng, lat] = drawnMapUnproject(event.clientX - rect.left, event.clientY - rect.top);
    openStreetViewAt(lat, lng);
  });

  mapStage.addEventListener('pointerdown', event => {
  if (!selected || !event.isPrimary || event.button !== 0 || event.target.closest('button, a, #map-poi-tooltip, #map-measure-bar, #bulk-floating-box')) return;
  event.preventDefault();
  if (measureMode && drawnMapUnproject) {
    const rect = mapStage.getBoundingClientRect();
    const [lng, lat] = drawnMapUnproject(event.clientX - rect.left, event.clientY - rect.top);
    if (measurePoints.length >= 2) {
      measurePoints = [{ lng, lat }];
    } else {
      measurePoints.push({ lng, lat });
    }
    measureHoverPoint = null;
    renderMeasureBar();
    drawMap(selected);
    return;
  }
  if (streetViewPickMode && drawnMapUnproject) {
    const rect = mapStage.getBoundingClientRect();
    const [lng, lat] = drawnMapUnproject(event.clientX - rect.left, event.clientY - rect.top);
    openStreetViewAt(lat, lng);
    return;
  }
  const isDeselect = Boolean(event.ctrlKey || event.metaKey);
  if (bulkMode && (bulkBoxSelectMode || event.shiftKey || isDeselect)) {
    const rect = mapStage.getBoundingClientRect();
    marqueeStart = {
      id: event.pointerId,
      mode: isDeselect ? 'remove' : (event.shiftKey ? 'add' : 'toggle'),
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      clientX: event.clientX,
      clientY: event.clientY,
      rect
    };
    const box = $('#bulk-marquee-box');
    if (box) {
      box.hidden = false;
      box.classList.toggle('is-deselect', isDeselect);
      box.style.left = `${marqueeStart.x}px`;
      box.style.top = `${marqueeStart.y}px`;
      box.style.width = '0px';
      box.style.height = '0px';
    }
    mapStage.setPointerCapture(event.pointerId);
    return;
  }
  dragStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
  mapStage.setPointerCapture(event.pointerId);
});
mapStage.addEventListener('pointermove', event => {
  if (dragStart && dragStart.id === event.pointerId) {
    previewMapPan(event.clientX - dragStart.x, event.clientY - dragStart.y);
    return;
  }
  if (marqueeStart && marqueeStart.id === event.pointerId) {
    const cx = Math.max(0, Math.min(marqueeStart.rect.width, event.clientX - marqueeStart.rect.left));
    const cy = Math.max(0, Math.min(marqueeStart.rect.height, event.clientY - marqueeStart.rect.top));
    const minX = Math.min(marqueeStart.x, cx);
    const minY = Math.min(marqueeStart.y, cy);
    const box = $('#bulk-marquee-box');
    if (box) {
      box.style.left = `${minX}px`;
      box.style.top = `${minY}px`;
      box.style.width = `${Math.abs(cx - marqueeStart.x)}px`;
      box.style.height = `${Math.abs(cy - marqueeStart.y)}px`;
    }
    return;
  }
  if (!selected || dragStart) return;
  if (measureMode && measurePoints.length === 1 && drawnMapUnproject) {
    const rect = mapStage.getBoundingClientRect();
    const [lng, lat] = drawnMapUnproject(event.clientX - rect.left, event.clientY - rect.top);
    measureHoverPoint = { lng, lat };
    renderMeasureBar();
    drawMap(selected);
    return;
  }
  if (event.target.closest('#map-toolbar, #map-poi-tooltip, #map-measure-bar, #map-style-toggle, #map-pan-pad, #bulk-floating-box')) {
    mapStage.classList.remove('has-poi-hover');
    return;
  }
  if (bulkMode) {
    const unitHit = findUnitAtPointer(event.clientX, event.clientY);
    mapStage.classList.toggle('has-poi-hover', Boolean(unitHit));
    if (unitHit) {
      const tip = $('#map-poi-tooltip');
      if (tip) {
        const cCount = Number(unitHit.confirmed_count || 0);
        const chosen = bulkSelected.has(unitHit.id);
        const statusBadge = cCount >= 7
          ? '<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#dcfce7;color:#166534;font-weight:700;font-size:.72rem;">✓ ยืนยันครบ 7/7</span>'
          : cCount > 0
            ? `<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#e0f2fe;color:#075985;font-weight:700;font-size:.72rem;">ยืนยันแล้ว ${cCount}/7</span>`
            : '<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#fef9c3;color:#854d0e;font-weight:700;font-size:.72rem;">ยังไม่ยืนยัน (0/7)</span>';
        const chosenBadge = chosen
          ? ' <span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#fae8ff;color:#86198f;font-weight:700;font-size:.72rem;">🟣 กำลังเลือกอยู่</span>'
          : '';
        tip.classList.remove('pinned');
        tip.innerHTML = `<div style="font-weight:700;color:#0f172a;">${escHtml(unitHit.code || unitHit.id)} · ${escHtml(unitHit.name || '')}</div><div style="margin-top:4px;">${statusBadge}${chosenBadge}</div>`;
        tip.hidden = false;
        const stageW = mapStage.clientWidth || 1000;
        const stageH = mapStage.clientHeight || 440;
        const tipW = tip.offsetWidth || 240;
        const tipH = tip.offsetHeight || 56;
        const left = Math.max(8, Math.min(stageW - tipW - 8, unitHit.x + 14));
        const top = unitHit.y + tipH + 14 > stageH ? Math.max(8, unitHit.y - tipH - 12) : Math.max(8, unitHit.y + 14);
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
      }
    } else {
      hideMapTooltip();
    }
    return;
  }
  const hit = findPoiAtPointer(event.clientX, event.clientY);
  mapStage.classList.toggle('has-poi-hover', Boolean(hit));
  if (pinnedMapPoi || pinnedMapUnit) return;
  if (hit) renderMapTooltip(hit, false);
  else hideMapTooltip();
});
mapStage.addEventListener('pointerleave', () => {
  mapStage.classList.remove('has-poi-hover');
  if (!pinnedMapPoi && !pinnedMapUnit) hideMapTooltip();
});
mapStage.addEventListener('pointerup', event => {
  if (marqueeStart && marqueeStart.id === event.pointerId) {
    const start = marqueeStart;
    marqueeStart = null;
    const box = $('#bulk-marquee-box');
    if (box) { box.hidden = true; box.classList.remove('is-deselect'); }
    const cx = Math.max(0, Math.min(start.rect.width, event.clientX - start.rect.left));
    const cy = Math.max(0, Math.min(start.rect.height, event.clientY - start.rect.top));
    if (Math.hypot(cx - start.x, cy - start.y) < 7) {
      const unitHit = findUnitAtPointer(event.clientX, event.clientY);
      if (unitHit) {
        if (start.mode === 'remove') {
          if (bulkSelected.delete(unitHit.id)) {
            invalidateBulkPreview();
            renderBulkSelected();
            drawMap(selected);
          }
        } else if (start.mode === 'add') {
          addBulkUnits([unitHit]);
        } else if (bulkSelected.has(unitHit.id)) {
          bulkSelected.delete(unitHit.id);
          invalidateBulkPreview();
          renderBulkSelected();
          drawMap(selected);
        } else {
          addBulkUnits([unitHit]);
        }
      }
      return;
    }
    const minX = Math.min(start.x, cx), maxX = Math.max(start.x, cx);
    const minY = Math.min(start.y, cy), maxY = Math.max(start.y, cy);
    const hits = findUnitsInBox(minX, minY, maxX, maxY);
    const hint = $('#bulk-floating-hint');
    if (start.mode === 'remove') {
      let removed = 0;
      for (const unit of hits) {
        if (bulkSelected.delete(unit.id)) removed += 1;
      }
      if (removed) {
        invalidateBulkPreview();
        renderBulkSelected();
        drawMap(selected);
      }
      if (hint) {
        hint.textContent = removed
          ? `ยกเลิกเลือกออก -${removed.toLocaleString('th-TH')} หน่วย (เหลือ ${bulkSelected.size.toLocaleString('th-TH')} หน่วย)`
          : 'ไม่มีหน่วยที่เลือกไว้ในกรอบที่ลากครอบ';
      }
      return;
    }
    const added = addBulkUnits(hits);
    if (hint) {
      hint.textContent = hits.length
        ? (added ? `ลากครอบเพิ่ม +${added.toLocaleString('th-TH')} หน่วย (รวม ${bulkSelected.size.toLocaleString('th-TH')} หน่วย)` : `หน่วยในกรอบ (${hits.length}) ถูกเลือกไว้แล้วทั้งหมด`)
        : 'ไม่พบแนวถนนในกรอบที่ลากครอบ';
    }
    return;
  }
  if (!dragStart || dragStart.id !== event.pointerId) return;
  const dx = event.clientX - dragStart.x;
  const dy = event.clientY - dragStart.y;
  dragStart = null;
  previewMapPan();
  if (!selected) return;
  if (Math.hypot(dx, dy) < 7) {
    if (bulkMode) {
      const unitHit = findUnitAtPointer(event.clientX, event.clientY);
      if (unitHit) {
        if (bulkSelected.has(unitHit.id)) {
          bulkSelected.delete(unitHit.id);
          invalidateBulkPreview();
          renderBulkSelected();
          drawMap(selected);
        } else addBulkUnits([unitHit]);
      }
      return;
    }
    const hit = findPoiAtPointer(event.clientX, event.clientY);
    if (hit) {
      pinnedMapPoi = hit;
      pinnedMapUnit = null;
      if (hit.kind === 'land_use') focusedLandUsePoi = hit.place;
      drawMap(selected);
    } else {
      const unitHit = findUnitAtPointer(event.clientX, event.clientY);
      if (unitHit) {
        pinnedMapPoi = null;
        pinnedMapUnit = unitHit;
        drawMap(selected);
        renderMapUnitTooltip(unitHit);
        return;
      }
      pinnedMapPoi = null;
      pinnedMapUnit = null;
      hideMapTooltip();
      if (selected?.isOverviewOnly) { renderUnitFactorCompareRow(null); renderUnitFieldPhotos([]); }
      drawMap(selected);
    }
    return;
  }
  const worldSize = 256 * 2 ** drawnMapZoom;
  mapPan = { x: mapPan.x - dx / worldSize, y: mapPan.y - dy / worldSize };
  pinnedMapPoi = null;
  hideMapTooltip();
  drawMap(selected);
});
mapStage.addEventListener('lostpointercapture', () => {
  dragStart = null;
  previewMapPan();
  marqueeStart = null;
  const box = $('#bulk-marquee-box');
  if (box) box.hidden = true;
});
window.addEventListener('resize', () => { if (selected) drawMap(selected); });
if (typeof ResizeObserver !== 'undefined') {
  let lastStageW = 0;
  new ResizeObserver(entries => {
    const w = Math.round(entries[0]?.contentRect?.width || 0);
    if (w && w !== lastStageW) {
      lastStageW = w;
      if (selected) drawMap(selected);
    }
  }).observe(mapStage);
  const navBar = $('.section-links');
  if (navBar) {
    new ResizeObserver(() => {
      document.documentElement.style.setProperty('--nav-sticky-h', `${Math.ceil(navBar.getBoundingClientRect().height)}px`);
    }).observe(navBar);
  }
}
if ($('#toggle-split-map')) {
  $('#toggle-split-map').onclick = () => applySplitMapMode(!document.body.classList.contains('split-map-active'));
}
applySplitMapMode((() => {
  try { return localStorage.getItem(SPLIT_MAP_KEY) !== '0'; } catch { return true; }
})());
window.addEventListener('online', () => { if (selected) drawMap(selected, true); });
window.addEventListener('offline', () => { if (selected) drawMap(selected); });
$('#poi-ring-filter').onchange = () => { limit = 50; renderPlaces(); };
$('#poi-search').oninput = () => { limit = 50; renderPlaces(); };
$('#poi-boundary-only').onchange = () => { limit = 50; renderPlaces(); };

$('#boundary-file').onchange = event => run(async () => {
  const file = event.target.files[0];
  if (!file) return;
  const result = await api('/api/units', { source: file.name, data: JSON.parse((await file.text()).replace(/^\uFEFF/, '')) });
  $('#query').value = '';
  await loadUnits();
  await loadProvinces();
  showStatus(`นำเข้า ${result.added} หน่วย · มีข้อมูลเดิมแล้ว ${result.skipped} หน่วย — กดปุ่ม “⚡ วิเคราะห์ทั้ง 7 ปัจจัย ทุกหน่วย” เพื่อเริ่มวิเคราะห์ทีเดียวได้เลย`);
  event.target.value = '';
  if (result.added > 0) openScopeManager();
});

$('#reference-dataset-form').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  const file = form.elements.file.files[0];
  if (!file) return;
  run(async () => {
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const fields = Object.fromEntries(new FormData(form));
      const text = (await file.text()).replace(/^\uFEFF/, '');
      const lowerName = file.name.toLowerCase();
      const payload = lowerName.endsWith('.ndjson')
        ? { ...fields, ndjson: text }
        : lowerName.endsWith('.csv')
          ? { ...fields, csv: text }
          : { ...fields, data: JSON.parse(text) };
      const result = await api('/api/reference-datasets', payload);
      form.reset();
      await Promise.all([loadReferenceDatasets(), loadProvinceReadiness($('#reference-province')?.value || '')]);
      showStatus(result.unchanged
        ? `ชุดข้อมูลอ้างอิงไม่เปลี่ยน (${result.featureCount.toLocaleString('th-TH')} รายการ) ใช้สำเนาเดิมในเครื่อง`
        : `เก็บชุดข้อมูลอ้างอิงลงฐานข้อมูลในเครื่องแล้ว ${result.featureCount.toLocaleString('th-TH')} รายการแผนที่`);
    } finally { button.disabled = false; }
  });
};

$('#download-dpt-zoning').onclick = () => run(async () => {
  const button = $('#download-dpt-zoning');
  const status = $('#download-dpt-status');
  button.disabled = true;
  status.textContent = 'กำลังดาวน์โหลดผังเมืองจากกรมโยธาฯ และเก็บสำเนาในเครื่อง…';
  try {
    const result = await api('/api/reference-datasets/dpt-zoning', {
      id: selected?.unit.id,
      provinceCode: $('#reference-province')?.value || ''
    });
    await Promise.all([loadReferenceDatasets(), loadProvinceReadiness(result.provinceCode)]);
    status.textContent = `ตรวจผังเมืองจังหวัดรหัส ${result.provinceCode} แล้ว · ${result.saved.map(item => `${item.title} ${item.featureCount.toLocaleString('th-TH')} รายการแผนที่${item.unchanged ? ' (ไม่เปลี่ยน)' : ' (เก็บรุ่นใหม่ลงฐานข้อมูล)'}`).join(' · ')}`;
  } catch (error) { status.textContent = `ดาวน์โหลดไม่สำเร็จ (${error.message})`; }
  finally { button.disabled = false; }
});

$('#download-drr-support').onclick = () => run(async () => {
  const button = $('#download-drr-support');
  const status = $('#drr-support-status');
  button.disabled = true;
  status.textContent = 'กำลังตรวจจำนวนและโหลดโครงข่าย Class2 กับสะพาน ทช. เพื่อเก็บในเครื่อง…';
  try {
    const provinceCode = selected?.unit.province_code || $('#reference-province')?.value || '';
    const result = await api('/api/reference-datasets/drr-support', { provinceCode });
    await loadReferenceDatasets();
    if (selected) {
      const id = selected.unit.id;
      const refreshed = await api(`/api/unit?${new URLSearchParams({ id })}`);
      if (selected?.unit.id === id) render(refreshed);
    }
    status.textContent = `จังหวัด ${provinceCode}: ${result.saved.map(s => `${s.title} ${s.featureCount} ระเบียน${s.unchanged ? ' (ไม่เปลี่ยน)' : ' (เก็บแล้ว)'}`).join(' · ')}${result.warnings?.length ? ' · ' + result.warnings.join('; ') : ''}`;
  } catch (error) { status.textContent = `อัปเดตไม่สำเร็จ: ${error.message} · ยังใช้สำเนาเดิมที่เก็บไว้ได้`; }
  finally { button.disabled = false; }
});

$('#download-official-roads').onclick = () => run(async () => {
  const button = $('#download-official-roads');
  const status = $('#download-dpt-status');
  button.disabled = true;
  status.textContent = 'กำลังดาวน์โหลดชั้นถนน ทล./ทช. พร้อมโครงข่าย Class2 และรายละเอียดสะพาน…';
  try {
    const provinceCode = $('#reference-province')?.value || '';
    const result = await api('/api/reference-datasets/official-roads', {
      id: selected?.unit.id,
      provinceCode
    });
    await Promise.all([loadReferenceDatasets(), loadProvinceReadiness(provinceCode)]);
    if (selected) {
      const id = selected.unit.id;
      const refreshed = await api(`/api/unit?${new URLSearchParams({ id })}`);
      if (selected?.unit.id === id) render(refreshed);
    }
    const warnText = result.warnings?.length ? ` · หมายเหตุชั้นเสริม: ${result.warnings.join('; ')}` : '';
    status.textContent = `ตรวจชั้นถนนแล้ว · ${result.saved.map(item => `${item.title} ${item.featureCount.toLocaleString('th-TH')} รายการแผนที่${item.unchanged ? ' (ไม่เปลี่ยน)' : ' (เก็บรุ่นใหม่ลงฐานข้อมูล)'}`).join(' · ')}${warnText}`;
  } catch (error) { status.textContent = `ดาวน์โหลดชั้นถนนไม่สำเร็จ (${error.message})`; }
  finally { button.disabled = false; }
});

$('#download-drr-traffic').onclick = () => run(async () => {
  const button = $('#download-drr-traffic');
  const status = $('#download-dpt-status');
  button.disabled = true;
  status.textContent = 'กำลังดาวน์โหลด AADT รายสายทางจากกรมทางหลวงชนบท…';
  try {
    const result = await api('/api/reference-datasets/drr-traffic', {});
    await Promise.all([loadReferenceDatasets(), loadProvinceReadiness($('#reference-province')?.value || '')]);
    status.textContent = `จราจร ทช. ปีงบประมาณ ${result.dataYear} · ${result.recordCount.toLocaleString('th-TH')} ระเบียน${result.unchanged ? ' (ข้อมูลเดิม)' : ' (เก็บรุ่นใหม่แล้ว)'}`;
    if (selected) {
      const id = selected.unit.id;
      const current = await api('/api/access-assessment', { id, year: String(new Date().getFullYear() + 543) });
      if (selected?.unit.id === id) { selected.accessAssessment = current.assessment; renderAccess(current.assessment); }
    }
  } catch (error) { status.textContent = `ดาวน์โหลดจราจร ทช. ไม่สำเร็จ (${error.message})`; }
  finally { button.disabled = false; }
});

if ($('#download-drr-surface')) {
  $('#download-drr-surface').onclick = () => run(async () => {
    const button = $('#download-drr-surface');
    const status = $('#download-dpt-status');
    button.disabled = true;
    status.textContent = 'กำลังดาวน์โหลดชนิดผิวจราจรรายช่วง กม. จากกรมทางหลวงชนบท (dataportal)…';
    try {
      const result = await api('/api/reference-datasets/drr-surface', {});
      await Promise.all([loadReferenceDatasets(), loadProvinceReadiness($('#reference-province')?.value || '')]);
      status.textContent = `ชนิดผิวทาง ทช. ปีงบประมาณ ${result.dataYear} · ${result.recordCount.toLocaleString('th-TH')} ช่วง กม.${result.unchanged ? ' (ข้อมูลเดิม)' : ' (เก็บรุ่นใหม่แล้ว)'}`;
      if (selected) {
        const id = selected.unit.id;
        const current = await api('/api/access-assessment', { id, year: String(new Date().getFullYear() + 543) });
        if (selected?.unit.id === id) {
          selected.accessAssessment = current.assessment;
          const refreshed = await api(`/api/unit?id=${encodeURIComponent(id)}`);
          if (selected?.unit.id === id) {
            selected = refreshed;
            render(selected);
          }
        }
      }
    } catch (error) { status.textContent = `ดาวน์โหลดชนิดผิวทาง ทช. ไม่สำเร็จ (${error.message})`; }
    finally { button.disabled = false; }
  });
}

$('#download-doh-traffic').onclick = () => run(async () => {
  const button = $('#download-doh-traffic');
  const status = $('#download-dpt-status');
  button.disabled = true;
  status.textContent = 'กำลังดาวน์โหลด AADT รายจุดสำรวจจากกรมทางหลวง…';
  try {
    const result = await api('/api/reference-datasets/doh-traffic', {});
    await Promise.all([loadReferenceDatasets(), loadProvinceReadiness($('#reference-province')?.value || '')]);
    status.textContent = `จราจร ทล. ปี ${result.dataYear} · ${result.recordCount.toLocaleString('th-TH')} ระเบียน${result.unchanged ? ' (ข้อมูลเดิม)' : ' (เก็บรุ่นใหม่แล้ว)'}`;
    if (selected) {
      const id = selected.unit.id;
      const current = await api('/api/access-assessment', { id, year: String(new Date().getFullYear() + 543) });
      if (selected?.unit.id === id) { selected.accessAssessment = current.assessment; renderAccess(current.assessment); }
    }
  } catch (error) { status.textContent = `ดาวน์โหลดจราจร ทล. ไม่สำเร็จ (${error.message})`; }
  finally { button.disabled = false; }
});

$('#download-ldd-landuse').onclick = () => run(async () => {
  const button = $('#download-ldd-landuse');
  const status = $('#download-dpt-status');
  const provinceCode = $('#reference-province')?.value || '';
  if (!provinceCode) { status.textContent = 'กรุณาเลือกจังหวัดก่อนโหลด LDD'; return; }
  button.disabled = true;
  status.textContent = 'กำลังจัดเก็บชั้นการใช้ที่ดิน LDD ลงฐานข้อมูลในเครื่อง…';
  try {
    const result = await api('/api/reference-datasets/ldd-province', { provinceCode });
    await Promise.all([loadReferenceDatasets(), loadProvinceReadiness(provinceCode)]);
    status.textContent = `LDD จังหวัดรหัส ${provinceCode}: ${result.featureCount.toLocaleString('th-TH')} รายการแผนที่${result.unchanged ? ' (มีอยู่แล้ว)' : ' (เก็บลงเครื่องแล้ว)'} · ตรวจปีข้อมูลจากไฟล์ต้นทางก่อนใช้`;
  } catch (error) { status.textContent = `จัดเก็บ LDD ไม่สำเร็จ (${error.message})`; }
  finally { button.disabled = false; }
});

$('#update-all-reference').onclick = () => run(async () => {
  const button = $('#update-all-reference');
  const status = $('#download-dpt-status');
  const provinceCode = $('#reference-province').value;
  if (!provinceCode) {
    status.textContent = 'กรุณาเลือกจังหวัดก่อนโหลดข้อมูลอ้างอิง';
    return;
  }
  button.disabled = true;
  status.textContent = `กำลังอัปเดตข้อมูลอ้างอิงจังหวัดรหัส ${provinceCode}…`;
  try {
    const results = [];
    for (const [label, path] of [['ผังเมือง DPT', '/api/reference-datasets/dpt-zoning'],
      ['ถนน ทล./ทช.', '/api/reference-datasets/official-roads'],
      ['จราจร ทล. (AADT)', '/api/reference-datasets/doh-traffic'],
      ['จราจร ทช. (AADT)', '/api/reference-datasets/drr-traffic'],
      ['ผิวทาง ทช. (ราย กม.)', '/api/reference-datasets/drr-surface'],
      ['การใช้ที่ดิน LDD', '/api/reference-datasets/ldd-province']]) {
      status.textContent = `กำลังตรวจ ${label}…`;
      try { results.push({ label, value: await api(path, { provinceCode }) }); }
      catch (error) { results.push({ label, error: error.message }); }
    }
    await Promise.all([loadReferenceDatasets(), loadProvinceReadiness(provinceCode)]);
    const notes = results.map(item => item.skipped ? `${item.label}: ${item.skipped}` : item.error ? `${item.label}: ไม่สำเร็จ (${item.error})`
      : `${item.label}: ${item.value.recordCount ?? item.value.featureCount ?? item.value.saved?.reduce((sum, layer) => sum + layer.featureCount, 0) ?? 0} รายการ${item.value.unchanged || item.value.saved?.every(layer => layer.unchanged) ? ' (ไม่เปลี่ยน)' : ' (เก็บรุ่นแล้ว)'}`);
    const failed = results.filter(item => item.error || item.skipped);
    status.textContent = `จังหวัดรหัส ${provinceCode}: ${failed.length ? `ข้อมูลยังไม่ครบ ${failed.length} ชั้น กรุณาตรวจรายการที่ไม่สำเร็จก่อนใช้ผลวิเคราะห์` : 'โหลดข้อมูลอ้างอิงครบตามรายการที่ระบบดึงได้แล้ว'} · ${notes.join(' · ')} · ผลวิเคราะห์รายหน่วยยังต้องตรวจยืนยัน`;
  } catch (error) { status.textContent = `อัปเดตไม่ครบ (${error.message}) · ข้อมูลรุ่นก่อนยังอยู่ในเครื่อง`; }
  finally { button.disabled = false; }
});

$('#analyse-land-use').onclick = () => run(async () => {
  if (!selected) return;
  const id = selected.unit.id, button = $('#analyse-land-use');
  button.disabled = true;
  $('#land-use-status').textContent = 'กำลังเทียบ LDD กับแนวเขตหน่วย และรวมหลักฐาน…';
  try {
    const result = await api('/api/land-use-assessment', { id, year: String(new Date().getFullYear() + 543) });
    if (selected?.unit.id === id) {
      selected.landUseAssessment = result.assessment;
      selected.landUseNeedsRefresh = false;
      renderLandUse(result.assessment, false);
    }
  } catch (error) { $('#land-use-status').textContent = `วิเคราะห์ไม่ได้ (${error.message})`; }
  finally { button.disabled = false; }
});

$('#fetch-land-use-pois').onclick = () => run(async () => {
  if (!selected) return;
  const id = selected.unit.id, button = $('#fetch-land-use-pois');
  button.disabled = true;
  $('#land-use-poi-status').textContent = 'กำลังค้น POI ข้อ 2 ในระยะ 200 ม. จาก OpenStreetMap…';
  try {
    const result = await api('/api/land-use-pois', { id });
    if (selected?.unit.id === id) {
      render(result);
      $('#land-use-poi-status').textContent += ' · เก็บผลไว้ในเครื่องแล้ว';
    }
  } catch (error) {
    if (selected?.unit.id === id) $('#land-use-poi-status').textContent = `ค้น POI ข้อ 2 ไม่สำเร็จ (${error.message}) · ผลรอบก่อนยังอยู่`;
  } finally { button.disabled = false; }
});

$('#analyse-access').onclick = () => run(async () => {
  if (!selected) return;
  const id = selected.unit.id, button = $('#analyse-access');
  button.disabled = true;
  $('#access-status').textContent = 'กำลังเทียบแนวถนนทางการและ OSM กับขอบหน่วย…';
  try {
    const result = await api('/api/access-assessment', { id, year: String(new Date().getFullYear() + 543) });
    if (selected?.unit.id === id) {
      selected.accessAssessment = result.assessment;
      selected.accessNeedsRefresh = false;
      renderAccess(result.assessment, false);
    }
  } catch (error) { $('#access-status').textContent = error.message === 'ไม่พบหน้านี้'
    ? 'เซิร์ฟเวอร์รุ่นเก่ายังเปิดค้างอยู่ กรุณาปิดแล้วเปิด Start-Road-Data.cmd ใหม่'
    : `รวบรวมไม่ได้ (${error.message})`; }
  finally { button.disabled = false; }
});

function bindClearReview({ buttonSelector, endpoint, fieldKey, needsRefreshKey, renderFn, statusLabel }) {
  const button = $(buttonSelector);
  if (!button) return;
  button.onclick = () => run(async () => {
    if (!selected) return;
    const id = selected.unit.id;
    const year = selected[fieldKey]?.assessment_year || String(new Date().getFullYear() + 543);
    button.disabled = true;
    try {
      const result = await api(endpoint, { id, year, clearReview: true });
      if (selected?.unit.id === id) {
        selected[fieldKey] = result.assessment;
        renderFn(result.assessment, selected[needsRefreshKey]);
      }
      await loadUnits($('#query').value);
      showStatus(`ยกเลิกผลยืนยัน (${statusLabel}) กลับเป็นยังไม่ยืนยันแล้ว`);
    } finally { button.disabled = false; }
  });
}

if ($('#access-confirm-form')) {
  $('#access-confirm-form').onsubmit = event => {
    event.preventDefault();
    if (!selected) return;
    const id = selected.unit.id;
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    run(async () => {
      try {
        const result = await api('/api/access-assessment', {
          id,
          year: String(new Date().getFullYear() + 543),
          selectedType: $('#access-selected-type').value,
          reviewer: $('#access-reviewer').value,
          reason: $('#access-reason').value
        });
        if (selected?.unit.id === id) {
          selected.accessAssessment = result.assessment;
          renderAccess(result.assessment, selected.accessNeedsRefresh);
        }
        rememberReviewer($('#access-reviewer').value);
        await loadUnits($('#query').value);
        showStatus('บันทึกผลยืนยันผู้ตรวจ (ข้อ 1) แล้ว');
      } finally { button.disabled = false; }
    });
  };
}

bindClearReview({
  buttonSelector: '#access-clear-review',
  endpoint: '/api/access-assessment',
  fieldKey: 'accessAssessment',
  needsRefreshKey: 'accessNeedsRefresh',
  renderFn: renderAccess,
  statusLabel: 'ข้อ 1'
});

if ($('#land-use-confirm-form')) {
  $('#land-use-confirm-form').onsubmit = event => {
    event.preventDefault();
    if (!selected) return;
    const id = selected.unit.id;
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    run(async () => {
      try {
        const result = await api('/api/land-use-assessment', {
          id,
          year: String(new Date().getFullYear() + 543),
          selectedUse: $('#land-use-selected-use').value,
          reviewer: $('#land-use-reviewer').value,
          reason: $('#land-use-reason').value
        });
        if (selected?.unit.id === id) {
          selected.landUseAssessment = result.assessment;
          renderLandUse(result.assessment, selected.landUseNeedsRefresh);
        }
        rememberReviewer($('#land-use-reviewer').value);
        await loadUnits($('#query').value);
        showStatus('บันทึกผลยืนยันผู้ตรวจ (ข้อ 2) แล้ว');
      } finally { button.disabled = false; }
    });
  };
}

bindClearReview({
  buttonSelector: '#land-use-clear-review',
  endpoint: '/api/land-use-assessment',
  fieldKey: 'landUseAssessment',
  needsRefreshKey: 'landUseNeedsRefresh',
  renderFn: renderLandUse,
  statusLabel: 'ข้อ 2'
});

$('#alignment-form').onsubmit = event => {
  event.preventDefault();
  if (!selected) return;
  const id = selected.unit.id;
  run(async () => {
    const result = await api('/api/alignment', {
      id,
      status: $('#align-status').value,
      reviewer: $('#align-reviewer').value,
      source: $('#align-source').value,
      date: $('#align-date').value,
      note: $('#align-note').value
    });
    rememberReviewer($('#align-reviewer').value);
    if (selected?.unit.id === id) render(result);
    await loadUnits($('#query').value);
    showStatus('บันทึกผลตรวจแนวเขตแล้ว');
  });
};

$('#replace-geometry-file').onchange = event => run(async () => {
  const file = event.target.files[0];
  if (!file || !selected) return;
  const id = selected.unit.id;
  const raw = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  const geom = raw.type === 'FeatureCollection' ? raw.features?.[0]?.geometry
    : raw.type === 'Feature' ? raw.geometry : raw;
  const result = await api('/api/alignment', {
    id,
    status: $('#align-status').value === 'pending' ? 'verified' : $('#align-status').value,
    reviewer: $('#align-reviewer').value || 'ผู้ตรวจ GIS',
    source: $('#align-source').value || file.name,
    date: $('#align-date').value,
    note: $('#align-note').value || `อัปเดตแนวเขตจากไฟล์ ${file.name}`,
    geometry: geom
  });
  if (selected?.unit.id === id) render(result);
  await loadUnits($('#query').value);
  showStatus(`บันทึกแนวเขตเวอร์ชันใหม่ v${result.unit.geometry_version} แล้ว (กดดึงข้อมูลหรือนำเข้า POI เพื่อเทียบยอดกับแนวเดิม)`);
  event.target.value = '';
});

$('#official-poi-form').onsubmit = event => {
  event.preventDefault();
  if (!selected) return;
  const form = event.currentTarget;
  const fileInput = $('#official-poi-file');
  const file = fileInput.files[0];
  if (!file) return;
  const id = selected.unit.id;
  const button = form.querySelector('button');
  button.disabled = true;
  run(async () => {
    try {
      const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
      const fd = new FormData(form);
      const result = await api('/api/pois', {
        id,
        source: fd.get('source'),
        datasetVersion: fd.get('datasetVersion'),
        datasetDate: fd.get('datasetDate'),
        coverage: fd.get('coverage'),
        verified: fd.get('verified') === 'on',
        data
      });
      if (selected?.unit.id === id) render(result);
      fileInput.value = '';
      showStatus(`นำเข้าชุด POI ทางการแล้ว ${result.importStats.imported} จุด (คัดรายการซ้ำออก ${result.importStats.duplicatesSkipped} รายการ)`);
    } finally {
      button.disabled = false;
    }
  });
};

$('#fetch-osm').onclick = () => run(async () => {
  if (!selected) return;
  const id = selected.unit.id;
  const button = $('#fetch-osm');
  const status = $('#poi-fetch-status');
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = 'กำลังดึงข้อมูล…';
  status.textContent = 'กำลังค้นสถานที่สำคัญและข้อมูลถนนจาก OSM…';
  try {
    const result = await api('/api/osm', { id });
    if (selected?.unit.id !== id) return;
    $('#poi-ring-filter').value = '0';
    $('#poi-search').value = '';
    $('#poi-boundary-only').checked = false;
    render(result);
    $('#poi-results').open = true;
    status.textContent = `ค้นเสร็จ · พบสถานที่สำคัญ ${result.places.length} รายการ และถนน ${result.roads.length} รายการ`;
  } catch (error) {
    if (selected?.unit.id === id) {
      status.textContent = `ดึงข้อมูล OSM ไม่สำเร็จ (${error.message})`;
      if (selected.places.length) $('#poi-results').open = true;
    }
  } finally {
    button.textContent = originalLabel;
    button.disabled = false;
  }
});

$('#more').onclick = () => { limit += 50; renderPlaces(); };

$('#register').onsubmit = event => {
  event.preventDefault();
  if (!selected) return;
  const form = event.currentTarget;
  const id = selected.unit.id;
  const button = form.querySelector('button');
  button.disabled = true;
  run(async () => {
    try {
      const data = await api('/api/register', { id, rows: [Object.fromEntries(new FormData(form))] });
      if (selected?.unit.id === id) {
        delete form.dataset.unitId;
        render(data);
      }
      showStatus('บันทึกค่าจากเอกสารแล้ว');
    } finally {
      button.disabled = false;
    }
  });
};

$('#register-file').onchange = event => run(async () => {
  const file = event.target.files[0];
  if (!file || !selected) return;
  const id = selected.unit.id;
  const text = (await file.text()).replace(/^\uFEFF/, '');
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.geojson')) {
    const kind = lowerName.endsWith('.geojson') ? 'geojson' : 'csv';
    const data = await api('/api/register/import-file', { id, fileName: file.name, kind, text });
    if (selected?.unit.id === id) render(data);
    const stats = data.importStats || {};
    showStatus(`นำเข้าข้อมูลจาก ${file.name} แล้ว (${stats.insertedRows ?? 0} รายการ · จับคู่ ${stats.matchedUnits ?? 1} หน่วย)`);
  } else {
    const parsed = JSON.parse(text);
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed.records) ? parsed.records : Array.isArray(parsed.data) ? parsed.data : [];
    const data = await api('/api/register', { id, rows });
    if (selected?.unit.id === id) render(data);
    showStatus(`นำเข้าข้อมูลถนน ${rows.length} รายการแล้ว`);
  }
  event.target.value = '';
});

$('#copy-committee-brief').onclick = () => run(async () => {
  const brief = buildCommitteeBriefData(selected);
  if (!brief) return;
  const lines = [
    brief.header,
    '',
    ...brief.boxes.flatMap(box => [box.title, `  ${box.main}`, ...box.items.map(i => `  - ${i}`), ''])
  ];
  await navigator.clipboard.writeText(lines.join('\n'));
  showStatus('คัดลอกข้อความสรุปหลักฐานตอบกรรมการ (ข้อ 1–7) แล้ว');
});

$('#print-committee-brief').onclick = () => {
  $('#committee-brief-panel').open = true;
  window.print();
};

// --- Officer-Controlled Unit Exclusion Scope Manager (Click & Drag + Shift-Click) ---
const escScopeHtml = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const scopeState = {
  units: [],
  province: '',
  branch: '',
  filtered: [],
  checked: new Set(),
  tab: 'all',
  sortBy: 'code',
  sortDir: 'asc',
  dragging: false,
  dragValue: true,
  lastDragIdx: -1,
  lastAnchorIdx: -1
};

function currentScopeContext() {
  const filterProvince = $('#filter-province')?.value || '';
  const filterBranch = $('#filter-branch')?.value || '';
  if (filterBranch) return { province: filterProvince || filterBranch.slice(0, 2), branch: filterBranch };
  if (filterProvince) return { province: filterProvince, branch: '' };
  const gdbBranch = $('#gdb-branch')?.value || '';
  if (/^\d{8}$/.test(gdbBranch)) return { province: gdbBranch.slice(0, 2), branch: gdbBranch };
  const referenceProvince = $('#reference-province')?.value || '';
  if (referenceProvince) return { province: referenceProvince, branch: '' };
  const unit = selected?.unit;
  return { province: unit?.province_code || '', branch: unit?.branch_code || '' };
}

async function refreshScopeBadge() {
  const btn = $('#open-scope-manager');
  if (!btn) return;
  try {
    const { province, branch } = currentScopeContext();
    const params = new URLSearchParams();
    if (province) params.set('province', province);
    if (branch) params.set('branch', branch);
    const data = await api(`/api/unit-exclusions?${params}`);
    btn.textContent = `จัดการหน่วยที่ยกเว้น (${(data.excludedCount || 0).toLocaleString('th-TH')})`;
    btn.title = branch ? `เฉพาะสาขา ${branch}` : province ? `เฉพาะจังหวัดรหัส ${province}` : 'ทุกจังหวัด';
  } catch {}
}

function extractUnitPrefix(name = '') {
  const s = String(name || '').trim();
  if (!s) return '(ไม่มีชื่อ)';
  const known = ['ทางหลวงแผ่นดิน', 'ทางหลวงชนบท', 'ซอยทาง', 'ซอย ทาง', 'ลำห้วย', 'แม่น้ำ', 'หมู่บ้าน', 'ถนน', 'ซอย', 'ทาง', 'ห้วย', 'ลำ', 'คลอง', 'หนอง', 'บึง'];
  for (const k of known) {
    if (s.startsWith(k)) return k === 'ซอย ทาง' ? 'ซอยทาง' : k;
  }
  const m = s.match(/^([\u0E00-\u0E7F]{2,10})/);
  return m ? m[1] : 'อื่นๆ';
}

function renderScopePrefixChips() {
  const box = $('#scope-prefix-chips');
  if (!box) return;
  const counts = new Map();
  for (const u of scopeState.units) {
    const p = extractUnitPrefix(u.name);
    counts.set(p, (counts.get(p) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  box.innerHTML = '';
  for (const [prefix, cnt] of top) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'scope-chip';
    chip.textContent = `${prefix} (${cnt.toLocaleString('th-TH')})`;
    chip.addEventListener('click', () => {
      if ($('#scope-search')) $('#scope-search').value = prefix === 'ซอยทาง' ? 'ซอยทาง' : prefix;
      if ($('#scope-match-mode')) $('#scope-match-mode').value = 'starts';
      renderScopeTable();
    });
    box.appendChild(chip);
  }
}

function updateScopeCheckedUI() {
  const n = scopeState.checked.size;
  if ($('#scope-checked-label')) $('#scope-checked-label').textContent = `ติ๊กอยู่ ${n.toLocaleString('th-TH')} แถว`;
  const btnExc = $('#scope-apply-exclude');
  const btnInc = $('#scope-apply-include');
  if (btnExc) {
    btnExc.disabled = n === 0;
    btnExc.textContent = `🚫 ยกเว้นที่ติ๊ก (${n.toLocaleString('th-TH')})`;
  }
  if (btnInc) {
    btnInc.disabled = n === 0;
    btnInc.textContent = `✅ รวมกลับเข้าคำนวณ (${n.toLocaleString('th-TH')})`;
  }
}

function syncScopeRowVisual(tr, checked) {
  tr.classList.toggle('is-checked', checked);
  const cb = tr.querySelector('input[type="checkbox"]');
  if (cb) cb.checked = checked;
}

function setScopeRowCheckedByIndex(idx, val) {
  const u = scopeState.filtered[idx];
  if (!u) return;
  if (val) scopeState.checked.add(u.id);
  else scopeState.checked.delete(u.id);
  const tr = $('#scope-table-body')?.children[idx];
  if (tr) syncScopeRowVisual(tr, val);
}

function renderScopeTable() {
  const q = ($('#scope-search')?.value || '').trim().toLowerCase();
  const mode = $('#scope-match-mode')?.value || 'contains';
  const total = scopeState.units.length;
  const excCount = scopeState.units.reduce((n, u) => n + (u.excluded ? 1 : 0), 0);
  if ($('#scope-cnt-all')) $('#scope-cnt-all').textContent = total.toLocaleString('th-TH');
  if ($('#scope-cnt-inc')) $('#scope-cnt-inc').textContent = (total - excCount).toLocaleString('th-TH');
  if ($('#scope-cnt-exc')) $('#scope-cnt-exc').textContent = excCount.toLocaleString('th-TH');
  if ($('#open-scope-manager')) $('#open-scope-manager').textContent = `จัดการหน่วยที่ยกเว้น (${excCount.toLocaleString('th-TH')})`;

  const normalizedQ = q.replace(/\s+/g, '');
  scopeState.filtered = scopeState.units.filter(u => {
    if (scopeState.tab === 'included' && u.excluded) return false;
    if (scopeState.tab === 'excluded' && !u.excluded) return false;
    if (!q) return true;
    const nameL = String(u.name || '').trim().toLowerCase();
    const codeL = String(u.code || '').trim().toLowerCase();
    const nameNoSpace = nameL.replace(/\s+/g, '');
    if (mode === 'starts') {
      return nameL.startsWith(q) || nameNoSpace.startsWith(normalizedQ) || codeL.startsWith(q);
    }
    return nameL.includes(q) || nameNoSpace.includes(normalizedQ) || codeL.includes(q) || String(u.id || '').toLowerCase().includes(q);
  });

  const dir = scopeState.sortDir === 'desc' ? -1 : 1;
  scopeState.filtered.sort((a, b) => {
    if (scopeState.sortBy === 'name') {
      return dir * String(a.name || '').localeCompare(String(b.name || ''), 'th', { numeric: true })
        || String(a.code || '').localeCompare(String(b.code || ''), 'th', { numeric: true });
    }
    if (scopeState.sortBy === 'status') {
      return dir * (Number(Boolean(a.excluded)) - Number(Boolean(b.excluded)))
        || String(a.name || '').localeCompare(String(b.name || ''), 'th', { numeric: true });
    }
    return dir * String(a.code || a.id || '').localeCompare(String(b.code || b.id || ''), 'th', { numeric: true })
      || String(a.name || '').localeCompare(String(b.name || ''), 'th', { numeric: true });
  });
  document.querySelectorAll('.scope-table th.scope-sortable').forEach(th => {
    const active = th.dataset.sort === scopeState.sortBy;
    th.classList.toggle('is-sorted', active);
    const ind = th.querySelector('.sort-ind');
    if (ind) ind.textContent = active ? (scopeState.sortDir === 'desc' ? '▼' : '▲') : '⇅';
  });

  if ($('#scope-match-count')) {
    $('#scope-match-count').textContent = `แสดง ${scopeState.filtered.length.toLocaleString('th-TH')} จาก ${total.toLocaleString('th-TH')} หน่วย`;
  }

  const tbody = $('#scope-table-body');
  if (!tbody) return;
  const frag = document.createDocumentFragment();
  if (!scopeState.filtered.length) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="5" class="muted" style="text-align:center;padding:18px">ไม่พบหน่วยที่ดินที่ตรงเงื่อนไข</td>';
    frag.appendChild(tr);
  } else {
    scopeState.filtered.forEach((u, idx) => {
      const tr = document.createElement('tr');
      const isChecked = scopeState.checked.has(u.id);
      if (u.excluded) tr.classList.add('is-excluded');
      if (isChecked) tr.classList.add('is-checked');
      tr.dataset.idx = String(idx);
      tr.innerHTML = `
        <td style="text-align:center"><input type="checkbox" ${isChecked ? 'checked' : ''} aria-label="เลือก ${escScopeHtml(u.name || u.code)}"></td>
        <td><code>${escScopeHtml(u.code || u.id)}</code></td>
        <td>${escScopeHtml(u.name || '—')}</td>
        <td class="muted">${escScopeHtml(u.branch_code || '—')}</td>
        <td>${u.excluded ? '<span class="scope-badge-exc">ยกเว้น</span>' : '<span class="scope-badge-inc">ใช้คำนวณ</span>'}</td>
      `;
      frag.appendChild(tr);
    });
  }
  tbody.innerHTML = '';
  tbody.appendChild(frag);
  updateScopeCheckedUI();
}

async function openScopeManager() {
  const modal = $('#scope-manager-modal');
  if (!modal) return;
  const { province, branch } = currentScopeContext();
  scopeState.province = province;
  scopeState.branch = branch;
  const scopeLabel = branch ? `สาขา ${branch}` : province ? `จังหวัดรหัส ${province}` : 'ทุกจังหวัด';
  if ($('#scope-active-scope')) $('#scope-active-scope').textContent = `กำลังจัดการ: ${scopeLabel} · เปลี่ยนจังหวัดหรือสำนักงานที่ตัวกรองก่อนเปิดหน้าต่างนี้ได้`;
  if ($('#scope-modal-status')) $('#scope-modal-status').textContent = 'กำลังโหลดรายการหน่วยที่ดิน...';
  if (!modal.open) modal.showModal();
  const params = new URLSearchParams();
  if (province) params.set('province', province);
  if (branch) params.set('branch', branch);
  const data = await api(`/api/unit-exclusions?${params}`);
  scopeState.units = data.units || [];
  scopeState.checked.clear();
  scopeState.lastAnchorIdx = -1;
  renderScopePrefixChips();
  renderScopeTable();
  if ($('#scope-modal-status')) {
    $('#scope-modal-status').textContent = `${scopeLabel}: โหลดครบ ${scopeState.units.length.toLocaleString('th-TH')} หน่วยแล้ว · ยกเว้นอยู่ ${(data.excludedCount || 0).toLocaleString('th-TH')} หน่วย`;
  }
}

async function applyScopeExclusion(excluded) {
  const ids = [...scopeState.checked];
  if (!ids.length) return;
  const { province, branch } = scopeState;
  if ($('#scope-modal-status')) $('#scope-modal-status').textContent = 'กำลังบันทึก...';
  const res = await api('/api/unit-exclusions', { unitIds: ids, excluded, province, branch });
  const idSet = new Set(ids);
  for (const u of scopeState.units) {
    if (idSet.has(u.id)) u.excluded = Boolean(excluded);
  }
  scopeState.checked.clear();
  renderScopeTable();
  if ($('#scope-modal-status')) {
    $('#scope-modal-status').textContent = excluded
      ? `บันทึกยกเว้น ${ids.length.toLocaleString('th-TH')} หน่วยแล้ว (รวมยกเว้นทั้งหมด ${(res.excludedCount || 0).toLocaleString('th-TH')} หน่วย)`
      : `รวมกลับเข้าการคำนวณ ${ids.length.toLocaleString('th-TH')} หน่วยแล้ว (คงเหลือยกเว้น ${(res.excludedCount || 0).toLocaleString('th-TH')} หน่วย)`;
  }
}

if ($('#open-scope-manager')) $('#open-scope-manager').onclick = () => run(() => openScopeManager());
if ($('#gdb-open-scope')) $('#gdb-open-scope').onclick = () => run(() => openScopeManager());
if ($('#scope-modal-close')) $('#scope-modal-close').onclick = () => $('#scope-manager-modal')?.close();
if ($('#scope-search')) $('#scope-search').addEventListener('input', () => renderScopeTable());
if ($('#scope-match-mode')) $('#scope-match-mode').addEventListener('change', () => renderScopeTable());
if ($('#scope-search-clear')) {
  $('#scope-search-clear').onclick = () => {
    if ($('#scope-search')) $('#scope-search').value = '';
    if ($('#scope-match-mode')) $('#scope-match-mode').value = 'contains';
    renderScopeTable();
  };
}
document.querySelectorAll('.scope-tab').forEach(tabBtn => {
  tabBtn.addEventListener('click', () => {
    document.querySelectorAll('.scope-tab').forEach(b => b.classList.remove('active'));
    tabBtn.classList.add('active');
    scopeState.tab = tabBtn.dataset.tab || 'all';
    renderScopeTable();
  });
});
document.querySelectorAll('.scope-table th.scope-sortable').forEach(th => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort || 'code';
    if (scopeState.sortBy === key) {
      scopeState.sortDir = scopeState.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      scopeState.sortBy = key;
      scopeState.sortDir = 'asc';
    }
    scopeState.lastAnchorIdx = -1;
    renderScopeTable();
  });
});
if ($('#scope-select-visible')) {
  $('#scope-select-visible').onclick = () => {
    scopeState.filtered.forEach((_, idx) => setScopeRowCheckedByIndex(idx, true));
    updateScopeCheckedUI();
  };
}
if ($('#scope-clear-checked')) {
  $('#scope-clear-checked').onclick = () => {
    scopeState.checked.clear();
    renderScopeTable();
  };
}
if ($('#scope-apply-exclude')) $('#scope-apply-exclude').onclick = () => run(() => applyScopeExclusion(true));
if ($('#scope-apply-include')) $('#scope-apply-include').onclick = () => run(() => applyScopeExclusion(false));
if ($('#scope-reset-all')) {
  $('#scope-reset-all').onclick = () => run(async () => {
    const { province, branch } = scopeState;
    await api('/api/unit-exclusions', { clearScope: true, province, branch });
    for (const u of scopeState.units) u.excluded = false;
    scopeState.checked.clear();
    renderScopeTable();
    if ($('#scope-modal-status')) $('#scope-modal-status').textContent = 'ล้างการยกเว้นทั้งหมดแล้ว (ตรวจครบทุกหน่วย)';
  });
}

// Click & Drag + Shift-Click multi-row selection on #scope-table-body
const scopeTbody = $('#scope-table-body');
const scopeWrap = $('#scope-table-wrap');
if (scopeTbody) {
  scopeTbody.addEventListener('mousedown', event => {
    if (event.button !== 0) return;
    const tr = event.target.closest('tr[data-idx]');
    if (!tr) return;
    const idx = Number(tr.dataset.idx);
    const u = scopeState.filtered[idx];
    if (!u) return;
    event.preventDefault();
    const targetVal = !scopeState.checked.has(u.id);
    if (event.shiftKey && scopeState.lastAnchorIdx >= 0 && scopeState.lastAnchorIdx < scopeState.filtered.length) {
      const lo = Math.min(scopeState.lastAnchorIdx, idx);
      const hi = Math.max(scopeState.lastAnchorIdx, idx);
      for (let i = lo; i <= hi; i++) setScopeRowCheckedByIndex(i, targetVal);
    } else {
      setScopeRowCheckedByIndex(idx, targetVal);
      scopeState.lastAnchorIdx = idx;
    }
    scopeState.dragging = true;
    scopeState.dragValue = targetVal;
    scopeState.lastDragIdx = idx;
    scopeWrap?.classList.add('is-dragging');
    updateScopeCheckedUI();
  });

  scopeTbody.addEventListener('mouseover', event => {
    if (!scopeState.dragging) return;
    const tr = event.target.closest('tr[data-idx]');
    if (!tr) return;
    const idx = Number(tr.dataset.idx);
    if (!Number.isFinite(idx) || idx === scopeState.lastDragIdx) return;
    const lo = Math.min(scopeState.lastDragIdx, idx);
    const hi = Math.max(scopeState.lastDragIdx, idx);
    for (let i = lo; i <= hi; i++) setScopeRowCheckedByIndex(i, scopeState.dragValue);
    scopeState.lastDragIdx = idx;
    updateScopeCheckedUI();
  });

  scopeTbody.addEventListener('click', event => {
    if (event.target.matches('input[type="checkbox"]')) event.preventDefault();
  });
}
window.addEventListener('mouseup', () => {
  if (!scopeState.dragging) return;
  scopeState.dragging = false;
  scopeState.lastDragIdx = -1;
  scopeWrap?.classList.remove('is-dragging');
});

let all7JobId = null;
let all7Timer = null;

function computeAll7Progress(job) {
  if (!job) return 0;
  if (job.status === 'complete') return 100;
  const stage = job.stage;
  if (stage === 'reference') return 12;
  if (stage === 'parcel_width') {
    const frac = job.parcelTotal > 0 ? Math.min(1, (job.done || 0) / job.parcelTotal) : 1;
    return Math.round(20 + frac * 40);
  }
  if (stage === 'factors_126') return 72;
  if (stage === 'factors_347') return 88;
  return 10;
}

function renderAll7Job(job) {
  const box = $('#batch-all-box');
  const stageEl = $('#batch-all-stage');
  const statusEl = $('#batch-all-status');
  const fillEl = $('#batch-all-fill');
  const trackEl = $('#batch-all-progress');
  const cancelBtn = $('#batch-all-cancel');
  const startBtn = $('#batch-analyze-all-7');
  if (!box) return;
  box.hidden = false;
  const pct = computeAll7Progress(job);
  if (fillEl) fillEl.style.width = `${pct}%`;
  if (trackEl) trackEl.setAttribute('aria-valuenow', String(pct));
  const running = job.status === 'running' || job.status === 'cancelling';
  if (cancelBtn) cancelBtn.hidden = !running;
  if (startBtn) startBtn.disabled = running;
  if (stageEl) {
    stageEl.textContent = job.status === 'cancelling'
      ? 'กำลังหยุดงานวิเคราะห์…'
      : running
      ? `${job.stageLabel || 'กำลังวิเคราะห์ทั้ง 7 ปัจจัย…'} (${pct}%)`
      : job.status === 'complete'
        ? `✅ ${job.stageLabel || 'วิเคราะห์ครบทั้ง 7 ปัจจัยแล้ว'}`
        : job.status === 'partial'
          ? `⚠ ${job.stageLabel || 'วิเคราะห์เสร็จบางส่วน'}`
        : `⏹ หยุดงานวิเคราะห์แล้ว (${job.scopeLabel || ''})`;
  }
  if (statusEl) {
    const parts = [
      `${job.scopeLabel || 'ทุกหน่วย'} ${(job.totalUnits ?? job.total ?? 0).toLocaleString('th-TH')} หน่วย` +
        (job.skipped ? ` (ยกเว้น ${job.skipped.toLocaleString('th-TH')})` : '')
    ];
    if (job.parcelTotal > 0) {
      parts.push(`ข้อ 5 วัดจากรูปแปลง ${job.done}/${job.parcelTotal} (ใช้ผลเดิม ${job.reused || 0}, รอตรวจ ${job.estimated || 0}, หลักฐานไม่พอ ${job.review || 0})`);
    }
    if (job.warnings?.length) parts.push(`หมายเหตุ: ${job.warnings.join(' · ')}`);
    if (job.errors?.length) {
      const details = job.errors.slice(0, 5).map(item => `${item.unitId || 'งานวิเคราะห์'}: ${item.message || 'ไม่ทราบสาเหตุ'}`).join(' · ');
      parts.push(`ผิดพลาด ${job.errors.length} รายการ: ${details}${job.errors.length > 5 ? ` · และอีก ${job.errors.length - 5} รายการ` : ''}`);
    }
    statusEl.textContent = parts.join(' · ');
  }
}

async function pollAll7Batch() {
  if (!all7JobId) return;
  try {
    const res = await fetch(`/api/analyze-all-7/batch?id=${encodeURIComponent(all7JobId)}`);
    const job = await res.json();
    if (!res.ok) throw Error(job.error || 'ไม่สามารถอ่านสถานะงานวิเคราะห์ได้');
    renderAll7Job(job);
    if (job.status !== 'running' && job.status !== 'cancelling') {
      clearInterval(all7Timer);
      all7Timer = null;
      all7JobId = null;
      window.dispatchEvent(new CustomEvent('road:batch-complete', { detail: job }));
    }
  } catch (error) {
    clearInterval(all7Timer);
    all7Timer = null;
    all7JobId = null;
    if ($('#batch-all-status')) $('#batch-all-status').textContent = error.message;
    if ($('#batch-all-cancel')) $('#batch-all-cancel').hidden = true;
    if ($('#batch-analyze-all-7')) $('#batch-analyze-all-7').disabled = false;
  }
}

$('#batch-analyze-all-7')?.addEventListener('click', () => run(async () => {
  const btn = $('#batch-analyze-all-7');
  const provinceCode = $('#reference-province')?.value || '';
  const selectedBranch = selected?.unit?.branch_code || '';
  const selectedProvince = selected?.unit?.province_code || '';
  const branchOptions = [...($('#filter-branch')?.options || [])].filter(option => option.value);
  const filteredBranch = $('#filter-branch')?.value || '';
  const branchCode = (filteredBranch && (!provinceCode || filteredBranch.startsWith(provinceCode)) ? filteredBranch : '')
    || ((selectedBranch && (!provinceCode || selectedProvince === provinceCode)) ? selectedBranch : '')
    || (($('#gdb-branch')?.value || '').startsWith(provinceCode) ? $('#gdb-branch').value : '')
    || (branchOptions.filter(option => !provinceCode || option.value.startsWith(provinceCode)).length === 1
      ? branchOptions.find(option => !provinceCode || option.value.startsWith(provinceCode)).value : '');
  if (!branchCode) {
    if ($('#batch-all-box')) $('#batch-all-box').hidden = false;
    if ($('#batch-all-stage')) $('#batch-all-stage').textContent = 'กรุณาเลือกสำนักงานที่ดินก่อนวิเคราะห์';
    if ($('#batch-all-status')) $('#batch-all-status').textContent = 'งานนี้วิเคราะห์ทุกหน่วยของหนึ่งสาขา ยกเว้นหน่วยที่ตั้งเป็นยกเว้น';
    $('#filter-branch')?.focus();
    return;
  }
  btn.disabled = true;
  if ($('#batch-all-box')) $('#batch-all-box').hidden = false;
  if ($('#batch-all-stage')) $('#batch-all-stage').textContent = 'กำลังเริ่มงานวิเคราะห์ทั้ง 7 ปัจจัย…';
  if ($('#batch-all-status')) $('#batch-all-status').textContent = 'กำลังตรวจสอบขอบเขตหน่วยและเตรียมข้อมูลอ้างอิง…';
  try {
    const job = await api('/api/analyze-all-7/batch', { provinceCode, branchCode });
    all7JobId = job.id;
    renderAll7Job(job);
    await pollAll7Batch();
    if (all7JobId) all7Timer = setInterval(pollAll7Batch, 2500);
  } catch (error) {
    if ($('#batch-all-stage')) $('#batch-all-stage').textContent = 'ไม่สามารถเริ่มงานวิเคราะห์ได้';
    if ($('#batch-all-status')) $('#batch-all-status').textContent = error.message;
    btn.disabled = false;
  }
}));

$('#batch-all-cancel')?.addEventListener('click', () => run(async () => {
  if (!all7JobId) return;
  await api('/api/analyze-all-7/batch/cancel', { id: all7JobId });
  await pollAll7Batch();
}));

window.addEventListener('road:batch-complete', event => run(async () => {
  const job = event.detail;
  await Promise.all([loadUnits(), loadProvinces(), loadReferenceDatasets()]);
  if (selected?.unit?.id) {
    await switchToUnit(selected.unit.id);
  }
  if (job?.status === 'complete') {
    showStatus(`วิเคราะห์ทั้ง 7 ปัจจัยครบแล้ว (${job.scopeLabel || 'ทุกหน่วย'} ${(job.totalUnits ?? job.total ?? 0).toLocaleString('th-TH')} หน่วย) — เปิดดูรายงานเทียบ 7 ปัจจัย (HTML) หรือเลือกตรวจรายหน่วยได้ทันที`);
  } else if (job?.status === 'partial') {
    showStatus(`วิเคราะห์เสร็จบางส่วน (${job.scopeLabel || 'ทุกหน่วย'}) · ข้อผิดพลาด ${job.errors?.length || 0} รายการ · ตรวจหมายเหตุและข้อมูลที่ขาดก่อนใช้ผล`);
  }
}));

window.addEventListener('road:units-imported', () => run(async () => {
  await loadProvinces();
  await loadUnits('');
  await refreshScopeBadge();
}));
let lightboxState = { el: null, photos: [], index: 0, zoom: 1, panX: 0, panY: 0, drag: null };

function applyLightboxTransform() {
  const el = lightboxState.el;
  if (!el) return;
  const img = el.querySelector('#plb-img');
  const label = el.querySelector('#plb-zoom-reset');
  if (img) {
    img.style.transform = `translate(${lightboxState.panX}px, ${lightboxState.panY}px) scale(${lightboxState.zoom})`;
    img.style.cursor = lightboxState.zoom > 1 ? (lightboxState.drag ? 'grabbing' : 'grab') : 'zoom-in';
  }
  if (label) label.textContent = `${Math.round(lightboxState.zoom * 100)}%`;
}

function resetLightboxZoom() {
  lightboxState.zoom = 1;
  lightboxState.panX = 0;
  lightboxState.panY = 0;
  lightboxState.drag = null;
  applyLightboxTransform();
}

function setLightboxZoom(nextZoom) {
  const clamped = Math.max(1, Math.min(5, Math.round(nextZoom * 100) / 100));
  lightboxState.zoom = clamped;
  if (clamped <= 1) {
    lightboxState.panX = 0;
    lightboxState.panY = 0;
  }
  applyLightboxTransform();
}

function formatPhotoMetaLines(ph) {
  const isManualOnly = ph.location_source === 'manual_pin';
  const gps = !isManualOnly && ph.gps_lat != null && ph.gps_lng != null
    ? `GPS (เครื่อง) ${Number(ph.gps_lat).toFixed(5)}, ${Number(ph.gps_lng).toFixed(5)}${ph.gps_accuracy_m != null ? ` (±${Number(ph.gps_accuracy_m).toFixed(0)} ม.)` : ''}`
    : '';
  const manualPin = ph.pin_lat != null && ph.pin_lng != null
    ? `📌 หมุดปักเอง (ไม่ใช่ GPS) ${Number(ph.pin_lat).toFixed(5)}, ${Number(ph.pin_lng).toFixed(5)}`
    : (isManualOnly && ph.gps_lat != null && ph.gps_lng != null
      ? `📌 หมุดปักเอง (ไม่ใช่ GPS) ${Number(ph.gps_lat).toFixed(5)}, ${Number(ph.gps_lng).toFixed(5)}`
      : '');
  const noLoc = !gps && !manualPin ? 'ไม่มีพิกัด GPS' : '';
  const dateStr = ph.taken_at ? new Date(ph.taken_at).toLocaleString('th-TH') : '';
  return { gps, manualPin, noLoc, dateStr };
}

function ensureFieldPhotoLightbox() {
  if (lightboxState.el) return lightboxState.el;
  const el = document.createElement('div');
  el.className = 'photo-lightbox';
  el.id = 'field-photo-lightbox';
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'ดูภาพถ่ายภาคสนามขนาดเต็ม');
  el.innerHTML = `
    <div class="plb-top">
      <div class="plb-counter" id="plb-counter"></div>
      <div class="plb-actions">
        <button type="button" class="plb-btn" id="plb-zoom-out" title="ซูมออก (-)">−</button>
        <button type="button" class="plb-btn" id="plb-zoom-reset" title="รีเซ็ตขนาดพอดีจอ (0)">100%</button>
        <button type="button" class="plb-btn" id="plb-zoom-in" title="ซูมเข้า (+)">+</button>
        <a class="plb-btn" id="plb-download" download>⬇ ดาวน์โหลด</a>
        <button type="button" class="plb-btn plb-del" id="plb-delete" title="ลบภาพนี้ออกจากระบบ PC">🗑 ลบภาพนี้</button>
        <button type="button" class="plb-btn plb-close" id="plb-close" aria-label="ปิด">✕ ปิด</button>
      </div>
    </div>
    <div class="plb-stage" id="plb-stage">
      <button type="button" class="plb-nav plb-prev" id="plb-prev" aria-label="ภาพก่อนหน้า">◀</button>
      <img class="plb-img" id="plb-img" alt="" draggable="false">
      <button type="button" class="plb-nav plb-next" id="plb-next" aria-label="ภาพถัดไป">▶</button>
    </div>
    <div class="plb-caption" id="plb-caption"></div>`;
  document.body.appendChild(el);
  const close = () => { el.hidden = true; document.body.style.overflow = ''; resetLightboxZoom(); };
  const step = delta => {
    if (!lightboxState.photos.length) return;
    lightboxState.index = (lightboxState.index + delta + lightboxState.photos.length) % lightboxState.photos.length;
    updateFieldPhotoLightbox();
  };
  const stage = el.querySelector('#plb-stage');
  const img = el.querySelector('#plb-img');
  el.querySelector('#plb-close').addEventListener('click', close);
  el.querySelector('#plb-delete').addEventListener('click', e => {
    e.stopPropagation();
    const ph = lightboxState.photos[lightboxState.index];
    if (!ph) return;
    if (!confirm(`ต้องการลบภาพ "${ph.filename}" ออกจากระบบ PC และโฟลเดอร์เก็บภาพใช่หรือไม่?`)) return;
    run(async () => {
      await api('/api/field-photos/delete', { photoId: ph.id });
      const unitId = ph.unit_id;
      lightboxState.photos = lightboxState.photos.filter(p => p.id !== ph.id);
      if (selected && selected.unit?.id === unitId && Array.isArray(selected.fieldPhotos)) {
        selected.fieldPhotos = selected.fieldPhotos.filter(p => p.id !== ph.id);
      }
      renderUnitFieldPhotos(lightboxState.photos);
      if (!lightboxState.photos.length) {
        close();
      } else {
        lightboxState.index = Math.min(lightboxState.index, lightboxState.photos.length - 1);
        updateFieldPhotoLightbox();
      }
      if (unitId) loadUnitFactorCompare(unitId, false);
      loadUnits();
    });
  });
  el.querySelector('#plb-prev').addEventListener('click', e => { e.stopPropagation(); step(-1); });
  el.querySelector('#plb-next').addEventListener('click', e => { e.stopPropagation(); step(1); });
  el.querySelector('#plb-zoom-in').addEventListener('click', e => { e.stopPropagation(); setLightboxZoom(lightboxState.zoom + 0.5); });
  el.querySelector('#plb-zoom-out').addEventListener('click', e => { e.stopPropagation(); setLightboxZoom(lightboxState.zoom - 0.5); });
  el.querySelector('#plb-zoom-reset').addEventListener('click', e => { e.stopPropagation(); resetLightboxZoom(); });
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.2 : (1 / 1.2);
    setLightboxZoom(lightboxState.zoom * factor);
  }, { passive: false });
  img.addEventListener('dblclick', e => {
    e.stopPropagation();
    if (lightboxState.zoom > 1.05) resetLightboxZoom();
    else setLightboxZoom(2.5);
  });
  img.addEventListener('mousedown', e => {
    if (lightboxState.zoom <= 1) return;
    e.preventDefault();
    lightboxState.drag = { x: e.clientX, y: e.clientY, panX: lightboxState.panX, panY: lightboxState.panY };
    applyLightboxTransform();
  });
  window.addEventListener('mousemove', e => {
    if (!lightboxState.drag) return;
    lightboxState.panX = lightboxState.drag.panX + (e.clientX - lightboxState.drag.x);
    lightboxState.panY = lightboxState.drag.panY + (e.clientY - lightboxState.drag.y);
    applyLightboxTransform();
  });
  window.addEventListener('mouseup', () => {
    if (!lightboxState.drag) return;
    lightboxState.drag = null;
    applyLightboxTransform();
  });
  el.addEventListener('click', e => { if (e.target === el || e.target.id === 'plb-stage') close(); });
  window.addEventListener('keydown', e => {
    if (el.hidden) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === '+' || e.key === '=') setLightboxZoom(lightboxState.zoom + 0.5);
    else if (e.key === '-' || e.key === '_') setLightboxZoom(lightboxState.zoom - 0.5);
    else if (e.key === '0') resetLightboxZoom();
  });
  lightboxState.el = el;
  return el;
}

function updateFieldPhotoLightbox() {
  const el = ensureFieldPhotoLightbox();
  const photos = lightboxState.photos;
  const ph = photos[lightboxState.index];
  if (!ph) return;
  resetLightboxZoom();
  const src = `/api/field-photos/file?photoId=${encodeURIComponent(ph.id)}`;
  const { gps, manualPin, noLoc, dateStr } = formatPhotoMetaLines(ph);
  el.querySelector('#plb-counter').textContent = `📷 ภาพที่ ${lightboxState.index + 1} / ${photos.length}`;
  const img = el.querySelector('#plb-img');
  img.src = src;
  img.alt = ph.filename || '';
  const dl = el.querySelector('#plb-download');
  dl.href = src;
  dl.download = ph.filename || 'field-photo.jpg';
  const showNav = photos.length > 1;
  el.querySelector('#plb-prev').hidden = !showNav;
  el.querySelector('#plb-next').hidden = !showNav;
  const parts = [ph.filename, dateStr, ph.reviewer ? `ผู้สำรวจ: ${ph.reviewer}` : '', gps, manualPin, noLoc, 'เลื่อนลูกกลิ้งเมาส์/ดับเบิลคลิกเพื่อซูม · ลากเพื่อเลื่อนภาพ'].filter(Boolean);
  el.querySelector('#plb-caption').textContent = parts.join(' · ');
}

function openFieldPhotoLightbox(photos, startIndex = 0) {
  if (!Array.isArray(photos) || !photos.length) return;
  lightboxState.photos = photos;
  lightboxState.index = Math.max(0, Math.min(startIndex, photos.length - 1));
  const el = ensureFieldPhotoLightbox();
  updateFieldPhotoLightbox();
  el.hidden = false;
  document.body.style.overflow = 'hidden';
}

let visibleFieldPhotoCount = 24;
function renderUnitFieldPhotos(photos = []) {
  const sec = $('#unit-field-photos');
  const grid = $('#unit-field-photos-grid');
  if (!sec || !grid) return;
  const hasActiveUnit = Boolean(selected?.unit?.id && !selected?.isOverviewOnly);
  if (!photos.length && !hasActiveUnit) {
    sec.hidden = true;
    grid.innerHTML = '';
    return;
  }
  sec.hidden = false;
  if ($('#unit-field-photos-title')) {
    $('#unit-field-photos-title').textContent = `📷 ภาพถ่ายภาคสนามของหน่วยนี้ (${photos.length} ภาพ)`;
  }
  const sampleDir = photos[0]?.rel_path ? `app/data/field-photos/${photos[0].rel_path.split('/').slice(0, -1).join('/')}` : '';
  if ($('#unit-field-photos-path')) {
    $('#unit-field-photos-path').textContent = sampleDir ? `โฟลเดอร์เก็บภาพ: ${sampleDir}` : 'สามารถเพิ่มภาพจาก PC ได้โดยตรง (ตั้งชื่อตามรหัสหน่วยอัตโนมัติ)';
  }
  if (!photos.length) {
    grid.innerHTML = '<p class="muted" style="margin:6px 0 0;font-size:.82rem">ยังไม่มีภาพถ่ายของหน่วยนี้ — กด “📷 เพิ่มภาพถ่ายหน่วยนี้ (PC)” ด้านบนเพื่ออัปโหลดได้เลย</p>';
    return;
  }
  grid.innerHTML = photos.slice(0, visibleFieldPhotoCount).map((ph, idx) => {
    const src = `/api/field-photos/file?photoId=${encodeURIComponent(ph.id)}&thumbnail=1`;
    const { gps, manualPin, noLoc, dateStr } = formatPhotoMetaLines(ph);
    return `<button type="button" class="ufp-card" data-photo-idx="${idx}" title="คลิกเพื่อดูภาพเต็มจอ">`
      + `<img src="${src}" loading="lazy" alt="${escHtml(ph.filename)}">`
      + `<div class="ufp-meta"><div class="ufp-name">${escHtml(ph.filename)}</div>`
      + (dateStr ? `<div>${escHtml(dateStr)}</div>` : '')
      + (gps ? `<div>${escHtml(gps)}</div>` : '')
      + (manualPin ? `<div style="color:#b45309;font-weight:600">${escHtml(manualPin)}</div>` : '')
      + (noLoc ? `<div style="color:#64748b">${escHtml(noLoc)}</div>` : '')
      + `</div></button>`;
  }).join('');
  if(photos.length>visibleFieldPhotoCount){const more=document.createElement('button');more.type='button';more.textContent='แสดงภาพถัดไป';more.onclick=()=>{visibleFieldPhotoCount+=24;renderUnitFieldPhotos(photos);};grid.append(more);}
  grid.querySelectorAll('.ufp-card').forEach(btn => {
    btn.addEventListener('click', () => openFieldPhotoLightbox(photos, Number(btn.dataset.photoIdx) || 0));
  });
}

window.addEventListener('road:branch-changed', () => run(() => refreshScopeBadge()));

// Mobile Field-Survey Kit (iOS & Android offline + GPS)
(() => {
  let pendingMobileImport = null;
  let mobileImportBusy=false;
  async function runMobile(work){
    if(mobileImportBusy)return;
    mobileImportBusy=true;
    const controls=['mobile-import-file','mobile-import-list','mobile-import-cleanup','mobile-import-cancel','mobile-import-year','mobile-import-commit','gdrive-import-url','gdrive-import-btn','pc-gdrive-connect','pc-gdrive-list','pc-gdrive-branch'];
    const states=controls.map(id=>{const el=$('#'+id);const old=el?.disabled;if(el)el.disabled=true;return [el,old];});
    return run(async()=>{try{await work();}catch(e){$('#mobile-import-status').textContent='ไม่สำเร็จ: '+e.message;throw e;}finally{mobileImportBusy=false;for(const [el,old]of states)if(el)el.disabled=old;if($('#mobile-import-commit') && pendingMobilePreview)$('#mobile-import-commit').disabled=!pendingMobilePreview.matchedCount;}});
  }
  let queuedMobileFiles = [];
  let pendingMobilePreview = null;
  let pendingMobileYear = '';
  let pendingMobileStageId = '';
const PC_GDRIVE_CLIENT_ID = '417405781462-1pb0b91fvhpd0bdldubgq2rsdgi9nf9i.apps.googleusercontent.com';
const PC_GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
let pcGdriveToken = '', pcGdriveTokenExp = 0, pcGdriveFiles = [];
function pcLoadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => window.google?.accounts?.oauth2 ? resolve() : reject(Error('Google Sign-In ไม่พร้อมใช้งาน'));
    script.onerror = () => reject(Error('โหลด Google Sign-In ไม่สำเร็จ (ตรวจอินเทอร์เน็ต)'));
    document.head.appendChild(script);
  });
}
async function pcGdriveRequestToken(interactive) {
  await pcLoadGis();
  return new Promise((resolve, reject) => {
    let settled = false;
    try {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: PC_GDRIVE_CLIENT_ID,
        scope: PC_GDRIVE_SCOPE,
        callback: response => {
          if (settled) return;
          settled = true;
          if (response?.error) { reject(Error('Google Drive: ' + response.error)); return; }
          pcGdriveToken = response.access_token || '';
          pcGdriveTokenExp = Date.now() + Math.max(60, Number(response.expires_in) || 3600) * 1000;
          resolve(pcGdriveToken);
        }
      });
      client.requestAccessToken({ prompt: interactive ? 'consent' : '' });
    } catch (error) { reject(error); }
  });
}
async function pcGdriveApi(path, options = {}) {
  if (!pcGdriveToken || Date.now() > pcGdriveTokenExp - 60000) await pcGdriveRequestToken(true);
  const response = await fetch('https://www.googleapis.com/drive/v3/' + path, {
    ...options, headers: { ...(options.headers || {}), Authorization: 'Bearer ' + pcGdriveToken }
  });
  if (response.status === 401) { pcGdriveToken = ''; throw Error('สิทธิ์ Google Drive หมดอายุ กรุณากดเชื่อมต่อใหม่'); }
  if (!response.ok) throw Error('Google Drive ตอบกลับ ' + response.status);
  return response;
}
async function pcGdriveFindFolder(name, parentId) {
  const q = `name='${String(name).replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
    + (parentId ? ` and '${parentId}' in parents` : '');
  const response = await pcGdriveApi('files?' + new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '10' }));
  return (await response.json()).files?.[0]?.id || '';
}
async function pcGdriveListExports() {
  const status = $('#pc-gdrive-status');
  const select = $('#pc-gdrive-files');
  const branchInput = $('#pc-gdrive-branch');
  if (branchInput && !branchInput.value) branchInput.value = String($('#filter-branch')?.value || '').trim();
  const branch = String(branchInput?.value || '').trim();
  if (!/^\d{8}$/.test(branch)) throw Error('กรุณากรอกรหัสสำนักงาน 8 หลัก');
  if (status) status.textContent = 'กำลังค้นหาโฟลเดอร์ exports/ ใน Google Drive…';
  const root = await pcGdriveFindFolder('RoadSurvey_Backup', '');
  const branchFolder = root ? await pcGdriveFindFolder(branch, root) : '';
  const exportsFolder = branchFolder ? await pcGdriveFindFolder('exports', branchFolder) : '';
  if (!exportsFolder) throw Error('ไม่พบโฟลเดอร์ exports/ ของสาขา ' + branch + ' (ต้องสร้างจากมือถือก่อน)');
  const q = `'${exportsFolder}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`;
  const response = await pcGdriveApi('files?' + new URLSearchParams({ q, fields: 'files(id,name,size,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '100' }));
  const files = ((await response.json()).files || []).filter(file => /\.zip$/i.test(file.name || ''));
  pcGdriveFiles = files;
  if (select) {
    select.replaceChildren(new Option(files.length ? 'เลือก ZIP จาก exports/' : 'ไม่พบ ZIP ใน exports/', ''));
    for (const file of files) select.append(new Option(`${file.name} · ${(Number(file.size || 0) / 1048576).toFixed(1)} MB`, file.id));
    select.disabled = !files.length;
    const importBtn = $('#pc-gdrive-import');
    if (importBtn) importBtn.disabled = !files.length;
  }
  if (status) status.textContent = files.length ? `✓ พบ ZIP ${files.length} ไฟล์ใน exports/ (เลือกแล้วกดดาวน์โหลด)` : 'ไม่พบ ZIP ใน exports/';
}
$('#pc-gdrive-connect')?.addEventListener('click', () => runMobile(async () => {
  try { await pcGdriveRequestToken(true); await pcGdriveListExports(); }
  catch (error) {
    const status = $('#pc-gdrive-status');
    if (status) status.textContent = 'เชื่อมต่อไม่สำเร็จ: ' + error.message + (/origin|invalid_client/i.test(error.message) ? ' · ต้องเพิ่ม origin ของ PC ใน Google Cloud' : '');
    throw error;
  }
}));
$('#pc-gdrive-list')?.addEventListener('click', () => runMobile(async () => {
  try { await pcGdriveListExports(); }
  catch (error) { const status = $('#pc-gdrive-status'); if (status) status.textContent = 'อ่าน exports/ ไม่สำเร็จ: ' + error.message; throw error; }
}));
$('#pc-gdrive-import')?.addEventListener('click', () => runMobile(async () => {
  const status = $('#pc-gdrive-status');
  const id = String($('#pc-gdrive-files')?.value || '');
  const file = pcGdriveFiles.find(item => item.id === id);
  if (!file) { if (status) status.textContent = 'กรุณาเลือก ZIP จาก exports/'; return; }
  if (status) status.textContent = 'กำลังดาวน์โหลด ' + file.name + '…';
  const response = await pcGdriveApi('files/' + encodeURIComponent(id) + '?alt=media');
  const blob = await response.blob();
  const imported = new File([blob], file.name || 'drive-export.zip', { type: 'application/zip' });
  if (status) status.textContent = 'ดาวน์โหลดแล้ว กำลังตรวจ ZIP…';
  await loadMobileImportFile(imported);
}));
  if ($('#mobile-import-year')) $('#mobile-import-year').value = String(new Date().getFullYear() + 543);
  $('#mobile-import-year')?.addEventListener('change', () => {
    if (pendingMobileImport) {
      resetPreview();
      $('#mobile-import-status').textContent = 'ปีข้อมูลเปลี่ยน กรุณาเลือกไฟล์และตรวจรายการอีกครั้ง';
    }
  });
  const exportUrl = format => {
    const params = new URLSearchParams({ format });
    const prov = $('#filter-province')?.value?.trim() || '';
    const br = $('#filter-branch')?.value?.trim() || '';
    if (!/^\d{8}$/.test(br)) {
      alert('กรุณาเลือกสำนักงานที่ดินก่อนส่งออกชุดสำรวจมือถือ');
      return null;
    }
    if (prov) params.set('province', prov);
    if (br) params.set('branch', br);
    if ($('#mobile-only-unconfirmed')?.checked) params.set('onlyUnconfirmed', '1');
    return `/api/field-survey/export?${params}`;
  };
  const triggerDownload = url => {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 200);
  };
  $('#mobile-export-preview')?.addEventListener('click', () => runMobile(async () => {
    const url = exportUrl('preview');
    if (!url) return;
    const result = await api(url);
    $('#mobile-export-status').textContent = `ชุดสาขา ${result.branch}: ส่ง ${result.units.toLocaleString('th-TH')} หน่วย · ยกเว้นจากงานอัตโนมัติ ${result.excluded.toLocaleString('th-TH')} หน่วย`
      + (result.onlyUnconfirmed ? ' · กรองเฉพาะที่ PC ยังยืนยันไม่ครบ' : '');
  }));
  $('#mobile-export-zip')?.addEventListener('click', () => triggerDownload(exportUrl('zip')));
  $('#mobile-export-html')?.addEventListener('click', () => triggerDownload(exportUrl('html')));
  $('#mobile-export-pack')?.addEventListener('click', () => triggerDownload(exportUrl('json')));

  const resetPreview = () => {
    pendingMobileImport = null;
    pendingMobilePreview = null;
    pendingMobileStageId = '';
    if ($('#mobile-import-preview')) $('#mobile-import-preview').hidden = true;
    if ($('#mobile-import-file')) $('#mobile-import-file').value = '';
    if ($('#mobile-import-comparison')) $('#mobile-import-comparison').replaceChildren();
  };
  $('#mobile-import-cancel')?.addEventListener('click', () => {
    resetPreview();
    queuedMobileFiles=[];
    if ($('#mobile-import-status')) $('#mobile-import-status').textContent = 'ยกเลิกการนำเข้าแล้ว';
  });
  const missingF6Text = rows => rows?.length ? ` · ข้อ 6 รอตรวจสอบหลักฐาน ${rows.length} หน่วย: ${rows.map(r => r.code).join(', ')} (เก็บค่าดิบและภาพได้ ยังไม่ยืนยันข้อ 6)` : '';
  const missingF7Text = rows => rows?.length ? ` · ข้อ 7 รอตรวจสอบหลักฐาน ${rows.length} หน่วย: ${rows.map(r => r.code).join(', ')} (เก็บสถานะที่เลือกและภาพได้ ยังไม่รับรองยอดทางการ)` : '';
  const showMobileImportPreview = (data, preview, year) => {
    const statusEl = $('#mobile-import-status');
    pendingMobileImport = data;
    pendingMobilePreview = preview;
    pendingMobileYear = year;
    pendingMobileStageId = preview.stageId;
    if ($('#mobile-import-summary')) {
      const photoSummary = preview.photoCount
        ? ` · 📷 รูปใหม่ ${(preview.newPhotoCount ?? preview.photoCount).toLocaleString('th-TH')} ภาพ`
          + (preview.duplicatePhotoCount ? ` (ข้ามรูปซ้ำเดิม ${preview.duplicatePhotoCount.toLocaleString('th-TH')} ภาพ)` : '')
        : '';
      $('#mobile-import-summary').textContent =
        `พบผลสำรวจ ${preview.matchedCount.toLocaleString('th-TH')} หน่วย (จากในไฟล์ ${preview.totalInFile.toLocaleString('th-TH')} หน่วย)`
        + photoSummary
        + (preview.stalePhotoCount ? ` · ข้ามภาพจากแนวเขตเก่าหรือไม่ระบุรุ่น ${preview.stalePhotoCount} ภาพ` : '')
        + (preview.conflictCount ? ` · ค่าต่างจาก PC ${preview.conflictCount} ปัจจัย` : '')
        + (preview.multiDeviceConflictUnits?.length ? ` · ⚠️ เจ้าหน้าที่หลายเครื่องให้ค่าต่างกัน ${preview.multiDeviceConflictUnits.length} หน่วย (ตรวจรายข้อก่อนรับค่า)` : '')
        + (preview.preservedOtherDeviceUnits ? ` · เก็บผลของเครื่องอื่นไว้ ${preview.preservedOtherDeviceUnits} หน่วย` : '')
        + (preview.noNewDataCount ? ` · ไม่มีข้อมูลใหม่ ${preview.noNewDataCount} หน่วย` : '')
        + (preview.staleUnits?.length ? ` · แนวเขตคนละรุ่นหรือไฟล์เก่า ${preview.staleUnits.length} หน่วย (ระบบจะข้าม)` : '')
        + (preview.draftUnits?.length ? ` · สถานะร่าง ${preview.draftUnits.length} หน่วย (นำเข้าได้)` : '')
        + (preview.missingIds?.length ? ` · ไม่พบรหัสในฐานนี้ ${preview.missingIds.length} หน่วย` : '')
        + (preview.deviceReviewerChangedUnits ? ` · ⚠️ device เดิมมีชื่อผู้สำรวจเปลี่ยน ${preview.deviceReviewerChangedUnits} หน่วย (ตรวจว่าไม่ได้โคลนเครื่อง)` : '')
        + missingF6Text(preview.missingF6Evidence) + missingF7Text(preview.missingF7Evidence);
    }
    const comparison = $('#mobile-import-comparison');
    if (comparison) {
      comparison.replaceChildren();
      const table = document.createElement('table');
      const head = document.createElement('thead');
      head.innerHTML = '<tr><th>หน่วย / ปี พ.ศ.</th><th>ปัจจัย</th><th>ค่า PC ถึงปีข้อมูล</th><th>ค่ามือถือ</th><th>หลักฐานมือถือ</th><th>ผลเทียบ</th><th>รับค่ามือถือ</th></tr>';
      table.append(head);
      const tbody = document.createElement('tbody');
      for (const row of preview.rows) {
        const roundLabel = row.existingRoundCount ? ` (รอบที่ ${row.existingRoundCount + 1})` : '';
        if (row.multiDeviceConflicts?.length) {
          const tr = document.createElement('tr');
          tr.className = 'bulk-conflict';
          const td = document.createElement('td');
          td.colSpan = 7;
          td.textContent = `⚠️ ${row.code} · ${row.name}: ผลจากเจ้าหน้าที่หลายเครื่องขัดกันในปัจจัย ${row.multiDeviceConflicts.join(', ')} — ตรวจหลักฐานและเลือกค่าที่จะรับบน PC`;
          tr.append(td); tbody.append(tr);
        }
        for (const factor of row.factors) {
          const tr = document.createElement('tr');
          if (factor.status === 'conflict') tr.className = 'bulk-conflict';
          for (const value of [`${row.code} · ${row.name} · ${row.year}${roundLabel}`, `ข้อ ${factor.factor}`,
            factor.current == null || factor.current === '' ? 'ยังไม่มี' : String(factor.current),
            String(factor.incoming), factor.factor === 6 ? row.f6Evidence || 'รอตรวจสอบหลักฐาน (เก็บเป็นค่าดิบ)' : factor.factor === 7 ? row.f7Evidence || (row.f7EvidenceStatus === 'pending' ? 'รอตรวจสอบหลักฐาน (เก็บเป็นค่าดิบ)' : '—') : row.reason || '—',
            { new: 'PC ยังว่าง', same: 'ตรงกัน', conflict: 'ต่างกัน' }[factor.status]]) {
            const td = document.createElement('td'); td.textContent = value; tr.append(td);
          }
          const td = document.createElement('td');
          const choice = document.createElement('input');
          choice.type = 'checkbox';
          choice.dataset.unitId = row.unitId;
          choice.dataset.factor = String(factor.factor);
          choice.checked = factor.status !== 'conflict' && factor.confirmationAllowed !== false;
          choice.disabled = factor.confirmationAllowed === false;
          choice.setAttribute('aria-label', `รับค่ามือถือ หน่วย ${row.code} ข้อ ${factor.factor}`);
          td.append(choice);
          if (factor.status === 'conflict') td.append(document.createTextNode(' ต้องเลือกเอง'));
          if (factor.confirmationAllowed === false) td.append(document.createTextNode(' เก็บค่าดิบอัตโนมัติ · รอตรวจสอบหลักฐาน'));
          tr.append(td); tbody.append(tr);
        }
        if (row.newPhotoCount > 0) {
          const tr = document.createElement('tr');
          const dupTxt = row.duplicatePhotoCount ? ` (ข้ามรูปซ้ำ ${row.duplicatePhotoCount})` : '';
          for (const value of [`${row.code} · ${row.name} · ${row.year}${roundLabel}`, '📷 ภาพถ่ายใหม่', '—',
            `+${row.newPhotoCount} ภาพใหม่${dupTxt}`, row.rawNote || '—', 'เพิ่มภาพต่อท้าย', '✓ อัตโนมัติ']) {
            const td = document.createElement('td'); td.textContent = value; tr.append(td);
          }
          tbody.append(tr);
        }
        if (row.hasNewNote && !row.factors.length && !row.newPhotoCount) {
          const tr = document.createElement('tr');
          for (const value of [`${row.code} · ${row.name} · ${row.year}${roundLabel}`, '📝 หมายเหตุใหม่', '—',
            row.rawNote, 'บันทึกรอบลงพื้นที่', 'หมายเหตุรอบใหม่', '✓ อัตโนมัติ']) {
            const td = document.createElement('td'); td.textContent = value; tr.append(td);
          }
          tbody.append(tr);
        }
        if (row.noNewData) {
          const tr = document.createElement('tr');
          tr.style.opacity = '0.7';
          const dupNote = row.duplicatePhotoCount ? `รูปซ้ำเดิม ${row.duplicatePhotoCount} ภาพ` : 'ข้อมูลเหมือนรอบก่อน';
          for (const value of [`${row.code} · ${row.name} · ${row.year}`, '—', 'ตรงกับฐาน PC แล้ว',
            dupNote, '—', 'ไม่มีข้อมูลใหม่', 'ข้ามอัตโนมัติ']) {
            const td = document.createElement('td'); td.textContent = value; tr.append(td);
          }
          tbody.append(tr);
        }
      }
      if (tbody.children.length) {
        table.append(tbody); comparison.append(table);
      } else {
        const empty = document.createElement('div');
        empty.className = 'warn-box';
        empty.style.cssText = 'padding:10px;border:1px solid #fcd34d;border-radius:8px;background:#fffbeb';
        const reasons = [];
        if (preview.staleUnits?.length) reasons.push(`มี ${preview.staleUnits.length} หน่วยที่สำรวจจากแนวเขตคนละรุ่น/ชุดเก่า — ให้โหลดชุดสำรวจปัจจุบันลงมือถือแล้วสำรวจใหม่`);
        if (preview.missingIds?.length) reasons.push(`มี ${preview.missingIds.length} หน่วยที่ไม่พบรหัสในฐานข้อมูลนี้ (อาจเป็นคนละสาขา)`);
        if (preview.rows.length) reasons.push(`มี ${preview.rows.length} หน่วยที่ยังไม่ได้กรอกค่าปัจจัยหรือถ่ายภาพ`);
        empty.textContent = 'ยังไม่มีรายการที่นำเข้าได้ในไฟล์นี้' + (reasons.length ? ': ' + reasons.join(' · ') : '');
        comparison.append(empty);
      }
    }
    if ($('#mobile-import-preview')) $('#mobile-import-preview').hidden = false;
    const nothingToImport = !preview.matchedCount;
    if ($('#mobile-import-commit')) $('#mobile-import-commit').disabled = nothingToImport;
    if (statusEl) statusEl.textContent = nothingToImport
      ? 'ไฟล์นี้ยังไม่มีรายการที่นำเข้าได้ — ดูเหตุผลในกล่องสีเหลืองด้านบน แก้บนมือถือแล้วส่งออกไฟล์ใหม่'
      : preview.staleUnits?.length || preview.stalePhotoCount
      ? 'พบผลจากแนวเขตคนละรุ่นหรือไฟล์เก่าที่ไม่มีรุ่นแนวเขต ระบบจะข้ามรายการเหล่านั้น กรุณาตรวจและสำรวจใหม่ด้วยชุดข้อมูลปัจจุบัน'
      : 'ตรวจสอบยอดแล้ว กด “ยืนยันนำเข้าผลสำรวจลงฐานหลัก” เพื่อบันทึก' + missingF6Text(preview.missingF6Evidence) + missingF7Text(preview.missingF7Evidence);
  };
  async function loadMobileImportFile(file) {
    $('#mobile-import-status').textContent='กำลังตรวจชุดสำรวจ '+file.name+'…';
    const data = /\.zip$/i.test(file.name)
      ? await importFieldBundle(file, async (blob,hash,mime)=>{
          const response=await fetch('/api/field-survey/photo-asset?'+new URLSearchParams({sha256:hash,mime}),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:blob});
          if(!response.ok)throw Error((await response.json()).error || 'พักภาพไม่สำเร็จ');
        },(label,n,total)=>{$('#mobile-import-status').textContent=label+' '+n+'/'+total+' · '+file.name;})
      : JSON.parse(await file.text());
    const year=String($('#mobile-import-year')?.value || '').trim();
    const preview=await api('/api/field-survey/import',{action:'stage',data,year});
    showMobileImportPreview(data,preview,year);
    if(data.bundle)$('#mobile-import-status').textContent+=' · ชุด '+data.bundle.part+'/'+data.bundle.total+' · เหลือในคิว '+queuedMobileFiles.length+' ไฟล์';
  }
  $('#mobile-import-file')?.addEventListener('change',event=>runMobile(async()=>{
    queuedMobileFiles=Array.from(event.target.files || []);
    if(queuedMobileFiles.length)await loadMobileImportFile(queuedMobileFiles.shift());
  }));
  $('#gdrive-import-btn')?.addEventListener('click', () => runMobile(async () => {
    const input = $('#gdrive-import-url');
    const status = $('#mobile-import-status');
    const url = String(input?.value || '').trim();
    if (!url) { if (status) status.textContent = 'กรุณาวางลิงก์ไฟล์ ZIP จาก Google Drive'; return; }
    if (status) status.textContent = 'กำลังดาวน์โหลด ZIP จาก Google Drive…';
    const response = await fetch('/api/gdrive/fetch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url })
    });
    if (!response.ok) {
      let message = 'ดาวน์โหลด ZIP จาก Google Drive ไม่สำเร็จ';
      try { const parsed = await response.json(); if (parsed?.error) message = parsed.error; } catch {}
      throw Error(message);
    }
    const blob = await response.blob();
    const encoded = response.headers.get('X-File-Name') || '';
    let filename = 'gdrive.zip';
    try { if (encoded) filename = decodeURIComponent(encoded); } catch {}
    if (!/\.zip$/i.test(filename)) filename += '.zip';
    const file = new File([blob], filename, { type: 'application/zip' });
    if (input) input.value = '';
    await loadMobileImportFile(file);
  }));
  $('#mobile-import-list')?.addEventListener('click', () => runMobile(async () => {
    const list = $('#mobile-import-staged-list');
    list.replaceChildren();
    const recovery=await api('/api/field-survey/recovery');
    if(recovery.pending || recovery.problems?.length){const note=document.createElement('p');note.className='warn-box';note.textContent='พบงานนำเข้าภาพค้าง '+recovery.pending+' ไฟล์ · เลือกชุดที่พักไว้เพื่อตรวจและนำเข้าซ้ำ ระบบจะตรวจไฟล์เดิมและทำต่อ'+(recovery.problems?.length?' · มีไฟล์ที่ต้องตรวจเพิ่มเติม '+recovery.problems.length+' รายการ':'');list.append(note);}
    const { staged } = await api('/api/field-survey/staged');
    if (!staged.length) {const note=document.createElement('p');note.textContent='ยังไม่มีชุดผลสำรวจที่พักไว้';list.append(note);return;}
    for (const entry of staged) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'secondary small';
      button.textContent = `ตรวจชุด ${entry.branch || 'ไม่ระบุสาขา'} · ${entry.count} หน่วย · ${new Date(entry.createdAt).toLocaleString('th-TH')} · ${(entry.bytes / 1048576).toFixed(1)} MB`;
      button.addEventListener('click', () => runMobile(async () => {
        const record = await api(`/api/field-survey/staged-file?id=${encodeURIComponent(entry.id)}`);
        const preview = await api('/api/field-survey/import', { action: 'preview', data: record.payload, year: record.fallbackYear });
        preview.stageId = entry.id;
        if ($('#mobile-import-year')) $('#mobile-import-year').value = record.fallbackYear;
        showMobileImportPreview(record.payload, preview, record.fallbackYear);
      }));
      list.append(button);
    }
  }));
  $('#mobile-import-cleanup')?.addEventListener('click', () => runMobile(async () => {
    const statusEl = $('#mobile-import-status');
    const status = await api('/api/staging/status');
    const ttl = status.ttlDays || 30;
    const totalBytes = (status.imports?.bytes || 0) + (status.assets?.bytes || 0);
    if (!window.confirm(
      `ลบไฟล์พักนำเข้าที่เก่ากว่า ${ttl} วัน ใช่หรือไม่?\n\n` +
      `ไฟล์พัก: ${status.imports?.count || 0} ชุด · ภาพพัก: ${status.assets?.count || 0} ภาพ · รวม ${(totalBytes / 1048576).toFixed(1)} MB\n\n` +
      `ภาพที่นำเข้าฐานแล้วและฐานข้อมูลจะไม่ถูกลบ\n` +
      `ไฟล์พักที่ยังไม่นำเข้าและเก่ากว่า ${ttl} วันจะถูกลบ (ต้นฉบับยังอยู่ในมือถือ)\n\n` +
      `กด “ตกลง” เพื่อลบ หรือ “ยกเลิก” เพื่อเก็บไว้`
    )) return;
    const result = await api('/api/staging/cleanup', { confirmed: true, olderThanDays: ttl });
    if (statusEl) statusEl.textContent = `✓ ล้างไฟล์พักแล้ว: ${result.deletedStages} ชุด · ${result.deletedAssets} ภาพ · คืนพื้นที่ ${(result.freedBytes / 1048576).toFixed(1)} MB`;
  }));
  $('#mobile-import-commit')?.addEventListener('click', () => runMobile(async () => {
    if (!pendingMobileImport || !pendingMobilePreview) return;
    const statusEl = $('#mobile-import-status');
    if (statusEl) statusEl.textContent = 'กำลังบันทึกผลสำรวจจากมือถือลงฐานข้อมูลหลัก…';
    const pcReviewer = String($('#mobile-import-reviewer')?.value || '').trim();
    if (!pcReviewer) { if (statusEl) statusEl.textContent = 'กรุณาระบุชื่อเจ้าหน้าที่'; return; }
    const selections = {};
    for (const choice of $('#mobile-import-comparison')?.querySelectorAll('input[type="checkbox"]') || []) {
      if (!choice.checked) continue;
      (selections[choice.dataset.unitId] ||= []).push(Number(choice.dataset.factor));
    }
    if (!window.confirm('นำเข้า JSON แทนที่ผลสำรวจเดิมใช่หรือไม่?\n\nผลสำรวจและภาพเดิมของหน่วยที่อยู่ในไฟล์นี้จะถูกลบและแทนที่ด้วยข้อมูลที่นำเข้า โดยไม่มีการสำรองก่อนนำเข้า\nหน่วยต้นทาง ชั้น GIS และงานของหน่วยที่ไม่อยู่ในไฟล์จะไม่ถูกลบ\nชุดภาพที่แบ่งหลายไฟล์จะลบข้อมูลเดิมเฉพาะครั้งแรกของชุดนั้น\n\nกด “ตกลง” เพื่อนำเข้า หรือ “ยกเลิก” เพื่อเก็บข้อมูลเดิมไว้')) {
      if (statusEl) statusEl.textContent = 'ยกเลิกนำเข้า ข้อมูลเดิมยังอยู่';
      return;
    }
    const saved = await api('/api/field-survey/import', { action: 'commit', stageId: pendingMobileStageId,
      signature: pendingMobilePreview.signature, pcReviewer, selections, replaceConfirmed:true });
    resetPreview();
    if(queuedMobileFiles.length){
      const next=document.createElement('button');next.type='button';next.textContent='ตรวจไฟล์ถัดไป (เหลือ '+queuedMobileFiles.length+')';
      next.onclick=()=>runMobile(async()=>{next.remove();await loadMobileImportFile(queuedMobileFiles.shift());});
      $('#mobile-import-staged-list').replaceChildren(next);
    }
    if (statusEl) {
      const bundleProgress = saved.bundleProgress;
      const bundleIncomplete = Boolean(bundleProgress && (bundleProgress.received < bundleProgress.total || bundleProgress.incompleteParts > 0));
      statusEl.textContent = (bundleIncomplete ? `⚠️ นำเข้าแล้ว แต่ชุดภาพยังไม่ครบ` : `✓ นำเข้าแทนที่สำเร็จ`) + (bundleProgress ? ` · รับครบจริง ${bundleProgress.received}/${bundleProgress.total} ชุด · ประมวลผล ${bundleProgress.processed} ชุด · ภาพรับแล้ว ${bundleProgress.acceptedPhotos}/${bundleProgress.expectedPhotos} ภาพในชุดที่ประมวลผล${bundleProgress.incompleteParts ? ` · ยังไม่ครบ ${bundleProgress.incompleteParts} ชุด (ภาพที่ข้าม ${bundleProgress.skippedPhotos}) ให้ตรวจเหตุผลก่อนล้างมือถือ` : ''}` : '')
        + (saved.cleanupWarnings?.length ? ` · คำเตือน: ${saved.cleanupWarnings.join(' / ')}` : '')
        + (saved.importedCount ? ` · อัปเดตปัจจัย ${saved.importedCount.toLocaleString('th-TH')} หน่วย` : '')
        + (saved.recordedRounds ? ` · บันทึกรอบลงพื้นที่ ${saved.recordedRounds.toLocaleString('th-TH')} รอบ` : '')
        + missingF6Text(saved.missingF6Evidence) + missingF7Text(saved.missingF7Evidence)
        + (saved.savedPhotos ? ` · เพิ่มภาพใหม่ ${saved.savedPhotos.toLocaleString('th-TH')} ภาพไว้ที่ app/data/field-photos/` : '')
        + (saved.duplicatePhotos ? ` · ข้ามรูปซ้ำเดิม ${saved.duplicatePhotos.toLocaleString('th-TH')} ภาพ` : '')
        + (saved.staleUnits?.length ? ` · ข้าม ${saved.staleUnits.length} หน่วยที่แนวเขตคนละรุ่นหรือไม่ระบุรุ่น` : '')
        + (saved.stalePhotoCount ? ` · ข้ามภาพเก่าหรือไม่ระบุรุ่น ${saved.stalePhotoCount} ภาพ` : '')
        + (saved.skippedConflicts ? ` · ไม่รับค่าที่ต่างจาก PC ใน ${saved.skippedConflicts} หน่วย` : '')
        + (!saved.importedCount && !saved.recordedRounds && !saved.savedPhotos ? ' (ไม่มีข้อมูลใหม่เพิ่มเติมจากรอบเดิม)' : '');
    }
    bulkViewportKey = '';
    await loadUnits();
    if (selected?.unit?.id) await switchToUnit(selected.unit.id);
    else if (selected) drawMap(selected);
  }));


})();

// --- Sales Parcel Survey Module (งานสำรวจข้อมูลซื้อขาย · Sell Excel -> Parcel) ---
(function initSalesSurveyControls() {
  const panel = $('#sales-survey-panel');
  if (!panel) return;
  const statusEl = $('#sales-import-status');
  const fieldStatusEl = $('#sales-field-status');
  const summaryBar = $('#sales-summary-bar');
  const tbody = $('#sales-parcels-tbody');
  let salesLoadedOnce = false;

  const salesQueryParams = () => {
    const p = new URLSearchParams();
    const amphur = ($('#sales-filter-amphur')?.value || '').trim();
    const tumbon = ($('#sales-filter-tumbon')?.value || '').trim();
    const year = ($('#sales-filter-year')?.value || '').trim();
    const q = ($('#sales-filter-q')?.value || '').trim();
    if (amphur) p.set('amphur', amphur);
    if (tumbon) p.set('tumbon', tumbon);
    if (year) p.set('year', year);
    if (q) p.set('q', q);
    return p;
  };

  const syncExportLinks = () => {
    const qs = salesQueryParams().toString();
    const suffix = qs ? `?${qs}` : '';
    if ($('#sales-export-gpkg')) $('#sales-export-gpkg').href = `/api/sales/export-gpkg${suffix}`;
    if ($('#sales-export-csv')) $('#sales-export-csv').href = `/api/sales/export-csv${suffix}`;
  };

  const populateSelect = (sel, values, emptyLabel) => {
    if (!sel) return;
    const prev = sel.value;
    sel.replaceChildren();
    const opt0 = document.createElement('option');
    opt0.value = '';
    opt0.textContent = emptyLabel;
    sel.append(opt0);
    for (const v of values || []) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      sel.append(opt);
    }
    if (prev && values?.includes(prev)) sel.value = prev;
  };

  const fmtNum = v => (v != null && v !== '' && Number.isFinite(Number(v))) ? Number(v).toLocaleString('th-TH') : '—';

  let latestSellFile = null;
  async function loadSalesFiles() {
    const sel = $('#sales-file-select');
    if (!sel) return;
    try {
      const res = await api('/api/sales/files');
      const files = res.files || [];
      latestSellFile = files[0] || null;
      sel.replaceChildren();
      if (!files.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'ยังไม่มีไฟล์ .xlsx ในโฟลเดอร์ app/sell/';
        sel.append(opt);
        return;
      }
      for (const f of files) {
        const opt = document.createElement('option');
        opt.value = f.name;
        opt.textContent = `${f.name} (${(f.bytes / 1048576).toFixed(2)} MB)`;
        sel.append(opt);
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = `ตรวจโฟลเดอร์ Sell ไม่สำเร็จ: ${e.message}`;
    }
  }

  async function loadSalesParcels() {
    syncExportLinks();
    try {
      const p = salesQueryParams();
      p.set('limit', '200');
      const data = await api(`/api/sales/parcels?${p.toString()}`);
      populateSelect($('#sales-filter-amphur'), data.amphurs, 'ทุกอำเภอ');
      populateSelect($('#sales-filter-tumbon'), data.tumbons, 'ทุกตำบล');
      populateSelect($('#sales-filter-year'), data.years, 'ทุกปี');
      if (statusEl && !statusEl.textContent && latestSellFile && data.total > 0) {
        const lastImportedMs = data.lastImportedAt ? Date.parse(data.lastImportedAt) : 0;
        const fileMs = latestSellFile.updatedAt ? Date.parse(latestSellFile.updatedAt) : 0;
        if (latestSellFile.name !== data.sourceFile || (fileMs && lastImportedMs && fileMs > lastImportedMs)) {
          statusEl.textContent = `⚠️ พบไฟล์ Excel ใหม่กว่าในโฟลเดอร์ Sell (${latestSellFile.name}) — กด “โหลดและเชื่อมกับ Parcel” เพื่ออัปเดตได้ทันที (ระบบจะไม่ลบผลสำรวจและภาพถ่ายเดิม)`;
        }
      }
      if (summaryBar) {
        if (data.total > 0) {
          summaryBar.hidden = false;
          summaryBar.replaceChildren();
          const chips = [
            `แปลงซื้อขายในฐาน: ${Number(data.total || 0).toLocaleString('th-TH')} แปลง`,
            `แสดงตามตัวกรอง: ${Number(data.filteredCount || 0).toLocaleString('th-TH')} แปลง`,
            `สำรวจภาคสนามแล้ว: ${Number(data.withSurveys || 0).toLocaleString('th-TH')} แปลง`,
            `มีภาพถ่ายแปลง: ${Number(data.withPhotos || 0).toLocaleString('th-TH')} แปลง`
          ];
          for (const text of chips) {
            const span = document.createElement('span');
            span.className = 'badge';
            span.textContent = text;
            summaryBar.append(span);
          }
        } else {
          summaryBar.hidden = true;
        }
      }
      if (!tbody) return;
      tbody.replaceChildren();
      const rows = data.parcels || [];
      if (!rows.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 8;
        td.className = 'muted';
        td.textContent = (data.total > 0)
          ? 'ไม่พบแปลงที่ตรงกับตัวกรองนี้'
          : 'ยังไม่มีข้อมูลแปลงซื้อขายในฐาน — กด “โหลดและเชื่อมกับ Parcel” ด้านบน';
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const r of rows) {
        const tr = document.createElement('tr');
        const areaTxt = `${r.nrai ?? 0}-${r.nnhan ?? 0}-${r.nwah ?? 0}`;
        const priceTxt = `${fmtNum(r.reg_amt)} บ. (${fmtNum(r.reg_amt_p_wah)} บ./ตร.ว.)`;
        const constrTxt = [
          r.constr_code || r.constr_code_trd || '',
          r.constr_year ? `ปี ${r.constr_year}` : '',
          r.area_constr ? `${fmtNum(r.area_constr)} ตร.ม.` : '',
          r.constr_amt ? `${fmtNum(r.constr_amt)} บ.` : ''
        ].filter(Boolean).join(' · ') || '—';
        const cells = [
          r.id,
          `${r.amphur_name || '—'} / ${r.tumbon_name || '—'}`,
          `${r.chanod_no || '—'} / ${r.survey_no || '—'}`,
          areaTxt,
          r.reg_date || '—',
          priceTxt,
          constrTxt
        ];
        for (const text of cells) {
          const td = document.createElement('td');
          td.textContent = text;
          tr.append(td);
        }
        const tdSurvey = document.createElement('td');
        if (r.latest_survey) {
          const info = document.createElement('div');
          info.textContent = [
            r.latest_survey.land_condition || '',
            r.latest_survey.constr_status || '',
            r.latest_survey.market_price_p_wah != null ? `ตลาด ${fmtNum(r.latest_survey.market_price_p_wah)} บ./ตร.ว.` : '',
            r.latest_survey.note || ''
          ].filter(Boolean).join(' · ') || 'บันทึกแล้ว';
          tdSurvey.append(info);
        }
        if (r.photos?.length) {
          const wrap = document.createElement('div');
          wrap.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;margin-top:4px';
          for (const ph of r.photos) {
            const a = document.createElement('a');
            a.href = `/api/sales/photos/file?id=${encodeURIComponent(ph.id)}`;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.title = ph.filename;
            const img = document.createElement('img');
            img.src = `/api/sales/photos/file?id=${encodeURIComponent(ph.id)}&thumbnail=1`;
            img.alt = ph.filename;
            img.loading = 'lazy';
            img.style.cssText = 'width:44px;height:44px;object-fit:cover;border-radius:4px;border:1px solid #cbd5e1';
            a.append(img);
            wrap.append(a);
          }
          tdSurvey.append(wrap);
        } else if (!r.latest_survey) {
          const mutedSpan = document.createElement('span');
          mutedSpan.className = 'muted';
          mutedSpan.textContent = 'รอสำรวจ ';
          tdSurvey.append(mutedSpan);
        }
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'secondary small';
        editBtn.style.marginTop = '4px';
        editBtn.textContent = '✏️ กรอก/เพิ่มภาพ';
        editBtn.addEventListener('click', () => openSalesEditor(r));
        tdSurvey.append(editBtn);
        tr.append(tdSurvey);
        tbody.append(tr);
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = `โหลดรายการแปลงซื้อขายไม่สำเร็จ: ${e.message}`;
    }
  }

  const runSales = async fn => {
    try { await fn(); } catch (e) {
      if (statusEl) statusEl.textContent = `✕ ${e.message}`;
    }
  };

  panel.addEventListener('toggle', () => {
    if (panel.open) {
      loadSalesFiles().then(() => loadSalesParcels());
    }
  });

  $('#sales-import-folder-btn')?.addEventListener('click', () => runSales(async () => {
    const fileName = ($('#sales-file-select')?.value || '').trim();
    const branch = ($('#filter-branch')?.value || '').trim();
    if (statusEl) statusEl.textContent = 'กำลังอ่านไฟล์ Excel กรอง ข + Num_reg=1 และเชื่อมกับรูปแปลงใน GPKG…';
    const res = await api('/api/sales/import', { fileName, branch }, 180000);
    const st = res.stats || {};
    const mg = res.merge || {};
    if (statusEl) {
      statusEl.textContent = `✓ อัปเดตสำเร็จ (${res.sourceFile}): ทั้งหมด ${fmtNum(st.totalRows)} แถว → เชื่อมติด ${fmtNum(st.matchedCount)} แปลง (เพิ่มใหม่ ${fmtNum(mg.addedCount)}, อัปเดต ${fmtNum(mg.updatedCount)}, คงเดิม ${fmtNum(mg.unchangedCount)} · คงผลสำรวจ ${fmtNum(mg.preservedSurveys)} รอบ และภาพ ${fmtNum(mg.preservedPhotos)} ภาพ)`;
      if (st.unmatchedCount) statusEl.textContent += ` · ยังเชื่อมไม่ได้ ${fmtNum(st.unmatchedCount)} แปลง`;
      if (st.reviewCount) statusEl.textContent += ` · รอตรวจรหัสรูปแปลงหรือเลขโฉนด ${fmtNum(st.reviewCount)} แปลง`;
    }
    await loadSalesParcels();
  }));

  $('#sales-excel-file')?.addEventListener('change', ev => runSales(async () => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const branch = ($('#filter-branch')?.value || '').trim();
    if (statusEl) statusEl.textContent = `กำลังอัปโหลดและเชื่อมไฟล์ ${file.name}…`;
    const buf = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < buf.length; i += chunk) {
      binary += String.fromCharCode(...buf.subarray(i, i + chunk));
    }
    const res = await api('/api/sales/import', { fileName: file.name, branch, base64: btoa(binary) }, 180000);
    const st = res.stats || {};
    if (statusEl) {
      statusEl.textContent = `✓ เชื่อมสำเร็จ (${file.name}): ทั้งหมด ${fmtNum(st.totalRows)} แถว → เชื่อมติด ${fmtNum(st.matchedCount)} แปลง (ยังเชื่อมไม่ได้ ${fmtNum(st.unmatchedCount)} แปลง)`;
      if (st.reviewCount) statusEl.textContent += ` · รอตรวจรหัสรูปแปลงหรือเลขโฉนด ${fmtNum(st.reviewCount)} แปลง`;
    }
    await loadSalesParcels();
  }));

  ['#sales-filter-amphur', '#sales-filter-tumbon', '#sales-filter-year'].forEach(sel => {
    $(sel)?.addEventListener('change', () => loadSalesParcels());
  });
  let searchTimer = null;
  $('#sales-filter-q')?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadSalesParcels(), 250);
  });

  $('#sales-export-pack')?.addEventListener('click', () => {
    const qs = salesQueryParams().toString();
    const a = document.createElement('a');
    a.href = `/api/sales/export-pack${qs ? `?${qs}` : ''}`;
    a.download = '';
    document.body.append(a);
    a.click();
    setTimeout(() => a.remove(), 200);
  });

  $('#sales-import-field-file')?.addEventListener('change', ev => runSales(async () => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (!files.length) return;
    let totalMatched = 0, totalPhotos = 0, totalSkipped = 0, totalMissing = 0;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (fieldStatusEl) fieldStatusEl.textContent = `กำลังนำเข้าไฟล์ (${i + 1}/${files.length}): ${file.name}…`;
      const data = /\.zip$/i.test(file.name)
        ? await importFieldBundle(file, async (blob, hash, mime) => {
            const response = await fetch('/api/field-survey/photo-asset?' + new URLSearchParams({ sha256: hash, mime }), {
              method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: blob
            });
            if (!response.ok) throw Error((await response.json()).error || 'พักภาพไม่สำเร็จ');
          }, (label, n, total) => {
            if (fieldStatusEl) fieldStatusEl.textContent = `${label} ${n}/${total} · ${file.name}`;
          })
        : JSON.parse(await file.text());
      if (!data || data.packType!=='sales_parcels' || !Array.isArray(data.results)) throw Error('ไฟล์นี้ไม่ใช่ผลสำรวจแปลงซื้อขาย');
      if (!window.confirm('นำเข้า JSON ผลสำรวจแปลงซื้อขายใช่หรือไม่?\n\nผลสำรวจและภาพเดิมของแปลงที่อยู่ในไฟล์นี้จะถูกลบและแทนที่ด้วยข้อมูลใหม่ โดยไม่มีการสำรองก่อนนำเข้า\nข้อมูลแปลงต้นทางและงานของแปลงที่ไม่อยู่ในไฟล์จะยังคงอยู่\n\nกด “ตกลง” เพื่อนำเข้า หรือ “ยกเลิก” เพื่อเก็บข้อมูลเดิม')) { if(fieldStatusEl)fieldStatusEl.textContent='ยกเลิกนำเข้า ข้อมูลเดิมยังอยู่';return; }
      const res = await api('/api/sales/import-field', { data, replaceConfirmed:true }, 180000);
      if(res.cleanupWarnings?.length && fieldStatusEl)fieldStatusEl.textContent=res.cleanupWarnings.join(' / ');
      totalMatched += Number(res.matchedParcels || 0);
      totalPhotos += Number(res.savedPhotos || 0);
      totalSkipped += Number(res.skippedPhotos || 0);
      totalMissing += Number(res.missingParcels || 0);
    }
    if (fieldStatusEl) {
      fieldStatusEl.textContent = `✓ นำเข้าผลสำรวจแปลงซื้อขายสำเร็จ: จับคู่ได้ ${totalMatched} แปลง · บันทึกและตั้งชื่อภาพใหม่ ${totalPhotos} ภาพไว้ที่ app/data/sales-photos/`
        + (totalSkipped ? ` · ข้ามภาพซ้ำ ${totalSkipped} ภาพ` : '')
        + (totalMissing ? ` · ไม่พบรหัสแปลงในฐาน ${totalMissing} รายการ` : '');
    }
    await loadSalesParcels();
  }));

  // Direct PC editing & photo upload for sales parcels (no GPS required)
  const readFileAsDataUrl = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(Error(`อ่านไฟล์ ${file.name} ไม่สำเร็จ`));
    reader.readAsDataURL(file);
  });
  let editingSalesParcel = null;
  let pendingSalesFiles = [];

  function openSalesEditor(parcel) {
    const box = $('#sales-edit-box');
    if (!box || !parcel) return;
    editingSalesParcel = parcel;
    pendingSalesFiles = [];
    box.hidden = false;
    if ($('#sales-edit-title')) $('#sales-edit-title').textContent = `✏️ แก้ไขแปลง ${parcel.id} · โฉนด ${parcel.chanod_no || '—'} · ต.${parcel.tumbon_name || '—'} อ.${parcel.amphur_name || '—'}`;
    if ($('#sales-edit-land-cond')) $('#sales-edit-land-cond').value = parcel.latest_survey?.land_condition || '';
    if ($('#sales-edit-constr-status')) $('#sales-edit-constr-status').value = parcel.latest_survey?.constr_status || '';
    if ($('#sales-edit-market-price')) $('#sales-edit-market-price').value = parcel.latest_survey?.market_price_p_wah ?? '';
    if ($('#sales-edit-reviewer')) $('#sales-edit-reviewer').value = parcel.latest_survey?.reviewer || (localStorage.getItem(REVIEWER_KEY) || '');
    if ($('#sales-edit-note')) $('#sales-edit-note').value = parcel.latest_survey?.note || '';
    if ($('#sales-edit-photo-input')) $('#sales-edit-photo-input').value = '';
    if ($('#sales-edit-photo-picked')) $('#sales-edit-photo-picked').textContent = '';
    if ($('#sales-edit-status')) $('#sales-edit-status').textContent = '';
    const photosWrap = $('#sales-edit-photos-list');
    if (photosWrap) {
      photosWrap.replaceChildren();
      for (const ph of parcel.photos || []) {
        const card = document.createElement('div');
        card.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:3px;padding:4px;border:1px solid #cbd5e1;border-radius:6px;background:#fff';
        const a = document.createElement('a');
        a.href = `/api/sales/photos/file?id=${encodeURIComponent(ph.id)}`;
        a.target = '_blank'; a.rel = 'noopener noreferrer';
        const img = document.createElement('img');
        img.src = `/api/sales/photos/file?id=${encodeURIComponent(ph.id)}&thumbnail=1`;
        img.alt = ph.filename;
        img.style.cssText = 'width:68px;height:52px;object-fit:cover;border-radius:4px';
        a.append(img);
        const cap = document.createElement('span');
        cap.style.cssText = 'font-size:10px;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
        cap.title = ph.filename; cap.textContent = ph.filename;
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'secondary small'; del.textContent = 'ลบภาพ';
        del.style.cssText = 'font-size:10px;padding:2px 6px';
        del.onclick = async () => {
          if (!window.confirm(`ลบภาพ ${ph.filename} ใช่หรือไม่?`)) return;
          try {
            await api('/api/sales/photos/delete', { photoId: ph.id });
            card.remove();
            await loadSalesParcels();
          } catch (e) { alert(e.message); }
        };
        card.append(a, cap, del);
        photosWrap.append(card);
      }
    }
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  $('#sales-edit-close')?.addEventListener('click', () => {
    editingSalesParcel = null;
    pendingSalesFiles = [];
    if ($('#sales-edit-box')) $('#sales-edit-box').hidden = true;
  });

  $('#sales-edit-photo-input')?.addEventListener('change', ev => {
    pendingSalesFiles = Array.from(ev.target.files || []);
    if ($('#sales-edit-photo-picked')) {
      $('#sales-edit-photo-picked').textContent = pendingSalesFiles.length
        ? `เลือกไว้ ${pendingSalesFiles.length} ภาพ (จะบันทึกเมื่อกดปุ่มบันทึกด้านล่าง)`
        : '';
    }
  });

  $('#sales-edit-save')?.addEventListener('click', () => runSales(async () => {
    if (!editingSalesParcel) return;
    const stEl = $('#sales-edit-status');
    const saveBtn = $('#sales-edit-save');
    if (saveBtn) saveBtn.disabled = true;
    if (stEl) stEl.textContent = 'กำลังบันทึกข้อมูลและภาพแปลง…';
    try {
      const reviewer = ($('#sales-edit-reviewer')?.value || '').trim();
      if (reviewer) try { localStorage.setItem(REVIEWER_KEY, reviewer); } catch {}
      const isAerial = Boolean($('#sales-edit-photo-aerial')?.checked);
      const photos = [];
      for (const f of pendingSalesFiles) {
        const dataUrl = await readFileAsDataUrl(f);
        photos.push({
          dataUrl,
          filename: f.name,
          captureKind: isAerial ? 'aerial' : '',
          takenAt: f.lastModified ? new Date(f.lastModified).toISOString() : new Date().toISOString()
        });
      }
      const res = await api('/api/sales/parcel-update', {
        parcelId: editingSalesParcel.id,
        reviewer,
        surveyStatus: 'ready',
        landCondition: $('#sales-edit-land-cond')?.value || '',
        constrStatus: $('#sales-edit-constr-status')?.value || '',
        marketPricePWah: ($('#sales-edit-market-price')?.value || '').trim(),
        note: ($('#sales-edit-note')?.value || '').trim(),
        photos
      }, 180000);
      pendingSalesFiles = [];
      if ($('#sales-edit-photo-input')) $('#sales-edit-photo-input').value = '';
      if ($('#sales-edit-photo-picked')) $('#sales-edit-photo-picked').textContent = '';
      if (stEl) {
        stEl.textContent = `✓ บันทึกแปลง ${editingSalesParcel.id} สำเร็จ`
          + (res.savedPhotos ? ` · เพิ่มภาพใหม่ ${res.savedPhotos} ภาพ` : '')
          + (res.skippedPhotos ? ` · ข้ามภาพซ้ำ ${res.skippedPhotos} ภาพ` : '');
      }
      await loadSalesParcels();
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }));

  // Direct PC photo upload for Road Units (no GPS required)
  $('#pc-unit-photo-input')?.addEventListener('change', async ev => {
    const files = Array.from(ev.target.files || []);
    ev.target.value = '';
    if (!files.length || !selected?.unit?.id) return;
    const stEl = $('#pc-unit-photo-status');
    if (stEl) stEl.textContent = `กำลังอัปโหลด ${files.length} ภาพเข้าหน่วย ${selected.unit.code || selected.unit.id}…`;
    try {
      const isAerial = Boolean($('#pc-unit-photo-aerial')?.checked);
      const reviewer = (localStorage.getItem(REVIEWER_KEY) || '').trim();
      const photos = [];
      for (const f of files) {
        const dataUrl = await readFileAsDataUrl(f);
        photos.push({
          dataUrl,
          filename: f.name,
          captureKind: isAerial ? 'aerial' : '',
          takenAt: f.lastModified ? new Date(f.lastModified).toISOString() : new Date().toISOString()
        });
      }
      const res = await api('/api/field-photos/upload', { unitId: selected.unit.id, reviewer, photos }, 180000);
      if (stEl) {
        stEl.textContent = `✓ อัปโหลดสำเร็จ ${res.savedPhotos} ภาพ`
          + (res.skippedPhotos ? ` (ข้ามภาพซ้ำ ${res.skippedPhotos} ภาพ)` : '');
      }
      await switchToUnit(selected.unit.id);
    } catch (e) {
      if (stEl) stEl.textContent = `✕ ${e.message}`;
    }
  });
})();

// --- Basemap 1:4000 UTM Grid (SHP_4000_47 / SHP_4000_48) ---
let basemapGridCells = [];
let basemapGridTotal = 0;
let basemapGridKey = '';
let basemapGridTimer = null;

function requestBasemapGridViewport(cx, cy, worldSize, width, height) {
  if (!basemapGridTotal && basemapGridKey === '__empty__') return;
  const x0 = cx - width / 2, x1 = cx + width / 2;
  const y0 = cy - height / 2, y1 = cy + height / 2;
  const west = (x0 / worldSize) * 360 - 180;
  const east = (x1 / worldSize) * 360 - 180;
  const yToLat = y => (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * y / worldSize)));
  const north = yToLat(y0);
  const south = yToLat(y1);
  if (![south, west, north, east].every(Number.isFinite)) return;
  const key = [south.toFixed(3), west.toFixed(3), north.toFixed(3), east.toFixed(3)].join(',');
  if (key === basemapGridKey) return;
  clearTimeout(basemapGridTimer);
  basemapGridTimer = setTimeout(async () => {
    try {
      const res = await api(`/api/basemap-grid?south=${south}&west=${west}&north=${north}&east=${east}`);
      basemapGridTotal = Number(res.total || 0);
      basemapGridKey = basemapGridTotal ? key : '__empty__';
      basemapGridCells = res.cells || [];
      if (selected) drawMap(selected);
    } catch {}
  }, 140);
}

function drawBasemapGrid4000(ctx, project, showGoogle) {
  if (!basemapGridCells.length) return;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = showGoogle ? 'rgba(255, 255, 255, 0.42)' : 'rgba(71, 85, 105, 0.42)';
  ctx.font = '600 11px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const cell of basemapGridCells) {
    if (!cell.geometry) continue;
    drawPolygonGeometry(ctx, cell.geometry, project);
    ctx.stroke();
    if (cell.u3 && cell.bbox?.length === 4 && cell.c?.length === 2) {
      const [xMin] = project(cell.bbox[1], cell.bbox[0]);
      const [xMax] = project(cell.bbox[3], cell.bbox[2]);
      if (Math.abs(xMax - xMin) >= 26) {
        const [lx, ly] = project(cell.c[0], cell.c[1]);
        if (showGoogle) {
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
          ctx.strokeText(cell.u3, lx, ly);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.fillText(cell.u3, lx, ly);
          ctx.lineWidth = 1;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
        } else {
          ctx.fillStyle = 'rgba(51, 65, 85, 0.78)';
          ctx.fillText(cell.u3, lx, ly);
        }
      }
    }
  }
  ctx.restore();
}

(function initBasemapGridControls() {
  const pathInput = $('#basemap-gdb-path');
  const browseBtn = $('#basemap-gdb-browse');
  const inspectBtn = $('#basemap-gdb-inspect');
  const layerSel = $('#basemap-grid-layer');
  const importBtn = $('#basemap-grid-import');
  const statusEl = $('#basemap-grid-status');
  if (!pathInput) return;

  async function loadGridSummary() {
    try {
      const info = await api('/api/basemap-grid');
      basemapGridTotal = Number(info.total || 0);
      basemapGridKey = basemapGridTotal ? '' : '__empty__';
      if (statusEl && basemapGridTotal > 0) {
        statusEl.textContent = `✓ มีระวาง 1:4000 ในฐานแล้ว ${basemapGridTotal.toLocaleString('th-TH')} ระวาง (${info.sourceLayer || ''} · ${info.sourceFile || ''} · ${info.srcCrs || ''})`;
      }
    } catch {}
  }

  async function inspectBasemap() {
    const p = (pathInput.value || '').trim();
    if (!p) { if (statusEl) statusEl.textContent = 'กรุณาเลือกหรือวาง path ของโฟลเดอร์ Basemap .gdb'; return; }
    if (inspectBtn) inspectBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'กำลังตรวจชั้นข้อมูลระวางใน Basemap GDB…';
    try {
      const res = await api('/api/basemap-grid/inspect', { path: p }, 120000);
      pathInput.value = res.path || p;
      const layers = res.layers || [];
      layerSel.replaceChildren();
      if (!layers.length) {
        layerSel.append(new Option('ไม่พบชั้น Polygon ใน GDB นี้', ''));
        layerSel.disabled = true;
        importBtn.disabled = true;
        if (statusEl) statusEl.textContent = 'ไม่พบชั้น Polygon ใน GDB นี้';
        return;
      }
      const recLayers = layers.filter(l => l.recommended);
      if (recLayers.length > 1) {
        layerSel.append(new Option(`★ รวมทุกชั้น 1:4000 (${recLayers.map(l => l.name).join(' + ')})`, '__ALL_4000__'));
      }
      for (const l of layers) {
        const tag = l.recommended ? ' ★ แนะนำ (1:4000)' : (l.hasUtmmap3 ? ' (มี UTMMAP3)' : '');
        const label = `${l.name} (${Number(l.count || 0).toLocaleString('th-TH')} ระวาง · ${l.crs || 'ไม่ทราบ CRS'})${tag}`;
        layerSel.append(new Option(label, l.name));
      }
      layerSel.disabled = false;
      if (recLayers.length > 1) layerSel.value = '__ALL_4000__';
      else if (recLayers.length === 1) layerSel.value = recLayers[0].name;
      else layerSel.value = layers[0].name;
      importBtn.disabled = !layerSel.value;
      if (statusEl) statusEl.textContent = `พบ ${layers.length} ชั้นข้อมูล เลือกชั้นระวาง 1:4000 แล้วกด “นำเข้าระวาง 1:4000 (รวมลง GPKG)”`;
    } catch (e) {
      if (statusEl) statusEl.textContent = `✕ ${e.message}`;
    } finally {
      if (inspectBtn) inspectBtn.disabled = false;
    }
  }

  browseBtn?.addEventListener('click', async () => {
    browseBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'กำลังเปิดหน้าต่างเลือกโฟลเดอร์ Basemap .gdb…';
    try {
      const picked = await api('/api/gdb/pick', { initialPath: (pathInput.value || '').trim() });
      if (picked.cancelled) {
        if (statusEl) statusEl.textContent = 'ยกเลิกการเลือกโฟลเดอร์';
        return;
      }
      if (picked.path) {
        pathInput.value = picked.path;
        if (/\.gdb[\\/]?$/i.test(picked.path)) await inspectBasemap();
        else if (statusEl) statusEl.textContent = 'กรุณาเลือกโฟลเดอร์ที่ลงท้ายด้วย .gdb';
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = `✕ ${e.message}`;
    } finally {
      browseBtn.disabled = false;
    }
  });

  inspectBtn?.addEventListener('click', inspectBasemap);
  layerSel?.addEventListener('change', () => { if (importBtn) importBtn.disabled = !layerSel.value; });

  importBtn?.addEventListener('click', async () => {
    const p = (pathInput.value || '').trim();
    const layer = (layerSel.value || '').trim();
    if (!p || !layer) return;
    importBtn.disabled = true;
    if (statusEl) statusEl.textContent = `กำลังแปลงพิกัดชั้น ${layer} (Indian 1975 → WGS84) และบันทึกลงฐาน + GPKG…`;
    try {
      const branch = ($('#filter-branch')?.value || $('#gdb-branch')?.value || '').trim();
      const res = await api('/api/basemap-grid/import', { path: p, layer, branch }, 240000);
      basemapGridTotal = Number(res.count || 0);
      basemapGridKey = '';
      if (statusEl) {
        const filterNote = res.filteredByGpkg ? ` (คัดจากทั้งหมด ${Number(res.totalInGdb || 0).toLocaleString('th-TH')} ระวาง เฉพาะที่สัมผัสหน่วยถนน/รูปแปลง)` : '';
        statusEl.textContent = `✓ นำเข้าสำเร็จ ${basemapGridTotal.toLocaleString('th-TH')} ระวาง${filterNote} (${res.layer} · ${res.srcCrs})`
          + (res.addedToGpkg ? ` · บันทึกชั้น utm_grid_4000 รวมใน ${res.gpkgFile} แล้ว` : '');
      }
      if (selected) drawMap(selected);
    } catch (e) {
      if (statusEl) statusEl.textContent = `✕ ${e.message}`;
    } finally {
      importBtn.disabled = false;
    }
  });

  $('#map-grid-4000')?.addEventListener('change', () => {
    if (!selected) return;
    if ($('#map-grid-4000').checked) basemapGridKey = '';
    drawMap(selected);
  });

  loadGridSummary();
})();

run(async () => {
  await Promise.all([loadUnits(), loadProvinces(), loadReferenceDatasets()]);
  const sourceCheck = await api('/api/source-reconciliation');
  const sourceWarning = $('#source-reconciliation-warning');
  if (sourceWarning && sourceCheck.available && sourceCheck.needsReview) {
    sourceWarning.hidden = false;
    sourceWarning.textContent = 'แนวหน่วยในฐานยังไม่ตรงกับไฟล์ต้นทาง: ขาด ' + sourceCheck.missing.length
      + ' หน่วย · มีหน่วยเพิ่ม ' + sourceCheck.extra.length
      + ' หน่วย · แนวต่างเกิน 5 ม. ' + sourceCheck.shifted.length
      + ' หน่วย (ขาด: ' + sourceCheck.missing.map(item => item.id).join(', ')
      + '; เพิ่ม: ' + sourceCheck.extra.map(item => item.id).join(', ')
      + '; แนวต่าง: ' + sourceCheck.shifted.map(item => item.id).join(', ')
      + ') กรุณาตรวจรายการและหลักฐานก่อนใช้ผลวิเคราะห์เป็นทางการ';
  }
  const params = new URLSearchParams(window.location.search);
  const targetUnitId = params.get('unit');
  const expandMap = params.get('expand') === '1';
  if (targetUnitId) {
    await switchToUnit(targetUnitId);
    if (expandMap) setMapExpanded(true);
  }
});
