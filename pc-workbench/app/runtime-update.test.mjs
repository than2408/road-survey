import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePythonDependencies, gisUpgradeArguments } from './runtime-setup.mjs';

const ready = { shapely:true, pyproj:true, pyogrio:true, numpy:true, pip:true,
  versions:{ python:'3.14.3', shapely:'9.0.0', pyproj:'9.0.0', pyogrio:'9.0.0', numpy:'9.0.0' } };
const managed = { kind:'managed', python:'managed-python', env:{} };
const tempRoots=[];
after(()=>{for(const root of tempRoots)rmSync(root,{recursive:true,force:true});});
function services(overrides={}) {
  const managedDirectory=mkdtempSync(join(tmpdir(),'gis-atomic-test-'));tempRoots.push(managedDirectory);
  return { managedDirectory,gdal:async()=>false, discover:async()=>[managed], inspect:async()=>ready,
    command:async()=>{}, upgrade:async()=>{}, ...overrides };
}
const quiet = { log:()=>{} };

test('startup checks updates even when GIS packages are already installed and newer than baseline', async()=>{
  let count=0;
  const result=await ensurePythonDependencies({...quiet, services:services({upgrade:async candidate=>{
    assert.equal(candidate.kind,'managed'); count++;
  }})});
  assert.equal(result.ok,true);
  assert.equal(count,1);
  const args=gisUpgradeArguments();
  assert.ok(args.includes('--upgrade'));
  assert.ok(args.includes('--only-binary=:all:'));
  assert.ok(!args.some(x=>x.includes('==')));
  assert.ok(!args.includes('--pre'));
});

test('read-only runtime check never installs or downgrades newer packages', async()=>{
  const result=await ensurePythonDependencies({...quiet, install:false,
    services:services({upgrade:async()=>assert.fail('unexpected upgrade'), command:async()=>assert.fail('unexpected mutation')})});
  assert.equal(result.ok,true);
  assert.equal(result.candidate.available.versions.numpy,'9.0.0');
});

test('offline startup retains usable GIS and reports update failure', async()=>{
  const result=await ensurePythonDependencies({...quiet, services:services({upgrade:async()=>{throw Error('offline');}})});
  assert.equal(result.ok,true);
  assert.equal(result.updateError,'offline');
  assert.equal(result.candidate.python,managed.python);
});

test('a failed post-update smoke check cannot select the failed runtime', async()=>{
  const result=await ensurePythonDependencies({...quiet, services:services({command:async()=>{throw Error('incompatible runtime');}})});
  assert.equal(result.ok,true);
  assert.equal(result.candidate.python,managed.python);
  assert.match(result.updateError,/incompatible runtime/);
});

test('managed GIS upgrade activates only after verification and retains the old runtime on failure', async()=>{
  const setup=services();
  const old=join(setup.managedDirectory,'gis','old-runtime.txt');
  const {mkdirSync,writeFileSync}=await import('node:fs');
  mkdirSync(join(setup.managedDirectory,'gis'));writeFileSync(old,'old runtime');
  const failed=await ensurePythonDependencies({...quiet,services:{...setup,command:async(file,args)=>{
    if(args[0]==='-c')throw Error('smoke check failed');
  }}});
  assert.equal(failed.ok,true);assert.equal(failed.candidate.python,managed.python);
  assert.equal(readFileSync(old,'utf8'),'old runtime');
  assert.equal(existsSync(join(setup.managedDirectory,'gis-active.json')),false);
  assert.equal((await import('node:fs')).readdirSync(setup.managedDirectory).filter(n=>n.startsWith('gis-next-')).length,0);
  const success=await ensurePythonDependencies({...quiet,services:setup});
  assert.equal(success.ok,true);assert.match(success.candidate.python,/gis-next-/);
  const marker=JSON.parse(readFileSync(join(setup.managedDirectory,'gis-active.json'),'utf8'));
  assert.match(marker.directory,/^gis-next-/);
  assert.equal(readFileSync(old,'utf8'),'old runtime');
  const next=await ensurePythonDependencies({...quiet,services:setup});
  assert.equal(next.ok,true);
  const secondMarker=JSON.parse(readFileSync(join(setup.managedDirectory,'gis-active.json'),'utf8'));
  assert.notEqual(secondMarker.directory,marker.directory,'a verified new runtime must replace the active pointer');
  assert.equal(readFileSync(old,'utf8'),'old runtime');
});

test('a QGIS-only machine uses QGIS without installing into its Python', async()=>{
  const qgis={...managed,kind:'qgis',python:'qgis-python'};
  const result=await ensurePythonDependencies({...quiet, services:services({discover:async()=>[qgis],
    command:async()=>assert.fail('must not mutate QGIS'), upgrade:async()=>assert.fail('must not update QGIS')})});
  assert.equal(result.ok,true);
  assert.equal(result.candidate.kind,'qgis');
  assert.ok(result.updateError);
});

test('missing Python or failed first install is reported without claiming GIS is ready', async()=>{
  const missing=await ensurePythonDependencies({...quiet,services:services({discover:async()=>[]})});
  assert.equal(missing.reason,'no_python');
  const failed=await ensurePythonDependencies({...quiet,services:services({inspect:async()=>({pip:true}),
    upgrade:async()=>{throw Error('offline');}})});
  assert.equal(failed.ok,false);
});

test('Windows bootstrap selects latest stable LTS, skips previews and survives an offline check', {skip:process.platform!=='win32'}, ()=>{
  const bootstrap=new URL('./bootstrap.ps1',import.meta.url);
  const source=readFileSync(bootstrap,'utf8');
  // Run the real bootstrap with a fake release feed; current Node must prevent download.
  const releases="@(@{version='v22.13.0';lts='Test'},@{version='v999.0.0';lts=$false},@{version='v998.0.0-rc.1';lts='Test'})";
  const path=fileURLToPath(bootstrap).replaceAll("'","''");
  const script=`function Invoke-RestMethod { ${releases} }; & '${path}' -UpdateOnly`;
  const out=execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',script],{encoding:'utf8'});
  assert.match(out,/already current or newer than LTS/);
  const offline=execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-Command',
    `function Invoke-RestMethod { throw 'offline' }; & '${path}' -UpdateOnly`],{encoding:'utf8'});
  assert.match(offline,/update unavailable.*offline/);
  assert.match(offline,/Using Node.js:/);
  assert.match(source,/Get-FileHash/);
});
