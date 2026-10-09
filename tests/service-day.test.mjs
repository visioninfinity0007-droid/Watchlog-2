import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const code=readFileSync(new URL('../prototype/supabase/functions/watchlog-vision-worker/service-day.ts',import.meta.url),'utf8');
const stripped=stripTypeScriptTypes(code,{mode:'strip'});
const {serviceDayForCapturedAt}=await import('data:text/javascript;base64,'+Buffer.from(stripped).toString('base64'));
const schedule={open_time:'16:00:00',close_time:'04:00:00',overnight:true};
test('opening date identifies entire overnight period',()=>{
  for(const utc of ['2026-10-01T11:00:00Z','2026-10-01T18:59:00Z','2026-10-01T19:01:00Z','2026-10-01T22:59:59Z'])
    assert.equal(serviceDayForCapturedAt(utc,'Asia/Karachi',schedule),'2026-10-01',utc);
});
test('exclusive closing and pre-opening hours are out of scope',()=>{
  for(const utc of ['2026-10-01T10:59:00Z','2026-10-01T23:00:00Z','2026-10-02T10:59:59Z'])
    assert.equal(serviceDayForCapturedAt(utc,'Asia/Karachi',schedule),null,utc);
});
test('next day starts at 4PM and the 00:01 following it stays on that day',()=>{
  assert.equal(serviceDayForCapturedAt('2026-10-02T11:00:00Z','Asia/Karachi',schedule),'2026-10-02');
  assert.equal(serviceDayForCapturedAt('2026-10-02T19:01:00Z','Asia/Karachi',schedule),'2026-10-02');
});
test('ordinary day schedule excludes off-hours',()=>{
  const q={open_time:'09:00',close_time:'18:00',overnight:false};
  assert.equal(serviceDayForCapturedAt('2026-10-01T07:00:00Z','Asia/Karachi',q),'2026-10-01');
  assert.equal(serviceDayForCapturedAt('2026-10-01T14:00:00Z','Asia/Karachi',q),null);
});
test('no schedule preserves local calendar day, invalid timestamp excluded',()=>{
  assert.equal(serviceDayForCapturedAt('2026-10-01T20:00:00Z','Asia/Karachi',{}),'2026-10-02');
  assert.equal(serviceDayForCapturedAt('invalid','Asia/Karachi',schedule),null);
});