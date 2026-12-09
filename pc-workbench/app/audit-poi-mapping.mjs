import { readFile, writeFile } from 'node:fs/promises';
import { poiSelectors } from './osm.mjs';

const ui = await readFile(new URL('./ui.mjs', import.meta.url), 'utf8');
const namesSource = ui.split('const poiCodeNames = {')[1]?.split('};')[0];
if (!namesSource) throw Error('ไม่พบบัญชีชื่อ POI ใน ui.mjs');
const catalog = [...namesSource.matchAll(/'(\d{4})'\s*:\s*'([^']*)'/g)]
  .map(([, code, name]) => ({ code, name }));
if (catalog.length !== 92 || new Set(catalog.map(item => item.code)).size !== 92)
  throw Error(`บัญชี POI ต้องมี 92 รหัสไม่ซ้ำ; พบ ${catalog.length}`);

const tags = new Map();
for (const [key, values] of Object.entries(poiSelectors)) {
  for (const [value, code] of Object.entries(values)) {
    const list = tags.get(code) || [];
    list.push(`${key}=${value}`);
    tags.set(code, list);
  }
}
const conditional = new Map([
  ['9958', 'amenity=place_of_worship + religion=buddhist'],
  ['9956', 'amenity=place_of_worship + religion=christian'],
  ['9957', 'amenity=place_of_worship + religion=muslim'],
  ['7364', 'office=government + government=customs'],
  ['9110', 'railway=station + station=subway/light_rail/metro']
]);
for (const [code, label] of conditional) tags.set(code, [label]);
const unresolved = new Map([
  ['9140', 'OSM shop=car ซ้ำกับรหัส 9126; ไม่มีแท็กแยกศูนย์แสดงและจำหน่ายอย่างเชื่อถือได้'],
  ['7384', 'OSM amenity=bus_station ซ้ำกับรหัส 7340; ไม่มีแท็กแยกสถานีรถประจำทางจากสถานีขนส่งที่เชื่อถือได้']
]);
const missing = catalog.filter(item => !tags.has(item.code));
if (missing.some(item => !unresolved.has(item.code)))
  throw Error(`รหัส POI ยังไม่มีวิธีค้นหรือคำอธิบาย: ${missing.map(x => x.code).join(', ')}`);
const mapped = catalog.length - missing.length;
const rows = catalog.map(({ code, name }) =>
  `| ${code} | ${name} | ${tags.has(code) ? 'ค้นเป็นรายการตรวจประกอบ' : 'ผู้สมัครรหัสทับซ้อน · รอตรวจ'} | ${tags.get(code)?.join(', ') || unresolved.get(code)} |`);
const doc = `# การจับคู่ POI จากคู่มือกับแท็ก OpenStreetMap\n\n`
  + `บัญชีอ้างอิง: \`../การกำหนดปัจจัยการประเมินราคาหน่วยที่ดิน.pdf\` หน้า 14–16 มี ${catalog.length} รหัส\n\n`
  + `ระบบส่งคำค้น OSM ที่ครอบคลุมผู้สมัครครบ ${catalog.length} รหัส แต่แยกรหัสอัตโนมัติได้ ${mapped} รหัส; ${missing.length} รหัสใช้แท็กร่วมกับประเภทใกล้เคียงและต้องให้ผู้ตรวจแยก (${missing.map(x => x.code).join(', ')}). `
  + `สถานะ “ค้นเป็นรายการตรวจประกอบ” หมายถึงระบบส่งคำค้นไป OSM ได้ ไม่รับประกันว่าพื้นที่จะมีผู้บันทึกสถานที่นั้นใน OSM และไม่ใช่ยอด POI ทางการของกรมธนารักษ์\n\n`
  + `## กติกาสำคัญ\n\n`
  + `- รหัส 7367 “หน่วยงานราชการ” ใช้ \`office=government\` และ \`amenity=courthouse\`; ถ้าเป็นศาลาว่าการเมืองใช้ 7323, สถานีตำรวจใช้ 7322 ตามบัญชี\n`
  + `- รหัส 7316 รับ \`tourism=information\` เฉพาะ \`information=office\` หรือ \`visitor_centre\`\n`
  + `- รหัส 9139 รับ \`landuse=industrial\` เฉพาะชื่อที่ระบุ “นิคมอุตสาหกรรม” หรือ “industrial estate/park” ชัดเจน\n`
  + `- รหัส 9546 และ 9986 ใช้ \`shop=wholesale\` / \`shop=doityourself\` เป็นผู้สมัคร ต้องตรวจขนาดจริงก่อนใช้ทางการ\n`
  + `- จุด OSM ของ way/relation ใช้จุดกลางที่ Overpass ส่งมา อาจไม่ตรงทางเข้าอาคารและระยะจากขอบหน่วย จึงเป็นหลักฐานให้ตรวจเทียบเท่านั้น\n`
  + `- ต้องตรวจแหล่งข้อมูล รุ่นข้อมูล และสภาพจริง ณ วันสำรวจ ข้อ 2 ใช้พื้นที่ส่วนใหญ่ของหน่วยตามคู่มือ; จำนวน POI ไม่ใช่สัดส่วนพื้นที่\n\n`
  + `## ครบทั้ง 92 รหัส\n\n| รหัส | รายการตามคู่มือ | สถานะ OSM | แท็กที่ค้น / เหตุผล |\n|---|---|---|---|\n`
  + rows.join('\n') + '\n\n'
  + `อ้างอิงแท็ก: [OpenStreetMap Wiki](https://wiki.openstreetmap.org/wiki/Map_features), `
  + `[สำนักงานราชการ](https://wiki.openstreetmap.org/wiki/Tag:office=government), `
  + `[ร้านวัสดุก่อสร้างขนาดใหญ่](https://wiki.openstreetmap.org/wiki/Tag:shop=doityourself), `
  + `[สถานีวิทยุ/โทรทัศน์](https://wiki.openstreetmap.org/wiki/Tag:office=broadcaster)\n`;
const output = new URL('./POI-OSM-COVERAGE.md', import.meta.url);
if (process.argv.includes('--check')) {
  if (await readFile(output, 'utf8') !== doc) throw Error('POI-OSM-COVERAGE.md ไม่ตรงกับโค้ดล่าสุด');
  console.log(`POI ${catalog.length} รหัส · แยกอัตโนมัติได้ ${mapped} · รอตรวจแยก ${missing.length} · เอกสารตรงกับโค้ด`);
} else {
  await writeFile(output, doc);
  console.log(`บันทึก POI ${catalog.length} รหัส · แยกอัตโนมัติได้ ${mapped} · รอตรวจแยก ${missing.length}`);
}
