"use client";
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {recorderStatus} from "./recorder-status.mjs";
import {supabase,say} from "../../lib/supabase";
import {rememberSite,selectedSiteId,withSite} from "../site-context";
export default function useSetupBase(){
 const [email,setEmail]=useState(""),[role,setRole]=useState("viewer"),[sites,setSites]=useState([]),[siteId,setSiteId]=useState(""),[state,setState]=useState({site:null,ctx:null,cameras:[]}),[error,setError]=useState("");
 const [resolved,setResolved]=useState(false);
 const selected=useRef(""),seq=useRef(0);
 const ctx=state.site===siteId?state.ctx:null,cameras=state.site===siteId?state.cameras:[];
 const loadSites=useCallback(async()=>{
  setResolved(false);setError("");
  try{
  const sb=supabase(),{data:{session}}=await sb.auth.getSession();
  if(!session){location.replace("/login/");return;}
  setEmail(session.user.email||"");
  const [s,r]=await Promise.all([sb.rpc("wl_sites"),sb.rpc("wl_my_role")]);
  if(s.error||r.error){setError(say(s.error||r.error));return;}
  if(!Array.isArray(s.data))throw Error("Sites could not be confirmed.");
  const list=s.data;setSites(list);setRole(r.data||"viewer");
  const requested=selected.current||selectedSiteId();
  const explicitSites=new URLSearchParams(location.search).getAll("site");
    if(explicitSites.length&&(explicitSites.length!==1||!explicitSites[0]||!list.some(s=>String(s.id)===String(requested))))throw Error("Requested site unavailable. Choose another site.");
  const next=list.find(x=>String(x.id)===String(requested))||list[0];
  const id=next?.id||"";selected.current=id;setSiteId(id);
  if(id)rememberSite(id,next.name||"");setResolved(true);
  }catch(e){setError(say(e))}
 },[]);
 const refresh=useCallback(async(id)=>{
  if(!id||id!==selected.current)return;
  const version=++seq.current;
  setError("");
  try{
   const r=await supabase().rpc("wl_ai_context",{p_site_id:id});
   if(version!==seq.current||selected.current!==id)return;
   if(r.error)throw r.error;
   const value=r.data;if(!value||!Array.isArray(value.cameras)||!Array.isArray(value.onboarding?.steps))throw Error("Site information unavailable.");
   if((value.site_id!=null&&value.site_id!==id)||(value.business_context?.site_id!=null&&value.business_context.site_id!==id)||
      new Set(value.cameras.map(c=>c?.id)).size!==value.cameras.length||
      (value.recorders!=null&&(!Array.isArray(value.recorders)||value.recorders.some(r=>!r?.id||(r.site_id!=null&&r.site_id!==id))||new Set(value.recorders.map(r=>r.id)).size!==value.recorders.length))||
      (value?.site?.id&&String(value.site.id)!==String(id))||(value?.onboarding?.site_id&&value.onboarding.site_id!==id)||value.cameras.some(c=>!c?.id||(c.site_id&&c.site_id!==id)))throw Error("The site context did not match this location.");
   setState({site:id,ctx:value,cameras:(value?.cameras||[]).map(c=>({...c,originalName:c.name||"",originalPurpose:c.purpose||"",originalMonitor:!!c.monitor,purpose:c.purpose||""}))});
  }catch(e){if(version===seq.current&&selected.current===id){setState({site:id,ctx:null,cameras:[]});setError(say(e));}}
 },[]);
 useEffect(()=>{loadSites();return()=>{seq.current++;selected.current="";}},[loadSites]);
 useEffect(()=>{if(siteId)refresh(siteId)},[siteId,refresh]);
 const steps=Array.isArray(ctx?.onboarding?.steps)?ctx.onboarding.steps:[];
 const stage=useMemo(()=>{
  if(!siteId)return 0;
  const mapped=steps.find(s=>s.key==="map_cameras")?.done===true,recommended=steps.find(s=>s.key==="recommendation")?.done===true,monitoring=steps.find(s=>s.key==="monitoring")?.done===true;
  const approved=steps.find(s=>s.key==="approval")?.done===true;
  if((approved||monitoring)&&ctx?.business_context?.captured&&mapped&&recommended)return 6;
  if(!ctx?.business_context?.captured)return 1;
  // Recorder camera_ids only includes monitored channels. A new recorder may have none.
  const discovered=ctx?.recorders?.length>1&&ctx.recorders.some(r=>r.id&&r.state==="healthy"&&ctx.cameras.some(c=>c.recorder_id===r.id));
  if(!ctx?.connectivity?.agent_online||(!recorderStatus(ctx).identified&&!discovered))return 2;
  if(!mapped)return 3;if(!recommended)return 4;return 5;
 },[siteId,ctx,steps]);
 function choose(id){
  if(id===selected.current)return;
  const next=sites.find(s=>String(s.id)===String(id));if(!next)return;
  selected.current=next.id;setResolved(true);seq.current++;setState({site:null,ctx:null,cameras:[]});setError("");setSiteId(next.id);rememberSite(next.id,next.name||"");history.replaceState(null,"",withSite("/setup/",next.id));
 }
 function setCameras(updater){if(selected.current!==siteId)return;setState(s=>s.site===siteId?{...s,cameras:typeof updater==="function"?updater(s.cameras):updater}:s)}
 function patch(id,p){setCameras(a=>a.map(c=>c.id===id?{...c,...p}:c))}
 return{resolved,email,role,canManage:role==="owner"||role==="admin",sites,siteId,site:sites.find(s=>s.id===siteId),ctx,cameras,setCameras,patch,error,setError:message=>{if(selected.current===siteId)setError(message)},stage,choose,refresh:()=>refresh(siteId),reloadSites:loadSites};
}
