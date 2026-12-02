"""
WatchLog — NVR driver interface.

Every driver is outbound-only: it opens connections to the NVR on the
local LAN and to Supabase over HTTPS, and never listens on a port. That
is the whole architectural point — nothing about a driver may require an
inbound connection, a port forward or a VPN.

A driver implements three things:

    probe()          — is this device mine? what is it?
    list_channels()  — which cameras exist
    stream_events()  — a long-lived generator yielding Event objects

stream_events() is a generator rather than a poll on purpose. Hikvision
(alertStream), Dahua (eventManager attach) and ONVIF (PullPoint) all
natively push over a client-initiated HTTP connection, which is both
lower latency and lighter on the device than repeated polling. A driver
whose device only supports polling simply polls inside the generator.

Events go into a local spool first and are drained to Supabase by the
agent, so a dropped internet link buffers instead of losing data.
"""

from __future__ import annotations

import threading
import warnings
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Iterator
from urllib.parse import urlsplit

import requests
from urllib3.exceptions import InsecureRequestWarning


@dataclass(frozen=True)
class DeviceInfo:
    vendor: str
    model: str | None = None
    firmware: str | None = None
    serial: str | None = None
    channel_count: int | None = None
    device_time: datetime | None = None
    driver: str = ""
    raw: dict = field(default_factory=dict)


@dataclass(frozen=True)
class Channel:
    channel: str
    name: str | None = None
    enabled: bool = True


@dataclass(frozen=True)
class Event:
    """
    One thing the device says happened.

    device_event_id is whatever stable identifier the device offers. Most
    devices offer none, in which case the server falls back to
    site+channel+timestamp+type — the dedupe key is computed in
    wl_ingest_events(), never here, so a stale agent build cannot weaken
    it.
    """
    channel: str | None          # None: the recorder's own event (disk, alarm input), no camera
    event_type: str
    device_ts: datetime
    device_event_id: str | None = None
    payload: dict = field(default_factory=dict)
    # base64 JPEG, attached by the agent after the driver yields the
    # event. Kept off the driver so a slow or broken camera snapshot can
    # never delay or lose the event itself.
    snapshot_b64: str | None = None
    # Cloud recorder UUID assigned by wl_sync_recorders. Drivers never invent
    # this; the Agent stamps it at the RecorderContext boundary. Kept after the
    # historical fields so older positional Event(...) constructors stay valid.
    recorder_id: str | None = None

    def to_json(self, agent_ts: datetime) -> dict:
        out = {
            # A recorder-scoped event has no camera: JSON null, never the string "None",
            # so wl_ingest_events joins no camera for it.
            "channel": None if self.channel is None else str(self.channel),
            "event_type": self.event_type,
            "device_event_id": self.device_event_id,
            "device_ts": _iso(self.device_ts),
            "agent_ts": _iso(agent_ts),
            "payload": self.payload,
        }
        if self.recorder_id:
            out["recorder_id"] = str(self.recorder_id)
        if self.snapshot_b64:
            out["snapshot_b64"] = self.snapshot_b64
        return out

    def with_recorder_id(self, recorder_id: str | None) -> "Event":
        return replace(self, recorder_id=str(recorder_id)) if recorder_id else self

    def with_snapshot(self, b64: str | None) -> "Event":
        return replace(self, snapshot_b64=b64) if b64 else self


def _iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


class DriverError(RuntimeError):
    """Device unreachable, refused credentials, or spoke an unexpected dialect."""


class NvrUnreachable(DriverError):
    """No usable response from the recorder at all — wrong address, offline, or a
    firewall in between. The recorder LAYER is down; we can make no claim about the
    cameras behind it (they become UNKNOWN, never OFFLINE)."""


class NvrAuthFailed(DriverError):
    """The recorder answered but rejected our credentials (HTTP 401/403). Distinct from
    unreachable: the box is there, the username/password is wrong — so this must read as
    a recorder-auth fault, never as a camera being offline or 'cameras could not be added'."""


class RecorderIdentityMismatch(DriverError):
    """A device answered at this recorder's address, but it reports a different serial
    number than the recorder saved for it (an address swap, a replaced unit). Its cameras
    and events are not this recorder's, so nothing is collected or synced from it; what
    the saved recorder's cameras are doing is unknown until Setup confirms the recorder."""


def explain(e: Exception) -> str:
    """
    Turn a requests/urllib3 exception into something a person can act on.

    This distinction is the whole diagnosis in the field and the raw
    message buries it under a wall of connection-pool detail:

      refused  -> the host IS there, nothing is listening on that port.
                  Almost always the web interface is on another port.
      timeout  -> nothing answered at all. Wrong address, wrong subnet,
                  or a firewall in between.

    Those have completely different fixes, so they must not both read as
    "Max retries exceeded".
    """
    low = str(e).lower()
    if "refused" in low:
        return ("connection refused - something is at that address but "
                "nothing is listening on this port")
    if "no route to host" in low or "unreachable" in low:
        return ("no route to host - this PC cannot reach that network at "
                "all (different subnet?)")
    if "timed out" in low or "timeout" in low:
        return ("timed out - no reply at all (wrong address, different "
                "network, or a firewall)")
    if "getaddrinfo" in low or "name or service not known" in low             or "name resolution" in low:
        return "hostname could not be resolved"
    if "certificate" in low or "ssl" in low:
        return "TLS/SSL rejected - try http:// instead of https://"
    if "connection reset" in low:
        return "connection reset by the device"
    return str(e).splitlines()[0][:160]


def _recovery_origin(url):
    try:
        parts = urlsplit(url)
        if (parts.scheme not in ("http", "https") or not parts.hostname
                or parts.username is not None or parts.password is not None):
            raise ValueError()
        return parts.scheme, parts.hostname.lower(), parts.port or (443 if parts.scheme=="https" else 80)
    except (TypeError, ValueError):
        raise DriverError("invalid recorder recovery request origin") from None


class RecoveryEndpointAdapter(requests.adapters.HTTPAdapter):
    """Fence every prepared request, including auth retries, to one origin."""
    def __init__(self, approved_url):
        super().__init__()
        self.origin = _recovery_origin(approved_url)

    def send(self, request, **kwargs):
        if _recovery_origin(request.url) != self.origin:
            raise DriverError("recorder recovery refused off-origin request")
        # The alternate endpoint has not yet established device identity.
        # Do not inherit the legacy self-signed TLS exception or any proxy.
        kwargs["verify"] = True
        kwargs["proxies"] = {}
        response = super().send(request, **kwargs)
        if 300 <= response.status_code < 400:
            response.close()
            raise DriverError("recorder recovery refused HTTP redirect")
        return response


class NvrDriver:
    """Base class. Subclasses must set `name` and implement the three methods."""

    @staticmethod
    def lan_session() -> requests.Session:
        """HTTP session for a recorder on the site LAN (field Build 69 / 5.0.26 behaviour).

        * trust_env = False: never route a 192.168/10.x/172.16-31 recorder through the PC's
          Windows/corporate proxy or PAC; field PCs with one turned a local login into a
          minute-long external timeout (W2 b0da326f, abd098a5).
        * verify = False: recorders redirect HTTP to HTTPS with a self-signed certificate; a
          browser works and so must the Agent. The traffic never leaves the LAN.
        """
        # verify=False is deliberate and LAN-only; do not write a warning per request to the log.
        warnings.filterwarnings("ignore", category=InsecureRequestWarning)
        session = requests.Session()
        session.trust_env = False
        session.verify = False
        return session

    name: str = "base"
    # Set by the collector: called by a stream driver as it (re)opens its event stream after
    # a drop (never on a planned re-slice), returning events to yield first (the recorder
    # restart check). Any exception it raises is swallowed: it never ends monitoring.
    on_stream_open = None
    # Honest metadata, surfaced by `--probe` and stored on the agent row.
    # Flip to True only once a driver has run against real hardware.
    verified_against_hardware: bool = False

    def __init__(self, base_url: str, username: str = "", password: str = "",
                 timeout: int = 15) -> None:
        self.base_url = base_url.rstrip("/")
        self.username = username
        self.password = password
        self.timeout = timeout

    def restrict_recovery_endpoint(self, approved_url: str) -> None:
        """Before probing an alternate endpoint; retain the fence on adoption."""
        if _recovery_origin(self.base_url) != _recovery_origin(approved_url):
            raise DriverError("recorder recovery origin mismatch")
        session = getattr(self, "s", None)
        if not isinstance(session, requests.Session):
            raise DriverError("recorder recovery transport cannot be restricted")
        for adapter in set(session.adapters.values()):
            adapter.close()
        session.adapters.clear()
        session.mount("http://", RecoveryEndpointAdapter(approved_url))
        session.mount("https://", RecoveryEndpointAdapter(approved_url))
        session.trust_env = False
        session.verify = True
        session.proxies.clear()

    def probe(self) -> DeviceInfo:
        raise NotImplementedError

    def list_channels(self) -> list[Channel]:
        raise NotImplementedError

    def stream_events(self, stop: threading.Event) -> Iterator[Event]:
        raise NotImplementedError

    def capabilities(self) -> dict:
        """
        What analytics this recorder supports, and which are already on.

        Read-only. This never changes a setting on the customer's device -
        it reports what is there so the portal can show "your recorder
        supports motion, human/vehicle, line-crossing..." and mark what is
        already active. Enabling anything is a separate, opt-in, reversible
        step.

        Shape:
          {"channels": [
             {"channel": "1", "name": "Main Gate", "analytics": [
                {"key": "motion", "label": "Motion", "supported": true,
                 "active": true, "geometry": false},
                {"key": "human_vehicle", ..., "geometry": false},
                {"key": "line_crossing", ..., "geometry": true},
                ...]}]}

        `geometry: true` marks analytics that need a human to place a line
        or zone on the scene - the portal guides the user for those rather
        than pretending it can auto-configure them.

        Best-effort and FAIL SAFE: an endpoint that is missing or errors
        leaves that analytic 'unknown', never crashes the probe. Returns an
        empty channel list if the device exposes nothing we understand.
        """
        return {"channels": []}

    def get_snapshot(self, channel: str) -> bytes | None:
        """
        A still JPEG from `channel`, right now.

        This is what makes an incident report readable: a line saying
        "motion, Loading Bay, 02:14" is nearly useless on its own, and a
        still costs ~150 KB against a site uplink that a video clip would
        saturate. Return None if the device cannot produce one - a
        missing image must never cost us the event itself.
        """
        return None

    def probe_view_quality(self, channels=None) -> dict:
        """
        READ-ONLY: which still sizes this recorder can give per camera (view_quality.py).
        Each channel row: {"channel", "default": {"size", "bytes"}, "sharp": {"size", "bytes"},
        plus what the recorder reports about its streams}. Drivers that cannot tell say so.
        """
        return {"supported": False, "channels": []}

    def get_clip(self, channel: str, start: datetime, end: datetime) -> bytes | None:
        """
        Recorded video covering an incident window.

        Deliberately NOT called automatically. Clips run 5-50 MB; pulling
        one per event would swamp a site's connection and the storage
        budget. This exists to be driven on demand by an operator asking
        for one specific incident.

        Unimplemented on every driver until it can be tested against real
        hardware - the playback and download APIs are the least
        consistent part of both vendors' interfaces, and guessing at them
        would produce code that looks finished and silently returns
        corrupt files.
        """
        return None

    def storage_status(self) -> dict:
        """Recorder HDD/storage health, read-only, from the vendor storage API.

        Returns {'supported': bool, 'state': 'ok'|'degraded'|'fault'|None}. A driver that cannot read
        storage MUST report supported=False / state=None — it must never fabricate 'ok'. "We don't
        know" is the honest answer and becomes UNKNOWN upstream (a JPEG proves an image, not that the
        NVR is recording it). Low space is a DEGRADED signal, not a blanket 'fault'.
        """
        return {"supported": False, "state": None}

    def recording_status(self, channels) -> dict:
        """Per-channel recording state from the vendor RECORD config, read-only.

        Returns {'supported': bool, 'channels': {channel: 'recording'|'not_recording'|None}}.
        Unread/unsupported channels are None -> UNKNOWN upstream. Recording is NEVER inferred from
        a snapshot or from the camera being reachable.
        """
        return {"supported": False, "channels": {}}

    def get_clock(self) -> dict:
        """Recorder clock / timezone / DST / NTP, read-only, from the vendor time API.

        Returns {'supported': bool, 'current_time': str|None, 'timezone': str|None,
        'dst_enabled': bool|None, 'ntp_enabled': bool|None, 'ntp_server': str|None}. A driver
        that cannot read the clock reports supported=False — it never fabricates a time.
        """
        return {"supported": False}

    # -- focused reads + SAFE writes (Site Control managed tier). A driver that has not
    #    field-proven a write MUST NOT implement it — the default refuses so the
    #    transactional executor reports 'unsupported' rather than a silent no-op. --

    def get_channel_title(self, channel) -> "str | None":
        return None

    def set_channel_title(self, channel, name) -> None:
        raise DriverError("channel title write not supported on this driver")

    def get_smd(self, channel) -> dict:
        return {}

    def set_smd(self, channel, **kwargs) -> None:
        raise DriverError("SMD write not supported on this driver")

    def set_time_config(self, **kwargs) -> None:
        raise DriverError("time config write not supported on this driver")

    def current_faults(self) -> dict:
        """Current, PRESENT-TENSE recorder fault state, read-only, from an active vendor API.

        Distinct from stream_events(), which only fires on a TRANSITION: this answers "which
        channels are in video loss / tamper RIGHT NOW", so an outage that began before the agent
        started (or before a reconnect/resume) is still seen without waiting for a fresh event.

        Returns {'supported': bool, 'video_loss': [channel...], 'video_blind': [channel...]}.
        A driver that cannot query current state MUST report supported=False and empty lists — it
        must never fabricate "no faults", because that would turn an unverifiable camera green.
        Channels are 1-based strings, matching list_channels().
        """
        return {"supported": False, "video_loss": [], "video_blind": []}

    def _stream_open_events(self) -> list:
        """The events ``on_stream_open`` returns, or none. Never raises."""
        hook = self.on_stream_open
        if hook is None:
            return []
        try:
            return list(hook() or [])
        except Exception:                                  # noqa: BLE001
            return []

    def uptime_seconds(self) -> "float | None":
        """Seconds since the recorder last booted, read-only, or None when it cannot say.

        Used only as positive evidence of a recorder restart (the uptime went DOWN between
        two reads). None is never evidence of anything; a driver without an uptime API
        keeps this default."""
        return None

    # -- Historical backfill (recovered intelligence). Vendor-neutral, bounded, cursored. A
    #    driver that has not VALIDATED archive retrieval against real hardware MUST leave these
    #    at the 'unsupported' default — recovered data is second-class and must never be
    #    fabricated. Recovered events are tagged by the backfill runtime, never treated as live.
    def historical_capability(self) -> dict:
        """{'events': 'supported'|'unsupported'|'unknown', 'snapshots': ..., 'segments': ...}.
        Default: honestly unsupported on every axis."""
        return {"events": "unsupported", "snapshots": "unsupported", "segments": "unsupported"}

    def enumerate_historical_events(self, channel, start, end, cursor=None, limit: int = 500) -> dict:
        """A bounded, cursored page of recorded events in [start, end).
        Returns {'status': supported|unsupported|unknown, 'events': [...], 'next_cursor': str|None}.
        Each event dict carries at least ts, type (and device_event_id when the recorder offers one)."""
        return {"status": "unsupported", "events": [], "next_cursor": None}

    def get_historical_snapshot(self, channel, ts) -> dict:
        """A recorded still nearest `ts`. {'status': ..., 'frame_b64': str|None, 'actual_ts': ...}."""
        return {"status": "unsupported", "frame_b64": None}

    def get_recorded_segment(self, channel, start, end) -> dict:
        """A recorded clip for [start, end). {'status': ..., 'bytes': bytes|None}. Unimplemented
        until validated on real hardware (see get_clip)."""
        return {"status": "unsupported", "bytes": None}

    def close(self) -> None:
        pass

    def __repr__(self) -> str:
        return f"<{type(self).__name__} {self.base_url}>"
