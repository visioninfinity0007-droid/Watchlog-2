#!/usr/bin/env python3
"""WatchLog report and document service.

The scheduled endpoint creates one immutable report per site/day, archives the
branded PDF, then optionally delivers configured channels. A lightweight
background worker materializes pending invoices and accepted agreements so
commercial documents appear in the tenant portal without waiting for the next
daily report run.
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import daily_report  # noqa: E402
import analytics_reporting  # noqa: E402
from documents import materialize_pending  # noqa: E402

# Email HTML still uses the proven base template, with Analytics Studio layered
# into it once. The WhatsApp/plain-text compose path already includes analytics.
_BASE_RENDER_HTML = daily_report.render_html
daily_report.render_html = lambda report, portal_url="#": analytics_reporting.render_html(
    _BASE_RENDER_HTML, report, portal_url)

TOKEN = os.environ.get("REPORT_RUNNER_TOKEN", "")
SEND = os.environ.get("REPORT_SEND", "false").strip().lower() in ("1", "true", "yes")
PORT = int(os.environ.get("PORT", "8630"))
MATERIALIZER_SECONDS = max(15, int(os.environ.get("DOCUMENT_MATERIALIZER_SECONDS", "60")))


def _materializer_loop():
    try:
        import psycopg
    except ImportError:
        print("document materializer disabled: psycopg missing", flush=True)
        return
    while True:
        try:
            with psycopg.connect(daily_report.dsn(), connect_timeout=30, sslmode="require") as conn:
                made = materialize_pending(conn)
                if made:
                    print(f"document materializer: created {made} document(s)", flush=True)
        except Exception as e:  # noqa: BLE001
            # Do not kill the report service if a migration is still rolling out
            # or the database is briefly unavailable. The next poll retries.
            print(f"document materializer retry: {type(e).__name__}: {str(e)[:220]}", flush=True)
        time.sleep(MATERIALIZER_SECONDS)


class Handler(BaseHTTPRequestHandler):
    def _json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._json(200, {
            "service": "watchlog-report-runner",
            "ok": True,
            "analytics": True,
            "documents": True,
            "document_materializer_seconds": MATERIALIZER_SECONDS,
            "mode": "send" if SEND else "dry-run",
        })

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        token = path[len("/run/"):] if path.startswith("/run/") else None
        if not TOKEN or token != TOKEN:
            self._json(403, {"ok": False, "error": "forbidden"})
            return
        buf = io.StringIO()
        try:
            with contextlib.redirect_stdout(buf):
                rc = daily_report.run(SEND, None, None)
        except Exception as e:  # noqa: BLE001
            self._json(500, {"ok": False, "error": f"{type(e).__name__}: {str(e)[:300]}"})
            return
        log = buf.getvalue()
        summary = [ln.strip() for ln in log.splitlines()
                   if "report document(s) archived" in ln]
        self._json(200, {
            "ok": rc == 0,
            "mode": "send" if SEND else "dry-run",
            "analytics": True,
            "documents": True,
            "summary": summary[-1] if summary else "",
            "log_tail": log[-5000:],
        })

    def log_message(self, *a):
        pass


def main() -> None:
    threading.Thread(target=_materializer_loop, name="watchlog-document-materializer", daemon=True).start()
    print(
        f"watchlog-report-runner on :{PORT} "
        f"(analytics=on; documents=on; mode={'send' if SEND else 'DRY-RUN'}; "
        f"token={'set' if TOKEN else 'MISSING'})",
        flush=True,
    )
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
