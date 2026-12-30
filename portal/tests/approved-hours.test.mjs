import test from "node:test";
import assert from "node:assert/strict";
import {approvedHours} from "../app/people/approved-hours.mjs";
const data={schema:"business-day-v2",date:"2025-02-01",source:"approved_calendar",timezone:"Asia/Karachi",site_id:"a",state:"scheduled",windows:[{from:"2025-02-01T03:00:00Z",to:"2025-02-01T16:00:00Z"}]};
const hours=patch=>approvedHours({...data,...patch},"a",data.date);
test("site clock, exceptions and closed dates",()=>{
 assert.equal(hours({}),"08:00–21:00");
 assert.equal(hours({state:"closed",windows:[]}),"Closed");
 assert.equal(hours({windows:[...data.windows,{from:"2025-02-01T17:00Z",to:"2025-02-01T20:00Z"}]}),"08:00–21:00, 22:00–01:00 (+1)");
});
test("reject mismatched and incomplete work windows",()=>{
 for(const patch of [{site_id:"b"},{date:"2025-02-02"},{timezone:"bad"},{windows:[]},{windows:[null]},{windows:[...data.windows,...data.windows]},{source:"draft"}])assert.equal(hours(patch),null);
});
