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


def confirmed_count(v):
    """Explicit finite nonnegative integer only; absence is not zero."""
    return int(v) if type(v) in (int, float) and 0 <= v <= 9007199254740991 and v == int(v) else None


def recorded_concerns(payload):
    """Saved qualitative concerns, not an independently verified incident count."""
    rows = (payload or {}).get("incidents")
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def concern_status(payload):
    total = confirmed_count(((payload or {}).get("attention") or {}).get("incidents_total"))
    if total is None:
        return "Incident total not verified. Recorded concerns are listed separately; unobserved time remains unknown."
    if total == 0 and recorded_concerns(payload):
        return "Incident total and recorded concerns differ. Unobserved time remains unknown."
    if total == 0:
        return "No concern recorded in the available report. Unobserved time remains unknown."
    return None


def saved_observations(payload):
    rows = (payload or {}).get("site_insights")
    return [r for r in rows if isinstance(r, dict) and isinstance(r.get("body"), str) and r["body"].strip()] if isinstance(rows, list) else []


def customer_report_payload(payload: dict) -> dict:
    """Counts-only customer rendering projection; never mutate a stored revision."""
    if not isinstance(payload,dict) or "staff" not in payload:
        return payload
    out=dict(payload); staff=out.pop("staff")
    if not isinstance(staff,dict):return out
    projected={}
    for key in ("on_list","present","visitors","to_confirm","stayed_late_count"):
        if key not in staff:continue
        value=staff[key]
        projected[key]=value if type(value) in (int,float) and 0<=value<float("inf") and value==int(value) else None
    if isinstance(staff.get("stayed_late"),list):projected["stayed_late_count"]=len(staff["stayed_late"])
    if isinstance(staff.get("date"),str):
        import re
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}",staff["date"]):projected["date"]=staff["date"]
    for key in ("late","left_early"):
        if key in staff:projected[key]=None
    out["staff"]=projected
    return out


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
        "incidents_total": confirmed_count(attn.get("incidents_total")),
        "critical": confirmed_count(attn.get("critical")),
        "warning": confirmed_count(attn.get("warning")),
        "opening": db.get("opening_at"),
        "closing": db.get("closing_at"),
        "coverage_pct": (round(float(ratio) * 100) if ratio is not None else None),
        "probable_visitor": confirmed_count(people.get("probable_visitor")),
        "probable_regular_staff": confirmed_count(people.get("probable_regular_staff")),
        "unclassified": confirmed_count(people.get("unclassified")),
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
    if (p.get("meta") or {}).get("site_id") is not None and block.get("site_id") != p["meta"]["site_id"]:
        return []
    rows = block.get("measurements")
    if not isinstance(rows, list):
        return []
    out=[]
    for row in rows:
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


VISIT_CATEGORIES = {"visitor":"Visitor","temporary_worker":"Temporary worker","contractor":"Contractor","recruitment":"Recruitment","other":"Other"}


def visit_register_lines(payload: dict) -> list[str]:
    """Counts-only frozen reception records; never infer attendance or unique visitors."""
    p = payload or {}
    if "visit_register" not in p:
        return []
    b = p["visit_register"]
    meta = p.get("meta") or {}
    unknown = ["Register closure was not confirmed when this report was saved. Visit counts are unknown."]
    if not isinstance(b, dict) or b.get("schema") != "visit-register-report-v1" or b.get("date") != meta.get("date") or (meta.get("site_id") is not None and b.get("site_id") != meta["site_id"]):
        return unknown
    if b.get("status") not in ("reviewed", "incomplete"):
        return unknown
    n, pending = confirmed_count(b.get("recorded_visits")), confirmed_count(b.get("open_visits"))
    cats = b.get("categories")
    if n is None or pending is None or pending > n or not isinstance(cats, dict) or set(cats) != set(VISIT_CATEGORIES):
        return unknown
    counts = {k: confirmed_count(cats[k]) for k in VISIT_CATEGORIES}
    if any(v is None for v in counts.values()) or sum(counts.values()) != n or (b["status"] == "reviewed" and pending != 0):
        return unknown
    status = "Reviewed register" if b["status"] == "reviewed" else "Incomplete register; recorded entries only"
    return [status, f"Recorded visits: {n}", f"Open visit records: {pending}",
            *[f"{label}: {counts[k]}" for k,label in VISIT_CATEGORIES.items()],
            "Register entries are not unique people, staff attendance or camera measurements."]


GOAL_NAMES = {"register_closed_days":"Register closure target","register_reviewed_days":"Reviewed register target"}


def management_goal_lines(payload: dict) -> list[str]:
    p = payload or {}
    if "management_goals" not in p:
        return []
    b, meta = p["management_goals"], p.get("meta") or {}
    unknown = ["Management goal results are not confirmed for this saved report."]
    if not isinstance(b, dict) or b.get("schema") != "management-goal-report-v1" or b.get("date") != meta.get("date") or (meta.get("site_id") is not None and b.get("site_id") != meta["site_id"]) or b.get("status") != "saved":
        return unknown
    goals = b.get("goals")
    if not isinstance(goals, list) or len(goals)>2:
        return unknown
    seen, lines = set(), []
    for g in goals:
        if not isinstance(g,dict) or not isinstance(g.get("metric"),str) or g["metric"] not in GOAL_NAMES or g["metric"] in seen:
            return unknown
        metric=g["metric"]
        period,rev,target,observed=(confirmed_count(g.get(k)) for k in ("period_days","revision","target","observed_days"))
        if period not in (1,7,30) or not rev or not target or target>period or observed is None or observed>period:
            return unknown
        seen.add(metric)
        if g.get("status")=="collecting" and g.get("actual") is None:
            lines.append(f"{GOAL_NAMES[metric]}: Collecting ({observed} of {period} scheduled days)")
            continue
        actual=confirmed_count(g.get("actual"))
        if actual is None or actual>period or observed!=period or g.get("period_end")!=b["date"] or g.get("status")!=("met" if actual>=target else "below_target"):
            return unknown
        lines.append(f"{GOAL_NAMES[metric]}: {actual} of {target} target days ({period} scheduled days) - "+("Met" if g["status"]=="met" else "Below target"))
    return lines+["Targets describe recorded register closeouts, not attendance or staff productivity."] if lines else ["No approved active management goals for this saved date."]


def staff_attendance_lines(payload: dict) -> list[str]:
    p = payload or {}
    if "staff_attendance" not in p:
        return []
    b, meta = p["staff_attendance"], p.get("meta") or {}
    unknown = ["Staff attendance records were not confirmed when this report was saved."]
    kinds={"attendance_system":"Approved attendance system","approved_manual_register":"Approved manual attendance register"}
    if not isinstance(b,dict) or b.get("schema")!="staff-attendance-report-v1" or b.get("date")!=meta.get("date") or (meta.get("site_id") is not None and b.get("site_id")!=meta["site_id"]) or not isinstance(b.get("source_kind"),str) or b["source_kind"] not in kinds:
        return unknown
    sr,rev=(confirmed_count(b.get(k)) for k in ("source_revision","revision"))
    scheduled,present,absent,unresolved=(confirmed_count(b.get(k)) for k in ("scheduled","confirmed_present","confirmed_absent","unresolved"))
    if not sr or not rev or any(v is None or v>100000 for v in (scheduled,present,absent,unresolved)):
        return unknown
    if scheduled!=present+absent+unresolved or b.get("status")!=("reconciled" if unresolved==0 else "incomplete"):
        return unknown
    return [kinds[b["source_kind"]]+" - "+("Reconciled" if unresolved==0 else "Incomplete"),
            f"Scheduled staff records: {scheduled}",f"Source-confirmed present: {present}",
            f"Source-confirmed absent: {absent}",f"Unresolved staff records: {unresolved}",
            f"Source revision {sr}; attendance revision {rev}.",
            "Source-supplied records only, not camera observations, unique visitors or staff productivity."]


def review_completeness_line(payload: dict) -> str | None:
    block = (payload or {}).get("review_completeness")
    if not isinstance(block, dict) or block.get("schema") != "review-completeness-v1":
        return None
    if block.get("status") == "provisional":
        parts=["Provisional business intelligence: available observations are incomplete; missing periods remain unknown."]
        h, saved, qualified=(confirmed_count(block.get(k)) for k in ("expected_hours","saved_hours","qualified_hours"))
        q, complete=(confirmed_count(block.get(k)) for k in ("expected_quarter_hours","complete_quarter_hours"))
        if h is not None and saved is not None and qualified is not None and 0<=qualified<=saved<=h and h>0:
            parts.append(f"{saved} of {h} operating hours have saved observations; {qualified} fully qualify.")
        if q is not None and complete is not None and 0<=complete<=q and q>0:
            parts.append(f"{complete} of {q} operating quarter-hours have complete offered observations.")
        if block.get("source_basis") == "saved_interval_hours":
            parts.append("Business measurements use saved hourly results only; later quarter-hour changes are not included.")
            if block.get("source_available") is False:
                parts.append("The saved hourly source is no longer authorized for new reporting.")
            represented=confirmed_count(block.get("saved_quarter_hours"))
            excluded=confirmed_count(block.get("other_saved_hours_excluded"))
            if h is not None and saved is not None and qualified is not None and 0<=qualified<=saved<=h and q is not None and complete is not None and represented is not None and represented==4*saved and complete<=represented<=q:
                parts.append(f"{represented} of {q} operating quarter-hours are represented in saved hourly results.")
            if h is not None and saved is not None and 0<=saved<=h and excluded is not None and 0<excluded<=h-saved:
                parts.append(f"{excluded} independently saved hours were excluded to avoid mixing reporting sources.")
            configured=block.get("configured_metrics")
            if isinstance(configured,list):
                labels=[m["label"].strip() for m in configured if isinstance(m,dict) and m.get("status")=="not_confirmed" and isinstance(m.get("label"),str) and m["label"].strip() and len(m["label"])<=200][:20]
                if labels:
                    parts.append("Configured measures not confirmed: "+"; ".join(labels)+".")
        parts.append("Monitoring coverage measures time covered, not whether business observations were completed.")
        return " ".join(parts)
    if block.get("status") == "reviewed":
        return "Business observations compiled for the operating period; sampled figures are not continuous counts."
    if block.get("status") == "not_eligible":
        return "Operating-period business figures are not confirmed for this date."
    return None


__all__ = ["headline_metrics", "frozen_measurements", "measurement_lines"]
