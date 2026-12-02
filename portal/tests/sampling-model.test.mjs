import {test} from "node:test";
import assert from "node:assert/strict";
import {samplingView} from "../app/admin/operations/sampling-model.mjs";
const fields=["capture_attempt","capture_bytes","capture_ms_total","capture_ms_max","spooled",
"returned_to_collector","unavailable","recorder_unavailable","spool_paused","delegated_to_server",
"optional_identical_omitted","optional_capture_budget_deferred"];
const now="2026-12-02T10:00:00Z";
const row=()=>({reported_at:now,state:"local_only",sampling:{schema:"sampling_window_v1",state:"local_only",age_s:5,duration_s:300,
  camera_fields:fields,camera_count:2,omitted_buckets:1,cameras:[["1",3,30000,300,100,0,3,0,0,0,0,0,0]],totals:{capture_attempt:3,returned_to_collector:3}}});
test("local capture metrics distinguish confirmed zero from missing",()=>{
  const v=samplingView(row(),now);
  assert.equal(v.state,"local_only");
  assert.equal(v.cameras[0].spooled,0);
  assert.equal(v.totals.spooled,null);
  assert.equal(v.omitted,1);
  assert.equal(v.cameras[0].label,"Channel 1");
});
test("stale and absent windows remain unknown",()=>{
  assert.equal(samplingView(row(),"2026-12-02T10:04:00Z").state,"stale");
  assert.equal(samplingView({state:"stale"},now).state,"stale");
  assert.equal(samplingView({},now).state,"unavailable");
});
test("malformed telemetry does not render arbitrary labels or numbers",()=>{
  const r=row();r.sampling.cameras[0][0]="private-camera-label";
  assert.equal(samplingView(r,now).cameras[0].label,"Camera bucket 1");
  r.sampling.cameras[0][1]=-1;
  assert.equal(samplingView(r,now).state,"unavailable");
  r.sampling.cameras[0][1]=1;r.sampling.omitted_buckets=0;
  assert.equal(samplingView(r,now).state,"unavailable");
});
