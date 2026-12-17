"use client";
import {useEffect,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {Section,Empty,Loading,Notice} from "../owner/ui";

export default function AccountContactSharing({siteId,role}){
 const [state,setState]=useState({loading:true,value:null,approved:null,error:""});
 const [summary,setSummary]=useState(""),[includeSite,setIncludeSite]=useState(false),[approved,setApproved]=useState(false),[busy,setBusy]=useState(false);
 useEffect(()=>{
  let live=true;
  if(role!=="owner"){setState({loading:false,value:null,approved:null,error:""});return;}
  setState({loading:true,value:null,approved:null,error:""});setIncludeSite(false);setApproved(false);setSummary("");
  const sb=supabase();
  Promise.all([sb.rpc("wl_my_crm_share_status"),siteId?sb.rpc("wl_my_business_discovery",{p_site_id:siteId}):Promise.resolve({data:null})]).then(([status,profile])=>{
   if(!live)return;
   if(status.error||typeof status.data?.sharing!=="boolean"||!Number.isSafeInteger(status.data.revision)){setState({loading:false,value:null,approved:null,error:"Account contact preferences are unavailable."});return;}
   const data=!profile.error&&!!siteId&&profile.data?.site_id===siteId&&profile.data?.approved?.source==="customer_confirmed"?profile.data:null;
   setState({loading:false,value:status.data,approved:data,error:""});
  }).catch(()=>{if(live)setState({loading:false,value:null,approved:null,error:"Account contact preferences are unavailable."});});
  return()=>{live=false;};
 },[siteId,role]);
 if(role!=="owner")return null;
 const v=state.value,available=!!state.approved;
 async function save(share){
  if(!v||busy||(share&&(!approved||!v.contact_email||(includeSite&&!available))))return;
  setBusy(true);setState(s=>({...s,error:""}));
  try{
   const r=await supabase().rpc("wl_set_my_crm_share",{p_expected_revision:v.revision,p_share:share,p_site_id:share&&includeSite?siteId:null,p_approved_requirements:share&&includeSite?summary.trim()||null:null});
   if(r.error)throw r.error;
   if(r.data?.revision!==v.revision+1||r.data?.sharing!==share)throw Error("Contact preference unconfirmed. Reload before trying again.");
   setState(s=>({...s,value:r.data}));setApproved(false);
  }catch(e){setState(s=>({...s,error:say(e)||"Could not save your preference. Refresh and try again."}));}
  finally{setBusy(false);}
 }
 return <Section title="Account service contact" note="Share contact information with Al-Khalid Security for account support. This optional setting does not change account ownership, team access or billing details.">
  {state.loading?<Loading label="Loading contact preference"/>:state.error&&!v?<Notice tone="bad">{state.error} <button type="button" className="ow-btn quiet small" onClick={()=>location.reload()}>Retry contact details</button></Notice>:!v?<Empty title="Account contact preference is unavailable"/>:<>
   {state.error&&<Notice tone="bad">{state.error}</Notice>}
   <p className="ow-muted">{v.sharing?(v.status==="synced"?"Your approved contact details have been shared.":v.status==="blocked"?"Your saved preference needs review before details can be shared.":"Your permission is saved; sharing is not yet confirmed."):"Your account contact is not set to be shared."}</p>
   {v.approved_email&&<p className="ow-muted">Approved contact: {v.approved_email}</p>}
   <p>Details for a new approval: your company name and {v.contact_email||"your confirmed work email"}.</p>
   {available&&<div>
    <label><input type="checkbox" checked={includeSite} disabled={busy} onChange={e=>{setIncludeSite(e.target.checked);setApproved(false);setSummary("");}}/> Also share the approved business category and a reviewed requirements summary for this site.</label>
    {includeSite&&<>
     <p className="ow-muted">Business category: {state.approved.context?.site_type||"Not set"}</p>
     <button type="button" className="ow-btn quiet" disabled={busy} onClick={()=>{setSummary(String(state.approved.approved?.answers?.priorities||"").slice(0,1200));setApproved(false);}}>Use my approved priorities</button>
     <label style={{display:"block"}}>Requirements to share
      <textarea value={summary} maxLength={1200} rows={3} disabled={busy} onChange={e=>{setSummary(e.target.value);setApproved(false);}} placeholder="Optional. Do not include staff details, private footage or access credentials." style={{display:"block",width:"100%"}}/>
     </label>
    </>}
   </div>}
   <label style={{display:"block",marginTop:12}}><input type="checkbox" checked={approved} disabled={busy} onChange={e=>setApproved(e.target.checked)}/> I approve sharing the details shown above for account support.</label>
   <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:12}}>
    <button type="button" className="ow-btn" disabled={!approved||busy||!v.contact_email} onClick={()=>save(true)}>Save sharing preference</button>
    {v.sharing&&<button type="button" className="ow-btn quiet" disabled={busy} onClick={()=>save(false)}>Stop future sharing</button>}
   </div>
   {v.previously_shared&&<p className="ow-muted">Stopping future sharing does not erase details already received by the account support team.</p>}
  </>}
 </Section>;
}
