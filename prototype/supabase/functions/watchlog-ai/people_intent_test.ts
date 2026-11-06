// deno test prototype/supabase/functions/watchlog-ai/people_intent_test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { peopleDay, peopleIntent } from "./people_intent.ts";

Deno.test("people questions use the People module", () => {
  for (const q of ["When did Ahmed arrive?", "Who was late today?", "How many visitors came?", "Is Salman on site now?",
                   "Show yesterday's attendance", "What time did the staff leave?"]) {
    assertEquals(peopleIntent(q), true, q);
  }
  for (const q of ["Which area was busiest?", "Was the closing check done?", "Show camera health"]) {
    assertEquals(peopleIntent(q), false, q);
  }
});

Deno.test("yesterday's attendance means yesterday", () => {
  assertEquals(peopleDay("Who was late yesterday?", "2026-11-07", "2026-11-06"), "2026-11-06");
  assertEquals(peopleDay("When did Ahmed arrive?", "2026-11-07", "2026-11-06"), "2026-11-07");
});
