"use client";

import { useEffect, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { AdminNav, requirePlatformAdmin, roleLabel } from "./admin-shell";
import { adminDateTime, count } from "../time";
import styles from "./admin.module.css";
import {useManagement,ManagementOverview} from "./management";

const when=v=>adminDateTime(v);

export default function PlatformOverview(){
  const management=useManagement();
  const[admin,setAdmin]=useState(null),[data,setData]=useState(null),[error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  async function refresh(){
    setLoading(true);setError("");
    try{
      const guard=await requirePlatformAdmin();if(!guard)return;
      setAdmin(guard.admin);
      if(await management.load()){setData(null);return}
      const result=await supabase().rpc("wl_platform_overview");
      if(result.error||!result.data)throw result.error||new Error("Overview unavailable");
      setData(result.data);
    }catch(e){setData(null);setError(say(e))}finally{setLoading(false)}
  }
  useEffect(()=>{void refresh()},[]);
  const customers=data?.tenants||{},connections=data?.agents||{},last=data?.last_24h||{};
  return <div className="ow ow-admin"><AdminNav active="Overview" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><div className={styles.role}>{admin?roleLabel(admin.role):"Platform"}</div><h1>Business overview</h1><p>Customer health, recurring business and service delivery.</p></div><div className={styles.actions}><a className={styles.link} href="/admin/tenants/">Customers</a><a className={styles.link} href="/admin/billing/">Commercial</a><a className={styles.link} href="/admin/support/">Support</a><button className="ghost small" disabled={loading||management.busy} onClick={refresh}>Refresh data</button></div></div>
    {error&&<div role="alert" className="err">{error}</div>}
    {management.error&&<p className="muted">Management data is not available: {management.error}</p>}
    {management.data?<ManagementOverview data={management.data}/>:!data?<div role="status" className={styles.card}>{loading||management.busy?"Loading WatchLog operations…":"Overview unavailable. Use Refresh data to try again."}</div>:<>
      <div className={styles.grid4}><div className={styles.metric}><div className={styles.metricLabel}>Customers</div><div className={styles.metricValue}>{customers.total??"—"}</div><div className={styles.metricHint}>{customers.active??"—"} active, {customers.trialing??"—"} trialing</div></div><div className={styles.metric}><div className={styles.metricLabel}>Sites</div><div className={styles.metricValue}>{data.sites??"—"}</div><div className={styles.metricHint}>{data.cameras??"—"} cameras discovered</div></div><div className={styles.metric}><div className={styles.metricLabel}>Site connections online</div><div className={styles.metricValue}>{connections.online??"—"}/{connections.total??"—"}</div><div className={styles.metricHint}>{connections.offline??"—"} currently offline</div></div><div className={styles.metric}><div className={styles.metricLabel}>Reports today</div><div className={styles.metricValue}>{last.reports_sent??"—"}</div><div className={styles.metricHint}>{last.report_failures??"—"} failures in 24 hours</div></div></div>
      <div className={styles.grid4}><div className={styles.metric}><div className={styles.metricLabel}>Detections, 24h</div><div className={styles.metricValue}>{count(last.incidents)}</div><div className={styles.metricHint}>Raw camera detections, all customers</div></div><div className={styles.metric}><div className={styles.metricLabel}>Analytics insights, 24h</div><div className={styles.metricValue}>{count(last.analytics)}</div><div className={styles.metricHint}>Operational analytics activity</div></div><div className={styles.metric}><div className={styles.metricLabel}>Trials expiring</div><div className={styles.metricValue}>{data.trials_expiring_3d??"—"}</div><div className={styles.metricHint}>Within the next 3 days</div></div><div className={styles.metric}><div className={styles.metricLabel}>Past due</div><div className={styles.metricValue}>{customers.past_due??"—"}</div><div className={styles.metricHint}>{customers.inactive??"—"} cancelled or expired</div></div></div>
      <section className={styles.card}><div className={styles.actions} style={{justifyContent:"space-between"}}><div><h2 style={{marginBottom:4}}>Recent customers</h2><p className="muted" style={{margin:0}}>Newest accounts and their latest site connection.</p></div><a className={styles.link} href="/admin/tenants/">View all customers</a></div><div className={styles.tableWrap} style={{marginTop:18}}><table className={styles.table}><thead><tr><th>Customer</th><th>Plan</th><th>Subscription</th><th>Sites</th><th>Last site contact</th></tr></thead><tbody>{!data.recent_tenants?.length&&<tr><td colSpan={5}>No recent customers</td></tr>}{(data.recent_tenants||[]).map(t=><tr key={t.id}><td><a className={styles.link} href={`/admin/tenants/?tenant=${t.id}`}>{t.name}</a></td><td>{t.plan}</td><td><span className={`${styles.badge} ${t.subscription_status==="active"?styles.ok:t.subscription_status==="trialing"?styles.warn:styles.muted}`}>{t.subscription_status}</span></td><td>{t.sites}</td><td>{when(t.last_seen_at)}</td></tr>)}</tbody></table></div></section>
    </>}
  </main></div>;
}
