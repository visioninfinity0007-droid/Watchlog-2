"use client";

import {useMemo,useState} from "react";

const oneSentence=(v,max=156)=>{
  const clean=String(v||"").replace(/\s+/g," ").trim();
  const first=clean.match(/^.*?[.!?](?=\s|$)/)?.[0]||clean;
  return first.length<=max?first:first.slice(0,max-1).replace(/\s+\S*$/,"").trim()+"…";
};
const isFilled=(v)=>v!==undefined&&v!==null&&v!==""&&v!=="—";
const attentionCount=(rows)=>rows.filter(x=>x?.severity==="attention").length;
const criticalCount=(rows)=>rows.filter(x=>x?.severity==="critical").length;

function DemandTimeline({bars=[],relative=false,view}){
  const [selected,setSelected]=useState(null);
  const usable=bars.some(b=>b&&!b.gap);
  const peak=Math.max(1,...bars.filter(b=>b&&!b.gap).map(b=>Number(b.value)||0));
  const focused=selected!=null?bars[selected]:null;
  const peakIndex=bars.findIndex(b=>b&&!b.gap&&Number(b.value)===peak);
  const focus=focused||bars[peakIndex]||null;
  const period=view==="week"||view==="monthly";
  return <section className="rr-demand" aria-label="Demand trend">
    <div className="rr-section-head">
      <div><h2>{period?"Demand across the period":"When was it busiest?"}</h2><p>{relative?"Relative demand, not customer counts":"Supported demand figures from represented periods"}</p></div>
      {peakIndex>=0&&<span className="rr-demand-peak">Peak · {bars[peakIndex].label}</span>}
    </div>
    {!usable?<div className="rr-empty">Demand trend unavailable for this period. Unverified time remains unknown.</div>:<>
      <div className="rr-chart" style={{"--columns":bars.length}} role="group" aria-label="Select a time to inspect its demand level">
        {bars.map((b,i)=>{
          const v=Math.max(0,Number(b.value)||0),gap=Boolean(b.gap),active=focus===b;
          const description=gap?"not verified":b.title||`${relative?"relative demand":"demand"} ${v}`;
          return <button key={i} type="button" disabled={gap} className={`rr-bar-slot${gap?" is-gap":""}${active?" is-selected":""}`} onClick={()=>setSelected(i)}
            aria-label={b.label+": "+description} aria-pressed={active} title={b.title||b.label}>
            <span className="rr-bar-track"><span className="rr-bar-fill" style={gap?{}:{height:`${Math.max(2,v/peak*100)}%`}}/></span>
            <span className="rr-bar-label">{b.label}</span>
          </button>;
        })}
      </div>
      <div className="rr-chart-caption"><span className="rr-chart-marker" aria-hidden="true"/> {focus?`${focus.label} · ${relative?"Relative activity":"Demand"}`:"Select a period"}<span className="rr-chart-gap">Striped = not verified</span></div>
    </>}
  </section>;
}

function CompactMetric({item}){
  const good=isFilled(item.value);
  return <div className="rr-metric" title={item.note||undefined}>
    <div className={`rr-metric-value${good?"":" rr-unavailable"}`}>{good?item.value:"—"}</div>
    <div className="rr-metric-label">{item.label}</div>
    {!good&&<div className="rr-metric-missing">Not verified</div>}
  </div>;
}

function SimpleActions({actions=[],onBusiness}){
  if(!actions.length)return null;
  return <section className="rr-actions" aria-label="Priority actions">
    <div className="rr-section-head"><h2>Next actions</h2><span className="rr-inline-meta">Top {Math.min(3,actions.length)}</span></div>
    <div className="rr-action-list">{actions.slice(0,3).map((a,i)=>{
      const title=typeof a==="string"?oneSentence(a,100):a.title||"Recommended action";
      const detail=typeof a==="string"?"":a.body||a.detail||"";
      return <details className="rr-action" key={a.id||title||i}>
        <summary><span className="rr-number">{String(i+1).padStart(2,"0")}</span><strong>{oneSentence(title,96)}</strong><span className="rr-chevron" aria-hidden="true">⌄</span></summary>
        {detail&&<p>{detail}</p>}
        {onBusiness&&<button type="button" className="rr-action-detail" onClick={onBusiness}>Details and response →</button>}
      </details>;
    })}</div>
  </section>;
}

export default function CompactRestaurantOverview({model={},view="yesterday",onSecurity,onBusiness,onBuild}){
  const {metrics=[],highlights=[],operations=[],security=[],bars=[],actions=[],coverage={},sufficiency={}}=model;
  const critical=criticalCount(security),attention=attentionCount(security);
  const first=String(highlights.find(Boolean)||model.summary||"Restaurant operations during the reported period.");
  const firstClause=first.split(/,\s+/)[0];
  const story=oneSentence(firstClause.length>30?firstClause:first,116);
  const leadStatus=critical?"Critical security attention":attention?`${attention} item${attention===1?"":"s"} need attention`:"No major exception confirmed";
  const heroStatus=critical?"Critical attention":attention?`Attention · ${attention} item${attention===1?"":"s"}`:"No major exception";
  const leadClass=critical?"bad":attention?"warn":"neutral";
  const isBuilding=model.kind==="period"&&!model.trendReady;
  const visibleMetrics=metrics.filter(x=>isFilled(x.value)).slice(0,4);
  const summaryNote=model.kind==="period"?`${model.observed||0} of ${model.days||0} days represented`:"Based on the represented service period";
  return <div className="rr-overview">
    <section className="rr-hero" aria-label="Executive summary">
      <span className="rr-eyebrow">At a glance · {model.date||"Reporting period"}</span>
      <h2>{story}</h2>
      <div className="rr-hero-line"><span className={`rr-status rr-${leadClass}`}><i aria-hidden="true"/>{heroStatus}</span><span className="rr-hero-note">{summaryNote}</span></div>
    </section>

    {visibleMetrics.length>0&&<div className="rr-metrics" aria-label="Key business measures">{visibleMetrics.map((m,i)=><CompactMetric item={m} key={`${m.label}-${i}`}/>)}</div>}

    {isBuilding?onBuild||<div className="rr-empty">Not enough comparable service days yet.</div>:<DemandTimeline bars={bars} relative={model.barsRelative} view={view}/>}

    {operations.length>0&&<section className="rr-operations" aria-label="Business operations">
      <div className="rr-section-head"><h2>Operations</h2><button type="button" className="rr-text-link" onClick={onBusiness}>Business details <span aria-hidden="true">→</span></button></div>
      <div className="rr-ops-grid">{operations.slice(0,3).map((x,i)=><div key={x.title||i} className="rr-operation">
        <span className="rr-op-title">{x.title||"Business area"}</span>
        <b>{oneSentence(x.status||x.value||"Observed",38)}</b>
        {x.body&&<p>{oneSentence(x.body,105)}</p>}
      </div>)}</div>
    </section>}

    <section className="rr-security" aria-label="Security posture">
      <span className={`rr-security-dot rr-${leadClass}`} aria-hidden="true"/>
      <div><strong>{leadStatus}</strong><span>{critical||attention?"Open Security for the reviewed exceptions.":"Applies only to the represented period."}</span></div>
      <button type="button" className="rr-text-link" onClick={onSecurity}>Security <span aria-hidden="true">→</span></button>
    </section>

    <SimpleActions actions={actions} onBusiness={onBusiness}/>

    <details className="rr-details"><summary>Coverage and how to read this report</summary>
      <div>{oneSentence(sufficiency.message||coverage.summary||"Figures only describe periods that can be supported.",360)}</div>
      {coverage.note&&<p>{oneSentence(coverage.note,250)}</p>}
      <p>Visible diners are not unique customers. Missing time is unknown, not zero activity.</p>
    </details>
  </div>;
}
