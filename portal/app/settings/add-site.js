"use client";
import {useRef,useState} from "react";import {supabase} from "../../lib/supabase";import {rememberSite} from "../site-context";
export default function AddSite({role,sites}){const lock=useRef(false),[uncertain,setUncertain]=useState(false),[name,setName]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");if(role!=="owner"&&role!=="admin")return null;async function add(e){
 e.preventDefault();
 if(!name.trim()||lock.current||uncertain)return;
 lock.current=true;setBusy(true);setError("");
 try{
  const r=await supabase().rpc("wl_add_site",{p_name:name.trim()});
  if(r.error)throw r.error;
  const id=r.data?.site_id;
  if(!id||sites.some(s=>s.id===id))throw Error();
  const s=await supabase().rpc("wl_sites");
  const site=!s.error&&Array.isArray(s.data)&&s.data.find(x=>x.id===id);
  if(!site)throw Error();
  rememberSite(site.id,site.name);
  location.href=`/setup/?site=${encodeURIComponent(site.id)}`;
 }catch{
  setUncertain(true);setError("The new site could not be confirmed. Check the site list before trying again to avoid creating a duplicate.");setBusy(false);
 }
}
return <form onSubmit={add} style={{display:"flex",gap:8,alignItems:"flex-start",maxWidth:620,marginBottom:14,flexWrap:"wrap"}}><input style={{flex:"1 1 300px"}} value={name} onChange={e=>setName(e.target.value)} placeholder="New site name" aria-label="New site name"/><button type="submit" className="ow-btn" disabled={busy||uncertain||!name.trim()} aria-busy={busy}>{busy?"Adding…":"Add site"}</button>{error&&<div className="ow-note bad" role="alert" style={{width:"100%"}}>{error} <button type="button" className="ow-btn quiet small" onClick={()=>location.reload()}>Reload site list</button></div>}</form>}
