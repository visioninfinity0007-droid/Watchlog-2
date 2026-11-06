# WatchLog people worker (People module, 0211)

Server worker for identifying people, attendance, headcount and productivity
(docs/design/2026-11-06-sharper-views-and-known-people.md, Part B).

- **Enrolment photos:** finds the one clear face and stores its face template (128 numbers).
- **Camera views** from sites with the People module on: finds faces at least `min_face_px` wide,
  compares each with **that tenant's** enrolled people and today's visitors, and saves face sightings:
  `match` (named), `possible` (the owner confirms on the People page) or `visitor` (anonymous; the
  visitor's template is kept for the day only, `wl_people_purge_visitors`).
- Models (OpenCV Zoo, pinned by SHA-256 in the Dockerfile): YuNet face detector (MIT), SFace face
  templates (Apache-2.0). CPU only. ChatGPT is never used to identify anyone.

It reads and writes only through `wl_people_worker_jobs / _templates / _save_photo / _save_view`,
as `service_role`.

## Deploy (WatchLog server)

```
/opt/watchlog-local/people-worker/
  docker-compose.yml          (this folder's file)
  app/                        (Dockerfile, requirements.txt, people_logic.py, people_worker.py)
  secrets/people.env          DATABASE_URL for the local database (host watchlog-local-db, port 5432)
```

`docker compose up -d --build`; `docker logs -f watchlog-people-worker` shows one line per pass with work.

Nothing happens until an owner turns the People module on for a site (People page, with the
entrance-signage confirmation) and adds people with recorded consent.
