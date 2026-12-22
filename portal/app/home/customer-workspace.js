"use client";
import {HomeActivity} from "../people/factory-charts";
import {alertDestination,alertList,sameSite,siteChoices,scopedRows} from "../owner/site-response.mjs";
import {reportNotice} from "../owner/report-notice.mjs";

import {useCallback,useEffect,useRef,useState} from "react";
import {supabase} from "../../lib/supabase";
import {cameraSummary,isCountedCamera,workingRatio} from "../../lib/camera-status";
import {requireTenant} from "../shell";
import {rememberSite,selectedSiteId,withSite} from "../site-context";
import {selectSiteProfile,deriveSiteDay,eligible,askQuestions,acceptPeriod,periodMeasure} from "../owner/site-profiles";
import {SiteOperations,SiteRailFacts,operationalLead} from "../owner/site-modules";
import {VisualKpis} from "../owner/dashboard-visuals";
import {managementPriorities} from "../owner/dashboard-model.mjs";
import ManagementGoals from "../owner/management-goals";
import RoomOccupancy from "../owner/room-occupancy";
import IndustryPeriod from "../owner/industry-period";
import WarehouseSourceHealth from "../owner/warehouse-source-health";
import RestaurantSessions from "../owner/restaurant-sessions";
import HourHighlights from "../owner/hour-highlights";
import ClosingCheck from "../owner/closing-check";
import {scopedWindow,scopedReport,reportReadiness,setupNeeded} from "../reports/report-readiness.mjs";
import {savedHomeBrief} from "./saved-home-brief.mjs";
import AttentionPanel,{itemWhen} from "../owner/attention-panel";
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
  const [factoryAccess,setFactoryAccess]=useState(null);
  useEffect(()=>{
    let live=true;
    setFactoryAccess(null);
    if(!siteId)return;
    (async()=>{
      try{
        const sb=supabase(),me=await sb.rpc("wl_my_role");
        if(!live||me.error||!["owner","admin"].includes(me.data))return;
        const r=await sb.rpc("wl_analytics_studio");
        if(!live||r.error||r.data?.can_manage!==true||!siteChoices(r.data.sites))return;
        const selected=r.data.sites.find(s=>s.id===siteId);
        if(selected&&sameSite(selected,siteId))setFactoryAccess({id:siteId,type:selected.site_type});
      }catch{}
    })();
    return()=>{live=false};
  },[siteId]);
  const[items,setItems]=useState([]);
  const[attentionKnown,setAttentionKnown]=useState(false);
  const[daily,setDaily]=useState(null);
  const[analytics,setAnalytics]=useState(null);
  const[restaurantConfig,setRestaurantConfig]=useState(null);
  const[latestReport,setLatestReport]=useState(null);
  const[reportState,setReportState]=useState("loading");
  const[latestReportDate,setLatestReportDate]=useState("");
  const[reportWindow,setReportWindow]=useState(null);
  const[officePeriod,setOfficePeriod]=useState(null);
  const[savedComparison,setSavedComparison]=useState(null);
  const[busy,setBusy]=useState(true);
  const[partial,setPartial]=useState(false);
  const[error,setError]=useState("");

  const loadSequence=useRef(0);
  const loadSite=useCallback(async(id,studioType)=>{
    if(!id)return;
    const seq=++loadSequence.current;const current=()=>seq===loadSequence.current;
    try{
    setBusy(true);setPartial(false);setError("");setDaily(null);setCtx(null);setItems([]);setAttentionKnown(false);setAnalytics(null);
    const sb=supabase();
    setRestaurantConfig(null);setReportState("loading");setLatestReport(null);setLatestReportDate("");setReportWindow(null);setOfficePeriod(null);setSavedComparison(null);
    // 0223: the day summary can take a few seconds to work out; the page shows without waiting for it.
    const dailyLoad=sb.rpc("wl_my_daily_intelligence",{p_site_id:id,p_date:null});
    const results=await Promise.all([
      sb.rpc("wl_ai_context",{p_site_id:id}),
      sb.rpc("wl_notifications",{p_site_id:id,p_limit:100}),
      sb.rpc("wl_analytics_overview",{p_days:1,p_site_id:id}),
      sb.rpc("wl_restaurant_site_config",{p_site_id:id})
    ]);
    if(!current())return;
    const checked=(result,keys=[])=>result.error||!sameSite(result.data,id)||keys.some(k=>result.data[k]!=null&&!scopedRows(result.data[k],id))?{error:true}:result;
    const c=checked(results[0],["cameras","faults"]),q=results[1],a=checked(results[2],["by_rule"]),rc=checked(results[3]);
    setCtx(c.error?null:(c.data||null));
    const alerts=!q.error&&alertList(q.data,id)?q.data.filter(item=>alertDestination(item,id,location.origin)):[];
    const verifiedList=!q.error&&Array.isArray(q.data)&&alerts.length===q.data.length;
    setItems(alerts.map(reportNotice));setAttentionKnown(verifiedList);
    setAnalytics(a.error?null:(a.data||null));
    const isRestaurant=!rc.error&&rc.data?.enabled===true;
    setRestaurantConfig(isRestaurant?(rc.data||null):null);
    if(c.error||!verifiedList||a.error||rc.error)setPartial(true);
    setBusy(false);
    dailyLoad.then(d=>{if(!current())return;const valid=!d.error&&sameSite(d.data,id)&&d.data.meta?.site_id===id;setDaily(valid?d.data:null);if(!valid)setPartial(true);},()=>{if(current())setPartial(true)});
    // Secondary, slower governed context loads after the first read is on screen.
    const resolved=await sb.rpc("wl_my_last_completed_business_date",{p_site_id:id});
    if(!current())return;
    const reportDate=!resolved.error&&resolved.data?String(resolved.data):"";
    let displayedDate="";
    if(!reportDate){setPartial(true);setReportState("failed")}
    if(reportDate){
      const[snap,windowResult]=await Promise.all([
        sb.rpc("wl_my_report_snapshot",{p_site_id:id,p_date:reportDate}),
        sb.rpc("wl_my_report_window",{p_site_id:id,p_days:7,p_end_date:reportDate})
      ]);
      if(!current())return;
      const verifiedWindow=!windowResult.error&&scopedWindow(windowResult.data,id,7,reportDate)?windowResult.data:null;
      if(snap.error||!verifiedWindow)setPartial(true);
      if(!snap.error&&scopedReport(snap.data,id,reportDate)){setLatestReport(snap.data);setLatestReportDate(reportDate);displayedDate=reportDate;setReportState("current")}
      else if(snap.error||snap.data!==null){setPartial(true);setReportState("failed")}
      else{
        setReportState(verifiedWindow?"missing":"failed");
        // The last day's report is compiled the next morning: until then, the most recent saved report.
        const last=(verifiedWindow?.saved_reports||[]).map(x=>String(x?.service_date||"")).filter(d=>d&&d<reportDate).sort().pop();
        if(last){
          const prev=await sb.rpc("wl_my_report_snapshot",{p_site_id:id,p_date:last});
          if(!current())return;
          if(!prev.error&&scopedReport(prev.data,id,last)){setLatestReport(prev.data);setLatestReportDate(last);displayedDate=last;setReportState("older")}
          else{setPartial(true);setReportState("failed")}
        }
      }
      if(isRestaurant)setReportWindow(verifiedWindow);
    }
    if(displayedDate){
      const compared=await sb.rpc("wl_my_saved_report_period",{p_site:id,p_days:7,p_end:displayedDate});
      if(!current())return;
      if(!compared.error)setSavedComparison(compared.data||null);
    }
    const loaded=selectSiteProfile({restaurantConfig:isRestaurant?rc.data:null,contextType:c.data?.business_context?.site_type,studioType});
    if(loaded.composer==="business"&&loaded.period){
      const op=await sb.rpc(loaded.period.rpc,{p_site_id:id,p_days:7,p_working_only:true});
      if(!current())return;
      if(!op.error&&sameSite(op.data,id)&&(!op.data.enabled||scopedRows(op.data.daily,id)))setOfficePeriod(op.data);else if(op.error||op.data)setPartial(true);
    }
    }catch{if(current()){setBusy(false);setPartial(true);setReportState(s=>s==="loading"?"failed":s)}}
  },[]);

  useEffect(()=>{let live=true;(async()=>{
    const guard=await requireTenant();if(!guard||!live)return;
    setEmail(guard.session.user.email||"");
    const r=await supabase().rpc("wl_sites");
    if(!live)return;
    if(r.error||!siteChoices(r.data)){setError("WatchLog could not load your sites. Refresh and try again.");setBusy(false);return}
    const list=r.data||[];
    setSites(list);
    const requested=new URLSearchParams(location.search).get("site")||selectedSiteId()||(list[0]&&list[0].id)||"";
    const explicitSites=new URLSearchParams(location.search).getAll("site");
    if(explicitSites.length&&(explicitSites.length!==1||!explicitSites[0]||!list.some(x=>String(x.id)===String(requested)))){setError("Requested site unavailable. Choose another site in navigation.");setBusy(false);return}
    const id=list.some(function(x){return String(x.id)===String(requested)})?requested:((list[0]&&list[0].id)||"");
    setSiteId(id);
    if(id){
      const row=list.find(function(x){return String(x.id)===String(id)});
      rememberSite(id,(row&&row.name)||"");
      await loadSite(id,row&&row.site_type);
    }else setBusy(false);
  })().catch(()=>{if(live){setBusy(false);setError("Unable to load your overview.")}});return function(){live=false;loadSequence.current++}},[loadSite]);

  async function choose(id){
    if(!id||!sites.some(s=>s.id===id))return;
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
  const camUnconfirmed=Number(camSummary.not_confirmed||0)>0;
  const camRatio=camUnconfirmed?null:workingRatio(camSummary);
  const cams=((ctx&&ctx.cameras)||[]).filter(isCountedCamera);
  const healthy=camSummary.working;
  const connected=Boolean(ctx&&ctx.connectivity&&ctx.connectivity.agent_online);
  const seen=Boolean(ctx&&ctx.connectivity&&ctx.connectivity.last_seen);
  const faults=Array.isArray(ctx?.faults)?ctx.faults:[];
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
  const profile=selectSiteProfile({restaurantConfig,contextType:ctx&&ctx.business_context&&ctx.business_context.site_type,studioType:factoryAccess?.id===siteId&&factoryAccess.type==="manufacturing"?"manufacturing":site&&site.site_type});
  const restaurantComposer=profile.composer==="restaurant";
  const businessProfile=profile.composer==="business";
  const day=businessProfile?deriveSiteDay({profile,daily,cameras:(ctx&&ctx.cameras)||[],hours:ctx&&ctx.business_context,coverage:coverageTruth(daily&&daily.coverage)}):null;
  const can=day?eligible(profile,day,officePeriod):{};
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
  let leadTone="unknown";
  let cta=null;
  if(!ctx){
    body="WatchLog could not confirm the current monitoring status.";
    cta=<a className="ow-btn" href={withSite("/site-health/",siteId)}>Check monitoring</a>;
  }else if(!seen&&!connected){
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
    title=(attentionKnown?"":"At least ")+urgent.length+" urgent "+(urgent.length===1?"item needs":"items need")+" review";
    body="Unread items among the latest 100 for this site. "+(urgent[0].title||"")+(urgent[0].created_at?" · "+siteWhen(urgent[0],tz):"");
    leadTone="bad";
    cta=<a className="ow-btn" href={withSite("/notifications/",siteId)}>Review now</a>;
  }else if(attention.length){
    title=(attentionKnown?"":"At least ")+attention.length+" "+(attention.length===1?"item needs":"items need")+" review";
    body=(attention[0].title||"")+(attention[0].created_at?" · "+siteWhen(attention[0],tz):"");
    leadTone="warn";
    cta=<a className="ow-btn" href={withSite("/notifications/",siteId)}>Review attention</a>;
  }else if(faults.length){
    title="Monitoring needs attention";
    body=faults.length+" monitoring "+(faults.length===1?"item needs":"items need")+" checking.";
    leadTone="warn";
    cta=<a className="ow-btn" href={withSite("/site-health/",siteId)}>Check monitoring</a>;
  }else if(!attentionKnown){
    title="Attention status is not yet verified.";
    body="The current attention list could not be confirmed. Check Safety & Security; this is not an all-clear.";
  }else if(currentCoverage===null||currentCoverage<100){
    title="No reviewed items currently listed";
    body="Current monitoring coverage is "+(currentCoverage===null?"not verified":"partial")+". Unverified time is not treated as quiet time.";
    leadTone="warn";
  }else{
    // Do not claim "Nothing needs your attention right now." from an empty list.
    title="No items currently awaiting review";
    body="The latest list contains no items awaiting review. This is not confirmation of site safety.";
  }

  // Coverage sits beside the conclusion as its own status, instead of inside the sentence.
  const coverageStatus=connected||seen?<Status tone={currentCoverage===null?"unknown":currentCoverage<100?"warn":"ok"}>{currentCoverage===null?"Today’s monitoring not verified yet":"Today’s monitoring "+currentCoverage+"% verified"}</Status>:null;
  const now=new Date();
  const bh=(ctx&&ctx.business_context)||{};
  const management=managementPriorities(ctx,siteId);
  const describe=item=>{const s=String(item.body||"");return item.kind==="health"&&!/\.\s*$/.test(s)?faultLabel({reason:s.trim().toLowerCase().replace(/\s+/g,"_")}):s};

  const readiness=reportReadiness(latestReport,siteId,latestReportDate);
  const needsSetup=reportState!=="loading"&&reportState!=="failed"&&setupNeeded(site,readiness);
  const reportHref=needsSetup?withSite("/setup/",siteId):withSite("/reports/?view=yesterday"+(latestReportDate?"&date="+encodeURIComponent(latestReportDate):""),siteId);
  const brief=savedHomeBrief(latestReport,siteId,latestReportDate,savedComparison);
  const nameless=unnamedCameras(cams);
  const rail=<>
    <RailSection label="Monitoring coverage" action={<a href={withSite("/site-health/",siteId)}>Health</a>}>
      {coverage===null?<Figure value="—" unit="not verified yet"/>:<Figure value={coverage+"%"} unit={"verified · "+coverageScope}/>}
      <div style={{marginTop:10}}><Ledger ratio={coverage===null?null:coverage/100} classes={currentCoverage!==null?daily?.coverage?.classes:null}/></div>
      <div style={{marginTop:8}}>
        <Stat label="Site connection" value={<Status tone={connected?"ok":seen?"bad":"unknown"}>{connected?"Connected":seen?"Disconnected":"Not connected yet"}</Status>}/>
        <Stat label="Cameras working" value={camRatio?camRatio.replace("/"," of "):null} note={cams.length&&!connected?"not verified while disconnected":camUnconfirmed?"Some cameras are not confirmed yet":camSummary.unused_inputs?camSummary.unused_inputs+" recorder input"+(camSummary.unused_inputs===1?"":"s")+" with no camera":null}/>
      </div>
    </RailSection>
    <RailSection label="Attention" action={<a href={withSite("/notifications/",siteId)}>Open</a>}>
      <Stat label="Needs review" value={!attentionKnown?null:String(attention.length)}/>
      <Stat label="Urgent" value={!attentionKnown?null:String(urgent.length)}/>
      <Stat label="Monitoring issues" value={ctx?String(faults.length):null}/>
    </RailSection>
    <RailSection label="Latest report">
      {readiness&&!needsSetup?<a className="ow-rail-link" href={reportHref}><span>Saved report<br/><small>{reportDayLabel(latestReportDate)}</small></span><i>Open</i></a>:<p className="ow-rail-note">{needsSetup?"Finish site setup to start reporting.":"A saved report has not been confirmed."}</p>}
    </RailSection>
    <RailSection label="Ask WatchLog">
      <AskLinks siteId={siteId} prompts={askList.slice(0,4)}/>
    </RailSection>
  </>;

  const restaurantView=restaurantComposer;


  return <OwnerPage active="Home" discovery={{sites,pending:busy&&!siteId,failed:!!error&&!siteId&&!sites.length}} email={email} siteId={siteId}
    kicker={["Home",site?.timezone?"Site time "+site.timezone.replace(/^.*\//,"").replace(/_/g," "):null]}
    title={site?.name||(busy?"Loading your sites…":error?"Sites unavailable":"Your sites")}
    actions={siteId&&<><AskBar siteId={siteId} placeholder={"Ask WatchLog about "+((site&&site.name)||"this site")+"…"}/><SiteSelect sites={sites} value={siteId} onChange={choose}/></>}
    rail={busy||!siteId?null:rail}>
    {error&&<div role="alert"><Notice tone="bad">{error}</Notice></div>}
    {partial&&<Notice>Some parts of this overview could not be refreshed. Available information is shown.</Notice>}
    {(partial||error)&&<button className="ow-btn quiet" onClick={()=>location.reload()}>Retry overview</button>}
    {busy?<Loading label="Loading WatchLog overview"/>:!siteId?error?null:<Section title="Set up your first site"><a className="ow-btn" href="/setup/">Start setup</a></Section>:<>
      {factoryAccess?.id===siteId&&(profile.key==="factory"||(!ctx?.business_context?.site_type&&factoryAccess.type==="manufacturing"))&&<nav className="ow-next" aria-label="Factory management">
        <a className="ow-btn" href={withSite("/people/?overview=factory",siteId)}>Factory overview</a>
        <a href={withSite("/people/?brief=1",siteId)}>Workforce</a>
        <a href={withSite("/people/?overview=factory",siteId)+"#operations"}>Operations</a>
        <a href={withSite("/incidents/",siteId)}>Security</a>
        <a href={withSite("/reports/",siteId)}>Reports</a>
        <a href={withSite("/settings/",siteId)}>Settings</a>
      </nav>}
      <Lead tone={leadTone} title={title} body={body} action={cta} meta={coverageStatus}/>
      <Section first id="management-attention" title="Needs attention" count={attention.length||null} action={<a href={withSite("/notifications/",siteId)}>View all</a>}>
        {!attentionKnown&&<p role="status">The alert list could not be fully verified. Check Safety &amp; Security before acting.</p>}
        {attention.length?<AttentionPanel items={attention} now={now} tz={tz}
          hours={{open:bh.open_time,close:bh.close_time,days:bh.working_days}} describe={describe}
          actionFor={item=>item.kind==="health"?"Check monitoring":item.kind==="report"?"Open report":"Review"}
          hrefFor={item=>item.href||withSite("/notifications/",siteId)} viewAllHref={withSite("/notifications/",siteId)}/>
        :faults.length?<div className="ow-rows">{faults.slice(0,3).map(function(f,i){return <Row key={f.id||i} tone="warn" title={f.camera||"Site monitoring"} body={faultLabel(f)} action={<a href={withSite("/site-health/",siteId)}>Check monitoring</a>}/>})}</div>
        :<Empty title={!attentionKnown?"Attention information is unavailable":currentCoverage===null||currentCoverage<100?"No reviewed items currently listed":"No items awaiting review"}>An empty list is not confirmation of site safety or complete monitoring. Anything WatchLog cannot verify stays marked as not verified.</Empty>}
      </Section>

      {factoryAccess?.id===siteId&&factoryAccess.type==="manufacturing"&&<HomeActivity key={siteId} site={siteId} timezone={tz}/>}
      {siteId&&<ManagementGoals key={siteId} siteId={siteId}/>}
      <Section title="What changed" note="Only confirmed business observations support comparisons." action={<a href={reportHref}>{needsSetup?"Finish site setup":readiness?"Open saved report":"Check report status"}</a>}>
        {reportState==="older"&&<p role="status">The latest completed day has no saved report yet. Showing an earlier date.</p>}
        {reportState==="failed"&&<p role="alert">The latest report could not be verified. <button type="button" className="ow-btn quiet small" onClick={()=>loadSite(siteId,site?.site_type)}>Retry site summary</button></p>}
        {reportState==="loading"?<p role="status">Checking the latest completed day…</p>:<Row title={needsSetup?"Reporting hasn’t started for this site.":readiness?"Latest saved report · "+reportDayLabel(latestReportDate):"Report status"} body={needsSetup?"Confirm the site connection and monitored cameras.":readiness?readiness.title+" "+readiness.availability :"A saved report has not been confirmed."}/> }
        {!needsSetup&&reportState!=="loading"&&brief.explanation.map((line,i)=><p key={i}>{line}</p>)}
        {brief.rows.map((r,i)=><Row key={i} title={r.label} body={r.value+" "+r.unit+" ("+r.denominator+" "+r.denominator_unit+")"}/>)}
        {brief.pairs.map((r,i)=><Row key={"pair"+i} title={r.label+" — saved comparison"} body={r.current+" "+r.unit+" on "+brief.date+"; "+r.previous+" "+r.unit+" on "+brief.previousDate+" ("+r.denominator+" "+r.denominator_unit+" each)."}/>)}
        {!needsSetup&&reportState!=="loading"&&!brief.pairs.length&&<p>Change versus the preceding operating day is not verified.</p>}
      </Section>
      <RoomOccupancy key={"occupancy:"+siteId} siteId={siteId} profile={profile.key} trim/>
      {management.state==="confirmed"&&<Section title="Management priorities" note="Your confirmed business priorities, not measured goal results." action={<a href={withSite("/business-profile/",siteId)}>View profile</a>}>
        <div className="ow-rows" style={{overflowWrap:"anywhere"}}>
          <Row title="What matters to your business" body={management.priorities.length>300?management.priorities.slice(0,297)+"...":management.priorities}/>
          {management.success&&<Row title="How you define success" body={management.success.length>300?management.success.slice(0,297)+"...":management.success}/>}
        </div>
      </Section>}
      {management.state==="unconfirmed"&&<Notice>Tell WatchLog about your business so setup reflects your priorities. <a href={withSite("/business-profile/",siteId)}>Complete business profile</a>.</Notice>}
      {restaurantComposer&&siteId&&<RestaurantSessions siteId={siteId}/>}
      <details><summary>Monitoring and supporting analytics</summary>
      <VisualKpis items={[
        {label:"Monitoring coverage",value:coverage===null?null:coverage+"%",note:coverage===null?"No verified coverage record yet":coverageScope,tone:"teal",href:withSite("/site-health/",siteId)},
        {label:"Cameras working",value:connected?camRatio:null,note:!connected?"Site connection not confirmed":camUnconfirmed?"Camera status not confirmed":"Confirmed configured views",href:withSite("/site-health/",siteId)},
        {label:"Items awaiting review",value:attentionKnown?attention.length:null,note:attentionKnown?urgent.length+" urgent in the current list":"Attention list unavailable",tone:"amber",href:withSite("/notifications/",siteId)},
        {label:"Latest saved report",value:!needsSetup&&latestReportDate?reportDayLabel(latestReportDate):null,note:!needsSetup&&latestReportDate?"Open the stored business-day report":"No published report date returned",href:reportHref}
      ]}/>
      <Row title="Staff attendance" body="Use approved attendance records, not camera sightings." action={<a href={withSite("/people/",siteId)}>People</a>}/>

      <WarehouseSourceHealth key={"warehouse:"+siteId} siteId={siteId} profile={profile.key} timezone={site?.timezone}/>
      <IndustryPeriod siteId={siteId} profile={profile.key}/>
      </details>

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
