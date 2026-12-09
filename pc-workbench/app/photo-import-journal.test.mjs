import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,writeFile,mkdir,readdir,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomUUID,createHash } from 'node:crypto';
import { createPhotoJournal,recoverPhotoJournals } from './photo-import-journal.mjs';

test('actual process termination after publishing a photo can be recovered and retried without duplicate-name failure',async()=>{
  const root=await mkdtemp(join(tmpdir(),'photo-crash-')),journal=join(root,'journal'),photos=join(root,'photos');
  try{
    const script=`import {createPhotoJournal} from ${JSON.stringify(new URL('./photo-import-journal.mjs',import.meta.url).href)};const j=await createPhotoJournal(process.argv[1],process.argv[2]);await j.write('ST001/full-original.jpg',Buffer.from('exact original bytes'));process.kill(process.pid,'SIGKILL');`;
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,journal,photos],{windowsHide:true,timeout:10000});
    assert.notEqual(child.status,0);assert.equal(child.error,undefined);
    const first=await recoverPhotoJournals(journal,photos,()=>false);assert.equal(first.pending,1);
    const retry=await createPhotoJournal(journal,photos);
    assert.equal((await retry.write('ST001/full-original.jpg',Buffer.from('exact original bytes'))).reused,true);
    await retry.rollback(()=>false);
    assert.equal(await readFile(join(photos,'ST001/full-original.jpg'),'utf8'),'exact original bytes','rollback must preserve files adopted from a crashed job');
    assert.equal((await recoverPhotoJournals(journal,photos,()=>true)).pending,0);
    assert.equal((await readdir(journal)).length,0);
  }finally{await rm(root,{recursive:true,force:true});}
});

test('partial temporary files are cleaned; complete unrelated files are never removed or overwritten',async()=>{
  const root=await mkdtemp(join(tmpdir(),'photo-partial-')),journal=join(root,'journal'),photos=join(root,'photos');
  try{
    await mkdir(journal);await mkdir(photos);const id=randomUUID(),name=id+'-0.tmp';
    await writeFile(join(journal,name),'partial');
    await writeFile(join(journal,id+'.json'),JSON.stringify({entries:[{relative:'new.jpg',hash:createHash('sha256').update('complete').digest('hex'),tempName:name}]}));
    await writeFile(join(photos,'unrelated.jpg'),'existing');
    assert.equal((await recoverPhotoJournals(journal,photos,()=>false)).pending,0);
    assert.deepEqual(await readdir(journal),[]);
    const j=await createPhotoJournal(journal,photos);
    await assert.rejects(j.write('unrelated.jpg',Buffer.from('different')),e=>e.code==='EEXIST');
    await j.write('new.jpg',Buffer.from('new original'));
    await j.rollback(()=>false);
    assert.deepEqual(await readdir(photos),['unrelated.jpg']);
    assert.equal(await readFile(join(photos,'unrelated.jpg'),'utf8'),'existing');
  }finally{await rm(root,{recursive:true,force:true});}
});
