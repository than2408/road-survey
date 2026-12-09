import { backup, DatabaseSync } from 'node:sqlite';
import { copyFile, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDatabase = fileURLToPath(new URL('./data/road-data.sqlite', import.meta.url));

function verify(db) {
  const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
  if (integrity !== 'ok') throw Error(`SQLite integrity_check: ${integrity}`);
  const brokenKeys = db.prepare('PRAGMA foreign_key_check').all();
  if (brokenKeys.length) throw Error(`SQLite foreign_key_check: ${brokenKeys.length} รายการ`);
  const units = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='units'").get()
    ? db.prepare('SELECT count(*) AS n FROM units').get().n : null;
  return { integrity, brokenKeys: 0, units };
}

export async function createVerifiedBackup(database = defaultDatabase, outputDir = join(dirname(database), 'backups'), options = {}) {
  const source = new DatabaseSync(resolve(database), { readOnly: true });
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const root = resolve(outputDir);
  const finalDir = join(root, `road-data-${id}`);
  const tempDir = `${finalDir}.tmp`;
  const tempPath = join(tempDir, 'road-data.sqlite');
  const finalPath = join(finalDir, 'road-data.sqlite');
  try {
    const dataVersion = source.prepare('PRAGMA data_version').get().data_version;
    const before = verify(source);
    await mkdir(tempDir, { recursive: true });
    await backup(source, tempPath);
    const restored = new DatabaseSync(tempPath, { readOnly: true });
    let after;
    const expectedPhotos = new Map();
    let verifiedPhotos = 0, unverifiedPhotos = 0;
    try {
      after = verify(restored);
      for (const [table, folder] of [['unit_field_photos','field-photos'], ['sales_field_photos','sales-photos'], ['field_discovery_photos','field-discovery-photos']]) {
        if (!restored.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        const columns = new Set(restored.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
        const hashColumn = columns.has('sha256') ? 'sha256' : "'' AS sha256";
        const sizeColumn = columns.has('bytes') ? 'bytes' : 'NULL AS bytes';
        for (const row of restored.prepare(`SELECT rel_path, ${hashColumn}, ${sizeColumn} FROM ${table}`).iterate()) {
          const path = resolve(tempDir, folder, row.rel_path);
          if (!path.startsWith(join(tempDir, folder) + sep)) throw Error('พาธภาพในฐานข้อมูลไม่อยู่ในโฟลเดอร์ชุดงาน');
          const fingerprint={sha256:String(row.sha256 || ''),bytes:Number(row.bytes) || 0};
          const previous=expectedPhotos.get(path);
          if(previous && (previous.sha256!==fingerprint.sha256 || previous.bytes!==fingerprint.bytes)) {
            throw Error('แถวภาพหลายรายการอ้างไฟล์เดียวกันแต่ลายนิ้วมือไม่ตรง: '+row.rel_path);
          }
          expectedPhotos.set(path,fingerprint);
        }
      }
    } finally { restored.close(); }
    if (before.units !== after.units) throw Error('จำนวนหน่วยในสำรองไม่ตรงกับต้นฉบับ');
    await Promise.all(['-wal', '-shm'].map(suffix => rm(tempPath + suffix, { force: true })));
    const dataDir = dirname(resolve(database));
    const dbName = basename(resolve(database));
    const copied = [];
    async function copyAssets(sourceDir, relative = '') {
      for (const item of await readdir(sourceDir, { withFileTypes: true })) {
        if (!relative && (item.name === dbName || item.name === dbName + '-wal' || item.name === dbName + '-shm' || item.name === 'backups')) continue;
        if (!item.isFile() && !item.isDirectory()) throw Error('ไม่สามารถสำรองไฟล์ชนิดพิเศษ: ' + item.name);
        const rel = join(relative, item.name);
        const original = join(sourceDir, item.name);
        const resolvedOriginal = resolve(original);
        if (resolvedOriginal === root || resolvedOriginal === resolve(tempDir) || resolvedOriginal === resolve(finalDir)) continue;
        const target = join(tempDir, rel);
        if (item.isDirectory()) { await mkdir(target, { recursive: true }); await copyAssets(original, rel); continue; }
        await mkdir(dirname(target), { recursive: true });
        await copyFile(original, target);
        const [sourceHash, backupHash] = await Promise.all([fileHash(original), fileHash(target)]);
        if (sourceHash !== backupHash) throw Error('ไฟล์สำรองไม่ตรงกับต้นฉบับ: ' + rel);
        const expected = expectedPhotos.get(target);
        if (expected) {
          if (expected.sha256 && expected.sha256 !== backupHash) {
            throw Error('ไฟล์ภาพไม่ตรงกับลายนิ้วมือที่ฐานข้อมูลบันทึกไว้: ' + rel);
          }
          const size = (await stat(target)).size;
          if (expected.bytes && expected.bytes !== size) {
            throw Error('ขนาดไฟล์ภาพไม่ตรงกับที่ฐานข้อมูลบันทึกไว้: ' + rel);
          }
          if (expected.sha256) verifiedPhotos++; else unverifiedPhotos++;
          expectedPhotos.delete(target);
        }
        copied.push({ name: rel.replace(/\\/g, '/'), bytes: (await stat(target)).size, sha256: backupHash });
      }
    }
    await copyAssets(dataDir);
    if (expectedPhotos.size) throw Error('ชุดสำรองขาดไฟล์ภาพที่ SQLite อ้างถึง ' + expectedPhotos.size + ' รายการ');
    if (options.beforeFinalValidation) await options.beforeFinalValidation();
    // Assets are outside SQLite's snapshot. Recheck them after the complete copy,
    // including GPKG and legacy photos whose database rows have no fingerprint.
    for (const item of copied) {
      if (await fileHash(join(dataDir, item.name)) !== item.sha256) {
        throw Error('ไฟล์ประกอบเปลี่ยนระหว่างสำรอง กรุณาหยุดงานแก้ไขแล้วลองใหม่: ' + item.name);
      }
    }
    if (source.prepare('PRAGMA data_version').get().data_version !== dataVersion) {
      throw Error('ฐานข้อมูลมีการเปลี่ยนระหว่างสำรอง กรุณารอให้งานบันทึกเสร็จก่อนลองใหม่');
    }
    const sqliteHash = await fileHash(tempPath);
    const photoVerification = { verified: verifiedPhotos, unverified: unverifiedPhotos, missing: 0 };
    await writeFile(join(tempDir, 'manifest.json'), JSON.stringify({
      createdAt: new Date().toISOString(), units: after.units,
      database: { name: 'road-data.sqlite', bytes: (await stat(tempPath)).size, sha256: sqliteHash },
      photoVerification,
      gpkgFiles: copied.filter(x => x.name.startsWith('converted-gpkg/')),
      files: copied
    }, null, 2));
    await rename(tempDir, finalDir);
    return { path: finalPath, bundleDir: finalDir, gpkgFiles: copied.filter(x => x.name.startsWith('converted-gpkg/')).length, files: copied.length, photoVerification, ...after };
  } catch (error) {
    if (resolve(tempDir).startsWith(root + sep)) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
    throw error;
  } finally {
    source.close();
  }
}

async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const database = process.argv[2] || defaultDatabase;
  const result = await createVerifiedBackup(database);
  console.log(JSON.stringify(result));
}
