#!/usr/bin/env python3
"""Durable spool overflow -> recorder recovery interval contract."""
from __future__ import annotations

import tempfile
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "agent"))

from spool import Spool  # noqa: E402


def test_overflow_gap_is_durable_and_acknowledged_explicitly():
    with tempfile.TemporaryDirectory() as td:
        path = Path(td) / "spool.sqlite3"
        sp = Spool(path, max_rows=2)
        try:
            for i in range(4):
                sp.add({"device_ts": f"2026-09-25T12:00:0{i}+00:00", "n": i})
                time.sleep(0.01)
            assert sp.trim() == 2
            gap = sp.pending_recovery_gap()
            assert gap is not None and gap[0] <= gap[1]
            assert sp.count() == 2
        finally:
            sp.close()

        # Marker survives a clean process close and reopen.
        sp = Spool(path, max_rows=2)
        try:
            assert sp.pending_recovery_gap() == gap
            assert sp.clear_recovery_gap(*gap) is True
            assert sp.pending_recovery_gap() is None
        finally:
            sp.close()


def test_new_overflow_cannot_be_cleared_by_stale_ack():
    with tempfile.TemporaryDirectory() as td:
        path = Path(td) / "spool.sqlite3"
        sp = Spool(path, max_rows=1)
        try:
            sp.add({"n": 1})
            # SQLite created_at has millisecond precision. Ensure the second row
            # belongs to a genuinely later interval so extending the marker is observable.
            time.sleep(0.02)
            sp.add({"n": 2})
            assert sp.trim() == 1
            old = sp.pending_recovery_gap()
            time.sleep(0.02)
            sp.add({"n": 3})
            assert sp.trim() == 1
            new = sp.pending_recovery_gap()
            assert new is not None
            assert sp.clear_recovery_gap(*old) is False
            assert sp.pending_recovery_gap() == new
        finally:
            sp.close()


def test_failed_eviction_rolls_back_rows_and_marker(tmp_path):
    import sqlite3
    import pytest
    sp=Spool(tmp_path/"queue.sqlite",max_rows=1)
    try:
        sp.add({"n":1});sp.add({"n":2})
        assert sp.trim()==1
        old=sp.pending_recovery_gap()
        sp.add({"n":3})
        rows=sp.take(10)
        sp.db.execute("create trigger fail_trim before delete on spool "
                      "begin select raise(abort,'fixture eviction failure'); end")
        with pytest.raises(sqlite3.IntegrityError,match="fixture eviction failure"):
            sp.trim()
        assert sp.pending_recovery_gap()==old
        assert sp.take(10)==rows and not sp.db.in_transaction
        sp.db.execute("drop trigger fail_trim")
        assert sp.trim()==1
        assert sp.pending_recovery_gap()!=old
    finally:
        sp.close()


def test_identical_timestamp_evictions_cannot_clear_new_gap(tmp_path):
    path=tmp_path/"queue.sqlite"
    a=Spool(path,max_rows=1)
    b=Spool(path,max_rows=1)
    try:
        a.add({"n":1});a.add({"n":2})
        a.db.execute("update spool set created_at='2026-12-02T00:00:00.000Z'")
        assert a.trim()==1
        old=a.pending_recovery_gap()
        b.add({"n":3})
        b.db.execute("update spool set created_at='2026-12-02T00:00:00.000Z'")
        assert b.trim()==1
        newer=b.pending_recovery_gap()
        assert old[:2]==newer[:2] and old[2]!=newer[2]
        assert not a.clear_recovery_gap(*old)
        assert b.pending_recovery_gap()==newer
        assert b.clear_recovery_gap(*newer)
    finally:
        a.close();b.close()


def test_existing_gap_schema_upgrades_without_discarding_marker(tmp_path):
    import sqlite3
    path=tmp_path/"legacy.sqlite"
    with sqlite3.connect(path) as db:
        db.execute("create table spool_recovery_gap(singleton integer primary key,"
                   "started_at text not null,ended_at text not null)")
        db.execute("insert into spool_recovery_gap values(1,'2026-12-01T00:00:00Z','2026-12-01T00:01:00Z')")
    sp=Spool(path,max_rows=1)
    try:
        assert sp.pending_recovery_gap()==("2026-12-01T00:00:00Z","2026-12-01T00:01:00Z","")
        sp.add({"n":1});sp.add({"n":2});assert sp.trim()==1
        assert not sp.clear_recovery_gap("2026-12-01T00:00:00Z","2026-12-01T00:01:00Z","")
        assert sp.pending_recovery_gap()[2]
    finally:
        sp.close()


if __name__ == "__main__":
    test_overflow_gap_is_durable_and_acknowledged_explicitly()
    test_new_overflow_cannot_be_cleared_by_stale_ack()
    print("OK: spool overflow is durably reconciled through recorder recovery")
