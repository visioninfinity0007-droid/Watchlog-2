# WatchLog clip finisher (0187)

Server worker that finishes every ready recorder clip:

- re-encodes H.265, DAV or anything that is not H.264 to **H.264 MP4**, so the portal plays it in
  any browser (both field recorders record H.265, which the Agent copies unchanged);
- keeps up to 12 evenly spaced frames (960 px JPEG) for the review connector's `get_clip_frames`.

It reads and writes only through `wl_clip_finisher_next / _save / _fail` and the clip's own
chunks. A clip that cannot be finished is marked `finish_state = 'failed'` and stays downloadable
as the recorder sent it. The Agent on the customer's PC is unchanged.

## Deploy (WatchLog server)

```
/opt/watchlog-local/clip-finisher/
  docker-compose.yml          (this folder's file)
  app/                        (Dockerfile, requirements.txt, finisher.py)
  secrets/finisher.env        DATABASE_URL=postgresql://<user>:<password>@watchlog-local-db:5432/postgres
```

`docker compose up -d --build`; `docker logs -f watchlog-clip-finisher` shows one line per clip.
