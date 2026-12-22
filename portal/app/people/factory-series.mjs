// A bucket is a count of grouped observations. Never sum across hours.
export function hourlySeries(payload,site,date){
 const scoped=r=>r&&typeof r==="object"&&(!Object.hasOwn(r,"site_id")||r.site_id===site)&&
   (!r.site?.id||r.site.id===site)&&(!Object.hasOwn(r,"date")||r.date===date);
 if(!site||!date||!scoped(payload)||payload.date!==date||!Array.isArray(payload.hours)||payload.hours.length>24)return null;
 const values=Array(24).fill(null);
 for(const row of payload.hours){
   if(!scoped(row)||!Number.isInteger(row.hour)||row.hour<0||row.hour>23||
      !Number.isSafeInteger(row.visitors)||row.visitors<0||values[row.hour]!==null)return null;
   values[row.hour]=row.visitors;
 }
 return values;
}
export function dailyBars(days){
 return days.map(d=>({date:d.date,
   visits:d.reviewed&&Number.isSafeInteger(d.entries)&&d.entries>=0?d.entries:null,
   attendance:d.reconciled&&Number.isSafeInteger(d.present)&&Number.isSafeInteger(d.scheduled)&&
     d.scheduled>0&&d.present>=0&&d.present<=d.scheduled?Math.round(100*d.present/d.scheduled):null
 })).reverse();
}
