const unitSelect = document.querySelector('#units');
const runButton = document.querySelector('#parcel-width-run');
const status = document.querySelector('#parcel-width-status');
const resultBox = document.querySelector('#parcel-width-result');
let selectionToken = 0;

function insufficientReason(data) {
  if (data.status === 'no_parcel_edges') return data.reason || 'ไม่พบรูปแปลงโฉนดใกล้แนวถนน';
  if ((data.matchedCount ?? 0) < 10) return `จับขอบชัดได้ ${data.matchedCount ?? 0} จุด (เกณฑ์ ≥ 10 จุด)`;
  if ((data.coverage ?? 0) < 0.5) return `ครอบคลุม ${Math.round((data.coverage ?? 0) * 100)}% (เกณฑ์ ≥ 50%)`;
  if (data.spreadM != null) return `ความกว้างแต่ละช่วงต่างกันมาก (${data.minM ?? '—'}–${data.maxM ?? '—'} ม., IQR ${data.spreadM} ม.)`;
  return '';
}

function renderComparison(data) {
  const cmp = data?.roadComparison;
  if (!cmp) return null;
  const parts = [];
  if (cmp.officialNeedsRefresh) {
    parts.push(`ข้อมูลชั้นถนนทางการมีรุ่นใหม่กว่าผลวิเคราะห์ข้อ 1 ที่บันทึก ${cmp.officialEvidenceCheckedAt || 'ไม่ทราบวันเวลา'} · กรุณาวิเคราะห์ข้อ 1 ใหม่ก่อนใช้เขตทางอ้างอิง`);
  }
  if (cmp.pdfBracket) {
    parts.push(`ช่วงเกณฑ์ PDF ข้อ 5 (จากข้อเสนอค่าเต็มเมตร ${cmp.suggestedWholeM} ม.): ${cmp.pdfBracket.label} (${cmp.pdfBracket.score} คะแนน · รอยืนยัน)`);
    if (cmp.rawPdfBracket?.score !== cmp.pdfBracket.score) parts.push(`ระวัง: ก่อนตัดเศษ ${cmp.rawPdfBracket.label} การตัดเศษเปลี่ยนช่วงเกณฑ์ ต้องให้ผู้ตรวจตัดสิน`);
  }
  if (cmp.oldRoadWidthM != null) {
    const oldBracketText = cmp.oldPdfBracket ? ` [${cmp.oldPdfBracket.label}]` : '';
    if (cmp.pdfBracket && cmp.diffM != null) {
      const sign = cmp.diffM > 0 ? `+${cmp.diffM}` : `${cmp.diffM}`;
      const matchText = cmp.sameBracket ? 'ตรงช่วงคะแนนเดียวกับ' : 'ต่างช่วงคะแนนจาก';
      parts.push(`${matchText}ค่าเก่าในชั้น road (${cmp.oldRoadField} = ${cmp.oldRoadWidthM} ม.${oldBracketText} · ค่าวัดดิบต่าง ${sign} ม.)`);
    } else {
      parts.push(`ค่าเก่าในชั้น road (${cmp.oldRoadField} = ${cmp.oldRoadWidthM} ม.${oldBracketText} — รอหลักฐานเทียบว่าค่าเก่าถูกต้องหรือไม่)`);
    }
  } else if (cmp.oldCarriagewayM != null) {
    parts.push(`ค่าเก่าในชั้น road ยังไม่มีเขตทางที่ตรวจได้ (มีเฉพาะ STREET_WID = ${cmp.oldCarriagewayM} ม.)`);
  }
  if (cmp.officialRightOfWayM != null) {
    parts.push(`ข้อมูลเจ้าของทาง (${cmp.officialSource || 'เจ้าของทาง'}): เขตทาง ${cmp.officialRightOfWayM} ม.`);
    if (cmp.officialDifferenceM != null) parts.push(`ค่าหน้าตัดแปลงต่างจากข้อมูลเจ้าของทาง ${Math.abs(cmp.officialDifferenceM)} ม. (ใช้ตรวจความสอดคล้อง ไม่แก้ค่าดิบ)`);
  }
  if (!parts.length) return null;
  const p = document.createElement('p');
  p.className = cmp.sameBracket === false || cmp.officialNeedsRefresh ? 'notice warn' : 'notice';
  p.textContent = `หลักฐานและค่าที่ใช้เทียบข้อ 5: ${parts.join(' · ')}`;
  const evidence = cmp.officialEvidence;
  if (evidence) {
    const detail = document.createElement('small');
    detail.textContent = ` หลักฐาน: ${evidence.roadCode || 'ไม่ระบุรหัส'}${evidence.segment ? ` · ${evidence.segment}` : ''}${evidence.recordIds?.length ? ` · GID ${evidence.recordIds.join(', ')}` : ''}${evidence.sourceDate ? ` · รุ่น/วันที่ ${evidence.sourceDate}` : ''}${evidence.insideM != null ? ` · แนวซ้อน ${evidence.insideM} ม.` : ''} · ${evidence.note}`;
    p.append(document.createElement('br'), detail);
    if (evidence.sourceUrl && /^https?:\/\//i.test(evidence.sourceUrl)) {
      const link = document.createElement('a');
      link.href = evidence.sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'เปิดแหล่งข้อมูล';
      p.append(document.createElement('br'), link);
    }
  }
  return p;
}

function render(data) {
  resultBox.replaceChildren();
  resultBox.hidden = !data || (data.status === 'not_computed' && !data.roadComparison?.officialRightOfWayM && !data.roadComparison?.incompleteOfficial?.length);
  if (resultBox.hidden) { status.textContent = 'ยังไม่ได้วิเคราะห์รูปแปลงของหน่วยนี้'; return; }
  if (data.status !== 'not_computed') {
    const headline = document.createElement('p');
    headline.className = data.status === 'estimate_review' ? 'notice' : 'notice warn';
    const why = data.status === 'estimate_review' ? '' : insufficientReason(data);
    headline.textContent = data.status === 'estimate_review'
      ? `วัดช่องว่างระหว่างแนวโฉนดสองฝั่งได้ค่ากลาง ${data.estimateM} ม. → ข้อเสนอ ${Math.floor(data.estimateM)} ม. (รอเจ้าหน้าที่ยืนยัน)`
      : `หลักฐานแนวโฉนดยังไม่พอเสนอเขตทาง${why ? ` (${why})` : ''}${data.candidateM == null ? '' : ` · ค่าเบื้องต้น ${data.candidateM} ม. (ห้ามใช้แทนเขตทาง)`}`;
    resultBox.append(headline);
  }
  const comparison = renderComparison(data);
  if (comparison) resultBox.append(comparison);
  for (const item of data.roadComparison?.incompleteOfficial || []) {
    const note = document.createElement('p');
    note.className = 'notice warn';
    note.textContent = `${item.roadCode}${item.segment ? ` · ${item.segment}` : ''}: ${item.note}`;
    resultBox.append(note);
  }
  if (data.status === 'not_computed') {
    status.textContent = 'แสดงข้อมูลทางการที่พบ; ยังไม่ได้วัดหน้าตัดรูปแปลงของหน่วยนี้';
    return;
  }
  const detail = document.createElement('p');
  detail.className = 'muted';
  const pubText = data.publicParcelCount > 0 ? ` · ทางสาธารณะ/น.ส.ล. ใกล้แนว ${data.publicParcelCount} แปลง` : '';
  detail.textContent = `หน้าตัดที่จับขอบได้ชัด ${data.matchedCount ?? 0}/${data.sampleCount ?? 0} (${Math.round((data.coverage || 0) * 100)}%) · จุดรอตรวจ ${data.reviewCount ?? 0} · โฉนดใกล้หน่วย ${data.parcelCount ?? 0}${pubText} · ค่าวัดดิบต่ำสุด–สูงสุด ${data.minM ?? '—'}–${data.maxM ?? '—'} ม. (IQR ${data.spreadM ?? '—'} ม.) · ตัดเศษลงเป็นเมตรเต็มเฉพาะข้อเสนอแสดงผล · CRS คำนวณ ${data.metricCrs || '—'} · GPKG: ${data.source || '—'}`;
  resultBox.append(detail);
  if (data.samples?.length) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `ดูหน้าตัด ${data.samples.length} จุดพร้อมพิกัด`;
    details.append(summary);
    const table = document.createElement('table');
    table.innerHTML = '<thead><tr><th>ลำดับ</th><th>พิกัด</th><th>จากรูปแปลง</th><th>แนวถนนเดิม</th><th>สถานะ</th><th>แผนที่</th></tr></thead>';
    const body = document.createElement('tbody');
    data.samples.forEach((sample, index) => {
      const tr = document.createElement('tr');
      tr.style.cursor = 'pointer';
      const isUsed = sample.quality === 'matched';
      const isReview = sample.quality === 'review';
      tr.style.background = isUsed ? '#f0fdf4' : isReview ? '#fffbeb' : '#fef2f2';
      const values = [index + 1, sample.point?.map(x => Number(x).toFixed(6)).join(', ') || '—',
        sample.widthM == null ? '—' : `${sample.widthM} ม.`,
        sample.greenWidthM == null ? '—' : `${sample.greenWidthM} ม.`];
      values.forEach(value => { const td = document.createElement('td'); td.textContent = value; tr.append(td); });
      const statusTd = document.createElement('td');
      const statusBadge = document.createElement('span');
      statusBadge.style.cssText = 'display:inline-block;padding:2px 7px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap;'
        + (isUsed
          ? 'background:#dcfce7;color:#15803d;border:1px solid #86efac;'
          : isReview
            ? 'background:#fef3c7;color:#b45309;border:1px solid #fcd34d;'
            : 'background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;');
      statusBadge.textContent = isUsed ? 'ใช้คำนวณ · จับคู่ชัด' : isReview ? 'ไม่ได้ใช้ · เหลื่อม/รอตรวจ' : 'ไม่ได้ใช้ · จับคู่ไม่ได้';
      statusTd.append(statusBadge);
      tr.append(statusTd);
      const actionTd = document.createElement('td');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'secondary small';
      btn.textContent = 'ดูจุดนี้';
      const focusSample = event => {
        event?.stopPropagation?.();
        body.querySelectorAll('tr.selected-map-record').forEach(r => r.classList.remove('selected-map-record'));
        tr.classList.add('selected-map-record');
        window.dispatchEvent(new CustomEvent('road:focus-cross-section', {
          detail: { index: index + 1, sample }
        }));
      };
      btn.onclick = focusSample;
      tr.onclick = focusSample;
      actionTd.append(btn);
      tr.append(actionTd);
      body.append(tr);
    });
    table.append(body);
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap scroll-table';
    wrap.append(table);
    details.append(wrap);
    resultBox.append(details);
  }
  status.textContent = `วิเคราะห์เมื่อ ${data.computedAt ? new Date(data.computedAt).toLocaleString('th-TH') : '—'} · ผลผูกกับแนวหน่วยรุ่น ${data.geometryVersion ?? '—'}`;
}

async function refresh() {
  const id = unitSelect.value;
  const token = ++selectionToken;
  runButton.disabled = !id;
  if (!id) { resultBox.hidden = true; status.textContent = 'เลือกหน่วยถนนก่อน'; return; }
  status.textContent = 'กำลังอ่านผลเขตทางของหน่วยนี้…';
  try {
    const response = await fetch(`/api/parcel-width?id=${encodeURIComponent(id)}`);
    if (!response.ok) throw Error('อ่านผลเขตทางไม่สำเร็จ');
    const data = await response.json();
    if (token !== selectionToken) return;
    if (data.status === 'not_computed' && data.canAnalyze) {
      await runAnalysis(id, token);
    } else {
      render(data);
      if (data.status === 'not_computed') status.textContent = 'ยังไม่มีผลวิเคราะห์รูปแปลง: ต้องนำเข้า GDB และแปลงเป็น GPKG ของสาขานี้ก่อน';
    }
  } catch (error) { if (token === selectionToken) status.textContent = error.message; }
}

unitSelect.addEventListener('change', refresh);
async function runAnalysis(id, token) {
  runButton.disabled = true;
  resultBox.hidden = true;
  status.textContent = 'กำลังวัดหน้าตัดจากรูปแปลง อาจใช้เวลาหลายวินาที…';
  try {
    const response = await fetch('/api/parcel-width', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id })
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || 'วิเคราะห์ไม่สำเร็จ');
    if (token === selectionToken) render(data);
  } catch (error) { if (token === selectionToken) status.textContent = error.message; }
  finally { if (token === selectionToken) runButton.disabled = !unitSelect.value; }
}
runButton.addEventListener('click', async () => {
  const id = unitSelect.value;
  if (id) await runAnalysis(id, selectionToken);
});
refresh();
