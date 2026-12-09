import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMobileManifest, buildMobileServiceWorker, buildMobileSurveyHtml } from './mobile-survey.mjs';

const appDir = dirname(fileURLToPath(import.meta.url));
const outDir = join(dirname(appDir), 'mobile-pwa-deploy');
mkdirSync(outDir, { recursive: true });

const indexHtml = buildMobileSurveyHtml({
  pack: null,
  title: 'ชุดสำรวจภาคสนาม 7 ปัจจัย (iOS & Android)',
  isPwaRoute: true,
  manifestHref: './manifest.json',
  swHref: './sw.js'
});
const scriptMatch = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('Missing inline <script> in generated mobile HTML');
new Function(scriptMatch[1]);

const swJs = buildMobileServiceWorker({ assets: ['./', './index.html', './manifest.json'] });
new Function(swJs);

writeFileSync(join(outDir, 'index.html'), indexHtml, 'utf8');

writeFileSync(
  join(outDir, 'manifest.json'),
  buildMobileManifest({ startUrl: './' }),
  'utf8'
);

writeFileSync(join(outDir, 'sw.js'), swJs, 'utf8');

const readme = `วิธีนำชุดสำรวจมือถือขึ้นเว็บ HTTPS ฟรี (ใช้ได้ทั้ง iOS และ Android; แนวหน่วยกับ GPS ใช้ออฟไลน์ได้)
=============================================================================================================

หมายเหตุสำคัญด้านความปลอดภัย:
  โฟลเดอร์นี้มีเฉพาะ "หน้าโปรแกรมเปล่า" (index.html, manifest.json, sw.js)
  ไม่มีข้อมูลจังหวัด ข้อมูลถนน หรือข้อมูลราคาประเมินอยู่ในหน้าโปรแกรมเปล่านี้

วิธีที่ 1: Cloudflare Pages (ง่ายที่สุด ลากวางโฟลเดอร์เดียวเสร็จใน 1 นาที · ฟรีตลอดชีพ)
  1. เข้า https://dash.cloudflare.com (สมัครฟรี ไม่ต้องใส่บัตรเครดิต)
  2. เมนูซ้ายเลือก Workers & Pages -> Create -> Pages -> "Upload assets" (Direct Upload)
  3. ตั้งชื่อโปรเจกต์ เช่น road-field-survey แล้วลากโฟลเดอร์ mobile-pwa-deploy นี้ไปวาง
  4. กด Deploy -> จะได้ลิงก์ HTTPS ฟรี เช่น https://road-field-survey.pages.dev

วิธีที่ 2: GitHub Pages (ฟรีตลอดชีพ)
  1. สร้าง Repository ใหม่บน https://github.com
  2. อัปโหลด 3 ไฟล์นี้ (index.html, manifest.json, sw.js) เข้าไป
  3. ไปที่ Settings -> Pages -> เลือก Branch: main -> Save -> ได้ลิงก์ https://<ชื่อ>.github.io/<repo>/

วิธีใช้งานบน iPhone / iPad (iOS) และ Android:
  1. ส่งไฟล์ข้อมูลสาขา (field-pack-xxxxx.json) จากโปรแกรมหลักผ่าน Google Drive หรือ LINE ลงมือถือ
  2. เปิดลิงก์ HTTPS ด้านบนใน Safari (iPhone/iPad) หรือ Chrome (Android) 1 ครั้ง
     (แนะนำกด แชร์ -> "เพิ่มไปยังหน้าจอโฮม" จะได้ไอคอนเหมือนแอปจริง)
  3. กดปุ่ม "📦 โหลดไฟล์ข้อมูลสาขา (.json)" เลือกไฟล์ที่โหลดมาจาก Google Drive
  4. ออกสำรวจแบบไม่มีเน็ตได้ แนวหน่วยกับ GPS ยังใช้ได้ แต่ภาพดาวเทียมและแผนที่ถนนต้องมีเน็ต ระบบบันทึกร่างเมื่อแก้ข้อมูล
  5. สำรองลงเครื่อง: เปิดเมนูเครื่องมือ กด "เซฟลงเครื่อง (ZIP + ภาพ)" รอเตรียม แล้วแตะ "บันทึก ZIP"
     ZIP มีข้อมูล JSON ชุดงานและภาพต้นฉบับจริงแยกกัน หากแบ่งหลายชุดต้องเก็บให้ครบทุก ZIP
     เลือก ZIP ที่บันทึกไว้กลับเข้ามาตรวจให้ครบทุกชุดก่อนล้างข้อมูลเบราว์เซอร์
  6. กู้คืน: กด "กู้คืน ZIP / JSON เดิม" เลือก ZIP ครบทุกชุดของรอบเดียวกัน ระบบตรวจแล้วให้ยืนยันก่อนกู้คืนข้อมูลและภาพ
     กู้คืนได้แม้ยังไม่ได้โหลดชุดงาน; JSON รุ่นเก่ากู้คืนได้เฉพาะข้อมูล ไม่มีไฟล์ภาพอยู่ภายใน
  7. ส่งกลับระบบหลักบน PC: ใช้ปุ่ม "ส่งออกเพื่อนำเข้าระบบหลัก" และเตรียม/บันทึก ZIP ให้ครบทุกชุด เป็นคนละเส้นทางกับชุดสำรองมือถือ
`;

writeFileSync(join(outDir, 'วิธีนำขึ้นเว็บฟรี_1นาที.txt'), readme, 'utf8');
console.log('Generated static mobile PWA folder at:', outDir);
