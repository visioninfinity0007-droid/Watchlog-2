"""Hikvision ISAPI archive search and bounded video download.

Uses the documented ContentMgmt search/download flow:
  POST /ISAPI/ContentMgmt/search -> playbackURI
  GET/POST /ISAPI/ContentMgmt/download -> recorded bytes

Everything is read-only and bounded. The implementation deliberately fails closed:
a firmware that does not support the endpoint returns unknown/unsupported rather than
fabricating recovered evidence.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import time
import uuid
import xml.etree.ElementTree as ET
from urllib.parse import urlparse
from xml.sax.saxutils import escape

import requests
from requests.auth import HTTPBasicAuth

from drivers.base import DriverError, NvrAuthFailed, NvrUnreachable, explain
from drivers.hikvision import HikvisionDriver

MAX_CLIP_BYTES = 32 * 1024 * 1024
SEARCH_LIMIT = 40
SEARCH_TIMEOUT = (5, 15)
DOWNLOAD_CONNECT_TIMEOUT = 6
DOWNLOAD_READ_TIMEOUT = 15
DOWNLOAD_BUDGET_SECONDS = 60
DIRECT_DOWNLOAD_BUDGET_SECONDS = 30
ARCHIVE_PROOF_WINDOW = 1800


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _iso(value: datetime) -> str:
    return _utc(value).isoformat(timespec="seconds").replace("+00:00", "Z")


def _compact(value: datetime) -> str:
    return _utc(value).strftime("%Y%m%dT%H%M%SZ")


def _track(channel: str, kind: str = "stream") -> int:
    try:
        n = int(str(channel))
    except (TypeError, ValueError) as exc:
        raise DriverError("invalid Hikvision channel") from exc
    suffix = {"stream": 1, "sub_stream": 2, "picture": 3}.get(kind, 1)
    return n * 100 + suffix


def _post(driver: HikvisionDriver, path: str, body: str, *, stream=False, timeout=None):
    """POST one bounded ISAPI request on this worker's dedicated driver.

    The incident-footage worker opens its own driver/session. A process-global
    Hikvision HTTP lock is therefore unnecessary and harmful: holding it while
    a recorder stalls can starve health/archive work on other driver instances.
    """
    url = driver.base_url + path
    try:
        response = driver.s.post(
            url,
            data=body.encode("utf-8"),
            headers={"Content-Type": "application/xml"},
            stream=stream,
            timeout=timeout or driver.timeout,
        )
    except requests.RequestException as error:
        raise NvrUnreachable(f"{url}: {explain(error)}") from error

    if response.status_code == 401:
        challenge = (response.headers.get("WWW-Authenticate") or "").lower()
        if "basic" in challenge and "digest" not in challenge:
            driver.s.auth = HTTPBasicAuth(driver.username, driver.password)
            response.close()
            try:
                response = driver.s.post(
                    url,
                    data=body.encode("utf-8"),
                    headers={"Content-Type": "application/xml"},
                    stream=stream,
                    timeout=timeout or driver.timeout,
                )
            except requests.RequestException as error:
                raise NvrUnreachable(f"{url}: {explain(error)}") from error
    if response.status_code in (401, 403):
        response.close()
        raise NvrAuthFailed(
            f"{url}: HTTP {response.status_code} — recorder rejected the username or password"
        )
    if response.status_code >= 400:
        try:
            detail = response.text[:180]
        except Exception:
            detail = ""
        response.close()
        raise DriverError(f"{url}: HTTP {response.status_code} {detail}".strip())
    driver.last_activity_monotonic = time.monotonic()
    return response

def _strip(root: ET.Element) -> ET.Element:
    for node in root.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    return root


def _search_body(channel: str, start: datetime, end: datetime, offset: int, limit: int) -> str:
    # Hikvision recorder firmware is strict about this legacy schema.
    # Many NVRs expect the historical misspelling searchResultPostion and
    # require a video selector plus a recording metadata descriptor before
    # returning playbackURI rows.
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<CMSearchDescription version="1.0" xmlns="http://www.isapi.org/ver20/XMLSchema">'
        f'<searchID>{uuid.uuid4()}</searchID>'
        f'<trackIDList><trackID>{_track(channel)}</trackID></trackIDList>'
        '<timeSpanList><timeSpan>'
        f'<startTime>{_iso(start)}</startTime><endTime>{_iso(end)}</endTime>'
        '</timeSpan></timeSpanList>'
        '<contentTypeList><contentType>video</contentType></contentTypeList>'
        f'<maxResults>{min(SEARCH_LIMIT, max(1, int(limit)))}</maxResults>'
        f'<searchResultPostion>{max(0, int(offset))}</searchResultPostion>'
        '<metadataList>'
        '<metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor>'
        '</metadataList>'
        '</CMSearchDescription>'
    )

def search_recordings(driver: HikvisionDriver, channel: str, start: datetime, end: datetime,
                      *, offset: int = 0, limit: int = SEARCH_LIMIT) -> dict:
    if end <= start:
        raise DriverError("invalid Hikvision archive time window")
    response = _post(driver, "/ISAPI/ContentMgmt/search",
                     _search_body(channel, start, end, offset, limit), timeout=SEARCH_TIMEOUT)
    try:
        root = _strip(ET.fromstring(response.content))
    except ET.ParseError as error:
        raise DriverError(f"Hikvision archive search returned invalid XML: {error}") from error
    finally:
        response.close()

    status = (root.findtext("responseStatusStrg") or root.findtext("responseStatus")
              or "").strip().upper()
    matches = []
    for item in root.findall(".//searchMatchItem"):
        playback = (item.findtext(".//playbackURI") or "").strip()
        st = (item.findtext(".//startTime") or "").strip()
        et = (item.findtext(".//endTime") or "").strip()
        if not (st and et):
            continue
        matches.append({
            "track_id": (item.findtext(".//trackID") or str(_track(channel))).strip(),
            "start": st,
            "end": et,
            "playback_uri": playback,
        })

    more = status == "MORE"
    next_offset = offset + len(matches) if more and matches else None
    return {"status": "supported", "matches": matches, "next_offset": next_offset,
            "response_status": status or ("OK" if matches else "NO MATCHES")}


def enumerate_historical_events(driver: HikvisionDriver, channel, start, end,
                                cursor=None, limit: int = 500) -> dict:
    offset = int(cursor or 0)
    page = search_recordings(driver, str(channel), start, end, offset=offset,
                             limit=min(SEARCH_LIMIT, max(1, int(limit))))
    events = []
    for row in page["matches"]:
        events.append({
            "ts": row["start"],
            "type": "recorded_segment",
            "device_event_id": (
                row["playback_uri"] or
                f"hik:{channel}:{row['start']}:{row['end']}"
            ),
            "channel": str(channel),
            "segment": {
                "start": row["start"],
                "end": row["end"],
                "playback_uri": row["playback_uri"],
            },
        })
    nxt = str(page["next_offset"]) if page.get("next_offset") is not None else None
    return {"status": "supported", "events": events, "next_cursor": nxt}


def _download_timeout(deadline: float) -> tuple[float, float]:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise DriverError(
            "Hikvision footage download exceeded the bounded transfer deadline"
        )
    # requests' read timeout is an inactivity timeout, not a total transfer
    # deadline. Keep it short and enforce the wall-clock deadline while reading.
    return (
        min(float(DOWNLOAD_CONNECT_TIMEOUT), max(1.0, remaining)),
        min(float(DOWNLOAD_READ_TIMEOUT), max(1.0, remaining)),
    )


def _read_download_response(response, *, deadline: float) -> bytes | None:
    try:
        chunks = []
        total = 0
        for chunk in response.iter_content(chunk_size=256 * 1024):
            if time.monotonic() >= deadline:
                raise DriverError(
                    "Hikvision footage download exceeded the bounded transfer deadline"
                )
            if not chunk:
                continue
            total += len(chunk)
            if total > MAX_CLIP_BYTES:
                raise DriverError("Hikvision incident footage exceeds the 32 MiB limit")
            chunks.append(chunk)
        data = b"".join(chunks)
        if not data:
            return None
        head = data[:500].lstrip().lower()
        if (b"<responsestatus" in head or b"<html" in head or
                b"<!doctype" in head or b"<cmsearchresult" in head):
            return None
        return data
    finally:
        response.close()


def _download_uri(driver: HikvisionDriver, playback_uri: str, *, deadline: float | None = None) -> bytes | None:
    """Download one recorder-returned playback URI without blocking other NVR work.

    Hikvision firmware generations expose three compatible shapes in the field:
    modern plug-in-free GET with playbackURI as a query parameter, legacy GET
    with a downloadRequest XML body, and POST with the same body. Try them in
    that order, but share ONE hard wall-clock budget across all attempts.
    """
    body = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<downloadRequest version="1.0" xmlns="http://www.isapi.org/ver20/XMLSchema">'
        f'<playbackURI>{escape(playback_uri)}</playbackURI>'
        '</downloadRequest>'
    )
    url = driver.base_url + "/ISAPI/ContentMgmt/download"
    deadline = deadline or (time.monotonic() + DOWNLOAD_BUDGET_SECONDS)
    payload = body.encode("utf-8")
    attempts = (
        ("GET", {"params": {"playbackURI": playback_uri}}),
        ("GET", {"data": payload}),
        ("POST", {"data": payload}),
    )

    last_error = None
    for method, extra in attempts:
        if time.monotonic() >= deadline:
            break
        try:
            response = driver.s.request(
                method,
                url,
                headers={"Content-Type": "application/xml"},
                stream=True,
                timeout=_download_timeout(deadline),
                **extra,
            )
        except requests.RequestException as error:
            last_error = NvrUnreachable(f"{url}: {explain(error)}")
            continue

        if response.status_code == 401:
            challenge = (response.headers.get("WWW-Authenticate") or "").lower()
            if "basic" in challenge and "digest" not in challenge:
                driver.s.auth = HTTPBasicAuth(driver.username, driver.password)
                response.close()
                try:
                    response = driver.s.request(
                        method,
                        url,
                        headers={"Content-Type": "application/xml"},
                        stream=True,
                        timeout=_download_timeout(deadline),
                        **extra,
                    )
                except requests.RequestException as error:
                    last_error = NvrUnreachable(f"{url}: {explain(error)}")
                    continue
        if response.status_code in (401, 403):
            response.close()
            raise NvrAuthFailed(
                f"{url}: HTTP {response.status_code} — recorder rejected the username or password"
            )
        if response.status_code >= 400:
            response.close()
            continue

        driver.last_activity_monotonic = time.monotonic()
        try:
            data = _read_download_response(response, deadline=deadline)
        except requests.RequestException as error:
            last_error = NvrUnreachable(f"{url}: {explain(error)}")
            continue
        except (DriverError, NvrUnreachable) as error:
            last_error = error
            continue
        if data:
            return data

    if time.monotonic() >= deadline:
        raise DriverError(
            "Hikvision footage download exceeded the bounded transfer deadline"
        )
    if last_error is not None:
        raise last_error
    return None

def _by_time_uri(driver: HikvisionDriver, channel: str, start: datetime, end: datetime) -> str:
    host = urlparse(driver.base_url).hostname or "127.0.0.1"
    return (
        f"rtsp://{host}/Streaming/tracks/{_track(channel)}/"
        f"?starttime={_compact(start)}&endtime={_compact(end)}"
    )


def get_clip(driver: HikvisionDriver, channel: str, start: datetime, end: datetime) -> bytes | None:
    """Download one bounded incident window with a hard total transfer budget.

    Search first to learn whether this firmware exposes recorder metadata, but
    download the exact requested time window before trying a recorder-returned
    file URI. Search results can point at a much larger recording file; making
    that the first transfer is how a 30-second incident request can appear to
    hang or exceed the clip-size limit.
    """
    if end <= start:
        raise DriverError("invalid Hikvision incident footage time window")

    deadline = time.monotonic() + DOWNLOAD_BUDGET_SECONDS
    search_error = None
    download_error = None
    matches = []
    try:
        result = search_recordings(driver, str(channel), start, end, offset=0, limit=8)
        matches = list(result.get("matches") or [])
    except NvrAuthFailed:
        raise
    except (DriverError, NvrUnreachable) as error:
        search_error = error

    # Prefer the documented download-by-time shape so a short request stays a
    # short request even when ContentMgmt search returns a large backing file.
    direct_deadline = min(
        deadline,
        time.monotonic() + DIRECT_DOWNLOAD_BUDGET_SECONDS,
    )
    try:
        data = _download_uri(
            driver,
            _by_time_uri(driver, str(channel), start, end),
            deadline=direct_deadline,
        )
        if data:
            return data
    except NvrAuthFailed:
        raise
    except (DriverError, NvrUnreachable) as error:
        download_error = error

    # Older firmware may require the recorder-returned playback URI (including
    # name/size metadata). Keep that compatibility fallback, but only within the
    # remaining global budget.
    for row in matches:
        if time.monotonic() >= deadline:
            break
        uri = row.get("playback_uri")
        if not uri:
            continue
        try:
            data = _download_uri(driver, uri, deadline=deadline)
            if data:
                return data
        except NvrAuthFailed:
            raise
        except (DriverError, NvrUnreachable) as error:
            download_error = error

    if download_error is not None:
        raise download_error
    if search_error is not None:
        raise search_error
    return None

def historical_capability(driver: HikvisionDriver = None) -> dict:
    return {"events": "supported", "snapshots": "unsupported", "segments": "supported"}


def prove_recorder_archive(driver: HikvisionDriver, channel, *, now=None,
                           window_seconds: int = ARCHIVE_PROOF_WINDOW, limit: int = 8) -> dict:
    now = now or datetime.now(timezone.utc)
    start = now - timedelta(seconds=max(60, int(window_seconds)))
    proof = {"status": "unknown", "channel": str(channel), "segments_found": 0,
             "sample": [], "detail": ""}
    try:
        result = enumerate_historical_events(driver, channel, start, now, None, limit)
    except NvrAuthFailed:
        proof["detail"] = "The recorder archive rejected the configured login."
        return proof
    except Exception:
        proof["detail"] = "The recorder did not answer the Hikvision archive search."
        return proof
    if result.get("status") != "supported":
        proof["detail"] = "The recorder archive search is not supported on this firmware."
        return proof
    rows = result.get("events") or []
    proof["segments_found"] = len(rows)
    proof["sample"] = [(r.get("segment") or {}) for r in rows[:3]]
    if rows:
        proof["status"] = "verified"
        proof["detail"] = f"{len(rows)} recorded segment(s) found through Hikvision ISAPI."
    else:
        proof["status"] = "empty"
        proof["detail"] = "Archive API worked, but no recorded footage was found in the proof window."
    return proof


def install() -> None:
    HikvisionDriver.get_clip = get_clip
    HikvisionDriver.enumerate_historical_events = (
        lambda self, channel, start, end, cursor=None, limit=500:
        enumerate_historical_events(self, channel, start, end, cursor, limit)
    )
    HikvisionDriver.get_recorded_segment = (
        lambda self, channel, start, end:
        {"status": "supported", "bytes": get_clip(self, channel, start, end)}
    )
    HikvisionDriver.historical_capability = lambda self: historical_capability(self)


__all__ = [
    "search_recordings", "enumerate_historical_events", "get_clip",
    "historical_capability", "prove_recorder_archive", "install",
    "MAX_CLIP_BYTES", "SEARCH_LIMIT",
]
