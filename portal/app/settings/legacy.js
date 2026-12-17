"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { requireTenant, setupPill } from "../shell";
import { OwnerPage, Lead, Section, Row, Status, RailSection, Stat, Summary, Empty, Loading, Notice } from "../owner/ui";
import { siteDateTime, siteDate, calendarDate } from "../time";

const INSTALLER_URL=process.env.NEXT_PUBLIC_INSTALLER_URL||"";
const BILLING_URL=process.env.NEXT_PUBLIC_BILLING_URL||"";
const BILLING_PROVIDER=process.env.NEXT_PUBLIC_BILLING_PROVIDER||"";
const MARKETING_URL=process.env.NEXT_PUBLIC_MARKETING_URL||"";
function fmt(ts){return siteDateTime(ts,undefined,"No activity reported");}
function money(minor,cur){return minor==null?"Not available":`${cur||"PKR"} ${(minor/100).toLocaleString("en-PK")}`;}
function day(d){return calendarDate(d);}
function cap(v){return v?String(v).charAt(0).toUpperCase()+String(v).slice(1).replaceAll("_"," "):"";}
// Setup state classes from the shared setupPill map onto Signal Ledger tones.
function pillTone(cls){return cls==="s-ok"?"ok":cls==="s-warn"?"warn":cls==="s-bad"?"bad":"unknown";}
function accountStatus(s){
  if(s==="active")return["ok","Active"];
  if(s==="trialing")return["warn","Trial"];
  if(s==="past_due")return["bad","Payment overdue"];
  if(!s)return["unknown","Not confirmed"];
  return["unknown",cap(s)];
}

export default function Settings(){
  const[email,setEmail]=useState(""),[trial,setTrial]=useState(null),[sites,setSites]=useState(null),[billing,setBilling]=useState(null),[plans,setPlans]=useState([]),[entitlement,setEntitlement]=useState(null),[documents,setDocuments]=useState(null),[role,setRole]=useState("viewer"),[tab,setTab]=useState("account"),[err,setErr]=useState(""),[note,setNote]=useState(""),[busy,setBusy]=useState(false);
  const [fetching,setFetching]=useState(true);
  const load=useCallback(async()=>{
    setFetching(true);setErr("");setTrial(null);setBilling(null);setDocuments(null);setRole("viewer");setSites(null);
    try{
      const g=await requireTenant();if(!g)return;setEmail(g.session.user.email||"");
      const sb=supabase();
      const[t,s,p,e,r]=await Promise.all([sb.rpc("wl_trial_status"),sb.rpc("wl_sites"),sb.rpc("wl_billing_plans"),sb.rpc("wl_entitlement"),sb.rpc("wl_my_role")]);
      if([t,s,p,e,r].some(v=>v.error)||!Array.isArray(s.data)||!Array.isArray(p.data)||!t.data?.status||!r.data||!e.data)throw Error();
      const nextRole=r.data;
      if(nextRole==="owner"){
        const [b,d]=await Promise.all([sb.rpc("wl_billing_overview"),sb.rpc("wl_customer_documents")]);
        if(!b.error&&Array.isArray(b.data?.transactions)&&(!b.data.plan||b.data.plan===t.data.plan))setBilling(b.data);
        if(!d.error&&Array.isArray(d.data?.invoices)&&Array.isArray(d.data?.contracts))setDocuments(d.data);
      }
      setTrial(t.data);setSites(s.data);setPlans(p.data);setEntitlement(e.data);setRole(nextRole);
    }catch{setErr("Account details could not be verified. Retry before making any changes.")}
    finally{setFetching(false)}
  },[]);
  useEffect(()=>{load();},[load]);
  const canBill=role==="owner",canOperate=role==="owner"||role==="admin",billingConfigured=Boolean(BILLING_PROVIDER&&BILLING_URL),t=trial||{};
  async function startCheckout(plan){if(!canBill||busy||!billing||!plans.some(p=>p.plan===plan&&p.is_draft===false&&p.interval))return;setBusy(true);try{setErr("");setNote("");if(!billingConfigured){setErr("Online plan changes are not available for this account yet. Contact WatchLog Support and we will help with the change.");return;}const{data,error}=await supabase().rpc("wl_billing_start_checkout",{p_plan:plan,p_provider:BILLING_PROVIDER});if(error){setErr(say(error));return;}if(data?.ok===true&&data.plan===plan&&data?.checkout_path){window.location.href=BILLING_URL+data.checkout_path;return;}setErr("We could not start the plan change. Your current access has not been changed. Please contact WatchLog Support.");}catch{setErr("Plan change unconfirmed. Check account status before retrying.")}finally{setBusy(false)}}
  async function cancelSub(){
    if(!canBill||!canCancel||busy||!confirm("Request cancellation for every site at the end of the billing period on "+siteDate(periodEnd)+"? Confirm billing and access arrangements with support first."))return;
    setBusy(true);setErr("");setNote("");
    try{
      const {data,error}=await supabase().rpc("wl_billing_cancel");
      if(error||data?.ok!==true||data.had_subscription!==true)throw Error();
      setNote("Cancellation requested. Check the period end below.");
      await load();
    }catch{setErr("Cancellation unconfirmed. Refresh the account and check subscription status before retrying.")}
    finally{setBusy(false)}
  }
  async function issueCode(siteId){
    const target=sites?.find(s=>s.id===siteId);
    if(!target||!canOperate||busy||!confirm("Create a one-time connection code for "+target.name+"? It expires in 14 days. Existing codes and devices stay active."))return;
    setBusy(true);setErr("");setNote("");
    try{
      const {data,error}=await supabase().rpc("wl_issue_code",{p_site_id:siteId,p_days:14});
      if(error||!data?.code)throw Error();
      await load();
      setNote("A connection code was created for "+target.name+". Use the code in its site row only on the intended computer.");
    }catch{setErr("Code unconfirmed. Check the site before creating another code.")}
    finally{setBusy(false)}
  }
  async function copyCode(code){if(!code)return;try{await navigator.clipboard.writeText(code);setErr("");setNote("Setup code copied.");}catch{setErr("Could not copy the setup code automatically. Select the code and copy it manually.");}}

  const loading=fetching||!trial;
  const sub=billing?.subscription,periodEnd=sub?.current_period_end;
  const future=Date.parse(periodEnd)>Date.now();
  const canCancel=!!billing&&t.status==="active"&&future&&sub?.cancel_at_period_end===false;
  const selectedSite=typeof window==="undefined"?null:siteListFrom(sites);
  function siteListFrom(rows){const id=new URLSearchParams(location.search).get("site");return rows?.find(s=>s.id===id)?.id||""}
  const settingsHref=selectedSite?"/settings/?site="+encodeURIComponent(selectedSite):"/settings/";
  const[statusTone,statusLabel]=accountStatus(t.status);
  const planName=cap(t.plan||"unconfirmed");
  const trialDays=t.status==="trialing"&&t.days_left!=null?String(t.days_left):null;
  const reporting=entitlement?.reporting_enabled;
  const reportingStatus=reporting===true?<Status tone="ok">Active</Status>:reporting===false?<Status tone="warn">Paused</Status>:<Status tone="unknown">Not confirmed</Status>;
  const siteList=sites||[];
  const connected=siteList.filter(s=>s.setup_state==="ready"&&s.online).length;

  let lead={tone:statusTone,title:`${planName} plan · ${statusLabel.toLowerCase()}`,body:""};
  if(t.status==="trialing")lead={tone:"warn",title:trialDays!=null?`Trial · ${trialDays} day${trialDays==="1"?"":"s"} left`:"Trial in progress",body:t.trial_ends_at?`Trial ends ${siteDate(t.trial_ends_at)}.`:""};
  else if(t.status==="past_due")lead={tone:"bad",title:"Payment is overdue",body:canBill?"Contact WatchLog Support about the outstanding payment.":"The account Owner manages billing."};
  else if(t.status==="active")lead={tone:reporting===false?"warn":"ok",title:`${planName} plan is active`,body:reporting===false?"Daily reporting is paused.":""};
  else if(!t.status)lead={tone:"unknown",title:"Account status could not be confirmed",body:"Contact WatchLog Support if this continues."};

  let siteLead=null;
  if(sites!==null){
    if(!siteList.length)siteLead={tone:"unknown",title:"No sites yet",body:canOperate?"Add your first site, then create a setup code to connect it.":"An Owner or Admin can add the first site."};
    else siteLead={tone:connected===siteList.length?"ok":"warn",title:`${connected} of ${siteList.length} site${siteList.length===1?"":"s"} connected`,body:connected===siteList.length?"":"Sites that are not connected show their setup step below."};
  }

  const rail=loading?null:<>
    <RailSection label="Account">
      <Stat label="Plan" value={planName}/>
      <Stat label="Status" value={<Status tone={statusTone}>{statusLabel}</Status>}/>
      {t.status==="trialing"&&<Stat label="Trial days left" value={trialDays}/>}
      <Stat label="Daily reporting" value={reportingStatus}/>
      <Stat label="Your role" value={cap(role)}/>
    </RailSection>
    <RailSection label="Sites">
      <Stat label="Sites" value={sites===null?null:String(siteList.length)}/>
      <Stat label="Connected" value={sites===null?null:String(connected)}/>
    </RailSection>
  </>;

  return <OwnerPage active="Settings" email={email} siteId={selectedSite}
    kicker={["Account",cap(role)]}
    title="Account and plan"
    actions={<a className="ow-btn quiet" href={settingsHref}>All settings</a>}
    rail={rail}
    summary={loading?null:<Summary items={[{value:planName,label:"Plan"},{value:statusLabel,label:"Account status",muted:statusTone==="unknown"},{value:sites===null?"—":`${connected} of ${siteList.length}`,label:"Sites connected"}]}/>}>
    {err&&<Notice tone="bad">{err} <button type="button" className="ow-btn quiet" onClick={load} disabled={busy||fetching}>Retry account details</button></Notice>}{note&&<Notice tone="ok">{note}</Notice>}
    <div className="ow-tabs" role="tablist" aria-label="Settings sections"><button type="button" role="tab" aria-selected={tab==="account"} className="ow-tab" onClick={()=>{setNote("");setTab("account")}}>Account &amp; Plan</button><button type="button" role="tab" aria-selected={tab==="sites"} className="ow-tab" onClick={()=>{setNote("");setTab("sites")}}>Sites &amp; Setup</button></div>

    {loading&&!fetching?null:loading?<Loading label="Loading your account"/>:tab==="account"?<>
      <Lead tone={lead.tone} title={lead.title} body={lead.body||undefined}/>
      {!canBill&&<Notice><span><strong>Plan changes are owner-managed.</strong> Your {role} role can see the plan and account status; the account Owner manages billing.</span></Notice>}
      {canBill&&!billingConfigured&&<Notice><span><strong>Need to change your plan?</strong> Online plan changes are not enabled for this account yet. Contact WatchLog Support and we will handle the change with you.</span></Notice>}

      <Section first title={t.status==="active"?"Plan options":"Choose a plan"} note="Your current package stays unchanged until a plan change is confirmed.">
        {plans.length?<table className="ow-table"><thead><tr><th>Plan</th><th>Price</th><th></th></tr></thead><tbody>{plans.map((p)=><tr key={p.plan}><td><b>{cap(p.plan)}</b>{p.plan===t.plan&&<> <Status tone="verified">Current</Status></>}</td><td className="ow-mono">{p.is_draft?"Draft price · unavailable for purchase":money(p.amount_minor,p.currency)+(p.interval?" / "+p.interval:" · billing interval unconfirmed")}</td><td style={{textAlign:"right"}}>{canBill&&billing&&billingConfigured&&p.is_draft===false&&p.interval&&<button disabled={busy} type="button" className="ow-btn small quiet" onClick={()=>startCheckout(p.plan)}>Choose {p.plan}</button>}</td></tr>)}</tbody></table>:<Empty title="No plans are listed for this account yet.">Contact WatchLog Support to review your package.</Empty>}
        {MARKETING_URL&&<p className="ow-muted" style={{marginTop:10,fontSize:13}}>Need a larger or custom rollout? <a href={MARKETING_URL+"/contact/"}>Talk to WatchLog</a>.</p>}
      </Section>

      <Section title="Account state" action={canBill&&canCancel?<button disabled={busy} type="button" className="ow-btn small danger" onClick={cancelSub}>Cancel at period end</button>:null}>
        <div className="ow-rows">
          <Row tone={statusTone} title={statusLabel} body={t.status==="trialing"?`Trial ends ${t.trial_ends_at?new Intl.DateTimeFormat("en-PK",{day:"numeric",month:"short",year:"numeric"}).format(new Date(t.trial_ends_at)):"soon"}`:"Current account state"} compact/>
          {canBill&&(!billing?<Notice tone="bad">Billing history is unavailable. <button type="button" className="ow-btn quiet" onClick={load}>Retry billing</button></Notice>:t.status==="active"&&<Row compact tone={sub?.cancel_at_period_end?"warn":"neutral"}
            title={sub?.cancel_at_period_end?"Cancellation requested":future?"Current billing period":"Billing date unconfirmed"}
            body={future?"Period ends "+siteDate(periodEnd)+". Confirm any remaining charges and access with support.":"Ask support to confirm the current period and renewal status."}/>)}
          <Row tone="neutral" title="Before changing service" body="Review invoices and agreements separately from site reports and incident evidence. Confirm retention, access dates, export options and final charges with support before cancellation or closure." compact/>








        </div>
      </Section>

      {canBill&&billing&&<Section title="Payment history" count={(billing?.transactions||[]).length||null}>
        {(billing?.transactions||[]).length?<table className="ow-table"><thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Status</th></tr></thead><tbody>{billing.transactions.map((x,i)=><tr key={i}><td className="ow-mono">{siteDate(x.created_at)}</td><td>{cap(x.plan)||"Not recorded"}</td><td className="ow-mono">{money(x.amount_minor,x.currency)}</td><td><Status tone={x.status==="succeeded"?"ok":x.status==="failed"?"bad":"unknown"}>{cap(x.status)||"Not confirmed"}</Status></td></tr>)}</tbody></table>:<Empty title="No payment history yet."/>}
      </Section>}

      {canBill&&!documents&&<Notice tone="bad">Invoices and agreements could not be loaded. <button type="button" className="ow-btn quiet" onClick={load}>Retry documents</button></Notice>}
      {canBill&&documents&&<Section title={<>Invoices &amp; agreements</>}>
        <div className="ow-grid2">
          <div>
            <div className="ow-label" style={{marginBottom:8}}>Invoices</div>
            {(documents.invoices||[]).length?<div className="ow-rows">{(documents.invoices||[]).map(i=><Row key={i.id} compact tone={i.status==="paid"?"ok":i.status==="overdue"?"bad":"unknown"} title={i.invoice_number} meta={[`${day(i.issue_date)} · due ${day(i.due_date)}`,money(i.total_minor,i.currency)]} action={<Status tone={i.status==="paid"?"ok":i.status==="overdue"?"bad":"unknown"}>{cap(i.status)}</Status>}/>)}</div>:<Empty title="No invoices have been added to your account yet."/>}
          </div>
          <div>
            <div className="ow-label" style={{marginBottom:8}}>Agreements</div>
            {(documents.contracts||[]).length?<div className="ow-rows">{(documents.contracts||[]).map(c=><Row key={c.id} compact tone={c.status==="signed"?"ok":"unknown"} title={c.contract_number} meta={[c.title,c.ends_on?`through ${day(c.ends_on)}`:null]} action={<Status tone={c.status==="signed"?"ok":"unknown"}>{cap(c.status)}</Status>}/>)}</div>:<Empty title="No agreements have been added to your account yet."/>}
          </div>
        </div>
      </Section>}
    </>:<>
      {siteLead&&<Lead tone={siteLead.tone} title={siteLead.title} body={siteLead.body||undefined}/>}

      <Section first title="Your sites" count={sites===null?null:siteList.length}>
        {sites===null?<Loading label="Loading sites"/>:sites.length===0?<Empty title="No sites yet."/>:<table className="ow-table"><thead><tr><th>Site</th><th>Setup</th><th>Cameras</th><th>Last activity</th><th>Setup code</th></tr></thead><tbody>{sites.map((s)=>{const[slabel,scls]=setupPill(s.setup_state,s.online);return <tr key={s.id}><td><b>{s.name}</b><small>{s.timezone}</small></td><td><Status tone={pillTone(scls)}>{slabel}</Status></td><td className="ow-mono">{s.cameras??"Not reported"}</td><td className="ow-muted">{fmt(s.last_event)}</td><td><div style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:8}}>{canOperate&&s.open_code?<><span className="ow-mono">{s.open_code}</span><button type="button" className="ow-btn small quiet" onClick={()=>copyCode(s.open_code)}>Copy</button></>:s.has_open_code?<span className="ow-muted">Code ready</span>:<span className="ow-muted">No active code</span>}{canOperate&&<button type="button" className="ow-linkbtn" disabled={busy} onClick={()=>issueCode(s.id)}>New code</button>}</div></td></tr>;})}</tbody></table>}
        {canOperate?<p><a className="ow-btn quiet" href={settingsHref}>Add or manage sites</a></p>
          :<div style={{marginTop:14}}><Notice><span><strong>Read-only site access.</strong> Owners and Admins manage sites and setup codes.</span></Notice></div>}
      </Section>

      <Section title="Connect a site" note="Enter the setup code on a Windows computer at the location. One code per site, usable once, valid for 14 days.">
        {INSTALLER_URL?<a className="ow-btn quiet" href={INSTALLER_URL}>Download WatchLog for Windows</a>:<Empty title="Windows setup is not available for download yet.">Contact WatchLog Support if you are preparing a site now.</Empty>}
        <details className="ow-details" style={{marginTop:16}}><summary>What you need</summary><div className="ow-rows">
          <Row compact tone="neutral" title="Your existing CCTV recorder" body="A supported NVR/DVR connected to the site network."/>
          <Row compact tone="neutral" title="A Windows site computer" body="On the same network and normally kept switched on."/>
          <Row compact tone="neutral" title="Your CCTV login" body="Used during guided setup to confirm the camera system. It stays at your site."/>
          <Row compact tone="neutral" title="Internet access" body="A normal internet connection for WatchLog updates and reports. Your recorder is not exposed to the internet."/>
        </div></details>
      </Section>
    </>}
  </OwnerPage>;
}
