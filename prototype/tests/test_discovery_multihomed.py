#!/usr/bin/env python3
"""Regression tests for recorder discovery on multi-homed site PCs.

0.4.2 field regression: a site where the older build found the Dahua recorder
could show no recorder in Search Network. Auto-discovery must not depend on the
single interface Windows uses for internet access: CCTV commonly sits on a
second Ethernet /24 while Wi-Fi is the default route.
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "agent"))

import discover  # noqa: E402


def test_auto_sweep_includes_every_distinct_local_subnet(monkeypatch):
    monkeypatch.setattr(
        discover,
        "local_ipv4s",
        lambda: ["192.168.10.25", "10.44.7.20", "192.168.10.99"],
    )
    bases, addresses = discover._sweep_bases(None)
    assert addresses == ["192.168.10.25", "10.44.7.20", "192.168.10.99"]
    assert bases == ["192.168.10", "10.44.7"]


def test_explicit_subnet_does_not_expand_to_other_interfaces(monkeypatch):
    monkeypatch.setattr(discover, "local_ipv4s", lambda: ["10.1.2.3", "192.168.8.4"])
    bases, addresses = discover._sweep_bases("172.16.40.0")
    assert bases == ["172.16.40"]
    assert addresses == []


def test_local_ipv4s_default_route_first_and_deduped(monkeypatch):
    class FakeSocket:
        def connect(self, _peer):
            pass

        def getsockname(self):
            return ("192.168.1.50", 50000)

        def close(self):
            pass

    monkeypatch.setattr(discover.socket, "socket", lambda *_a, **_kw: FakeSocket())
    monkeypatch.setattr(discover.socket, "gethostname", lambda: "watchlog-site")
    monkeypatch.setattr(
        discover.socket,
        "getaddrinfo",
        lambda *_a, **_kw: [
            (None, None, None, None, ("192.168.1.50", 0)),
            (None, None, None, None, ("10.20.30.40", 0)),
            (None, None, None, None, ("127.0.0.1", 0)),
        ],
    )
    assert discover.local_ipv4s() == ["192.168.1.50", "10.20.30.40"]


def test_invalid_explicit_subnet_fails_closed():
    bases, addresses = discover._sweep_bases("not-an-ip")
    assert bases == []
    assert addresses == []
