"""WatchLog clip finisher (0187): every ready recorder clip becomes an MP4 every browser plays.

Runs on the WatchLog server next to the database. Polls wl_clip_finisher_next(), reads the clip
the site's Agent uploaded (incident_clip_chunks), and:
  * re-encodes H.265 / DAV / anything that is not H.264 to H.264 MP4 (faststart, no audio
    re-encode beyond AAC), so the portal can play it in any browser;
  * keeps up to MAX_FRAMES evenly spaced JPEG frames (960 px wide) for the reviewer;
then saves both in one transaction with wl_clip_finisher_save(). A clip that cannot be finished
is marked failed and stays downloadable as the recorder sent it.
The Agent on the customer's PC is untouched: it still copies the recorder's video unchanged.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import psycopg

DATABASE_URL = os.environ["DATABASE_URL"]
POLL_SECONDS = float(os.environ.get("POLL_SECONDS", "10"))
MAX_FRAMES = int(os.environ.get("MAX_FRAMES", "12"))
FRAME_EVERY_S = float(os.environ.get("FRAME_EVERY_S", "3"))
CHUNK_BYTES = 512 * 1024
MAX_BYTES = 32 * 1024 * 1024
FFMPEG_TIMEOUT_S = 300


def log(msg: str) -> None:
    print(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), msg, flush=True)


def probe(path: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                          "-show_entries", "stream=codec_name:format=duration", "-of", "json", str(path)],
                         capture_output=True, text=True, timeout=60, check=False)
    data = json.loads(out.stdout or "{}")
    streams = data.get("streams") or [{}]
    return {"codec": (streams[0].get("codec_name") or "").lower(),
            "duration": float((data.get("format") or {}).get("duration") or 0)}


def ffmpeg(*args: str) -> None:
    done = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", *args],
                          capture_output=True, text=True, timeout=FFMPEG_TIMEOUT_S, check=False)
    if done.returncode != 0:
        raise RuntimeError((done.stderr or "ffmpeg failed").strip().splitlines()[-1][:250])


def finish(src: Path, work: Path) -> tuple[bytes | None, str, list[tuple[int, bytes]]]:
    """(H.264 MP4 bytes or None when already H.264 MP4, codec of the result, [(offset_ms, jpeg)])."""
    info = probe(src)
    if not info["codec"]:
        raise RuntimeError("no video stream")
    video = src
    new_bytes = None
    if info["codec"] != "h264" or src.suffix != ".mp4":
        out = work / "h264.mp4"
        for audio in (["-c:a", "aac", "-b:a", "64k"], ["-an"]):
            try:
                ffmpeg("-i", str(src), "-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast",
                       "-crf", "26", "-pix_fmt", "yuv420p", "-vf", "scale='min(1920,iw)':-2", *audio,
                       "-movflags", "+faststart", str(out))
                break
            except RuntimeError:
                if audio == ["-an"]:
                    raise
        new_bytes = out.read_bytes()
        if not 0 < len(new_bytes) <= MAX_BYTES:
            raise RuntimeError(f"re-encoded clip is {len(new_bytes)} bytes")
        video = out
    duration = probe(video)["duration"] or info["duration"]
    count = max(1, min(MAX_FRAMES, int(duration // FRAME_EVERY_S) + 1)) if duration else 1
    step = duration / count if duration else 0
    frames: list[tuple[int, bytes]] = []
    for i in range(count):
        at = round(step * i + step / 2, 2) if duration else 0
        jpg = work / f"f{i:02d}.jpg"
        try:
            ffmpeg("-ss", str(at), "-i", str(video), "-frames:v", "1", "-vf", "scale='min(960,iw)':-2",
                   "-q:v", "4", str(jpg))
        except RuntimeError:
            continue
        if jpg.exists() and 0 < jpg.stat().st_size <= 3 * 1024 * 1024:
            frames.append((int(at * 1000), jpg.read_bytes()))
    return new_bytes, "h264", frames


def run_once(conn: psycopg.Connection) -> bool:
    with conn.transaction():
        job = conn.execute("select public.wl_clip_finisher_next()").fetchone()[0]
    if not job:
        return False
    rid = job["request_id"]
    try:
        data = b"".join(r[0] for r in conn.execute(
            "select data from public.incident_clip_chunks where request_id=%s order by sequence_no", (rid,)))
        if not data or (job.get("sha256") and hashlib.sha256(data).hexdigest() != job["sha256"]):
            raise RuntimeError("clip data incomplete")
        suffix = ".mp4" if job.get("content_type") == "video/mp4" else ".dav"
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            src = work / ("src" + suffix)
            src.write_bytes(data)
            new_bytes, codec, frames = finish(src, work)
        chunks = ([new_bytes[i:i + CHUNK_BYTES] for i in range(0, len(new_bytes), CHUNK_BYTES)]
                  if new_bytes else None)
        sha = hashlib.sha256(new_bytes).hexdigest() if new_bytes else None
        with conn.transaction():
            res = conn.execute("select public.wl_clip_finisher_save(%s,%s,%s,%s,%s,%s,%s)",
                               (rid, job.get("sha256"), chunks, sha, codec,
                                [f[1] for f in frames], [f[0] for f in frames])).fetchone()[0]
        log(f"clip {str(rid)[:8]}: {res} ({len(data) // 1024} KB in"
            + (f", {len(new_bytes) // 1024} KB out" if new_bytes else ", kept") + ")")
    except Exception as error:  # noqa: BLE001 — a clip that cannot be finished stays as sent
        with conn.transaction():
            conn.execute("select public.wl_clip_finisher_fail(%s,%s)", (rid, f"{type(error).__name__}: {error}"))
        log(f"clip {str(rid)[:8]}: failed: {type(error).__name__}: {str(error)[:200]}")
    return True


def main() -> int:
    log("clip finisher started")
    while True:
        try:
            with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
                while True:
                    if not run_once(conn):
                        time.sleep(POLL_SECONDS)
        except psycopg.OperationalError as error:
            log(f"database unavailable: {str(error).splitlines()[0][:200]}")
            time.sleep(30)


if __name__ == "__main__":
    sys.exit(main())
