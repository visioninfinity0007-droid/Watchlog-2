import test from "node:test";
import assert from "node:assert/strict";
import {scopedFeatures,featureAvailability,featureCanActivate} from "../app/owner/camera-features.mjs";
const now=Date.parse("2026-12-07T10:00:00Z");
const grant={camera_id:"a",feature_key:"visitor_flow",enabled:true,effective:true,starts_at:"2026-12-06T10:00:00Z",ends_at:"2026-12-08T10:00:00Z"};
const scope={site_id:"site",managed:true,features:[grant]};
const state=(payload=scope,camera="a",key="visitor_flow",at=now)=>featureAvailability(payload,"site",camera,key,at);
test("requires an exact verified site and boolean management state",()=>{
 for(const x of [null,{}, {...scope,site_id:"foreign"}, {...scope,managed:null}, {...scope,features:null}]){assert.equal(scopedFeatures(x,"site"),null);assert.equal(state(x),"unknown");}
 assert.equal(state({...scope,managed:false}),"legacy");assert.equal(featureCanActivate("legacy"),true);
});
test("one paid feature cannot activate another camera or feature",()=>{
 assert.equal(state(),"included");assert.equal(state(scope,"b"),"not-included");assert.equal(state(scope,"a","vehicle_flow"),"not-included");
 assert.equal(featureCanActivate("not-included"),false);
});
test("date boundaries, disabled, invalid and unconfirmed grants are not available",()=>{
 assert.equal(state(scope,"a","visitor_flow",Date.parse(grant.ends_at)),"expired");
 assert.equal(state(scope,"a","visitor_flow",Date.parse(grant.starts_at)-1),"scheduled");
 for(const [patch,expected] of [[{enabled:false},"disabled"],[{starts_at:"invalid"},"unknown"],[{ends_at:grant.starts_at},"unknown"],[{effective:false},"unknown"]]){
 assert.equal(state({...scope,features:[{...grant,...patch}]}),expected);assert.equal(featureCanActivate(expected),false);}
});
