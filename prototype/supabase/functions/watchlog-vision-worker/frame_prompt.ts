// Frame prompt for the private camera-frame reviewer, bounded to fit the model's context.
//
// Field (2026-10-13): Chai Wala frames sent 7.3k-8.1k tokens (site, camera and report-time
// restaurant context) to a 4096-token gemma3:4b context. Ollama logged "truncating input prompt
// ... keep=4", so the reviewer instructions were cut away, and on the CPU-only server the
// oversized prompt alone outran the 110 s request limit: no frame completed after 29 September.
// A frame review needs this camera's context and the vision rules, not the daily-report
// definitions, so only frame-relevant context is sent and every part is bounded.

// deno-lint-ignore no-explicit-any
type Json = any;

// Private (Ollama) model limits. Worst case with the limits below: SYSTEM ~1.4k tokens, the frame
// prompt <= ~6.5k characters (<= ~2k tokens even for dense JSON), the image 256 tokens and the
// answer 600 tokens: about 4.3k, inside 5120. A stored review is ~500 characters (max 776), far
// below the 600-token answer cap, which only stops a runaway generation on the CPU-only model.
export const OLLAMA_NUM_CTX = 5120;
export const OLLAMA_NUM_PREDICT = 600;

export const FRAME_CONTEXT_KEYS = ["vision_policy", "evidence_classes", "calibration", "virtual_table_areas"];
const TABLE_ROLES = new Set(["dining_floor"]);
export const FRAME_LIMITS = { guidance: 600, camera: 800, priorities: 600, intelligence: 3000, analytics: 1000 };
// Upper bound on the frame prompt (all limits plus the fixed lines and truncation markers).
export const FRAME_PROMPT_MAX_CHARS = 6800;

export function clip(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return text.length <= max ? text : `${text.slice(0, max)}…(truncated)`;
}

/** Only the restaurant intelligence a single frame review uses, for this camera's role. */
export function frameIntelligence(ric: Json, role: string | null): Json {
  const out: Json = {};
  if (!ric || typeof ric !== "object") return out;
  for (const key of FRAME_CONTEXT_KEYS) {
    if (ric[key] === undefined) continue;
    // Table geometry and calibration only help a camera that sees the dining tables.
    if ((key === "virtual_table_areas" || key === "calibration") && role && !TABLE_ROLES.has(role)) continue;
    out[key] = ric[key];
  }
  const policy = ric.camera_role_policy;
  if (policy && typeof policy === "object" && role && policy[role] !== undefined) {
    out.camera_role_policy = { [role]: policy[role] };
  }
  return out;
}

/** This camera's entry when the context is keyed by channel; otherwise the context as given. */
export function frameCameraContext(cameraContext: Json, channel: unknown): Json {
  if (!cameraContext || typeof cameraContext !== "object") return {};
  const key = String(channel ?? "");
  return key && cameraContext[key] !== undefined ? { [key]: cameraContext[key] } : cameraContext;
}

export function framePrompt(item: Json): string {
  const bc = item.business_context || {};
  const restaurant = bc.restaurant_analytics || null;
  const role = restaurant?.camera_role ? String(restaurant.camera_role) : null;
  return [
    `SITE_TYPE: ${String(item.site_type || bc.site_type || "other").slice(0, 40)}`,
    `CAMERA: ${String(item.camera || "Camera").slice(0, 80)} (channel ${String(item.channel ?? "?").slice(0, 20)})`,
    `CAMERA_PURPOSE: ${String(item.camera_purpose || "general").slice(0, 80)}`,
    `CAPTURED_AT: ${String(item.captured_at || "").slice(0, 40)}`,
    `SITE_TIMEZONE: ${String(item.timezone || "UTC").slice(0, 40)}`,
    `SITE_GUIDANCE: ${clip(String(bc.ai_context_note || ""), FRAME_LIMITS.guidance)}`,
    `CAMERA_CONTEXT: ${clip(frameCameraContext(bc.camera_context, item.channel), FRAME_LIMITS.camera)}`,
    `OWNER_PRIORITIES: ${clip(bc.owner_insight_priorities || [], FRAME_LIMITS.priorities)}`,
    `RESTAURANT_INTELLIGENCE_CONTEXT: ${clip(frameIntelligence(bc.restaurant_intelligence_context, role), FRAME_LIMITS.intelligence)}`,
    `RESTAURANT_ANALYTICS: ${clip(restaurant, FRAME_LIMITS.analytics)}`,
    "RESTAURANT_REPORTING_RULE: Build evidence for de-duplicated table sessions, represented-period covers, neutral party-size mix, service responsiveness, visible service-team activity and security/safety candidate review. Never infer customer demographics or staff identity from appearance.",
    "Return the JSON review now.",
  ].join("\n");
}
