const $ = selector => document.querySelector(selector);
const dropzone = $('#gdb-dropzone');
const pathInput = $('#gdb-path');
const roadInput = $('#gdb-road-layer');
const parcelInput = $('#gdb-parcel-layer');
const blockInput = $('#gdb-block-layer');
const branchInput = $('#gdb-branch');
const browseButton = $('#gdb-browse');
const clearButton = $('#gdb-clear');
const inspectButton = $('#gdb-inspect');
const foundLabel = $('#gdb-found-label');
const foundInput = $('#gdb-found');
const convertButton = $('#gdb-convert');
const resetProjectButton = $('#gdb-reset-project');
const status = $('#gdb-status');

async function post(path, body = {}) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'ไม่สามารถดำเนินการได้');
  return data;
}

function options(select, values, placeholder) {
  select.replaceChildren(new Option(placeholder, ''), ...values.map(item => new Option(item, item)));
  select.disabled = values.length === 0;
  if (values.length === 1) select.value = values[0];
}

function updateButton() {
  convertButton.disabled = !(pathInput.value && roadInput.value && parcelInput.value && branchInput.value);
}

async function refreshBranches() {
  options(branchInput, [], 'กำลังอ่าน BRANCH_CODE…');
  updateButton();
  if (!parcelInput.value) return;
  status.textContent = 'กำลังอ่านรหัสสำนักงานจากชั้นรูปแปลง…';
  try {
    const { codes } = await post('/api/gdb/branches', { path: pathInput.value, layer: parcelInput.value });
    options(branchInput, codes, codes.length ? 'เลือก BRANCH_CODE' : 'ไม่พบ BRANCH_CODE');
    status.textContent = `พบ ${codes.length.toLocaleString('th-TH')} รหัสสำนักงาน · ${blockInput.disabled
      ? 'GDB นี้ไม่มีชั้น BLOCK_FIX_xx'
      : 'ตรวจพบชั้น BLOCK_FIX_xx เลือกชั้นหมู่บ้านที่จะนำเข้าได้'}`;
  } catch (error) { status.textContent = error.message; }
  updateButton();
}

async function inspectSelectedPath() {
  inspectButton.disabled = true;
  status.textContent = 'กำลังตรวจชั้นข้อมูลใน GDB…';
  try {
    const found = await post('/api/gdb/inspect', { path: pathInput.value.trim() });
    pathInput.value = found.path;
    const roadNames = found.layers.filter(item => item.kind === 'road').map(item => item.name);
    const parcelNames = found.layers.filter(item => item.kind === 'parcels').map(item => item.name);
    const blockNames = found.layers.filter(item => item.kind === 'block_fix').map(item => item.name);
    roadInput.replaceChildren(new Option('เลือกชั้น ROAD_xx', ''));
    if (roadNames.length > 1) roadInput.append(new Option(`★ รวมทุกโซน (${roadNames.join(' + ')})`, '__ALL_ROAD__'));
    for (const n of roadNames) roadInput.append(new Option(n, n));
    roadInput.disabled = roadNames.length === 0;
    if (roadNames.length > 1) roadInput.value = '__ALL_ROAD__';
    else if (roadNames.length === 1) roadInput.value = roadNames[0];

    parcelInput.replaceChildren(new Option('เลือกชั้น PARCEL_xx_xx', ''));
    if (parcelNames.length > 1) parcelInput.append(new Option(`★ รวมทุกโซน (${parcelNames.join(' + ')})`, '__ALL_PARCEL__'));
    for (const n of parcelNames) parcelInput.append(new Option(n, n));
    parcelInput.disabled = parcelNames.length === 0;
    if (parcelNames.length > 1) parcelInput.value = '__ALL_PARCEL__';
    else if (parcelNames.length === 1) parcelInput.value = parcelNames[0];

    blockInput.replaceChildren(new Option(blockNames.length ? 'ข้ามการนำเข้าหมู่บ้าน' : 'ไม่มีชั้น BLOCK_FIX_xx', ''));
    if (blockNames.length > 1) blockInput.append(new Option('รวมทุกชั้น BLOCK_FIX', '__ALL_BLOCK_FIX__'));
    for (const name of blockNames) blockInput.append(new Option(name, name));
    blockInput.disabled = !blockNames.length;
    blockInput.value = blockNames.length > 1 ? '__ALL_BLOCK_FIX__' : blockNames[0] || '';

    await refreshBranches();
  } catch (error) { status.textContent = error.message; }
  finally { inspectButton.disabled = false; updateButton(); }
}

let convertedBranches = [];

async function loadExistingGpkgs() {
  try {
    const response = await fetch('/api/gdb/gpkgs');
    if (!response.ok) return;
    const data = await response.json();
    convertedBranches = data.branches || [];
    if (!parcelInput.value && convertedBranches.length) {
      const codes = convertedBranches.map(b => b.branchCode);
      options(branchInput, codes, 'เลือกสาขาที่มี GPKG แล้ว');
      if (codes.length === 1) {
        const branch = convertedBranches[0];
        status.textContent = `พบ GPKG สาขา ${codes[0]} · ถนนทั่วไป ${Number(branch.unitCount || 0).toLocaleString('th-TH')} หน่วย · หมู่บ้านจัดสรร ${Number(branch.villageCount || 0).toLocaleString('th-TH')} หน่วย`;
      }
      updateButton();
    }
  } catch { /* ignore when offline or starting */ }
}

function resetLayerSelections() {
  options(roadInput, [], 'กดตรวจ GDB ก่อน');
  options(parcelInput, [], 'กดตรวจ GDB ก่อน');
  options(blockInput, [], 'กดตรวจ GDB ก่อน');
  if (convertedBranches.length) {
    options(branchInput, convertedBranches.map(b => b.branchCode), 'เลือกสาขาที่มี GPKG แล้ว');
  } else {
    options(branchInput, [], 'เลือกชั้นรูปแปลงก่อน');
  }
  updateButton();
}

pathInput.addEventListener('input', resetLayerSelections);
inspectButton.addEventListener('click', inspectSelectedPath);

browseButton.addEventListener('click', async () => {
  browseButton.disabled = true;
  status.textContent = 'กำลังเปิดหน้าต่างเลือกโฟลเดอร์ .gdb บนเครื่อง…';
  try {
    const picked = await post('/api/gdb/pick', { initialPath: pathInput.value.trim() });
    if (picked.cancelled) {
      status.textContent = 'ยกเลิกการเลือกโฟลเดอร์';
      return;
    }
    if (picked.nestedGdbs?.length > 1) {
      options(foundInput, picked.nestedGdbs, 'เลือก GDB ที่พบในโฟลเดอร์');
      foundLabel.hidden = false;
      status.textContent = `พบ ${picked.nestedGdbs.length} โฟลเดอร์ .gdb กรุณาเลือกจากรายการ`;
      return;
    }
    foundLabel.hidden = true;
    pathInput.value = picked.path;
    resetLayerSelections();
    if (/\.gdb[\\/]?$/i.test(picked.path)) {
      await inspectSelectedPath();
    } else {
      status.textContent = 'โฟลเดอร์ที่เลือกไม่ลงท้ายด้วย .gdb กรุณาเลือกโฟลเดอร์ .gdb โดยตรง';
    }
  } catch (error) {
    status.textContent = `${error.message} · สามารถลากโฟลเดอร์ .gdb มาวางหรือวาง path แล้วกด “ตรวจ GDB”`;
  } finally {
    browseButton.disabled = false;
  }
});

clearButton?.addEventListener('click', () => {
  pathInput.value = '';
  foundLabel.hidden = true;
  options(foundInput, [], '');
  resetLayerSelections();
  status.textContent = '';
});

foundInput.addEventListener('change', async () => {
  if (!foundInput.value) return;
  pathInput.value = foundInput.value;
  resetLayerSelections();
  await inspectSelectedPath();
});

function readDirectoryEntries(dirEntry) {
  return new Promise((resolve, reject) => {
    const reader = dirEntry.createReader();
    const all = [];
    const step = () => reader.readEntries(batch => {
      if (!batch.length) resolve(all);
      else { all.push(...batch); step(); }
    }, reject);
    step();
  });
}

function entryToFile(fileEntry) {
  return new Promise((resolve, reject) => fileEntry.file(resolve, reject));
}

async function handleDroppedGdbFolder(dirEntry) {
  const folderName = dirEntry.name;
  status.textContent = `กำลังตรวจสอบโฟลเดอร์ ${folderName}…`;
  const entries = await readDirectoryEntries(dirEntry);
  const fileEntries = entries.filter(e => e.isFile);
  if (!fileEntries.length) {
    throw Error(`ไม่พบไฟล์ภายในโฟลเดอร์ ${folderName}`);
  }
  const sampleCandidates = fileEntries
    .filter(e => /^(gdb|a0000000[14]\.gdbtable|a00000017\.gdbtable)$/i.test(e.name))
    .slice(0, 3);
  if (!sampleCandidates.length) sampleCandidates.push(...fileEntries.slice(0, 3));
  const sampleFiles = await Promise.all(sampleCandidates.map(entryToFile));
  const samples = sampleFiles.map(f => ({ name: f.name, size: f.size }));

  const located = await post('/api/gdb/locate', { folderName, samples });
  if (located.path) {
    pathInput.value = located.path;
    resetLayerSelections();
    await inspectSelectedPath();
    return;
  }

  // Fallback when browser doesn't expose OS path and folder is in an unlisted location: stream files cleanly.
  const files = await Promise.all(fileEntries.map(entryToFile));
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0) || 1;
  let uploadedBytes = 0;
  const { sessionId, path: stagedPath } = await post('/api/gdb/stage-start', { folderName });
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const pct = Math.min(99, Math.round((uploadedBytes / totalBytes) * 100));
    status.textContent = `กำลังนำเข้า ${folderName} (${i + 1}/${files.length} ไฟล์ · ${pct}%)…`;
    const response = await fetch('/api/gdb/stage-file', {
      method: 'POST',
      headers: {
        'X-Gdb-Session': encodeURIComponent(sessionId),
        'X-Gdb-Folder': encodeURIComponent(folderName),
        'X-Gdb-File': encodeURIComponent(file.name)
      },
      body: file
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw Error(err.error || `ส่งไฟล์ ${file.name} ไม่สำเร็จ`);
    }
    uploadedBytes += file.size;
  }
  pathInput.value = stagedPath;
  resetLayerSelections();
  await inspectSelectedPath();
  status.textContent = `${status.textContent} · (พักสำเนาจาก ${folderName} ไว้ใน staged-gdb เพราะเบราว์เซอร์ไม่ส่ง path ต้นทาง ไม่แก้ไฟล์ต้นฉบับ — หากต้องการแสดง path ต้นทางโดยตรงให้ใช้ปุ่ม Browse)`;
}

function parseDroppedTextPath(dataTransfer) {
  const raw = (dataTransfer.getData('text/uri-list') || dataTransfer.getData('text/plain') || '').trim();
  if (!raw) return '';
  const firstLine = raw.split(/\r?\n/).find(line => line.trim() && !line.startsWith('#'))?.trim() || '';
  if (/^file:\/\//i.test(firstLine)) {
    const decoded = decodeURIComponent(firstLine.replace(/^file:\/\/\/?/i, ''));
    return /^[A-Za-z]:\//.test(decoded) ? decoded.replaceAll('/', '\\') : decoded;
  }
  if (/^[A-Za-z]:[\\/]/.test(firstLine) || /^\\\\/.test(firstLine)) {
    return firstLine.replace(/^"(.*)"$/, '$1');
  }
  return '';
}

if (dropzone) {
  let dragDepth = 0;
  const setOver = active => dropzone.classList.toggle('dragover', active);
  dropzone.addEventListener('dragenter', event => {
    event.preventDefault();
    dragDepth++;
    setOver(true);
  });
  dropzone.addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    setOver(true);
  });
  dropzone.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) setOver(false);
  });
  dropzone.addEventListener('drop', async event => {
    event.preventDefault();
    dragDepth = 0;
    setOver(false);
    try {
      const textPath = parseDroppedTextPath(event.dataTransfer);
      if (textPath) {
        pathInput.value = textPath;
        resetLayerSelections();
        await inspectSelectedPath();
        return;
      }
      const entries = [...(event.dataTransfer?.items || [])]
        .map(item => item.webkitGetAsEntry?.())
        .filter(Boolean);
      const directGdb = entries.find(e => e.isDirectory && /\.gdb$/i.test(e.name));
      if (directGdb) {
        await handleDroppedGdbFolder(directGdb);
        return;
      }
      const parentDir = entries.find(e => e.isDirectory);
      if (parentDir) {
        const subEntries = await readDirectoryEntries(parentDir);
        const nested = subEntries.filter(e => e.isDirectory && /\.gdb$/i.test(e.name));
        if (nested.length === 1) {
          await handleDroppedGdbFolder(nested[0]);
          return;
        }
        if (nested.length > 1) {
          status.textContent = `พบ ${nested.length} โฟลเดอร์ .gdb กรุณาลากเฉพาะโฟลเดอร์ .gdb ที่ต้องการเข้ามาวาง`;
          return;
        }
      }
      status.textContent = 'กรุณาลากโฟลเดอร์ที่ลงท้ายด้วย .gdb มาวาง หรือกด “Browse โฟลเดอร์ .gdb”';
    } catch (error) {
      status.textContent = error.message;
    }
  });
}

parcelInput.addEventListener('change', refreshBranches);
roadInput.addEventListener('change', updateButton);
branchInput.addEventListener('change', () => {
  updateButton();
  window.dispatchEvent(new Event('road:branch-changed'));
});

convertButton.addEventListener('click', async () => {
  if (!window.confirm('นำเข้า GDB สาขา ' + branchInput.value + ' เพื่อเริ่มโครงการใหม่ใช่หรือไม่?\n\nข้อมูลและไฟล์งานเดิมทั้งหมดในโครงการนี้จะถูกลบถาวรและแทนที่ด้วยชุดใหม่ โดยไม่มีการสำรองข้อมูลอัตโนมัติ\nไฟล์สำรองที่คุณทำไว้เองใน data/backups และ project-backups จะถูกเก็บไว้\n\nกด “ตกลง” เพื่อดำเนินการ หรือ “ยกเลิก” เพื่อเก็บข้อมูลเดิมไว้')) return;
  convertButton.disabled = true;
  browseButton.disabled = true;
  status.className = 'gdb-status-busy';
  status.textContent = '⏳ กำลังกรองและแปลง GDB เป็น GPKG และนำเข้าหน่วย… กรุณารอสักครู่';
  try {
    const result = await post('/api/gdb/convert', {
      path: pathInput.value, roadLayer: roadInput.value,
      parcelLayer: parcelInput.value, blockLayer: blockInput.value, branchCode: branchInput.value, replaceConfirmed: true
    });
    if (result.imported?.ok === false) throw Error(`นำเข้าฐานใหม่แล้ว แต่ลบไฟล์เก่าบางรายการไม่สำเร็จ: ${result.imported.failedFiles.map(x => x.name).join(', ')}`);
    let gridNote = '';
    const basemapPath = ($('#basemap-gdb-path')?.value || '').trim();
    const basemapLayer = ($('#basemap-grid-layer')?.value || '').trim();
    if (basemapPath && basemapLayer) {
      status.textContent = `⏳ แปลง GPKG เสร็จแล้ว · กำลังเพิ่มชั้นระวาง ${basemapLayer}…`;
      try {
        const gridRes = await post('/api/basemap-grid/import', {
          path: basemapPath, layer: basemapLayer, branch: branchInput.value
        });
        gridNote = ` · รวมระวาง 1:4000 (${Number(gridRes.count || 0).toLocaleString('th-TH')} ระวาง)`;
      } catch (gridErr) {
        gridNote = ` · ⚠️ นำเข้าระวางไม่สำเร็จ (${gridErr.message}) — กดปุ่มนำเข้าระวางแยกด้านล่างได้`;
      }
    }
    await loadExistingGpkgs();
    const blankNote = Number(result.imported?.filteredBlankName || 0) > 0
      ? ` · กรอง STREET_NAME ว่างออก ${Number(result.imported.filteredBlankName).toLocaleString('th-TH')} รายการ`
      : '';
    const summary = `แปลงและนำเข้าแล้ว · ${result.fileName} · รูปแปลง ${result.counts.parcels.toLocaleString('th-TH')} · ถนนทั่วไป ${result.imported.added} หน่วย · หมู่บ้านจัดสรร ${result.imported.villages} หน่วย · ถนนที่แยกเข้าหมู่บ้าน ${result.imported.internalRoads} หน่วย · ถนนรอตรวจแนวเขต ${result.imported.boundaryRoads} หน่วย${blankNote}${gridNote} · ลบข้อมูลโครงการเดิมแล้ว`;
    try { sessionStorage.setItem('road:conversion-summary', summary); } catch {}
    window.location.reload();
  } catch (error) {
    status.className = 'gdb-status-err';
    status.textContent = `✕ แปลงไม่สำเร็จ: ${error.message}`;
  }
  finally { browseButton.disabled = false; updateButton(); }
});

if (resetProjectButton) {
  resetProjectButton.addEventListener('click', async () => {
    const ok = window.confirm(
      'ต้องการล้างข้อมูลทั้งหมดในเครื่องนี้ให้กลับเป็นฐานว่าง (0 หน่วย) ใช่หรือไม่?\n\n' +
      '• ลบหน่วยที่ดิน ผลวิเคราะห์ และผลยืนยันทั้งหมด\n' +
      '• ลบไฟล์ GPKG และชั้นข้อมูลอ้างอิงจังหวัดทั้งหมด\n' +
      '• ลบภาพถ่ายและข้อมูลแปลงซื้อขายทั้งหมด\n' +
      '• ลบไฟล์งานอื่นทั้งหมดในโครงการนี้ (เก็บไฟล์สำรองใน data/backups และ project-backups ไว้)\n' +
      'ข้อมูลจะถูกลบถาวร ไม่มีการสำรองข้อมูลอัตโนมัติ\n\n' +
      'กด “ตกลง” เพื่อลบ หรือ “ยกเลิก” เพื่อเก็บข้อมูลเดิมไว้'
    );
    if (!ok) return;
    resetProjectButton.disabled = true;
    convertButton.disabled = true;
    status.className = 'gdb-status-busy';
    status.textContent = '⏳ กำลังล้างข้อมูลทั้งหมดให้กลับเป็นฐานว่าง…';
    try {
      const cleared = await post('/api/project/reset', { replaceConfirmed: true });
      if (cleared.ok === false) throw Error(`ล้างฐานแล้ว แต่ลบไฟล์เก่าบางรายการไม่สำเร็จ: ${cleared.failedFiles.map(x => x.name).join(', ')}`);
      const summary = '✓ ล้างข้อมูลทั้งหมดเรียบร้อยแล้ว (0 หน่วย · ไม่มีการสำรองข้อมูล)';
      try { sessionStorage.setItem('road:conversion-summary', summary); } catch {}
      window.location.reload();
    } catch (error) {
      status.className = 'gdb-status-err';
      status.textContent = `✕ ล้างข้อมูลไม่สำเร็จ: ${error.message}`;
      resetProjectButton.disabled = false;
      updateButton();
    }
  });
}

loadExistingGpkgs().then(() => {
  let summary = '';
  try { summary = sessionStorage.getItem('road:conversion-summary') || ''; sessionStorage.removeItem('road:conversion-summary'); } catch {}
  if (summary) {
    status.className = 'gdb-status-ok';
    status.textContent = summary;
    $('#gdb-converter-panel').open = true;
  }
});
