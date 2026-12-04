"use client";
import {useState,useRef,useEffect} from "react";
import {supabase} from "../../../lib/supabase";
import styles from "../admin.module.css";
import {localMinute,rosterRange} from "./roster-write-model.mjs";
import {workloadSite} from "./roster-workload-model.mjs";
const hours=v=>v===null?"Unknown":(v/3600000).toLocaleString(undefined,{maximumFractionDigits:2});
export default function RosterWorkload({sites}){
 const eligible=sites.filter(s=>["platform","supervisor"].includes(s.role));
 const [ids,setIds]=useState([]),[range,setRange]=useState(()=>({from:localMinute(Date.now()),to:localMinute(Date.now()+86400000)})),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const seq=useRef(0);useEffect(()=>()=>{seq.current++;},[]);
 function clear(){seq.current++;setResult(null);setBusy(false);setError("");}
 async function load(e){e.preventDefault();clear();const n=seq.current;let w;try{w=rosterRange(range.from,range.to,168);}catch(e){setError(e.message);return;}
  const chosen=ids.map(id=>eligible.find(s=>s.site_id===id));if(chosen.length<1||chosen.length>10||chosen.some(s=>!s)||new Set(ids).size!==ids.length){setError("Select 1 to 10 supervised sites.");return;}
  setBusy(true);const rows=[];try{for(const s of chosen){try{const r=await supabase().rpc("wl_monitoring_workspace",{p_site:s.site_id,p_from:w.from,p_to:w.to});if(r.error)throw Error();rows.push({...workloadSite(s,w,r.data),label:s.tenant+" / "+s.site});}catch{rows.push({site_id:s.site_id,label:s.tenant+" / "+s.site,unavailable:true});}if(n!==seq.current)return;}setResult({rows,range:w});}finally{if(n===seq.current)setBusy(false);}
 }
 if(!eligible.length)return null;
 return <section className={styles.card}><h2>Cross-site planned workload</h2><p>Compare configured staffing requirements, planned coverage gaps and current ticket queues for selected supervised sites. This is not attendance, productivity or continuous monitoring. Unconfigured or unavailable coverage is unknown.</p><form className={styles.form} onSubmit={load}><div className={styles.formGrid}><label className={styles.field}>Workload from<input type="datetime-local" required value={range.from} onChange={e=>{clear();setRange({...range,from:e.target.value});}}/></label><label className={styles.field}>Workload to<input type="datetime-local" required value={range.to} onChange={e=>{clear();setRange({...range,to:e.target.value});}}/></label></div><div style={{maxHeight:180,overflowY:"auto"}}>{eligible.map(s=><label key={s.site_id} style={{display:"block"}}><input type="checkbox" checked={ids.includes(s.site_id)} disabled={!ids.includes(s.site_id)&&ids.length>=10} onChange={e=>{clear();setIds(e.target.checked?[...ids,s.site_id]:ids.filter(id=>id!==s.site_id));}}/> {s.tenant} / {s.site}</label>)}</div><button disabled={busy||!ids.length}>Load selected workload</button></form>{error&&<p role="alert">{error}</p>}{busy&&<p role="status">Loading selected sites...</p>}{result&&<><p>{result.rows.filter(r=>!r.unavailable).length} of {result.rows.length} selected sites returned valid data. Ticket counts are current, not restricted to the roster window.</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Site</th><th>Requirements</th><th>Required staff-hours</th><th>Uncovered staff-hours</th><th>Open tickets</th><th>Overdue acknowledgments</th></tr></thead><tbody>{result.rows.map(r=><tr key={r.site_id}><td>{r.label}</td>{r.unavailable?<td colSpan={5}>Unavailable ? unknown</td>:<><td>{r.requirements}</td><td>{hours(r.requiredMs)}</td><td>{hours(r.gapMs)}</td><td>{r.open}</td><td>{r.overdue}</td></>}</tr>)}</tbody></table></div></>}</section>;
}
