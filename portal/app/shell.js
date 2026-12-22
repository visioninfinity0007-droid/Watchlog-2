"use client";
import {useEffect,useMemo,useState} from "react";
import {FactoryNavigation,FactoryTasks} from "./factory-navigation";
import {factoryLink,factorySite} from "./factory-route.mjs";
import Mark from "./mark";
import {PortalIcon} from "./icons";
import {supabase} from "../lib/supabase";
import {siteDestination,rememberSite,selectedSiteId,selectedSiteName,withSite} from "./site-context";
import {MAIN_TABS,MORE_TABS,MORE_ACTIVE,ACTIVE_ROUTE} from "./nav-config";

function allowedSite(list,id){return Boolean(id)&&list.some(s=>String(s.id)===String(id))}
function siteState(s){
  if(s.online)return["Connected","ok"];
  if(s.setup_state==="ready")return["Needs attention","warn"];
  return["Setup required",""];
}

// Signal Ledger owner navigation: quiet ink foundation, site-aware, owner-first jobs, then More.
export function Nav({onFactory,factory,active,email,right,discovery,currentSiteId=""}){
  const[platform,setPlatform]=useState(null);
  const[ownSites,setSites]=useState([]);
  const sites=discovery?.sites??ownSites;
  const[conversations,setConversations]=useState([]);
  const[navReady,setNavReady]=useState(false);
  const[siteId,setSiteId]=useState(currentSiteId||"");
  const[role,setRole]=useState("viewer");
  const[systemOpen,setSystemOpen]=useState(["Control Room","Site Health","Archive","Site Control"].includes(active));
  const[settingsOpen,setSettingsOpen]=useState(["Settings","Business Profile","Team"].includes(active));
  const[navError,setNavError]=useState(false);
  const[mobileOpen,setMobileOpen]=useState(false);
  const[convId,setConvId]=useState("");
  useEffect(()=>{try{setConvId(new URLSearchParams(window.location.search).get("conversation")||"")}catch{}},[]);

  useEffect(()=>{let live=true;(async()=>{
    const sb=supabase();
    try{
      const[p,s,c,r]=await Promise.all([
        sb.rpc("wl_platform_me"),
        discovery?Promise.resolve({data:[]}):sb.rpc("wl_sites"),
        sb.rpc("wl_ai_conversations",{p_limit:12}),
        sb.rpc("wl_my_role")
      ]);
      if(!live)return;
      if(p.data?.role)setPlatform(p.data);
      if(!r.error)setRole(String(r.data||"viewer").toLowerCase());
      setConversations(c.data||[]);
      if(discovery)return;
      setNavError(Boolean(s.error)||!Array.isArray(s.data));const next=Array.isArray(s.data)?s.data:[];
      setSites(next);
      const requested=currentSiteId||selectedSiteId()||"";
      const preferred=allowedSite(next,requested)?requested:(next[0]?.id||"");
      setSiteId(preferred);
      if(preferred)rememberSite(preferred,next.find(x=>x.id===preferred)?.name||selectedSiteName());
    }catch{if(live)setNavError(true)}finally{
      if(live)setNavReady(true);
    }
  })();return()=>{live=false}},[]);

  useEffect(()=>{
    if(!sites.length)return;
    if(currentSiteId&&allowedSite(sites,currentSiteId)){
      if(currentSiteId!==siteId){setSiteId(currentSiteId);rememberSite(currentSiteId,sites.find(x=>x.id===currentSiteId)?.name||"")}
      return;
    }
    if(!allowedSite(sites,siteId)){
      const fallback=sites[0]?.id||"";
      setSiteId(fallback);
      if(fallback)rememberSite(fallback,sites[0]?.name||"");
    }
  },[currentSiteId,siteId,sites]);

  useEffect(()=>{
    if(!mobileOpen)return;
    const nav=document.getElementById("site-navigation"),trigger=document.querySelector('[aria-controls="site-navigation"]');
    const prior=document.body.style.overflow;
    document.body.style.overflow="hidden";
    nav?.querySelector(".ow-nav-close")?.focus();
    const resize=()=>{if(window.innerWidth>760)setMobileOpen(false)};
    const close=e=>{
      if(e.key==="Escape")setMobileOpen(false);
      if(e.key!=="Tab"||!nav)return;
      const links=Array.from(nav.querySelectorAll("a[href],button:not(:disabled)")).filter(x=>x.getClientRects().length);
      const limit=e.shiftKey?links[0]:links.at(-1);
      if(!nav.contains(document.activeElement)||document.activeElement===limit){
        e.preventDefault();(e.shiftKey?links.at(-1):links[0])?.focus();
      }
    };
    window.addEventListener("keydown",close);
    window.addEventListener("resize",resize);
    return()=>{window.removeEventListener("keydown",close);window.removeEventListener("resize",resize);document.body.style.overflow=prior;trigger?.focus()};
  },[mobileOpen]);

  const currentSite=useMemo(()=>sites.find(x=>x.id===siteId)||null,[sites,siteId]);
  const [profile,resolve]=useState(null);
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    if(factory||!currentSite||!navReady||location.pathname.startsWith("/admin/"))return;
    let live=true;
    (async()=>{
      try{
        const {data,error}=await supabase().rpc("wl_analytics_studio");
        if(error)throw error;
        if(live)resolve({id:siteId,site:factorySite(data,siteId),manager:data?.can_manage===true});
      }catch{if(live)resolve({id:siteId,error:true})}
    })();
    return()=>{live=false};
  },[factory?.id,siteId,!!currentSite,navReady,attempt]);
  const match=factory?.id===siteId?factory:profile?.id===siteId&&profile.site?profile:null;
  const waiting=(!navReady||discovery?.pending||currentSite&&!location.pathname.startsWith("/admin/")&&profile?.id!==siteId)&&!factory;
  const unavailable=!factory&&profile?.id===siteId&&profile?.error;
  const args=match&&currentSite?{site:currentSite,company:factory?.company,
    manager:!!factory||match.manager&&["owner","admin"].includes(role),path:location.pathname,
    search:factory?.date?"?"+new URLSearchParams({site:siteId,date:factory.date,shift:factory.shift||""}):location.search}:null;
  useEffect(()=>{onFactory?.(args?.site.id||null)},[args?.site.id,onFactory]);
  const factoryMenu=args?<FactoryNavigation {...args}/>:waiting?<div className="ow-nav-skel" aria-label="Loading navigation"/>:
    unavailable?<button className="ow-btn" onClick={()=>{resolve(null);retry(n=>n+1)}}>Reload navigation</button>:null;
  const factoryShortcuts=args?<FactoryNavigation {...args} compact/>:null;
  const homeLink=args?factoryLink("/home/",siteId,args.path,args.search):withSite("/home/",siteId);
  const route=ACTIVE_ROUTE[active]||"/home/";
  function choose(id,name){setSiteId(id);rememberSite(id,name);setMobileOpen(false)}
  async function signOut(){await supabase().auth.signOut();location.replace("/login/")}

  return <>
    {args&&<FactoryTasks {...args}/> }
    <div className="ow-topbar">
      <a href={homeLink} aria-label="WatchLog Home"><Mark size={20}/><b>WatchLog</b></a>
      <span>{currentSite?.name||""}</span>{!factoryMenu&&<a className="ow-mobile-attention" aria-label="Safety and security" href={withSite("/notifications/",siteId)}><PortalIcon name="Attention"/></a>}
    </div>
    {mobileOpen&&<button type="button" className="ow-scrim" onClick={()=>setMobileOpen(false)} aria-label="Close navigation"/>}
    <aside id="site-navigation" data-factory={args?"yes":undefined} className={"ow-nav"+(mobileOpen?" open":"")} aria-busy={!navReady||!!discovery?.pending} aria-label="WatchLog">
      <div className="ow-nav-top">
        <a href={homeLink} className="ow-nav-brand"><Mark size={20}/><span>WatchLog</span></a>
        <button type="button" className="ow-nav-close" onClick={()=>setMobileOpen(false)} aria-label="Close WatchLog navigation">×</button>
      </div>

      {factoryMenu||<>
      <div className="ow-nav-label">{sites.length>1?"Sites":"Site"}</div>
      <div className="ow-nav-sites">
        {!navReady||discovery?.pending?<div className="ow-nav-skel" aria-hidden="true"/>:(discovery?.failed??navError)?<button type="button" className="ow-btn quiet" onClick={()=>location.reload()}>Retry loading sites</button>:sites.length?sites.map(s=>{
          const[label,state]=siteState(s);
          return <a key={s.id} href={withSite(route,s.id)} onClick={event=>{if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;event.preventDefault();choose(s.id,s.name);location.assign(siteDestination(route,s.id,location.search))}} aria-current={s.id===siteId?"true":undefined} className={"ow-nav-site"+(s.id===siteId?" active":"")}>
            <i className={"ow-dot "+state} aria-hidden="true"/>
            <span><b>{s.name}</b><small>{label}</small></span>
          </a>;
        }):<a className="ow-nav-site" href="/settings/"><i className="ow-dot" aria-hidden="true"/><span><b>Add your first site</b><small>Get started</small></span></a>}
      </div>

      <nav className="ow-nav-links" aria-label="WatchLog navigation">
        <div className="ow-nav-label">Business intelligence</div>
        {[...MAIN_TABS.filter(x=>["Home","Analytics"].includes(x[2])),
          ...(role==="owner"||role==="admin"?MORE_TABS.filter(x=>x[2]==="People"):[]),
          ...MAIN_TABS.filter(x=>x[2]==="Notifications"),
          ...MAIN_TABS.filter(x=>["Reports","WatchLog AI"].includes(x[2]))].map(([label,href,match])=><a key={href} href={withSite(href,siteId)} aria-current={active===match?"page":undefined} className={"ow-nav-link"+(active===match?" active":"")}><PortalIcon name={label}/><span>{match==="Home"?"Overview":match==="Analytics"?"Business Insights":match==="Notifications"?"Safety & Security":label}</span></a>)}
        <div className="ow-nav-label">Manage</div>
        <button type="button" className="ow-nav-more" onClick={()=>setSystemOpen(v=>!v)} aria-expanded={systemOpen} aria-controls="ow-system-list"><PortalIcon name="System Health"/><span>My System</span><b aria-hidden="true">{systemOpen?"−":"+"}</b></button>
        {systemOpen&&<div className="ow-nav-sub" id="ow-system-list">{MORE_TABS.filter(x=>["Control Room","Site Health","Archive"].includes(x[2])).map(([label,href,match])=><a key={href} href={withSite(href,siteId)} aria-current={active===match?"page":undefined} className={"ow-nav-link"+(active===match?" active":"")}><PortalIcon name={label}/><span>{label}</span></a>)}</div>}
        <button type="button" className="ow-nav-more" onClick={()=>setSettingsOpen(v=>!v)} aria-expanded={settingsOpen} aria-controls="ow-settings-list"><PortalIcon name="Account"/><span>Settings</span><b aria-hidden="true">{settingsOpen?"−":"+"}</b></button>
        {settingsOpen&&<div className="ow-nav-sub" id="ow-settings-list">{MORE_TABS.filter(x=>["Settings","Business Profile","Team"].includes(x[2])).map(([label,href,match])=><a key={href} href={withSite(href,siteId)} aria-current={active===match?"page":undefined} className={"ow-nav-link"+(active===match?" active":"")}><PortalIcon name={label}/><span>{label}</span></a>)}</div>}
        <a href={withSite("/setup/",siteId)} aria-current={active==="Setup"?"page":undefined} className={"ow-nav-link"+(active==="Setup"?" active":"")}><PortalIcon name="Setup"/><span>Help &amp; Support</span></a>
      </nav>

      </>}
      {active==="WatchLog AI"&&<>
        <div className="ow-nav-label">Recent conversations</div>
        <div className="ow-nav-recent">
          {!navReady?<div className="ow-nav-skel" aria-hidden="true"/>:conversations.slice(0,8).map(c=>{
            const title=c.title||"WatchLog conversation";
            const siteName=c.site_name||"Site conversation";
            const conversationSite=allowedSite(sites,c.site_id)?c.site_id:siteId;
            const isCurrent=Boolean(convId)&&String(c.id)===String(convId);
            return <a key={c.id} title={`${title} · ${siteName}`} aria-current={isCurrent?"page":undefined} href={`/ai/?site=${encodeURIComponent(conversationSite||"")}&conversation=${encodeURIComponent(c.id)}`} onClick={()=>conversationSite&&choose(conversationSite,c.site_name||"")} className={"ow-nav-convo"+(isCurrent?" active":"")}><span>{title}</span><small>{siteName}</small></a>;
          })}
          {navReady&&!conversations.length&&<div className="ow-nav-empty">Your recent conversations will appear here.</div>}
        </div>
      </>}

      <div className="ow-nav-foot">
        {right&&<div>{right}</div>}
        {email&&<div className="ow-nav-user" title={email}>{email}</div>}
        {platform&&<a href="/admin/">WatchLog Admin</a>}
        <button type="button" onClick={signOut}>Sign out</button>
      </div>
    </aside>
    <nav className="ow-bottom" aria-label="WatchLog mobile navigation">
      {factoryMenu?factoryShortcuts:<>
      <a href={homeLink} aria-current={active==="Home"?"page":undefined} className={active==="Home"?"active":""}><PortalIcon name="Home"/><span>Home</span></a>
      <a href={withSite("/analytics/",siteId)} aria-current={active==="Analytics"?"page":undefined} className={active==="Analytics"?"active":""}><PortalIcon name="Insights"/><span>Insights</span></a>
      <a href={withSite("/ai/",siteId)} aria-current={active==="WatchLog AI"?"page":undefined} className={active==="WatchLog AI"?"active":""}><PortalIcon name="Ask"/><span>Ask</span></a>
      <a href={withSite("/reports/?view=yesterday",siteId)} aria-current={active==="Reports"?"page":undefined} className={active==="Reports"?"active":""}><PortalIcon name="Reports"/><span>Reports</span></a>
      </>}
      <button type="button" aria-controls="site-navigation" aria-expanded={mobileOpen} className={MORE_ACTIVE.has(active)||["Notifications"].includes(active)?"active":""} onClick={()=>setMobileOpen(true)}><PortalIcon name="More"/><span>More</span></button>
    </nav>
  </>;
}

export const SETUP_STEPS=[["awaiting_agent","Waiting for setup"],["enrolled","WatchLog connected"],["recorder_connected","Camera system connected"],["cameras_discovered","Cameras ready"],["ready","Ready"]];
export function setupPill(state,online){const i=SETUP_STEPS.findIndex(([k])=>k===state),label=i>=0?SETUP_STEPS[i][1]:"Setup status unavailable";if(state==="ready")return[label,online?"s-ok":"s-warn"];if(state==="awaiting_agent")return[label,"s-unk"];return[label,"s-warn"]}
async function accountState(sb){const{data,error}=await sb.rpc("wl_my_account");if(!error)return data;if(/wl_my_account|schema cache|function/i.test(error.message||""))return undefined;throw error}
export async function requireTenant(){const sb=supabase();const{data:{session}}=await sb.auth.getSession();if(!session){location.replace("/login/");return null}try{const account=await accountState(sb);if(account?.account_status==="suspended"){location.replace("/account-suspended/");return null}if(account===null){location.replace("/onboarding/");return null}}catch{location.replace("/login/");return null}const{data:tenant,error}=await sb.rpc("wl_my_tenant");if(error||!tenant){location.replace("/onboarding/");return null}return{session,tenant}}
