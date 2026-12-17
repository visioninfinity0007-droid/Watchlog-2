"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import {requireTenant} from "../../shell";
import {rememberSite,selectedSiteId} from "../../site-context";
export default function useDelivery(){
 const [state,setState]=useState({email:"",siteId:"",sites:[],recipients:[],history:[],role:"viewer",error:"",historyError:"",loaded:false,historyLoaded:false});
 const seq=useRef(0);
 const load=useCallback(async(preferred)=>{
  const version=++seq.current;setState(s=>({...s,recipients:[],role:"viewer",siteId:"",loaded:false,error:"",historyError:"",history:[],historyLoaded:false}));
  try{
   const g=await requireTenant();if(!g||version!==seq.current)return;
   const sb=supabase(),[s,r,m]=await Promise.all([sb.rpc("wl_sites"),sb.rpc("wl_recipients"),sb.rpc("wl_my_role")]);
   if(version!==seq.current)return;
   if(s.error||r.error||m.error)throw s.error||r.error||m.error;
   if(!Array.isArray(s.data)||!Array.isArray(r.data))throw Error("Delivery settings unavailable.");
   const sites=s.data;
   if(preferred&&!sites.some(x=>String(x.id)===String(preferred)))throw Error("Requested site unavailable. Reload delivery settings.");
   if(!preferred&&new URLSearchParams(location.search).get("site")&&!sites.some(x=>String(x.id)===String(selectedSiteId())))throw Error("Requested site unavailable.");
   const id=sites.find(x=>String(x.id)===String(preferred||selectedSiteId()))?.id||sites[0]?.id||"";
   if(id){rememberSite(id,sites.find(x=>x.id===id)?.name||"");historyReplace(id);}
   setState({...stateBase(g.session.user.email,sites,r.data||[],m.data||"viewer",id),loaded:true});
   if(!id){setState(s=>({...s,historyLoaded:true}));return;}
   const h=await sb.rpc("wl_my_delivery_history_v2",{p_site_id:id,p_days:90});
   if(version!==seq.current)return;
   if(h.error||!Array.isArray(h.data?.items)||h.data.items.some(row=>!row?.id||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||(row.site_id&&row.site_id!==id))||h.data?.schema!=="delivery-history-v2"||String(h.data?.site_id)!==String(id)){
    setState(s=>({...s,historyLoaded:true,historyError:"Delivery history could not be verified."}));return;
   }
   setState(s=>({...s,history:h.data.items||[],timezone:h.data.timezone,historyLoaded:true}));
  }catch(e){if(version===seq.current)setState(s=>s.loaded&&s.siteId?{...s,historyError:"Delivery history could not be verified.",historyLoaded:true}:{...stateBase(s.email,[],[],"viewer",""),error:say(e),loaded:true,historyLoaded:true});}
 },[]);
 useEffect(()=>{void load();return()=>{seq.current++}},[load]);
 function choose(id){if(state.sites.some(x=>String(x.id)===String(id)))void load(id);}
 async function mutate(request){
  if(!state.loaded||!state.siteId||!["owner","admin"].includes(state.role))return false;
  const version=seq.current,id=state.siteId;
  try{
   const r=await request();
   if(version!==seq.current)return !r.error;
   if(r.error)throw r.error;
   await load(id);return true;
  }catch(e){if(version===seq.current)setState(s=>({...s,error:say(e)}));return false;}
 }
 function add(form){return mutate(()=>supabase().rpc("wl_add_recipient_v2",{p_whatsapp:form.channel==="email"?null:form.whatsapp||null,p_email:form.channel==="whatsapp"?null:form.email||null,p_channel:form.channel,p_name:form.name||null,p_site_id:form.site||null}))}
 function toggle(id,enabled){return mutate(()=>supabase().rpc("wl_set_recipient",{p_id:id,p_enabled:!enabled}))}
 function remove(id){return mutate(()=>supabase().rpc("wl_remove_recipient",{p_id:id}))}
 return {...state,recipients:state.recipients.filter(r=>!r.site_id||String(r.site_id)===String(state.siteId)),choose,add,toggle,remove,retryHistory:()=>load(state.siteId)};
}
function historyReplace(id){const q=new URLSearchParams(window.location.search);q.set("site",id);window.history.replaceState(null,"","/reports/delivery/?"+q)}
function stateBase(email,sites,recipients,role,siteId){return {email:email||"",sites,recipients,role,siteId,error:"",history:[],historyError:"",historyLoaded:false}}
