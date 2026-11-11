// One way to write times in the portal (2026-11-11 design pass).
// Every timestamp is shown in the SITE's local time (DESIGN_STANDARDS: "Every timestamp shows the
// site's local time"), 12-hour with a lower-case am/pm, day before month: "7:29 pm", "9 Nov, 7:29 pm",
// "9 Nov 2026". Admin pages, which span customers, use Pakistan time and say so with "PKT".
export const DEFAULT_TZ = "Asia/Karachi";

function parts(v, tz, opts) {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const o = {};
    for (const p of new Intl.DateTimeFormat("en-GB", { timeZone: tz || DEFAULT_TZ, ...opts }).formatToParts(d)) o[p.type] = p.value;
    return o;
  } catch { return null; }
}
function clock(o) {
  const h = Number(o.hour);
  return (h % 12 || 12) + ":" + o.minute + " " + (h < 12 ? "am" : "pm");
}
const T = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
// Fixed month names: browsers disagree on "Sep" vs "Sept".
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const mon = o => MONTHS[Number(o.month) - 1] || o.month;

/** "7:29 pm" */
export function siteTime(v, tz, fallback = "—") {
  const o = parts(v, tz, T);
  return o ? clock(o) : fallback;
}
/** "9 Nov, 7:29 pm"; adds the year when it is not this year. */
export function siteDateTime(v, tz, fallback = "—") {
  const o = parts(v, tz, { day: "numeric", month: "numeric", year: "numeric", ...T });
  if (!o) return fallback;
  const thisYear = String(new Date().getFullYear());
  return Number(o.day) + " " + mon(o) + (o.year !== thisYear ? " " + o.year : "") + ", " + clock(o);
}
/** "9 Nov 2026" (a timestamp) */
export function siteDate(v, tz, fallback = "—") {
  const o = parts(v, tz, { day: "numeric", month: "numeric", year: "numeric" });
  return o ? Number(o.day) + " " + mon(o) + " " + o.year : fallback;
}
/** "9 Nov 2026" for a plain calendar date such as "2026-11-09" (no time zone shift). */
export function calendarDate(ymd, fallback = "—") {
  if (!ymd) return fallback;
  const m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return fallback;
  return siteDate(m[1] + "-" + m[2] + "-" + m[3] + "T12:00:00Z", "UTC", fallback);
}
/** Admin: "9 Nov, 7:29 pm PKT" */
export function adminDateTime(v, fallback = "Never") {
  const s = siteDateTime(v, DEFAULT_TZ, "");
  return s ? s + " PKT" : fallback;
}
/** Thousands separators: 52050 -> "52,050" */
export function count(v, fallback = "0") {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString("en-PK") : fallback;
}
/** A plain clock string from the data ("19:23", "08:34:10") written the portal way: "7:23 pm". Other text is returned unchanged. */
export function clock12(s) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(s ?? "").trim());
  if (!m) return s;
  const h = Number(m[1]);
  return (h % 12 || 12) + ":" + m[2] + " " + (h < 12 ? "am" : "pm");
}
