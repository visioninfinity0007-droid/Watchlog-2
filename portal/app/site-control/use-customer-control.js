"use client";
import {useEffect,useState,useRef} from "react";import {supabase,say} from "../../lib/supabase";import {requireTenant} from "../shell";import {rememberSite,selectedSiteId} from "../site-context";
// Site Control data plane: capability diagnosis + business context + onboarding truth, all through the
// tenant-guarded RPCs. The diagnosis carries the Read -> Recommend -> Approve tiers, role-gated on the
// server (0079: read=all, recommend=owner/admin/manager, approve=owner/admin). No raw device command or
// credential ever crosses this boundary.
export default function useCustomerControl(){
  const[email,setEmail]=useState(""),[sites,setSites]=useState([]),[siteId,setSiteId]=useState(""),[data,setData]=useState(null),[context,setContext]=useState(null),[onboarding,setOnboarding]=useState(null),[error,setError]=useState(""),[note,setNote]=useState("");
  const [attempt,retryAttempt]=useState(0),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false);
  const version=useRef(0);
  function retry(){version.current++;setError("");setNote("");setData(null);setContext(null);setOnboarding(null);setLoading(true);setSaving(false);retryAttempt(n=>n+1)}
  function choose(id){
    if(!sites.some(s=>s.id===id)||id===siteId)return;
    history.replaceState(null,"","/site-control/?site="+encodeURIComponent(id));
    setSiteId(id);retry();
  }
  useEffect(()=>{
    const current=++version.current;
    (async()=>{
      try{
        const g=await requireTenant();if(!g||version.current!==current)return;
        setEmail(g.session.user.email||"");
        const sb=supabase(),r=await sb.rpc("wl_sites");
        if(version.current!==current)return;
        if(r.error||!Array.isArray(r.data))throw Error("Could not load your sites.");
        const list=r.data,requested=new URLSearchParams(location.search).get("site");
        setSites(list);
        const site=requested?list.find(s=>s.id===requested):list.find(s=>s.id===selectedSiteId())||list[0];
        setSiteId(site?.id||"");
        if(!site){if(requested)throw Error("This site is unavailable. Choose an assigned site.");return}
        rememberSite(site.id,site.name||"");
        const args={p_site_id:site.id};
        const [d,c,o]=await Promise.all([sb.rpc("wl_my_site_diagnosis",args),sb.rpc("wl_my_site_context",args),sb.rpc("wl_onboarding_status",args)]);
        if(version.current!==current)return;
        if(d.error||!d.data||[d,c,o].some(r=>r.data?.site_id&&r.data.site_id!==site.id))throw Error("Could not verify camera settings for this site.");
        setData(d.data);setContext(c.error?null:c.data);setOnboarding(o.error?null:o.data);
        if(c.error||o.error)setError("Some setup details could not be loaded.");
      }catch(e){if(version.current===current)setError(say(e))}
      finally{if(version.current===current)setLoading(false)}
    })();
    return()=>{version.current++};
  },[attempt]);
  async function saveSiteType(t){
    if(!siteId||saving||!data?.tiers?.recommend||!t)return;
    const current=version.current;setSaving(true);setNote("");
    try{
      const sb=supabase(),r=await sb.rpc("wl_upsert_site_context",{p_site_id:siteId,p_site_type:t});
      if(version.current!==current)return;
      if(r.error||r.data?.ok!==true||r.data.site_id!==siteId)throw Error("Could not confirm this site change.");
      const c=await sb.rpc("wl_my_site_context",{p_site_id:siteId});
      if(version.current!==current)return;
      if(c.error||c.data?.site_type!==t||(c.data.site_id&&c.data.site_id!==siteId))throw Error("Could not verify the saved site type.");
      setContext(c.data);setNote("Business context saved.");
    }catch(e){if(version.current===current)setError(say(e))}
    finally{if(version.current===current)setSaving(false)}
  }
  return{email,siteId,site:sites.find(s=>s.id===siteId),sites,data,context,onboarding,error,note,saveSiteType,saving,loading,retry,choose};
}
