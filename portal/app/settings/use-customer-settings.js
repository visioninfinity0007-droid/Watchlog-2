"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {factoryLink} from "../factory-route.mjs";
import {requireTenant} from "../shell";
import {clearRememberedSite,rememberSite,selectedSiteId} from "../site-context";

const validSites=list=>Array.isArray(list)&&list.every(s=>s&&typeof s.id==="string"&&s.id&&typeof s.name==="string"&&s.name.trim())&&new Set(list.map(s=>s.id)).size===list.length;
export default function useCustomerSettings(){
  const locked=useRef(false);
  const [removed,setRemoved]=useState(null);
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const[sitesLoaded,setSitesLoaded]=useState(false);
  const[siteId,setSiteId]=useState("");
  const[error,setError]=useState("");
  const[role,setRole]=useState("viewer");
  const[privacy,setPrivacy]=useState({loaded:false,text:false,evidence:false});
  const[privacyBusy,setPrivacyBusy]=useState("");
  const[privacyNote,setPrivacyNote]=useState("");
  const[removing,setRemoving]=useState(false);
  const[reviewRequired,setReviewRequired]=useState(false);

  const loadSites=useCallback(async(preferred="",verifyRemoval=false)=>{
    const r=await supabase().rpc("wl_sites");
    if(r.error||!validSites(r.data)){setError(r.error?say(r.error):"Sites unavailable.");setSitesLoaded(false);if(verifyRemoval)throw Error();return []}
    const list=r.data||[];
    setSites(list);setSitesLoaded(true);
    if(verifyRemoval){setSiteId("");return list}
    const explicit=new URLSearchParams(location.search).getAll("site");
    if(!preferred&&explicit.length&&(explicit.length!==1||!explicit[0])){
      setSiteId("");setError("This link does not identify a single site. Choose a site to continue.");return list;
    }
    const requested=preferred||new URLSearchParams(location.search).get("site")||selectedSiteId()||"";
    const valid=list.some(s=>String(s.id)===String(requested));
    if(!valid&&!preferred&&new URLSearchParams(location.search).get("site")){setSiteId("");setError("Requested site unavailable. Choose a site to continue.");return list}
    const next=valid?requested:(list[0]?.id||"");
    setSiteId(next);
    if(next){
      const row=list.find(s=>String(s.id)===String(next));
      rememberSite(next,row?.name||"");
      const anchor=["#service-proposals","#operating-calendar"].includes(location.hash)?location.hash:"";
      history.replaceState(null,"",factoryLink("/settings/"+anchor,next,"",location.search));
    }else{
      clearRememberedSite();
      history.replaceState(null,"","/settings/");
    }
    return list;
  },[]);

  useEffect(()=>{(async()=>{
    const g=await requireTenant();
    if(!g)return;
    setEmail(g.session.user.email||"");
    const roleResult=await supabase().rpc("wl_my_role");
    if(!roleResult.error)setRole(roleResult.data||"viewer");
    await loadSites();
  })().catch(()=>setError("Account information unavailable."))},[loadSites]);

  useEffect(()=>{let live=true;(async()=>{
    if(!siteId){setPrivacy({loaded:false,text:false,evidence:false});return}
    setPrivacy({loaded:false,text:false,evidence:false});setPrivacyNote("");
    const r=await supabase().rpc("wl_ai_site_egress",{p_site_id:siteId});
    if(!live)return;
    if(r.error){setError(say(r.error));return}
    setPrivacy({loaded:true,text:!!r.data?.external_text_egress_allowed,evidence:!!r.data?.external_egress_allowed});
  })();return()=>{live=false}},[siteId]);

  function choose(id){
    if(locked.current||removing||privacyBusy||!sites.some(s=>s.id===id)||siteId===id)return;
    setRemoved(null);setError("");setPrivacy({loaded:false,text:false,evidence:false});
    setSiteId(id);
    rememberSite(id,sites.find(s=>s.id===id)?.name||"");
    history.replaceState(null,"",`/settings/?site=${encodeURIComponent(id)}`);
  }

  async function setPrivacyPermission(kind,allowed){
    if(!siteId||privacyBusy||(role!=="owner"&&role!=="admin"))return false;
    if(kind==="text"&&privacy.evidence&&!allowed){
      setPrivacyNote("Camera-evidence permission also includes written site information. Turn off camera-evidence processing first.");
      return false;
    }
    setPrivacyBusy(kind);setError("");setPrivacyNote("");
    const rpc=kind==="evidence"?"wl_ai_set_site_egress":"wl_ai_set_site_text_egress";
    const r=await Promise.resolve(supabase().rpc(rpc,{p_site_id:siteId,p_allowed:!!allowed})).catch(error=>({error}));
    if(r.error){setPrivacyBusy("");setError(say(r.error));return false}
    const refreshed=await Promise.resolve(supabase().rpc("wl_ai_site_egress",{p_site_id:siteId})).catch(error=>({error}));
    setPrivacyBusy("");
    if(refreshed.error){setError(say(refreshed.error));return false}
    if(refreshed.data?.[kind==="evidence"?"external_egress_allowed":"external_text_egress_allowed"]!==!!allowed){setError("Permission change could not be confirmed. Refresh this site before continuing.");return false}
    setPrivacy({loaded:true,text:!!refreshed.data?.external_text_egress_allowed,evidence:!!refreshed.data?.external_egress_allowed});
    setPrivacyNote(allowed?"Permission updated for this site.":"Permission turned off for this site.");
    return true;
  }

  async function removeSite(site){
    if(locked.current||reviewRequired||!sitesLoaded||!site?.id||site.id!==siteId||removing||privacyBusy||!["owner","admin"].includes(role)||!sites.some(s=>s.id===site.id&&s.name===site.name))return null;
    locked.current=true;setRemoving(true);setError("");setRemoved(null);
    try{
      const [account,inventory]=await Promise.all([supabase().rpc("wl_my_role"),supabase().rpc("wl_sites")]);
      const fresh=!inventory.error&&validSites(inventory.data)&&inventory.data.find(s=>s.id===site.id);
      const url=new URLSearchParams(location.search).getAll("site");
      if(account.error||account.data!==role||!fresh||url.length!==1||url[0]!==site.id||
        ["name","timezone","agents","cameras","monitored_cameras","setup_state"].some(k=>fresh[k]!==site[k]))throw Error();
    }catch{
      setReviewRequired(true);setRemoving(false);locked.current=false;
      setError("Site details or access could not be confirmed. Nothing was removed. Reload the site list and review the site again.");return null;
    }
    const r=await Promise.resolve(supabase().rpc("wl_remove_site",{
      p_site_id:site.id,
      p_confirm_name:site.name
    })).catch(error=>({error}));
    try{
      if(r.error||r.data?.ok!==true||r.data.site_id!==site.id||r.data.site_name!==site.name){
        setReviewRequired(true);setSiteId("");clearRememberedSite();
        setError("Removal could not be confirmed. Reload the site list and check the site ID before any further action.");return null;
      }
      clearRememberedSite();history.replaceState(null,"","/settings/");
      setSiteId("");setSites([]);setSitesLoaded(false);
      const remaining=await loadSites("",true);
      if(remaining.some(s=>s.id===site.id)){
        setReviewRequired(true);setError("The site still appears after removal. Reload and contact support before retrying.");return null;
      }
      if(sites.some(s=>s.id!==site.id&&!remaining.some(row=>row.id===s.id))){
        setReviewRequired(true);setError("The remaining sites changed. Reload Settings and confirm the removal with support.");return null;
      }
      setRemoved({id:site.id,name:site.name});return r.data;
    }catch{
      setReviewRequired(true);setError("The site list could not be confirmed. Reload Settings before continuing.");return null;
    }finally{locked.current=false;setRemoving(false)}
  }

  return{sitesLoaded,removed,
    email,sites,siteId,current:sites.find(s=>s.id===siteId),
    error,setError,role,canManage:role==="owner"||role==="admin",
    privacy,privacyBusy,privacyNote,setPrivacyPermission,
    choose,removeSite,removing,reviewRequired,reload:loadSites
  };
}
