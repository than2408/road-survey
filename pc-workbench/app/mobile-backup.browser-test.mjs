// Run after installing Playwright in .runtime/browser-tests and its WebKit browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildMobileSurveyHtml, buildMobileSurveyPack } from './mobile-survey.mjs';
import { createFieldBundleTools } from './field-bundle.mjs';
import { chromium, webkit, devices } from './.runtime/browser-tests/node_modules/playwright/index.mjs';

const pack=buildMobileSurveyPack({units:[{id:'u1',code:'ST001',name:'ถนนทดสอบสำรอง',province_code:'34',branch_code:'34070000',geometry_version:1,
  geometry:{type:'Polygon',coordinates:[[[104.85,15.2],[104.851,15.2],[104.851,15.201],[104.85,15.201],[104.85,15.2]]]}}],meta:{province:'34',branch:'34070000'}});
const record={unitId:'u1',geometryVersion:1,geometryHash:pack.units[0].gh,note:'ผลสำรวจพร้อมภาพต้นฉบับ',f1:'ถนนหลัก',updatedAt:'2026-12-08T08:00:00Z'};
const pages={source:buildMobileSurveyHtml({pack,isPwaRoute:false}),blank:buildMobileSurveyHtml({pack:null,isPwaRoute:false})};
const server=createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});res.end(req.url.startsWith('/source')?pages.source:pages.blank);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const results=new URL('./.runtime/browser-tests/results/',import.meta.url);await mkdir(results,{recursive:true});
try {
  for(const target of [{name:'android-chromium',engine:chromium,device:devices['Pixel 7'],launch:{executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'}},
    {name:'ios-webkit',engine:webkit,device:devices['iPhone 13'],launch:{}}]) {
    const browser=await target.engine.launch({headless:true,...target.launch});
    try {
      const newContext=async suffix=>target.name==='ios-webkit'
        ? target.engine.launchPersistentContext(await mkdtemp(fileURLToPath(new URL(target.name+'-'+suffix+'-',results))),{headless:true,...target.device,acceptDownloads:true,serviceWorkers:'block'})
        : browser.newContext({...target.device,acceptDownloads:true,serviceWorkers:'block'});
      const source=await newContext('source');
      await source.route('**/*',route=>(route.request().url().startsWith(origin) || /^(blob:|data:)/.test(route.request().url()))?route.continue():route.abort());
      await source.addInitScript(({record})=>{localStorage.setItem('road_mobile_surveys_v1_34_34070000',JSON.stringify({u1:record}));localStorage.setItem('road_mobile_reviewer_v1','ผู้ทดสอบ');},{record});
      const page=await source.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
      await page.goto(origin+'/source');
      const hashes=await page.evaluate(async pack=>{
        const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('road_mobile_photos_v1',2);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(new Error('IDB open: '+r.error?.name+' '+r.error?.message));});
        const photos=[];
        for(let i=0;i<2;i++) {
          const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;const ctx=canvas.getContext('2d');ctx.fillStyle=i?'#ff5511':'#009966';ctx.fillRect(0,0,16,16);
          const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
          const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))).map(v=>v.toString(16).padStart(2,'0')).join('');
          photos.push({blob,metadata:{id:'browser-photo-'+i,unitId:'u1',branch:pack.branch,geometryVersion:1,geometryHash:pack.units[0].gh,packId:pack.packId,
            filename:i?'ST001_ภาพถ่ายทางอากาศ.png':'ST001_001.png',bytes:blob.size,mime:'image/png',originalSha256:hash,seq:i+1,captureKind:i?'aerial':'camera',
            takenAt:'2026-12-08T08:00:00Z',gpsLat:15.2,gpsLng:104.85,gpsAccuracyM:7,locationSource:'device_gps',thumbnailBlob:blob}});
        }
        await new Promise((resolve,reject)=>{const tx=db.transaction(['photos','originals'],'readwrite');for(const ph of photos){tx.objectStore('photos').put(ph.metadata);tx.objectStore('originals').put({id:ph.metadata.id,blob:ph.blob});}tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(new Error('IDB write: '+tx.error?.name+' '+tx.error?.message));});db.close();return photos.map(p=>p.metadata.originalSha256);
      },pack);
      assert.equal(await page.locator('#in-f6-evidence').count(),0);
      assert.equal(await page.locator('#in-f7-evidence').count(),0);
      await page.locator('[data-tab="all"]').first().click();
      await page.locator('[data-uid="u1"]').first().click();
      await page.locator('#in-f6').selectOption('พาณิชยกรรม');
      await page.locator('#in-f7').selectOption('ยืนยันยอด POI ทางการแล้ว');
      await page.locator('#btn-save-unit').click();
      await page.locator('#mobile-tools-menu summary').first().click();
      await page.locator('#btn-backup-dl').click();
      const ready=page.locator('#local-backup-ready a[download]');await ready.waitFor({state:'visible'});
      assert.match(await ready.getAttribute('download'),/\.zip$/);
      await page.screenshot({path:fileURLToPath(new URL(target.name+'-ready.png',results)),fullPage:true});
      const [download]=await Promise.all([page.waitForEvent('download'),ready.click()]);
      const zipPath=fileURLToPath(new URL(target.name+'-backup.zip',results));await download.saveAs(zipPath);
      const entries=await createFieldBundleTools().unzip(new Blob([await readFile(zipPath)]));
      assert.equal(entries.size,3);assert.equal(JSON.parse(await entries.get('survey.json').blob.text()).photos.length,2);
      const savedFlag=()=>page.evaluate(()=>localStorage.getItem('road_mobile_last_backup_v1_34070000'));
      assert.equal(await savedFlag(),null);
      const corruptPath=fileURLToPath(new URL(target.name+'-corrupt.zip',results));await writeFile(corruptPath,Buffer.from('not a ZIP'));
      await page.locator('#local-backup-files input[type=file]').setInputFiles(corruptPath);
      await page.waitForFunction(()=>document.getElementById('local-backup-status').textContent.includes('ยังไม่ยืนยันชุดสำรอง'));
      assert.equal(await savedFlag(),null);
      await page.evaluate(()=>localStorage.setItem('road_mobile_reviewer_v1','เปลี่ยนหลังส่งออก'));
      await page.locator('#local-backup-files input[type=file]').setInputFiles(zipPath);
      await page.waitForFunction(()=>document.getElementById('local-backup-status').textContent.includes('ข้อมูลในเครื่องเปลี่ยน'));
      assert.equal(await savedFlag(),null);
      await page.evaluate(()=>localStorage.setItem('road_mobile_reviewer_v1','ผู้ทดสอบ'));
      await page.locator('#local-backup-files input[type=file]').setInputFiles(zipPath);
      await page.waitForFunction(()=>document.getElementById('local-backup-status').textContent.includes('ตรวจ ZIP ที่บันทึกไว้ครบ'));
      assert.ok(await savedFlag());
      await source.close(); // A new context has genuinely empty localStorage and IndexedDB.
      const fresh=await newContext('fresh');
      await fresh.route('**/*',route=>(route.request().url().startsWith(origin) || /^(blob:|data:)/.test(route.request().url()))?route.continue():route.abort());
      const restored=await fresh.newPage();restored.on('pageerror',e=>errors.push(e.message));restored.on('dialog',d=>{console.log(target.name+' dialog: '+d.message());return d.accept();});
      await restored.goto(origin+'/blank');
      await restored.locator('#restore-results-input').setInputFiles(zipPath);
      await restored.waitForFunction(()=>document.getElementById('local-backup-status').textContent.includes('กู้คืนครบ'));
      const check=await restored.evaluate(async()=>{
        const db=await new Promise(resolve=>{const r=indexedDB.open('road_mobile_photos_v1',2);r.onsuccess=()=>resolve(r.result);});
        const getAll=store=>new Promise(resolve=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);});
        const originals=await getAll('originals'),photos=await getAll('photos');db.close();
        const hashes=[];for(const p of originals)hashes.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await p.blob.arrayBuffer()))).map(v=>v.toString(16).padStart(2,'0')).join(''));
        return {hashes,photos:photos.map(p=>({takenAt:p.takenAt,gpsAccuracyM:p.gpsAccuracyM})),record:JSON.parse(localStorage.getItem('road_mobile_surveys_v1_34_34070000')).u1};
      });
      assert.deepEqual(check.hashes.sort(),hashes.sort());assert.equal(check.record.note,record.note);assert.ok(check.photos.every(p=>p.gpsAccuracyM===7));assert.deepEqual(errors,[]);
      assert.equal(check.record.f6,'พาณิชยกรรม');assert.equal(check.record.f7,'ยืนยันยอด POI ทางการแล้ว');assert.equal(check.record.f6Evidence,'');assert.equal(check.record.f7Evidence,'');
      await restored.reload();await restored.waitForFunction(()=>document.getElementById('pack-loader-card').hidden);
      await restored.locator('[data-tab="all"]').first().click();
      await restored.locator('[data-uid="u1"]').first().click();
      await restored.waitForFunction(()=>document.querySelectorAll('#photo-grid img').length===2);
      await restored.waitForFunction(()=>Array.from(document.querySelectorAll('#photo-grid img')).every(img=>img.complete && img.naturalWidth>0));
      await restored.screenshot({path:fileURLToPath(new URL(target.name+'-restored.png',results)),fullPage:true});
      console.log('PASS '+target.name+': real ZIP download → empty browser → pack + survey + 2 byte-identical originals + metadata → reload');
      await fresh.close();
    } finally {await browser.close();}
  }
} finally {await new Promise(resolve=>server.close(resolve));}
