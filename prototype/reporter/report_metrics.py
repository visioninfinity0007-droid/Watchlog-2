#!/usr/bin/env python3
"""Canonical headline metrics — the SINGLE extraction every report surface shares (item 1).

Kept dependency-free so intelligence_whatsapp / intelligence_pdf / intelligence_report can all
import it without a cycle. No surface recomputes these numbers from raw data; they all read the
one frozen snapshot payload through here, which is why portal / WhatsApp / PDF agree.
"""
from __future__ import annotations


def _num(v, default=0):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def headline_metrics(payload: dict) -> dict:
    payload = payload or {}
    meta = payload.get("meta") or {}
    attn = payload.get("attention") or {}
    cov = payload.get("coverage") or {}
    people = (payload.get("people") or {}).get("summary") or {}
    db = payload.get("day_boundaries") or {}
    staff = payload.get("staff") or {}
    alerts = payload.get("alerts") or {}
    ah = payload.get("after_hours")
    if isinstance(ah, dict):
        after_hours, after_hours_verified = ah.get("count"), bool(ah.get("verified"))
    else:
        after_hours = payload.get("after_hours_episodes")
        after_hours_verified = after_hours is not None
    ratio = cov.get("coverage_ratio")
    classes = cov.get("classes") or {}

    def _hrs(secs):
        try:
            return round(float(secs) / 3600.0, 1)
        except (TypeError, ValueError):
            return None

    return {
        "site": meta.get("site"),
        "date": meta.get("date"),
        "schema": payload.get("schema"),
        # Three coverage classes — never blended (present only on v4+ payloads).
        "coverage_classes": ({
            "live_hours": _hrs(classes.get("live_seconds")),
            "recovered_hours": _hrs(classes.get("recovered_seconds")),
            "unverified_hours": _hrs(classes.get("unverified_seconds")),
            "live_ratio": classes.get("live_ratio"),
            "recovered_ratio": classes.get("recovered_ratio"),
            "unverified_ratio": classes.get("unverified_ratio"),
            "total_coverage_ratio": classes.get("total_coverage_ratio"),
        } if classes else None),
        "incidents_total": _num(attn.get("incidents_total")),
        "critical": _num(attn.get("critical")),
        "warning": _num(attn.get("warning")),
        "opening": db.get("opening_at"),
        "closing": db.get("closing_at"),
        "coverage_pct": (round(float(ratio) * 100) if ratio is not None else None),
        "probable_visitor": _num(people.get("probable_visitor")),
        "probable_regular_staff": _num(people.get("probable_regular_staff")),
        "unclassified": _num(people.get("unclassified")),
        # Without the People module the movement estimate counts separate stays, not people (HASCO: "39
        # staff" in a small office). The hourly review's most people seen at once is the honest figure.
        "most_at_once": (_num(((payload.get("day_facts") or {}).get("peak_in_hours") or {}).get("count"))
                         if ((payload.get("day_facts") or {}).get("peak_in_hours") or {}).get("count") is not None else None),
        "most_at_once_hour": ((payload.get("day_facts") or {}).get("peak_in_hours") or {}).get("hour"),
        # 0223: with the People module on, staff and visitors come from recognition (the same figures as
        # the portal's Attendance), not from the movement estimate.
        "staff_recognised": (_num(staff.get("present")) if isinstance(staff, dict) and staff.get("present") is not None else None),
        "staff_on_list": (_num(staff.get("on_list")) if isinstance(staff, dict) and staff.get("on_list") is not None else None),
        "visitors_seen": (_num(staff.get("visitors")) if isinstance(staff, dict) and staff.get("visitors") is not None else None),
        "alerts_raised": (_num(alerts.get("raised")) if isinstance(alerts, dict) and alerts.get("raised") is not None else None),
        "alerts_open": (_num(alerts.get("open")) if isinstance(alerts, dict) and alerts.get("raised") is not None else None),
        "alerts_closed": (_num(alerts.get("closed")) if isinstance(alerts, dict) and alerts.get("raised") is not None else None),
        "after_hours": after_hours,
        "after_hours_verified": after_hours_verified,
    }


def frozen_measurements(payload: dict) -> list[dict]:
    """Read only the qualified values frozen by 0250; never recalculate old reports."""
    p=payload or {}
    block=p.get("business_measurements")
    if not isinstance(block,dict) or block.get("schema")!="business-measurements-v1" or block.get("date")!=(p.get("meta") or {}).get("date"):
        return []
    out=[]
    for row in block.get("measurements") or []:
        if not isinstance(row,dict):
            continue
        v,n=row.get("value"),row.get("denominator")
        if isinstance(v,bool) or not isinstance(v,(int,float)) or not 0<=v<float("inf") or isinstance(n,bool) or not isinstance(n,(int,float)) or not 0<n<float("inf") or n!=int(n):
            continue
        if not all(isinstance(row.get(k),str) and row[k] for k in ("label","unit","denominator_unit")):
            continue
        out.append(row)
    return out


def measurement_lines(payload: dict) -> list[str]:
    return [f"{r['label']}: {r['value']} {r['unit']} ({int(r['denominator'])} {r['denominator_unit']})" for r in frozen_measurements(payload)]


__all__ = ["headline_metrics", "frozen_measurements", "measurement_lines"]
