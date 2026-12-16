"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {FEATURES,money} from "../owner/commercial-pricing.mjs";
import styles from "./admin.module.css";
export default function PublicPricing({owner,cards,locked}){
 const [state,setState]=useState(null),[chosen,setChosen]=useState(""),[label,setLabel]=useState(""),[reason,setReason]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[refresh,setRefresh]=useState(0);
 useEffect(()=>{let live=true;setState(null);setChosen("");setLabel("");setReason("");setError("");if(!cards)return;
 (async()=>{try{const r=await supabase().rpc("wl_platform_public_pricing");if(!live)return;if(r.error||typeof r.data?.pricing?.available!=="boolean"||!Object.hasOwn(r.data,"publication"))throw Error();setState(r.data);}catch{if(live)setError("Publication status unavailable.");}})();return()=>{live=false;};},[cards,refresh]);
 const card=cards?.find(c=>c.id===chosen&&c.active);
 async function publish(withdraw){
  if(!owner||!state||locked||busy||(!withdraw&&!card)||reason.trim().length<4||(!withdraw&&label.trim().length<2))return;
  if(!confirm(withdraw?"Withdraw public pricing from the website? Existing proposals are unchanged.":"Publish this exact approved revision and all its rates publicly? Existing proposals are unchanged."))return;
  setBusy(true);setError("");setNotice("");
  try{const r=await supabase().rpc("wl_platform_publish_pricing",{p_card:withdraw?null:card.id,p_revision:withdraw?null:card.revision,p_label:withdraw?null:label.trim(),p_expected_card:state.publication?.card_id??null,p_expected_revision:state.publication?.card_revision??null,p_reason:reason.trim()});
   if(r.error||r.data?.pricing?.available!==!withdraw||(withdraw?r.data.publication!==null:r.data.publication?.card_id!==card.id||r.data.publication?.card_revision!==card.revision||r.data.pricing?.label!==label.trim()))throw Error();
   setState(r.data);setChosen("");setLabel("");setReason("");setNotice(withdraw?"Public pricing withdrawn.":"Approved revision published.");
  }catch{setError("Publication change could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
 }
 return <section style={{borderTop:"1px solid var(--ow-line)",marginTop:24,paddingTop:20}}><h3>Website pricing publication</h3><p>Only an explicitly published active revision is visible to website visitors. Editing or retiring it removes the public prices until a new revision is approved for publication.</p>
 {error&&<p role="alert" className="err">{error}</p>}{notice&&<p role="status">{notice}</p>}
 <p>{state===null?"Awaiting verified publication status.":state.pricing.available?`Published: ${state.pricing.label} - revision ${state.pricing.revision}`:state.publication?"Previous publication is outdated. No public rate is available.":"No approved public rate is available."}</p>
 <button className="ghost small" disabled={busy||locked} onClick={()=>setRefresh(n=>n+1)}>Refresh publication</button>
 {owner&&state&&<form className="ow-form" onSubmit={e=>{e.preventDefault();publish(false);}}><label className="ow-field">Approved active rate card<select value={chosen} disabled={busy||locked} onChange={e=>setChosen(e.target.value)}><option value="">Choose a revision</option>{cards.filter(c=>c.active).map(c=><option key={c.id} value={c.id}>{c.name} - revision {c.revision}</option>)}</select></label>
 {card&&<div><p>Public base: {money(card.base_rate_minor)} per camera / month</p><ul>{Object.entries(card.feature_rates).map(([k,v])=><li key={k}>{FEATURES[k]}: {money(v)} / month</li>)}</ul></div>}
 <label className="ow-field">Public display label<input value={label} minLength={2} maxLength={100} disabled={busy||locked} onChange={e=>setLabel(e.target.value)} placeholder="Customer-facing label only"/></label><label className="ow-field">Publication approval reason<textarea value={reason} minLength={4} maxLength={500} disabled={busy||locked} onChange={e=>setReason(e.target.value)}/></label>
 <div className={styles.actions}><button type="submit" disabled={busy||locked||!card||label.trim().length<2||reason.trim().length<4}>Publish approved revision</button>{state.publication&&<button type="button" className="ghost" disabled={busy||locked||reason.trim().length<4} onClick={()=>publish(true)}>Withdraw public pricing</button>}</div></form>}
 </section>;
}
