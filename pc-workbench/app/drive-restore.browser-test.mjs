import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMobileSurveyHtml, buildMobileSurveyPack } from './mobile-survey.mjs';
import { chromium, webkit, devices } from './.runtime/browser-tests/node_modules/playwright/index.mjs';

const pack=buildMobileSurveyPack({units:[{id:'u1',code:'ST001',name:'ถนนทดสอบ',province_code:'34',branch_code:'34070000',geometry_version:1,
  geometry:{type:'Polygon',coordinates:[[[104.85,15.2],[104.851,15.2],[104.851,15.201],[104.85,15.201],[104.85,15.2]]]}}],meta:{province:'34',branch:'34070000'}});
const oldSurvey={unitId:'u1',geometryVersion:1,geometryHash:pack.units[0].gh,note:'old',updatedAt:'2026-12-01T00:00:00Z'};
const newSurvey={...oldSurvey,note:'new',updatedAt:'2026-12-02T00:00:00Z'};
const html=buildMobileSurveyHtml({pack,isPwaRoute:false}).replace('  function gdriveRestoreSummary(',
  "  window.__qaRestoreDrive = function(data) { gdriveToken='qa-token'; gdriveTokenExp=Date.now()+3600000; gdriveAccountId='qa-account'; return restoreGdriveAtomically(data,'branch','qa-file'); };\n  function gdriveRestoreSummary(");
assert.match(html,/window\.__qaRestoreDrive/);
const server=createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});res.end(html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;

try {
  for(const target of [{name:'android-chromium',engine:chromium,device:devices['Pixel 7'],launch:{executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'}},
    {name:'ios-webkit',engine:webkit,device:devices['iPhone 13'],launch:{}}]) {
    await test('Drive staged restore preserves old data on missing image and commits all on '+target.name,async()=>{
      const browser=target.name==='ios-webkit'?null:await target.engine.launch({headless:true,...target.launch});
      let context;
      try {
        context=browser?await browser.newContext({...target.device,serviceWorkers:'block'}):
          await target.engine.launchPersistentContext(await mkdtemp(join(tmpdir(),'drive-restore-webkit-')),{headless:true,...target.device,serviceWorkers:'block'});
        await context.addInitScript(({oldSurvey})=>{if(!sessionStorage.getItem('qa-seeded')){localStorage.setItem('road_mobile_surveys_v1_34_34070000',JSON.stringify({u1:oldSurvey}));sessionStorage.setItem('qa-seeded','1');}},{oldSurvey});
        const page=await context.newPage();page.on('dialog',dialog=>dialog.accept());
        let filesAvailable=false, mediaBytes;
        await page.route('**/*',async route=>{
          const url=new URL(route.request().url());
          if(url.origin===origin) return route.continue();
          if(url.hostname==='www.googleapis.com' && url.pathname.startsWith('/drive/v3/files')) {
            if(url.searchParams.has('q')) {
              const q=url.searchParams.get('q');
              const files=q.includes("'branch' in parents")?[{id:'photos',name:'photos',mimeType:'application/vnd.google-apps.folder'}]:
                q.includes("'photos' in parents") && filesAvailable?[{id:'second',name:'second.png',mimeType:'image/png'}]:[];
              return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({files})});
            }
            if(url.pathname.endsWith('/second') && filesAvailable) return route.fulfill({status:200,contentType:'image/png',body:mediaBytes});
            return route.fulfill({status:404,body:'missing'});
          }
          return route.abort();
        });
        await page.goto(origin+'/');
        const bytes=await page.evaluate(async()=>{const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;canvas.getContext('2d').fillRect(0,0,8,8);return Array.from(new Uint8Array(await (await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))).arrayBuffer()));});
        mediaBytes=Buffer.from(bytes);
        const hash=createHash('sha256').update(mediaBytes).digest('hex');
        const photo=name=>({id:name,unitId:'u1',branch:pack.branch,filename:name+'.png',bytes:mediaBytes.length,mime:'image/png',originalSha256:hash,geometryVersion:1,geometryHash:pack.units[0].gh});
        const data={format:'mobile-survey-backup-v1',branch:pack.branch,surveys:{u1:newSurvey},photoMetadata:[photo('first'),photo('second')]};
        await page.evaluate(async({bytes,hash,pack})=>{
          const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('road_mobile_photos_v1',2);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
          const blob=new Blob([Uint8Array.from(bytes)],{type:'image/png'});
          await new Promise((resolve,reject)=>{const tx=db.transaction(['photos','originals'],'readwrite');
            tx.objectStore('photos').put({id:'first',unitId:'u1',branch:pack.branch,filename:'first.png',bytes:blob.size,mime:'image/png',originalSha256:hash,geometryVersion:0,geometryHash:'stale'});
            tx.objectStore('originals').put({id:'first',blob});tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});db.close();
        },{bytes,hash,pack});
        await assert.rejects(page.evaluate(data=>window.__qaRestoreDrive(data),data),/ขาดหรือ hash ไม่ตรง/);
        const inspect=()=>page.evaluate(async()=>{const db=await new Promise(resolve=>{const r=indexedDB.open('road_mobile_photos_v1',2);r.onsuccess=()=>resolve(r.result);});
          const read=store=>new Promise(resolve=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);});
          const photos=await read('photos'),originals=await read('originals');db.close();
          return {survey:JSON.parse(localStorage.getItem('road_mobile_surveys_v1_34_34070000')).u1.note,photos:photos.map(x=>({id:x.id,gv:x.geometryVersion})),originals:originals.map(x=>x.id)};});
        assert.deepEqual(await inspect(),{survey:'old',photos:[{id:'first',gv:0}],originals:['first']});
        filesAvailable=true;
        const result=await page.evaluate(data=>window.__qaRestoreDrive(data),data);
        assert.equal(result.restored,2);
        assert.deepEqual(await inspect(),{survey:'new',photos:[{id:'first',gv:1},{id:'second',gv:1}],originals:['first','second']});
        await page.reload();
        assert.deepEqual(await inspect(),{survey:'new',photos:[{id:'first',gv:1},{id:'second',gv:1}],originals:['first','second']});
      } finally {if(context)await context.close();if(browser)await browser.close();}
    });
  }
} finally {await new Promise(resolve=>server.close(resolve));}
