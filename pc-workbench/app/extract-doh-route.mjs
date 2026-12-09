import { readFileSync, writeFileSync } from 'node:fs';
import { bounds, lineDistanceToUnit, polygons } from './geo.mjs';

const [input, routeArg = '23'] = process.argv.slice(2);
const route = Number(routeArg);
if (!input || !Number.isInteger(route) || route < 1 || route > 9999) {
  throw new Error('Usage: node extract-doh-route.mjs <Road_Surface_Line_2568.xml> <route-number>');
}
const text = readFileSync(input, 'utf8');
const tag = (xml, name) => xml.match(new RegExp(`<dohonemap:${name}>([^<]*)</dohonemap:${name}>`))?.[1]?.trim();
const records = text.split(/<dohonemap:hods_road_surface_line_2568\s/).slice(1)
  .filter(xml => Number(tag(xml, 'highway_code')) === route)
  .map(xml => {
    const number = name => {
      const value = tag(xml, name);
      return value && Number.isFinite(Number(value)) ? Number(value) : null;
    };
    const lines = [...xml.matchAll(/<gml:posList[^>]*>([^<]*)/g)].map(match => {
      const values = match[1].trim().split(/\s+/).map(Number);
      return Array.from({ length: values.length / 2 }, (_, i) => [values[2 * i + 1], values[2 * i]]);
    });
    return {
      id: xml.match(/^gml:id="([^"]+)"/)?.[1], gid: number('gid'), section: tag(xml, 'road_code'), name: tag(xml, 'road_name'),
      kmStart: tag(xml, 'km_start'), kmEnd: tag(xml, 'km_end'), type: tag(xml, 'road_type_name'),
      character: tag(xml, 'character_name'), surface: tag(xml, 'road_sf_type_name'),
      lanes: number('no_lane'), laneWidth: number('pave_width'), left: number('row_width_left'),
      right: number('row_width_right'), updated: tag(xml, 'updated_date')?.slice(0, 10), lines
    };
  }).sort((a, b) => a.section.localeCompare(b.section) || a.kmStart.localeCompare(b.kmStart, 'en', { numeric: true }) || a.gid - b.gid);

const units = JSON.parse(readFileSync(new URL('../../shp/road.geojson', import.meta.url), 'utf8').replace(/^\uFEFF/, '')).features;
const matches = [];
const namePattern = new RegExp(`^ทางหลวง(?:แผ่นดิน)?หมายเลข\\s*0*${route}(?![0-9])`, 'u');
for (const unit of units) {
  const code = String(unit.properties.STREET_COD ?? '').trim();
  const name = String(unit.properties.STREET_NAM ?? '').trim();
  if (!namePattern.test(name)) continue;
  const geometry = unit.geometry.type === 'GeometryCollection'
    ? { type: 'MultiPolygon', coordinates: unit.geometry.geometries.flatMap(polygons) }
    : unit.geometry;
  const [south, west, north, east] = bounds(geometry, 50);
  const overlaps = records.flatMap(record => {
    const overlap = record.lines.reduce((total, line) => {
      const lng = line.map(point => point[0]);
      const lat = line.map(point => point[1]);
      if (Math.min(...lng) > east || Math.max(...lng) < west || Math.min(...lat) > north || Math.max(...lat) < south) return total;
      return total + lineDistanceToUnit(line, geometry).insideMeters;
    }, 0);
    return overlap > 0 ? [{ id: record.id, overlap: Math.round(overlap * 100) / 100 }] : [];
  });
  matches.push({ code, name, overlaps });
}
const uniqueIds = new Set(records.map(record => record.id));
if (!records.length || uniqueIds.size !== records.length || uniqueIds.has(undefined)) {
  throw new Error(`Unexpected extraction counts: ${records.length} records, ${uniqueIds.size} IDs`);
}
const source = { title: 'บัญชีลักษณะผิวทางของทางหลวง ปี 2568', url: 'http://drive.doh.go.th/s/dqEPte4KNT2HGj7', catalogUrl: 'https://gdcatalog.go.th/th/dataset/gdpublish-road-surface-line' };
matches.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }) || a.name.localeCompare(b.name, 'th', { numeric: true }));
writeFileSync(new URL(`doh-route-${route}.json`, import.meta.url), `{"source":${JSON.stringify(source)},"matches":${JSON.stringify(matches)},"records":[\n${records.map(record => JSON.stringify(record)).join(',\n')}\n]}\n`);
console.log(`Route ${route}: ${records.length} records · ${matches.length} units · ${matches.filter(unit => unit.overlaps.length).length} overlapping units`);
