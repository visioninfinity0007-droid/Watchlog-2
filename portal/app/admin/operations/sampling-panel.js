"use client";
import {useEffect,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import {adminDateTime} from "../../time";
import styles from "../admin.module.css";
import {samplingView} from "./sampling-model.mjs";

const n=x=>x===null||x===undefined?"Not confirmed":x.toLocaleString("en-US");
export default function SamplingPanel({site}){
  const [data,setData]=useState(null),[error,setError]=useState(""),[refresh,setRefresh]=useState(0);
  useEffect(()=>{let alive=true;setData(null);setError("");
    supabase().rpc("wl_platform_sampling_telemetry",{p_tenant_id:site.tenant_id,p_site_id:site.site_id})
      .then(r=>{if(!alive)return;if(r.error)setError(say(r.error));
        else if(r.data?.site_id!==site.site_id||r.data?.tenant_id!==site.tenant_id)setError("Unexpected site response");
        else setData(r.data);}).catch(()=>{if(alive)setError("Telemetry unavailable.");});
    return()=>{alive=false};
  },[site.tenant_id,site.site_id,refresh]);
  return <section className={styles.card} aria-label="Capture diagnostics">
    <div className={styles.actions} style={{justifyContent:"space-between"}}><div><h2>Capture diagnostics</h2><p className="muted">{site.tenant} / {site.site}</p></div><button className="ghost small" onClick={()=>setRefresh(v=>v+1)}>Refresh diagnostics</button></div>
    <p>Latest completed local sampling window. These measurements are not confirmed cloud delivery, network bandwidth or continuous coverage.</p>
    {error?<p role="alert" className="err">{error}</p>:!data?<p role="status">Loading diagnostics...</p>:<>
      <p className="muted">As of {adminDateTime(data.server_time)}. Refresh to update.</p>
      {data.truncated&&<p>Additional recorder rows omitted by the response limit.</p>}
      {!data.recorders?.length&&<div className={styles.empty}>No runtime diagnostics received for this site.</div>}
      {(data.recorders||[]).map((r,i)=>{const v=samplingView(r,data.server_time);return <div className={styles.card} key={r.agent_id+":"+r.recorder_id}>
        <h3>Recorder {i+1} {r.recorder_id?(" ? "+r.recorder_id.slice(0,8)):" ? legacy scope"}</h3>
        {v.state!=="local_only"?<p>{v.state==="stale"?"Stale diagnostics ? current measurements unknown.":"Sampling diagnostics unavailable ? not zero."}</p>:<>
          <p>Window {v.duration}s ? ended {v.age}s before this request. {v.omitted>0? v.omitted+" additional camera buckets omitted.":""}</p>
          <div className={styles.detailGrid}><div className={styles.kv}><small>Capture attempts</small><strong>{n(v.totals.capture_attempt)}</strong></div><div className={styles.kv}><small>Locally queued</small><strong>{n(v.totals.spooled)}</strong></div><div className={styles.kv}><small>Returned to collector</small><strong>{n(v.totals.returned_to_collector)}</strong></div></div>
          <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Camera bucket</th><th>Attempts</th><th>Returned bytes</th><th>Max capture ms</th><th>Queued</th><th>Collector returns</th><th>Unavailable / recorder unavailable</th><th>Paused / delegated</th><th>Duplicates omitted / budget deferred</th></tr></thead><tbody>{v.cameras.map((c,j)=><tr key={j}><td>{c.label}</td><td>{n(c.capture_attempt)}</td><td>{n(c.capture_bytes)}</td><td>{n(c.capture_ms_max)}</td><td>{n(c.spooled)}</td><td>{n(c.returned_to_collector)}</td><td>{n(c.unavailable)} / {n(c.recorder_unavailable)}</td><td>{n(c.spool_paused)} / {n(c.delegated_to_server)}</td><td>{n(c.optional_identical_omitted)} / {n(c.optional_capture_budget_deferred)}</td></tr>)}</tbody></table></div>
        </>}
      </div>})}
    </>}
  </section>;
}
