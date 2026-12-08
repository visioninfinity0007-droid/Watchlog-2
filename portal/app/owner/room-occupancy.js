"use client";

// 0181: what an owner actually asks — how many people were in each room, hour by hour — plus the
// custom counts the site asked for (for example people entering and leaving). Counted by the hourly
// review; hours are site time. Replaces the older per-hour activity charts.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { Section, Empty, Loading, Metrics, Bars } from "./ui";
import { ActivityVisual } from "./dashboard-visuals";
import {withSite} from "../site-context";
import { industryMetrics } from "./industry-measurements.mjs";
import {roomReviewExplanation,configuredMetricStatus} from "./review-availability.mjs";
import SavedIntervalPanel from "./saved-interval-panel";

function hourLabel(h) {
  const n = ((Number(h) % 24) + 24) % 24;
  return (n % 12 === 0 ? 12 : n % 12) + (n < 12 ? " am" : " pm");
}

function shade(value, max) {
  if (value === null || value === undefined) return "repeating-linear-gradient(135deg,#e9edf4 0 4px,#cdd5e0 4px 6px)";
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
  if (data?.schema === "room-occupancy-v2") return (data.hour_slots || []).map(s => s.key);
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
      // 0228: ties go to the earlier hour, then the room name: the same pick as People's "most at once"
      const hr = data?.schema === "room-occupancy-v2" ? h : Number(h);
      if (typeof v?.max === "number" && v.max > 0 && (!best || v.max > best.max || (v.max === best.max && (hr < best.hour || (hr === best.hour && r.room < best.room)))))
        best = { room: r.room, hour: hr, max: v.max };
    }
  }
  return best;
}

export function slotLabel(data, key) {
  const slot = (data?.hour_slots || []).find(s => s.key === key);
  return slot ? slot.label + (slot.date !== data.date ? " (next day)" : "") : hourLabel(key);
}
export function confirmedViewCount(v) {
  return Number.isSafeInteger(v?.max) && v.max >= 0 ? v.max : null;
}

export function metricTotal(m) {
  return typeof m?.total === "number" ? m.total : "not confirmed";
}

export default function RoomOccupancy({ siteId, date, title, first, trim, profile }) {
  const [result, setResult] = useState({key:null,data:undefined});
  const requestKey=String(siteId||"")+":"+String(date||"");
  const data=result.key===requestKey?result.data:undefined;
  useEffect(() => {
    let live = true;
    setResult({key:requestKey,data:undefined});
    if (!siteId) return undefined;
    supabase().rpc("wl_my_room_occupancy_v2", { p_site_id: siteId, p_date: date || null })
      .then((r) => { if (live) setResult({key:requestKey,data:r.error || r.data?.schema !== "room-occupancy-v2" || String(r.data?.site_id) !== String(siteId) || (date && r.data?.date !== date) ? null : r.data}); }).catch(() => { if (live) setResult({key:requestKey,data:null}); });
    return () => { live = false; };
  }, [siteId, date]);

  const heading = title || "People seen by area";
  if (data === undefined) return <Section first={first} title={heading}><Loading label="Loading room counts" /></Section>;
  if(data?.window?.state==="closed")return <Section first={first} title={heading}><Empty title="Closed according to the operating calendar">No scheduled business-day measurements are expected for this date.</Empty></Section>;
  if(data?.window?.state==="invalid")return <Section first={first} title={heading}><Empty title="Operating intervals need correction">Review the operating calendar in Settings before comparing this date.</Empty></Section>;
  const rooms = (data?.rooms || []).filter((r) => Object.keys(r.hours || {}).length);
  // 0192: total null = no hour confirmed; an hour saved as null was reviewed but not confirmed.
  const allMetrics = (data?.metrics || []).filter((m) => typeof m.total === "number" || m.total === null);
  // 0205 audit: a count no hour could confirm is left out instead of a row of dashes.
  const metrics = allMetrics.filter(m => Object.values(m.hours || {}).some(v => typeof v === "number"));
  const cols = trim ? trimEmptyColumns(occupancyColumns(data), data) : occupancyColumns(data);
  const explanation=roomReviewExplanation(data), configured=configuredMetricStatus(data);
  const availability=<>{explanation&&<p>{explanation}</p>}{data?.availability?.generic_role_cameras>0&&<p>Some camera areas do not yet have a specific business role. <a href={withSite("/analytics/studio/",siteId)}>Review camera roles</a>.</p>}{configured.some(m=>!m.confirmed)&&<div className="ow-rows"><b>Configured measures not confirmed</b>{configured.filter(m=>!m.confirmed).map(m=><p key={m.key}>{m.label}: Not confirmed</p>)}</div>}</>;

  const intervalPanel=data?.availability?.schema==="room-review-availability-v1"&&data?.window?.state==="scheduled"&&!rooms.length
    ? <SavedIntervalPanel key={siteId+":"+data.date} siteId={siteId} date={data.date}/> : null;
  if (!data || (!rooms.length && !metrics.length) || !cols.length) {
    return <Section first={first} title={heading}>
      <Empty title={data ? "Room counts are not available for this day." : "Room counts could not be loaded."}>A missing count does not mean the room was empty. {explanation?null:"The reason could not be verified from the returned data."} <a href={withSite("/site-health/",siteId)}>Check monitoring</a>.</Empty>{availability}{intervalPanel}
    </Section>;
  }
  // 0182: an hour counts as counted only when its review recorded rooms (older reviews did not),
  // so a dash, not a zero, shows for hours reviewed before room counting began.
  const max = Math.max(1, ...rooms.flatMap((r) => Object.values(r.hours || {}).map((v) => Number(v?.max) || 0)));
  const top = busiestRoom(data);
  const cell = { padding: "6px 4px", textAlign: "center", fontVariantNumeric: "tabular-nums", minWidth: 34, borderRadius: 4 };
  return <Section first={first} title={heading}
    note={(data.date||"")+" · "+(data.window?.schedule_configured?"business-day hours":"calendar-day hours (schedule not configured)")+" · "+(data.timezone||"site time")+". Peak people seen in each camera view, not unique people or combined room totals. A dash means the count is not confirmed."}>
    {availability}{intervalPanel}
    <ActivityVisual key={requestKey} data={data} profile={profile}/>
    {profile&&<Metrics items={industryMetrics(profile, data)}/>}
    {["school","retail"].includes(profile)&&metrics.some(m=>["people_entered","people_left"].includes(m.key))&&<div style={{marginTop:16,marginBottom:16}}>
      <h3>{profile==="school"?"Gate movements during confirmed hours":"Entrance movements during confirmed hours"}</h3>
      <Metrics items={["people_entered","people_left"].map(k=>{const m=metrics.find(x=>x.key===k);return {label:k==="people_entered"?"Confirmed entries":"Confirmed exits",value:m?.total??null,note:m?m.confirmed_hours+" confirmed hours; crossings, not unique "+(profile==="school"?"students":"shoppers"):"No confirmed directional count"};})}/>
      {metrics.filter(m=>["people_entered","people_left"].includes(m.key)).map(m=><div key={m.key} style={{marginTop:12}}><Bars question={m.key==="people_entered"?"Entries by hour":"Exits by hour"} height={100} series={cols.map(h=>({label:slotLabel(data,h),value:m.hours?.[h]??null,gap:typeof m.hours?.[h]!=="number"}))}/></div>)}
    </div>}
    {top && top.max > 0 && <p style={{ fontSize: 14, margin: "0 0 10px" }}>
      Highest observed count: <b>{top.room}</b>, up to <b>{top.max}</b> {top.max === 1 ? "person" : "people"} at {slotLabel(data,top.hour)}.
      {metrics.filter(m=>typeof m.total==="number").map((m) => <span key={m.key}> · {m.label}: <b>{metricTotal(m)}</b></span>)}
    </p>}
    <p className="ow-muted" style={{marginBottom:8,fontSize:12}}>Hourly activity heatmap: darker violet means a higher observed count; striped cells are unverified.</p>
    <div className="ow-scroll-x" role="region" aria-label="Hourly activity heatmap" tabIndex={0}>
      <table className="ow-table ow-table-grid" style={{ minWidth: 150 + cols.length * 40 }}>
        <thead><tr><th className="ow-sticky-col">Room</th>{cols.map((h) => <th key={h} style={{ textAlign: "center", whiteSpace: "nowrap" }}>{slotLabel(data,h)}</th>)}</tr></thead>
        <tbody>
          {rooms.map((r) => <tr key={r.camera_id||r.room}>
            <td className="ow-sticky-col"><b>{r.room}</b></td>
            {cols.map((h) => {
              const v = r.hours?.[String(h)];
              const n = confirmedViewCount(v);
              return <td key={h} title={n === null ? "Count not confirmed" : String(n)+" at most"+(typeof v.avg==="number"?", "+v.avg.toFixed(1)+" on average":"")}
                style={{ ...cell, background: shade(n, max), color: n !== null && n / max > 0.6 ? "#fff" : !Number(n) ? "var(--ow-muted)" : undefined }}>
                {n === null ? "—" : n}
              </td>;
            })}
          </tr>)}
          {metrics.map((m) => <tr key={m.key}>
            <td className="ow-sticky-col"><b>{m.label}</b><br /><small className="ow-muted">{typeof m.total === "number" ? `${m.total} across ${m.confirmed_hours} confirmed hours` : "Hourly values only"}</small></td>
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
