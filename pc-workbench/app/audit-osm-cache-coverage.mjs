// Read-only coverage audit. No database writes and no network requests.
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createOfflineOsmLookup } from './osm-cache.mjs';
import { interpretOsm } from './osm.mjs';

const cache = createOfflineOsmLookup(
  fileURLToPath(new URL('./data/osm-ubon-roads-cache.json', import.meta.url)),
  fileURLToPath(new URL('./data/osm-ubon-pois-cache.json', import.meta.url)), { roadsOnly: true });
const db = new DatabaseSync(fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url)), { readOnly: true });
try {
  const includeExcluded = process.argv.includes('--include-excluded');
  const units = db.prepare(`SELECT id,code,name,geometry,excluded_from_auto FROM units
    ${includeExcluded ? '' : 'WHERE COALESCE(excluded_from_auto,0)=0'} ORDER BY id`).all();
  const stats = { total: units.length, active: 0, excluded: 0, withRoads: 0, withoutRoads: 0,
    activeWithRoads: 0, activeWithoutRoads: 0, withNameMatch: 0, roadMatches: 0,
    firstWithoutRoads: [] };
  for (const [index, unit] of units.entries()) {
    const excluded = Number(unit.excluded_from_auto) === 1;
    if (excluded) stats.excluded++; else stats.active++;
    const payload = await cache.lookup(JSON.parse(unit.geometry));
    const { roads } = interpretOsm(JSON.parse(unit.geometry), payload, { name: unit.name, code: unit.code });
    if (roads.length) {
      stats.withRoads++;
      if (!excluded) stats.activeWithRoads++;
    } else {
      stats.withoutRoads++;
      if (!excluded) stats.activeWithoutRoads++;
      if (stats.firstWithoutRoads.length < 20) stats.firstWithoutRoads.push({ id: unit.id, code: unit.code, name: unit.name });
    }
    if (roads.some(road => road.nameMatched)) stats.withNameMatch++;
    stats.roadMatches += roads.length;
    if ((index + 1) % 100 === 0) console.error(`ตรวจ ${index + 1}/${units.length} หน่วย`);
  }
  console.log(JSON.stringify({ cache: { roadElements: cache.roadElements,
    roadAsOf: cache.roadAsOf, coverageNote: cache.coverageNote }, stats }, null, 2));
} finally { db.close(); }
