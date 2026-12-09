import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { gisVersionDifferences } from './gis-runtime-lock.mjs';

const execFileAsync = promisify(execFile);
const managedRoot=fileURLToPath(new URL('.runtime/gis/',import.meta.url));
const managedParent=dirname(managedRoot);
const managedPythonAt=root=>join(root,process.platform==='win32'?'Scripts':'bin',process.platform==='win32'?'python.exe':'python');
const managedPython=managedPythonAt(managedRoot);
const activeMarkerAt=parent=>join(parent,'gis-active.json');
async function activeManagedRoot(parent=managedParent) {
  let name='';
  try { name=JSON.parse(await readFile(activeMarkerAt(parent),'utf8')).directory; } catch {}
  return typeof name==='string' && /^gis-next-[a-f0-9-]{36}$/.test(name) && await isFile(managedPythonAt(join(parent,name)))
    ? join(parent,name) : join(parent,'gis');
}
async function activateManagedRoot(parent,root) {
  const temp=join(parent,`gis-active-${randomUUID()}.tmp`);
  try {
    await writeFile(temp,JSON.stringify({directory:root.split(/[\\/]/).at(-1)}),{flag:'wx'});
    await rename(temp,activeMarkerAt(parent));
  } finally { await rm(temp,{force:true}).catch(()=>{}); }
}
function managedEnvironment(root=managedRoot,baseEnv=process.env) {
  const env=buildStandalonePythonEnv(baseEnv);
  delete env.PYTHONHOME;delete env.PYTHONPATH;
  env.VIRTUAL_ENV=root;
  return env;
}
function safeManagedCandidate(parent,root) {
  return resolve(root).startsWith(resolve(parent)+sep) && /^gis-next-[a-f0-9-]{36}$/.test(basename(root));
}

let cachedEnvPromise = null;

function run(file, args, env = process.env, timeout = 30000) {
  return execFileAsync(file, args, { env, windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 });
}

async function isFile(path) {
  return Boolean((await stat(path).catch(() => null))?.isFile());
}

async function listMatchingDirs(parent, pattern) {
  if (!parent) return [];
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  return entries
    .filter(entry => entry.isDirectory() && pattern.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

export function buildQgisPythonEnv(base, baseEnv = process.env) {
  let pyDirName = 'Python312';
  try {
    const appsEntries = readdirSync(join(base, 'apps'), { withFileTypes: true });
    const found = appsEntries
      .filter(e => e.isDirectory() && /^Python3\d+$/i.test(e.name))
      .map(e => e.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
    if (found) pyDirName = found;
  } catch { /* fallback to Python312 */ }
  const pyHome = join(base, 'apps', pyDirName);
  return {
    ...baseEnv,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONHOME: pyHome,
    PYTHONPATH: join(pyHome, 'Lib', 'site-packages'),
    GDAL_DATA: baseEnv.GDAL_DATA || join(base, 'apps', 'gdal', 'share', 'gdal'),
    PROJ_DATA: baseEnv.PROJ_DATA || join(base, 'share', 'proj'),
    PATH: [
      join(base, 'bin'),
      join(base, 'apps', 'gdal', 'bin'),
      pyHome,
      baseEnv.PATH || ''
    ].filter(Boolean).join(';')
  };
}

export function buildStandalonePythonEnv(baseEnv = process.env) {
  return {
    ...baseEnv,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8'
  };
}

function isWindowsStoreStub(exePath) {
  return /\\Microsoft\\WindowsApps\\python[^\\/]*\.exe$/i.test(exePath);
}

async function verifyPython(pythonPath, env) {
  if (!(await isFile(pythonPath))) return null;
  if (process.platform === 'win32' && isWindowsStoreStub(pythonPath)) return null;
  try {
    const { stdout } = await run(pythonPath, ['-c', 'import sys; print(sys.executable)'], env, 10000);
    const actual = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (!actual) return null;
    const canonical = await realpath(actual).catch(() => resolve(actual));
    return { python: actual, canonical, env };
  } catch {
    return null;
  }
}

export async function discoverPythons(baseEnv = process.env) {
  const candidates = [];
  const add = (python, env, kind) => candidates.push({ python, env, kind });

  if (baseEnv.ROAD_DATA_PYTHON) {
    add(baseEnv.ROAD_DATA_PYTHON, buildStandalonePythonEnv(baseEnv), 'override');
  }
  if(baseEnv.ROAD_DATA_SKIP_MANAGED_GIS !== '1') {
    const activeRoot=await activeManagedRoot();
    const activePython=managedPythonAt(activeRoot);
    if(await isFile(activePython)) add(activePython,managedEnvironment(activeRoot,baseEnv),'managed');
  }

  if (process.platform === 'win32') {
    const roots = [
      baseEnv.ProgramFiles || 'C:\\Program Files',
      baseEnv['ProgramFiles(x86)'],
      baseEnv.LOCALAPPDATA ? join(baseEnv.LOCALAPPDATA, 'Programs') : null
    ].filter(Boolean);

    for (const root of roots) {
      for (const folder of await listMatchingDirs(root, /^QGIS /i)) {
        const base = join(root, folder);
        add(join(base, 'bin', 'python.exe'), buildQgisPythonEnv(base, baseEnv), 'qgis');
      }
      for (const folder of await listMatchingDirs(root, /^Python\d*/i)) {
        add(join(root, folder, 'python.exe'), buildStandalonePythonEnv(baseEnv), 'standalone');
      }
    }

    for (const osgeoBase of ['C:\\OSGeo4W64', 'C:\\OSGeo4W']) {
      add(join(osgeoBase, 'bin', 'python.exe'), buildQgisPythonEnv(osgeoBase, baseEnv), 'qgis');
    }

    if (baseEnv.LOCALAPPDATA) {
      const localPython = join(baseEnv.LOCALAPPDATA, 'Python');
      add(join(localPython, 'bin', 'python.exe'), buildStandalonePythonEnv(baseEnv), 'standalone');
      for (const folder of await listMatchingDirs(localPython, /^pythoncore-/i)) {
        add(join(localPython, folder, 'python.exe'), buildStandalonePythonEnv(baseEnv), 'standalone');
      }
    }

    // Windows Python launcher (py -0p / py -3)
    try {
      const { stdout } = await run('py.exe', ['-3', '-c', 'import sys; print(sys.executable)'], baseEnv, 8000);
      const exe = stdout.trim().split(/\r?\n/)[0]?.trim();
      if (exe) add(exe, buildStandalonePythonEnv(baseEnv), 'standalone');
    } catch { /* py launcher may not exist */ }

    for (const cmd of ['python.exe', 'python3.exe']) {
      try {
        const { stdout } = await run('where.exe', [cmd], baseEnv, 5000);
        for (const line of stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
          add(line, buildStandalonePythonEnv(baseEnv), 'standalone');
        }
      } catch { /* not on PATH */ }
    }

    for (const folder of await listMatchingDirs('C:\\', /^Python\d+/i)) {
      add(join('C:\\', folder, 'python.exe'), buildStandalonePythonEnv(baseEnv), 'standalone');
    }
  } else {
    for (const cmd of ['python3', 'python']) {
      try {
        const { stdout } = await run('which', [cmd], baseEnv, 5000);
        const exe = stdout.trim().split(/\r?\n/)[0]?.trim();
        if (exe) add(exe, buildStandalonePythonEnv(baseEnv), 'standalone');
      } catch { /* not on PATH */ }
    }
  }

  const seen = new Set();
  const verified = [];
  for (const item of candidates) {
    const res = await verifyPython(item.python, item.env);
    if (!res) continue;
    const key = `${item.kind}:${res.canonical.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    verified.push({ ...res, kind: item.kind });
  }
  return verified;
}

export async function checkPythonPackages(candidate) {
  const script = [
    'import importlib, json',
    'mods = ["shapely", "pyproj", "pyogrio", "osgeo.ogr", "pip", "numpy"]',
    'def available(name):',
    '    try:',
    '        importlib.import_module(name)',
    '        return True',
    '    except Exception:',
    '        return False',
    'result = {m: available(m) for m in mods}',
    'import sys',
    'versions = {"python": sys.version.split()[0]}',
    'for name in ["shapely", "pyproj", "pyogrio", "numpy"]:',
    '    if result[name]: versions[name] = importlib.import_module(name).__version__',
    'if result["pyogrio"]: versions["gdal"] = importlib.import_module("pyogrio").__gdal_version_string__',
    'if result["pyproj"]: versions["proj"] = importlib.import_module("pyproj").proj_version_str',
    'if result["shapely"]: versions["geos"] = importlib.import_module("shapely").geos_version_string',
    'result["versions"] = versions',
    'print(json.dumps(result))'
  ].join('\n');
  try {
    const { stdout } = await run(candidate.python, ['-c', script], candidate.env, 15000);
    return JSON.parse(stdout.trim());
  } catch {
    return { shapely: false, pyproj: false, pyogrio: false, osgeo: false, 'osgeo.ogr': false, pip: false };
  }
}

export function missingPackagesFor(available, { needPyogrio = false } = {}) {
  const missing = [];
  if (!available.shapely) missing.push('shapely');
  if (!available.pyproj) missing.push('pyproj');
  const hasGeoReader = available.pyogrio || available['osgeo.ogr'];
  if (!hasGeoReader || (needPyogrio && !available.pyogrio)) {
    missing.push('pyogrio');
  }
  return [...new Set(missing)];
}

export async function hasSystemGdalCli(baseEnv = process.env) {
  if (baseEnv.GDAL_BIN) {
    const ext = process.platform === 'win32' ? '.exe' : '';
    if (await isFile(join(baseEnv.GDAL_BIN, `ogrinfo${ext}`)) &&
        await isFile(join(baseEnv.GDAL_BIN, `ogr2ogr${ext}`))) return true;
  }
  if (process.platform === 'win32') {
    const roots = [
      baseEnv.ProgramFiles || 'C:\\Program Files',
      baseEnv['ProgramFiles(x86)'],
      baseEnv.LOCALAPPDATA ? join(baseEnv.LOCALAPPDATA, 'Programs') : null
    ].filter(Boolean);
    for (const root of roots) {
      for (const folder of await listMatchingDirs(root, /^QGIS /i)) {
        const bin = join(root, folder, 'bin');
        if (await isFile(join(bin, 'ogrinfo.exe')) && await isFile(join(bin, 'ogr2ogr.exe'))) return true;
      }
    }
    for (const bin of ['C:\\OSGeo4W64\\bin', 'C:\\OSGeo4W\\bin']) {
      if (await isFile(join(bin, 'ogrinfo.exe')) && await isFile(join(bin, 'ogr2ogr.exe'))) return true;
    }
    try {
      const { stdout: info } = await run('where.exe', ['ogrinfo.exe'], baseEnv, 5000);
      const { stdout: ogr2 } = await run('where.exe', ['ogr2ogr.exe'], baseEnv, 5000);
      if (info.trim() && ogr2.trim()) return true;
    } catch { /* not on PATH */ }
  }
  return false;
}

export async function findPythonEnvironment({ needPyogrio = false, forceRefresh = false } = {}) {
  if (!forceRefresh && !needPyogrio && cachedEnvPromise) return cachedEnvPromise;
  const resolveEnv = async () => {
    const candidates = await discoverPythons();
    if (!candidates.length) {
      throw Error('ไม่พบ Python ในเครื่อง (หรือ QGIS) กรุณาติดตั้ง Python 3 หรือ QGIS ก่อนใช้งาน');
    }
    const inspected = await Promise.all(candidates.map(async candidate => {
      const available = await checkPythonPackages(candidate);
      const missing = missingPackagesFor(available, { needPyogrio });
      return { ...candidate, available, missing };
    }));
    const ready = inspected.find(item => item.missing.length === 0);
    if (ready) return ready;
    // Prefer standalone Python if packages need to be installed via pip, otherwise first candidate.
    return inspected.find(item => item.kind === 'standalone') || inspected[0];
  };
  const promise = resolveEnv();
  if (!needPyogrio) {
    cachedEnvPromise = promise.catch(err => { cachedEnvPromise = null; throw err; });
  }
  return promise;
}

export function gisUpgradeArguments() {
  return ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', '--only-binary=:all:',
    '--timeout', '10', '--retries', '0', 'shapely', 'pyproj', 'pyogrio', 'numpy'];
}

async function runPipInstall(candidate, log) {
  if (candidate.kind !== 'managed') throw Error('อัปเดต GIS ได้เฉพาะ environment ของโปรเจกต์');
  if (!candidate.available.pip) {
    log('ไม่พบ pip ใน Python กำลังเรียก ensurepip...');
    await run(candidate.python, ['-m', 'ensurepip', '--upgrade'], candidate.env, 120000).catch(() => {});
  }
  const args = gisUpgradeArguments();
  try {
    await run(candidate.python, args, candidate.env, 5 * 60 * 1000);
  } catch (firstError) {
    throw Error(firstError.stderr || firstError.message);
  }
}

export async function ensurePythonDependencies({ install = true, log = console.log, services = {} } = {}) {
  const discover = services.discover || discoverPythons;
  const inspect = services.inspect || checkPythonPackages;
  const command = services.command || run;
  const upgrade = services.upgrade || runPipInstall;
  const gdalCliReady = await (services.gdal || hasSystemGdalCli)();
  const needPyogrio = !gdalCliReady;
  const candidates = await discover();
  if (!candidates.length) {
    return { ok: false, reason: 'no_python', gdalCliReady, missing: ['shapely', 'pyproj', 'pyogrio'], installed: [] };
  }

  const inspected = await Promise.all(candidates.map(async candidate => {
    const available = await inspect(candidate);
    const missing = missingPackagesFor(available, { needPyogrio });
    return { ...candidate, available, missing };
  }));

  const ready = inspected.find(item => item.missing.length === 0);
  if (ready && !install) {
    const versionDifferences=gisVersionDifferences(ready.available.versions,ready.kind);
    if (versionDifferences.length) log('ชุด GIS ที่พบต่างจากรุ่นทดสอบ: '+versionDifferences.map(x=>`${x.name} ${x.actual} (ทดสอบ ${x.expected})`).join(', '));
    return { ok: true, candidate: ready, gdalCliReady, missing: [], installed: [], versionDifferences };
  }

  // Prefer standalone Python (or override) for pip installation so we don't mutate QGIS internals unexpectedly.
  const standalone = inspected.filter(item => item.kind === 'standalone').sort((a,b) =>
    (b.available.versions?.python || '').localeCompare(a.available.versions?.python || '', undefined, { numeric: true }));
  let target = inspected.find(item => item.kind === 'managed') || inspected.find(item => item.kind === 'override')
    || standalone[0]
    || inspected[0];

  if (!install) {
    return { ok: false, reason: 'missing_packages', candidate: target, gdalCliReady, missing: target.missing, installed: [] };
  }

  log('กำลังสร้าง Python environment รุ่นใหม่เพื่อตรวจ GIS โดยคงรุ่นเดิมไว้...');
  const parent=services.managedDirectory || managedParent;
  const candidateRoot=join(parent,`gis-next-${randomUUID()}`);
  try {
    if(target.kind==='qgis') throw Error('ต้องมี Python แยกสำหรับสร้าง environment ของโปรเจกต์ โดยไม่ติดตั้งทับ QGIS');
    await mkdir(parent,{recursive:true});
    await command(target.python,['-m','venv',candidateRoot],target.env,120000);
    const candidate={python:managedPythonAt(candidateRoot),env:managedEnvironment(candidateRoot),kind:'managed',
      available:await inspect({python:managedPythonAt(candidateRoot),env:managedEnvironment(candidateRoot)}),
      missing:target.missing};
    await upgrade(candidate, log);
    await command(candidate.python, ['-m', 'pip', 'check'], candidate.env);
    // Exercise GEOS, PROJ, NumPy and GDAL together before selecting the updated runtime.
    await command(candidate.python, ['-c', [
      'import numpy as np, pyogrio',
      'from shapely.geometry import box',
      'from pyproj import Transformer',
      'assert box(0,0,10,10).area == 100',
      'assert int(np.array([1,2,3]).sum()) == 6',
      'x,y = Transformer.from_crs(4326,32648,always_xy=True).transform(105,15)',
      'assert abs(x-500000) < 1 and 1600000 < y < 1700000',
      'assert "GPKG" in pyogrio.list_drivers()'
    ].join('\n')], candidate.env);
    const after=await inspect(candidate);
    const remaining=missingPackagesFor(after,{needPyogrio:true});
    if(remaining.length)throw Error('ชุด GIS รุ่นใหม่ตรวจแล้วขาด: '+remaining.join(', '));
    await activateManagedRoot(parent,candidateRoot);
    cachedEnvPromise=null;
    log('ชุด GIS พร้อมใช้งาน: ' + JSON.stringify(after.versions));
    return {ok:true,candidate:{...candidate,available:after,missing:[]},gdalCliReady,missing:[],
      installed:['shapely','pyproj','pyogrio','numpy'].filter(name=>target.available.versions?.[name]!==after.versions?.[name])};
  } catch (error) {
    if(safeManagedCandidate(parent,candidateRoot))await rm(candidateRoot,{recursive:true,force:true}).catch(()=>{});
    const fallback=inspected.find(item=>item.missing.length===0);
    if (fallback) {
      cachedEnvPromise = null;
      log('ตรวจอัปเดต GIS ไม่สำเร็จ ใช้ชุดที่มีอยู่: ' + error.message);
      return { ok: true, candidate: fallback, gdalCliReady, missing: [], installed: [], updateError: error.message };
    }
    return {
      ok: false,
      reason: 'install_failed',
      candidate: target,
      gdalCliReady,
      missing: target.missing,
      installed: [],
      error: error.message
    };
  }

}
