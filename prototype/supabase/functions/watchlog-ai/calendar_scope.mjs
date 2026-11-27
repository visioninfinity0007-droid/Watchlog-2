// Pure calendar scope contracts. Never infer a zero or a date from an invalid payload.
export function selectedBusinessDates(payload,siteId,days,endDate){
 if(![1,7,30].includes(days)||payload?.schema!=="business-dates-v2"||String(payload.site_id)!==String(siteId)||payload.schedule_configured!==true||!Array.isArray(payload.days)||payload.days.length>days)return null;
 const dates=payload.days.map(d=>d?.state==="scheduled"&&d.complete===true&&typeof d.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d.date)&&(!endDate||d.date<=endDate)?d.date:null);
 if(dates.some(d=>d===null)||dates.some((d,i)=>i>0&&d<=dates[i-1]))return null;
 return dates;
}

export function monitoringDay(wrapped,siteId,date){
 const d=wrapped?.ok===true?wrapped.data:null,c=d?.coverage;
 const valid=d?.schema==="business-day-monitoring-v2"&&String(d.site_id)===String(siteId)&&d.business_date===date&&c?.known===true&&["camera_time","wall_time"].includes(c.coverage_basis)&&typeof c.coverage_ratio==="number"&&Number.isFinite(c.coverage_ratio)&&c.coverage_ratio>=0&&c.coverage_ratio<=1;
 return {business_date:date,monitored_pct:valid?Math.round(c.coverage_ratio*10000)/100:null,coverage_basis:valid?c.coverage_basis:null,fully_monitored:valid&&typeof d.fully_monitored==="boolean"&&(!d.fully_monitored||c.coverage_ratio===1)?d.fully_monitored:null};
}

export function summarizeBusinessCoverage(days,daily){
 const known=daily.filter(d=>d.monitored_pct!==null);
 const basis=known.length>0&&known.every(d=>d.coverage_basis===known[0].coverage_basis)?known[0].coverage_basis:null;
 return {days,selected_days:daily.length,known_days:known.length,daily,days_with_monitoring:known.length?known.filter(d=>d.monitored_pct>0).length:null,coverage_basis:basis,avg_monitored_pct:basis?Math.round(100*known.reduce((n,d)=>n+d.monitored_pct,0)/known.length)/100:null,meaning:"Monitoring only; the average describes verified daily coverage ratios with a common measurement basis, not activity, staffing or business outcomes. Unknown dates are not zero."};
}

export function peopleCalendarScope(prompt,today,calendarYesterday,completedDate,namedDay,serviceDayIntent){
 const day=namedDay||(serviceDayIntent?completedDate:(/\byesterday\b/i.test(prompt)?calendarYesterday:today));
 if(!day)return null;
 const explicitDay=Boolean(namedDay||serviceDayIntent||/\b(today|yesterday)\b/i.test(prompt));
 return {calendar_date:day,explicit_day:explicitDay,basis:"site_local_calendar_date_sightings_not_operating_window"};
}
