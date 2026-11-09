import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Saving Setup > Site details must only change what that form edits. wl_upsert_site_context
// keeps a field when it is null/absent, but an empty list REPLACES it — sending [] wiped
// HASCO-style entrance/reception/management/critical camera roles on every save.
const src=readFileSync(new URL('../portal/app/setup/site-details.js',import.meta.url),'utf8');
const call=src.slice(src.indexOf('rpc("wl_upsert_site_context"'));
const args=call.slice(0,call.indexOf('});')+3);

test('site details save sends only the fields the form edits',()=>{
 for(const p of ['p_site_id','p_site_type','p_open_time','p_close_time','p_overnight','p_working_days'])assert.ok(args.includes(p),p);
});
test('site details save never sends camera roles or other settings',()=>{
 for(const p of ['p_entrance_camera_ids','p_reception_camera_ids','p_management_camera_ids','p_critical_camera_ids','p_restricted_purposes','p_reporting_prefs','p_notification_prefs'])assert.equal(args.includes(p),false,p);
});
