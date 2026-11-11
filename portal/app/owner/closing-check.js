"use client";

// 0196 (general analytics): the closing check - 30 minutes after closing, were doors shut, lights off and
// nobody inside? One line per camera area, problems first. Site time.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { Section, Row, Empty, Loading } from "./ui";
import { clock12 } from "../time";

const DOORS = { closed: "Doors closed", open: "Door open", none: null, not_visible: "Doors not visible" };
const LIGHTS = { off: "Lights off", on: "Lights on", not_visible: "Lights not visible" };

export function closingLine(c) {
  const people = c.people === null || c.people === undefined ? null
    : c.people === 0 ? "Nobody inside" : c.people === 1 ? "1 person inside" : `${c.people} people inside`;
  return [DOORS[c.doors], LIGHTS[c.lights], people].filter(Boolean).join(" · ");
}

export function closingHeadline(d) {
  if (!d) return null;
  if (d.status === "all_clear") return { tone: "ok", title: "All closed", body: "Doors shut, lights off and nobody inside after closing." };
  if (d.status === "attention") return { tone: "warn", title: d.problems === 1 ? "1 area needs a look" : `${d.problems} areas need a look`, body: "Something was left open, on or occupied after closing." };
  if (d.status === "unclear") return { tone: "unknown", title: "Could not be confirmed", body: "The camera views after closing did not show doors, lights or people clearly." };
  return null;
}

function dayLabel(d) {
  if (!d) return "this day";
  try { return new Intl.DateTimeFormat("en-PK", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(d + "T00:00:00Z")); }
  catch { return String(d); }
}

// Home (compact): areas with people inside or an open door first, at most three; the rest behind a toggle.
export function shownCameras(cameras, compact) {
  if (!compact) return cameras;
  const rank = (c) => (Number(c.people) > 0 ? 0 : /open/i.test(String(c.doors || "")) ? 1 : c.problem ? 2 : 3);
  return [...cameras].sort((a, b) => rank(a) - rank(b)).slice(0, 3);
}

export default function ClosingCheck({ siteId, date, title, compact }) {
  const [data, setData] = useState(undefined);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setData(undefined);
    if (!siteId) return undefined;
    supabase().rpc("wl_my_closing_check", { p_site_id: siteId, p_date: date || null })
      .then((r) => { if (live) setData(r.error ? null : r.data); });
    return () => { live = false; };
  }, [siteId, date]);

  const heading = title || "Closing check";
  if (data === undefined) return <Section title={heading}><Loading label="Loading the closing check" /></Section>;
  if (!data || data.status === "no_check") return null;   // no working hours set, or the site does not work that day
  const at = data.check_at_local ? ` · ${clock12(data.check_at_local)} site time` : "";
  if (data.status === "later") {
    return <Section title={heading} note={"Doors, lights and people after closing" + at}>
      <Empty title={`The closing check runs at ${clock12(data.check_at_local)}, 30 minutes after closing.`} />
    </Section>;
  }
  if (compact && (data.status === "later" || data.status === "not_checked")) return null;   // Home: no filler
  if (data.status === "not_checked") {
    return <Section title={heading} note={"Doors, lights and people after closing" + at}>
      <Empty title={"No closing check was saved for " + dayLabel(data.date) + "."}>WatchLog checks doors, lights and people at {clock12(data.check_at_local) || "30 minutes after closing"} on each working day.</Empty>
    </Section>;
  }
  const head = closingHeadline(data);
  return <Section title={heading} count={data.problems || null} note={"Doors, lights and people after closing" + at}>
    <div className="ow-rows">
      {head && <Row tone={head.tone} title={head.title} body={data.summary || head.body} />}
      {shownCameras(data.cameras || [], compact && !all).map((c, i) => <Row key={i} compact tone={c.problem ? "warn" : "ok"} title={c.area}
        body={c.note || null} meta={[closingLine(c)]} />)}
    </div>
    {compact && (data.cameras || []).length > shownCameras(data.cameras || [], true).length && <button type="button" className="ow-link"
      style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? "Show fewer areas" : `Show all ${(data.cameras || []).length} areas`}</button>}
  </Section>;
}
