"use client";

import { useEffect, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import Mark from "../mark";

export default function Invite() {
  const [state, setState] = useState("working"); // working | ok | error | signin
  const [pending,setPending]=useState(null);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    (async () => {
      const params=new URLSearchParams(location.search);
      let token=params.get("token");
      if(!token&&params.get("resume")==="1"){try{token=sessionStorage.getItem("wl_invite")}catch{}}
      if (!token) { setState("error"); setMsg("Reopen the original invitation link or ask the account owner for a new invitation."); return; }
      const sb = supabase();
      const { data: { session } } = await sb.auth.getSession();
      try{sessionStorage.setItem("wl_invite",token)}catch{}
      if (!session) {
        setState("signin");
        return;
      }
      setPending({token,email:session.user.email});setState("review");
    })().catch(()=>{setState("error");setMsg("Could not check your session. Reopen the invitation and sign in again.")});
  }, []);

  async function accept(){
    if(state!=="review"||!pending)return;
    setState("working");
    try{
      const sb=supabase();
      const {data:auth}=await sb.auth.getSession();
      if(!pending.email||auth.session?.user?.email!==pending.email)throw Error();
      const { data, error } = await sb.rpc("wl_accept_invite", { p_token: pending.token });
      if (error) { setState("error"); setMsg(say(error)); return; }
      if (data?.ok!==true||!data.tenant_id||!data.role) { setState("error"); setMsg(data?.note || "That invitation is not valid."); return; }
      try { sessionStorage.removeItem("wl_invite"); } catch { /* ignore */ }
      setPending(null);setState("ok"); setMsg("You have joined the team.");
    }catch{setState("error");setMsg("Membership could not be confirmed. Check your account before trying again.")}
  }

  return (
    <div className="wl-auth">
      <header className="wl-auth-brand">
        <a className="wl-auth-logo" href="/"><Mark size={20} /><span>WatchLog</span></a>
        <div className="wl-auth-pitch">
          <p>Know what happened at your business without watching hours of CCTV.</p>
          <ul><li>What happened</li><li>What needs attention</li><li>What WatchLog can verify</li></ul>
        </div>
      </header>
      <main id="main" className="wl-auth-main">
        <div className="wl-auth-panel" aria-busy={state === "working"}>
          {state === "working" && <p className="wl-auth-status" role="status">Checking your invitation…</p>}
          {state==="review"&&pending&&<>
            <h1>Review team invitation</h1>
            <p>Signed in as <b>{pending.email}</b>. Join only if you expected this invitation for this email address. Team membership applies across the account.</p>
            <button type="button" className="wl-auth-btn" onClick={accept}>Join team</button>
            <a href="/login/">Sign in with a different email</a>
          </>}
          {state === "signin" && (
            <>
              <div className="wl-auth-head">
                <div className="wl-auth-kicker">Team invitation</div>
                <h1>Accept your invitation</h1>
                <p className="wl-auth-lede">Sign in (or create your account) with the email address the invitation
                  was sent to, then reopen the invitation link.</p>
              </div>
              <div className="wl-auth-actions"><a className="wl-auth-btn" href="/login/">Sign in</a></div>
              <div className="wl-auth-foot"><p>New here? <a href="/signup/">Create an account</a> with the invited email.</p></div>
            </>
          )}
          {state === "ok" && (
            <>
              <div className="wl-auth-head">
                <div className="wl-auth-kicker">Team invitation</div>
                <h1>You are in</h1>
              </div>
              <div className="wl-auth-note ok" role="status">{msg}</div>
              <div className="wl-auth-actions"><a className="wl-auth-btn" href="/home/">Open WatchLog</a></div>
            </>
          )}
          {state === "error" && (
            <>
              <div className="wl-auth-head">
                <div className="wl-auth-kicker">Team invitation</div>
                <h1>That did not work</h1>
              </div>
              <div className="wl-auth-note bad" role="alert">{msg}</div>
              <div className="wl-auth-actions"><a className="wl-auth-btn quiet" href="/home/">Go to WatchLog Home</a></div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
