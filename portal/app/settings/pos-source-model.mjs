export const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const currency=v=>typeof v==="string"&&/^[A-Z]{3}$/.test(v);
const integer=(v,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const stamp=v=>typeof v==="string"&&/T.*(?:Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v));
export function validReceipt(r){
 if(r===null)return true;
 if(!r||!["source_complete","incomplete","page_limit"].includes(r.state)||!currency(r.currency)||!integer(r.pages,1,20)||!integer(r.revision,1)||!integer(r.source_revision,1)||!stamp(r.window_start)||!stamp(r.window_end)||Date.parse(r.window_end)<=Date.parse(r.window_start))return false;
 const values=[r.sale_records,r.refund_records,r.gross_sales_minor,r.refund_minor];
 if(r.state!=="source_complete")return values.every(v=>v===null);
 return values.every(v=>integer(v))&&r.sale_records+r.refund_records<=r.pages*200&&r.gross_sales_minor<=r.sale_records*1e12&&r.refund_minor<=r.refund_records*1e12;
}
export function validSource(s,site,date){
 return !!s&&s.schema==="pos-source-v1"&&s.site_id===site&&s.date===date&&typeof s.enabled==="boolean"&&typeof s.can_approve==="boolean"&&integer(s.source_revision)&&validReceipt(s.receipt)&&(s.source_revision===0?!s.enabled&&s.source_id===null&&s.currency===null:uuid(s.source_id)&&currency(s.currency));
}
export function validSupplement(s,site,date){
 return !!s&&s.schema==="pos-report-supplement-v1"&&s.site_id===site&&s.date===date&&(s.report_revision===null?s.receipt===null:integer(s.report_revision,1)&&validReceipt(s.receipt));
}
export function receiptLines(r){
 if(!validReceipt(r)||!r)return ["No verified source receipt for this date."];
 const lines=["Source receipt revision "+r.revision+"; approval revision "+r.source_revision+".","Operating window (UTC): "+new Date(r.window_start).toISOString()+" to "+new Date(r.window_end).toISOString()+"."];
 if(r.state!=="source_complete")return [...lines,"Source completeness not confirmed. Sales and refunds are unknown."];
 // Retain exact integer minor units across currencies; never assume 2 decimals.
 return [...lines,"Source records marked complete: "+r.sale_records+" sale records; "+r.refund_records+" refund records.","Gross sales: "+r.gross_sales_minor.toLocaleString("en-PK")+" "+r.currency+" minor units.","Refunds: "+r.refund_minor.toLocaleString("en-PK")+" "+r.currency+" minor units.","Source-reported amounts, not independently audited revenue."];
}
