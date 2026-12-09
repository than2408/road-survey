import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { findPythonEnvironment } from './runtime-setup.mjs';

export const provinceNames = Object.fromEntries([
  ['10','กรุงเทพมหานคร'],['11','สมุทรปราการ'],['12','นนทบุรี'],['13','ปทุมธานี'],['14','พระนครศรีอยุธยา'],['15','อ่างทอง'],['16','ลพบุรี'],['17','สิงห์บุรี'],['18','ชัยนาท'],['19','สระบุรี'],
  ['20','ชลบุรี'],['21','ระยอง'],['22','จันทบุรี'],['23','ตราด'],['24','ฉะเชิงเทรา'],['25','ปราจีนบุรี'],['26','นครนายก'],['27','สระแก้ว'],
  ['30','นครราชสีมา'],['31','บุรีรัมย์'],['32','สุรินทร์'],['33','ศรีสะเกษ'],['34','อุบลราชธานี'],['35','ยโสธร'],['36','ชัยภูมิ'],['37','อำนาจเจริญ'],['38','บึงกาฬ'],['39','หนองบัวลำภู'],
  ['40','ขอนแก่น'],['41','อุดรธานี'],['42','เลย'],['43','หนองคาย'],['44','มหาสารคาม'],['45','ร้อยเอ็ด'],['46','กาฬสินธุ์'],['47','สกลนคร'],['48','นครพนม'],['49','มุกดาหาร'],
  ['50','เชียงใหม่'],['51','ลำพูน'],['52','ลำปาง'],['53','อุตรดิตถ์'],['54','แพร่'],['55','น่าน'],['56','พะเยา'],['57','เชียงราย'],['58','แม่ฮ่องสอน'],
  ['60','นครสวรรค์'],['61','อุทัยธานี'],['62','กำแพงเพชร'],['63','ตาก'],['64','สุโขทัย'],['65','พิษณุโลก'],['66','พิจิตร'],['67','เพชรบูรณ์'],
  ['70','ราชบุรี'],['71','กาญจนบุรี'],['72','สุพรรณบุรี'],['73','นครปฐม'],['74','สมุทรสาคร'],['75','สมุทรสงคราม'],['76','เพชรบุรี'],['77','ประจวบคีรีขันธ์'],
  ['80','นครศรีธรรมราช'],['81','กระบี่'],['82','พังงา'],['83','ภูเก็ต'],['84','สุราษฎร์ธานี'],['85','ระนอง'],['86','ชุมพร'],
  ['90','สงขลา'],['91','สตูล'],['92','ตรัง'],['93','พัทลุง'],['94','ปัตตานี'],['95','ยะลา'],['96','นราธิวาส']
]);

export const lddPortal = 'https://tswc.ldd.go.th/DownloadGIS/Index_Lu.html';

export function findProvinceDownload(html, provinceCode) {
  const name = provinceNames[provinceCode];
  if (!name) throw Error(`ไม่รู้จักรหัสจังหวัด ${provinceCode}`);
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const label = match[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim();
    if (label !== name) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1];
    if (!href) continue;
    const url = new URL(href, lddPortal);
    if (url.hostname !== 'tswc.ldd.go.th' || !url.pathname.toLowerCase().endsWith('.zip')) throw Error('ลิงก์ LDD จังหวัดไม่ใช่ไฟล์ ZIP จากกรมพัฒนาที่ดิน');
    return url.href;
  }
  throw Error(`หน้า LDD ไม่พบไฟล์ของจังหวัด${name} กรุณาตรวจหน้าดาวน์โหลดของกรมพัฒนาที่ดิน`);
}

export async function downloadLddProvince(provinceCode, cacheDir) {
  const name = provinceNames[provinceCode];
  if (!name) throw Error(`ไม่รู้จักรหัสจังหวัด ${provinceCode}`);
  const page = await fetch(lddPortal, { signal: AbortSignal.timeout(60000) });
  if (!page.ok) throw Error(`เปิดรายการ LDD ไม่สำเร็จ (HTTP ${page.status})`);
  const bytes = new Uint8Array(await page.arrayBuffer());
  const utf8 = new TextDecoder('utf-8').decode(bytes);
  const html = utf8.includes(name) ? utf8 : new TextDecoder('windows-874').decode(bytes);
  const sourceUrl = findProvinceDownload(html, provinceCode);
  const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!response.ok || !response.body) throw Error(`ดาวน์โหลด LDD ${name} ไม่สำเร็จ (HTTP ${response.status})`);
  await mkdir(cacheDir, { recursive: true });
  const workDir = await mkdtemp(join(tmpdir(), 'road-ldd-'));
  const zipPath = join(workDir, 'source.zip');
  const indexPath = join(workDir, 'landuse.ndjson');
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(zipPath));
    const { python, env } = await findPythonEnvironment({ needPyogrio: true });
    const script = fileURLToPath(new URL('./ldd-zip-to-ndjson.py', import.meta.url));
    await new Promise((resolve, reject) => execFile(python, [script, zipPath, indexPath],
      { env, windowsHide: true, timeout: 30 * 60 * 1000, maxBuffer: 1024 * 1024 },
      (error, _stdout, stderr) => error ? reject(Error(stderr?.trim() || error.message)) : resolve()));
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(zipPath)) hash.update(chunk);
    return { name, sourceUrl, indexPath, workDir, contentHash: hash.digest('hex') };
  } catch (error) {
    await rm(workDir, { recursive: true, force: true });
    throw error;
  }
}
