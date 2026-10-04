"""Multi-recorder worker-group orchestration contracts."""
from __future__ import annotations

import threading
from pathlib import Path
from types import SimpleNamespace
import sys

AGENT = Path(__file__).resolve().parent.parent / "agent"
sys.path.insert(0, str(AGENT))

import recorder_runtime as rt  # noqa: E402


class FakeThread:
    created = []

    def __init__(self, *, target, args, daemon, name):
        self.target = target
        self.args = args
        self.daemon = daemon
        self.name = name
        self.started = False
        self.joined = False
        FakeThread.created.append(self)

    def start(self):
        self.started = True

    def join(self, timeout=None):
        self.joined = True


class Core:
    def collector(self, *_):
        pass

    def health_worker(self, *_):
        pass

    def recovery_worker(self, *_):
        pass


def ctx(local_id, cloud_id, primary=False):
    cfg = SimpleNamespace(
        recorder_cloud_id=cloud_id,
        recorder_local_id=local_id,
    )
    return rt.RecorderContext(
        local_id=local_id,
        cloud_recorder_id=cloud_id,
        display_name=local_id,
        config=cfg,
        is_primary=primary,
        holder={"recorder_local_id": local_id, "recorder_cloud_id": cloud_id},
    )


def prepared(local_id, cloud_id, channel):
    c = ctx(local_id, cloud_id)
    return rt.RecorderCloudSyncResult(
        context=c,
        device=None,
        channels=[{"channel": channel, "name": f"C{channel}"}],
        camera_ids={channel: f"camera-{channel}"},
        error=None,
    )


def test_worker_group_fans_out_only_recorder_workers():
    FakeThread.created = []
    stop = threading.Event()
    spool = object()
    cloud = object()
    state = {"agent_id": "a"}
    p = [
        prepared("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                 "11111111-1111-1111-1111-111111111111", "1"),
        prepared("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                 "22222222-2222-2222-2222-222222222222", "1"),
    ]

    group = rt.MultiRecorderWorkerGroup(
        Core(), state, cloud, spool, p,
        stop=stop, thread_factory=FakeThread,
    )
    workers = group.build()

    assert len(workers) == 2
    assert len(FakeThread.created) == 6
    names = {t.name.split("-")[0] for t in FakeThread.created}
    assert names == {"collector", "health", "recovery"}

    # Every recorder worker shares site-level stop/spool/cloud/state where appropriate.
    for item in workers:
        assert item.collector.args[1] is spool
        assert item.collector.args[2] is stop
        assert item.health.args[1] is state
        assert item.health.args[2] is cloud
        assert item.health.args[4] is stop
        assert item.recovery.args[2] is cloud
        assert item.recovery.args[3] is stop
        assert item.recovery.args[4] is spool

    # Recorder-specific Config/holder/channels remain distinct.
    assert workers[0].collector.args[0] is not workers[1].collector.args[0]
    assert workers[0].collector.args[3] is not workers[1].collector.args[3]
    assert workers[0].recovery.args[5] == [{"channel": "1", "name": "C1"}]
    assert workers[1].recovery.args[5] == [{"channel": "1", "name": "C1"}]


def test_start_order_collectors_before_health_and_recovery():
    FakeThread.created = []
    calls = []

    class OrderedThread(FakeThread):
        def start(self):
            self.started = True
            calls.append(self.name.split("-")[0])

    p = [
        prepared("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                 "11111111-1111-1111-1111-111111111111", "1"),
        prepared("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                 "22222222-2222-2222-2222-222222222222", "2"),
    ]
    group = rt.MultiRecorderWorkerGroup(
        Core(), {}, object(), object(), p, thread_factory=OrderedThread
    )
    group.start()
    assert calls[:2] == ["collector", "collector"]
    assert calls[2:].count("health") == 2
    assert calls[2:].count("recovery") == 2


def test_resume_and_stop_are_broadcast_to_all_recorders():
    FakeThread.created = []
    p = [
        prepared("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                 "11111111-1111-1111-1111-111111111111", "1"),
        prepared("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                 "22222222-2222-2222-2222-222222222222", "2"),
    ]
    group = rt.MultiRecorderWorkerGroup(
        Core(), {}, object(), object(), p, thread_factory=FakeThread
    )
    workers = group.build()
    assert all(not x.resume_event.is_set() for x in workers)
    group.signal_resume()
    assert all(x.resume_event.is_set() for x in workers)

    group.stop_all()
    assert group.stop.is_set()


def test_duplicate_cloud_context_fails_closed_before_threads_start():
    FakeThread.created = []
    same = "11111111-1111-1111-1111-111111111111"
    p = [
        prepared("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", same, "1"),
        prepared("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", same, "2"),
    ]
    group = rt.MultiRecorderWorkerGroup(
        Core(), {}, object(), object(), p, thread_factory=FakeThread
    )
    try:
        group.build()
        assert False, "duplicate cloud recorder ids must fail"
    except ValueError:
        pass
    assert not any(t.started for t in FakeThread.created)


def test_liveness_is_per_recorder_not_site_global():
    FakeThread.created = []
    p = [
        prepared("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                 "11111111-1111-1111-1111-111111111111", "1"),
        prepared("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                 "22222222-2222-2222-2222-222222222222", "2"),
    ]
    group = rt.MultiRecorderWorkerGroup(
        Core(), {}, object(), object(), p, thread_factory=FakeThread
    )
    workers = group.build()
    workers[0].context.holder["recorder_live_at"] = 1000.0
    workers[1].context.holder["recorder_live_at"] = 700.0
    live = group.recorder_liveness(1100.0, max_age=150.0)
    assert live["11111111-1111-1111-1111-111111111111"] is True
    assert live["22222222-2222-2222-2222-222222222222"] is False


def test_primary_preserves_legacy_durable_paths_secondary_isolated(tmp_path):
    # Exercise _bound_config directly without credentials by monkeypatching loader.
    import credential_store

    original = credential_store.load_recorder_credential
    credential_store.load_recorder_credential = lambda _rid: {
        "username": "u", "password": "p"
    }
    try:
        base = SimpleNamespace(
            nvr_url="legacy",
            nvr_driver="auto",
            nvr_username="u",
            nvr_password="p",
            last_live_path=tmp_path / "last_live.txt",
            health_store_path=tmp_path / "health.sqlite",
        )
        primary_row = {
            "local_id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
            "display_name": "Primary",
            "url": "http://a",
            "driver": "onvif",
            "is_primary": True,
        }
        secondary_row = {
            "local_id": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
            "display_name": "Secondary",
            "url": "http://b",
            "driver": "onvif",
            "is_primary": False,
        }
        p = rt._bound_config(base, primary_row)
        s = rt._bound_config(base, secondary_row)

        assert p.last_live_path == base.last_live_path
        assert p.health_store_path == base.health_store_path
        assert s.last_live_path != base.last_live_path
        assert s.health_store_path != base.health_store_path
        assert secondary_row["local_id"] in s.last_live_path.name
        assert secondary_row["local_id"] in s.health_store_path.name
    finally:
        credential_store.load_recorder_credential = original
