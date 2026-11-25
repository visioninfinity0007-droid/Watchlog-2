"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase, say } from "../../../lib/supabase";
import { AdminNav, requirePlatformAdmin } from "../admin-shell";
import { adminDateTime } from "../../time";
import styles from "../admin.module.css";
import {InstallerInventory} from "../setup-tools";
import {useManagement} from "../management";

const fmt=v=>adminDateTime(v,"Never");

export default function Operations(){
 const management=useManagement();
  const[admin,setAdmin]=useState(null),[sites,setSites]=useState([]),[error,setError]=useState(""),[filter,setFilter]=useState("all");
  useEffect(()=>{(async()=>{const guard=await requirePlatformAdmin();if(!guard)return;setAdmin(guard.admin);void management.load();const{data,error}=await supabase().rpc("wl_platform_operations",{p_limit:500});if(error)setError(say(error));else setSites(data?.sites||[]);})();},[]);
  const rows=useMemo(()=>sites.filter(s=>filter==="all"||(filter==="offline"&&!s.agent_online)||(filter==="report_failures"&&Number(s.report_failures_7d)>0)||(filter==="analytics"&&Number(s.analytics_rules)>0)),[sites,filter]);
  const offline=sites.filter(s=>!s.agent_online).length,failed=sites.filter(s=>Number(s.report_failures_7d)>0).length;
  return <div className="ow ow-admin"><AdminNav active="Operations" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><h1>Service operations</h1><p>Service health across customer sites, camera systems, site connections, analytics and daily reporting.</p></div><div className={styles.actions}><a className={styles.link} href="/admin/tenants/">Customers</a><a className={styles.link} href="/admin/support/">Support</a></div></div>
    {error&&<div className="err">{error}</div>}
    <div className={styles.grid4}><div className={styles.metric}><div className={styles.metricLabel}>Sites</div><div className={styles.metricValue}>{sites.length}</div><div className={styles.metricHint}>Across all customers</div></div><div className={styles.metric}><div className={styles.metricLabel}>Site connections offline</div><div className={styles.metricValue}>{offline}</div><div className={styles.metricHint}>No recent contact</div></div><div className={styles.metric}><div className={styles.metricLabel}>Report issues</div><div className={styles.metricValue}>{failed}</div><div className={styles.metricHint}>Failed delivery in 7 days</div></div><div className={styles.metric}><div className={styles.metricLabel}>Analytics sites</div><div className={styles.metricValue}>{sites.filter(s=>Number(s.analytics_rules)>0).length}</div><div className={styles.metricHint}>At least one active analytics setup</div></div></div>
    <div className={styles.toolbar}><select aria-label="Filter sites" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All sites</option><option value="offline">Connection offline</option><option value="report_failures">Report failures</option><option value="analytics">Analytics configured</option></select><span className="muted">{rows.length} site{rows.length===1?"":"s"}</span></div>
    <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer / site</th><th>Camera system</th><th>Site connection</th><th>Cameras</th><th>24h activity</th><th>Reporting</th><th>Next action</th></tr></thead><tbody>{rows.map(s=><tr key={s.site_id}><td><a className={styles.link} href={`/admin/tenants/?tenant=${s.tenant_id}`}>{s.tenant}</a><div>{s.site}</div><span className="muted">{s.site_type||"custom"}</span></td><td>{s.recorder_vendor||"Not identified"}</td><td><span className={`${styles.badge} ${s.agent_online?styles.ok:styles.bad}`}>{s.agent_online?"Connected":"Offline"}</span><div className="muted" style={{marginTop:6}}>{s.agent_version?`WatchLog ${s.agent_version}`:"Version unavailable"}</div><div className="muted">{fmt(s.last_seen_at)}</div></td><td>{management.data?.sites?.find(x=>x.site_id===s.site_id)?.configured_cameras??s.cameras}<div className="muted">{s.analytics_rules} analytics setup{s.analytics_rules===1?"":"s"}</div></td><td>{s.incidents_24h} detections<div className="muted">{s.analytics_24h} insights</div></td><td>{fmt(s.last_report_at)}<div style={{marginTop:6}}><span className={`${styles.badge} ${Number(s.report_failures_7d)>0?styles.bad:styles.ok}`}>{Number(s.report_failures_7d)>0?`${s.report_failures_7d} failures`:`No failures recorded`}</span></div></td><td><div className={styles.stack}><a className={styles.link} href={"/admin/tenants/?tenant="+encodeURIComponent(s.tenant_id)}>Customer workspace</a><a className={styles.link} href={"/admin/analytics/?tenant="+encodeURIComponent(s.tenant_id)+"&site="+encodeURIComponent(s.site_id)}>Analytics setup</a><a className={styles.link} href={"/admin/reports/?tenant="+encodeURIComponent(s.tenant_id)+"&site="+encodeURIComponent(s.site_id)}>Reports</a><a className={styles.link} href={"/admin/support/?tenant="+encodeURIComponent(s.tenant_id)}>Support</a></div></td></tr>)}{!rows.length&&<tr><td colSpan="7"><div className={styles.empty}>No sites match this operational filter.</div></td></tr>}</tbody></table></div>
    <InstallerInventory admin={admin}/>
  </main></div>;
}
