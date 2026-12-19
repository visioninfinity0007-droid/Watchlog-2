"use client";
import {reportNotice} from "../owner/report-notice.mjs";
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {rememberSite,selectedSiteId,withSite} from "../site-context";
import {OwnerPage,SiteSelect,Lead,Section,Row,RailSection,Stat,Summary,Empty,Loading,Notice} from "../owner/ui";
import {AttentionStrip,groupRepeats,itemKey} from "../owner/attention-panel";
import {siteDateTime,siteTime} from "../time";
import {EvidenceThumb} from "../owner/evidence";

function when(ts,timeZone){return ts?siteDateTime(ts,timeZone,"")+" · site time":""}
function level(v){return String(v||"info").toLowerCase()}
function severityLabel(v){
  const x=level(v);
  if(x==="critical")return "Urgent";
  if(x==="warning"||x==="attention")return "Attention";
  return "Update";
}
// 0207 audit: the review's own items are security items; an answered question says so.
function kindLabel(v){
  if(v==="health")return "Monitoring";
  if(v==="report")return "Report";
  if(v==="incident"||v==="review")return "Security";
  if(v==="answer")return "Ask WatchLog";
  if(v==="people")return "Staff";
  return "Update";
}
function category(v){
  if(v==="health")return "monitoring";
  if(v==="report")return "reports";
  if(v==="incident"||v==="review")return "security";
  if(v==="people")return "staff";
  return "other";
}
function actionLabel(item){
  if(item.kind==="report")return "Open report";
  if(item.kind==="health")return "Check monitoring";
  if(item.kind==="incident"||item.kind==="review")return "Review evidence";
  if(item.kind==="answer")return "Open answer";
  if(item.kind==="people")return "Open attendance";
  return "Open";
}
function rowTone(item){const x=level(item.severity);return x==="critical"?"bad":x==="warning"||x==="attention"?"warn":"info"}
// 0180: an empty recorder input (info health item) waits for the owner's answer, so it is reviewed too.
const needsAnswer=x=>x&&x.kind==="health"&&level(x.severity)==="info";
const isAttention=x=>["critical","warning","attention"].includes(level(x.severity))||needsAnswer(x);
const rank=x=>level(x.severity)==="critical"?0:isAttention(x)?1:2;

export default function CustomerNotifications(){
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const[siteId,setSiteId]=useState("");
  const[items,setItems]=useState([]);
  const[busy,setBusy]=useState(true);
  const[listReady,setListReady]=useState(false);
  const loadRevision=useRef(0);
  const[error,setError]=useState("");
  const[pinned,setPinned]=useState(null);
  const[openGroups,setOpenGroups]=useState({});
  const[filter,setFilter]=useState(()=>{try{const f=new URLSearchParams(location.search).get("filter");return ["security","monitoring","reports","staff"].includes(f)?f:"all"}catch{return "all"}});

  const load=useCallback(async(id)=>{
    const revision=++loadRevision.current;
    setBusy(true);setListReady(false);setItems([]);setPinned(null);setError("");
    const r=await Promise.resolve(supabase().rpc("wl_notifications",{p_site_id:id||null,p_limit:100})).catch(error=>({error}));
    if(revision!==loadRevision.current)return;
    setBusy(false);
    if(r.error){setError(say(r.error));return}
    if(!Array.isArray(r.data)||r.data.some(n=>!n||(n.site_id&&String(n.site_id)!==String(id)))){setError("Alert information could not be confirmed for this site.");return}
    setItems(r.data.map(reportNotice));setListReady(true);
  },[]);

  useEffect(()=>{(async()=>{
    const g=await requireTenant();if(!g)return;
    setEmail(g.session.user.email||"");
    const r=await supabase().rpc("wl_sites");
    if(r.error){setError(say(r.error));setBusy(false);return}
    const list=r.data;
    if(!Array.isArray(list)||list.some(s=>!s?.id)||new Set(list.map(s=>s.id)).size!==list.length){setError("Assigned sites could not be verified.");setBusy(false);return}
    setSites(list);
    const links=new URLSearchParams(location.search).getAll("site");
    if(links.length>1||links.length===1&&!links[0]){setError("Choose one site to review alerts.");setBusy(false);return}
    const requested=new URLSearchParams(location.search).get("site")||selectedSiteId()||list[0]?.id||"";
    if(new URLSearchParams(location.search).get("site")&&!list.some(s=>String(s.id)===String(requested))){setError("Requested site unavailable. Choose an assigned site.");setBusy(false);return}
    const id=list.some(x=>String(x.id)===String(requested))?requested:(list[0]?.id||"");
    setSiteId(id);
    if(id)rememberSite(id,list.find(x=>String(x.id)===String(id))?.name||"");
    if(!id){setBusy(false);setError("No site is available for alerts.");return}
    await load(id);
  })().catch(()=>{setBusy(false);setError("Could not load alerts.")})},[load]);

  async function choose(id){
    if(!id||!sites.some(s=>s.id===id))return;
    setSiteId(id);
    const row=sites.find(x=>String(x.id)===String(id));
    if(id)rememberSite(id,row?.name||"");
    setFilter("all");history.replaceState(null,"",id?"/notifications/?site="+encodeURIComponent(id):"/notifications/");
    await load(id);
  }
  function destination(item){
    if(!siteId||!item?.href||(item.site_id&&String(item.site_id)!==String(siteId)))return null;
    try{
      const dest=new URL(item.href,location.origin);
      const paths={incident:"/incidents",review:"/incidents",report:"/reports",people:"/people",answer:"/ai",health:"/site-health"};
      const single=key=>dest.searchParams.getAll(key).length===1&&dest.searchParams.get(key);
      if(dest.origin!==location.origin||single("site")!==String(siteId)||!item.id||dest.pathname.replace(/\/$/,"")!==paths[item.kind])return null;
      const field=item.kind==="incident"?"incident":item.kind==="review"?"moment":null;
      if(field&&(single(field)!==String(item.id)||dest.searchParams.has(field==="incident"?"moment":"incident")))return null;
      if(item.kind==="answer"&&!single("conversation"))return null;
      if(item.kind==="report"||item.kind==="people"){
        const date=single("date");
        if(!date||!/^\d{4}-\d{2}-\d{2}$/.test(date)||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date)return null;
        if(item.kind==="report"?single("view")!=="yesterday":single("tab")!=="today"||!String(item.id).startsWith(siteId+"|")||!String(item.id).endsWith("|"+date))return null;
      }
      dest.searchParams.set("site",siteId);
      if(dest.pathname.replace(/\/$/,"")==="/incidents")dest.searchParams.set("attention",filter);
      return dest;
    }catch{return null}
  }
  async function mark(item){
    if(!destination(item)){setError("This alert link is unavailable.");return false}
    if(item.read)return;
    const revision=loadRevision.current;
    const r=await Promise.resolve(supabase().rpc("wl_notification_mark_read",{p_source_kind:item.kind,p_source_id:String(item.id)})).catch(error=>({error}));
    if(revision!==loadRevision.current)return;
    if(r.error){setError(say(r.error));return}
    if(r.data?.ok!==true){setError("Read status could not be confirmed. Retry to check this alert.");return false}
    setError("");
    setItems(x=>x.map(n=>n.kind===item.kind&&String(n.id)===String(item.id)?{...n,read:true}:n));
    return true;
  }
  async function open(item){
    const revision=loadRevision.current;
    try{
      const dest=destination(item);if(!dest)throw Error();
      if(!item.read&&!await mark(item))return;
      if(revision!==loadRevision.current)return;
      location.href=dest.href;
    }catch{setError("This alert link is unavailable.")}
  }
  async function markAll(){
    if(!siteId||filter!=="all"||pinned||!listReady)return;
    if(items.some(x=>!x.read&&!destination(x))){setError("Some alert links could not be verified. Review alerts individually.");return}
    if(!confirm("Mark all alerts at "+(sites.find(s=>s.id===siteId)?.name||"this site")+" as read? This includes alerts outside this list, up to 90 days back. Incident status stays unchanged."))return;
    const revision=loadRevision.current;
    const r=await Promise.resolve(supabase().rpc("wl_notifications_mark_all_read",{p_site_id:siteId||null})).catch(error=>({error}));
    if(revision!==loadRevision.current)return;
    if(r.error){setError(say(r.error));return}
    if(r.data?.ok!==true||!Number.isSafeInteger(r.data.marked)||r.data.marked<0){setError("Read status could not be confirmed. Retry to reload alerts.");return}
    await load(siteId);
  }
  function pick(key){
    setFilter(key);setPinned(null);
    const q=new URLSearchParams(location.search);
    if(key==="all")q.delete("filter");else q.set("filter",key);
    history.replaceState(null,"","/notifications/?"+q.toString());
  }

  const unread=useMemo(()=>items.filter(x=>!x.read),[items]);
  const counts=useMemo(()=>({
    all:unread.length,
    security:unread.filter(x=>category(x.kind)==="security").length,
    monitoring:unread.filter(x=>category(x.kind)==="monitoring").length,
    reports:unread.filter(x=>category(x.kind)==="reports").length,
    staff:unread.filter(x=>category(x.kind)==="staff").length
  }),[unread]);
  const pinnedKeys=pinned?new Set(pinned.items.map(itemKey)):null;
  const inFilter=x=>(filter==="all"||category(x.kind)===filter)&&(!pinnedKeys||pinnedKeys.has(itemKey(x)));
  const queue=useMemo(()=>unread.filter(x=>isAttention(x)&&inFilter(x)).sort((a,b)=>rank(a)-rank(b)||new Date(b.created_at)-new Date(a.created_at)),[unread,filter,pinned]);
  const updates=useMemo(()=>unread.filter(x=>!isAttention(x)&&inFilter(x)),[unread,filter,pinned]);
  const earlier=useMemo(()=>items.filter(x=>x.read&&inFilter(x)),[items,filter,pinned]);
  const site=sites.find(x=>String(x.id)===String(siteId));
  const tz=site?.timezone;

  const filtered=unread.filter(inFilter),urgent=filtered.filter(x=>level(x.severity)==="critical"),attention=filtered.filter(isAttention);
  let leadTitle="No unread items in this attention list.";
  let leadBody="This is not confirmation of site safety or complete monitoring. Check System Health for coverage.";
  let leadTone="unknown";
  if(urgent.length){
    leadTitle=urgent.length+" urgent "+(urgent.length===1?"item needs":"items need")+" review";
    leadBody="Start with "+(urgent[0].title||"the urgent item")+".";
    leadTone="bad";
  }else if(attention.length){
    leadTitle=attention.length+" "+(attention.length===1?"item needs":"items need")+" your attention";
    leadBody="Start with "+([...attention].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at))[0].title||"the latest item")+".";
    leadTone="warn";
  }else if(filtered.length){
    leadTitle=filtered.length+" unread "+(filtered.length===1?"update":"updates");
    leadBody="Informational only. Nothing is marked urgent or attention.";
    leadTone="unknown";
  }

  const now=new Date();
  const dayAgo=new Date(now.getTime()-24*3600*1000);
  const recent=unread.filter(x=>x.created_at&&new Date(x.created_at)>=dayAgo);

  function ItemRow({item}){
    return <Row tone={rowTone(item)} title={item.title} body={item.body}
      meta={[kindLabel(item.kind)+(needsAnswer(item)?" · Your answer needed":isAttention(item)?" · "+severityLabel(item.severity):""),sites.length>1?item.site_name:null,when(item.created_at,tz)]}
      media={destination(item)&&<EvidenceThumb item={item} caption={item.title+" · "+when(item.created_at,tz)}/>}
      action={<><button type="button" className="ow-btn small quiet" onClick={()=>open(item)}>{actionLabel(item)}</button>{!item.read&&<button type="button" className="ow-linkbtn" onClick={()=>mark(item)}>Mark read</button>}</>}/>;
  }

  async function markGroup(list){const revision=loadRevision.current;for(const x of list){if(revision!==loadRevision.current)return;if(!x.read&&!await mark(x))return}}
  function GroupRow({group}){
    const list=group.items,top=list[0],n=list.length;
    if(n===1)return <ItemRow item={top}/>;
    const isOpen=!!openGroups[group.key];
    const oldest=list[n-1];
    return <div className="ow-group">
      <Row tone={rowTone(top)} title={<>{top.title}<span className="ow-count">{n} times</span></>} body={top.body}
        meta={[kindLabel(top.kind)+(needsAnswer(top)?" · Your answer needed":isAttention(top)?" · "+severityLabel(top.severity):""),sites.length>1?top.site_name:null,
          "Latest "+when(top.created_at,tz).replace(" · site time",""),"first "+siteDateTime(oldest.created_at,tz,"")+" · site time"]}
        media={destination(top)&&<EvidenceThumb item={top} caption={top.title+" · "+when(top.created_at,tz)}/>}
        action={<><button type="button" className="ow-btn small quiet" onClick={()=>open(top)}>{actionLabel(top)}</button>
          <button type="button" className="ow-linkbtn" aria-expanded={isOpen} onClick={()=>setOpenGroups(s=>({...s,[group.key]:!isOpen}))}>{isOpen?"Hide":"Show all "+n}</button>
          {list.some(x=>!x.read)&&<button type="button" className="ow-linkbtn" onClick={()=>markGroup(list)}>Mark all read</button>}</>}/>
      {isOpen&&<div className="ow-group-items">{list.map(item=><ItemRow key={itemKey(item)} item={item}/>)}</div>}
    </div>;
  }

  const rail=busy||!listReady?null:<>
    <RailSection label="Priority">
      <Stat label="Urgent" value={String(urgent.length)}/>
      <Stat label="Needs attention" value={String(attention.length)}/>
      <Stat label="Other updates" value={String(filtered.length-attention.length)}/>
    </RailSection>
    <RailSection label="By category">
      <Stat label="Security" value={String(counts.security)}/>
      <Stat label="Monitoring" value={String(counts.monitoring)}/>
      <Stat label="Staff" value={String(counts.staff)}/>
      <Stat label="Reports" value={String(counts.reports)}/>
    </RailSection>
    <RailSection label="Ask WatchLog">
      <div className="ow-ask">
        <a href={withSite("/ai/?prompt="+encodeURIComponent("What needs my attention right now, and what should I do first?"),siteId)}>What should I do first?</a>
        <a href={withSite("/ai/?prompt="+encodeURIComponent("Is anything in my attention list connected, or a repeat of an earlier issue?"),siteId)}>Are these items connected?</a>
      </div>
    </RailSection>
  </>;

  return <OwnerPage active="Notifications" email={email} siteId={siteId}
    kicker={["Attention",site?.name]}
    title="What needs your attention"
    actions={<><SiteSelect sites={sites} value={siteId} onChange={choose}/>{siteId&&listReady&&<a className="ow-btn quiet" href={withSite("/incidents/?queue=unresolved",siteId)}>Open and acknowledged incidents</a>}<button type="button" className="ow-btn quiet" onClick={markAll} disabled={busy||!siteId||filter!=="all"||!!pinned||!listReady||!unread.length}>Mark all read</button></>}
    rail={rail}
    summary={busy||!listReady?null:<Summary items={[{value:String(urgent.length),label:"Urgent"},{value:String(attention.length),label:"Needs attention"}]}/>}>
    {error&&<Notice tone="bad">{error} <button className="ow-btn quiet small" onClick={()=>siteId?load(siteId):location.reload()}>Retry</button></Notice>}
    {busy?<Loading label="Checking for updates"/>:!listReady?<Empty title="Attention information is unavailable.">Monitoring and security status cannot be confirmed from this list.</Empty>:<>
      {(filter!=="all"||pinned)&&<button className="ow-btn quiet small" onClick={()=>pick("all")}>Show all alerts</button>}
      <Lead tone={leadTone} title={leadTitle} body={(pinned?"Selected group":filter==="all"?"All categories":filter)+" · unread items among the latest 100 for this site. "+leadBody}/>
      <p className="ow-muted">The timeline covers 24 hours in site time. Repeated items may be grouped below. Marking an alert read does not close an incident.</p>
      <div className="ow-tabs" role="tablist" aria-label="Attention categories">
        {[["all","All"],["security","Security"],["staff","Staff"],["monitoring","Monitoring"],["reports","Reports"]].map(([key,name])=><button key={key} type="button" role="tab" aria-selected={filter===key} className="ow-tab" onClick={()=>pick(key)}>{name}<em>{counts[key]||0}</em></button>)}
      </div>
      {filter==="all"&&recent.some(isAttention)&&<div className="ow-att" style={{marginBottom:14}}><AttentionStrip items={recent.filter(isAttention)} now={now} tz={tz} pinnedKey={pinned&&pinned.key} onPick={setPinned}/></div>}
      {pinned&&<div className="ow-att-pinned" style={{marginBottom:12}}><span>Showing {pinned.items.length} {pinned.items.length===1?"item":"items"} from around {siteTime(pinned.at,tz)}</span><button type="button" className="ow-link" onClick={()=>setPinned(null)}>Show all</button></div>}

      <Section first title="Needs review" count={queue.length||null}>
        {queue.length?<div className="ow-rows">{groupRepeats(queue).map(g=><GroupRow key={g.key} group={g}/>)}</div>
          :<Empty title={filter==="all"?"No unread items requiring review in this list.":"No unread "+filter+" item requiring review in this list."}>Anything WatchLog cannot verify stays marked as not verified.</Empty>}
      </Section>

      {updates.length>0&&<Section title="Updates" count={updates.length}>
        <div className="ow-rows">{groupRepeats(updates).map(g=><GroupRow key={g.key} group={g}/>)}</div>
      </Section>}

      {earlier.length>0&&<details className="ow-details" style={{marginTop:18}}><summary>Earlier · {earlier.length} read</summary><div className="ow-rows">{earlier.slice(0,30).map(item=><ItemRow key={String(item.kind)+":"+String(item.id)} item={item}/>)}</div></details>}
    </>}
  </OwnerPage>;
}
