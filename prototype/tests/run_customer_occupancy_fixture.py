"""Run the customer SQL contract fixture against a disposable loopback-only PostgreSQL cluster."""
from __future__ import annotations
import argparse
import shutil
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ("0130_business_day_evidence_window.sql", "0243_room_occupancy_truth.sql",
              "0244_business_calendar.sql", "0084_delivery_outbox.sql", "0245_report_transport_history.sql", "0246_completed_business_dates.sql",
              "0247_calendar_monitoring_truth.sql", "0248_watchlog_crm_outbox.sql", "0249_restaurant_calendar_period_truth.sql", "0250_frozen_business_measurements.sql")
FIXTURES = ("customer_occupancy_v2_fixture.sql", "customer_calendar_fixture.sql", "customer_delivery_fixture.sql", "completed_business_dates_fixture.sql",
            "watchlog_crm_outbox.fixture.sql", "restaurant_calendar_period.fixture.sql", "customer_calendar_monitoring_fixture.sql", "frozen_business_measurements_fixture.sql")

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--pg-bin", default=r"C:\Program Files\PostgreSQL\18\bin")
    args = ap.parse_args()
    pg = Path(args.pg_bin)
    suffix = ".exe" if sys.platform == "win32" else ""
    def cmd(name, *args):
        return [str(pg / (name + suffix)), *map(str, args)]
    def run(name, *args, timeout=120, show=True):
        result = subprocess.run(cmd(name, *args), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                encoding="utf-8", errors="replace", timeout=timeout)
        if show or result.returncode:
            print(result.stdout, flush=True)
        result.check_returncode()
        return result.stdout.strip()
    tmp = Path(tempfile.mkdtemp(prefix="watchlog-customer-pg-"))
    cluster = tmp / "cluster"
    tests = tmp / "tests"
    migrations = tmp / "supabase" / "migrations"
    tests.mkdir()
    migrations.mkdir(parents=True)
    started = False
    try:
        for name in FIXTURES:
            shutil.copyfile(ROOT / "prototype" / "tests" / name, tests / name)
        for name in MIGRATIONS:
            shutil.copyfile(ROOT / "prototype" / "supabase" / "migrations" / name, migrations / name)
        src = (ROOT / "prototype" / "supabase" / "migrations" / "0129_office_reporting_context.sql").read_text(encoding="utf-8")
        end = src.index("CREATE OR REPLACE FUNCTION public.wl_office_brief")
        (tests / "business-date-fixture.sql").write_text(src[:end], encoding="utf-8")
        run("initdb", "-D", cluster, "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        result = subprocess.run(cmd("pg_ctl", "-D", cluster, "-l", tmp / "postgres.log",
                                    "-o", f"-p {port} -h 127.0.0.1", "-w", "-t", "20", "start"),
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=35)
        if result.returncode:
            log = tmp / "postgres.log"
            if log.exists(): print(log.read_text(errors="replace"), flush=True)
            result.check_returncode()
        started = True
        psql = ("-X", "-w", "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", "postgres")
        actual = run("psql", *psql, "-At", "-c", "show data_directory", show=False)
        if Path(actual).resolve() != cluster.resolve():
            raise RuntimeError("Unexpected PostgreSQL instance")
        run("psql", *psql, "-v", "ON_ERROR_STOP=1", "-f", tests / FIXTURES[0], timeout=120)
        for db, fixture in (("crm_fixture", FIXTURES[4]), ("restaurant_fixture", FIXTURES[5])):
            run("psql", *psql, "-v", "ON_ERROR_STOP=1", "-c", f"CREATE DATABASE {db}")
            run("psql", *psql[:-1], db, "-v", "ON_ERROR_STOP=1", "-f", tests / fixture, timeout=120)
        print("ISOLATED CUSTOMER SQL FIXTURE PASSED", flush=True)
    finally:
        if started:
            try:
                run("pg_ctl", "-D", cluster, "-w", "-t", "20", "stop", "-m", "fast", timeout=35)
                started = False
            except Exception:
                print(f"Disposable cluster may still be running: {cluster}", file=sys.stderr)
                raise
        if not started:
            shutil.rmtree(tmp)

if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()
