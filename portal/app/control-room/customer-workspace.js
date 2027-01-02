"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, say } from "../../lib/supabase";
import { cameraAction, cameraStatus, cameraStatusView, cameraSummary, isCountedCamera, recordingView as cameraRecordingView } from "../../lib/camera-status";
import { requireTenant } from "../shell";
import Inventory from "./inventory";
import { rememberSite, selectedSiteId, withSite } from "../site-context";
import {
  OwnerPage,
  SiteSelect,
  Lead,
  Section,
  Status,
  Ledger,
  RailSection,
  Stat,
  Figure,
  Summary,
  Empty,
  Loading,
  Notice,
  AskLinks,
  ratioPct,
} from "../owner/ui";
import styles from "./cameras.module.css";
import { currentRecorderRows, recorderImpact, recorderSummaryFrom } from "../site-health/recorder-impact";
import { ZoomImage } from "../owner/evidence";

function human(v) {
  return String(v || "Not verified")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}


function ago(ts) {
  if (!ts) return "No recent preview";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(ts)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function when(ts, timeZone) {
  if (!ts) return "";
  try {
    return (
      new Intl.DateTimeFormat("en-PK", {
        timeZone: timeZone || "Asia/Karachi",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(new Date(ts)) + " · site time"
    );
  } catch {
    return String(ts);
  }
}

function sameCapture(a, b) {
  if (!a || !b) return false;
  const left = Date.parse(a);
  const right = Date.parse(b);
  return Number.isFinite(left) && Number.isFinite(right) && left === right;
}

// One overall state per camera: a confirmed fault outranks attention, attention outranks
// "not verified", and only a camera that is both healthy and confirmed recording reads as ok.
// 0180: the camera's state comes from its connection status (one rule for every page).
function cameraTone(c) {
  const status = cameraStatus(c);
  if (status === "disconnected") return "bad";
  if (status === "not_confirmed") return "warn";
  if (status !== "working") return "unknown";
  const recording = cameraRecordingView(c).tone;
  if (recording === "bad" || recording === "warn") return "warn";
  return recording === "ok" ? "ok" : "unknown";
}
const toneRank = { bad: 0, warn: 1, unknown: 2, ok: 3 };

function cameraName(c) {
  return c.name || `Camera ${c.channel}`;
}

function recorderView(row) {
  const state = String(row?.state || "unknown").toLowerCase();
  const issue = String(row?.issue || "").toLowerCase();
  if (state === "healthy") return { label: "Available", tone: "ok" };
  if (state === "offline") return { label: "Unavailable", tone: "bad" };
  if (state === "attention" && issue === "storage") return { label: "Storage needs attention", tone: "warn" };
  if (state === "attention" && issue === "sign_in") return { label: "Sign-in needs attention", tone: "warn" };
  if (state === "attention") return { label: "Needs attention", tone: "warn" };
  return { label: "Not verified", tone: "unknown" };
}

export default function CustomerCameraView() {
  const [email, setEmail] = useState("");
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState("");
  const [ctx, setCtx] = useState(null);
  const [recorderSummary, setRecorderSummary] = useState(null);
  const [restaurantConfig, setRestaurantConfig] = useState(null);
  const [shots, setShots] = useState({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const shotsRef = useRef({});
  const refreshTimers = useRef(new Map());

  useEffect(() => {
    shotsRef.current = shots;
  }, [shots]);

  useEffect(() => {
    return () => {
      for (const timer of refreshTimers.current.values()) {
        window.clearTimeout(timer);
      }
      refreshTimers.current.clear();
    };
  }, []);

  const [resolved,setResolved]=useState(false);
  const active=useRef("");
  useEffect(() => {
    let live=true;
    (async () => {
      try {
        const g=await requireTenant();
        if(!live||!g)return;
        setEmail(g.session.user.email||"");
        const r=await supabase().rpc("wl_sites");
        if(!live)return;
        if(r.error||!Array.isArray(r.data))throw Error("Could not load your sites.");
        const list=r.data, requested=new URLSearchParams(location.search).get("site");
        setSites(list);
        const site=requested?list.find(x=>x.id===requested):list.find(x=>x.id===selectedSiteId())||list[0];
        if(!site){if(requested)throw Error("This site is unavailable. Choose an assigned site.");return}
        active.current=site.id;
        setSiteId(site.id);rememberSite(site.id,site.name||"");
      } catch(e){if(live)setError(say(e))}
      finally{if(live)setResolved(true)}
    })();
    return ()=>{live=false;active.current=""};
  }, []);

  useEffect(() => {
    if (!siteId) return;
    let live = true;
    setCtx(null);
    setRecorderSummary(null);
    setShots({});
    shotsRef.current = {};
    (async () => {
      const sb = supabase();
      const [contextResult, restaurantResult, recorderResult] = await Promise.all([
        sb.rpc("wl_ai_context", { p_site_id: siteId }),
        sb.rpc("wl_restaurant_site_config", { p_site_id: siteId }),
        sb.rpc("wl_my_site_recorders", { p_site_id: siteId }),
      ]);
      if (!live) return;
      const value=contextResult.data;
      if (contextResult.error || !Array.isArray(value?.cameras) ||
          (value.site?.id && value.site.id!==siteId) ||
          (recorderResult.data?.site_id && recorderResult.data.site_id!==siteId) ||
          value.cameras.some(c=>!c?.id||(c.site_id&&c.site_id!==siteId))) {
        setError("Camera details could not be confirmed for this site.");
        return;
      }
      setCtx(contextResult.data || null);
      setRecorderSummary(recorderSummaryFrom(recorderResult, contextResult.data));
      setRestaurantConfig(
        !restaurantResult.error && restaurantResult.data?.enabled === true && (!restaurantResult.data.site_id||restaurantResult.data.site_id===siteId)
          ? restaurantResult.data
          : null,
      );
      setError("");
    })().catch(()=>{if(live)setError("Unable to check cameras. Try again.")});
    return () => {
      live = false;
    };
  }, [siteId]);

  function chooseSite(id) {
    if(!sites.some(x=>x.id===id)||id===siteId)return;
    active.current=id;
    for(const timer of refreshTimers.current.values())window.clearTimeout(timer);
    refreshTimers.current.clear();
    setBusy("");setError("");setCtx(null);setRecorderSummary(null);setRestaurantConfig(null);
    setShots({});shotsRef.current={};
    setSiteId(id);
    rememberSite(id, sites.find((x) => String(x.id) === String(id))?.name || "");
    history.replaceState(null, "", "/control-room/?site=" + encodeURIComponent(id));
  }

  const site = sites.find((s) => s.id === siteId);
  const tz = site?.timezone;
  const faults = ctx?.faults || [];
  const cameras = useMemo(
    () =>
      [...(ctx?.cameras || [])]
        .filter((c) => c.monitor)
        .sort(
          (a, b) =>
            toneRank[cameraTone(a)] - toneRank[cameraTone(b)] ||
            (a.channel || 0) - (b.channel || 0),
        ),
    [ctx],
  );
  const cameraIds = useMemo(() => cameras.map((c) => c.id), [cameras]);
  // While the site connection is lost a recorder state is last known, never current.
  const recorderRows = currentRecorderRows(recorderSummary?.recorders || [], Boolean(ctx?.connectivity?.agent_online));
  const multiRecorder = recorderRows.length > 1;
  const recorderById = useMemo(
    () => new Map(recorderRows.map((row) => [String(row.id), row])),
    [recorderSummary],
  );
  const recorderByCamera = useMemo(() => {
    const map = new Map();
    for (const row of recorderRows) {
      for (const cameraId of row.camera_ids || []) {
        map.set(String(cameraId), String(row.id));
      }
    }
    return map;
  }, [recorderSummary]);
  // Recorder root cause with the System Health rules (MNVR-068): only a recorder issue that stops
  // WatchLog observing its cameras outranks camera faults, and the affected cameras are the ones the
  // root cause explains, never every camera behind a recorder with a storage issue.
  const impact = recorderImpact({ cams: cameras, faults, recorderRows });
  const recorderIssues = impact.recorderIssues;
  const recorderHealthy = recorderRows.filter(
    (row) => String(row.state || "").toLowerCase() === "healthy",
  ).length;

  const loadShot = useCallback(async (cameraId) => {
    if (!cameraIds.includes(cameraId)||active.current!==siteId) return false;
    let r;
    try{r=await supabase().rpc("wl_camera_config_snapshot",{p_camera_id:cameraId})}
    catch{r={error:true}}
    if(active.current!==siteId)return false;
    if (r.error||(r.data?.camera_id&&r.data.camera_id!==cameraId)||(r.data?.image_b64&&r.data.camera_id!==cameraId)) {
      setShots(current=>({...current,[cameraId]:{failed:true}}));
      setBusy(current=>current===cameraId?"":current);
      setError("A camera view could not be verified. Retry to reload saved views.");
      return false;
    }

    const next = r.data?.image_b64
      ? {
          image: `data:${r.data.content_type || "image/jpeg"};base64,${r.data.image_b64}`,
          captured: r.data.captured_at || null,
        }
      : false;

    setShots((current) => ({ ...current, [cameraId]: next }));
    setBusy((current) => (current === cameraId ? "" : current));

    const timer = refreshTimers.current.get(cameraId);
    if (timer) {
      window.clearTimeout(timer);
      refreshTimers.current.delete(cameraId);
    }
    return true;
  }, [siteId,cameraIds]);

  useEffect(() => {
    let live = true;
    (async () => {
      for (const cameraId of cameraIds) {
        if (!live) return;
        if (shotsRef.current[cameraId] !== undefined) continue;
        await loadShot(cameraId);
      }
    })();
    return () => {
      live = false;
    };
  }, [cameraIds, loadShot]);

  const reconcileSignals = useCallback(
    async (targetSiteId) => {
      if (!targetSiteId || cameraIds.length === 0) return;
      const cameraSet = new Set(cameraIds);
      const { data: signals, error: signalError } = await supabase()
        .from("camera_snapshot_signals")
        .select("camera_id,captured_at")
        .eq("site_id", targetSiteId);

      // The initial RPC load still works if Realtime is temporarily unavailable
      // or if the database migration has not reached this environment yet.
      if (signalError) return;

      const refreshes = [];
      for (const signal of signals || []) {
        if (!cameraSet.has(signal.camera_id)) continue;
        const current = shotsRef.current[signal.camera_id];
        if (
          current === undefined ||
          current === false ||
          !sameCapture(current?.captured, signal.captured_at)
        ) {
          refreshes.push(loadShot(signal.camera_id));
        }
      }
      await Promise.all(refreshes);
    },
    [cameraIds, loadShot],
  );

  useEffect(() => {
    if (!siteId || cameraIds.length === 0) return;

    const sb = supabase();
    let live = true;
    const channel = sb
      .channel(`camera-snapshot-signals:${siteId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "camera_snapshot_signals",
          filter: `site_id=eq.${siteId}`,
        },
        (payload) => {
          if (!live) return;
          const row = payload.new || {};
          if (row.camera_id && cameraIds.includes(row.camera_id)) {
            void loadShot(row.camera_id);
          }
        },
      )
      .subscribe((status) => {
        if (live && status === "SUBSCRIBED") {
          void reconcileSignals(siteId);
        }
      });

    const reconcile = () => {
      if (live) void reconcileSignals(siteId);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") reconcile();
    };

    window.addEventListener("focus", reconcile);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      live = false;
      window.removeEventListener("focus", reconcile);
      document.removeEventListener("visibilitychange", onVisibility);
      void sb.removeChannel(channel);
    };
  }, [cameraIds, loadShot, reconcileSignals, siteId]);

  async function refresh(c) {
    if(busy||!ctx?.permissions?.approve||active.current!==siteId||!cameraIds.includes(c.id))return;
    setBusy(c.id);
    setError("");
    let r;
    try{r=await supabase().rpc("wl_request_config_snapshot",{p_camera_id:c.id})}
    catch{r={error:true}}
    if(active.current!==siteId)return;
    if (r.error||!r.data?.request_id||r.data.status!=="pending") {
      setBusy("");
      setError("Camera refresh request unconfirmed. Check the latest saved view.");
      return;
    }

    const previous = refreshTimers.current.get(c.id);
    if (previous) window.clearTimeout(previous);

    // Realtime normally resolves this as soon as the site connection uploads the new
    // preview. This bounded fallback reconciles once in case that event was
    // missed during a network transition.
    const timer = window.setTimeout(() => {
      refreshTimers.current.delete(c.id);
      void loadShot(c.id);
      setBusy((current) => (current === c.id ? "" : current));
    }, 15000);
    refreshTimers.current.set(c.id, timer);
  }

  // 0180: recorder inputs that never had a camera are listed, never counted as cameras.
  const camSummary = cameraSummary(ctx);
  const noSignal = cameras.filter((c) => cameraStatus(c) === "no_camera");
  const withVideo = cameras.filter(isCountedCamera);
  const recording = withVideo.filter((c) => cameraRecordingView(c).tone === "ok").length;
  const healthy = camSummary.working;
  const offline = cameras.filter((c) => cameraTone(c) === "bad");
  const attention = cameras.filter((c) => cameraTone(c) === "warn");
  const unverified = withVideo.filter((c) => cameraTone(c) === "unknown");
  // A camera fault (for example the recorder reporting a blocked or dark view) needs attention even
  // while the camera still sends video, so it is counted once with the cameras above.
  const flagged = new Set([...offline, ...attention].map((c) => String(c.id)));
  const faultCameras = [...new Map(faults.filter((f) => f?.camera_id && !flagged.has(String(f.camera_id)))
    .map((f) => [String(f.camera_id), { id: f.camera_id, name: f.camera }])).values()];
  const needsAttention = offline.length + attention.length + faultCameras.length + (ctx?.connectivity?.agent_online ? noSignal.length : 0);
  const connected = Boolean(ctx?.connectivity?.agent_online);
  const seen = Boolean(ctx?.connectivity?.last_seen);
  const coverage = ratioPct(ctx?.coverage?.coverage_ratio);

  const roleByCamera = useMemo(() => {
    const map = new Map();
    for (const row of restaurantConfig?.cameras || []) {
      map.set(String(row.camera_id), row.role || "");
    }
    return map;
  }, [restaurantConfig]);

  const cameraGroups = useMemo(() => {
    if (multiRecorder) {
      const groups = recorderRows.map((row) => {
        const view = recorderView(row);
        return {
          key: "recorder-" + row.id,
          label: row.name,
          description: view.label,
          recorder: row,
          cameras: cameras.filter((camera) =>
            String(camera.recorder_id || recorderByCamera.get(String(camera.id)) || "") === String(row.id)
          ),
        };
      }).filter((group) => group.cameras.length);
      const assigned = new Set(groups.flatMap((group) => group.cameras.map((camera) => String(camera.id))));
      const unassigned = cameras.filter((camera) => !assigned.has(String(camera.id)));
      if (unassigned.length) {
        groups.push({
          key: "recorder-unverified",
          label: "Recorder not verified",
          description: "WatchLog has not verified which recorder these cameras belong to.",
          cameras: unassigned,
        });
      }
      return groups;
    }
    if (!restaurantConfig) {
      return [{ key: "all", label: "Monitored cameras", description: "", cameras }];
    }
    const defs = [
      { key: "dining", label: "Customer areas", description: "Dining-floor views for diner and table activity.", roles: new Set(["dining_floor"]) },
      { key: "operations", label: "Service operations", description: "Kitchen, service handoff, cash-counter and service-access views.", roles: new Set(["kitchen","service_handoff","cash_counter","service_access"]) },
      { key: "security", label: "Management & security", description: "Office and management views for security context.", roles: new Set(["office_security"]) },
      { key: "other", label: "Other cameras", description: "Cameras without a restaurant area.", roles: new Set([]) },
    ];
    const groups = defs.map((d) => ({ ...d, cameras: [] }));
    for (const camera of cameras) {
      const role = roleByCamera.get(String(camera.id)) || "";
      let target = groups.find((g) => g.roles.has(role));
      if (!target) target = groups[groups.length - 1];
      target.cameras.push(camera);
    }
    return groups.filter((g) => g.cameras.length);
  }, [cameras, restaurantConfig, roleByCamera, multiRecorder, recorderSummary]);

  const healthHref = withSite("/site-health/", siteId);
  const names = (list) =>
    list.slice(0, 3).map(cameraName).join(" · ") +
    (list.length > 3 ? ` and ${list.length - 3} more` : "");

  // One conclusion, driven only by governed camera and connection state.
  // A storage issue (non-blocking) is mentioned alongside camera faults, never instead of them.
  const storageNote = recorderIssues.length && !impact.blockingIssues.length
    ? ` · Storage needs attention on ${recorderIssues.map((row) => row.name || "the recorder").join(", ")}`
    : "";
  let lead = null;
  if (ctx && cameras.length) {
    if (!connected && !seen) {
      lead = { tone: "unknown", title: "This site has not connected yet", body: "Camera states appear once the site connection is online.", action: <a className="ow-btn" href={withSite("/setup/", siteId)}>Continue setup</a> };
    } else if (!connected) {
      lead = { tone: "bad", title: "Site connection lost · camera states may be out of date", body: "Recent views and events may be missing until the site reconnects.", action: <a className="ow-btn" href={healthHref}>Check monitoring</a> };
    } else if (impact.blockingIssues.length) {
      const affected = impact.recorderIssueCameraIds.size;
      const unavailable = recorderIssues.filter((row) => String(row.state || "").toLowerCase() === "offline").length;
      // Offline cameras the failing recorder does not explain (behind another recorder) stay named.
      const elsewhere = offline.filter((c) => !impact.recorderFor(c));
      lead = {
        tone: unavailable || elsewhere.length ? "bad" : "warn",
        title: `${recorderIssues.length} recorder${recorderIssues.length === 1 ? " needs" : "s need"} attention`,
        body: [
          affected ? `${affected} camera${affected === 1 ? " is" : "s are"} affected.` : "",
          elsewhere.length ? `Also offline: ${names(elsewhere)}.` : "",
          "Open System Health for the recorder-level cause.",
        ].filter(Boolean).join(" "),
        action: <a className="ow-btn" href={healthHref}>Check monitoring</a>,
      };
    } else if (offline.length) {
      lead = { tone: "bad", title: `${offline.length} camera${offline.length === 1 ? " is" : "s are"} offline · evidence may be missing`, body: names(offline) + storageNote, action: <a className="ow-btn" href={healthHref}>Check monitoring</a> };
    } else if (noSignal.length && !attention.length) {
      lead = { tone: "unknown", title: `${noSignal.length} recorder input${noSignal.length === 1 ? " has" : "s have"} no camera connected`, body: `The recorder shows no camera on ${names(noSignal)}. All ${healthy} of ${withVideo.length} cameras are working. Switch an empty input off, or tell WatchLog a camera should be there.`, action: <a className="ow-btn" href={healthHref}>Review inputs</a> };
    } else if (attention.length || faults.length) {
      const n = attention.length || faultCameras.length || faults.length;
      const blocked = faultCameras.length && faults.every((f) => String(f?.reason || "").toLowerCase() === "tamper");
      lead = { tone: "warn", title: `${n} camera${n === 1 ? " needs" : "s need"} attention`, body: (attention.length ? names(attention) : faultCameras.length ? names(faultCameras) + (blocked ? ": the recorder reports the view is blocked or too dark (at night, usually not enough light)." : ".") : "Open System Health for the affected cameras.") + storageNote, action: <a className="ow-btn" href={healthHref}>Check monitoring</a> };
    } else if (recorderIssues.length) {
      // Only non-blocking (storage) recorder issues remain: WatchLog still observes the cameras.
      const affected = impact.recorderIssueCameraIds.size;
      lead = {
        tone: "warn",
        title: `${recorderIssues.length} recorder${recorderIssues.length === 1 ? " needs" : "s need"} attention`,
        body: (affected ? `${affected} camera${affected === 1 ? " is" : "s are"} affected.` : "WatchLog is still observing the cameras.") + " Open System Health for the recorder-level cause.",
        action: <a className="ow-btn" href={healthHref}>Check monitoring</a>,
      };
    } else if (unverified.length) {
      lead = { tone: "unknown", title: `${healthy} of ${withVideo.length} cameras confirmed healthy`, body: `Recording confirmed on ${recording} of ${withVideo.length}. Anything WatchLog cannot verify stays marked Not verified.` };
    } else {
      lead = { tone: "ok", title: `All ${withVideo.length} cameras healthy · recording confirmed`, body: coverage === null ? "Monitoring coverage for today is not verified yet." : `Monitoring ${coverage}% verified today.` };
    }
  }

  const rail = ctx ? (
    <>
      <RailSection label="Monitoring coverage" action={<a href={healthHref}>Health</a>}>
        {coverage === null ? <Figure value="—" unit="not verified yet" /> : <Figure value={coverage + "%"} unit="verified today" />}
        <div style={{ marginTop: 10 }}>
          <Ledger ratio={coverage === null ? null : coverage / 100} classes={ctx?.coverage?.classes} />
        </div>
        <div style={{ marginTop: 8 }}>
          <Stat label="Site connection" value={<Status tone={connected ? "ok" : seen ? "bad" : "unknown"}>{connected ? "Connected" : seen ? "Disconnected" : "Not connected yet"}</Status>} />
        </div>
      </RailSection>
      <RailSection label="Cameras">
        {recorderRows.length ? <Stat
          label={multiRecorder ? "Recorders available" : "Recorder"}
          value={multiRecorder
            ? `${recorderHealthy} of ${recorderRows.length}`
            : <Status tone={recorderView(recorderRows[0]).tone}>{recorderView(recorderRows[0]).label}</Status>}
        /> : null}
        <Stat label="Monitored" value={String(withVideo.length)} note={noSignal.length ? `+ ${noSignal.length} empty input${noSignal.length === 1 ? "" : "s"}` : null} />
        <Stat label="Working" value={withVideo.length && connected ? `${healthy} of ${withVideo.length}` : null} />
        <Stat label="Needs attention" value={String(needsAttention)} />
        <Stat label="Not verified" note="health or recording" value={String(unverified.length)} muted={!unverified.length} />
        <Stat label="Recording confirmed" value={withVideo.length && connected ? `${recording} of ${withVideo.length}` : null} />
      </RailSection>
      <RailSection label="More">
        <a className="ow-rail-link" href={withSite("/archive/", siteId)}><span>Saved video</span><i>Open</i></a>
      </RailSection>
      <RailSection label="Ask WatchLog">
        <AskLinks siteId={siteId} prompts={["Are all my cameras recording right now?", "Which cameras need attention, and why?", "What did the cameras show most recently?"]} />
      </RailSection>
    </>
  ) : null;

  const summary = ctx && cameras.length ? (
    <Summary items={[
      ...(multiRecorder ? [{ value: `${recorderHealthy}/${recorderRows.length}`, label: "Recorders available", muted: recorderHealthy !== recorderRows.length }] : []),
      { value: connected ? `${healthy}/${withVideo.length}` : "—", label: "Monitored cameras working", muted: !connected },
      { value: String(needsAttention), label: "Need attention" },
      { value: coverage === null ? "Not verified" : coverage + "%", label: "Coverage today", muted: coverage === null, ledger: coverage === null ? null : coverage / 100 },
    ]} />
  ) : null;

  function renderCamera(c) {
    const shot = shots[c.id];
    const health = cameraStatusView(c);
    const recordingState = cameraRecordingView(c);
    const role = roleByCamera.get(String(c.id));
    const named = v => v && String(v).toLowerCase() !== "custom";
    const purpose = named(role) ? human(role) : named(c.purpose) ? human(c.purpose) : "Purpose not set";
    return (
      <article className={styles.cam} key={c.id} aria-label={cameraName(c)}>
        <i className={`${styles.tick} ${styles[cameraTone(c)] || ""}`} aria-hidden="true" />
        <div className={`${styles.thumb} ${shot?.image ? "" : styles.none}`}>
          {shot?.image ? (
            <ZoomImage
              src={shot.image}
              alt={`Recent view from ${c.name || `camera ${c.channel}`}`}
              caption={cameraName(c)}
            />
          ) : (
            <span>
              {shot === undefined
                ? "Loading recent view…"
                : shot?.failed?"View unavailable":"No recent view"}
            </span>
          )}
        </div>
        <div className={styles.main}>
          <h3>{cameraName(c)}</h3>
          <p className={`${styles.purpose} ${named(role) || named(c.purpose) ? "" : styles.unset}`}>{purpose}</p>
          <div className={styles.states}>
            <Status tone={health.tone}>{health.label}</Status>
            <Status tone={recordingState.tone}>{recordingState.label}</Status>
          </div>
          {cameraStatus(c) === "no_camera" ? (
            <p className={styles.evidence}><span>{cameraAction(c)}</span></p>
          ) : <>
          <div className="ow-row-meta">
            <span title={shot?.captured ? when(shot.captured, tz) : undefined}>
              {shot?.captured
                ? `Recent view ${ago(shot.captured)}`
                : "No recent view"}
            </span>
          </div>
          </>}
        </div>
        {cameraStatus(c) === "no_camera" ? null : <div className={styles.act}>
          <button
            type="button"
            className="ow-btn small quiet"
            aria-busy={busy === c.id}
            disabled={!!busy||!ctx?.permissions?.approve}
            onClick={() => refresh(c)}
          >
            {!ctx?.permissions?.approve?"Owner or admin can refresh":busy === c.id ? "Refreshing…" : "Refresh view"}
          </button>
        </div>}
      </article>
    );
  }

  return (
    <OwnerPage
      active="Control Room"
      email={email}
      siteId={siteId}
      kicker={["Cameras & Evidence", tz ? "Site time " + tz.replace(/^.*\//, "").replace(/_/g, " ") : null]}
      title={`Cameras & evidence at ${site?.name || "this site"}`}
      actions={
        <>
          <SiteSelect sites={sites} value={siteId} onChange={chooseSite} />
          {ctx&&<a className="ow-btn quiet" href={withSite("/analytics/cameras/",siteId)}>Camera plan (managers)</a>}
          {ctx&&<a className="ow-btn quiet" href={withSite("/archive/", siteId)}>Saved video</a>}
        </>
      }
      rail={rail}
      summary={summary}
    >
      {error && <Notice tone="bad">{error} <button type="button" className="ow-btn quiet" onClick={()=>location.reload()}>Retry camera views</button></Notice>}

      {ctx && <Inventory key={siteId} ctx={ctx} site={siteId} recorders={recorderSummary?.recorders}/>}
      {!ctx ? (
        error?null:resolved&&!siteId?<Empty title="No site assigned yet" action={<a href="/setup/">Open setup</a>}/>:<Loading label="Checking this site's cameras" />
      ) : cameras.length === 0 ? (
        <Empty
          title="No cameras are selected for monitoring yet."
          action={<a className="ow-btn quiet small" href={withSite("/setup/?step=cameras", siteId)}>Choose cameras</a>}
        >
          Choose the cameras to monitor in Guided Setup.
        </Empty>
      ) : (
        <>
          {lead && <Lead tone={lead.tone} title={lead.title} body={lead.body} action={lead.action} />}

          <h2>Monitored views</h2>
          {cameraGroups.map((group, gi) => (
            <Section
              key={group.key}
              first={gi === 0}
              title={group.label}
              count={group.cameras.length}
              note={group.description || undefined}
            >
              <div className={styles.list}>
                {group.cameras.map(renderCamera)}
              </div>
            </Section>
          ))}



          <Section title="Ask WatchLog" className="ow-narrow-only">
            <AskLinks siteId={siteId} prompts={["Are all my cameras recording right now?", "Which cameras need attention, and why?"]} />
          </Section>
        </>
      )}
    </OwnerPage>
  );
}
