"use client";
import {useCallback,useEffect,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import {AdminNav,requirePlatformAdmin,canOperate} from "../admin-shell";
import {adminDateTime} from "../../time";
import styles from "../admin.module.css";

const fmt=v=>v==null?"Unknown":Number(v).toLocaleString("en-PK");
const time=v=>v?adminDateTime(v,""):"Unknown";

export default function ReviewOperations(){
  const [admin,setAdmin]=useState(null),[data,setData]=useState(null),[error,setError]=useState(""),[loading,setLoading]=useState(true);
  const load=useCallback(async()=>{
    setLoading(true);
    const {data,error}=await supabase().rpc("wl_platform_review_operations");
    setError(error?say(error):"");setData(error?null:data);setLoading(false);
  },[]);
  useEffect(()=>{(async()=>{const g=await requirePlatformAdmin();if(!g)return;
    if(!canOperate(g.admin.role)){location.replace("/admin/");return;}setAdmin(g.admin);load();})()},[load]);
  const sites=data?.sites||[];
  // Sum the sites that report a value; inactive sites with no telemetry must not turn every total into
  // "Unknown". Unknown only when no site reports the measure at all.
  const total=key=>{const known=sites.filter(s=>s[key]!=null);return known.length?known.reduce((n,s)=>n+Number(s[key]),0):null;};
  const available=total("frames_available"),unavailable=total("frames_unavailable");
  const rate=available!=null&&unavailable!=null&&available+unavailable>0?Math.round(available/(available+unavailable)*1000)/10:null;
  return <div className="ow ow-admin"><AdminNav active="Review Operations" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><div className={styles.role}>Internal operations</div><h1>AI Review Operations</h1><p>Review receipts, evidence availability and unresolved work by authorized site. No customer footage or identities.</p></div>
      <div className={styles.actions}><button className="ghost small" disabled={!admin||loading} onClick={load}>Refresh</button></div></div>
    {error&&<div className="notice bad" role="alert">{error}</div>}
    {loading&&<p className="muted" role="status">Loading review health...</p>}
    {data&&<><p className="muted">As of {time(data.as_of)} | {sites.length} authorized sites</p>
      <div className={styles.grid4}>
        {[
          ["Evidence success",rate==null?"Unknown":rate+"%","Attributed attempts only"],
          ["Eligible detections",fmt(total("eligible_detections")),"Within current retry window"],
          ["Hourly reviews",fmt(total("hourly_saved")),"Last 24 completed UTC hours"],
          ["Unresolved retries",fmt(total("exhausted_detections")),"Exhausted detections in last 24 hours"]
        ].map(([label,value,hint])=><div key={label} className={styles.metric}><div className={styles.metricLabel}>{label}</div><div className={styles.metricValue}>{value}</div><div className={styles.metricHint}>{hint}</div></div>)}
      </div>
      <section className={styles.card}><h2>Site review status</h2><p>Counts describe persisted work, not continuous monitoring or complete business-day coverage.</p>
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
