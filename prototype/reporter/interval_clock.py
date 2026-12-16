"""Clock for the opt-in interval pilot. No camera access or customer delivery."""
from datetime import datetime, timezone
import logging
import os
import threading
import time
from urllib.parse import urlsplit



def settled_slot(now):
    # Five minutes after each UTC quarter. Never advance the cursor on error.
    return (int(now) - 300) // 900


def reconcile(url, token, post=None):
    if post is None:
        import requests
        post = requests.post
    target = urlsplit(url)
    if (target.scheme != "https" or not target.hostname or target.username is not None
            or target.query or target.fragment or target.path not in ("", "/")
            or len(token) < 32 or len(token) > 256 or not token.isascii()
            or any(c.isspace() for c in token)):
        raise ValueError("Invalid interval pilot configuration")
    response = post(url.rstrip("/") + "/intervals/tick",
                    headers={"Authorization": "Bearer " + token}, timeout=(5, 45),
                    allow_redirects=False)
    if response.status_code != 200:
        raise RuntimeError("Connector did not confirm reconciliation")
    result = response.json()
    if not isinstance(result, dict) or result.get("ok") is not True:
        raise RuntimeError("Incomplete interval reconciliation")
    counters = ("sites", "reviewed", "unreviewed", "hours_saved", "already_saved", "ready", "waiting", "ineligible")
    if any(type(result.get(k)) is not int or result[k] < 0 for k in counters):
        raise ValueError("Invalid receipt counters")
    if (not 1 <= result["sites"] <= 5
            or result["reviewed"] + result["unreviewed"] != result["sites"]
            or sum(result[k] for k in counters[3:]) != result["sites"]):
        raise ValueError("Incomplete receipt accounting")
    return {k: result[k] for k in counters}


def run_clock(url, token, clock=time.time, sleep=time.sleep, tick=reconcile):
    last = None
    attempts = 0
    while True:
        slot = settled_slot(clock())
        if last is None or slot > last:
            last, attempts = slot, 0
        if slot == last and attempts < 3:
            attempts += 1
            try:
                counts = tick(url, token)
            except Exception:
                # Never log response bodies, credentials or customer scope.
                logging.warning("Interval reconciliation failed slot=%s attempt=%s", slot, attempts)
            else:
                end = datetime.fromtimestamp(slot * 900, timezone.utc).isoformat()
                print("interval reconciliation through", end, counts, flush=True)
                attempts = 3
        sleep(30)


def start_clock():
    if os.getenv("WL_INTERVAL_CLOCK_ENABLED") != "1":
        return
    url = os.environ["WL_INTERVAL_CONNECTOR_URL"]
    token = os.environ["WL_INTERVAL_CLOCK_TOKEN"]
    threading.Thread(target=run_clock, args=(url, token), daemon=True,
                     name="interval-reconciliation").start()
