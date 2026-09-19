# WatchLog Site Connector architecture

## Boundary

The Windows installation is a connectivity and evidence component, not an AI runtime.

The Site Connector owns:
- recorder discovery and vendor fingerprinting;
- local credential validation and encrypted credential storage;
- persistent WatchLog heartbeat;
- recorder-native events and bounded snapshots;
- camera/channel inventory;
- NVR, camera, recording and storage health;
- outbound command polling and capability-gated recorder control;
- archive enumeration, outage recovery and bounded incident-footage extraction;
- recorder-push provisioning where the recorder supports it;
- secure update, diagnostics and offline spooling.

WatchLog cloud owns:
- visual inference;
- object/person/activity interpretation;
- temporal correlation and dwell intelligence;
- episode/incident reasoning;
- reporting and Watch AI;
- private media retention/indexing.

Recorder-native smart events remain valid input. They are forwarded as recorder facts and are not treated as WatchLog local inference.

## Discovery when ONVIF is enabled

1. WS-Discovery is attempted as a fast source of device identity/address.
2. Local network scanning still runs and enriches the result with port/fingerprint evidence.
3. Native vendor drivers are preferred when a supported family is identified.

ONVIF is therefore useful, but is never the sole discovery dependency.

## Discovery when ONVIF is disabled

The connector enumerates active private IPv4 adapters, scans each distinct local subnet and uses read-only evidence:

- Dahua native SDK ports 37777/37778;
- Hikvision native SDK port 8000;
- RTSP 554;
- HTTP/HTTPS and common alternate web ports;
- web server/auth realm/title/body fingerprints;
- manual local IP entry as the final deterministic rescue path.

Known binary SDK ports are never probed as HTTP.

## Connection truth

Discovery does not imply full control.

- Dahua-family: native CGI driver is the primary path, ONVIF is fallback.
- Hikvision/HiLook: native ISAPI driver is the primary path, ONVIF is fallback.
- Other ONVIF-conformant recorders: ONVIF provides the supported generic path.
- Other vendors with ONVIF disabled may still be discovered/fingerprinted, but native control requires a vendor adapter.
- Xiongmai/XMEye-class proprietary recorders remain explicitly unsupported until a validated adapter exists.

The connector must never claim a capability merely because a port is open or a vendor was guessed.

## Control plane

Reads and writes are capability-gated. Current read plane includes identity, channels, clock, faults, analytics configuration, recording state, storage state, snapshots and composite inspection.

Writes use read-before / minimal-diff / apply / read-back / rollback semantics. Destructive operations such as storage format, factory reset or recording deletion are not exposed by default.

## Evidence

Dahua archive/clip retrieval is search-before-download, clock-aware, zero-based-channel-aware and bounded. Incident evidence workers are isolated from heartbeat/event collection so a recorder/media failure cannot kill site connectivity.

## Release rule

A production Windows package must:
- run the base resilient connector loop;
- disable WatchLog local inference;
- pass the offline `--connector-selftest`;
- preserve encrypted local recorder credentials;
- keep all cloud communication outbound-only;
- fail honestly when a recorder capability is not implemented or field-proven.

Real-hardware acceptance remains mandatory for vendor/firmware claims.
