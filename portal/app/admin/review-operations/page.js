"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import {AdminNav,requirePlatformAdmin,canOperate} from "../admin-shell";
import {adminDateTime} from "../../time";
import styles from "../admin.module.css";
import {reviewHealth,knownTotal,evidenceRate,coverageLabel} from "./review-health-model.mjs";

const fmt=v=>v==null?"Unknown":Number(v).toLocaleString("en-PK");
const time=v=>v?adminDateTime(v,""):"Unknown";

export default function ReviewOperations(){
  const [admin,setAdmin]=useState(null),[data,setData]=useState(null),[error,setError]=useState(""),[loading,setLoading]=useState(true);
  const seq=useRef(0),live=useRef(true);
  const load=useCallback(async()=>{
    const n=++seq.current;setLoading(true);setData(null);setError("");
    try{const {data,error}=await supabase().rpc("wl_platform_review_operations");if(!live.current||n!==seq.current)return;const model=reviewHealth(data);if(error||!model){setError(error?say(error):"Review health response unavailable or invalid.");return;}setData(model);}
    catch{if(live.current&&n===seq.current)setError("Review health unavailable. Refresh to retry.");}
    finally{if(live.current&&n===seq.current)setLoading(false);}
  },[]);
  useEffect(()=>{live.current=true;(async()=>{try{const g=await requirePlatformAdmin();if(!g||!live.current)return;
    if(!canOperate(g.admin.role)){location.replace("/admin/");return;}setAdmin(g.admin);void load();}catch{if(live.current){setError("Unable to verify platform access.");setLoading(false);}}})();return()=>{live.current=false;seq.current++;};},[load]);
  const sites=data?.sites||[];
  const rate=evidenceRate(sites),eligible=knownTotal(sites,"eligible_detections"),hourly=knownTotal(sites,"hourly_saved"),retries=knownTotal(sites,"exhausted_detections");
  return <div className="ow ow-admin"><AdminNav active="Review Operations" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><div className={styles.role}>Internal operations</div><h1>AI Review Operations</h1><p>Review receipts, evidence availability and unresolved work by authorized site. No customer footage or identities.</p></div>
      <div className={styles.actions}><button className="ghost small" disabled={!admin||loading} onClick={load}>Refresh</button></div></div>
    {error&&<div className="notice bad" role="alert">{error}</div>}
    {loading&&<p className="muted" role="status">Loading review health...</p>}
    {data&&<><p className="muted">As of {time(data.as_of)} | {sites.length} authorized sites</p>
      <div className={styles.grid4}>
        {[
          ["Evidence success",rate.value==null?"Unknown":rate.value+"%",`Paired attributed attempts only; ${coverageLabel(rate)}${rate.attempts==null?"":"; "+fmt(rate.attempts)+" attempts"}`],
          ["Eligible detections",fmt(eligible.value),`Within current retry window; ${coverageLabel(eligible)}`],
          ["Hourly reviews",fmt(hourly.value),`Last 24 completed UTC hours; ${coverageLabel(hourly)}`],
          ["Unresolved retries",fmt(retries.value),`Exhausted detections in last 24 hours; ${coverageLabel(retries)}`]
        ].map(([label,value,hint])=><div key={label} className={styles.metric}><div className={styles.metricLabel}>{label}</div><div className={styles.metricValue}>{value}</div><div className={styles.metricHint}>{hint}</div></div>)}
      </div>
      <section className={styles.card}><h2>Site review status</h2><p>Counts describe persisted work, not continuous monitoring or complete business-day coverage. Headline totals include only sites with a reported value; evidence success uses paired counts from the same sites.</p>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Site</th><th>Evidence</th><th>Event work</th><th>Quarter-hour records</th><th>Hourly reviews</th><th>Daily reports</th></tr></thead>
          <tbody>{sites.map(s=><tr key={s.site_id}><td><strong>{s.tenant}</strong><div>{s.site}</div><div className="muted">Agent: {time(s.last_agent_seen)}</div></td>
            <td>{fmt(s.frames_available)} available / {fmt(s.frames_unavailable)} unavailable<div className="muted">Latest view: {time(s.last_frame_at)}</div></td>
            <td>{fmt(s.eligible_detections)} eligible | {fmt(s.claimed_detections)} claimed<div className="muted">{fmt(s.deferred_detections)} deferred | {fmt(s.exhausted_detections)} exhausted</div><div className="muted">Oldest eligible: {time(s.oldest_eligible_detection)}</div></td>
            <td>{fmt(s.interval_complete)} complete samples<div className="muted">{fmt(s.interval_partial)} partial | {fmt(s.interval_unavailable)} unavailable | {fmt(s.interval_pending)} pending</div></td>
            <td>{fmt(s.hourly_saved)} saved<div className="muted">Latest: {time(s.latest_hour)}</div></td>
            <td>{fmt(s.daily_compiled)} compiled<div className="muted">Latest date: {s.latest_report||"Unknown"}</div></td></tr>)}</tbody></table></div>
        {!sites.length&&<p>No sites currently allow external review.</p>}
      </section><section className={styles.card}><h2>Measurement boundaries</h2><p>{data.frame_scope}</p><p>{data.hour_scope}</p><p>{data.interval_scope}</p></section>
    </>}
  </main></div>;
}
