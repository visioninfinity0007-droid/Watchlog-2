#!/usr/bin/env python3
"""Truth/metadata contracts for incident footage completion."""
from __future__ import annotations

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "agent"
sys.path.insert(0, str(AGENT))

import incident_evidence as ie  # noqa: E402


class CapDriver:
    def __init__(self, status):
        self.status = status
    def historical_capability(self):
        return {"segments": self.status}


def test_no_bytes_is_not_automatically_unsupported():
    assert ie._clip_is_unsupported(CapDriver("supported")) is False
    assert ie._clip_is_unsupported(CapDriver("unknown")) is False
    assert ie._clip_is_unsupported(CapDriver("unsupported")) is True


def test_mp4_payload_is_labelled_mp4():
    data = b"\x00\x00\x00\x18ftypmp42" + b"x" * 32
    assert ie._clip_media(data, "hikvision-isapi") == ("video/mp4", "mp4")


def test_dahua_payload_is_labelled_dav():
    assert ie._clip_media(b"DHAV" + b"x" * 32, "dahua-cgi") == ("video/x-dav", "dav")
    # NativeDahuaDriver is the production registry wrapper.
    assert ie._clip_media(b"binary" * 8, "dahua-native") == ("video/x-dav", "dav")


if __name__ == "__main__":
    tests = [v for k, v in globals().copy().items() if k.startswith("test_") and callable(v)]
    for test in tests:
        test()
    print(f"OK: {len(tests)} incident footage truth contracts passed")
