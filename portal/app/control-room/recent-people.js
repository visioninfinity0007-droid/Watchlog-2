"use client";
// 0190: people the minute-level review confirmed in the last 24 hours, newest first, each with the
// recorder view it looked at. Replaces the raw recorder event feed; false alarms never appear.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import { Section, Empty } from "../owner/ui";
import { ZoomImage } from "../owner/evidence";

function clock(v, tz) {
  try { return new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(tz ? { timeZone: tz } : {}) }); }
  catch { return ""; }
}
function day(v, tz) {
  try { return new Date(v).toLocaleDateString([], { day: "numeric", month: "short", ...(tz ? { timeZone: tz } : {}) }); }
  catch { return ""; }
}

export default function RecentPeople({ siteId, tz, styles }) {
  const [rows, setRows] = useState(null);
  const [views, setViews] = useState({});

  useEffect(() => {
    let live = true;
    setRows(null); setViews({});
    if (!siteId) return undefined;
    (async () => {
      const r = await supabase().rpc("wl_my_recent_people", { p_site_id: siteId, p_limit: 8 });
      if (!live) return;
      const list = r.error ? [] : (r.data || []);
      setRows(list);
      for (const m of list.filter((x) => x.has_view)) {
        const v = await supabase().rpc("wl_my_moment_view", { p_moment_id: m.moment_id });
        if (!live) return;
        if (v.data?.image_b64) setViews((cur) => ({ ...cur, [m.moment_id]: "data:" + (v.data.content_type || "image/jpeg") + ";base64," + v.data.image_b64 }));
      }
    })();
    return () => { live = false; };
  }, [siteId]);

  if (rows === null) return null;
  return (
    <Section title="People seen recently" count={rows.length} note="Confirmed by WatchLog's review in the last 24 hours">
      {rows.length === 0 ? (
        <Empty title="No people confirmed in the last 24 hours.">Moments appear here once the recorder detects people and WatchLog confirms them.</Empty>
      ) : (
        <div className={styles.people}>
          {rows.map((m) => (
            <figure className={styles.person} key={m.moment_id}>
              {views[m.moment_id]
                ? <ZoomImage src={views[m.moment_id]} alt={`${m.camera} at ${clock(m.at, tz)}`} caption={`${m.camera} · ${clock(m.at, tz)}`} />
                : <div className={styles.personBlank} aria-hidden="true" />}
              <figcaption>
                <b>{m.camera}</b>
                <span>{day(m.at, tz)} · {clock(m.at, tz)} · {m.people === 1 ? "1 person" : `${m.people} people`}</span>
                {m.title && <em>{m.title}</em>}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </Section>
  );
}
