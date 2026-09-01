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

const EMPTY_FORM = {
  whatsapp_destination: "",
  email_destination: "",
  channel: "whatsapp",
  name: "",
  site_id: "",
};

export default function Reports() {
  const [email, setEmail] = useState("");
  const [recips, setRecips] = useState(null);
  const [sites, setSites] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);

  const load = useCallback(async () => {
    const g = await requireTenant();
    if (!g) return;
    setEmail(g.session.user.email || "");
    const sb = supabase();
    const [r, s, d] = await Promise.all([
      sb.rpc("wl_recipients"), sb.rpc("wl_sites"), sb.rpc("wl_deliveries", { p_days: 30 }),
    ]);
    if (r.error) { setErr(say(r.error)); return; }
    setRecips(r.data || []);
    setSites(s.data || []);
    setDeliveries(d.data || []);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function add(e) {
    e.preventDefault();
    setBusy(true); setErr(""); setNote("");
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
      setNote(form.channel === "both"
        ? "WhatsApp and email delivery routes added."
        : "Recipient added.");
      setForm(EMPTY_FORM);
    }
    load();
  }
  async function toggle(id, enabled) {
    await supabase().rpc("wl_set_recipient", { p_id: id, p_enabled: !enabled });
    load();
  }
  async function remove(id) {
    await supabase().rpc("wl_remove_recipient", { p_id: id });
    load();
  }

  const wantsWhatsApp = form.channel === "whatsapp" || form.channel === "both";
  const wantsEmail = form.channel === "email" || form.channel === "both";

  return (
    <div className="shell">
      <Nav active="Reports" email={email} />
      <main className="main">
        {err && <div className="err">{err}</div>}
        {note && <div className="ok-note">{note}</div>}

        <h2>Add a recipient</h2>
        <div className="card">
          <form className="row" onSubmit={add}>
            <div className="field" style={{ maxWidth: 180 }}>
              <label>Channel</label>
              <select value={form.channel}
                      onChange={(e) => setForm({ ...form, channel: e.target.value })}>
                {CHANNELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            {wantsWhatsApp && (
              <div className="field">
                <label>WhatsApp number</label>
                <input required value={form.whatsapp_destination}
                       placeholder="923001234567"
                       inputMode="tel"
                       onChange={(e) => setForm({ ...form, whatsapp_destination: e.target.value })} />
              </div>
            )}
            {wantsEmail && (
              <div className="field">
                <label>Email address</label>
                <input required type="email" value={form.email_destination}
                       placeholder="name@company.com"
                       onChange={(e) => setForm({ ...form, email_destination: e.target.value })} />
              </div>
            )}
            <div className="field" style={{ maxWidth: 160 }}>
              <label>Name (optional)</label>
              <input value={form.name} placeholder="Control room"
                     onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="field" style={{ maxWidth: 180 }}>
              <label>Site</label>
              <select value={form.site_id}
                      onChange={(e) => setForm({ ...form, site_id: e.target.value })}>
                <option value="">All sites</option>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <button className="small" disabled={busy} style={{ width: "auto" }}>
              {busy ? "Adding…" : "Add"}
            </button>
          </form>
          <p className="muted" style={{ fontSize: "var(--font-size-xs)", margin: "8px 0 0" }}>
            WhatsApp numbers use international format, digits only (for example 923001234567).
            Choosing WhatsApp + Email creates one delivery route for each channel, so each report goes
            to the correct phone number and email address. Reports run each morning per site timezone.
          </p>
        </div>

        <h2>Recipients</h2>
        <div className="panel">
          {recips === null ? <div className="empty">Loading…</div> :
           recips.length === 0 ? <div className="empty">No recipients yet — add one above to start the daily report.</div> : (
            <table>
              <thead>
                <tr><th>Destination</th><th>Channel</th><th>Site</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                {recips.map((r) => (
                  <tr key={r.id}>
                    <td>{r.destination}{r.name && <div className="muted" style={{ fontSize: "var(--font-size-xs)" }}>{r.name}</div>}</td>
                    <td>{CHANNELS.find(([v]) => v === r.channel)?.[1] || r.channel}</td>
                    <td className="muted">{r.site || "All sites"}</td>
                    <td>
                      <span className={"pill " + (r.enabled ? "s-ok" : "s-unk")}>
                        {r.enabled ? "active" : "paused"}
                      </span>
                    </td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <button className="ghost small" onClick={() => toggle(r.id, r.enabled)}>
                        {r.enabled ? "Pause" : "Resume"}
                      </button>{" "}
                      <button className="btn-danger" onClick={() => remove(r.id)}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <h2>Delivery history</h2>
        <div className="panel">
          {deliveries.length === 0 ? (
            <div className="empty">No reports sent yet. Once a recipient is set, the daily summary
              is logged here every morning.</div>
          ) : (
            <table>
              <thead>
                <tr><th>Date</th><th>Site</th><th>Channel</th><th>To</th><th>Status</th><th>Events</th></tr>
              </thead>
              <tbody>
                {deliveries.map((d, i) => (
                  <tr key={i}>
                    <td className="mono">{d.date}</td>
                    <td>{d.site}</td>
                    <td>{d.channel}</td>
                    <td className="muted">{d.destination}</td>
                    <td>{statusPill(d.status)}{d.error && <div className="muted" style={{ fontSize: "var(--font-size-xs)" }}>{d.error}</div>}</td>
                    <td className="mono">{d.events ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </main>
    </div>
  );
}
