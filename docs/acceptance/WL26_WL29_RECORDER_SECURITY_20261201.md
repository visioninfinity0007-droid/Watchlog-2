# WL-26 / WL-29 — recorder identity and secure recovery checkpoint — 2026-12-01

## Verified implementation boundary

- Current runtime `agent_core.open_driver` and its shared identity verifier reject a device with a missing or differing serial when a serial is already pinned. Unpinned legacy hardware remains compatible. A rejected session is closed; the health assessment remains unknown rather than inventing the other recorder's camera inventory. A recorder reporting a serial during one firmware/API path but not another needs field compatibility acceptance before release.
- Direct configured-driver probe failures close their sessions before retry or fallback. Same-host port fallback diagnostics no longer print the endpoint.
- Explicit recovery probe accepts at most four pre-approved private IPv4 HTTP(S) endpoints, validates the full list before contact, disallows credentials, paths, DNS/public addresses and HTTPS downgrade, and requires a known matching serial plus saved vendor when available. A registry-bound probe must match its registry serial pin. No model-only matching, broad LAN authentication, credential writes, or automatic registry relocation. Authentication refusal aborts the candidate sequence; ambiguous matches close all candidate sessions.
- The legacy rediscovery adapter is not called by the current runtime. It now requires an explicit approved list and rejects registry-bound configurations. The new probe is a tested building block, NOT a completed automatic multi-NVR rediscovery feature. Authorized endpoint provisioning, network discovery without credential spray, redirect/TLS verification across vendor drivers, atomic registry compare-and-swap and worker reconnection coordination remain required before enabling automatic relocation. No new public ports or site network scans were performed.
- Collector and multi-recorder preflight error diagnostics remove known recorder login values, their URL-encoded forms, URLs and IPv4 addresses. This is a focused improvement, not a comprehensive proof that all logs or stored diagnostics contain no secrets.

## Local-first threat model and release checklist

| Boundary / risk | Existing mechanism or this change | Evidence / residual work |
|---|---|---|
| Physical recorder identity across DHCP changes | Stable local/cloud recorder UUID, saved serial, new fail-closed check | Synthetic address swap and missing-serial tests; actual firmware and controlled IP-change/restart acceptance outstanding |
| Credential replay to wrong device | DPAPI recorder-local credentials; approved endpoint proof and auth refusal stop | Synthetic denied endpoint and auth refusal tests; authorized endpoint provisioning and vendor redirect/TLS behavior require review |
| Recorder metadata and logs | Non-secret registry, recorder-scoped runtime; targeted error redaction | Registry/reinstall tests and synthetic literal/encoded credential rejection; full diagnostics and support bundle audit pending |
| Cross-site access | Existing site binding and cloud contract | Existing multi-recorder tests; production RLS/grant and signed evidence URL negative tests not complete |
| Offline evidence and raw recordings | Local recorder and event spool; only authorized evidence retrieval | Retention/DPAPI configuration, local spool data-at-rest review and restore exercise pending |
| Updates and enrollment | Existing credential store, installer and registry site ownership checks | Signed update and revocation acceptance, production backup restore and recovery sign-off pending |

## Actual production read-only observation — 1 Dec 2026 12:43–12:45 PKT

Latest agent per site and its reported recorder health only; historical agents excluded. Counts below are the reported recorder statuses, not physical inventory proof.

| Site | Agent version | Latest contact (PKT) | Latest still (PKT) | Recorder result | Configured cameras |
|---|---|---|---|---|---:|
| Al-Khalid | 5.1.14 | Dec 1 12:43 | Dec 1 12:43 | 1/1 reachable | 5 |
| HASCO | 5.1.13 | Dec 1 12:43 | Dec 1 12:43 | 1/1 reachable | 8 |
| Resource Linked | 5.1.14 | Dec 1 12:43 | Dec 1 12:43 | 2/3 reachable, one unreachable | 16 |
| Eden College | 5.1.13 | Dec 1 12:43 | Dec 1 12:43 | 1/1 reachable | 32 |
| Chai Wala | 5.1.13 | Nov 29 20:38 | Nov 16 08:36 | last report unreachable | 8 |

Eden ingestion recovered since the prior checkpoint; cause and sustained operation are not established. Resource Linked needs site-authorized recorder-by-recorder LAN/topology verification, controlled restart and IP-change tests with unchanged identities and fresh evidence. Chai Wala needs field verification of the site PC/network and recorder reachability. No physical changes or credential rotations performed.

## Test status
Initial focused security/registry/Setup graph suite: 59 passed. Broader suite before diagnostic redaction: 116 passed, two existing sub-0.5-second startup timing gates failed (0.77 s and 0.83 s). Comparison branch (WL-25, no recorder-runtime modifications): 1 passed / 1 failed on these gates, collector start 0.94 s. After diagnostic redaction, broad combined suite: 136 passed, one timing failure (collector start 0.70 s). Threshold unchanged. This reproduces the collector timing failure outside the new patch; it does not establish its precise cause. Release remains blocked pending broader gate resolution, compatibility and installed-agent field acceptance. No merge, production deployment or customer network change is claimed.

## Startup profiling follow-up — 1 Dec 2026
Instrumented synthetic startup: legacy spool preparation 304.6 ms, total binding 498.3 ms, total preflight 682.9 ms, worker initialization 253.6 ms; overlapping timings, not additive. Collector started in 1.06 s. Removed the empty legacy spool creation on fresh installations; orphan SQLite sidecars explicitly fail closed. Consolidated SQLite schema creation into one atomic transaction while retaining WAL and synchronous settings; failed initialization closes its connection. Existing spool validation and continuity stamping remain unchanged. Added two tests for the absent spool and orphan sidecar paths. Combined spool / recorder startup / fanout suite: 54 passed, one unchanged 0.5 s collector timing gate failed at 0.61 s. This is an observed improvement, not a controlled benchmark or a passing performance gate. Further optimization and actual installer/hardware validation remain required.
