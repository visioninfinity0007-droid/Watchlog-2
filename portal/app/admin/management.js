"use client";

import {useEffect,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {PortalIcon} from "../icons";
import {adminDateTime} from "../time";
import styles from "./admin.module.css";
import ui from "./management.module.css";
import {VisualPanel,VisualBars,MixVisual} from "../owner/dashboard-visuals";
import {statusMix,availableMoney,providerTrend,accountTrend} from "../owner/dashboard-model.mjs";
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
 async function load(){setBusy(true);setError("");try{const r=await supabase().rpc("wl_platform_management_overview");if(r.error)throw r.error;if(!Array.isArray(r.data?.sites))throw new Error("Site data unavailable");setData(r.data)}catch(e){setData(null);setError(say(e))}finally{setBusy(false)}}
 return {data,error,busy,load};
}
export function Figure({label,value,note,icon,href}){
 const content=<><span className={ui.figureLabel}>{label}<PortalIcon name={icon} size={19}/></span><strong>{value}</strong><small>{note}</small></>;
 return href?<a className={ui.figure} href={href}>{content}</a>:<div className={ui.figure}>{content}</div>;
}
function ManagementHistory({asOf,canFinance}){
 const [state,setState]=useState({asOf:null,accounts:null,payments:null});
 useEffect(()=>{if(!asOf)return;let live=true;Promise.allSettled([supabase().rpc("wl_platform_tenants",{p_search:null,p_status:null,p_limit:250,p_offset:0}),canFinance?supabase().rpc("wl_platform_billing"):Promise.resolve(null)]).then(([accounts,payments])=>{if(!live)return;const a=accounts.status==="fulfilled"?accounts.value:null,p=payments.status==="fulfilled"?payments.value:null;setState({asOf,accounts:a&&!a.error?accountTrend(a.data,asOf):null,payments:p&&!p.error?providerTrend(p.data,asOf):null});});return()=>{live=false};},[asOf,canFinance]);
 const ready=state.asOf===asOf;
 return <section className={ui.panel}><div className={ui.panelHead}><div><h2>Needs your attention</h2><p>Service issues to investigate.</p></div><strong>{follow.length}</strong></div>{follow.map(s=><a className={ui.attention} key={s.site_id} href={customerLink(s)}><PortalIcon name="attention"/><span><b>{customerName(s)}</b><small>{health(s)} · {s.site}</small></span><span>›</span></a>)}{!follow.length&&<p className={ui.panelBody}>No connection or evidence follow-up in this view.</p>}</section>
 <div className={ui.split}>
 <VisualPanel title="New customer account records" subtitle="Monthly registrations in the current complete directory; not net active customer growth.">{ready&&state.accounts?<VisualBars points={state.accounts} unit="accounts" label="New account records"/>:<p className={ui.panelBody}>{ready?"A complete dated account directory is required (up to 250 accounts). No partial trend displayed.":"Loading account history..."}</p>}</VisualPanel>
 {canFinance&&<VisualPanel title="Recorded provider collections" subtitle="Successful non-mock PKR transactions by creation month; manual payments and accrual revenue excluded. MTD is incomplete; months outside the guaranteed history are unverified.">{ready&&state.payments?<VisualBars points={state.payments} unit="PKR" format={v=>(v/100).toLocaleString("en-PK",{maximumFractionDigits:2})} label="Provider collections"/>:<p className={ui.panelBody}>{ready?"Dated payment records are unavailable or invalid.":"Loading payment history..."}</p>}</VisualPanel>}
 </div>
}
export function ManagementOverview({data}){
 const [range,setRange]=useState("coverage");
 const sites=(data.sites||[]).filter(s=>s.account_group==="established"),setup=(data.sites||[]).filter(s=>s.account_group==="setup");
 const n=new Set(sites.map(s=>s.tenant_id)).size,cam=sites.reduce((a,s)=>a+Number(s.configured_cameras),0),follow=sites.filter(s=>!s.connected||!s.evidence_1h),finance=data.finance;
 const [search,setSearch]=useState(""),[scope,setScope]=useState("all");
 const visible=sites.filter(s=>(scope==="all"||(scope==="follow"?follow.includes(s):!s.latest_report?.date))&&
   [customerName(s),s.site].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
 const mix=statusMix(sites);
 const value=s=>range==="coverage"?(s.latest_report?.coverage==null?null:Number(s.latest_report.coverage)*100):Number(s.configured_cameras);const max=range==="coverage"?100:Math.max(1,...sites.map(x=>value(x)||0));
 return <div className={ui.workspace}>
 <div className={ui.figures}>
 <Figure label="Established customers / sites" value={n+" / "+sites.length} note={setup.length+" unconnected site(s) in setup"} icon="team" href="/admin/tenants/"/>
 <Figure label="Configured cameras" value={number(cam)} note="Canonical configured cameras, not online count" icon="cameras" href="/admin/operations/"/>
 {finance&&<><RecurringSummary/><Figure label="Provider collections this month" value={cash(finance.provider_month_minor)} note="Succeeded non-mock PKR transactions only" icon="reports" href="/admin/billing/"/></>}
 <Figure label="Service follow-up" value={follow.length} note="Unconnected or no evidence in the last hour" icon="attention" href="/admin/operations/"/>
 </div>
 <ManagementHistory asOf={data.as_of} canFinance={Boolean(finance)}/>
 <div className={ui.split}>
 <VisualPanel title="Current site service health" subtitle="Connection and recent evidence, not individual camera uptime."><MixVisual items={[{label:"Receiving evidence",value:mix.receiving,color:"teal"},{label:"Connected, no recent evidence",value:mix.quiet,color:"amber"},{label:"Disconnected",value:mix.offline,color:"red"},{label:"Not confirmed",value:mix.unknown,color:"gray"}]}/></VisualPanel>
 {finance&&<VisualPanel title="This month's financial measures" subtitle="Separate financial measures, not a revenue trend or additive total."><VisualBars unit="PKR" label="Current month" format={v=>Math.round(v/100).toLocaleString("en-PK")} points={[{key:"provider",label:"Provider collections",value:availableMoney(finance?.provider_month_minor)},{key:"manual",label:"Manual collections",value:availableMoney(finance?.manual_month_minor)},{key:"invoiced",label:"Invoiced",value:availableMoney(finance?.invoiced_month_minor)}]}/></VisualPanel>}
 </div>
 <div className={ui.split}>
 <section className={ui.panel}><div className={ui.panelHead}><div><h2>{range==="coverage"?"Latest report coverage":"Configured cameras by site"}</h2><p>{range==="coverage"?"Latest stored report per site; dates may differ.":"Physical configured cameras, not connected devices."}</p></div><div className={ui.segment}>{["coverage","cameras"].map(r=><button className="ow-plain" key={r} aria-pressed={range===r} onClick={()=>setRange(r)}>{r==="coverage"?"Reports":"Cameras"}</button>)}</div></div><div className={ui.panelBody}>{sites.map(s=><a className={ui.chartRow} key={s.site_id} href={range==="coverage"?siteLink(s,"reports")+(s.latest_report?.id?"&report="+encodeURIComponent(s.latest_report.id):""):customerLink(s)} title={customerName(s)+" / "+s.site+" / "+(range==="coverage"?coverage(s.latest_report?.coverage):number(value(s)))}><span>{customerName(s)}<small>{s.site}{range==="coverage"&&s.latest_report?.date?" · "+s.latest_report.date:""}</small></span><span className={ui.track}>{value(s)!=null&&<i style={{width:Math.min(100,value(s)/max*100)+"%"}}/>}</span><b>{range==="coverage"?(value(s)==null?"—":coverage(s.latest_report.coverage)):number(value(s))}</b><span aria-hidden="true">›</span></a>)}{!sites.length&&<p>No established customer sites.</p>}</div></section>
 </div>
 <section className={ui.panel}><div className={ui.panelHead}><div><h2>Customer health</h2><p>Established sites; unconnected accounts are in the customer directory.</p></div><a className={styles.link} href="/admin/tenants/">All customers →</a></div><div className={ui.filters}>
 <input type="search" placeholder="Find customer or site" aria-label="Find customer or site" value={search} onChange={e=>setSearch(e.target.value)}/>
 <select aria-label="Filter customer health" value={scope} onChange={e=>setScope(e.target.value)}><option value="all">All established sites</option><option value="follow">Service follow-up</option><option value="missing">No dated report</option></select>
 <span role="status">{visible.length} of {sites.length} sites</span>
 {(search||scope!=="all")&&<button type="button" className="ghost small" onClick={()=>{setSearch("");setScope("all")}}>Clear filters</button>}</div>
 {!visible.length?<p>{sites.length?"No sites match these filters.":"No established sites yet."}</p>:<div className={styles.tableWrap+" "+ui.healthList}><table className={styles.table}><thead><tr><th>Customer / site</th><th>Service status</th><th>Cameras</th><th>Evidence · 24h</th><th>Latest report coverage</th><th>Last contact</th><th>Workspace</th></tr></thead><tbody>{visible.map(s=><tr key={s.site_id}><td data-label="Customer / site"><b>{customerName(s)}</b><small className={ui.secondary}>{s.site}</small></td><td data-label="Service status"><span className={styles.badge+" "+(s.connected&&s.evidence_1h?styles.ok:styles.warn)}>{health(s)}</span></td><td data-label="Cameras">{number(s.configured_cameras)}</td><td data-label="Evidence · 24h">{number(s.evidence_24h)}</td><td data-label="Latest report coverage">{coverage(s.latest_report?.coverage)}<small className={ui.secondary}>{s.latest_report?.date||""}</small></td><td data-label="Last contact">{adminDateTime(s.last_contact,"Not recorded")}</td><td data-label="Workspace"><a className={styles.link} href={customerLink(s)}>Workspace →</a></td></tr>)}</tbody></table></div>}</section>
 <p className={ui.secondary}>Updated {adminDateTime(data.as_of)}. Coverage belongs to the stored report date; it is not live monitoring coverage.</p>
 </div>;
}
