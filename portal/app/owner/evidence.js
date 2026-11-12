"use client";
// Camera views next to the items they explain (2026-11-11).
// - EvidenceThumb: a small recorder view on an Attention row; it loads when the row scrolls into view.
// - ZoomImage / Lightbox: any camera view opens full size; Esc, the close button or a click outside closes it.
import {useEffect,useRef,useState} from "react";
import {supabase} from "../../lib/supabase";

const cache=new Map();
const asSrc=d=>d&&d.image_b64?"data:"+(d.content_type||"image/jpeg")+";base64,"+d.image_b64:null;

async function momentImage(id){
  const r=await supabase().rpc("wl_my_moment_view",{p_moment_id:id});
  return r.error?null:asSrc(r.data);
}
/** The first recorder view for an Attention item (security review moment or incident), or null. */
export function itemImage(item){
  if(!item||!item.id)return Promise.resolve(null);
  const key=item.kind+":"+item.id;
  if(cache.has(key))return cache.get(key);
  const job=(async()=>{
    try{
      if(item.kind==="review")return await momentImage(item.id);
      if(item.kind==="incident"){
        const r=await supabase().rpc("wl_my_incident_review",{p_incident_id:item.id});
        const m=(r.data&&r.data.moments||[]).find(x=>x.has_view);
        return m?await momentImage(m.id):null;
      }
    }catch{}
    return null;
  })();
  cache.set(key,job);
  return job;
}
export const hasEvidence=item=>item&&(item.kind==="review"||item.kind==="incident");

export function Lightbox({src,alt,caption,onClose}){
  const closeRef=useRef(null);
  useEffect(()=>{
    const prev=document.activeElement;
    closeRef.current&&closeRef.current.focus();
    const key=e=>{if(e.key==="Escape")onClose()};
    window.addEventListener("keydown",key);
    const overflow=document.body.style.overflow;document.body.style.overflow="hidden";
    return()=>{window.removeEventListener("keydown",key);document.body.style.overflow=overflow;prev&&prev.focus&&prev.focus()};
  },[onClose]);
  return <div className="ow-lightbox" role="dialog" aria-modal="true" aria-label={alt||"Camera view"} onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
    <figure>
      <img src={src} alt={alt||"Camera view"}/>
      {caption&&<figcaption>{caption}</figcaption>}
    </figure>
    <button type="button" ref={closeRef} className="ow-lightbox-close" onClick={onClose} aria-label="Close full-size view">Close</button>
  </div>;
}

/** A camera view that opens full size on click. */
export function ZoomImage({src,alt,caption,className,width=640,height=360,style}){
  const[open,setOpen]=useState(false);
  if(!src)return null;
  return <>
    <button type="button" className="ow-zoom" onClick={()=>setOpen(true)} aria-label={"Open full size: "+(alt||"camera view")}>
      <img width={width} height={height} className={className} src={src} alt={alt||"Camera view"} style={style}/>
    </button>
    {open&&<Lightbox src={src} alt={alt} caption={caption} onClose={()=>setOpen(false)}/>}
  </>;
}

/** Thumbnail for an Attention row. Renders nothing when the item has no recorder view. */
export function EvidenceThumb({item,caption}){
  const ref=useRef(null);
  const key=item?(item.kind+":"+item.id):"";
  const[state,setState]=useState(hasEvidence(item)?"idle":"none");
  const[src,setSrc]=useState(null);
  // 2026-11-12: the effect depends on the item only. It used to depend on its own loading state too, so
  // setting "loading" re-ran it, marked the first request stale and the view never appeared.
  useEffect(()=>{
    if(!hasEvidence(item)){setState("none");return}
    if(!ref.current)return;
    let live=true;
    const go=()=>{setState("loading");itemImage(item).then(s=>{if(!live)return;setSrc(s);setState(s?"ready":"none")})};
    if(typeof IntersectionObserver==="undefined"){go();return()=>{live=false}}
    const io=new IntersectionObserver(es=>{if(es.some(e=>e.isIntersecting)){io.disconnect();go()}},{rootMargin:"200px"});
    io.observe(ref.current);
    return()=>{live=false;io.disconnect()};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key]);
  if(state==="none")return null;
  return <div ref={ref} className="ow-thumb" aria-busy={state!=="ready"}>
    {state==="ready"?<ZoomImage src={src} alt={"Recorder view: "+(item.title||"this item")} caption={caption||item.title} width={320} height={180}/>
      :<span className="ow-thumb-wait">Loading recorder view…</span>}
  </div>;
}
