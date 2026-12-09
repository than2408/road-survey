import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildMobileSurveyPack, buildMobileSurveyHtml } from './mobile-survey.mjs';

test('mobile pack carries navigation identity and geometry without PC factor answers', () => {
  const geometry = { type: 'Polygon', coordinates: [[[104, 15], [104.001, 15], [104.001, 15.001], [104, 15.001], [104, 15]]] };
  const pack = buildMobileSurveyPack({ units: [{
    id: 'unit-1', code: 'S1', name: 'ถนนทดสอบ', province_code: '34', branch_code: '34070000',
    geometry_version: 2, geometry, oldF2: 'เกษตรกรรม', sugF1: 'ถนนหลัก', f1Confirmed: 'ถนนรอง'
  }], meta: { province: '34', branch: '34070000' } });
  assert.equal(pack.schemaVersion, 2);
  assert.match(pack.packId, /^[0-9a-f-]{36}$/);
  assert.equal(pack.unitCount, 1);
  assert.equal(pack.units[0].gv, 2);
  assert.equal(pack.units[0].gh, createHash('sha256').update(JSON.stringify(geometry)).digest('hex'));
  assert.ok(pack.units[0].rs.length);
  for (const key of ['oldF2', 'sugF1', 'f1']) assert.equal(key in pack.units[0], false);
  const html = buildMobileSurveyHtml({ pack });
  assert.match(html, /เสร็จหน้างาน/);
  assert.doesNotMatch(html, /f1Confirmed/);
});

test('branch-only exports include province derived from eight-digit branch',()=>{
 const pack=buildMobileSurveyPack({units:[],meta:{branch:'34070000'}});
 assert.equal(pack.province,'34');
 assert.match(buildMobileSurveyHtml(),/id="pack-file-input" multiple/);
 assert.doesNotMatch(buildMobileSurveyHtml(),/เมื่อโหลดชุดใหม่ ระบบลบผลสำรวจ/);
});
