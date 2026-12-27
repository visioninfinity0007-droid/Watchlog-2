"""WatchLog review connector: a remote MCP server for the operator's ChatGPT routines.

ChatGPT connects over streamable HTTP at /mcp and signs in with OAuth (authorization code + PKCE,
dynamic client registration). Only WatchLog platform admins can authorise it. Every tool goes
through the wl_review_* database functions (migration 0171) as the least-privilege role
`watchlog_reviewer`; the database, not this server or the model, enforces image permission and
single-site scope. Nothing here is customer-facing except the daily compile, which passes the
report wording guard on save.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import sqlite3
import time
from collections import defaultdict, deque
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import httpx
import psycopg
from mcp.server.auth.provider import (AccessToken, AuthorizationCode, AuthorizationParams, RefreshToken,
                                      construct_redirect_uri)
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.fastmcp import FastMCP, Image
from mcp.server.transport_security import TransportSecuritySettings
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from mcp.types import ToolAnnotations
from starlette.requests import Request
from starlette.responses import HTMLResponse, RedirectResponse, Response

import review_budget

PUBLIC_URL = os.environ["PUBLIC_URL"].rstrip("/")            # e.g. https://mcp.watchlog.example
DATABASE_URL = os.environ["DATABASE_URL"]                     # watchlog_reviewer, sslmode=require
AUTH_URL = os.environ["AUTH_URL"].rstrip("/")                 # WatchLog Supabase auth, .../auth/v1
AUTH_ANON_KEY = os.environ["AUTH_ANON_KEY"]                   # public client key of that auth service
DATA = Path(os.environ.get("DATA_DIR", "/data"))
SCOPE = "review"
ACCESS_TTL = 3600
REFRESH_TTL = 90 * 86400
RULES = json.loads((Path(__file__).with_name("harness_rules.generated.json")).read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------------------------
# OAuth storage (SQLite on a volume: registered ChatGPT clients must stay valid across restarts)

@contextmanager
def _db():
    DATA.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DATA / "oauth.db")
    try:
        c.executescript("""
      create table if not exists clients (client_id text primary key, info text not null);
      create table if not exists pending (id text primary key, data text not null, expires real not null);
      create table if not exists codes   (code text primary key, data text not null, expires real not null);
      create table if not exists tokens  (hash text primary key, kind text not null, data text not null, expires real not null);
    """)
        with c:
            yield c
    finally:
        c.close()


def _h(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Provider:
    """OAuthAuthorizationServerProvider backed by SQLite; sign-in is the WatchLog login page."""

    async def get_client(self, client_id: str) -> OAuthClientInformationFull | None:
        with _db() as c:
            row = c.execute("select info from clients where client_id = ?", (client_id,)).fetchone()
        return OAuthClientInformationFull.model_validate_json(row[0]) if row else None

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        with _db() as c:
            c.execute("insert or replace into clients values (?, ?)", (client_info.client_id, client_info.model_dump_json()))

    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams) -> str:
        rid = secrets.token_urlsafe(24)
        data = {"client_id": client.client_id, "params": params.model_dump(mode="json")}
        with _db() as c:
            c.execute("delete from pending where expires < ?", (time.time(),))
            c.execute("insert into pending values (?, ?, ?)", (rid, json.dumps(data), time.time() + 600))
        return f"{PUBLIC_URL}/login?req={rid}"

    async def load_authorization_code(self, client: OAuthClientInformationFull, authorization_code: str):
        with _db() as c:
            row = c.execute("select data from codes where code = ? and expires > ?", (authorization_code, time.time())).fetchone()
        if not row:
            return None
        code = AuthorizationCode.model_validate_json(row[0])
        return code if code.client_id == client.client_id else None

    def _issue(self, client_id: str, scopes: list[str], resource: str | None, subject: str | None) -> OAuthToken:
        access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(40)
        now = int(time.time())
        base = {"client_id": client_id, "scopes": scopes, "resource": resource, "subject": subject}
        with _db() as c:
            c.execute("insert into tokens values (?, 'access', ?, ?)",
                      (_h(access), json.dumps({**base, "token": "", "expires_at": now + ACCESS_TTL, "pair": _h(refresh)}), now + ACCESS_TTL))
            c.execute("insert into tokens values (?, 'refresh', ?, ?)",
                      (_h(refresh), json.dumps({**base, "token": "", "expires_at": now + REFRESH_TTL, "pair": _h(access)}), now + REFRESH_TTL))
            c.execute("delete from tokens where expires < ?", (now,))
        return OAuthToken(access_token=access, expires_in=ACCESS_TTL, scope=" ".join(scopes), refresh_token=refresh)

    async def exchange_authorization_code(self, client: OAuthClientInformationFull, authorization_code: AuthorizationCode) -> OAuthToken:
        with _db() as c:
            c.execute("delete from codes where code = ?", (authorization_code.code,))
        return self._issue(client.client_id, authorization_code.scopes or [SCOPE], authorization_code.resource, authorization_code.subject)

    def _load(self, token: str, kind: str) -> dict | None:
        with _db() as c:
            row = c.execute("select data from tokens where hash = ? and kind = ? and expires > ?", (_h(token), kind, time.time())).fetchone()
        return json.loads(row[0]) if row else None

    async def load_refresh_token(self, client: OAuthClientInformationFull, refresh_token: str):
        d = self._load(refresh_token, "refresh")
        if not d or d["client_id"] != client.client_id:
            return None
        return RefreshToken(token=refresh_token, client_id=d["client_id"], scopes=d["scopes"], expires_at=d["expires_at"],
                            resource=d["resource"], subject=d["subject"])

    async def exchange_refresh_token(self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]) -> OAuthToken:
        await self.revoke_token(refresh_token)          # rotate: the old refresh token stops working
        return self._issue(client.client_id, scopes or refresh_token.scopes, refresh_token.resource, refresh_token.subject)

    async def load_access_token(self, token: str):
        d = self._load(token, "access")
        if not d:
            return None
        return AccessToken(token=token, client_id=d["client_id"], scopes=d["scopes"], expires_at=d["expires_at"],
                           resource=d["resource"], subject=d["subject"])

    async def revoke_token(self, token) -> None:
        h = _h(token.token)
        with _db() as c:
            row = c.execute("select data from tokens where hash = ?", (h,)).fetchone()
            c.execute("delete from tokens where hash = ?", (h,))
            if row:
                c.execute("delete from tokens where hash = ?", (json.loads(row[0]).get("pair", ""),))


provider = Provider()
HOST = PUBLIC_URL.split("://", 1)[1]
mcp = FastMCP(
    "WatchLog Review",
    instructions=(
        "WatchLog camera-review tools for the operator's scheduled routines. Hourly: list_sites, then for each site "
        "check hourly_mode. For intervals follow the authorized quarter-hour routine only. Inspect offered frames "
        "with get_stills in batches of up to six. Save each claimed quarter before starting the next. "
        "Check get_intervals after any uncertain save. Only if still pending with your own live claim, "
        "retry the same reviewed observations once. Never submit empty observations to clear a failure. "
        "Check all four statuses with get_review_quarters. For authorized recovery only, "
        "retry listed expired claims after current work, at most two across the run. Obtain a fresh claim "
        "before inspecting any offered evidence. The clock aggregates saved quarters. For legacy use get_hour "
        "and save_hour_review. Daily: get_day "
        "for yesterday's business date, compile, then publish_day_report. Follow get_rules for every sentence an owner "
        "may read, and its incident_guide (what to look for at every site and how loud to be) in every review. "
        "Missing coverage is unknown, never quiet. Never identify a person."
    ),
    auth_server_provider=provider,
    auth=AuthSettings(
        issuer_url=PUBLIC_URL,
        resource_server_url=f"{PUBLIC_URL}/mcp",
        validate_token_resource=False,
        required_scopes=[SCOPE],
        client_registration_options=ClientRegistrationOptions(enabled=True, valid_scopes=[SCOPE], default_scopes=[SCOPE]),
        revocation_options=RevocationOptions(enabled=True),
    ),
    host="0.0.0.0",
    port=8080,
    stateless_http=True,
    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=[HOST, f"{HOST}:443"],
                                                 allowed_origins=["https://chatgpt.com", "https://chat.openai.com", PUBLIC_URL]),
)


# ---------------------------------------------------------------------------------------------
# Sign-in page (the only human step): WatchLog platform admins authorise ChatGPT once.

_attempts: dict[str, deque] = defaultdict(deque)
PAGE = """<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect ChatGPT to WatchLog</title>
<style>body{{font-family:system-ui,sans-serif;max-width:380px;margin:12vh auto;padding:0 16px;color:#111}}
input,button{{width:100%;padding:10px;margin:6px 0;font-size:15px;box-sizing:border-box}}button{{background:#111;color:#fff;border:0;border-radius:6px}}
.e{{color:#b00020}}</style><h2>Connect ChatGPT to WatchLog</h2>
<p>Sign in with your WatchLog platform admin account to let your ChatGPT routines review camera stills and publish reports.</p>
<p class="e">{error}</p><form method="post"><input type="hidden" name="req" value="{req}">
<input name="email" type="email" placeholder="Email" required autocomplete="username">
<input name="password" type="password" placeholder="Password" required autocomplete="current-password">
<button>Sign in and connect</button></form>"""


def _page(req: str, error: str = "", status: int = 200) -> HTMLResponse:
    esc = lambda s: s.replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;")
    return HTMLResponse(PAGE.format(req=esc(req), error=esc(error)), status_code=status)


@mcp.custom_route("/login", methods=["GET", "POST"])
async def login(request: Request) -> Response:
    if request.method == "GET":
        return _page(request.query_params.get("req", ""))
    ip = request.headers.get("x-forwarded-for", request.client.host if request.client else "?").split(",")[0].strip()
    q = _attempts[ip]
    while q and q[0] < time.time() - 600:
        q.popleft()
    form = await request.form()
    rid, email, password = str(form.get("req", "")), str(form.get("email", "")), str(form.get("password", ""))
    if len(q) >= 5:
        return _page(rid, "Too many attempts. Try again in a few minutes.", 429)
    with _db() as c:
        row = c.execute("select data from pending where id = ? and expires > ?", (rid, time.time())).fetchone()
    if not row:
        return _page(rid, "This sign-in link has expired. Start the connection again from ChatGPT.", 400)
    q.append(time.time())
    async with httpx.AsyncClient(timeout=15) as http:
        r = await http.post(f"{AUTH_URL}/token?grant_type=password", headers={"apikey": AUTH_ANON_KEY},
                            json={"email": email, "password": password})
    user_id = (r.json().get("user") or {}).get("id") if r.status_code == 200 else None
    if not user_id:
        return _page(rid, "Email or password is incorrect.", 401)
    async with await psycopg.AsyncConnection.connect(DATABASE_URL) as conn:
        ok = (await (await conn.execute("select public.wl_review_is_platform_admin(%s)", (user_id,))).fetchone())[0]
    if not ok:
        return _page(rid, "This account is not a WatchLog platform admin.", 403)
    data = json.loads(row[0])
    p = AuthorizationParams.model_validate(data["params"])
    code = secrets.token_urlsafe(32)
    auth_code = AuthorizationCode(code=code, scopes=p.scopes or [SCOPE], expires_at=time.time() + 300, client_id=data["client_id"],
                                  code_challenge=p.code_challenge, redirect_uri=p.redirect_uri,
                                  redirect_uri_provided_explicitly=p.redirect_uri_provided_explicitly, resource=p.resource,
                                  subject=user_id)
    with _db() as c:
        c.execute("delete from pending where id = ?", (rid,))
        c.execute("insert into codes values (?, ?, ?)", (code, auth_code.model_dump_json(), auth_code.expires_at))
    q.clear()
    return RedirectResponse(construct_redirect_uri(str(p.redirect_uri), code=code, state=p.state, iss=PUBLIC_URL), status_code=302)


@mcp.custom_route("/health", methods=["GET"])
async def health(_: Request) -> Response:
    return Response('{"ok":true,"service":"watchlog-review-connector"}', media_type="application/json")


# ---------------------------------------------------------------------------------------------
# Tools

async def _call(sql: str, *args: Any) -> Any:
    async with await psycopg.AsyncConnection.connect(DATABASE_URL, autocommit=False) as conn:
        row = await (await conn.execute(sql, args)).fetchone()
        await conn.commit()
        return row[0] if row else None


def _queue_result(rows, key: str) -> dict:
    """Explicit empty success; invalid/null DB results must never look like zero work."""
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValueError("Unexpected queue response; queue status unknown")
    return {"ok": True, key: rows, "count": len(rows)}


READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def _brief(tenant: str, site: str) -> str | None:
    for b in RULES.get("tenant_briefs", []):
        if b.get("tenantName") == tenant and b.get("siteName") == site:
            # Compiled historical seat/recognition notes may contain names; this
            # reviewer needs camera mapping, site policy and priorities, not identities.
            lines = []
            in_seating = False
            for line in (b.get("brief") or "").splitlines():
                if line.startswith("Who sits where"):
                    in_seating = True
                    continue
                if in_seating and line.startswith("- "):
                    continue
                in_seating = False
                lines.append(line)
            return "\n".join(lines)
    return None


def _clock_writer(site):
    return (os.getenv("WL_INTERVAL_CLOCK_ENABLED") == "1"
            and os.getenv("WL_INTERVAL_CLOCK_SAVE") == "1"
            and os.getenv("WL_INTERVAL_HOUR_ENABLED") == "1"
            and os.getenv("WL_INTERVAL_HOUR_WRITER_PAUSED") == "1"
            and str(site).lower() in os.getenv("WL_INTERVAL_HOUR_SITE_IDS", "").split(","))


async def _legacy_guard(site, hour):
    from uuid import UUID
    if _clock_writer(str(UUID(str(site)))):
        state = await get_interval_hour_inputs(site, hour)
        if state.get("reason") == "outside_full_operating_hour" and _review_views(site) is None:
            return
        raise ValueError("Hourly review is derived from saved intervals. Use claim_interval and save_interval.")


def _review_views(site):
    from uuid import UUID
    filters = json.loads(os.getenv("WL_REVIEW_CAMERA_SCOPE", "{}"))
    key = str(UUID(str(site))) if filters else None
    if key not in filters:
        return None
    ids = filters[key]
    if not isinstance(ids, list) or not ids:
        raise ValueError("No approved camera selection")
    return {str(UUID(v)) for v in ids}


def _trace_review(fn):
    """Keep private inputs, images, OAuth and claim tokens out of service logs."""
    import functools
    import logging
    logger = logging.getLogger("watchlog.review")
    logger.setLevel(logging.INFO)

    @functools.wraps(fn)
    async def traced(*args, **kwargs):
        site = kwargs.get("site_id", args[0] if args else None)
        if fn.__name__ in ("list_sites", "get_stills") or not isinstance(site, str):
            scope = "batch"
        else:
            scope = hashlib.sha256(site.lower().encode()).hexdigest()[:12]
        result = "failed"
        try:
            value = await fn(*args, **kwargs)
            result = "returned"
            if isinstance(value, dict):
                if value.get("ok") is False:
                    result = "refused"
                elif fn.__name__ == "claim_interval" and value.get("ok") is True:
                    result = "claimed" if value.get("frames") else "no_frames"
                elif fn.__name__ == "save_interval" and value.get("ok") is True:
                    result = "saved"
            elif fn.__name__ == "get_stills" and isinstance(value, list):
                result = "unavailable" if any(isinstance(x, str) and x.endswith("| status: unavailable") for x in value) else "returned"
            return value
        finally:
            logger.info("review stage=%s scope=%s outcome=%s", fn.__name__, scope, result)
    return traced


@mcp.tool(annotations=READ)
@_trace_review
async def list_sites() -> list[dict]:
    """Check hourly_mode before work. For intervals, claim and save each settled
    quarter, inspect only offered IDs, then verify persistence. The clock saves the
    hour. Never use legacy hourly writes on those sites."""
    rows = await _call("select public.wl_review_sites()")
    for row in rows:
        row["hourly_mode"] = "intervals" if _clock_writer(row["site_id"]) else "legacy"
    return rows


def _review_manifest_scope(manifest, site_id, allowed):
    """Limit camera descriptions to the same site and selection as offered frames."""
    if allowed is None:
        return manifest
    if not isinstance(manifest, dict) or manifest.get("site_id") != site_id:
        raise ValueError("Review site does not match the camera plan")
    cameras = manifest.get("cameras")
    if not isinstance(cameras, list):
        raise ValueError("Camera plan unavailable")
    visible = [c for c in cameras if c.get("camera_id") in allowed]
    if len({c["camera_id"] for c in visible}) != len(visible):
        raise ValueError("Ambiguous camera plan")
    return {**manifest, "cameras": visible, "selected_cameras": len(allowed),
            "configured_selection": len(visible)}


@mcp.tool(annotations=READ)
@_trace_review
async def get_rules(site_id: str) -> dict:
    """The WatchLog rules for any sentence an owner may read, the incident guide (what every review looks for at
    every site - a gun pointed at someone, a fight, a break-in, fire or smoke, a person down, someone in a
    restricted area after hours - and which attention level each one gets), this site's governed context with its
    security profile (if set up; for example armed guards on duty) and the custom metrics the site asked for:
    count each one every hour, following its instruction and cameras."""
    sites = await _call("select public.wl_review_sites()")
    s = next((x for x in sites if x["site_id"] == site_id), None)
    if not s:
        raise ValueError("unknown or not permitted site")
    from datetime import datetime, timedelta, timezone
    now=datetime.now(timezone.utc)
    end=(now-timedelta(minutes=5)).replace(minute=0,second=0,microsecond=0)
    recovery=await _review_recovery(site_id,end,now)
    return {**recovery, "owner_text_rules": RULES.get("owner_text_rules"), "incident_guide": RULES.get("incident_guide"),
            "site_context": _brief(s["tenant"], s["site"]),
            "site": {k: s[k] for k in ("tenant", "site", "site_type", "timezone", "open_time", "close_time", "overnight", "working_days")},
            "custom_metrics": await _call("select public.wl_review_custom_metrics(%s::uuid)", site_id),
            "business_calendar": await _call("select public.wl_review_calendar(%s::uuid)", site_id),
            "analytics_manifest": _review_manifest_scope(
                await _call("select public.wl_review_manifest(%s::uuid)", site_id),
                site_id, _review_views(site_id))}


@mcp.tool(annotations=WRITE)
@_trace_review
async def claim_interval(site_id: str, interval_start_utc: str) -> dict:
    """Claim one completed 15-minute UTC interval. Review only its offered frame IDs.
    A failed claim is not permission to work. Claims expire; retries are bounded.
    The offered sample is not proof of continuous monitoring."""
    allowed = _review_views(site_id)
    result = await _call("select public.wl_review_claim_interval(%s::uuid,%s::timestamptz)",site_id,interval_start_utc)
    if allowed is not None and result.get("ok"):
        frames = [r for r in result["frames"] if r.get("camera_id") in allowed]
        result = {**result, "frames": frames,
                  "manifest": _review_manifest_scope(result.get("manifest"), site_id, allowed),
                  "selected_cameras": len(allowed),
                  "represented_cameras": len({r["camera_id"] for r in frames}),
                  "selected_samples": len(frames)}
    return result


def _confirmed_quarter(receipt, site, start, observations, rows):
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        return False
    row = rows[0]
    return (receipt.get("site_id") == site
            and _wl36_utc(receipt.get("interval_start")) == _wl36_utc(start) == _wl36_utc(row.get("interval_start"))
            and receipt.get("status") in ("partial", "complete", "unavailable")
            and row.get("status") == receipt["status"] and bool(row.get("reviewed_at"))
            and row.get("observations") == observations)


@mcp.tool(annotations=WRITE)
@_trace_review
async def save_interval(site_id: str, interval_start_utc: str, claim_token: str, observations: list[dict]) -> dict:
    """Save one observation per camera with clear reviewed views: camera_id, event_ids,
    sample_count, people_max and people_avg. No identities or demographics. Omit unclear
    views; an empty list records unavailable evidence, not zero occupancy. The server
    validates frame scope and returns a persistence receipt."""
    allowed = _review_views(site_id)
    if allowed is not None and any(r.get("camera_id") not in allowed for r in observations):
        raise ValueError("Observation outside the review plan")
    receipt = await _call("select public.wl_review_save_interval(%s::uuid,%s::timestamptz,%s::uuid,%s::jsonb)",
                       site_id,interval_start_utc,claim_token,json.dumps(observations))
    if allowed is not None and receipt.get("ok"):
        try:
            rows = await _call(
                "select public.wl_review_interval_status(%s::uuid,%s::timestamptz,%s::timestamptz + interval '15 minutes')",
                site_id, interval_start_utc, interval_start_utc)
            confirmed = _confirmed_quarter(receipt,site_id,interval_start_utc,observations,rows)
        except Exception:
            confirmed = False
        if not confirmed:
            return {"ok": False, "reason": "save_unconfirmed_check_get_intervals_before_retry"}
        return {**receipt, "read_back": True, **_selection_counts(observations, allowed)}
    return receipt


def _selection_counts(rows, allowed):
    # Site status remains authoritative. A represented camera may still lack samples.
    represented = {r["camera_id"] for r in rows if r["camera_id"] in allowed}
    return {"selected_cameras": len(allowed),
            "reviewed_cameras": len(represented),
            "selected_cameras_without_observations": len(allowed - represented),
            "selected_reviewed_samples": sum(r["sample_count"] for r in rows)}


def _scoped_quarter(row, allowed):
    if allowed is None:
        return row
    visible = [r for r in (row.get("observations") or []) if r.get("camera_id") in allowed]
    return {**row, "observations": visible, **_selection_counts(visible, allowed)}


@mcp.tool(annotations=READ)
@_trace_review
async def get_recoverable_intervals(site_id: str, limit: int = 2) -> list:
    """Find prioritized missing or retryable completed intervals with usable evidence, excluding
    the latest completed interval, completed work, live claims and exhausted retries.
    Read-only discovery; call claim_interval before inspecting or saving any offered interval.
    Do not claim more than two recovery intervals across one scheduled run."""
    return await _call("select public.wl_review_recoverable_intervals(%s::uuid,%s)", site_id, limit)


@mcp.tool(annotations=READ)
@_trace_review
async def get_intervals(site_id: str, from_utc: str, to_utc: str) -> list:
    """List persisted 15-minute observations, including explicit missing intervals.
    Status applies to the full site. For a shortlist, reviewed_cameras counts
    represented views, not complete samples. A saved partial result is not missing.
    Complete means the offered sample was reviewed, not continuous camera coverage."""
    allowed = _review_views(site_id)
    rows = await _call("select public.wl_review_interval_status(%s::uuid,%s::timestamptz,%s::timestamptz)",site_id,from_utc,to_utc)
    return [_scoped_quarter(row, allowed) for row in rows]


# Opt-in legacy compatibility bridge. The operator must explicitly confirm
# competing writers are paused before any save. No scheduler is installed here.
def _interval_hour_enabled(site_id: str, write: bool = False):
    allowed = {v.strip() for v in os.environ.get("WL_INTERVAL_HOUR_SITE_IDS", "").split(",") if v.strip()}
    wl36_sites = {v.strip() for v in os.environ.get("WL36_PILOT_SITE_IDS", "").split(",") if v.strip()}
    if os.environ.get("WL_INTERVAL_HOUR_ENABLED") != "1" or site_id not in allowed:
        raise ValueError("Interval hour bridge disabled for this site")
    if os.environ.get("WL36_SHADOW_ENABLED") == "1" and site_id in wl36_sites:
        raise ValueError("Use the governed WL36 pilot instead")
    if write and os.environ.get("WL_INTERVAL_HOUR_WRITER_PAUSED") != "1":
        raise ValueError("Competing hourly writer pause not confirmed")


@mcp.tool(annotations=READ)
async def get_interval_hour_inputs(site_id: str, hour_start_utc: str) -> dict:
    """Opt-in pilot only. Compute a provisional hour from four saved quarter-hour
    records, not footage. Returns an exact source fence, qualified sample counts
    and unknown configured metrics. Do not claim or retrieve hourly images."""
    _interval_hour_enabled(site_id)
    result = await _call("select public.wl_interval_hour_inputs(%s::uuid,%s::timestamptz)", site_id, hour_start_utc)
    if not isinstance(result, dict):
        raise ValueError("Interval inputs unavailable")
    # The server uses evidence IDs internally; callers only need the source fence.
    return {k: ([{a:b for a,b in o.items() if a != "event_ids"} for o in v] if k in ("occupancy","metrics") else v)
            for k,v in result.items() if k != "stills_reviewed"}


@mcp.tool(annotations=WRITE)
@_trace_review
async def save_interval_hour(site_id: str, hour_start_utc: str, source_hash: str) -> dict:
    """Opt-in pilot only; save the exact server-derived provisional hour once.
    Requires a fresh matching source fence and no conflicting legacy review or
    claim. No model-supplied counts, image retrieval, or publication."""
    _interval_hour_enabled(site_id, write=True)
    allowed = _review_views(site_id)
    if allowed is not None:
        inputs = await get_interval_hour_inputs(site_id, hour_start_utc)
        if inputs.get("source_hash") != source_hash or any(
                r.get("camera_id") not in allowed for r in inputs.get("occupancy", [])):
            raise ValueError("Review scope or source changed")
    return await _call("select public.wl_save_interval_hour(%s::uuid,%s::timestamptz,%s)", site_id, hour_start_utc, source_hash)


@mcp.tool(annotations=READ)
async def get_hour(site_id: str, hour_start_utc: str, max_stills_per_camera: int = 4,
                   cameras: list[str] | None = None, camera_ids: list[str] | None = None) -> dict:
    """One hour of evidence for a site. hour_start_utc is ISO 8601 (e.g. 2026-10-27T08:00:00Z). Returns monitoring
    gaps, event counts and the stills grouped by camera channel, sampled to at most max_stills_per_camera per camera
    (spread across the hour; total counts are kept). Then call get_stills with the event_ids you want to see.
    cameras: only these camera names (for a custom metric or a request); then up to 60 stills per camera, in
    time order, so you can follow people through the hour. Only monitored cameras are included: recorder inputs
    that are switched off or not set up (unmonitored_inputs_excluded) are left out and are never camera faults.
    closing_check (0196): when this hour holds the site's closing check (closing time + 30 minutes on a working
    day), its frames - the first view from every monitored camera at or after the check time - and what to answer;
    save the answer in save_hour_review closing_check."""
    h = await _call("select public.wl_review_hour(%s::uuid, %s::timestamptz)", site_id, hour_start_utc)
    # Group by stable camera ID as well as channel/name; separate recorders may reuse both.
    wanted = {str(c).strip().lower() for c in (cameras or []) if str(c).strip()}
    wanted_ids = {str(c) for c in (camera_ids or [])}
    by_cam: dict[tuple[str, str, str], list] = defaultdict(list)
    allowed = _review_views(site_id)
    for s in h.pop("stills", []):
        if allowed is not None and s.get("camera_id") not in allowed:
            continue
        if wanted_ids and str(s.get("camera_id")) not in wanted_ids:
            continue
        if wanted and str(s.get("camera") or "").strip().lower() not in wanted:
            continue
        by_cam[(str(s.get("channel") or ""), s.get("camera") or "Camera", str(s.get("camera_id") or ""))].append(s)
    n = max(1, min(int(max_stills_per_camera), 60 if wanted or wanted_ids else 12))
    ordered = sorted(by_cam.items(), key=lambda kv: (len(kv[0][0]), kv[0][0], kv[0][1], kv[0][2]))
    # A fair share per site (review_budget): a 32-camera site no longer takes 128 views of the run;
    # every camera keeps at least one view, the busiest cameras get the rest. Not for named cameras.
    quota = [n] * len(ordered) if wanted or wanted_ids else review_budget.hour_quota([len(v) for _, v in ordered], n)
    cams = []
    for ((ch, name, camera_id), items), n in zip(ordered, quota):
        pick = items if len(items) <= n else [items[round(i * (len(items) - 1) / (n - 1))] for i in range(n)] if n > 1 else [items[len(items) // 2]]
        cams.append({"camera": f"{name} (ch {ch})" if ch else name, "channel": ch or None,
                     "camera_id": items[0].get("camera_id"), "camera_purpose": items[0].get("camera_purpose"), "total_stills": len(items),
                     "sampled": [{"event_id": s["event_id"], "captured_at": s["captured_at"], "capture_source": s["capture_source"]} for s in pick]})
    h["cameras"] = cams
    h["total_stills"] = sum(c["total_stills"] for c in cams)
    if not wanted and not wanted_ids:
        h["sampling"] = (f"At most {review_budget.SITE_HOUR_VIEWS} views for this site this hour: one per camera, "
                         "the rest to the busiest cameras.")
    # The event runs' verdicts for this hour and their notes (0185): one record for both routines.
    ctx = await _call("select public.wl_review_event_context(%s::uuid, %s::timestamptz, %s::timestamptz + interval '1 hour')",
                      site_id, hour_start_utc, hour_start_utc)
    h["reviewed_moments"] = ctx["recent_moments"]
    h["review_notes"] = ctx["notes"]
    h["interval_reviews"] = await get_intervals(site_id, h["hour_start"], h["hour_end"])
    cc = await _call("select public.wl_review_closing_frames(%s::uuid, %s::timestamptz)", site_id, hour_start_utc)
    if allowed is None and cc and cc.get("due"):
        h["closing_check"] = cc
    return h


@mcp.tool(annotations=READ)
@_trace_review
async def get_stills(event_ids: list[int]) -> list:
    """Up to 6 camera stills by event_id. Each reference returns a status; only successful
    references are followed by an image. Unavailable references never establish a verdict."""
    if len(event_ids) > 6:
        raise ValueError("request at most six event IDs per batch")
    out: list = []
    outcomes: list[dict] = []
    scoped_hours = {}
    for eid in event_ids:
        try:
            frame = await _call("select public.wl_review_still(%s)", int(eid))
            if not frame or not frame.get("image_b64"):
                raise ValueError("missing evidence")
            if int(frame["event_id"]) != int(eid):
                raise ValueError("mismatched evidence")
            if os.getenv("WL_REVIEW_CAMERA_SCOPE"):
                from datetime import datetime, timezone, timedelta
                site = frame["site_id"]
                allowed = _review_views(site)
                if allowed is not None:
                    at = datetime.fromisoformat(frame["captured_at"].replace("Z", "+00:00"))
                    now = datetime.now(timezone.utc)
                    if not now - timedelta(hours=48) <= at < now:
                        raise ValueError("Outside review window")
                    hour = at.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)
                    key = (site, hour)
                    if key not in scoped_hours:
                        inventory = await _call("select public.wl_review_hour(%s::uuid,%s::timestamptz)", site, hour.isoformat())
                        if inventory["site_id"] != site:
                            raise ValueError("Site mismatch")
                        scoped_hours[key] = {f["event_id"] for f in inventory["stills"]
                                             if f["camera_id"] in allowed}
                    if int(eid) not in scoped_hours[key]:
                        raise ValueError("Outside selection")
            data = base64.b64decode("".join(frame["image_b64"].split()), validate=True)
            # Hikvision recorders pad snapshots with NUL bytes after the end-of-image marker; that
            # padding is not image content, so trim it rather than reject every Hikvision view.
            data = data.rstrip(b"\x00")
            if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):
                raise ValueError("invalid JPEG")
            captured_at = frame["captured_at"]
            rendered = Image(data=data, format="jpeg")
        except Exception:
            # Do not expose database errors, private-camera details or credentials.
            outcomes.append({"event_id": eid, "available": False})
            out.append(f"event_id {eid} | status: unavailable")
            continue
        out.append(f"event_id {eid} | status: available | {frame.get('camera')} (ch {frame.get('channel')}) | captured {captured_at}")
        out.append(rendered)
        outcomes.append({"event_id": eid, "available": True})
    try:
        await _call("select public.wl_review_record_frame_results(%s::jsonb)", json.dumps(outcomes))
    except Exception:
        # Evidence already retrieved remains available; telemetry is best-effort.
        pass
    return out



# Optional, read-only dispatcher interface. Separate from ChatGPT's OAuth session.
# A separately provisioned high-entropy token (only its SHA256 digest on the server)
# and explicit site allow-list are both required. Disabled by default.
def _wl36_dispatch_sites(request: Request) -> set[str]:
    if os.environ.get("WL36_SHADOW_ENABLED") != "1" or os.environ.get("WL36_DISPATCH_ENABLED") != "1":
        return set()
    digest = os.environ.get("WL36_DISPATCH_TOKEN_SHA256", "")
    header = request.headers.get("authorization", "")
    if len(digest) != 64 or not header.startswith("Bearer ") or len(header) > 512:
        return set()
    candidate = header.removeprefix("Bearer ")
    if len(candidate) < 32 or not secrets.compare_digest(hashlib.sha256(candidate.encode()).hexdigest(), digest):
        return set()
    return ({value.strip() for value in os.environ.get("WL36_DISPATCH_SITE_IDS", "").split(",") if value.strip()}
            & {value.strip() for value in os.environ.get("WL36_PILOT_SITE_IDS", "").split(",") if value.strip()})


def _wl36_reply(payload: dict, status: int = 200) -> Response:
    return Response(json.dumps(payload), status_code=status, media_type="application/json",
                    headers={"Cache-Control": "no-store", "Vary": "Authorization"})


def _wl36_utc(value):
    from datetime import datetime, timezone
    dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("UTC timestamp required")
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@mcp.custom_route("/wl36/dispatch/plan", methods=["GET"])
async def wl36_dispatch_plan(request: Request) -> Response:
    """Authorized due-job metadata, no camera data, narratives, or report output."""
    from datetime import datetime, timedelta, timezone
    allowed = _wl36_dispatch_sites(request)
    if not allowed:
        return _wl36_reply({"ok": False, "reason": "not_authorized"}, 403)
    stage = request.query_params.get("stage")
    if stage not in ("interval", "hour", "day"):
        return _wl36_reply({"ok": False, "reason": "invalid_stage"}, 400)
    now = datetime.now(timezone.utc)
    if stage == "interval":
        end = now - timedelta(minutes=5)
        end = end.replace(minute=(end.minute // 15) * 15, second=0, microsecond=0)
        start = end - timedelta(minutes=15)
    elif stage == "hour":
        end = (now - timedelta(minutes=10)).replace(minute=0, second=0, microsecond=0)
        start = end - timedelta(hours=1)
    else:
        start = end = None
    jobs = []
    recovery = []
    skipped = []
    try:
        sites = await _call("select public.wl_review_sites()")
        if not isinstance(sites, list):
            raise ValueError("site list unavailable")
        for row in sites:
            sid = str(row["site_id"])
            if sid not in allowed:
                continue
            manifest = await _call("select public.wl_review_manifest(%s::uuid)", sid)
            category, version = manifest.get("business_type"), manifest.get("analytics_config_version")
            if not category or version is None:
                skipped.append({"siteId": sid, "reason": "context_missing"})
                continue
            business_date = None
            if stage == "day":
                cal = await _call("select public.wl_review_calendar(%s::uuid)", sid)
                completed = cal.get("last_completed")
                if not completed or not completed.get("complete"):
                    skipped.append({"siteId": sid, "reason": "calendar_not_completed"})
                    continue
                start, end, business_date = completed["from"], completed["to"], completed["date"]
            scope = {"stage": stage, "siteId": sid, "tenantId": str(manifest["tenant_id"]),
                     "category": str(category), "configVersion": str(version)}
            fresh = {**scope, "startUtc": _wl36_utc(start), "endUtc": _wl36_utc(end), "businessDate": business_date}
            jobs.append(fresh)
            # Use existing governed recovery discovery. Older finalized receipts are fences,
            # not evidence that a newly requested revision has completed.
            queries = {"interval": ("select public.wl36_recovery_intervals(%s::uuid,2)", "interval_start"),
                       "hour": ("select public.wl36_recovery_hours(%s::uuid,2)", "hour_start"),
                       "day": ("select public.wl36_recovery_days(%s::uuid,2)", "business_date")}
            query, field = queries[stage]
            older = await _call(query, sid)
            if not isinstance(older, list):
                raise ValueError("WL36 recovery inventory unavailable")
            for item in older:
                if stage == "day":
                    date = str(item[field])
                    inputs = await _call("select public.wl36_prepare_day(%s::uuid,%s::date)", sid, date)
                    window = inputs.get("calendar") or {}
                    if inputs.get("status") == "not_eligible" or not window.get("from") or not window.get("to"):
                        continue
                    candidate = {**scope, "startUtc": _wl36_utc(window["from"]),
                                 "endUtc": _wl36_utc(window["to"]), "businessDate": date}
                    receipt_start, receipt_date = None, date
                else:
                    from_at = datetime.fromisoformat(str(item[field]).replace("Z", "+00:00"))
                    duration = timedelta(minutes=15) if stage == "interval" else timedelta(hours=1)
                    candidate = {**scope, "startUtc": _wl36_utc(from_at),
                                 "endUtc": _wl36_utc(from_at + duration), "businessDate": None}
                    receipt_start, receipt_date = candidate["startUtc"], None
                prior = await _call("select public.wl36_dispatch_receipt(%s::uuid,%s,%s::timestamptz,%s::date)",
                                    sid, stage, receipt_start, receipt_date)
                if not isinstance(prior, dict):
                    raise ValueError("WL36 prior receipt unavailable")
                if prior.get("found"):
                    if any(str(prior.get(k)) != str(candidate.get(k)) for k in ("tenantId", "siteId", "category", "configVersion")):
                        skipped.append({"siteId": sid, "reason": "recovery_configuration_changed"})
                        continue
                    candidate["afterReceiptId"] = str(prior["receiptId"])
                elif item.get("reason") in ("late_evidence", "changed_inputs"):
                    skipped.append({"siteId": sid, "reason": "recovery_prior_receipt_unavailable"})
                    continue
                # Do not offer the same unversioned period twice. A later revision is distinct.
                if candidate["startUtc"] == fresh["startUtc"] and candidate["businessDate"] == fresh["businessDate"]:
                    if candidate.get("afterReceiptId"):
                        jobs[-1] = candidate
                    continue
                recovery.append(candidate)
    except Exception:
        return _wl36_reply({"ok": False, "reason": "plan_unavailable"}, 503)
    recovery.sort(key=lambda j: (j["startUtc"], j["siteId"]))
    return _wl36_reply({"ok": True, "shadow": True, "promptVersion": "wl36-v1-candidate", "jobs": jobs + recovery[:2], "skipped": skipped})


@mcp.custom_route("/wl36/dispatch/receipt", methods=["GET"])
async def wl36_dispatch_receipt(request: Request) -> Response:
    allowed = _wl36_dispatch_sites(request)
    sid = request.query_params.get("site_id", "")
    if not allowed or sid not in allowed:
        return _wl36_reply({"ok": False, "reason": "not_authorized"}, 403)
    stage = request.query_params.get("stage")
    if stage not in ("interval", "hour", "day"):
        return _wl36_reply({"ok": False, "reason": "invalid_stage"}, 400)
    start = request.query_params.get("start_utc")
    business_date = request.query_params.get("business_date")
    if (stage == "day" and (not business_date or start)) or (stage != "day" and (not start or business_date)):
        return _wl36_reply({"ok": False, "reason": "invalid_scope"}, 400)
    try:
        receipt = await _call("select public.wl36_dispatch_receipt(%s::uuid,%s,%s::timestamptz,%s::date)",
                              sid, stage, start, business_date)
        if receipt.get("found"):
            receipt["startUtc"], receipt["endUtc"] = _wl36_utc(receipt["startUtc"]), _wl36_utc(receipt["endUtc"])
            receipt["promptVersion"] = "wl36-v1-candidate"
        return _wl36_reply({"ok": True, "receipt": receipt})
    except Exception:
        return _wl36_reply({"ok": False, "reason": "receipt_unavailable"}, 503)


def _room(o: dict) -> dict:
    """Counts-only projection; demographic or identity fields are never written."""
    return {"camera": str(o.get("camera")), "people_max": o.get("people_max"), "people_avg": o.get("people_avg")}



# WL-36 shadow path: never enable against production before migration/field acceptance.
# It does not replace legacy reviews, reports, or tickets.
def _wl36_enabled(site_id: str):
    allowed = {v.strip() for v in os.environ.get("WL36_PILOT_SITE_IDS", "").split(",") if v.strip()}
    if os.environ.get("WL36_SHADOW_ENABLED") != "1" or site_id not in allowed:
        raise ValueError("WL36 shadow review disabled for this site")

@mcp.tool(annotations=READ)
async def wl36_interval_workload(site_id: str, interval_start_utc: str) -> dict:
    """Shadow pilot only. Report exact eligible reference count and remaining six-image
    batches without transferring images. This does not predict coverage or model accuracy."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_interval_workload(%s::uuid,%s::timestamptz)", site_id, interval_start_utc)


@mcp.tool(annotations=READ)
async def wl36_scheduled_jobs(stage: str) -> dict:
    """Shadow pilot only. Return server-derived due jobs and at most two older recovery
    candidates total, oldest first. Use this in regular ChatGPT scheduled tasks.
    It returns authorized scope only, not images or customer narratives."""
    from datetime import datetime, timedelta, timezone
    if stage not in ("interval", "hour", "day"):
        raise ValueError("Invalid WL36 stage")
    if os.environ.get("WL36_SHADOW_ENABLED") != "1":
        raise ValueError("WL36 shadow review disabled")
    allowed = {v.strip() for v in os.environ.get("WL36_PILOT_SITE_IDS", "").split(",") if v.strip()}
    if not allowed:
        raise ValueError("No WL36 pilot site configured")
    now = datetime.now(timezone.utc)
    end = now - timedelta(minutes=5 if stage == "interval" else 10)
    if stage == "interval":
        end = end.replace(minute=(end.minute // 15) * 15, second=0, microsecond=0)
        start = end - timedelta(minutes=15)
    elif stage == "hour":
        end = end.replace(minute=0, second=0, microsecond=0)
        start = end - timedelta(hours=1)
    else:
        start = end = None
    sites = await _call("select public.wl_review_sites()")
    if not isinstance(sites, list):
        raise ValueError("WL36 site inventory unavailable")
    fresh, recovery, skipped = [], [], []
    for row in sites:
        site = str(row["site_id"])
        if site not in allowed:
            continue
        manifest = await _call("select public.wl_review_manifest(%s::uuid)", site)
        if not manifest or not manifest.get("business_type") or manifest.get("analytics_config_version") is None:
            skipped.append({"site_id": site, "reason": "context_missing"})
            continue
        scope = {"site_id": site, "tenant_id": str(manifest["tenant_id"]),
                 "category": str(manifest["business_type"]), "config_version": str(manifest["analytics_config_version"])}
        if stage == "day":
            cal = await _call("select public.wl_review_calendar(%s::uuid)", site)
            completed = (cal or {}).get("last_completed")
            if not completed or completed.get("complete") is not True:
                skipped.append({"site_id": site, "reason": "calendar_not_completed"})
                continue
            job = {**scope, "business_date": completed["date"], "start_utc": _wl36_utc(completed["from"]),
                   "end_utc": _wl36_utc(completed["to"])}
            identity_key = "business_date"
        else:
            job = {**scope, "start_utc": _wl36_utc(start), "end_utc": _wl36_utc(end)}
            identity_key = "start_utc"
        fresh.append(job)
        queries = {"interval": ("select public.wl36_recovery_intervals(%s::uuid,2)", "interval_start"),
                   "hour": ("select public.wl36_recovery_hours(%s::uuid,2)", "hour_start"),
                   "day": ("select public.wl36_recovery_days(%s::uuid,2)", "business_date")}
        query, key = queries[stage]
        older = await _call(query, site)
        if not isinstance(older, list):
            raise ValueError("WL36 recovery inventory unavailable")
        for item in older:
            value = item[key] if stage == "day" else _wl36_utc(item[key])
            if value == job[identity_key]:
                continue
            recovery.append({**scope, identity_key: value, "reason": item["reason"]})
    recovery.sort(key=lambda j: (j.get("start_utc") or j.get("business_date"), j["site_id"]))
    return {"ok": True, "shadow": True, "stage": stage, "fresh": fresh,
            "recovery": recovery[:2], "remaining_recovery_candidates": max(0, len(recovery)-2), "skipped": skipped}


@mcp.tool(annotations=READ)
async def wl36_recovery_queue(site_id: str, stage: str, limit: int = 2) -> list:
    """Shadow pilot only. Discover up to four oldest missed or revised jobs for one stage.
    Does not retrieve images. Interval recovery claims offer only unfinished/new evidence;
    hourly/daily recovery uses saved receipts. Respect a global two-recovery budget per run."""
    _wl36_enabled(site_id)
    queries = {
        "interval": "select public.wl36_recovery_intervals(%s::uuid,%s)",
        "hour": "select public.wl36_recovery_hours(%s::uuid,%s)",
        "day": "select public.wl36_recovery_days(%s::uuid,%s)",
    }
    if stage not in queries or not 1 <= limit <= 4:
        raise ValueError("Invalid WL36 recovery scope")
    return await _call(queries[stage], site_id, limit)


@mcp.tool(annotations=WRITE)
async def wl36_claim(site_id: str, interval_start_utc: str) -> dict:
    """Shadow only. Claim a settled interval and its immutable all-eligible-image manifest.
    Load get_rules before review. Do not treat a manifest as continuous camera coverage."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_claim_interval(%s::uuid,%s::timestamptz)", site_id, interval_start_utc)

@mcp.tool(annotations=WRITE)
async def wl36_next_images(site_id: str, job_id: str, claim_token: str) -> list:
    """Shadow only. Retrieve the next at most six pending authorized views.
    Inspect returned images. Save clear visible counts or null for unclear evidence before continuing."""
    _wl36_enabled(site_id)
    refs = await _call("select public.wl36_next_frames(%s::uuid,%s::uuid,%s::uuid)", site_id, job_id, claim_token)
    if not isinstance(refs, list):
        raise ValueError("Invalid manifest page")
    if not refs:
        return ["No pending references. Finish only when all delivered views are saved."]
    ids = [int(r["event_id"]) for r in refs]
    views = await get_stills(ids)
    # Derive availability from the trusted retrieval code, not the model's assertions.
    available = set()
    for i, v in enumerate(views[:-1]):
        if isinstance(v, str) and v.startswith("event_id ") and " | status: available | " in v and isinstance(views[i+1], Image):
            available.add(int(v.split(" | ", 1)[0].split()[1]))
    result = await _call("select public.wl36_note_delivery(%s::uuid,%s::uuid,%s::uuid,%s::jsonb)",
                         site_id, job_id, claim_token, json.dumps([{"event_id": i, "available": i in available} for i in ids]))
    if not result or not result.get("ok"):
        raise ValueError("WL36 delivery receipt unavailable")
    return [json.dumps(refs)] + views

@mcp.tool(annotations=WRITE)
async def wl36_save_image_observations(site_id: str, job_id: str, claim_token: str, observations: list[dict]) -> dict:
    """Shadow only. For each actually inspected, available image provide event_id, aggregate
    visible people count or null when unclear, and optional factual owner-language note.
    No identities, demographics, attendance or inferred intent. Never count unavailable views."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_save_frames(%s::uuid,%s::uuid,%s::uuid,%s::jsonb)",
                       site_id, job_id, claim_token, json.dumps(observations))

@mcp.tool(annotations=WRITE)
async def wl36_finalize_interval(site_id: str, job_id: str, claim_token: str, summary: str,
                                 observations: list[dict], attention: list[dict], metric_notes: list[dict]) -> dict:
    """Shadow only. Finalize the tenant's interval after all delivered views are saved.
    Observations: event_id, factual note. Attention: event_id, note, severity low/medium/high.
    Custom metric notes: every configured key, value null until validated, reason note.
    No identity, demographics, guessed business figures, or automatic incident promotion."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_finalize_intelligence(%s::uuid,%s::uuid,%s::uuid,%s,%s::jsonb,%s::jsonb,%s::jsonb)",
                       site_id, job_id, claim_token, summary, json.dumps(observations), json.dumps(attention), json.dumps(metric_notes))

@mcp.tool(annotations=READ)
async def wl36_hour_inputs(site_id: str, hour_start_utc: str) -> dict:
    """Shadow only. Read the four frozen interval receipt records and deterministic occupancy.
    No image reads; keep status provisional. Use get_rules for customer context."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_prepare_hour(%s::uuid,%s::timestamptz)", site_id, hour_start_utc)

@mcp.tool(annotations=WRITE)
async def wl36_save_hour_summary(site_id: str, hour_start_utc: str, source_hash: str, summary: str) -> dict:
    """Shadow only. Save an hourly narrative against the exact source hash; no numerical overrides."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_save_hour(%s::uuid,%s::timestamptz,%s,%s)", site_id, hour_start_utc, source_hash, summary)

@mcp.tool(annotations=READ)
async def wl36_day_inputs(site_id: str, business_date: str) -> dict:
    """Shadow only. Read the completed business day's exact calendar slots from frozen hourly receipts.
    No raw image reads. A missing or unqualified business period is unknown."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_prepare_day(%s::uuid,%s::date)", site_id, business_date)

@mcp.tool(annotations=READ)
async def wl36_report_preview(site_id: str, business_date: str) -> dict:
    """Shadow pilot only. Project the latest frozen daily receipt into WatchLog's existing
    business-measurements format. Verify freshness and current approved camera scope.
    No customer publication and no raw camera reads. Missing measurements remain unknown."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_preview_business_measurements(%s::uuid,%s::date)", site_id, business_date)


@mcp.tool(annotations=WRITE)
async def wl36_save_day_summary(site_id: str, business_date: str, source_hash: str, summary: str) -> dict:
    """Shadow only. Store a provisional daily narrative against immutable inputs; not portal publication."""
    _wl36_enabled(site_id)
    return await _call("select public.wl36_save_day(%s::uuid,%s::date,%s,%s)", site_id, business_date, source_hash, summary)


@mcp.tool(annotations=WRITE)
async def claim_hour(site_id: str, hour_start_utc: str) -> dict:
    """Claim one completed hour. A complete or pre-existing legacy review is not overwritten."""
    await _legacy_guard(site_id, hour_start_utc)
    return await _call("select public.wl_review_claim_hour(%s::uuid,%s::timestamptz)",site_id,hour_start_utc)


@mcp.tool(annotations=WRITE)
async def save_hour_review_v2(site_id: str, hour_start_utc: str, claim_token: str, summary: str,
                             stills_reviewed: list[int], occupancy: list[dict], metrics: list[dict],
                             observations: list[dict] | None = None, attention: list[dict] | None = None,
                             quality_notes: str = "", closing_check: dict | None = None) -> dict:
    """Save a claimed hour: occupancy {camera_id,event_ids,sample_count,people_max,people_avg};
    metrics {key,value,note,event_ids} for every active metric. For direction use chronological
    evidence on configured cameras. Unconfirmed counts (including unverifiable zero) are null.
    Follow the site incident guide. No names, identities or appearance-derived demographics. Only inspected evidence IDs."""
    review = {"occupancy": occupancy, "metrics": metrics, "observations": observations or [],
              "attention": attention or [], "quality_notes": quality_notes}
    if closing_check is not None:
        review["closing_check"] = closing_check
    await _legacy_guard(site_id, hour_start_utc)
    return await _call("select public.wl_review_save_hour_v2(%s::uuid,%s::timestamptz,%s::uuid,%s,%s::jsonb,%s::bigint[])",
                       site_id,hour_start_utc,claim_token,summary,json.dumps(review),stills_reviewed)


@mcp.tool(annotations=WRITE)
async def save_hour_review(site_id: str, hour_start_utc: str, summary: str, observations: list[dict] | None = None,
                           attention: list[dict] | None = None, quality_notes: str | None = None,
                           stills_reviewed: list[int] | None = None, metrics: list[dict] | None = None,
                           occupancy: list[dict] | None = None, closing_check: dict | None = None) -> dict:
    """Save (or replace) your review of one hour. summary: 1-3 factual sentences. observations: [{camera, time,
    note}]. attention: items needing the owner's attention [{camera, time, reason, severity: low|medium|high}], with the
    severity the incident guide in get_rules gives (a gun pointed at someone, a fight, a break-in, fire or smoke,
    a person down: high).
    quality_notes: camera/image problems. stills_reviewed: event_ids you actually looked at.
    metrics: this hour's value for each custom metric from get_rules [{key, value, note}]. value is the count you
    confirmed (0 only when the view was clear and nobody did it); value null when it cannot be confirmed (for
    example the direction through a door is not visible) - never 0 for an unconfirmed count; say why in note.
    occupancy: supply for each camera with usable reviewed views; omit unverified rooms, never invent zero. People visible in each camera's room this hour [{camera, people_max, people_avg}] -
    people_max is the most people seen at once in any still you opened, people_avg the average over those stills;
    Counts only. Never identify or name anyone or estimate demographics from appearance.
    closing_check: only when get_hour returned closing_check - {summary: one sentence, cameras: [{camera (as
    get_hour names it, with its ch), doors: closed|open|none|not_visible (none when the view has no door),
    lights: off|on|not_visible, people: how many inside or null when it cannot be told, note}]}.
    The summary, observations, attention, quality_notes and closing_check are shown to the owner: use recorder
    terms (camera view, recording), never picture, image, photo, stills or snapshot; the database refuses them."""
    clean = [{"key": str(m.get("key")), "value": m.get("value"), "note": str(m.get("note") or "")}
             for m in (metrics or []) if isinstance(m, dict) and m.get("key")
             and (m.get("value") is None or (isinstance(m.get("value"), (int, float))
                                             and not isinstance(m.get("value"), bool)))]
    rooms = [_room({k: v for k, v in o.items() if k not in ("men", "women")}) for o in (occupancy or []) if isinstance(o, dict) and o.get("camera")
             and isinstance(o.get("people_max"), (int, float))
             and isinstance(o.get("people_avg", 0), (int, float))]
    review = {"observations": observations or [], "attention": attention or [], "quality_notes": quality_notes or "",
              "metrics": clean, "occupancy": rooms}
    if isinstance(closing_check, dict) and isinstance(closing_check.get("cameras"), list):
        review["closing_check"] = {
            "summary": str(closing_check.get("summary") or ""),
            "cameras": [{"camera": str(k.get("camera")), "doors": str(k.get("doors") or "not_visible"),
                         "lights": str(k.get("lights") or "not_visible"),
                         "people": k.get("people") if isinstance(k.get("people"), (int, float))
                         and not isinstance(k.get("people"), bool) else None,
                         "note": str(k.get("note") or "")}
                        for k in closing_check["cameras"] if isinstance(k, dict) and k.get("camera")]}
    await _legacy_guard(site_id, hour_start_utc)
    return await _call("select public.wl_review_save_hour(%s::uuid, %s::timestamptz, %s, %s::jsonb, %s::bigint[])",
                       site_id, hour_start_utc, summary, json.dumps(review), stills_reviewed or [])


@mcp.tool(annotations=READ)
async def get_pipeline_diagnostic(site_id: str, business_date: str) -> dict:
    """Read-only reporting diagnosis for one authorized site and explicit date
    within the last 30 days. Counts retained capture records, saved/claimed
    intervals, hourly receipts, shadow versus customer release, and the
    existing report's frozen completeness. Does not generate reports, claim
    work, retrieve images, expose personal details or publish anything.
    Record counts are not business activity or camera coverage."""
    return await _call("select public.wl_review_pipeline_diagnostic(%s::uuid,%s::date)", site_id, business_date)


@mcp.tool(annotations=READ)
async def get_day(site_id: str, business_date: str) -> dict:
    """Compile the site's local business date. The report revision owns daily
    completeness and numerical business measurements. Current monitoring,
    legacy hourly details and closing observations are separately labelled context;
    never combine them with frozen figures. For frozen_business_measurements_only
    use only the saved report's business measurements and completeness, not other
    hourly data. Use aggregate counts only; never identify staff or infer attendance.
    Missing evidence is unknown. May create the daily report snapshot if absent."""
    day = await _call("select public.wl_review_day_v2(%s::uuid, %s::date)", site_id, business_date)
    if day.get("status") == "not_eligible":
        return day
    if day.get("hourly_reviews_basis") in ("frozen_business_measurements_only", "unqualified_frozen_report"):
        # Do not attach independently assembled closing or hourly context to a
        # strict frozen compile, even if an older server returned those fields.
        day["hourly_reviews"] = []
        day["closing_check"] = None
    else:
        day["closing_check"] = await _call("select public.wl_review_closing_check(%s::uuid, %s::date)", site_id, business_date)
        day["closing_check_basis"] = "current_saved_observations_not_frozen"
    day.pop("staff_recognised", None)
    projected = []
    for hour in day.get("hourly_reviews") or []:
        if not isinstance(hour, dict):
            continue
        row = {k: hour.get(k) for k in ("hour_start", "stills_reviewed", "full_business_hour")}
        review = hour.get("review")
        if isinstance(review, dict) and review.get("review_status") in ("complete", "partial", "unavailable"):
            # New governed counts are separate from identities and demographic estimates.
            row["summary"] = hour.get("summary")
            row["review"] = {k: review[k] for k in ("review_status", "expected_cameras", "represented_cameras", "observations", "attention", "quality_notes", "metrics", "closing_check") if k in review}
            row["review"]["occupancy"] = [{k: o[k] for k in ("camera_id", "camera", "people_max", "people_avg", "sample_count", "event_ids") if k in o}
                                          for o in review.get("occupancy", []) if isinstance(o, dict)]
        else:
            # Legacy narratives can name staff and their metrics lack v2 qualifications.
            # Preserve the archived row, but do not supply it for new compilation.
            row["summary"] = None
            row["review"] = None
            row["review_status"] = "legacy_or_boundary_unqualified"
        projected.append(row)
    day["hourly_reviews"] = projected
    return day


@mcp.tool(annotations=WRITE)
async def publish_day_report(site_id: str, business_date: str, summary: str, highlights: list[str],
                             action_items: list[dict], custom_metrics: list[dict] | None = None) -> dict:
    """Publish the daily compile into that day's report (shown in the portal and sent with the daily delivery).
    summary: a short management brief. highlights: up to 10 one-line facts. action_items: up to 10
    [{id: stable lowercase id like 'reception-unattended-pm', title, body, priority: high|medium|low}].
    custom_metrics: the day total of each custom metric [{key, label, value, note}]: value is the sum of the
    confirmed hourly values, or null when no hour was confirmed (never 0 for an unconfirmed day); the note
    says which hours were not confirmed.
    Owner-visible wording is checked again by the database on save: use recorder terms (camera view, recording,
    footage), never picture, image, photo, stills or snapshot, and never how the review is done."""
    if custom_metrics is None:
        return await _call("select public.wl_review_publish_day(%s::uuid, %s::date, %s, %s::jsonb, %s::jsonb)",
                           site_id, business_date, summary, json.dumps(highlights), json.dumps(action_items))
    return await _call("select public.wl_review_publish_day(%s::uuid, %s::date, %s, %s::jsonb, %s::jsonb, %s::jsonb)",
                       site_id, business_date, summary, json.dumps(highlights), json.dumps(action_items),
                       json.dumps(custom_metrics))


@mcp.tool(annotations=WRITE)
async def publish_day_report_v2(site_id: str, business_date: str, report_id: str, report_revision: int,
                               summary: str, highlights: list[str], action_items: list[dict]) -> dict:
    """Publish one governed frozen report revision. Use only its saved business_measurements
    for numerical business facts. The server preserves that block, freezes the review status,
    rejects stale revisions, and returns an idempotent receipt. Do not send messages yourself."""
    return await _call("select public.wl_review_publish_day_v2(%s::uuid,%s::date,%s::uuid,%s,%s,%s::jsonb,%s::jsonb)",
                       site_id,business_date,report_id,report_revision,summary,json.dumps(highlights),json.dumps(action_items))


@mcp.tool(annotations=READ)
async def list_requests(site_id: str) -> dict:
    """Returns {ok, count, requests}. Questions customers asked in the portal chat that need someone to look at the cameras, oldest first:
    [{request_id, question, asked_at, clips}]. clips are recorded video you asked for with request_clip:
    {clip_id, camera, start_at, end_at, status (pending | processing | preparing | ready | ready_no_frames |
    failed | unsupported | expired), frames, problem}. Answer each with answer_request; when a clip is
    pending, processing or preparing, leave the request for a later run (it is usually ready within 2-3
    minutes) unless the stills already answer it."""
    return _queue_result(await _call("select public.wl_review_requests(%s::uuid)", site_id), "requests")


@mcp.tool(annotations=READ)
async def list_request_queue() -> dict:
    """Returns {ok, count, sites}. Sites with open customer requests: [{site_id, tenant, site, timezone, open_requests, oldest}]. Every
    review run serves these, so a request is answered within minutes, not only by the hourly review."""
    return _queue_result(await _call("select public.wl_review_request_sites()"), "sites")


@mcp.tool(annotations=WRITE)
async def request_clip(request_id: int, channel: str, start_utc: str, seconds: int = 30) -> dict:
    """Ask the site's recorder for recorded video for one request: one camera by channel (e.g. "3"; channels
    are in get_hour), starting start_utc (ISO 8601 UTC, e.g. 2026-11-04T15:19:30Z), 5-60 seconds, ended at
    least 10 seconds ago and within the last 24 hours. At most 3 clips per request. The site's PC exports it
    and WatchLog prepares it with frames; list_requests shows its status, get_clip_frames shows the frames,
    answer_request(clip_ids=...) attaches it to the answer for the customer to play. Use it when a question
    is about a specific moment or what someone did, and the stills are not enough or the customer asked to
    see the video."""
    return await _call("select public.wl_review_request_clip(%s, %s, %s::timestamptz, %s)",
                       int(request_id), str(channel), start_utc, int(seconds))


@mcp.tool(annotations=READ)
async def get_clip_frames(clip_id: str, first: int = 0, count: int = 6) -> list:
    """Frames of a ready clip (up to 12, evenly spaced), each preceded by its camera and time: first is the
    frame index to start from, count at most 6 per call."""
    out: list = []
    for seq in range(max(0, int(first)), max(0, int(first)) + max(1, min(int(count), 6))):
        f = await _call("select public.wl_review_clip_frame(%s::uuid, %s)", clip_id, seq)
        if not f:
            break
        out.append(f"clip {clip_id[:8]} frame {f['seq']} | {f.get('camera')} | at {f['at']}")
        out.append(Image(data=base64.b64decode(f["image_b64"]), format="jpeg"))
    return out or ["no frames for this clip yet"]


@mcp.tool(annotations=WRITE)
async def answer_request(request_id: int, answer: str, stills_reviewed: list[int] | None = None,
                         clip_ids: list[str] | None = None) -> dict:
    """Answer one customer request. The answer is posted in the customer's chat and appears in their Attention
    list. answer: plain, factual sentences in the owner text rules; describe people by appearance only; say
    clearly what could not be determined. stills_reviewed: event_ids you looked at. clip_ids: ready clips of
    this request to attach; the customer can play them under the answer (say so in the answer, e.g. "The
    recorded video is attached")."""
    if clip_ids:
        return await _call("select public.wl_review_answer_request(%s, %s, %s::bigint[], %s::uuid[])",
                           int(request_id), answer, stills_reviewed or [], [str(c) for c in clip_ids])
    return await _call("select public.wl_review_answer_request(%s, %s, %s::bigint[])",
                       int(request_id), answer, stills_reviewed or [])


@mcp.tool(annotations=READ)
async def list_event_queue() -> dict:
    """Returns {ok, count, sites}. Sites with real detections (people, vehicles, motion, line crossings...) not reviewed yet, from the
    last 60 minutes: [{site_id, tenant, site, timezone, pending_detections, oldest_pending}]. The event run
    visits only these sites; ok=true with count=0 and sites=[] means nothing to do."""
    return _queue_result(await _call("select public.wl_review_event_sites()"), "sites")


@mcp.tool(annotations=READ)
async def get_pending_events(site_id: str, minutes: int = 60, max_moments: int = 12,
                             frames_per_moment: int = 4) -> dict:
    """One site's detections waiting for review, as moments oldest first: one camera, detections less than
    2 minutes apart. Each moment: {camera, camera_purpose, started_at, ended_at, event_ids, detections
    (type -> count), frames (event_ids of recorder stills to open with get_stills), frames_available}.
    Also `context`, what earlier runs found at this site (read it before judging): notes saved for later runs,
    recent_moments (last 6 hours of verdicts and attention items), hour_reviews (the hourly review's last 3
    summaries) and camera_patterns (7 days of real / false alarm / unclear per camera). Keep verdicts consistent
    with it, and do not raise a medium/high item again for a situation an earlier run already raised unless it
    got worse or is new. Judge every moment against the incident guide from get_rules (a gun pointed at
    someone, a fight, a break-in, fire or smoke, a person down: high) and the site's security profile.
    Review each moment, then call save_event_review with its event_ids."""
    # Fair share and priority (review_budget): the site's moment count shrinks when more sites wait in
    # this run; people, vehicles, crossings and tampering come before motion, catch-up views last.
    waiting = await _call("select public.wl_review_event_sites()")
    waiting = _queue_result(waiting, "sites")["sites"]
    limit = review_budget.site_moments(len(waiting) or 1, frames_per_moment, max_moments)
    pending = await _call("select public.wl_review_pending_events(%s::uuid, %s, %s, %s)", site_id,
                          int(minutes), max(limit * 5, 60), int(frames_per_moment))
    if not isinstance(pending, dict) or not isinstance(pending.get("moments"), list) or any(not isinstance(m, dict) for m in pending["moments"]):
        raise ValueError("Unexpected pending event response; queue status unknown")
    offered = pending["moments"]
    pending["moments"] = review_budget.pick_moments(offered, limit)
    pending["offered_without_evidence"] = sum(not m.get("frames") for m in offered)
    pending["selected_without_evidence"] = sum(not m.get("frames") for m in pending["moments"])
    for moment in pending["moments"]:
        moment["evidence_status"] = "available_reference" if moment.get("frames") else "unavailable"
    pending["left_for_later"] = max(0, int(pending.get("pending_moments") or len(offered)) - len(pending["moments"]))
    pending["context"] = await _call("select public.wl_review_event_context(%s::uuid)", site_id)
    return pending


@mcp.tool(annotations=WRITE)
async def claim_event_moment(site_id: str, event_ids: list[int]) -> dict:
    """Reserve one offered same-camera moment for ten minutes. Skip if not granted."""
    return await _call("select public.wl_review_claim_moment(%s::uuid,%s::bigint[])",site_id,event_ids)


@mcp.tool(annotations=WRITE)
async def defer_event_moment(site_id: str, claim_token: str) -> dict:
    """Record unavailable evidence without inventing a verdict. Retry is delayed and bounded."""
    return await _call("select public.wl_review_defer_moment(%s::uuid,%s::uuid)",site_id,claim_token)


@mcp.tool(annotations=WRITE)
async def finish_event_moment(site_id: str, claim_token: str, verdict: str, stills_reviewed: list[int],
                              people: int | None = None, attention: str = "none",
                              title: str | None = None, note: str | None = None) -> dict:
    """Save a verdict only from actually inspected, same-camera evidence in the claimed moment.
    Follow the incident guide and owner wording. Missing evidence must use defer_event_moment."""
    return await _call("select public.wl_review_finish_moment(%s::uuid,%s::uuid,%s,%s,%s,%s,%s,%s::bigint[])",
                       site_id,claim_token,verdict,people,attention,title,note,stills_reviewed)


@mcp.tool(annotations=WRITE)
async def save_event_review(site_id: str, event_ids: list[int], verdict: str, people: int | None = None,
                            attention: str = "none", title: str | None = None, note: str | None = None,
                            stills_reviewed: list[int] | None = None) -> dict:
    """Save your verdict for one moment (pass all its event_ids). verdict: real | false_alarm | unclear.
    false_alarm also closes any incident these detections opened; attention high makes it critical.
    people: most people visible at once. attention: none | low | medium | high, as the incident guide in
    get_rules sets it - high (check now): a gun or knife pointed at someone or used to threaten, a fight, a
    break-in, fire or smoke, a person down, someone in a restricted area after hours; medium (check today):
    someone on site after hours, restricted-area entry, goods carried out, a crowd or confrontation, a door left
    open, a camera covered or moved. Medium and high reach the site's people at once as an Attention item; the
    site's security profile decides what is normal work there (armed guards carrying guns are not an incident).
    title (up to 120 characters) and note (up to 1000) are owner text, required for medium/high: plain
    sentences in the owner text rules about what the camera showed - never images, stills or how the review
    works. stills_reviewed: the frame event_ids you opened."""
    return await _call("select public.wl_review_save_moment(%s::uuid, %s::bigint[], %s, %s, %s, %s, %s, %s::bigint[])",
                       site_id, [int(e) for e in event_ids], verdict, people, attention, title, note,
                       [int(s) for s in (stills_reviewed or [])])


@mcp.tool(annotations=WRITE)
async def save_review_note(site_id: str, note: str | None = None, camera_id: str | None = None,
                           replaces_note_id: int | None = None, days: int = 14) -> dict:
    """Carry something forward to the next review runs of this site (every run reads them in
    get_pending_events context.notes and get_hour review_notes): a pattern you confirmed, e.g. "night guard
    patrols Main Gate 22:00-06:00, normal" or "Store camera false alarms from car headlights after 18:30".
    Up to 400 characters, about places, times and cameras - never identify anyone. camera_id (from context)
    ties it to one camera. replaces_note_id updates an existing note; with no note it retires that note when it
    no longer holds. days: how long it stays (1-30, default 14). At most 25 active notes per site."""
    return await _call("select public.wl_review_save_note(%s::uuid, %s, %s::uuid, %s, %s)", site_id, note,
                       camera_id, replaces_note_id, int(days))


def _clock_sites(request):
    """Separate credential and explicit site/tenant pairs for the internal clock."""
    import hmac
    from uuid import UUID
    digest = os.getenv("WL_INTERVAL_CLOCK_TOKEN_SHA256", "")
    auth = request.headers.get("authorization", "")
    if (os.getenv("WL_INTERVAL_CLOCK_ENABLED") != "1"
            or not auth.startswith("Bearer ") or not 39 <= len(auth) <= 263
            or not digest.isascii() or not hmac.compare_digest(
                hashlib.sha256(auth[7:].encode()).hexdigest(), digest)):
        return {}
    try:
        pairs = json.loads(os.getenv("WL_INTERVAL_CLOCK_SCOPE", "[]"))
        if not isinstance(pairs, list) or not pairs:
            return {}
        sites = {}
        for pair in pairs:
            site, tenant = str(UUID(str(pair["site_id"]))), str(UUID(str(pair["tenant_id"])))
            if site in sites:
                return {}
            sites[site] = tenant
        return sites
    except (ValueError, TypeError, KeyError):
        return {}


async def _quarter_status(site, start, end):
    from datetime import timedelta
    rows = await get_intervals(site, _wl36_utc(start), _wl36_utc(end))
    if not isinstance(rows, list) or len(rows) != 4:
        raise ValueError("Incomplete quarter inventory")
    expected = {_wl36_utc(start + timedelta(minutes=15*i)) for i in range(4)}
    result = {}
    for row in rows:
        at = _wl36_utc(row["interval_start"])
        if at not in expected or at in result or row.get("status") not in (
                "missing", "pending", "partial", "unavailable", "complete"):
            raise ValueError("Invalid quarter inventory")
        result[at] = {"start_utc": at, "status": row["status"],
                      "saved": bool(row.get("reviewed_at")) and row["status"] in
                      ("complete", "partial", "unavailable")}
    return [result[key] for key in sorted(result)]


def _expired_quarters(candidates, end, now):
    """Offer only expired attempts with retained selected evidence. Current hour is handled separately."""
    from datetime import datetime, timedelta
    found=set()
    for r in candidates:
        if (r.get("expired_selected") is not True or r.get("status")!="pending"
                or type(r.get("attempts")) is not int or r["attempts"] not in (1,2)
                or type(r.get("available_references")) is not int or r["available_references"]<1):
            continue
        start=datetime.fromisoformat(_wl36_utc(r["interval_start"]).replace("Z","+00:00"))
        if (start<end-timedelta(hours=1) and start.minute%15==0 and not start.second and not start.microsecond
                and now-timedelta(hours=48)<=start<=now-timedelta(minutes=15)):
            found.add(_wl36_utc(start))
    return sorted(found)[:2]


@mcp.tool(annotations=READ)
@_trace_review
async def get_review_quarters(site_id: str) -> dict:
    """Four settled 15-minute UTC slots for the last full hour. Read-only.
    Check site rules and business windows. A missing slot requires a successful
    claim_interval before inspection. Verify each save via get_intervals.
    A saved unavailable result is not a measurement. Never infer zero."""
    from datetime import datetime, timedelta, timezone
    _interval_hour_enabled(site_id)
    end = (datetime.now(timezone.utc)-timedelta(minutes=5)).replace(minute=0,second=0,microsecond=0)
    rows = await _quarter_status(site_id, end-timedelta(hours=1), end)
    report={"site_id": site_id, "quarters": rows, "saved": sum(r["saved"] for r in rows)}
    report.update(await _review_recovery(site_id,end,datetime.now(timezone.utc)))
    return report


async def _review_recovery(site_id,end,now):
    if not _clock_writer(site_id) or not _review_views(site_id):
        return {}
    try:
        candidates=await get_recoverable_intervals(site_id,2)
        slots=_expired_quarters(candidates,end,now)
    except Exception:
        return {"recovery_status":"unavailable"}
    if not slots:
        return {"expired_claims_utc":[]}
    return {"expired_claims_utc":slots,
            "recovery_guidance": (
                "Scheduled image review only. After current work, retry these expired slots, "
                "at most two total per run. Obtain a fresh claim_interval for each slot. "
                "Skip refused claims. Review only newly offered selected evidence. "
                "Save actual observations with save_interval and verify via get_intervals. "
                "Do not clear a failed review with an empty save. Never rewrite prior reports.")}


async def _reconcile_site(site, tenant, end):
    from datetime import timedelta
    write = os.getenv("WL_INTERVAL_CLOCK_SAVE") == "1"
    _interval_hour_enabled(site, write=write)
    manifest = await _call("select public.wl_review_manifest(%s::uuid)", site)
    if not isinstance(manifest, dict) or str(manifest.get("tenant_id")) != tenant:
        raise ValueError("Site scope changed")
    rows = await _quarter_status(site, end-timedelta(hours=1), end)
    current = rows[-1]
    reviewed = current["saved"] and current["status"] in ("complete", "partial")
    hour = _wl36_utc(end.replace(minute=0)-timedelta(hours=1))
    state = await _write_checked_hour(site,tenant,hour,write)
    return reviewed,state


async def _write_checked_hour(site,tenant,hour,write):
    inputs = await get_interval_hour_inputs(site, hour)
    if inputs.get("ok") is False:
        if inputs.get("reason") == "awaiting_four_saved_intervals":
            return "waiting"
        if inputs.get("reason") in ("outside_full_operating_hour","governed_or_disabled_source"):
            return "ineligible"
        raise ValueError("Interval inputs unavailable")
    fence = inputs.get("source_hash")
    if (inputs.get("ok") is not True or inputs.get("saved_intervals") != 4
            or str(inputs.get("tenant_id")) != tenant or str(inputs.get("site_id")) != site
            or _wl36_utc(inputs["hour_start"]) != hour or not isinstance(fence, str)
            or len(fence) != 32 or any(c not in "0123456789abcdef" for c in fence)):
        raise ValueError("Unverified interval source")
    if not write:
        return "ready"
    receipt = await save_interval_hour(site, hour, fence)
    if (not isinstance(receipt, dict) or receipt.get("ok") is not True or not receipt.get("id")
            or receipt.get("source_hash") != fence or str(receipt.get("site_id")) != site
            or _wl36_utc(receipt["hour_start"]) != hour):
        raise ValueError("Unconfirmed hour save")
    return "already_saved" if receipt.get("already_saved") is True else "hours_saved"


def _late_hours(rows,end):
    """Only recently recovered same-day quarters. Never backfill a published day."""
    from datetime import datetime, timedelta
    current=end.replace(minute=0,second=0,microsecond=0)-timedelta(hours=1)
    candidates={}
    for row in rows:
        if row.get("status") not in ("partial","complete") or not row.get("reviewed_at"):
            continue
        slot=datetime.fromisoformat(_wl36_utc(row["interval_start"]).replace("Z","+00:00"))
        saved=datetime.fromisoformat(_wl36_utc(row["reviewed_at"]).replace("Z","+00:00"))
        hour=slot.replace(minute=0,second=0,microsecond=0)
        if (hour<current and end-hour<=timedelta(hours=24)
                and end-timedelta(minutes=45)<=saved<end+timedelta(minutes=20)
                and saved>=hour+timedelta(hours=1, minutes=45)
                and str(row.get("business_date"))==(end+timedelta(hours=5)).date().isoformat()):
            candidates[hour]=max(saved,candidates.get(hour,saved))
    return [_wl36_utc(h) for h in sorted(candidates,key=candidates.get,reverse=True)[:2]]


async def _repair_recent_hours(site,tenant,end):
    from datetime import timedelta
    if not _clock_writer(site) or not _review_views(site):
        return 0
    manifest=await _call("select public.wl_review_manifest(%s::uuid)",site)
    if not isinstance(manifest,dict) or str(manifest.get("tenant_id"))!=tenant or str(manifest.get("site_id"))!=site:
        raise ValueError("Site scope changed")
    rows=await get_intervals(site,_wl36_utc(end-timedelta(hours=24)),_wl36_utc(end))
    repaired=0
    failed=False
    for hour in _late_hours(rows,end):
        try:
            if await _write_checked_hour(site,tenant,hour,True)=="hours_saved":
                repaired+=1
        except Exception:
            failed=True
    if failed:
        raise ValueError("Late hour reconciliation incomplete")
    return repaired


@mcp.custom_route("/intervals/tick", methods=["POST"])
async def interval_tick(request: Request) -> Response:
    """Reconcile only settled server-selected periods. Never accept caller scope or observations."""
    from datetime import datetime, timedelta, timezone
    scope = _clock_sites(request)
    if not scope:
        return _wl36_reply({"ok": False}, 403)
    if request.query_params or request.headers.get("content-length", "0") != "0" or request.headers.get("transfer-encoding"):
        return _wl36_reply({"ok": False}, 400)
    now = datetime.now(timezone.utc) - timedelta(minutes=5)
    end = now.replace(minute=now.minute // 15 * 15, second=0, microsecond=0)
    totals = dict(sites=len(scope), reviewed=0, unreviewed=0, hours_saved=0,
                  already_saved=0, ready=0, waiting=0, ineligible=0, errors=0)
    for site, tenant in scope.items():
        try:
            reviewed, state = await _reconcile_site(site, tenant, end)
        except Exception:
            totals["errors"] += 1
            continue
        totals["reviewed" if reviewed else "unreviewed"] += 1
        totals[state] += 1
        try:
            totals["hours_saved"] += await _repair_recent_hours(site,tenant,end)
        except Exception:
            totals["errors"] += 1
    return _wl36_reply({"ok": not totals["errors"], **totals}, 503 if totals["errors"] else 200)


app = mcp.streamable_http_app()

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8080, proxy_headers=True, forwarded_allow_ips="*")
