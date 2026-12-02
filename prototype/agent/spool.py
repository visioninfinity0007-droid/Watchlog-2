"""
Local event spool.

The driver writes here; the uploader drains it. That separation is what
makes a site survive its internet link: events keep accumulating on the
site PC's disk and go up when the link returns, instead of being lost
between two polls.

SQLite, one file, WAL mode, so an abrupt power cut on a site PC — which
is the normal case in Pakistan, not the exceptional one — cannot corrupt
the queue or lose an acknowledged write.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from pathlib import Path

# Bound the queue so a month-long outage cannot fill the disk. Oldest go
# first, and dropping is logged loudly rather than done silently.
MAX_ROWS = 200_000

SCHEMA = """
create table if not exists spool (
  id          integer primary key autoincrement,
  payload     text not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create table if not exists spool_recovery_gap (
  singleton   integer primary key check(singleton=1),
  started_at  text not null,
  ended_at    text not null,
  revision    text not null default ''
);
create table if not exists spool_recorder_stamp (
  singleton    integer primary key check(singleton=1),
  recorder_id  text not null,
  through_id   integer not null
);
"""

# Recorder stamping reads queued rows (inline stills included) this many at a time, so a
# long outage's backlog never has to fit in memory at once (MNVR-020).
STAMP_BATCH_ROWS = 32


class Spool:
    def __init__(self, path: Path, max_rows: int = MAX_ROWS) -> None:
        self.path = path
        # Buffer cap is per-instance so an Edge box with more storage can buffer a longer
        # outage than a shared desktop (Edge sizing, not a hardcoded desktop assumption).
        self.max_rows = int(max_rows) if max_rows else MAX_ROWS
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False,
                                  isolation_level=None)
        try:
            self.db.execute("pragma journal_mode=WAL")
            self.db.execute("pragma synchronous=NORMAL")
            # One atomic schema transaction instead of three independent
            # disk commits. Do not change the queue's durability settings.
            self.db.executescript("begin immediate;\n" + SCHEMA)
            columns = {row[1] for row in self.db.execute("pragma table_info(spool_recovery_gap)")}
            if "revision" not in columns:
                self.db.execute("alter table spool_recovery_gap add column revision text not null default ''")
            self.db.execute("commit")
        except BaseException:
            self.db.close()
            raise

    def add(self, payload: dict) -> None:
        with self._lock:
            self.db.execute("insert into spool (payload) values (?)",
                            (json.dumps(payload),))

    def count(self) -> int:
        with self._lock:
            return self.db.execute("select count(*) from spool").fetchone()[0]

    def take(self, limit: int) -> tuple[list[int], list[dict]]:
        """Peek at the oldest `limit` rows. Nothing is removed until ack()."""
        with self._lock:
            rows = self.db.execute(
                "select id, payload from spool order by id limit ?",
                (limit,)).fetchall()
        return [r[0] for r in rows], [json.loads(r[1]) for r in rows]

    def take_bounded(self, limit: int, max_bytes: int) -> tuple[list[int], list[dict]]:
        """Peek at a FIFO prefix under a serialized-payload budget.

        Read sizes before materializing payloads. Allow one oversized head row
        so it can be delivered or explicitly rejected, never silently dropped.
        The budget covers stored UTF-8 JSON plus a conservative per-row envelope
        allowance; it is not a strict HTTP wire-size or process-RSS limit.
        """
        if type(limit) is not int or type(max_bytes) is not int or limit <= 0 or max_bytes <= 0:
            raise ValueError("positive queue limits required")
        with self._lock:
            sizes = self.db.execute(
                "select id,length(cast(payload as blob)) from spool order by id limit ?",
                (limit,)).fetchall()
            ids = []
            total = 0
            for row_id, size in sizes:
                cost = size + 512
                if ids and total + cost > max_bytes:
                    break
                ids.append(row_id)
                total += cost
            if not ids:
                return [], []
            rows = self.db.execute(
                "select id,payload from spool where id <= ? order by id",
                (ids[-1],)).fetchall()
            if [row[0] for row in rows] != ids:
                raise RuntimeError("queue changed while reading bounded prefix")
            return ids, [json.loads(row[1]) for row in rows]

    def ack(self, ids: list[int]) -> None:
        """Delete rows the server has confirmed. At-least-once, never at-most-once."""
        if not ids:
            return
        with self._lock:
            self.db.execute(
                f"delete from spool where id in ({','.join('?' * len(ids))})",
                ids)

    def stamp_missing_recorder_id(self, recorder_id: str) -> int:
        """Attach recorder identity to legacy queued events atomically.

        Used at every multi-recorder start for the original/primary spool. Every
        row is parsed before any write. If one row is malformed, or belongs to
        another recorder, nothing is changed and the cutover must stop before
        secondary cloud recorders are created.

        The spool is read in bounded batches and never held in memory at once. A
        marker remembers the last row already checked for this recorder, so a later
        start reads only rows queued since then (MNVR-020).
        """
        rid = str(recorder_id or "").strip()
        if not rid:
            raise ValueError("recorder_id is required")

        with self._lock:
            marker = self.db.execute(
                "select recorder_id, through_id from spool_recorder_stamp where singleton=1"
            ).fetchone()
            after = int(marker[1]) if marker and marker[0] == rid else 0

            # Pass 1, read-only: validate every new row; keep only the ids to stamp.
            pending: list[int] = []
            through = after
            while True:
                rows = self.db.execute(
                    "select id,payload from spool where id > ? order by id limit ?",
                    (through, STAMP_BATCH_ROWS),
                ).fetchall()
                if not rows:
                    break
                for row_id, raw in rows:
                    payload = json.loads(raw)
                    if not isinstance(payload, dict):
                        raise ValueError("spool payload must be an object")
                    existing = payload.get("recorder_id")
                    if existing:
                        if str(existing) != rid:
                            raise ValueError("spool contains event for another recorder")
                    else:
                        pending.append(row_id)
                through = rows[-1][0]

            if not pending and through == after:
                return 0

            # Pass 2: stamp the validated rows, batch by batch, in one transaction.
            try:
                self.db.execute("begin immediate")
                for offset in range(0, len(pending), STAMP_BATCH_ROWS):
                    ids = pending[offset:offset + STAMP_BATCH_ROWS]
                    rows = self.db.execute(
                        f"select id,payload from spool where id in ({','.join('?' * len(ids))})",
                        ids,
                    ).fetchall()
                    updates = []
                    for row_id, raw in rows:
                        payload = json.loads(raw)
                        payload["recorder_id"] = rid
                        updates.append((json.dumps(payload), row_id))
                    self.db.executemany(
                        "update spool set payload=? where id=?", updates
                    )
                self.db.execute(
                    "insert into spool_recorder_stamp(singleton,recorder_id,through_id) "
                    "values(1,?,?) on conflict(singleton) do update set "
                    "recorder_id=excluded.recorder_id, through_id=excluded.through_id",
                    (rid, through),
                )
                self.db.execute("commit")
            except Exception:
                try:
                    self.db.execute("rollback")
                except Exception:
                    pass
                raise
            return len(pending)

    def trim(self) -> int:
        """Atomically record a local queue-time gap and evict oldest rows.

        A recovery interval is a best-effort archive reconciliation request,
        not proof that the dropped images can be recovered. Queue timestamps
        are insertion times, not necessarily device observation timestamps.
        """
        with self._lock:
            # Avoid a write transaction on the usual no-overflow path.
            if self.db.execute("select count(*) from spool").fetchone()[0] <= self.max_rows:
                return 0
            self.db.execute("begin immediate")
            try:
                n = self.db.execute("select count(*) from spool").fetchone()[0]
                excess = max(0, n - self.max_rows)
                if excess:
                    started, ended = self.db.execute(
                        "select min(created_at),max(created_at) from "
                        "(select created_at from spool order by id limit ?)", (excess,)
                    ).fetchone()
                    current = self.db.execute(
                        "select started_at,ended_at from spool_recovery_gap where singleton=1"
                    ).fetchone()
                    if current:
                        started = min(started, current[0])
                        ended = max(ended, current[1])
                    self.db.execute(
                        "insert into spool_recovery_gap(singleton,started_at,ended_at,revision) "
                        "values(1,?,?,?) on conflict(singleton) do update set "
                        "started_at=excluded.started_at,ended_at=excluded.ended_at,"
                        "revision=excluded.revision", (started, ended, uuid.uuid4().hex)
                    )
                    cur = self.db.execute(
                        "delete from spool where id in "
                        "(select id from spool order by id limit ?)", (excess,))
                    if cur.rowcount != excess:
                        raise RuntimeError("spool eviction count changed")
                self.db.execute("commit")
                return excess
            except BaseException:
                if self.db.in_transaction:
                    self.db.execute("rollback")
                raise

    def pending_recovery_gap(self):
        """Return the interval and exact local eviction revision, if any."""
        with self._lock:
            row = self.db.execute(
                "select started_at,ended_at,revision from spool_recovery_gap where singleton=1"
            ).fetchone()
            return tuple(row) if row else None

    def clear_recovery_gap(self, started_at: str, ended_at: str, revision: str) -> bool:
        """Clear only the exact handoff, including identical-time new evictions."""
        with self._lock:
            cur = self.db.execute(
                "delete from spool_recovery_gap where singleton=1 "
                "and started_at=? and ended_at=? and revision=?",
                (started_at, ended_at, revision),
            )
            return cur.rowcount > 0

    def close(self) -> None:
        with self._lock:
            self.db.close()
