"""On-demand incident footage retrieval for the WatchLog Site Agent.

No video is pulled during normal event collection. A tenant user requests one
incident clip in the portal; this worker claims the request, asks the local
recorder for a bounded time window, remuxes/transcodes it to browser-playable
MP4 on the site PC, and uploads it through a short-lived private Storage ticket.
Recorder credentials never leave the PC.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import threading
from datetime import datetime
from pathlib import Path

import requests

import watchlog_agent as core

POLL_SECONDS = 12
HTTP_TIMEOUT = (10, 90)
MAX_CLIP_BYTES = 50_000_000


class EvidenceError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.safe_message = message


def _dt(value: str) -> datetime:
    return datetime.fromisoformat(str(value).replace("Z", "+00:00"))


def _is_mp4(data: bytes) -> bool:
    return len(data) > 12 and data[4:8] == b"ftyp"


def _ffmpeg_exe() -> str:
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:  # noqa: BLE001
        raise EvidenceError(
            "ffmpeg_unavailable",
            "WatchLog could not prepare this recorder clip for browser playback.",
        ) from exc


def _run_ffmpeg(args: list[str], timeout: int = 120) -> subprocess.CompletedProcess:
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.run(
        args,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=False,
        creationflags=flags,
    )


def _to_mp4(raw: bytes, work: Path) -> Path:
    if not raw:
        raise EvidenceError("no_recording", "The recorder did not return video for this incident window.")
    if len(raw) > MAX_CLIP_BYTES:
        raise EvidenceError("clip_too_large", "The requested recorder clip exceeded the evidence size limit.")

    out = work / "incident.mp4"
    if _is_mp4(raw):
        out.write_bytes(raw)
        return out

    source = work / "incident.dav"
    source.write_bytes(raw)
    ffmpeg = _ffmpeg_exe()

    # First try a cheap container remux. Most Dahua recordings are H.264/H.265
    # and can be copied into MP4 without re-encoding, keeping CPU use low.
    remux = _run_ffmpeg([
        ffmpeg, "-y", "-loglevel", "error", "-i", str(source),
        "-map", "0:v:0", "-map", "0:a?", "-c", "copy",
        "-movflags", "+faststart", str(out),
    ])
    if remux.returncode == 0 and out.exists() and out.stat().st_size > 0:
        return out

    # Some recorder audio/container combinations cannot be remuxed. Fall back
    # to video-only H.264 so the evidence remains playable in ordinary browsers.
    out.unlink(missing_ok=True)
    transcode = _run_ffmpeg([
        ffmpeg, "-y", "-loglevel", "error", "-i", str(source),
        "-map", "0:v:0", "-an", "-c:v", "libx264", "-preset", "veryfast",
        "-crf", "24", "-movflags", "+faststart", str(out),
    ])
    if transcode.returncode != 0 or not out.exists() or out.stat().st_size <= 0:
        detail = transcode.stderr.decode("utf-8", "replace").splitlines()
        if detail:
            core.log("incident clip conversion: " + detail[-1][:180])
        raise EvidenceError(
            "clip_convert_failed",
            "WatchLog retrieved recorder footage but could not prepare it for browser playback.",
        )
    return out


def _edge_call(cfg, state: dict, payload: dict) -> dict:
    url = cfg.supabase_url.rstrip("/") + "/functions/v1/incident-clip-upload"
    headers = {
        "apikey": cfg.publishable_key,
        "Authorization": "Bearer " + cfg.publishable_key,
        "Content-Type": "application/json",
    }
    body = {
        **payload,
        "agent_id": state["agent_id"],
        "agent_key": state["agent_key"],
    }
    response = requests.post(url, json=body, headers=headers, timeout=(10, 30))
    if response.status_code >= 400:
        try:
            message = response.json().get("error", "upload service rejected the request")
        except ValueError:
            message = "upload service rejected the request"
        raise EvidenceError("upload_ticket_failed", str(message)[:180])
    return response.json()


def _upload(cfg, state: dict, request_id: str, mp4: Path, max_bytes: int) -> None:
    size = mp4.stat().st_size
    limit = min(MAX_CLIP_BYTES, int(max_bytes or MAX_CLIP_BYTES))
    if size <= 0 or size > limit:
        raise EvidenceError("clip_too_large", "The prepared incident clip exceeded the evidence size limit.")

    ticket = _edge_call(cfg, state, {"action": "ticket", "request_id": request_id})
    signed_url = str(ticket.get("signed_url") or "")
    if not signed_url:
        raise EvidenceError("upload_ticket_failed", "WatchLog could not prepare a private evidence upload.")

    with mp4.open("rb") as handle:
        response = requests.put(
            signed_url,
            data=handle,
            headers={
                "Content-Type": "video/mp4",
                "cache-control": "max-age=300",
                "x-upsert": "false",
            },
            timeout=HTTP_TIMEOUT,
        )
    if response.status_code >= 400:
        raise EvidenceError("clip_upload_failed", "The incident clip could not be uploaded to WatchLog.")

    _edge_call(cfg, state, {"action": "complete", "request_id": request_id})


def _fail(cloud, state: dict, request_id: str, error: EvidenceError) -> None:
    try:
        cloud.call(
            "wl_fail_incident_clip",
            p_agent_id=state["agent_id"],
            p_agent_key=state["agent_key"],
            p_request_id=request_id,
            p_code=error.code,
            p_message=error.safe_message,
        )
    except Exception as exc:  # noqa: BLE001
        core.log("incident clip: could not report failure: " + str(exc).splitlines()[0][:160])


def process_one(cfg, state: dict, cloud) -> bool:
    request = cloud.call(
        "wl_claim_incident_clip",
        p_agent_id=state["agent_id"],
        p_agent_key=state["agent_key"],
    )
    if not request:
        return False

    request_id = str(request["request_id"])
    channel = str(request["channel"])
    core.log(
        f"incident clip {request_id[:8]}: retrieving ch{channel} "
        f"{request.get('event_type') or 'event'} footage on request"
    )

    driver = None
    try:
        driver, info = core.open_driver(cfg)
        start, end = _dt(request["start_at"]), _dt(request["end_at"])
        raw = driver.get_clip(channel, start, end)
        if not raw:
            raise EvidenceError(
                "clip_not_supported",
                "This recorder did not provide footage through WatchLog's supported playback method.",
            )
        core.log(
            f"incident clip {request_id[:8]}: recorder returned {len(raw) // 1024} KB "
            f"from {info.vendor} {info.model or ''}".rstrip()
        )
        with tempfile.TemporaryDirectory(prefix="watchlog-clip-") as temp:
            mp4 = _to_mp4(raw, Path(temp))
            core.log(f"incident clip {request_id[:8]}: MP4 {mp4.stat().st_size // 1024} KB")
            _upload(cfg, state, request_id, mp4, int(request.get("max_bytes") or MAX_CLIP_BYTES))
        core.log(f"incident clip {request_id[:8]}: ready for portal review")
        return True
    except EvidenceError as error:
        core.log(f"incident clip {request_id[:8]}: {error.code}: {error.safe_message}")
        _fail(cloud, state, request_id, error)
    except Exception as exc:  # noqa: BLE001
        core.log(f"incident clip {request_id[:8]}: unexpected {type(exc).__name__}: {str(exc)[:160]}")
        _fail(cloud, state, request_id, EvidenceError(
            "retrieval_failed", "WatchLog could not retrieve this incident clip from the recorder."
        ))
    finally:
        if driver:
            try:
                driver.close()
            except Exception:
                pass
    return True


def worker(cfg, state: dict, cloud, stop: threading.Event) -> None:
    """Poll the authenticated clip queue without affecting normal event flow."""
    core.log("incident footage: on-demand worker ready; continuous video upload is disabled")
    while not stop.is_set():
        try:
            did_work = process_one(cfg, state, cloud)
        except (RuntimeError, requests.RequestException) as exc:
            core.log("incident footage: queue unavailable, will retry: " + str(exc).splitlines()[0][:160])
            did_work = False
        stop.wait(1 if did_work else POLL_SECONDS)
