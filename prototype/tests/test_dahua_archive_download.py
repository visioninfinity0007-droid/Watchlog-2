#!/usr/bin/env python3
"""Regression contracts for Dahua bounded archive download channel numbering."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "agent"
sys.path.insert(0, str(AGENT))

import dahua_archive as da  # noqa: E402


class Response:
    status_code = 200
    headers = {}
    text = ""
    def __init__(self, payload=b"DHAV-recorded-video"):
        self.payload = payload
        self.closed = False
    def iter_content(self, chunk_size=1):
        yield self.payload
    def close(self):
        self.closed = True


class Session:
    def __init__(self):
        self.calls = []
        self.auth = None
    def get(self, url, params=None, timeout=None, stream=False):
        self.calls.append((url, dict(params or {}), timeout, bool(stream)))
        return Response()


class Driver:
    base_url = "http://192.168.1.108"
    username = "admin"
    password = "secret"
    timeout = 2
    def __init__(self):
        self.s = Session()


def _download_channel(channel: str, *, search_has_rows: bool = True) -> int:
    d = Driver()
    start = datetime(2026, 9, 25, 8, 0, tzinfo=timezone.utc)
    end = datetime(2026, 9, 25, 8, 0, 10, tzinfo=timezone.utc)
    original_find = da.find_recordings
    original_localize = da._localize_window
    try:
        # Isolate the loadfile call: archive search itself deliberately uses
        # Dahua's different zero-based condition.Channel convention.
        da.find_recordings = lambda *a, **k: ([{"FilePath": "/mnt/dvr/example.dav"}] if search_has_rows else [])
        da._localize_window = lambda driver, a, b: (
            a.astimezone(timezone.utc).replace(tzinfo=None),
            b.astimezone(timezone.utc).replace(tzinfo=None),
        )
        data = da.get_clip(d, channel, start, end)
    finally:
        da.find_recordings = original_find
        da._localize_window = original_localize
    assert data.startswith(b"DHAV")
    call = d.s.calls[-1]
    assert call[0].endswith("/cgi-bin/loadfile.cgi")
    return int(call[1]["channel"])


def test_loadfile_channel_is_one_based_for_camera_1():
    assert _download_channel("1") == 1


def test_loadfile_channel_is_one_based_for_camera_8():
    assert _download_channel("8") == 8


def test_empty_archive_search_does_not_block_documented_time_download():
    # mediaFileFind conventions vary across firmware; loadfile-by-time is the
    # actual bounded extraction authority and must still be attempted.
    assert _download_channel("1", search_has_rows=False) == 1


if __name__ == "__main__":
    tests = [v for k, v in globals().copy().items() if k.startswith("test_") and callable(v)]
    for test in tests:
        test()
    print(f"OK: {len(tests)} Dahua archive channel contracts passed")
