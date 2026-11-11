"use client";

// 0195 (Phase 3, item 4): the hourly highlights an owner reads — for each reviewed hour of the day,
// latest first, a short summary, the items to check and what was seen in each area. Site time.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { Section, Row, Empty, Loading } from "./ui";
import { clock12 } from "../time";

export function hourRangeLabel(h) {
  const label = (v) => {
    const n = ((Number(v) % 24) + 24) % 24;
    return (n % 12 === 0 ? 12 : n % 12) + (n < 12 ? " am" : " pm");
  };
  return label(h) + "–" + label(Number(h) + 1);
}

export function checkTone(severity) {
  return severity === "high" ? "bad" : severity === "medium" ? "warn" : "info";
}

const SHOWN = 3;

// 6 Nov 2026 audit: the same note on several cameras (night: "view too dark" x5) is one line listing them.
export function groupSame(items, key = "note") {
  const out = [];
  const byNote = new Map();
  for (const it of items || []) {
    const k = String(it?.[key] || "") + "|" + String(it?.severity || "");
    const g = byNote.get(k);
    if (g) { if (it.area && !g.areas.includes(it.area)) g.areas.push(it.area); continue; }
    const n = { ...it, areas: it.area ? [it.area] : [] };
    byNote.set(k, n); out.push(n);
  }
  return out.map((g) => ({ ...g, area: g.areas.length > 2 ? g.areas.length + " cameras" : g.areas.join(" and ") || g.area,
                           cameras: g.areas.length > 2 ? g.areas.join(", ") : null }));
}

export default function HourHighlights({ siteId, date, title, shown: shownCount }) {
  const [data, setData] = useState(undefined);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setData(undefined);
    setAll(false);
    if (!siteId) return undefined;
    supabase().rpc("wl_my_hour_highlights", { p_site_id: siteId, p_date: date || null })
      .then((r) => { if (live) setData(r.error ? null : r.data); });
    return () => { live = false; };
  }, [siteId, date]);

  const heading = title || "Hour by hour";
  if (data === undefined) return <Section title={heading}><Loading label="Loading hourly highlights" /></Section>;
  const hours = (data?.hours || []).filter((h) => h.summary || (h.to_check || []).length || (h.seen || []).length);
  if (!hours.length) {
    return <Section title={heading}>
      <Empty title="Hourly highlights appear after the first hour of this day has been checked." />
    </Section>;
  }
  const limit = shownCount || SHOWN;
  const shown = all ? hours : hours.slice(0, limit);
  const checks = hours.reduce((n, h) => n + (h.to_check || []).length, 0);
  return <Section title={heading} count={checks || null}
    note="What was seen in each area and what to check, hour by hour · site time · latest first">
    <div className="ow-hours">
      {shown.map((h) => <article key={h.hour} className="ow-hour" style={{ padding: "10px 0", borderTop: "1px solid var(--ow-line, #e7e3da)" }}>
        <h3 style={{ fontSize: 15, margin: "0 0 4px" }}>{hourRangeLabel(h.hour)}</h3>
        {h.summary && <p style={{ margin: "0 0 8px" }}>{h.summary}</p>}
        {(h.to_check || []).length > 0 && <div className="ow-rows">
          {groupSame(h.to_check).map((c, i) => <Row key={"c" + i} compact tone={checkTone(c.severity)} title={c.area}
            body={c.note} meta={[c.cameras, clock12(c.time), c.severity === "high" ? "Check now" : c.severity === "medium" ? "Check today" : null]} />)}
        </div>}
        {(h.seen || []).length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 14 }}>
          {groupSame(h.seen).map((s, i) => <li key={"s" + i} title={s.cameras || undefined}><b>{s.area}</b>{s.time ? <span className="ow-muted"> · {clock12(s.time)}</span> : null} — {s.note}</li>)}
        </ul>}
      </article>)}
    </div>
    {hours.length > limit && <button type="button" className="ow-link" onClick={() => setAll(!all)}
      style={{ marginTop: 8, background: "none", border: 0, padding: 0, cursor: "pointer", textDecoration: "underline" }}>
      {all ? "Show fewer hours" : `Show all ${hours.length} hours`}
    </button>}
  </Section>;
}
