/**
 * A restaurant service-day is named for its OPENING date, including after-midnight trade.
 * Pure helper: no I/O, credentials, site IDs or database writes.
 * Returns null when the image belongs to a known off-service interval.
 * The site-configured database-resolved time window remains the final authority.
 */
export function serviceDayForCapturedAt(
  capturedAt: string,
  timeZone: string,
  context: {open_time?: string | null; close_time?: string | null; overnight?: boolean | null} = {},
): string | null {
  const when = new Date(capturedAt);
  if (Number.isNaN(when.valueOf())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(when);
  const read = (key: string) => parts.find(x => x.type === key)?.value || '';
  const day = `${read('year')}-${read('month')}-${read('day')}`;
  const clock = Number(read('hour')) * 60 + Number(read('minute'));
  const minutes = (value: string | null | undefined): number | null => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    if (!m) return null;
    const h = Number(m[1]), min = Number(m[2]);
    return h >= 0 && h <= 23 && min <= 59 ? h * 60 + min : null;
  };
  const open = minutes(context.open_time);
  const close = minutes(context.close_time);
  // Non-restaurant sites or absent schedule use their local calendar date.
  if (open === null || close === null) return day;
  const overnight = context.overnight === true || close <= open;
  if (!overnight) return clock >= open && clock < close ? day : null;
  if (clock >= open) return day;
  if (clock < close) {
    const prior = new Date(`${day}T12:00:00Z`);
    prior.setUTCDate(prior.getUTCDate() - 1);
    return prior.toISOString().slice(0, 10);
  }
  return null;
}