"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { Nav, requireTenant } from "../shell";

const CHANNELS = [
  ["whatsapp", "WhatsApp"],
  ["email", "Email"],
  ["both", "WhatsApp + Email"],
];

function statusPill(s) {
  const cls = s === "sent" ? "s-ok" : s === "failed" ? "s-bad" : "s-unk";
  return <span className={"pill " + cls}>{s}</span>;
}

export default function Reports() {
  const [email, setEmail] = useState("");
  const [recips, setRecips] = useState(null);
  const [sites, setSites] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    whatsapp_destination: "", email_destination: "", channel: "whatsapp", name: "", site_id: "",
  });

  const load = useCallback(async () => {
    const g = await requireTenant();
    if (!g) return;
    setEmail(g.session.user.email || "");
    const sb = supabase();
    const [r, s, d] = await Promise.all([
      sb.rpc("wl_recipients"), sb.rpc("wl_sites"), sb.rpc("wl_deliveries", { p_days: 30 }),
    ]);
    if (r.error) { setErr(say(r.error)); return; }
    setRecips(r.data || []); setSites(s.data || []); setDeliveries(d.data || []);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function add(e) {
    e.preventDefault(); setBusy(true); setErr(""); setNote("");
    const { data, error } = await supabase().rpc("wl_add_recipient_v2", {
      p_channel: form.channel,
      p_whatsapp_destination: form.channel === "email" ? null : form.whatsapp_destination.trim(),
      p_email_destination: form.channel === "whatsapp" ? null : form.email_destination.trim(),
      p_name: form.name.trim() || null,
      p_site_id: form.site_id || null,
    });
    setBusy(false);
    if (error) { setErr(say(error)); return; }
    if (data && data.created === false) setNote(data.note || "That recipient already exists.");
    else {
      setNote("Recipient added.");
      setForm({ whatsapp_destination: "", email_destination: "", channel: "whatsapp", name: "", site_id: "" });
    }
    load();
  }
  async function toggle(id, enabled) { await supabase().rpc("wl_set_recipient", { p_id: id, p_enabled: !enabled }); load(); }
  async function remove(id) { await supabase().rpc("wl_remove_recipient", { p_id: id }); load(); }

  return <div className="shell">
    <Nav active="Reports" email={email} />
    <main className="main">
      {err && <div className="err">{err}</div>}{note && <div className="ok-note">{note}</div>}

      <div className="row" style={{alignItems:"center",justifyContent:"space-between",marginBottom:"var(--space-5)"}}>
        <div><h1>Reporting</h1><p className="sub" style={{margin:0}}>Choose who receives each site's daily summary. The full branded report is archived in Documents before delivery.</p></div>
        <a className="navlink active" href="/documents/">Open report archive</a>
      </div>

      <h2>Add a recipient</h2>
      <div className="card">
        <form className="row" onSubmit={add}>
          <div className="field" style={{ maxWidth: 180 }}><label>Channel</label>
            <select value={form.channel} onChange={(e)=>setForm({...form,channel:e.target.value})}>
              {CHANNELS.map(([v,l])=><option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          {form.channel !== "email" && <div className="field"><label>WhatsApp number</label>
            <input required value={form.whatsapp_destination} placeholder="923001234567"
              onChange={(e)=>setForm({...form,whatsapp_destination:e.target.value})}/></div>}
          {form.channel !== "whatsapp" && <div className="field"><label>Email address</label>
            <input required type="email" value={form.email_destination} placeholder="name@company.com"
              onChange={(e)=>setForm({...form,email_destination:e.target.value})}/></div>}
          <div className="field" style={{ maxWidth: 160 }}><label>Name</label>
            <input value={form.name} placeholder="Control room" onChange={(e)=>setForm({...form,name:e.target.value})}/></div>
          <div className="field" style={{ maxWidth: 180 }}><label>Site</label>
            <select value={form.site_id} onChange={(e)=>setForm({...form,site_id:e.target.value})}>
              <option value="">All sites</option>{sites.map((s)=><option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <button className="small" disabled={busy} style={{width:"auto"}}>{busy?"Adding...":"Add"}</button>
        </form>
        <p className="muted" style={{fontSize:"var(--font-size-xs)",margin:"8px 0 0"}}>
          WhatsApp numbers use international digits only. When both channels are selected, WatchLog stores the phone and email separately and sends each channel to the correct destination.
        </p>
      </div>

      <h2>Recipients</h2>
      <div className="panel">
        {recips===null?<div className="empty">Loading...</div>:recips.length===0?<div className="empty">No recipients yet. Daily reports will still be generated and archived.</div>:
          <table><thead><tr><th>Recipient</th><th>Channel destinations</th><th>Site</th><th>Status</th><th></th></tr></thead><tbody>
          {recips.map((r)=><tr key={r.id}><td>{r.name||"Report recipient"}</td>
            <td>{r.whatsapp_destination&&<div>WhatsApp: {r.whatsapp_destination}</div>}{r.email_destination&&<div>Email: {r.email_destination}</div>}</td>
            <td className="muted">{r.site||"All sites"}</td>
            <td><span className={"pill "+(r.enabled?"s-ok":"s-unk")}>{r.enabled?"active":"paused"}</span></td>
            <td style={{textAlign:"right",whiteSpace:"nowrap"}}><button className="ghost small" onClick={()=>toggle(r.id,r.enabled)}>{r.enabled?"Pause":"Resume"}</button>{" "}<button className="btn-danger" onClick={()=>remove(r.id)}>Remove</button></td>
          </tr>)}</tbody></table>}
      </div>

      <h2>Delivery history</h2>
      <div className="panel">{deliveries.length===0?<div className="empty">No channel deliveries yet. Report documents can still exist in the archive.</div>:
        <table><thead><tr><th>Date</th><th>Site</th><th>Channel</th><th>To</th><th>Status</th><th>Events</th></tr></thead><tbody>
          {deliveries.map((d,i)=><tr key={i}><td className="mono">{d.date}</td><td>{d.site}</td><td>{d.channel}</td><td className="muted">{d.destination}</td><td>{statusPill(d.status)}{d.error&&<div className="muted" style={{fontSize:"var(--font-size-xs)"}}>{d.error}</div>}</td><td className="mono">{d.events??"-"}</td></tr>)}
        </tbody></table>}
      </div>
    </main>
  </div>;
}
