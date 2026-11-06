// People module (B5): questions about named staff, attendance, headcount or visitors are answered from
// WatchLog's people recognition (wl_my_attendance / wl_my_headcount, owners and admins only), never by
// identifying anyone from camera views.
const PEOPLE = /\b(arriv\w*|came in|reached|left the office|went home|leave|left|late|early|attendance|present|absent|on time|who (is|was|came)|staff|employee|headcount|head count|how many (people|staff|visitors)|visitors?|on site now)\b/;

export function peopleIntent(prompt: string): boolean {
  return PEOPLE.test(String(prompt || "").toLowerCase());
}

/** Which day a people question is about: yesterday when it says so, otherwise today. */
export function peopleDay(prompt: string, today: string, yesterday: string): string {
  return /\byesterday\b/.test(String(prompt || "").toLowerCase()) ? yesterday : today;
}
