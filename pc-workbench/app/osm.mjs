import { bounds, distanceToUnit, lineDistanceToUnit, ringOf } from './geo.mjs';
import { classifyFactor2Poi, factor2TagSelectors } from './factor2-poi-groups.mjs';

export const osmSource = 'OpenStreetMap contributors · ODbL';
export const osmLicence = 'https://www.openstreetmap.org/copyright';
export const overpassUrl = 'https://ovp.dresel.systems/api-as/interpreter';
const fallbackOverpassUrl = 'https://overpass-api.de/api/interpreter';

const selectors = {
  amenity: {
    cafe: '9996', restaurant: '7315', marketplace: '9921', hospital: '7321', clinic: '5183',
    pharmacy: '7326', fuel: '7311', school: '7372', kindergarten: '7386', university: '7377',
    police: '7322', fire_station: '7392', post_office: '7324', atm: '9102', townhall: '7323', courthouse: '7367',
    bus_station: '7340', cinema: '9120', theatre: '7318', car_wash: '9940', veterinary: '9974',
    bar: '5132', pub: '5132', bureau_de_change: '9963', car_rental: '7312',
    vending_machine: '9965', ferry_terminal: '7352', vehicle_inspection: '9593',
    exhibition_centre: '7385', community_centre: '7363', place_of_worship: '7339'
  },
  shop: { mall: '7373', department_store: '7327', supermarket: '9922', convenience: '9535',
    books: '9995', furniture: '9560', sports: '9568', clothes: '9537', car_repair: '7310',
    general: '9925', electronics: '9987', mobile_phone: '9927', stationery: '9988',
    beauty: '9567', cosmetics: '9567', car_parts: '9926', car: '9126',
    motorcycle: '9137', computer: '9924', travel_agency: '7329',
    wholesale: '9546', doityourself: '9986' },
  tourism: { hotel: '7314', guest_house: '9141', museum: '7317', attraction: '7376', zoo: '9954', information: '7316' },
  leisure: { park: '7370', playground: '9112', golf_course: '9101', stadium: '7374',
    fitness_centre: '9124', swimming_pool: '7338', bowling_alley: '9118', horse_riding: '7320' },
  office: { government: '7367', company: '9920', airline: '7356', travel_agent: '7329', broadcaster: '9961' },
  aeroway: { aerodrome: '7383' },
  building: { office: '7378', apartments: '9590', warehouse: '7331', parking: '7313' },
  man_made: { works: '9950' },
  industrial: { shipyard: '7394' },
  railway: { station: '7380' },
  golf: { driving_range: '9955' },
  parking: { 'multi-storey': '7313', underground: '7313' },
  highway: { rest_area: '7369' },
  historic: { monument: '9113' },
  emergency: { ambulance_station: '7390' },
  barrier: { toll_booth: '7375', border_control: '7366' },
  healthcare: { centre: '7325', health_centre: '7325' },
  landuse: { industrial: '9139' },
  place: { village: '9709', hamlet: '9709', suburb: '9709', quarter: '9709', neighbourhood: '9709' }
};

export const poiSelectors = selectors;

function box(geometry, padding) {
  return bounds(geometry, padding).map(value => value.toFixed(7)).join(',');
}

export function buildQuery(geometry, radiusM = 2000) {
  const poiBox = box(geometry, radiusM + 20);
  if (radiusM <= 300) {
    // Factor 2 queries land-use, residential, agricultural, commercial, industrial, and
    // government objects directly rather than using Factor 7's 92-code attractiveness filter.
    const groups = [
      `nwr["shop"](${poiBox});`,
      `nwr["industrial"](${poiBox});`,
      ...Object.entries(factor2TagSelectors).map(([key, values]) =>
        `nwr["${key}"~"^(${[...values].join('|')})$"](${poiBox});`)
    ].join('\n');
    return `[out:json][timeout:35];\n(${groups})->.places;\n.places out center meta;\n`;
  }
  const roadBox = box(geometry, 120);
  const groups = Object.entries(selectors).map(([key, values]) =>
    `nwr["${key}"~"^(${Object.keys(values).join('|')})$"](${poiBox});`).join('\n');
  return `[out:json][timeout:35];
(${groups})->.places;
.places out center meta;
way["highway"](${roadBox})->.rw;
.rw out geom;
rel(bw.rw)["route"~"^(bus|minibus|ferry)$"];
out;`;
}

export async function fetchOsm(geometry, radiusM = 2000) {
  const attempts = [
    { url: overpassUrl, query: buildQuery(geometry, radiusM), timeoutMs: 28000 },
    { url: fallbackOverpassUrl, query: buildQuery(geometry, radiusM), timeoutMs: 28000 },
    ...(radiusM > 300 ? [{
      url: fallbackOverpassUrl,
      query: buildQuery(geometry, radiusM).replace('[timeout:35]', '[timeout:55]'),
      timeoutMs: 42000
    }] : [])
  ];
  let lastError = null;
  for (const attempt of attempts) {
    try {
      const response = await fetch(attempt.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'RoadDataWorkbench/1.0' },
        body: new URLSearchParams({ data: attempt.query }),
        signal: AbortSignal.timeout(attempt.timeoutMs)
      });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (!Array.isArray(result.elements) || result.remark) throw Error('ผลค้นหาไม่ครบ');
      return { ...result, sourceUrl: attempt.url };
    } catch (error) {
      lastError = error;
    }
  }
  const reason = lastError?.name === 'TimeoutError' ? 'หมดเวลารอผล (พื้นที่อาจมีจุดหนาแน่น)' : (lastError?.message || 'ไม่ทราบสาเหตุ');
  throw Error(`Overpass ไม่พร้อมให้บริการ (${reason}) ผลค้นรอบก่อนยังอยู่`);
}

export function matchRoadNameScore(unitName = '', roadName = '', roadRef = '') {
  const clean = s => String(s || '').normalize('NFC').replace(/ช่วงที่\s*\d+|จาก.*$|\(.*?\)|ถนน|ซอย|ทางหลวง|แผ่นดิน|หมายเลข|สาย|\s+/g, '').toLowerCase();
  const uCore = clean(unitName);
  const rCore = clean(roadName);
  const refCore = String(roadRef || '').trim().toLowerCase();
  if (!uCore && !refCore) return false;
  if (rCore && uCore && (uCore.includes(rCore) || rCore.includes(uCore))) return true;
  if (refCore && String(unitName || '').toLowerCase().includes(refCore)) return true;
  return false;
}

function extractOsmName(tags = {}) {
  const rawName = tags['name:th'] || tags.name || tags['name:en'] || tags['official_name:th'] || tags.official_name || tags['short_name:th'] || tags.short_name || tags['alt_name:th'] || tags.alt_name || '';
  const brand = tags['brand:th'] || tags.brand || tags['operator:th'] || tags.operator || '';
  const branch = tags['branch:th'] || tags.branch || '';
  let name = rawName || brand || tags['addr:housename'] || '';
  if (name && branch && !name.includes(branch)) name = `${name} (${branch})`;
  return name;
}

export function interpretFactor2Osm(geometry, payload) {
  const places = new Map();
  const priorityKeys = ['office', 'amenity', 'landuse', 'building', 'shop', 'tourism', 'leisure', 'man_made', 'industrial', 'healthcare', 'barrier', 'place'];
  for (const entry of payload.elements || []) {
    const tags = entry.tags || {};
    const id = `${entry.type}/${entry.id}`;
    const name = extractOsmName(tags);
    let matchedTag = '';
    for (const key of priorityKeys) {
      const value = tags[key];
      if (!value) continue;
      if (key === 'shop' || key === 'industrial' || factor2TagSelectors[key]?.has(value)) {
        if (key === 'tourism' && value === 'information' && !['office', 'visitor_centre'].includes(tags.information)) continue;
        matchedTag = `${key}=${value}`;
        break;
      }
    }
    if (!matchedTag) continue;
    const lng = entry.lon ?? entry.center?.lon, lat = entry.lat ?? entry.center?.lat;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const distance = distanceToUnit(lng, lat, geometry);
    if (distance > 200) continue;
    const ring = ringOf(distance);
    if (!ring) continue;
    const group = classifyFactor2Poi({ osm_tag: matchedTag, name });
    places.set(id, {
      id,
      name,
      code: `F2:${group.key}`,
      osmTag: matchedTag,
      lng,
      lat,
      distance,
      ring,
      coordinateMethod: entry.type === 'node' ? 'node' : 'bbox_center',
      osmUpdatedAt: String(entry.timestamp || '')
    });
  }
  return {
    places: [...places.values()].sort((a, b) => a.distance - b.distance)
  };
}

export function interpretOsm(geometry, payload, unitMeta = {}) {
  const places = new Map();
  const roads = new Map();
  const wayTransit = new Map();
  for (const entry of payload.elements) {
    if (entry.type === 'relation' && entry.tags?.route && Array.isArray(entry.members)) {
      const label = [entry.tags.ref, entry.tags.name].filter(Boolean).join(' ').trim() || `สาย (${entry.tags.route})`;
      for (const m of entry.members) {
        if (m.type !== 'way' || m.ref == null) continue;
        const key = `way/${m.ref}`;
        if (!wayTransit.has(key)) wayTransit.set(key, new Set());
        wayTransit.get(key).add(label);
      }
      continue;
    }
    const tags = entry.tags || {};
    const id = `${entry.type}/${entry.id}`;
    const name = extractOsmName(tags);
    let matched = Object.entries(selectors).find(([key, values]) => Object.hasOwn(values, tags[key]));
    // These broad tags identify many unrelated objects unless their companion
    // tags or explicit name confirm the PDF category.
    if (matched?.[0] === 'tourism' && tags.tourism === 'information' &&
        !['office', 'visitor_centre'].includes(tags.information)) matched = null;
    if (matched?.[0] === 'landuse' && tags.landuse === 'industrial' &&
        !/(นิคมอุตสาหกรรม|industrial\s+(?:estate|park))/iu.test(name)) matched = null;
    if (matched) {
      const lng = entry.lon ?? entry.center?.lon, lat = entry.lat ?? entry.center?.lat;
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        const [key, values] = matched;
        const distance = distanceToUnit(lng, lat, geometry);
        const ring = ringOf(distance);
        if (ring) {
          let code = values[tags[key]];
          if (key === 'amenity' && tags.amenity === 'place_of_worship') {
            code = { buddhist: '9958', christian: '9956', muslim: '9957' }[tags.religion] || '7339';
          }
          if (key === 'office' && tags.office === 'government' && tags.government === 'customs') code = '7364';
          if (key === 'railway' && tags.railway === 'station' && /^(subway|light_rail|metro)$/i.test(tags.station || '')) code = '9110';
          places.set(id, {
          id, name, code, osmTag: `${key}=${tags[key]}`,
          lng, lat, distance, ring,
          coordinateMethod: entry.type === 'node' ? 'node' : 'bbox_center',
          osmUpdatedAt: String(entry.timestamp || '')
          });
        }
      }
    }
    if (tags.highway && Array.isArray(entry.geometry) && entry.geometry.length) {
      const coords = entry.geometry
        .filter(pt => Number.isFinite(pt?.lon) && Number.isFinite(pt?.lat))
        .map(({ lon, lat }) => [lon, lat]);
      if (coords.length < 2) continue;
      const metrics = lineDistanceToUnit(coords, geometry);
      if (metrics.lineDistance <= 120) {
        const nameMatched = matchRoadNameScore(unitMeta.name || '', name, tags.ref || '');
        roads.set(id, {
          id,
          name,
          ref: tags.ref || '',
          highway: tags.highway || '',
          surface: tags.surface || '',
          carriagewayTag: tags['width:carriageway'] || '',
          widthTag: tags.width || '',
          lanes: tags.lanes || '',
          oneway: tags.oneway || '',
          maxspeed: tags.maxspeed || '',
          busRoutes: '',
          vertexDistance: metrics.vertexDistance,
          lineDistance: metrics.lineDistance,
          intersects: metrics.intersects,
          insideMeters: metrics.insideMeters,
          totalMeters: metrics.totalMeters,
          nameMatched,
          geometry: { type: 'LineString', coordinates: coords }
        });
      }
    }
  }
  for (const [id, road] of roads) {
    const routes = wayTransit.get(id);
    if (routes?.size) road.busRoutes = [...routes].slice(0, 6).join(', ');
  }
  return {
    places: [...places.values()].sort((a, b) => a.distance - b.distance),
    roads: [...roads.values()].sort((a, b) => a.lineDistance - b.lineDistance || a.vertexDistance - b.vertexDistance)
  };
}
