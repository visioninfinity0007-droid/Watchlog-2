"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { Nav, requireTenant } from "../shell";

function humanType(t){if(!t)return"Event";return String(t).replace(/^analytic_/,"").replaceAll("_"," ").replace(/\b\w/g,(c)=>c.toUpperCase());}
function ago(ts){if(!ts)return"unknown";const s=Math.max(0,Math.round((Date.now()-Date.parse(ts))/1000));if(s<60)return`${s}s ago`;if(s<3600)return`${Math.round(s/60)}m ago`;if(s<86400)return`${Math.round(s/3600)}h ago`;return`${Math.round(s/86400)}d ago`;}
function exact(ts){try{return new Date(ts).toLocaleString();}catch{return String(ts||"");}}
function clock(ts){try{return new Date(ts).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});}catch{return"";}}
function clipLabel(status){if(status==="requested")return"Waiting for site PC";if(status==="claimed")return"Retrieving from recorder";if(status==="uploading")return"Preparing private footage";if(status==="ready")return"Footage ready";if(status==="failed")return"Retrieval failed";if(status==="expired")return"Footage expired";return"Not requested";}

export default function Incidents(){
  const[email,setEmail]=useState(""),[rows,setRows]=useState(null),[sites,setSites]=useState([]),[err,setErr]=useState(""),[days,setDays]=useState(7),[site,setSite]=useState(""),[type,setType]=useState(""),[selected,setSelected]=useState(null),[clip,setClip]=useState(null),[clipUrl,setClipUrl]=useState(""),[clipBusy,setClipBusy]=useState(false),[clipErr,setClipErr]=useState("");
  const shots=useRef(new Map());const[,force]=useState(0);

  const load=useCallback(async(d,s,t)=>{const g=await requireTenant();if(!g)return;setEmail(g.session.user.email||"");const sb=supabase();const[inc,si]=await Promise.all([sb.rpc("wl_incidents",{p_days:d,p_site:s||null,p_type:t||null}),sb.rpc("wl_sites")]);if(inc.error||si.error){setErr(say(inc.error||si.error));return;}setErr("");setRows(inc.data||[]);setSites(si.data||[]);},[]);
  useEffect(()=>{load(days,site,type);},[days,site,type,load]);

  async function loadShot(eventId){if(shots.current.has(eventId))return;shots.current.set(eventId,null);const{data}=await supabase().rpc("wl_portal_snapshot",{p_event_id:eventId});shots.current.set(eventId,data?.image_b64?`data:${data.content_type||"image/jpeg"};base64,${data.image_b64}`:false);force((n)=>n+1);}
  useEffect(()=>{(rows||[]).filter((r)=>r.has_snapshot).slice(0,24).forEach((r)=>loadShot(r.event_id));},[rows]);
  useEffect(()=>{if(!rows?.length){setSelected(null);return;}setSelected((cur)=>cur&&rows.some((r)=>r.event_id===cur.event_id)?rows.find((r)=>r.event_id===cur.event_id):rows[0]);},[rows]);
  useEffect(()=>{if(selected?.has_snapshot)loadShot(selected.event_id);},[selected]);

  const refreshClip=useCallback(async(eventId)=>{
    if(!eventId)return null;
    const sb=supabase();
    const{data,error}=await sb.rpc("wl_incident_clip_status",{p_event_id:eventId});
    if(error){setClipErr(say(error));return null;}
    setClip(data||null);setClipErr("");
    if(data?.status==="ready"&&data.object_path){
      const{data:signed,error:signError}=await sb.storage.from("incident-clips").createSignedUrl(data.object_path,300);
      if(signError){setClipErr("The private footage is ready but could not be opened. Try again.");setClipUrl("");}
      else setClipUrl(signed?.signedUrl||"");
    }else setClipUrl("");
    return data||null;
  },[]);

  useEffect(()=>{setClip(null);setClipUrl("");setClipErr("");if(selected?.event_id)refreshClip(selected.event_id);},[selected?.event_id,refreshClip]);
  useEffect(()=>{
    if(!selected?.event_id||!clip||!["requested","claimed","uploading"].includes(clip.status))return;
    const timer=setInterval(async()=>{const state=await refreshClip(selected.event_id);if(state?.status==="ready"||state?.status==="failed")load(days,site,type);},4000);
    return()=>clearInterval(timer);
  },[clip?.status,days,site,type,load,refreshClip,selected?.event_id]);

  async function requestClip(){
    if(!selected?.event_id||!selected.camera_id)return;
    setClipBusy(true);setClipErr("");
    const{error}=await supabase().rpc("wl_request_incident_clip",{p_event_id:selected.event_id,p_pre_seconds:10,p_post_seconds:20});
    setClipBusy(false);
    if(error){setClipErr(say(error));return;}
    await refreshClip(selected.event_id);await load(days,site,type);
  }

  const types=Array.from(new Set((rows||[]).map((r)=>r.event_type))).sort();
  const effectiveClipStatus=clip?.status||selected?.clip_status||null;
  const canRequest=!!selected?.camera_id&&!clipBusy&&!["requested","claimed","uploading"].includes(effectiveClipStatus);

  return <div className="shell"><Nav active="Incidents" email={email}/><main className="main">
    <header className="target-page-head"><div><div className="target-eyebrow">Incident review</div><h1>Only what is worth reviewing.</h1><p>Review the incident still immediately, then retrieve a short recorded clip from the onsite recorder only when the moment needs deeper evidence.</p></div></header>
    {err&&<div className="err">{err}</div>}
    <section className="panel incident-filterbar" aria-label="Incident filters"><div className="field"><label>Site</label><select value={site} onChange={(e)=>setSite(e.target.value)}><option value="">All sites</option>{sites.map((s)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></div><div className="field"><label>Type</label><select value={type} onChange={(e)=>setType(e.target.value)}><option value="">All types</option>{types.map((t)=><option key={t} value={t}>{humanType(t)}</option>)}</select></div><div className="field"><label>Date range</label><select value={days} onChange={(e)=>setDays(Number(e.target.value))}><option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select></div><div className="incident-count">{rows===null?"Loading...":<><strong>{rows.length}</strong>incident{rows.length===1?"":"s"}</>}</div></section>

    {rows===null?<div className="panel"><div className="empty">Loading incident history...</div></div>:rows.length===0?<div className="panel"><div className="empty">No incidents in this period. WatchLog keeps quiet periods quiet instead of filling them with routine camera activity.</div></div>:<section className="incident-workspace">
      <div className="panel"><div className="target-panel-title"><div><h2>Incident history</h2><p>Select a moment to review it.</p></div></div><div className="incident-list">{rows.map((r)=>{const shot=shots.current.get(r.event_id),isSelected=selected?.event_id===r.event_id;return <button type="button" className={`incident-item${isSelected?" selected":""}`} key={r.event_id} onClick={()=>setSelected(r)} aria-pressed={isSelected}>{r.has_snapshot&&typeof shot==="string"?<img className="incident-thumb" src={shot} alt={`still from ${r.camera||"camera"}`}/>:<span className="incident-thumb incident-thumb-empty">{r.has_snapshot?(shot===false?"unavailable":"loading"):"no image"}</span>}<span className="incident-item-meta"><strong>{clock(r.device_ts)} · {r.camera||"Unassigned camera"}</strong><span>{r.site}</span><span title={exact(r.device_ts)}>{ago(r.device_ts)}</span></span><span className="incident-type">{humanType(r.event_type)}</span></button>;})}</div></div>

      <article className="panel incident-detail" aria-live="polite">{selected?<div className="incident-detail-body">
        <h2 className="incident-title">{selected.camera||"Unassigned camera"} - {humanType(selected.event_type)}</h2>
        <div className="incident-sub">{selected.site} · {clock(selected.device_ts)} · {ago(selected.device_ts)}</div>
        <div className="incident-frame">{selected.has_snapshot?(typeof shots.current.get(selected.event_id)==="string"?<img src={shots.current.get(selected.event_id)} alt={`Incident still from ${selected.camera||"camera"}`}/>:<div className="incident-frame-empty">{shots.current.get(selected.event_id)===false?"This incident image is unavailable.":"Loading the incident image..."}</div>):<div className="incident-frame-empty">This incident does not have an image.</div>}</div>

        <div className="incident-meta-grid"><div className="incident-meta-item"><small>Camera</small><b>{selected.camera||"Unassigned"}</b></div><div className="incident-meta-item"><small>Detected</small><b>{humanType(selected.event_type)}</b></div><div className="incident-meta-item"><small>Detection source</small><b>{selected.evidence_source||"Recorder event"}</b></div><div className="incident-meta-item"><small>Footage</small><b>{clipLabel(effectiveClipStatus)}</b></div><div className="incident-meta-item"><small>Recorded</small><b>{exact(selected.device_ts)}</b></div><div className="incident-meta-item"><small>Site</small><b>{selected.site}</b></div></div>

        <section className="panel" style={{marginTop:16,padding:16}}>
          <div className="target-panel-title" style={{padding:0,marginBottom:12}}><div><h3 style={{margin:0}}>Incident footage</h3><p style={{marginTop:5}}>A 30-second evidence window (10 seconds before, 20 seconds after) is pulled from the onsite recorder only when requested.</p></div></div>
          {clipErr&&<div className="err" style={{marginBottom:10}}>{clipErr}</div>}
          {effectiveClipStatus==="ready"&&clipUrl?<video controls preload="metadata" src={clipUrl} style={{width:"100%",maxHeight:420,background:"#050a12",borderRadius:10}} aria-label={`Incident footage from ${selected.camera||"camera"}`}/>:null}
          {["requested","claimed","uploading"].includes(effectiveClipStatus)&&<div className="ok-note" style={{marginBottom:10}}>{clipLabel(effectiveClipStatus)}. The site PC will retrieve only this requested time window.</div>}
          {effectiveClipStatus==="failed"&&<div className="err" style={{marginBottom:10}}>{clip?.failure_message||"The recorder could not provide this clip. You can retry while the recording is still retained on the NVR."}</div>}
          {effectiveClipStatus==="expired"&&<div className="banner" style={{marginBottom:10}}>The temporary WatchLog copy has expired. If the recorder still retains the recording, you can request it again.</div>}
          {!selected.camera_id?<div className="muted">This incident is not linked to a camera channel, so recorded footage cannot be requested.</div>:<div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}><button className="secondary" disabled={!canRequest} onClick={requestClip}>{clipBusy?"Requesting...":effectiveClipStatus==="failed"||effectiveClipStatus==="expired"?"Retry footage":"Retrieve footage"}</button><span className="muted" style={{fontSize:12}}>No continuous cloud video. Recorder credentials stay on the site PC.</span></div>}
        </section>

        <p className="incident-note">The still is captured with the event. Video evidence is retrieved separately from the customer's existing recorder only after an operator asks for it.</p>
      </div>:<div className="empty">Select an incident to review it.</div>}</article>
    </section>}
  </main></div>;
}
