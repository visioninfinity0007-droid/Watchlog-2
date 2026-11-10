// 0180: one camera status for every owner page. Run: node --test tests/camera-status.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cameraAction,
  cameraStatus,
  cameraSummary,
  isCountedCamera,
  recordingView,
  workingRatio,
} from "../portal/lib/camera-status.js";

// Al-Khalid on 3 Nov: 5 working cameras, 3 recorder inputs that never had a camera.
const alKhalid = {
  connectivity: { agent_online: true },
  cameras: [
    ...["1", "2", "3", "4", "6"].map((ch) => ({ channel: ch, monitor: true, signal_status: "working", recording_state: "recording" })),
    ...["5", "7", "8"].map((ch) => ({ channel: ch, monitor: true, signal_status: "no_camera", no_signal: true })),
  ],
};

test("an input with no camera is never counted as a camera", () => {
  const s = cameraSummary(alKhalid);
  assert.equal(s.cameras, 5);
  assert.equal(s.working, 5);
  assert.equal(s.unused_inputs, 3);
  assert.equal(workingRatio(s), "5/5");
  assert.equal(alKhalid.cameras.filter(isCountedCamera).length, 5);
});

test("the database summary wins over counting rows", () => {
  const ctx = { ...alKhalid, camera_summary: { site_online: true, cameras: 5, working: 4, disconnected: 0, not_confirmed: 1, unused_inputs: 3, not_monitored: 0 } };
  assert.equal(workingRatio(cameraSummary(ctx)), "4/5");
});

test("a camera with no current check is not confirmed, never silently unhealthy", () => {
  assert.equal(cameraStatus({ monitor: true, signal_status: "not_confirmed" }), "not_confirmed");
  assert.match(cameraAction({ signal_status: "not_confirmed" }), /confirming this camera/);
});

test("a disconnected camera and an empty input read differently", () => {
  assert.equal(recordingView({ signal_status: "disconnected" }).label, "Not recording this camera");
  assert.match(cameraAction({ signal_status: "disconnected" }), /power and cable/);
  assert.equal(recordingView({ signal_status: "no_camera" }).label, "—");
  assert.match(cameraAction({ signal_status: "no_camera" }), /Switch this input off/);
});

test("recording is its own fact for a working camera", () => {
  assert.equal(recordingView({ signal_status: "working", recording_state: "recording" }).label, "Recording confirmed");
  assert.equal(recordingView({ signal_status: "working", recording_state: "not_recording" }).tone, "bad");
  assert.equal(recordingView({ signal_status: "working", recording_state: "unknown" }).label, "Not checked yet");
});

test("older data without signal_status is read conservatively", () => {
  assert.equal(cameraStatus({ monitor: false }), "not_monitored");
  assert.equal(cameraStatus({ monitor: true, stale: true, health_state: "operational" }), "not_confirmed");
  assert.equal(cameraStatus({ monitor: true, no_signal: true }), "disconnected");
  assert.equal(cameraStatus({ monitor: true, health_state: "operational" }), "working");
});

test("no site offline count shows a ratio", () => {
  assert.equal(workingRatio({ site_online: false, cameras: 5, working: 0 }), null);
  assert.equal(workingRatio({ site_online: true, cameras: 0, working: 0 }), null);
});

test("every owner page reads the shared status, not its own camera count", () => {
  for (const page of ["home/customer-workspace.js", "control-room/customer-workspace.js", "site-health/health-workspace.js", "ai/customer-workspace.js"]) {
    const src = readFileSync(new URL(`../portal/app/${page}`, import.meta.url), "utf8");
    assert.match(src, /lib\/camera-status/, page);
    assert.doesNotMatch(src, /!x\.no_signal|!c\.no_signal|label:"Cameras healthy"|label: "Cameras healthy"/, page);
    assert.doesNotMatch(src, /cannot tell which/, page);
    // Customer wording speaks in recorder terms: never pictures or images of the camera.
    assert.doesNotMatch(src, /no picture|shown a picture|sent a picture|sending a picture/i, page);
  }
});

test("empty recorder inputs count as owner actions on every page", () => {
  const read = (p) => readFileSync(new URL(`../portal/app/${p}`, import.meta.url), "utf8");
  assert.match(read("site-health/health-workspace.js"), /ownerActions=[^;]*\(online\?noSignal\.length:0\)/);
  assert.match(read("site-health/health-workspace.js"), /!noSignal\.length&&!stats\.healthUnknown&&!stats\.recordingUnknown&&<Row tone="ok"/);
  assert.match(read("control-room/customer-workspace.js"), /needsAttention = offline\.length \+ attention\.length \+ faultCameras\.length \+ \(ctx\?\.connectivity\?\.agent_online \? noSignal\.length : 0\)/);
  // Home shows a camera item's own sentence rather than a generic label.
  // (10 Nov: the rule moved into Home's describe() helper for the attention panel; same behaviour)
  assert.match(read("home/customer-workspace.js"), /item\.kind==="health"&&!\/\\\.\\s\*\$\/\.test\(s\)\?faultLabel/);
});
