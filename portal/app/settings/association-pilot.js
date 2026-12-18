"use client";
import {useState,useEffect} from "react";
import {supabase} from "../../lib/supabase";
import {Section,Notice} from "../owner/ui";
import {roles,checks,reference,validMapping,validChecks,validPilot} from "./association-pilot-model.mjs";
export default function AssociationPilot({siteId,role}){
 const [open,setOpen]=useState(false),[data,setData]=useState(null),[mapping,setMapping]=useState({}),[attested,setAttested]=useState({}),[ref,setRef]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[note,setNote]=useState(""),[refresh,setRefresh]=useState(0);
 function load(d){setData(d);setMapping(d.mapping||{});setAttested(Object.fromEntries(Object.keys(checks).map(k=>[k,d.checks?.[k]===true])));setRef("");}
 useEffect(()=>{let live=true;setData(null);setError("");supabase().rpc("wl_my_association_pilot",{p_site:siteId}).then(r=>{if(!live)return;if(r.error||!validPilot(r.data,siteId)){setError("Pilot preparation could not be verified.");return;}load(r.data);}).catch(()=>{if(live)setError("Pilot preparation unavailable.");});return()=>{live=false};},[siteId,role,refresh]);
 const d=validPilot(data,siteId)?data:null,editable=d?.applicable&&d.can_edit&&role==="owner";
 function toggle(c,on){setMapping(old=>{const next={...old};if(on)next[c.id]=c.purpose;else delete next[c.id];return next;});setAttested(Object.fromEntries(Object.keys(checks).map(k=>[k,false])));setRef("");}
 async function save(e){e.preventDefault();if(busy||!editable||!validMapping(mapping,d.inventory)||!validChecks(attested)||!reference(ref))return;
  if(!confirm("Record these eight camera roles and readiness attestations? This does not activate monitoring or alerts."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc("wl_save_association_pilot",{p_site:siteId,p_expected:d.revision,p_mapping:mapping,p_checks:attested,p_ref:ref});
   if(r.error||!validPilot(r.data,siteId)||!r.data.applicable||r.data.revision!==d.revision+1||Object.keys(mapping).some(k=>r.data.mapping[k]!==mapping[k])||Object.keys(checks).some(k=>r.data.checks[k]!==attested[k]))throw Error();
   load(r.data);setNote("Pilot preparation revision recorded. Monitoring was not activated.");
  }catch{setData(null);setError("Save could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
 }
 if(!["owner","admin"].includes(role)||!d?.applicable||error)return null;
 return <Section title="Site Association pilot" note="Preparation for eight explicitly authorized common-area cameras. No activation from this page.">
 <button type="button" className="ow-btn quiet" onClick={()=>setOpen(v=>!v)} disabled={busy}>{open?"Hide pilot preparation":"Prepare association pilot"}</button>
 {open&&<><button type="button" className="ow-btn quiet small" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh pilot preparation</button>
 {!error&&!d&&<p role="status">Checking pilot eligibility and camera mapping…</p>}
 {error&&<Notice tone="bad">{error}</Notice>}{note&&<Notice>{note}</Notice>}
 {d&&!d.applicable&&<p>Requires the Site Association business profile. Verify the selected site and its business profile before preparing a pilot.</p>}
 {d?.applicable&&<><p>{({not_prepared:"Not prepared",mapping_changed:"Camera mapping changed; revalidation required",preparation_incomplete:"Preparation incomplete",attested_ready:"Readiness attested; field evidence must be independently verified"})[d.status]} · Revision {d.revision}. No activation performed.</p>
 <form className="ow-form" onSubmit={save}><h3>Eight-camera scope ({Object.keys(mapping).length}/8)</h3><p>Choose configured cameras with an existing approved common-area, waste collection or access road role. Edit camera roles through existing configuration controls.</p>
 {d.inventory.filter(c=>Object.hasOwn(roles,c.purpose)||Object.hasOwn(mapping,c.id)).map(c=><label key={c.id}><input type="checkbox" checked={Object.hasOwn(mapping,c.id)} disabled={busy||!editable||(!Object.hasOwn(mapping,c.id)&&(!c.configured||!Object.hasOwn(roles,c.purpose)||Object.keys(mapping).length>=8))} onChange={e=>toggle(c,e.target.checked)}/> {c.name||"Configured camera"} — {roles[c.purpose]||"Role changed"}{!c.configured?" (not configured)":""}</label>)}
 {Object.keys(mapping).filter(id=>!d.inventory.some(c=>c.id===id)).map(id=><label key={id}><input type="checkbox" checked disabled={!editable||busy} onChange={()=>toggle({id},false)}/> Previously selected camera no longer available</label>)}
 <h3>Readiness evidence</h3>{Object.entries(checks).map(([k,label])=><label key={k}><input type="checkbox" checked={attested[k]===true} disabled={busy||!editable} onChange={e=>setAttested(v=>({...v,[k]:e.target.checked}))}/> {label}</label>)}
 {editable&&<><label className="ow-field">Evidence reference (UUID; no credentials)<input required value={ref} disabled={busy} onChange={e=>setRef(e.target.value.trim())}/></label><button className="ow-btn" disabled={busy||!validMapping(mapping,d.inventory)||!reference(ref)} type="submit">Save pilot preparation</button></>}
 </form><p>No identity tracking, attendance inference or disciplinary decisions. Missing coverage remains unknown. Field permissions and actual acceptance remain separate.</p></>}
 </>}
 </Section>;
}
