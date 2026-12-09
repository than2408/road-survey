import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { findGdal, inspectGdb } from './gdb-converter.mjs';

const [source, gpkg, branch = '34010000'] = process.argv.slice(2);
if (!source || !gpkg || !/^\d{8}$/.test(branch)) {
  console.error('Usage: node qa-source-reconcile.mjs <source.gdb> <converted.gpkg> <8-digit branch>');
  process.exit(2);
}

const info = await inspectGdb(source);
const { ogrinfo } = await findGdal();
const db = new DatabaseSync(gpkg, { readOnly: true });
const results = [];
try {
  for (const [kind, target] of [['road', 'road'], ['parcels', 'parcels']]) {
    const layer = info.layers.find(item => item.kind === kind);
    if (!layer || !layer.branchField || !/^[A-Z_0-9]+$/.test(layer.name)) throw Error(`Missing safe ${kind} source layer`);
    const sql = `SELECT OGR_FID FROM ${layer.name} WHERE ${layer.branchField} = '${branch}'`;
    const output = execFileSync(ogrinfo, ['-ro', '-q', '-geom=NO', '-sql', sql, source], {
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120000
    });
    const sourceIds = [...output.matchAll(/^\s*OGR_FID \([^)]+\) = (\S+)\s*$/gm)].map(match => match[1]);
    const convertedIds = db.prepare(`SELECT OGR_FID FROM ${target} WHERE BRANCH_CODE=?`).all(branch).map(row => String(row.OGR_FID));
    const fingerprint = ids => createHash('sha256').update(ids.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join('\n')).digest('hex');
    const sourceHash = fingerprint(sourceIds), convertedHash = fingerprint(convertedIds);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM ${target}`).get().n;
    const missingGeometry = db.prepare(`SELECT COUNT(*) AS n FROM ${target} WHERE Shape IS NULL`).get().n;
    results.push({ sourceLayer: layer.name, sourceCount: sourceIds.length, convertedCount: convertedIds.length,
      convertedTotal: total, sourceIdSha256: sourceHash, convertedIdSha256: convertedHash,
      idsMatch: sourceIds.length === convertedIds.length && sourceHash === convertedHash,
      missingGeometry, sourceCrsZone: layer.indian1975Zone });
  }
  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
  const foreignKeyErrors = db.prepare('PRAGMA foreign_key_check').all().length;
  const srids = db.prepare('SELECT table_name,srs_id FROM gpkg_contents WHERE table_name IN (\'road\',\'parcels\') ORDER BY table_name').all();
  console.log(JSON.stringify({ source: basename(source), gpkg: basename(gpkg), branch, results, integrity, foreignKeyErrors, srids }, null, 2));
  if (integrity !== 'ok' || foreignKeyErrors || results.some(row => !row.idsMatch || row.missingGeometry || row.sourceCrsZone !== 48 || row.convertedTotal !== row.convertedCount) || srids.some(row => row.srs_id !== 4326)) process.exitCode = 1;
} finally {
  db.close();
}
