"use client";
import {useEffect,useState,useRef} from "react";
import {supabase,say} from "../../lib/supabase";
import {Section} from "../owner/ui";
import SetupChecks from "./setup-checks";
import s from "./customer.module.css";
const INSTALLER=process.env.NEXT_PUBLIC_INSTALLER_URL||"";

export default function ConnectSite({site,siteId,ctx,cameras,canManage,onRefresh,onMessage,onError}){
  const [busy,setBusy]=useState(true),[active,setActive]=useState(""),[problem,setProblem]=useState("");
  const expected=useRef(""),sequence=useRef(0);
  async function check(create=false){
    if(!canManage||!siteId||site?.id!==siteId||(create&&(busy||active||problem)))return;
    const n=++sequence.current;
    setBusy(true);setProblem("");setActive("");
    const valid=value=>typeof value==="string"&&/^WL-[A-F0-9]{4}-[A-F0-9]{4}$/.test(value);
    try{
      if(create){
        const {data,error}=await supabase().rpc("wl_issue_code",{p_site_id:siteId,p_days:14});
        if(n!==sequence.current)return;
        if(!error&&valid(data?.code))expected.current=data.code;
      }
      const {data,error}=await supabase().rpc("wl_sites");
      if(sequence.current!==n)return;
      const rows=Array.isArray(data)?data.filter(x=>x?.id===siteId):[];
      if(error||rows.length!==1)throw Error();
      const row=rows[0];
      if(row.has_open_code===false&&row.open_code==null){
        expected.current="";
        if(create)setProblem("Creation could not be confirmed. Check for an active code before trying again.");
        return;
      }
      if(!valid(row.open_code)||row.has_open_code===false)throw Error();
      if(expected.current&&row.open_code!==expected.current){
        expected.current="";
        setProblem("The active code changed. Check again before using the latest code.");
        return;
      }
      setActive(row.open_code);expected.current="";
    }catch{if(n===sequence.current)setProblem("Could not verify the active code for this site. Check again before installing.")}
    finally{if(n===sequence.current)setBusy(false)}
  }
  useEffect(()=>{check();return()=>{sequence.current++}},[siteId,canManage]);
  async function copy(v){try{await navigator.clipboard.writeText(v);onMessage("Setup code copied.")}catch{onError("Could not copy automatically. Select the code and copy it manually.")}}

  const online=ctx?.connectivity?.agent_online;
  const recorder=ctx?.recorder?.identified;const multiple=ctx?.recorders?.length>1;
  return <Section first className={s.card} title="Connect WatchLog to this site's cameras" note="Install WatchLog on a Windows computer at this location. Your camera-system sign-in stays at the site.">
    <ol className={s.tasks}>
      <li>
        <span className={s.taskNo} aria-hidden="true">1</span>
        <div className={s.taskMain}>
          <h3>Install WatchLog for Windows</h3>
          <p>Use a computer connected to the same local network as the camera system.</p>
        </div>
        <div className={s.taskAct}>
          {INSTALLER?<a className="ow-btn" href={INSTALLER}>Download WatchLog</a>:<span className={s.reason}>Download will appear here when the installer is published.</span>}
        </div>
      </li>
      <li>
        <span className={s.taskNo} aria-hidden="true">2</span>
        <div className={s.taskMain}>
          <h3>Enter the setup code</h3>
          {!canManage?<p>Ask an account owner or admin for a setup code.</p>:busy?<p role="status">Checking the code for this site…</p>:problem?<p role="alert">{problem}</p>:active?<><p><span className={s.code}>{active}</span></p><p>Use once at {site.name}. Keep this code private. If the installer rejects it, check again.</p></>:<p>No active code. A new code is valid for 14 days or until used.</p>}
        </div>
        <div className={`${s.taskAct} ${s.actionsInline}`}>
          {canManage&&!busy&&<>
            {active?<button type="button" className="ow-btn quiet" onClick={()=>copy(active)}>Copy code</button>:!problem&&<button type="button" className="ow-btn quiet" onClick={()=>check(true)}>Create setup code</button>}
            <button type="button" className="ow-btn quiet" onClick={()=>check()}>Check active code</button>
          </>}
        </div>
      </li>
    </ol>
    <div className="ow-label" style={{marginTop:20}}>Connection status</div>
    <SetupChecks items={[
      {label:"WatchLog connection",value:online?"Connected":"Waiting",tone:online?"ok":"unknown"},
      {label:"Camera system",value:multiple?"Check each recorder in System Health":recorder?([ctx.recorder.vendor,ctx.recorder.model].filter(Boolean).join(" ")||"Connected"):"Waiting",tone:recorder?"ok":"unknown"},
      {label:"Cameras found",value:cameras.length?String(cameras.length):"Waiting",tone:cameras.length?"ok":"unknown"}
    ]}/>
  </Section>;
}
