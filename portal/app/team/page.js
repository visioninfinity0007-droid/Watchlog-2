"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { requireTenant } from "../shell";
import { selectedSiteId } from "../site-context";
import { OwnerPage, Section, Metrics, Status, Empty, Loading, Notice } from "../owner/ui";

const ROLES=["owner","admin","viewer"];
const ROLE_COPY={owner:["Owner","Full account control","Account, billing, team roles and all WatchLog settings"],admin:["Admin","Day-to-day management","Sites, insights, reports and team access"],viewer:["Viewer","Read-only access","Home, Attention, Insights, Reports and supporting evidence"]};
function roleName(r){return ROLE_COPY[r]?.[0]||String(r||"Member").replace(/^./,c=>c.toUpperCase());}
function fmt(ts){if(!ts)return"—";try{return new Intl.DateTimeFormat("en-PK",{day:"numeric",month:"short",year:"numeric"}).format(new Date(ts));}catch{return String(ts);}}

export default function Team(){
  const[email,setEmail]=useState(""),[members,setMembers]=useState(null),[invites,setInvites]=useState([]),[myRole,setMyRole]=useState("viewer"),[err,setErr]=useState(""),[note,setNote]=useState(""),[inviteEmail,setInviteEmail]=useState(""),[inviteRole,setInviteRole]=useState("viewer"),[busy,setBusy]=useState(false),[latestLink,setLatestLink]=useState(""),[siteId,setSiteId]=useState("");
  const load=useCallback(async()=>{try{const g=await requireTenant();if(!g)return;setEmail(g.session.user.email||"");const sb=supabase();const[m,i]=await Promise.all([sb.rpc("wl_members"),sb.rpc("wl_invitations")]);if(m.error||i.error||!Array.isArray(m.data)||!Array.isArray(i.data)){setMyRole("viewer");setMembers(null);setInvites([]);setLatestLink("");setErr(m.error||i.error?say(m.error||i.error):"Team access could not be verified.");return;}setErr("");const list=m.data||[];setMembers(list);setInvites(i.data||[]);const me=list.find((x)=>x.is_you);setMyRole(me&&ROLES.includes(me.role)?me.role:"viewer");return {role:me?.role,invites:i.data}}catch{setMembers(null);setMyRole("viewer");setInvites([]);setLatestLink("");setErr("Team access could not be verified.")}},[]);
  useEffect(()=>{load();},[load]);
  useEffect(()=>{setSiteId(selectedSiteId());},[]);
  const canManage=myRole==="owner"||myRole==="admin";
  const canManageTarget=(targetRole)=>myRole==="owner"||(myRole==="admin"&&targetRole!=="owner");
  async function submit(name,args,success){
    if(busy)return;
    setBusy(true);setErr("");setNote("");setLatestLink("");
    try{
      const {data,error}=await supabase().rpc(name,args);
      if(error){setErr(say(error));return}
      if(data?.ok!==true){setErr(data?.note||"Change unconfirmed. Reload the team before trying again.");return}
      const current=await load();
      if(!current)return;
      if(name==="wl_invite_member"){
        if(!["owner","admin"].includes(current.role)||!current.invites.some(i=>i.id===data.id&&!i.expired)||!data.token||!data.id||data.role!==args.p_role||data.email!==args.p_email.toLowerCase()){setErr("Invitation link unconfirmed. Check open invitations before retrying.");return}
        setLatestLink(location.origin+"/invite/?token="+encodeURIComponent(data.token));setInviteEmail("");
      }
      setNote(success);
    }catch{setErr("Change unconfirmed. Reload the team before trying again.")}
    finally{setBusy(false)}
  }
  function invite(e){
    e.preventDefault();
    const target=inviteEmail.trim();
    if(!target||busy||!canManage||!canManageTarget(inviteRole))return;
    const pending=invites.some(i=>i.email.toLowerCase()===target.toLowerCase());
    if((pending||inviteRole==="owner")&&!confirm("Create an invitation for "+target+" as "+roleName(inviteRole)+" across every site?"+(pending?" The previous invitation link will stop working.":"")))return;
    return submit("wl_invite_member",{p_email:target,p_role:inviteRole},"Invitation created for "+target+". Share the link privately with the intended recipient.");
  }
  async function copyLink(){if(!latestLink)return;try{await navigator.clipboard.writeText(latestLink);setNote("Invitation link copied.");}catch{setErr("Could not copy automatically. Select the link and copy it manually.");}}
  function changeRole(uid,role){
    const member=members?.find(m=>m.user_id===uid&&!m.is_you);
    if(busy||myRole!=="owner"||!member||!ROLES.includes(role)||role===member.role)return;
    if(!confirm("Change "+member.email+" from "+roleName(member.role)+" to "+roleName(role)+" across every site? "+ROLE_COPY[role][2]+"."))return;
    return submit("wl_set_member_role",{p_user_id:uid,p_role:role},"Role updated.");
  }
  function remove(uid){
    const member=members?.find(m=>m.user_id===uid&&!m.is_you);
    if(busy||!canManage||!member||!canManageTarget(member.role)||!confirm("Remove "+member.email+" from every site on this account?"))return;
    return submit("wl_remove_member",{p_user_id:uid},"Team member removed.");
  }
  function revoke(id){
    const invitation=invites.find(i=>i.id===id);
    if(busy||!canManage||!invitation||!canManageTarget(invitation.role)||!confirm("Revoke this pending invitation for "+invitation.email+"? The link will stop working."))return;
    return submit("wl_revoke_invite",{p_id:id},"Invitation revoked.");
  }

  const open=invites.filter((i)=>!i.expired);
  const expired=invites.filter((i)=>i.expired);

  return <OwnerPage active="Team" email={email} siteId={siteId}
    kicker={["Team"]}
    title="Who has access"
    actions={canManage?<a className="ow-btn quiet" href="#invite">Invite someone</a>:null}>
    {err&&<Notice tone="bad">{err} <button className="ow-btn quiet small" type="button" disabled={busy} onClick={()=>{setLatestLink("");setNote("");load()}}>Reload team</button></Notice>}
    {note&&<Notice tone="ok">{note}</Notice>}

    {members===null?(err?null:<Loading label="Loading team"/>):<>
      <Metrics items={[
        {value:String(members.length),label:"Team members"},
        {value:String(open.length),label:"Open invitations",note:expired.length?expired.length+" expired":null},
        {value:roleName(myRole),label:"Your role",note:ROLE_COPY[myRole]?.[1]||null},
      ]}/>

      <Section title="People" count={members.length+invites.length||null} note="Access covers every site on this account.">
        {members.length===0&&invites.length===0?<Empty title="No members yet."/>:<table className="ow-table">
          <thead><tr><th>Person</th><th>Role</th><th>Site access</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            {members.map((m)=><tr key={m.user_id}>
              <td><b>{m.email}</b>{m.is_you&&<small>Signed in as you</small>}</td>
              <td>{myRole==="owner"&&!m.is_you?<select aria-label={"Role for "+m.email} disabled={busy} value={m.role} onChange={(e)=>changeRole(m.user_id,e.target.value)}>{ROLES.map((r)=><option key={r} value={r}>{ROLE_COPY[r][0]}</option>)}</select>:<span className="ow-pill">{roleName(m.role)}</span>}</td>
              <td>All sites</td>
              <td>Active<small>Joined {fmt(m.joined)}</small></td>
              <td>{canManageTarget(m.role)&&!m.is_you?<button type="button" disabled={busy} className="ow-btn danger small" onClick={()=>remove(m.user_id)}>Remove</button>:<span className="ow-muted">—</span>}</td>
            </tr>)}
            {invites.map((i)=><tr key={i.id}>
              <td><b>{i.email}</b><small>Invited {fmt(i.created_at)}</small></td>
              <td><span className="ow-pill">{roleName(i.role)}</span></td>
              <td>All sites</td>
              <td>{i.expired?<Status tone="unknown">Invitation expired</Status>:<Status tone="warn">Invitation pending</Status>}{!i.expired&&<small>Expires {fmt(i.expires_at)}</small>}</td>
              <td>{canManageTarget(i.role)?<button type="button" disabled={busy} className="ow-btn danger small" onClick={()=>revoke(i.id)}>Revoke</button>:<span className="ow-muted">—</span>}</td>
            </tr>)}
          </tbody>
        </table>}
      </Section>

      <Section id="invite" title={canManage?"Invite someone":"Team access"} note={canManage?"Invitations cover every site and expire after seven days. Creating a link does not email it.":undefined}>
        {canManage?<>
          <form onSubmit={invite} style={{display:"flex",flexWrap:"wrap",alignItems:"flex-end",gap:12}}>
            <label className="ow-field" style={{flex:"1 1 260px"}}>Work email<input type="email" required placeholder="name@company.com" disabled={busy} value={inviteEmail} onChange={(e)=>setInviteEmail(e.target.value)}/></label>
            <label className="ow-field" style={{flex:"0 1 230px"}}>Role<select disabled={busy} value={inviteRole} onChange={(e)=>setInviteRole(e.target.value)}><option value="viewer">Viewer (read only)</option><option value="admin">Admin (operations)</option>{myRole==="owner"&&<option value="owner">Owner (full access)</option>}</select></label>
            <button type="submit" className="ow-btn" disabled={busy} aria-busy={busy}>{busy?"Creating invite…":"Create invite"}</button>
          </form>
          {latestLink&&<div className="ow-panel" style={{marginTop:14,display:"flex",flexWrap:"wrap",alignItems:"center",gap:10}}>
            <span className="ow-label" style={{flex:"1 0 100%"}}>Invitation link</span>
            <span className="ow-mono" style={{flex:"1 1 240px",minWidth:0,overflowWrap:"anywhere"}}>{latestLink}</span>
            <button type="button" className="ow-btn quiet small" onClick={copyLink}>Copy</button><button type="button" className="ow-btn quiet small" onClick={()=>{setLatestLink("");setNote("")}}>Hide link</button>
          </div>}
        </>:<Empty title="Read-only team access">Only an Owner or Admin can invite people. You can still see who has access to this account.</Empty>}
      </Section>

      <Section title="What each role can do">
        <div className="ow-rows">{ROLES.map((r)=><article className="ow-row compact" key={r}>
          <i className="ow-row-tick" aria-hidden="true"/>
          <div className="ow-row-main"><h3>{ROLE_COPY[r][0]} · {ROLE_COPY[r][1]}</h3><p>{ROLE_COPY[r][2]}</p></div>
          {r===myRole&&<div className="ow-row-act"><span className="ow-pill">Your role</span></div>}
        </article>)}</div>
      </Section>
    </>}
  </OwnerPage>;
}
