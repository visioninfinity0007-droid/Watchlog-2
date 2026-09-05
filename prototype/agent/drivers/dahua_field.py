"""Field-facing Dahua extensions: native-AI provenance and incident playback.

The base Dahua CGI driver remains the protocol implementation. This subclass
adds only capabilities that need physical-recorder acceptance: tagging SMD/IVS
signals as recorder-native analytics, and retrieving a bounded recorded time
window on explicit operator request.
"""
from __future__ import annotations

from datetime import datetime, timezone

import requests
from requests.auth import HTTPBasicAuth

from .base import DriverError, Event, explain
from .dahua import DahuaDriver as _BaseDahuaDriver

MAX_CLIP_BYTES = 50_000_000
NATIVE_AI_CODES = {
    "SmartMotionHuman",
    "SmartMotionVehicle",
    "CrossLineDetection",
    "CrossRegionDetection",
    "LeftDetection",
    "TakenAwayDetection",
}
NATIVE_AI_CAPABILITIES = {"human_vehicle", "line_crossing", "intrusion"}


class DahuaFieldDriver(_BaseDahuaDriver):
    """Dahua driver with bounded evidence retrieval.

    Keep this False until the current client recorder proves identity, channels,
    native events and clip retrieval end-to-end. One passing model does not
    validate every Dahua firmware family.
    """

    name = "dahua-cgi"
    verified_against_hardware = False

    def _parse_line(self, line: str) -> Event | None:
        event = super()._parse_line(line)
        if event is None:
            return None
        code = str(event.payload.get("code") or "")
        if code in NATIVE_AI_CODES:
            # This means the recorder itself classified the event. It is NOT
            # facial recognition or identity; no person identity is produced.
            event.payload["classification_source"] = "recorder_ai"
            event.payload["native_analytic_code"] = code
            event.payload["native_ai"] = True
        return event

    def capabilities(self) -> dict:
        result = super().capabilities() or {"channels": []}
        available = False
        for channel in result.get("channels") or []:
            for analytic in channel.get("analytics") or []:
                if analytic.get("key") in NATIVE_AI_CAPABILITIES:
                    analytic["processing"] = "recorder_native"
                    if analytic.get("supported"):
                        available = True
                else:
                    analytic.setdefault("processing", "recorder_feature")
        result["recorder_ai"] = {
            "vendor": "Dahua",
            "available": available,
            "uses_existing_recorder_configuration": True,
            "identity_recognition": False,
        }
        return result

    @staticmethod
    def _utc(value: datetime) -> str:
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def _download_window(self, channel: int, start: datetime, end: datetime,
                         subtype: int) -> bytes | None:
        url = self.base_url + "/cgi-bin/loadfile.cgi"
        params = {
            "action": "startLoad",
            "channel": channel,
            "startTimeRealUTC": self._utc(start),
            "endTimeRealUTC": self._utc(end),
            "subtype": subtype,
            "Types": "dav",
        }
        try:
            response = self.s.get(
                url,
                params=params,
                stream=True,
                timeout=(self.timeout, 45),
            )
        except requests.RequestException as exc:
            raise DriverError(f"incident playback: {explain(exc)}") from exc

        if response.status_code == 401:
            # Match the compatibility fallback used by the base CGI helper.
            self.s.auth = HTTPBasicAuth(self.username, self.password)
            response.close()
            try:
                response = self.s.get(
                    url,
                    params=params,
                    stream=True,
                    timeout=(self.timeout, 45),
                )
            except requests.RequestException as exc:
                raise DriverError(f"incident playback: {explain(exc)}") from exc

        if response.status_code == 401:
            response.close()
            raise DriverError("incident playback: recorder rejected credentials")
        if response.status_code >= 400:
            status = response.status_code
            response.close()
            if status in (404, 405, 501):
                return None
            raise DriverError(f"incident playback: HTTP {status}")

        out = bytearray()
        try:
            for chunk in response.iter_content(chunk_size=256 * 1024):
                if not chunk:
                    continue
                out.extend(chunk)
                if len(out) > MAX_CLIP_BYTES:
                    raise DriverError("incident playback: clip exceeds 50 MB safety limit")
        finally:
            response.close()

        data = bytes(out)
        # A failed CGI sometimes returns a tiny text body with HTTP 200. Never
        # hand that to ffmpeg as if it were evidence.
        if len(data) < 1024:
            return None
        return data

    def get_clip(self, channel: str, start: datetime, end: datetime) -> bytes | None:
        try:
            ch = int(str(channel))
        except (TypeError, ValueError):
            return None
        if ch < 1 or end <= start:
            return None
        duration = (end - start).total_seconds()
        if duration > 120:
            raise DriverError("incident playback: requested window exceeds 120 seconds")

        # Prefer the recorder's substream to keep a short evidence request small
        # on a customer's uplink. Fall back to main stream where substream
        # playback is unavailable on older firmware.
        clip = self._download_window(ch, start, end, subtype=1)
        if clip:
            return clip
        return self._download_window(ch, start, end, subtype=0)
