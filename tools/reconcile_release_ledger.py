#!/usr/bin/env python3
"""Compare an exported migration ledger to an exact committed revision. Never connects or applies SQL."""
from __future__ import annotations
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "prototype/supabase/migrations/"
# Historical production row retained per WATCHLOG_AI_RELEASE_ACCEPTANCE.md.
HISTORICAL = {"0236_agent_update_channel.sql": "8473629eda7d9e9aec59b09435e956ee545bf0dafa71960532465f537eea8992"}
NAME = re.compile(r"[0-9]{4}_[A-Za-z0-9_.-]+\.sql")
DIGEST = re.compile(r"[0-9a-f]{64}")


def parse_ledger(raw: bytes) -> dict[str, str]:
    result = {}
    for number, line in enumerate(raw.decode("utf-8-sig").splitlines(), 1):
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) != 2 or not NAME.fullmatch(parts[0]) or not DIGEST.fullmatch(parts[1]):
            raise ValueError(f"Malformed ledger row {number}")
        name, digest = parts
        if name in result:
            raise ValueError(f"Duplicate ledger row {number}")
        result[name] = digest
    if not result:
        raise ValueError("Empty ledger: not a verified production boundary")
    return result


def normalized_sha(data: bytes) -> str:
    return hashlib.sha256(data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")).hexdigest()


def committed_files(root: Path, revision: str):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(root), *args])
    sha = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    names = git("ls-tree", "-r", "--name-only", "-z", sha, PREFIX).decode().split("\0")
    files = {}
    for path in names:
        if not path.endswith(".sql"):
            continue
        name = path.removeprefix(PREFIX)
        if not NAME.fullmatch(name) or name in files:
            raise ValueError("Unexpected committed migration filename")
        files[name] = normalized_sha(git("show", sha + ":" + path))
    if not files:
        raise ValueError("No committed migration files")
    return sha, files


def reconcile(files: dict[str, str], ledger: dict[str, str]) -> dict:
    applied = sorted(n for n in files if n in ledger and files[n] == ledger[n])
    drift = sorted(n for n in files if n in ledger and files[n] != ledger[n])
    pending = sorted(set(files) - set(ledger))
    extra = set(ledger) - set(files)
    retained = sorted(n for n in extra if HISTORICAL.get(n) == ledger[n])
    unexpected = sorted(extra - set(retained))
    last_applied = max(set(files) & set(ledger), default=None)
    holes = [n for n in pending if last_applied is not None and n < last_applied]
    blocked = bool(not applied or drift or unexpected or holes)
    return {"matched": len(applied), "ledger_rows": len(ledger), "candidate_files": len(files),
            "last_applied": last_applied, "last_candidate": max(files, default=None),
            "pending": pending, "checksum_drift": drift, "historical_retained": retained,
            "unexpected_ledger_only": unexpected, "missing_before_applied_boundary": holes,
            "comparison_status": "blocked" if blocked else "consistent",
            "deployment_authorized": False,
            "limitations": "Offline ledger comparison only; target identity, freshness, backup/restore, schema and release checks remain required."}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--revision", required=True)
    p.add_argument("--ledger", required=True, type=Path)
    p.add_argument("--out", required=True, type=Path)
    args = p.parse_args()
    if args.ledger.resolve() == args.out.resolve():
        p.error("Output cannot replace the ledger export")
    raw = args.ledger.read_bytes()
    ledger = parse_ledger(raw)
    revision, files = committed_files(ROOT, args.revision)
    result = reconcile(files, ledger)
    result.update(revision=revision, ledger_export_sha256=hashlib.sha256(raw).hexdigest())
    args.out.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(result["comparison_status"], result["matched"], "matched;", len(result["pending"]), "pending; no SQL executed")
    return 0 if result["comparison_status"] == "consistent" else 2


if __name__ == "__main__":
    raise SystemExit(main())
