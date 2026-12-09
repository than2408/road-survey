import { readFileSync } from 'node:fs';
import { bounds } from './geo.mjs';

const CELL = 0.01;
const key = (x, y) => `${x},${y}`;

function cells([south, west, north, east]) {
  const out = [];
  for (let x = Math.floor(west / CELL); x <= Math.floor(east / CELL); x++) {
    for (let y = Math.floor(south / CELL); y <= Math.floor(north / CELL); y++) out.push(key(x, y));
  }
  return out;
}

function add(grid, box, entry) {
  for (const cell of cells(box)) {
    if (!grid.has(cell)) grid.set(cell, []);
    grid.get(cell).push(entry);
  }
}

function query(grid, box) {
  const found = new Map();
  for (const cell of cells(box)) {
    for (const entry of grid.get(cell) || []) found.set(`${entry.type}/${entry.id}`, entry);
  }
  return [...found.values()];
}

export function createOfflineOsmLookup(roadCachePath, poiCachePath, { roadsOnly = false } = {}) {
  const roadCache = JSON.parse(readFileSync(roadCachePath, 'utf8'));
  const poiCache = roadsOnly ? { elements: [] } : JSON.parse(readFileSync(poiCachePath, 'utf8'));
  if (!Array.isArray(roadCache.elements) || !Array.isArray(poiCache.elements)
      || !roadCache.elements.length || (!roadsOnly && !poiCache.elements.length)) throw Error('ไฟล์แคช OSM ไม่สมบูรณ์');
  const roads = new Map();
  const pois = new Map();
  for (const road of roadCache.elements) {
    if (road.type !== 'way' || !road.tags?.highway || !Array.isArray(road.geometry)) continue;
    let b = road.bounds;
    if (!b && road.geometry.length) {
      let minlat = Infinity, minlon = Infinity, maxlat = -Infinity, maxlon = -Infinity;
      for (const pt of road.geometry) {
        if (!Number.isFinite(pt?.lat) || !Number.isFinite(pt?.lon)) continue;
        if (pt.lat < minlat) minlat = pt.lat;
        if (pt.lat > maxlat) maxlat = pt.lat;
        if (pt.lon < minlon) minlon = pt.lon;
        if (pt.lon > maxlon) maxlon = pt.lon;
      }
      if (Number.isFinite(minlat)) b = { minlat, minlon, maxlat, maxlon };
    }
    if (!b) continue;
    add(roads, [b.minlat, b.minlon, b.maxlat, b.maxlon], road);
  }
  for (const poi of poiCache.elements) {
    const lat = poi.lat ?? poi.center?.lat;
    const lon = poi.lon ?? poi.center?.lon;
    if (Number.isFinite(lat) && Number.isFinite(lon)) add(pois, [lat, lon, lat, lon], poi);
  }
  const coverageNote = 'แคช OSM ออฟไลน์ครอบคลุมเฉพาะถนน motorway/trunk/primary/secondary/tertiary/unclassified/residential; ไม่รวม service/track/footway และประเภทอื่น ผลไม่พบถนนจึงยังไม่ใช่ข้อยืนยัน';
  const lookup = async geometry => ({
    roadsOnly,
    elements: roadsOnly ? query(roads, bounds(geometry, 120))
      : [...query(roads, bounds(geometry, 120)), ...query(pois, bounds(geometry, 2020))],
    osm3s: { timestamp_osm_base: roadCache.osm3s?.timestamp_osm_base || '' },
    sourceUrl: 'https://www.openstreetmap.org/',
    coverageNote
  });
  return { lookup, roadElements: roadCache.elements.length, poiElements: poiCache.elements.length,
    roadAsOf: roadCache.osm3s?.timestamp_osm_base || '', coverageNote };
}
