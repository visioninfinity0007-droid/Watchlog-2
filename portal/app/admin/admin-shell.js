"use client";

import { useEffect } from "react";
import Mark from "../mark";
import { PortalIcon } from "../icons";
import { supabase } from "../../lib/supabase";

const TABS = [
  ["Overview", "/admin/", "home"],
  ["Customers", "/admin/tenants/", "team"],
  ["Operations", "/admin/operations/", "system health"],
  ["Commercial", "/admin/billing/", "commercial"],
  ["Support", "/admin/support/", "setup & support"],
  ["Feedback", "/admin/feedback/", "ask"],
  ["Audit", "/admin/audit/", "reports"],
  ["Admins", "/admin/admins/", "account"],
  ["AI & Models", "/admin/ai/", "insights"],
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

export function AdminNav({ active, admin }) {
  async function signOut() {
    await supabase().auth.signOut();
    location.replace("/login/");
  }
  const owner = admin?.role === "platform_owner";
  // On phones the rail is a horizontal bar; keep the current page's tab in view.
  useEffect(() => { document.querySelector(".admin-rail-link.active")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [admin]);
  const link = ([label, href, icon]) =>
    <a key={href} href={href} aria-current={active === label ? "page" : undefined} className={"admin-rail-link" + (active === label ? " active" : "")}>
      <PortalIcon name={icon} size={17} /><span>{label}</span>
    </a>;
  // Same ink rail as the owner portal (owner.css .ow-nav); styles live in ai-first-shell.css.
  return <aside className="admin-rail" aria-label="WatchLog operations">
    <a href="/admin/" className="admin-rail-brand">
      <Mark size={20} />
      <span>WatchLog</span>
      <em>Operations</em>
    </a>
    <nav className="admin-rail-links" aria-label="Platform administration">
      <div className="admin-rail-label">Console</div>
      {TABS.filter(([label]) => !OWNER_ONLY_TABS.has(label)).map(link)}
      {owner && <>
        <div className="admin-rail-label">Owner</div>
        {TABS.filter(([label]) => OWNER_ONLY_TABS.has(label)).map(link)}
      </>}
    </nav>
    <div className="admin-rail-foot">
      {admin?.has_tenant && <a href="/dashboard/">My customer account</a>}
      {admin?.email && <div className="admin-rail-user" title={admin.email}><b>{admin.email}</b><small>{roleLabel(admin.role)}</small></div>}
      <button type="button" onClick={signOut}>Sign out</button>
    </div>
  </aside>;
}
