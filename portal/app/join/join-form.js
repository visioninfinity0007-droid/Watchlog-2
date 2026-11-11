"use client";
// Staff join page (migration 0215): a person opens their employer's invite link, adds their details
// and face photos, and gives their consent. No account needed: the link is the key. What they send
// waits for the employer's approval before WatchLog recognises them.
import { useEffect, useMemo, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { fileToJpegB64 } from "../../lib/face-photo";
import Mark from "../mark";

export const MAX_JOIN_PHOTOS=5;

// The join functions' own messages are already in plain words; anything else goes through say().
const SAFE = /^(this link is not valid|this link is no longer open; ask for a new one|enter your full name|tick the consent statement to continue|type your full name exactly as above to sign|add at least one photo of your face|add at most 5 photos|a photo could not be read; choose another|photos must be JPEG or PNG|a photo is larger than 3 MB|too many submissions on this link; try again later|your details were already sent and are waiting for approval)$/i;
export function joinError(error) {
  const m = String(error?.message || error || "").trim();
  if (SAFE.test(m)) return m.charAt(0).toUpperCase() + m.slice(1) + ".";
  return say(error);
}
export function normaliseName(s) { return String(s || "").trim().replace(/\s+/g, " "); }
export function joinProblem(f) {
  if (normaliseName(f.name).length < 2) return "Enter your full name.";
  if (!f.photos.length) return "Add at least one photo of your face.";
  if (f.photos.length > MAX_JOIN_PHOTOS) return "Add at most 5 photos.";
  if (!f.consent) return "Tick the consent statement to continue.";
  if (normaliseName(f.signed).toLowerCase() !== normaliseName(f.name).toLowerCase()) return "Type your full name exactly as above to sign.";
  return null;
}
export function closedText(reason) {
  if (reason === "expired") return "This link has expired. Ask your employer for a new one.";
  if (reason === "revoked" || reason === "closed") return "This link is no longer open. Ask your employer for a new one.";
  return "This link is not valid. Check that you opened the whole link, or ask your employer for a new one.";
}

function Shell({ children, busy }) {
  return <div className="wl-auth">
    <header className="wl-auth-brand">
      <a className="wl-auth-logo" href="/"><Mark size={20} /><span>WatchLog</span></a>
      <div className="wl-auth-pitch">
        <p>Add yourself to your workplace's staff list.</p>
        <ul><li>Your name and a few face photos</li><li>Used only to record attendance at work</li><li>Your employer approves it first</li></ul>
      </div>
    </header>
    <main id="main" className="wl-auth-main"><div className="wl-auth-panel" aria-busy={busy}>{children}</div></main>
  </div>;
}

export default function JoinStaffList() {
  const [token, setToken] = useState("");
  const [info, setInfo] = useState(null);
  const [form, setForm] = useState({ name: "", ref: "", phone: "", photos: [], consent: false, signed: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(null);
  const urls = useMemo(() => form.photos.map(f => { try { return URL.createObjectURL(f); } catch { return ""; } }), [form.photos]);
  useEffect(() => () => urls.forEach(u => { try { URL.revokeObjectURL(u); } catch { /* ignore */ } }), [urls]);

  useEffect(() => { (async () => {
    const t = (new URLSearchParams(location.search).get("t") || "").trim().toLowerCase();
    setToken(t);
    const r = await supabase().rpc("wl_people_invite_info", { p_token: t });
    setInfo(r.error ? { valid: false, reason: "error" } : (r.data || { valid: false }));
  })(); }, []);

  async function submit(e) {
    e.preventDefault();
    const problem = joinProblem(form);
    if (problem) { setError(problem); return; }
    setBusy(true); setError("");
    try {
      const photos = [];
      for (const f of form.photos) photos.push(await fileToJpegB64(f));
      const r = await supabase().rpc("wl_people_invite_submit", {
        p_token: token, p_name: normaliseName(form.name), p_photos: photos, p_consent: true,
        p_signed_name: normaliseName(form.signed), p_employee_ref: form.ref.trim() || null, p_phone: form.phone.trim() || null });
      if (r.error) { setError(joinError(r.error)); return; }
      setSent(r.data || { name: normaliseName(form.name) });
    } catch (err) {
      setError(err?.message || "Something went wrong. Try again.");
    } finally { setBusy(false); }
  }

  if (!info) return <Shell busy><p className="wl-auth-status" role="status">Opening your invitation…</p></Shell>;
  if (!info.valid) return <Shell><div className="wl-auth-head"><div className="wl-auth-kicker">Staff list</div>
    <h1>This link is not open</h1><p className="wl-auth-lede">{closedText(info.reason)}</p></div>
    <div className="wl-auth-steps"><h2>What to do</h2><ol><li>Open the link again from the original WhatsApp message or email, so none of it is cut off.</li><li>If it still does not open, ask your manager to send you a new link from WatchLog.</li></ol></div></Shell>;
  if (sent) return <Shell><div className="wl-auth-head"><div className="wl-auth-kicker">{info.company}</div>
    <h1>Thank you, {sent.name}</h1>
    <p className="wl-auth-lede">Your details and photos were sent to {info.company}. They will check them; nothing more is needed from you. You can close this page.</p></div></Shell>;

  const company = info.company || "Your employer";
  return <Shell busy={busy}>
    <div className="wl-auth-head">
      <div className="wl-auth-kicker">{company}{info.site ? " · " + info.site : ""}</div>
      <h1>Join {company}'s staff list</h1>
      <p className="wl-auth-lede">{company} uses CCTV with staff recognition{info.site ? " at " + info.site : ""} to record attendance. Add your details and a few photos of your face. Only {company} sees them.</p>
    </div>
    <form onSubmit={submit} className="wl-auth-fields">
      <label>Full name<input id="join-name" required maxLength={80} autoComplete="name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
      <label>Employee ID (optional)<input id="join-ref" maxLength={40} value={form.ref} onChange={e => setForm({ ...form, ref: e.target.value })} /></label>
      <label>Phone (optional)<input id="join-phone" type="tel" maxLength={30} autoComplete="tel" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
      <div style={{ display: "grid", gap: 8 }}>
        <span style={{ fontWeight: 600 }}>Photos of your face</span>
        <span style={{ fontSize: 13, opacity: .8 }}>Look towards the camera, in good light, with nobody else in the photo. A selfie is fine. 3 to 5 photos from slightly different angles work best.</span>
        <label className="wl-auth-btn" style={{ cursor: "pointer", textAlign: "center" }}>{form.photos.length ? "Add more photos" : "Take or choose photos"}
          <input id="join-photos" type="file" accept="image/*" multiple hidden disabled={busy}
            onChange={e => { setForm({ ...form, photos: [...form.photos, ...e.target.files].slice(0, MAX_JOIN_PHOTOS) }); e.target.value = ""; }} /></label>
        {form.photos.length > 0 && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{form.photos.map((f, i) => <span key={i} style={{ position: "relative" }}>
          <img width={76} height={76} src={urls[i]} alt={"Photo " + (i + 1)} style={{ width: 76, height: 76, objectFit: "cover", borderRadius: 8, display: "block" }} />
          <button type="button" aria-label={"Remove photo " + (i + 1)} disabled={busy} onClick={() => setForm({ ...form, photos: form.photos.filter((_, j) => j !== i) })}
            style={{ position: "absolute", top: 2, right: 2, width: 22, height: 22, borderRadius: 11, border: 0, background: "rgba(0,0,0,.6)", color: "#fff", cursor: "pointer", padding: 0, lineHeight: "22px" }}>×</button>
        </span>)}</div>}
      </div>
      <div style={{ display: "grid", gap: 8, padding: 12, borderRadius: 8, border: "1px solid rgba(127,127,127,.35)" }}>
        <span style={{ fontWeight: 600 }}>Your consent</span>
        <p style={{ margin: 0, fontSize: 14 }}>I agree that {company} may use these photos, and the faces its cameras see, to recognise me{info.site ? " at " + info.site : ""} and record my attendance and time at work. I can ask {company} to remove me at any time; my photos and face data are then deleted.</p>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 14 }}><input id="join-consent" type="checkbox" style={{ width: "auto", minHeight: 0, marginTop: 2 }} checked={form.consent} onChange={e => setForm({ ...form, consent: e.target.checked })} />
          <span>I agree</span></label>
        <label>Type your full name to sign<input id="join-signed" maxLength={80} value={form.signed} onChange={e => setForm({ ...form, signed: e.target.value })} /></label>
      </div>
      {error && <div className="wl-auth-note bad" role="alert">{error}</div>}
      <button type="submit" className="wl-auth-btn" disabled={busy} aria-busy={busy}>{busy ? "Sending…" : "Send to " + company}</button>
    </form>
  </Shell>;
}
