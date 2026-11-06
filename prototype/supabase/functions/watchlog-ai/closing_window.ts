// 0207 audit: "Was anyone here after closing?" asked at 17:57 was answered for today ("no one after closing")
// although today's closing had not come yet; the owner meant last night. A question about after closing /
// after hours, asked before today's closing check (closing time + 30 minutes) or on a day the site does not
// work, is answered for the last completed working day - unless it says "today" or "tonight".
const AFTER_CLOSING = /after (closing|close|hours|working hours|office hours)|after-hours|afterhours|closing time|stay(ed)? late|left late|anyone (here|there|in)[^?]*after/;
const NOW_WORDS = /\btoday\b|\btonight\b|right now|this evening/;

function minutes(hhmm: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function closingQuestionUsesLastDay(
  prompt: string, nowLocal: string, closeTime: string | null | undefined, workingToday: boolean,
): boolean {
  const p = String(prompt || "").toLowerCase();
  if (!AFTER_CLOSING.test(p) || NOW_WORDS.test(p)) return false;
  if (!workingToday) return true;
  const now = minutes(nowLocal), close = minutes(closeTime);
  if (now === null || close === null) return false;
  return now < close + 30;
}

export function localClock(timeZone: string | undefined, at = new Date()): { hhmm: string; isoWeekday: number } {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timeZone || "UTC", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false,
    }).formatToParts(at);
    const get = (t: string) => parts.find((x) => x.type === t)?.value || "";
    const wd = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
    return { hhmm: `${get("hour")}:${get("minute")}`, isoWeekday: wd || 1 };
  } catch {
    return { hhmm: "00:00", isoWeekday: 1 };
  }
}
