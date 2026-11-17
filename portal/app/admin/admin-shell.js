"use client";

import { useEffect, useState } from "react";
import Mark from "../mark";
import { supabase } from "../../lib/supabase";

const TABS = [
  ["Overview", "/admin/"],
  ["Customers", "/admin/tenants/"],
  ["Operations", "/admin/operations/"],
  ["Capacity", "/admin/capacity/"],
  ["Commercial", "/admin/billing/"],
  ["Support", "/admin/support/"],
  ["Feedback", "/admin/feedback/"],
  ["WhatsApp", "/admin/whatsapp/"],
  ["Audit", "/admin/audit/"],
  ["Admins", "/admin/admins/"],
  ["AI & Models", "/admin/ai/"],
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
  const tabs = TABS.filter(([label]) => !OWNER_ONLY_TABS.has(label) || admin?.role === "platform_owner");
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
        {tabs.map(([label, href]) => <a key={href} href={href} aria-current={active === label ? "page" : undefined} className={"ow-nav-link ow-nav-link-plain" + (active === label ? " active" : "")}><span>{label}</span></a>)}
      </nav>
      <div className="ow-nav-foot">
        {admin?.email && <div className="ow-nav-user" title={admin.email}>{admin.email}</div>}
        {admin?.has_tenant && <a href="/home/">My customer account</a>}
        <button type="button" onClick={signOut}>Sign out</button>
      </div>
    </aside>
  </>;
}
