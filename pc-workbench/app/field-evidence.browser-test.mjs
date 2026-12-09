import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chromium } from './.runtime/browser-tests/node_modules/playwright/index.mjs';
import { createWorkbench } from './server.mjs';

// All API mutations below target this newly created synthetic database on an ephemeral port.
const root=await mkdtemp(join(tmpdir(),'f6-ui-'));
const server=await createWorkbench({database:join(root,'synthetic.sqlite'),initialCatalog:null});
server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
let browser;
try {
  const geometry={type:'Polygon',coordinates:[[[104,15],[104.001,15],[104.001,15.001],[104,15.001],[104,15]]]};
  const gh=createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
  const posted=await fetch(origin+'/api/units',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:'synthetic',data:{type:'FeatureCollection',features:['pending','provided'].map((id,i)=>({id,properties:{STREET_COD:'ST001.'+(i+6),STREET_NAM:'หน่วยจำลอง '+id,BRANCH_COD:'34010000'},geometry}))}})});assert.equal(posted.status,201);
  const payload={format:'road-field-results-v1',branch:'34010000',results:['pending','provided'].map((id,i)=>({unitId:id,geometryVersion:1,geometryHash:gh,surveyedAt:'2026-12-08T01:00:00Z',surveyStatus:'ready',f1:'ถนนหลัก',f6:'พาณิชยกรรม',f6Evidence:i?'หลักฐานจำลองเพื่อทดสอบ':'',
    photos:[{filename:'synthetic-'+i+'.jpg',geometryVersion:1,geometryHash:gh,dataUrl:'data:image/jpeg;base64,'+Buffer.from([255,216,255,i,1,2,3]).toString('base64')}]}))};
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const page=await browser.newPage({viewport:{width:1365,height:1000}}),dialogs=[],errors=[];
  page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.accept();});page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
  await page.goto(origin);
  for(const width of [1366,1920]){
    await page.setViewportSize({width,height:1000});
    const layout=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
    assert.equal(layout.scroll,layout.viewport,`PC page must not overflow horizontally at ${width}px`);
  }
  await page.locator('#mobile-import-file').setInputFiles({name:'synthetic-f6.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload))});
  await page.waitForFunction(()=>document.getElementById('mobile-import-summary').textContent.includes('ST001.6'));
  assert.match(await page.locator('#mobile-import-summary').textContent(),/รอตรวจสอบหลักฐาน.*ST001\.6/);
  const missing=page.locator('input[data-unit-id="pending"][data-factor="6"]');assert.equal(await missing.isChecked(),false);assert.equal(await missing.isDisabled(),true);
  assert.equal(await page.locator('input[data-unit-id="provided"][data-factor="6"]').isChecked(),true);
  // Open only the disclosure panels which contain the import controls.
  await page.locator('#mobile-import-reviewer').evaluate(el=>{for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;});
  await page.locator('#mobile-import-reviewer').fill('ผู้ตรวจ UI จำลอง');await page.locator('#mobile-import-commit').click();
  await page.waitForFunction(()=>document.getElementById('mobile-import-status').textContent.includes('นำเข้าแทนที่สำเร็จ'));
  assert.match(await page.locator('#mobile-import-status').textContent(),/รอตรวจสอบหลักฐาน.*ST001\.6/);
  assert.ok(dialogs.some(s=>s.includes('ไม่มีการสำรองก่อนนำเข้า')));
  for(const id of ['pending','provided']){const unit=await (await fetch(origin+'/api/unit?id='+id)).json();assert.equal(unit.fieldPhotos.length,1);assert.equal(unit.fieldSurveySummary.latest.f6,'พาณิชยกรรม');}
  await page.locator('#units').selectOption('pending');
  await page.waitForFunction(()=>new URL(location.href).searchParams.get('unit')==='pending');
  const reviewNote=page.locator('#unit-factor-review-bar input[name="reason"]');
  await reviewNote.waitFor({state:'visible'});
  await reviewNote.fill('ร่างตรวจที่ยังไม่ได้บันทึก');
  assert.match(await page.evaluate(()=>sessionStorage.getItem('road_uc_review_draft_v1_pending') || ''),/ร่างตรวจที่ยังไม่ได้บันทึก/);
  await page.locator('#units').selectOption('provided');
  await page.locator('#units').selectOption('pending');
  await reviewNote.waitFor({state:'visible'});
  assert.equal(await reviewNote.inputValue(),'ร่างตรวจที่ยังไม่ได้บันทึก');
  await page.locator('#unit-factor-review-bar input[name="reviewer"]').fill('ผู้ตรวจ UI จำลอง');
  await page.locator('#uc-save-btn').click();
  await page.waitForFunction(()=>document.getElementById('uc-save-msg')?.textContent.includes('บันทึกแล้ว'));
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('road_uc_review_draft_v1_pending')),null);
  await page.evaluate(()=>{const panel=document.getElementById('team-progress-panel');if(panel)panel.open=true;});
  await page.locator('#team-refresh-btn').click();
  await page.waitForFunction(()=>document.getElementById('team-progress-summary')?.textContent.includes('หน่วยที่ดิน'));
  assert.match(await page.locator('#team-progress-summary').textContent(),/สำรวจแล้ว/);
  assert.ok(await page.locator('#team-officers-body tr').count() >= 1,'team panel must show an officer row');
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#units')?.value==='pending');
  assert.equal(await page.evaluate(()=>new URL(location.href).searchParams.get('unit')),'pending');
  await reviewNote.waitFor({state:'visible'});
  assert.equal(await reviewNote.inputValue(),'ร่างตรวจที่ยังไม่ได้บันทึก');
  await page.locator('#map-expand-toggle').click();
  await page.waitForFunction(()=>new URL(location.href).searchParams.get('expand')==='1');
  assert.ok(await page.evaluate(()=>document.body.classList.contains('map-expanded')));
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#units')?.value==='pending' && document.body.classList.contains('map-expanded'));
  assert.deepEqual(errors,[]);
  console.log('PASS: PC import preview, F6 warning, 1366/1920 layout, and review draft across unit switch/reload/save.');
} finally {if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
