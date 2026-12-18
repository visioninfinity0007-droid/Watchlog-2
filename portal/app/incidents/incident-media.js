"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {ZoomImage} from "../owner/evidence";
import styles from "./review.module.css";

function decodeB64(value){const raw=atob(value||"");const out=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);return out}
async function digestHex(blob){const digest=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());return Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,"0")).join("")}
function time(value,tz){
  if(!Number.isFinite(Date.parse(value)))return "Time unknown";
  try{return new Intl.DateTimeFormat("en-GB",{timeZone:tz||"UTC",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",timeZoneName:"short"}).format(new Date(value))}
  catch{return new Date(value).toISOString()}
}
const sources={event_time:"Event-time image",recorder_archive:"Recorder archive",live_after_event:"Saved after trigger"};
async function read(fn,args){
  for(let attempt=0;attempt<2;attempt++){
    try{
      const r=await supabase().rpc(fn,args);
      if(!r.error)return r.data;
      if(![0,502,503,504].includes(r.status))break;
    }catch{}
    if(!attempt)await new Promise(resolve=>setTimeout(resolve,450));
  }
  throw Error();
}
function Footage({clip,tz}){
 const [player,setPlayer]=useState(null),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
 const [token]=useState(()=>({live:true}));
 useEffect(()=>{token.live=true;return()=>{token.live=false;if(token.url)URL.revokeObjectURL(token.url)}},[token]);
 async function prepare(){
   if(busy)return;
   setBusy(true);setFailed(false);
   try{
     if(!Number.isSafeInteger(clip.chunks)||clip.chunks<1||clip.chunks>4096||!clip.bytes||!clip.sha256)throw Error();
     const parts=[];
     for(let seq=0;seq<clip.chunks;seq++){
       const part=await read("wl_incident_clip_chunk",{p_request_id:clip.request_id,p_sequence_no:seq});
       if(!token.live)return;
       if(part?.request_id!==clip.request_id||part.sequence_no!==seq||!part.data_b64)throw Error();
       parts.push(decodeB64(part.data_b64));
     }
     const blob=new Blob(parts,{type:clip.content_type||"application/octet-stream"});
     if(blob.size!==Number(clip.bytes)||await digestHex(blob)!==clip.sha256)throw Error();
     if(!token.live)return;
     token.url=URL.createObjectURL(blob);setPlayer(token.url);
   }catch{if(token.live)setFailed(true)}finally{if(token.live)setBusy(false)}
 }
 const playable=["video/mp4","video/webm","video/ogg"].includes(clip.content_type);
 return <div style={{paddingBlock:12}}>
   <strong>Recorder footage</strong> · {time(clip.start_at,tz)} – {time(clip.end_at,tz)}
   {clip.status!=="ready"?<p>{{expired:"The temporary copy expired.",failed:"The recorder could not supply this segment.",unsupported:"Footage is unsupported on this recorder.",pending:"Requested. Check again shortly.",processing:"Retrieving this segment."}[clip.status]||"Footage unavailable."} Check the recorder archive with the site administrator.</p>:player?<div>
     {playable&&<video controls playsInline preload="metadata" style={{maxWidth:"100%"}} src={player}/>}
     <a className="ow-btn quiet small" href={player} download={"recording-"+clip.request_id+"."+(clip.file_extension||"dav")}>Download verified footage</a>
     <p>For unsupported formats, use the recorder’s player.</p>
   </div>:<div><button type="button" className="ow-btn quiet small" onClick={prepare} disabled={busy}>{busy?"Checking footage…":failed?"Retry footage":playable?"Load video":"Prepare download"}</button>
   {failed&&<p role="alert">The footage is incomplete, expired or could not be verified. Check availability before retrying.</p>}</div>}
 </div>;
}
function Frame({frame,media,tz}){
 const [image,setImage]=useState(""),[failed,fail]=useState(false),[attempt,retry]=useState(0);
 useEffect(()=>{
   let active=true;fail(false);setImage("");
   (async()=>{try{
     const r=await read("wl_incident_media",{p_site:media.site_id,p_incident:media.incident_id,p_event:frame.event_id});
     if(!active)return;
     if(!r?.image_b64||r.site_id!==media.site_id||String(r.incident_id)!==String(media.incident_id)||r.camera_id!==media.camera_id||r.recorder_id!==media.recorder_id||r.event_id!==frame.event_id||r.at!==frame.at||r.type!==frame.type||!["image/jpeg","image/png","image/webp"].includes(r.type))throw Error();
     setImage("data:"+r.type+";base64,"+r.image_b64);
   }catch{if(active)fail(true)}})();
   return()=>{active=false};
 },[frame,media,attempt]);
 return <figure style={{margin:"12px 0"}}>
   <figcaption>{sources[frame.source]} · {time(frame.at,tz)} · Channel {media.channel}</figcaption>
   {failed?<p role="alert">This image could not be verified or is no longer retained. <button onClick={()=>retry(n=>n+1)}>Retry image</button></p>:image?<ZoomImage className={styles.evidenceImg} src={image} alt={"Incident image at "+time(frame.at,tz)}/>:<p role="status">Loading saved image…</p>}
 </figure>;
}
export default function IncidentMedia({site,id,camera,tz,hasStill}){
 const [media,set]=useState(null),[index,choose]=useState(0),[attempt,retry]=useState(0);
 useEffect(()=>{
   let active=true;set(null);choose(0);
   (async()=>{try{
     const r=await read("wl_incident_media",{p_site:site,p_incident:id});
     if(!active)return;
     if(r?.site_id!==site||String(r.incident_id)!==String(id)||(!r.restricted&&camera&&r.camera_id!==camera)||!Array.isArray(r.frames)||!Array.isArray(r.clips)||
       r.frames.some(f=>!f.event_id||!sources[f.source]||!Number.isFinite(Date.parse(f.at))||Date.parse(f.at)<Date.parse(r.start_at)||Date.parse(f.at)>Date.parse(r.end_at))||
       new Set(r.frames.map(f=>f.event_id)).size!==r.frames.length||r.clips.some(c=>!c.request_id)||new Set(r.clips.map(c=>c.request_id)).size!==r.clips.length)throw Error();
     set(r);
   }catch{if(active)set({failed:true})}})();
   return()=>{active=false};
 },[site,id,camera,attempt]);
 if(!media)return <p role="status">Checking saved evidence…</p>;
 const button=<button type="button" className="ow-btn quiet small" onClick={()=>retry(n=>n+1)}>Refresh evidence</button>;
 if(media.failed)return <p role="alert">Evidence could not be verified for this incident. {button}</p>;
 if(media.restricted)return <p>Camera evidence is restricted or its recorder mapping is unconfirmed. Ask the site owner to check access.</p>;
 const {frames,clips}=media;
 return <>
   {frames.length>0?<><p>{frames.length} of {frames[0].total} saved images · {media.events} linked events</p>
     <Frame key={frames[index].event_id} media={media} frame={frames[index]} tz={tz}/>
     {frames.length>1&&<nav aria-label="Incident timeline" style={{display:"flex",gap:6,flexWrap:"wrap"}}>
       {frames.map((f,n)=><button type="button" key={f.event_id} aria-pressed={index===n} className={"ow-btn small"+(index===n?"":" quiet")} onClick={()=>choose(n)}>{n===0?"Start":n===frames.length-1?"Last":"+"+Math.round((Date.parse(f.at)-Date.parse(frames[0].at))/1000)+"s"} · {n+1}</button>)}
     </nav>}</>:!hasStill&&<p>No eligible saved image is available. Check the camera mapping, access and retention for this time.</p>}
   {clips.map(c=><Footage key={c.request_id} clip={c} tz={tz}/>)}
   {!clips.length&&<p>No matching recording is attached. Ask the site administrator to check the recorder archive for this time.</p>}
   {button}
 </>;
}
