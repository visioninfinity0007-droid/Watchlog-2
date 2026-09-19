# WatchLog Site Connector — execution plan

## Product boundary

**Site = connectivity, control and evidence. Cloud = intelligence.**

The production Windows component is the **WatchLog Site Connector**. It must remain small, resilient and vendor-capability-aware. It does not run WatchLog AI locally.

### Site Connector owns
- NVR discovery and vendor/model identification
- local NVR credential validation and encrypted local storage
- persistent WatchLog heartbeat
- camera/channel inventory
- recorder-native events
- bounded snapshots
- NVR/camera/recording/storage health
- archive search
- incident video extraction
- capability-gated remote control
- offline buffering/retry
- signed update + diagnostics
- later: on-demand live stream relay

### WatchLog Cloud owns
- snapshot/video AI
- dwell and temporal analysis
- episodes/incidents
- Watch AI
- reports
- MinIO media retention/provenance
- later: MediaMTX/WebRTC live distribution

---

# Release strategy

Do **not** rewrite the connector in Node/TypeScript during this phase.

Use the current Python recorder stack and finish the product. A language/runtime migration may be evaluated after the connection/evidence contract is proven on real customer hardware.

Do **not** make Dahua Auto Register / Hikvision ISUP a launch dependency. They are future direct-cloud optimizations. The Site Connector remains the universal fallback.

---

# P0 — merge gate / repository health

Nothing ships until the repository can prove what is being released.

## Work
1. Diagnose the repository-wide GitHub Actions failure that currently terminates jobs before useful steps are exposed.
2. Fix the known vision-worker import defect:
   - `boto3`
   - `base64`
   - `hashlib`
   - `io`
3. Run the connector/unit/installer contract suites on a real runner.
4. Build the frozen Windows Site Connector.
5. Run `watchlog-agent.exe --connector-selftest`.
6. Keep PR #57 draft until these gates are green.

## Acceptance
- CI jobs actually execute steps.
- Python tests pass.
- installer contracts pass.
- frozen connector builds.
- connector self-test returns PASS.
- exact build SHA/version is recorded.

---

# P1 — installer + pairing

## Customer experience

```
Run WatchLog Setup
      ↓
Enter WatchLog Site Code
      ↓
Search local CCTV network
      ↓
Select recorder
      ↓
Enter recorder username/password
      ↓
Verify recorder + channels
      ↓
Install background connector
      ↓
Acceptance checks
      ↓
READY
```

No AI configuration, site-purpose wizard, model download or engineering terminology.

## Discovery order

Discovery must work with ONVIF on **or off**.

1. WS-Discovery / ONVIF signal when available.
2. Enumerate active private IPv4 interfaces.
3. Scan each distinct local subnet for CCTV evidence.
4. Fingerprint:
   - HTTP/HTTPS web services
   - RTSP 554
   - Dahua 37777/37778
   - Hikvision SDK 8000
   - common alternate web ports
5. Identify vendor/model through native API after credentials are supplied.
6. Manual local IP entry is always available.

An open port or vendor guess is never treated as proof of a capability.

## Acceptance
- Dahua is found with ONVIF enabled.
- same Dahua is found with ONVIF disabled.
- Hikvision is found with ONVIF enabled.
- same Hikvision is found with ONVIF disabled.
- multi-NIC Windows PC discovers recorder on the correct adapter.
- manual IP path works if multicast/subnet sweep fails.
- wrong password is distinguished from unreachable NVR.
- credentials end in encrypted local storage and never in logs/cloud.

---

# P2 — persistent connector runtime

The connector must be boring and difficult to kill.

## Runtime workers

Keep independent failure domains:

```
Connector Supervisor
   ├── heartbeat / cloud session
   ├── event collector
   ├── health worker
   ├── command worker
   ├── recovery/archive worker
   └── evidence/media worker
```

A media/archive failure must not terminate heartbeat or event collection.

## Required resilience
- Windows restart
- Internet outage
- Supabase/API outage
- NVR restart
- DHCP/IP changes
- recorder temporarily unreachable
- credential replacement
- PC sleep/resume
- duplicate event delivery

## Offline behavior
- spool recorder events locally
- persist health transitions locally
- retry cloud upload idempotently
- do not lose events merely because Internet is unavailable
- never infer camera OFFLINE merely because NVR itself is unreachable

## Acceptance
- connector restarts automatically at boot
- heartbeat recovers after Internet returns
- NVR reconnect occurs without operator action
- queued events upload after cloud recovery without duplication
- NVR restart does not require reinstall
- event/media worker crash does not stop heartbeat

---

# P3 — recorder capability contract

Every recorder connection publishes observed capability truth.

Example:

```json
{
  "identity": true,
  "channels": true,
  "events": true,
  "snapshots": true,
  "recording_status": true,
  "storage_status": true,
  "archive_search": true,
  "clip_export": false,
  "live_rtsp": true,
  "writes": {
    "channel_title": true,
    "smd": true,
    "time": true
  }
}
```

There are three separate truths:
1. manufacturer/documented
2. WatchLog implemented
3. observed working on this device

Never collapse them into one boolean.

## Initial vendor order

### Dahua / CP Plus / Imou family
Primary: native Dahua CGI/API.
ONVIF: optional fallback/signal.

### Hikvision / HiLook
Primary: ISAPI.
ONVIF: optional fallback/signal.

### Other vendors
Use ONVIF where available.
If ONVIF is off, discovery may still identify the recorder, but full control requires a validated native adapter.

## Acceptance
Portal can tell the customer exactly what this NVR supports rather than presenting unavailable controls.

---

# P4 — Al-Khalid Dahua golden-device acceptance

Use the existing DH-XVR1B08-I as the first production reference unit.

All of these must pass against the same recorder:

- identity/model/firmware
- all 8 channel inventory
- channel enabled/disabled truth
- heartbeat
- native event stream
- snapshot
- video-loss state
- current recording state
- storage/HDD state
- clock/timezone handling
- archive search
- recent recording proof
- 60-second evidence extraction
- safe read commands
- supported transactional write + read-back
- reconnect after recorder reboot
- operation with ONVIF disabled

This becomes the **Dahua golden-device suite**.

---

# P5 — events + snapshots → cloud

## Connector payload

Preserve recorder facts, not local WatchLog inference:

```
tenant/site
agent/connector id
recorder identity
camera/channel
device timestamp
agent timestamp
event type
native recorder classification if present
bounded JPEG when authorized/available
provenance
```

Recorder-native SMD/IVS classifications are forwarded as recorder-generated facts.

## Cloud behavior
- idempotent ingest
- tenant/site/camera mapping
- snapshot review queue
- structured evidence linkage
- clear provenance: recorder-native vs WatchLog vision

## Acceptance
One physical recorder event appears exactly once in WatchLog, with the correct camera and snapshot.

---

# P6 — recording/storage health

Health is a product feature, not a side effect.

## Required state
- NVR reachable/authenticated
- channel present/enabled
- camera video state
- recording state per active channel
- storage state/capacity/fault
- last successful observation
- monitoring gaps

## Rules
- distinguish unreachable NVR from offline camera
- disabled/unconfigured channels are not alarms
- do not claim recording failure without evidence
- persist changes locally before cloud reconciliation

## Acceptance
Disconnect one camera, stop recording on one channel, restart the NVR and simulate Internet loss. WatchLog must report each layer correctly.

---

# P7 — archive search + video extraction

This is a release-critical feature.

## Dahua path

Current validated shape:

```
WatchLog UTC request
      ↓
read recorder clock
      ↓
convert to recorder-local wall clock
      ↓
mediaFileFind
      ↓
prove archive segment exists
      ↓
retrieve media
      ↓
validate non-empty bytes/container
      ↓
upload/store evidence
```

## Required adapter chain

For Dahua, test in this order and keep only field-proven methods:

1. archive search returns actual `FilePath`
2. filename-based recorder download if supported by firmware
3. current time-window `loadfile.cgi` path
4. recorded RTSP playback/remux
5. NetSDK adapter only if HTTP/RTSP paths cannot be made reliable

The connector must return a truthful reason:
- no recording exists
- recorder download unsupported
- authentication failed
- timeout
- invalid/empty media
- success

## Evidence storage
Completed evidence should end in private object storage, not long-term database chunks.

Store:
- object key
- SHA-256
- byte size
- start/end
- site/camera
- request/incident
- provenance
- retention metadata

## Acceptance
Request a 60-second clip around a known timestamp and obtain a non-empty playable file with correct channel/time provenance.

---

# P8 — remote control

## Read plane
Keep and harden:
- recorder identity
- channels
- clock
- faults
- analytics config
- recording state
- storage
- snapshot
- composite inspection
- archive/recording queries

## Write plane
Only capability-gated, audited, reversible writes.

Current safe pattern:

```
read current
   ↓
calculate minimal diff
   ↓
apply
   ↓
read back
   ↓
verify
   ↓
success

verify failed
   ↓
rollback
   ↓
verify rollback
```

Initial allowed writes:
- channel title
- supported SMD configuration
- time/NTP configuration

Do **not** expose by default:
- format HDD
- factory reset
- delete recordings
- firmware flash
- credential replacement

## Acceptance
Every write has actor/site/device/action/before/after/result audit data and cannot be executed when the server-side site gate is off.

---

# P9 — server-side vision pipeline

After connector evidence is reliable, move intelligence fully into the private server stack.

## Stack

```
Supabase queue
     ↓
vision-worker
     ↓
private MinIO mirror
     ↓
local Ollama multimodal model
     ↓
structured visual finding
     ↓
ai_evidence
     ↓
day summary / Watch AI context
```

## Before production
- deploy migrations 0111–0114 only after migration tests pass
- deploy MinIO
- deploy Ollama
- deploy vision worker
- heartbeat visible in `vision_worker_status`
- process a small controlled queue first
- then drain backlog

Start low concurrency on the current 8-core/24-GB CPU host and benchmark before increasing it.

## Acceptance
A connector snapshot travels:
snapshot → private MinIO → local vision → structured review → AI evidence → day summary.

Raw CCTV bytes are not sent to third-party LLMs.

---

# P10 — dwell, incidents, Watch AI, reports

Use structured visual/event evidence, not raw frame-by-frame conversational inference.

## Intelligence pipeline

```
recorder events + visual observations
          ↓
camera timeline
          ↓
temporal correlation
          ↓
presence/activity intervals
          ↓
dwell
          ↓
episodes
          ↓
incidents
          ↓
Watch AI + reports
```

Watch AI should answer:
- what happened
- where/when
- evidence supporting it
- whether it needs attention
- recommended next operational step

It should not expose object-store paths, workers, model names or internal infrastructure to customers.

## Acceptance
For a known test scenario, WatchLog reports correct start/end/dwell and can point to the relevant snapshot/clip evidence.

---

# P11 — live video (after evidence path is stable)

Do not continuously relay every camera.

## On-demand design

```
Browser asks for Camera N
      ↓
WatchLog authorizes tenant/site/camera
      ↓
short-lived live session
      ↓
Site Connector opens local NVR RTSP substream
      ↓
publishes outward
      ↓
cloud MediaMTX
      ↓
WebRTC
      ↓
browser
```

Prefer H.264 substreams to avoid continuous transcoding.
Use FFmpeg only where remux/transcode is necessary.
Terminate publisher when session expires/no viewers remain.

## Acceptance
- one-click live camera view
- no inbound customer firewall rule
- tenant-isolated session
- stream terminates after viewer/session close
- heartbeat remains unaffected by media failure

---

# P12 — second-vendor acceptance

After Dahua is golden, prove Hikvision with a real NVR.

Repeat the same acceptance matrix:
- ONVIF on/off discovery
- native ISAPI auth
- inventory
- events
- snapshots
- health
- recording/storage
- archive
- clip
- supported control
- reconnect

Only then call Hikvision production-supported.

---

# P13 — future agentless optimization

After the universal connector is proven, evaluate:

- Dahua Auto Register / NetSDK direct-to-cloud
- Hikvision ISUP direct-to-cloud

These become **WatchLog Direct** connection options, not replacements for the connector.

Target future model:

```
Dahua supported direct ─────► WatchLog Direct
Hikvision supported direct ─► WatchLog Direct
everything else ────────────► Site Connector
```

The portal should hide the plumbing and simply show recorder/camera health and capabilities.

---

# Production definition of done

A WatchLog site is READY only when all required checks pass:

1. connector enrolled and heartbeating
2. NVR identity proven
3. credential encrypted locally
4. channel inventory synchronized
5. event path proven
6. snapshot path proven
7. health path proven
8. recording/storage state proven
9. archive search proven
10. required evidence clip path proven
11. cloud ingest confirmed
12. background connector auto-start confirmed

AI and live video may have separate capability/status gates during rollout.

---

# Immediate execution order

1. Repair CI/execution gates.
2. Fix vision-worker missing imports.
3. Finish/validate PR #57 connector package.
4. Run Al-Khalid with ONVIF disabled and prove discovery/auth/inventory.
5. Make heartbeat/reconnect/event/snapshot/health green.
6. Fix Dahua 60-second clip extraction and store completed clips in private media storage.
7. Validate Site Control read + safe-write contract.
8. Deploy/test migrations 0111–0114 and private vision stack.
9. Connect structured vision findings to dwell/incidents/Watch AI/reports.
10. Add on-demand MediaMTX/WebRTC live viewing.
11. Validate real Hikvision hardware.
12. Only then evaluate direct-cloud vendor registration.
