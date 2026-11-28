// An explicit saved report date is an exact, authorized RPC scope, not a live query.
export function savedReportScope(prompt,today){
 const s=String(prompt||"");
 if(!/\b(?:report|management brief|daily brief)\b/i.test(s))return null;
 const dates=[...new Set(s.match(/\b\d{4}-\d{2}-\d{2}\b/g)||[])];
 if(!dates.length)return null;
 const date=dates[0], t=new Date(date+"T00:00:00Z");
 return dates.length===1&&Number.isFinite(t.getTime())&&t.toISOString().slice(0,10)===date&&date<=today?{date,valid:true}:{date:null,valid:false};
}
export function qualifiedSavedReport(wrapped,siteId,date){
 const r=wrapped?.ok===true?wrapped.data:null,p=r?.payload,b=p?.business_measurements;
 if(!r||r.report_date!==date||!p||typeof p!=="object"||(r.site_id!=null&&String(r.site_id)!==String(siteId))||(p.meta?.date!=null&&p.meta.date!==date))return null;
 if(b&&(b.schema!=="business-measurements-v1"||String(b.site_id)!==String(siteId)||b.date!==date||!Array.isArray(b.measurements)))return null;
 const rows=b?b.measurements.filter(x=>typeof x?.label==="string"&&x.label&&typeof x.unit==="string"&&x.unit&&typeof x.denominator_unit==="string"&&x.denominator_unit&&typeof x.value==="number"&&Number.isFinite(x.value)&&x.value>=0&&Number.isSafeInteger(x.denominator)&&x.denominator>0):[];
 const c=b?.coverage;
 const ratio=c?.known===true&&["wall_time","camera_time"].includes(c.coverage_basis)&&typeof c.coverage_ratio==="number"&&Number.isFinite(c.coverage_ratio)&&c.coverage_ratio>=0&&c.coverage_ratio<=1?c.coverage_ratio:null;
 const items=Array.isArray(p.action_items)?p.action_items:[];
 const actions=items.length?items.map(x=>[x?.title,x?.body||x?.detail].filter(v=>typeof v==="string"&&v.trim()).join(": ")).filter(Boolean):Array.isArray(p.priority_actions)?p.priority_actions.filter(x=>typeof x==="string"&&x.trim()):[];
 const incidents=Array.isArray(p.incidents)?p.incidents:null;
 return {date,rows,ratio,basis:ratio===null?null:c.coverage_basis,actions,incident_count:incidents===null?null:incidents.length,has_qualified_block:Boolean(b)};
}
export function savedReportAnswer(scope,wrapped,siteId,prompt){
 const href="/reports/?view=yesterday"+(scope?.valid?"&date="+encodeURIComponent(scope.date):"");
 const r=scope?.valid?qualifiedSavedReport(wrapped,siteId,scope.date):null;
 let answer;
 if(!scope?.valid)answer="Choose one valid saved report date (YYYY-MM-DD). I cannot compare multiple dates or future reports using a single saved report.";
 else if(!r)answer="The saved report for "+scope.date+" could not be verified. I will not substitute newer observations or another date.";
 else {
  const p=String(prompt||"").toLowerCase(),parts=["Saved report for "+r.date+"."];
  const coverage=/monitor|coverage|unverified|gaps?/.test(p),action=/priority|recommend|action|do first|follow up/.test(p),security=/security|incident|concern/.test(p);
  if(coverage||(!action&&!security))parts.push(r.ratio===null?"Qualified operating-period coverage was not available in this saved report.":"Verified operating-period coverage: "+Math.round(r.ratio*10000)/100+"% ("+(r.basis==="camera_time"?"camera time":"scheduled operating time")+"). Unobserved time remains unknown.");
  if(security||(!action&&!coverage))parts.push(r.incident_count===null?"The saved concern list is not available.":r.incident_count+" concerns are listed in the saved report; this is not confirmation of site safety.");
  if(action||(!coverage&&!security))parts.push(r.actions.length?"Saved recommendations: "+r.actions.slice(0,3).join("; ")+".":"No recommendation was available in the saved report.");
  if(!coverage&&!action&&!security)parts.push(r.rows.length?r.rows.slice(0,12).map(x=>x.label+": "+x.value+" "+x.unit+" ("+x.denominator+" "+x.denominator_unit+")").join("; ")+".":"No qualified business figures were saved for this date.");
  parts.push("This answer uses the saved report only, not later observations.");answer=parts.join(" ");
 }
 return {answer,cards:r?[{type:"report",title:"Saved report",data:{date:r.date,measurements:r.rows,coverage_ratio:r.ratio,coverage_basis:r.basis}}]:[],suggestions:[],proposed_actions:[{kind:"navigate",label:"Open saved report",data:{href}}],mode:"guided_fallback"};
}
