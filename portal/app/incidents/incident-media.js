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
const sources={event_time:"Event-time image",recorder_archive:"Recorded image",live_after_event:"Saved after trigger"};
async function imageSource(type,encoded){
 const src="data:"+type+";base64,"+encoded;
 const probe=new Image();
 probe.src=src;
 await probe.decode();
 if(!probe.naturalWidth||!probe.naturalHeight)throw Error();
 return src;
}
function matchesScope(item,media){
 return item&&["site_id","incident_id","recorder_id","camera_id"].every(key=>!Object.hasOwn(item,key)||String(item[key])===String(media[key]));
}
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
function RecordingWindow({media,tz}){
 const [now,tick]=useState(()=>Date.now());
 const lo=Date.parse(media.start_at),hi=Date.parse(media.end_at);
 const ready=media.clips.filter(c=>c.status==="ready"&&Date.parse(c.expires_at)>now);
 const expiry=Math.min(...ready.map(c=>Date.parse(c.expires_at)));
 useEffect(()=>{
   if(!Number.isFinite(expiry))return;
   const timer=setTimeout(()=>tick(Date.now()),Math.min(2147483647,Math.max(0,expiry-Date.now())));
   return()=>clearTimeout(timer);
 },[expiry,now]);
 const intervals=ready.map(c=>[Math.max(lo,Date.parse(c.start_at)),Math.min(hi,Date.parse(c.end_at))]).sort((a,b)=>a[0]-b[0]);
 const gaps=[];
 let end=lo;
 for(const [start,stop] of intervals){
   if(start>end)gaps.push([end,start]);
   end=Math.max(end,stop);
 }
 if(end<hi)gaps.push([end,hi]);
 return <div aria-label="Recording timeline">
   <p>Evidence window · {time(media.start_at,tz)} – {time(media.end_at,tz)}</p>
   <p>{ready.length} ready · {media.clips.length} requests. {ready.length===0?"No current recording confirmed.":hi===lo?"Check the recording at the event time.":gaps.length?"Some intervals have no ready recording.":"Ready segments span this window."} Request times can overlap. Each file is checked when opened.</p>
   {!!ready.length&&!!gaps.length&&<details><summary>Intervals without ready footage ({gaps.length})</summary>
     <ul>{gaps.map(([a,b])=><li key={a}>{time(new Date(a).toISOString(),tz)} – {time(new Date(b).toISOString(),tz)}</li>)}</ul>
   </details>}
 </div>;
}
function Footage({clip,tz}){
 const [player,setPlayer]=useState(null),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
 const [token]=useState(()=>({live:true}));
 const [expired,expire]=useState(false),[unsupported,unsupportedVideo]=useState(false);
 const until=Date.parse(clip.expires_at);
 useEffect(()=>{
   token.live=true;
   let timer;
   function dispose(){
     token.live=false;
     if(token.url){URL.revokeObjectURL(token.url);token.url=null}
   }
   function check(){
     if(clip.status!=="ready")return;
     const remaining=until-Date.now();
     if(!(remaining>0)){dispose();expire(true);setPlayer(null);return}
     timer=setTimeout(check,Math.min(2147483647,remaining));
   }
   check();
   return()=>{clearTimeout(timer);dispose()};
 },[token,until,clip.status]);
 async function prepare(){
   if(busy||!(until>Date.now()))return;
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
     if(!token.live||until<=Date.now())return;
     token.url=URL.createObjectURL(blob);setPlayer(token.url);
   }catch{if(token.live)setFailed(true)}finally{if(token.live)setBusy(false)}
 }
 const playable=["video/mp4","video/webm","video/ogg"].includes(clip.content_type);
 return <div style={{paddingBlock:12}}>
   <strong>Recorder footage</strong> · {Date.parse(clip.start_at)<Date.parse(clip.end_at)?time(clip.start_at,tz)+" – "+time(clip.end_at,tz):"Recording time unconfirmed"}
   {expired?<p>The temporary copy expired or its expiry could not be verified. Refresh evidence to check current availability.</p>:clip.status!=="ready"?<p>{{expired:"The temporary copy expired.",failed:"The recorder could not supply this segment.",unsupported:"Footage is unsupported on this recorder.",pending:"Requested. Check again shortly.",processing:"Retrieving this segment."}[clip.status]||"Footage unavailable."} Check the saved recordings with the site administrator.</p>:player?<div>
     {unsupported&&<p role="alert">This browser cannot play the recording. Download the verified copy and open it in the recorder’s player.</p>}
     {playable&&!unsupported&&<video onError={()=>unsupportedVideo(true)} controls playsInline preload="metadata" style={{maxWidth:"100%"}} src={player}/>}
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
     if(!r?.image_b64||r.restricted||r.site_id!==media.site_id||String(r.incident_id)!==String(media.incident_id)||r.camera_id!==media.camera_id||r.recorder_id!==media.recorder_id||r.event_id!==frame.event_id||r.at!==frame.at||r.type!==frame.type||!["image/jpeg","image/png","image/webp"].includes(r.type))throw Error();
     if(r.source!=null&&r.source!==frame.source)throw Error();
     const src=await imageSource(r.type,r.image_b64);
     if(active)setImage(src);
   }catch{if(active)fail(true)}})();
   return()=>{active=false};
 },[frame,media,attempt]);
 return <figure style={{margin:"12px 0"}}>
   <figcaption>{sources[frame.source]} · {time(frame.at,tz)} · Channel {media.channel??"unknown"}</figcaption>
   {failed?<p role="alert">This image could not be verified or is no longer retained. <button onClick={()=>retry(n=>n+1)}>Retry image</button></p>:image?<ZoomImage className={styles.evidenceImg} src={image} alt={"Incident image at "+time(frame.at,tz)}/>:<p role="status">Loading saved image…</p>}
 </figure>;
}
function SavedStill({row,tz}){
 const [attempt,retry]=useState(0),[src,set]=useState("");
 const expired=Date.parse(row.expires_at)<=Date.now()||row.status==="expired";
 const ready=!expired&&row.status==="ready"&&row.has_image&&Number.isFinite(Date.parse(row.expires_at));
 useEffect(()=>{
   if(!ready)return;
   let active=true;set("");
   const timer=setTimeout(()=>{active=false;set("expired")},Math.min(2147483647,Date.parse(row.expires_at)-Date.now()));
   (async()=>{try{
     const r=await read("wl_operations_incident_still_image",{p_still_id:row.id});
     if(!r?.image_b64||r.status!=="ready"||!row.sha256||r.sha256!==row.sha256||r.captured_at!==row.captured_at||
       !["image/jpeg","image/png","image/webp"].includes(r.content_type)||await digestHex(new Blob([decodeB64(r.image_b64)]))!==row.sha256)throw Error();
     const image=await imageSource(r.content_type,r.image_b64);
     if(active&&Date.parse(row.expires_at)>Date.now())set(image);
   }catch{if(active)set("failed")}})();
   return()=>{active=false;clearTimeout(timer)};
 },[attempt,ready,row]);
 if(expired||src==="expired")return <p>This saved image expired. Ask the site administrator about recordings from this time.</p>;
 if(!ready)return <p>{["pending","processing","claimed","requested"].includes(row.status)?"Image requested. Check again shortly.":"Image unavailable. Check camera access with the site administrator."}</p>;
 return <figure style={{margin:"12px 0"}}><figcaption>Incident camera · {time(row.captured_at,tz)}</figcaption>
   {!src?<p role="status">Loading saved image…</p>:src==="failed"?<p role="alert">Image unavailable or incomplete. <button onClick={()=>retry(n=>n+1)}>Retry image</button></p>:<ZoomImage className={styles.evidenceImg} src={src} alt="Camera view for this incident"/>}
 </figure>;
}
export default function IncidentMedia({site,id,camera,tz,stills}){
 const [media,set]=useState(null),[index,choose]=useState(0),[attempt,retry]=useState(0);
 useEffect(()=>{
   let active=true,timer;set(null);choose(0);
   (async()=>{try{
     let r;
     for(let pass=0;pass<3;pass++){
       r=await read("wl_incident_media",{p_site:site,p_incident:id});
       if(!active)return;
       if(!r||r.restricted||r.site_id!==site||String(r.incident_id)!==String(id)||!camera||r.camera_id!==camera||
          !Array.isArray(r.frames)||!Array.isArray(r.clips)||r.frames.length||r.clips.length||!r.events||
          !(Date.parse(r.end_at)>Date.now()-120000)||pass===2)break;
       await new Promise(resolve=>{timer=setTimeout(resolve,1200*(pass+1))});
       if(!active)return;
     }
     if(!active)return;
     if(r?.site_id!==site||String(r.incident_id)!==String(id)||(!r.restricted&&camera&&r.camera_id!==camera)||!Array.isArray(r.frames)||!Array.isArray(r.clips)||
       (!r.restricted&&(!camera||!r.recorder_id||!(Date.parse(r.end_at)>=Date.parse(r.start_at))))||
       r.frames.some(f=>!f.event_id||!Object.hasOwn(sources,f.source))||
       new Set(r.frames.map(f=>f.event_id)).size!==r.frames.length||r.clips.some(c=>!c.request_id)||new Set(r.clips.map(c=>c.request_id)).size!==r.clips.length)throw Error();
     const lo=Date.parse(r.start_at),hi=Date.parse(r.end_at);
     const frames=r.frames.filter(f=>matchesScope(f,r)&&typeof f.at==="string"&&Date.parse(f.at)>=lo&&Date.parse(f.at)<=hi&&
       ["image/png","image/jpeg","image/webp"].includes(f.type)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
     const clips=r.clips.filter(c=>matchesScope(c,r)&&(c.status!=="ready"||(
       typeof c.start_at==="string"&&typeof c.end_at==="string"&&Date.parse(c.start_at)<Date.parse(c.end_at)&&
       Date.parse(c.end_at)>=lo&&Date.parse(c.start_at)<=hi&&
       Number.isFinite(Date.parse(c.expires_at))&&Number.isSafeInteger(c.chunks)&&c.chunks>0&&c.chunks<=4096&&
       Number.isSafeInteger(c.bytes)&&c.bytes>0&&/^[0-9a-f]{64}$/.test(c.sha256))));
     set({...r,frames,clips,hidden:r.frames.length-frames.length+r.clips.length-clips.length});
   }catch{if(active)set({failed:true})}})();
   return()=>{active=false;clearTimeout(timer)};
 },[site,id,camera,attempt]);
 if(!media)return <p role="status">Checking saved evidence…</p>;
 const button=<button type="button" className="ow-btn quiet small" onClick={()=>retry(n=>n+1)}>Refresh evidence</button>;
 if(media.failed)return <p role="alert">Evidence could not be verified for this incident. Check capture times and camera mapping. {button}</p>;
 if(media.restricted)return <p>Camera evidence is restricted or its recorder mapping is unconfirmed. Ask the site owner to check access.</p>;
 const {frames,clips}=media;
 const saved=(Array.isArray(stills)?stills:[]).filter(s=>matchesScope(s,media)&&s.camera_id===media.camera_id&&s.id&&(s.status!=="ready"||
   Date.parse(s.captured_at)>=Date.parse(media.start_at)&&Date.parse(s.captured_at)<=Date.parse(media.end_at)&&
   !frames.some(f=>f.at===s.captured_at)));
 return <>
   {!clips.length&&<p>Evidence window · {time(media.start_at,tz)} – {time(media.end_at,tz)}</p>}
   {frames.length>0&&frames.every(f=>f.source==="live_after_event")&&<p role="status">These images were saved after the alert. They may miss what triggered it. Check the original recording for the start of the incident.</p>}
   {!!frames.length&&frames.some(f=>f.source==="live_after_event")&&frames.some(f=>f.source!=="live_after_event")&&<p>Use the time and source on each image to distinguish recorded footage from a later view.</p>}
   {media.hidden>0&&<p role="alert">Check capture times and file details. Hidden items that could not be verified for this window · {media.hidden}. Ask the site administrator to check the original recording.</p>}
   {frames.length>0?<><p>{frames.length} shown{Number.isSafeInteger(frames[0].total)&&frames[0].total>=frames.length?" of "+frames[0].total+" saved images":""}{Number.isSafeInteger(media.events)?" · "+media.events+" linked events":""}</p>
     <Frame key={frames[index].event_id} media={media} frame={frames[index]} tz={tz}/>
     {frames.length>1&&<nav aria-label="Incident timeline" style={{display:"flex",gap:6,flexWrap:"wrap"}}>
       {frames.map((f,n)=><button type="button" key={f.event_id} aria-pressed={index===n} className={"ow-btn small"+(index===n?"":" quiet")} onClick={()=>choose(n)}>{n===0?"First image":n===frames.length-1?"Last image":"+"+Math.round((Date.parse(f.at)-Date.parse(frames[0].at))/1000)+"s"} · {n+1}</button>)}
     </nav>}</>:!saved.length&&<p>No eligible saved image is available. Check the camera mapping, access and retention for this time.</p>}
   {Array.isArray(stills)&&stills.some(s=>s?.camera_id===media.camera_id&&s.status==="ready"&&!Number.isFinite(Date.parse(s.captured_at)))&&<p>A saved image has no verified capture time. It cannot be shown as incident evidence.</p>}
   {saved.map(row=><SavedStill key={row.id} row={row} tz={tz}/>)}
   {clips.length>0&&<RecordingWindow media={media} tz={tz}/>}
   {clips.map(c=><Footage key={c.request_id} clip={c} tz={tz}/>)}
   {!clips.length&&!media.hidden&&<p>No matching recording is attached. This does not confirm whether the recorder saved footage. Ask the site administrator to check recordings for this time.</p>}
   {button}
 </>;
}
