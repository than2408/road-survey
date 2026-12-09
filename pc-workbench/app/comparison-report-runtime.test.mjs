import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildComparisonReportHtml} from './comparison-report.mjs';
function boot(rows) {
 const elements=new Map(),events=new Map();let panel=null;
 const el=id=>{if(!elements.has(id))elements.set(id,{value:'',textContent:'',innerHTML:'',hidden:false,listeners:{},addEventListener(t,f){this.listeners[t]=f;},classList:{toggle(){}},setAttribute(){}});return elements.get(id);};
 const document={getElementById:el,querySelector:()=>panel,querySelectorAll:s=>s==='[data-review-form]'&&panel?[panel]:[],addEventListener(){}};
 const window={addEventListener:(t,f)=>events.set(t,f),print(){events.get('beforeprint')();}};
 const html=buildComparisonReportHtml({rows});
 const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 const ctx=vm.createContext({document,window,console,localStorage:{getItem:()=>null}});
 vm.runInContext(script,ctx);
 return {el,events,ctx,setPanel:p=>{panel=p;}};
}
const rows=Array.from({length:151},(_,i)=>({unit_id:'u'+i,code:'ST'+String(150-i).padStart(3,'0'),name:'ถนนทดสอบ '+i}));
test('print renders every filtered row and restores display limit after printing or cancel',()=>{
 const rt=boot(rows);assert.match(rt.el('showing-label').textContent,/120.*151/);
 rt.el('btn-print-report').listeners.click();assert.match(rt.el('showing-label').textContent,/151.*151/);
 rt.events.get('afterprint')();assert.match(rt.el('showing-label').textContent,/120.*151/);
 rt.el('q-box').value='ST001';rt.el('q-box').listeners.input();rt.events.get('beforeprint')();assert.match(rt.el('showing-label').textContent,/1 จาก 1/);
 rt.events.get('afterprint')();
});
test('sort and empty search execute in generated report',()=>{
 const rt=boot(rows);rt.el('sort-order').value='code';rt.el('sort-order').listeners.change();
 assert.ok(rt.el('rows-body').innerHTML.indexOf('>ST000<')<rt.el('rows-body').innerHTML.indexOf('>ST001<'));
 rt.el('q-box').value='no-such-road';rt.el('q-box').listeners.input();assert.match(rt.el('rows-body').innerHTML,/ไม่พบรายการ/);
});
test('review draft survives rerender and accessible names are assigned to controls',()=>{
 const rt=boot(rows);const field={name:'f5RowM',value:'12.3',setAttribute(k,v){this[k]=v;}};
 const panel={dataset:{reviewForm:'u1'},querySelectorAll:()=>[field]};
 rt.setPanel(panel);vm.runInContext('captureReviewDraft()',rt.ctx);
 field.value='';vm.runInContext('restoreReviewDraft()',rt.ctx);
 assert.equal(field.value,'12.3');assert.match(field['aria-label'],/เขตทาง.*เมตร/);
});
