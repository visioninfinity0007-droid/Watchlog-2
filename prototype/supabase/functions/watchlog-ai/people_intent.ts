// People module (B5): questions about named staff, attendance, headcount, productivity or visitors are
// answered from WatchLog's people recognition (wl_my_attendance / wl_my_headcount /
// wl_my_people_productivity, owners and admins only), never by identifying anyone from camera views.
const PEOPLE = /\b(arriv\w*|came in|reached|left the office|went home|leave|left|late|early|attendance|present|absent|on time|who (is|was|came)|staff|employee|headcount|head count|how many (people|staff|visitors)|visitors?|on site now)\b/;
const PRODUCTIVITY = /\b(productiv\w*|work area|at (his|her|their) desk|desk|hours (worked|on site)|hours did \w+ work|worked|working hours|time away|away from|staffed|after.?hours)\b/;

export function peopleIntent(prompt: string): boolean {
  const p = String(prompt || "").toLowerCase();
  return PEOPLE.test(p) || PRODUCTIVITY.test(p);
}

export function productivityIntent(prompt: string): boolean {
  return PRODUCTIVITY.test(String(prompt || "").toLowerCase());
}

/** Which day a people question is about: yesterday when it says so, otherwise today. */
export function peopleDay(prompt: string, today: string, yesterday: string): string {
  return /\byesterday\b/.test(String(prompt || "").toLowerCase()) ? yesterday : today;
}

/** The period of a productivity question: this month or 30 days when it says so, otherwise the last 7 days. */
export function productivityPeriod(prompt: string, today: string): { from: string; to: string } {
  const p = String(prompt || "").toLowerCase();
  const d = new Date(today + "T00:00:00Z");
  const iso = (x: Date) => x.toISOString().slice(0, 10);
  if (/\bthis month\b/.test(p)) return { from: today.slice(0, 8) + "01", to: today };
  if (/\blast month\b/.test(p)) {
    const start=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-1,1));
    const end=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),0));
    return {from:iso(start),to:iso(end)};
  }
  const days = /\b(30 days|month|last month)\b/.test(p) ? 30 : /\b(today)\b/.test(p) ? 1 : 7;
  return { from: iso(new Date(d.getTime() - (days - 1) * 86400000)), to: today };
}
