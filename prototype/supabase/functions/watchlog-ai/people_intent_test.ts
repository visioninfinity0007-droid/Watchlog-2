// deno test prototype/supabase/functions/watchlog-ai/people_intent_test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { peopleDay, peopleIntent, productivityIntent, productivityPeriod } from "./people_intent.ts";

Deno.test("people questions use the People module", () => {
  for (const q of ["When did Ahmed arrive?", "Who was late today?", "How many visitors came?", "Is Salman on site now?",
                   "Show yesterday's attendance", "What time did the staff leave?", "How productive was Ahmed this week?",
                   "How many hours did Bilal work?"]) {
    assertEquals(peopleIntent(q), true, q);
  }
  for (const q of ["Which area was busiest?", "Was the closing check done?", "Show camera health"]) {
    assertEquals(peopleIntent(q), false, q);
  }
});

Deno.test("productivity questions also read the productivity figures", () => {
  assertEquals(productivityIntent("How productive was Ahmed this week?"), true);
  assertEquals(productivityIntent("How long was Bilal away from his desk?"), true);
  assertEquals(productivityIntent("When did Ahmed arrive?"), false);
});

Deno.test("yesterday's attendance means yesterday", () => {
  assertEquals(peopleDay("Who was late yesterday?", "2026-11-07", "2026-11-06"), "2026-11-06");
  assertEquals(peopleDay("When did Ahmed arrive?", "2026-11-07", "2026-11-06"), "2026-11-07");
});

Deno.test("productivity period: last 7 days, this month, 30 days, today", () => {
  assertEquals(productivityPeriod("How productive was Ahmed?", "2026-11-07"), { from: "2026-11-01", to: "2026-11-07" });
  assertEquals(productivityPeriod("Hours worked this month", "2026-11-07"), { from: "2026-11-01", to: "2026-11-07" });
  assertEquals(productivityPeriod("Productivity over 30 days", "2026-11-07"), { from: "2026-10-09", to: "2026-11-07" });
  assertEquals(productivityPeriod("Who was productive today?", "2026-11-07"), { from: "2026-11-07", to: "2026-11-07" });
});

Deno.test("calendar month boundaries remain exact across years and leap days",()=>{
  assertEquals(productivityPeriod("Hours observed last month","2026-01-10"),{from:"2025-12-01",to:"2025-12-31"});
  assertEquals(productivityPeriod("Hours observed last month","2024-03-10"),{from:"2024-02-01",to:"2024-02-29"});
  assertEquals(productivityPeriod("Hours observed this month","2026-11-28"),{from:"2026-11-01",to:"2026-11-28"});
});
