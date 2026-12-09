import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from './.runtime/browser-tests/node_modules/playwright/index.mjs';
import { buildMobileSurveyHtml, buildMobileSurveyPack } from './mobile-survey.mjs';

const pack = buildMobileSurveyPack({
  units: [{
    id: 'u-refresh', code: 'ST777', name: 'ถนนทดสอบรีเฟรช', province_code: '34', branch_code: '34010000', geometry_version: 1,
    geometry: { type: 'Polygon', coordinates: [[[104.85, 15.2], [104.851, 15.2], [104.851, 15.201], [104.85, 15.201], [104.85, 15.2]]] }
  }],
  meta: { province: '34', branch: '34010000' }
});
const html = buildMobileSurveyHtml({ pack, isPwaRoute: false });
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('dialog', async dialog => { await dialog.accept(); });
  await page.goto(base);
  await page.locator('[data-tab="all"]').click();
  await page.locator('button.unit-item[data-uid="u-refresh"]').click();
  await page.waitForFunction(() => document.querySelector('#view-form')?.hidden === false);
  assert.match(await page.evaluate(() => location.search), /\?unit=u-refresh/);
  assert.match(await page.locator('#f-code').textContent(), /ST777/);
  const surveyKey = 'road_mobile_surveys_v1_34_34010000';
  const stored = () => page.evaluate(key => {
    try { return JSON.parse(localStorage.getItem(key) || '{}')['u-refresh'] || null; } catch (e) { return null; }
  }, surveyKey);
  assert.equal(await stored(), null, 'opening a unit without edits must not create a draft');

  await page.reload();
  await page.waitForFunction(() => document.querySelector('#view-form')?.hidden === false && location.search.includes('unit=u-refresh'));
  assert.match(await page.locator('#f-code').textContent(), /ST777/, 'reload must restore the same unit form');

  await page.locator('#btn-back').click();
  await page.waitForFunction(() => document.querySelector('#view-list')?.hidden === false && !location.search.includes('unit='));
  assert.equal(await page.evaluate(() => new URLSearchParams(location.search).has('unit')), false);
  assert.equal(await stored(), null, 'back without edits must not save a draft');

  await page.locator('[data-tab="all"]').click();
  await page.locator('button.unit-item[data-uid="u-refresh"]').click();
  await page.locator('#in-note').fill('บันทึกอัตโนมัติเมื่อแก้ข้อมูล');
  await page.locator('#btn-back').click();
  await page.waitForFunction(() => document.querySelector('#view-list')?.hidden === false);
  assert.equal((await stored())?.note, 'บันทึกอัตโนมัติเมื่อแก้ข้อมูล', 'edited form must auto-save a draft on back');
  console.log('PASS: mobile unit form survives reload, untouched back does not save, edited back auto-saves a draft.');
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
