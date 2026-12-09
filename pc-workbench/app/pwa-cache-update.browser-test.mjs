import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { chromium } from './.runtime/browser-tests/node_modules/playwright/index.mjs';

const deploy = new URL('../mobile-pwa-deploy/', import.meta.url);
const realIndex = readFileSync(new URL('index.html', deploy), 'utf8');
const realSw = readFileSync(new URL('sw.js', deploy), 'utf8');
const v123Sw = realSw.replaceAll('v124', 'v123');
assert.match(realSw, /road-mobile-survey-v124/);
assert.match(v123Sw, /road-mobile-survey-v123/);

let version = 'v123';
const pageHtml = () => `<!doctype html><html><head><meta charset="utf-8"><title>${version}</title></head><body data-version="${version}">${version}<script>navigator.serviceWorker.register('/sw.js')</script></body></html>`;

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  if (path === '/sw.js') {
    res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store', 'service-worker-allowed': '/' });
    return res.end(version === 'v124' ? realSw : v123Sw);
  }
  if (path === '/manifest.json') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end('{}');
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(pageHtml());
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

mkdirSync(new URL('./.runtime/', import.meta.url), { recursive: true });
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base);
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.ready);
  await page.evaluate(async () => {
    await caches.open('road-map-tiles-v1');
    await navigator.serviceWorker.ready;
  });
  const before = await page.evaluate(async () => ({ version: document.body.dataset.version, keys: await caches.keys() }));
  assert.equal(before.version, 'v123');
  assert.ok(before.keys.includes('road-mobile-survey-v123'), JSON.stringify(before.keys));
  assert.ok(before.keys.includes('road-map-tiles-v1'), JSON.stringify(before.keys));

  version = 'v124';
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) throw new Error('no registration');
    await registration.update();
  });
  // Close the old tab (the real update path for installed PWA) and reopen.
  await page.close();
  const nextPage = await context.newPage();
  await nextPage.goto(base);
  await nextPage.waitForFunction(async () => {
    const keys = await caches.keys();
    return document.body.dataset.version === 'v124' && keys.includes('road-mobile-survey-v124')
      && !keys.includes('road-mobile-survey-v123') && !keys.includes('road-map-tiles-v1');
  }, null, { timeout: 30000 });
  const after = await nextPage.evaluate(async () => ({ version: document.body.dataset.version, keys: await caches.keys(), controlled: Boolean(navigator.serviceWorker.controller) }));
  assert.equal(after.version, 'v124');
  assert.ok(after.controlled, 'page should be controlled by the new service worker');
  assert.ok(!after.keys.includes('road-mobile-survey-v123'), JSON.stringify(after.keys));
  assert.ok(!after.keys.includes('road-map-tiles-v1'), JSON.stringify(after.keys));
  assert.ok(after.keys.includes('road-mobile-survey-v124'), JSON.stringify(after.keys));
  console.log(JSON.stringify({ ok: true, before, after }, null, 2));
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
