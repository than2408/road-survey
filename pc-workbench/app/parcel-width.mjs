import { execFile, spawn } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { readdirSync, statSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { findPythonEnvironment } from './runtime-setup.mjs';

export async function findQgisPython() {
  const found = await findPythonEnvironment();
  return { python: found.python, env: found.env };
}

export async function latestBranchGpkg(outputDir, branchCode) {
  if (!/^\d{1,32}$/.test(String(branchCode))) throw Error('หน่วยนี้ไม่มี BRANCH_CODE ที่ใช้จับคู่ GPKG');
  const folder = resolve(outputDir);
  const files = (await readdir(folder, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isFile() && entry.name.startsWith(`road-parcels-${branchCode}-`) && entry.name.endsWith('.gpkg'))
    .map(entry => join(folder, entry.name));
  const dated = await Promise.all(files.map(async path => ({ path, mtime: (await stat(path)).mtimeMs })));
  dated.sort((a, b) => b.mtime - a.mtime);
  if (!dated.length) throw Error(`ยังไม่มี GPKG ของ BRANCH_CODE ${branchCode} กรุณาแปลง GDB ก่อน`);
  return dated[0].path;
}

export function latestBranchGpkgSync(outputDir, branchCode) {
  if (!/^\d{1,32}$/.test(String(branchCode))) return null;
  const folder = resolve(outputDir);
  let entries;
  try { entries = readdirSync(folder, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const files = entries
    .filter(entry => entry.isFile() && entry.name.startsWith(`road-parcels-${branchCode}-`) && entry.name.endsWith('.gpkg'))
    .map(entry => join(folder, entry.name));
  let latest = null;
  for (const path of files) {
    const mtime = statSync(path).mtimeMs;
    if (!latest || mtime > latest.mtime) latest = { path, mtime };
  }
  return latest?.path || null;
}

export async function analyseParcelWidth({ database, gpkg, unitId }) {
  const { python, env } = await findQgisPython();
  const script = fileURLToPath(new URL('./parcel-width.py', import.meta.url));
  return new Promise((done, reject) => execFile(python, [script, database, gpkg, unitId],
    { env, windowsHide: true, timeout: 180000, maxBuffer: 16 * 1024 * 1024 },
    (error, stdout, stderr) => {
      if (error) {
        try { reject(Error(JSON.parse(stdout).error)); }
        catch { reject(Error((stderr || error.message).trim())); }
        return;
      }
      try { done(JSON.parse(stdout)); }
      catch { reject(Error('ผลวิเคราะห์รูปแปลงไม่ใช่ JSON ที่อ่านได้')); }
    }));
}

export async function analyseParcelWidthBatch({
  database,
  gpkg,
  unitIds,
  workers,
  shouldCancel = () => false,
  onResult = () => {},
  onError = () => {}
}) {
  if (!unitIds.length) return;
  const { python, env } = await findQgisPython();
  const script = fileURLToPath(new URL('./parcel-width.py', import.meta.url));
  const defaultWorkers = Math.max(1, Math.min(6, (cpus().length || 2) - 1));
  const workerCount = Math.max(1, Math.min(unitIds.length, workers ?? defaultWorkers));
  let cursor = 0;
  let lastErrorMessage = '';

  async function runWorker() {
    while (cursor < unitIds.length && !shouldCancel()) {
      const child = spawn(python, [script, '--batch', database, gpkg], {
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      let stderr = '';
      child.stderr.on('data', chunk => {
        if (stderr.length < 4096) stderr += chunk.toString('utf8');
      });

      const lineIter = rl[Symbol.asyncIterator]();
      let activeUnitId = null;
      let processedByThisChild = 0;

      try {
        while (cursor < unitIds.length && !shouldCancel()) {
          const unitId = unitIds[cursor++];
          activeUnitId = unitId;
          child.stdin.write(unitId + '\n');
          const next = await lineIter.next();
          if (next.done) {
            const msg = stderr.trim() || 'โปรเซสวิเคราะห์รูปแปลงปิดตัวก่อนส่งผล';
            lastErrorMessage = msg;
            await onError(unitId, Error(msg));
            activeUnitId = null;
            break;
          }
          activeUnitId = null;
          processedByThisChild++;
          let parsed;
          try { parsed = JSON.parse(next.value); }
          catch {
            await onError(unitId, Error('ผลวิเคราะห์รูปแปลงไม่ใช่ JSON ที่อ่านได้'));
            continue;
          }
          if (parsed.error) await onError(unitId, Error(parsed.error));
          else await onResult(unitId, parsed);
        }
      } finally {
        rl.close();
        try { child.stdin.end(); } catch { /* ignore */ }
        await new Promise(resolveExit => {
          if (child.exitCode !== null || child.signalCode !== null) return resolveExit();
          const timer = setTimeout(() => {
            try { child.kill(); } catch { /* ignore */ }
            resolveExit();
          }, 5000);
          child.once('exit', () => { clearTimeout(timer); resolveExit(); });
        });
        if (activeUnitId !== null) {
          const msg = stderr.trim() || 'โปรเซสวิเคราะห์รูปแปลงหยุดกลางคัน';
          lastErrorMessage = msg;
          await onError(activeUnitId, Error(msg));
        }
      }
      // If the worker died on its very first item (e.g. broken GPKG/environment), don't loop infinitely.
      if (processedByThisChild === 0) break;
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  while (cursor < unitIds.length && !shouldCancel()) {
    const unitId = unitIds[cursor++];
    await onError(unitId, Error(lastErrorMessage || 'ไม่สามารถเปิดโปรเซสวิเคราะห์รูปแปลงได้'));
  }
}
