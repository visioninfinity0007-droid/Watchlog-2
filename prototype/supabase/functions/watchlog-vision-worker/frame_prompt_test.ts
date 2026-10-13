// deno test frame_prompt_test.ts
// The frame prompt stays inside the private model's budget at production context sizes.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  FRAME_PROMPT_MAX_CHARS,
  frameCameraContext,
  frameIntelligence,
  framePrompt,
  OLLAMA_NUM_CTX,
  OLLAMA_NUM_PREDICT,
} from "./frame_prompt.ts";

const pad = (n: number) => "x".repeat(n);

// Shaped like Chai Wala's 2026-10-13 context: 17.5k characters of restaurant intelligence (most
// of it report-time definitions), 8 cameras of camera context, long guidance and priorities.
const chaiwalaLike = {
  site_type: "restaurant",
  camera: "Floor 1",
  channel: "1",
  camera_purpose: "dining",
  captured_at: "2026-10-12T17:44:21Z",
  timezone: "Asia/Karachi",
  business_context: {
    site_type: "restaurant",
    ai_context_note: pad(1264),
    owner_insight_priorities: Array.from({ length: 12 }, () => pad(70)),
    camera_context: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [String(i + 1), { name: `Cam ${i + 1}`, role: pad(250) }])),
    restaurant_intelligence_context: {
      report_windows: pad(3764), metric_definitions: pad(3535), response_policy: pad(1885),
      camera_role_policy: { dining_floor: pad(300), kitchen: pad(300), cash_counter: pad(300), service_access: pad(300), office_security: pad(300), service_handoff: pad(300) },
      virtual_table_areas: pad(1396), analytics_quality: pad(1267), monitoring_truth: pad(658), service_day: pad(615),
      daily_report_structure: pad(503), calibration: pad(479), vision_policy: pad(468), business_identity: pad(386),
      evidence_classes: pad(303), purpose: pad(113), schema: "restaurant-intelligence.v1",
    },
    restaurant_analytics: { enabled: true, camera_role: "dining_floor", config: pad(193), tables: Array.from({ length: 6 }, (_, i) => ({ table_key: `T${i}`, roi: pad(40) })) },
  },
};

Deno.test("a Chai Wala-sized frame prompt fits the model budget", () => {
  const prompt = framePrompt(chaiwalaLike);
  assert(prompt.length <= FRAME_PROMPT_MAX_CHARS, `prompt is ${prompt.length} characters`);
  // ~3.85 characters per token was measured on production prompts; dense JSON can be ~3.
  const promptTokens = Math.ceil(prompt.length / 3);
  const systemTokens = Math.ceil(5600 / 3.5);
  assert(systemTokens + promptTokens + 256 + OLLAMA_NUM_PREDICT <= OLLAMA_NUM_CTX,
    `${systemTokens}+${promptTokens}+256+${OLLAMA_NUM_PREDICT} > ${OLLAMA_NUM_CTX}`);
});

Deno.test("report-time definitions are not sent with a frame", () => {
  const prompt = framePrompt(chaiwalaLike);
  for (const key of ["report_windows", "metric_definitions", "response_policy", "daily_report_structure", "analytics_quality"]) {
    assert(!prompt.includes(`"${key}"`), `${key} leaked into the frame prompt`);
  }
  assert(prompt.includes('"vision_policy"') && prompt.includes('"evidence_classes"'));
});

Deno.test("only this camera's role policy and context are sent", () => {
  const out = frameIntelligence(chaiwalaLike.business_context.restaurant_intelligence_context, "kitchen");
  assertEquals(Object.keys(out.camera_role_policy), ["kitchen"]);
  assert(out.virtual_table_areas === undefined && out.calibration === undefined, "table geometry sent to a kitchen camera");
  assertEquals(Object.keys(frameCameraContext(chaiwalaLike.business_context.camera_context, "7")), ["7"]);
  assertEquals(frameCameraContext({ note: "office" }, "3"), { note: "office" });
});

Deno.test("an office site with no restaurant context still builds a prompt", () => {
  const prompt = framePrompt({ site_type: "office", camera: "Reception", channel: 1, business_context: { camera_context: {} } });
  assert(prompt.includes("SITE_TYPE: office") && prompt.includes('RESTAURANT_INTELLIGENCE_CONTEXT: {}'));
});
