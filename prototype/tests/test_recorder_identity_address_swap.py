#!/usr/bin/env python3
"""Another recorder answering at a recorder's address is refused, not adopted (contract 3, 8, 12).

probe_and_sync_recorder opened the recorder at its registry URL, saved whatever serial that
device reported as the row's identity_fingerprint, and synced that device's channels under the
row's cloud recorder id. After a DHCP lease swap (sites often reuse one admin password)
recorder A's address answered as physical recorder B: A's fingerprint became B's serial, two
rows shared one serial, and B's cameras were bound to A, so B's events, clips and stills were
stamped as A's with no error. The health cycle's inventory retry did the same with no identity
check at all.

The saved serial is now enforced wherever the runtime opens a registry recorder: a different
serial is refused (no camera sync, no collector, no health inventory), and a probe never writes
a known serial over with a different one or gives a row another row's serial. A pinned
recorder must provide its saved serial; unpinned devices remain compatible. Real address-swap behaviour on
recorder hardware stays IMPLEMENTED_UNVERIFIED.
"""
from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

TESTS = Path(__file__).resolve().parent
sys.path.insert(0, str(TESTS.parent / "agent"))
sys.path.insert(0, str(TESTS))

import multi_recorder_orchestrator as mro  # noqa: E402
import recorder_registry as rr  # noqa: E402
import connector_rediscovery as rediscovery
import agent_core  # noqa: E402  (the recorder open path lives here)
import watchlog_agent as core  # noqa: E402
from drivers.base import DriverError, RecorderIdentityMismatch  # noqa: E402
from test_multi_recorder_cloud_binding import Driver, Env, FakeCloud, info, seed_two  # noqa: E402

STATE = {"agent_id": "agent", "agent_key": "key"}
A_URL, B_URL = "http://192.0.2.10", "http://192.0.2.20"


def _fingerprints(a, b, a_fp="serial:A-SERIAL", b_fp="serial:B-SERIAL"):
    reg = rr.load_registry()
    for row in reg["recorders"]:
        row["identity_fingerprint"] = {a: a_fp, b: b_fp}[row["local_id"]]
    rr.save_registry(reg)


def _swapped(monkeypatch):
    """Both addresses answer as the other physical recorder (same login works on both)."""
    answers = {A_URL: ("B", "B-SERIAL"), B_URL: ("A", "A-SERIAL")}

    def connect(cfg, base_url):
        label, serial = answers[base_url]
        return Driver(label), info("Hikvision", label, serial)

    monkeypatch.setattr(agent_core, "_connect_recorder", connect)


def _prepare(base, mapping):
    base.require_nvr = lambda: None
    cloud = FakeCloud(mapping)
    prepared = mro.prepare_recorders(base, STATE, cloud, core.open_driver)
    return cloud, {item.context.local_id: item for item in prepared}


def test_an_address_swap_is_refused_and_keeps_both_saved_identities(monkeypatch):
    with Env() as env:
        a, b, base = seed_two(env.root)
        _fingerprints(a, b)
        _swapped(monkeypatch)
        mapping = {a: "11111111-1111-1111-1111-111111111111",
                   b: "22222222-2222-2222-2222-222222222222"}
        cloud, by_local = _prepare(base, mapping)

        assert by_local[a].error and "different serial" in by_local[a].error
        assert by_local[b].error and "different serial" in by_local[b].error
        assert [kw for name, kw in cloud.calls if name == "wl_sync_recorder_cameras"] == [], (
            "another recorder's channels were bound to this recorder's cloud id")
        assert rr.recorder(a)["identity_fingerprint"] == "serial:A-SERIAL"
        assert rr.recorder(b)["identity_fingerprint"] == "serial:B-SERIAL"


def test_a_row_never_takes_another_rows_serial(monkeypatch):
    with Env() as env:
        a, b, base = seed_two(env.root)
        _fingerprints(a, b, a_fp=None)          # A's serial was never observed
        _swapped(monkeypatch)
        mapping = {a: "11111111-1111-1111-1111-111111111111",
                   b: "22222222-2222-2222-2222-222222222222"}
        cloud, by_local = _prepare(base, mapping)

        assert by_local[a].error and "another recorder of this site" in by_local[a].error
        synced = {kw["p_recorder_id"] for name, kw in cloud.calls
                  if name == "wl_sync_recorder_cameras"}
        assert mapping[a] not in synced
        assert rr.recorder(a)["identity_fingerprint"] is None


def test_the_right_recorder_and_an_unknown_serial_are_still_accepted(monkeypatch):
    with Env() as env:
        a, b, base = seed_two(env.root)
        _fingerprints(a, b, b_fp=None)
        answers = {A_URL: ("A", "a-serial"), B_URL: ("B", None)}   # serial case-insensitive

        def connect(cfg, base_url):
            label, serial = answers[base_url]
            return Driver(label), info("Hikvision", label, serial)

        monkeypatch.setattr(agent_core, "_connect_recorder", connect)
        mapping = {a: "11111111-1111-1111-1111-111111111111",
                   b: "22222222-2222-2222-2222-222222222222"}
        cloud, by_local = _prepare(base, mapping)
        assert by_local[a].error is None and by_local[b].error is None
        synced = {kw["p_recorder_id"] for name, kw in cloud.calls
                  if name == "wl_sync_recorder_cameras"}
        assert synced == set(mapping.values())


def test_workers_opening_the_recorder_are_refused_too(monkeypatch):
    monkeypatch.setattr(agent_core, "_connect_recorder", lambda cfg, url: (
        Driver("B"), info("Hikvision", "B", "B-SERIAL")))
    cfg = SimpleNamespace(nvr_url=A_URL, nvr_driver="hikvision", nvr_username="u",
                          nvr_password="p", recorder_identity_fingerprint="serial:A-SERIAL",
                          require_nvr=lambda: None)
    with pytest.raises(RecorderIdentityMismatch):
        core.open_driver(cfg)
    assert not core._is_auth_failure(RecorderIdentityMismatch("x"))


def test_pinned_recorder_with_missing_serial_fails_closed(monkeypatch):
    class Candidate:
        closed = False
        def close(self):
            self.closed = True
    d = Candidate()
    monkeypatch.setattr(agent_core, "_open_driver_unverified", lambda cfg: (d, info("Hikvision", "A", None)))
    cfg = SimpleNamespace(recorder_identity_fingerprint="serial:A-SERIAL")
    with pytest.raises(RecorderIdentityMismatch, match="did not report"):
        core.open_driver(cfg)
    assert d.closed
    assert not core._is_auth_failure(RecorderIdentityMismatch("serial unverified"))


def test_failed_direct_probe_closes_session(monkeypatch):
    class Candidate:
        closed = False
        def probe(self):
            raise DriverError("probe failed")
        def close(self):
            self.closed = True
    d = Candidate()
    monkeypatch.setattr(agent_core, "build", lambda *a, **kw: d)
    cfg = SimpleNamespace(nvr_driver="hikvision-isapi", nvr_username="fixture", nvr_password="fixture")
    with pytest.raises(DriverError, match="probe failed"):
        agent_core._connect_recorder(cfg, A_URL)
    assert d.closed


class _HealthCloud:
    def __init__(self):
        self.calls = []

    def call(self, name, **kw):
        self.calls.append((name, kw))
        return {}


class _SwappedDriver:
    name = "hikvision-isapi"

    def probe(self):
        return info("Hikvision", "B", "B-SERIAL")

    def list_channels(self):
        return [SimpleNamespace(channel="1", name="B Camera 1", enabled=True)]

    def current_faults(self):
        return {"supported": False}

    def capabilities(self):
        return {}

    def close(self):
        pass


def test_the_health_cycle_does_not_sync_another_recorders_inventory(monkeypatch):
    monkeypatch.setattr(core, "build", lambda *a, **k: _SwappedDriver())
    monkeypatch.setattr(core, "log", lambda _m: None)
    monkeypatch.setattr(core, "_credential_generation_for_cfg", lambda _cfg: "g1")
    cfg = SimpleNamespace(
        nvr_driver="hikvision-isapi", nvr_url=A_URL, nvr_username="u", nvr_password="p",
        recorder_local_id="local-a", credential_generation_seen="g1",
        recorder_cloud_id="11111111-1111-1111-1111-111111111111",
        recorder_identity_fingerprint="serial:A-SERIAL", health_batch=4, health_concurrency=1)
    cloud = _HealthCloud()
    core.health_cycle(cloud, STATE, cfg, {})
    names = [name for name, _ in cloud.calls]
    assert "wl_sync_recorder_cameras" not in names
    report = next(kw["p_report"] for name, kw in cloud.calls
                  if name == "wl_report_recorder_health")
    assert report["nvr"]["state"] == "unknown"
    assert report["channels"]["enumerated"] is False


def test_setup_may_still_record_a_retested_recorders_new_serial():
    with Env() as env:
        a, b, _base = seed_two(env.root)
        _fingerprints(a, b)
        with pytest.raises(rr.RecorderIdentityConflict):
            rr.update_observed_identity(a, identity_fingerprint="serial:NEW-UNIT")
        updated = rr.update_observed_identity(a, identity_fingerprint="serial:NEW-UNIT",
                                              verified_by_setup=True)
        assert updated["identity_fingerprint"] == "serial:NEW-UNIT"


def test_identity_mismatch_is_not_reported_as_unreachable_or_auth():
    import nvr_health
    report = nvr_health.assess_from_error(RecorderIdentityMismatch("other recorder"))
    assert report["nvr"]["state"] == "unknown"
    assert isinstance(RecorderIdentityMismatch("x"), DriverError)


def _recovery_cfg(**changes):
    cfg = dict(nvr_url="https://192.168.10.10", nvr_driver="hikvision-isapi",
               nvr_username="fixture", nvr_password="fixture", recorder_local_id="local-a",
               recorder_identity_fingerprint="serial:A-SERIAL")
    cfg.update(changes)
    return SimpleNamespace(**cfg)


@pytest.mark.parametrize("bad", ["https://8.8.8.8", "https://recorder.local",
                                 "https://user@192.168.10.20", "https://192.168.10.20/path",
                                 "http://192.168.10.20", "https://192.168.10.20:0"])
def test_recovery_rejects_unapproved_endpoint_shape_before_any_contact(monkeypatch, bad):
    monkeypatch.setattr(rediscovery, "build", lambda *a: pytest.fail("must not contact any endpoint"))
    cfg = _recovery_cfg()
    assert rediscovery.probe_approved_recorder(cfg, {"serial":"A-SERIAL"}, ["https://192.168.10.20", bad]) is None


def test_recovery_requires_serial_and_registry_pin(monkeypatch):
    monkeypatch.setattr(rediscovery, "build", lambda *a: pytest.fail("must not contact any endpoint"))
    assert rediscovery.probe_approved_recorder(_recovery_cfg(), {"model":"same"}, ["https://192.168.10.20"]) is None
    assert rediscovery.probe_approved_recorder(_recovery_cfg(), {"serial":"B-SERIAL"}, ["https://192.168.10.20"]) is None
    assert rediscovery.rediscover_same_recorder(_recovery_cfg(), approved_urls=["https://192.168.10.20"]) is None


def test_recovery_proves_only_approved_recorder_without_mutating_registry(monkeypatch):
    cfg = _recovery_cfg()
    opened = []
    class Candidate:
        def __init__(self, url):
            self.url, self.closed = url, False
            self.restricted = False
        def restrict_recovery_endpoint(self, url):
            assert self.url == url
            self.restricted = True
        def probe(self):
            assert self.restricted
            return info("Hikvision", "same", "A-SERIAL" if self.url.endswith(".21") else "B-SERIAL")
        def close(self):
            self.closed = True
    def build(driver, url, user, password, timeout):
        d = Candidate(url); opened.append(d); return d
    monkeypatch.setattr(rediscovery, "build", build)
    result = rediscovery.probe_approved_recorder(cfg, {"serial":"A-SERIAL","vendor":"Hikvision"},
                                               ["https://192.168.10.20","https://192.168.10.21"])
    assert result[0] == "https://192.168.10.21"
    assert opened[0].closed and not opened[1].closed
    assert cfg.nvr_url == "https://192.168.10.10"
    result[1].close()


def test_recovery_stops_after_auth_refusal_and_closes_prior_match(monkeypatch):
    from drivers.base import NvrAuthFailed
    opened = []
    class Candidate:
        def __init__(self, url):
            self.url, self.closed = url, False
            self.restricted = False
        def restrict_recovery_endpoint(self, url):
            assert self.url == url
            self.restricted = True
        def probe(self):
            assert self.restricted
            if self.url.endswith(".21"):
                raise NvrAuthFailed("fixture authentication refused")
            return info("Hikvision", "same", "A-SERIAL")
        def close(self):
            self.closed = True
    def build(driver, url, user, password, timeout):
        d=Candidate(url);opened.append(d);return d
    monkeypatch.setattr(rediscovery,"build",build)
    assert rediscovery.probe_approved_recorder(_recovery_cfg(), {"serial":"A-SERIAL"},
             ["https://192.168.10.20","https://192.168.10.21","https://192.168.10.22"]) is None
    assert len(opened)==2 and all(d.closed for d in opened)


def test_recorder_diagnostics_redact_literal_and_encoded_credentials():
    import nvr_health
    cfg = _recovery_cfg(nvr_username="fixture-user",nvr_password="fixture secret/+")
    text = nvr_health.redact_recorder_error(
        "fixture-user rejected fixture secret/+ and fixture%20secret%2F%2B on https://fixture-user:abc@192.168.10.20",cfg)
    assert "fixture-user" not in text and "fixture secret" not in text and "fixture%20secret" not in text
    assert "192.168.10.20" not in text and "[redacted]" in text


def test_probe_error_does_not_publish_raw_login(monkeypatch):
    cfg = _recovery_cfg(nvr_username="fixture-user",nvr_password="fixture-secret")
    ctx = SimpleNamespace(config=cfg,local_id="a",cloud_recorder_id="cloud-a",credential_error=None)
    def fail(cfg):
        raise DriverError("login fixture-user fixture-secret https://192.168.10.20")
    result=mro.probe_and_sync_recorder(None,STATE,ctx,fail)
    assert result.error and "fixture-user" not in result.error and "fixture-secret" not in result.error
    assert "192.168.10.20" not in result.error


@pytest.mark.parametrize("name", ["hikvision-isapi", "dahua-cgi", "onvif"])
def test_recovery_transport_fences_requests_and_verifies_tls(monkeypatch, name):
    import requests
    from drivers import build
    from drivers.base import DriverError
    from requests.adapters import HTTPAdapter
    calls=[]
    def transport(self, request, **kwargs):
        calls.append((request.url, kwargs))
        response=requests.Response()
        response.status_code=200
        response._content=b"fixture"
        return response
    monkeypatch.setattr(HTTPAdapter,"send",transport)
    driver=build(name,"https://192.168.10.20","fixture","fixture",5)
    try:
        driver.restrict_recovery_endpoint("https://192.168.10.20")
        assert not driver.s.trust_env and driver.s.verify is True
        driver.s.get("https://192.168.10.20:443/test", verify=False,
                     proxies={"https":"http://proxy.invalid"})
        assert calls[0][1]["verify"] is True and calls[0][1]["proxies"]=={}
        for url in ["http://192.168.10.20/test","https://192.168.10.21/test",
                    "https://192.168.10.20:8443/test","https://user@192.168.10.20/test",
                    "https://example.invalid/test"]:
            with pytest.raises(DriverError,match="origin"):
                driver.s.get(url)
        assert len(calls)==1
    finally:
        driver.close()


@pytest.mark.parametrize("status", [301,302,307,308])
def test_recovery_never_follows_redirect_even_with_credentials_in_body(monkeypatch,status):
    import requests
    from drivers import build
    from requests.adapters import HTTPAdapter
    calls=[]
    def transport(self,request,**kwargs):
        calls.append(request.url)
        response=requests.Response()
        response.status_code=status
        response.headers["Location"]="https://192.168.10.21/other"
        response._content=b""
        response._content_consumed=True
        return response
    monkeypatch.setattr(HTTPAdapter,"send",transport)
    driver=build("onvif","https://192.168.10.20","fixture","fixture",5)
    try:
        driver.restrict_recovery_endpoint(driver.base_url)
        with pytest.raises(DriverError,match="redirect"):
            driver.s.post(driver.base_url+"/onvif/device_service",data="fixture authentication body")
        assert calls==["https://192.168.10.20/onvif/device_service"]
    finally:
        driver.close()


def test_recovery_rejects_unfenced_candidate_before_probe(monkeypatch):
    class Candidate:
        closed=False
        def probe(self): pytest.fail("unfenced candidate must not be probed")
        def close(self): self.closed=True
    driver=Candidate()
    monkeypatch.setattr(rediscovery,"build",lambda *a:driver)
    assert rediscovery.probe_approved_recorder(_recovery_cfg(),{"serial":"A-SERIAL"},
                                               ["https://192.168.10.20"]) is None
    assert driver.closed


def _recovery_registry_fixture(root):
    from recorder_runtime import load_contexts
    a,b,base=seed_two(root)
    _fingerprints(a,b)
    reg=rr.load_registry()
    reg["site_id"]="fixture-site"
    rr.save_registry(reg)
    rr.apply_cloud_mapping({a:"11111111-1111-1111-1111-111111111111",b:"22222222-2222-2222-2222-222222222222"})
    cfg=load_contexts(base)[0].config
    cfg.require_nvr=lambda:None
    return a,b,base,cfg


def test_verified_recovery_persists_only_address_and_transport_policy(monkeypatch):
    import credential_store as cs
    from recorder_runtime import load_contexts
    with Env() as env:
        a,b,base,cfg=_recovery_registry_fixture(env.root)
        before=rr.load_registry()
        generation=cs.recorder_credential_generation(a)
        d=Driver("candidate")
        monkeypatch.setattr(rediscovery,"probe_approved_recorder",lambda *args:("http://192.168.10.21",d,info("Hikvision","A","A-SERIAL")))
        saved=rediscovery.persist_verified_registry_recovery(cfg,site_id="fixture-site",approved_urls=["http://192.168.10.21"])
        expected=dict(before["recorders"][0],url="http://192.168.10.21",strict_recovery_transport=True)
        assert saved==expected and d.closed
        assert rr.recorder(b)==before["recorders"][1]
        assert cs.recorder_credential_generation(a)==generation
        assert cfg.nvr_url==before["recorders"][0]["url"]
        fresh=load_contexts(base)[0].config
        assert fresh.strict_recovery_transport and fresh.nvr_url==saved["url"]
        assert fresh.spool_path==cfg.spool_path and fresh.recorder_cloud_id==cfg.recorder_cloud_id


def test_verified_recovery_refuses_concurrent_change(monkeypatch):
    with Env() as env:
        a,b,base,cfg=_recovery_registry_fixture(env.root)
        d=Driver("candidate")
        def probe(*args):
            rr.rename_recorder(b,"Concurrent edit")
            return "http://192.168.10.21",d,info("Hikvision","A","A-SERIAL")
        monkeypatch.setattr(rediscovery,"probe_approved_recorder",probe)
        with pytest.raises(rr.RegistryChanged):
            rediscovery.persist_verified_registry_recovery(cfg,site_id="fixture-site",approved_urls=["http://192.168.10.21"])
        assert d.closed and rr.recorder(a)["url"]==cfg.nvr_url
        assert rr.recorder(b)["display_name"]=="Concurrent edit"


def test_verified_recovery_refuses_stale_site_or_credential_before_network(monkeypatch):
    import credential_store as cs
    with Env() as env:
        a,b,base,cfg=_recovery_registry_fixture(env.root)
        monkeypatch.setattr(rediscovery,"probe_approved_recorder",lambda *args:pytest.fail("must not probe"))
        with pytest.raises(rr.RegistryChanged):
            rediscovery.persist_verified_registry_recovery(cfg,site_id="other",approved_urls=["http://192.168.10.21"])
        cs.save_recorder_credential(a,"changed","fixture")
        with pytest.raises(rr.RegistryChanged):
            rediscovery.persist_verified_registry_recovery(cfg,site_id="fixture-site",approved_urls=["http://192.168.10.21"])


def test_strict_recovery_runtime_does_not_fallback(monkeypatch):
    cfg=SimpleNamespace(nvr_url="https://192.168.10.21",nvr_driver="onvif",
        nvr_username="fixture",nvr_password="fixture",strict_recovery_transport=True,require_nvr=lambda:None)
    calls=[]
    class Failing(Driver):
        def restrict_recovery_endpoint(self,url): calls.append(("fence",url))
        def probe(self): raise DriverError("fixture TLS refusal")
    def build(name,url,*args):
        calls.append(("build",url))
        return Failing("fixture")
    monkeypatch.setattr(agent_core,"build",build)
    with pytest.raises(DriverError,match="TLS"):
        agent_core.open_driver(cfg)
    assert calls==[("build",cfg.nvr_url),("fence",cfg.nvr_url)]


def test_verified_recovery_refuses_sibling_endpoint_before_probe(monkeypatch):
    with Env() as env:
        a,b,base,cfg=_recovery_registry_fixture(env.root)
        reg=rr.load_registry()
        reg["recorders"][1]["url"]="http://192.168.10.21"
        rr.save_registry(reg)
        monkeypatch.setattr(rediscovery,"probe_approved_recorder",lambda *args:pytest.fail("must not probe sibling"))
        with pytest.raises(rr.DuplicateRecorder):
            rediscovery.persist_verified_registry_recovery(cfg,site_id="fixture-site",approved_urls=["http://192.168.10.21"])


def test_verified_recovery_failed_write_keeps_old_configuration(monkeypatch):
    with Env() as env:
        a,b,base,cfg=_recovery_registry_fixture(env.root)
        before=rr.load_registry()
        d=Driver("candidate")
        monkeypatch.setattr(rediscovery,"probe_approved_recorder",lambda *args:("http://192.168.10.21",d,info("Hikvision","A","A-SERIAL")))
        def fail(*args,**kwargs):
            raise OSError("fixture registry write failed")
        monkeypatch.setattr(rr,"save_registry",fail)
        with pytest.raises(OSError,match="fixture"):
            rediscovery.persist_verified_registry_recovery(cfg,site_id="fixture-site",approved_urls=["http://192.168.10.21"])
        assert rr.load_registry()==before and d.closed


def test_strict_health_and_control_do_not_use_legacy_builder(monkeypatch):
    cfg=SimpleNamespace(nvr_driver="hikvision-isapi",nvr_url=A_URL,
        recorder_local_id="local-a",recorder_cloud_id="11111111-1111-1111-1111-111111111111",
        recorder_identity_fingerprint="serial:A-SERIAL",credential_generation_seen="g1",
        strict_recovery_transport=True,health_batch=4,health_concurrency=1)
    calls=[]
    def denied(cfg):
        calls.append(cfg)
        raise DriverError("fixture strict connection refused")
    monkeypatch.setattr(core,"open_driver",denied)
    monkeypatch.setattr(core,"build",lambda *a,**k:pytest.fail("legacy build forbidden"))
    monkeypatch.setattr(core,"_credential_generation_for_cfg",lambda _cfg:"g1")
    monkeypatch.setattr(core,"log",lambda _m:None)
    cloud=_HealthCloud()
    core.health_cycle(cloud,STATE,cfg,{})
    assert len(calls)==1
    assert "wl_sync_recorder_cameras" not in [name for name,_ in cloud.calls]
    with pytest.raises(DriverError,match="strict connection refused"):
        core._site_control_driver(cfg)
    assert len(calls)==2


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q", "-p", "no:cacheprovider"]))
