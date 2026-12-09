export const FACTOR_REVIEW_OPTIONS = {
  1: ['ถนนหลัก', 'ถนนรอง', 'ซอยเชื่อม', 'ซอยหลัก', 'ซอยแยก', 'ทางเดิน', 'ไม่มีทางเข้าออก'],
  2: ['พาณิชยกรรม', 'อุตสาหกรรม', 'พาณิชยกรรมและที่อยู่อาศัย', 'ที่อยู่อาศัย', 'ที่อยู่อาศัยและเกษตรกรรม', 'ส่วนราชการ', 'เกษตรกรรม', 'พื้นที่ป่าสงวนหรือพื้นที่อุทยาน'],
  3: ['คอนกรีต/ลาดยาง', 'หินคลุก/ลูกรัง', 'ดิน/น้ำ/ไม้', 'อื่นๆ'],
  6: ['พาณิชยกรรม', 'ที่อยู่อาศัยหนาแน่นมาก', 'อุตสาหกรรม', 'ที่อยู่อาศัยหนาแน่นปานกลางหรือหนาแน่นน้อย', 'ชนบทและเกษตรกรรม', 'อื่นๆ'],
  7: ['รอข้อมูลระบบกลางกรมธนารักษ์', 'ตรวจเทียบ OSM เบื้องต้นแล้ว', 'ยืนยันยอด POI ทางการแล้ว']
};

export const OFFICIAL_POI = FACTOR_REVIEW_OPTIONS[7][2];
const presence = ['มี', 'ไม่มี'];
const readiness = ['มีและพร้อมใช้งาน', 'มีแต่ยังไม่พร้อมใช้งาน', 'ไม่มี'];

export const villageFactors = [
  { number: 1, title: 'ประเภทหน่วยที่ดิน', hint: 'พิจารณาทางเข้าออกของหน่วยหมู่บ้าน' },
  { number: 2, title: 'การใช้ประโยชน์ส่วนใหญ่', hint: 'สำรวจการใช้ประโยชน์จริง ณ วันสำรวจ' },
  { number: 3, title: 'พื้นผิวถนน' },
  { number: 4, title: 'ความกว้างผิวจราจร (เมตร)', min: 0, max: 500 },
  { number: 5, title: 'ความกว้างเขตทาง (เมตร)', min: 0, positive: true, max: 500 },
  { number: 6, title: 'ประเภทการใช้ประโยชน์ตามผังเมือง', extra: [
    { key: 'f6Evidence', label: 'อ้างอิงผังเมืองฉบับที่ใช้บังคับ' }
  ] },
  { number: 7, title: 'สถานที่สำคัญ (POI) ภายใน 2 กม.', extra: [
    { key: 'f7Evidence', label: 'อ้างอิงข้อมูล POI ทางการและรุ่นข้อมูล' }
  ] },
  { number: 8, title: 'การบริหารจัดการโครงการ', options: ['มีนิติบุคคลที่โครงการบริหาร', 'มีนิติบุคคลที่ลูกบ้านจัดตั้งและดูแล', 'ไม่มีนิติบุคคล'] },
  { number: 9, title: 'ความกว้างเขตทางของถนนภายใน (เมตร)', min: 0,
    hint: 'ใช้ถนนที่แปลงส่วนใหญ่ในโครงการใช้เข้าออก' },
  { number: 10, title: 'อัตราส่วนพื้นที่ทรัพย์ส่วนกลาง', extra: [
    { key: 'phase', label: 'ชื่อหรือรหัสเฟส' },
    { key: 'projectArea', label: 'พื้นที่โครงการทั้งเฟส (ตร.ม.)', min: 0, positive: true },
    { key: 'soldArea', label: 'พื้นที่รวมของแปลงจำหน่ายในเฟสเดียวกัน (ตร.ม.)', min: 0 },
    { key: 'areaEvidence', label: 'เอกสารหรือแหล่งข้อมูลพื้นที่' }
  ] },
  { number: 11, title: 'การรักษาความปลอดภัย', extra: [
    ['perimeter', 'มีขอบเขตชัดเจน เช่น รั้วหรือกำแพง'],
    ['guards', 'มีเจ้าหน้าที่รักษาความปลอดภัยประจำ'],
    ['gateControl', 'มีอุปกรณ์ควบคุมการเข้าออก เช่น ไม้กั้น'],
    ['visitorScreening', 'มีระบบคัดกรองหรือบันทึกผู้เข้าออก'],
    ['electronicSecurity', 'มีกล้องวงจรปิด ระบบแจ้งเหตุ หรือระบบรักษาความปลอดภัยอิเล็กทรอนิกส์'],
    ['multipleAccessLayers', 'มีระบบควบคุมการเข้าออกมากกว่าหนึ่งชั้น']
  ].map(([key, label]) => ({ key, label, options: presence })) },
  { number: 12, title: 'สโมสร ห้องออกกำลังกาย หรืออาคารส่วนกลาง', options: presence },
  { number: 13, title: 'สระว่ายน้ำ', options: readiness },
  { number: 14, title: 'สวนหย่อม สนามเด็กเล่น หรือลานอเนกประสงค์', options: readiness }
];

export function fieldsForVillageFactor(factor) {
  const options = factor.options || FACTOR_REVIEW_OPTIONS[factor.number];
  const extra = factor.extra || [];
  if (options || factor.min != null) {
    return [{ ...factor, key: `f${factor.number}`, label: factor.title, options }, ...extra];
  }
  return extra;
}

export function commonAreaPercent({ projectArea, soldArea }) {
  if (projectArea == null || projectArea === '' || soldArea == null || soldArea === '') return null;
  const project = Number(projectArea), sold = Number(soldArea);
  if (!Number.isFinite(project) || !Number.isFinite(sold) || project <= 0 || sold < 0 || sold > project) return null;
  return ((project - sold) / project) * 100;
}

export function villageFactorProgress(values) {
  return villageFactors.filter(factor => fieldsForVillageFactor(factor).every(field =>
    (field.key === 'f7Evidence' && values.f7 !== OFFICIAL_POI) || values[field.key] != null && values[field.key] !== ''
  )).length;
}
