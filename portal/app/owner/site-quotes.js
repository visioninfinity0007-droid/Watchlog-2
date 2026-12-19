"use client";
import {useEffect,useState,useRef} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Notice} from "./ui";

import {FEATURES,money,rateCards,estimateQuote,renewalCandidates} from "./commercial-pricing.mjs";

const fresh=()=>({cameras:[],lines:[],base:"",expires:"",reason:"",cardId:"",cardRevision:null});
const labels={offered:"Awaiting your review",accepted:"Proposal acknowledged",expired:"Expired",withdrawn:"Withdrawn"};
function proposalMatches(q,siteId){
 return q?.site_id===siteId&&typeof q.id==="string"&&Array.isArray(q.camera_ids)&&q.camera_ids.length>0&&
   new Set(q.camera_ids).size===q.camera_ids.length&&q.camera_ids.every(id=>typeof id==="string"&&id)&&
   Number.isSafeInteger(q.base_rate_minor)&&q.base_rate_minor>=0&&
   Array.isArray(q.features)&&q.features.every(f=>q.camera_ids.includes(f?.camera_id)&&typeof f.feature_key==="string"&&f.feature_key&&Number.isSafeInteger(f.rate_minor)&&f.rate_minor>=0)&&
   new Set(q.features.map(f=>JSON.stringify([f.camera_id,f.feature_key]))).size===q.features.length&&
   q.monthly_minor===q.features.reduce((sum,f)=>sum+f.rate_minor,q.base_rate_minor*q.camera_ids.length)&&
   Number.isSafeInteger(q.monthly_minor)&&q.monthly_minor>=0&&q.currency==="PKR";
}
function sameTerms(row,expected){
 if(row.base_rate_minor!==expected.base_rate_minor||row.camera_ids.length!==expected.camera_ids.length||
    row.features.length!==expected.features.length||!expected.camera_ids.every(id=>row.camera_ids.includes(id)))return false;
 const rates=new Map(row.features.map(f=>[JSON.stringify([f.camera_id,f.feature_key]),f.rate_minor]));
 return expected.features.every(f=>rates.get(JSON.stringify([f.camera_id,f.feature_key]))===f.rate_minor);
}
export default function SiteQuotes({siteId,siteName,tenantId=null,role,commercial=null,onFulfilled}){
 const platform=!!tenantId,canOffer=platform&&role==="platform_owner",canAccept=!platform&&role==="owner";
 const [data,setData]=useState(null),[inventory,setInventory]=useState(null),[draft,setDraft]=useState(fresh),[busy,setBusy]=useState(false),[error,setError]=useState(""),[note,setNote]=useState(""),[refresh,setRefresh]=useState(0);
 const request=useRef(null);
 useEffect(()=>{if(!platform&&location.hash==="#service-proposals")document.getElementById("service-proposals")?.scrollIntoView({block:"start"})},[platform,siteId]);
 const [cards,setCards]=useState(null);
 const [access,setAccess]=useState(null);
 useEffect(()=>{
  if(platform||!siteId||!["owner","admin"].includes(role))return;
  let live=true;
  setAccess(null);
  (async()=>{try{
    const {data,error}=await supabase().rpc("wl_my_camera_features",{p_site:siteId});
    if(error||data?.site_id!==siteId||typeof data.managed!=="boolean"||!Array.isArray(data.features))throw Error();
    if(live)setAccess(data);
  }catch{if(live)setAccess({site_id:siteId,failed:true})}})();
  return()=>{live=false};
 },[platform,role,siteId,refresh]);
 function featureStatus(f){
   if(platform)return null;
   if(access?.site_id!==siteId)return "Checking authorization…";
   if(access.failed)return "Authorization unconfirmed";
   if(!access.managed)return "No individual authorization status available";
   return access.features.some(x=>x?.camera_id===f.camera_id&&x.feature_key===f.feature_key&&x.effective===true)?"Currently authorized":"No current authorization recorded";
 }
 const [fulfill,setFulfill]=useState(null);
 useEffect(()=>{let alive=true;setData(null);setInventory(null);setCards(null);setFulfill(null);setDraft(fresh());setError("");setNote("");request.current=null;
 if(!siteId)return;
 const sb=supabase(),args=platform?{p_tenant:tenantId,p_site:siteId}:{p_site:siteId};
 (async()=>{try{
  const [q,c,pricing]=await Promise.all([sb.rpc(platform?"wl_platform_site_quotes":"wl_my_site_quotes",args),canOffer?sb.rpc("wl_platform_camera_features",args):Promise.resolve(null),canOffer?sb.rpc("wl_platform_rate_cards"):Promise.resolve(null)]);
  if(!alive)return;
  if(q.error||q.data?.site_id!==siteId||(platform&&q.data?.tenant_id!==tenantId)||!Array.isArray(q.data?.quotes)||!q.data.quotes.every(row=>proposalMatches(row,siteId))){setError("Proposals could not be verified.");return;}
  setData(q.data);
  if(canOffer&&pricing&&!pricing.error)setCards(rateCards(pricing.data));
  if(canOffer&&c&&!c.error&&c.data?.site_id===siteId&&c.data?.tenant_id===tenantId&&Array.isArray(c.data.cameras)&&c.data.cameras.every(x=>x?.id&&(!x.site_id||x.site_id===siteId))&&new Set(c.data.cameras.map(x=>x.id)).size===c.data.cameras.length)setInventory(c.data.cameras);
 }catch{if(alive)setError("Proposals could not be loaded.");}})();
 return()=>{alive=false;};
 },[siteId,tenantId,platform,canOffer,refresh]);
 const scope=data?.site_id===siteId&&(!platform||data.tenant_id===tenantId)?data:null;
 const patch=(k,v)=>{request.current=null;setDraft(d=>({...d,[k]:v}));};
 function toggle(id){request.current=null;setDraft(d=>({...d,cameras:d.cameras.includes(id)?d.cameras.filter(x=>x!==id):[...d.cameras,id],lines:d.cameras.includes(id)?d.lines.filter(x=>x.camera_id!==id):d.lines}));}
 function editLine(i,k,v){request.current=null;setDraft(d=>({...d,lines:d.lines.map((x,j)=>i===j?{...x,[k]:v}:x)}));}
 const card=draft.cardId?cards?.find(c=>c.id===draft.cardId&&c.revision===draft.cardRevision&&c.active):null;
 const estimate=draft.cardId&&!card?null:estimateQuote({...draft,card});
 const total=estimate?.total??null;
 function chooseCard(id){
  request.current=null;const chosen=cards?.find(c=>c.id===id&&c.active);
  setDraft(d=>({...d,cardId:chosen?.id||"",cardRevision:chosen?.revision??null,base:"",lines:[]}));
 }

 async function offer(e){
  e.preventDefault();if(busy||!scope||!canOffer||!inventory||!draft.cameras.length||total===null||draft.reason.trim().length<4)return;
  const expiry=new Date(draft.expires);
  if(!Number.isFinite(expiry.getTime())||expiry<=new Date()||!estimate){setError("Check the expiry, camera selections and duplicate feature lines.");return;}
  if(!confirm("Publish this approved monthly proposal for customer review? No invoice, payment or access change will occur."))return;
  request.current ||= crypto.randomUUID();
  setBusy(true);setError("");setNote("");
  try{const common={p_tenant:tenantId,p_site:siteId,p_request:request.current,p_cameras:draft.cameras,p_expires:expiry.toISOString(),p_reason:draft.reason.trim()};
   const r=card?await supabase().rpc("wl_platform_offer_rate_card_quote",{...common,p_card:card.id,p_revision:card.revision,p_selection:estimate.features.map(({camera_id,feature_key})=>({camera_id,feature_key}))}):await supabase().rpc("wl_platform_offer_site_quote",{...common,p_features:estimate.features,p_base:estimate.baseMinor});
   if(r.error||!proposalMatches(r.data,siteId)||r.data?.site_id!==siteId||r.data?.monthly_minor!==total||!sameTerms(r.data,{camera_ids:draft.cameras,base_rate_minor:estimate.baseMinor,features:estimate.features})||(card&&(r.data?.rate_card_id!==card.id||r.data?.rate_card_revision!==card.revision))){setError("Proposal publication could not be confirmed. Retry the unchanged proposal or refresh.");return;}
   setData(old=>({...old,quotes:[r.data,...old.quotes.filter(q=>q.id!==r.data.id)]}));setDraft(fresh());request.current=null;setNote("Proposal published for review.");
  }catch{setError("Proposal publication could not be confirmed. Retry unchanged or refresh.");}finally{setBusy(false);}
 }
 async function decide(q,withdraw){
  if(busy||!scope||!proposalMatches(q,siteId)||q.state!=="offered"||!(withdraw?canOffer:canAccept))return;
  let reason;
  if(withdraw){reason=prompt("Reason for withdrawal");if(!reason||reason.trim().length<4)return;}
  else if(!confirm("Acknowledge this exact monthly service proposal? "+(siteName||"Selected site")+" · "+q.camera_ids.length+" cameras · "+money(q.monthly_minor)+" per month. This does not sign a contract, pay an invoice or activate service."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc(withdraw?"wl_platform_withdraw_site_quote":"wl_my_accept_site_quote",withdraw?{p_tenant:tenantId,p_site:siteId,p_quote:q.id,p_reason:reason.trim()}:{p_site:siteId,p_quote:q.id});
   if(r.error||!proposalMatches(r.data,siteId)||r.data?.site_id!==siteId||r.data?.id!==q.id||!sameTerms(r.data,q)||r.data?.state!==(withdraw?"withdrawn":"accepted")){setError("Proposal change could not be confirmed. Refresh before retrying.");return;}
   setData(old=>({...old,quotes:old.quotes.map(x=>x.id===q.id?r.data:x)}));setNote(withdraw?"Proposal withdrawn.":"Proposal acknowledged. Payment and activation are separate.");
  }catch{setError("Proposal change could not be confirmed.");}finally{setBusy(false);}
 }
 const validId=v=>typeof v==="string"?/^[1-9][0-9]*$/.test(v):Number.isSafeInteger(v)&&v>0;
 const priorOptions=fulfill?renewalCandidates(fulfill.quote,scope?.quotes,fulfill.changed?"changed":fulfill.advance?"advance":"expired"):[];
 const invoice=fulfill&&commercial?.invoices?.find(i=>validId(i.id)&&String(i.id)===fulfill.invoice);
 const contracts=fulfill?(commercial?.contracts||[]).filter(c=>validId(c.id)&&c.status==="signed"&&c.currency==="PKR"&&c.signed_at&&c.starts_on&&c.ends_on&&c.value_minor>=fulfill.quote.monthly_minor):[];
 const invoices=fulfill?(commercial?.invoices||[]).filter(i=>validId(i.id)&&i.status==="paid"&&i.paid_at&&i.currency==="PKR"&&i.subtotal_minor===fulfill.quote.monthly_minor):[];
 const payments=invoice?(commercial?.payments||[]).filter(p=>validId(p.id)&&String(p.invoice_id)===fulfill.invoice&&p.currency==="PKR"&&p.amount_minor===invoice.total_minor&&String(p.reference||"").trim().length>=4):[];
 const changeFulfill=(k,v)=>setFulfill(f=>({...f,[k]:v,...(k==="invoice"?{payment:""}:{})}));
 async function authorize(e){
  e.preventDefault();const f=fulfill;
  if(busy||!canOffer||!scope||!f||!contracts.some(c=>String(c.id)===f.contract)||!invoice||!invoices.some(i=>String(i.id)===f.invoice)||!payments.some(p=>String(p.id)===f.payment)||!f.start||f.ref.trim().length<4||f.reason.trim().length<4)return;
  if(f.previous&&!priorOptions.some(q=>q.id===f.previous))return;
  if(!confirm(f.previous?(f.changed?"Reconcile the changed package only after the previous paid period has ended? Removed features remain expired. New features must have no existing authorization. Confirm the new agreement and independently recorded settlement. No charge occurs.":f.advance?"Schedule the exact paid successor at the existing term end? Confirm the new agreement and independent settlement. Existing access will not be replaced and no charge occurs.":"Renew only the exact expired camera feature scope using this new signed agreement and independently recorded settlement? No retroactive access or charge."):"Authorize only the quoted camera features for the first paid month? Confirm the signed scope, settled bank reference and technical readiness. This does not charge the customer."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc(f.previous?(f.changed?"wl_platform_reconcile_changed_quote":"wl_platform_renew_site_quote"):"wl_platform_fulfill_site_quote",{p_tenant:tenantId,p_site:siteId,p_quote:f.quote.id,...(f.previous?{p_previous:f.previous}:{}),p_contract:f.contract,p_invoice:f.invoice,p_payment:f.payment,p_start:f.start,p_ref:f.ref.trim(),p_reason:f.reason.trim()});
   if(r.error||r.data?.site_id!==siteId||r.data?.quote_id!==f.quote.id||(f.previous&&r.data?.renewal_of!==f.previous)||(f.changed&&r.data?.scope_changed!==true)||!["authorized","scheduled"].includes(r.data.state)){setError("Authorization could not be confirmed. Check signed agreement, exact settlement, site enrollment and existing feature grants. Refresh before retrying.");return;}
   setData(old=>({...old,quotes:old.quotes.map(q=>q.id===f.quote.id?{...q,fulfillment:r.data}:q)}));setFulfill(null);setNote(f.changed?"Changed-scope authorization recorded.":f.previous?"Renewed feature authorization recorded.":"First-period feature authorization recorded.");onFulfilled?.();
  }catch{setError("Authorization could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
 }
 async function cancelFulfillment(q){
  if(busy||!scope||!canOffer||!q.fulfillment||!["authorized","scheduled"].includes(q.fulfillment.state))return;
  const reason=prompt("Reason for cancelling this feature authorization");if(!reason||reason.trim().length<4||!confirm("Disable only features authorized by this proposal? No refund or subscription change will occur."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc("wl_platform_cancel_site_fulfillment",{p_tenant:tenantId,p_site:siteId,p_quote:q.id,p_reason:reason.trim()});
   if(r.error||r.data?.site_id!==siteId||r.data?.quote_id!==q.id||r.data.state!=="cancelled"){setError("Cancellation could not be confirmed. Refresh before retrying.");return;}
   setData(old=>({...old,quotes:old.quotes.map(x=>x.id===q.id?{...x,fulfillment:r.data}:x)}));setNote("Proposal feature authorization cancelled.");onFulfilled?.();
  }catch{setError("Cancellation could not be confirmed.");}finally{setBusy(false);}
 }
 return <Section id="service-proposals" title="Service proposals" note="Monthly service scope and individually approved rates. Tax, setup and hardware are not included. These proposals do not change payment or access." action={<button className="ow-btn quiet small" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh proposals</button>}>
  {error&&<Notice tone="bad">{error}</Notice>}{note&&<Notice>{note}</Notice>}
  {!scope?error?null:<p role="status">Awaiting verified proposals.</p>:<>
   {siteName&&<h3>{siteName}</h3>}
   {!platform&&scope.quotes.length>0&&<p>Current authorization is checked separately for each camera and feature. It may come from another proposal. Check Insights for recorded results.</p>}
   <p>Check the location, camera count and monthly cost before accepting. Acceptance records agreement to the proposal. Service authorization, activation, measured results and payment each need their own confirmation.</p>
   {!scope.quotes.length&&<p>No service proposals recorded for this site.</p>}
   {scope.quotes.map(q=><details key={q.id} style={{borderBottom:"1px solid var(--ow-line)",padding:"12px 0"}} open={q.state==="offered"||q.state==="accepted"}><summary><strong>{money(q.monthly_minor)} / month</strong> · {q.state==="offered"&&!canAccept?"Awaiting account owner review":labels[q.state]||"Status unavailable"} · {q.camera_ids?.length||0} cameras</summary>
    <p>Valid until {new Date(q.expires_at).toLocaleString()} · Base service {money(q.base_rate_minor)} per camera / month</p>
    {q.rate_card_revision&&<p>Approved rate card revision {q.rate_card_revision}. The recorded prices are fixed for this proposal.</p>}
    <ul>{(q.camera_ids||[]).map(id=><li key={id}><strong>{q.camera_labels?.[id]||"Camera name unavailable"}</strong> · {money(q.features.filter(f=>f.camera_id===id).reduce((sum,f)=>sum+f.rate_minor,q.base_rate_minor))} per month including base service<ul>{(q.features||[]).filter(f=>f.camera_id===id).map(f=><li key={f.feature_key}>{FEATURES[f.feature_key]||f.feature_key}: {money(f.rate_minor)} / month{!platform&&<small> · {featureStatus(f)}</small>}</li>)}</ul></li>)}</ul>
    {q.state==="accepted"&&<div><p><strong>{q.fulfillment?({authorized:q.fulfillment.scope_changed?"Changed features authorized":q.fulfillment.renewal_of?"Renewed features authorized":"First-period features authorized",scheduled:"Feature authorization scheduled",cancelled:"Feature authorization cancelled",expired:"Feature authorization expired"}[q.fulfillment.state]||"Authorization status unavailable"):"Awaiting separate commercial authorization"}</strong></p>
    {q.fulfillment&&<p>Authorized period: {new Date(q.fulfillment.starts_at).toLocaleString()} to {new Date(q.fulfillment.ends_at).toLocaleString()}. Authorization is not evidence of live camera processing. {q.fulfillment.renewal_of&&"Renewal of a prior paid authorization."}</p>}
    {canOffer&&!q.fulfillment&&q.monthly_minor>0&&q.features?.length>0&&<button type="button" className="ow-btn quiet" disabled={busy||!commercial} onClick={()=>setFulfill({quote:q,contract:"",invoice:"",payment:"",start:"",ref:"",reason:""})}>Reconcile and authorize</button>}
    {canOffer&&renewalCandidates(q,scope.quotes).length>0&&<button type="button" className="ow-btn quiet" disabled={busy||!commercial} onClick={()=>setFulfill({quote:q,previous:renewalCandidates(q,scope.quotes)[0].id,contract:"",invoice:"",payment:"",start:"",ref:"",reason:""})}>Reconcile expired renewal</button>}
    {canOffer&&renewalCandidates(q,scope.quotes,"advance").length>0&&<button type="button" className="ow-btn quiet" disabled={busy||!commercial} onClick={()=>setFulfill({quote:q,advance:true,previous:renewalCandidates(q,scope.quotes,"advance")[0].id,contract:"",invoice:"",payment:"",start:"",ref:"",reason:""})}>Reconcile advance renewal</button>}
    {canOffer&&renewalCandidates(q,scope.quotes,"changed").length>0&&<button type="button" className="ow-btn quiet" disabled={busy||!commercial} onClick={()=>setFulfill({quote:q,changed:true,previous:renewalCandidates(q,scope.quotes,"changed")[0].id,contract:"",invoice:"",payment:"",start:"",ref:"",reason:""})}>Reconcile changed scope</button>}
    {canOffer&&["authorized","scheduled"].includes(q.fulfillment?.state)&&<button type="button" className="ow-btn quiet" disabled={busy} onClick={()=>cancelFulfillment(q)}>Cancel feature authorization</button>}</div>}
    {q.state==="offered"&&(canAccept||canOffer)&&<button className="ow-btn quiet" disabled={busy} onClick={()=>decide(q,canOffer)}>{canOffer?"Withdraw proposal":"Acknowledge proposal"}</button>}
   </details>)}
   {fulfill&&<form className="ow-form" onSubmit={authorize}><h3>{fulfill.previous?(fulfill.changed?"Authorize changed scope":fulfill.advance?"Authorize advance renewal":"Authorize expired renewal"):"Authorize first paid period"}</h3><p>{money(fulfill.quote.monthly_minor)} / month before tax. Only an already reconciled site with configured analytics cameras is eligible. Select the verified agreement and exact settlement. {fulfill.previous?(fulfill.changed?"Only an expired, directly recorded predecessor qualifies. Removed features remain expired; newly added features must have no existing authorization. The accepted new proposal and separate settlement govern the new term.":fulfill.advance?"The new paid period must begin exactly when the existing term ends, on its site-local date, within the next 30 dates. Select an independent settlement.":"Only an expired, unchanged purchase scope is eligible; select a new settlement. No backdating."):"Existing grants require separate renewal or reconciliation."} Refunds and subscription changes are separate.</p>
    {fulfill.previous&&<label className="ow-field">{fulfill.advance?"Current paid authorization":"Expired authorization"}<select required value={fulfill.previous} disabled={busy} onChange={e=>changeFulfill("previous",e.target.value)}>{priorOptions.map(q=><option key={q.id} value={q.id}>{q.id.slice(0,8)} - ends {new Date(q.fulfillment.ends_at).toISOString()} (UTC)</option>)}</select></label>}
    <label className="ow-field">Signed agreement<select required value={fulfill.contract} disabled={busy} onChange={e=>changeFulfill("contract",e.target.value)}><option value="">Select signed agreement</option>{contracts.map(c=><option key={c.id} value={String(c.id)}>{c.contract_number} - {c.title}</option>)}</select></label>
    <label className="ow-field">Matching paid invoice<select required value={fulfill.invoice} disabled={busy} onChange={e=>changeFulfill("invoice",e.target.value)}><option value="">Select paid invoice</option>{invoices.map(i=><option key={i.id} value={String(i.id)}>{i.invoice_number} - {money(i.total_minor)}</option>)}</select></label>
    <label className="ow-field">Exact recorded settlement<select required value={fulfill.payment} disabled={busy} onChange={e=>changeFulfill("payment",e.target.value)}><option value="">Select settlement</option>{payments.map(p=><option key={p.id} value={String(p.id)}>{p.reference} - {money(p.amount_minor)}</option>)}</select></label>
    <label className="ow-field">Service start date (site local date)<input type="date" required value={fulfill.start} disabled={busy} onChange={e=>changeFulfill("start",e.target.value)}/></label>
    <label className="ow-field">Verified agreement and settlement reference<input required minLength={4} maxLength={200} value={fulfill.ref} disabled={busy} onChange={e=>changeFulfill("ref",e.target.value)}/></label>
    <label className="ow-field">Approval and technical readiness reason<textarea required minLength={4} maxLength={500} value={fulfill.reason} disabled={busy} onChange={e=>changeFulfill("reason",e.target.value)}/></label>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="submit" className="ow-btn" disabled={busy||!fulfill.contract||!fulfill.invoice||!fulfill.payment}>{fulfill.changed?"Authorize changed features":fulfill.previous?"Authorize renewed features":"Authorize quoted features"}</button><button type="button" className="ow-btn quiet" disabled={busy} onClick={()=>setFulfill(null)}>Cancel</button></div>
   </form>}
   {canOffer&&(inventory?<form className="ow-form" onSubmit={offer}><h3>Publish approved service scope</h3>
    <p>Choose the exact cameras. Use an approved rate card or enter a separately approved negotiated rate; zero is only for explicitly included service.</p>
    <label className="ow-field">Pricing source<select value={draft.cardId} disabled={busy} onChange={e=>chooseCard(e.target.value)}><option value="">Negotiated rates (manual approval)</option>{(cards||[]).filter(c=>c.active).map(c=><option key={c.id} value={c.id}>{c.name} - Revision {c.revision}</option>)}</select></label>
    {cards===null&&<p>Central pricing unavailable. Only explicitly approved negotiated proposals can be entered.</p>}
    {card&&<p>Approved base service: {money(card.base_rate_minor)} per camera / month. Only features with approved rates are selectable.</p>}

    <div style={{display:"flex",flexWrap:"wrap",gap:12}}>{inventory.map(c=><label key={c.id}><input type="checkbox" checked={draft.cameras.includes(c.id)} disabled={busy} onChange={()=>toggle(c.id)}/> {c.name||c.channel}</label>)}</div>
    {!card&&<label className="ow-field">Base service per camera / month (PKR)<input type="number" min="0" max="1000000" step="0.01" required value={draft.base} disabled={busy} onChange={e=>patch("base",e.target.value)}/></label>}
    {draft.lines.map((l,i)=><div className="ow-form-row" key={i}><label className="ow-field">Camera<select required value={l.camera_id} onChange={e=>editLine(i,"camera_id",e.target.value)} disabled={busy}>{inventory.filter(c=>draft.cameras.includes(c.id)).map(c=><option key={c.id} value={c.id}>{c.name||c.channel}</option>)}</select></label><label className="ow-field">Feature<select required value={l.feature_key} onChange={e=>editLine(i,"feature_key",e.target.value)} disabled={busy}><option value="">Choose feature</option>{Object.entries(FEATURES).filter(([k])=>!card||Object.hasOwn(card.feature_rates,k)).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>{card?<p>Monthly rate: {money(card.feature_rates[l.feature_key])}</p>:<label className="ow-field">Monthly rate (PKR)<input required type="number" min="0" max="1000000" step="0.01" value={l.rate} onChange={e=>editLine(i,"rate",e.target.value)} disabled={busy}/></label>}<button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>patch("lines",draft.lines.filter((_,j)=>j!==i))}>Remove</button></div>)}
    <button type="button" className="ow-btn quiet small" disabled={busy||!draft.cameras.length||draft.lines.length>=1200} onClick={()=>patch("lines",[...draft.lines,{camera_id:draft.cameras[0],feature_key:"",rate:""}])}>Add camera feature</button>
    <label className="ow-field">Valid until (local device time)<input type="datetime-local" required value={draft.expires} disabled={busy} onChange={e=>patch("expires",e.target.value)}/></label>
    <label className="ow-field">Commercial approval reason<textarea required minLength={4} maxLength={500} value={draft.reason} disabled={busy} onChange={e=>patch("reason",e.target.value)}/></label>
    {draft.cameras.length>0&&<section aria-label="Monthly cost breakdown">
      <h3>Check monthly costs before publishing</h3>
      <p>{card?"Approved rates · "+card.name+" · revision "+card.revision:"Manually entered rates · confirm approval before publishing"}. This estimate does not charge the customer or activate monitoring.</p>
      {estimate?<ul>{draft.cameras.map(id=>{
        const camera=inventory.find(x=>x.id===id),lines=estimate.features.filter(x=>x.camera_id===id);
        const extras=lines.reduce((sum,line)=>sum+line.rate_minor,0);
        return <li key={id} style={{overflowWrap:"anywhere"}}><strong>{camera?.name||"Camera"} · Channel {camera?.channel??"unknown"} · {money(estimate.baseMinor+extras)}</strong>
          <div>Camera ID {id}</div><div>Base {money(estimate.baseMinor)} · Features {money(extras)}</div>
          {lines.map(line=><div key={line.feature_key}>{FEATURES[line.feature_key]} · {money(line.rate_minor)}</div>)}</li>
      })}</ul>:<p role="status">Check each rate and select each feature only once per camera. The estimate is unavailable until all entries are valid.</p>}
    </section>}
    <p><strong>Monthly estimate: {money(total)}</strong> · {draft.cameras.length} cameras</p>
    <button className="ow-btn" type="submit" disabled={busy||total===null||!draft.cameras.length}>Publish proposal</button>
   </form>:<p>Camera inventory is unavailable. Publication is disabled.</p>)}
  </>}
 </Section>;
}
