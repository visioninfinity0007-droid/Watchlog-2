"use client";

// 0181: what an owner actually asks — how many people were in each room, hour by hour — plus the
// custom counts the site asked for (for example people entering and leaving). Counted by the hourly
// review; hours are site time. Replaces the older per-hour activity charts.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { Section, Empty, Loading } from "./ui";

function hourLabel(h) {
  const n = ((Number(h) % 24) + 24) % 24;
  return (n % 12 === 0 ? 12 : n % 12) + (n < 12 ? " am" : " pm");
}

function shade(value, max) {
  if (value === null || value === undefined) return "transparent";
  // Zero is a real, quiet value: no tint. Only counts above zero are shaded, in the one brand violet.
  if (!max || !Number(value)) return "transparent";
  const a = 14 + 66 * Math.min(1, value / max);
  return `color-mix(in srgb, var(--ow-violet) ${a.toFixed(0)}%, transparent)`;
}

// The current hour in the site's time zone when `data` is today's, otherwise null.
export function siteHourToday(data, now = new Date()) {
  const tz = data?.timezone || "Asia/Karachi";
  try {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    if (!data?.date || String(data.date) !== day) return null;
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now));
  } catch { return null; }
}

export function occupancyColumns(data, now = new Date()) {
  const reviewed = (data?.hours_reviewed || []).map(Number).filter(Number.isFinite);
  const open = Number.isFinite(data?.open_hour) ? data.open_hour : null;
  const close = Number.isFinite(data?.close_hour) ? data.close_hour - 1 : null;
  const lo = Math.min(...[open, ...reviewed].filter((x) => x !== null));
  let hi = Math.max(...[close, ...reviewed].filter((x) => x !== null));
  // Today: no columns for hours that have not happened yet.
  const nowHour = siteHourToday(data, now);
  if (nowHour !== null) hi = Math.min(hi, Math.max(nowHour, ...reviewed));
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return [];
  return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
}

// Home (compact): drop leading and trailing hours in which no room or count has a number, so the
// table starts at the first counted hour. Hours in between keep their dashes.
export function trimEmptyColumns(cols, data) {
  const has = (h) => (data?.rooms || []).some((r) => typeof r.hours?.[String(h)]?.max === "number")
    || (data?.metrics || []).some((m) => typeof m.hours?.[String(h)] === "number" || typeof m.hours?.[String(h)]?.value === "number");
  let a = 0, b = cols.length - 1;
  while (a <= b && !has(cols[a])) a++;
  while (b >= a && !has(cols[b])) b--;
  return a > b ? cols : cols.slice(a, b + 1);
}

export function busiestRoom(data) {
  let best = null;
  for (const r of data?.rooms || []) {
    for (const [h, v] of Object.entries(r.hours || {})) {
      if (typeof v?.max === "number" && (!best || v.max > best.max)) best = { room: r.room, hour: Number(h), max: v.max };
    }
  }
  return best;
}

export function metricTotal(m) {
  return typeof m?.total === "number" ? m.total : "not confirmed";
}

export default function RoomOccupancy({ siteId, date, title, first, trim }) {
  const [data, setData] = useState(undefined);
  useEffect(() => {
    let live = true;
    setData(undefined);
    if (!siteId) return undefined;
    supabase().rpc("wl_my_room_occupancy", { p_site_id: siteId, p_date: date || null })
      .then((r) => { if (live) setData(r.error ? null : r.data); });
    return () => { live = false; };
  }, [siteId, date]);

  const heading = title || "People in each room";
  if (data === undefined) return <Section first={first} title={heading}><Loading label="Loading room counts" /></Section>;
  const rooms = (data?.rooms || []).filter((r) => Object.keys(r.hours || {}).length);
  // 0192: total null = no hour confirmed; an hour saved as null was reviewed but not confirmed.
  const allMetrics = (data?.metrics || []).filter((m) => typeof m.total === "number" || m.total === null);
  // 0205 audit: a count no hour could confirm is left out instead of a row of dashes.
  const metrics = allMetrics.filter((m) => typeof m.total === "number");
  const cols = trim ? trimEmptyColumns(occupancyColumns(data), data) : occupancyColumns(data);
  if (!data || (!rooms.length && !metrics.length) || !cols.length) {
    return <Section first={first} title={heading}>
      <Empty title="Room counts appear after the first hourly review of this day." />
    </Section>;
  }
  // 0182: an hour counts as counted only when its review recorded rooms (older reviews did not),
  // so a dash, not a zero, shows for hours reviewed before room counting began.
  const reviewed = new Set(rooms.flatMap((r) => Object.keys(r.hours || {}).map(Number)));
  const max = Math.max(1, ...rooms.flatMap((r) => Object.values(r.hours || {}).map((v) => Number(v?.max) || 0)));
  const top = busiestRoom(data);
  const cell = { padding: "6px 4px", textAlign: "center", fontVariantNumeric: "tabular-nums", minWidth: 34, borderRadius: 4 };
  return <Section first={first} title={heading}
    note="Most people seen at once in each room during the hour, including people recognised there · site time · 1+ means the recorder detected someone the view was too dark to count · a dash means not reviewed yet">
    {top && top.max > 0 && <p style={{ fontSize: 14, margin: "0 0 10px" }}>
      Busiest: <b>{top.room}</b>, up to <b>{top.max}</b> {top.max === 1 ? "person" : "people"} at {hourLabel(top.hour)}.
      {metrics.map((m) => <span key={m.key}> · {m.label}: <b>{metricTotal(m)}</b></span>)}
    </p>}
    <div className="ow-scroll-x" role="region" aria-label="People in each room by hour" tabIndex={0}>
      <table className="ow-table ow-table-grid" style={{ minWidth: 150 + cols.length * 40 }}>
        <thead><tr><th className="ow-sticky-col">Room</th>{cols.map((h) => <th key={h} style={{ textAlign: "center", whiteSpace: "nowrap" }}>{hourLabel(h)}</th>)}</tr></thead>
        <tbody>
          {rooms.map((r) => <tr key={r.room}>
            <td className="ow-sticky-col"><b>{r.room}</b></td>
            {cols.map((h) => {
              const v = r.hours?.[String(h)];
              const n = typeof v?.max === "number" ? v.max : null;
              // 0223: the recorder detected someone but the view was too dark or unclear to count them
              const seenOnly = n === 0 && v?.detected === true;
              return <td key={h} title={n === null ? "Not reviewed" : seenOnly ? "The recorder detected someone, but the view was too dark or unclear to count them" : `${n} at most · ${Number(v.avg ?? n).toFixed(1)} on average${Number(v.named) ? ` · ${v.named} recognised` : ""}`}
                style={{ ...cell, background: seenOnly ? "var(--ow-warn-soft, #FFF4E5)" : shade(n, max), color: seenOnly ? "var(--ow-warn)" : n !== null && n / max > 0.6 ? "#fff" : !Number(n) ? "var(--ow-muted)" : undefined }}>
                {n === null ? (reviewed.has(h) ? "0" : "—") : seenOnly ? "1+" : n}
              </td>;
            })}
          </tr>)}
          {metrics.map((m) => <tr key={m.key}>
            <td className="ow-sticky-col"><b>{m.label}</b><br /><small className="ow-muted">{typeof m.total === "number" ? `${m.total} confirmed` : "Not confirmed"}</small></td>
            {cols.map((h) => {
              const k = String(h);
              const v = m.hours?.[k];
              const unconfirmed = m.hours && k in m.hours && v === null;
              return <td key={h} style={cell} title={unconfirmed ? "Not confirmed" : typeof v === "number" ? undefined : "Not reviewed"}>
                {typeof v === "number" ? v : "—"}</td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
  </Section>;
}
