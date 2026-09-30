#!/usr/bin/env python3
"""Hardware-free contracts for the Hikvision ISAPI archive/download implementation."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "agent"
sys.path.insert(0, str(AGENT))

import hikvision_archive as ha  # noqa: E402
from drivers.hikvision import HikvisionDriver  # noqa: E402


SEARCH_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<CMSearchResult xmlns="http://www.isapi.org/ver20/XMLSchema">
  <responseStatusStrg>MORE</responseStatusStrg>
  <numOfMatches>1</numOfMatches>
  <matchList>
    <searchMatchItem>
      <trackID>101</trackID>
      <timeSpan>
        <startTime>2026-09-25T08:00:00Z</startTime>
        <endTime>2026-09-25T08:01:00Z</endTime>
      </timeSpan>
      <mediaSegmentDescriptor>
        <playbackURI>rtsp://192.168.1.64/Streaming/tracks/101/?starttime=20260925T080000Z&amp;endtime=20260925T080100Z</playbackURI>
      </mediaSegmentDescriptor>
    </searchMatchItem>
  </matchList>
</CMSearchResult>"""


class Response:
    def __init__(self, content=b"", status=200, chunks=None):
        self.content = content
        self.status_code = status
        self.headers = {}
        self.text = content.decode("utf-8", "replace")
        self._chunks = chunks if chunks is not None else [content]
    def close(self):
        pass
    def iter_content(self, chunk_size=1):
        yield from self._chunks


class Session:
    def __init__(self):
        self.calls = []
        self.auth = None
    def post(self, url, data=None, headers=None, stream=False, timeout=None):
        body = data.decode() if isinstance(data, bytes) else str(data or "")
        self.calls.append(("POST", url, body, bool(stream), timeout, None))
        if url.endswith("/ISAPI/ContentMgmt/search"):
            return Response(SEARCH_XML)
        raise AssertionError(url)
    def request(self, method, url, data=None, headers=None, stream=False, timeout=None, params=None):
        body = data.decode() if isinstance(data, bytes) else str(data or "")
        self.calls.append((method, url, body, bool(stream), timeout, params))
        if url.endswith("/ISAPI/ContentMgmt/download"):
            return Response(chunks=[b"RECORDED-", b"VIDEO"])
        raise AssertionError(url)
    def close(self):
        pass


def driver():
    d = HikvisionDriver("http://192.168.1.64", "admin", "secret", timeout=2)
    d.s = Session()
    return d


def test_search_track_time_and_pagination():
    d = driver()
    start = datetime(2026, 9, 25, 8, 0, tzinfo=timezone.utc)
    end = datetime(2026, 9, 25, 8, 2, tzinfo=timezone.utc)
    result = ha.search_recordings(d, "1", start, end, offset=0, limit=8)
    assert result["status"] == "supported"
    assert result["matches"][0]["track_id"] == "101"
    assert result["matches"][0]["playback_uri"].startswith("rtsp://")
    assert result["next_offset"] == 1
    body = d.s.calls[0][2]
    assert d.s.calls[0][0] == "POST"
    assert "<trackID>101</trackID>" in body
    assert "<startTime>2026-09-25T08:00:00Z</startTime>" in body
    assert "<contentType>video</contentType>" in body
    assert "<searchResultPostion>0</searchResultPostion>" in body
    assert "//recordType.meta.std-cgi.com" in body


def test_enumeration_is_recovery_shape():
    d = driver()
    start = datetime(2026, 9, 25, 8, 0, tzinfo=timezone.utc)
    end = datetime(2026, 9, 25, 8, 2, tzinfo=timezone.utc)
    result = ha.enumerate_historical_events(d, "1", start, end, None, 8)
    event = result["events"][0]
    assert event["type"] == "recorded_segment"
    assert event["channel"] == "1"
    assert event["segment"]["playback_uri"].startswith("rtsp://")


def test_clip_download_is_bounded_binary_path():
    d = driver()
    start = datetime(2026, 9, 25, 8, 0, tzinfo=timezone.utc)
    end = datetime(2026, 9, 25, 8, 0, 10, tzinfo=timezone.utc)
    data = ha.get_clip(d, "1", start, end)
    assert data == b"RECORDED-VIDEO"
    assert d.s.calls[0][1].endswith("/ISAPI/ContentMgmt/search")
    download = [row for row in d.s.calls if row[1].endswith("/ISAPI/ContentMgmt/download")]
    assert download and download[0][0] == "GET"
    # Prefer the newer plug-in-free GET query form. The recorder-returned URI
    # must be passed intact and the transfer must use the bounded timeout tuple.
    assert download[0][5]["playbackURI"].startswith("rtsp://")
    assert download[0][4][0] <= ha.DOWNLOAD_CONNECT_TIMEOUT
    assert download[0][4][1] <= ha.DOWNLOAD_READ_TIMEOUT


class LegacyDownloadSession(Session):
    def request(self, method, url, data=None, headers=None, stream=False, timeout=None, params=None):
        body = data.decode() if isinstance(data, bytes) else str(data or "")
        self.calls.append((method, url, body, bool(stream), timeout, params))
        if not url.endswith("/ISAPI/ContentMgmt/download"):
            raise AssertionError(url)
        # Simulate firmware that rejects/answers XML to the modern query form
        # but accepts the documented legacy GET-with-downloadRequest body.
        if params:
            return Response(b"<ResponseStatus><statusString>Invalid Operation</statusString></ResponseStatus>")
        if method == "GET" and "<downloadRequest" in body:
            return Response(chunks=[b"LEGACY-", b"VIDEO"])
        return Response(status=405)


def test_legacy_get_body_download_fallback():
    d = driver()
    d.s = LegacyDownloadSession()
    start = datetime(2026, 9, 25, 8, 0, tzinfo=timezone.utc)
    end = datetime(2026, 9, 25, 8, 0, 10, tzinfo=timezone.utc)
    data = ha.get_clip(d, "1", start, end)
    assert data == b"LEGACY-VIDEO"
    downloads = [row for row in d.s.calls if row[1].endswith("/ISAPI/ContentMgmt/download")]
    assert downloads[0][5] is not None
    assert downloads[1][0] == "GET"
    assert "<downloadRequest" in downloads[1][2]
    assert "<playbackURI>" in downloads[1][2]


def test_archive_module_has_no_stale_driver_global_lock_dependency():
    # A fresh package must be importable against the current Hikvision driver.
    # The old archive module imported a symbol the driver no longer defined.
    assert "HIKVISION_HTTP_LOCK" not in Path(ha.__file__).read_text(encoding="utf-8")


def test_install_exposes_archive_to_production_driver():
    ha.install()
    d = driver()
    assert callable(getattr(d, "get_clip"))
    assert d.historical_capability()["segments"] == "supported"
    assert d.historical_capability()["events"] == "supported"


if __name__ == "__main__":
    tests = [v for k, v in globals().copy().items() if k.startswith("test_") and callable(v)]
    for test in tests:
        test()
    print(f"OK: {len(tests)} Hikvision archive/download contracts passed")
