# Harness Compliance Audit: Eden College / Eden College (2026-11-20)

Internal only. Checked against the `skills/tenant-intelligence-setup.md` completion gate and the school
site type, using production data. One daytime view per camera (20 Nov, 11:36-11:41) was viewed by the
operator to name the cameras; the site allows external image review.

| Gate / rule | Status | Evidence |
|---|---|---|
| Git and DB agree on site type, hours, days, report profile | ✅ | school (sites.site_type school_campus), 07:15-18:00, Mon-Sat, `school_ops_v1` |
| Reporting tree + visual method exist | ✅ | `reporting/` from the template |
| Canonical physical cameras only | ✅ | 32 rows = 32 recorder channels; names match `camera_layout` |
| Mapping confirmed before role conclusions | ⚠️ | Names set from one daytime view each; not yet confirmed by the school |
| Working-day evidence exists | ✅ | ~10,000 camera views and ~1,600 recorder alerts a day since 18 Nov |
| Recorder produces person events | ❌ | Motion only; counts come from the hourly review on the Building Entrance (ch24) |
| Dark cameras | ❌ | Camera 25 and Camera 27 show no view |
| Face recognition usable | ⚠️ | People module on, signage confirmed, nobody enrolled yet; views ~6-7 KB (too small for faces) until sharp views are on |

## Applied on 20 Nov 2026 (backup: /opt/watchlog-local/backups/pre-eden-setup-20261120T065448Z)

1. Camera names and purposes for all 32 channels (as the owner, via `wl_ai_setup_camera`).
2. sites.site_type `school_campus`, site name `Eden College`.
3. Entrance cameras ch17, ch23, ch24; reception ch4, ch10; management ch9, ch11.
4. Review counting metrics `people_entered` / `people_left` on Building Entrance (ch24).
5. Site Control `probe_view_quality` with apply=true (sharp alarm views when proven).

## Still needed

1. School confirms camera names; fixes or switches off Camera 25 and Camera 27.
2. Staff enrolment through People invites (consent recorded by the owner). Students only with recorded
   parental consent.
3. Business-context type `school` once migration 0235 is deployed.
