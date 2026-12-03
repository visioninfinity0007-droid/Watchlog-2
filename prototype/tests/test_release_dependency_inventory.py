import importlib.util
from pathlib import Path
import json
ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("inventory",ROOT/"tools/release_dependency_inventory.py")
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)

def test_lock_and_unparsed():
    digest="a"*64
    result=mod.python_requirements("# comment\nrequests==2.32.0 "+chr(92)+"\n --hash=sha256:"+digest+"\nhttpx>=0.27,<1\nprivate @ https://example.invalid/hidden\n")
    assert result["unparsed_entries"]==1
    assert result["packages"][0]["sha256"]==[digest]
    assert result["packages"][0]["exact_pin"] is True
    assert result["packages"][1]["exact_pin"] is False
    assert "hidden" not in json.dumps(result)

def test_npm_license_declaration_only():
    result=mod.npm_packages(json.dumps({"packages":{"":{},"node_modules/x":{"version":"1.0.0","integrity":"sha512-test","license":"MIT","resolved":"https://example.invalid/private"}}}))
    assert result["packages"][0]["declared_license"]=="MIT"
    assert "private" not in json.dumps(result)

def test_container_inputs():
    digest="b"*64
    r=mod.docker_inputs("FROM python:3.12-slim\nFROM node@sha256:"+digest+" AS build\nADD --checksum=sha256:"+digest+" https://example.invalid/model /app/model.onnx\nRUN pip install -r requirements.txt\n")
    assert [x["digest_pinned"] for x in r["from_references"]]==[False,True]
    assert r["checksum_downloads"]==[{"destination":"/app/model.onnx","sha256":digest,"declared_license":None}]
    assert r["install_instruction_count"]==1

def test_committed_inventory_reproducible():
    first=mod.inventory(ROOT,"HEAD");second=mod.inventory(ROOT,first["revision"])
    assert first==second
    assert first["license_review"]=="not_approved" and first["artifact_inventory"]=="not_verified"
    files={x["path"]:x for x in first["sources"]}
    assert files["prototype/models/yolov8n.onnx"]["kind"]=="tracked_model"
    assert len(files["prototype/people_worker/Dockerfile"]["checksum_downloads"])==4
    assert files["portal/package-lock.json"]["packages"]
    assert files["prototype/packaging/requirements-agent.lock"]["packages"]
