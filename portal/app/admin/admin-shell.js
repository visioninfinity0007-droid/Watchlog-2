"use client";

import { useEffect, useState } from "react";
import Mark from "../mark";
import {PortalIcon} from "../icons";
import "./admin-navigation.css";
import { supabase } from "../../lib/supabase";

const TABS = [
  ["Overview", "/admin/", "home", "Business", "Overview"],
  ["Customers", "/admin/tenants/", "team", "Business", "Customers"],
  ["Commercial", "/admin/billing/", "insights", "Business", "Revenue & billing"],
  ["Operations", "/admin/operations/", "system health", "Service delivery", "Service operations"],
  ["Tickets", "/admin/tickets/", "attention", "Service delivery", "Ticket management"],
  ["Review Operations", "/admin/review-operations/", "system health", "Service delivery", "AI review operations"],
  ["Analytics", "/admin/analytics/", "analytics", "Service delivery", "Analytics & setup"],
  ["Reports", "/admin/reports/", "reports", "Service delivery", "Reports & intelligence"],
  ["Communications", "/admin/communications/", "ask", "Service delivery", "Communications"],
  ["WhatsApp", "/admin/whatsapp/", "ask", "Service delivery", "WhatsApp settings"],
  ["Support", "/admin/support/", "setup", "Service delivery", "Support"],
  ["Capacity", "/admin/capacity/", "system health", "Administration", "Capacity"],
  ["Feedback", "/admin/feedback/", "attention", "Administration", "Feedback"],
  ["Audit", "/admin/audit/", "archive", "Administration", "Audit"],
  ["Admins", "/admin/admins/", "account", "Administration", "Admins"],
  ["AI & Models", "/admin/ai/", "account", "Administration", "AI & Models"],
];
const OWNER_ONLY_TABS = new Set(["Admins", "AI & Models"]);

export async function requirePlatformAdmin() {
  const sb = supabase();
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { location.replace("/login/"); return null; }
  const { data, error } = await sb.rpc("wl_platform_me");
  if (error || !data?.role) { location.replace("/dashboard/"); return null; }
  return { session, admin: data };
}

export function canOperate(role) {
  return role === "platform_owner" || role === "platform_admin";
}

export function isOwner(role) {
  return role === "platform_owner";
}

export function roleLabel(role) {
  return ({
    platform_owner: "Platform owner",
    platform_admin: "Platform admin",
    platform_support: "Platform support",
  })[role] || "Platform user";
}

// Admin uses the same Signal Ledger frame as the owner portal: ink side navigation on desktop,
// a top bar with a menu button on phones. Pages render inside <div className="ow ow-admin">.
export function AdminNav({ active, admin }) {
  const [open, setOpen] = useState(false);
  const [expanded,setExpanded]=useState(()=>({operations:["Operations","Analytics","Support","Review Operations","Tickets"].includes(active),communications:["Communications","WhatsApp","Feedback"].includes(active),administration:["Capacity","Audit","Admins","AI & Models"].includes(active)}));
  useEffect(() => {
    if (!open) return;
    const close = e => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  async function signOut() {
    await supabase().auth.signOut();
    location.replace("/login/");
  }
  const tabs = TABS.filter(([label]) => (!OWNER_ONLY_TABS.has(label) || admin?.role === "platform_owner") && (!["Review Operations","Tickets"].includes(label)||canOperate(admin?.role)));
  return <>
    <div className="ow-topbar">
      <a href="/admin/" aria-label="WatchLog Admin"><Mark size={20} /><b>WatchLog</b></a>
      <button type="button" className="ow-admin-menu" onClick={() => setOpen(true)} aria-expanded={open} aria-controls="ow-admin-nav">Menu</button>
    </div>
    {open && <button type="button" className="ow-scrim" onClick={() => setOpen(false)} aria-label="Close navigation" />}
    <aside id="ow-admin-nav" className={"ow-nav" + (open ? " open" : "")} aria-label="WatchLog Admin">
      <div className="ow-nav-top">
        <a href="/admin/" className="ow-nav-brand"><Mark size={20} /><span>WatchLog</span></a>
        <button type="button" className="ow-nav-close" onClick={() => setOpen(false)} aria-label="Close navigation">×</button>
      </div>
      <div className="ow-nav-label">Admin{admin?.role ? " · " + roleLabel(admin.role) : ""}</div>
      <nav className="ow-nav-links" aria-label="Admin navigation">
        {[
          {name:"Business",items:["Overview","Customers","Commercial"]},
          {name:"Service",items:["Operations","Reports","Communications"]},
          {name:"Platform",items:[]}
        ].map(group=><div key={group.name} className="admin-nav-group"><div className="admin-nav-group-label">{group.name}</div>{group.items.map(label=>{
          const t=tabs.find(x=>x[0]===label);if(!t)return null;
          const sub=label==="Operations"?["Analytics","Support","Review Operations","Tickets"]:label==="Communications"?["WhatsApp","Feedback"]:[];
          const key=label==="Operations"?"operations":"communications";
          return <div key={label} className="admin-nav-branch"><div className="admin-nav-root"><a href={t[1]} aria-current={active===label?"page":undefined} className={"ow-nav-link"+(active===label?" active":"")}><PortalIcon name={t[2]}/><span>{t[4]}</span></a>{sub.length>0&&<button type="button" className="admin-nav-expand" aria-expanded={!!expanded[key]} aria-label={(expanded[key]?"Collapse ":"Expand ")+label} onClick={()=>setExpanded(e=>({...e,[key]:!e[key]}))}>{expanded[key]?"−":"+"}</button>}</div>{sub.length>0&&expanded[key]&&<div className="admin-nav-children">{tabs.filter(x=>sub.includes(x[0])).map(([l,href,icon,,display])=><a key={href} href={href} aria-current={active===l?"page":undefined} className={"ow-nav-link"+(active===l?" active":"")}><PortalIcon name={icon}/><span>{display}</span></a>)}</div>}</div>;
        })}{group.name==="Platform"&&<><button type="button" className="admin-nav-admin" aria-expanded={!!expanded.administration} onClick={()=>setExpanded(e=>({...e,administration:!e.administration}))}><PortalIcon name="account"/><span>Administration</span><span aria-hidden="true">{expanded.administration?"−":"+"}</span></button>{expanded.administration&&<div className="admin-nav-children">{tabs.filter(x=>["Capacity","Audit","Admins","AI & Models"].includes(x[0])).map(([l,href,icon,,display])=><a key={href} href={href} aria-current={active===l?"page":undefined} className={"ow-nav-link"+(active===l?" active":"")}><PortalIcon name={icon}/><span>{display}</span></a>)}</div>}</>}</div>)}
      </nav>
      <div className="ow-nav-foot">
        {admin?.email && <div className="ow-nav-user" title={admin.email}>{admin.email}</div>}
        {admin?.has_tenant && <a href="/home/">My customer account</a>}
        <button type="button" onClick={signOut}>Sign out</button>
      </div>
    </aside>
  </>;
}
