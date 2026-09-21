#!/usr/bin/env python3
"""Static startup contract for the private vision worker."""
from pathlib import Path
import ast

ROOT = Path(__file__).resolve().parents[2]
worker = ROOT / "prototype" / "vision_worker" / "worker.py"
dockerfile = ROOT / "prototype" / "vision_worker" / "Dockerfile"

tree = ast.parse(worker.read_text(encoding="utf-8"))
imports = set()
for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        imports.update(alias.name.split(".", 1)[0] for alias in node.names)
    elif isinstance(node, ast.ImportFrom) and node.module:
        imports.add(node.module.split(".", 1)[0])

required = {"boto3", "base64", "hashlib", "io", "requests"}
missing = sorted(required - imports)
assert not missing, f"vision worker uses startup dependencies without importing them: {missing}"

docker = dockerfile.read_text(encoding="utf-8").lower()
assert "boto3" in docker, "vision-worker image must install boto3"
assert "requests" in docker, "vision-worker image must install requests"
print("OK: private vision worker startup imports/package contract passed")
