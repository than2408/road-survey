import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { findPythonEnvironment } from './runtime-setup.mjs';

const roadName = /^ROAD_\d+$/i;
const parcelName = /^PARCEL_\d+_\d+$/i;
const blockName = /^BLOCK_FIX_\d+$/i;
const branchName = /^(BRANCH_CODE|BRANCH_COD)$/i;

function run(file, args, timeout = 120000, windowsHide = true, env = process.env) {
  return new Promise((resolveRun, reject) => execFile(file, args,
    { env, windowsHide, timeout, maxBuffer: 32 * 1024 * 1024 },
    (error, stdout, stderr) => error
      ? reject(Error((stderr || error.message).trim()))
      : resolveRun(stdout)));
}

async function runPythonFallback(args, timeout = 120000) {
  const { python, env } = await findPythonEnvironment({ needPyogrio: true });
  const script = fileURLToPath(new URL('./gdb-fallback.py', import.meta.url));
  return new Promise((resolveRun, reject) => execFile(python, [script, ...args],
    { env, windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        try { reject(Error(JSON.parse(stdout).error)); }
        catch { reject(Error((stderr || error.message).trim())); }
        return;
      }
      try { resolveRun(JSON.parse(stdout)); }
      catch { reject(Error('ผลประมวลผล GDB จาก Python ไม่ใช่ JSON ที่อ่านได้')); }
    }));
}

export async function findGdal() {
  const candidates = [];
  if (process.env.GDAL_BIN) candidates.push(process.env.GDAL_BIN);
  if (process.platform === 'win32') {
    const roots = [
      process.env.ProgramFiles || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : null
    ].filter(Boolean);
    for (const root of roots) {
      const folders = (await readdir(root, { withFileTypes: true }).catch(() => []))
        .filter(entry => entry.isDirectory() && /^QGIS /i.test(entry.name))
        .map(entry => entry.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      candidates.push(...folders.map(folder => join(root, folder, 'bin')));
    }
    candidates.push('C:\\OSGeo4W64\\bin', 'C:\\OSGeo4W\\bin');
    try {
      const found = await run('where.exe', ['ogrinfo.exe'], 5000);
      for (const line of found.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
        candidates.push(dirname(line));
      }
    } catch { /* ogrinfo not on PATH */ }
  } else {
    try {
      const found = await run('which', ['ogrinfo'], 5000);
      if (found.trim()) candidates.push(dirname(found.trim().split(/\r?\n/)[0]));
    } catch { /* ogrinfo not on PATH */ }
  }
  for (const folder of candidates) {
    const ogrinfo = join(folder, process.platform === 'win32' ? 'ogrinfo.exe' : 'ogrinfo');
    const ogr2ogr = join(folder, process.platform === 'win32' ? 'ogr2ogr.exe' : 'ogr2ogr');
    if ((await stat(ogrinfo).catch(() => null))?.isFile() &&
        (await stat(ogr2ogr).catch(() => null))?.isFile()) return { ogrinfo, ogr2ogr };
  }
  throw Error('ไม่พบ GDAL (ogrinfo/ogr2ogr) กรุณาติดตั้ง QGIS หรือระบุโฟลเดอร์ bin ใน GDAL_BIN');
}

async function tryFindGdal() {
  try { return await findGdal(); }
  catch { return null; }
}

async function checkedGdb(path) {
  if (typeof path !== 'string' || !/\.gdb[\\/]?$/i.test(path)) throw Error('กรุณาเลือกโฟลเดอร์ .gdb');
  if (/^\\\\/.test(path.trim())) throw Error('ไม่อนุญาตให้ใช้พาธเครือข่าย (UNC path) สำหรับไฟล์ .gdb กรุณาคัดลอกลงเครื่องก่อน');
  const actual = await realpath(resolve(path));
  if (!(await stat(actual)).isDirectory()) throw Error('ต้นทางต้องเป็นโฟลเดอร์ File Geodatabase (.gdb)');
  return actual;
}

async function ogrJson(ogrinfo, args) {
  return JSON.parse(await run(ogrinfo, ['-ro', '-json', ...args]));
}

function fieldFor(layer) {
  return layer.fields?.find(field => branchName.test(field.name))?.name || null;
}

const inspectCache = new Map();
const branchCache = new Map();

async function gdbStamp(source) {
  const ts = await stat(join(source, 'timestamps')).catch(() => null);
  const dir = await stat(source).catch(() => null);
  return `${ts?.mtimeMs ?? 0}:${dir?.mtimeMs ?? 0}`;
}

function detectThaiIndian1975Zone(crsObj) {
  const wkt = typeof crsObj === 'string' ? crsObj : (crsObj?.wkt || '');
  if (!wkt) return null;
  if (/ID\["EPSG"\s*,\s*24047\]|EPSG:24047/i.test(wkt)) return 47;
  if (/ID\["EPSG"\s*,\s*24048\]|EPSG:24048/i.test(wkt)) return 48;
  if (/Indian[ _]1975/i.test(wkt)) {
    if (/zone[ _]*47|(?:natural origin|central_meridian)"\s*,\s*99\b/i.test(wkt)) return 47;
    if (/zone[ _]*48|(?:natural origin|central_meridian)"\s*,\s*105\b/i.test(wkt)) return 48;
  }
  return null;
}

function thaiIndian1975Proj4(zone) {
  return `+proj=utm +zone=${zone} +a=6377276.345 +b=6356075.41314024 +towgs84=209,818,290,0,0,0,0 +units=m +no_defs`;
}

export async function inspectGdb(path, { usePythonFallback = false } = {}) {
  const source = await checkedGdb(path);
  const stamp = await gdbStamp(source);
  const cacheKey = `${source}|${stamp}|${usePythonFallback ? 'py' : 'gdal'}`;
  if (inspectCache.has(cacheKey)) return inspectCache.get(cacheKey);
  const gdal = usePythonFallback ? null : await tryFindGdal();
  let result;
  if (!gdal) {
    result = await runPythonFallback(['inspect', source]);
  } else {
    const info = await ogrJson(gdal.ogrinfo, ['-so', '-al', source]);
    if (info.driverShortName !== 'OpenFileGDB' && info.driverShortName !== 'FileGDB') {
      throw Error('ไฟล์ที่เลือกไม่ใช่ File Geodatabase');
    }
    const layers = (info.layers || [])
      .filter(layer => (roadName.test(layer.name) || parcelName.test(layer.name) || blockName.test(layer.name)) &&
        /Polygon/i.test(layer.geometryFields?.[0]?.type || ''))
      .map(layer => {
        const crsObj = layer.geometryFields?.[0]?.coordinateSystem;
        return {
          name: layer.name,
          kind: roadName.test(layer.name) ? 'road' : blockName.test(layer.name) ? 'block_fix' : 'parcels',
          branchField: fieldFor(layer),
          count: layer.featureCount ?? null,
          hasCrs: Boolean(crsObj),
          indian1975Zone: detectThaiIndian1975Zone(crsObj),
          geometryType: layer.geometryFields?.[0]?.type || ''
        };
      });
    result = { path: source, layers };
  }
  inspectCache.set(cacheKey, result);
  return result;
}

export async function branchCodes(path, layerName, { usePythonFallback = false } = {}) {
  const info = await inspectGdb(path, { usePythonFallback });
  if (layerName === '__ALL_PARCEL__') {
    const parcelLayers = info.layers.filter(item => item.kind === 'parcels' && item.branchField);
    if (!parcelLayers.length) throw Error('ไม่พบชั้น PARCEL_xx_xx ที่มี BRANCH_CODE หรือ BRANCH_COD');
    const allCodes = new Set();
    for (const pl of parcelLayers) {
      const part = await branchCodes(info.path, pl.name, { usePythonFallback });
      for (const c of part) allCodes.add(c);
    }
    return [...allCodes].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }
  const layer = info.layers.find(item => item.name === layerName && item.kind === 'parcels');
  if (!layer) throw Error('เลือกได้เฉพาะชั้น PARCEL_xx_xx ที่พบใน GDB');
  if (!layer.branchField) throw Error(`ชั้น ${layer.name} ไม่มี BRANCH_CODE หรือ BRANCH_COD`);
  const stamp = await gdbStamp(info.path);
  const cacheKey = `${info.path}|${layer.name}|${stamp}|${usePythonFallback ? 'py' : 'gdal'}`;
  if (branchCache.has(cacheKey)) return branchCache.get(cacheKey);
  const gdal = usePythonFallback ? null : await tryFindGdal();
  let codes;
  if (!gdal) {
    const res = await runPythonFallback(['branches', info.path, layer.name, layer.branchField]);
    codes = [...new Set((res.codes || []).map(v => String(v).trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } else {
    const name = layer.name.replaceAll('"', '""');
    const sql = `SELECT DISTINCT ${layer.branchField} FROM "${name}"`;
    const result = await ogrJson(gdal.ogrinfo, ['-features', '-dialect', 'OGRSQL', '-sql', sql, info.path]);
    codes = [...new Set((result.layers?.[0]?.features || [])
      .map(feature => String(feature.properties?.[layer.branchField] ?? '').trim())
      .filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }
  branchCache.set(cacheKey, codes);
  return codes;
}

export async function convertGdb({ path, roadLayer, parcelLayer, blockLayer, branchCode, outputDir, usePythonFallback = false }) {
  const info = await inspectGdb(path, { usePythonFallback });
  const roadLayers = roadLayer === '__ALL_ROAD__'
    ? info.layers.filter(layer => layer.kind === 'road')
    : info.layers.filter(layer => layer.name === roadLayer && layer.kind === 'road');
  const parcelLayers = parcelLayer === '__ALL_PARCEL__'
    ? info.layers.filter(layer => layer.kind === 'parcels')
    : info.layers.filter(layer => layer.name === parcelLayer && layer.kind === 'parcels');
  const blockLayers = info.layers.filter(layer => layer.kind === 'block_fix' &&
    (blockLayer === undefined || blockLayer === '__ALL_BLOCK_FIX__' || layer.name === blockLayer));
  if (!roadLayers.length || !parcelLayers.length) throw Error('ต้องเลือกชั้น ROAD_xx และ PARCEL_xx_xx จาก GDB ที่ตรวจพบ');
  if (blockLayer && !blockLayers.length) throw Error('ไม่พบชั้น Polygon BLOCK_FIX_xx ที่เลือกใน GDB');
  for (const l of [...roadLayers, ...parcelLayers, ...blockLayers]) {
    if (!l.branchField) throw Error(`ชั้น ${l.name} ไม่มีฟิลด์ BRANCH_CODE หรือ BRANCH_COD เพื่อกรองอย่างปลอดภัย`);
    if (!l.hasCrs) throw Error(`ชั้น ${l.name} ไม่มี CRS ที่ตรวจสอบได้ กรุณากำหนด CRS ต้นทางใน QGIS ก่อนแปลง`);
  }
  const code = String(branchCode ?? '').trim();
  if (!/^[\p{L}\p{N}_-]{1,32}$/u.test(code)) throw Error('กรุณาเลือกรหัส BRANCH_CODE ที่ถูกต้อง');
  const choices = await branchCodes(info.path, parcelLayer === '__ALL_PARCEL__' ? '__ALL_PARCEL__' : parcelLayers[0].name, { usePythonFallback });
  if (!choices.includes(code)) throw Error(`ไม่พบ BRANCH_CODE ${code} ในชั้นรูปแปลงที่เลือก`);
  const gdal = usePythonFallback ? null : await tryFindGdal();
  const targetDir = resolve(outputDir);
  await mkdir(targetDir, { recursive: true });
  const target = join(targetDir, `road-parcels-${code}-${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.gpkg`);
  try {
    if (!gdal) {
      const res = await runPythonFallback(
        ['convert', info.path,
          roadLayers.map(l => l.name).join(','), roadLayers.map(l => l.branchField).join(','),
          parcelLayers.map(l => l.name).join(','), parcelLayers.map(l => l.branchField).join(','),
          code, target,
          blockLayers.map(l => l.name).join(','), blockLayers.map(l => l.branchField).join(',')],
        30 * 60 * 1000
      );
      return { path: target, fileName: basename(target), branchCode: code, counts: res.counts,
        bytes: res.bytes ?? (await stat(target)).size, source: info.path };
    }
    const fastGpkgEnv = { ...process.env, OGR_SQLITE_SYNCHRONOUS: 'OFF', OGR_SQLITE_CACHE: '256' };
    let fileCreated = false;
    for (const [groupLayers, outputName] of [[roadLayers, 'road'], [parcelLayers, 'parcels'], [blockLayers, 'block_fix']]) {
      let layerCreated = false;
      for (const layer of groupLayers) {
        const where = `${layer.branchField} = '${code}'`;
        const srsArgs = layer.indian1975Zone ? ['-s_srs', thaiIndian1975Proj4(layer.indian1975Zone)] : [];
        const modeArgs = !fileCreated ? ['-f', 'GPKG'] : (layerCreated ? ['-update', '-append', '-addfields'] : ['-update']);
        const lcoArgs = layerCreated ? [] : ['-lco', 'SPATIAL_INDEX=YES'];
        await run(gdal.ogr2ogr, [
          ...modeArgs, target, info.path, layer.name,
          '-nln', outputName, '-nlt', 'PROMOTE_TO_MULTI', '-makevalid', '-where', where, ...srsArgs, '-t_srs', 'EPSG:4326',
          ...lcoArgs
        ], 30 * 60 * 1000, true, fastGpkgEnv);
        fileCreated = true;
        layerCreated = true;
      }
    }
    const output = await ogrJson(gdal.ogrinfo, ['-so', '-al', target]);
    const counts = Object.fromEntries((output.layers || []).map(layer => [layer.name, layer.featureCount ?? 0]));
    if (!counts.road || !counts.parcels) throw Error('ผลแปลงไม่มีถนนหรือรูปแปลงสำหรับ BRANCH_CODE นี้');
    return { path: target, fileName: basename(target), branchCode: code, counts,
      bytes: (await stat(target)).size, source: info.path };
  } catch (error) {
    await unlink(target).catch(() => {});
    throw error;
  }
}

export async function discoverGdb(root) {
  const found = [];
  const skip = new Set(['node_modules', '.git', 'data', 'reference-cache']);
  async function walk(folder, depth) {
    if (depth > 4) return;
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || skip.has(entry.name)) continue;
      const path = join(folder, entry.name);
      if (/\.gdb$/i.test(entry.name)) { found.push(path); continue; }
      await walk(path, depth + 1);
    }
  }
  await walk(resolve(root), 0);
  return found.sort((a, b) => a.localeCompare(b, 'th'));
}

export async function listConvertedBranches(outputDir) {
  const dir = resolve(outputDir);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const byBranch = new Map();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.gpkg')) continue;
    const match = entry.name.match(/^road-parcels-([^-]+)-.+\.gpkg$/i);
    if (!match) continue;
    const branchCode = match[1];
    const info = await stat(join(dir, entry.name)).catch(() => null);
    if (!info) continue;
    const prev = byBranch.get(branchCode);
    if (!prev || info.mtimeMs > prev.mtimeMs) {
      byBranch.set(branchCode, { branchCode, fileName: entry.name, bytes: info.size, mtimeMs: info.mtimeMs });
    }
  }
  return [...byBranch.values()].sort((a, b) => a.branchCode.localeCompare(b.branchCode, undefined, { numeric: true }));
}

// Read only the road layer. Parcels can contain hundreds of thousands of records.
export async function readConvertedRoad(gpkgPath, { usePythonFallback = false } = {}) {
  const actual = await realpath(resolve(gpkgPath));
  if (!(await stat(actual)).isFile() || !/\.gpkg$/i.test(actual)) throw Error('ต้องเป็นไฟล์ GPKG ที่แปลงแล้ว');
  const temporary = join(tmpdir(), `road-gpkg-${randomUUID()}.geojson`);
  try {
    const gdal = usePythonFallback ? null : await tryFindGdal();
    if (gdal) {
      await run(gdal.ogr2ogr, ['-f', 'GeoJSON', temporary, actual, 'road', '-makevalid', '-t_srs', 'EPSG:4326']);
    } else {
      await runPythonFallback(['read-road', actual, temporary]);
    }
    const data = JSON.parse(await readFile(temporary, 'utf8'));
    if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) || !data.features.length)
      throw Error('GPKG ไม่มีชั้น road ที่มีหน่วยที่ดิน');
    return data;
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export async function pickGdbFolder(initialPath = '') {
  if (process.platform !== 'win32') {
    throw Error('หน้าต่างเลือกโฟลเดอร์อัตโนมัติรองรับเฉพาะ Windows กรุณาลากโฟลเดอร์ .gdb มาวางหรือวาง path แทน');
  }
  const rawInit = typeof initialPath === 'string' ? initialPath.trim() : '';
  const candidateInit = rawInit && !/^\\\\/.test(rawInit) ? resolve(rawInit) : '';
  let startDir = '';
  if (candidateInit) {
    const st = await stat(candidateInit).catch(() => null);
    if (st?.isDirectory()) startDir = candidateInit;
    else {
      const parent = dirname(candidateInit);
      if ((await stat(parent).catch(() => null))?.isDirectory()) startDir = parent;
    }
  }
  const psScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -Language CSharp @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class ModernFolderPicker {',
    '  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]',
    '  private class FileOpenDialogRCW {}',
    '  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  private interface IFileOpenDialog {',
    '    [PreserveSig] uint Show(IntPtr parent);',
    '    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);',
    '    void SetFileTypeIndex(uint iFileType);',
    '    void GetFileTypeIndex(out uint piFileType);',
    '    void Advise(IntPtr pfde, out uint pdwCookie);',
    '    void Unadvise(uint dwCookie);',
    '    void SetOptions(uint fos);',
    '    void GetOptions(out uint pfos);',
    '    void SetDefaultFolder(IShellItem psi);',
    '    void SetFolder(IShellItem psi);',
    '    void GetFolder(out IShellItem ppsi);',
    '    void GetCurrentSelection(out IShellItem ppsi);',
    '    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);',
    '    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);',
    '    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);',
    '    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);',
    '    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);',
    '    void GetResult(out IShellItem ppsi);',
    '    void AddPlace(IShellItem psi, int fdap);',
    '    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);',
    '    void Close(int hr);',
    '    void SetClientGuid(ref Guid guid);',
    '    void ClearClientData();',
    '    void SetFilter(IntPtr pFilter);',
    '  }',
    '  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  private interface IShellItem {',
    '    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);',
    '    void GetParent(out IShellItem ppsi);',
    '    void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);',
    '    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);',
    '    void Compare(IShellItem psi, uint hint, out int piOrder);',
    '  }',
    '  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]',
    '  private static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, out IShellItem ppv);',
    '  public static string Pick(IntPtr owner, string title, string initialDir) {',
    '    var dlg = (IFileOpenDialog)new FileOpenDialogRCW();',
    '    uint opts;',
    '    dlg.GetOptions(out opts);',
    '    dlg.SetOptions(opts | 0x00000020u | 0x00000040u | 0x00001000u);',
    '    if (!string.IsNullOrEmpty(title)) dlg.SetTitle(title);',
    '    dlg.SetOkButtonLabel("เลือกโฟลเดอร์นี้");',
    '    if (!string.IsNullOrEmpty(initialDir)) {',
    '      try {',
    '        var iid = typeof(IShellItem).GUID;',
    '        IShellItem folder;',
    '        SHCreateItemFromParsingName(initialDir, IntPtr.Zero, ref iid, out folder);',
    '        dlg.SetFolder(folder);',
    '      } catch {}',
    '    }',
    '    uint hr = dlg.Show(owner);',
    '    if (hr != 0) return null;',
    '    IShellItem item;',
    '    dlg.GetResult(out item);',
    '    string path;',
    '    item.GetDisplayName(0x80058000u, out path);',
    '    return path;',
    '  }',
    '}',
    '"@',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$owner.ShowInTaskbar = $false',
    '$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
    '$owner.Opacity = 0',
    '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
    '$owner.Size = New-Object System.Drawing.Size(1, 1)',
    '$owner.Show()',
    '$owner.Activate()',
    '$init = $env:ROAD_DATA_PICK_DIR',
    '$picked = $null',
    'try {',
    '  $picked = [ModernFolderPicker]::Pick($owner.Handle, "เลือกโฟลเดอร์ File Geodatabase (.gdb)", $init)',
    '} catch {',
    '  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    '  $dialog.Description = "เลือกโฟลเดอร์ File Geodatabase (.gdb)"',
    '  $dialog.UseDescriptionForTitle = $true',
    '  $dialog.ShowNewFolderButton = $false',
    '  if ($init -and (Test-Path -LiteralPath $init)) { $dialog.SelectedPath = $init }',
    '  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $picked = $dialog.SelectedPath }',
    '}',
    '$owner.Close()',
    '$owner.Dispose()',
    'if ($picked) {',
    '  Write-Output (ConvertTo-Json @{ cancelled = $false; path = $picked } -Compress)',
    '} else {',
    '  Write-Output (ConvertTo-Json @{ cancelled = $true; path = "" } -Compress)',
    '}'
  ].join('\r\n');
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const stdout = await run(
    'powershell.exe',
    ['-NoProfile', '-STA', '-EncodedCommand', encoded],
    5 * 60 * 1000,
    true,
    { ...process.env, ROAD_DATA_PICK_DIR: startDir }
  );
  const parsed = JSON.parse(stdout.trim() || '{"cancelled":true,"path":""}');
  if (parsed.cancelled || !parsed.path) return { cancelled: true, path: '', nestedGdbs: [] };
  const selected = await realpath(resolve(parsed.path)).catch(() => resolve(parsed.path));
  if (/\.gdb$/i.test(selected)) return { cancelled: false, path: selected, nestedGdbs: [] };
  const entries = await readdir(selected, { withFileTypes: true }).catch(() => []);
  const nestedGdbs = entries
    .filter(e => e.isDirectory() && /\.gdb$/i.test(e.name))
    .map(e => join(selected, e.name))
    .sort((a, b) => a.localeCompare(b, 'th'));
  return { cancelled: false, path: nestedGdbs.length === 1 ? nestedGdbs[0] : selected, nestedGdbs };
}

async function matchesGdbSamples(gdbDir, samples) {
  for (const sample of samples) {
    const name = String(sample?.name || '');
    const size = Number(sample?.size);
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || !Number.isFinite(size)) return false;
    const st = await stat(join(gdbDir, name)).catch(() => null);
    if (!st?.isFile() || st.size !== size) return false;
  }
  return (await stat(join(gdbDir, 'gdb')).catch(() => null))?.isFile() || samples.length > 0;
}

export async function locateGdb({ folderName, samples = [] }, extraRoots = []) {
  const name = basename(String(folderName || '').trim());
  if (!/\.gdb$/i.test(name)) return { path: null };
  const cleanSamples = Array.isArray(samples) ? samples.slice(0, 5) : [];
  const roots = new Set();
  for (const r of extraRoots) if (r) roots.add(resolve(r));
  if (process.env.USERPROFILE) {
    for (const sub of ['Desktop', 'Documents', 'Downloads', '']) {
      roots.add(sub ? join(process.env.USERPROFILE, sub) : process.env.USERPROFILE);
    }
  }
  if (process.platform === 'win32') {
    for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZC') {
      const drive = `${letter}:\\`;
      if ((await stat(drive).catch(() => null))?.isDirectory()) roots.add(drive);
    }
  }
  const skip = new Set(['node_modules', '.git', 'Windows', 'Program Files', 'Program Files (x86)', 'ProgramData', '$Recycle.Bin', 'System Volume Information', 'AppData']);
  const deadline = Date.now() + 1500;
  const visited = new Set();

  async function search(dir, depth, maxDepth) {
    if (Date.now() > deadline || depth > maxDepth) return null;
    const key = dir.toLowerCase();
    if (visited.has(key)) return null;
    visited.add(key);
    const direct = join(dir, name);
    if ((await stat(direct).catch(() => null))?.isDirectory() && await matchesGdbSamples(direct, cleanSamples)) {
      return await realpath(direct).catch(() => direct);
    }
    if (depth >= maxDepth) return null;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || skip.has(entry.name) || entry.name.startsWith('.')) continue;
      if (entry.name.toLowerCase() === name.toLowerCase()) {
        const candidate = join(dir, entry.name);
        if (await matchesGdbSamples(candidate, cleanSamples)) return await realpath(candidate).catch(() => candidate);
      }
      if (/\.gdb$/i.test(entry.name)) continue;
      const found = await search(join(dir, entry.name), depth + 1, maxDepth);
      if (found) return found;
    }
    return null;
  }

  for (const root of roots) {
    const isDrive = /^[A-Z]:\\$/i.test(root);
    const found = await search(root, 0, isDrive ? 4 : 3);
    if (found) return { path: found };
  }
  return { path: null };
}

export async function cleanupStagedGdb(stagingRoot, keepSession = '') {
  const root = resolve(stagingRoot);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keepSession) continue;
    await rm(join(root, entry.name), { recursive: true, force: true }).catch(() => {});
  }
}

export function stageGdbFilePath(stagingRoot, sessionId, folderName, fileName) {
  const cleanSession = String(sessionId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(cleanSession)) throw Error('รหัสเซสชันนำเข้า GDB ไม่ถูกต้อง');
  const cleanFolder = basename(String(folderName || '').trim());
  if (!/\.gdb$/i.test(cleanFolder) || cleanFolder.includes('..')) throw Error('ชื่อโฟลเดอร์ต้องลงท้ายด้วย .gdb');
  const cleanFile = basename(String(fileName || '').trim());
  if (!cleanFile || cleanFile === '.' || cleanFile === '..') throw Error('ชื่อไฟล์ในโฟลเดอร์ GDB ไม่ถูกต้อง');
  const root = resolve(stagingRoot);
  const gdbDir = resolve(root, cleanSession, cleanFolder);
  const filePath = resolve(gdbDir, cleanFile);
  if (!filePath.startsWith(gdbDir + (process.platform === 'win32' ? '\\' : '/'))) {
    throw Error('เส้นทางไฟล์ใน GDB ไม่ถูกต้อง');
  }
  return { gdbDir, filePath };
}

export async function inspectBasemapGridGdb(rawPath) {
  const path = await checkedGdb(rawPath);
  return await runPythonFallback(['inspect-grid', path], 120000);
}

export async function extractBasemapGridGdb({ path: rawPath, layer, gpkgTarget = '' }) {
  const path = await checkedGdb(rawPath);
  const cleanLayer = String(layer || '').trim();
  if (!cleanLayer) throw Error('กรุณาเลือกชั้นข้อมูลระวาง 1:4000');
  const outJson = join(tmpdir(), `utm-grid-${randomUUID()}.json`);
  try {
    const args = ['extract-grid', path, cleanLayer, outJson];
    if (gpkgTarget) args.push(gpkgTarget);
    await runPythonFallback(args, 240000);
    return JSON.parse(await readFile(outJson, 'utf8'));
  } finally {
    await unlink(outJson).catch(() => {});
  }
}
