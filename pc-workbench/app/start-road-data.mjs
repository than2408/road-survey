import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { currentServerBuild, projectIdentity } from './build-version.mjs';
import { ensurePythonDependencies } from './runtime-setup.mjs';

const execFileAsync = promisify(execFile);
const folder = dirname(fileURLToPath(import.meta.url));
const root = 'http://127.0.0.1:8090/';

async function probe(path) {
  try {
    const response = await fetch(root + path, { signal: AbortSignal.timeout(2500) });
    return { status: response.status, data: response.ok ? await response.json() : null };
  } catch { return null; }
}

export function portOwnerFromNetstat(stdout) {
  const row = stdout.split(/\r?\n/).find(line => /^\s*TCP\s+127\.0\.0\.1:8090\s+\S+\s+LISTENING\s+\d+\s*$/i.test(line));
  const pid = row && Number(row.trim().split(/\s+/).at(-1));
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

async function portOwner() {
  const { stdout } = await execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true });
  return portOwnerFromNetstat(stdout);
}

async function waitUntilReleased() {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (!(await portOwner())) return;
    await delay(200);
  }
  throw Error('พอร์ต 8090 ยังไม่ว่างหลังปิดเซิร์ฟเวอร์เดิม');
}

export function isNodeTasklist(stdout) {
  return /^"node(?:\.exe)?",/im.test(stdout.trim());
}

export function needsRestart(health, currentBuild, provinces) {
  return health?.build !== currentBuild || provinces?.status !== 200 ||
    !provinces.data?.provinces?.every(item => Object.hasOwn(item, 'officeCount'));
}

async function checkStartupDependencies() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw Error(`ต้องใช้ Node.js 22.13 ขึ้นไป (เครื่องนี้ใช้ ${process.versions.node})`);
  }
  if (process.argv.includes('--skip-dep-check') || process.env.ROAD_DATA_SKIP_DEP_CHECK === '1') {
    return;
  }
  let result = await ensurePythonDependencies({ install: true, log: message => console.log(message) });
  if (!result.ok && result.reason === 'no_python' && process.platform === 'win32') {
    console.log('ไม่พบ Python กำลังติดตั้ง Python 3.14 รุ่นล่าสุดผ่าน WinGet…');
    try {
      const installer = spawn('winget.exe', [
        'install', '--id', 'Python.Python.3.14', '--exact', '--scope', 'user', '--source', 'winget',
        '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'
      ], { stdio: 'inherit', windowsHide: false });
      const code = await new Promise((resolve, reject) => {
        installer.once('error', reject);
        installer.once('exit', value => resolve(value ?? 1));
      });
      if (code === 0) result = await ensurePythonDependencies({ install: true, log: message => console.log(message) });
      else console.warn(`WinGet ติดตั้ง Python ไม่สำเร็จ (รหัส ${code})`);
    } catch (error) {
      console.warn(`WinGet ใช้งานไม่ได้: ${error.message}`);
    }
  }
  if (!result.ok) {
    if (result.reason === 'no_python') {
      console.warn('คำเตือน: ไม่พบ Python ในเครื่อง ฟีเจอร์แปลง GDB และวิเคราะห์รูปแปลงข้อ 5 ยังไม่พร้อมใช้งาน');
      console.warn('ติดตั้ง Python 3.14 รุ่นล่าสุดจาก https://www.python.org/downloads/ แล้วเปิด Start-Road-Data.cmd ใหม่');
    } else {
      console.warn(`คำเตือน: ติดตั้งไลบรารี Python (${result.missing.join(', ')}) ไม่สำเร็จ: ${result.error || result.reason}`);
      if (result.candidate?.python) {
        console.warn(`สามารถติดตั้งเองภายหลังด้วยคำสั่ง: "${result.candidate.python}" -m pip install ${result.missing.join(' ')}`);
      }
    }
  }
}

async function main() {
  if (process.platform === 'win32') {
    const health = await probe('api/health');
    if (health?.data?.app === 'road-data-workbench' && health.data.project === projectIdentity) {
      if (!needsRestart(health.data, await currentServerBuild(), await probe('api/provinces'))) {
        await execFileAsync('rundll32.exe', ['url.dll,FileProtocolHandler', root], { windowsHide: true });
        return;
      }
      const response = await fetch(root + 'api/shutdown', { method: 'POST', signal: AbortSignal.timeout(2500) });
      if (!response.ok) throw Error('ยังปิดเซิร์ฟเวอร์เดิมไม่ได้ กรุณารอให้งานบันทึกหรือวิเคราะห์เสร็จก่อน');
      await waitUntilReleased();
    } else if (await portOwner()) {
      throw Error('พอร์ต 8090 มีโปรแกรมหรือ Workbench ที่ยังยืนยันโฟลเดอร์ไม่ได้ กรุณาปิดหน้าต่างเดิมหลังงานเสร็จ');
    }
  }
  await checkStartupDependencies();
  const child = spawn(process.execPath, [join(folder, 'server.mjs'), '--open'], { cwd: folder, stdio: 'inherit', windowsHide: false });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', value => resolve(value ?? 1));
  });
  process.exitCode = code;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase()) {
  main().catch(error => {
    console.error('เริ่มระบบไม่สำเร็จ: ' + error.message);
    process.exitCode = 1;
  });
}
