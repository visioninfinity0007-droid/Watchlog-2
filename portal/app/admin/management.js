"use client";

import {useEffect,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {PortalIcon} from "../icons";
import {adminDateTime} from "../time";
import styles from "./admin.module.css";
import ui from "./management.module.css";
import {RecurringSummary} from "./business-controls";

export const siteLink=(s,view)=>"/admin/"+view+"/?tenant="+encodeURIComponent(s.tenant_id)+"&site="+encodeURIComponent(s.site_id);
export const customerLink=s=>"/admin/tenants/?tenant="+encodeURIComponent(s.tenant_id)+"&site="+encodeURIComponent(s.site_id)+"&tab=sites";
export const number=v=>v==null?"Not recorded":Number(v).toLocaleString("en-PK");
export const cash=v=>v==null?"Not recorded":"PKR "+(Number(v)/100).toLocaleString("en-PK");
export const health=s=>!s.registrations?"Awaiting setup":!s.connected?"Site computer offline":!s.evidence_1h?"Connected · no recent evidence":"Receiving evidence";
export const customerName=s=>s.tenant==="chaiwala"?"Chai Wala":s.tenant;
export const coverage=v=>v==null?"Not recorded":(Number(v)*100).toFixed(1)+"%";
export function useManagement(){
 const [data,setData]=useState(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 async function load(){setBusy(true);setError("");try{const r=await supabase().rpc("wl_platform_management_overview");if(r.error)throw r.error;setData(r.data)}catch(e){setError(say(e))}finally{setBusy(false)}}
 return {data,error,busy,load};
}
export function Figure({label,value,note,icon,href}){
 const content=<><span className={ui.figureLabel}>{label}<PortalIcon name={icon} size={19}/></span><strong>{value}</strong><small>{note}</small></>;
 return href?<a className={ui.figure} href={href}>{content}</a>:<div className={ui.figure}>{content}</div>;
}
export function ManagementOverview({data}){
 const [range,setRange]=useState("coverage");
 const sites=(data.sites||[]).filter(s=>s.account_group==="established"),setup=(data.sites||[]).filter(s=>s.account_group==="setup");
 const n=new Set(sites.map(s=>s.tenant_id)).size,cam=sites.reduce((a,s)=>a+Number(s.configured_cameras),0),follow=sites.filter(s=>!s.connected||!s.evidence_1h),finance=data.finance;
 const value=s=>range==="coverage"?(s.latest_report?.coverage==null?null:Number(s.latest_report.coverage)*100):Number(s.configured_cameras);const max=range==="coverage"?100:Math.max(1,...sites.map(x=>value(x)||0));
 return <div className={ui.workspace}>
 <div className={ui.figures}>
 <Figure label="Established customers / sites" value={n+" / "+sites.length} note={setup.length+" unconnected site(s) in setup"} icon="team" href="/admin/tenants/"/>
 <Figure label="Configured cameras" value={number(cam)} note="Canonical configured cameras, not online count" icon="cameras" href="/admin/operations/"/>
 {finance&&<><RecurringSummary/><Figure label="Provider collections this month" value={cash(finance.provider_month_minor)} note="Succeeded non-mock PKR transactions only" icon="reports" href="/admin/billing/"/></>}
 <Figure label="Service follow-up" value={follow.length} note="Unconnected or no evidence in the last hour" icon="attention" href="/admin/operations/"/>
 </div>
 <div className={ui.split}>
 <section className={ui.panel}><div className={ui.panelHead}><div><h2>{range==="coverage"?"Latest report coverage":"Configured cameras by site"}</h2><p>{range==="coverage"?"Latest stored report per site; dates may differ.":"Physical configured cameras, not connected devices."}</p></div><div className={ui.segment}>{["coverage","cameras"].map(r=><button className="ow-plain" key={r} aria-pressed={range===r} onClick={()=>setRange(r)}>{r==="coverage"?"Reports":"Cameras"}</button>)}</div></div><div className={ui.panelBody}>{sites.map(s=><a className={ui.chartRow} key={s.site_id} href={range==="coverage"?siteLink(s,"reports")+(s.latest_report?.id?"&report="+encodeURIComponent(s.latest_report.id):""):customerLink(s)} title={customerName(s)+" / "+s.site+" / "+(range==="coverage"?coverage(s.latest_report?.coverage):number(value(s)))}><span>{customerName(s)}<small>{s.site}{range==="coverage"&&s.latest_report?.date?" · "+s.latest_report.date:""}</small></span><span className={ui.track}>{value(s)!=null&&<i style={{width:Math.min(100,value(s)/max*100)+"%"}}/>}</span><b>{range==="coverage"?(value(s)==null?"—":coverage(s.latest_report.coverage)):number(value(s))}</b><span aria-hidden="true">›</span></a>)}{!sites.length&&<p>No established customer sites.</p>}</div></section>
 <section className={ui.panel}><div className={ui.panelHead}><div><h2>Needs your attention</h2><p>Service issues to investigate.</p></div><strong>{follow.length}</strong></div>{follow.map(s=><a className={ui.attention} key={s.site_id} href={customerLink(s)}><PortalIcon name="attention"/><span><b>{customerName(s)}</b><small>{health(s)} · {s.site}</small></span><span>›</span></a>)}{!follow.length&&<p className={ui.panelBody}>No connection or evidence follow-up in this view.</p>}</section>
 </div>
 <section className={ui.panel}><div className={ui.panelHead}><div><h2>Customer health</h2><p>Established sites; unconnected accounts are in the customer directory.</p></div><a className={styles.link} href="/admin/tenants/">All customers →</a></div><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer / site</th><th>Service status</th><th>Cameras</th><th>Evidence · 24h</th><th>Latest report coverage</th><th>Last contact</th><th>Workspace</th></tr></thead><tbody>{sites.map(s=><tr key={s.site_id}><td><b>{customerName(s)}</b><small className={ui.secondary}>{s.site}</small></td><td><span className={styles.badge+" "+(s.connected&&s.evidence_1h?styles.ok:styles.warn)}>{health(s)}</span></td><td>{number(s.configured_cameras)}</td><td>{number(s.evidence_24h)}</td><td>{coverage(s.latest_report?.coverage)}<small className={ui.secondary}>{s.latest_report?.date||""}</small></td><td>{adminDateTime(s.last_contact,"Not recorded")}</td><td><a className={styles.link} href={customerLink(s)}>Workspace →</a></td></tr>)}</tbody></table></div></section>
 <p className={ui.secondary}>Updated {adminDateTime(data.as_of)}. Coverage belongs to the stored report date; it is not live monitoring coverage.</p>
 </div>;
}
