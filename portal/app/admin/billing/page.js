"use client";

import { useEffect, useState } from "react";
import { supabase } from "../../../lib/supabase";
import { AdminNav, requirePlatformAdmin } from "../admin-shell";
import { adminDateTime } from "../../time";
import styles from "../admin.module.css";
import {useManagement,Figure,cash} from "../management";
import ui from "../management.module.css";
import {RecurringRates} from "../business-controls";
import CommercialRateCards from "../commercial-rate-cards";

const fmt=v=>adminDateTime(v,"Never");
const money=(n,c="PKR")=>n==null?"-":`${c} ${(Number(n)/100).toLocaleString("en-PK")}`;

export default function CommercialAdmin(){
  const management=useManagement();
  const [admin,setAdmin]=useState(null),[data,setData]=useState(null),[customers,setCustomers]=useState([]),[error,setError]=useState(""),[view,setView]=useState("summary");
  const [loading,setLoading]=useState(true);
  const [total,setTotal]=useState(0),[more,setMore]=useState(false),[queueError,setQueueError]=useState(""),[focus,setFocus]=useState("all"),[visible,setVisible]=useState(20);
  function acceptPage(result,prior){
    const rows=result.data?.items,count=result.data?.total;
    if(result.error||!Array.isArray(rows)||!Number.isSafeInteger(count)||count<0||
       (prior.length&&total!==count)||rows.length!==Math.min(200,count-prior.length)||
       rows.some(t=>!t?.id||!t.name)||new Set([...prior,...rows].map(t=>t.id)).size!==prior.length+rows.length)throw Error();
    setCustomers([...prior,...rows]);setTotal(count);
  }
  async function loadMore(){
    if(loading||more||customers.length>=total||!["platform_owner","platform_admin"].includes(admin?.role))return;
    setMore(true);setQueueError("");
    try{
      const page=await supabase().rpc("wl_platform_tenants",{p_search:null,p_status:null,p_limit:200,p_offset:customers.length});
      acceptPage(page,customers);
    }catch{setQueueError("The next accounts could not be confirmed. Refresh the queue to check for changes.")}
    finally{setMore(false)}
  }
  async function refresh(){
    if(more)return;
    setQueueError("");setTotal(0);setVisible(20);
    setLoading(true);setError("");setData(null);setCustomers([]);
    try{
      const [b,t]=await Promise.all([supabase().rpc("wl_platform_billing"),supabase().rpc("wl_platform_tenants",{p_search:null,p_status:null,p_limit:200,p_offset:0}),management.load()]);
      if(b.error||t.error||!Array.isArray(b.data?.by_plan)||!Array.isArray(b.data?.by_status)||!Array.isArray(t.data?.items))throw Error();
      acceptPage(t,[]);setData(b.data);
    }catch{setError("Billing and customer follow-up could not be verified. Refresh to try again.")}
    finally{setLoading(false)}
  }
  useEffect(()=>{(async()=>{
    const guard=await requirePlatformAdmin();if(!guard)return;
    setAdmin(guard.admin);
    if(location.hash==="#recurring")setView("rates");else if(location.hash==="#rate-cards")setView("cards");
    if(!["platform_owner","platform_admin"].includes(guard.admin.role)){
      setError("Financial reports require a platform owner or administrator.");setLoading(false);return;
    }
    await refresh();
  })().catch(()=>{setError("Billing access could not be checked.");setLoading(false)})},[]); // eslint-disable-line react-hooks/exhaustive-deps
  const byPlan=Object.fromEntries((data?.by_plan||[]).map(x=>[x.plan,Number(x.tenants)])),byStatus=Object.fromEntries((data?.by_status||[]).map(x=>[x.status,Number(x.tenants)]));
  const matches=customers.filter(c=>focus==="requests"?!!c.requested_plan:focus==="all"?c.subscription_status==="past_due"||c.subscription_status==="trialing"||c.requested_plan:c.subscription_status===focus);
  const followUp=matches.slice(0,visible);
  return <div className="ow ow-admin"><AdminNav active="Commercial" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><h1>Revenue &amp; billing</h1><p>Manage plans, trials, billing follow-up and customer commercial records from one operating view.</p></div><div className={styles.actions}><a className={styles.link} href="/admin/tenants/">Open customer directory</a><button className="ghost small" onClick={refresh} disabled={loading||management.busy||!["platform_owner","platform_admin"].includes(admin?.role)}>Refresh financial summary</button></div></div>
    {error&&<div role="alert" className="err">{error}</div>}
    {management.error&&<p className="muted">Commercial overview unavailable: {management.error}</p>}
    {!loading&&!error&&management.data?.finance&&<div className={ui.figures} style={{marginBottom:22}}><Figure label="Invoiced this month" value={cash(management.data.finance.invoiced_month_minor)} note="PKR invoices excluding drafts and voids" icon="reports"/><Figure label="Provider payments this month" value={cash(management.data.finance.provider_month_minor)} note="Non-mock succeeded transactions" icon="reports"/><Figure label="Manual payments this month" value={cash(management.data.finance.manual_month_minor)} note="Separate ledger; reconcile before adding" icon="reports"/></div>}
    <div className="admin-subnav" aria-label="Commercial sections">{[["summary","Financial overview"],["rates","Agreed monthly charges"],["cards","Approved rate cards"]].map(([k,label])=><button key={k} className="ghost small" aria-pressed={view===k} onClick={()=>{setView(k);history.replaceState({}, "",k==="rates"?"/admin/billing/#recurring":k==="cards"?"/admin/billing/#rate-cards":"/admin/billing/")}}>{label}</button>)}</div>
    {view==="rates"&&<RecurringRates admin={admin}/>}
    {view==="cards"&&<CommercialRateCards admin={admin}/>}
    {view==="summary"&&<>
    {loading?<div role="status" className={styles.card}>Loading commercial status…</div>:!data?null:<>
      <div className={styles.grid4}><div className={styles.metric}><div className={styles.metricLabel}>Starter</div><div className={styles.metricValue}>{byPlan.starter||0}</div><div className={styles.metricHint}>customer accounts</div></div><div className={styles.metric}><div className={styles.metricLabel}>Growth</div><div className={styles.metricValue}>{byPlan.growth||0}</div><div className={styles.metricHint}>customer accounts</div></div><div className={styles.metric}><div className={styles.metricLabel}>Enterprise</div><div className={styles.metricValue}>{byPlan.enterprise||0}</div><div className={styles.metricHint}>customer accounts</div></div><div className={styles.metric}><div className={styles.metricLabel}>Past due or trialing</div><div className={styles.metricValue}>{(byStatus.past_due||0)+(byStatus.trialing||0)}</div><div className={styles.metricHint}>{byStatus.past_due||0} past due · {byStatus.trialing||0} trialing</div></div></div>

      <div className={styles.twoCol}><section className={styles.card}><h2>Commercial action queue</h2><p className="muted" role="status">Checked {customers.length} of {total} accounts · showing {followUp.length} of {matches.length} matches so far.</p>
        <label>Follow-up type <select value={focus} onChange={e=>{setFocus(e.target.value);setVisible(20)}}><option value="all">All follow-ups</option><option value="past_due">Past due</option><option value="trialing">Trial reviews</option><option value="requests">Plan requests</option></select></label>
        {queueError&&<p role="alert">{queueError} <button className="ghost small" onClick={refresh}>Refresh queue</button></p>}
        <div className={styles.stack}>{followUp.map(t=><a className={styles.row} style={{textDecoration:"none"}} href={`/admin/tenants/?tenant=${encodeURIComponent(t.id)}&tab=billing&billing=${focus!=="requests"&&t.subscription_status==="past_due"?"invoices":"subscription"}`} key={t.id}><div><strong>{t.name}</strong><small style={{textTransform:"capitalize"}}>{t.plan} · {t.subscription_status}{t.requested_plan?` · requested ${t.requested_plan}`:""}</small></div><span className={`${styles.badge} ${t.subscription_status==="past_due"?styles.bad:t.subscription_status==="trialing"?styles.warn:styles.muted}`}>Review</span></a>)}{!followUp.length&&<div className={styles.empty}>No follow-up matches in the accounts checked.</div>}</div>
        <div className={styles.actions}>
          {matches.length>visible&&<button className="ghost small" onClick={()=>setVisible(v=>v+20)}>Show more matches</button>}
          {customers.length<total&&!queueError&&<button className="ghost small" onClick={loadMore} disabled={more}>{more?"Checking accounts…":"Check next accounts"}</button>}
        </div></section><section className={styles.card}><h2>What you can manage</h2><div className={styles.stack}><div className={styles.row}><div><strong>Plan & trial</strong><small>Change package, extend trials and record the reason.</small></div><span className={`${styles.badge} ${styles.ok}`}>Audited</span></div><div className={styles.row}><div><strong>Invoices & payments</strong><small>Generate invoices, print/save PDF and record verified manual payments.</small></div><span className={`${styles.badge} ${styles.ok}`}>Customer 360</span></div><div className={styles.row}><div><strong>Contracts</strong><small>Create service agreements, print/save PDF and track sent/signed status.</small></div><span className={`${styles.badge} ${styles.ok}`}>Customer 360</span></div><div className={styles.row}><div><strong>Billing contacts</strong><small>Maintain legal name, billing email, address, tax ID and payment terms.</small></div><span className={`${styles.badge} ${styles.ok}`}>Customer 360</span></div></div></section></div>

      <section className={styles.card}><h2>Trials expiring within 7 days</h2><div className={styles.stack}>{(data.trials_expiring||[]).map(t=><a className={styles.row} style={{textDecoration:"none"}} href={`/admin/tenants/?tenant=${t.tenant_id}&tab=billing&billing=subscription`} key={t.tenant_id}><div><strong>{t.tenant}</strong><small>Ends {fmt(t.ends_at)}</small></div><span className={`${styles.badge} ${styles.warn}`}>Review customer</span></a>)}{!(data.trials_expiring||[]).length&&<div className={styles.empty}>No trials expire in the next 7 days.</div>}</div></section>

      <section className={styles.card}><h2>Recent provider transactions</h2><p className="muted">Payment-provider activity is kept separate from manual payment records entered in Customer 360.</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer</th><th>Plan</th><th>Amount</th><th>Method</th><th>Status</th><th>Created</th></tr></thead><tbody>{(data.transactions||[]).filter(p=>String(p.provider).toLowerCase()!=="mock").map((p,i)=><tr key={`${p.tenant_id}-${p.created_at}-${i}`}><td><a className={styles.link} href={`/admin/tenants/?tenant=${p.tenant_id}&tab=billing&billing=invoices`}>{p.tenant}</a></td><td>{p.plan||"-"}</td><td>{money(p.amount_minor,p.currency)}</td><td>{p.provider}</td><td><span className={`${styles.badge} ${p.status==="succeeded"?styles.ok:p.status==="failed"?styles.bad:styles.muted}`}>{p.status}</span></td><td>{fmt(p.created_at)}</td></tr>)}{!(data.transactions||[]).filter(p=>String(p.provider).toLowerCase()!=="mock").length&&<tr><td colSpan="6"><div className={styles.empty}>No provider transactions in the last 90 days.</div></td></tr>}</tbody></table></div></section>
    </>}
    </>}
  </main></div>;
}
