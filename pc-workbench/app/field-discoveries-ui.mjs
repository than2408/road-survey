// PC Workbench UI for:
// 1. Field Discoveries (New Sale Parcels & New Cut Roads imported from mobile)
// 2. Team Progress & Multi-Device Conflicts summary

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function apiJson(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(data.error || `HTTP ${res.status}`);
  return data;
}

const discPanel = document.getElementById('field-discoveries-panel');
const discFileInput = document.getElementById('disc-import-file');
const discImportBtn = document.getElementById('disc-import-btn');
const discRefreshBtn = document.getElementById('disc-refresh-btn');
const discStatusEl = document.getElementById('disc-pc-status');
const discListEl = document.getElementById('disc-pc-list');
const discKindFilter = document.getElementById('disc-kind-filter');
const discPhoneCheck = document.getElementById('disc-export-phone');
const discExpGpkg = document.getElementById('disc-export-gpkg');
const discExpGeojson = document.getElementById('disc-export-geojson');
const discExpCsv = document.getElementById('disc-export-csv');

const teamPanel = document.getElementById('team-progress-panel');
const teamRefreshBtn = document.getElementById('team-refresh-btn');
const teamSummaryEl = document.getElementById('team-progress-summary');
const teamOfficersEl = document.getElementById('team-officers-body');
const teamConflictsEl = document.getElementById('team-conflicts-body');

function currentBranchFilter() {
  const el = document.getElementById('filter-branch') || document.getElementById('mobile-branch') || document.getElementById('branch-filter');
  return el ? String(el.value || '').trim() : '';
}

function updateExportLinks() {
  const branch = currentBranchFilter();
  const incPhone = discPhoneCheck?.checked ? '1' : '0';
  const q = `?branch=${encodeURIComponent(branch)}&includePhone=${incPhone}`;
  if (discExpGpkg) discExpGpkg.href = `/api/field-discoveries/export-gpkg${q}`;
  if (discExpGeojson) discExpGeojson.href = `/api/field-discoveries/export-geojson${q}`;
  if (discExpCsv) discExpCsv.href = `/api/field-discoveries/export-csv${q}`;
}

async function loadDiscoveriesPc() {
  if (!discListEl) return;
  updateExportLinks();
  try {
    const branch = currentBranchFilter();
    const kind = discKindFilter ? discKindFilter.value : '';
    const data = await apiJson(`/api/field-discoveries?branch=${encodeURIComponent(branch)}&kind=${encodeURIComponent(kind)}`);
    if (discStatusEl) {
      discStatusEl.textContent = `พบใหม่ทั้งหมด ${data.count} รายการ (แปลงขาย ${data.newSaleCount} · ถนนตัดใหม่ ${data.newRoadCount} · รอระบุตำแหน่ง ${data.pendingLocationCount})`;
    }
    if (!data.items.length) {
      discListEl.innerHTML = '<p class="muted">ยังไม่มีรายการพบใหม่หน้างาน — นำเข้าไฟล์ <code>field-discoveries-*.json</code> ที่ส่งออกจากมือถือได้</p>';
      return;
    }
    discListEl.innerHTML = data.items.map(item => {
      const icon = item.kind === 'new_road_unit' ? '🛣️ ถนนตัดใหม่' : '🏷️ แปลงขายใหม่';
      const origMap = {
        field_gps: '📍 GPS หน้างาน',
        aerial_pin: '🛰️ ภาพทางอากาศ',
        driveby_pending: '⏳ จดตอนขับผ่าน (รอระบุตำแหน่ง)',
        driveby_adjusted: `📌 ขับผ่าน→ปรับในภาพ${item.adjust_distance_m != null ? ` (±${Math.round(item.adjust_distance_m)} ม.)` : ''}`
      };
      const warns = [];
      if (item.possibleDuplicateIds?.length) {
        warns.push(`⚠️ อาจซ้ำกับหมุดใกล้เคียง (${item.possibleDuplicateIds.map(d => `${d.id} ~${d.distanceM} ม.`).join(', ')})`);
      }
      if (item.overlapsSalesParcel) {
        warns.push(`ℹ️ หมุดอยู่ในแปลงซื้อขายเดิม เลขที่ดิน ${item.overlapsSalesParcel.landNo} (${item.overlapsSalesParcel.utm})`);
      }
      if (item.overlapsUnits?.length) {
        warns.push(`ℹ️ แนวใกล้/ซ้อนหน่วยเดิม: ${item.overlapsUnits.slice(0, 3).map(u => u.code).join(', ')}`);
      }
      const details = item.kind === 'new_road_unit'
        ? [item.road_surface, item.est_carriageway_m != null ? `ผิวจราจร ~${item.est_carriageway_m} ม.` : '', item.est_row_m != null ? `เขตทาง ~${item.est_row_m} ม.` : '', item.length_m != null ? `ยาว ~${Math.round(item.length_m)} ม.` : ''].filter(Boolean).join(' · ')
        : [item.asking_price != null ? `ราคา ${Number(item.asking_price).toLocaleString('th-TH')} บ. (${item.price_unit})` : '', item.area_text, item.land_condition, item.constr_status].filter(Boolean).join(' · ');
      const photosHtml = (item.photos || []).map(p =>
        `<a href="/api/field-discoveries/photos/file?id=${p.id}" target="_blank" rel="noopener" title="${esc(p.filename)}">
          <img src="/api/field-discoveries/photos/file?id=${p.id}&thumb=1" alt="${esc(p.filename)}" style="width:64px;height:64px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1;" loading="lazy" />
        </a>`
      ).join('');
      return `<div class="card" style="padding:10px;margin:6px 0;border:1px solid #fbcfe8;">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center;">
          <strong>${icon}: ${esc(item.title || item.id)}</strong>
          <select class="disc-pc-status-sel" data-id="${esc(item.id)}" style="width:auto;padding:4px 8px;">
            <option value="received"${item.pc_status === 'received' ? ' selected' : ''}>รับเข้าแล้ว</option>
            <option value="sent_to_gis"${item.pc_status === 'sent_to_gis' ? ' selected' : ''}>ส่ง GIS ดิจิไทซ์แล้ว</option>
            <option value="duplicate"${item.pc_status === 'duplicate' ? ' selected' : ''}>รายการซ้ำ</option>
            <option value="rejected"${item.pc_status === 'rejected' ? ' selected' : ''}>ไม่ใช่รายการใหม่</option>
          </select>
        </div>
        <div class="muted" style="font-size:12px;margin-top:3px;">
          รหัส: <code>${esc(item.id)}</code> · ผู้สำรวจ: ${esc(item.reviewer || '-')} · ${esc(origMap[item.location_origin] || item.location_origin)}
        </div>
        ${details ? `<div style="font-size:12.5px;margin-top:4px;">${esc(details)}</div>` : ''}
        ${item.note ? `<div style="font-size:12.5px;margin-top:4px;background:#f8fafc;padding:6px 8px;border-radius:6px;">📝 ${esc(item.note)}</div>` : ''}
        ${warns.length ? `<div style="font-size:12px;color:#b45309;margin-top:4px;">${warns.map(esc).join('<br/>')}</div>` : ''}
        ${photosHtml ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">${photosHtml}</div>` : ''}
      </div>`;
    }).join('');

    for (const sel of discListEl.querySelectorAll('.disc-pc-status-sel')) {
      sel.onchange = async () => {
        try {
          await apiJson('/api/field-discoveries/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: sel.dataset.id, pcStatus: sel.value })
          });
        } catch (err) {
          alert('อัปเดตสถานะไม่สำเร็จ: ' + err.message);
        }
      };
    }
  } catch (err) {
    if (discStatusEl) discStatusEl.textContent = 'โหลดรายการพบใหม่ไม่สำเร็จ: ' + err.message;
  }
}

if (discImportBtn && discFileInput) {
  discImportBtn.onclick = async () => {
    const file = discFileInput.files?.[0];
    if (!file) { alert('กรุณาเลือกไฟล์ field-discoveries-*.json ก่อน'); return; }
    if (!window.confirm('ยืนยันนำเข้ารายการพบใหม่หน้างาน? รายการที่มีรหัสเดียวกันจะถูกแทนที่โดยไม่มีการสำรองอัตโนมัติ (ไม่กระทบหน่วยที่ดินและแปลงซื้อขายเดิม)')) return;
    try {
      discImportBtn.disabled = true;
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await apiJson('/api/field-discoveries/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: parsed, confirmed: true })
      });
      alert(`นำเข้าพบใหม่สำเร็จ ${res.importedCount} รายการ (ภาพใหม่ ${res.savedPhotos} · ข้ามภาพซ้ำ ${res.skippedPhotos})`);
      discFileInput.value = '';
      await loadDiscoveriesPc();
      await loadTeamProgressPc();
    } catch (err) {
      alert('นำเข้าพบใหม่ไม่สำเร็จ: ' + err.message);
    } finally {
      discImportBtn.disabled = false;
    }
  };
}
if (discRefreshBtn) discRefreshBtn.onclick = loadDiscoveriesPc;
if (discKindFilter) discKindFilter.onchange = loadDiscoveriesPc;
if (discPhoneCheck) discPhoneCheck.onchange = updateExportLinks;
if (discPanel) discPanel.addEventListener('toggle', () => { if (discPanel.open) loadDiscoveriesPc(); });

async function loadTeamProgressPc() {
  if (!teamSummaryEl) return;
  try {
    const branch = currentBranchFilter();
    const data = await apiJson(`/api/team-progress?branch=${encodeURIComponent(branch)}`);
    teamSummaryEl.innerHTML = `
      <strong>หน่วยที่ดิน:</strong> สำรวจแล้ว ${data.surveyedUnits}/${data.totalUnits} (ทำร่วมกันหลายเครื่อง ${data.multiDeviceUnits} · ค่าขัดกัน <span style="color:${data.unitConflicts.length ? '#dc2626' : '#16a34a'}">${data.unitConflicts.length}</span>)<br/>
      <strong>แปลงซื้อขาย:</strong> สำรวจแล้ว ${data.surveyedParcels}/${data.totalParcels} (ทำร่วมกันหลายเครื่อง ${data.multiDeviceParcels} · ค่าขัดกัน <span style="color:${data.salesConflicts.length ? '#dc2626' : '#16a34a'}">${data.salesConflicts.length}</span>)<br/>
      <strong>พบใหม่หน้างาน:</strong> ${data.discoveryCount} รายการ
    `;
    if (teamOfficersEl) {
      teamOfficersEl.innerHTML = data.officers.length
        ? data.officers.map(o => `<tr>
            <td>${esc(o.reviewer)}</td>
            <td><code>${esc(o.deviceId || 'รุ่นเดิม')}</code></td>
            <td style="text-align:right">${o.unitCount} (${o.unitPhotos} ภาพ)</td>
            <td style="text-align:right">${o.parcelCount} (${o.parcelPhotos} ภาพ)</td>
            <td style="text-align:right">${o.discoveryCount}</td>
          </tr>`).join('')
        : '<tr><td colspan="5" class="muted">ยังไม่มีข้อมูลการสำรวจจากเจ้าหน้าที่</td></tr>';
    }
    if (teamConflictsEl) {
      const blocks = [];
      for (const uc of data.unitConflicts) {
        const items = uc.conflictFactors.map(f => {
          const opts = (uc.factors[f]?.options || []).map(o => `${esc(o.value)} (${o.contributors.map(c => esc(c.reviewer)).join(', ')})`).join(' vs ');
          return `ข้อ ${f}: ${opts}`;
        }).join(' · ');
        blocks.push(`<div style="padding:6px 8px;border:1px solid #fecaca;background:#fef2f2;border-radius:6px;margin:4px 0;font-size:12.5px;">
          <strong>หน่วย ${esc(uc.code)} ${esc(uc.name)}</strong> — ${items}
        </div>`);
      }
      for (const sc of data.salesConflicts) {
        const items = sc.conflictFields.map(f => {
          const opts = (sc.fields[f]?.options || []).map(o => `${esc(o.value)} (${o.contributors.map(c => esc(c.reviewer)).join(', ')})`).join(' vs ');
          return `${esc(f)}: ${opts}`;
        }).join(' · ');
        blocks.push(`<div style="padding:6px 8px;border:1px solid #fecaca;background:#fef2f2;border-radius:6px;margin:4px 0;font-size:12.5px;">
          <strong>แปลงซื้อขาย ${esc(sc.landNo)} (${esc(sc.utm)})</strong> — ${items}
        </div>`);
      }
      teamConflictsEl.innerHTML = blocks.length ? blocks.join('') : '<p class="muted">ไม่มีรายการค่าขัดกันระหว่างเจ้าหน้าที่</p>';
    }
  } catch (err) {
    teamSummaryEl.textContent = 'โหลดสรุปความคืบหน้าไม่สำเร็จ: ' + err.message;
  }
}

if (teamRefreshBtn) teamRefreshBtn.onclick = loadTeamProgressPc;
if (teamPanel) teamPanel.addEventListener('toggle', () => { if (teamPanel.open) loadTeamProgressPc(); });
const branchSelectEl = document.getElementById('filter-branch');
if (branchSelectEl) {
  branchSelectEl.addEventListener('change', () => {
    updateExportLinks();
    if (discPanel?.open) loadDiscoveriesPc();
    if (teamPanel?.open) loadTeamProgressPc();
  });
}
updateExportLinks();
