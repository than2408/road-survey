import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbench } from './server.mjs';
import { driveFileIdFromUrl, driveDownloadUrl } from './gdrive-link.mjs';

test('Google Drive links resolve to a file id only for supported hosts', () => {
  assert.equal(driveFileIdFromUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(driveFileIdFromUrl('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(driveFileIdFromUrl('https://docs.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.throws(() => driveFileIdFromUrl('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'), /โฟลเดอร์/);
  assert.throws(() => driveFileIdFromUrl('https://example.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz'), /drive\.google\.com/);
  assert.throws(() => driveFileIdFromUrl('not a url'), /ไม่ถูกต้อง/);
  assert.match(driveDownloadUrl('1AbCdEfGhIjKlMnOpQrStUvWxYz'), /drive\.usercontent\.google\.com\/download/);
});

test('PC Drive proxy fetches a public ZIP and rejects a private HTML page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gdrive-proxy-'));
  const server = await createWorkbench({ initialCatalog: null, database: join(dir, 'test.sqlite') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const realFetch = globalThis.fetch;
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5]);
  let mode = 'zip';
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://drive.usercontent.google.com/')) return realFetch(url, options);
    const body = mode === 'zip' ? zip : Buffer.from('<!doctype html><title>Sign in</title>accounts.google', 'utf8');
    return {
      ok: true, status: 200,
      url: 'https://drive.usercontent.google.com/download',
      headers: new Headers({ 'content-type': mode === 'zip' ? 'application/zip' : 'text/html', 'content-length': String(body.length), 'content-disposition': 'attachment; filename="part-001.zip"' }),
      arrayBuffer: async () => body
    };
  };
  try {
    const response = await realFetch(origin + '/api/gdrive/fetch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view' })
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.match(decodeURIComponent(response.headers.get('x-file-name')), /part-001\.zip/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), zip);
    mode = 'html';
    const denied = await realFetch(origin + '/api/gdrive/fetch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view' })
    });
    assert.equal(denied.status, 400);
    assert.match((await denied.json()).error, /สาธารณะ|ZIP/);
  } finally {
    globalThis.fetch = realFetch;
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
