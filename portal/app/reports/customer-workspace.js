"use client";
import {plot as activityPlot} from "../home/factory-model.mjs";
import {factorySite} from "../factory-route.mjs";
import {savedReviewExplanation} from "../owner/review-availability.mjs";
import {useEffect,useState} from "react";
import RichText from "../rich-text";
import {freshView,withSite} from "../site-context";
import {supabase,say} from "../../lib/supabase";
import {VisualKpis,VisualBars,VisualPanel} from "../owner/dashboard-visuals";
import {reportReadiness,setupNeeded} from "./report-readiness.mjs";
import useReport from "./use-report";
import SavedPeriod from "./saved-period";
import {visitReportLines} from "./visit-report-model.mjs";
import {goalReportLines} from "./goal-report-model.mjs";
import {attendanceReportLines} from "./attendance-report-model.mjs";
import {dayObservation,observedCount,observedPeriodSum} from "./report-observation-model.mjs";
import {frozenBusinessMeasurements,savedConcernStatus,requiresFrozenReport} from "./frozen-business-measurements.mjs";
import UnifiedRestaurantReport from "./unified-restaurant-report";
import IndustryPeriod from "../owner/industry-period";
import {deriveSiteDay,eligible,askQuestions,acceptPeriod,periodMeasure,periodAreas} from "../owner/site-profiles";
import {SiteOperations,SiteRailFacts,operationalLead} from "../owner/site-modules";
import {coverageTruth,OwnerPage,Lead,Section,Row,Metrics,Status,Ledger,RailSection,Stat,Figure,Summary,Bars,HBars,Compare,Delta,Empty,Loading,Notice,fmt as fmtN,wasLabel,wasPct} from "../owner/ui";
import {clock12} from "../time";

const VIEWS=[["daily","Today"],["yesterday","Completed day"],["week","7 days"],["monthly","30 days"],["executive","Executive"]];
const RESTAURANT_VIEWS=[["daily","Today"],["yesterday","Completed day"],["week","Last 7 days"],["monthly","Last 30 days"]];
const OFFICE_VIEWS=[["daily","Today"],["yesterday","Completed day"],["week","Last 7 days"],["monthly","Last 30 days"]];
function dateLabel(v){if(!v)return"—";try{return new Intl.DateTimeFormat("en-PK",{timeZone:"UTC",weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(new Date(v+"T00:00:00Z"))}catch{return String(v)}}
function shortDate(v){if(!v)return"—";try{return new Intl.DateTimeFormat("en-PK",{timeZone:"UTC",day:"numeric",month:"short"}).format(new Date(v+"T00:00:00Z"))}catch{return String(v)}}
function val(v,suffix=""){return v==null?"—":String(v)+suffix}
function num(v){return v==null||Number.isNaN(Number(v))?null:Number(v)}
function coverageLabel(v){const n=num(v);return n==null?"—":Math.round(n*100)+"%"}
function signed(v,suffix=""){const n=num(v);if(n==null)return"—";return(n>0?"+":"")+String(n)+suffix}

function dayShort(v){if(!v)return"—";try{return new Intl.DateTimeFormat("en-PK",{timeZone:"UTC",weekday:"short"}).format(new Date(v+"T00:00:00Z"))}catch{return String(v)}}

// ---------------------------------------------------------------------------------------------
// Owner Reports (Signal Ledger). Decision first: period + one-sentence conclusion + required action,
// then Security → Operations → What changed → Recommended action, with method and detail one step away.
// Code counts and decides; the saved report's own summary (AI-written) is shown, never re-derived.
// ---------------------------------------------------------------------------------------------

function firstSentences(text,n=2){
  const t=String(text||"").replace(/\s+/g," ").trim();
  if(!t)return"";
  const parts=t.match(/[^.!?]+[.!?]+(\s|$)/g);
  return parts?parts.slice(0,n).join("").trim():t;
}
function plural(n,one,many){return n+" "+(n===1?one:many)}
function sevTone(v){const s=String(v||"").toLowerCase();return s==="critical"?"bad":s==="attention"||s==="warning"?"warn":s==="none"||s==="clear"?"ok":"unknown"}

// Day facts. Offices read the office brief (office semantics); every other business profile reads only the
// site-neutral governed keys (access windows, day boundaries, after-hours), never data.office.
function siteNeutralDay(data,siteDay){
  const eps=(data.access_windows||[]).filter(e=>e.object_class!=="vehicle");
  const byCamera={};for(const e of eps){const k=e.camera||"Camera";byCamera[k]=(byCamera[k]||0)+1}
  const peak=siteDay&&siteDay.peakHour!=null?siteDay.timeline.find(t=>t.hour===siteDay.peakHour):null;
  return{activity:eps.length,activityLabel:"Busy periods",activityNote:"a busy period can include several people",
    peak:peak?{hour:peak.hour,count:peak.episodes,unit:"busy periods"}:null,
    byArea:Object.entries(byCamera).sort((a,b)=>b[1]-a[1]).map(([camera,events])=>({camera,events}))};
}
function OfficeDayReport({data,periodLabel,title="Operations",dayNoun="working day",showAreas=true,profile,siteDay}){
  if(!data)return <Empty title={"No structured activity intelligence is available for this "+dayNoun+" yet."}>The report fills in once monitoring for the day is complete.</Empty>;
  const office=data.office||{},attn=data.attention||{},bounds=data.day_boundaries||{};
  const neutral=profile&&profile.key!=="office"?siteNeutralDay(data,siteDay):null;
  const byArea=neutral?neutral.byArea:(office.by_area||[]),restricted=data.restricted||[];
  const {coverage:covR,activity,afterHours}=dayObservation(data,neutral);
  const restrictedEpisodes=restricted.reduce((n,x)=>n+Number(x.episodes||0),0);
  const peak=neutral?neutral.peak:(office?.peak_hour?.hour==null?null:{hour:office.peak_hour.hour,count:office.peak_hour.count,unit:"times seen"});
  const verifiedStart=Boolean(siteDay?.opening?.verified);
  // 0191: with business hours, first/last activity and after-hours come from person detections within them.
  const hoursModel=bounds.model==="working_hours_detections";
  // Nothing monitored -> no counts at all: a 0 here would read as "verified quiet day".
  const unmonitored=covR===0;
  const afterKnown=afterHours!==null;
  return <Section title={title} note={periodLabel+" · "+(neutral?neutral.activityNote:"the same person can be seen many times")}>
    {unmonitored&&<p className="ow-muted" style={{fontSize:13,margin:"0 0 10px"}}>Not monitored: no coverage was confirmed for this {dayNoun}.</p>}
    <Metrics items={[
      {value:activity===null?null:fmtN(activity),label:neutral?neutral.activityLabel:"Times people were seen",note:neutral?neutral.activityNote:"the same person can be seen many times",primary:true,unknown:unmonitored?"Not monitored":"Not verified"},
      {value:afterKnown?fmtN(afterHours):null,label:hoursModel?"Seen after hours":"Seen after hours",note:hoursModel?"times people were seen outside working hours":data?.after_hours?.verified===false&&afterKnown?"monitored time only":"outside configured hours",unknown:unmonitored?"Not monitored":"Not verified"},
      {value:covR>0&&peak?String(peak.hour).padStart(2,"0")+":00":null,label:"Peak activity hour",note:covR>0&&peak&&peak.count!=null?fmtN(peak.count)+" "+peak.unit:undefined,unknown:"Not observed"},
      {value:bounds.opening_at||null,label:hoursModel?"First activity in working hours":verifiedStart?"Opening activity":"First observed activity",note:hoursModel?"first person seen after opening":verifiedStart?"earlier part of the day verified":"not proof of the operating start",unknown:"Not observed"},
      {value:bounds.closing_at||null,label:hoursModel?"Last activity in working hours":"Last observed activity",note:hoursModel?"last person seen before closing":undefined,unknown:"Not observed"},
    ]}/>
    {showAreas&&byArea.length>0&&<div style={{marginTop:18}}><HBars question="Activity by monitored camera" items={byArea.slice(0,6).map((a,i)=>({key:(a.camera||"area")+i,label:a.camera||"Area",value:a.events}))}/></div>}
    {restrictedEpisodes>0&&<p className="ow-muted" style={{fontSize:12.5,marginTop:10}}>{"People were seen in restricted areas "+plural(restrictedEpisodes,"time","times")}{Number(attn.critical||0)?", "+plural(Number(attn.critical),"critical item","critical items"):""}.</p>}
    <p className="ow-muted" style={{fontSize:12,marginTop:10}}>Time the cameras were not watched is left out, not counted as quiet.</p>
  </Section>;
}

function OfficePeriodReport({data,days,profile}){
  const dayNoun=profile?.dayNoun||"working day";
  // Only the profile's own governed period schema is read (office-period-v1 or site-period-v1).
  if(!acceptPeriod(profile,data))return <Empty title={"A period comparison is not available for this site yet."}>{profile&&profile.key!=="office"?"Each completed "+dayNoun+" report remains available under Yesterday. The "+days+"-day comparison for this site type has not been enabled.":"The period view fills in as completed working days are reported."}</Empty>;
  const s=data.summary||{},p=data.previous_period||{},c=data.comparison||{},daily=data.daily||[];
  const m=periodMeasure(profile),areas=periodAreas(profile,data);
  const observed=Number(s.observed_days||0),prevObserved=Number(p.observed_days||0),minimum=Math.min(4,Number(s.days||days));
  const comparable=observed>=minimum&&prevObserved>=minimum;
  const series=daily.map(d=>{const seen=Number(d.coverage_ratio||0)>0;return{label:days===7?dayShort(d.date):shortDate(d.date).replace(/ .*/,""),value:seen&&num(d[m.key])!=null?Number(d[m.key]):null,gap:!seen||num(d[m.key])==null,prev:!d.working_day&&seen,title:d.date+": "+(seen?fmtN(d[m.key])+" · "+m.note:"not observed")}});
  const working=daily.filter(x=>x.working_day),nonWorking=daily.filter(x=>!x.working_day);
  const sum=observedPeriodSum;
  return <>
    <Section title="What changed" note={(days===7?"Last 7 completed "+dayNoun+"s":"Last 30 completed days")+" vs the previous period"}>
      <div className="ow-grid2">
        <VisualPanel title={(profile?.comparisonLabel||"Times people were seen")+(days===7?" by "+dayNoun:" by day")} subtitle="Select a date for details. Unverified days are not zero."><VisualBars label={m.label} points={series.map((p,i)=>({...p,key:String(i),note:p.title+(p.prev?" (non-working day)":"")}))}/></VisualPanel>
        <div>{comparable?<Compare rows={[
          {label:m.label,note:m.note,current:s[m.key],previous:p[m.key],delta:c[m.delta],deltaLabel:wasLabel(s[m.key],c[m.delta])},
          {label:"Items to check",current:s.incidents_total,previous:p.incidents_total,delta:c.incidents_delta,deltaLabel:wasLabel(s.incidents_total,c.incidents_delta)},
          {label:"Seen after hours",note:"times people were seen outside working hours",current:s.after_hours_total,previous:p.after_hours_total,delta:c.after_hours_delta,deltaLabel:wasLabel(s.after_hours_total,c.after_hours_delta)},
          ...(num(s.avg_coverage_ratio)!=null&&num(p.avg_coverage_ratio)!=null?[{label:"Monitoring coverage",note:"period average",current:s.avg_coverage_ratio,previous:p.avg_coverage_ratio,delta:c.coverage_delta_points,deltaLabel:wasPct(s.avg_coverage_ratio,p.avg_coverage_ratio)}]:[])
        ]}/>:<Empty title="A reliable comparison is not ready yet.">{observed} of {val(s.days)} days observed now, {prevObserved} of {val(p.days)} before.</Empty>}
        {comparable&&<div className="ow-legend" style={{marginTop:10}}><span>This period</span><span className="prev">Previous period</span></div>}</div>
      </div>
      <p className="ow-muted" style={{fontSize:12,marginTop:10}}>{observed} of {val(s.days)} days observed. The same person can be seen many times; days the cameras were not watched are left out, not counted as zero.</p>
    </Section>
    {comparable&&areas.length>0&&<Section title="Area activity vs the previous period" note="How busy each area was · not output or sales">
      <Compare rows={areas.map(a=>({label:a.label,note:"people activity periods",current:a.current,previous:a.previous,delta:a.delta,deltaLabel:wasLabel(a.current,a.delta)}))}/>
    </Section>}
    <Section title="Period totals">
      <Metrics items={[
        {value:observed>0&&observedCount(s.incidents_total)!==null?fmtN(s.incidents_total):null,label:"Items to check",note:observedCount(s.critical_total)===null||observed<=0?"Not verified":s.critical_total?fmtN(s.critical_total)+" serious":"none serious"},
        {value:observed>0&&observedCount(s.after_hours_total)!==null?fmtN(s.after_hours_total):null,label:"Seen after hours",note:"times people were seen outside working hours"},
        {value:observed>0&&observedCount(s[m.key])!==null?fmtN(s[m.key]):null,label:m.label,note:m.note},
        days===30?{value:sum(working,m.key)===null?null:fmtN(sum(working,m.key)),label:"On "+dayNoun+"s",note:working.length+" "+dayNoun+"s"}:{value:coverageLabel(s.avg_coverage_ratio),label:"Average coverage"},
        // 0206 audit: on a day the site does not work every sighting is after hours, so show those, not a 0.
        ...(days===30?[{value:sum(nonWorking,"after_hours_count")===null?null:fmtN(sum(nonWorking,"after_hours_count")),label:"Seen on other days",note:nonWorking.length+" days · counted as after hours"}]:[]),
      ]}/>
    </Section>
  </>;
}

function ManagementReading({answer,label,busy}){
  if(!answer&&busy)return <p className="ow-muted" style={{fontSize:13,marginTop:14}} role="status">{(label||"WatchLog's reading of the period")+": WatchLog is writing it…"}</p>;
  if(!answer)return null;
  return <details className="ow-details"><summary>{label||"WatchLog's reading of the period"}</summary><div style={{fontSize:13.5,lineHeight:1.6,color:"var(--ow-text)"}}><RichText text={answer}/></div></details>;
}

// 0199: saved report incidents carry {type, camera, time, severity} and no title: show them grouped,
// in the owner's words ("Someone on site after hours - Reception, seen 6 times, 19:07-23:40").
const INCIDENT_TITLES={after_hours_presence:"Someone on site after hours",restricted_area_activity:"Someone in a restricted area",crowd:"A crowd gathered",object_removed:"An item was removed",object_left:"An item was left behind"};
const SEV_RANK={critical:3,high:3,warning:2,medium:2,attention:2,low:1,info:1};
export function securityCards(items=[]){
  const titled=[],groups=new Map();
  for(const x of items||[]){
    if(!x)continue;
    if(x.title){titled.push(x);continue}
    const type=x.type||x.incident_type||"incident",cam=x.camera||x.detail?.camera||"the site";
    const k=type+"|"+cam;
    const g=groups.get(k)||{type,cam,n:0,first:null,last:null,severity:"info"};
    g.n++;
    const t=String(x.time||"").slice(0,5);
    if(t){if(!g.first||t<g.first)g.first=t;if(!g.last||t>g.last)g.last=t}
    if((SEV_RANK[String(x.severity||"").toLowerCase()]||0)>(SEV_RANK[g.severity]||0))g.severity=String(x.severity).toLowerCase();
    groups.set(k,g);
  }
  const grouped=[...groups.values()].sort((a,b)=>(SEV_RANK[b.severity]||0)-(SEV_RANK[a.severity]||0)||b.n-a.n).map(g=>({
    title:(INCIDENT_TITLES[g.type]||String(g.type).replaceAll("_"," ").replace(/^./,c=>c.toUpperCase()))+" · "+g.cam,
    body:(g.n===1?"Seen once":"Seen "+g.n+" times")+(g.first?(g.n>1&&g.last&&g.last!==g.first?", "+g.first+"–"+g.last:" at "+g.first):"")+".",
    severity:g.severity}));
  return [...titled,...grouped];
}

function ReportIncidents({items,siteId,snapshot}){
  const date=snapshot?.report_date||snapshot?.payload?.report_date;
  const scoped=siteId&&(!snapshot?.site_id||snapshot.site_id===siteId)&&/^\d{4}-\d{2}-\d{2}$/.test(date);
  const ids=[...new Set(items.filter(x=>x&&(!x.site_id||x.site_id===siteId)).map(x=>String(x.operations_incident_id||"")).filter(x=>/^[1-9]\d{0,14}$/.test(x)))];
  return <><InsightCards items={securityCards(items)}/>
    {scoped&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
      {ids.map(id=><a key={id} className="ow-btn quiet small" href={withSite("/incidents/?incident="+id+"&reportDay="+date,siteId)}>Review incident {id}</a>)}
      {!ids.length&&<span>This report has no direct incident links. Choose the matching camera and time from the day’s list.</span>}
      <a className="ow-btn quiet small" href={withSite("/incidents/?reportDay="+date,siteId)}>View incidents for {date}</a>
    </div>}
  </>;
}

function InsightCards({items=[]}){
  if(!items.length)return null;
  return <div className="ow-rows">{items.map((f,i)=><Row key={`${f.title}-${i}`} tone={sevTone(f.severity)} title={f.title} body={f.body} meta={f.value?[f.value]:[]}/>)}</div>;
}

function SavedReportHistory({windowData,siteId,mode="period",excludeDate=""}){
  const rows=(windowData?.saved_reports||[]).filter(x=>x?.service_date&&String(x.service_date)!==String(excludeDate||""));
  if(!rows.length)return null;
  const shown=mode==="latest"?rows.slice(0,1):rows;
  return <Section title={mode==="latest"?"Most recent completed report":"Completed daily reports in this period"} count={mode==="latest"?null:rows.length}
    note={mode==="latest"?"No report was saved for the selected day.":undefined}>
    <div className="ow-rows">{shown.map((x,i)=>{
      const d=String(x.service_date||"");
      const h=(x.highlights||[])[0];
      return <Row compact key={(x.report_id||d||i)+"-"+i} tone="verified" title={dateLabel(d)} body={x.summary&&x.summary!=="Completed management report"?x.summary:(typeof h==="string"?h:(h?.body||h?.title||"Completed management report"))}
        action={<a href={withSite("/reports/?view=yesterday&date="+encodeURIComponent(d),siteId)}>Open report</a>}/>;
    })}</div>
  </Section>;
}

const RECOMMENDATION_RESPONSES=[
  ["accepted","Accept"],
  ["need_help","Need help"],
  ["not_now","Later"],
  ["not_relevant","Not relevant"],
];
const RECOMMENDATION_TEAM_STATUS={
  new:"Sent to WatchLog",
  in_progress:"WatchLog is following up",
  resolved:"Follow-up resolved",
  closed:"Closed",
};

function RecommendationFeedback({action,existing,siteId,reportId,reportDate,onSaved}){
  const[open,setOpen]=useState(false);
  const[choice,setChoice]=useState(existing?.response_code||"");
  const[note,setNote]=useState(existing?.client_note||"");
  const[showNote,setShowNote]=useState(Boolean(existing?.client_note));
  const[busy,setBusy]=useState(false);
  const[message,setMessage]=useState("");

  useEffect(()=>{
    setChoice(existing?.response_code||"");
    setNote(existing?.client_note||"");
    setShowNote(Boolean(existing?.client_note));
  },[existing?.response_code,existing?.client_note]);

  if(!action?.id||!siteId||!reportId)return null;

  const discussPrompt=`${reportDate?"In the saved report for "+reportDate+", discuss":"I want to discuss this recommendation from my WatchLog report:"} "${action.title}". Recommendation: ${action.body}. Explain why it matters, what practical options I have, and help me decide what to do next.`;
  const savedLabel=existing?.response_code?(RECOMMENDATION_RESPONSES.find(x=>x[0]===existing.response_code)?.[1]||existing.response_code)+(existing.team_status?" · "+(RECOMMENDATION_TEAM_STATUS[existing.team_status]||existing.team_status):""):"";

  async function save(){
    if(!choice){setMessage("Choose a response first.");return;}
    setBusy(true);setMessage("");
    const{data,error}=await supabase().rpc("wl_save_recommendation_feedback",{
      p_site_id:siteId,
      p_report_id:reportId,
      p_recommendation_id:action.id,
      p_response_code:choice,
      p_client_note:note.trim()||null,
    });
    setBusy(false);
    if(error){setMessage(say(error)||"Could not save your response.");return;}
    onSaved?.(data);
    setMessage("Response saved. WatchLog's team can now follow it up.");
  }

  return <div className="ow-feedback">
    <div className="ow-feedback-bar">
      <button type="button" className="ow-linkbtn" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{existing?.response_code?"Update response":"Respond"}</button>
      <a href={withSite("/ai/?prompt="+encodeURIComponent(discussPrompt),siteId)}>Discuss with WatchLog</a>
      {savedLabel&&<span className="ow-pill verified">Saved · {savedLabel}</span>}
    </div>
    {open&&<div className="ow-feedback-form">
      <div className="ow-choices" role="group" aria-label="Your response">{RECOMMENDATION_RESPONSES.map(([code,label])=><button type="button" aria-pressed={choice===code} key={code} onClick={()=>{setChoice(code);setMessage("");if(code==="need_help")setShowNote(true);}}>{label}</button>)}</div>
      <button type="button" className="ow-linkbtn" onClick={()=>setShowNote(v=>!v)}>{showNote?"Hide comment":"Add comment"}</button>
      {showNote&&<textarea maxLength={2000} rows={3} value={note} onChange={e=>setNote(e.target.value)} placeholder="Context for the WatchLog team: what you agree with, what should change, or where you need help."/>}
      <div className="ow-feedback-bar"><button type="button" className="ow-btn small" disabled={busy||!choice} onClick={save}>{busy?"Saving…":existing?.response_code?"Update response":"Send feedback"}</button>{message&&<span className="ow-muted" role="status">{message}</span>}</div>
    </div>}
  </div>;
}

function RecommendationRow({action,index,existing,siteId,reportId,reportDate,onSaved}){
  return <div className="ow-action">
    <span className="ow-action-n">{index+1}</span>
    <div>
      <h3>{action.title||"Action"}{action.priority&&<span className="ow-pill" style={{marginLeft:8}}>{action.priority}</span>}</h3>
      <p>{action.body||action.detail||action}</p>
      <RecommendationFeedback action={action} existing={existing} siteId={siteId} reportId={reportId} reportDate={reportDate} onSaved={onSaved}/>
    </div>
  </div>;
}

function PriorityActions({items=[],fallback=[],siteId,reportId,reportDate}){
  const rows=items.length?items:fallback.map((x,i)=>({id:null,title:"Action "+(i+1),body:x,priority:i===0?"Priority":"Next"}));
  const[feedback,setFeedback]=useState({});
  const[loadError,setLoadError]=useState("");

  useEffect(()=>{
    let live=true;
    if(!siteId||!reportId)return()=>{live=false};
    (async()=>{
      const{data,error}=await supabase().rpc("wl_my_recommendation_feedback",{p_site_id:siteId,p_report_id:reportId});
      if(!live)return;
      if(error){setLoadError(say(error)||"Could not load saved responses.");return;}
      const map={};
      for(const item of data?.items||[])map[item.recommendation_id]=item;
      setFeedback(map);setLoadError("");
    })();
    return()=>{live=false};
  },[siteId,reportId]);

  function saved(item){if(!item?.recommendation_id)return;setFeedback(v=>({...v,[item.recommendation_id]:item}));}

  if(!rows.length)return null;
  return <Section title="Recommended action" count={rows.length>1?rows.length:null} id="recommended-action">
    {loadError&&<Notice tone="warn">{loadError}</Notice>}
    <div className="ow-actions">{rows.slice(0,3).map((a,i)=><RecommendationRow key={(a.id||a.title||i)+"-"+i} action={a} index={i} existing={feedback[a.id]} siteId={siteId} reportId={a.report_id||reportId} reportDate={reportDate} onSaved={saved}/>)}</div>
    {rows.length>3&&<details className="ow-details"><summary>Show {rows.length-3} more improvements</summary><div className="ow-actions">{rows.slice(3).map((a,i)=><RecommendationRow key={(a.id||a.title||i)+"-"+i} action={a} index={i+3} existing={feedback[a.id]} siteId={siteId} reportId={a.report_id||reportId} reportDate={reportDate} onSaved={saved}/>)}</div></details>}
  </Section>;
}

function MonitoringDetail({coverage,cameras,restaurant}){
  if(!coverage?.status&&!coverage?.summary&&!cameras?.length)return null;
  return <details className="ow-details">
    <summary>{restaurant?"Observation window and key areas":"Monitoring detail and key areas"}</summary>
    <div>
      {(coverage?.summary||coverage?.note)&&<p style={{fontSize:13,marginBottom:12}}><b>{coverage.status||"Coverage"}{coverage.period?" · "+coverage.period:""}.</b> {coverage.summary||""} {coverage.note||""}</p>}
      {cameras?.length>0&&<table className="ow-table"><thead><tr><th>Area</th><th>Status</th><th>When</th><th>What it means</th></tr></thead><tbody>{cameras.map((c,i)=><tr key={`${c.camera}-${i}`}>
        <td><b>{c.camera}</b><small>{c.assessment}</small></td>
        <td><Status tone={/attention|partial|not/i.test(c.status||"")?"warn":/cover/i.test(c.status||"")?"verified":"unknown"}>{c.status||"Covered"}</Status></td>
        <td>{c.period||"—"}</td><td>{c.management_view||"Routine"}</td></tr>)}</tbody></table>}
    </div>
  </details>;
}

// The saved daily management brief for a completed day.
// 0181: analytics this customer asked for (for example people entering and leaving), counted by the
// daily review from the cameras the site named. Shown only when the site has any.
// People module (0212): the day's staff and visitors in counts. Names stay on the People page.
export function staffLines(st){
  if(!st)return [];
  const out=[{value:Number.isSafeInteger(st.present)&&Number.isSafeInteger(st.on_list)&&st.on_list>0?st.present+" of "+st.on_list:null,label:"Staff recognised",note:"Recorded sightings, not attendance"}];
  const late=Number.isSafeInteger(st.stayed_late_count)&&st.stayed_late_count>=0?st.stayed_late_count:Array.isArray(st.stayed_late)?st.stayed_late.length:null;
  if(late!==null)out.push({value:String(late),label:"Staff flagged outside working hours",note:"Based on the saved schedule and sightings, not continuous presence"});
  if(Number.isSafeInteger(st.visitors)&&st.visitors>=0)out.push({value:String(st.visitors),label:"Unidentified sighting groups",note:"Not a count of unique visitors"});
  return out;
}
function StaffDay({staff,siteId}){
  if(!staff)return null;
  const n=Number(staff.to_confirm||0);
  return <Section title="Staff observations" note="From people recognition · names are on the People page"
    action={<a className="ow-btn quiet small" href={withSite("/people/",siteId)}>Open People</a>}>
    <Metrics items={staffLines(staff)}/>
    {n>0&&<p className="ow-muted" style={{fontSize:13,marginTop:10}}>{n===1?"1 face needs":n+" faces need"} your confirmation on the People page.</p>}
  </Section>;
}

function CustomMetrics({items}){
  // 0192: value null = the count could not be confirmed; show a dash, never a false zero.
  const rows=(items||[]).filter(x=>x&&x.label&&(typeof x.value==="number"||x.value===null))
    // 0205 audit: a count the review could not confirm on this day is left out, not shown as a dash with an apology.
    .filter(x=>typeof x.value==="number");
  if(!rows.length)return null;
  return <Section title="Your custom analytics" count={rows.length>1?rows.length:null}>
    <div className="ow-rows">{rows.map(x=><Row key={x.key||x.label} compact tone="info" title={x.label}
      body={x.note||null} action={typeof x.value==="number"?<b style={{fontSize:20}}>{fmtN(x.value)}</b>
        :<b style={{fontSize:20}} title="Not confirmed">—</b>}/>)}</div>
  </Section>;
}


function RecentActivity({siteId,date}){
 const [hours,setHours]=useState([]);
 useEffect(()=>{
  let live=true;
  (async()=>{
   const sb=supabase();
   const role=await sb.rpc("wl_my_role");
   if(!live||role.error||!["owner","admin"].includes(role.data))return;
   const profile=await sb.rpc("wl_analytics_studio");
   if(!live||profile.error||!profile.data?.can_manage||!factorySite(profile.data,siteId))return;
   const {data,error}=await sb.rpc("wl_factory_estimate_day",{p_site:siteId,p_date:date});
   if(!live||error||data?.source!=="local_estimate"||data.site_id!==siteId||data.date!==date||!Array.isArray(data.hours))return;
   const rows=data.hours.filter(h=>Number.isSafeInteger(h?.peak)&&h.peak>0&&h.peak<=500&&
     Number.isInteger(h.estimated)&&h.estimated>0&&h.estimated<=4&&Number.isFinite(Date.parse(h.start_at))&&
     new Date(Date.parse(h.start_at)+18000000).toISOString().slice(0,10)===date);
   setHours(rows);
  })().catch(()=>{if(live)setHours([])});
  return ()=>{live=false};
 },[siteId,date]);
 if(!hours.length)return null;
 const max=Math.max(...hours.map(h=>h.peak));
 return <Section title="Estimated activity" note={"Separate from the saved report for "+dateLabel(date)+". Highest estimated number of people visible together in one area. Attendance and full-day totals remain unconfirmed."}>
  {hours.map(h=><div className="ow-estimate" key={h.start_at}>
   <time dateTime={h.start_at}>{new Intl.DateTimeFormat("en-GB",{hour:"2-digit",minute:"2-digit",timeZone:"Asia/Karachi"}).format(new Date(h.start_at))} PKT</time>
   <span aria-hidden="true"><i style={{width:(100*h.peak/max)+"%"}}/></span>
   <strong>{plural(h.peak,"person","people")}</strong>
  </div>)}
 </Section>;
}

function AreaMeasures({rows}){
 const maxima=new Map();
 for(const r of rows)maxima.set(r.unit,Math.max(maxima.get(r.unit)||0,r.value));
 return <div className="ow-area-measures">{rows.map((r,i)=><div key={r.key||i}>
   <strong>{r.label}</strong>
   <div>{r.value} {r.value===1?r.unit.replace(/^people\b/,"person"):r.unit}</div>
   <small className="ow-muted">Based on {/(?:observations?|snapshots?|images?|frames?)$/i.test(r.denominator_unit)
    ?plural(r.denominator,"observation","observations"):r.denominator+" "+r.denominator_unit}</small>
   <span aria-hidden="true"><i style={{width:(100*r.value/(maxima.get(r.unit)||1))+"%"}}/></span>
 </div>)}</div>;
}

function FrozenBusinessReport({snapshot,siteId,measurements,windowData,state}){
 const p=snapshot.payload,concerns=savedConcernStatus(p),incidents=concerns.rows,actions=p.action_items||[],priority=p.priority_actions||[];
 const explanation=savedReviewExplanation(p);
 const c=measurements.coverage,ratio=c?.known===true&&typeof c.coverage_ratio==="number"?c.coverage_ratio:null;
 return <>
  {p.staff&&p.staff.date===measurements.date&&(p.staff.site_id==null||p.staff.site_id===siteId)&&
    (p.staff.site?.id==null||p.staff.site.id===siteId)&&<Section title="People in this saved report" note="Sightings can repeat. Use the register for attendance.">
      <p>{Number.isSafeInteger(p.staff.visitors)&&p.staff.visitors>0?<><strong>{p.staff.visitors.toLocaleString("en-PK")} sighting groups</strong> recorded.</>:"No positive sighting group count was saved. Footfall remains unknown."}</p>
      {p.staff.on_list===0&&<p>Attendance cannot be inferred.</p>}
    </Section>}
  <Section title="Check the day against site records" note="Later changes leave this report unchanged.">
    {p.business_measurements?.window?.source==="unconfigured"&&<p role="status">Operating hours were not configured for this report. Confirm the calendar before comparing shifts.</p>}
    <nav className="ow-next" aria-label="Compare daily sources">
      <a href={withSite("/people/?date="+encodeURIComponent(measurements.date),siteId)}>Visit register for {measurements.date}</a>
      <a href={withSite("/people/?tab=today&date="+encodeURIComponent(measurements.date),siteId)}>Camera observations for {measurements.date}</a>
      <a href={withSite("/setup/?step=cameras",siteId)}>Check camera selection</a>
      {p.business_measurements?.window?.source==="unconfigured"&&<a href={withSite("/business-profile/",siteId)}>Confirm operating hours</a>}
    </nav>
    <p className="ow-muted">Check entry and dispatch totals against site records.</p>
  </Section>
  {(actions.length>0||priority.length>0)&&<PriorityActions items={actions} fallback={priority} siteId={siteId} reportId={snapshot.report_id} reportDate={measurements.date}/>}
  <Section id="saved-security" title="Recorded security concerns">{concerns.message&&<p role="status">{concerns.message}</p>}{incidents.length?<ReportIncidents items={incidents} siteId={siteId} snapshot={snapshot}/>:!concerns.message?<Empty title="No individual concern details saved."/>:null}</Section>
  {explanation&&<Section title="Coverage gaps"><div className="notice warn" role="status">{explanation.map((line,i)=><p key={i}>{line}</p>)}</div></Section>}
  <Section id="saved-measurements" title={state==="reviewed"?"Business activity we could verify":"Activity by area"} note={"Saved report for "+dateLabel(measurements.date)+". Observed periods only. People may appear more than once."}>
   {measurements.rows.length?<AreaMeasures rows={measurements.rows}/>:<Empty title="No qualified measurements were available when this report was saved."/>}
  </Section>
  <Section title="Monitoring availability"><p>{ratio===null?"Coverage not verified":Math.round(ratio*10000)/100+"% of "+(c.coverage_basis==="camera_time"?"camera time":"scheduled operating time")+" verified"}. Unobserved time remains unknown.</p><Ledger ratio={ratio}/></Section>
  <details className="wl-fold"><summary>Operating notes and questions</summary><Section title="Saved operating observations">{Array.isArray(p.site_insights)&&p.site_insights.length?<InsightCards items={p.site_insights}/>:<Empty title={state==="empty"?"No operating observations were saved.":"No separate operating notes are available."}/>}</Section>
  <Section title="Ask WatchLog about this report" note="Questions use this saved report date only."><div className="ow-ask">{[["Explain this report","Explain the saved report for "],["What should I do first?","What priority action is recorded in the saved report for "],["What could WatchLog not verify?","Explain monitoring coverage in the saved report for "]].map(([label,prompt])=><a key={label} href={withSite("/ai/?prompt="+encodeURIComponent(prompt+measurements.date),siteId)}>{label}</a>)}</div></Section>
  </details><details className="wl-fold"><summary>More monitoring detail and saved reports</summary><Section title="Saved monitoring detail" note="Original report-window evidence, separate from qualified operating-period coverage."><MonitoringDetail coverage={p.coverage||{}} cameras={p.camera_coverage||[]} restaurant={p.site_type==="restaurant"}/></Section>
  <SavedReportHistory windowData={windowData} siteId={siteId} excludeDate={measurements.date}/></details>
 </>;
}

function EvidenceReport({snapshot,siteId,activity}){
  const p=snapshot?.payload||{},incidents=p.incidents||[],coverage=p.coverage||{},cameras=p.camera_coverage||[],insights=p.site_insights||[],actionItems=p.action_items||[],actions=p.priority_actions||[];
  const restaurant=p.site_type==="restaurant"||p.report_profile==="restaurant_business_owner_v1";
  const exceptions=incidents.filter(x=>sevTone(x.severity)==="warn"||sevTone(x.severity)==="bad");
  return <>
    <Section title="Security" count={securityCards(exceptions).length||null} first>
      {incidents.length?<ReportIncidents items={incidents} siteId={siteId} snapshot={snapshot}/>:<Empty title="No security exception recorded in the available coverage."/>}
    </Section>
    {/* With structured day activity below, an empty saved-observations box would read as "nothing happened". */}
    {(insights.length>0||!activity)&&<Section title={restaurant?"Business":"Operations"}>
      {insights.length?<InsightCards items={insights}/>:<Empty title="No operating observations were saved for this day."/>}
    </Section>}
    <StaffDay staff={p.staff} siteId={siteId}/>
    <CustomMetrics items={p.custom_metrics}/>
    {activity||null}
    {(actionItems.length>0||actions.length>0)&&<PriorityActions items={actionItems} fallback={actions} siteId={siteId} reportId={snapshot?.report_id} reportDate={snapshot?.report_date}/>}
    <MonitoringDetail coverage={coverage} cameras={cameras} restaurant={restaurant}/>
  </>;
}

function reportLead(r){
  const snap=r.snapshot?.payload||{};
  const savedIncidents=(snap.incidents||[]).filter(x=>["warn","bad"].includes(sevTone(x.severity)));
  const covRatio=num(snap?.coverage?.coverage_ratio)??num(r.officeDay?.coverage?.coverage_ratio);
  const cov=covRatio==null?null:Math.round(Math.max(0,Math.min(1,covRatio))*100);
  const covText=cov==null?(snap?.coverage?.period?"monitoring "+snap.coverage.period:"monitoring not verified"):"monitoring "+cov+"% verified";
  if(r.isOffice&&(r.view==="week"||r.view==="monthly")){
    const s=acceptPeriod(r.profile,r.officePeriod)?r.officePeriod.summary:null;if(!s)return null;
    const items=Number(s.incidents_total||0),crit=Number(s.critical_total||0),after=Number(s.after_hours_total||0);
    const pc=num(s.avg_coverage_ratio);
    return{tone:crit?"bad":items||after?"warn":"ok",
      title:(items?fmtN(items)+(items===1?" item to check":" items to check"):"Nothing to check")+" · "+(after?"seen "+fmtN(after)+(after===1?" time":" times")+" after hours":"nobody seen after hours"),
      body:(pc==null?"Coverage not verified":"Average coverage "+Math.round(pc*100)+"%")+" across "+plural(Number(s.observed_days||0),"observed day","observed days")+"."};
  }
  if(r.view==="yesterday"||(r.isOffice&&r.view==="daily")){
    const attn=r.officeDay?.attention||{};
    const n=savedIncidents.length||Number(attn.critical||0)+Number(attn.warning||0);
    const critical=savedIncidents.filter(x=>sevTone(x.severity)==="bad").length||Number(attn.critical||0);
    if(!r.snapshot&&!r.officeDay)return null;
    const summary=firstSentences(snap.narrative_summary||snap.ai_summary||snap.executive_summary||"",2);
    const op=r.isOffice&&r.siteDay?operationalLead(r.profile,r.siteDay):null;
    if(!n&&cov===0)return{tone:"unknown",title:"Not monitored · "+covText,
      body:"The WatchLog computer at the site was offline, so nothing could be checked for this "+(r.profile?.dayNoun||"day")+". This is missing evidence, not a clear day."};
    return{tone:critical?"bad":n?"warn":cov==null?"unknown":cov<100?"warn":"ok",
      title:(n?plural(n,"item needs","items need")+" review":cov!=null&&cov<100?"No security exception in the monitored time":"No security exception recorded")+" · "+covText,
      meta:alertsLine(snap.alerts),
      body:summary||(op?op+".":"")||(n?"":cov!=null&&cov<100?"Parts of the day were not monitored; nothing needed attention in the time WatchLog could see.":"Nothing needed management attention in the available coverage.")};
  }
  return null;
}

// 0223: the same alert count as the Incidents page: raised that day, still open, checked and closed.
export function alertsLine(a){
  if(!a||!Number(a.raised))return null;
  const raised=Number(a.raised),open=Number(a.open||0),closed=Number(a.closed||0);
  return plural(raised,"alert","alerts")+" raised that day · "+open+" still open · "+closed+" checked and closed by WatchLog";
}

function ReportRail({r,lead}){
  const snap=r.snapshot?.payload||{};
  const covRatio=num(snap?.coverage?.coverage_ratio)??num(r.officeDay?.coverage?.coverage_ratio)??(r.view==="week"||r.view==="monthly"?num(r.officePeriod?.summary?.avg_coverage_ratio):null);
  const cov=covRatio==null?null:Math.round(Math.max(0,Math.min(1,covRatio))*100);
  const metrics=(snap.metrics||[]).filter(m=>!/coverage/i.test(m.label||"")).slice(0,4);
  const c=acceptPeriod(r.profile,r.officePeriod)?r.officePeriod.comparison:null;
  const reportDate=r.snapshot?.report_date||snap.report_date||r.requestedReportDate;
  const typeAsks=r.isOffice&&r.siteDay?askQuestions(r.profile,eligible(r.profile,r.siteDay,r.officePeriod)).slice(0,2).map(q=>[q,q]):[];
  const asks=[
    ["Explain this report",r.prompt],
    ["What should I do first?","From this report, what is the single most important action and why?"],
    ...typeAsks,
    ["What could WatchLog not verify?","For this reporting period, what time or areas could WatchLog not verify, and does it change the conclusion?"],
  ];
  return <>
    <RailSection label="Monitoring confidence">
      {cov!=null?<Figure value={cov+"%"} unit="verified"/>:<Figure value={snap?.coverage?.period?"—":"—"} unit={snap?.coverage?.period||"not verified yet"}/>}
      <div style={{marginTop:10}}><Ledger ratio={covRatio} classes={r.view==="week"||r.view==="monthly"?null:(snap?.coverage?.classes||r.officeDay?.coverage?.classes)}/></div>
      {snap?.coverage?.note&&<p className="ow-rail-note">{snap.coverage.note}</p>}
    </RailSection>
    <RailSection label="Report">
      <Stat label="Period" value={r.periodLabel}/>
      {(r.view==="yesterday")&&<Stat label="Saved report" value={<Status tone={r.snapshot?"verified":"unknown"}>{r.snapshot?"Saved":"Not saved yet"}</Status>}/>}
      {reportDate&&r.view==="yesterday"&&<Stat label={r.isOffice?r.profile.dayNoun.charAt(0).toUpperCase()+r.profile.dayNoun.slice(1):"Service day"} value={shortDate(reportDate)}/>}
      <a className="ow-rail-link" href={withSite("/reports/delivery/?view="+encodeURIComponent(r.view)+(reportDate&&r.view==="yesterday"?"&date="+encodeURIComponent(reportDate):""),r.siteId)}><span>Delivery & recipients</span><i>Manage</i></a>
    </RailSection>
    {r.isOffice&&r.siteDay&&(r.view==="daily"||r.view==="yesterday")&&<SiteRailFacts profile={r.profile} label={r.profile.label+" · "+(r.view==="daily"?"today":r.profile.dayNoun)} day={r.siteDay}/>}
    {metrics.length>0&&<RailSection label="Key figures">{metrics.map((m,i)=><Stat key={(m.label||"")+i} label={m.label} note={m.note} value={m.value}/>)}</RailSection>}
    {c&&(r.view==="week"||r.view==="monthly")&&<RailSection label="Vs previous period">
      <Stat label="Items to check" note="this period, and the one before" value={<Delta value={c.incidents_delta} label={wasLabel(r.officePeriod?.summary?.incidents_total,c.incidents_delta)}/>}/>
      <Stat label="Seen after hours" note="this period, and the one before" value={<Delta value={c.after_hours_delta} label={wasLabel(r.officePeriod?.summary?.after_hours_total,c.after_hours_delta)}/>}/>
      <Stat label="Coverage" note="period average" value={<Delta value={c.coverage_delta_points} label={wasPct(r.officePeriod?.summary?.avg_coverage_ratio,r.officePeriod?.previous_period?.avg_coverage_ratio)}/>}/>
    </RailSection>}
    <RailSection label="Ask WatchLog about this report">
      <div className="ow-ask">{asks.map(([label,p])=><a key={label} href={withSite("/ai/?prompt="+encodeURIComponent(p),r.siteId)}>{label}</a>)}</div>
    </RailSection>
  </>;
}

function TodayActivity({data,siteId}){
  if(!data?.date||data.site_id!==siteId)return <Empty title="Today's activity is unavailable."/>;
  const date=data.date;
  const hours=activityPlot(data,"All areas","","",Date.now()).filter(h=>h.phase!=="Future");
  const observed=hours.filter(h=>h.peak!==null);
  const peak=observed.reduce((best,h)=>!best||best.peak<h.peak?h:best,null);
  return <Section first title={"Today · "+shortDate(date)} note="In progress · site time">
    {peak?<><div className="wl-period">
      <div><strong>{peak.peak}</strong>Peak in one view</div>
      <div><strong>{peak.label}</strong>First peak</div>
      <div><strong>{observed.length} / {hours.length}</strong>Hours with counts</div>
    </div>
    <div className="wl-trend" role="list" aria-label="Peak people seen per hour">
      {hours.map(h=><div key={h.key} role="listitem" aria-label={h.label+" · "+(h.peak??"Unknown")}>
        <b>{h.peak??"?"}</b><i style={h.peak==null?{}:{height:Math.max(2,h.peak/(peak.peak||1)*64),background:"#7352bc"}}/>
        <small>{h.label.replace(/:00/g,"")}</small></div>)}
    </div><small>Hatched hours have no confirmed count. Use the register for attendance.</small></>:
    <Empty title="No confirmed counts today.">Check the connection and the gate register.</Empty>}
    <nav className="ow-next" aria-label="Check today">
      <a href={withSite("/home/?date="+date,siteId)}>Activity by hour</a>
      <a href={withSite("/site-health/",siteId)}>Check coverage</a>
      <a href={withSite("/people/?date="+date,siteId)}>Gate register</a>
    </nav>
  </Section>;
}

export default function CustomerReports(){
  const r=useReport();
  const reportDate=r.snapshot?.report_date||r.snapshot?.payload?.report_date||r.requestedReportDate||r.resolvedDate;
  // One governed day dataset -> the site type's operating picture (same derivation as Home and Insights).
  const siteDay=r.isOffice&&r.officeDay&&(r.view==="daily"||r.view==="yesterday")?deriveSiteDay({profile:r.profile,daily:r.officeDay,cameras:r.siteAi?.cameras||[],hours:r.siteAi?.business_context,coverage:coverageTruth(r.officeDay.coverage)}):null;
  const views=r.view==="executive"||r.siteType==="factory"?VIEWS:r.isRestaurant?RESTAURANT_VIEWS:r.isOffice?OFFICE_VIEWS:VIEWS;
  const label=views.find(([k])=>k===r.view)?.[1]||"Report";
  const restaurantName=r.site?.name||"this restaurant";
  const prompts={
    daily:`Explain today's restaurant operations at ${restaurantName}. Focus on represented-period estimated covers, table sessions, party-size mix, new-session timing, table use, observed first-service/served-item timing, demand, closing discipline, coverage and any security attention. State the qualifying sample size for session-derived figures and leave unsupported figures unavailable.`,
    yesterday:`Explain the completed restaurant service day for ${restaurantName}. Focus on represented-period or full-day estimated covers only when the evidence scope supports that label, table sessions, party-size mix, turnover, observed service responsiveness with sample sizes, demand, closing discipline and any security exception.`,
    week:`Explain the last 7 service days for ${restaurantName}. Identify repeated covers, party-size, session-start, table-utilization/turnover and service-responsiveness patterns only across sufficiently represented days, plus practical improvements supported by the evidence.`,
    monthly:`Explain the last 30 service days for ${restaurantName}. Identify weekly, weekday and hourly demand, covers and party-size patterns, table use, service-responsiveness trends and practical improvements only where the represented days are sufficient.`
  };
  const officePrompts={
    daily:"Explain today's office report in natural management language. Lead with what needs attention, monitoring confidence and practical improvements. Do not call sightings unique people.",
    yesterday:"Explain the last completed working-day office report. Lead with security attention, office activity, after-hours exceptions, coverage and practical improvements.",
    week:"Explain the last 7 completed working days for this office. Identify repeated security/activity/coverage patterns and practical improvements.",
    monthly:"Explain the last 30 completed calendar days for this office, separating working and non-working patterns and surfacing repeated improvements."
  };
  const place=r.siteType==="retail"?"store":r.siteType;
  const typePrompts=r.isOffice&&r.siteType!=="office"?{
    daily:`Explain today's ${place} report so far. Lead with what needs attention, then ${r.profile.activityNoun||"activity"} and monitoring confidence. Suggest what to check; do not assert causes.`,
    yesterday:`Explain the last completed ${r.profile.dayNoun} report for this ${place}. Lead with security attention, notable quiet periods and monitoring confidence. A quiet period is an observation, not downtime or delay. Suggest what to check; do not assert causes.`,
    week:`Explain the last 7 completed ${r.profile.dayNoun}s for this ${place}. Identify repeated activity, gap and coverage patterns, and what to check next.`,
    monthly:`Explain the last 30 days for this ${place}, separating working and non-working patterns and what to check next.`
  }:officePrompts;
  const prompt=r.isRestaurant?(prompts[r.view]||prompts.daily):r.isOffice?(typePrompts[r.view]||typePrompts.daily):(r.view==="yesterday"?"Explain the last completed business-day report for this site.":"Explain this management report and tell me the priority action.");
  const periodHint=r.view==="daily"?"Today, in progress":r.view==="yesterday"?(r.snapshot?.report_date?dateLabel(r.snapshot.report_date):r.resolvedDate||r.requestedReportDate||"Last completed day"):r.view==="week"?"Last 7 days":r.view==="monthly"?"Last 30 days":"Executive summary";

  const structured=r.view==="executive"||(!r.isOffice&&!r.isRestaurant&&r.view!=="yesterday");
  let reportBody=null;
  if(r.view==="executive"){
    reportBody=null;
  }else if(r.isRestaurant){
    reportBody=<UnifiedRestaurantReport
      view={r.view}
      day={r.restaurant}
      securityDay={r.restaurantSecurity}
      period={r.restaurantPeriod}
      businessDay={r.restaurantBusiness}
      businessPeriod={r.restaurantBusinessPeriod}
      windowData={r.reportWindow}
      snapshot={r.snapshot}
      siteId={r.siteId}
      requestedReportDate={r.requestedReportDate}
      renderActions={(items,reportId)=><PriorityActions items={items} siteId={r.siteId} reportId={reportId}/>}
      askPrompt={prompt}
    />;
  }else if(r.isOffice){
    if(r.view==="daily"||r.view==="yesterday"){
      const dayNoun=r.profile.dayNoun;
      const dayLabel=r.view==="daily"?"Today":"Last completed "+dayNoun;
      const capitalDay=dayNoun.charAt(0).toUpperCase()+dayNoun.slice(1);
      // Site-type operations (timeline, areas, gaps, vehicles, checkout) replace the per-camera bars when the
      // site's cameras have configured purposes; otherwise the camera-level view stays.
      const zoned=Boolean(siteDay?.configuredZones?.length);
      const activity=<>
        <OfficeDayReport title={capitalDay+" activity"} data={r.officeDay} periodLabel={dayLabel} dayNoun={dayNoun} showAreas={!zoned} profile={r.profile} siteDay={siteDay}/>
        {!(r.view==="yesterday"&&r.snapshot)&&<StaffDay staff={r.officeDay?.staff} siteId={r.siteId}/>}
        <SiteOperations profile={r.profile} day={siteDay} siteId={r.siteId} date={r.view==="yesterday"?(r.snapshot?.report_date||r.officeDay?.meta?.date||null):null} include={["timeline","zones","gaps","logistics","vehicles","checkout"]}/>
      </>;
      reportBody=<>
        {r.view==="yesterday"&&r.snapshot?<EvidenceReport snapshot={r.snapshot} siteId={r.siteId} activity={activity}/>
          :activity}
        {r.view==="yesterday"&&!r.snapshot&&<>
          <Empty title={"The report for this "+r.profile.dayNoun+" is prepared the next morning."}>The most recent saved report is below.</Empty>
          <SavedReportHistory windowData={r.reportWindow} siteId={r.siteId} mode="latest"/>
        </>}
        <ManagementReading busy={r.readingBusy} answer={r.answer} label={r.view==="daily"?"Today's management reading":"WatchLog's reading of the "+r.profile.dayNoun}/>
      </>;
    }else{
      const days=r.view==="week"?7:30;
      reportBody=<><IndustryPeriod siteId={r.siteId} profile={r.profile.key} days={days}/><OfficePeriodReport data={r.officePeriod} days={days} profile={r.profile}/><SavedReportHistory windowData={r.reportWindow} siteId={r.siteId}/><ManagementReading busy={r.readingBusy} answer={r.answer} label={days===7?"What the last 7 "+r.profile.dayNoun+"s suggest":"What the last 30 days suggest"}/></>;
    }
  }else{
    reportBody=r.view==="yesterday"?(r.snapshot?<EvidenceReport snapshot={r.snapshot} siteId={r.siteId}/>:<Empty title="No saved management brief is available for the last completed business day yet.">The daily report appears here once the business day is complete.</Empty>)
      :r.view==="daily"?<TodayActivity data={r.officeDay} siteId={r.siteId}/>:null;
  }

  const frozen=r.view==="yesterday"?frozenBusinessMeasurements(r.snapshot,r.siteId):null;
  const readiness=r.view==="yesterday"?reportReadiness(r.snapshot,r.siteId,reportDate):null;
  if(frozen)reportBody=<FrozenBusinessReport state={readiness?.state} snapshot={r.snapshot} siteId={r.siteId} measurements={frozen} windowData={r.reportWindow}/>;
  const frozenUnavailable=r.view==="yesterday"&&requiresFrozenReport(r.snapshot)&&!frozen;
  if(frozenUnavailable)reportBody=<Empty title="Saved report measurements could not be verified.">No figures from another reporting source are substituted.</Empty>;
  const setup=!r.error&&setupNeeded(r.site,readiness)&&!r.snapshot?.payload?.incidents?.length&&(!r.snapshot||readiness?.ineligible);
  const missing=r.view==="yesterday"&&!r.snapshot&&!r.error;
  const frozenOnly=!!frozen||frozenUnavailable;
  const lead=structured||r.isRestaurant||frozenOnly?null:reportLead({...r,siteDay});
  const rr={...r,siteDay,prompt,periodLabel:label};
  const periodView=r.isOffice&&(r.view==="week"||r.view==="monthly");
  const summaryCov=frozenOnly?num(frozen?.coverage?.coverage_ratio):periodView?num(r.officePeriod?.summary?.avg_coverage_ratio):(num(r.snapshot?.payload?.coverage?.coverage_ratio)??num(r.officeDay?.coverage?.coverage_ratio));
  return <OwnerPage active="Reports" email={r.email} siteId={r.siteId}
    kicker={["Reports",periodHint]}
    title={r.site?.name||"Management report"}
    actions={!setup&&r.siteId&&<a className="ow-btn quiet" href={withSite("/reports/delivery/?view="+encodeURIComponent(r.view)+(reportDate&&r.view==="yesterday"?"&date="+encodeURIComponent(reportDate):""),r.siteId)}>Delivery & recipients</a>}
    rail={structured||!r.siteId||setup||missing||r.error||r.isRestaurant||r.busy||frozenOnly?null:<ReportRail r={rr} lead={lead}/>}
    summary={structured||!r.siteId||setup||missing||r.error||r.isRestaurant||r.busy||frozenOnly?null:<Summary items={[
      {value:r.periodLabel||label,label:"Period"},
      {value:summaryCov==null?"Not confirmed":Math.round(summaryCov*100)+"%",label:periodView?"Average monitoring coverage":"Monitoring coverage",muted:summaryCov==null,ledger:summaryCov},
    ]}/>}>
    {!r.error&&!r.busy&&r.historyUnavailable&&<Notice>Saved report history could not be verified. Only information for the selected day is shown. <button className="ow-btn quiet small" onClick={()=>location.reload()}>Retry history</button></Notice>}
    {r.error&&<Notice tone="bad">{r.error} <button className="ow-btn quiet small" onClick={()=>location.reload()}>Retry report</button> <a href={freshView("/reports/?view=yesterday")}>Open latest completed day</a></Notice>}
    <div className="ow-tabs" role="tablist" aria-label="Reporting period">{views.map(([k,l])=><button type="button" role="tab" aria-selected={r.view===k} key={k} className="ow-tab" onClick={()=>r.setView(k)}>{l}</button>)}</div>
    {r.busy?<Loading label="Preparing your report"/>:!r.siteId?r.error?null:<Section title="No sites available"><a href="/setup/">Set up a site</a></Section>:setup?<Empty title="Reporting hasn’t started for this site." action={<a className="ow-btn" href={withSite("/setup/",r.siteId)}>Finish site setup</a>}>Connect the installation and confirm camera monitoring before reviewing business results.</Empty>:r.error&&!readiness?null:<>
      {readiness&&frozenOnly&&<Lead tone={readiness.measured?"info":"unknown"} title={readiness.title}
        body={readiness.body+" "+readiness.availability}
        meta={<p>{frozen?.coverage?Math.round(frozen.coverage.coverage_ratio*100)+"% monitoring availability":"Monitoring availability unknown"}.</p>}
        action={readiness.security&&frozen?<a className="ow-btn quiet" href="#saved-security">Review security events</a>:frozen?.rows?.length?<a className="ow-btn quiet" href="#saved-measurements">Review measurements</a>:<a className="ow-btn quiet" href={withSite("/site-health/",r.siteId)}>Check coverage</a>}/>}
      {!r.error&&r.resolvedDate&&r.view==="yesterday"&&(missing||frozenOnly)&&<section className="ow-row ow-report-status" aria-label="Saved report status">
        <div className="ow-row-main">
          <strong>{missing?"Report not available":Number.isSafeInteger(r.snapshot?.revision)?"Saved revision "+r.snapshot.revision:"Saved report"} · {r.resolvedDate}</strong>
          <p>{readiness?.state==="reviewed"?"All expected operating periods are represented.":readiness?.ineligible?"This report was not eligible for business measurements.":readiness?.state==="partial"?"Incomplete day. A recorded zero applies only to the observations shown.":readiness?.state==="empty"?"Missing observations cannot be counted as zero.":"Full-day observations could not be confirmed."}</p>
          
          {r.refresh.message&&<p role={r.refresh.failed?"alert":"status"}>{r.refresh.message}</p>}
        </div>
        <button type="button" className="ow-btn quiet small" disabled={r.refresh.busy} onClick={r.checkSavedDay}>{r.refresh.busy?"Checking saved report…":r.refresh.failed?"Retry saved report":"Check for updates"}</button>
      </section>}
      {missing&&<Notice>No saved report for {reportDate||"the last completed day"}. Check the operating calendar or choose an earlier date.</Notice>}
      <nav className="ow-next" aria-label="Report actions">
        <a href={"/analytics/?site="+encodeURIComponent(r.siteId)+(reportDate?"&date="+encodeURIComponent(reportDate):"")}>Business Insights</a>
        {r.view==="yesterday"&&reportDate&&<a href={"/people/?brief=1&site="+encodeURIComponent(r.siteId)+"&date="+encodeURIComponent(reportDate)}>Open daily People brief</a>}
        {r.view==="yesterday"&&reportDate&&<a href={"/people/?site="+encodeURIComponent(r.siteId)+"&date="+encodeURIComponent(reportDate)}>Daily register · {reportDate}</a>}
      </nav>
      {r.view==="yesterday"&&!r.error&&r.resolvedDate&&<RecentActivity key={r.siteId+":"+r.resolvedDate} siteId={r.siteId} date={r.resolvedDate}/>}
      {!missing&&lead&&<Lead tone={lead.tone} title={lead.title} body={lead.body} meta={lead.meta?<p className="ow-muted" style={{margin:0}}>{lead.meta}</p>:null} action={(r.snapshot?.payload?.action_items?.length||r.snapshot?.payload?.priority_actions?.length)?<a className="ow-btn quiet" href="#recommended-action">Recommended action</a>:null}/>}
      {!structured&&!missing&&!frozenOnly&&<VisualKpis items={[
        {label:"Reporting period",value:periodHint,note:"Selected report window"},
        {label:frozenOnly?"Monitoring availability":periodView?"Average period coverage":"Report coverage",value:summaryCov==null?null:coverageLabel(summaryCov),note:summaryCov==null?"No confirmed coverage for this window":frozenOnly?"Time covered, not completed business observations":"Coverage in the selected reporting source",tone:"teal"},
        {label:"Saved report",value:r.snapshot?.report_date||null,note:r.snapshot?.report_date?"Stored report date":"No saved report date returned",tone:"amber"}
      ]}/>}
      {(r.view==="week"||r.view==="monthly"||structured&&r.view==="executive")&&<SavedPeriod automatic={structured} executive={r.view==="executive"} key={r.siteId+":"+r.view} siteId={r.siteId} siteName={r.site?.name} days={r.view==="monthly"?30:7}/>}
      {!missing&&reportBody}
      {(r.view==="yesterday"&&!frozenUnavailable&&[visitReportLines,goalReportLines,attendanceReportLines].some(fn=>fn(r.snapshot,r.siteId).length>0))&&<details className="wl-fold"><summary>Registers, goals and attendance</summary>
{r.view==="yesterday"&&!frozenUnavailable&&visitReportLines(r.snapshot,r.siteId).length>0&&<Section title="Reception visit register" note="Saved register summary, separate from camera observations."><div className="ow-rows">{visitReportLines(r.snapshot,r.siteId).map((line,i)=><p key={i}>{line}</p>)}</div></Section>}
      {r.view==="yesterday"&&!frozenUnavailable&&goalReportLines(r.snapshot,r.siteId).length>0&&<Section title="Management goals" note="Approved targets and recorded closeouts as saved in this report."><div className="ow-rows">{goalReportLines(r.snapshot,r.siteId).map((line,i)=><p key={i}>{line}</p>)}</div></Section>}
      {r.view==="yesterday"&&!frozenUnavailable&&attendanceReportLines(r.snapshot,r.siteId).length>0&&<Section title="Staff attendance records" note="Approved attendance records saved with this report, separate from camera observations."><div className="ow-rows">{attendanceReportLines(r.snapshot,r.siteId).map((line,i)=><p key={i}>{line}</p>)}</div></Section>}
      </details>}
    </>}
  </OwnerPage>;
}
