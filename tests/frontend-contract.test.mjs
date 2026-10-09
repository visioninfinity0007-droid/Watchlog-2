import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
let ts=null; try{ts=require('typescript')}catch{}
// JSX parse is optional without a local TypeScript dependency; the portal build is the mandatory parser gate.
const path=new URL('../portal/app/home/restaurant-intelligence-v4.js',import.meta.url);
const src=readFileSync(path,'utf8');
test('new JSX parses without syntax errors',{skip:!ts},()=>{
 const v=ts.transpileModule(src,{fileName:'restaurant-intelligence-v4.jsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.deepEqual((v.diagnostics||[]).map(d=>d.messageText),[]);
});
test('non-functional party, confidence, camera selectors are removed',()=>{
 for(const phrase of ['<label>Party size','<label>Evidence<select','<label>Camera<select','setParty(','setConfidence(','setCamera('])assert.equal(src.includes(phrase),false,phrase);
});
test('camera-specific incident evidence is not falsely filtered by unavailable metadata',()=>{
 assert.match(src,/safeThemes=themes\.filter\(x=>cleanCaseFilter\(x,category,'all'\)\)/);
 assert.match(src,/Camera-specific security filtering is unavailable/);
});
test('monthly chart only claims the most recently reviewed day',()=>{
 assert.match(src,/const samples=safeRelativeDemand\(detail\)/);
 assert.match(src,/not a multi-day customer total/);
 assert.match(src,/Latest reviewed day, not a monthly customer total/);
});
test('missing report dates exist in the selected period and are not false zeros',()=>{
 assert.match(src,/function PeriodReportCalendar/);
 assert.match(src,/className="missing"/);
 assert.match(src,/missing reports do not establish missing CCTV coverage/i);
});
test('unknown demand periods are inspectable by pointer and keyboard',()=>{
 assert.doesNotMatch(src,/disabled=\{x\.unknown\}/);
 assert.match(src,/onFocus=\{\(\)=>onPick\(i\)\}/);
});