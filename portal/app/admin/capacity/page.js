"use client";
// Admin > Capacity (0230): how many cameras and sites this server and the ChatGPT reviews can hold before
// we have to scale. Figures come from wl_platform_capacity: measured server samples (every 10 minutes),
// busy-day storage per camera and the camera views the ChatGPT routines open per camera in a busy hour.

import {useCallback,useEffect,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import {AdminNav,requirePlatformAdmin,canOperate} from "../admin-shell";
import {adminDateTime} from "../../time";
import styles from "../admin.module.css";

const n=v=>v==null||v===""?"–":Number(v).toLocaleString("en-PK");
const SETTINGS=[
  ["chatgpt_runs_per_hour","ChatGPT runs an hour","Scheduled review runs (hourly review + event reviews)"],
  ["chatgpt_views_per_run","Camera views per run","What one run can open; the largest run so far opened 159"],
  ["planning_retention_days","Camera views kept (days)","Retention to plan for (Growth plan keeps 30)"],
  ["events_keep_days","Detections kept (days)","Detections are not pruned today"],
  ["disk_reserve_pct","Disk held back (%)","Never plan to fill the disk"],
  ["cpu_target_pct","Processor target (%)","Busiest the machine should get"],
  ["mem_reserve_mb","Memory held back (MB)","Room for other apps and spikes"],
];

function Meter({used,total}){
  const u=Number(used),t=Number(total);
  if(!(t>0)||!(u>=0))return null;
  const p=Math.min(100,Math.round(u/t*100));
  const tone=p>=90?"var(--ow-bad)":p>=70?"var(--ow-warn)":"var(--ow-ok)";
  return <div aria-hidden="true" style={{height:6,borderRadius:3,background:"var(--ow-line)",overflow:"hidden",marginTop:6,maxWidth:220}}>
    <div style={{width:p+"%",height:"100%",background:tone}}/></div>;
}

export default function AdminCapacity(){
  const[admin,setAdmin]=useState(null),[cap,setCap]=useState(null),[error,setError]=useState("");
  const[form,setForm]=useState({}),[saving,setSaving]=useState(false),[saved,setSaved]=useState("");

  const load=useCallback(async()=>{
    const{data,error}=await supabase().rpc("wl_platform_capacity");
    if(error)setError(say(error));else{setCap(data);setForm(data?.settings||{});setError("")}
  },[]);
  useEffect(()=>{(async()=>{const g=await requirePlatformAdmin();if(!g)return;setAdmin(g.admin);load()})()},[load]);

  async function save(e){
    e.preventDefault();setSaving(true);setSaved("");
    const p={};for(const[k]of SETTINGS)if(form[k]!==""&&form[k]!=null)p[k]=Number(form[k]);
    const{data,error}=await supabase().rpc("wl_platform_capacity_settings_update",{p});
    setSaving(false);
    if(error)setError(say(error));else{setCap(data);setForm(data?.settings||{});setSaved("Saved. Limits worked out again.")}
  }

  const live=cap?.live||{},srv=cap?.server,b=cap?.bottleneck,res=cap?.resources||[];
  const roomSites=b?Math.max(0,Number(b.sites_max)-Number(live.sites||0)):null;
  const roomCams=b?Math.max(0,Number(b.cameras_max)-Number(live.cameras||0)):null;
  const can=canOperate(admin?.role);

  return <div className="ow ow-admin"><AdminNav active="Capacity" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><div className={styles.role}>Platform</div><h1>Capacity</h1>
      <p>How many cameras and sites this server and the ChatGPT reviews can hold before we have to scale. Worked out from what the platform actually uses; the server is shared with other apps, so only what is free on the whole machine counts.</p></div>
      <div className={styles.actions}><button className="ghost small" onClick={load}>Work out again</button></div></div>
    {error&&<div className="notice bad" role="alert">{error}</div>}
    {!cap&&!error&&<p className="muted">Working out capacity…</p>}

    {cap&&<>
      <section className={styles.card} style={{borderTop:0,paddingTop:0}}>
        {b?<>
          <h2 style={{fontSize:20}}>Room for about {n(roomSites)} more site{roomSites===1?"":"s"} ({n(roomCams)} cameras)</h2>
          <p className="muted" style={{margin:"4px 0 0",fontSize:13.5}}>Up to {n(b.sites_max)} sites / {n(b.cameras_max)} cameras in total at {live.cameras_per_site} cameras a site. <strong style={{color:"var(--ow-ink)"}}>{b.label}</strong> runs out first. {b.scale}</p>
        </>:<p className="muted">Not enough measurements yet to work out a limit.</p>}
        {!srv&&<p className="muted" style={{marginTop:8}}>Waiting for the first server reading (taken every 10 minutes). Storage, memory and processor limits appear after it.</p>}
      </section>

      <div className={styles.grid4}>
        <div className={styles.metric}><div className={styles.metricLabel}>Live sites</div><div className={styles.metricValue}>{n(live.sites)}</div><div className={styles.metricHint}>Sent anything in 14 days</div></div>
        <div className={styles.metric}><div className={styles.metricLabel}>Live cameras</div><div className={styles.metricValue}>{n(live.cameras)}</div><div className={styles.metricHint}>{live.cameras_per_site} a site on average</div></div>
        <div className={styles.metric}><div className={styles.metricLabel}>Camera views stored</div><div className={styles.metricValue}>{n(live.camera_views_gb)} GB</div><div className={styles.metricHint}>Database {n(live.database_gb)} GB in all</div></div>
        <div className={styles.metric}><div className={styles.metricLabel}>Server</div><div className={styles.metricValue}>{srv?`${srv.cpu_cores} cores · ${Math.round(srv.mem_total_mb/1024)} GB`:"–"}</div><div className={styles.metricHint}>{srv?`Read ${adminDateTime(srv.sampled_at,"")} · ${srv.samples_24h} readings in 24 h`:"No reading yet"}</div></div>
      </div>

      <section className={styles.card}>
        <h2>What runs out, and when</h2>
        <p>Each line is one limit. The smallest one decides how far we can grow.</p>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Resource</th><th>In use now</th><th className={styles.num}>Cameras max</th><th className={styles.num}>Sites max</th><th>How it is worked out</th></tr></thead>
          <tbody>{res.map(r=>{const first=b&&r.key===b.key;return <tr key={r.key}>
            <td><strong style={{color:"var(--ow-ink)"}}>{r.label}</strong>{first&&<div><span className={`${styles.badge} ${styles.warn}`}>Runs out first</span></div>}</td>
            <td>{r.used!=null?`${n(r.used)}${r.total!=null?" of "+n(r.total):""} ${r.unit}`:<span className="muted">Waiting for a reading</span>}<Meter used={r.used} total={r.total}/>
              {r.per_camera!=null&&<div className="muted" style={{marginTop:4}}>{n(r.per_camera)} {r.per_camera_unit}</div>}</td>
            <td className={styles.num}>{n(r.cameras_max)}</td>
            <td className={styles.num}>{n(r.sites_max)}</td>
            <td style={{maxWidth:420}}><span style={{fontSize:12.5}}>{r.basis}</span><div className="muted" style={{marginTop:4}}>To scale: {r.scale}</div></td>
          </tr>})}</tbody></table></div>
      </section>

      {srv&&<section className={styles.card}>
        <h2>Server right now</h2>
        <div className={styles.detailGrid}>
          <div className={styles.kv}><small>Processor busy</small><strong>{n(srv.cpu_busy_pct)}% now · {n(srv.cpu_busy_p90_24h)}% busy moments</strong></div>
          <div className={styles.kv}><small>Memory free</small><strong>{n(srv.mem_available_mb)} MB now · lowest {n(srv.mem_available_min_24h)} MB</strong></div>
          <div className={styles.kv}><small>Disk free</small><strong>{n(srv.disk_free_gb)} of {n(srv.disk_total_gb)} GB</strong></div>
          <div className={styles.kv}><small>Swap in use</small><strong>{n(srv.swap_used_mb)} MB</strong></div>
          <div className={styles.kv}><small>WatchLog memory</small><strong>{n(srv.watchlog_mem_mb)} MB</strong></div>
          <div className={styles.kv}><small>WatchLog processor</small><strong>{n(srv.watchlog_cpu_pct)}% of a core</strong></div>
        </div>
      </section>}

      <section className={styles.card}>
        <h2>Planning settings</h2>
        <p>Change these when the plan changes, for example a second ChatGPT account (double the runs) or a longer retention.{!can?" Only platform owners and admins can change them.":""}</p>
        <form onSubmit={save} className={styles.formGrid} style={{maxWidth:760}}>
          {SETTINGS.map(([k,label,hint])=><label key={k} className={styles.field}><span>{label}</span>
            <input type="number" inputMode="numeric" min="0" value={form[k]??""} disabled={!can} onChange={e=>setForm({...form,[k]:e.target.value})}/>
            <span className="muted" style={{fontWeight:400,fontSize:12}}>{hint}</span></label>)}
          {can&&<div style={{gridColumn:"1 / -1",display:"flex",gap:12,alignItems:"center"}}><button type="submit" disabled={saving}>{saving?"Saving…":"Save and work out again"}</button>{saved&&<span className="muted">{saved}</span>}</div>}
        </form>
      </section>
    </>}
  </main></div>;
}
