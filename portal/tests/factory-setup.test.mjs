import test from "node:test";
import assert from "node:assert/strict";
import {factoryConfig,setupSteps} from "../app/settings/factory-setup.mjs";
const id="plant",date="2026-12-21";
const plant={id,site_type:"manufacturing",operations_runtime_enabled:false,cameras:[{id:"entry",rules:[]}]};
const config=p=>factoryConfig({sites:[p],can_manage:true},id);
const cal={site_id:id,schema:"business-calendar-v1",timezone:"Asia/Karachi",revision:0,effective_from:null,local_date:date,weekly:{},exceptions:{},can_edit:true};
const staff={site_id:id,date,source_revision:0,can_approve:false,can_record:false,source_enabled:false,attendance:{site_id:id,date,status:"not_confirmed",schema:"staff-attendance-report-v1"}};
test("no checklist on ambiguous, non-manager or unrelated site",()=>{
 for(const sites of [[plant,plant],[],[{...plant,site_id:"foreign"}],[{...plant,site_type:"office"}]])
   assert.equal(factoryConfig({sites,can_manage:true},id),null);
 assert.equal(factoryConfig({sites:[plant],can_manage:false},id),null);
 assert.deepEqual(setupSteps("other",config(plant),cal,staff),[]);
});
test("unapproved settings, unknown rules and future dates remain distinct",()=>{
 const steps=setupSteps(id,config(plant),cal,staff);
 assert.deepEqual(steps.map(r=>r.status),["Confirm hours","Owner approval","None enabled","Off"]);
 assert.equal(steps[1].href,"/people/?site=plant&date="+date+"#staff-source");
 const bad={...plant,cameras:[{id:"a",rules:[{id:"x",camera_id:"b",enabled:true}]}]};
 assert.equal(config(bad).enabled,null);
 assert.equal(config({...plant,cameras:[{id:"a",rules:[{id:"x",enabled:true},{id:"x",enabled:true}]}]}).enabled,null);
 assert.equal(setupSteps(id,config(plant),{...cal,revision:2,effective_from:"2026-12-22"},staff)[0].tone,"scheduled");
 assert.equal(setupSteps(id,config(plant),cal,{...staff,site_id:"other"})[1].tone,"unknown");
 assert.equal(setupSteps(id,config(plant),null,staff)[1].tone,"unknown");
});
test("enabled rules and source never imply activity or saved attendance",()=>{
 const cfg=config({...plant,cameras:[{id:"a",rules:[{id:"r",enabled:true}]}]});
 const rows=setupSteps(id,cfg,cal,{...staff,source_kind:"attendance_system",source_revision:1,valid_from:date,source_enabled:true});
 assert.deepEqual(rows.slice(1).map(r=>r.status),["Source approved","1 enabled","Off"]);
});
