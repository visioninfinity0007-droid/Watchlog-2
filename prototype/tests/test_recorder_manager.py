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
from spool import Spool  # noqa: E402
from health_store import HealthStore  # noqa: E402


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


def _activation_ok(monkeypatch):
    monkeypatch.setattr(
        sb, "ensure_background_agent",
        lambda *a, **k: {"started": True, "detail": "test"},
    )
    monkeypatch.setattr(
        sb, "confirm_background_agent",
        lambda *a, **k: {"confirmed": True, "detail": "test"},
    )


def test_promote_then_disable_original_continuity_owner_after_queues_drained(monkeypatch):
    with _Env() as env:
        a, b = _seed_two()
        _activation_ok(monkeypatch)

        promoted = sb.make_managed_recorder_primary(env.ini, b)
        assert promoted["is_primary"] is True
        assert promoted["continuity_owner"] is False

        # No pending legacy spool/health state: disable is safe.
        disabled = sb.disable_managed_recorder(env.ini, a)
        assert disabled["is_configured"] is False
        assert disabled["continuity_owner"] is True

        rows = {row["local_id"]: row for row in rr.recorders()}
        assert rows[a]["is_primary"] is False
        assert rows[a]["continuity_owner"] is True
        assert rows[b]["is_primary"] is True
        assert rows[b]["continuity_owner"] is False
        assert cs.load_recorder_credential(a)["password"] == "pw-a"


def test_continuity_owner_disable_is_blocked_by_pending_event_spool(monkeypatch):
    with _Env() as env:
        a, b = _seed_two()
        _activation_ok(monkeypatch)
        sb.make_managed_recorder_primary(env.ini, b)

        spool = Spool(env.root / "spool.sqlite", 100)
        try:
            spool.add({
                "recorder_id": rr.recorder(a)["cloud_recorder_id"],
                "channel": "1",
                "event_type": "motion",
                "device_ts": "2026-10-04T10:00:00Z",
                "agent_ts": "2026-10-04T10:00:00Z",
                "payload": {},
            })
        finally:
            spool.close()

        before = rr.load_registry()
        try:
            sb.disable_managed_recorder(env.ini, a)
            assert False, "pending continuity spool must block disable"
        except ValueError as exc:
            assert "pending watchlog monitoring history" in str(exc).lower()

        assert rr.load_registry() == before
        assert rr.recorder(a)["is_configured"] is True

        spool = Spool(env.root / "spool.sqlite", 100)
        try:
            ids, _rows = spool.take(100)
            spool.ack(ids)
        finally:
            spool.close()

        disabled = sb.disable_managed_recorder(env.ini, a)
        assert disabled["is_configured"] is False


def test_continuity_owner_disable_is_blocked_by_unresolved_recovery_gap(monkeypatch):
    with _Env() as env:
        a, b = _seed_two()
        _activation_ok(monkeypatch)
        sb.make_managed_recorder_primary(env.ini, b)

        spool = Spool(env.root / "spool.sqlite", 100)
        try:
            spool.db.execute(
                "insert into spool_recovery_gap(singleton,started_at,ended_at) "
                "values(1,?,?)",
                ("2026-10-04T09:00:00Z", "2026-10-04T09:05:00Z"),
            )
        finally:
            spool.close()

        try:
            sb.disable_managed_recorder(env.ini, a)
            assert False, "unresolved continuity recovery gap must block disable"
        except ValueError as exc:
            assert "pending watchlog monitoring history" in str(exc).lower()

        assert rr.recorder(a)["is_configured"] is True

        spool = Spool(env.root / "spool.sqlite", 100)
        try:
            assert spool.clear_recovery_gap(
                "2026-10-04T09:00:00Z", "2026-10-04T09:05:00Z"
            )
        finally:
            spool.close()

        disabled = sb.disable_managed_recorder(env.ini, a)
        assert disabled["is_configured"] is False


def test_continuity_owner_disable_is_blocked_by_pending_health_history(monkeypatch):
    with _Env() as env:
        a, b = _seed_two()
        _activation_ok(monkeypatch)
        sb.make_managed_recorder_primary(env.ini, b)

        store = HealthStore(env.root / "health.sqlite", "agent-test")
        try:
            tx = store.observe(
                "camera", "1", "offline", "nvr_unreachable", "probe",
                "2026-10-04T10:10:00Z",
                recorder_id=rr.recorder(a)["cloud_recorder_id"],
            )
            cp = store.checkpoint(
                "2026-10-04T10:10:01Z", "offline", 1, False,
                recorder_id=rr.recorder(a)["cloud_recorder_id"],
            )
            assert tx is not None and cp is not None
        finally:
            store.close()

        try:
            sb.disable_managed_recorder(env.ini, a)
            assert False, "pending continuity health history must block disable"
        except ValueError as exc:
            assert "pending watchlog monitoring history" in str(exc).lower()

        assert rr.recorder(a)["is_configured"] is True

        store = HealthStore(env.root / "health.sqlite", "agent-test")
        try:
            pending_tx = store.pending_transitions(100)
            pending_cp = store.pending_checkpoints(100)
            store.mark_transitions_uploaded([row["dedupe_key"] for row in pending_tx])
            store.mark_checkpoints_uploaded([row["seq"] for row in pending_cp])
        finally:
            store.close()

        disabled = sb.disable_managed_recorder(env.ini, a)
        assert disabled["is_configured"] is False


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
        a, b = _seed_two()
        _activation_ok(monkeypatch)
        sb.make_managed_recorder_primary(env.ini, b)
        sb.disable_managed_recorder(env.ini, a)
        cs.delete_recorder_credential(a)

        try:
            sb.enable_managed_recorder(env.ini, a)
            assert False, "missing continuity recorder credential must fail closed"
        except ws.SecretError:
            pass
        assert rr.recorder(a)["is_configured"] is False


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
