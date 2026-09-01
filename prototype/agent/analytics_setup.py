"""Analytics-aware first-run setup extension.

The core setup_wizard owns recorder discovery/authentication. This module wraps
that proven path and adds the business context WatchLog needs after the recorder
has been proven: site type and what each discovered camera watches.

Advanced lines, zones and schedules are intentionally configured in the portal,
where a customer can work against a still image instead of a terminal window.
"""

from __future__ import annotations

import json

import setup_wizard as base
from drivers import DriverError, autodetect

SITE_TYPES = [
    ("retail", "Retail store"),
    ("warehouse_logistics", "Warehouse / logistics"),
    ("manufacturing", "Factory / manufacturing"),
    ("office_commercial", "Office / commercial building"),
    ("school_campus", "School / campus"),
    ("parking_yard", "Parking / yard"),
    ("residential_community", "Residential / gated community"),
    ("custom", "Other / custom"),
]

PURPOSES = [
    ("entrance_exit", "Entrance / Exit"),
    ("main_gate", "Main Gate"),
    ("reception", "Reception"),
    ("checkout_till", "Checkout / Till"),
    ("loading_bay", "Loading Bay"),
    ("warehouse_floor", "Warehouse Floor"),
    ("perimeter", "Perimeter"),
    ("restricted_area", "Restricted Area"),
    ("parking", "Parking"),
    ("office_floor", "Office Floor"),
    ("school_gate", "School Gate"),
    ("corridor", "Corridor"),
    ("custom", "Other / configure later"),
]

DEFAULTS_BY_SITE = {
    "retail": "entrance_exit",
    "warehouse_logistics": "warehouse_floor",
    "manufacturing": "warehouse_floor",
    "office_commercial": "office_floor",
    "school_campus": "school_gate",
    "parking_yard": "parking",
    "residential_community": "main_gate",
    "custom": "custom",
}


def _choose(title, items, default_index=1):
    print(f"\n  {title}\n")
    for i, (_key, label) in enumerate(items, 1):
        print(f"    {i:>2}. {label}")
    while True:
        raw = base.ask("Choose", str(default_index))
        if raw.isdigit() and 1 <= int(raw) <= len(items):
            return items[int(raw) - 1][0]
        print("  Please choose one of the numbers above.")


def _purpose_default(channel_name, site_type):
    n = (channel_name or "").lower()
    heuristics = [
        (("gate", "entry", "entrance", "door"), "main_gate"),
        (("load", "dock", "bay"), "loading_bay"),
        (("till", "checkout", "cash", "counter"), "checkout_till"),
        (("reception", "lobby"), "reception"),
        (("parking", "car park"), "parking"),
        (("perimeter", "boundary", "fence"), "perimeter"),
        (("corridor", "hall"), "corridor"),
    ]
    for words, purpose in heuristics:
        if any(w in n for w in words):
            return purpose
    return DEFAULTS_BY_SITE.get(site_type, "custom")


def _purpose_index(key):
    for i, (k, _label) in enumerate(PURPOSES, 1):
        if k == key:
            return i
    return len(PURPOSES)


def _classify_cameras(values, site_type):
    print("\n  Camera roles tell WatchLog what each view is responsible for.")
    print("  You can change these later and draw detailed lines/zones in the portal.\n")
    driver = None
    try:
        driver, _info = autodetect(values["nvr_url"], values["nvr_username"],
                                   values["nvr_password"], timeout=8,
                                   log=lambda _m: None)
        channels = driver.list_channels()
    except (DriverError, Exception) as e:  # noqa: BLE001
        print(f"  Could not re-read camera names ({type(e).__name__}).")
        print("  That is not fatal; camera roles can be assigned in the portal.")
        return []
    finally:
        if driver:
            try:
                driver.close()
            except Exception:
                pass

    profiles = []
    for idx, cam in enumerate(channels, 1):
        name = cam.name or f"Camera {cam.channel}"
        suggested = _purpose_default(name, site_type)
        print(f"\n  Camera {idx}/{len(channels)}: channel {cam.channel}  {name}")
        key = _choose("What does this camera watch?", PURPOSES,
                      _purpose_index(suggested))
        profiles.append({
            "channel": str(cam.channel),
            "name": name,
            "purpose": key,
            "analytics_enabled": True,
        })
    return profiles


def run(cfg_path, supabase_url, publishable_key, enrollment_code):
    values = base.run(cfg_path, supabase_url, publishable_key, enrollment_code)
    if not values:
        return values

    print("\n  ---------------------------------------------")
    print("     WatchLog  -  monitoring setup")
    print("  ---------------------------------------------")
    print("\n  The recorder is connected. Now tell WatchLog what kind of")
    print("  operation this is so the portal can recommend useful monitoring.")

    site_type = _choose("What kind of site is this?", SITE_TYPES, 2)
    profiles = _classify_cameras(values, site_type)

    values["site_type"] = site_type
    # INI values are one line. JSON is compact and contains no recorder secret.
    values["camera_profiles_json"] = json.dumps(profiles, separators=(",", ":"))
    print("\n  Hardware setup is complete.")
    print("  After the agent connects, open WatchLog > Analytics to draw lines,")
    print("  zones and schedules for Visitor Flow, Vehicle Flow and other goals.")
    return values
