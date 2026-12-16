"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {FEATURES,minor,money,rateCards,validRateCard} from "../owner/commercial-pricing.mjs";
import styles from "./admin.module.css";
import PublicPricing from "./public-pricing";

const fresh=()=>({id:null,revision:0,name:"",active:true,base:"",rates:{},reason:""});
const fromCard=c=>({id:c.id,revision:c.revision,name:c.name,active:c.active,base:(c.base_rate_minor/100).toFixed(2),rates:Object.fromEntries(Object.entries(c.feature_rates).map(([k,v])=>[k,(v/100).toFixed(2)])),reason:""});
export default function CommercialRateCards({admin}){
 const owner=admin?.role==="platform_owner";
 const [cards,setCards]=useState(null),[draft,setDraft]=useState(null),[error,setError]=useState(""),[note,setNote]=useState(""),[busy,setBusy]=useState(false),[reload,setReload]=useState(0);
 useEffect(()=>{let live=true;setCards(null);setDraft(null);setError("");setNote("");if(!admin)return;
 (async()=>{try{const r=await supabase().rpc("wl_platform_rate_cards");if(!live)return;const c=!r.error&&rateCards(r.data);if(!c){setError("Approved pricing could not be verified.");return;}setCards(c);}catch{if(live)setError("Approved pricing could not be loaded.");}})();
 return()=>{live=false;};
 },[admin?.role,reload]);
 const patch=(k,v)=>setDraft(d=>({...d,[k]:v}));
 function toggle(key){setDraft(d=>{const rates={...d.rates};if(Object.hasOwn(rates,key))delete rates[key];else rates[key]="";return {...d,rates};});}
 async function save(e){
  e.preventDefault();if(!owner||busy||!draft||!cards)return;
  const base=minor(draft.base),rates=Object.fromEntries(Object.entries(draft.rates).map(([k,v])=>[k,minor(v)]));
  if(base===null||Object.values(rates).some(v=>v===null)||draft.name.trim().length<2||draft.reason.trim().length<4){setError("Enter approved numeric rates, a name and an approval reason.");return;}
  if(!confirm("Save this approved pricing revision for future proposals? Existing proposals and authorizations will not change."))return;
  setBusy(true);setError("");setNote("");
  try{const r=await supabase().rpc("wl_platform_save_rate_card",{p_card:draft.id,p_expected_revision:draft.revision,p_name:draft.name.trim(),p_active:draft.active,p_base:base,p_rates:rates,p_reason:draft.reason.trim()});
   if(r.error||!validRateCard(r.data)||r.data.revision!==draft.revision+1||(draft.id&&r.data.id!==draft.id)||r.data.name!==draft.name.trim()||r.data.active!==draft.active||r.data.base_rate_minor!==base||Object.keys(r.data.feature_rates).length!==Object.keys(rates).length||Object.entries(rates).some(([k,v])=>r.data.feature_rates[k]!==v)){setError("Pricing revision could not be confirmed. Refresh before retrying, particularly if another owner changed pricing.");return;}
   setCards(old=>[...old.filter(c=>c.id!==r.data.id),r.data].sort((a,b)=>a.name.localeCompare(b.name)));setDraft(null);setNote("Approved rate card revision saved.");
  }catch{setError("Pricing revision could not be confirmed. Refresh before retrying.");}finally{setBusy(false);}
 }
 return <section className={styles.card}><h2>Approved service rate cards</h2><p>Monthly PKR rates for new camera-specific proposals. Blank or excluded features are not priced. Existing proposals retain their original rates. This does not publish website prices, bill customers or activate features.</p>
 <div className={styles.actions}><button className="ghost small" disabled={busy} onClick={()=>setReload(n=>n+1)}>Refresh rate cards</button>{owner&&cards&&<button disabled={busy} onClick={()=>{setDraft(fresh());setNote("");setError("");}}>New rate card</button>}</div>
 {error&&<p className="err" role="alert">{error}</p>}{note&&<p className="muted" role="status">{note}</p>}
 {cards===null?<p className="muted">Awaiting verified pricing.</p>:cards.length===0?<p>No approved rate cards yet.</p>:<div className={styles.stack}>{cards.map(c=><details key={c.id} style={{borderBottom:"1px solid var(--ow-line)",padding:"12px 0"}}><summary><strong>{c.name}</strong> - {c.active?"Available for proposals":"Retired"} - Revision {c.revision}</summary><p>Base per camera / month: {money(c.base_rate_minor)}</p><ul>{Object.entries(c.feature_rates).map(([k,v])=><li key={k}>{FEATURES[k]}: {money(v)} / camera / month</li>)}</ul>{owner&&<button className="ghost small" disabled={busy} onClick={()=>{setDraft(fromCard(c));setNote("");setError("");}}>Edit rate card</button>}</details>)}</div>}
 {!owner&&<p className="muted">Only a Platform Owner can create or change approved pricing.</p>}
 {owner&&draft&&<form className="ow-form" onSubmit={save} style={{marginTop:20}}><h3>{draft.id?"Edit approved rate card":"Create approved rate card"}</h3>
 <label className="ow-field">Rate card name<input required minLength={2} maxLength={100} value={draft.name} disabled={busy} onChange={e=>patch("name",e.target.value)}/></label>
 <label className="ow-field">Base service per camera / month (PKR)<input required type="number" min="0" max="1000000" step="0.01" value={draft.base} disabled={busy} onChange={e=>patch("base",e.target.value)}/></label>
 <label><input type="checkbox" checked={draft.active} disabled={busy} onChange={e=>patch("active",e.target.checked)}/> Available for new proposals</label>
 <h3>Priced features</h3><p>Select each feature with an approved rate. Explicit zero means included at no extra charge.</p>
 <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,240px),1fr))",gap:10}}>{Object.entries(FEATURES).map(([k,label])=><div key={k}><label><input type="checkbox" checked={Object.hasOwn(draft.rates,k)} disabled={busy} onChange={()=>toggle(k)}/> {label}</label>{Object.hasOwn(draft.rates,k)&&<label className="ow-field">Monthly rate (PKR) - {label}<input required type="number" min="0" max="1000000" step="0.01" value={draft.rates[k]} disabled={busy} onChange={e=>patch("rates",{...draft.rates,[k]:e.target.value})}/></label>}</div>)}</div>
 <label className="ow-field">Commercial approval reason<textarea required minLength={4} maxLength={500} value={draft.reason} disabled={busy} onChange={e=>patch("reason",e.target.value)}/></label>
 <div className={styles.actions}><button type="submit" disabled={busy}>Save approved revision</button><button type="button" className="ghost" disabled={busy} onClick={()=>setDraft(null)}>Cancel</button></div></form>}
 <PublicPricing owner={owner} cards={cards} locked={busy||!!draft}/>
 </section>;
}
