"""Multi-recorder cloud identity + camera enrollment contracts."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from pathlib import Path
from types import SimpleNamespace

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import credential_store as cs  # noqa: E402
import recorder_registry as rr  # noqa: E402
import recorder_runtime as rt  # noqa: E402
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


class Env:
    def __enter__(self):
        self.saved = os.environ.get("PROGRAMDATA")
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["PROGRAMDATA"] = self.tmp.name
        _install_fake_crypto()
        return Path(self.tmp.name) / "WatchLog"
    def __exit__(self, *_):
        if self.saved is None:
            os.environ.pop("PROGRAMDATA", None)
        else:
            os.environ["PROGRAMDATA"] = self.saved
        self.tmp.cleanup()


def seed_two():
    a, b = str(uuid.uuid4()), str(uuid.uuid4())
    cs.save_recorder_credential(a, "ua", "pa")
    cs.save_recorder_credential(b, "ub", "pb")
    rr.save_registry({
        "schema": rr.REGISTRY_SCHEMA,
        "recorders": [
            {"local_id": a, "display_name": "A", "url": "http://a", "driver": "onvif",
             "is_primary": True, "is_configured": True},
            {"local_id": b, "display_name": "B", "url": "http://b", "driver": "onvif",
             "is_primary": False, "is_configured": True},
        ],
    })
    return a, b


def base_cfg():
    return SimpleNamespace(last_live_path=Path("last-live.txt"))


def test_apply_cloud_ids_requires_complete_mapping():
    with Env():
        a, b = seed_two()
        ca = str(uuid.uuid4())
        try:
            rr.apply_cloud_ids({a: ca})
            assert False, "partial mapping must fail"
        except ValueError:
            pass
        rows = rr.recorders()
        assert all(r["cloud_recorder_id"] is None for r in rows)


def test_apply_cloud_ids_persists_unique_ids_atomically():
    with Env():
        a, b = seed_two()
        ca, cb = str(uuid.uuid4()), str(uuid.uuid4())
        rr.apply_cloud_ids({a: ca, b: cb})
        got = {r["local_id"]: r["cloud_recorder_id"] for r in rr.recorders()}
        assert got == {a: ca, b: cb}


class Cloud:
    def __init__(self, mapping):
        self.mapping = mapping
        self.calls = []
    def call(self, name, **kwargs):
        self.calls.append((name, kwargs))
        if name == "wl_sync_recorders":
            return dict(self.mapping)
        if name == "wl_sync_recorder_cameras":
            rid = kwargs["p_recorder_id"]
            return {str(c["channel"]): f"camera-{rid}-{c['channel']}"
                    for c in kwargs["p_cameras"]}
        raise AssertionError(name)


class Driver:
    name = "onvif"
    def __init__(self, channels, fail=False):
        self.channels = channels
        self.fail = fail
        self.closed = False
    def list_channels(self):
        if self.fail:
            raise RuntimeError("offline")
        return list(self.channels)
    def close(self):
        self.closed = True


def test_sync_cloud_identities_updates_contexts_and_registry():
    with Env():
        a, b = seed_two()
        contexts = rt.load_contexts(base_cfg())
        ca, cb = str(uuid.uuid4()), str(uuid.uuid4())
        cloud = Cloud({a: ca, b: cb})
        state = {"agent_id": "agent", "agent_key": "key"}
        out = rt.sync_cloud_identities(cloud, state, contexts)
        assert {x.cloud_recorder_id for x in out} == {ca, cb}
        assert {x.config.recorder_cloud_id for x in out} == {ca, cb}
        rows = {r["local_id"]: r["cloud_recorder_id"] for r in rr.recorders()}
        assert rows == {a: ca, b: cb}
        name, kwargs = cloud.calls[0]
        assert name == "wl_sync_recorders"
        assert {r["local_key"] for r in kwargs["p_recorders"]} == {a, b}
        assert all("username" not in json.dumps(r).lower()
                   and "password" not in json.dumps(r).lower()
                   for r in kwargs["p_recorders"])


def test_prepare_cloud_contexts_isolates_one_offline_recorder():
    with Env():
        a, b = seed_two()
        ca, cb = str(uuid.uuid4()), str(uuid.uuid4())
        cloud = Cloud({a: ca, b: cb})

        drivers = {}
        def open_driver(cfg):
            if cfg.recorder_local_id == a:
                d = Driver([{"channel": "1", "name": "A1", "is_configured": True}])
                drivers[a] = d
                return d, SimpleNamespace(vendor="Hikvision", model="A", firmware="1")
            d = Driver([], fail=True)
            drivers[b] = d
            return d, SimpleNamespace(vendor="Dahua", model="B", firmware="1")

        core = SimpleNamespace(open_driver=open_driver)
        state = {"agent_id": "agent", "agent_key": "key"}
        results = rt.prepare_cloud_contexts(core, base_cfg(), cloud, state)
        assert len(results) == 2
        by_local = {r.context.local_id: r for r in results}

        assert by_local[a].error is None
        assert by_local[a].camera_ids["1"].startswith("camera-")
        assert by_local[b].error is not None
        assert by_local[b].camera_ids == {}

        camera_calls = [x for x in cloud.calls if x[0] == "wl_sync_recorder_cameras"]
        assert len(camera_calls) == 1
        assert camera_calls[0][1]["p_recorder_id"] == ca
        assert camera_calls[0][1]["p_cameras"][0]["channel"] == "1"
        assert drivers[a].closed is True
        assert drivers[b].closed is True


def test_duplicate_server_cloud_id_is_rejected():
    with Env():
        a, b = seed_two()
        same = str(uuid.uuid4())
        contexts = rt.load_contexts(base_cfg())
        cloud = Cloud({a: same, b: same})
        try:
            rt.sync_cloud_identities(cloud, {"agent_id":"a","agent_key":"k"}, contexts)
            assert False, "duplicate cloud recorder identity must fail"
        except ValueError:
            pass
