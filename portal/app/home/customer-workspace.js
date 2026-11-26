"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import {supabase} from "../../lib/supabase";
import {cameraSummary,isCountedCamera,workingRatio} from "../../lib/camera-status";
import {requireTenant} from "../shell";
import {rememberSite,selectedSiteId,withSite} from "../site-context";
import {selectSiteProfile,deriveSiteDay,eligible,askQuestions,acceptPeriod,periodMeasure} from "../owner/site-profiles";
import {SiteOperations,SiteRailFacts,operationalLead} from "../owner/site-modules";
import RoomOccupancy from "../owner/room-occupancy";
import HourHighlights from "../owner/hour-highlights";
import ClosingCheck from "../owner/closing-check";
import RestaurantIntelligence from "./restaurant-intelligence-v4";
import StaffToday,{staffToday} from "../owner/staff-today";
import AttentionPanel,{itemWhen} from "../owner/attention-panel";
import PeopleChange from "../owner/people-change";
import {coverageTruth,OwnerPage,AskBar,SiteSelect,Lead,Section,Row,Status,Ledger,RailSection,Stat,Figure,Summary,Bars,HBars,Compare,Empty,Loading,Notice,AskLinks,ratioPct,num,fmt,afterHoursSentence,wasLabel,wasPct} from "../owner/ui";

function sev(v){return String(v||"info").toLowerCase()}
// 0180: an input with no camera is an info item the owner must answer, so it is listed too.
function needsAttention(x){return ["critical","warning","attention"].includes(sev(x&&x.severity))||(x&&x.kind==="health"&&sev(x.severity)==="info")}
// Urgent first, then attention, then answers needed; newest first within each. The lead counts
// urgent items, so the list under it must show them before older routine ones.
const SEV_ORDER={critical:0,warning:1,attention:1,info:2};
export function byUrgency(list){
  return [...(list||[])].sort((a,b)=>{
    const d=(SEV_ORDER[sev(a&&a.severity)]??3)-(SEV_ORDER[sev(b&&b.severity)]??3);
    return d||String((b&&b.created_at)||"").localeCompare(String((a&&a.created_at)||""));
  });
}
// "Sun 8 Nov" for a completed business day (a plain date, no time zone shift).
export function reportDayLabel(d){
  try{return new Intl.DateTimeFormat("en-GB",{timeZone:"UTC",weekday:"short",day:"numeric",month:"short"}).format(new Date(String(d)+"T00:00:00Z"))}
  catch{return String(d||"")}
}
// The lead's time, in site time and saying so (Design Standards: every timestamp shows the site's
// local time, and says so). The attention list below shares the same wording.
function siteWhen(item,timeZone){
  const opts={timeZone:timeZone||"Asia/Karachi"};
  return itemWhen(item,opts.timeZone)+" · site time";
}
function dayLabel(d){
  try{return new Intl.DateTimeFormat("en-PK",{timeZone:"UTC",weekday:"short"}).format(new Date(String(d)+"T00:00:00Z"))}
  catch{return String(d)}
}
function faultLabel(f){
  const key=String((f&&(f.reason||f.reason_code||f.fault_type))||"").toLowerCase();
  const labels={
    agent_unreachable:"WatchLog connection lost",
    nvr_unreachable:"Camera system unreachable",
    nvr_auth_failed:"Camera system sign-in failed",
    storage_fault:"Camera system storage issue",
    storage_degraded:"Camera system storage needs attention",
    disk_full:"Camera system storage is full",
    video_loss:"Camera disconnected",
    camera_offline:"Camera offline",
    not_recording:"Recording is not confirmed",
    recording_storage_fault:"Recording storage issue",
    tamper:"View blocked or too dark"
  };
  return labels[key]||"Monitoring needs attention";
}
function signedPct(v){const n=num(v);if(n===null)return null;return (n>0?"+":n<0?"−":"")+Math.abs(n).toFixed(Math.abs(n)%1?1:0)+"%"}
function signedNum(v,unit=""){const n=num(v);if(n===null)return null;const a=Math.abs(n);return (n>0?"+":n<0?"−":"")+(Number.isInteger(a)?a:a.toFixed(1))+unit}

// Governed comparisons only: the restaurant period (wl_my_report_window → structured_restaurant_metrics)
// or the office working-day period (wl_office_period). Both periods need enough observed days; a zero
// previous denominator never becomes a percentage, and unobserved days stay gaps, never zero.
function restaurantChange(windowData){
  const period=windowData&&windowData.structured_restaurant_metrics;
  if(!period||period.enabled!==true)return null;
  const current=period.summary||{},previous=period.previous_period||{},delta=period.comparison||{};
  const expected=Math.max(1,Number(current.expected_service_days||period.days||7));
  const observed=Math.max(0,Number(current.observed_service_days||0));
  const previousObserved=Math.max(0,Number(previous.observed_service_days||0));
  const minimum=Math.min(4,expected);
  const qualifier=observed+" of "+expected+" service days observed, "+previousObserved+" of "+expected+" previously. Missing periods are not treated as zero activity.";
  const days=(period.daily||[]).map(d=>{
    const seen=Number(d.camera_observations||0)>0||Number(d.table_observations||0)>0;
    return{label:dayLabel(d.service_date),value:seen?Number(d.estimated_covers||0):0,gap:!seen,title:seen?d.service_date+": "+fmt(d.estimated_covers)+" estimated covers":d.service_date+": not observed"};
  });
  if(observed<minimum||previousObserved<minimum)return{ready:false,kind:"restaurant",qualifier,days,rows:[]};
  const rows=[];
  const covers=num(delta.estimated_covers_pct);
  if(num(current.avg_estimated_covers_per_observed_day)!==null&&num(previous.avg_estimated_covers_per_observed_day)!==null){
    rows.push({label:"Estimated covers",note:"per observed service day",current:current.avg_estimated_covers_per_observed_day,previous:previous.avg_estimated_covers_per_observed_day,delta:covers,deltaLabel:covers===null?"No comparison":signedPct(covers)});
  }
  const service=num(delta.median_time_to_food_delta_minutes);
  if(num(current.median_observed_time_to_food_minutes)!==null&&num(previous.median_observed_time_to_food_minutes)!==null){
    rows.push({label:"Observed time to food",note:"median, minutes",current:current.median_observed_time_to_food_minutes,previous:previous.median_observed_time_to_food_minutes,delta:service,deltaLabel:signedNum(service," min")});
  }
  const coverageDelta=num(delta.coverage_delta_points);
  if(num(current.avg_coverage_ratio)!==null&&num(previous.avg_coverage_ratio)!==null){
    rows.push({label:"Monitoring coverage",note:"average of the period",current:current.avg_coverage_ratio,previous:previous.avg_coverage_ratio,delta:coverageDelta,deltaLabel:signedNum(coverageDelta," pts")});
  }
  let headline="No material change stands out in the supported comparison.";
  if(covers!==null&&Math.abs(covers)>=5)headline="Estimated covers were "+Math.abs(covers).toFixed(Math.abs(covers)%1?1:0)+"% "+(covers>0?"higher":"lower")+" than the previous "+expected+" days.";
  else if(service!==null&&Math.abs(service)>=1)headline="Observed time to food was "+Math.abs(service)+" min "+(service<0?"faster":"slower")+" than the previous period.";
  return{ready:true,kind:"restaurant",headline,qualifier,days,rows};
}
// Working-day comparison for business profiles. Only a period whose schema matches the profile is read
// (office-period-v1 for offices, site-period-v1 for warehouse/factory/retail), using the profile's measure.
function officeChange(period,profile){
  if(!acceptPeriod(profile,period))return null;
  const m=periodMeasure(profile),dn=((profile&&profile.dayNoun)||"working day")+"s";
  const s=period.summary||{},p=period.previous_period||{},c=period.comparison||{};
  const days=Math.max(1,Number(s.days||7));
  const observed=Number(s.observed_days||0),prevObserved=Number(p.observed_days||0);
  const minimum=Math.min(4,days);
  const qualifier=observed+" of "+days+" "+dn+" observed, "+prevObserved+" of "+Number(p.days||days)+" previously. Missing periods are not treated as zero activity.";
  const series=(period.daily||[]).map(d=>{
    const seen=Number(d.coverage_ratio||0)>0;
    return{label:dayLabel(d.date),value:seen?Number(d[m.key]||0):0,gap:!seen,title:d.date+": "+(seen?fmt(d[m.key])+" · "+m.note:"not observed")};
  });
  const chart=m.label+" by "+((profile&&profile.dayNoun)||"working day");
  if(observed<minimum||prevObserved<minimum)return{ready:false,kind:"office",chart,qualifier,days:series,rows:[]};
  const activityRow={label:m.label,note:m.note,current:s[m.key],previous:p[m.key],delta:c[m.delta],deltaLabel:wasLabel(s[m.key],c[m.delta])};
  const afterRow={label:"Seen after hours",note:"times people were seen outside working hours",current:s.after_hours_total,previous:p.after_hours_total,delta:c.after_hours_delta,deltaLabel:wasLabel(s.after_hours_total,c.after_hours_delta)};
  const after=num(c.after_hours_delta),act=num(c[m.delta]);
  let headline="No material change stands out in the supported comparison.";
  // The chart and the first comparison row answer the same question as the headline.
  let rows=[activityRow,afterRow],days_=series,chart_=chart;
  if(after!==null&&after!==0){
    headline=afterHoursSentence(s.after_hours_total,after,days,dn,observed,prevObserved);
    rows=[afterRow,activityRow];
    chart_="Times seen after hours by "+((profile&&profile.dayNoun)||"working day");
    days_=(period.daily||[]).map(d=>{
      const seen=Number(d.coverage_ratio||0)>0;
      return{label:dayLabel(d.date),value:seen?Number(d.after_hours_count||0):0,gap:!seen,title:d.date+": "+(seen?fmt(d.after_hours_count)+" times seen after hours":"not observed")};
    });
  }
  else if(act!==null&&num(p[m.key])&&Math.abs(act)/Number(p[m.key])>=0.1)headline="Activity was "+(act>0?"higher":"lower")+" than the previous "+days+" "+dn+".";
  if(num(s.avg_coverage_ratio)!==null&&num(p.avg_coverage_ratio)!==null)rows.push({label:"Monitoring coverage",note:"average of the period",current:s.avg_coverage_ratio,previous:p.avg_coverage_ratio,delta:c.coverage_delta_points,deltaLabel:wasPct(s.avg_coverage_ratio,p.avg_coverage_ratio)});
  return{ready:true,kind:"office",chart:chart_,headline,qualifier,days:days_,rows};
}

// Cameras still carrying the recorder's default name ("Channel6", "CH 7", "Camera 3"): reports and
// hourly notes then read "Channel6 — the Armory Room was empty". Home asks the owner to name them.
const DEFAULT_CAMERA_NAME=/^\s*(channel|camera|cam|ch|ipc|ip camera|d)\s*[-_ ]?\s*\d+\s*$/i;
// "Camera 01 (ch 1), Camera 01 (ch 2)" would read as one camera twice: list each by its channel.
export function cameraList(cams){
  const names=(cams||[]).map(c=>String(c.name||"").trim()||"Unnamed");
  const dup=n=>names.filter(x=>x===n).length>1;
  return (cams||[]).map((c,i)=>names[i]===""||dup(names[i])||!names[i]?"Channel "+(c.channel||"?"):names[i]).join(", ");
}
export function unnamedCameras(cams){
  return (cams||[]).filter(c=>!String(c&&c.name||"").trim()||DEFAULT_CAMERA_NAME.test(String(c.name)));
}

export default function CustomerHome(){
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const[siteId,setSiteId]=useState("");
  const[ctx,setCtx]=useState(null);
  const[items,setItems]=useState([]);
  const[daily,setDaily]=useState(null);
  const[analytics,setAnalytics]=useState(null);
  const[restaurantConfig,setRestaurantConfig]=useState(null);
  const[latestReport,setLatestReport]=useState(null);
  const[latestReportDate,setLatestReportDate]=useState("");
  const[reportWindow,setReportWindow]=useState(null);
  const[officePeriod,setOfficePeriod]=useState(null);
  const[peoplePeriod,setPeoplePeriod]=useState(null);
  const[staff,setStaff]=useState(null);
  const[busy,setBusy]=useState(true);
  const[partial,setPartial]=useState(false);
  const[error,setError]=useState("");

  const loadSequence=useRef(0);
  const loadSite=useCallback(async(id,studioType)=>{
    if(!id)return;
    const seq=++loadSequence.current;const current=()=>seq===loadSequence.current;
    setBusy(true);setPartial(false);setError("");setDaily(null);setCtx(null);setItems([]);setAnalytics(null);
    const sb=supabase();
    setRestaurantConfig(null);setLatestReport(null);setLatestReportDate("");setReportWindow(null);setOfficePeriod(null);setPeoplePeriod(null);setStaff(null);
    // 0223: the day summary can take a few seconds to work out; the page shows without waiting for it.
    const dailyLoad=sb.rpc("wl_my_daily_intelligence",{p_site_id:id,p_date:null});
    const results=await Promise.all([
      sb.rpc("wl_ai_context",{p_site_id:id}),
      sb.rpc("wl_notifications",{p_site_id:id,p_limit:20}),
      sb.rpc("wl_analytics_overview",{p_days:1,p_site_id:id}),
      sb.rpc("wl_restaurant_site_config",{p_site_id:id})
    ]);
    if(!current())return;
    const c=results[0],q=results[1],a=results[2],rc=results[3];
    setCtx(c.error?null:(c.data||null));
    setItems(q.error?[]:(q.data||[]));
    setAnalytics(a.error?null:(a.data||null));
    const isRestaurant=!rc.error&&rc.data?.enabled===true;
    setRestaurantConfig(isRestaurant?(rc.data||null):null);
    if(c.error||q.error||a.error||rc.error)setPartial(true);
    setBusy(false);
    dailyLoad.then(d=>{if(!current())return;setDaily(d.error?null:(d.data||null));if(d.error)setPartial(true);});
    // Staff today (People module): owners/admins of a site with the module on. Anyone else gets an
    // error from the settings call and the section simply stays hidden.
    sb.rpc("wl_my_people_settings",{p_site_id:id}).then(async ps=>{
      if(!current()||ps.error||!ps.data||ps.data.enabled!==true)return;
      const[att,hc]=await Promise.all([
        sb.rpc("wl_my_attendance",{p_site_id:id,p_date:null}),
        sb.rpc("wl_my_headcount",{p_site_id:id,p_date:null})
      ]);
      if(current()&&!att.error&&att.data)setStaff({attendance:att.data,headcount:hc.error?null:(hc.data||null)});
    });
    // Secondary, slower governed context loads after the first read is on screen.
    const resolved=await sb.rpc("wl_my_last_completed_business_date",{p_site_id:id});
    if(!current())return;
    const reportDate=!resolved.error&&resolved.data?String(resolved.data):"";
    if(reportDate){
      const[snap,windowResult]=await Promise.all([
        sb.rpc("wl_my_report_snapshot",{p_site_id:id,p_date:reportDate}),
        sb.rpc("wl_my_report_window",{p_site_id:id,p_days:7,p_end_date:reportDate})
      ]);
      if(!current())return;
      if(!snap.error&&snap.data){setLatestReport(snap.data);setLatestReportDate(reportDate)}
      else{
        // The last day's report is compiled the next morning: until then, the most recent saved report.
        const last=((!windowResult.error&&windowResult.data?.saved_reports)||[]).map(x=>String(x?.service_date||"")).filter(Boolean).sort().pop();
        if(last){
          const prev=await sb.rpc("wl_my_report_snapshot",{p_site_id:id,p_date:last});
          if(!current())return;
          if(!prev.error&&prev.data){setLatestReport(prev.data);setLatestReportDate(last)}
        }
      }
      if(isRestaurant&&!windowResult.error)setReportWindow(windowResult.data||null);
    }
    const loaded=selectSiteProfile({restaurantConfig:isRestaurant?rc.data:null,contextType:c.data?.business_context?.site_type,studioType});
    if(loaded.composer==="business"&&loaded.period){
      const[op,pp]=await Promise.all([
        sb.rpc(loaded.period.rpc,{p_site_id:id,p_days:7,p_working_only:true}),
        // 0219: real people figures for "What changed" (staff present, most at once, after closing, men/women).
        sb.rpc("wl_my_people_period",{p_site_id:id,p_days:7})
      ]);
      if(!current())return;
      if(!op.error)setOfficePeriod(op.data||null);
      if(current()&&!pp.error&&pp.data&&pp.data.schema==="people-period-v1")setPeoplePeriod(pp.data);
    }else if(loaded.composer==="restaurant"){
      // Restaurants get the same people figures (most people at once, after closing, men/women).
      const pp=await sb.rpc("wl_my_people_period",{p_site_id:id,p_days:7});
      if(!pp.error&&pp.data&&pp.data.schema==="people-period-v1")setPeoplePeriod(pp.data);
    }
  },[]);

  useEffect(()=>{let live=true;(async()=>{
    const guard=await requireTenant();if(!guard||!live)return;
    setEmail(guard.session.user.email||"");
    const r=await supabase().rpc("wl_sites");
    if(!live)return;
    if(r.error){setError("WatchLog could not load your sites. Refresh and try again.");setBusy(false);return}
    const list=r.data||[];
    setSites(list);
    const requested=new URLSearchParams(location.search).get("site")||selectedSiteId()||(list[0]&&list[0].id)||"";
    const id=list.some(function(x){return String(x.id)===String(requested)})?requested:((list[0]&&list[0].id)||"");
    setSiteId(id);
    if(id){
      const row=list.find(function(x){return String(x.id)===String(id)});
      rememberSite(id,(row&&row.name)||"");
      await loadSite(id,row&&row.site_type);
    }else setBusy(false);
  })();return function(){live=false;loadSequence.current++}},[loadSite]);

  async function choose(id){
    setSiteId(id);
    const row=sites.find(function(x){return String(x.id)===String(id)});
    rememberSite(id,(row&&row.name)||"");
    history.replaceState(null,"",id?"/home/?site="+encodeURIComponent(id):"/home/");
    await loadSite(id,row&&row.site_type);
  }

  const site=sites.find(function(x){return String(x.id)===String(siteId)})||null;
  const tz=site?.timezone;
  // 0180: one camera summary (unused inputs are not cameras); every page shows the same count.
  const camSummary=cameraSummary(ctx);
  const camRatio=workingRatio(camSummary);
  const cams=((ctx&&ctx.cameras)||[]).filter(isCountedCamera);
  const healthy=camSummary.working;
  const connected=Boolean(ctx&&ctx.connectivity&&ctx.connectivity.agent_online);
  const seen=Boolean(ctx&&ctx.connectivity&&ctx.connectivity.last_seen);
  const faults=(ctx&&ctx.faults)||[];
  const unread=items.filter(function(x){return !x.read});
  const attention=byUrgency(unread.filter(needsAttention));
  const urgent=attention.filter(function(x){return sev(x.severity)==="critical"});
  const currentCoverage=coverageTruth(daily&&daily.coverage).pct;
  const completedCoverage=ratioPct(latestReport&&latestReport.payload&&latestReport.payload.coverage&&latestReport.payload.coverage.coverage_ratio);
  const coverage=currentCoverage!==null?currentCoverage:completedCoverage;
  const coverageScope=currentCoverage!==null?"today, since midnight":completedCoverage!==null?"latest completed day":"today, since midnight";
  const completedMetrics=((latestReport&&latestReport.payload&&latestReport.payload.metrics)||[]).slice(0,4);
  const completedHighlights=((latestReport&&latestReport.payload&&latestReport.payload.highlights)||[]).slice(0,3);
  // Phase 28: one registry selects the profile and its composer for every site type, restaurant included.
  const profile=selectSiteProfile({restaurantConfig,contextType:ctx&&ctx.business_context&&ctx.business_context.site_type,studioType:site&&site.site_type});
  const restaurantComposer=profile.composer==="restaurant";
  const businessProfile=profile.composer==="business";
  const day=businessProfile?deriveSiteDay({profile,daily,cameras:(ctx&&ctx.cameras)||[],hours:ctx&&ctx.business_context,coverage:coverageTruth(daily&&daily.coverage)}):null;
  const can=day?eligible(profile,day,officePeriod):{};
  const opLead=businessProfile?operationalLead(profile,day,can):null;
  const askList=profile.key==="general"?["What needs my attention right now?","What happened during the latest completed business day?","Was the latest reporting period fully monitored?"]:askQuestions(profile,can);
  const change=restaurantComposer?restaurantChange(reportWindow):businessProfile?officeChange(officePeriod,profile):null;

  const summary=(analytics&&analytics.summary)||{};
  const rules=(analytics&&analytics.by_rule)||[];
  const hasEntryCounts=[summary.visitor_in,summary.vehicles_in,summary.zone_entries].some(v=>num(v)!==null);
  const afterHours=Number(summary.after_hours||0);
  const analyticsReady=rules.length>0||hasEntryCounts||num(summary.after_hours)!==null;

  // One decisive owner statement, driven only by governed facts.
  let title="Attention status is not yet verified.";
  let body="";
  let leadTone=coverage===null?"unknown":"ok";
  let cta=null;
  if(!seen&&!connected){
    title="WatchLog is getting this site ready.";
    body="Monitoring information appears here after this site connects.";
    leadTone="unknown";
    cta=<a className="ow-btn" href={withSite("/setup/",siteId)}>Continue setup</a>;
  }else if(!connected){
    title="Monitoring needs attention · site connection lost";
    body="The current picture may be incomplete until the site reconnects.";
    leadTone="bad";
    cta=<a className="ow-btn" href={withSite("/site-health/",siteId)}>Check monitoring</a>;
  }else if(urgent.length){
    title=urgent.length+" urgent "+(urgent.length===1?"item needs":"items need")+" review";
    body=(urgent[0].title||"")+(urgent[0].created_at?" · "+siteWhen(urgent[0],tz):"");
    leadTone="bad";
    cta=<a className="ow-btn" href={withSite("/notifications/",siteId)}>Review now</a>;
  }else if(attention.length){
    title=attention.length+" "+(attention.length===1?"item needs":"items need")+" review";
    body=(attention[0].title||"")+(attention[0].created_at?" · "+siteWhen(attention[0],tz):"");
    leadTone="warn";
    cta=<a className="ow-btn" href={withSite("/notifications/",siteId)}>Review attention</a>;
  }else if(faults.length){
    title="Monitoring needs attention";
    body=faults.length+" monitoring "+(faults.length===1?"item needs":"items need")+" checking.";
    leadTone="warn";
    cta=<a className="ow-btn" href={withSite("/site-health/",siteId)}>Check monitoring</a>;
  }else if(coverage!==null&&coverage<100){
    title="Nothing needs review";
    body="Unverified time is not treated as quiet time.";
    leadTone="warn";
  }else if(coverage!==null){
    title="Nothing needs your attention right now.";
    body="Monitoring coverage is "+coverage+"% for the "+coverageScope+".";
  }else{
    body="Monitoring coverage for the current period is not verified yet.";
  }

  // Lead with the site's operating story when no urgent or connection issue takes precedence.
  if(opLead&&connected&&!urgent.length){
    title=opLead+(attention.length?" · "+attention.length+" "+(attention.length===1?"item needs":"items need")+" review":"");
  }

  // Coverage sits beside the conclusion as its own status, instead of inside the sentence.
  const coverageStatus=connected||seen?<Status tone={coverage===null?"unknown":coverage<100?"warn":"ok"}>{coverage===null?"Monitoring not verified yet":"Monitoring "+coverage+"% verified"}</Status>:null;
  const now=new Date();
  const bh=(ctx&&ctx.business_context)||{};
  const describe=item=>{const s=String(item.body||"");return item.kind==="health"&&!/\.\s*$/.test(s)?faultLabel({reason:s.trim().toLowerCase().replace(/\s+/g,"_")}):s};

  const reportHref=withSite("/reports/?view=yesterday"+(latestReportDate?"&date="+encodeURIComponent(latestReportDate):""),siteId);
  const staffFacts=staff?staffToday(staff.attendance,staff.headcount):null;
  const nameless=unnamedCameras(cams);
  const rail=<>
    <RailSection label="Monitoring coverage" action={<a href={withSite("/site-health/",siteId)}>Health</a>}>
      {coverage===null?<Figure value="—" unit="not verified yet"/>:<Figure value={coverage+"%"} unit={"verified · "+coverageScope}/>}
      <div style={{marginTop:10}}><Ledger ratio={coverage===null?null:coverage/100} classes={currentCoverage!==null?daily?.coverage?.classes:null}/></div>
      <div style={{marginTop:8}}>
        <Stat label="Site connection" value={<Status tone={connected?"ok":seen?"bad":"unknown"}>{connected?"Connected":seen?"Disconnected":"Not connected yet"}</Status>}/>
        <Stat label="Cameras working" value={camRatio?camRatio.replace("/"," of "):null} note={cams.length&&!connected?"not verified while disconnected":camSummary.unused_inputs?camSummary.unused_inputs+" recorder input"+(camSummary.unused_inputs===1?"":"s")+" with no camera":null}/>
      </div>
    </RailSection>
    {businessProfile&&<SiteRailFacts profile={profile} day={day}/>}
    {staffFacts&&staffFacts.total>0&&<RailSection label="Staff today" action={<a href={withSite("/people/",siteId)}>People</a>}>
      <Stat label="Seen today" value={staffFacts.seen.length+" of "+staffFacts.total}/>
      <Stat label="On site now" value={String(staffFacts.onSiteNow)}/>
    </RailSection>}
    <RailSection label="Attention" action={<a href={withSite("/notifications/",siteId)}>Open</a>}>
      <Stat label="Needs review" value={String(attention.length)}/>
      <Stat label="Urgent" value={String(urgent.length)}/>
      <Stat label="Monitoring issues" value={String(faults.length)}/>
    </RailSection>
    <RailSection label="Latest report">
      {latestReportDate?<a className="ow-rail-link" href={reportHref}><span>{restaurantComposer?"Completed service day":"Completed day"}<br/><small>{reportDayLabel(latestReportDate)}</small></span><i>Open</i></a>:<p className="ow-rail-note">No completed report is available yet.</p>}
    </RailSection>
    <RailSection label="Ask WatchLog">
      <AskLinks siteId={siteId} prompts={askList.slice(0,4)}/>
    </RailSection>
  </>;

  const mobileSummary=busy?null:<Summary items={[
    {value:String(attention.length),label:"Need review"},
    {value:coverage===null?"Not verified":coverage+"%",label:"Monitoring coverage",muted:coverage===null,ledger:coverage===null?null:coverage/100,classes:currentCoverage!==null?daily?.coverage?.classes:null},
    {value:camRatio||"—",label:"Cameras working",muted:!camRatio},
    staffFacts&&staffFacts.total>0?{value:staffFacts.seen.length+" of "+staffFacts.total,label:"Staff seen today"}:
    restaurantComposer&&completedMetrics.length?{value:String(completedMetrics[0].value??"—"),label:completedMetrics[0].label||"Latest business figure"}:day&&!day.opening&&day.openTime?{value:"Not yet",label:"Activity began · opens "+day.openTime}:day&&(day.opening||day.firstActivity)?{value:(day.opening&&day.opening.at)||day.firstActivity,label:day.opening&&day.opening.verified?"Activity began today":"First observed activity"}:null,
  ]}/>;

  // The detailed restaurant view (Chai Wala pilot) is one click away (?view=restaurant); Home itself
  // is the shared owner Home so a restaurant also leads with attention, connection and real counts.
  // Tenant access and evidence reads remain authorized in database RPCs.
  const restaurantView=restaurantComposer&&String(siteId)==="1a1fab32-10b3-4082-b61c-180ec04c758c";
  if (restaurantView && typeof location!=="undefined" && new URLSearchParams(location.search).get("view")==="restaurant") {
    return <RestaurantIntelligence site={site} siteId={siteId} email={email}
      sites={sites} onSelect={choose} ctx={ctx} daily={daily}
      latestReport={latestReport} latestReportDate={latestReportDate}
      reportWindow={reportWindow} currentCoverage={currentCoverage}
      connected={connected} healthy={healthy} cams={cams} partial={partial}/>;
  }

  return <OwnerPage active="Home" email={email} siteId={siteId}
    kicker={["Home",site?.timezone?"Site time "+site.timezone.replace(/^.*\//,"").replace(/_/g," "):null]}
    title={(site&&site.name)||"Your site"}
    actions={<><AskBar siteId={siteId} placeholder={"Ask WatchLog about "+((site&&site.name)||"this site")+"…"}/><SiteSelect sites={sites} value={siteId} onChange={choose}/></>}
    rail={busy?null:rail} summary={mobileSummary}>
    {error&&<Notice tone="bad">{error}</Notice>}
    {partial&&<Notice>Some parts of this overview could not be refreshed. Available information is shown.</Notice>}
    {busy?<Loading label="Loading WatchLog overview"/>:<>
      {!bh.business_discovery?.approved_at&&<Notice>Tell WatchLog about your business so setup reflects your priorities. <a href={withSite("/business-profile/",siteId)}>Complete business profile</a>.</Notice>}
      <Lead tone={leadTone} title={title} body={body} action={cta} meta={coverageStatus}/>

      <Section first title="Needs attention" count={attention.length||null} action={<a href={withSite("/notifications/",siteId)}>View all</a>}>
        {attention.length?<AttentionPanel items={attention} now={now} tz={tz}
          hours={{open:bh.open_time,close:bh.close_time,days:bh.working_days}} describe={describe}
          actionFor={item=>item.kind==="health"?"Check monitoring":item.kind==="report"?"Open report":"Review"}
          hrefFor={item=>item.href||withSite("/notifications/",siteId)} viewAllHref={withSite("/notifications/",siteId)}/>
        :faults.length?<div className="ow-rows">{faults.slice(0,3).map(function(f,i){return <Row key={f.id||i} tone="warn" title={f.camera||"Site monitoring"} body={faultLabel(f)} action={<a href={withSite("/site-health/",siteId)}>Check monitoring</a>}/>})}</div>
        :<Empty title={coverage===null||partial?"Attention status not fully verified":"No items awaiting review"}>Anything WatchLog cannot verify stays marked as not verified.</Empty>}
      </Section>

      {staff&&<StaffToday attendance={staff.attendance} headcount={staff.headcount} coverage={currentCoverage} siteId={siteId}/>}

      {peoplePeriod&&(businessProfile||restaurantComposer)?<Section title="What changed" note={"Last 7 days vs the 7 before · site time"}
        action={restaurantView?<a href={withSite("/home/?view=restaurant",siteId)}>Restaurant view</a>:<a href={withSite("/analytics/",siteId)}>Insights</a>}>
        <PeopleChange period={peoplePeriod}/>
      </Section>:change&&<Section title="What changed" note={(change.kind==="restaurant"?"Last 7 service days vs the previous 7":"Last 7 "+profile.dayNoun+"s vs the previous 7")} action={<a href={withSite("/analytics/",siteId)}>Insights</a>}>
        {change.ready?<>
          <p style={{fontSize:15,fontWeight:600,color:"var(--ow-ink)",marginBottom:14}}>{change.headline}</p>
          <div className="ow-grid2">
            {change.days.length>0&&<Bars height={96} question={change.kind==="restaurant"?"Estimated covers by service day":change.chart} series={change.days} showValues={false}
              legend={<><span>Observed</span>{change.days.some(d=>d.gap)&&<span className="gap">Not observed</span>}</>}/>}
            <div><Compare rows={change.rows}/><div className="ow-legend" style={{marginTop:10}}><span>This period</span><span className="prev">Previous period</span></div></div>
          </div>
        </>:<Empty title="A reliable comparison is not ready yet.">WatchLog compares periods once enough days are observed in both.</Empty>}
        <p className="ow-muted" style={{fontSize:12,marginTop:10}}>{change.qualifier}</p>
      </Section>}

      {businessProfile&&day&&(can.timeline||can.zones)&&<SiteOperations profile={profile} day={day} siteId={siteId} compact/>}
      {restaurantComposer&&<>
        <RoomOccupancy siteId={siteId} trim/>
        <HourHighlights siteId={siteId} shown={1}/>
        <ClosingCheck siteId={siteId} compact/>
      </>}

      {/* a restaurant Home skips the empty activity box: its real counts are in What changed */}
      {!(businessProfile&&day&&(can.timeline||can.zones)&&!rules.length)&&!(restaurantComposer&&!completedMetrics.length&&!analyticsReady)&&<Section title={restaurantComposer&&completedMetrics.length?"Latest completed service day":businessProfile&&day&&(can.timeline||can.zones)?"Activity rules · last 24 hours":"Activity · last 24 hours"} action={<a href={withSite("/analytics/",siteId)}>Open insights</a>}>
        {restaurantComposer&&completedMetrics.length?<>
          {completedHighlights.length>0&&<p style={{fontSize:14,color:"var(--ow-ink)",marginBottom:12}}>{typeof completedHighlights[0]==="string"?completedHighlights[0]:(completedHighlights[0].title||"")}</p>}
          <div className="ow-metrics">{completedMetrics.map(function(m,i){return <div className={"ow-metric"+(i===0?" primary":"")} key={(m.label||i)+"-"+i}><b className={m.value==null?"unknown":""}>{m.value==null?"Not available":String(m.value)}</b><span>{m.label||"Business metric"}</span></div>})}</div>
        </>:analyticsReady?<>
          <p style={{fontSize:14,color:"var(--ow-ink)",marginBottom:12}}>Configured counting rules report separate observations. These figures are not unique visitors or a combined activity total.</p>
          {rules.length>0?<HBars question="Where activity came from" items={rules.slice(0,4).map(r=>({key:r.rule_id,label:r.name||"Activity rule",note:r.camera,value:num(r.count)}))}/>
            :<div className="ow-metrics">{[["Visitor entries",summary.visitor_in],["Vehicle entries",summary.vehicles_in],["Area entries",summary.zone_entries],["After-hours activity",summary.after_hours]].map(([l,v])=><div className="ow-metric" key={l}><b>{fmt(v)}</b><span>{l}</span></div>)}</div>}
          <p className="ow-muted" style={{fontSize:12,marginTop:10}}>Entries are counted at your counting lines; one person can be counted more than once.</p>
        </>:<Empty title="Business activity insights are not ready yet." action={<a className="ow-btn quiet small" href={restaurantComposer?reportHref:withSite("/analytics/studio/",siteId)}>{restaurantComposer?"Open latest report":"Choose what to measure"}</a>}>Measured patterns appear here once this site has supported activity insights.</Empty>}
      </Section>}

      {nameless.length>0&&<Section title="Finish setting up">
        <div className="ow-rows">
          <Row compact tone="unknown" title={nameless.length+" "+(nameless.length===1?"camera still has":"cameras still have")+" the recorder's name"}
            body={cameraList(nameless)+". Name "+(nameless.length===1?"it":"them")+" after the room so reports say where things happened."}
            action={<a href={withSite("/analytics/studio/"+(nameless[0]&&nameless[0].id?"?camera="+encodeURIComponent(nameless[0].id):""),siteId)}>Name cameras</a>}/>
        </div>
      </Section>}

      <Section title="Ask WatchLog" className="ow-narrow-only">
        <AskLinks siteId={siteId} prompts={askList.slice(0,3)}/>
      </Section>
    </>}
  </OwnerPage>;
}
