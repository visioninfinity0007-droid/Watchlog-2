"use client";

// 0196 (general analytics): the closing check - 30 minutes after closing, were doors shut, lights off and
// nobody inside? One line per camera area, problems first. Site time.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { Section, Row, Empty, Loading } from "./ui";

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

export default function ClosingCheck({ siteId, date, title }) {
  const [data, setData] = useState(undefined);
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
  const at = data.check_at_local ? ` · ${data.check_at_local} site time` : "";
  if (data.status === "later") {
    return <Section title={heading} note={"Doors, lights and people after closing" + at}>
      <Empty title={`The closing check runs at ${data.check_at_local}, 30 minutes after closing.`} />
    </Section>;
  }
  if (data.status === "not_checked") {
    return <Section title={heading} note={"Doors, lights and people after closing" + at}>
      <Empty title={"No closing check was saved for " + dayLabel(data.date) + "."}>WatchLog checks doors, lights and people at {data.check_at_local || "30 minutes after closing"} on each working day.</Empty>
    </Section>;
  }
  const head = closingHeadline(data);
  return <Section title={heading} count={data.problems || null} note={"Doors, lights and people after closing" + at}>
    <div className="ow-rows">
      {head && <Row tone={head.tone} title={head.title} body={data.summary || head.body} />}
      {(data.cameras || []).map((c, i) => <Row key={i} compact tone={c.problem ? "warn" : "ok"} title={c.area}
        body={c.note || null} meta={[closingLine(c)]} />)}
    </div>
  </Section>;
}
