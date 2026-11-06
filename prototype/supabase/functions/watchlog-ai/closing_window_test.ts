// deno test prototype/supabase/functions/watchlog-ai/closing_window_test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { closingQuestionUsesLastDay, localClock } from "./closing_window.ts";

Deno.test("an after-closing question before today's closing check means the last working day", () => {
  assertEquals(closingQuestionUsesLastDay("Was anyone here after closing?", "17:57", "19:00:00", true), true);
  assertEquals(closingQuestionUsesLastDay("Was anyone here after closing?", "19:45", "19:00:00", true), false);
  assertEquals(closingQuestionUsesLastDay("Was anyone here after closing today?", "17:57", "19:00:00", true), false);
  assertEquals(closingQuestionUsesLastDay("Any after-hours activity?", "10:00", "19:00", false), true);
  assertEquals(closingQuestionUsesLastDay("Which area was busiest?", "17:57", "19:00", true), false);
});

Deno.test("local clock in the site's time zone", () => {
  const c = localClock("Asia/Karachi", new Date("2026-11-06T12:57:00Z"));
  assertEquals(c.hhmm, "17:57");
  assertEquals(c.isoWeekday, 5);
});
