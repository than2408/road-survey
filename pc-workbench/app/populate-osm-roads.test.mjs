import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

test('OSM queue dry run skips excluded units and existing current-geometry searches', () => {
  const root = mkdtempSync(join(tmpdir(), 'osm-queue-test-'));
  try {
    const path = join(root, 'queue.sqlite');
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE units(id TEXT,code TEXT,name TEXT,province_code TEXT,branch_code TEXT,geometry_version INTEGER,excluded_from_auto INTEGER);
      CREATE TABLE runs(unit_id TEXT,geometry_version INTEGER,run_kind TEXT);`);
    const insert = db.prepare('INSERT INTO units VALUES(?,?,?,?,?,?,?)');
    insert.run('1', 'A', 'active', '34', '34000000', 2, 0);
    insert.run('2', 'B', 'already searched', '34', '34000000', 2, 0);
    insert.run('3', 'C', 'excluded', '34', '34000000', 1, 1);
    insert.run('4', 'D', 'other province', '35', '35000000', 1, 0);
    db.prepare('INSERT INTO runs VALUES(?,?,?)').run('2', 2, 'osm_candidates');
    db.close();
    const script = fileURLToPath(new URL('./populate-osm-roads.mjs', import.meta.url));
    const result = JSON.parse(execFileSync(process.execPath,
      [script, '--db', path, '--province', '34', '--limit', '3'], { encoding: 'utf8' }));
    assert.equal(result.mode, 'dry-run');
    assert.deepEqual(result.units.map(unit => unit.id), ['1']);
  } finally {
    if (resolve(root).startsWith(resolve(tmpdir()) + sep)) rmSync(root, { recursive: true, force: true });
  }
});
