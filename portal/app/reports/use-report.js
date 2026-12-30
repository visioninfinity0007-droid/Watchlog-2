"use client";
import {scopedWindow,scopedReport} from "./report-readiness.mjs";
import {projection as checkedActivity} from "../home/factory-model.mjs";
import {useEffect,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {invalidCalendarLink,rememberSite,selectedSiteId} from "../site-context";
import {siteProfile,selectSiteProfile} from "../owner/site-profiles";

const REPORT_STYLE="Write this as a finished customer-facing management brief in plain, natural business language. Lead with what management needs to know and what needs action. Do not describe WatchLog's internal process or implementation. Do not use internal terms such as canonical dataset, frozen report, snapshot, frame, detector event, pixel verification, evidence class, RPC, provenance, pipeline, or tool result. Routine movement is not an incident.";
const PROMPTS={
  daily:`Give me today's management report. Cover serious security attention, office activity, important site observations, monitoring confidence and the priority action. ${REPORT_STYLE}`,
  monthly:`Summarize the last 30 days for management. Cover meaningful security patterns, recurring operational observations, restricted-area concerns, coverage confidence and the most important management actions. ${REPORT_STYLE}`,
  executive:`Give me a concise executive summary for leadership. State the security position, important operational patterns, anything requiring attention and the highest-priority action. ${REPORT_STYLE}`
};
const RESTAURANT_PROMPTS={
  daily:"Explain today's restaurant management view in plain business language. Lead with what is happening now, any security attention and the next justified action. Keep estimates clearly labelled and do not discuss WatchLog's internal review method.",
  yesterday:"Explain the completed restaurant service day in plain business language. Lead with what mattered, any security exception and the most important management action. Keep estimates clearly labelled.",
  week:"Explain the weekly restaurant management view. Focus on repeated demand/service patterns, security exceptions and justified actions. Compare with the prior week only when the periods are genuinely comparable.",
  monthly:"Explain the monthly restaurant management view. Focus on patterns that are supported by enough represented days, recurring security exceptions and justified actions. Do not present sparse data as a full-month trend."
};
const OFFICE_PROMPTS={
  daily:"Give me today's office management report. Lead with security attention, office activity, opening/closing status, after-hours exceptions, monitoring coverage and practical improvements. Use natural management language and do not call sightings unique people.",
  yesterday:"Give me the last completed working-day office management report. Cover security attention, opening/closing activity, entrance/reception activity where mapping is confirmed, management/restricted activity where mapping is confirmed, after-hours exceptions, monitoring coverage and practical improvements.",
  week:"Summarize the last 7 completed working days for this office. Focus on incident/attention patterns, sightings, after-hours exceptions, opening/closing consistency, monitoring coverage and repeated evidence-based improvements. Do not call sightings unique people.",
  monthly:"Summarize the last 30 completed calendar days for this office, separating working-day and non-working-day patterns. Focus on security attention, after-hours exceptions, monitoring coverage, recurring activity patterns and practical improvements."
};
// Office, warehouse, factory and retail sites share the governed working-day reporting model
// (wl_my_daily_intelligence + the profile's governed period: wl_office_period for offices, the site-neutral
// wl_site_period for warehouse/factory/retail); each site type changes the questions asked of it.
const TYPE_FOCUS={
  dark_store:"Focus on observed packing, dispatch and handover area activity and monitoring coverage. Order completion and inventory require authorized business records. Suggest what to check; do not assert a cause.",
  security_company:"Focus on guard-post occupancy visible in available camera views, camera availability and evidence-backed exceptions. Do not identify guards, infer attendance or make disciplinary findings. Equipment compliance requires approved criteria and human verification.",
  site_association:"Focus on approved common-area and waste collection area observations, coverage gaps and verified incidents. Do not identify or track people.",
  warehouse:"Focus on receiving, loading-dock and dispatch activity, notable quiet periods at operational areas (observations, not proof of delay), vehicle visits at gate and dock cameras, restricted storage access and monitoring coverage. Dock activity is not shipments or orders. Suggest what to check; do not assert a cause.",
  factory:"Focus on when production-area activity was first and last observed, notable quiet periods in production areas (observations, not downtime), material movement, restricted and maintenance access and monitoring coverage. Activity is not production output or machine uptime. Suggest what to check; do not assert a cause.",
  retail:"Focus on store activity by hour, the busiest and quietest areas, entrance versus checkout activity, after-hours stock-room access and monitoring coverage. Activity is not sales, transactions or unique customers. Suggest what to check; do not assert a cause."
};
function typePrompts(type){
  if(!TYPE_FOCUS[type])return OFFICE_PROMPTS;
  const p=siteProfile(type),f=TYPE_FOCUS[type],place=type==="retail"?"store":p.label.toLowerCase();
  return{
    daily:`Give me today's ${place} management report so far. Lead with security attention. ${f}`,
    yesterday:`Give me the last completed ${p.dayNoun} report for this ${place}. Lead with security attention. ${f}`,
    week:`Summarize the last 7 completed ${p.dayNoun}s for this ${place}. ${f} Compare with the previous period only when it is genuinely comparable.`,
    monthly:`Summarize the last 30 days for this ${place}, separating working and non-working days. ${f}`
  };
}
const VALID_VIEWS=new Set(["daily","yesterday","week","monthly","executive"]);

function dateInZone(timeZone,offsetDays=0){
  const now=new Date(Date.now()+offsetDays*86400000);
  try{
    const parts=new Intl.DateTimeFormat("en-US",{timeZone:timeZone||"Asia/Karachi",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
    const v=Object.fromEntries(parts.filter(x=>x.type!=="literal").map(x=>[x.type,x.value]));
    return `${v.year}-${v.month}-${v.day}`;
  }catch{return now.toISOString().slice(0,10)}
}
function shiftDate(iso,days){
  const d=new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
function allowedSite(list,id){return Boolean(id)&&list.some(s=>String(s.id)===String(id))}

export default function useReport(){
  const[email,setEmail]=useState("");
  const[siteId,setSiteId]=useState("");
  const[site,setSite]=useState(null);
  const[view,setView]=useState("yesterday");
  const[requestedReportDate,setRequestedReportDate]=useState("");
  const[answer,setAnswer]=useState("");
  const[readingBusy,setReadingBusy]=useState(false);
  const[snapshot,setSnapshot]=useState(null);
  const[resolvedDate,setResolvedDate]=useState("");
  const[refresh,setRefresh]=useState({busy:false,message:""});
  const[attempt,recheck]=useState(0);
  function checkSavedDay(){
    if(refresh.busy||busy||view!=="yesterday"||!siteId||!resolvedDate)return;
    setRefresh({busy:true,message:""});recheck(n=>n+1);
  }
  useEffect(()=>{
    if(!attempt||!refresh.busy||view!=="yesterday"||!resolvedDate)return;
    let live=true;
    (async()=>{
      try{
        const {data,error}=await supabase().rpc("wl_my_report_snapshot",{p_site_id:siteId,p_date:resolvedDate});
        if(!live)return;
        if(error&&["42501","PGRST301","PGRST303"].includes(error.code)){
          setSnapshot(null);setRefresh({busy:false,message:""});setError("Access to this report could not be confirmed. Check your sign-in and try again.");return
        }
        if(error)throw Error();
        if(data===null&&!snapshot){setRefresh({busy:false,message:"No saved report is available yet for this date."});return}
        if(!scopedReport(data,siteId,resolvedDate)||data.site_id!==siteId||!data.report_id||
          !Number.isSafeInteger(data.revision)||data.revision<1||
          (snapshot&&(snapshot.report_id!==data.report_id||data.revision<snapshot.revision)))throw Error();
        if(snapshot&&data.revision===snapshot.revision){
          setRefresh({busy:false,message:"No newer revision is available for this date."});return
        }
        setSnapshot(data);setAnswer("");
        setRefresh({busy:false,message:"Showing saved revision "+data.revision+" for "+resolvedDate+"."});
      }catch{if(live)setRefresh({busy:false,message:"Could not confirm a newer report for this date. "+(snapshot?"The previous saved report is still shown.":"Try again shortly."),failed:true})}
    })();
    return()=>{live=false};
  },[attempt,siteId,resolvedDate,view,refresh.busy,snapshot]);
  const[historyUnavailable,setHistoryUnavailable]=useState(false);
  const[reportWindow,setReportWindow]=useState(null);
  const[restaurant,setRestaurant]=useState(null);
  const[restaurantSecurity,setRestaurantSecurity]=useState(null);
  const[restaurantPeriod,setRestaurantPeriod]=useState(null);
  const[restaurantBusiness,setRestaurantBusiness]=useState(null);
  const[restaurantBusinessPeriod,setRestaurantBusinessPeriod]=useState(null);
  const[restaurantConfig,setRestaurantConfig]=useState(null);
  const[officeDay,setOfficeDay]=useState(null);
  const[officePeriod,setOfficePeriod]=useState(null);
  const[siteContext,setSiteContext]=useState(null);
  const[siteAi,setSiteAi]=useState(null);
  const[busy,setBusy]=useState(true);
  const[error,setError]=useState("");

  function selectView(next){
    if(!siteId||!VALID_VIEWS.has(next))return;
    if(next===view)return;
    setBusy(true);setView(next);
    setRequestedReportDate("");
    try{
      const params=new URLSearchParams(location.search);
      params.set("view",next);
      const day=params.get("date")||params.get("returnDate");
      params.delete("date");params.delete("returnDate");
      if(day&&!invalidCalendarLink(new URLSearchParams({date:day}))){
        if(next==="yesterday"){params.set("date",day);setRequestedReportDate(day)}
        else params.set("returnDate",day);
      }
      history.replaceState(null,"",location.pathname+"?"+params.toString()+(location.hash||""));
    }catch{}
  }

  useEffect(()=>{let live=true;(async()=>{
    const g=await requireTenant();if(!g||!live)return;
    setEmail(g.session.user.email||"");
    const sb=supabase();
    const sitesResult=await sb.rpc("wl_sites");
    if(!live)return;
    if(sitesResult.error){setError(say(sitesResult.error));setBusy(false);return}
    if(!Array.isArray(sitesResult.data)){setError("Sites could not be confirmed.");setBusy(false);return}
    const sites=sitesResult.data;
    const params=new URLSearchParams(location.search),requestedView=params.get("view");
    if(params.getAll("view").length>1||(params.has("view")&&!VALID_VIEWS.has(requestedView))||invalidCalendarLink(params)||(params.has("date")&&requestedView&&requestedView!=="yesterday")){
      setError("This link does not identify a single valid report period. Choose the latest completed day or check the original link.");setBusy(false);return
    }
    if(VALID_VIEWS.has(requestedView))setView(requestedView);
    const requestedDate=params.get("date")||"";
    if(/^\d{4}-\d{2}-\d{2}$/.test(requestedDate))setRequestedReportDate(requestedDate);
    const requestedSite=params.get("site")||selectedSiteId()||"";
    const explicitSites=params.getAll("site");
    if(explicitSites.length&&(explicitSites.length!==1||!explicitSites[0]||!allowedSite(sites,requestedSite))){setError("Requested site unavailable. Choose a site in navigation.");setBusy(false);return}
    const resolvedSite=allowedSite(sites,requestedSite)?requestedSite:(sites[0]?.id||"");
    if(!resolvedSite){setBusy(false);return}
    const resolved=sites.find(s=>String(s.id)===String(resolvedSite))||null;
    rememberSite(resolvedSite,resolved?.name||"");
    
    // A current-day navigation context cannot select a completed report while the site is open.
    let latest=false;
    if(requestedView==="yesterday"&&resolved?.timezone&&requestedDate===dateInZone(resolved.timezone)){
      const day=await sb.rpc("wl_my_business_day_v2",{p_site_id:resolvedSite,p_date:requestedDate}).then(x=>x,()=>null);
      if(!live)return;
      const d=day?.data;
      if(!day?.error&&d?.site_id===resolvedSite&&d.date===requestedDate&&d.complete===false){
        params.delete("date");setRequestedReportDate("");latest=true;
      }
    }
    setSiteId(resolvedSite);setSite(resolved);
    if(latest||requestedSite!==resolvedSite){
      params.set("site",resolvedSite);
      if(!params.get("view"))params.set("view",requestedView||"yesterday");
      history.replaceState(null,"",`${location.pathname}?${params.toString()}${location.hash||""}`);
    }
  })().catch(e=>{if(live){setError(say(e)||"WatchLog could not load this report.");setBusy(false)}});return()=>{live=false}},[]);

  useEffect(()=>{
    if(!siteId)return;
    let live=true;
    (async()=>{
      setBusy(true);setAnswer("");setReadingBusy(false);setRefresh({busy:false,message:""});setResolvedDate("");setSnapshot(null);setReportWindow(null);setHistoryUnavailable(false);setRestaurant(null);setRestaurantSecurity(null);setRestaurantPeriod(null);setRestaurantBusiness(null);setRestaurantBusinessPeriod(null);setOfficeDay(null);setOfficePeriod(null);setError("");
      // 0206 audit: the written reading takes ~15 s; the report's figures show first and the reading follows.
      const reading=(prompt)=>{
        setReadingBusy(true);
        sb.functions.invoke("watchlog-ai",{body:{prompt,site_id:siteId,conversation_id:null}}).then(ai=>{
          if(!live)return;
          setReadingBusy(false);
          if(!(ai.error||ai.data?.error))setAnswer(ai.data?.answer||"");
        },()=>{if(live)setReadingBusy(false)});
      };
      const sb=supabase();
      const [cfg,ctx,aiCtx]=await Promise.all([
        sb.rpc("wl_restaurant_site_config",{p_site_id:siteId}),
        sb.rpc("wl_my_site_context",{p_site_id:siteId}),
        sb.rpc("wl_ai_context",{p_site_id:siteId})
      ]);
      if(!live)return;
      const restaurantEnabled=!cfg.error&&cfg.data?.enabled===true;
      const config=restaurantEnabled?(cfg.data||null):null;
      setRestaurantConfig(config);
      const context=!ctx.error?(ctx.data||null):null;
      setSiteContext(context);
      setSiteAi(!aiCtx.error?(aiCtx.data||null):null);
      // One registry selects the profile and composer for every site type, restaurant included.
      const selected=selectSiteProfile({restaurantConfig:config,contextType:context?.site_type,studioType:site?.site_type});
      const restaurantLayout=selected.composer==="restaurant";
      const businessType=selected.composer==="business"?selected.key:null;
      const officeEnabled=Boolean(businessType);
      // A period source that is not available yet (e.g. wl_site_period before its migration) is "not
      // available", never an error page; offices keep failing loudly on their established period.
      async function loadPeriod(window){
        const res=await sb.rpc(selected.period.rpc,{p_site_id:siteId,...window});
        if(res.error&&selected.period.rpc!=="wl_office_period")return{data:{enabled:false,site_type:businessType},error:null};
        return res;
      }
      const OFFICE_PROMPTS_FOR=typePrompts(businessType);
      const officeLayout=officeEnabled&&(context?.reporting_prefs?.report_layout_profile==="office_ops_v1"||true);

      let savedWindow=null;
      if(view==="yesterday"||view==="week"||view==="monthly"){
        const windowDays=view==="monthly"?30:7;
        const windowEnd=view==="yesterday"&&requestedReportDate?requestedReportDate:null;
        const wr=await sb.rpc("wl_my_report_window",{p_site_id:siteId,p_days:windowDays,p_end_date:windowEnd});
        if(!live)return;
        if(!wr.error&&scopedWindow(wr.data,siteId,windowDays,windowEnd)){
          savedWindow=wr.data;
          setReportWindow(savedWindow);
        }else if(view==="yesterday"){setHistoryUnavailable(true)}else{
          setBusy(false);setError(wr.error?"Could not load the selected report period.":"Saved reports did not match this site and period.");return;
        }
      }

      if(officeLayout&&view==="week"){
        const period=await loadPeriod({p_days:7,p_working_only:true});
        if(!live)return;
        if(period.error){setBusy(false);setError(say(period.error));return}
        setOfficePeriod(period.data||null);
        setBusy(false);
        reading(OFFICE_PROMPTS_FOR.week);
        return;
      }

      if(restaurantLayout&&view==="week"){
        const structured=savedWindow?.structured_restaurant_metrics||null;
        const [period,businessPeriod]=await Promise.all([
          structured?Promise.resolve({data:structured,error:null}):sb.rpc("wl_restaurant_period",{p_site_id:siteId,p_days:7,p_end_date:null}),
          sb.rpc("wl_restaurant_business_period_v2",{p_site_id:siteId,p_days:7,p_end_date:null})
        ]);
        if(!live)return;
        if(period.error){setBusy(false);setError(say(period.error));return}
        setRestaurantPeriod(period.data||null);
        if(!businessPeriod.error)setRestaurantBusinessPeriod(businessPeriod.data||null);
        setBusy(false);
        return;
      }

      if(officeLayout&&view==="monthly"){
        const period=await loadPeriod({p_days:30,p_working_only:false});
        if(!live)return;
        if(period.error){setBusy(false);setError(say(period.error));return}
        setOfficePeriod(period.data||null);
        setBusy(false);
        reading(OFFICE_PROMPTS_FOR.monthly);
        return;
      }

      if(restaurantLayout&&view==="monthly"){
        const structured=savedWindow?.structured_restaurant_metrics||null;
        const [period,businessPeriod]=await Promise.all([
          structured?Promise.resolve({data:structured,error:null}):sb.rpc("wl_restaurant_period",{p_site_id:siteId,p_days:30,p_end_date:null}),
          sb.rpc("wl_restaurant_business_period_v2",{p_site_id:siteId,p_days:30,p_end_date:null})
        ]);
        if(!live)return;
        if(period.error){setBusy(false);setError(say(period.error));return}
        setRestaurantPeriod(period.data||null);
        if(!businessPeriod.error)setRestaurantBusinessPeriod(businessPeriod.data||null);
        setBusy(false);
        return;
      }

      if(view==="yesterday"){
        let date=requestedReportDate||"",rest=null;
        if(!requestedReportDate){
          const resolved=await sb.rpc("wl_my_last_completed_business_date",{p_site_id:siteId});
          if(!live)return;
          if(!resolved.error&&resolved.data)date=String(resolved.data);
          else {setBusy(false);setError("The last completed business date could not be established. Choose a saved report from the report history.");return;}
        }
        setResolvedDate(date);
        if(restaurantEnabled){
          const [rr,securityDay,businessDay]=await Promise.all([
            sb.rpc("wl_restaurant_day",{p_site_id:siteId,p_date:date}),
            sb.rpc("wl_my_daily_intelligence",{p_site_id:siteId,p_date:date}),
            sb.rpc("wl_restaurant_business_day_v2",{p_site_id:siteId,p_date:date})
          ]);
          if(!live)return;
          if((rr.data?.enabled&&rr.data.service_date!==date)||(businessDay.data?.enabled&&(businessDay.data.site_id!==siteId||businessDay.data.service_date!==date))||
             (securityDay.data&&(securityDay.data.meta?.site_id!==siteId||securityDay.data.meta?.date!==date))){
            setError("Service-day records did not match this site and date.");setBusy(false);return;
          }
          if(!rr.error)rest=rr.data||null;
          if(!businessDay.error)setRestaurantBusiness(businessDay.data||null);
          if(!securityDay.error){
            const d=securityDay.data||{};
            setRestaurantSecurity({incidents:d.incidents||[],attention:d.attention||{},coverage:d.coverage||{}});
          }
        }
        if(officeEnabled){
          const od=await sb.rpc("wl_my_daily_intelligence",{p_site_id:siteId,p_date:date});
          if(!live)return;
          if(od.error){setBusy(false);setError(say(od.error));return}
          if(od.data?.meta?.site_id!==siteId||od.data?.meta?.date!==date){setError("Daily observations did not match this site and date.");setBusy(false);return}
          setOfficeDay(od.data);
        }
        const report=await sb.rpc("wl_my_report_snapshot",{p_site_id:siteId,p_date:date});
        if(!live)return;
        if(!report.error&&scopedReport(report.data,siteId,date)&&
            (!report.data.payload.business_measurements||report.data.site_id===siteId))setSnapshot(report.data);
        else if(report.error||report.data){
          setRestaurant(null);setOfficeDay(null);setRestaurantBusiness(null);setRestaurantSecurity(null);
          setError(report.error?say(report.error):"The saved report date could not be verified.");setBusy(false);return;
        }
        setRestaurant(report.data?.payload?.restaurant||rest);
        if(restaurantLayout){
          setBusy(false);
          return;
        }
        setBusy(false);
        if(officeLayout&&!report.error&&scopedReport(report.data,siteId,date)&&!report.data?.payload?.business_measurements)reading("Explain the saved report for "+date+". "+REPORT_STYLE);
        return;
      }

      if(officeLayout&&view==="daily"){
        const od=await sb.rpc("wl_my_daily_intelligence",{p_site_id:siteId,p_date:null});
        if(!live)return;
        if(od.error){setBusy(false);setError(say(od.error));return}
        setOfficeDay(od.data||null);
        setBusy(false);
        reading(OFFICE_PROMPTS_FOR.daily);
        return;
      }

      if(restaurantLayout&&view==="daily"){
        const [rr,securityDay,businessDay]=await Promise.all([
          sb.rpc("wl_restaurant_day",{p_site_id:siteId,p_date:null}),
          sb.rpc("wl_my_daily_intelligence",{p_site_id:siteId,p_date:null}),
          sb.rpc("wl_restaurant_business_day_v2",{p_site_id:siteId,p_date:null})
        ]);
        if(!live)return;
        if(rr.error){setBusy(false);setError(say(rr.error));return}
        setRestaurant(rr.data||null);
        if(!businessDay.error)setRestaurantBusiness(businessDay.data||null);
        if(!securityDay.error){
          const d=securityDay.data||{};
          setRestaurantSecurity({incidents:d.incidents||[],attention:d.attention||{},coverage:d.coverage||{}});
        }
        setBusy(false);
        return;
      }

      // Unclassified sites use scoped, structured results only.
      if(view==="daily"){
        const zone=site?.timezone||context?.timezone;
        if(!zone){setError("Confirm the site time zone to see today's activity.");setBusy(false);return}
        const day=dateInZone(zone);
        const result=await sb.rpc("wl_my_room_occupancy_v2",{p_site_id:siteId,p_date:day});
        if(!live)return;
        const activity=!result.error&&checkedActivity(result.data,siteId,day,zone);
        if(!activity)setError("Today's activity could not be verified for this site.");
        else setOfficeDay(activity);
      }
      setBusy(false);
    })().catch(()=>{if(live){setBusy(false);setError("Unable to load report. Please retry.")}});
    return()=>{live=false};
  },[siteId,site?.timezone,view,requestedReportDate]);

  const profile=selectSiteProfile({restaurantConfig,contextType:siteContext?.site_type,studioType:site?.site_type});
  const isRestaurant=profile.composer==="restaurant";
  // Backward-compatible alias while customer-workspace transitions to the site-type name.
  const isChaiWalaRestaurant=isRestaurant;
  // isOffice: the site uses the office-model working-day reports (office, warehouse, factory, retail).
  const siteType=profile.key;
  const isOffice=profile.composer==="business";
  return{siteType,profile,siteAi,email,siteId,site,view,setView:selectView,requestedReportDate,resolvedDate,refresh,checkSavedDay,answer,snapshot,historyUnavailable,reportWindow,restaurant,restaurantSecurity,restaurantPeriod,restaurantBusiness,restaurantBusinessPeriod,restaurantConfig,isRestaurant,isChaiWalaRestaurant,officeDay,officePeriod,siteContext,isOffice,busy,readingBusy,error};
}
