# Dahua Native AI + Incident Evidence Field Acceptance

This gate is additive to `WINDOWS_RECORDER_FIELD_ACCEPTANCE.md`. It exists to prove two capabilities against physical hardware before WatchLog calls either one available:

1. consume useful AI classifications already produced by the recorder (for example Dahua SMD/IVS), without pretending those events are WatchLog cloud AI; and
2. retrieve a short recorded clip around a specific WatchLog incident on operator request, without continuous cloud video.

## Release boundary

Do not run this gate with the old 0.3.1 installer. First prove the Step 04 recorder-login fix on the client recorder. The evidence/native-AI build should be released separately after its migration + Edge Function are deployed and should not silently replace a previously validated installer.

## Recorder facts to record

Capture these from the physical recorder and the WatchLog probe, without recording credentials:

- vendor / exact model
- firmware / build
- recorder local IP
- HTTP and HTTPS management ports
- RTSP port
- native SDK/server port
- channel count
- recording mode and retention available for the test camera
- whether SMD / IVS / equivalent recorder analytics are enabled on the chosen camera

A pass on one model/firmware proves that model/firmware combination. It does not validate the whole vendor family.

## A. Native recorder AI

Use a camera where a recorder-native smart analytic is actually enabled. Prefer one of:

- Smart Motion Human (SMD)
- Smart Motion Vehicle (SMD)
- IVS line crossing
- IVS intrusion / cross-region

Generate one controlled event in view of the camera.

PASS requires all of the following:

- the event arrives in WatchLog;
- the event payload is marked internally as `classification_source=recorder_ai`;
- the original native analytic code is retained for diagnostics;
- the event is not sent through the redundant WatchLog local false-alarm classifier;
- the Incidents UI labels the detection source `Recorder AI`;
- Analytics shows the corresponding recorder-native capability as active/available after capability sync;
- no person identity is inferred or displayed.

Also generate an ordinary generic motion event where possible. It should remain eligible for WatchLog's local on-site person/vehicle filter. This proves the two paths are distinct rather than globally disabling local AI.

## B. Incident footage retrieval

Choose an incident on a camera that is known to be recording on the NVR. Ensure the recorder still retains the time window.

In WatchLog Incidents:

1. open the incident;
2. confirm the still image and timestamp;
3. click **Retrieve footage**;
4. observe status progress from requested -> recorder retrieval -> private upload -> ready;
5. play the resulting clip in the browser.

The default pilot evidence window is 30 seconds: 10 seconds before the incident and 20 seconds after it.

PASS requires:

- no clip is downloaded before the operator clicks Retrieve footage;
- Site Agent claims only a request belonging to its own tenant/site;
- recorder channel and time window come from the stored incident, not browser-supplied tenant/site IDs;
- the recorder returns recorded media for that window;
- the Site Agent prepares a browser-playable MP4 locally;
- the MP4 is at most 50 MB;
- upload uses a short-lived private Storage upload ticket;
- the object is stored in the private `incident-clips` bucket;
- portal playback uses a short-lived signed read URL;
- a user from another tenant cannot request or read the evidence;
- a suspended tenant cannot request or read evidence;
- recorder username/password and RTSP/management URLs never appear in Postgres, Storage metadata, browser responses, or logs;
- the UI continues to say that WatchLog does not continuously upload CCTV video.

## C. Failure cases

Prove at least these fail safely:

- recorder recording unavailable for the incident window -> customer-safe unavailable/failed state;
- Site Agent offline -> request waits, rather than falsely showing ready;
- wrong/expired agent secret -> claim/upload denied;
- event belongs to another tenant -> request denied;
- request references an event without a camera -> denied;
- clip larger than the safety limit -> rejected;
- invalid/non-MP4 cloud upload -> rejected;
- expired evidence metadata -> portal no longer signs a playback URL.

Do not intentionally disable a client's production recording to create a failure. Use a demo/test camera or an old/non-recorded time window.

## D. Recorder playback diagnostics

For Dahua-family hardware the field implementation uses the recorder's HTTP recorded-media API and requests UTC start/end times for the incident window. It prefers substream playback to control evidence size, with a main-stream fallback. Do not point WatchLog at the native SDK port as if it were HTTP.

If retrieval fails, record only:

- model / firmware
- channel number
- requested UTC start/end
- HTTP status or safe driver error class
- whether substream and main-stream playback were attempted
- returned byte count if any
- ffmpeg/remux result

Never record passwords, authorization headers, signed upload tokens, agent keys, or full signed URLs.

## E. Pilot verdict

Use one of:

- **PASS - NVR AI + INCIDENT FOOTAGE VERIFIED**: native smart event and on-demand clip both work end-to-end on this exact hardware/firmware.
- **PASS WITH LIMITATION**: one path works but a documented recorder/firmware limitation remains.
- **FAIL - DO NOT CLAIM AVAILABLE**: either capability cannot yet be proved against the physical device.

Only after PASS may the tested recorder model/firmware be added to the hardware-verified compatibility record. Keep broader Dahua support labeled field-dependent until additional models are proven.
