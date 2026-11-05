# ChatGPT review routines (event review + hourly review + daily compile)

Internal operator runbook. The routines use the WatchLog review connector
(`prototype/review_connector`); no OpenAI API key is involved.

## One-time setup in ChatGPT

1. ChatGPT → Settings → Apps & Connectors → Advanced settings → turn on **Developer mode**.
2. Create a connector:
   - Name: `WatchLog Review`
   - MCP server URL: `https://mcp.watchlog.161.97.175.15.sslip.io/mcp`
   - Authentication: **OAuth**
3. Sign in on the WatchLog page that opens, with a WatchLog **platform admin** account.
4. In a new chat with the connector enabled, run `list_sites` once to confirm it answers.

## Routine 1: hourly review (every hour, at about :10)

> Use the WatchLog Review connector. Call `list_sites`. For every site returned:
> 1. Work out the last completed hour in UTC (for example, if it is now 14:10 UTC, review 13:00–14:00).
>    Skip the site if that hour is outside its working hours and it has no stills.
> 2. Call `get_rules` for the site once per run and follow it for every sentence. Check every view
>    against its `incident_guide` and the site's security profile in `site_context`.
> 3. Call `get_hour` for that hour (`max_stills_per_camera` 4). Note the monitoring gaps: time inside a
>    gap is unknown, never quiet. It also returns `reviewed_moments` (the event runs' verdicts for that
>    hour) and `review_notes`: keep the hour's summary consistent with them (0185).
> 4. Look at the sampled stills with `get_stills` (6 at a time). Describe only what is visible: activity
>    level per area, people present (counts are detections, not unique people), anything that needs the
>    owner's attention, and image-quality problems (glare, blocked or dark view, wrong angle). Look for
>    every incident in the incident guide: a gun or knife pointed at someone, a fight, a break-in, fire or
>    smoke, a person down, someone in a restricted area after hours are `high` attention items.
>    Never identify anyone or guess identity, gender, age or intent.
> 5. Custom metrics (0181): `get_rules` returns `custom_metrics`. For each, call `get_hour` with
>    `cameras` set to its cameras and `max_stills_per_camera` 60, open every still from those cameras in
>    time order and count exactly as its instruction says.
> 6. Call `save_hour_review` with a 1–3 sentence factual summary, observations, attention items (with
>    severity), the event_ids you looked at, and `metrics` [{key, value, note}] for each custom metric.
>    value is the count you confirmed; use null (never 0) when it cannot be confirmed, for example when
>    the direction through a door is not visible, and say why in the note (0192).
>    Closing check (0196): when `get_hour` returns `closing_check`, open its `frames` with `get_stills` and
>    save `closing_check` {summary, cameras: [{camera, doors: closed|open|none|not_visible, lights:
>    off|on|not_visible, people: count or null, note}]} in the same `save_hour_review`. Anyone inside or a
>    door left open after closing is also an attention item.
> 7. Requests (0181, 0187): follow the request steps below for this site.
> Finish with one line per site: hour reviewed, stills seen, attention items, requests answered.

## Routine 2: daily compile and publish (daily, 06:30 Asia/Karachi)

Runs before the 07:15 report delivery.

> Use the WatchLog Review connector. Call `list_sites`. For every site:
> 1. Yesterday's business date is the site's local date of the last completed working/service day (for an
>    overnight restaurant, the date its service opened). Skip non-working days.
> 2. Call `get_rules`, then `get_day` for that date.
> 3. Compile from the hourly reviews, the report's coverage and metrics. State coverage honestly: name
>    unmonitored periods and do not fill them in.
> 4. Write a short management summary (what happened, what needs attention, coverage confidence),
>    up to 6 highlights (one factual line each) and up to 5 action items. Each action item needs a stable
>    lowercase id (reuse yesterday's id for the same issue), a title, an evidence-backed body and a
>    priority. Recommend only from repeated evidence, confirmed configuration gaps or health failures.
>    `get_day` also returns `closing_check` (0196): say in the summary whether everything was closed after
>    closing, and make a door left open, lights left on or someone inside an action item.
> 5. For each custom metric from `get_rules`, add up the hourly values (`review.metrics`) of that day's
>    hourly reviews, skipping hours saved as null (not confirmed); value is null when no hour was confirmed.
>    The note says it is an estimate from the named camera and which hours were not reviewed or not confirmed.
> 6. Call `publish_day_report` with `custom_metrics` [{key, label, value, note}] when the site has any.
> Everything published is read by the business owner: never mention WatchLog's processes, reviews,
> connectors or AI; action items are only things the owner or staff can do on site. Use recorder terms:
> camera view, recording, footage, never picture, image, photo, stills or snapshot; the database refuses
> them (0193), so reword and publish again if it does.
> Finish with one line per site: date, hours reviewed out of the window, published yes/no.

## Routine 3: event review (every 15 minutes: :10 inside Routine 1, then :25, :40, :55) — 0184, 0185

Real detections (people, vehicles, motion, line crossings) reviewed within minutes instead of
after the hour. A moment needing attention reaches the site's people at once (Attention list).
ChatGPT schedules nothing more often than hourly and ChatGPT Plus allows 5 scheduled tasks, so the
slots are (Asia/Karachi): Routine 1 at :10 with the event review appended as its last step (the same
steps as below, using the `get_rules` it already has), three tasks "WatchLog Event Review :25",
":40" and ":55" with the prompt below, and Routine 2 daily. A scheduled run cannot see another
task's prompt, so each task carries the full steps. Each task's run summaries post into the chat it
was created from: make task changes from a fresh chat, and through ChatGPT rather than the
Scheduled edit form, which can reset the run minute. Runs do not remember each other: `get_pending_events` returns a shared
`context` (notes earlier runs saved, the last 6 hours of verdicts, the hourly review's summaries,
7 days of verdicts per camera), and the hourly review sees the same verdicts in `get_hour`.

> Use the WatchLog Review connector. Call `list_event_queue`. If it is empty, stop: "nothing waiting".
> For every site returned:
> 1. Call `get_rules` for the site once per run and follow it for every sentence.
> 2. Call `get_pending_events` (defaults). First read its `context`: `notes` (patterns earlier runs
>    confirmed), `recent_moments` (verdicts and attention items of the last 6 hours), `hour_reviews` and
>    `camera_patterns`. Judge consistently with it.
> 3. For each moment, oldest first, open its `frames` with `get_stills` (6 at a time). Decide: `real`
>    (the camera shows what was detected), `false_alarm` (nothing there: light change, shadow, insect,
>    rain) or `unclear` (cannot tell).
> 4. Attention, as the `incident_guide` from `get_rules` sets it. `high` (check now): a gun or knife
>    pointed at someone or used to threaten, a fight, a break-in, fire or smoke, a person down, someone in
>    a restricted area after hours. `medium` (check today): someone on site after hours, restricted-area
>    entry, goods carried out, a crowd or confrontation, a door or shutter left open after closing, a
>    camera covered or moved. `low`: worth noting in the daily report. `none`: normal activity in working
>    hours, normal work in the site's security profile (for example armed guards carrying guns), or a
>    pattern a note marks as normal. Say "appeared to" for anything serious. If `recent_moments` already
>    holds a medium/high item for the same situation on the same camera, do not raise it again unless it
>    got worse or is new; save it as `low`.
> 5. Call `save_event_review` with all the moment's `event_ids`, the verdict, `people` (most visible at
>    once), the attention level and, for medium/high, a short `title` and `note`: plain sentences about
>    what the camera showed, with the camera name and the site's local time; never identify anyone,
>    never mention images, stills or how the review works.
> 6. Save every moment returned (false alarms too) so the queue empties. A false alarm closes any
>    incident its detections opened (0186); `high` makes that incident urgent.
> 7. When you confirm a pattern later runs should know (a regular guard round, a camera whose alarms are
>    headlights or shadows, a routine delivery time), call `save_review_note` (with `camera_id` from
>    `camera_patterns` when it is one camera). Update a note that changed with `replaces_note_id`, and
>    retire one that no longer holds (`replaces_note_id`, no note). Never identify anyone in a note.
> Finish with one line per site: moments reviewed, real / false alarm / unclear, attention items raised,
> notes saved.

## Request steps (every run: Routine 1 and the event-review tasks) — 0181, 0187

A customer question that needs someone to look at the cameras is a request. Every review run
serves them, so the answer comes within minutes; recorded video is attached when it helps.

> Requests: call `list_request_queue`. For every site returned (use its `get_rules`), call
> `list_requests(site_id)`. For each request, oldest first:
> (r1) If it has no clips yet and the question is about a specific moment or what someone did (or the
>      customer asked to see the video), work out the camera channel(s) and the moment in the site's
>      local time (use `get_hour` with `cameras` to find it), and call `request_clip(request_id, channel,
>      start_utc, seconds)` for at most 3 clips of up to 60 s each. Then go on with other work: the clip is
>      usually ready within 2-3 minutes.
> (r2) When its clips are `ready`, open their frames with `get_clip_frames` (6 at a time) and answer with
>      `answer_request(request_id, answer, stills_reviewed, clip_ids)` attaching the useful clips, and say
>      in the answer that the recorded video is attached. A clip `failed`, `unsupported` or `expired`:
>      answer from the stills and say the recorded video could not be retrieved. Clips still `pending`,
>      `processing` or `preparing`: come back to the request at the end of this run; if still not ready,
>      leave it for the next run unless it is older than 50 minutes, then answer from the stills.
> (r3) A question the stills already answer needs no clip: answer it with `answer_request` directly.
> Answer format for the customer: start with one plain summary sentence that answers the question
> directly (who, where, when, what they did). Then 2-4 short time-stamped points in the site's local
> time saying what the recorded video shows, in order. Then one line: either "Needs your attention: ..."
> with the specific action the owner should take, or "Nothing here needs your attention." End with "The
> recorded video is attached below." when a clip is attached. Never mention camera labels, camera
> mapping, setup or configuration state, frames, images or how the review works; refer to cameras only
> by their name. (Field, 4 Nov: the first answer ended with "the physical camera-area assignment has not
> yet been confirmed on site".)
> Answers: plain factual sentences under the owner text rules, people described only by appearance and
> position, times in site local time, never identify anyone, say clearly what could not be determined.
> Customers are told to expect the answer within 60 minutes. Add "requests answered: N, waiting for
> video: N" to the run summary.

## Notes

- Images are only available for sites whose tenant granted external image review; others are refused
  by the database.
- `publish_day_report` replaces the narrative of that day's report; the deterministic metrics stay.
- If ChatGPT asks to confirm write tools in an unattended run, allow them for the routine (or the run
  stops at `save_hour_review`).
