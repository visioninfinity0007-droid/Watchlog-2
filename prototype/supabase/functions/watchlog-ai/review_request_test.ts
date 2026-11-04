import { assert, assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { reviewRequestAck, reviewRequestRefused, visualReviewIntent } from "./review_request.ts";

Deno.test("questions about a particular person go to the camera review queue", () => {
  for (const q of [
    "How long did the man in the blue shirt stay at reception?",
    "How much time did the visitor spend in the director's office today?",
    "The guard at the gate, how long was he away?",
    "What did the delivery rider do after 3 pm?",
    "Where did the woman go after she left reception?",
    "When did the visitor leave?",
    "Who was the person wearing a red cap near the armory?",
    "Please check the cameras for the armory around 2 pm",
    "Look at the footage from reception this morning",
    "Show me the video of who was at the Reception Main Entrance at 8:19 pm today and what they were doing.",
    "Send me the clip of the armory gate around 9 pm",
    "Can I get the recording from the directors office at 3:15?",
    "Who was at the armory gate at 10 pm?",
    "Who came into reception after lunch?",
    "what the guard was doing at the gate at 7",
  ]) assert(visualReviewIntent(q), q);
});

Deno.test("questions the day's figures answer stay with Ask WatchLog", () => {
  for (const q of [
    "When was activity first observed today?",
    "Was anyone here after closing?",
    "What changed from the previous working days?",
    "Was yesterday fully monitored?",
    "Are all my cameras recording right now?",
    "Which cameras need attention, and why?",
    "Explain the last completed working-day office report.",
    "Is the recorder recording all cameras?",
    "How many videos are saved?",
    "Who has access to this account?",
    "hi",
  ]) assert(!visualReviewIntent(q), q);
});

Deno.test("the customer is told the request was received and when to expect the answer", () => {
  const a = reviewRequestAck();
  assertMatch(a.answer, /received/);
  assertMatch(a.answer, /within 60 minutes/);
  assertEquals(a.cards, []);
  assertMatch(reviewRequestRefused("too many open requests for this site").answer, /several questions waiting/);
  // Customer wording never names internals.
  for (const text of [a.answer, reviewRequestRefused("x").answer]) {
    assert(!/chatgpt|connector|queue|database|rpc|still|snapshot/i.test(text), text);
  }
});
