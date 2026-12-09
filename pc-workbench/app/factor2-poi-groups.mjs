// Factor 2 (การใช้ประโยชน์ส่วนใหญ่) classification for OSM tags and legacy 200m snapshots.
// Factor 2 classifies places and areas directly by land-use meaning (government, commercial,
// industrial, residential, agricultural, mixed public/education/health, and other context)
// rather than forcing them through Factor 7's 92-code attractiveness catalog.

const factor2GovernmentCodes = new Set(['7367', '7323', '7364', '7366', '7322', '7392', '7325', '7324']);
const factor2CommercialCodes = new Set([
  '7373', '7327', '9546', '7378', '9920', '9922', '9921', '9925', '7315', '7314',
  '9560', '9537', '9987', '9927', '9988', '9995', '5132', '9996', '9535', '9567',
  '7326', '7311', '7310', '9940', '9926', '9126', '9140', '9137', '9924', '9963',
  '9141', '7329', '7312', '9568', '9986', '9955', '9124', '9118', '9961', '7356',
  '9120', '7318', '7385', '9974'
]);
const factor2IndustrialCodes = new Set(['9950', '9139', '7331', '7394']);
const factor2ResidentialCodes = new Set(['9590', '9709']);
const factor2PublicServiceCodes = new Set(['7372', '7386', '7377', '7321', '5183']);

export const factor2Categories = {
  gov: { key: 'gov', label: 'ส่วนราชการ' },
  com: { key: 'com', label: 'พาณิชยกรรม' },
  ind: { key: 'ind', label: 'อุตสาหกรรม' },
  res: { key: 'res', label: 'ที่อยู่อาศัย' },
  agri: { key: 'agri', label: 'เกษตรกรรม' },
  pub: { key: 'pub', label: 'ศึกษา/สาธารณสุข (รัฐ=ส่วนราชการ / เอกชน=พาณิชยกรรม)' },
  other: { key: 'other', label: 'บริบทอื่น' },
  removed: { key: 'removed', label: 'ไม่พบแล้ว / ย้ายออก' }
};

export const factor2TagSelectors = {
  office: new Set(['government', 'company', 'airline', 'travel_agent', 'broadcaster', 'estate_agent', 'insurance', 'lawyer', 'accountant', 'financial']),
  amenity: new Set([
    'townhall', 'courthouse', 'police', 'fire_station', 'public_building',
    'restaurant', 'cafe', 'fast_food', 'food_court', 'bar', 'pub', 'marketplace',
    'fuel', 'bank', 'pharmacy', 'car_wash', 'car_rental', 'cinema', 'theatre',
    'veterinary', 'bureau_de_change', 'exhibition_centre', 'school', 'kindergarten',
    'university', 'college', 'hospital', 'clinic', 'community_centre', 'place_of_worship',
    'bus_station', 'ferry_terminal', 'post_office'
  ]),
  tourism: new Set(['hotel', 'guest_house', 'hostel', 'motel', 'resort', 'museum', 'attraction', 'zoo', 'information']),
  leisure: new Set(['park', 'playground', 'stadium', 'fitness_centre', 'swimming_pool', 'sports_centre', 'golf_course', 'bowling_alley', 'horse_riding']),
  landuse: new Set([
    'commercial', 'retail', 'residential', 'industrial', 'farmland', 'farmyard',
    'orchard', 'meadow', 'aquaculture', 'plant_nursery', 'greenhouse_horticulture',
    'vineyard', 'institutional', 'government', 'forest'
  ]),
  building: new Set([
    'commercial', 'retail', 'office', 'hotel', 'supermarket', 'industrial',
    'warehouse', 'factory', 'apartments', 'residential', 'house', 'detached',
    'terrace', 'semidetached_house', 'dormitory', 'bungalow', 'government',
    'public', 'civic', 'school', 'hospital', 'university', 'farm', 'barn', 'greenhouse'
  ]),
  place: new Set(['village', 'hamlet', 'suburb', 'quarter', 'neighbourhood']),
  man_made: new Set(['works']),
  barrier: new Set(['border_control']),
  healthcare: new Set(['centre', 'health_centre', 'hospital', 'clinic'])
};

const tagLabels = {
  'office=government': 'สำนักงานราชการ',
  'office=company': 'บริษัท / สำนักงานเอกชน',
  'office=airline': 'สำนักงานสายการบิน',
  'office=travel_agent': 'บริษัทท่องเที่ยว',
  'office=broadcaster': 'สถานีวิทยุ/โทรทัศน์',
  'office=estate_agent': 'สำนักงานอสังหาริมทรัพย์',
  'office=insurance': 'สำนักงานประกันภัย',
  'office=lawyer': 'สำนักงานกฎหมาย',
  'office=accountant': 'สำนักงานบัญชี',
  'office=financial': 'สำนักงานการเงิน',
  'amenity=townhall': 'ศูนย์ราชการ / ศาลากลาง / สำนักงานเทศบาล',
  'amenity=courthouse': 'ศาล / อาคารตุลาการ',
  'amenity=police': 'สถานีตำรวจ / หน่วยงานตำรวจ',
  'amenity=fire_station': 'สถานีดับเพลิง',
  'amenity=public_building': 'อาคารราชการ / สาธารณะ',
  'amenity=restaurant': 'ร้านอาหาร',
  'amenity=cafe': 'ร้านกาแฟ',
  'amenity=fast_food': 'ร้านอาหารจานด่วน',
  'amenity=food_court': 'ศูนย์อาหาร',
  'amenity=bar': 'บาร์',
  'amenity=pub': 'ผับ / สถานบันเทิง',
  'amenity=marketplace': 'ตลาด',
  'amenity=fuel': 'สถานีบริการน้ำมัน',
  'amenity=bank': 'ธนาคาร',
  'amenity=pharmacy': 'ร้านขายยา',
  'amenity=car_wash': 'คาร์แคร์ / ล้างรถ',
  'amenity=car_rental': 'ร้านเช่ารถ',
  'amenity=cinema': 'โรงภาพยนตร์',
  'amenity=theatre': 'โรงละคร',
  'amenity=veterinary': 'คลินิก/โรงพยาบาลสัตว์',
  'amenity=bureau_de_change': 'จุดแลกเปลี่ยนเงินตรา',
  'amenity=exhibition_centre': 'ศูนย์แสดงนิทรรศการ',
  'amenity=school': 'โรงเรียน',
  'amenity=kindergarten': 'โรงเรียนอนุบาล',
  'amenity=university': 'มหาวิทยาลัย',
  'amenity=college': 'วิทยาลัย / สถาบันการศึกษา',
  'amenity=hospital': 'โรงพยาบาล',
  'amenity=clinic': 'คลินิก / สถานีอนามัย / รพ.สต.',
  'amenity=community_centre': 'ศูนย์ชุมชน',
  'amenity=place_of_worship': 'ศาสนสถาน',
  'amenity=bus_station': 'สถานีขนส่ง / สถานีรถโดยสาร',
  'amenity=ferry_terminal': 'ท่าเรือข้ามฟาก',
  'amenity=post_office': 'ที่ทำการไปรษณีย์',
  'tourism=hotel': 'โรงแรม',
  'tourism=guest_house': 'เกสต์เฮาส์ / ที่พัก',
  'tourism=hostel': 'โฮสเทล',
  'tourism=motel': 'โมเทล',
  'tourism=resort': 'รีสอร์ต',
  'tourism=museum': 'พิพิธภัณฑ์',
  'tourism=attraction': 'สถานที่ท่องเที่ยว',
  'tourism=zoo': 'สวนสัตว์',
  'tourism=information': 'ศูนย์บริการข้อมูลนักท่องเที่ยว',
  'leisure=park': 'สวนสาธารณะ',
  'leisure=playground': 'สนามเด็กเล่น',
  'leisure=stadium': 'สนามกีฬา',
  'leisure=fitness_centre': 'ฟิตเนส / ศูนย์ออกกำลังกาย',
  'leisure=swimming_pool': 'สระว่ายน้ำ',
  'leisure=sports_centre': 'ศูนย์กีฬา',
  'leisure=golf_course': 'สนามกอล์ฟ',
  'leisure=bowling_alley': 'ลานโบว์ลิ่ง',
  'leisure=horse_riding': 'สนามขี่ม้า',
  'landuse=commercial': 'พื้นที่พาณิชยกรรม',
  'landuse=retail': 'พื้นที่ค้าปลีก / ย่านร้านค้า',
  'landuse=residential': 'พื้นที่อยู่อาศัย',
  'landuse=industrial': 'พื้นที่อุตสาหกรรม',
  'landuse=farmland': 'พื้นที่เกษตรกรรม / ไร่นา',
  'landuse=farmyard': 'พื้นที่ฟาร์ม / ลานเกษตร',
  'landuse=orchard': 'สวนผลไม้ / ไม้ยืนต้น',
  'landuse=meadow': 'ทุ่งเลี้ยงสัตว์ / ทุ่งหญ้าเกษตร',
  'landuse=aquaculture': 'พื้นที่เพาะเลี้ยงสัตว์น้ำ',
  'landuse=plant_nursery': 'แปลงเพาะชำกล้าไม้',
  'landuse=greenhouse_horticulture': 'โรงเรือนเกษตร',
  'landuse=vineyard': 'ไร่องุ่น / สวนเกษตร',
  'landuse=institutional': 'พื้นที่สถาบัน / ราชการ',
  'landuse=government': 'พื้นที่ส่วนราชการ',
  'landuse=forest': 'พื้นที่ป่าไม้ (ต้องตรวจเอกสารป่าสงวนแยกต่างหาก)',
  'building=commercial': 'อาคารพาณิชย์',
  'building=retail': 'อาคารร้านค้า',
  'building=office': 'อาคารสำนักงาน',
  'building=hotel': 'อาคารโรงแรม',
  'building=supermarket': 'อาคารซุปเปอร์มาร์เก็ต',
  'building=industrial': 'อาคารอุตสาหกรรม',
  'building=warehouse': 'โกดัง / คลังสินค้า',
  'building=factory': 'อาคารโรงงาน',
  'building=apartments': 'แฟลต / คอนโด / อพาร์ตเมนต์',
  'building=residential': 'อาคารที่อยู่อาศัย',
  'building=house': 'บ้านพักอาศัย',
  'building=detached': 'บ้านเดี่ยว',
  'building=terrace': 'ทาวน์เฮาส์ / ห้องแถว',
  'building=semidetached_house': 'บ้านแฝด',
  'building=dormitory': 'หอพัก',
  'building=bungalow': 'บ้านพักชั้นเดียว',
  'building=government': 'อาคารส่วนราชการ',
  'building=public': 'อาคารสาธารณะ / ราชการ',
  'building=civic': 'อาคารราชการ / ชุมชน',
  'building=school': 'อาคารสถานศึกษา',
  'building=hospital': 'อาคารโรงพยาบาล',
  'building=university': 'อาคารมหาวิทยาลัย',
  'building=farm': 'อาคารฟาร์มเกษตร',
  'building=barn': 'โรงเรือนเก็บผลผลิต',
  'building=greenhouse': 'เรือนกระจกเกษตร',
  'man_made=works': 'โรงงาน / สถานประกอบการผลิต',
  'barrier=border_control': 'ด่านพรมแดน',
  'healthcare=centre': 'ศูนย์บริการสาธารณสุข',
  'healthcare=health_centre': 'ศูนย์บริการสาธารณสุข',
  'healthcare=hospital': 'สถานพยาบาล / โรงพยาบาล',
  'healthcare=clinic': 'คลินิก',
  'place=village': 'หมู่บ้าน / ชุมชน',
  'place=hamlet': 'ชุมชนขนาดเล็ก',
  'place=suburb': 'ย่านชุมชนเมือง',
  'place=quarter': 'ย่าน / คุ้มบ้าน',
  'place=neighbourhood': 'ละแวกบ้าน / ชุมชน',
  'shop=convenience': 'ร้านสะดวกซื้อ (พาณิชยกรรม)',
  'shop=supermarket': 'ซุปเปอร์มาร์เก็ต (พาณิชยกรรม)',
  'shop=mall': 'ศูนย์การค้า / ห้างสรรพสินค้า (พาณิชยกรรม)',
  'shop=department_store': 'ห้างสรรพสินค้า',
  'shop=wholesale': 'ห้างขายส่งขนาดใหญ่ / ค้าส่ง',
  'shop=doityourself': 'ร้านจำหน่ายวัสดุก่อสร้าง / ตกแต่งบ้าน (พาณิชยกรรม)',
  'shop=trade': 'ร้านค้าส่ง / วัสดุก่อสร้าง (ตรวจร้านค้าหรือโรงผลิต)',
  'shop=bakery': 'ร้านเบเกอรี่ / ขนมปัง',
  'shop=clothes': 'ร้านเสื้อผ้า / เครื่องแต่งกาย',
  'shop=beauty': 'ร้านเสริมสวย / ความงาม',
  'shop=cosmetics': 'ร้านเครื่องสำอาง',
  'shop=hairdresser': 'ร้านตัดผม / ทำผม',
  'shop=furniture': 'ร้านเฟอร์นิเจอร์',
  'shop=electronics': 'ร้านเครื่องใช้ไฟฟ้า / อิเล็กทรอนิกส์',
  'shop=mobile_phone': 'ร้านโทรศัพท์มือถือ',
  'shop=computer': 'ร้านคอมพิวเตอร์ / ไอที',
  'shop=stationery': 'ร้านเครื่องเขียน / อุปกรณ์สำนักงาน',
  'shop=books': 'ร้านหนังสือ',
  'shop=car': 'โชว์รูม / จำหน่ายรถยนต์',
  'shop=car_repair': 'อู่ซ่อมรถ',
  'shop=car_parts': 'ร้านอะไหล่ / ประดับยนต์',
  'shop=motorcycle': 'ร้านจำหน่าย / ซ่อมรถจักรยานยนต์',
  'shop=bicycle': 'ร้านจักรยาน',
  'shop=general': 'ร้านค้าทั่วไป / โชห่วย',
  'shop=hardware': 'ร้านวัสดุก่อสร้าง / ฮาร์ดแวร์',
  'shop=beverages': 'ร้านจำหน่ายเครื่องดื่ม',
  'shop=coffee': 'ร้านกาแฟ / ชา',
  'shop=tea': 'ร้านชา',
  'shop=optician': 'ร้านแว่นตา',
  'shop=shoes': 'ร้านรองเท้า',
  'shop=jewelry': 'ร้านทอง / เครื่องประดับ',
  'shop=florist': 'ร้านดอกไม้',
  'shop=gift': 'ร้านของขวัญ / กิฟต์ช็อป',
  'shop=pet': 'ร้านสัตว์เลี้ยง',
  'shop=massage': 'ร้านนวด / สปา',
  'shop=sports': 'ร้านอุปกรณ์กีฬา',
  'shop=travel_agency': 'บริษัทนำเที่ยว / ท่องเที่ยว',
  'shop=laundry': 'ร้านซักรีด',
  'shop=copyshop': 'ร้านถ่ายเอกสาร / ปริ้นท์งาน',
  'shop=yes': 'ร้านค้า'
};

export function describeFactor2OsmTag(osmTag = '') {
  const tag = String(osmTag || '').trim();
  if (!tag) return 'ไม่ระบุแท็ก OSM';
  if (tagLabels[tag]) return tagLabels[tag];
  if (tag.startsWith('shop=')) return `ร้านค้า / กิจการค้าปลีก (${tag.slice(5)})`;
  if (tag.startsWith('industrial=')) return `สถานประกอบการอุตสาหกรรม (${tag.slice(11)})`;
  return tag;
}

function classifyByOsmTag(tag = '') {
  const [key, value] = String(tag || '').split('=');
  if (!key || !value) return null;
  if ((key === 'office' && value === 'government') ||
      (key === 'amenity' && ['townhall', 'courthouse', 'police', 'fire_station', 'public_building'].includes(value)) ||
      (key === 'building' && ['government', 'public', 'civic'].includes(value)) ||
      (key === 'landuse' && ['institutional', 'government'].includes(value)) ||
      (key === 'healthcare' && ['centre', 'health_centre'].includes(value)) ||
      (key === 'barrier' && value === 'border_control')) {
    return factor2Categories.gov;
  }
  if (key === 'amenity' && value === 'post_office') {
    return { ...factor2Categories.gov, note: 'ไปรษณีย์ / รัฐวิสาหกิจ (ตามนิยาม PDF ส่วนราชการ)' };
  }
  if (key === 'shop' && value === 'trade') {
    return { ...factor2Categories.com, note: 'ร้านค้าส่ง/วัสดุก่อสร้าง (ถ้าหน้างานเป็นโรงผลิต/แพลนท์คอนกรีต ให้แก้เป็นอุตสาหกรรม)' };
  }
  if (key === 'shop' ||
      (key === 'office' && ['company', 'airline', 'travel_agent', 'broadcaster', 'estate_agent', 'insurance', 'lawyer', 'accountant', 'financial'].includes(value)) ||
      (key === 'amenity' && ['restaurant', 'cafe', 'fast_food', 'food_court', 'bar', 'pub', 'marketplace', 'fuel', 'bank', 'pharmacy', 'car_wash', 'car_rental', 'cinema', 'theatre', 'veterinary', 'bureau_de_change', 'exhibition_centre'].includes(value)) ||
      (key === 'tourism' && ['hotel', 'guest_house', 'hostel', 'motel', 'resort'].includes(value)) ||
      (key === 'leisure' && ['fitness_centre', 'bowling_alley'].includes(value)) ||
      (key === 'landuse' && ['commercial', 'retail'].includes(value)) ||
      (key === 'building' && ['commercial', 'retail', 'office', 'hotel', 'supermarket'].includes(value))) {
    return factor2Categories.com;
  }
  if (key === 'building' && value === 'warehouse') {
    return { ...factor2Categories.ind, note: 'โกดัง/คลังสินค้า (ตรวจว่าเป็นคลังอุตสาหกรรมหรือสต็อกร้านค้า/ห้าง)' };
  }
  if ((key === 'landuse' && value === 'industrial') ||
      (key === 'building' && ['industrial', 'factory'].includes(value)) ||
      (key === 'man_made' && value === 'works') ||
      key === 'industrial') {
    return factor2Categories.ind;
  }
  if ((key === 'landuse' && value === 'residential') ||
      (key === 'building' && ['apartments', 'residential', 'house', 'detached', 'terrace', 'semidetached_house', 'dormitory', 'bungalow'].includes(value)) ||
      (key === 'place' && ['village', 'hamlet', 'suburb', 'quarter', 'neighbourhood'].includes(value))) {
    return factor2Categories.res;
  }
  if ((key === 'landuse' && ['farmland', 'farmyard', 'orchard', 'meadow', 'aquaculture', 'plant_nursery', 'greenhouse_horticulture', 'vineyard'].includes(value)) ||
      (key === 'building' && ['farm', 'barn', 'greenhouse'].includes(value))) {
    return factor2Categories.agri;
  }
  if ((key === 'amenity' && ['school', 'kindergarten', 'university', 'college', 'hospital', 'clinic'].includes(value)) ||
      (key === 'building' && ['school', 'hospital', 'university'].includes(value)) ||
      (key === 'healthcare' && ['hospital', 'clinic'].includes(value))) {
    return { ...factor2Categories.pub, note: 'PDF ข้อ 2 ไม่มีหมวดนี้แยก: รัฐ/รัฐวิสาหกิจ → ส่วนราชการ · เอกชน → พาณิชยกรรม' };
  }
  if ((key === 'landuse' && value === 'forest')) {
    return { ...factor2Categories.other, note: 'พื้นที่ป่าไม้จาก OSM (ต้องมีกฎหมายกำหนดเป็นป่าสงวน/อุทยาน จึงจะเลือก “พื้นที่ป่าสงวนหรือพื้นที่อุทยาน” ได้)' };
  }
  return factor2Categories.other;
}

export function classifyFactor2Poi(place) {
  const correction = place?.correction;
  if (correction?.factor2Key && factor2Categories[correction.factor2Key]) {
    const correctedName = String(correction.correctedName ?? place?.name ?? '').trim();
    return {
      ...factor2Categories[correction.factor2Key],
      unnamed: !correctedName,
      corrected: true
    };
  }
  const code = String(place?.poi_code ?? place?.poiCode ?? '').trim();
  const tag = String(place?.osm_tag ?? place?.osmTag ?? '').trim();
  const name = String(place?.name ?? '').trim();

  let base = null;
  if (code.startsWith('F2:') && factor2Categories[code.slice(3)]) {
    base = factor2Categories[code.slice(3)];
  }
  const byTag = classifyByOsmTag(tag);
  if (byTag && (!base || byTag.key !== 'other')) base = byTag;
  if (!base) {
    if (factor2GovernmentCodes.has(code)) base = factor2Categories.gov;
    else if (factor2CommercialCodes.has(code)) base = factor2Categories.com;
    else if (factor2IndustrialCodes.has(code)) base = factor2Categories.ind;
    else if (factor2ResidentialCodes.has(code)) base = factor2Categories.res;
    else if (factor2PublicServiceCodes.has(code)) base = factor2Categories.pub;
    else base = factor2Categories.other;
  }
  return { ...base, unnamed: !name, corrected: false };
}
