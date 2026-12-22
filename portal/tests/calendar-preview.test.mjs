import test from "node:test";
import assert from "node:assert/strict";
import {validCalendar,validWindows,weekPreview} from "../app/settings/calendar-model.mjs";
const d={schema:"business-calendar-v1",site_id:"plant",local_date:"2026-12-20",timezone:"Asia/Karachi",can_edit:false,revision:0,effective_from:null,weekly:{},exceptions:{}};
const early={start:60,end:600},night={start:1320,end:1560};
test("calendar rejects mismatched scope, revision and bad dates",()=>{
 assert.ok(validCalendar(d,"plant"));
 assert.ok(!validCalendar(d,"other"));
 for(const patch of [{revision:1},{can_edit:"true"},{weekly:{8:[]}},{local_date:"2026-02-30"},{exceptions:{"2026-02-29":[]}}])
  assert.ok(!validCalendar({...d,...patch},"plant"));
 assert.ok(validCalendar({...d,revision:3,effective_from:"2026-12-22",weekly:{1:[early,night]},exceptions:{"2027-01-01":[]}},"plant"));
});
test("shift limits and overlaps mirror calendar validation",()=>{
 assert.ok(validWindows([early,night]));
 for(const xs of [[night,early],[early,early],[{start:1440,end:1441}],[{start:-1,end:2}],[{start:0,end:1441}],[{start:0,end:0}],[{...early,label:"a".repeat(61)}],Array.from({length:13},(_,i)=>({start:i,end:i+1}))])
   assert.ok(!validWindows(xs));
 assert.equal(weekPreview({7:[night],1:[early]})[6].error,"Overlaps Monday");
 assert.equal(weekPreview({7:[night],1:[{...early,start:120}]})[6].error,null);
 assert.equal(weekPreview({1:[night,early]})[0].items[0].start,60);
});
