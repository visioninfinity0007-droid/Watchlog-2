"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import {requireTenant} from "../../shell";
import {invalidCalendarLink,rememberSite,selectedSiteId} from "../../site-context";
function validRecipients(rows){
 return Array.isArray(rows)&&rows.every(r=>r?.id&&Object.hasOwn(r,"site_id")&&(r.site_id===null||typeof r.site_id==="string"&&r.site_id)&&
    ["whatsapp","email","both"].includes(r.channel)&&typeof r.enabled==="boolean")&&new Set(rows.map(r=>r.id)).size===rows.length;
}
export default function useDelivery(){
 const [state,setState]=useState({email:"",siteId:"",sites:[],recipients:[],history:[],role:"viewer",error:"",historyError:"",loaded:false,historyLoaded:false});
 const seq=useRef(0),writing=useRef(false);
 const [saving,setSaving]=useState(false);
 const load=useCallback(async(preferred)=>{
  const version=++seq.current;setState(s=>({...s,notice:"",unconfirmed:false,recipients:[],role:"viewer",siteId:"",loaded:false,error:"",historyError:"",history:[],historyLoaded:false}));
  try{
   const g=await requireTenant();if(!g||version!==seq.current)return;
   const query=new URLSearchParams(location.search);
   if(query.getAll("site").length>1||query.has("site")&&!query.get("site")||invalidCalendarLink(query)||
     query.getAll("view").length>1||query.has("view")&&!["daily","yesterday","week","monthly","executive"].includes(query.get("view"))||
     query.has("date")&&query.has("view")&&query.get("view")!=="yesterday")throw Error("Check the delivery link. Choose one site and report period.");
   const sb=supabase(),[s,r,m]=await Promise.all([sb.rpc("wl_sites"),sb.rpc("wl_recipients"),sb.rpc("wl_my_role")]);
   if(version!==seq.current)return;
   if(s.error||r.error||m.error)throw s.error||r.error||m.error;
   if(!Array.isArray(s.data)||s.data.some(x=>!x?.id)||new Set(s.data.map(x=>x.id)).size!==s.data.length||!validRecipients(r.data))throw Error("Delivery settings unavailable.");
   const sites=s.data;
   if(preferred&&!sites.some(x=>String(x.id)===String(preferred)))throw Error("Requested site unavailable. Reload delivery settings.");
   if(!preferred&&new URLSearchParams(location.search).get("site")&&!sites.some(x=>String(x.id)===String(selectedSiteId())))throw Error("Requested site unavailable.");
   const id=sites.find(x=>String(x.id)===String(preferred||selectedSiteId()))?.id||sites[0]?.id||"";
   if(id){rememberSite(id,sites.find(x=>x.id===id)?.name||"");historyReplace(id);}
   setState({...stateBase(g.session.user.email,sites,r.data||[],m.data||"viewer",id),loaded:true});
   if(!id){setState(s=>({...s,historyLoaded:true}));return;}
   const h=await sb.rpc("wl_my_delivery_history_v2",{p_site_id:id,p_days:90});
   if(version!==seq.current)return;
   if(h.error||!Array.isArray(h.data?.items)||new Set(h.data.items.map(row=>row?.id)).size!==h.data.items.length||h.data.items.some(row=>!row?.id||invalidCalendarLink(new URLSearchParams({date:row.date}))||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||(row.site_id&&row.site_id!==id))||h.data?.schema!=="delivery-history-v2"||String(h.data?.site_id)!==String(id)){
    setState(s=>({...s,historyLoaded:true,historyError:"Delivery history could not be verified."}));return;
   }
   setState(s=>({...s,history:h.data.items||[],timezone:h.data.timezone,historyLoaded:true}));
  }catch(e){if(version===seq.current)setState(s=>s.loaded&&s.siteId?{...s,historyError:"Delivery history could not be verified.",historyLoaded:true}:{...stateBase(s.email,[],[],"viewer",""),error:say(e),loaded:true,historyLoaded:true});}
 },[]);
 useEffect(()=>{void load();return()=>{seq.current++}},[load]);
 function choose(id){
  if(writing.current||id===state.siteId||!state.sites.some(x=>x.id===id))return;
  const q=new URLSearchParams({site:id,view:"yesterday"});
  window.history.replaceState(null,"","/reports/delivery/?"+q);
  void load(id);
 }
 const shown=state.recipients.filter(r=>r.site_id===null||r.site_id===state.siteId);
 async function mutate(request,verify){
  if(writing.current||!state.loaded||!state.siteId||!["owner","admin"].includes(state.role))return false;
  const version=seq.current;
  writing.current=true;setSaving(true);setState(s=>({...s,notice:"",error:""}));
  try{
   const response=await request();
   if(version!==seq.current)return false;
   const latest=await supabase().rpc("wl_recipients");
   if(version!==seq.current)return false;
   if(latest.error||!validRecipients(latest.data))throw Error();
   const duplicate=response.data?.ok===true&&response.data?.created===false;
   const notice=!response.error&&response.data?.ok===true&&verify(response.data,latest.data);
   setState(s=>({...s,recipients:latest.data,notice:notice||"",error:notice?"":duplicate?"No recipient added. Check existing recipients and paused channels.":"Recipient change unconfirmed. Check the refreshed list before trying again."}));
   return Boolean(notice);
  }catch{
   if(version===seq.current)setState(s=>({...s,error:"Recipient status unavailable. Reload delivery before retrying.",role:"viewer",recipients:[],unconfirmed:true}));
   return false;
  }finally{writing.current=false;setSaving(false)}
 }
 function add(form){
   if(!["email","whatsapp","both"].includes(form.channel)||form.site&&form.site!==state.siteId)return false;
   const scope=form.site||null,channels=form.channel==="both"?["email","whatsapp"]:[form.channel];
   return mutate(()=>supabase().rpc("wl_add_recipient_v2",{p_whatsapp:form.channel==="email"?null:form.whatsapp||null,p_email:form.channel==="whatsapp"?null:form.email||null,p_channel:form.channel,p_name:form.name||null,p_site_id:scope}),(receipt,rows)=>{
     const created=channels.filter(k=>receipt[k+"_id"]);
     if(receipt.created!==Boolean(created.length)||channels.some(k=>!Object.hasOwn(receipt,k+"_id")))return false;
     if(!created.length)return false;
     if(!created.every(k=>rows.some(row=>row.id===receipt[k+"_id"]&&row.channel===k&&row.site_id===scope&&row.enabled)))return false;
     return created.length===channels.length?"Recipient settings saved. Delivery is not confirmed.":"One channel added. Check the existing channel separately.";
   });
 }
 function change(id,remove,enabled){
   const row=shown.find(r=>r.id===id);
   if(!row||!remove&&row.enabled!==enabled)return false;
   if(!remove&&row.site_id===null&&!window.confirm((enabled?"Pause":"Resume")+" this recipient for every site on the account?"))return false;
   return mutate(()=>remove?supabase().rpc("wl_remove_recipient",{p_id:id}):supabase().rpc("wl_set_recipient",{p_id:id,p_enabled:!enabled}),(_,rows)=>{
     const current=rows.find(r=>r.id===id);
     if(remove)return !current&&"Recipient removed.";
     return current&&current.site_id===row.site_id&&current.channel===row.channel&&current.enabled===!enabled&&(enabled?"Recipient paused.":"Recipient resumed.");
   });
 }
 const toggle=(id,enabled)=>change(id,false,enabled),remove=id=>change(id,true);
 return {...state,saving,recipients:shown,choose,add,toggle,remove,retryHistory:()=>!writing.current&&load(state.siteId)};
}
function historyReplace(id){const q=new URLSearchParams(window.location.search);q.set("site",id);window.history.replaceState(null,"","/reports/delivery/?"+q)}
function stateBase(email,sites,recipients,role,siteId){return {email:email||"",sites,recipients,role,siteId,error:"",history:[],historyError:"",historyLoaded:false}}
