import test from "node:test";
import assert from "node:assert/strict";
import {savedReviewExplanation,roomReviewExplanation,configuredMetricStatus} from "../app/owner/review-availability.mjs";
test("full capture is not interpretation: missing Dec 7 shape",()=>{
 const p={business_measurements:{measurements:[],coverage:{known:true,coverage_ratio:1}},review_completeness:{schema:"review-completeness-v1",status:"provisional",expected_hours:11,saved_hours:0,qualified_hours:0,expected_quarter_hours:44,complete_quarter_hours:0}};
 const lines=savedReviewExplanation(p).join(" ");
 assert.match(lines,/0 of 11 operating hours/);assert.match(lines,/0 of 44 operating quarter-hours/);assert.match(lines,/not whether business observations were completed/);
 p.review_completeness.saved_hours=99;assert.doesNotMatch(savedReviewExplanation(p).join(" "),/99 of 11/);
});
test("room diagnosis distinguishes no elapsed hour, no camera, no review and no confirmed room count",()=>{
 const d={window:{state:"scheduled"},availability:{schema:"room-review-availability-v1",expected_hours:2,saved_hours:0,qualified_room_hours:0,eligible_cameras:5,generic_role_cameras:5,configured_metrics:[{key:"people_entered",label:"Entry movements"}]}};
 assert.match(roomReviewExplanation(d),/No saved hourly/);
 assert.equal(configuredMetricStatus(d)[0].confirmed,false);
 d.availability.saved_hours=1;assert.match(roomReviewExplanation(d),/none contain a confirmed room count/);
 d.availability.expected_hours=0;d.availability.saved_hours=0;assert.match(roomReviewExplanation(d),/No full operating hour/);
 d.availability.expected_hours=2;d.availability.eligible_cameras=0;d.availability.generic_role_cameras=0;assert.match(roomReviewExplanation(d),/No configured camera/);
});


test("strict hourly source explains frozen lineage, excluded hours and configured gaps",()=>{
 const p={business_measurements:{measurements:[]},review_completeness:{schema:"review-completeness-v1",status:"provisional",source_basis:"saved_interval_hours",source_available:true,expected_hours:11,saved_hours:1,qualified_hours:0,expected_quarter_hours:44,complete_quarter_hours:0,saved_quarter_hours:4,other_saved_hours_excluded:1,configured_metrics:[{key:"people_entered",label:"Entry movements",status:"not_confirmed"},{key:"people_left",label:"Exit movements",status:"not_confirmed"}]}};
 let text=savedReviewExplanation(p).join(" ");
 assert.match(text,/saved hourly results only/);assert.match(text,/4 of 44 operating quarter-hours are represented/);assert.match(text,/1 independently saved hours were excluded/);assert.match(text,/Entry movements; Exit movements/);
 p.review_completeness.saved_quarter_hours=99;p.review_completeness.other_saved_hours_excluded=100;
 text=savedReviewExplanation(p).join(" ");assert.doesNotMatch(text,/99 of 44|100 independently/);
});
