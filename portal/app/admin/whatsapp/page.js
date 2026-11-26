"use client";
// Admin > WhatsApp (0227): link the WatchLog WhatsApp number. The QR code refreshes itself until the
// phone links, so whoever holds the phone can scan whenever they are ready.

import {useCallback,useEffect,useRef,useState} from "react";
import {supabase,say} from "../../../lib/supabase";
import {AdminNav,requirePlatformAdmin,canOperate} from "../admin-shell";
import styles from "../admin.module.css";

const STATES={
  open:["Connected","WhatsApp is linked. Daily reports can be sent from this number once report sending is switched on."],
  connecting:["Waiting for the phone","Scan the QR code, or enter the pairing code on the phone."],
  close:["Not linked","Show a QR code and scan it with the WatchLog phone."],
};
const QR_EVERY=20000, STATE_EVERY=5000;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// One call to the WhatsApp gateway: ask, then read the answer (it arrives within a second or two).
async function gateway(action,number){
  const sb=supabase();
  const q=await sb.rpc("wl_platform_whatsapp_request",{p_action:action,p_number:number||null});
  if(q.error)throw q.error;
  for(let i=0;i<30;i++){
    await sleep(i<5?400:800);
    const r=await sb.rpc("wl_platform_whatsapp_result",{p_request_id:q.data.request_id});
    if(r.error)throw r.error;
    if(r.data&&r.data.ready)return{...r.data,instance:q.data.instance};
  }
  return{ready:false,error:"The WhatsApp gateway did not answer in time"};
}

export default function AdminWhatsApp(){
  const[admin,setAdmin]=useState(null);
  const[state,setState]=useState(null);
  const[instance,setInstance]=useState("");
  const[qr,setQr]=useState(null);
  const[qrAt,setQrAt]=useState(null);
  const[showing,setShowing]=useState(false);
  const[number,setNumber]=useState("0333-2155834");
  const[code,setCode]=useState("");
  const[busy,setBusy]=useState("");
  const[error,setError]=useState("");
  const live=useRef(true);

  const checkState=useCallback(async()=>{
    try{const r=await gateway("state");if(!live.current)return;
      if(r.error)setError(r.error);else{setState(r.state||"close");setInstance(r.instance||"");setError("")}
    }catch(e){if(live.current)setError(say(e))}
  },[]);

  const newQr=useCallback(async()=>{
    setBusy("qr");
    try{const r=await gateway("qr");if(!live.current)return;
      if(r.state==="open"){setState("open");setShowing(false);setQr(null)}
      else if(r.qr){setQr(r.qr);setQrAt(new Date());setState("connecting");setError("")}
      else setError(r.error||"No QR code came back. Try again.");
    }catch(e){if(live.current)setError(say(e))}
    finally{if(live.current)setBusy("")}
  },[]);

  async function pairingCode(){
    setBusy("pair");setCode("");
    try{const r=await gateway("pair",number);
      if(r.state==="open")setState("open");
      else if(r.pairing_code){setCode(r.pairing_code);setState("connecting");setError("")}
      else setError(r.error||"No pairing code came back. Try again.");
    }catch(e){setError(say(e))}
    finally{setBusy("")}
  }

  useEffect(()=>{live.current=true;(async()=>{const g=await requirePlatformAdmin();if(!g)return;setAdmin(g.admin);checkState()})();return()=>{live.current=false}},[checkState]);
  // While a QR code is showing: a fresh one every 20 s, the link state every 5 s, until the phone links.
  useEffect(()=>{
    if(!showing||state==="open")return;
    newQr();
    const a=setInterval(newQr,QR_EVERY),b=setInterval(checkState,STATE_EVERY);
    return()=>{clearInterval(a);clearInterval(b)};
  },[showing,state==="open",newQr,checkState]);// eslint-disable-line react-hooks/exhaustive-deps

  const can=canOperate(admin?.role);
  const [title,body]=error?["Status unavailable","Check the connection again."]:STATES[state]||["Checking…","Asking the WhatsApp gateway."];
  return <div className="ow ow-admin"><AdminNav active="WhatsApp" admin={admin}/><main id="main" className="ow-main">
    <div className={styles.head}><div><div className={styles.role}>Messaging</div><h1>WhatsApp</h1>
      <p>Link the WatchLog WhatsApp number that sends daily reports to customers.{instance?" Gateway instance: "+instance+".":""}</p></div></div>
    {error&&<div className="notice bad" role="alert">{error}</div>}
    <section className={styles.card} style={{marginBottom:18}}>
      <div className={styles.actions} style={{justifyContent:"space-between"}}>
        <div><h2>{title}</h2><p className="muted">{body}</p></div>
        <button className="ghost small" onClick={checkState} disabled={!!busy}>Check again</button>
      </div>
    </section>
    {state!=="open"&&can&&<section className={styles.card} style={{marginBottom:18}}>
      <h2>Scan a QR code</h2>
      <p className="muted">On the WatchLog phone: WhatsApp → Settings → Linked devices → Link a device, then point the phone at this screen. The code refreshes every 20 seconds, so it never expires while this page is open.</p>
      {!showing?<button onClick={()=>setShowing(true)} disabled={!!busy}>Show QR code</button>
        :<div style={{display:"grid",gap:10,justifyItems:"start",marginTop:10}}>
          {qr?<img src={qr} alt="WhatsApp link QR code" width={280} height={280} style={{background:"#fff",padding:10,borderRadius:8}}/>
            :<div className="muted" style={{width:280,height:280,display:"grid",placeItems:"center",border:"1px dashed var(--ow-line, #ccc)",borderRadius:8}}>Getting a QR code…</div>}
          <span className="muted" style={{fontSize:12.5}}>{qrAt?"Refreshed "+qrAt.toLocaleTimeString("en-PK",{hour:"numeric",minute:"2-digit",second:"2-digit"}):""}</span>
          <button className="ghost small" onClick={()=>{setShowing(false);setQr(null)}}>Stop</button>
        </div>}
    </section>}
    {state!=="open"&&can&&<section className={styles.card}>
      <h2>Or use a pairing code</h2>
      <p className="muted">When the phone is not near this screen: on the phone choose Link a device → Link with phone number instead, then get a code here and type it on the phone within a minute.</p>
      <div className={styles.toolbar} style={{gap:10,alignItems:"end"}}>
        <label>WatchLog phone number<input value={number} onChange={e=>setNumber(e.target.value)} inputMode="tel" autoComplete="off"/></label>
        <button onClick={pairingCode} disabled={!!busy}>{busy==="pair"?"Getting code…":"Get pairing code"}</button>
      </div>
      {code&&<p style={{fontSize:28,letterSpacing:4,fontWeight:700,margin:"14px 0 0",fontVariantNumeric:"tabular-nums"}}>{code.length===8?code.slice(0,4)+"-"+code.slice(4):code}</p>}
    </section>}
    {!can&&admin&&<p className="muted">Only platform owners and admins can link WhatsApp.</p>}
  </main></div>;
}
