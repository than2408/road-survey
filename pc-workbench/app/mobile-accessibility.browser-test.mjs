import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from './.runtime/browser-tests/node_modules/playwright/index.mjs';
import { buildMobileSurveyHtml, buildMobileSurveyPack } from './mobile-survey.mjs';

const html=buildMobileSurveyHtml({pack:null,isPwaRoute:false});
const pack=buildMobileSurveyPack({units:[{id:'u1',code:'ST001',name:'ถนนทดสอบ',province_code:'34',branch_code:'34070000',geometry_version:1,
  geometry:{type:'Polygon',coordinates:[[[104.85,15.2],[104.851,15.2],[104.851,15.201],[104.85,15.201],[104.85,15.2]]]}}],meta:{province:'34',branch:'34070000'}});
const loadedHtml=buildMobileSurveyHtml({pack,isPwaRoute:false});
const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html;charset=utf-8'});res.end(req.url==='/loaded'?loadedHtml:html);});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  for(const mode of ['blank','loaded']) for(const [width,height] of [[320,568],[390,844],[430,932],[768,1024],[1024,768]]) {
    await test(`mobile ${mode} main actions fit and reach 44px at ${width}x${height}`,async()=>{
      const page=await browser.newPage({viewport:{width,height}});
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}/${mode}`);
        const result=await page.evaluate(()=>({
          viewport:document.documentElement.clientWidth,
          scroll:document.documentElement.scrollWidth,
          targets:[...document.querySelectorAll('#btn-gdrive-connect,#btn-gdrive-restore,#btn-backup-dl,#btn-backup-share,#btn-restore-json,#btn-restore-photos,#btn-clear-mobile,.filter-tabs .tab-btn,.list-kind-tabs .tab-btn,#btn-disc-passby,#btn-disc-new,#btn-disc-list-toggle')]
            .filter(el=>el.offsetParent!==null)
            .map(el=>({name:el.id || el.textContent.trim(),height:el.getBoundingClientRect().height}))
        }));
        assert.equal(result.scroll,result.viewport,'page must not scroll horizontally');
        assert.ok(result.targets.length>=6,'main actions should be measurable');
        assert.deepEqual(result.targets.filter(x=>x.height<44),[],'main actions must have 44px touch targets');
      } finally {await page.close();}
    });
  }
} finally {
  if(browser)await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
