// One camera status for every owner page (0180). The database gives each camera a
// signal_status and each site a camera_summary; Home, Cameras, System Health and Ask WatchLog
// read only these, so their counts can never disagree with each other or with Needs attention.
//
//   working        camera connected and working
//   disconnected   a camera worked here (or the owner said one belongs here); the recorder has
//                  lost it — urgent
//   no_camera      no camera has ever worked on this recorder input — not counted as a camera
//   not_confirmed  site online, no current check from the camera
//   site_offline   the site PC is offline
//   not_monitored  the owner did not choose this camera

export const CAMERA_STATUS = {
  working: { label: "Working", tone: "ok" },
  disconnected: { label: "Camera disconnected", tone: "bad" },
  no_camera: { label: "No camera connected", tone: "unknown" },
  not_confirmed: { label: "Status not confirmed", tone: "warn" },
  site_offline: { label: "Site offline", tone: "unknown" },
  not_monitored: { label: "Not monitored", tone: "unknown" },
};

// Cameras counted in "X/Y cameras working": an empty input or an unmonitored camera is not one.
const COUNTED = new Set(["working", "disconnected", "not_confirmed", "site_offline"]);

function low(v) {
  return String(v || "").toLowerCase();
}

/** The camera's signal status; older data without signal_status is read conservatively. */
export function cameraStatus(c) {
  const s = low(c && c.signal_status);
  if (CAMERA_STATUS[s]) return s;
  if (c && c.monitor === false) return "not_monitored";
  if (c && c.stale) return "not_confirmed";
  if (c && (c.no_signal || c.video_loss)) return "disconnected";
  if (low(c && c.health_state) === "operational") return "working";
  return "not_confirmed";
}

export function cameraStatusView(c) {
  return CAMERA_STATUS[cameraStatus(c)];
}

/** Site counts: the database summary when present, else counted from the rows. */
export function cameraSummary(ctx) {
  const given = ctx && ctx.camera_summary;
  if (given && typeof given.cameras === "number") return given;
  const rows = (ctx && ctx.cameras) || [];
  const count = (s) => rows.filter((c) => cameraStatus(c) === s).length;
  return {
    site_online: Boolean(ctx && ctx.connectivity && ctx.connectivity.agent_online),
    cameras: rows.filter((c) => COUNTED.has(cameraStatus(c))).length,
    working: count("working"),
    disconnected: count("disconnected"),
    not_confirmed: count("not_confirmed"),
    unused_inputs: count("no_camera"),
    not_monitored: count("not_monitored"),
  };
}

export function isCountedCamera(c) {
  return COUNTED.has(cameraStatus(c));
}

/** "5/5" when the site is online and has cameras; otherwise null (shown as "—"). */
export function workingRatio(summary) {
  if (!summary || !summary.site_online || !summary.cameras) return null;
  return `${summary.working}/${summary.cameras}`;
}

/** Recording is a separate fact from the connection: whether the recorder is saving footage. */
export function recordingView(c) {
  const s = cameraStatus(c);
  if (s === "no_camera" || s === "not_monitored") return { label: "—", tone: "unknown" };
  if (s === "disconnected") return { label: "Not recording this camera", tone: "warn" };
  if (s === "site_offline") return { label: "Not checked", tone: "unknown" };
  switch (low(c && c.recording_state)) {
    case "recording":
    case "ok":
      return { label: "Recording confirmed", tone: "ok" };
    case "not_recording":
      return { label: "Not recording", tone: "bad" };
    case "storage_fault":
      return { label: "Storage problem", tone: "bad" };
    default:
      return { label: "Not checked yet", tone: "unknown" };
  }
}

/** What the owner can do about this camera, in their words. */
export function cameraAction(c) {
  switch (cameraStatus(c)) {
    case "disconnected":
      return "Check the camera's power and cable at the recorder.";
    case "no_camera":
      return "Switch this input off, or tell WatchLog a camera should be here.";
    case "not_confirmed":
      return "WatchLog is confirming this camera.";
    case "site_offline":
      return "Waiting for the site to reconnect.";
    default:
      return recordingView(c).tone === "bad" ? "Check the recording schedule on the recorder." : "None";
  }
}
