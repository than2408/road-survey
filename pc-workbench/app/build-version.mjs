import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const projectIdentity = createHash('sha256')
  .update(process.platform === 'win32' ? new URL('./', import.meta.url).href.toLowerCase() : new URL('./', import.meta.url).href)
  .digest('hex');

// Include the server, its analysis modules and browser shell. A launcher opened
// after any relevant edit can distinguish a stale process with identical routes.
export async function currentServerBuild() {
  const hash = createHash('sha256');
  for (const file of ['village-surveys.mjs', 'village-factor-fields.mjs', 'village-ui.mjs']) {
    hash.update(file);
    hash.update(await readFile(new URL(`./${file}`, import.meta.url)));
  }
  for (const file of ['field-merge.mjs', 'field-discoveries.mjs', 'field-discoveries-ui.mjs', 'field-survey-evidence.mjs', 'photo-id.mjs', 'check-gis-runtime.mjs', 'sales-field-import.mjs', 'gis-runtime-lock.mjs', 'assessment-year.mjs', 'geometry-validation.mjs', 'sales-parcels.mjs', 'photo-import-journal.mjs', 'field-bundle.mjs', 'field-bundle-import.mjs', 'mobile-backup-runtime.mjs', 'mobile-photo-runtime.mjs', 'survey-storage.mjs', 'field-photo-assets.mjs', 'server.mjs', 'mobile-survey.mjs', 'drr-support.mjs', 'bulk-unit-filter.mjs', 'gpkg-writer.mjs', 'ldd-province.mjs', 'ldd-zip-to-ndjson.py', 'batch-analyze-offline.mjs', 'enrich-all-7-factors.mjs', 'csv-safe.mjs', 'comparison-report.mjs', 'disjoint-report.mjs', 'osm.mjs', 'geo.mjs', 'zoning.mjs', 'factor2-poi-groups.mjs', 'runtime-setup.mjs', 'gdb-converter.mjs', 'gdb-fallback.py', 'gdb-converter-ui.mjs', 'parcel-width.mjs', 'parcel-width.py', 'parcel-width-ui.mjs', 'ui.mjs', 'index.html', 'style.css', 'build-version.mjs']) {
    hash.update(file);
    hash.update(await readFile(new URL(`./${file}`, import.meta.url)));
  }
  return hash.digest('hex').slice(0, 16);
}
