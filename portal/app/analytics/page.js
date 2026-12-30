"use client";
import SavedPeriod from "../reports/saved-period";
import {factorySite} from "../factory-route.mjs";
import {scopedWindow,scopedReport} from "../reports/report-readiness.mjs";

import {useEffect,useMemo,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {freshView,rememberSite,selectedSiteId,withSite} from "../site-context";
import {selectSiteProfile,deriveSiteDay,eligible,askQuestions,acceptPeriod,periodMeasure,periodAreas} from "../owner/site-profiles";
import RoomOccupancy from "../owner/room-occupancy";
import IndustryPeriod from "../owner/industry-period";
import WarehouseSourceHealth from "../owner/warehouse-source-health";
import RestaurantSessions from "../owner/restaurant-sessions";
import {SiteOperations,SiteRailFacts,operationalLead} from "../owner/site-modules";
import {coverageTruth,OwnerPage,SiteSelect,Lead,Section,Row,Metrics,Ledger,RailSection,Stat,Figure,Summary,Bars,HBars,Compare,Delta,Empty,Loading,Notice,afterHoursSentence,wasLabel,wasPct} from "../owner/ui";

function n(v){const x=numeric(v);return x===null?"—":x.toLocaleString("en-PK")}
function label(v){return String(v||"Activity").replaceAll("_"," ").replace(/\b\w/g,c=>c.toUpperCase())}
function pct(v){if(v===null||v===undefined||v==="")return null;const x=Number(v);return Number.isFinite(x)?Math.round(Math.max(0,Math.min(1,x))*100):null}
function dateLabel(v){if(!v)return"Latest completed service day";try{return new Intl.DateTimeFormat("en-PK",{timeZone:"UTC",weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(new Date(v+"T00:00:00Z"))}catch{return v}}
function dayShort(v){try{return new Intl.DateTimeFormat("en-PK",{timeZone:"UTC",weekday:"short"}).format(new Date(String(v)+"T00:00:00Z"))}catch{return String(v)}}
function dayMonth(v){try{return new Intl.DateTimeFormat("en-PK",{timeZone:"UTC",day:"numeric",month:"short"}).format(new Date(String(v)+"T00:00:00Z"))}catch{return String(v)}}
function metricValue(metric){if(metric===null||metric===undefined)return null;if(typeof metric==="object"&&metric.value!==undefined)return metric.value===null?null:String(metric.value);return String(metric)}
function numeric(v){if(v===null||v===undefined||v==="")return null;const x=Number(v);return Number.isFinite(x)?x:null}
function compactNumber(v){const x=numeric(v);if(x===null)return"—";return Number.isInteger(x)?String(x):x.toFixed(1)}
function signed(v,unit=""){const x=numeric(v);if(x===null)return null;const a=Math.abs(x);return (x>0?"+":x<0?"−":"")+(Number.isInteger(a)?a:a.toFixed(1))+unit}

// Governed restaurant rolling period: wl_my_report_window → structured_restaurant_metrics.
function restaurantPeriodView(windowData){
  const period=windowData?.structured_restaurant_metrics;
  if(!period||period.enabled!==true)return null;
  const summary=period.summary||{},previous=period.previous_period||{},comparison=period.comparison||{};
  const expected=Math.max(1,Number(summary.expected_service_days||period.days||7));
  const observed=Math.max(0,Number(summary.observed_service_days||0));
  const previousObserved=Math.max(0,Number(previous.observed_service_days||0));
  const minimum=Math.min(4,expected);
  const ready=observed>=minimum&&previousObserved>=minimum;
  const changes=[];
  const covers=numeric(comparison.estimated_covers_pct);
  if(covers!==null&&Math.abs(covers)>=5)changes.push("Estimated covers were "+compactNumber(Math.abs(covers))+"% "+(covers>0?"higher":"lower")+" than the previous "+expected+"-day period.");
  const service=numeric(comparison.median_time_to_food_delta_minutes);
  if(service!==null&&Math.abs(service)>=1)changes.push("Median observed time to food was "+compactNumber(Math.abs(service))+" minute"+(Math.abs(service)===1?"":"s")+" "+(service<0?"faster":"slower")+" than the previous period.");
  const coverageDelta=numeric(comparison.coverage_delta_points);
  if(coverageDelta!==null&&Math.abs(coverageDelta)>=5)changes.push("Monitoring coverage was "+compactNumber(Math.abs(coverageDelta))+" percentage points "+(coverageDelta>0?"higher":"lower")+" than the previous period.");
  if(ready&&!changes.length)changes.push("No material change stands out in the supported 7-day comparison.");
  const rows=[];
  if(numeric(summary.avg_estimated_covers_per_observed_day)!==null&&numeric(previous.avg_estimated_covers_per_observed_day)!==null)rows.push({label:"Estimated covers",note:"per observed service day",current:summary.avg_estimated_covers_per_observed_day,previous:previous.avg_estimated_covers_per_observed_day,delta:covers,deltaLabel:covers===null?"No comparison":signed(covers,"%")});
  if(numeric(summary.median_observed_time_to_food_minutes)!==null&&numeric(previous.median_observed_time_to_food_minutes)!==null)rows.push({label:"Observed time to food",note:"median, minutes",current:summary.median_observed_time_to_food_minutes,previous:previous.median_observed_time_to_food_minutes,delta:service,deltaLabel:signed(service," min")});
  if(numeric(summary.avg_coverage_ratio)!==null&&numeric(previous.avg_coverage_ratio)!==null)rows.push({label:"Monitoring coverage",note:"period average",current:summary.avg_coverage_ratio,previous:previous.avg_coverage_ratio,delta:coverageDelta,deltaLabel:signed(coverageDelta," pts")});
  const daily=(period.daily||[]).map(d=>{const seen=Number(d.camera_observations||0)>0||Number(d.table_observations||0)>0;return{date:d.service_date,seen,covers:seen?Number(d.estimated_covers||0):null,coverage:numeric(d.coverage_ratio)}});
  return{
    expected,observed,previousObserved,ready,changes:changes.slice(0,3),rows,daily,
    hours:(period.hour_profile||[]).filter(h=>numeric(h.avg_peak_visible_diners)!==null),
    avgCovers:numeric(summary.avg_estimated_covers_per_observed_day),
    medianFood:numeric(summary.median_observed_time_to_food_minutes),
    coverage:pct(summary.avg_coverage_ratio),
    busiestDay:summary.busiest_day||null
  };
}

function RestaurantInsights({siteId,site,date,day,snapshot,windowData}){
  const payload=snapshot?.payload||{};
  const manual=payload?.manual_business_report===true;
  const q=day?.data_quality||{};
  const sessions=day?.sessions||{};
  const hourly=(day?.hourly||[]).filter(x=>Number(x.samples||0)>0);
  const peakVisible=hourly.length?hourly.reduce((m,x)=>Math.max(m,Number(x.peak_visible_customers||0)),0):null;
  const peakTables=hourly.length?hourly.reduce((m,x)=>Math.max(m,Number(x.peak_occupied_tables||0)),0):null;
  const businessReady=manual||Number(q.camera_observations||0)>0||Number(q.table_observations||0)>0;
  const coverage=pct(snapshot?.payload?.coverage?.coverage_ratio);
  const manualMetrics=(payload.metrics||[]).slice(0,4);
  const highlights=(payload.highlights||[]).slice(0,4);
  const period=restaurantPeriodView(windowData);

  const liveMetrics=[
    {value:peakVisible,label:q.source==="hourly_review"?"Most people on dining floors":"Peak visible diners",note:q.source==="hourly_review"?"From the hourly review, staff on the floor included":"Concurrent visible diners, not unique footfall",primary:true},
    {value:peakTables,label:"Peak occupied tables",note:"Highest simultaneous table use"},
    {value:sessions.estimated_covers??null,label:"Estimated covers",note:"Camera-based estimate from supported table activity"},
    {value:sessions.median_observed_time_to_food_minutes==null?null:sessions.median_observed_time_to_food_minutes+" min",label:"Observed time to food",note:"Visible seating to first food seen"}
  ];
  const metrics=manual&&manualMetrics.length?manualMetrics.map((m,i)=>({value:metricValue(m),label:m.label||"Business metric",note:m.note,primary:i===0})):liveMetrics;
  const maxCovers=period?Math.max(0,...period.daily.filter(d=>d.seen).map(d=>d.covers)):0;
  const busiest=period?.daily.find(d=>d.seen&&d.covers===maxCovers&&maxCovers>0);

  return <>
    {period?<Lead tone={period.ready?"info":"unknown"} title={period.ready?period.changes[0]:"Reliable comparison not ready yet"} body={period.observed+" of "+period.expected+" service days observed. Missing periods are not treated as zero activity."}/>
      :<Lead tone={businessReady?"info":"unknown"} title={dateLabel(date)} body={businessReady?"Latest completed service day.":"WatchLog is not presenting unsupported business figures for this service day."}/>}

    {period&&<Section first title="Service-day trend" note="Estimated covers by service day" action={<a href={withSite("/reports/?view=week",siteId)}>7-day report</a>}>
      <Bars question="Which service days were busiest?" series={period.daily.map(d=>({label:dayShort(d.date),value:d.covers||0,gap:!d.seen,peak:Boolean(busiest&&d.date===busiest.date),title:d.date+": "+(d.seen?d.covers+" estimated covers":"not observed")}))}
        legend={<><span>Estimated covers</span>{period.daily.some(d=>!d.seen)&&<span className="gap">Not observed</span>}</>}/>
      {busiest&&<p className="ow-muted" style={{fontSize:12.5,marginTop:8}}>Busiest observed day: <b style={{color:"var(--ow-ink)"}}>{dateLabel(busiest.date)}</b>, {busiest.covers} estimated covers.</p>}
    </Section>}

    {period&&<Section title="7-day pattern" note="Compared with the previous 7 service days">
      {period.ready?<>
        <Compare rows={period.rows}/>
        <div className="ow-legend" style={{marginTop:10}}><span>This period</span><span className="prev">Previous period</span></div>
        {period.changes.length>1&&<ul style={{margin:"12px 0 0",paddingLeft:18,fontSize:13}}>{period.changes.slice(1).map(x=><li key={x}>{x}</li>)}</ul>}
      </>:<Empty title="Reliable comparison not ready yet">Current period: {period.observed} of {period.expected} observed service days. Previous period: {period.previousObserved} of {period.expected}.</Empty>}
    </Section>}

    {period&&period.hours.length>0&&<Section title="When diners are busiest" note="Average peak visible diners by hour, observed days only">
      <Bars question="Which hours carry the most visible demand?" height={110} series={period.hours.map(h=>({label:String(h.local_hour).replace(/:00$/,""),value:Number(h.avg_peak_visible_diners),display:compactNumber(h.avg_peak_visible_diners)}))}/>
    </Section>}

    <Section first={!period} title="Latest completed service day" note={dateLabel(date)} action={<a href={withSite("/reports/?view=yesterday"+(date?"&date="+encodeURIComponent(date):""),siteId)}>Full report</a>}>
      {businessReady?<Metrics items={metrics}/>:<Empty title="Business figures are not available for this service day.">A completed report exists, but WatchLog does not present unsupported figures.</Empty>}
      {highlights.length>0&&<div className="ow-rows" style={{marginTop:14}}>{highlights.map((x,i)=><Row compact key={i} tone="violet" title={typeof x==="string"?x:(x.title||x.body||"Management observation")}/>)}</div>}
    </Section>

    <details className="ow-details" style={{marginTop:18}}>
      <summary>What these cameras can support</summary>
      <div style={{fontSize:13}}>
        <p>Dining-floor views support visible diners, table use, estimated table sessions and covers, and observed time to food when coverage is adequate.</p>
        <ul style={{margin:"8px 0 0",paddingLeft:18}}>
          <li>Visible diners are not unique customer footfall.</li>
          <li>No sales, revenue or transaction count is inferred.</li>
          <li>Unverified time is not zero activity.</li>
        </ul>
        {coverage!==null&&<p style={{marginTop:8}}>Latest completed service day coverage: {coverage}%.</p>}
      </div>
    </details>
  </>;
}

// The profile's own governed period (office-period-v1 or site-period-v1), read with the profile's measure.
function officePeriodView(period,profile){
  if(!acceptPeriod(profile,period))return null;
  const m=periodMeasure(profile);
  const s=period.summary||{},p=period.previous_period||{},c=period.comparison||{};
  const days=Math.max(1,Number(s.days||7)),observed=Number(s.observed_days||0),prevObserved=Number(p.observed_days||0);
  const minimum=Math.min(4,days);
  const daily=(period.daily||[]).map(d=>{const seen=Number(d.coverage_ratio||0)>0;return{date:d.date,seen,working:d.working_day!==false,value:seen?numeric(d[m.key]):null,after:Number(d.after_hours_count||0)}});
  const rows=[
    {label:m.label,note:m.note,current:s[m.key],previous:p[m.key],delta:c[m.delta],deltaLabel:wasLabel(s[m.key],c[m.delta])},
    {label:"Seen after hours",note:"times people were seen outside working hours",current:s.after_hours_total,previous:p.after_hours_total,delta:c.after_hours_delta,deltaLabel:wasLabel(s.after_hours_total,c.after_hours_delta)},
    {label:"Attention items",current:s.incidents_total,previous:p.incidents_total,delta:c.incidents_delta,deltaLabel:wasLabel(s.incidents_total,c.incidents_delta)},
  ];
  if(numeric(s.avg_coverage_ratio)!==null&&numeric(p.avg_coverage_ratio)!==null)rows.push({label:"Monitoring coverage",note:"period average",current:s.avg_coverage_ratio,previous:p.avg_coverage_ratio,delta:c.coverage_delta_points,deltaLabel:wasPct(s.avg_coverage_ratio,p.avg_coverage_ratio)});
  const areas=periodAreas(profile,period).map(a=>({label:a.label,note:"busy periods",current:a.current,previous:a.previous,delta:a.delta,deltaLabel:wasLabel(a.current,a.delta)}));
  return{m,s,p,c,days,observed,prevObserved,prevDays:Number(p.days||days),ready:observed>=minimum&&prevObserved>=minimum,daily,rows,areas,coverage:pct(s.avg_coverage_ratio)};
}

function GenericInsights({siteId,data,period,days,profile,siteDay,dayDate,failed}){
  const hasDay=Boolean(profile?.composer==="business"&&siteDay);
  const op=officePeriodView(period,profile);
  const coverage=op?.coverage??null;
  const unconfigured=data?.configuration_status==="not_configured";
  return <>
    <Lead tone={failed?"warn":"unknown"} title={failed?"Some business information could not be loaded":unconfigured?"Activity insights are not configured yet":hasDay?"Business intelligence for your location":"Your business intelligence is not ready yet"}
      body={failed?"Try refreshing the page. Missing information is not zero.":days!==1&&op?"Trend for the selected period. "+op.observed+" of "+op.days+" days have monitoring coverage. Only confirmed measurements are shown.":hasDay?"Latest completed business day · "+(dayDate||"Date unavailable")+". Figures require confirmed measurements.":"Choose the information that matters to your business and complete the site setup."}/>

    {!hasDay&&!op&&<Empty title="No confirmed business figures for this selection" action={<a className="ow-btn" href={withSite("/setup/",siteId)}>Open setup</a>}>WatchLog will show the measurements supported by your location. WatchLog does not turn missing measurements into zero activity.</Empty>}
    <Section title="Business measurements" action={<a href={withSite("/analytics/studio/",siteId)}>Manage measurements</a>}>
      <p className="ow-muted">People, vehicle movements and area activity are different measurements. They are not combined into one business total.</p>
      <Row tone="neutral" title="Review security concerns" body="See items that need attention, including activity outside expected hours." action={<a href={withSite("/notifications/",siteId)}>Open Safety &amp; Security</a>}/>
      <Row tone="neutral" title="Review completed business days" body="Open the available management reports for this location." action={<a href={withSite("/reports/?view=yesterday",siteId)}>Open reports</a>}/>
    </Section>
  </>;
}

export default function Analytics(){
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const[siteId,setSiteId]=useState("");
  const[days,setDays]=useState(7);
  const[data,setData]=useState(null);
  const[officePeriod,setOfficePeriod]=useState(null);
  const[loadFailed,setLoadFailed]=useState(false);
  const[factoryId,setFactoryId]=useState(null);
  const[siteCtx,setSiteCtx]=useState(null);
  const[siteDaily,setSiteDaily]=useState(null);
  const[siteDayDate,setSiteDayDate]=useState("");
  const[restaurantConfig,setRestaurantConfig]=useState(null);
  const[restaurantDay,setRestaurantDay]=useState(null);
  const[snapshot,setSnapshot]=useState(null);
  const[windowData,setWindowData]=useState(null);
  const[reportDate,setReportDate]=useState("");
  const[busy,setBusy]=useState(true);
  const[error,setError]=useState("");

  useEffect(()=>{let live=true;(async()=>{
    const g=await requireTenant();if(!g||!live)return;
    setEmail(g.session.user.email||"");
    const r=await supabase().rpc("wl_sites");
    if(!live)return;
    if(r.error){setError(say(r.error));setBusy(false);return}
    if(!Array.isArray(r.data)||r.data.some(s=>!s?.id||!s.name)||new Set(r.data.map(s=>s.id)).size!==r.data.length){setBusy(false);setError("Your sites could not be confirmed.");return}
    const list=r.data;
    setSites(list);
    const query=new URLSearchParams(location.search);if(query.has("days")&&(query.getAll("days").length!==1||!["1","7","30"].includes(query.get("days")))){
      setError("Choose a single Insights period of 1, 7 or 30 days.");setBusy(false);return
    }
    if(["1","7","30"].includes(query.get("days")))setDays(Number(query.get("days")));
    const requested=new URLSearchParams(location.search).get("site")||selectedSiteId()||list[0]?.id||"";
    const explicitSites=new URLSearchParams(location.search).getAll("site");
    if(explicitSites.length&&(explicitSites.length!==1||!explicitSites[0]||!list.some(x=>String(x.id)===String(requested)))){setError("Requested site unavailable. Choose a site from navigation.");setBusy(false);return}
    const id=list.some(x=>String(x.id)===String(requested))?requested:(list[0]?.id||"");
    setSiteId(id);if(!id)setBusy(false);
    if(id)rememberSite(id,list.find(x=>String(x.id)===String(id))?.name||"");
  })().catch(()=>{if(live){setBusy(false);setError("Insights could not be loaded.")}});return()=>{live=false}},[]);

  useEffect(()=>{if(!siteId)return;let live=true;(async()=>{
    setBusy(true);setError("");setLoadFailed(false);setData(null);setOfficePeriod(null);setSiteCtx(null);setSiteDaily(null);setSiteDayDate("");setRestaurantConfig(null);setRestaurantDay(null);setSnapshot(null);setWindowData(null);setReportDate("");
    const sb=supabase();
    setFactoryId(null);
    const studio=await sb.rpc("wl_analytics_studio").then(x=>x,()=>null);
    if(!live)return;
    if(!studio?.error&&factorySite(studio?.data,siteId)){
      // Factory managers compare saved dates. Never derive events on a page read.
      setFactoryId(siteId);
      const last=await sb.rpc("wl_my_last_completed_business_date",{p_site_id:siteId});
      if(!live)return;
      if(!last.error&&/^\d{4}-\d{2}-\d{2}$/.test(last.data))setSiteDayDate(last.data);
      setBusy(false);return;
    }
    const [cfg,overview,ctx]=await Promise.all([
      sb.rpc("wl_restaurant_site_config",{p_site_id:siteId}),
      sb.rpc("wl_analytics_overview",{p_days:days,p_site_id:siteId}),
      sb.rpc("wl_ai_context",{p_site_id:siteId})
    ]);
    if(!live)return;
    if([cfg,overview,ctx].some(r=>r.data?.site_id&&r.data.site_id!==siteId)||(ctx.data?.site?.id&&ctx.data.site.id!==siteId)){
      setError("Insights did not match this site.");setBusy(false);return;
    }
    if(overview.error||cfg.error||ctx.error||!ctx.data||!overview.data)setLoadFailed(true);
    if(!overview.error)setData(overview.data||{summary:{},by_rule:[]});
    const isRestaurant=!cfg.error&&cfg.data?.enabled===true;
    setRestaurantConfig(isRestaurant?cfg.data:null);
    if(!ctx.error)setSiteCtx(ctx.data||null);
    // One registry decides the composer and the governed period source for every site type.
    const selected=selectSiteProfile({restaurantConfig:isRestaurant?cfg.data:null,contextType:ctx.data?.business_context?.site_type,studioType:sites.find(x=>String(x.id)===String(siteId))?.site_type});

    if(selected.composer==="restaurant"){
      const resolved=await sb.rpc("wl_my_last_completed_business_date",{p_site_id:siteId});
      if(!live)return;
      const date=!resolved.error&&resolved.data?String(resolved.data):"";
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)){setError("Could not verify the latest completed service day.");setBusy(false);return}
      setReportDate(date);
      const [day,snap,win]=await Promise.all([
        date?sb.rpc("wl_restaurant_day",{p_site_id:siteId,p_date:date}):Promise.resolve({data:null,error:null}),
        date?sb.rpc("wl_my_report_snapshot",{p_site_id:siteId,p_date:date}):Promise.resolve({data:null,error:null}),
        days===1?Promise.resolve({data:null}):sb.rpc("wl_my_report_window",{p_site_id:siteId,p_days:days,p_end_date:date})
      ]);
      if(!live)return;
      const w=win.data;
      if((day.data?.enabled&&day.data.service_date!==date)||(snap.data&&!scopedReport(snap.data,siteId,date))||
         (w&&!scopedWindow(w,siteId,days,date))){
        setReportDate("");setError("Insights did not match the selected site and period.");setBusy(false);return
      }
      if(day.error||snap.error||win.error||(days!==1&&!w))setLoadFailed(true);
      if(!day.error)setRestaurantDay(day.data||null);
      if(!snap.error)setSnapshot(snap.data||null);
      if(!win.error)setWindowData(win.data||null);
      if(day.error&&snap.error)setError("WatchLog could not prepare the latest restaurant insights.");
    }else{
      if(overview.error)setError(say(overview.error));
      // Business profiles: the latest completed business day (one governed daily-intelligence dataset) and
      // the profile's own governed period (office-period-v1 or site-period-v1; enabled:false until available).
      const periodRpc=selected.composer==="business"&&selected.period?selected.period.rpc:null;
      const [resolved,op]=await Promise.all([
        sb.rpc("wl_my_last_completed_business_date",{p_site_id:siteId}),
        periodRpc?sb.rpc(periodRpc,{p_site_id:siteId,p_days:days,p_working_only:days!==30}):Promise.resolve({data:null,error:null})
      ]);
      if(!live)return;
      if(!op.error&&op.data?.enabled&&days!==1){
        const p=op.data;
        const fits=row=>row&&(!Object.hasOwn(row,"site_id")||row.site_id===siteId);
        if(!fits(p)||!acceptPeriod(selected,p)||p.window_type!==(days===30?"completed_calendar_days":"completed_working_days")||
           !Array.isArray(p.daily)||p.daily.length>days||!p.daily.every(fits)||
           new Set(p.daily.map(row=>row.date)).size!==p.daily.length){
          setError("Insights did not match the selected site and period.");setBusy(false);return;
        }
        setOfficePeriod(p);
      }
      // 0201: a failed or slow load says so; it is never shown as "not configured".
      if(op.error||resolved.error)setLoadFailed(true);
      const dayDate=!resolved.error&&resolved.data?String(resolved.data):"";
      if(dayDate){
        const di=await sb.rpc("wl_my_daily_intelligence",{p_site_id:siteId,p_date:dayDate});
        if(!live)return;
        if(di.error)setLoadFailed(true);
        if(!di.error&&(di.data?.meta?.date!==dayDate||di.data?.meta?.site_id!==siteId)){setBusy(false);setError("Daily observations did not match the selected site and date.");return}
        if(!di.error){setSiteDaily(di.data||null);setSiteDayDate(dayDate)}
      }
    }
    setBusy(false);
  })().catch(()=>{if(live){setBusy(false);setError("Insights could not be loaded.")}});return()=>{live=false}},[siteId,days]);

  async function choose(id){
    if(id===siteId||!sites.some(s=>s.id===id))return;setBusy(true);setSiteId(id);
    const row=sites.find(x=>String(x.id)===String(id));
    rememberSite(id,row?.name||"");
    const q=new URLSearchParams(location.search);if(q.get("site")!==id){q.delete("date");q.delete("shift")}q.set("site",id);q.set("days",String(days));history.replaceState(null,"","/analytics/?"+q);
  }

  const site=useMemo(()=>sites.find(x=>String(x.id)===String(siteId))||null,[sites,siteId]);
  const profile=selectSiteProfile({restaurantConfig,contextType:siteCtx?.business_context?.site_type,studioType:site?.site_type});
  const factory=Boolean(siteId&&factoryId===siteId);
  const restaurantComposer=profile.composer==="restaurant";
  const business=profile.composer==="business";
  const period=restaurantComposer?restaurantPeriodView(windowData):null;
  const siteDay=business&&siteDaily?deriveSiteDay({profile,daily:siteDaily,cameras:siteCtx?.cameras||[],hours:siteCtx?.business_context,coverage:coverageTruth(siteDaily.coverage)}):null;
  const op=business?officePeriodView(officePeriod,profile):null;
  const s=data?.summary||{};
  const configured=(data?.by_rule||[]).length>0;   // activity rules exist: only then show counted entries
  const coverage=restaurantComposer?(period?.coverage??null):(op?.coverage??null);
  const askPrompts=restaurantComposer
    ?[["What changed in this period?",days===1?"What happened on the latest completed service day?":"What changed across the last "+days+" completed calendar days, and is the comparison reliable?"],["When are we busiest?","When is the restaurant busiest, based on the observed service days?"],["What should management act on?","What should management act on from the latest completed service day, and what is still unverified?"]]
    :business?askQuestions(profile,siteDay?eligible(profile,siteDay,officePeriod):{}).map(q=>[q,q])
    :[["What changed this period?","What changed in this activity period and what looks unusual?"],["Explain the after-hours activity","Explain the after-hours activity in this period and whether it needs follow-up."],["Which areas are busiest?","Which areas recorded the most activity, and when?"]];

  const rail=busy||!siteId||error?null:<>
    <RailSection label="Monitoring coverage" action={<a href={withSite("/site-health/",siteId)}>Health</a>}>
      {coverage===null?<Figure value="—" unit="not verified for this period"/>:<Figure value={coverage+"%"} unit={(officePeriod?"of working hours watched, ":"")+(days===1?"last 24 hours":"average of the last "+days+" days")}/>}
      <div style={{marginTop:10}}><Ledger ratio={coverage===null?null:coverage/100}/></div>
      {(period||op)&&<p className="ow-rail-note">{period?period.observed+" of "+period.expected+" service days observed.":op.observed+" of "+op.days+" days observed."}</p>}
    </RailSection>
    {restaurantComposer&&(windowData?.saved_reports||[]).length>0&&<RailSection label="Completed service days">
      {(windowData.saved_reports||[]).slice(0,4).map((r,i)=>{const d=String(r.service_date||"");return <a className="ow-rail-link" key={r.report_id||d||i} href={withSite("/reports/?view=yesterday&date="+encodeURIComponent(d),siteId)}><span>{dateLabel(d)}</span><i>Open</i></a>})}
    </RailSection>}
    <RailSection label="Ask WatchLog">
      <div className="ow-ask">{askPrompts.map(([l,p])=><a key={l} href={withSite("/ai/?prompt="+encodeURIComponent(p),siteId)}>{l}</a>)}</div>
    </RailSection>
  </>;

  return <OwnerPage active="Analytics" email={email} siteId={siteId}
    kicker={["Insights",days===1?"Latest business day":days===30?"Last 30 completed calendar days":factory||restaurantComposer?"Last 7 completed calendar days":"Last 7 completed business days"]}
    title="Business Insights"
    actions={<><SiteSelect sites={sites} value={siteId} onChange={choose}/>{<select aria-label="Choose insight period" value={days} onChange={e=>{if(siteId)setBusy(true);setDays(Number(e.target.value));history.replaceState(null,"","/analytics/?"+new URLSearchParams({site:siteId,days:e.target.value}))}}><option value={1}>Latest business day</option><option value={7}>7 completed days</option><option value={30}>30 completed calendar days</option></select>}<a className="ow-btn quiet" href={withSite("/analytics/studio/",siteId)}>What to measure</a></>}
    rail={<RailSection label="System health" action={<a href={withSite("/site-health/",siteId)}>Open</a>}><p className="ow-rail-note">Check connection and monitoring coverage separately.</p></RailSection>}>
    {!busy&&(error||loadFailed)&&<Notice tone="bad">{error||"Some measurements are unavailable. Check the source before drawing conclusions."} <button className="ow-btn quiet small" onClick={()=>location.reload()}>Retry insights</button> <a href={freshView("/analytics/?days=7")}>Open seven days</a></Notice>}
    {!busy&&!error&&siteId&&days!==1&&!factory&&<p role="status">{days===30?"Last 30 completed calendar days":restaurantComposer?"Last 7 completed calendar days":"Last 7 completed business days"}{op?.daily?.length?" · "+op.daily[0].date+" to "+op.daily.at(-1).date:""} · Site time. Gaps mean the result could not be verified.</p>}
    {!busy&&!error&&siteId&&<nav className="ow-next" aria-label="Insight actions"><a href={withSite(days===1?"/reports/?view=yesterday"+((reportDate||siteDayDate)?"&date="+encodeURIComponent(reportDate||siteDayDate):""):"/reports/?view="+(days===30?"monthly":"week"),siteId)}>Check report status</a><a href={withSite("/site-health/",siteId)}>Check coverage</a></nav>}
    {!busy&&!error&&factory&&days!==1&&<SavedPeriod key={siteId+":"+days} siteId={siteId} days={days} siteName={site?.name} automatic/>}
    {!busy&&!error&&siteId&&(!factory||days===1)&&(days===1?((reportDate||siteDayDate)?<RoomOccupancy key={siteId+":"+String(reportDate||siteDayDate)} siteId={siteId} date={reportDate||siteDayDate||undefined} profile={profile.key} first/>:<Section title="Latest completed business day"><Empty title="No completed business date could be established">Check the operating calendar in Settings.</Empty></Section>):<IndustryPeriod siteId={siteId} profile={profile.key} days={days} endDate={reportDate||siteDayDate} calendar={days===30||restaurantComposer}/>)}
    {!busy&&!error&&!factory&&siteId&&<WarehouseSourceHealth key={siteId} siteId={siteId} profile={profile.key} timezone={site?.timezone}/>}
    {!busy&&!error&&restaurantComposer&&siteId&&(days!==1||reportDate)&&<RestaurantSessions siteId={siteId} date={reportDate||undefined} days={days}/>}
    {busy?<Loading label="Preparing management insights"/>:!siteId?error?null:<Empty title="No sites available"><a href="/setup/">Set up a site</a></Empty>:error?null:factory?<Section title="Compare with factory records" note="Use the attendance register for staffing and the dispatch log for completed loads.">
      <nav className="ow-next" aria-label="Factory records">
      <a href={withSite("/people/"+(days===1&&siteDayDate?"?date="+siteDayDate:""),siteId)}>Gate register</a>
      <a href={withSite("/analytics/cameras/",siteId)}>Camera plan</a>
      <a href={withSite("/settings/",siteId)+"#operating-calendar"}>Operating hours</a></nav>
    </Section>:restaurantComposer?<Section title="Service-day reports" note="The historical restaurant summaries remain available. Combined customer totals require validated table calibration."><Row title="Open completed service day" body={reportDate||"No completed date available"} action={<a href={withSite("/reports/?view=yesterday"+(reportDate?"&date="+encodeURIComponent(reportDate):""),siteId)}>Open report</a>}/></Section>:<GenericInsights siteId={siteId} data={data} period={officePeriod} days={days} profile={profile} siteDay={siteDay} dayDate={siteDayDate} failed={loadFailed}/>}
  </OwnerPage>;
}
