# WatchLog review connector (ChatGPT MCP)

A remote MCP server that lets the operator's ChatGPT routines review camera stills every hour and
compile the daily report, without any OpenAI API key: ChatGPT does the reasoning on the operator's
own plan, and this server only hands it governed evidence and accepts governed writes.

## How it is bounded

- **Sign-in:** OAuth 2.1 (authorization code + PKCE, dynamic client registration). The sign-in page
  checks the WatchLog account against WatchLog's own auth service, and only WatchLog platform admins
  (`wl_review_is_platform_admin`) can authorise ChatGPT. Tokens are opaque, stored hashed (SQLite
  on the `/data` volume): access 1 h, refresh 90 days, rotated on use.
- **Database:** the server logs in as `watchlog_reviewer`, which can execute the `wl_review_*`
  functions (migration 0171) and nothing else. Those functions enforce:
  - images and evidence only for sites whose tenant granted external image egress;
  - one site per call; only active sites (site PC seen in the last 14 days) are listed;
  - writes limited to an hourly review row, request answers, event-review moments (0184) and the
    report's narrative fields
    (`ai_summary`, `highlights`, `action_items`), which pass the `wl_guard_customer_report_text`
    trigger (migration 0141).
- **Rules:** `harness_rules.generated.json` is compiled from `ai-harness/` by
  `python prototype/scripts/compile_harness_brief.py` (never hand-edit; `--check` fails when stale).

## Tools

| Tool | Kind | Purpose |
|---|---|---|
| `list_sites` | read | Permitted active sites, hours, last check-in, still counts, last hour reviewed |
| `get_rules` | read | Owner-text rules + this site's governed brief |
| `get_hour` | read | One hour: gaps, event counts, stills grouped by camera (sampled per camera) |
| `get_stills` | read | Up to 6 stills as images |
| `save_hour_review` | write | Save/replace the hour's review |
| `get_day` | read | Business-day window, deterministic report, all hourly reviews in it |
| `publish_day_report` | write | Write summary, highlights and action items into that day's report |
| `list_requests` | read | Open customer questions from the portal chat (0181) |
| `answer_request` | write | Answer one question in the customer's chat (0181); `clip_ids` attaches ready clips for the customer to play (0187) |
| `list_event_queue` | read | Sites with real detections not reviewed yet, last 60 minutes (0184) |
| `get_pending_events` | read | One site's waiting detections as moments, with frames to open (0184), plus what earlier runs found: notes, recent verdicts, hourly summaries, camera patterns (0185) |
| `save_event_review` | write | Verdict for one moment; medium/high raises an Attention item at once (0184) |
| `save_review_note` | write | Carry a confirmed pattern forward to later runs; replace or retire it (0185) |
| `list_request_queue` | read | Sites with open customer requests, so every run serves them (0187) |
| `request_clip` | write | Ask the site's recorder for up to 3 clips (≤60 s) for a request (0187) |
| `get_clip_frames` | read | Frames of a finished clip (H.264, up to 12 frames) (0187) |

## Run

Environment (`secrets/connector.env`, never in Git):

```
PUBLIC_URL=https://<connector host>
DATABASE_URL=<libpq URL for role watchlog_reviewer on the WatchLog database, sslmode=require>
AUTH_URL=https://<watchlog supabase gateway>/auth/v1
AUTH_ANON_KEY=<public client key of that auth service>
```

On the WatchLog server it runs as `/opt/watchlog-local/connector` (Docker Compose, Traefik TLS on
`mcp.watchlog.161.97.175.15.sslip.io`, reaching the database through `watchlog-local-dbproxy`).
Health: `GET /health`. ChatGPT connects to `https://<host>/mcp`.

Routine prompts: `docs/runbooks/CHATGPT_REVIEW_ROUTINES_V2.md` (v2 rollout; legacy fallback until live tool discovery confirms the new tools).

The governed v2 tools are `claim_event_moment`, `finish_event_moment`, `defer_event_moment`, `claim_interval`, `save_interval`, `get_intervals`, `claim_hour`, `save_hour_review_v2` and `publish_day_report_v2`. Apply the release migrations before deploying the connector; preserve its existing OAuth volume. Legacy tools remain available during rollout.

Queue reads return explicit success envelopes: list_request_queue and list_event_queue return {ok, count, sites}; list_requests returns {ok, count, requests}. Empty arrays are successful only with ok=true and count=0. Unexpected database payloads fail closed; legacy empty transport objects must not be interpreted as no work.
