import test from 'node:test';
import assert from 'node:assert/strict';
import { createFieldBundleTools } from './field-bundle.mjs';
const tools=createFieldBundleTools();
test('binary photo handling preserves original bytes and rejects unsupported or oversized files',async()=>{
  const bytes=new Uint8Array(5*1024*1024).fill(173);bytes.set([255,216,255]);
  const blob=new Blob([bytes],{type:'image/jpeg'});
  assert.equal(await tools.imageType(blob),'image/jpeg');
  const archive=await tools.zip([{path:'survey.json',blob:new Blob(['{}'])},{path:'photos/ต้นฉบับ.jpg',blob}]);
  const entries=await tools.unzip(archive),restored=await entries.get('photos/ต้นฉบับ.jpg').verify();
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()),bytes);
  assert.equal(await tools.sha(restored),await tools.sha(blob));
  await assert.rejects(tools.imageType(new Blob([new Uint8Array(26*1024*1024)])),/25 MB/);
  await assert.rejects(tools.imageType(new Blob(['heic content'])),/JPEG/);
});
