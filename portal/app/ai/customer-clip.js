"use client";
// 0187: recorded video attached to a review answer. Fetched in chunks on demand, checked against
// its size and SHA-256, then played in place (H.264 MP4 from the clip finisher) or downloaded.
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";

function decodeB64(value){const raw=atob(value||"");const out=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);return out}
async function digestHex(blob){const digest=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());return Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,"0")).join("")}
function clock(v,tz){try{return new Date(v).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",second:"2-digit",...(tz?{timeZone:tz}:{})})}catch{return ""}}

export default function CustomerClip({clip,timezone,styles}){
  const [state,setState]=useState("idle"),[url,setUrl]=useState(""),[info,setInfo]=useState(null);
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url)},[url]);
  const label=`${clip.camera||"Camera"} · ${clock(clip.start_at,timezone)}–${clock(clip.end_at,timezone)}`;

  async function load(download){
    setState("loading");
    try{
      const s=await supabase().rpc("wl_my_clip",{p_request_id:clip.request_id});
      if(s.error||!s.data)throw new Error("unavailable");
      setInfo(s.data);
      if(s.data.status==="expired"){setState("expired");return}
      if(s.data.status!=="ready")throw new Error("unavailable");
      const parts=[];
      for(let seq=0;seq<Number(s.data.chunks||0);seq++){
        const r=await supabase().rpc("wl_incident_clip_chunk",{p_request_id:clip.request_id,p_sequence_no:seq});
        if(r.error||!r.data?.data_b64)throw new Error("incomplete");
        parts.push(decodeB64(r.data.data_b64));
      }
      const blob=new Blob(parts,{type:s.data.content_type||"video/mp4"});
      if(!parts.length||(Number(s.data.bytes||0)>0&&blob.size!==Number(s.data.bytes)))throw new Error("size");
      if(!s.data.sha256||await digestHex(blob)!==s.data.sha256)throw new Error("integrity");
      const u=URL.createObjectURL(blob);
      if(download||!s.data.playable){
        const a=document.createElement("a");a.href=u;a.download=`WatchLog-video-${String(clip.request_id).slice(0,8)}.${s.data.file_extension||"mp4"}`;
        document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),1000);
        setState(s.data.playable?"idle":"downloaded");return;
      }
      setUrl(u);setState("playing");
    }catch{setState("error")}
  }

  return <div className={styles.richCard}>
    <div className={styles.richTitle}>Recorded video</div>
    <div className={styles.muted}>{label}</div>
    {state==="playing"&&url
      ? <video className={styles.clipVideo} src={url} controls autoPlay muted playsInline/>
      : <div className={styles.clipActions}>
          <button type="button" className={styles.clipButton} disabled={state==="loading"} onClick={()=>load(false)}>
            {state==="loading"?"Preparing video…":"Play video"}</button>
          <button type="button" className={styles.clipLink} disabled={state==="loading"} onClick={()=>load(true)}>Download</button>
        </div>}
    {state==="expired"&&<div className={styles.muted}>This video is no longer kept. Ask again to see this moment.</div>}
    {state==="downloaded"&&<div className={styles.muted}>Downloaded. This video plays in the recorder's player or VLC.</div>}
    {state==="error"&&<div className={styles.muted}>WatchLog could not prepare this video. Please try again.</div>}
    {info?.expires_at&&state==="playing"&&<div className={styles.muted}>Kept until {new Date(info.expires_at).toLocaleDateString()}.</div>}
  </div>;
}
