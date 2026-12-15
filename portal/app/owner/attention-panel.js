"use client";
import {reportGroupKey} from "./report-notice.mjs";

// Home "Needs attention": one 24-hour strip and the list under it, linked both ways.
// - Working hours are a shaded band, so anything outside them stands out.
// - Items close in time merge into one marker with a count; colour = the most serious item,
//   always with its word (Urgent / Attention / Your answer needed) in the legend and the card.
// - Hover or focus a marker for a card; click pins it and narrows the list to those items.
// - Filter buttons drive both the strip and the list; hovering a row lights its marker.
// Nothing blinks or pulses (Design Standards: motion).
import {useMemo,useRef,useState} from "react";
import {EvidenceThumb} from "./evidence";

const LEVEL={critical:"bad",warning:"warn",attention:"warn",info:"info"};
export const LEVEL_WORD={bad:"Urgent",warn:"Attention",info:"Your answer needed"};
const RANK={bad:0,warn:1,info:2};
export function levelOf(x){return LEVEL[String((x&&x.severity)||"info").toLowerCase()]||"info"}
export function itemKey(x){return String(x&&x.kind)+":"+String(x&&x.id)}

function parts(ts,tz){
  const f=new Intl.DateTimeFormat("en-GB",{timeZone:tz||"Asia/Karachi",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const o={};for(const p of f.formatToParts(new Date(ts)))o[p.type]=p.value;
  return{day:o.year+"-"+o.month+"-"+o.day,hour:Number(o.hour),minute:Number(o.minute)};
}
export function clockLabel(ts,tz){
  try{return new Intl.DateTimeFormat("en-GB",{timeZone:tz||"Asia/Karachi",hour:"numeric",minute:"2-digit",hour12:true}).format(new Date(ts)).replace(/\s/g," ").toLowerCase()}
  catch{return ""}
}
/** "Today, 7:29 pm" · "Yesterday, 2:09 pm" · "7 Nov, 1:12 pm" — site time. */
export function whenLabel(ts,tz,now=new Date()){
  if(!ts)return "";
  try{
    const d=parts(ts,tz).day,today=parts(now,tz).day,yday=parts(new Date(now.getTime()-864e5),tz).day;
    const day=d===today?"Today":d===yday?"Yesterday":new Intl.DateTimeFormat("en-GB",{timeZone:tz||"Asia/Karachi",day:"numeric",month:"short"}).format(new Date(ts));
    return day+", "+clockLabel(ts,tz);
  }catch{return String(ts)}
}

/** The item's own title often carries the event time ("Armory Gate, 19:29"); then only the day
 *  is added, so the line never shows two different times. */
export function itemWhen(x,tz,now=new Date()){
  const full=whenLabel(x&&x.created_at,tz,now);
  return /\b\d{1,2}:\d{2}\b/.test(String((x&&x.title)||""))?full.split(",")[0]:full;
}

/** Items inside [from,to] merged when they are within gapMin of the previous one. */
export function clusterMarks(items,from,to,gapMin=25){
  const a=new Date(from).getTime(),b=new Date(to).getTime(),span=Math.max(1,b-a);
  const inside=(items||[]).filter(x=>{const t=new Date(x.created_at).getTime();return t>=a&&t<=b})
    .sort((p,q)=>new Date(p.created_at)-new Date(q.created_at));
  const groups=[];
  for(const x of inside){
    const t=new Date(x.created_at).getTime(),last=groups[groups.length-1];
    if(last&&t-last.end<=gapMin*60000){last.items.push(x);last.end=t}else groups.push({start:t,end:t,items:[x]});
  }
  return groups.map(g=>{
    const mid=(g.start+g.end)/2;
    const level=g.items.map(levelOf).sort((p,q)=>RANK[p]-RANK[q])[0];
    return{key:"m"+g.start,pos:Math.max(0,Math.min(100,((mid-a)/span)*100)),level,at:mid,items:[...g.items].reverse()};
  });
}
/** Site-time hour marks every `step` hours between from and to. */
export function hourTicks(from,to,tz,step=3){
  const a=new Date(from).getTime(),b=new Date(to).getTime(),out=[];
  let t=Math.ceil(a/36e5)*36e5;
  for(;t<b;t+=36e5){
    const p=parts(t,tz);
    if(p.minute===0&&p.hour%step===0)out.push({at:t,pos:((t-a)/(b-a))*100,
      label:new Intl.DateTimeFormat("en-GB",{timeZone:tz||"Asia/Karachi",hour:"numeric",hour12:true}).format(new Date(t)).replace(/\s/g," ").toLowerCase()});
  }
  return out.filter(k=>k.pos>4&&k.pos<92);
}
/** Working-hour bands (site time, 15-minute resolution) inside the window, as % of its width. */
export function workingBands(from,to,tz,open,close,days){
  if(!open||!close)return [];
  const toMin=s=>{const[h,m]=String(s).split(":").map(Number);return h*60+(m||0)};
  const o=toMin(open),c=toMin(close),a=new Date(from).getTime(),b=new Date(to).getTime(),bands=[];
  const wd=Array.isArray(days)&&days.length?days.map(Number):null;
  let cur=null;
  for(let t=a;t<=b;t+=9e5){
    const p=parts(t,tz),m=p.hour*60+p.minute;
    const dow=((new Date(p.day+"T00:00:00Z").getUTCDay()+6)%7)+1;
    const inHours=(c>o?(m>=o&&m<c):(m>=o||m<c))&&(!wd||wd.includes(dow));
    if(inHours&&!cur)cur={s:t};
    if(!inHours&&cur){bands.push({...cur,e:t});cur=null}
  }
  if(cur)bands.push({...cur,e:b});
  return bands.map(x=>({left:((x.s-a)/(b-a))*100,width:((x.e-x.s)/(b-a))*100}));
}

const FILTERS=[["all","All"],["bad","Urgent"],["warn","Attention"],["info","Your answer"]];

export default function AttentionPanel({items,now,tz,hours,describe,actionFor,hrefFor,viewAllHref}){
  const to=now||new Date(),from=new Date(to.getTime()-24*36e5);
  const[filter,setFilter]=useState("all");
  const[pinned,setPinned]=useState(null);
  const[hover,setHover]=useState(null);
  const[litRow,setLitRow]=useState(null);
  const[more,setMore]=useState(false);
  const stripRef=useRef(null);

  const counts=useMemo(()=>{const c={all:items.length,bad:0,warn:0,info:0};for(const x of items)c[levelOf(x)]++;return c},[items]);
  const shown=filter==="all"?items:items.filter(x=>levelOf(x)===filter);
  const marks=useMemo(()=>clusterMarks(shown,from,to),[shown,from.getTime(),to.getTime()]);
  const ticks=useMemo(()=>hourTicks(from,to,tz),[from.getTime(),to.getTime(),tz]);
  const bands=useMemo(()=>workingBands(from,to,tz,hours&&hours.open,hours&&hours.close,hours&&hours.days),[from.getTime(),to.getTime(),tz,hours]);
  const earlier=shown.filter(x=>new Date(x.created_at)<from).length;
  const pinMark=marks.find(m=>m.key===pinned)||null;
  const card=marks.find(m=>m.key===hover)||null;
  const pinnedKeys=pinMark?new Set(pinMark.items.map(itemKey)):null;
  const list=pinnedKeys?shown.filter(x=>pinnedKeys.has(itemKey(x))):shown;
  const visible=more||pinnedKeys?list.slice(0,10):list.slice(0,3);
  const markOf=k=>marks.find(m=>m.items.some(x=>itemKey(x)===k));
  const litMark=litRow?markOf(litRow):null;

  function choose(f){setFilter(f);setPinned(null);setMore(false)}
  function onStripKey(e){
    const btns=[...(stripRef.current?.querySelectorAll("button.ow-att-mark")||[])];
    const i=btns.indexOf(document.activeElement);
    if(e.key==="ArrowRight"||e.key==="ArrowLeft"){
      e.preventDefault();
      const n=btns[Math.max(0,Math.min(btns.length-1,(i<0?0:i)+(e.key==="ArrowRight"?1:-1)))];
      n&&n.focus();
    }
    if(e.key==="Escape"){setPinned(null);setHover(null)}
  }
  const cardSide=card?(card.pos>70?"left":card.pos<30?"right":"mid"):"mid";

  return <div className="ow-att">
    <div className="ow-att-filters" role="group" aria-label="Show">
      {FILTERS.filter(([k])=>k==="all"||counts[k]>0).map(([k,l])=>
        <button key={k} type="button" className={"ow-att-chip "+k+(filter===k?" on":"")} aria-pressed={filter===k} onClick={()=>choose(k)}>
          {k!=="all"&&<i aria-hidden="true"/>}{l}<b>{counts[k]}</b>
        </button>)}
    </div>

    <div className="ow-att-strip" ref={stripRef} onKeyDown={onStripKey} onMouseLeave={()=>setHover(null)}
      role="group" aria-label={"Last 24 hours, site time: "+marks.length+" moment"+(marks.length===1?"":"s")+" on the timeline"}>
      <div className="ow-att-track">
        {bands.map((b,i)=><span key={i} className="ow-att-band" style={{left:b.left+"%",width:b.width+"%"}}/>)}
        <span className="ow-att-axis"/>
        {ticks.map(k=><span key={k.at} className="ow-att-tick" style={{left:k.pos+"%"}}><em>{k.label}</em></span>)}
        <span className="ow-att-now" style={{left:"100%"}}><em>Now</em></span>
        {marks.map(m=>{
          const n=m.items.length,top=m.items[0];
          const label=n+" item"+(n===1?"":"s")+" · "+LEVEL_WORD[m.level]+" · "+clockLabel(m.at,tz)+": "+(top.title||"");
          return <button key={m.key} type="button" aria-label={label} aria-pressed={pinned===m.key}
            className={"ow-att-mark "+m.level+(n>1?" many":"")+(pinned===m.key?" pinned":"")+(litMark&&litMark.key===m.key?" lit":"")}
            style={{left:m.pos+"%"}}
            onMouseEnter={()=>setHover(m.key)} onFocus={()=>setHover(m.key)} onBlur={()=>setHover(null)}
            onClick={()=>{setPinned(pinned===m.key?null:m.key);setMore(false)}}>
            {n>1?n:""}
          </button>;
        })}
        {card&&<div className={"ow-att-card "+cardSide+(card.key===pinned?" pinned":"")} style={{left:card.pos+"%"}} role="status">
          <span className="ow-att-card-time">{whenLabel(card.at,tz,to)}{card.items.length>1?" · "+card.items.length+" items":""}</span>
          {card.items.slice(0,3).map(x=><span key={itemKey(x)} className="ow-att-card-row">
            <i className={levelOf(x)} aria-hidden="true"/><b>{x.title||"Item"}</b><small>{LEVEL_WORD[levelOf(x)]} · {clockLabel(x.created_at,tz)}</small>
          </span>)}
          {card.items.length>3&&<span className="ow-att-card-more">+{card.items.length-3} more in the list below</span>}
        </div>}
      </div>
      <div className="ow-att-foot">
        <span>Last 24 hours · site time</span>
        {bands.length>0&&<span className="ow-att-key-band">Working hours</span>}
        {earlier>0&&<span>{earlier} earlier {earlier===1?"item":"items"} in the list</span>}
      </div>
    </div>

    {pinMark&&<div className="ow-att-pinned">
      <span>Showing {pinMark.items.length} {pinMark.items.length===1?"item":"items"} from {whenLabel(pinMark.at,tz,to)}</span>
      <button type="button" className="ow-link" onClick={()=>setPinned(null)}>Show all</button>
    </div>}

    {visible.length?<div className="ow-rows">{visible.map(x=>{
      const lv=levelOf(x),k=itemKey(x),lit=litMark&&litMark.items.some(y=>itemKey(y)===k)||(card&&card.items.some(y=>itemKey(y)===k));
      return <article key={k} className={"ow-row ow-att-row"+(lit?" lit":"")} onMouseEnter={()=>setLitRow(k)} onMouseLeave={()=>setLitRow(null)}>
        <i className={"ow-row-tick "+(lv==="info"?"unknown":lv)} aria-hidden="true"/>
        <div className="ow-row-main">
          <h3>{x.title}</h3>
          {describe(x)&&<p>{describe(x)}</p>}
          <div className="ow-row-meta"><span className={"ow-att-word "+lv}>{LEVEL_WORD[lv]}</span><span>{itemWhen(x,tz,to)}</span></div>
          <EvidenceThumb item={x} caption={x.title+" · "+itemWhen(x,tz,to)}/>
        </div>
        <div className="ow-row-act"><a href={hrefFor(x)}>{actionFor(x)}</a></div>
      </article>;
    })}</div>:<p className="ow-muted" style={{fontSize:13,padding:"10px 0"}}>Nothing in this view.</p>}

    <div className="ow-att-more">
      {!pinnedKeys&&list.length>3&&<button type="button" className="ow-link" onClick={()=>setMore(!more)}>
        {more?"Show fewer":"Show "+(Math.min(list.length,10)-3)+" more"}
      </button>}
      {list.length>10&&<a href={viewAllHref}>View all {list.length}</a>}
    </div>
  </div>;
}

/** The same 24-hour strip on its own (Attention page). Clicking a marker calls onPick(items) or onPick(null) to clear. */
export function AttentionStrip({items,now,tz,hours,pinnedKey,onPick}){
  const to=now||new Date(),from=new Date(to.getTime()-24*36e5);
  const[hover,setHover]=useState(null);
  const marks=useMemo(()=>clusterMarks(items,from,to),[items,from.getTime(),to.getTime()]);
  const ticks=useMemo(()=>hourTicks(from,to,tz),[from.getTime(),to.getTime(),tz]);
  const bands=useMemo(()=>workingBands(from,to,tz,hours&&hours.open,hours&&hours.close,hours&&hours.days),[from.getTime(),to.getTime(),tz,hours]);
  const card=marks.find(m=>m.key===hover)||null;
  const side=card?(card.pos>70?"left":card.pos<30?"right":"mid"):"mid";
  return <div className="ow-att-strip" onMouseLeave={()=>setHover(null)} onKeyDown={e=>{if(e.key==="Escape"){setHover(null);onPick&&onPick(null)}}}
    role="group" aria-label={"Last 24 hours, site time: "+marks.length+" moment"+(marks.length===1?"":"s")+" on the timeline"}>
    <div className="ow-att-track">
      {bands.map((b,i)=><span key={i} className="ow-att-band" style={{left:b.left+"%",width:b.width+"%"}}/>)}
      <span className="ow-att-axis"/>
      {ticks.map(k=><span key={k.at} className="ow-att-tick" style={{left:k.pos+"%"}}><em>{k.label}</em></span>)}
      <span className="ow-att-now" style={{left:"100%"}}><em>Now</em></span>
      {marks.map(m=>{
        const n=m.items.length,top=m.items[0];
        return <button key={m.key} type="button" aria-pressed={pinnedKey===m.key}
          aria-label={n+" item"+(n===1?"":"s")+" · "+LEVEL_WORD[m.level]+" · "+clockLabel(m.at,tz)+": "+(top.title||"")}
          className={"ow-att-mark "+m.level+(n>1?" many":"")+(pinnedKey===m.key?" pinned":"")} style={{left:m.pos+"%"}}
          onMouseEnter={()=>setHover(m.key)} onFocus={()=>setHover(m.key)} onBlur={()=>setHover(null)}
          onClick={()=>onPick&&onPick(pinnedKey===m.key?null:{key:m.key,at:m.at,items:m.items})}>{n>1?n:""}</button>;
      })}
      {card&&<div className={"ow-att-card "+side} style={{left:card.pos+"%"}} role="status">
        <span className="ow-att-card-time">{whenLabel(card.at,tz,to)}{card.items.length>1?" · "+card.items.length+" items":""}</span>
        {card.items.slice(0,3).map(x=><span key={itemKey(x)} className="ow-att-card-row">
          <i className={levelOf(x)} aria-hidden="true"/><b>{x.title||"Item"}</b><small>{LEVEL_WORD[levelOf(x)]} · {clockLabel(x.created_at,tz)}</small>
        </span>)}
        {card.items.length>3&&<span className="ow-att-card-more">+{card.items.length-3} more in the list below</span>}
      </div>}
    </div>
    <div className="ow-att-foot">
      <span>Last 24 hours · site time</span>
      {bands.length>0&&<span className="ow-att-key-band">Working hours</span>}
      <span>Click a marker to show only those items</span>
    </div>
  </div>;
}

/** Items with the same kind, title and level, newest first, as groups: [{key, items:[newest..oldest]}]. */
export function groupRepeats(list){
  const map=new Map(),out=[];
  for(const x of list||[]){
    const k=reportGroupKey(x)||String(x.kind)+"|"+String(x.title||"").trim().toLowerCase()+"|"+levelOf(x);
    let g=map.get(k);
    if(!g){g={key:k,items:[]};map.set(k,g);out.push(g)}
    g.items.push(x);
  }
  for(const g of out)g.items.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  return out;
}
