"""Post-install Manage Recorders lifecycle contracts for the consolidated 5.1 runtime."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from pathlib import Path

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import credential_store as cs  # noqa: E402
import recorder_registry as rr  # noqa: E402
import setup_backend as sb  # noqa: E402
import windows_secret as ws  # noqa: E402


def _install_fake_crypto():
    def wjs(path, obj):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text("JSON:" + json.dumps(obj), encoding="utf-8")

    def rjs(path):
        raw = Path(path).read_text(encoding="utf-8")
        if not raw.startswith("JSON:"):
            raise ws.SecretError("corrupt")
        return json.loads(raw[5:])

    cs.write_json_secret = wjs
    cs.read_json_secret = rjs


class _Env:
    def __enter__(self):
        self.saved = os.environ.get("PROGRAMDATA")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["PROGRAMDATA"] = self.tmp.name
        _install_fake_crypto()
        self.root = Path(self.tmp.name) / "WatchLog"
        self.root.mkdir(parents=True, exist_ok=True)
        self.ini = self.root / "watchlog.ini"
        self.ini.write_text("[watchlog]\n", encoding="utf-8")
        return self

    def __exit__(self, *_args):
        if self.saved is None:
            os.environ.pop("PROGRAMDATA", None)
        else:
            os.environ["PROGRAMDATA"] = self.saved
        self.tmp.cleanup()


def _seed_two():
    a, b = str(uuid.uuid4()), str(uuid.uuid4())
    ca, cb = str(uuid.uuid4()), str(uuid.uuid4())
    cs.save_recorder_credential(a, "user-a", "pw-a")
    cs.save_recorder_credential(b, "user-b", "pw-b")
    rr.save_registry({
        "schema": rr.REGISTRY_SCHEMA,
        "recorders": [
            {
                "local_id": a, "cloud_recorder_id": ca,
                "display_name": "Recorder A", "url": "http://192.0.2.10",
                "driver": "onvif", "is_primary": True,
                "continuity_owner": True, "is_configured": True,
            },
            {
                "local_id": b, "cloud_recorder_id": cb,
                "display_name": "Recorder B", "url": "http://192.0.2.20",
                "driver": "onvif", "is_primary": False,
                "continuity_owner": False, "is_configured": True,
            },
        ],
    })
    return a, b


class _LifecycleCloud:
    """Contract-v4 cloud that echoes the registry's own recorder bindings.

    wl_sync_recorders applies the 0154 desired-state rules: a non-empty payload
    names exactly one primary and that primary is configured.
    """

    def __init__(self):
        self.calls = []

    def call(self, name, **kw):
        self.calls.append((name, kw))
        if name == "wl_multi_recorder_agent_contract":
            return {"ok": True, "version": sb.MULTI_RECORDER_SETUP_CONTRACT_VERSION,
                    "features": sorted(sb.MULTI_RECORDER_SETUP_FEATURES)}
        if name == "wl_sync_recorders":
            rows = kw["p_recorders"]
            if rows and sum(bool(r.get("is_primary")) for r in rows) != 1:
                raise RuntimeError("recorder registry requires exactly one primary recorder")
            if any(r.get("is_primary") and not r.get("is_configured", True) for r in rows):
                raise RuntimeError("primary recorder must be configured")
            bound = {row["local_id"]: row["cloud_recorder_id"] for row in rr.recorders()}
            return {row["local_key"]: bound[row["local_key"]] for row in kw["p_recorders"]}
        raise AssertionError(name)


def _activation_ok(monkeypatch):
    monkeypatch.setattr(
        sb, "ensure_background_agent",
        lambda *a, **k: {"started": True, "detail": "test"},
    )
    monkeypatch.setattr(
        sb, "confirm_background_agent",
        lambda *a, **k: {"confirmed": True, "detail": "test"},
    )
    cloud = _LifecycleCloud()
    monkeypatch.setattr(
        sb, "_lifecycle_cloud",
        lambda _config_path: (cloud, {"agent_id": "agent", "agent_key": "key"}),
    )
    return cloud


def test_continuity_owner_cannot_be_disabled_after_primary_promotion(monkeypatch):
    with _Env() as env:
        a, b = _seed_two()
        _activation_ok(monkeypatch)

        promoted = sb.make_managed_recorder_primary(env.ini, b)
        assert promoted["is_primary"] is True
        assert promoted["continuity_owner"] is False

        before = rr.load_registry()
        try:
            sb.disable_managed_recorder(env.ini, a)
            assert False, "continuity owner must not be disableable in 5.1"
        except ValueError as exc:
            assert "original watchlog recorder cannot be disabled" in str(exc).lower()

        assert rr.load_registry() == before
        rows = {row["local_id"]: row for row in rr.recorders()}
        assert rows[a]["is_configured"] is True
        assert rows[a]["continuity_owner"] is True
        assert rows[b]["is_primary"] is True
        assert cs.load_recorder_credential(a)["password"] == "pw-a"


def test_secondary_recorder_can_be_disabled_and_reenabled(monkeypatch):
    with _Env() as env:
        _a, b = _seed_two()
        _activation_ok(monkeypatch)

        disabled = sb.disable_managed_recorder(env.ini, b)
        assert disabled["is_configured"] is False
        assert disabled["continuity_owner"] is False

        enabled = sb.enable_managed_recorder(env.ini, b)
        assert enabled["is_configured"] is True
        assert enabled["continuity_owner"] is False


def test_primary_change_activation_failure_restores_registry(monkeypatch):
    with _Env() as env:
        a, b = _seed_two()
        monkeypatch.setattr(
            sb, "ensure_background_agent",
            lambda *args, **kwargs: {"started": False, "detail": "simulated"},
        )

        before = rr.load_registry()
        try:
            sb.make_managed_recorder_primary(env.ini, b)
            assert False, "failed activation must raise"
        except ValueError:
            pass
        assert rr.load_registry() == before
        assert rr.primary_recorder()["local_id"] == a


def test_reenable_requires_its_own_credential(monkeypatch):
    with _Env() as env:
        _a, b = _seed_two()
        _activation_ok(monkeypatch)
        sb.disable_managed_recorder(env.ini, b)
        cs.delete_recorder_credential(b)

        try:
            sb.enable_managed_recorder(env.ini, b)
            assert False, "missing recorder credential must fail closed"
        except ws.SecretError:
            pass
        assert rr.recorder(b)["is_configured"] is False


def test_rename_preserves_secret_and_restarts(monkeypatch):
    with _Env() as env:
        a, _b = _seed_two()
        _activation_ok(monkeypatch)
        before = cs.recorder_credential_path(a).read_bytes()
        renamed = sb.rename_managed_recorder(env.ini, a, "Front Building Recorder")
        assert renamed["display_name"] == "Front Building Recorder"
        assert cs.recorder_credential_path(a).read_bytes() == before
        assert renamed["activation"]["agent_start"]["started"] is True


def test_verified_credential_repair_updates_only_target(monkeypatch):
    with _Env():
        a, b = _seed_two()
        _activation_ok(monkeypatch)
        proven = {
            "url": "http://192.0.2.20",
            "vendor": "Dahua",
            "model": "TEST-B2",
            "firmware": "2.0",
            "driver": "dahua-cgi",
            "serial": "SERIAL-B",
            "channels": [{"channel": "1", "name": "Camera 1"}],
            "verified_against_hardware": True,
        }
        out = sb.repair_managed_recorder_credential(
            b, "user-b2", "pw-b2", verified_recorder=proven
        )
        assert out["model"] == "TEST-B2"
        assert cs.load_recorder_credential(b)["password"] == "pw-b2"
        assert cs.load_recorder_credential(a)["password"] == "pw-a"


def test_failed_credential_proof_never_overwrites_working_secret(monkeypatch):
    with _Env():
        _a, b = _seed_two()

        def fail(*_args, **_kwargs):
            raise ValueError("The recorder rejected that username or password.")

        monkeypatch.setattr(sb, "test_recorder", fail)
        try:
            sb.repair_managed_recorder_credential(b, "user-b", "wrong")
            assert False, "failed proof must raise"
        except ValueError:
            pass
        assert cs.load_recorder_credential(b)["password"] == "pw-b"


def test_manager_list_never_exposes_credentials():
    with _Env() as env:
        _seed_two()
        rows = sb.list_managed_recorders(env.ini)
        raw = json.dumps(rows)
        assert "pw-a" not in raw and "pw-b" not in raw
        assert "user-a" not in raw and "user-b" not in raw
        assert len(rows) == 2
        assert sum(1 for row in rows if row["continuity_owner"]) == 1


# --- Repair Login reaches the runtime (MNVR-012) ------------------------------

def _proven(url, model="TEST"):
    return {
        "url": url, "vendor": "Hikvision", "model": model, "firmware": "1.0",
        "driver": "hikvision", "serial": "SERIAL-" + model,
        "channels": [{"channel": "1", "name": "Camera 1"}],
        "verified_against_hardware": True,
    }


def _count_restarts(monkeypatch):
    starts = []
    monkeypatch.setattr(
        sb, "ensure_background_agent",
        lambda *a, **k: starts.append(1) or {"started": True, "detail": "test"},
    )
    monkeypatch.setattr(
        sb, "confirm_background_agent",
        lambda *a, **k: {"confirmed": True, "detail": "test"},
    )
    return starts


def test_repair_on_continuity_owner_updates_legacy_store_and_restarts(monkeypatch):
    with _Env():
        a, _b = _seed_two()
        cs.save_nvr_credential("user-a", "pw-a")      # legacy singleton mirror of A
        legacy_generation = cs.credential_generation()
        starts = _count_restarts(monkeypatch)

        out = sb.repair_managed_recorder_credential(
            a, "user-a2", "pw-a2", verified_recorder=_proven("http://192.0.2.10")
        )

        assert cs.load_recorder_credential(a)["password"] == "pw-a2"
        # Until the legacy singleton files are retired, both stores move together.
        legacy = cs.load_nvr_credential_readonly()
        assert (legacy["username"], legacy["password"]) == ("user-a2", "pw-a2")
        assert cs.credential_generation() != legacy_generation
        # The running Agent is restarted so every thread uses the new login.
        assert starts == [1]
        assert out["activation"]["agent_start"]["started"] is True


def test_repair_on_secondary_restarts_without_touching_legacy_store(monkeypatch):
    with _Env():
        _a, b = _seed_two()
        cs.save_nvr_credential("user-a", "pw-a")
        legacy_before = cs.nvr_credential_path().read_bytes()
        starts = _count_restarts(monkeypatch)

        sb.repair_managed_recorder_credential(
            b, "user-b2", "pw-b2", verified_recorder=_proven("http://192.0.2.20", "B2")
        )
        assert cs.load_recorder_credential(b)["password"] == "pw-b2"
        assert cs.nvr_credential_path().read_bytes() == legacy_before
        assert starts == [1]


def test_repair_restores_both_stores_when_the_legacy_write_fails(monkeypatch):
    with _Env():
        a, _b = _seed_two()
        cs.save_nvr_credential("user-a", "pw-a")
        per_recorder_before = cs.recorder_credential_path(a).read_bytes()
        legacy_before = cs.nvr_credential_path().read_bytes()
        starts = _count_restarts(monkeypatch)

        def fail_legacy(*_a, **_k):
            raise ws.SecretError("simulated DPAPI failure")

        monkeypatch.setattr(cs, "save_nvr_credential", fail_legacy)
        try:
            sb.repair_managed_recorder_credential(
                a, "user-a2", "pw-a2", verified_recorder=_proven("http://192.0.2.10")
            )
            assert False, "a half-written credential change must fail"
        except ws.SecretError:
            pass
        assert cs.recorder_credential_path(a).read_bytes() == per_recorder_before
        assert cs.nvr_credential_path().read_bytes() == legacy_before
        assert starts == []


def test_repair_reports_a_failed_restart_truthfully(monkeypatch):
    with _Env():
        _a, b = _seed_two()
        monkeypatch.setattr(
            sb, "ensure_background_agent",
            lambda *a, **k: {"started": False, "detail": "simulated"},
        )
        try:
            sb.repair_managed_recorder_credential(
                b, "user-b2", "pw-b2", verified_recorder=_proven("http://192.0.2.20", "B2")
            )
            assert False, "a restart failure must be reported"
        except ValueError as exc:
            text = str(exc).lower()
            assert "saved" in text and "restart" in text
        # The verified login is kept; it is not rolled back to the rejected one.
        assert cs.load_recorder_credential(b)["password"] == "pw-b2"


def test_recovery_maintenance_probe_requires_positive_receipt():
    for code, result in [(1,"WL_RECOVERY_QUIESCENT"),(0,""),(0,"WL_RECOVERY_NOT_QUIESCENT"),
                         (0,"WL_RECOVERY_QUIESCENT\nother")]:
        assert sb.recovery_maintenance_confirmed(_run=lambda *a:(code,result)) is False
    assert sb.recovery_maintenance_confirmed(_run=lambda *a:(0,"WL_RECOVERY_QUIESCENT")) is True


def _recovery_fixture(monkeypatch):
    import connector_rediscovery as rd
    from types import SimpleNamespace
    a,b=_seed_two()
    reg=rr.load_registry();reg["site_id"]="fixture-site"
    reg["recorders"][0]["identity_fingerprint"]="serial:A-SERIAL"
    rr.save_registry(reg)
    monkeypatch.setattr(sb,"_load_existing_identity",lambda *_:{"site_id":"fixture-site"})
    class Candidate:
        closed=False
        def close(self): self.closed=True
    candidate=Candidate()
    monkeypatch.setattr(rd,"probe_approved_recorder",lambda *args:("http://192.168.10.21",
        candidate,SimpleNamespace(serial="A-SERIAL")))
    return a,b,candidate


def test_setup_stages_verified_address_without_starting_monitoring(monkeypatch):
    with _Env() as env:
        a,b,d=_recovery_fixture(monkeypatch)
        before=rr.load_registry()
        checks=[]
        monkeypatch.setattr(sb,"recovery_maintenance_confirmed",lambda:checks.append(True) or True)
        monkeypatch.setattr(sb,"ensure_background_agent",lambda *a,**k: (_ for _ in ()).throw(AssertionError("must not start")))
        out=sb.stage_managed_recorder_recovery(env.ini,a,"http://192.168.10.21")
        assert out["staged"] and not out["monitoring_resumed"]
        assert out["strict_recovery_transport"] and out["recovery_eligible"]
        assert out["url"]=="http://192.168.10.21" and len(checks)==2 and d.closed
        assert rr.recorder(b)==before["recorders"][1]
        assert "password" not in json.dumps(out)


def test_setup_recovery_refuses_when_maintenance_lost(monkeypatch):
    import pytest
    with _Env() as env:
        a,b,d=_recovery_fixture(monkeypatch)
        before=rr.load_registry(); checks=iter([True,False])
        monkeypatch.setattr(sb,"recovery_maintenance_confirmed",lambda:next(checks))
        with pytest.raises(ValueError,match="not saved"):
            sb.stage_managed_recorder_recovery(env.ini,a,"http://192.168.10.21")
        assert rr.load_registry()==before and d.closed


def test_setup_recovery_refuses_before_probe_if_agent_not_quiescent(monkeypatch):
    import pytest
    import connector_rediscovery as rd
    with _Env() as env:
        a,b,d=_recovery_fixture(monkeypatch)
        before=rr.load_registry()
        monkeypatch.setattr(sb,"recovery_maintenance_confirmed",lambda:False)
        monkeypatch.setattr(rd,"probe_approved_recorder",lambda *args:pytest.fail("must not probe"))
        with pytest.raises(ValueError,match="maintenance"):
            sb.stage_managed_recorder_recovery(env.ini,a,"http://192.168.10.21")
        assert rr.load_registry()==before


def _staged_recovery_fixture(monkeypatch, env):
    a,b,d=_recovery_fixture(monkeypatch)
    monkeypatch.setattr(sb,"recovery_maintenance_confirmed",lambda:True)
    out=sb.stage_managed_recorder_recovery(env.ini,a,"http://192.168.10.21")
    return a,b,d,out


def test_resume_recovery_distinguishes_site_readiness_from_recorder_acceptance(monkeypatch):
    with _Env() as env:
        a,b,d,out=_staged_recovery_fixture(monkeypatch,env)
        saved=rr.load_registry()
        calls=[]
        for proven in (False,True):
            monkeypatch.setattr(sb,"ensure_background_agent",lambda **kw:calls.append(kw) or {"started":True,"proven":proven})
            result=sb.resume_recovered_recorder(env.ini,a,out["url"])
            assert result["started"] and result["site_readiness_confirmed"] is proven
            assert result["recorder_acceptance"]=="pending"
            assert "camera views" in sb.recovered_recorder_resume_message(result)
        assert all(c["require_readiness"] for c in calls)
        assert rr.load_registry()==saved


def test_resume_recovery_refuses_stale_endpoint_and_lost_maintenance(monkeypatch):
    import pytest
    with _Env() as env:
        a,b,d,out=_staged_recovery_fixture(monkeypatch,env)
        saved=rr.load_registry()
        monkeypatch.setattr(sb,"ensure_background_agent",lambda **kw:pytest.fail("must not start"))
        with pytest.raises(ValueError,match="changed"):
            sb.resume_recovered_recorder(env.ini,a,"http://192.168.10.99")
        checks=iter([True,False])
        monkeypatch.setattr(sb,"recovery_maintenance_confirmed",lambda:next(checks))
        with pytest.raises(ValueError,match="changed"):
            sb.resume_recovered_recorder(env.ini,a,out["url"])
        assert rr.load_registry()==saved


def test_resume_recovery_unknown_start_retains_verified_address(monkeypatch):
    import pytest
    with _Env() as env:
        a,b,d,out=_staged_recovery_fixture(monkeypatch,env)
        saved=rr.load_registry()
        monkeypatch.setattr(sb,"ensure_background_agent",lambda **kw:{"started":False})
        with pytest.raises(ValueError,match="could not be confirmed"):
            sb.resume_recovered_recorder(env.ini,a,out["url"])
        assert rr.load_registry()==saved
