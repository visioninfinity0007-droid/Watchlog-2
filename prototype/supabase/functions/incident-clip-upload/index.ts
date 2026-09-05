import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "incident-clips";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceKey) return json({ error: "service unavailable" }, 503);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid request" }, 400);
  }

  const action = String(body.action || "ticket");
  const agentId = String(body.agent_id || "");
  const agentKey = String(body.agent_key || "");
  const requestId = String(body.request_id || "");
  if (!agentId || !agentKey || !requestId) return json({ error: "missing agent proof" }, 400);

  // verify_jwt is deliberately disabled for this function because a Site Agent
  // has no human JWT. The per-agent secret is validated inside the database;
  // the service role never leaves this Edge Function.
  const sb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: context, error: contextError } = await sb.rpc("wl_incident_clip_upload_context", {
    p_agent_id: agentId,
    p_agent_key: agentKey,
    p_request_id: requestId,
  });
  if (contextError || !context?.object_path) {
    return json({ error: "clip request is not authorized for this site agent" }, 403);
  }

  const path = String(context.object_path);
  if (action === "ticket") {
    // Request-scoped object names make overwrite safe here. It lets an agent
    // recover when Storage accepted the bytes but the final completion call
    // was interrupted before metadata could be marked ready.
    const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
    if (error || !data?.signedUrl || !data?.token) return json({ error: "could not prepare private clip upload" }, 500);
    return json({
      request_id: requestId,
      object_path: path,
      signed_url: data.signedUrl,
      token: data.token,
      max_bytes: Number(context.max_bytes || 50000000),
      content_type: "video/mp4",
    });
  }

  if (action === "complete") {
    const { data: info, error: infoError } = await sb.storage.from(BUCKET).info(path);
    if (infoError || !info) return json({ error: "uploaded clip could not be verified" }, 409);
    const bytes = Number(info.size || 0);
    const contentType = String(info.metadata?.mimetype || info.metadata?.contentType || "");
    if (!bytes || bytes > Number(context.max_bytes || 50000000)) {
      await sb.storage.from(BUCKET).remove([path]);
      return json({ error: "uploaded clip exceeded the evidence size limit" }, 413);
    }
    if (contentType !== "video/mp4") {
      await sb.storage.from(BUCKET).remove([path]);
      return json({ error: "uploaded evidence was not an MP4 clip" }, 415);
    }
    const { data: done, error: doneError } = await sb.rpc("wl_complete_incident_clip", {
      p_request_id: requestId,
      p_object_path: path,
      p_content_type: "video/mp4",
      p_bytes: bytes,
    });
    if (doneError) return json({ error: "clip uploaded but could not be finalized" }, 500);
    return json({ ok: true, bytes, expires_at: done?.expires_at || null });
  }

  return json({ error: "unknown action" }, 400);
});
