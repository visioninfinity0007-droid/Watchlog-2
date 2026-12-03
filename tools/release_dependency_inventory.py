#!/usr/bin/env python3
"""Deterministic source-level dependency inventory, not artifact SBOM or license approval.
Reads only committed blobs at an explicit Git revision; no network or installed-environment access.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
MODEL_EXT = {".onnx", ".pt", ".tflite", ".weights", ".gguf"}
REQUIREMENT = re.compile(r"^([A-Za-z0-9][A-Za-z0-9_.-]*)(?:\[[A-Za-z0-9_.,-]+\])?\s*((?:[<>=!~][A-Za-z0-9*.+!<>=,~-]+)?)$")
HASH = re.compile(r"--hash=sha256:([0-9a-f]{64})(?:\s|$)")


def logical_lines(content):
    pending = ""
    for line in content.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        pending += line.rstrip("\\").rstrip() + " "
        if not line.endswith("\\"):
            yield pending.strip()
            pending = ""
    if pending:
        yield pending.strip()


def python_requirements(content):
    rows, unresolved = [], 0
    for line in logical_lines(content):
        line = line.split(" #", 1)[0]
        hashes = sorted(set(HASH.findall(line)))
        spec = line.split(" --hash=", 1)[0].strip()
        m = REQUIREMENT.fullmatch(spec)
        if not m:
            unresolved += 1
            continue
        name, version = m.groups()
        rows.append({"name": name, "specifier": version, "sha256": hashes,
                     "exact_pin": bool(re.fullmatch(r"==[A-Za-z0-9.+!-]+", version)),
                     "declared_license": None})
    return {"packages": rows, "unparsed_entries": unresolved}


def npm_packages(content):
    lock = json.loads(content)
    if not isinstance(lock.get("packages"), dict):
        raise ValueError("package-lock packages map required")
    rows = []
    for path, item in sorted(lock["packages"].items()):
        if not path:
            continue
        rows.append({"path": path, "version": item.get("version"), "integrity": item.get("integrity"),
                     "declared_license": item.get("license"), "dev": item.get("dev") is True,
                     "optional": item.get("optional") is True, "link": item.get("link") is True})
    return {"packages": rows}


def docker_inputs(content):
    bases, downloads, installs = [], [], 0
    for line in logical_lines(content):
        m = re.match(r"FROM\s+(?:--platform=\S+\s+)?([A-Za-z0-9_.$/@:{}-]+)", line, re.I)
        if m:
            ref = m.group(1)
            bases.append({"reference": ref, "digest_pinned": bool(re.search(r"@sha256:[0-9a-f]{64}$", ref))})
        m = re.match(r"ADD\s+--checksum=sha256:([0-9a-f]{64})\s+https://\S+\s+([A-Za-z0-9_./-]+)$", line, re.I)
        if m:
            downloads.append({"destination": m.group(2), "sha256": m.group(1), "declared_license": None})
        if re.search(r"\b(?:apt-get|apt|apk|pip|npm)\s+(?:install|add|ci)\b", line):
            installs += 1
    return {"from_references": bases, "checksum_downloads": downloads, "install_instruction_count": installs}


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args])


def inventory(root, revision):
    sha = git(root, "rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    paths = sorted(git(root, "ls-tree", "-r", "--name-only", "-z", sha).decode().rstrip("\0").split("\0"))
    sources = []
    for path in paths:
        p = PurePosixPath(path)
        name = p.name.lower()
        if name == "package-lock.json": kind = "npm_lock"
        elif name.startswith("requirements") and p.suffix in {".txt", ".lock", ".in"}: kind = "python_requirements"
        elif name.startswith("dockerfile"): kind = "dockerfile"
        elif p.suffix.lower() in MODEL_EXT: kind = "tracked_model"
        elif name.startswith(("license", "notice", "copying")): kind = "notice_file"
        else: continue
        blob = git(root, "show", sha + ":" + path)
        row = {"path": path, "kind": kind, "sha256": hashlib.sha256(blob).hexdigest(), "bytes": len(blob)}
        if kind == "npm_lock": row.update(npm_packages(blob.decode("utf-8")))
        elif kind == "python_requirements": row.update(python_requirements(blob.decode("utf-8")))
        elif kind == "dockerfile": row.update(docker_inputs(blob.decode("utf-8")))
        sources.append(row)
    return {"schema": "watchlog-source-inventory-v1", "revision": sha, "scope": "committed_source_only",
            "license_review": "not_approved", "artifact_inventory": "not_verified", "sources": sources,
            "limitations": ["Lock declarations are not proof of shipped contents or redistribution rights.",
              "Unpinned requirements and container instructions need resolved artifact inventory.",
              "Downloaded models, FFmpeg, OS packages, frozen binaries and hosted service terms need separate review."]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", default="HEAD")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    result = inventory(ROOT, args.revision)
    args.out.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Source inventory: {len(result['sources'])} inputs at {result['revision']}; artifact/license gates OPEN")


if __name__ == "__main__":
    main()
