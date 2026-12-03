import importlib.util
from pathlib import Path
import pytest
ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("reconcile",ROOT/"tools/reconcile_release_ledger.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
a,b,c="0001_a.sql","0002_b.sql","0003_c.sql"
h="a"*64
files={a:h,b:h,c:h}

def test_pending_suffix_only():
    r=m.reconcile(files,{a:h,b:h})
    assert r["comparison_status"]=="consistent" and r["pending"]==[c]
    assert r["deployment_authorized"] is False

@pytest.mark.parametrize("ledger",[{a:h,c:h},{a:"b"*64},{a:h,"0004_other.sql":h},{}, {a:h,"0236_agent_update_channel.sql":h}])
def test_invalid_boundaries_block(ledger):
    assert m.reconcile(files,ledger)["comparison_status"]=="blocked"

def test_exact_historical_row_only():
    r=m.reconcile(files,{a:h,**m.HISTORICAL})
    assert r["comparison_status"]=="consistent" and r["historical_retained"]==list(m.HISTORICAL)

@pytest.mark.parametrize("raw",[b"",b"bad",("0001_a.sql\t"+h+"\n0001_a.sql\t"+h).encode(),b"0001_a.sql\txyz",b"../../0001_a.sql\t"+h.encode()])
def test_malformed_and_duplicate_ledger_rejected(raw):
    with pytest.raises(ValueError):m.parse_ledger(raw)

def test_normalized_checksums_and_bom():
    assert m.normalized_sha(b"a\r\nb\r") == m.normalized_sha(b"a\nb\n")
    assert m.parse_ledger(("\ufeff"+a+"\t"+h+"\r\n").encode())=={a:h}

def test_exact_committed_revision():
    sha, committed=m.committed_files(ROOT,"HEAD")
    assert len(sha)==40 and len(committed)>=281
    assert "0285_ticket_link_detail.sql" in committed
    assert set(m.HISTORICAL).isdisjoint(committed)
