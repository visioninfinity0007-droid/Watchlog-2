"""Generate a source-declared component inventory (not an installed-artifact SBOM).

Run from the repository root. No network, secrets, live hosts or dependency installs.
Never infer a license from the package name. Only report declared metadata.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import subprocess

ROOT=Path(__file__).resolve().parents[1]
OUTPUT="docs/production/WL33_COMPONENT_INVENTORY.json"
REQ=re.compile(r"^([A-Za-z0-9_.-]+)(\[[^\]]+\])?\s*(.*)$")
PIN=re.compile(r"^([A-Za-z0-9_.-]+)==([^\s\\]+)")
HASH=re.compile(r"--hash=sha256:([a-f0-9]{64})")
MODEL=re.compile(r"ADD\s+--checksum=sha256:([a-f0-9]{64})\s+(https://[^\s\\]+)\s+(\S+)",re.M)
def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda:f.read(1024*1024),b""):h.update(block)
    return h.hexdigest()
def inventory(root=ROOT):
    files=subprocess.check_output(["git","ls-files","-z"],cwd=root).decode().split("\0")
    components=[];manifests=[]
    def add(kind,name,version,source,**extra):
        components.append(dict(kind=kind,name=name,version=version,source=source,**extra))
    for name in sorted(filter(None,files)):
        p=root/name
        if p.name=="package-lock.json":
            doc=json.loads(p.read_text(encoding="utf-8"))
            if doc.get("lockfileVersion")!=3:raise ValueError("unsupported npm lock schema: "+name)
            manifests.append(dict(path=name,sha256=digest(p)))
            for location,x in sorted(doc["packages"].items()):
                if not location:continue
                if not x.get("version"):raise ValueError("unresolved npm package: "+location)
                add("npm",x.get("name") or location.rsplit("node_modules/",1)[-1],x["version"],name,
                    location=location,declared_license=x.get("license"),integrity=x.get("integrity"),
                    dev=bool(x.get("dev")),optional=bool(x.get("optional")),verification="lock_metadata_only")
        elif p.name.startswith("requirements") and p.suffix==".lock":
            manifests.append(dict(path=name,sha256=digest(p)))
            current=None
            for line in p.read_text(encoding="utf-8").splitlines():
                m=PIN.match(line)
                if m:
                    current=dict(kind="python-wheel",name=m[1],version=m[2],source=name,
                                 sha256=[],declared_license=None,verification="wheel_hash_locked_license_unverified")
                    components.append(current)
                elif current:
                    current["sha256"].extend(HASH.findall(line))
            if any(not c["sha256"] for c in components if c["source"]==name):raise ValueError("missing wheel hash "+name)
        elif p.name.startswith("requirements") and p.suffix in (".txt",".in"):
            manifests.append(dict(path=name,sha256=digest(p)))
            for line in p.read_text(encoding="utf-8").splitlines():
                line=line.split("#",1)[0].strip()
                if not line:continue
                m=REQ.fullmatch(line)
                if not m:raise ValueError("unparsed requirement "+name)
                add("python-requirement",m[1],m[3] or None,name,extras=m[2],declared_license=None,verification="requirement_not_resolved")
        elif p.name=="Dockerfile":
            manifests.append(dict(path=name,sha256=digest(p)))
            body=p.read_text(encoding="utf-8").replace("\\\n"," ")
            for line in body.splitlines():
                if line.startswith("FROM "):
                    image=line.split()[1]
                    add("container-base",image,None,name,declared_license=None,verification="image_digest_and_installed_packages_required")
                elif line.startswith("RUN ") and ("pip install" in line or "apt-get install" in line or "pip3 install" in line):
                    # Inventory declaration, not a resolved image package list.
                    add("container-install-declaration",line.strip(),None,name,declared_license=None,verification="image_inventory_required")
            for m in MODEL.finditer(body):
                add("model-weight",m[3].rsplit("/",1)[-1],None,name,sha256=m[1],upstream=m[2],declared_license=None,verification="upstream_weight_license_and_provenance_required")
        elif p.suffix.lower() in (".onnx",".pt",".dll",".exe",".whl",".ttf",".otf",".woff2"):
            add("tracked-binary",p.name,None,name,sha256=digest(p),declared_license=None,verification="artifact_license_and_provenance_required")
    return {"schema":"watchlog.source_component_inventory.v1",
            "qualification":"Source declarations only; does not prove installed or distributed composition or commercial rights.",
            "manifests":manifests,"components":components}
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true")
    args=parser.parse_args()
    result=inventory()
    value=json.dumps(result,indent=2,ensure_ascii=False)+"\n"
    path=ROOT/OUTPUT
    if args.check:
        if not path.exists() or path.read_text(encoding="utf-8")!=value:
            raise SystemExit("component inventory is stale")
    else:path.write_text(value,encoding="utf-8")
    from collections import Counter
    print("Source manifests:",len(result["manifests"]),"; component entries:",len(result["components"]))
    print(dict(Counter(c["kind"] for c in result["components"])))
if __name__=="__main__":main()
