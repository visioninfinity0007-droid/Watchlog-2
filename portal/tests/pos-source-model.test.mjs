import test from "node:test";
import assert from "node:assert/strict";
import {validReceipt,validSource,validSupplement,receiptLines} from "../app/settings/pos-source-model.mjs";
const site="site",date="2026-12-07",source="77777777-7777-4777-8777-777777777777";
const row={state:"source_complete",source_revision:1,revision:2,currency:"PKR",pages:1,sale_records:2,refund_records:1,gross_sales_minor:12345,refund_minor:500,window_start:"2026-12-07T00:00:00Z",window_end:"2026-12-07T23:00:00Z"};
test("financial values preserve exact minor units; unknown stays unknown",()=>{
 assert.ok(receiptLines(row).includes("Gross sales: 12,345 PKR minor units."));
 const unknown={...row,state:"incomplete",sale_records:null,refund_records:null,gross_sales_minor:null,refund_minor:null};
 assert.ok(validReceipt(unknown));assert.ok(receiptLines(unknown).some(x=>x.includes("unknown")));
 for(const r of [{...row,state:"incomplete"},{...row,gross_sales_minor:-1},{...row,pages:0},{...row,sale_records:201},{...row,window_end:row.window_start}])assert.equal(validReceipt(r),false);
});
test("source and private report validation reject foreign scope and bad revisions",()=>{
 const s={schema:"pos-source-v1",site_id:site,date,enabled:true,can_approve:true,source_id:source,currency:"PKR",source_revision:1,receipt:row};
 assert.ok(validSource(s,site,date));assert.equal(validSource(s,"foreign",date),false);assert.equal(validSource({...s,source_revision:0},site,date),false);
 const p={schema:"pos-report-supplement-v1",site_id:site,date,report_revision:2,receipt:row};
 assert.ok(validSupplement(p,site,date));assert.equal(validSupplement({...p,report_revision:null},site,date),false);assert.equal(validSupplement(p,site,"2026-12-06"),false);
});
