import {createHash} from "node:crypto";
import { chromium } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import {scopedWindow,savedDayStatus} from "../app/reports/report-readiness.mjs";

const BASE = process.env.VISUAL_QA_BASE || "http://127.0.0.1:3100";
const SUPABASE = "https://visual-qa.supabase.co";
const SITE_ID = "11111111-1111-4111-8111-111111111111";
const SITE_2_ID = "22222222-2222-4222-8222-222222222222";
const TENANT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OUT = path.resolve("visual-qa-output");

const now = "2026-10-01T08:00:00Z";
const jwtPayload = Buffer.from(JSON.stringify({
  sub: USER_ID,
  email: "owner@example.com",
  aud: "authenticated",
  role: "authenticated",
  exp: 4102444800,
})).toString("base64url");
const accessToken = `eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.${jwtPayload}.visualqa`;
const session = {
  access_token: accessToken,
  refresh_token: "visual-qa-refresh",
  expires_in: 3600,
  expires_at: 4102444800,
  token_type: "bearer",
  user: {
    id: USER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: "owner@example.com",
    email_confirmed_at: now,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {},
    created_at: now,
  },
};

const sites = [
  {
    id: SITE_ID,
    name: "Harbour Branch",
    timezone: "Asia/Karachi",
    online: true,
    cameras: 6,
    events: 1842,
    setup_state: "ready",
    last_event: "2026-10-01T07:54:00Z",
  },
  {
    id: SITE_2_ID,
    name: "North Warehouse",
    timezone: "Asia/Karachi",
    online: false,
    cameras: 4,
    events: 731,
    setup_state: "ready",
    last_event: "2026-10-01T07:21:00Z",
  },
];

const context = {
  connectivity: { agent_online: true, last_seen: "2026-10-01T07:58:00Z" },
  coverage: { coverage_ratio: 0.96, classes: { live_seconds: 82920, recovered_seconds: 0, unverified_seconds: 3480 } },
  recorder: { identified: true, vendor: "Hikvision", model: "NVR" },
  capability_known: true,
  business_context: { site_type: "office", open_time: "09:00:00", close_time: "18:00:00", working_days: [1, 2, 3, 4, 5] },
  cameras: [
    { id: "c1", channel: 1, name: "Main entrance", monitor: true, health_state: "operational", recording_state: "recording", purpose: "entrance" },
    { id: "c2", channel: 2, name: "Service area", monitor: true, health_state: "operational", recording_state: "recording", purpose: "queue" },
    { id: "c3", channel: 3, name: "Rear access", monitor: true, health_state: "degraded", recording_state: "unknown", purpose: null },
    { id: "c4", channel: 4, name: "Office", monitor: true, health_state: "operational", recording_state: "recording", purpose: "management" },
  ],
  faults: [
    { id: "fault-1", camera: "Rear access", reason: "not_recording", severity: "warning" },
  ],
  onboarding: {
    steps: [
      { key: "connection", label: "WatchLog connected", done: true },
      { key: "recorder", label: "Camera system connected", done: true },
      { key: "cameras", label: "Cameras mapped", done: true },
      { key: "approval", label: "Setup approved", done: true },
      { key: "monitoring", label: "Monitoring active", done: true },
    ],
  },
};

const notifications = [
  {
    id: "n1",
    kind: "health",
    severity: "warning",
    read: false,
    title: "Rear access recording is not confirmed",
    body: "WatchLog can see the camera, but recording status still needs verification.",
    created_at: "2026-10-01T07:42:00Z",
    site_name: "Harbour Branch",
    href: `/site-health/?site=${SITE_ID}`,
  },
  {
    id: "n2",
    kind: "incident",
    severity: "attention",
    read: false,
    title: "After-hours activity needs review",
    body: "Activity was recorded near the rear access outside the configured working period.",
    created_at: "2026-10-01T06:58:00Z",
    site_name: "Harbour Branch",
    href: `/incidents/?site=${SITE_ID}&incident=n2`,
  },
  {
    id: "n3",
    kind: "report",
    severity: "info",
    read: false,
    title: "Yesterday's management report is ready",
    body: "The completed report is available with monitoring coverage and key activity.",
    created_at: "2026-10-01T05:30:00Z",
    site_name: "Harbour Branch",
    href: `/reports/?view=yesterday&site=${SITE_ID}&date=2026-09-30`,
  },
].map(n=>({...n,site_id:SITE_ID}));

const analytics = {
  summary: { visitor_in: 42, vehicles_in: 7, zone_entries: 58, after_hours: 1 },
  by_rule: [
    { rule_id: "r1", count: 42, name: "Visitor flow", camera: "Main entrance", rule_type: "line_crossing", analytic_key: "visitor_flow" },
    { rule_id: "r2", count: 18, name: "Service area activity", camera: "Service area", rule_type: "zone_presence", analytic_key: "zone_activity" },
    { rule_id: "r3", count: 7, name: "Vehicle flow", camera: "Rear access", rule_type: "line_crossing", analytic_key: "vehicle_flow" },
  ],
};

const reportSnapshot = {
  report_id: "report-visual-qa",
  report_date: "2026-09-30",
  payload: {
    report_date: "2026-09-30",
    site_name: "Harbour Branch",
    title: "Daily management brief",
    ai_summary: "The site remained broadly stable. One rear-access recording check needs follow-up, while the rest of the monitored areas were represented normally.",
    metrics: [
      { label: "Monitoring coverage", value: "96%", note: "Verified portion of the reporting period" },
      { label: "Visitor entries", value: "42", note: "Configured entrance-rule detections" },
      { label: "After-hours activity", value: "1", note: "One item needs review" },
      { label: "Cameras healthy", value: "3/4", note: "One camera remains not fully verified" },
    ],
    incidents: [
      { title: "Rear access recording needs verification", body: "Recording status could not be confirmed for part of the period.", severity: "attention" },
    ],
    site_insights: [
      { title: "Entrance activity was concentrated in business hours", body: "Configured entrance rules recorded most activity during the normal working period.", severity: "none" },
      { title: "Service area remained active through the afternoon", body: "Activity was sustained without a separate security exception.", severity: "none" },
    ],
    coverage: {
      status: "Mostly verified",
      period: "23h 02m verified",
      summary: "WatchLog verified most of the reporting period.",
      note: "58 minutes could not be verified and are not treated as quiet time.",
    },
    camera_coverage: [
      { camera: "Main entrance", status: "Covered", period: "Business hours", management_view: "Entrance flow", assessment: "The entrance was represented consistently." },
      { camera: "Rear access", status: "Needs attention", period: "Partial", management_view: "Rear access", assessment: "Recording verification is incomplete for part of the period." },
    ],
    action_items: [
      { id: "rec-1", title: "Confirm rear-access recording", body: "Check the recorder channel for Rear access so the full working period is verifiable.", priority: "Priority" },
      { id: "rec-2", title: "Review the after-hours entry", body: "Open the evidence for the 9:41 pm rear-access activity and confirm whether it was expected.", priority: "Next" },
    ],
    priority_actions: [],
  },
};

const tableData = {
  cameras: [
    { id: "c1", name: "Main entrance", channel: 1, site_id: SITE_ID },
    { id: "c2", name: "Service area", channel: 2, site_id: SITE_ID },
    { id: "c3", name: "Rear access", channel: 3, site_id: SITE_ID },
  ],
  monitoring_rules: [
    { id: "r1", name: "Visitor flow", site_id: SITE_ID },
    { id: "r2", name: "After-hours activity", site_id: SITE_ID },
  ],
  archive_scans: [
    {
      id: "scan-1",
      site_id: SITE_ID,
      status: "complete",
      requested_at: "2026-10-01T07:10:00Z",
      from_ts: "2026-09-30T18:00:00Z",
      to_ts: "2026-09-30T20:00:00Z",
      camera_ids: ["c1","c3"],
    },
    {
      id: "scan-2",
      site_id: SITE_ID,
      status: "queued",
      requested_at: "2026-10-01T06:15:00Z",
      from_ts: "2026-09-29T17:00:00Z",
      to_ts: "2026-09-29T18:30:00Z",
      camera_ids: ["c2"],
    },
  ],
  camera_snapshot_signals: [],
};

// Visual-QA fixture only: a governed office working-day period with one unobserved day, so the
// owner surfaces can be checked rendering a gap (never a zero) and a qualified comparison.
const officeDays = [
  ["2026-09-22", 0.94, 96, 0], ["2026-09-23", 0.97, 104, 1], ["2026-09-24", 0.91, 88, 0],
  ["2026-09-25", 0, 0, 0], ["2026-09-28", 0.95, 121, 2], ["2026-09-29", 0.92, 97, 0], ["2026-09-30", 0.96, 106, 1],
];
const officePeriod = {
  enabled: true,
  schema: "office-period-v1",
  window_type: "completed_working_days",
  period: { start_date: "2026-09-22", end_date: "2026-09-30", previous_start_date: "2026-09-11", previous_end_date: "2026-09-21" },
  summary: { days: 7, observed_days: 6, avg_coverage_ratio: 0.807, incidents_total: 3, critical_total: 0, after_hours_total: 4, activity_detections: 612 },
  previous_period: { days: 7, observed_days: 7, avg_coverage_ratio: 0.912, incidents_total: 2, critical_total: 0, after_hours_total: 1, activity_detections: 574 },
  comparison: { coverage_delta_points: -10.5, incidents_delta: 1, critical_delta: 0, after_hours_delta: 3, activity_detections_delta: 38 },
  daily: officeDays.map(([date, coverage_ratio, activity_detections, after_hours_count]) => ({
    date, working_day: true, coverage_ratio, incidents_total: after_hours_count, critical: 0, after_hours_count, activity_detections,
  })),
};

// Visual-QA fixture only: the multi-site Control Room overview (one site connection quiet).
const portalOverview = {
  tenant: { id: TENANT_ID, name: "Visual QA tenant" },
  totals: { events: 2573, sites: 2, cameras: 10 },
  agents: [
    { site: "Harbour Branch", hostname: "HB-OFFICE-PC", last_seen_at: "2026-10-01T07:58:00Z" },
    { site: "North Warehouse", hostname: "NW-STORE-PC", last_seen_at: "2026-10-01T05:21:00Z" },
  ],
  recent: [
    { event_id: "ev-1", site: "Harbour Branch", camera: "Main entrance", event_type: "person", device_ts: "2026-10-01T07:41:00Z", has_snapshot: false },
    { event_id: "ev-2", site: "Harbour Branch", camera: "Rear access", event_type: "vehicle", device_ts: "2026-10-01T06:58:00Z", has_snapshot: false },
    { event_id: "ev-3", site: "North Warehouse", camera: "Loading bay", event_type: "person", device_ts: "2026-10-01T05:02:00Z", has_snapshot: false },
  ],
  health: {
    offline_agents: [{ site: "North Warehouse", hostname: "NW-STORE-PC", last_seen_at: "2026-10-01T05:21:00Z" }],
    silent_cameras: [{ site: "Harbour Branch", camera: "Rear access", last_event_at: "2026-09-30T21:41:00Z" }],
  },
  sites: [{ id: SITE_ID, name: "Harbour Branch" }, { id: SITE_2_ID, name: "North Warehouse" }],
};

const rpcData = {
  wl_portal_overview: portalOverview,
  // Camera Settings: mixed capability evidence so verified / documented / unsupported / unknown all render.
  wl_my_site_diagnosis: {
    site_control_enabled: true, role: "owner", tiers: { recommend: true, approve: true },
    recorder: { identified: true, vendor: "Hikvision", model: "NVR" },
    connectivity: { agent_online: true, last_seen: "2026-10-01T07:58:00Z" },
    cameras: [
      { channel: 1, name: "Main entrance", purpose: "entrance" }, { channel: 2, name: "Service area", purpose: "queue" },
      { channel: 3, name: "Rear access", purpose: null }, { channel: 4, name: "Office", purpose: "management" },
    ],
    capabilities: [
      { capability: "time_sync", verdict: "supported", evidence_class: "FIELD_VERIFIED" },
      { capability: "motion_detection", verdict: "supported", evidence_class: "OFFICIAL_DOCUMENTED" },
      { capability: "line_crossing", verdict: "unsupported", evidence_class: "UNSUPPORTED", reason: "This recorder does not offer line crossing." },
      { capability: "face_detection", verdict: "unknown", evidence_class: "UNKNOWN" },
    ],
  },
  wl_onboarding_status: context.onboarding,
  wl_members: [
    { user_id: USER_ID, email: "owner@example.com", role: "owner", is_you: true, joined: "2026-08-02T09:00:00Z" },
    { user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "operations@example.com", role: "admin", is_you: false, joined: "2026-08-20T09:00:00Z" },
  ],
  wl_invitations: [
    { id: "inv-1", email: "manager@example.com", role: "viewer", created_at: "2026-09-29T09:00:00Z", expires_at: "2026-10-06T09:00:00Z", expired: false },
  ],
  wl_office_period: officePeriod,
  wl_my_room_occupancy_period_v2: {
    schema:"room-occupancy-period-v2", site_id:SITE_ID, schedule_configured:true,
    days:[
      {date:"2026-09-29", views:[{room:"Reception",purpose:"reception",peak:3},{room:"Workspace",purpose:"workspace",peak:0}]},
      {date:"2026-09-30", views:[{room:"Reception",purpose:"reception",peak:null}]}
    ]
  },
  wl_my_account: { account_status: "active" },
  wl_my_tenant: TENANT_ID,
  wl_platform_me: {},
  wl_sites: sites,
  wl_ai_conversations: [
    { id: "conv-1", title: "Morning overview", site_id: SITE_ID, site_name: "Harbour Branch" },
    { id: "conv-2", title: "Recording check", site_id: SITE_ID, site_name: "Harbour Branch" },
  ],
  wl_ai_context: context,
  wl_notifications: notifications,
  wl_my_daily_intelligence: {
    meta: { site_id:SITE_ID,date: "2026-09-30" },
    coverage: { coverage_ratio: 0.96, classes: { live_seconds: 82920, recovered_seconds: 0, unverified_seconds: 3480 } },
    attention: { incidents_total: 1, critical: 0, warning: 1 },
    after_hours: { count: 1, verified: true },
    day_boundaries: { opening_at: "08:52", closing_at: "18:41", confidence: "high" },
    access_windows: [
      ["Main entrance", "entrance", "08:52", "09:05"], ["Main entrance", "entrance", "09:20", "09:40"], ["Main entrance", "entrance", "11:00", "11:30"],
      ["Main entrance", "entrance", "13:05", "13:40"], ["Main entrance", "entrance", "17:45", "18:41"],
      ["Office", "management", "09:30", "12:30"], ["Office", "management", "14:00", "17:30"],
    ].map(([camera, purpose, start, end]) => ({ camera, purpose, type: "presence", object_class: "person", start, end, detections: 6 })),
    office: {
      coverage: { person_events: 106 },
      peak_hour: { hour: 11, count: 19 },
      by_area: [
        { camera: "Main entrance", events: 42 },
        { camera: "Service area", events: 31 },
        { camera: "Office", events: 22 },
        { camera: "Rear access", events: 11 },
      ],
    },
    restricted: [],
    incidents: [],
  },
  wl_analytics_overview: analytics,
  wl_restaurant_site_config: { enabled: false },
  wl_my_site_context: { site_type: "office", reporting_prefs: { report_layout_profile: "office_ops_v1" } },
  wl_my_report_window: {
    site_id:SITE_ID,days:7,period:{start_service_date:"2026-09-24",end_service_date:"2026-09-30"},
    saved_reports: [
      { report_id: "report-visual-qa", service_date: "2026-09-30", summary: "Completed management report", highlights: ["Rear-access recording verification needs follow-up."] },
    ],
  },
  wl_my_last_completed_business_date: "2026-09-30",
  wl_my_report_snapshot: reportSnapshot,
  wl_my_visit_day: {schema:"visit-day-v1",site_id:SITE_ID,date:"2026-09-30",active_date:"2026-09-30",timezone:"Asia/Karachi",status:"provisional",calendar_state:"unknown",can_register:true,can_close:false,records:[],recorded_visits:0,open_visits:0,attendance_status:"not_integrated"},
  wl_platform_rate_cards: {cards:[]},
  wl_my_site_quotes: {site_id:SITE_ID,quotes:[]},
  wl_my_goal_automation: {site_id:SITE_ID,policies:[]},
  wl_my_goal_ticket_status: {site_id:SITE_ID,tickets:[]},
  wl_my_management_goals: {schema:"management-goals-v1",site_id:SITE_ID,goals:[]},
  wl_my_camera_features: {site_id:SITE_ID,managed:false,features:[]},
  wl_analytics_studio: {
    can_manage: true,
    sites: [
      {
        id: SITE_ID,
        name: "Harbour Branch",
        runtime_capabilities: ["archive_processing","operations_evidence_still"],
        cameras: context.cameras,
        schedules: [],
      },
    ],
    primitives: [],
  },
  wl_camera_config_snapshot: null,
  wl_my_role: "owner",
  wl_ai_site_egress: { site_id: SITE_ID, external_egress_allowed: false, external_text_egress_allowed: true },
};

function rpcName(url) {
  const marker = "/rest/v1/rpc/";
  const i = url.pathname.indexOf(marker);
  return i >= 0 ? decodeURIComponent(url.pathname.slice(i + marker.length)) : "";
}

// Visual-QA fixture only: a restaurant site with a governed 7-day service period (one service day
// not observed) so restaurant semantics (estimated covers, visible diners, observed time to food)
// and gap rendering are checked separately from the office path.
const restaurantDaily = [
  ["2026-09-24", 61, 0.82], ["2026-09-25", 74, 0.86], ["2026-09-26", 92, 0.9], ["2026-09-27", null, 0],
  ["2026-09-28", 58, 0.79], ["2026-09-29", 66, 0.84], ["2026-09-30", 71, 0.88],
];
const restaurantHourly = ["16:00","17:00","18:00","19:00","20:00","21:00","22:00","23:00","00:00","01:00"].map((h, i) => ({
  local_hour: h, samples: i === 9 ? 0 : 12, peak_visible_customers: [6, 9, 14, 22, 27, 24, 18, 11, 7, 0][i], peak_occupied_tables: [3, 4, 6, 9, 11, 10, 8, 5, 3, 0][i],
}));
// Calendar-v2 fixtures use physical-table reconciliation, not camera counts.
const restaurantCalendarRows = restaurantDaily.map(([service_date, covers]) => {
  const sessions = covers === null ? 0 : Math.round(covers / 3);
  return { service_date, calendar_complete: true, reconciliation_ready: covers !== null,
    table_sessions: sessions || null, session_sample_size: sessions,
    cover_sample_sessions: sessions, estimated_covers: covers };
});
const restaurantEligible = restaurantCalendarRows.filter(r => r.reconciliation_ready);
const restaurantTotalCovers = restaurantEligible.reduce((a,r) => a+r.estimated_covers,0);
const restaurantTotalSessions = restaurantEligible.reduce((a,r) => a+r.table_sessions,0);
const roundOne = v => Math.round(v*10)/10;
const restaurantOverrides = {
  wl_restaurant_business_day_v2: {
    schema: "restaurant-business-day-v2", calendar_contract: "business-day-v2",
    enabled: true, site_id: SITE_ID, service_date: "2026-09-30",
    reconciliation: {ready:true}, cover_scope:"represented_period",
    metrics: {estimated_covers:71, cover_sample_sessions:24, estimated_table_sessions:24,
      session_sample_size:24, average_party_size:roundOne(71/24), party_size_sample_sessions:24,
      median_time_to_first_service_minutes:6, first_service_sample_sessions:20,
      median_time_to_first_served_items_minutes:14, served_items_time_sample_sessions:20}
  },
  wl_restaurant_business_period_v2: {
    schema:"restaurant-business-period-v2", calendar_contract:"business-dates-v2",
    enabled:true, site_id:SITE_ID, days:7, selected_service_days:7,
    period:{start_service_date:"2026-09-24",end_service_date:"2026-09-30"},
    daily:restaurantCalendarRows,
    summary:{reconciled_service_days:restaurantEligible.length,cover_service_days:restaurantEligible.length,
      total_table_sessions:restaurantTotalSessions,total_estimated_covers:restaurantTotalCovers,
      party_size_sample_sessions:restaurantTotalSessions,
      avg_estimated_covers_per_qualified_day:roundOne(restaurantTotalCovers/restaurantEligible.length),
      avg_table_sessions_per_reconciled_day:roundOne(restaurantTotalSessions/restaurantEligible.length),
      average_party_size:roundOne(restaurantTotalCovers/restaurantTotalSessions),
      median_time_to_first_service_minutes:6,first_service_sample_sessions:118,
      median_time_to_first_served_items_minutes:14,served_items_time_sample_sessions:118}
  },
  // Reconciled physical-table figures (wl_restaurant_business_period, canonical 0158): since
  // a52a01ff the 7/30-day reports chart covers only from these; 6 of 7 days reconciled, one gap.
  wl_restaurant_business_period: {
    enabled: true, days: 7,
    summary: {
      reconciled_service_days: 6, avg_estimated_covers_per_reconciled_day: 70.3,
      avg_table_sessions_per_reconciled_day: 23.5, average_party_size: 3.0,
      party_size_sample_sessions: 141, median_time_to_first_service_minutes: 6,
      first_service_sample_sessions: 118,
    },
    daily: restaurantDaily.map(([service_date, covers]) => ({
      service_date, reconciliation_ready: covers !== null,
      estimated_covers: covers, table_sessions: covers === null ? null : Math.round(covers / 3),
    })),
  },
  wl_restaurant_site_config: { enabled: true, report_layout_profile: "chaiwala_restaurant_ops_v1" },
  wl_my_site_context: { site_type: "restaurant" },
  wl_office_period: { enabled: false, site_type: "restaurant" },
  wl_restaurant_day: {
    enabled: true, service_date: "2026-09-30",
    data_quality: { camera_observations: 118, table_observations: 96, business_analytics_coverage_ratio: 0.88 },
    sessions: { estimated_covers: 71, served_sessions: 24, median_observed_time_to_food_minutes: 14 },
    hourly: restaurantHourly, floors: [], tables: [],
  },
  wl_my_daily_intelligence: { meta:{site_id:SITE_ID,date:"2026-09-30"},coverage: { coverage_ratio: 0.88 }, incidents: [], attention: { incidents_total: 0 } },
  wl_my_report_snapshot: {
    report_id: "restaurant-report-visual-qa", report_date: "2026-09-30",
    payload: {
      report_date: "2026-09-30", site_type: "restaurant", coverage: { coverage_ratio: 0.88 },
      metrics: [
        { label: "Estimated covers", value: "71" }, { label: "Peak visible diners", value: "27" },
        { label: "Observed time to food", value: "14 min" }, { label: "Served table sessions", value: "24" },
      ],
      highlights: ["Visible demand peaked around 8 pm, when 27 diners were visible at once."],
      incidents: [], action_items: [
        { id: "rest-rec-1", title: "Add a server at 7–9 pm", body: "Observed time to food rose during the busiest two hours.", priority: "Priority" },
      ],
    },
  },
  wl_my_report_window: {
    site_id:SITE_ID,days:7,period:{start_service_date:"2026-09-24",end_service_date:"2026-09-30"},
    saved_reports: restaurantDaily.filter(d => d[1] !== null).map(([d]) => ({ report_id: "r-" + d, service_date: d, summary: "Completed service day" })),
    structured_restaurant_metrics: {
      enabled: true, schema: "restaurant-period-v2", days: 7,
      period: { start_service_date: "2026-09-24", end_service_date: "2026-09-30" },
      summary: { expected_service_days: 7, observed_service_days: 6, total_estimated_covers: 422, avg_estimated_covers_per_observed_day: 70.3, served_sessions: 141, median_observed_time_to_food_minutes: 13.5, avg_coverage_ratio: 0.727, busiest_day: { service_date: "2026-09-26", estimated_covers: 92 }, busiest_hour: { local_hour: "20:00" } },
      previous_period: { observed_service_days: 7, total_estimated_covers: 395, avg_estimated_covers_per_observed_day: 56.4, median_observed_time_to_food_minutes: 12.1, avg_coverage_ratio: 0.81 },
      comparison: { estimated_covers_delta: 27, estimated_covers_pct: 6.8, served_sessions_delta: 9, median_time_to_food_delta_minutes: 1.4, coverage_delta_points: -8.3 },
      daily: restaurantDaily.map(([service_date, covers, coverage_ratio]) => ({
        service_date, camera_observations: covers === null ? 0 : 110, table_observations: covers === null ? 0 : 90,
        estimated_covers: covers ?? 0, coverage_ratio,
      })),
      hour_profile: restaurantHourly.slice(0, 9).map(h => ({ local_hour: h.local_hour, observed_days: 6, avg_peak_visible_diners: Math.round(h.peak_visible_customers * 0.9 * 10) / 10 })),
    },
  },
};

// Visual-QA fixtures only (Phase 28): one governed business day per site type, built from activity
// episodes on cameras with configured purposes. Coverage is fully verified so operational-gap claims are
// allowed; the period comparison is enabled:false until migration 0143 is applied in production.
const hm = m => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
const toM = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
function windows(camera, purpose, ranges, objectClass = "person") {
  return ranges.map(([s, e]) => ({ camera, purpose, type: "presence", object_class: objectClass, start: s, end: e, dwell_seconds: (toM(e) - toM(s)) * 60, detections: 6 }));
}
// n short episodes spread through each hour (retail traffic shape).
function hourly(camera, purpose, counts, minutes) {
  const out = [];
  for (const [h, n] of Object.entries(counts)) for (let i = 0; i < n; i++) {
    const s = Number(h) * 60 + Math.floor((i * 60) / n) + 2;
    out.push({ camera, purpose, type: "presence", object_class: "person", start: hm(s), end: hm(s + minutes), dwell_seconds: minutes * 60, detections: 4 });
  }
  return out;
}
const verifiedCoverage = { coverage_ratio: 1, classes: { live_seconds: 86400, recovered_seconds: 0, unverified_seconds: 0 }, gaps: [] };
function siteCamera(id, channel, name, purpose) {
  return { id, channel, name, purpose, monitor: true, health_state: "operational", recording_state: "recording" };
}
// The governed occupancy contract measures visible people in each view. These
// synthetic counts are intentionally independent of the older activity-episode fixture.
function occupancyFixture(cameras) {
  const date="2026-09-30", first="fixture-hour-1", second="fixture-hour-2";
  return {
    schema:"room-occupancy-v2", site_id:SITE_ID, date, timezone:"Asia/Karachi",
    window:{state:"scheduled",schedule_configured:true},
    hour_slots:[{key:first,label:"9 am",date},{key:second,label:"10 am",date}],
    rooms:cameras.map((c,i)=>({camera_id:c.id,room:c.name,purpose:c.purpose,
      hours:{[first]:{max:i%4,avg:i%4},[second]:{max:i===0?0:null}}})),
    metrics:[]
  };
}
function occupancyPeriodFixture(cameras) {
  return {schema:"room-occupancy-period-v2",site_id:SITE_ID,schedule_configured:true,
    days:[{date:"2026-09-29",views:cameras.map((c,i)=>({camera_id:c.id,room:c.name,purpose:c.purpose,peak:i%4}))},
      {date:"2026-09-30",views:cameras.map(c=>({camera_id:c.id,room:c.name,purpose:c.purpose,peak:null}))}]};
}
function siteTypeOverrides({ type, name, cameras, open, close, episodes, opening, closing }) {
  const byArea = cameras.map(c => ({ camera: c.name, events: episodes.filter(e => e.camera === c.name).reduce((n, e) => n + e.detections, 0) })).filter(a => a.events > 0).sort((a, b) => b.events - a.events);
  const perHour = {};
  for (const e of episodes) { const h = Number(e.start.slice(0, 2)); perHour[h] = (perHour[h] || 0) + e.detections; }
  const peak = Object.entries(perHour).sort((a, b) => b[1] - a[1])[0];
  const site = { ...sites[0], name, site_type: type };
  return {
    wl_sites: [site, ...sites.slice(1)],
    wl_my_room_occupancy_v2: occupancyFixture(cameras),
    wl_my_room_occupancy_period_v2: occupancyPeriodFixture(cameras),
    wl_ai_context: { ...context, cameras, faults: [], business_context: { site_type: type, open_time: open + ":00", close_time: close + ":00", working_days: [1, 2, 3, 4, 5, 6] }, coverage: { coverage_ratio: 1, classes: verifiedCoverage.classes } },
    wl_my_site_context: { site_type: type },
    wl_office_period: { enabled: false, site_type: type },
    wl_my_daily_intelligence: {
      meta: { site_id:SITE_ID,date: "2026-09-30", timezone: "Asia/Karachi" },
      coverage: verifiedCoverage,
      attention: { incidents_total: 0, critical: 0, warning: 0 },
      after_hours: { count: 0, verified: true },
      day_boundaries: { opening_at: opening, closing_at: closing, confidence: "high", after_hours: { count: 0, verified: true } },
      office: { coverage: { person_events: byArea.reduce((n, a) => n + a.events, 0), first: opening, last: closing }, peak_hour: { hour: Number(peak[0]), count: peak[1] }, by_area: byArea },
      access_windows: episodes.sort((a, b) => a.start.localeCompare(b.start)),
      restricted: [], incidents: [],
    },
    wl_my_report_snapshot: {
      report_id: "report-" + type, report_date: "2026-09-30",
      payload: {
        report_date: "2026-09-30", site_name: name, title: "Daily management brief", site_type: type,
        ai_summary: "Monitoring covered the full " + (type === "factory" ? "shift day" : type === "retail" ? "trading day" : "working day") + " and no security exception was recorded.",
        metrics: [{ label: "Monitoring coverage", value: "100%" }],
        incidents: [], site_insights: [], camera_coverage: [],
        coverage: { status: "Verified", period: "24h verified", summary: "WatchLog verified the whole reporting period." },
        action_items: [{ id: type + "-rec-1", title: "Review the operating pattern below", body: "Use the area timeline to confirm the day ran as planned.", priority: "Next" }],
        priority_actions: [],
      },
    },
  };
}

const warehouseCameras = [
  siteCamera("w1", 1, "Main gate", "gate"), siteCamera("w2", 2, "Truck yard", "yard"),
  siteCamera("w3", 3, "Dock 1", "loading_dock"), siteCamera("w4", 4, "Dock 2", "loading_dock"),
  siteCamera("w5", 5, "Receiving bay", "receiving"), siteCamera("w6", 6, "Dispatch lane", "dispatch"),
  siteCamera("w7", 7, "Bonded store", "restricted_storage"),
];
const warehouseOverrides = siteTypeOverrides({
  type: "warehouse", name: "Port Qasim Warehouse", cameras: warehouseCameras, open: "08:00", close: "18:00", opening: "07:58", closing: "18:06",
  episodes: [
    ...windows("Main gate", "gate", [["07:55", "08:05"], ["12:30", "12:40"], ["17:55", "18:06"]]),
    ...windows("Main gate", "gate", [["08:10", "08:25"], ["10:05", "10:12"], ["13:30", "13:40"], ["15:50", "16:20"]], "vehicle"),
    ...windows("Truck yard", "yard", [["08:30", "09:10"], ["14:20", "15:05"]], "vehicle"),
    ...windows("Dock 1", "loading_dock", [["08:40", "09:50"], ["10:10", "11:40"], ["14:05", "15:30"], ["16:00", "17:20"]]),
    ...windows("Dock 1", "loading_dock", [["08:45", "09:40"], ["14:10", "15:20"]], "vehicle"),
    ...windows("Dock 2", "loading_dock", [["09:00", "10:30"], ["10:45", "11:35"], ["14:10", "16:40"]]),
    ...windows("Receiving bay", "receiving", [["08:20", "09:30"], ["10:00", "11:20"], ["12:00", "13:40"], ["14:30", "16:30"], ["17:00", "17:40"]]),
    ...windows("Dispatch lane", "dispatch", [["09:30", "11:00"], ["11:30", "12:30"], ["13:00", "14:00"], ["14:30", "17:45"]]),
    ...windows("Bonded store", "restricted_storage", [["10:15", "10:20"]]),
  ],
});

// Visual-QA fixture only: the site-neutral period (site-period-v1) a warehouse receives once migration
// 0143 is applied. One working day not observed. Factory and retail keep the pre-migration state (no
// wl_site_period available), so their period views show the honest "not available yet" state.
const whDays = [["2026-09-23", 0.98, 38, 9], ["2026-09-24", 0.97, 41, 8], ["2026-09-25", 0, 0, 0], ["2026-09-26", 0.99, 44, 11],
  ["2026-09-27", 0.96, 36, 7], ["2026-09-29", 1, 39, 10], ["2026-09-30", 1, 31, 8]];
warehouseOverrides.wl_site_period = {
  enabled: true, schema: "site-period-v1", site_type: "warehouse", window_type: "completed_working_days",
  period: { start_date: "2026-09-23", end_date: "2026-09-30", previous_start_date: "2026-09-15", previous_end_date: "2026-09-22" },
  summary: {
    days: 7, observed_days: 6, avg_coverage_ratio: 0.843, incidents_total: 1, critical_total: 0, after_hours_total: 2,
    activity_episodes: 229, activity_detections: 1374, vehicle_episodes: 53,
    by_purpose: [
      { purpose: "loading_dock", episodes: 58, vehicle_episodes: 12, detections: 348 }, { purpose: "receiving", episodes: 41, vehicle_episodes: 0, detections: 246 },
      { purpose: "dispatch", episodes: 33, vehicle_episodes: 0, detections: 198 }, { purpose: "gate", episodes: 30, vehicle_episodes: 27, detections: 180 },
      { purpose: "yard", episodes: 0, vehicle_episodes: 14, detections: 0 }, { purpose: "restricted_storage", episodes: 4, vehicle_episodes: 0, detections: 24 },
    ],
  },
  previous_period: {
    days: 7, observed_days: 7, avg_coverage_ratio: 0.97, incidents_total: 0, critical_total: 0, after_hours_total: 1,
    activity_episodes: 251, activity_detections: 1506, vehicle_episodes: 61,
    by_purpose: [
      { purpose: "loading_dock", episodes: 74, vehicle_episodes: 15 }, { purpose: "receiving", episodes: 39 }, { purpose: "dispatch", episodes: 36 },
      { purpose: "gate", episodes: 31, vehicle_episodes: 30 }, { purpose: "yard", vehicle_episodes: 16 }, { purpose: "restricted_storage", episodes: 2 },
    ],
  },
  comparison: { coverage_delta_points: -12.7, incidents_delta: 1, critical_delta: 0, after_hours_delta: 1, activity_episodes_delta: -22, activity_detections_delta: -132, vehicle_episodes_delta: -8 },
  daily: whDays.map(([date, coverage_ratio, activity_episodes, vehicle_episodes]) => ({ date, working_day: true, coverage_ratio, activity_episodes, vehicle_episodes, after_hours_count: 0, incidents_total: 0 })),
  measurement_notes: [],
};

const factoryCameras = [
  siteCamera("f1", 1, "Factory gate", "gate"), siteCamera("f2", 2, "Line A", "production_zone"),
  siteCamera("f3", 3, "Assembly hall", "assembly"), siteCamera("f4", 4, "Packing", "packing"),
  siteCamera("f5", 5, "Raw material store", "raw_materials"), siteCamera("f6", 6, "Finished goods", "finished_goods"),
  siteCamera("f7", 7, "Dispatch", "dispatch"), siteCamera("f8", 8, "Maintenance bay", "maintenance"),
];
const factoryOverrides = siteTypeOverrides({
  type: "factory", name: "Lahore Plant", cameras: factoryCameras, open: "07:00", close: "19:00", opening: "06:52", closing: "19:08",
  episodes: [
    ...windows("Factory gate", "gate", [["06:50", "07:10"], ["18:55", "19:08"]]),
    ...windows("Factory gate", "gate", [["09:00", "09:20"], ["15:00", "15:30"]], "vehicle"),
    ...windows("Line A", "production_zone", [["07:05", "12:55"], ["14:15", "18:50"]]),
    ...windows("Assembly hall", "assembly", [["07:20", "12:40"], ["13:30", "18:40"]]),
    ...windows("Packing", "packing", [["08:00", "11:00"], ["11:30", "17:30"]]),
    ...windows("Raw material store", "raw_materials", [["07:30", "07:50"], ["10:00", "10:20"], ["14:00", "14:25"]]),
    ...windows("Finished goods", "finished_goods", [["11:00", "11:30"], ["16:00", "16:40"]]),
    ...windows("Dispatch", "dispatch", [["16:30", "17:30"]]),
    ...windows("Dispatch", "dispatch", [["16:35", "17:20"]], "vehicle"),
    ...windows("Maintenance bay", "maintenance", [["13:00", "13:50"]]),
  ],
});

const retailCameras = [
  siteCamera("s1", 1, "Store entrance", "entrance"), siteCamera("s2", 2, "Sales floor", "sales_floor"),
  siteCamera("s3", 3, "Promotion stand", "promotional_zone"), siteCamera("s4", 4, "Checkout", "checkout"),
  siteCamera("s5", 5, "Stock room", "stock_room"),
];
const retailOverrides = siteTypeOverrides({
  type: "retail", name: "Gulberg Store", cameras: retailCameras, open: "10:00", close: "21:00", opening: "09:48", closing: "21:12",
  episodes: [
    ...hourly("Store entrance", "entrance", { 10: 3, 11: 4, 12: 6, 13: 7, 14: 5, 15: 5, 16: 6, 17: 9, 18: 12, 19: 10, 20: 6 }, 2),
    ...hourly("Sales floor", "sales_floor", { 10: 2, 11: 2, 12: 3, 13: 4, 14: 3, 15: 3, 16: 3, 17: 5, 18: 6, 19: 5, 20: 3 }, 9),
    ...hourly("Promotion stand", "promotional_zone", { 12: 1, 13: 2, 17: 2, 18: 3, 19: 1 }, 4),
    ...hourly("Checkout", "checkout", { 10: 1, 11: 2, 12: 4, 13: 4, 14: 3, 15: 3, 16: 4, 17: 6, 18: 8, 19: 7, 20: 4 }, 4),
    ...windows("Stock room", "stock_room", [["09:30", "09:50"], ["15:00", "15:15"]]),
  ],
});

async function installFixture(page, overrides = {}, discovery) {
  const fixture = { ...rpcData, ...overrides };
  await page.addInitScript(({ session, siteId, siteName }) => {
    localStorage.setItem("sb-visual-qa-auth-token", JSON.stringify(session));
    localStorage.setItem("watchlog:selected-site-id", siteId);
    localStorage.setItem("watchlog:selected-site-name", siteName);
  }, { session, siteId: SITE_ID, siteName: "Harbour Branch" });

  await page.route("https://fonts.googleapis.com/**", route => route.abort());
  await page.route("https://fonts.gstatic.com/**", route => route.abort());

  await page.route(`${SUPABASE}/**`, async route => {
    const req = route.request();
    const url = new URL(req.url());

    if(discovery?.mode?.startsWith("account-check-")&&url.pathname==="/auth/v1/recover"){
      discovery.resetRequested=true;await route.abort();return;
    }
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = rpcName(url);
      if(discovery&&req.method()==="POST"){
        if((discovery.mode==="loading-list"&&name==="wl_platform_tenants")||(discovery.mode==="loading-setup"&&name==="wl_sites")){
          await discovery.gate;
          if(discovery.mode==="loading-list"&&!discovery.retried){
            discovery.retried=true;
            await route.fulfill({status:500,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify({message:"Unavailable"})});return;
          }
        }
        if(["wl_notification_mark_read","wl_operations_incident_detail","wl_my_incident_review","wl_my_moment_view"].includes(name))discovery.followup=name;
        if(name==="wl_platform_overview")discovery.fallback++;
        if(name==="wl_sites"){
          discovery.calls++;
          if(discovery.mode==="timeout"){
            await discovery.gate;
            await route.fulfill({status:500,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify({code:"57014",message:"canceling statement due to statement timeout"})});
            return;
          }
        }
      }
      let data = Object.prototype.hasOwnProperty.call(fixture, name) ? fixture[name] : null;
      if(discovery&&req.method()==="POST"){
        if(discovery.mode.startsWith("plant-")&&name==="wl_factory_home_targets"){
          const a=req.postDataJSON();
          if(a.p_site!==SITE_ID||discovery.mode==="plant-viewer")throw Error("Wrong goal scope");
          if(a.p_metric){
            if(a.p_metric!=="dispatches"||a.p_target!==92||a.p_expected!==1)throw Error("Wrong target payload");
            data={site_id:SITE_ID,targets:[{metric:"dispatches",target:92,revision:2}]};
          }
        }
        if(discovery.mode.startsWith("staff-link-")){
          if(["wl_approve_staff_attendance_source","wl_record_staff_attendance_day"].includes(name))throw Error("Unexpected attendance write");
          if(name==="wl_my_staff_attendance_day"){
            const args=req.postDataJSON();
            if(args.p_site!==SITE_ID||args.p_date!==briefDate)throw Error("Attendance scope lost");
          }
        }
        if(discovery.mode.startsWith("shift-preview-")){
          if(name==="wl_save_business_calendar")throw Error("Calendar preview attempted a write");
          if(name==="wl_my_business_calendar"){
            if(req.postDataJSON().p_site_id!==SITE_ID)throw Error("Unscoped calendar");
            if(discovery.mode==="shift-preview-retry"&&!discovery.wrongCalendar){
              discovery.wrongCalendar=true;data={...data,site_id:SITE_2_ID};
            }
          }
        }
        if(discovery.mode.startsWith("goal-check-")){
          const kind=discovery.mode.slice(11);
          if(name==="wl_my_goal_ticket"||name==="wl_set_goal_automation"){
            const a=req.postDataJSON();
            if(discovery.goalWrite||a.p_site!==SITE_ID||a.p_goal!=="sample")throw Error("Unexpected goal scope or duplicate write");
            discovery.goalWrite=true;
            if(name==="wl_my_goal_ticket"){
              if(a.p_revision!==2||a.p_period_end!=="2026-09-30"||kind.startsWith("policy")||kind==="missing")throw Error("Goal period mismatch");
              data={site_id:SITE_ID,goal_id:"sample",ticket_id:"83",created:kind!=="older",state:"open"};
            }else{
              if(!kind.startsWith("policy")||a.p_goal_revision!==2||a.p_expected_revision!==3||a.p_grace!==90||a.p_enabled!==(kind!=="policy-off")||a.p_reason!=="Fixture check")throw Error("Unexpected goal settings");
              data={site_id:SITE_ID,policies:[{goal_id:"sample",revision:kind==="policy-stale"?3:4,enabled:a.p_enabled,current:a.p_enabled,grace_minutes:kind==="policy-grace"?60:90}]};
            }
          }
          if(name==="wl_my_goal_ticket_status"&&discovery.goalWrite){
            const t={goal_id:"sample",ticket_id:"83",state:"open",revision:["older","stale"].includes(kind)?1:2,period_end:["older","stale"].includes(kind)?"2026-09-23":"2026-09-30"};
            data={site_id:kind==="scope"&&!discovery.wrongGoalSeen?(discovery.wrongGoalSeen=true,SITE_2_ID):SITE_ID,tickets:kind==="duplicate"?[t,t]:[t]};
          }
        }
        if(discovery.mode==="brief-case-factory"&&name==="wl_my_report_snapshot"){
          const arg=req.postDataJSON();
          if(arg.p_site_id!==SITE_ID||arg.p_date!==briefDate)throw Error("Wrong saved day request");
          const step=discovery.proofStep=(discovery.proofStep||0)+1;
          data=step===3?null:{site_id:step===2?SITE_2_ID:SITE_ID,report_date:briefDate,payload:{meta:{site_id:SITE_ID,date:briefDate},
            business_measurements:{site_id:SITE_ID,date:briefDate,schema:"business-measurements-v1",measurements:[],window:{source:step===1?"unconfigured":"calendar"}},
            review_completeness:{schema:"review-completeness-v1",status:step===1?"not_eligible":"provisional",
              expected_hours:8,saved_hours:3,qualified_hours:2,expected_quarter_hours:32,complete_quarter_hours:10}}};
        }
        if(discovery.mode==="brief-case-factory"){
          if(name==="wl_my_headcount")data={date:briefDate,hours:[{hour:0,visitors:0},{hour:12,visitors:42},{hour:13,visitors:21}]};
          const p=req.postDataJSON();
          if(name==="wl_my_site_recorder_coverage"){
            if(p.p_site_id!==SITE_ID||p.p_from!=="2026-09-29T19:00:00.000Z"||p.p_to!=="2026-09-30T19:00:00.000Z")throw Error("Wrong coverage boundary");
            data={schema:"multi-recorder-coverage-v1",enabled:true,complete_window:true,requested_from:p.p_from,requested_to:p.p_to,camera_count:16,recorder_count:5,any_unverified_seconds:60,
              recorders:planRows.map((r,i)=>({recorder_id:r.id,camera_count:i?0:16})),impact_windows:[{start:"2026-09-30T08:00:00Z",end:"2026-09-30T08:01:00Z",total_camera_count:16,affected_camera_count:3}]};
            if(discovery.coverageSeen)data.requested_to=p.p_from;
            discovery.coverageSeen=true;
          }
          if(name==="wl_my_visit_day"&&p.p_date)data={...data,date:p.p_date,active_date:p.p_date};
          if(name==="wl_my_staff_attendance_day"&&p.p_date)data={...data,date:p.p_date,attendance:{...data.attendance,...(p.p_date==="2026-09-28"?{confirmed_present:10,confirmed_absent:2,unresolved:0,status:"reconciled"}:{}),date:p.p_date,site_id:p.p_date==="2026-09-29"?SITE_2_ID:SITE_ID}};
        }
        if(discovery.mode==="brief-case-retry"&&name==="wl_my_staff_attendance_day"&&!discovery.briefAttempt){discovery.briefAttempt=true;data=null}
        if(discovery.mode==="plan-check-retry"&&name==="wl_recorder_board"&&!discovery.tried){discovery.tried=true;data=null}
        if(discovery.mode.startsWith("plan-check-")&&name==="wl_recorder_board"&&req.postDataJSON().p_site!==SITE_ID)throw Error("Missing scope");
        if(discovery.mode.startsWith("preview-channels-")&&["wl_ai_setup_camera","wl_onboarding_advance","wl_save_business_discovery"].includes(name))throw Error("Preview attempted a write");
        if(discovery.mode.startsWith("profile-guide-")&&name==="wl_save_business_discovery"){
          const a=req.postDataJSON();
          if(a.p_site_id!==SITE_ID||a.p_expected_revision!==4||a.p_approve!==false||a.p_profile.answers.services!=="Manufacturing"||discovery.savedProfile)throw Error("Unexpected profile write");
          discovery.savedProfile=true;
          data={...fixture.wl_my_business_discovery,draft:a.p_profile,revision:discovery.mode==="profile-guide-stale"?4:5};
        }
        if(discovery.mode==="observation-retry"&&name==="wl_my_people_recognition"&&!discovery.badDay){
          discovery.badDay=true;data={...data,to:"2025-01-01"};
        }
        if(discovery.mode.startsWith("history-check-")&&name==="wl_my_room_occupancy_period_v2"){
          discovery.historyReads=(discovery.historyReads||0)+1;
          const args=req.postDataJSON();
          if(args.p_site_id!==SITE_ID||args.p_end_date!==dayKey||args.p_days!==30)throw Error("Calendar scope lost");
          const row=(date,peak)=>({date,views:[{camera_id:"one",purpose:"reception",room:"Reception",confirmed_hours:peak===null?0:1,peak}]});
          const rows=[row("2026-08-31",999),row("2026-09-01",0),row(dayKey,null)];
          if(discovery.historyReads===1){
            if(discovery.mode==="history-check-duplicate")rows[0].date=rows[1].date;
            if(discovery.mode==="history-check-site")rows[1].views[0].site_id=SITE_2_ID;
            if(discovery.mode==="history-check-hours")rows[1].views[0].confirmed_hours=0;
          }
          data={schema:"room-occupancy-period-v2",site_id:SITE_ID,schedule_configured:true,end_date:dayKey,days:rows};
        }
        if(discovery.mode.startsWith("analytics-journey")){
          if(name==="wl_platform_site_profile"){
            discovery.profileRead=(discovery.profileRead||0)+1;
            data=discovery.profileRead===1?null:{site_id:SITE_ID,site_type:"office",working_days:[1,2,3,4,5],open_time:"09:00",close_time:"17:00",overnight:false};
          }
          if(name==="wl_platform_set_site_profile")throw Error("Unexpected profile write");
          if(name==="wl_platform_start_support_mode")throw Error("Unexpected support start");
          if(name==="wl_platform_site_history"&&req.postDataJSON().p_kind==="analytics"){
            const a=req.postDataJSON();
            if(a.p_tenant_id!==TENANT_ID||a.p_site_id!==SITE_ID)throw Error("History scope changed");
            discovery.analyticsReads=(discovery.analyticsReads||0)+1;
            const wrong=discovery.mode==="analytics-journey-retry"&&discovery.analyticsReads===1;
            data={site_id:SITE_ID,rules:[],metrics:[],cameras:[{id:"fixture",site_id:wrong?SITE_2_ID:SITE_ID,name:wrong?"Forbidden camera":"Scoped camera"}]};
          }
        }
        if(discovery.mode.startsWith("account-check-")){
          const args=req.postDataJSON();
          if(name==="wl_platform_tenant"&&discovery.mode==="account-check-recipient"){
            discovery.detailReads=(discovery.detailReads||0)+1;
            if(discovery.confirmingAccess)data={...data,members:[{...data.members[0],user_id:"replacement"}]};
          }
          if(name==="wl_platform_customer_lifecycle"){
            discovery.lifecycleReads=(discovery.lifecycleReads||0)+1;
            if(discovery.accountState)data={...data,account_status:discovery.accountState};
            if(discovery.mode==="account-check-drift"&&discovery.accessWrite)data={...data,plan:"unexpected"};
            if(discovery.mode==="account-check-stale"&&discovery.confirmingAccess)data={...data,account_status:"suspended"};
          }
          if(name==="wl_platform_set_account_status"){
            discovery.accessWrite=true;
            const wanted=discovery.accountState==="suspended"?"active":"suspended";
            discovery.accessCount=(discovery.accessCount||0)+1;
            if(!["account-check-unconfirmed","account-check-cycle","account-check-drift"].includes(discovery.mode)||args.p_tenant_id!==TENANT_ID||args.p_status!==wanted||args.p_reason!=="Fixture only")throw Error("Unexpected access action");
            if(discovery.mode!=="account-check-unconfirmed")discovery.accountState=wanted;
            data={role:"platform_admin",tenant_id:TENANT_ID,account_status:wanted};
          }
        }
        if(discovery.mode.startsWith("remove-case-")){
          if(name==="wl_my_role"){
            discovery.roleReads=(discovery.roleReads||0)+1;
            if(discovery.mode==="remove-case-role"&&discovery.confirmingRemoval)data="viewer";
          }
          if(name==="wl_sites"){
            discovery.inventoryReads=(discovery.inventoryReads||0)+1;
            if(discovery.mode==="remove-case-stale"&&discovery.confirmingRemoval)data=[{...sites[0],cameras:8},sites[1]];
            if(discovery.removed&&discovery.mode==="remove-case-success")data=[sites[1]];
          }
          if(name==="wl_remove_site"){
            const args=req.postDataJSON();
            if(args.p_site_id!==SITE_ID||args.p_confirm_name!==sites[0].name||discovery.removed||discovery.roleReads<2||discovery.inventoryReads<2)throw Error("Unsafe removal fixture");
            discovery.removed=true;
            data={ok:true,site_id:discovery.mode==="remove-case-receipt"?SITE_2_ID:SITE_ID,site_name:sites[0].name};
          }
        }
        if(discovery.mode.startsWith("access-test-")){
          if(name==="wl_platform_support_session")discovery.opened=true;
          if(name==="wl_platform_start_support_mode")throw Error("Unexpected session creation");
          if(name==="wl_platform_end_support_mode"){
            if(req.postDataJSON().p_session_id!==71||discovery.ended)throw Error("Invalid exit");
            discovery.ended=true;data={ok:false,role:"platform_support"};
          }
        }
        if(discovery.mode.startsWith("recipient-")){
          if(name==="wl_set_recipient"){
            const args=req.postDataJSON();
            if(args.p_id!==scopedRecipient.id||typeof args.p_enabled!=="boolean"||discovery.mode==="recipient-viewer")throw Error("Unexpected delivery scope");
            if(discovery.mode==="recipient-cycle")discovery.enabled=args.p_enabled;
            data={ok:true};
          }
          if(name==="wl_recipients")data=[{...scopedRecipient,enabled:discovery.enabled??true}];
          if(name==="wl_my_delivery_history_v2")data={...siteDelivery.wl_my_delivery_history_v2,site_id:req.postDataJSON().p_site_id};
        }
        if(discovery.mode.startsWith("signup-")){
          if(name==="wl_platform_pending_signups"){
            discovery.signups=(discovery.signups||0)+1;
            data=discovery.mode==="signup-retry"&&discovery.signups===1?null:discovery.mode==="signup-confirm"&&discovery.activation?[]:[signupRow];
          }
          if(name==="wl_platform_activate_user"){
            if(discovery.activation||req.postDataJSON()?.p_user_id!==USER_ID||discovery.mode==="signup-support")throw Error("Unexpected activation");
            discovery.activation=true;data={ok:true,email:signupRow.email};
          }
        }
        if(discovery.mode==="inventory-retry"&&name==="wl_platform_installer_inventory"){
          discovery.inventory=(discovery.inventory||0)+1;
          data={as_of:now,total:2,items:[computerRow,discovery.inventory===1?computerRow:{...computerRow,id:"second",hostname:"Recovered computer"}]};
        }
        if(invalidLinks.some(([slug,,,,,rpc])=>discovery.mode===slug&&name===rpc))discovery.wrongRead=true;
        if(discovery.mode.startsWith("ticket-")&&name==="wl_ticket_workspace"&&req.postDataJSON()?.p_site){
          discovery.ticketSite=req.postDataJSON().p_site;
          data={role:"operator",staff:[],candidates:[],assignees:[],tickets:discovery.mode==="ticket-denied"&&!discovery.retryTicket?[{id:1,site_id:"wrong",title:"Foreign ticket"}]:[]};
        }
        if(["ticket-cycle","ticket-stale","ticket-wrong-state","ticket-self"].includes(discovery.mode)){
          const self=discovery.mode==="ticket-self";
          const row=discovery.row||{id:71,site_id:SITE_ID,source_kind:"service_fault",title:"Service example",state:self?"resolution_submitted":"assigned",revision:1,assignee:USER_ID,submitted_by:self?USER_ID:null};
          if(name==="wl_ticket_workspace"&&req.postDataJSON()?.p_site)data={role:self?"supervisor":"operator",staff:[],candidates:[],assignees:[],tickets:[row]};
          if(name==="wl_ticket_history")data=discovery.audit||[];
          if(name==="wl_platform_ticket_transition"){
            const a=req.postDataJSON();
            const next={acknowledge:"acknowledged",start:"in_progress",submit:"resolution_submitted"}[a.p_action];
            if(!next||a.p_ticket!=="71"||a.p_revision!==row.revision||a.p_reason!=="Checked locally")throw Error("Unexpected transition scope");
            if(discovery.mode==="ticket-stale"){
              await route.fulfill({status:409,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify({code:"40001",message:"Stale ticket revision"})});return;
            }
            data={...row,state:discovery.mode==="ticket-wrong-state"?row.state:next,revision:row.revision+1,submitted_by:next==="resolution_submitted"?USER_ID:null};
            discovery.row=data;
            discovery.audit=[...(discovery.audit||[]),{id:row.revision,actor:USER_ID,action:a.p_action,reason:a.p_reason,state:data.state,created_at:now}];
          }
        }
        if(discovery.mode.startsWith("ticket-proof-")){
          const key=discovery.mode.slice("ticket-proof-".length),other="cccccccc-cccc-4ccc-8ccc-cccccccccccc";
          const submitted=!["assign","evidence","missing","scope","duplicate"].includes(key);
          const row=discovery.row||{id:71,site_id:SITE_ID,source_kind:"service_fault",title:"Repair example",state:submitted?"resolution_submitted":"created",revision:1,assignee:submitted?other:null,submitted_by:submitted?other:null,verified_by:null};
          const args=req.postDataJSON();
          if(name==="wl_ticket_workspace"&&args?.p_site){
            if(args.p_site!==SITE_ID)throw Error("Unrelated ticket site");
            const shown=key==="actor"&&row.revision>1?{...row,verified_by:other}:row;
            data={role:"supervisor",staff:[],candidates:[],assignees:[{user_id:other,email:"operator@example.invalid"}],tickets:key==="duplicate"?[row,row]:[shown]};
          }
          if(["wl_ticket_history","wl_ticket_evidence_list","wl_ticket_evidence_add","wl_platform_ticket_transition"].includes(name)&&args.p_ticket!=="71")throw Error("Wrong ticket");
          if(name==="wl_ticket_history")data=key==="history"?[]:discovery.audit||[];
          if(name==="wl_ticket_evidence_list")data=key==="scope"?[{source_event_id:9,site_id:SITE_2_ID,available:true,note:"Other location"}]:discovery.refs||[];
          if(name==="wl_ticket_evidence_add"){
            if(args.p_event!=="19"||args.p_note!=="Fixture note"||discovery.attached)throw Error("Unexpected evidence write");
            discovery.attached=true;data=true;
            if(key==="evidence")discovery.refs=[{source_event_id:19,available:true,note:args.p_note}];
          }
          if(name==="wl_platform_ticket_transition"){
            const a=args.p_action,expected={created:"assign",resolution_submitted:key==="reject"?"reject":"verify",verified:"close",closed:"reopen"}[row.state];
            if(a!==expected||args.p_revision!==row.revision||args.p_reason!=="Checked fixture"||(a==="assign"&&args.p_assignee!==other))throw Error("Unexpected audit change");
            const state={assign:"assigned",verify:"verified",close:"closed",reopen:"reopened",reject:"in_progress"}[a];
            data={...row,state,revision:row.revision+1,assignee:a==="reopen"?null:other,submitted_by:["reject","reopen","assign"].includes(a)?null:other,verified_by:["verify","close"].includes(a)?USER_ID:null};
            discovery.audit=[...(discovery.audit||[]),{id:row.revision,actor:USER_ID,action:a,reason:args.p_reason,state,created_at:now}];
            discovery.row=data;
          }
          if(name==="wl_ticket_publish_resolution")throw Error("No publishing");
        }
        if(["visit-cycle","visit-recover","visit-inconsistent","visit-viewer"].includes(discovery.mode)&&["wl_register_visit","wl_depart_visit","wl_close_visit_day","wl_my_visit_day"].includes(name)){
          const a=req.postDataJSON(),id="88888888-8888-4888-8888-888888888888";
          if(a.p_site!==SITE_ID||discovery.mode==="visit-viewer")throw Error("Wrong register scope");
          const day=discovery.day||{...rpcData.wl_my_visit_day,can_close:true};
          if(name==="wl_my_visit_day")data=discovery.mode==="visit-inconsistent"?{...day,open_visits:3}:day;
          if(name==="wl_register_visit"){
            if(a.p_category!=="visitor"||a.p_expected_date!==day.date||!a.p_request)throw Error("Arrival scope");
            const duplicate=!!discovery.request;
            if(duplicate&&a.p_request!==discovery.request)throw Error("Lost retry key");
            discovery.request=a.p_request;
            discovery.day={...day,records:[{id,category:a.p_category,arrived_at:"2026-09-30T08:00:00Z",departed_at:null}],recorded_visits:1,open_visits:1};
            data=discovery.mode==="visit-recover"&&!duplicate?null:{id,date:day.date,duplicate};
          }
          if(name==="wl_depart_visit"){
            if(a.p_visit!==id)throw Error("Departure scope");
            const departed_at="2026-09-30T08:15:00Z";
            discovery.day={...day,records:[{...day.records[0],departed_at}],open_visits:0};
            data={id,departed_at,changed:true};
          }
          if(name==="wl_close_visit_day"){
            if(a.p_date!==day.date||a.p_completeness!=="reviewed"||day.open_visits!==0)throw Error("Closing scope");
            discovery.day=data={...day,status:"closed",can_close:false,can_register:false,closed_at:now,completeness:"reviewed"};
          }
        }
        if(["views-denied","health-denied","control-denied"].includes(discovery.mode)&&["wl_ai_context","wl_my_site_recorders","wl_my_site_diagnosis","wl_camera_config_snapshot","wl_request_config_snapshot"].includes(name))discovery.unscoped=true;
        if(discovery.mode==="camera-first"){
          if(name==="wl_onboarding_advance")discovery.advanced=true;
          if(name==="wl_ai_setup_camera"){
            const args=req.postDataJSON();
            data={ok:true,camera:{id:args.p_camera_id,name:args.p_name,purpose:"wrong",monitor:args.p_monitor}};
          }
        }
        if(["camera-edit","secondary-choice"].includes(discovery.mode)){
          if(name==="wl_onboarding_advance")discovery.advanced=true;
          if(name==="wl_ai_setup_camera"){
            const args=req.postDataJSON();
            discovery.saved=(discovery.saved||[]).concat(args);
            data={ok:true,camera:{id:args.p_camera_id,name:args.p_name,purpose:args.p_purpose,monitor:args.p_monitor}};
          }
          if(name==="wl_ai_context"&&discovery.saved)data={...data,cameras:data.cameras.map(c=>discovery.mode==="secondary-choice"?(c.id==="c3"?{...c,monitor:true}:c):c.id==="c1"?{...c,name:"Front door"}:c)};
        }
      }
      if(req.method()==="POST"&&discovery?.mode==="queue-cycle"){
        const args=req.postDataJSON();
        if(name==="wl_operations_incidents_v2"){
          if(args.p_site_id!==SITE_ID||args.p_days!==90)throw Error("Wrong queue scope");
          data=[{...evidenceRow,review_status:discovery.outcome||"open"}];
        }
        if(name==="wl_operations_incident_detail")data={...incidentFixtures.wl_operations_incident_detail,incident:{...evidenceRow,status:discovery.outcome||"open"}};
        if(name==="wl_acknowledge_operations_incident"||name==="wl_resolve_operations_incident"){
          if(args.p_id!==872||name.includes("resolve")!==(discovery.outcome==="acknowledged"))throw Error("Wrong queue action");
          discovery.outcome=discovery.outcome?"resolved":"acknowledged";
          data={...evidenceRow,status:discovery.outcome};
        }
      }
      if(req.method()==="POST"&&["media-match","media-late","only-later","image-recovery","image-other","image-order"].includes(discovery?.mode)&&name==="wl_incident_media"){
        const args=req.postDataJSON();
        const frame={event_id:"1",at:evidenceRow.started_at,source:"live_after_event",type:"image/png",total:2};
        const frames=[frame,{...frame,event_id:"2",at:evidenceRow.ended_at,source:"recorder_archive"}];
        const scope={incident_id:872,site_id:SITE_ID,camera_id:"fixture-cam",recorder_id:"box1"};
        if(args.p_site!==SITE_ID||String(args.p_incident)!=="872")throw Error("Wrong incident request");
        data=args.p_event?{...scope,...frames[Number(args.p_event)-1],image_b64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="}:{...scope,frames,channel:"1",events:2,clips:[],start_at:evidenceRow.started_at,end_at:evidenceRow.ended_at};
        if(!args.p_event&&["only-later","image-recovery","image-other"].includes(discovery.mode)){
          data.frames=[{...frame,at:evidenceRow.started_at,total:1,...(discovery.mode==="image-other"?{camera_id:"unrelated"}:{})}];
        }
        if(!args.p_event&&discovery.mode==="image-order")data.frames=[frames[1],frames[0]];
        if(args.p_event){
          discovery.imageLoads=(discovery.imageLoads||0)+1;
          if(discovery.mode==="image-recovery"&&discovery.imageLoads===1)data.image_b64="YWJj";
        }
        if(discovery.mode==="media-late"&&!args.p_event){
          discovery.reads=(discovery.reads||0)+1;
          if(discovery.reads===1)data={...data,end_at:now,frames:[]};
        }
      }
      if(discovery?.mode==="equipment-block"&&name==="wl_recorder_board")discovery.unscoped=true;
      if(discovery?.mode?.startsWith("report-pin-")&&name==="wl_platform_site_history"&&req.method()==="POST"){
        const args=req.postDataJSON();
        if(args.p_tenant_id!==TENANT_ID||args.p_site_id!==SITE_ID)throw Error("Wrong report scope");
        if(args.p_kind==="report"){
          discovery.detailHit=true;
          data={id:args.p_record_id,site_id:SITE_ID,date:"2026-08-31",revision:4,summary:"Different revision"};
        }else if(args.p_kind==="reports"){
          discovery.libraryHit=args.p_offset;
          data={site_id:SITE_ID,total:31,items:[{id:"older",report_date:"2026-08-31",revision:4}]};
        }
      }
      if(discovery?.mode==="library-return"&&name==="wl_platform_site_history"&&req.method()==="POST"){
        const args=req.postDataJSON();
        if(args.p_tenant_id!==TENANT_ID||args.p_site_id!==SITE_ID)throw Error("Wrong report scope");
        if(args.p_kind==="reports"){
          if(args.p_offset===30)discovery.pages=(discovery.pages||0)+1;
          if(![0,30].includes(args.p_offset))throw Error("Unexpected page");
          data={site_id:SITE_ID,total:31,items:args.p_offset===0?Array.from({length:30},(_,i)=>({id:"daily-"+i,report_date:"2026-09-"+String(30-i).padStart(2,"0"),revision:1})):
            [{id:"older",site_id:discovery.pages===1?SITE_2_ID:SITE_ID,report_date:"2026-08-31",revision:3}]};
        }else if(args.p_kind==="report"){
          discovery.opens=(discovery.opens||0)+1;
          data={id:args.p_record_id,site_id:SITE_ID,date:"2026-08-31",revision:discovery.opens===1?2:3,business_evidence:{has_measurements:true},summary:discovery.opens===1?"Unverified revision":"Confirmed report"};
        }
      }
      if(discovery?.mode==="conversation-scope"&&name==="wl_platform_site_history"&&req.method()==="POST"){
        const args=req.postDataJSON();
        if(args.p_tenant_id!==TENANT_ID||args.p_site_id!==SITE_ID||args.p_reason!=="Case 122")throw Error("Unexpected review context");
        data=args.p_kind==="chats"?{site_id:SITE_ID,items:[{id:"requested",title:"Test case"}],total:1}:{site_id:SITE_ID,id:"different",title:"Wrong thread",messages:[]};
      }
      if(discovery?.mode?.startsWith("invite-")&&["wl_accept_invite","wl_bootstrap_tenant","wl_bootstrap_tenant_with_crm"].includes(name))discovery.unscoped=true;
      if(discovery?.mode==="people-viewer"&&/^wl_my_(people|face|attendance|headcount)/.test(name))discovery.unscoped=true;
      if(discovery?.mode==="plan-viewer"&&["wl_customer_documents","wl_billing_overview"].includes(name))discovery.unscoped=true;
      if(req.method()==="POST"&&discovery?.mode==="home-scope-retry"&&name==="wl_my_report_snapshot"){
        if(req.postDataJSON().p_date!==dayKey)throw Error("Unrequested report fallback");
        discovery.homeReads=(discovery.homeReads||0)+1;
        data=discovery.homeReads===1?{...gapSnapshot,site_id:SITE_2_ID}:gapSnapshot;
      }
      if(req.method()==="POST"&&discovery?.mode?.startsWith("saved-day-")&&name==="wl_my_report_snapshot"){
        const args=req.postDataJSON();
        if(args.p_site_id!==SITE_ID||args.p_date!==dayKey)throw Error("Saved day changed scope");
        discovery.reads=(discovery.reads||0)+1;
        if(discovery.reads===1)data=discovery.mode==="saved-day-missing"?null:{...gapSnapshot,revision:2};
        else if(discovery.reads===2&&discovery.mode!=="saved-day-missing"){
          data=discovery.mode==="saved-day-stale"?{...revisedReport,revision:1}:discovery.mode==="saved-day-site"?{...revisedReport,site_id:SITE_2_ID}:discovery.mode==="saved-day-id"?{...revisedReport,report_id:"wrong"}:{...revisedReport,report_date:"2026-09-29"};
        }else data=revisedReport;
      }
      if(req.method()==="POST"&&discovery?.mode==="period-retry"&&name==="wl_my_saved_report_period"){
        const args=req.postDataJSON();
        if(args.p_site!==SITE_ID||args.p_days!==7)throw Error("Period scope");
        discovery.periodReads=(discovery.periodReads||0)+1;
        data=discovery.periodReads===1?{...periodFixture,days:[{...periodFixture.days[0],site_id:SITE_2_ID},...periodFixture.days.slice(1)]}:periodFixture;
      }
      if(discovery?.mode==="month-scope"&&name==="wl_my_report_window"&&req.method()==="POST")discovery.windowArgs=req.postDataJSON();
      if(["removal-review","removal-viewer","site-scope","equipment-role"].includes(discovery?.mode)&&["wl_remove_site","wl_ai_setup_camera","wl_platform_site_code","wl_issue_code"].includes(name))discovery.unscoped=true;
      if(discovery?.mode==="equipment-role"&&["wl_platform_installer_inventory","wl_platform_site_history","wl_platform_site_code"].includes(name))discovery.unscoped=true;
      if(discovery?.mode==="site-scope"&&name==="wl_platform_installer_inventory"){
        discovery.inventory=(discovery.inventory||0)+1;
        data=discovery.inventory===1?null:{total:4,items:[
          {id:"wrong",tenant_id:SITE_ID,site_id:SITE_2_ID,hostname:"Other customer",bound_recorders:2},
          {id:"old",tenant_id:TENANT_ID,site_id:SITE_ID,hostname:"Other location",bound_recorders:1},
          {id:"valid",tenant_id:TENANT_ID,site_id:SITE_2_ID,hostname:"Dock computer",bound_recorders:1,connected:true}]};
      }
      if(discovery?.mode==="directory-return"&&name==="wl_platform_tenants"&&req.method()==="POST"){
        const {p_offset,p_limit,p_search,p_status}=req.postDataJSON();
        if(p_limit!==200||![0,200].includes(p_offset))throw Error("Unexpected directory page");
        if(p_offset===200){
          if(p_search!=="Example"||p_status!=="active")throw Error("Applied filters lost");
          discovery.nextPage=(discovery.nextPage||0)+1;
          data={total:201,items:discovery.nextPage===1?[]:[{id:TENANT_ID,name:"Example business",subscription_status:"active"}]};
        }else data={total:201,items:Array.from({length:200},(_,i)=>({id:"fixture-"+i,name:"Example "+i,subscription_status:"active"}))};
      }
      if(discovery?.mode==="queue-pages"&&name==="wl_platform_tenants"&&req.method()==="POST"){
        const {p_offset,p_limit}=req.postDataJSON();
        if(p_limit!==200||![0,200].includes(p_offset))throw Error("Bad page request");
        data={total:201,items:p_offset===0?Array.from({length:200},(_,i)=>({id:"account-"+i,name:"Account "+i,subscription_status:i<21?"trialing":"active"})):[{id:TENANT_ID,name:"Final account",subscription_status:"past_due"}]};
      }
      if(discovery?.mode==="setup-code"&&req.method()==="POST"){
        if(name==="wl_issue_code"){
          if(req.postDataJSON().p_site_id!==SITE_ID)throw Error("Incorrect site");
          discovery.issued=(discovery.issued||0)+1;
          data={code:"WL-1111-2222"};
        }
        if(name==="wl_sites"){
          discovery.checked=(discovery.checked||0)+(discovery.issued?1:0);
          data=[{...sites[0],has_open_code:Boolean(discovery.issued),open_code:!discovery.issued?null:discovery.checked===1?"WL-AAAA-BBBB":"WL-1111-2222"},{...sites[1],open_code:"WL-CCCC-DDDD"}];
        }
      }
      if(discovery?.mode==="create-verify"&&req.method()==="POST"){
        if(name==="wl_platform_setup_customer"){
          discovery.creates=(discovery.creates||0)+1;
          data={tenant_id:TENANT_ID,site_id:SITE_ID,code:"WL-AAAA-BBBB",expires_at:"2032-01-01T00:00:00Z"};
        }
        if(name==="wl_platform_tenant"){
          discovery.reads=(discovery.reads||0)+1;
          data={tenant:{id:TENANT_ID,name:"Example business"},sites:[{id:SITE_ID,name:"Main site",timezone:"Asia/Karachi"}],members:[{role:"owner",email:discovery.reads===1?"other@example.test":"owner@example.test"}]};
        }
      }
      if(discovery?.mode==="same-site-name"&&req.method()==="POST"){
        if(name==="wl_add_site"){discovery.added=true;data={site_id:SITE_2_ID}}
        if(name==="wl_sites")data=discovery.added?[sites[0],{...sites[1],name:sites[0].name},{...sites[0],id:"last-site"}]:[sites[0]];
        if(name==="wl_ai_context")data={...context,site:{id:SITE_2_ID}};
      }
      if(name==="wl_platform_site_history"&&req.method()==="POST"&&req.postDataJSON()?.p_kind==="setup_progress"){
        const args=req.postDataJSON(),second=args.p_site_id===SITE_2_ID;
        if(args.p_tenant_id!==TENANT_ID||![SITE_ID,SITE_2_ID].includes(args.p_site_id))throw Error("Missing authorized scope");
        const wrong=second&&!discovery.badSite;
        if(wrong)discovery.badSite=true;
        data={tenant_id:TENANT_ID,site_id:wrong?SITE_ID:args.p_site_id,as_of:"2026-10-01T08:00:00Z",codes:{available:1,redeemed:0},
          installations:{recent:second?1:0,registered:second?1:0},recorders:second?[{id:"dock",name:"Dock recorder",recent:true,requires_setup:false}]:[],
          cameras:second?[{id:"c-1",recorder_id:"dock",name:wrong?"Wrong site camera":"Dock door",last_capture:null,signal_expected:true},
          {id:"c-2",recorder_id:"dock",name:"Office camera",last_capture:"2026-10-01T07:55:00Z"}]:[],
          latest_report:second?{id:"saved-a",date:dayKey,revision:2}:null};
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(data),
        headers: { "access-control-allow-origin": "*" },
      });
      return;
    }

    if (url.pathname === "/auth/v1/user") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session.user) });
      return;
    }

    if (url.pathname.startsWith("/rest/v1/")) {
      const table = decodeURIComponent(url.pathname.slice("/rest/v1/".length)).split("/")[0];
      const data = Object.prototype.hasOwnProperty.call(tableData, table) ? tableData[table] : [];
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
      return;
    }

    if (url.pathname.startsWith("/functions/v1/")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          conversation_id: "visual-qa-conversation",
          answer: "Visual QA fixture answer.",
        }),
      });
      return;
    }

    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
}

const routes = [
  { slug: "register", path: `/people/?site=${SITE_ID}`, ready: "Daily People register", expect: ["No visit records for this date.", "Report for 2026-09-30"] },
  { slug: "home", path: `/home/?site=${SITE_ID}`, ready: "Needs attention" },
  { slug: "attention", path: `/notifications/?site=${SITE_ID}`, ready: "What needs your attention" },
  { slug: "insights", path: `/analytics/?site=${SITE_ID}`, ready: "Business measurements", expect: ["7 completed business days","Reception peak","Peak counts describe individual views, not site-wide totals.","Daily peak in one view; missing days are not zero.","Striped columns are unverified.","Meeting room peak","No confirmed count for this area during these business days."] },
  { slug: "reports", path: `/reports/?view=yesterday&site=${SITE_ID}`, ready: "Recommended action" },
  { slug: "ask", path: `/ai/?site=${SITE_ID}`, ready: "Ask WatchLog about Harbour Branch" },
  { slug: "cameras", path: `/control-room/?site=${SITE_ID}`, ready: "Cameras & evidence at Harbour Branch" },
  { slug: "saved-video", path: `/archive/?site=${SITE_ID}`, ready: "Find earlier activity at Harbour Branch" },
  { slug: "setup", path: `/setup/?site=${SITE_ID}`, ready: "Set up Harbour Branch with WatchLog" },
  { slug: "settings", path: `/settings/?site=${SITE_ID}`, ready: "Account and sites" },
  { slug: "health", path: `/site-health/?site=${SITE_ID}`, ready: "Can WatchLog observe this site?", expect: ["1 item need checking"], expectDesktop: ["Recording confirmed"] },
  { slug: "incidents", path: `/incidents/?site=${SITE_ID}`, ready: "Security review for" },
  { slug: "delivery", path: `/reports/delivery/?site=${SITE_ID}`, ready: "Report delivery" },
  { slug: "team", path: `/team/?site=${SITE_ID}`, ready: "Who has access" },
  { slug: "activity-rules", path: `/analytics/studio/?site=${SITE_ID}`, ready: "Activity Rules" },
  { slug: "camera-settings", path: `/site-control/?site=${SITE_ID}`, ready: "Camera channels" },
  { slug: "account", path: `/settings/account/?site=${SITE_ID}`, ready: "Account and plan" },
  { slug: "control-room-all-sites", path: "/control-room/advanced/", ready: "See what needs attention across every site." },
  { slug: "operations-report", path: `/control-room/reports/?site=${SITE_ID}`, ready: "operations report" },
  { slug: "evidence", path: `/incidents/evidence/?site=${SITE_ID}`, ready: "Camera evidence" },
];

// The restaurant scenario re-checks the surfaces whose semantics differ by site type.
const restaurantRoutes = [
  { slug: "home-restaurant", path: `/home/?site=${SITE_ID}`, ready: "Dining sessions and service", expect: ["Estimated dining covers"] },
  { slug: "insights-restaurant", path: `/analytics/?site=${SITE_ID}`, ready: "Reconciled service-day comparison", expect: ["Average estimated covers per qualifying day", "6 of 7 requested completed service days with qualifying sessions"] },
  { slug: "reports-restaurant", path: `/reports/?view=yesterday&site=${SITE_ID}`, ready: "When was it busiest?" },
  { slug: "reports-restaurant-week", path: `/reports/?view=week&site=${SITE_ID}`, ready: "Demand across the period" },
];
// System Health with coverage that really is complete: the only case where "No unverified period today"
// may appear.
const fullyVerifiedOverrides = {
  wl_ai_context: { ...context, coverage: { coverage_ratio: 1, classes: { live_seconds: 86400, recovered_seconds: 0, unverified_seconds: 0 } } },
};
const fullyVerifiedRoutes = [
  { slug: "health-fully-verified", path: `/site-health/?site=${SITE_ID}`, ready: "No unverified period today" },
];

// Multi-recorder visual truth fixture: two physical recorders both expose Channel 1.
// Recorder B is unavailable, so the UI should show one recorder root cause affecting its
// cameras while Recorder A remains available. Recent events intentionally share Channel 1
// and must stay attached to their canonical camera UUIDs.
const multiRecorderOverrides = {
  wl_ai_context: {
    ...context,
    facts_version: "watchlog-ai-context-v9",
    // What wl_ai_context serves on a multi-recorder site: no site-wide recorder identity or profile.
    recorder: null,
    capabilities: {},
    capability_known: false,
    recorders: [
      { id: "rec-a", name: "Main building recorder", state: "healthy", issue: null, checked_at: "2026-10-01T07:58:00Z", camera_count: 2, camera_ids: ["c1","c2"] },
      { id: "rec-b", name: "Loading area recorder", state: "offline", issue: "connection", checked_at: "2026-10-01T07:57:00Z", camera_count: 2, camera_ids: ["c3","c4"] },
    ],
    cameras: [
      { id: "c1", recorder_id: "rec-a", channel: 1, name: "Main entrance", monitor: true, health_state: "operational", recording_state: "recording", purpose: "entrance" },
      { id: "c2", recorder_id: "rec-a", channel: 2, name: "Service area", monitor: true, health_state: "operational", recording_state: "recording", purpose: "queue" },
      { id: "c3", recorder_id: "rec-b", channel: 1, name: "Rear access", monitor: true, health_state: "offline", recording_state: "unknown", purpose: "rear_access" },
      { id: "c4", recorder_id: "rec-b", channel: 2, name: "Storage corridor", monitor: true, health_state: "unknown", recording_state: "unknown", purpose: "storage" },
    ],
    faults: [
      { id: "recorder-fault", camera: "Rear access", reason: "nvr_unreachable", severity: "warning" },
    ],
    recent_events: [
      { event_id: "event-rec-a-ch1", camera_id: "c1", recorder_id: "rec-a", channel: 1, camera: "Main entrance", event_type: "person", device_ts: "2026-10-01T07:55:00Z", recovered: false },
      { event_id: "event-rec-b-ch1", camera_id: "c3", recorder_id: "rec-b", channel: 1, camera: "Rear access", event_type: "vehicle", device_ts: "2026-10-01T07:50:00Z", recovered: false },
    ],
  },
  wl_my_site_recorders: {
    enabled: true,
    site_id: SITE_ID,
    recorders: [
      { id: "rec-a", name: "Main building recorder", state: "healthy", issue: null, checked_at: "2026-10-01T07:58:00Z", camera_count: 2, camera_ids: ["c1","c2"] },
      { id: "rec-b", name: "Loading area recorder", state: "offline", issue: "connection", checked_at: "2026-10-01T07:57:00Z", camera_count: 2, camera_ids: ["c3","c4"] },
    ],
  },
  // Site Control: the recorder-aware diagnosis (0155). Mixed recorders, both with a Channel 1, no
  // site-wide recorder profile. Recorder B is unidentified.
  wl_my_site_diagnosis: {
    site_control_enabled: true, role: "owner", tiers: { read: true, recommend: true, approve: true },
    recorder_count: 2, multi_recorder: true, recorder: null, capabilities: null, capability_known: false,
    connectivity: { agent_online: true, last_seen: "2026-10-01T07:58:00Z" },
    recorders: [
      { recorder_id: "rec-a", display_name: "Main building recorder", is_primary: true, vendor: "Hikvision", model: "NVR", firmware: null, identified: true, capability_known: true, camera_count: 2,
        cameras: [
          { camera_id: "c1", channel: "1", name: "Main entrance", purpose: "entrance", health_state: "operational", video_loss: false, recording_state: "recording" },
          { camera_id: "c2", channel: "2", name: "Service area", purpose: "queue", health_state: "operational", video_loss: false, recording_state: "recording" },
        ] },
      { recorder_id: "rec-b", display_name: "Loading area recorder", is_primary: false, vendor: null, model: null, firmware: null, identified: false, capability_known: false, camera_count: 2,
        cameras: [
          { camera_id: "c3", channel: "1", name: "Rear access", purpose: "rear_access", health_state: "offline", video_loss: false, recording_state: "unknown" },
          { camera_id: "c4", channel: "2", name: "Storage corridor", purpose: "storage", health_state: "unknown", video_loss: false, recording_state: "unknown" },
        ] },
    ],
    cameras: [
      { camera_id: "c1", recorder_id: "rec-a", recorder_name: "Main building recorder", channel: "1", name: "Main entrance", purpose: "entrance" },
      { camera_id: "c2", recorder_id: "rec-a", recorder_name: "Main building recorder", channel: "2", name: "Service area", purpose: "queue" },
      { camera_id: "c3", recorder_id: "rec-b", recorder_name: "Loading area recorder", channel: "1", name: "Rear access", purpose: "rear_access" },
      { camera_id: "c4", recorder_id: "rec-b", recorder_name: "Loading area recorder", channel: "2", name: "Storage corridor", purpose: "storage" },
    ],
    faults: [{ camera_id: "c3", recorder_id: "rec-b", camera: "Rear access", reason: "nvr_unreachable" }],
  },
  // Watch AI: a saved recorder card exactly as the multi-recorder guided answer used to write it
  // (no capability_known), which rendered "WatchLog support: Checked".
  wl_ai_messages: [
    { id: "m1", role: "user", content: "Check my recorders", payload: {} },
    { id: "m2", role: "assistant", content: "This site has 2 configured recorders.", payload: { cards: [{ type: "recorder", title: "Recorders", data: { recorders: [
      { id: "rec-a", name: "Main building recorder", state: "healthy", issue: null, camera_count: 2 },
      { id: "rec-b", name: "Loading area recorder", state: "offline", issue: "connection", camera_count: 2 },
    ] } }] } },
  ],
};
const RAW_PROFILE = /MediaProfile|legacy-profile/i;
const multiRecorderRoutes = [
  { slug: "health-multi-recorder", path: `/site-health/?site=${SITE_ID}`, ready: "Loading area recorder",
    expect: ["1 recorder needs attention", "Check that the recorder is powered"], expectDesktop: ["Recording confirmed"],
    forbid: ["Check the camera's power and cable"] },
  { slug: "cameras-multi-recorder", path: `/control-room/?site=${SITE_ID}`, ready: "Main building recorder" },
  { slug: "camera-settings-multi-recorder", path: `/site-control/?site=${SITE_ID}`, ready: "Loading area recorder",
    expect: ["Main building recorder", "Rear access", "Storage corridor"],
    forbid: [RAW_PROFILE, "Verified on your camera system", "Configurable"] },
  { slug: "ask-multi-recorder", path: `/ai/?site=${SITE_ID}&conversation=conv-1`, ready: "Loading area recorder",
    expect: ["Not yet confirmed"], forbid: ["Checked"] },
];
// A profile-named 5.0.x site behind one unavailable recorder, in the exact 0152 wl_ai_context shape:
// the cameras list carries the customer name "Camera N", while each fault carries the raw camera name
// and no camera id. The recorder is one issue; no extra camera rows and no raw profile names.
const profileRecorderRows = [
  { id: "rec-a", name: "Recorder", state: "offline", issue: "connection", checked_at: "2026-10-01T07:57:00Z", camera_count: 2, camera_ids: ["c1","c2"] },
];
const profileRecorderOverrides = {
  wl_ai_context: {
    ...context,
    facts_version: "watchlog-ai-context-v9",
    recorders: profileRecorderRows,
    cameras: [
      { id: "c1", recorder_id: "rec-a", channel: "1", name: "Camera 1", monitor: true, health_state: "offline", recording_state: "unknown", purpose: "entrance" },
      { id: "c2", recorder_id: "rec-a", channel: "2", name: "Camera 2", monitor: true, health_state: "offline", recording_state: "unknown", purpose: "queue" },
    ],
    faults: [
      { camera: "MediaProfile_Channel1_MainStream", reason: "nvr_unreachable" },
      { camera: "MediaProfile_Channel2_MainStream", reason: "nvr_unreachable" },
    ],
  },
  wl_my_site_recorders: { enabled: true, site_id: SITE_ID, recorders: profileRecorderRows },
};
const profileRecorderRoutes = [
  { slug: "health-profile-named-recorder", path: `/site-health/?site=${SITE_ID}`, ready: "1 recorder needs attention",
    expect: ["Check that the recorder is powered"],
    forbid: [RAW_PROFILE, "Camera system unreachable", "Check the camera's power and cable"] },
];
// A recorder storage issue does not stop WatchLog observing the cameras: an independent video loss keeps
// its camera advice, and a healthy recording camera is not marked as needing attention.
const storageRecorderRows = [
  { id: "rec-a", name: "Recorder", state: "attention", issue: "storage", checked_at: "2026-10-01T07:57:00Z", camera_count: 2, camera_ids: ["c1","c2"] },
];
const storageRecorderOverrides = {
  wl_ai_context: {
    ...context,
    facts_version: "watchlog-ai-context-v9",
    recorders: storageRecorderRows,
    cameras: [
      { id: "c1", recorder_id: "rec-a", channel: "1", name: "Gate", monitor: true, signal_status: "disconnected", health_state: "offline", recording_state: "not_recording", purpose: "entrance" },
      { id: "c2", recorder_id: "rec-a", channel: "2", name: "Yard", monitor: true, health_state: "operational", recording_state: "recording", purpose: "storage" },
    ],
    faults: [{ camera: "Gate", reason: "video_loss" }],
  },
  wl_my_site_recorders: { enabled: true, site_id: SITE_ID, recorders: storageRecorderRows },
};
const storageRecorderRoutes = [
  // A non-blocking storage issue does not take the lead from an independent camera fault (77fa11b3).
  { slug: "health-recorder-storage", path: `/site-health/?site=${SITE_ID}`, ready: "Monitoring needs attention",
    expect: ["Check the recorder's storage drive", "Gate · Camera disconnected", "The recorder has lost this camera. Check its power and cable."],
    forbid: ["1 recorder needs attention"] },
];
// Phase 28: each business site type renders its own operating story from the same governed day.
const siteTypeRoutes = (type, home, dayNoun, week = "A period comparison is not available for this site yet.") => [
  { slug: `home-${type}`, path: `/home/?site=${SITE_ID}`, ready: home, expect: ["People seen by area","Highest observed count","A dash means the count is not confirmed."] },
  { slug: `insights-${type}`, path: `/analytics/?site=${SITE_ID}`, ready: "Business measurements", expect: ["7 completed business days","People, vehicle movements and area activity are different measurements."] },
  { slug: `reports-${type}`, path: `/reports/?view=yesterday&site=${SITE_ID}`, ready: `${dayNoun[0].toUpperCase()}${dayNoun.slice(1)} activity` },
  { slug: `reports-${type}-week`, path: `/reports/?view=week&site=${SITE_ID}`, ready: week },
  { slug: `ask-${type}`, path: `/ai/?site=${SITE_ID}`, ready: "Ask WatchLog about" },
  { slug: `setup-${type}`, path: `/setup/?site=${SITE_ID}`, ready: "Set up" },
];
const warehouseRoutes = siteTypeRoutes("warehouse", "Loading-dock peak", "working day", "Area activity vs the previous period");
const factoryRoutes = siteTypeRoutes("factory", "Production-area peak", "shift day");
const retailRoutes = siteTypeRoutes("retail", "Checkout-area peak", "trading day");
const dayKey=reportSnapshot.report_date;
const gapSnapshot={
  ...reportSnapshot, site_id:SITE_ID, payload:{
    meta:{site_id:SITE_ID,date:dayKey},incidents:reportSnapshot.payload.incidents,
    business_measurements:{schema:"business-measurements-v1",site_id:SITE_ID,date:dayKey,measurements:[],
      coverage:{known:true,coverage_basis:"wall_time",coverage_ratio:0.99}},
    review_completeness:{schema:"review-completeness-v1",status:"provisional",expected_hours:11,saved_hours:0,qualified_hours:0,expected_quarter_hours:44,complete_quarter_hours:0}
  }
};
const reportPath="/reports/?site="+SITE_ID+"&view=yesterday&date="+dayKey;
const zeroMeasure={key:"queue",label:"Observed queue",unit:"people",value:0,denominator:2,denominator_unit:"observations"};
const revisedReport={...gapSnapshot,revision:3,payload:{...gapSnapshot.payload,
  review_completeness:{...gapSnapshot.payload.review_completeness,saved_hours:2,complete_quarter_hours:1},
  business_measurements:{...gapSnapshot.payload.business_measurements,measurements:[zeroMeasure]}}};
assert.equal(savedDayStatus(gapSnapshot,SITE_ID,dayKey),"empty");
assert.equal(savedDayStatus(revisedReport,SITE_ID,dayKey),"partial");
assert.equal(savedDayStatus(revisedReport,SITE_2_ID,dayKey),"unknown");
const fullDay={...revisedReport.payload.review_completeness,status:"reviewed",saved_hours:11,qualified_hours:11,complete_quarter_hours:44};
const classify=delta=>savedDayStatus({...revisedReport,payload:{...revisedReport.payload,review_completeness:{...fullDay,...delta}}},SITE_ID,dayKey);
assert.equal(classify({}),"reviewed");
assert.equal(classify({qualified_hours:12}),"unknown");
assert.equal(classify({complete_quarter_hours:43}),"partial");
assert.equal(classify({source_basis:"saved_interval_hours",source_available:false}),"partial");
assert.equal(classify({status:"not_eligible"}),"ineligible");
const periodFixture={schema:"saved-report-period-v1",site_id:SITE_ID,end_date:dayKey,days_requested:7,saved_days:2,qualified_days:1,completed_scheduled_days:5,
  days:Array.from({length:7},(_,i)=>({date:"2026-09-"+(30-i),calendar_state:"scheduled",report_id:i<2?"daily"+i:null,revision:i<2?3:null,status:i===0?"provisional":i===1?"unqualified":"missing",measurements:i===0?[zeroMeasure]:[]}))};
const setupSteps=["map_cameras","recommendation","approval"].map(key=>({key,done:true}));
const mappedSite={...multiRecorderOverrides.wl_ai_context,site:{id:SITE_ID},business_context:{captured:true},onboarding:{site_id:SITE_ID,steps:setupSteps}};
const accountView={wl_platform_pending_signups:[],wl_platform_me:{role:"platform_admin"},wl_platform_management_overview:{sites:[],finance:null},wl_platform_tenants:{items:[],total:0},wl_platform_tenant:{tenant:{id:TENANT_ID,name:"QA account"},sites,members:[],audit:[{created_at:"2026-12-15T11:12:00Z",action:"customer_conversation_read",actor_role:"platform_admin"}]}};
const peopleOps={wl_my_people_settings:{site_id:SITE_ID,enabled:true},wl_my_people:[],wl_my_people_invites:[],wl_ai_context:mappedSite};
const accountPlan={wl_trial_status:{status:"active",plan:"standard"},wl_billing_plans:[{plan:"example",amount_minor:100,currency:"PKR",interval:"month",is_draft:true}],wl_entitlement:{reporting_enabled:true},wl_billing_overview:{plan:"standard",transactions:[],subscription:{cancel_at_period_end:true,current_period_end:"2030-02-01T00:00:00Z"}},wl_customer_documents:{invoices:[],contracts:[]}};
const cameraAccount={...accountView,wl_platform_tenant:{tenant:{id:TENANT_ID,name:"QA account"},sites,members:[]},wl_platform_camera_features:{tenant_id:TENANT_ID,site_id:SITE_ID,managed:true,cameras:[{id:"door",name:"Entry camera",channel:2,configured:true}],features:[],unreconciled:[]}};
const approvalPath="/admin/tenants/?tenant="+TENANT_ID+"&site="+SITE_ID+"&tab=billing&billing=features&camera=";
const awaitingComputer={...context,connectivity:{agent_online:false},business_context:{captured:true},onboarding:{steps:[]}};
const misplacedWindow={...restaurantOverrides.wl_my_report_window,saved_reports:[{service_date:"2026-09-23",summary:"Outside reporting range"}]};
// A sparse week across a leap day is valid. Prior rows cannot bleed into it.
const leapWeek={site_id:SITE_ID,days:7,period:{start_service_date:"2024-02-25",end_service_date:"2024-03-02",previous_start_service_date:"2024-02-18",previous_end_service_date:"2024-02-24"},saved_reports:[{service_date:"2024-02-29"}],previous_saved_reports:[{service_date:"2024-02-24"}]};
assert.equal(scopedWindow(leapWeek,SITE_ID,7,"2024-03-02"),true);
assert.equal(scopedWindow(leapWeek,SITE_2_ID,7),false);
assert.equal(scopedWindow(leapWeek,SITE_ID,30),false);
assert.equal(scopedWindow(leapWeek,SITE_ID,7,"2024-03-03"),false);
for(const delta of [
  {saved_reports:[{service_date:"2024-02-30"}]},
  {previous_saved_reports:[{service_date:"2024-02-25"}]},
  {previous_saved_reports:[{service_date:"2024-02-24",site_id:SITE_2_ID}]},
  {structured_restaurant_metrics:{days:7,site_id:SITE_2_ID}},
  {saved_reports:[...leapWeek.saved_reports,...leapWeek.saved_reports]},
  {structured_restaurant_metrics:{daily:[{service_date:"2024-03-03"}]}},
  {structured_restaurant_metrics:{daily:[{service_date:"2024-03-01",site_id:SITE_2_ID}]}},
  {structured_restaurant_metrics:{period:{start_service_date:"2024-02-24",end_service_date:"2024-03-01"}}},
  {period:{...leapWeek.period,start_service_date:"2024-02-24"}}
])assert.equal(scopedWindow({...leapWeek,...delta},SITE_ID,7),false);
const supportSample={id:71,tenant_id:TENANT_ID,role:"platform_support",reason:"Example request",started_at:"2026-10-01T07:58:00Z",expires_at:"2026-10-01T08:14:00Z",
 customer:{tenant:{id:TENANT_ID,name:"Example customer"},sites,members:[{user_id:"example",email:"hidden@example.test"}]},
 commercial:{invoices:[],support_notes:[{id:"note",note:"Private example"}]}};
const focusedSupport="/admin/support/?session=71&tenant="+TENANT_ID+"&site="+SITE_ID;
const pilotOK={schema:"association-pilot-v1",site_id:SITE_ID,applicable:true,can_edit:true,inventory:[],revision:0,mapping:{},checks:{},activation:"not_performed",status:"not_prepared"};
const evidenceRow={id:872,site_id:SITE_ID,camera_id:"fixture-cam",camera:"West door",incident_type:"restricted_area_activity",review_status:"open",severity:"critical",lifecycle_state:"report_ready",summary:{footage_status:"not_requested"},started_at:"2026-10-01T06:15:00Z",ended_at:"2026-10-01T06:38:32Z"};
const incidentFixtures={wl_operations_incidents_v2:[evidenceRow],wl_operations_incident_detail:{incident:evidenceRow,evidence:{stills:[],clips:[]},lifecycle:[]},wl_my_incident_review:{incident_id:872,moments:[]}};
const incidentPath=`/incidents/?site=${SITE_ID}&incident=872`;
const opsFixture={...accountView,wl_platform_operations:{sites:[]},wl_recorder_board:{as_of:now,sites:[{site_id:SITE_ID,tenant_id:TENANT_ID,customer:"Example business",site:"Test office",open:2,unassigned:0,recorders:[true,false].map((primary,i)=>({id:"box"+i,name:"Recorder "+i,primary,connected:primary?true:null,checked:null,discovered:primary?1:null,cameras:[{id:"view"+i,name:"Channel view "+i,channel:"1",monitored:primary,open:i?2:0}]}))}]}};
const ticketAccess={...accountView,wl_ticket_workspace:{sites:[{site_id:SITE_ID,site:"Office",tenant:"Sample",role:"operator"}]},wl_my_ticket_alerts:[],wl_ticket_sla_get:[]};
const queueCamera="22222222-2222-4222-8222-333333333333";
const queueUrl="/incidents/?site="+SITE_ID+"&queue=unresolved&camera="+queueCamera;
const queueRows=[{...evidenceRow,camera_id:queueCamera,review_status:"acknowledged"},{...evidenceRow,id:873,camera:"Other input"},{...evidenceRow,id:874,camera_id:queueCamera,camera:"Old incident",review_status:"resolved"}];
const demoSegment={request_id:"demo-a",status:"ready",start_at:evidenceRow.started_at,end_at:"2026-10-01T06:16:00Z",expires_at:"2026-10-02T08:00:00Z",bytes:3,chunks:1,sha256:"a".repeat(64),content_type:"video/mp4"};
const clipScope={site_id:SITE_ID,incident_id:872,camera_id:"fixture-cam",recorder_id:"box1",start_at:evidenceRow.started_at,end_at:evidenceRow.ended_at,frames:[],clips:[]};
const invalidLinks=[
  ["invalid-date","reports","view=yesterday&date=2026-02-29","single valid report period","Open latest completed day","wl_my_report_window"],
  ["duplicate-date","people","date=2026-09-30&date=2026-10-01","register date is invalid","Open the current register","wl_my_visit_day"],
  ["invalid-checks","people","tab=checks&date=2026-04-31","People date is invalid","Open today’s observations","wl_my_people_checks"],
  ["duplicate-range","analytics","days=1&days=30","single Insights period","Open seven days","wl_analytics_overview"],
  ["duplicate-incident","incidents","incident=872&incident=873","single incident or report day","Open incident list","wl_operations_incidents_v2"],
  ["mixed-target","incidents","incident=872&moment=77","single incident or report day","Open incident list","wl_my_moment_detail"]
];
const signupRow={user_id:USER_ID,email:"pending@example.test",signed_up_at:now};
const computerRow={id:"computer-1",tenant_id:TENANT_ID,tenant:"Example office",site_id:SITE_ID,site:"Lobby",hostname:"Desk fixture",agent_version:"test",connected:true,last_seen_at:now,bound_recorders:1};
const scopedRecipient={id:"fixture-recipient",site_id:SITE_ID,site:"Harbour Branch",name:"Operations desk",channel:"email",enabled:true};
const siteDelivery={wl_recipients:[scopedRecipient],wl_my_delivery_history_v2:{site_id:SITE_ID,schema:"delivery-history-v2",timezone:"Asia/Karachi",items:[]}};
const boardSample=opsFixture.wl_recorder_board.sites[0];
const planRows=Array.from({length:5},(_,i)=>({id:"box"+i,name:"Unit "+(i+1),primary:i===0,connected:true,checked:now,sync:now,
  cameras:Array.from({length:16},(_,j)=>({id:"v"+i+"-"+j,channel:String(j+1),physical:String(j+1),
    name:i===0&&j===0?"Attendance terminal":j===2?"Delivery gate":j===4?"Private label":"View "+j,excluded:j===4,monitored:i===0,capture:now,open:0}))}));
const briefDate="2026-09-30";
const briefStaff={site_id:SITE_ID,date:briefDate,source_revision:2,source_enabled:true,can_approve:false,can_record:true,source_kind:"attendance_system",valid_from:"2026-09-01",
 attendance:{schema:"staff-attendance-report-v1",site_id:SITE_ID,date:briefDate,source_revision:2,revision:1,source_kind:"attendance_system",scheduled:12,confirmed_present:9,confirmed_absent:2,unresolved:1,status:"incomplete"}};
const gateRecords=Array.from({length:25},(_,i)=>({id:"gate-"+(100+i),category:["visitor","temporary_worker","contractor","recruitment","other"][i%5],
  arrived_at:"2026-09-30T06:00:00Z",departed_at:i%2?null:"2026-09-30T06:20:00Z"}));
const scenarios = [
 ...["mapped","conflict","empty"].map(kind=>({name:"factory-security-"+kind,overrides:{
    wl_my_role:"admin",wl_recorder_board:{as_of:now,sites:[{...boardSample,site_id:SITE_ID,tenant_id:TENANT_ID,unassigned:0,open:kind==="mapped"?5:0,
      recorders:planRows.map((r,i)=>i?r:{...r,cameras:r.cameras.map((c,j)=>j===0?{...c,id:queueCamera,open:kind==="empty"?0:3}:j===4?{...c,open:kind==="mapped"?1:0}:c)})}]}},
    routes:[{slug:"factory-security-"+kind,path:"/people/?overview=factory&site="+SITE_ID+"&date="+briefDate,ready:"Security and reliability now"}]})),
 ...["mixed","unavailable"].map(kind=>({name:"area-check-"+kind,overrides:{
  wl_my_role:"admin",wl_recorder_board:kind==="unavailable"?null:{as_of:now,sites:[{...boardSample,site_id:SITE_ID,tenant_id:TENANT_ID,unassigned:0,
  recorders:planRows.map((r,i)=>({...r,connected:i!==1,cameras:r.cameras.map((c,j)=>j===0?{...c,name:"Stock room",monitored:i<2,capture:i===1?null:now}:j===1?{...c,name:"FG Loading"}:c)}))}]},
  wl_analytics_studio:{can_manage:true,sites:[{id:SITE_ID,operations_runtime_enabled:false,cameras:[]}]}},
  routes:[{slug:"area-check-"+kind,path:"/people/?overview=factory&site="+SITE_ID+"&date="+briefDate+"#operations",ready:kind==="mixed"?"Warehouse & packing":"Retry cameras"}]})),
 ...["busy","closed","overview"].map(kind=>({name:"visit-map-"+kind,overrides:{
   wl_my_role:"admin",wl_my_visit_day:{...rpcData.wl_my_visit_day,records:gateRecords,recorded_visits:25,open_visits:12,can_register:false,
    can_close:kind==="busy",status:kind==="closed"?"closed":"awaiting_close",completeness:kind==="closed"?"incomplete":null,closed_at:kind==="closed"?now:null}},
    routes:[{slug:"visit-map-"+kind,path:"/people/?site="+SITE_ID+"&date="+briefDate+(kind==="overview"?"&overview=factory":"&category=contractor#recorded-visits"),
    ready:kind==="overview"?"Security and reliability now":"Showing 1–5 of 5"}]})),
 ...["admin","owner","missing","wrong"].map(kind=>({name:"staff-link-"+kind,overrides:{
   wl_my_role:kind==="owner"?"owner":"admin",
   wl_my_staff_attendance_day:kind==="missing"?{...briefStaff,source_enabled:false,source_revision:0,can_record:false,source_kind:null,valid_from:null,attendance:{site_id:SITE_ID,date:briefDate,schema:"staff-attendance-report-v1",status:"not_confirmed"}}:
    {...briefStaff,can_approve:kind==="owner",site_id:kind==="wrong"?SITE_2_ID:SITE_ID}
 },routes:[{slug:"staff-link-"+kind,path:"/people/?site="+SITE_ID+"&date="+briefDate+"#staff-source",
    ready:kind==="wrong"?"Attendance source could not be verified":kind==="missing"?"Ask the account owner to approve": "12 scheduled"}]})),
 ...["empty","approved","retry"].map(kind=>({name:"shift-preview-"+kind,overrides:{
  wl_my_role:kind==="approved"?"viewer":"admin",
  wl_my_business_calendar:{schema:"business-calendar-v1",site_id:SITE_ID,local_date:"2026-10-01",timezone:"Asia/Karachi",can_edit:kind!=="approved",revision:kind==="approved"?2:0,effective_from:kind==="approved"?"2026-09-01":null,
    weekly:kind==="approved"?{1:[{start:480,end:720},{start:780,end:1020}],7:[{start:1320,end:1560}]}:{},exceptions:{}}},
  routes:[{slug:"shift-preview-"+kind,path:"/settings/?site="+SITE_ID,ready:kind==="approved"?"Approved from 2026-09-01":kind==="retry"?"Retry calendar":"Hours unconfirmed"}]})),
 ...["plant-links","plant-empty","plant-viewer","plant-shift"].map(name=>{
 const slots=Array.from({length:12},(_,i)=>({key:new Date(Date.parse("2026-09-30T01:00Z")+i*3600000).toISOString().replace(".000",""),date:briefDate,label:(i+6)+":00",shift:i<6?"Morning":"Afternoon"}));
 const view={camera_id:"a",room:"Assembly",purpose:"assembly",hours:Object.fromEntries(slots.map((h,i)=>[h.key,{max:[2,4,7,10,12,9,null,15,16,14,9,3][i]}]))};
 return {name,overrides:{
 ...(name==="plant-empty"?{wl_sites:[{...sites[0],site_type:undefined}],wl_my_last_completed_business_date:null}:{}),
 wl_factory_home_targets:name==="plant-empty"?null:{site_id:SITE_ID,targets:[{metric:"dispatches",target:95,revision:1}]},
 wl_my_saved_interval_views:{schema:"saved-interval-views-v1",site_id:SITE_ID,date:briefDate,status:"available",expected_intervals:48,saved_intervals:46,complete_intervals:44,views:[]},
 wl_my_saved_report_period:{schema:"saved-report-period-v1",site_id:SITE_ID,end_date:briefDate,days_requested:7,saved_days:0,qualified_days:0,completed_scheduled_days:0,days:Array.from({length:7},(_,i)=>({date:"2026-09-"+(30-i),status:"missing",report_id:null,measurements:[]}))},
 wl_ai_context:{...context,business_context:null},wl_my_role:name==="plant-viewer"?"viewer":"admin",
 wl_recorder_board:{as_of:now,sites:[{...boardSample,customer:"Example Factory",site_id:SITE_ID,tenant_id:TENANT_ID,unassigned:0,open:2,recorders:planRows}]},
 wl_my_staff_attendance_day:briefStaff,
 wl_my_room_occupancy_v2:{schema:"room-occupancy-v2",site_id:name==="plant-empty"?SITE_2_ID:SITE_ID,date:briefDate,timezone:"Asia/Karachi",window:{schedule_configured:true},hour_slots:slots,rooms:[view]},
 wl_analytics_studio:{can_manage:true,sites:[{id:SITE_ID,site_type:"manufacturing",operations_runtime_enabled:false,cameras:[]}]}},
 routes:[{slug:name,path:"/home/?site="+SITE_ID+"&date="+briefDate+(name==="plant-shift"?"&shift=Morning":""),ready:name==="plant-viewer"?"Needs attention":"Plan camera coverage"}]}
 }),
 ...["factory","ok","wrong","missing","retry","pending","denied","conflict"].map(kind=>({name:"brief-case-"+kind,overrides:{
   wl_my_role:kind==="denied"?"viewer":"admin",
   wl_analytics_studio:{can_manage:true,sites:[{id:SITE_ID,operations_runtime_enabled:false,cameras:planRows.flatMap(r=>r.cameras.map(c=>({id:c.id,rules:[]})))}]},
   wl_my_visit_day:kind==="pending"?{...rpcData.wl_my_visit_day,recorded_visits:1,open_visits:1,records:[{id:"r1",category:"contractor",arrived_at:now,departed_at:null}]}:rpcData.wl_my_visit_day,
   wl_my_staff_attendance_day:kind==="missing"?{...briefStaff,source_enabled:false,can_record:false,attendance:{...briefStaff.attendance,status:"not_confirmed"}}:
     {...briefStaff,attendance:{...briefStaff.attendance,site_id:kind==="wrong"?SITE_2_ID:SITE_ID,scheduled:kind==="conflict"?13:12}},
   wl_my_people_recognition:{from:briefDate,to:kind==="wrong"?"2026-10-01":briefDate,views:40,faces_clear:11,visitors:8,unsure:2,named:1},
   wl_recorder_board:{as_of:now,sites:[{...boardSample,site_id:SITE_ID,tenant_id:TENANT_ID,unassigned:0,recorders:planRows}]}
 },routes:[{slug:"brief-case-"+kind,path:"/people/?"+(kind==="factory"?"overview=factory":"brief=1")+"&site="+SITE_ID+"&date="+briefDate,
 ready:kind==="factory"?"Security and reliability now":kind==="denied"?"Only an owner or administrator":kind==="pending"?"First action · Reception":kind==="missing"?"No approved attendance source is enabled":kind==="ok"?"9 present of 12 scheduled":"Attendance could not be verified"}]})),
  ...["ok","denied","duplicate","wrong","retry","empty","partial","bad-site"].map(kind=>({name:"plan-check-"+kind,
    overrides:{wl_my_role:kind==="denied"?"viewer":"owner",wl_recorder_board:{as_of:now,sites:[{...boardSample,site_id:SITE_ID,tenant_id:TENANT_ID,unassigned:0,
      recorders:kind==="empty"?[]:planRows.map((r,i)=>i?r:{...r,cameras:r.cameras.map((c,j)=>j?c:kind==="duplicate"?{...c,physical:"02"}:kind==="wrong"?{...c,tenant_id:"other"}:c)})}]},
      wl_analytics_studio:kind==="partial"?null:{can_manage:true,sites:[{id:SITE_ID,cameras:planRows.flatMap(r=>r.cameras.map(c=>({id:c.id,rules:[],purpose:"custom",analytics_enabled:true})))}]}},
    routes:[{slug:"plan-check-"+kind,path:"/analytics/cameras/?site="+SITE_ID+(kind==="bad-site"?"&site="+SITE_2_ID:""),
      ready:kind==="denied"?"Only an owner or administrator":kind==="bad-site"?"This site is unavailable":kind==="empty"?"No mapped cameras yet":kind==="partial"?"Some camera rules could not be confirmed":kind==="ok"?"16 of 80 mapped cameras selected":"The camera list could not be verified"}]})),
  ...["visible","wrong","duplicate","viewer"].map(kind=>({name:"preview-channels-"+kind,
    overrides:{wl_my_role:kind==="viewer"?"viewer":"owner",wl_ai_context:{...mappedSite,business_context:{captured:false},onboarding:{site_id:SITE_ID,steps:[]}},
      wl_recorder_board:{as_of:now,sites:[{...boardSample,recorders:boardSample.recorders.map((r,i)=>({...r,sync:"2026-09-20T00:00:00Z",
        cameras:[{...r.cameras[0],physical:"7",capture:now,recorder_id:kind==="wrong"?"other":r.id},...(i&&kind==="duplicate"?[{id:"conflict",channel:"9",physical:"7",monitored:false,open:0}]:[])]}))}]}},
    routes:[{slug:"preview-channels-"+kind,path:"/setup/?step=cameras&site="+SITE_ID,ready:kind==="viewer"?"Ask your owner or administrator":kind==="visible"?"of those are not monitored":"Recorder inventory could not be verified",
       forbid:["Save cameras",...(kind==="viewer"?["Review cameras before setup","Recorders and saved channels"]:[])]}]})),
  {name:"factory-resume",overrides:{wl_my_business_discovery:{site_id:SITE_ID,site_name:"Workshop",timezone:"Asia/Karachi",can_edit:true,revision:6,
    draft:{industry:"factory",schedule_confirmed:true,working_days:[2,3],open_time:"08:00",close_time:"16:00",answers:{priorities:"Check gate traffic"},skipped:["services","layout","people","visitors","safety","reporting","integrations"]}}},
    routes:[{slug:"factory-resume",path:"/business-profile/?site="+SITE_ID,ready:"Review your saved draft",expect:["Draft hours do not change reports until approval."]}]},
  {name:"board-unmapped",overrides:{...opsFixture,wl_recorder_board:{as_of:now,sites:[{...boardSample,open:3,unassigned:1,recorders:boardSample.recorders.map(r=>({...r,checked:r.primary?"2026-09-01T08:00:00Z":null,cameras:r.cameras.map(c=>({...c,open:0}))}))}]}},routes:[{slug:"board-unmapped",path:"/admin/operations/?view=equipment",ready:"3 unresolved alerts outside the mapped channels",expect:["1 stale · 1 unknown"]}]},
  {name:"board-overcount",overrides:{...opsFixture,wl_recorder_board:{as_of:now,sites:[{...boardSample,open:1}]}},routes:[{slug:"board-overcount",path:"/admin/operations/?view=equipment",ready:"Recorder inventory could not be verified",forbid:["2 mapped cameras"]}]},
  ...["recipient-cycle","recipient-stale","recipient-viewer","recipient-switch"].map(slug=>({name:slug,overrides:{...siteDelivery,wl_my_role:slug==="recipient-viewer"?"viewer":"owner"},routes:[{slug,path:`/reports/delivery/?site=${SITE_ID}&view=yesterday&date=${dayKey}`,ready:"Operations desk",forbid:slug==="recipient-viewer"?["Add a recipient","Remove"]:[]}]})),
  {name:"mixed-home",overrides:{wl_notifications:[notifications[0],{...notifications[1],title:"Conflicting event",href:"/incidents/?site="+SITE_2_ID+"&incident=n2"}]},routes:[{slug:"mixed-home",path:"/home/?site="+SITE_ID,ready:"The alert list could not be fully verified.",forbid:["Conflicting event","No items currently awaiting review"]}]},
  {name:"duplicate-home-sites",overrides:{wl_sites:[sites[0],sites[0]]},routes:[{slug:"duplicate-home-sites",path:"/home/?site="+SITE_ID,ready:"Retry overview",forbid:["Set up your first site"]}]},
  {name:"duplicate-notice",overrides:{wl_notifications:[notifications[1],notifications[1]]},routes:[{slug:"duplicate-notice",path:"/notifications/?site="+SITE_ID,ready:"Alert information could not be confirmed for this site.",forbid:["Review evidence","No alerts yet"]}]},
  {name:"mixed-people",overrides:{...peopleOps,wl_my_people:[{id:"example",name:"Unrelated name",site_id:SITE_2_ID}]},routes:[{slug:"mixed-people",path:"/people/?site="+SITE_ID+"&tab=people",ready:"People and camera settings could not be verified",forbid:["Unrelated name","Turn on people recognition"]}]},
  {name:"mixed-checks",overrides:{...peopleOps,wl_my_people_checks:{site_id:SITE_ID,date:dayKey,names:[],possible:[{id:"other",site_id:SITE_2_ID}],visitors:[]}},routes:[{slug:"mixed-checks",path:"/people/?site="+SITE_ID+"&tab=checks&date="+dayKey,ready:"Sightings could not be verified for this day.",forbid:["Show image"]}]},
  {name:"alerts-duplicate",overrides:{},routes:[{slug:"alerts-duplicate",path:`/notifications/?site=${SITE_ID}&site=${SITE_2_ID}`,ready:"Choose one site to review alerts.",forbid:["No alerts yet"]}]},
  ...["signup-confirm","signup-stale","signup-retry","signup-support"].map(slug=>({name:slug,overrides:{...accountView,wl_platform_me:{role:slug==="signup-support"?"platform_support":"platform_admin"}},routes:[{slug,path:"/admin/tenants/",ready:slug==="signup-retry"?"Sign-ups could not be confirmed":"Waiting for activation",forbid:slug==="signup-stale"?["pending@example.test email confirmed"]:[]}]})),
  {name:"inventory-unknown",overrides:{...opsFixture,wl_platform_installer_inventory:{as_of:now,total:2,items:[computerRow,{...computerRow,id:"computer-2",site_id:null,site:null,hostname:"Unknown installation",connected:null,last_seen_at:null}]}},routes:[{slug:"inventory-unknown",path:"/admin/operations/?view=installations",ready:"Unknown installation"}]},
  {name:"inventory-retry",overrides:opsFixture,routes:[{slug:"inventory-retry",path:"/admin/operations/?view=installations",ready:"Registered computers could not be verified",forbid:["No registered installations yet."]}]},
  ...["visit-cycle","visit-recover","visit-inconsistent","visit-viewer"].map(slug=>({name:slug,overrides:slug==="visit-viewer"?{wl_my_role:"viewer"}:{},routes:[{slug,path:`/people/?site=${SITE_ID}`,ready:slug==="visit-viewer"?"Only an owner or administrator":slug==="visit-inconsistent"?"register could not be confirmed":"Record arrival",forbid:slug==="visit-viewer"||slug==="visit-inconsistent"?["Record arrival","No visit records for this date"]:[]}]})),
  ...["assign","verify","reject","history","actor","evidence","missing","scope","duplicate"].map(k=>({name:"ticket-proof-"+k,overrides:ticketAccess,routes:[{slug:"ticket-proof-"+k,path:"/admin/tickets/?site="+SITE_ID,ready:k==="duplicate"?"Tickets could not be verified":"Repair example",forbid:["Other location",...(["history","actor","missing","scope"].includes(k)?["Change saved.","Evidence reference confirmed."]:[])]}]})),
  ...["ticket-cycle","ticket-stale","ticket-wrong-state","ticket-self"].map(slug=>({name:slug,overrides:{...ticketAccess,wl_ticket_history:[],wl_ticket_evidence_list:[]},routes:[{slug,path:`/admin/tickets/?site=${SITE_ID}`,ready:"Service example"}]})),
  ...invalidLinks.map(([slug,path,query,ready,recovery])=>({name:slug,overrides:{...incidentFixtures,...peopleOps},routes:[{slug,path:"/"+path+"/?site="+SITE_ID+"&"+query,ready,recovery,forbid:["Management action"]}]})),
  ...["created","older","stale","scope","duplicate","missing","policy","policy-stale","policy-grace","policy-off"].map(kind=>({
    name:"receipt-"+kind,overrides:{
      wl_my_management_goals:{site_id:SITE_ID,schema:"management-goals-v1",goals:[{id:"sample",revision:2,active:true,period_days:7,period_start:"2026-09-24",period_end:"2026-09-30",metric:"register_closed_days",target:6,actual:kind==="missing"?null:0,status:"below_target",responsibility:"owner"}]},
      wl_my_goal_automation:{site_id:SITE_ID,policies:[{goal_id:"sample",revision:3,enabled:kind==="policy-off",current:kind==="policy-off",grace_minutes:60}]}
    },routes:[{slug:"goal-check-"+kind,path:"/home/?site="+SITE_ID,ready:"Automatic review settings"}]
  })),
  {name:"goal-period",overrides:{wl_my_management_goals:{site_id:SITE_ID,schema:"management-goals-v1",goals:[{id:"sample",revision:2,active:true,period_days:7,period_start:"2026-09-24",period_end:"2026-09-30",metric:"register_closed_days",target:6,actual:2,status:"below_target",responsibility:"owner"}]},wl_my_goal_ticket_status:{site_id:SITE_ID,tickets:[{goal_id:"sample",ticket_id:"82",state:"open",revision:1,period_end:"2026-09-23"}]}},routes:[{slug:"goal-period",path:`/home/?site=${SITE_ID}`,ready:"Earlier target or period",forbid:["Request service review"]}]},
  {name:"bad-total",overrides:{wl_my_site_quotes:{site_id:SITE_ID,quotes:[{site_id:SITE_ID,id:"bad-total",camera_ids:["c1"],features:[],base_rate_minor:350,monthly_minor:300,currency:"PKR",state:"offered"}]}},routes:[{slug:"bad-total",path:`/settings/?site=${SITE_ID}`,ready:"Proposals could not be verified.",forbid:["Acknowledge proposal"]}]},
  {name:"scope-repeat",overrides:{},routes:[{slug:"scope-repeat",path:`/analytics/?site=${SITE_ID}&site=${SITE_2_ID}`,ready:"Requested site unavailable",forbid:["Business measurements"]}]},
  {name:"video-play",overrides:incidentFixtures,routes:[{slug:"video-play",path:incidentPath,ready:"Load video"}]},
  {name:"incident-opened",overrides:{...incidentFixtures,wl_operations_incidents_v2:[{...evidenceRow,started_at:null,opened_at:evidenceRow.started_at,duration_seconds:null}]},routes:[{slug:"incident-opened",path:incidentPath,ready:"Start time unknown",expect:["Opened","Unknown"],forbid:["Under a minute","Under a second"]}]},
  {name:"detail-wrong-camera",overrides:{...incidentFixtures,wl_operations_incident_detail:{incident:{...evidenceRow,camera_id:"different"}}},routes:[{slug:"detail-wrong-camera",path:incidentPath,ready:"Incident details could not be confirmed",forbid:["Management action"]}]},
  ...["moment-missing-time","moment-wrong-id"].map(slug=>({name:slug,overrides:{...incidentFixtures,wl_my_incident_review:{incident_id:872,moments:[{id:71,has_view:true,started_at:evidenceRow.started_at,ended_at:evidenceRow.ended_at,camera:"Example door",verdict:"real"}]},wl_my_moment_view:{moment_id:slug==="moment-wrong-id"?72:71,image_b64:"YWJj",content_type:"image/jpeg",captured_at:slug==="moment-missing-time"?null:evidenceRow.started_at}},routes:[{slug,path:incidentPath,ready:"Show camera view",expect:["Retry camera view"]}]})),
  {name:"queue-cycle",overrides:incidentFixtures,routes:[{slug:"queue-cycle",path:incidentPath+"&queue=unresolved",ready:"Acknowledge",expect:["Incident resolved.","No matching unresolved incidents"],forbid:["Management action"]}]},
  {name:"queue-camera",overrides:{...incidentFixtures,wl_operations_incidents_v2:queueRows,wl_my_role:"viewer"},routes:[{slug:"queue-camera",path:queueUrl,ready:"Unresolved incidents",expect:["West door","Acknowledged","Show all recent incidents"],forbid:["Other input","Old incident","Resolve"]}]},
  {name:"queue-empty",overrides:incidentFixtures,routes:[{slug:"queue-empty",path:queueUrl+"&incident=872",ready:"No matching unresolved incidents",forbid:["West door","Supporting evidence"]}]},
  {name:"queue-invalid",overrides:incidentFixtures,routes:[{slug:"queue-invalid",path:queueUrl+"&camera="+queueCamera,ready:"incomplete or ambiguous",forbid:["West door"]}]},
  ...["receipt-wrong","receipt-stale"].map(slug=>({name:slug,overrides:{...incidentFixtures,wl_acknowledge_operations_incident:{...evidenceRow,status:"acknowledged",site_id:slug==="receipt-wrong"?SITE_2_ID:SITE_ID}},routes:[{slug,path:incidentPath,ready:"Acknowledge",expect:[slug==="receipt-wrong"?"receipt did not match":"change could not be confirmed"],forbid:["Incident acknowledged."]}]})),
  {name:"media-overlap",overrides:{...incidentFixtures,wl_incident_media:{...clipScope,frames:[{event_id:"1",at:null,source:"event_time"}],clips:[demoSegment,{...demoSegment,request_id:"retry",start_at:"2026-10-01T06:15:30Z",end_at:evidenceRow.ended_at},{...demoSegment,request_id:"bad",start_at:null},{...demoSegment,request_id:"first",status:"failed"}]}},routes:[{slug:"media-overlap",path:incidentPath,ready:"Ready segments span this window",expect:["2 ready · 3 requests","Check capture times"],forbid:["Intervals without ready footage"]}]},
  {name:"media-gap",overrides:{...incidentFixtures,wl_incident_media:{...clipScope,clips:[demoSegment,{...demoSegment,request_id:"demo-b",start_at:"2026-10-01T06:20:00Z",end_at:evidenceRow.ended_at}]},wl_incident_clip_chunk:{request_id:"demo-a",sequence_no:0,data_b64:"YWJj"}},routes:[{slug:"media-gap",path:incidentPath,ready:"Intervals without ready footage (1)",expect:["Retry footage"],forbid:["Download verified footage"]}]},
  {name:"media-no-time",overrides:{...incidentFixtures,wl_incident_media:{...clipScope,frames:[{event_id:"1",source:"event_time",type:"image/jpeg",at:null}]}},routes:[{slug:"media-no-time",path:incidentPath,ready:"Check capture times",forbid:["Event-time image"]}]},
  {name:"review-pending",overrides:{...peopleOps,wl_my_people:[{id:"pending",name:"Example employee",role:"staff",enrol_status:"pending",created_at:now,active:false}],wl_review_self_enrolment:null},routes:[{slug:"review-pending",path:`/people/?site=${SITE_ID}&tab=people`,ready:"Waiting for your approval",forbid:["Example employee approved."]}]},
  {name:"ticket-site",overrides:ticketAccess,routes:[{slug:"ticket-site",path:"/admin/tickets/?site=unavailable",ready:"Choose an authorized site"}]},
  {name:"ticket-denied",overrides:ticketAccess,routes:[{slug:"ticket-denied",path:`/admin/tickets/?site=${SITE_ID}`,ready:"Tickets could not be verified",forbid:["Foreign ticket"]}]},
  {name:"billing-scope",overrides:{...accountView,wl_platform_commercial:{support_notes:[],payments:[],invoices:[{tenant_id:"other"}],contracts:[]}},routes:[{slug:"billing-scope",path:`/admin/tenants/?tenant=${TENANT_ID}&tab=billing&billing=payments`,ready:"Billing and support details could not be loaded",forbid:["Invoice (optional)"]}]},
  {name:"pilot-switch",overrides:{wl_my_association_pilot:pilotOK},routes:[{slug:"pilot-switch",path:`/settings/?site=${SITE_ID}`,ready:"Prepare association pilot"}]},
  {name:"pilot-role",overrides:{wl_my_role:"viewer",wl_my_association_pilot:pilotOK},routes:[{slug:"pilot-role",path:`/settings/?site=${SITE_ID}`,ready:"Only an account owner or admin can remove a site.",forbid:["Site Association pilot"]}]},
  ...["only-later","image-recovery","image-other","image-order"].map(slug=>({name:slug,overrides:incidentFixtures,routes:[{slug,path:incidentPath,ready:slug==="image-other"?"Check capture times":slug==="image-recovery"?"Retry image":slug==="image-order"?"First image":"These images were saved after the alert.",forbid:["Evidence ready",...(slug==="image-other"?["Saved after trigger"]:[])]}]})),
  {name:"wrong-recorder-clip",overrides:{...incidentFixtures,wl_incident_media:{...clipScope,clips:[{...demoSegment,recorder_id:"other"}]}},routes:[{slug:"wrong-recorder-clip",path:incidentPath,ready:"Check capture times",forbid:["Ready segments span","Load video","Prepare download"]}]},
  {name:"media-late",overrides:incidentFixtures,routes:[{slug:"media-late",path:incidentPath,ready:"Saved after trigger",forbid:["No eligible saved image","Review ready"]}]},
  ...["saved-day-site","saved-day-date","saved-day-stale","saved-day-id","saved-day-missing"].map(slug=>({name:slug,overrides:{},routes:[{slug,path:reportPath,ready:"Check for updates",expect:["Showing saved revision 3","Limited business results","0 people","2 observations"],forbid:["No operating observations were saved.","All expected operating periods are represented"]}]})),
  {name:"home-scope-retry",overrides:{wl_my_report_window:{site_id:SITE_ID,days:7,period:{start_service_date:"2026-09-24",end_service_date:dayKey},saved_reports:[{service_date:"2026-09-29"}]}},routes:[{slug:"home-scope-retry",path:"/home/?site="+SITE_ID,ready:"Retry site summary",expect:["Latest saved report ·","Business results unavailable for"],forbid:["Showing an earlier date"]}]},
  {name:"saved-scope",overrides:{wl_my_report_snapshot:{...revisedReport,payload:{...revisedReport.payload,review_completeness:{...revisedReport.payload.review_completeness,site_id:SITE_2_ID}}}},routes:[{slug:"saved-scope",path:reportPath,ready:"The saved report date could not be verified.",forbid:["Observed queue"]}]},
  {name:"period-retry",overrides:restaurantOverrides,routes:[{slug:"period-retry",path:"/reports/?site="+SITE_ID+"&view=week",ready:"Compare saved reports",expect:["1 provisional","5 missing","No saved report for this date."],forbid:["0 people"]}]},
  {name:"report-link",overrides:{wl_my_report_snapshot:{...gapSnapshot,payload:{...gapSnapshot.payload,incidents:[
    {...reportSnapshot.payload.incidents[0],operations_incident_id:"872"},
    {type:"legacy",incident_id:"873"},
    {type:"invalid",site_id:SITE_2_ID,operations_incident_id:"874"}
  ]}}},routes:[{slug:"report-link",path:`/reports/?site=${SITE_ID}&view=yesterday&date=${dayKey}`,ready:"Review incident 872",forbid:["Review incident 873","Review incident 874"]}]},
  {name:"media-match",overrides:incidentFixtures,routes:[{slug:"media-match",path:incidentPath,ready:"Saved after trigger",expect:["No completed review"],forbid:["Review ready","Being checked","No recording has been requested"]}]},
  {name:"media-clips",overrides:{...incidentFixtures,wl_incident_media:{site_id:SITE_ID,incident_id:872,camera_id:"fixture-cam",recorder_id:"box1",start_at:evidenceRow.started_at,end_at:evidenceRow.ended_at,frames:[],clips:[{request_id:"clip-demo",expires_at:"2026-10-02T08:00:00Z",status:"ready",bytes:3,sha256:"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",chunks:1,content_type:"application/octet-stream",start_at:evidenceRow.started_at,end_at:evidenceRow.ended_at},{request_id:"clip-old",status:"expired"},{request_id:"clip-failure",status:"failed"},{request_id:"clip-pending",status:"pending"}]},wl_incident_clip_chunk:{request_id:"clip-demo",sequence_no:0,data_b64:"YWJj"}},routes:[{slug:"media-clips",path:incidentPath,ready:"Prepare download",expect:["Recording time unconfirmed","The temporary copy expired","The recorder could not supply this segment","Requested. Check again shortly.","Download verified footage"]}]},
  {name:"report-day",overrides:{...incidentFixtures,wl_operations_incidents_v2:[evidenceRow,{...evidenceRow,id:873,camera:"Other day camera",started_at:"2026-09-29T05:00:00Z",ended_at:"2026-09-29T06:00:00Z"}]},routes:[{slug:"report-day",path:`/incidents/?site=${SITE_ID}&reportDay=2026-10-01`,ready:"Return to report",expect:["West door"],forbid:["Other day camera","Management action"]}]},
  {name:"media-denied",overrides:{...incidentFixtures,wl_incident_media:{site_id:SITE_2_ID,incident_id:872,frames:[],clips:[]}},routes:[{slug:"media-denied",path:incidentPath,ready:"Evidence could not be verified",forbid:["Review ready","No recording has been requested"]}]},
  {name:"equipment-board",overrides:opsFixture,routes:[{slug:"equipment-board",path:"/admin/operations/?view=equipment",ready:"2 mapped cameras",expect:["2 unresolved alerts"]}]},
  {name:"equipment-block",overrides:{...opsFixture,wl_platform_me:{role:"platform_support"}},routes:[{slug:"equipment-block",path:"/admin/operations/?view=equipment",ready:"All returned sites",forbid:["Customer equipment","Test office"]}]},
  {name:"report-pin-drift",overrides:accountView,routes:[{slug:"report-pin-drift",path:"/admin/tenants/?tenant="+TENANT_ID+"&site="+SITE_ID+"&tab=reports&report=older&reportDay=2026-08-31&reportRevision=3&reportOffset=30",ready:"Return to report library",forbid:["Different revision"]}]},
  {name:"report-pin-duplicate",overrides:accountView,routes:[{slug:"report-pin-duplicate",path:"/admin/tenants/?tenant="+TENANT_ID+"&site="+SITE_ID+"&tab=reports&report=one&report=two",ready:"Choose a single saved report",forbid:["Different revision"]}]},
  {name:"ambiguous-archive",overrides:accountView,routes:[{slug:"ambiguous-archive",path:"/admin/reports/?tenant="+TENANT_ID+"&site="+SITE_ID+"&site="+SITE_2_ID,ready:"Choose an authorized site",forbid:["Reports by customer site"]}]},
  {name:"library-return",overrides:accountView,routes:[{slug:"library-return",path:`/admin/tenants/?tenant=${TENANT_ID}&site=${SITE_ID}&tab=reports`,ready:"1–30 of 31"}]},
  ...["recipient","stale","unconfirmed","restricted","cycle","drift"].map(key=>({name:"account-check-"+key,overrides:{...accountView,
    wl_platform_tenant:{...accountView.wl_platform_tenant,members:[{role:"owner",email:"example@example.invalid",user_id:"expected"}]},
    wl_platform_me:{role:key==="restricted"?"platform_support":"platform_admin"},
    wl_platform_commercial:{payments:[],contracts:[],support_notes:[],invoices:[]},
    wl_platform_customer_lifecycle:{tenant_id:TENANT_ID,role:key==="restricted"?"platform_support":"platform_admin",account_status:"active",plan:"standard",subscription_status:"active"}},
    routes:[{slug:"account-check-"+key,path:"/admin/tenants/?tenant="+TENANT_ID+"&tab=support",ready:"Suspend customer",forbid:["Customer access suspended.","Password reset requested for"]}]})),
  ...["success","stale","role","receipt","readback"].map(key=>({name:"remove-case-"+key,overrides:{},routes:[{slug:"remove-case-"+key,path:"/settings/?site="+SITE_ID,ready:"Review permanent removal",expect:[key==="success"?"The site list was rechecked.":key==="receipt"?"Removal could not be confirmed":key==="readback"?"The site still appears":"Nothing was removed."],forbid:["Review permanent removal"]}]})),
  {name:"settings-duplicate-site",overrides:{},routes:[{slug:"settings-duplicate-site",path:"/settings/?site="+SITE_ID+"&site="+SITE_2_ID,ready:"Choose a site to continue.",forbid:["Review permanent removal","Ask WatchLog privacy"]}]},
  {name:"archive-review",overrides:{...accountView,wl_platform_tenant:{...accountView.wl_platform_tenant,sites}},routes:[{slug:"archive-review",path:"/admin/tenants/?tenant="+TENANT_ID+"&site="+SITE_ID+"&tab=sites",ready:"Review archive or recovery options"}]},
  ...["focus","duplicate","tenant","wrong-site","role","nested","exit"].map(key=>({name:"access-test-"+key,overrides:{wl_platform_me:{role:"platform_support"},wl_platform_support_session:key==="nested"?{...supportSample,customer:{...supportSample.customer,sites:[{...sites[0],tenant_id:SITE_2_ID}]}}:key==="role"?{...supportSample,role:"platform_owner"}:supportSample},routes:[{slug:"access-test-"+key,
    path:key==="duplicate"?focusedSupport+"&site="+SITE_ID:key==="tenant"?focusedSupport.replace(TENANT_ID,SITE_2_ID):key==="wrong-site"?focusedSupport.replace(SITE_ID,"unknown"):focusedSupport,
    ready:["focus","exit"].includes(key)?"Selected site · Harbour Branch":"Support session unavailable",
    expect:key==="exit"?["Session closure could not be confirmed"]:[],forbid:["North Warehouse","hidden@example.test","Private example",...(key==="focus"?[]:["Example customer","WATCHLOG SUPPORT MODE"])]}]})),
  {name:"removal-review",overrides:{},routes:[{slug:"removal-review",path:`/settings/?site=${SITE_ID}`,ready:"Review permanent removal"}]},
  {name:"removal-viewer",overrides:{wl_my_role:"viewer"},routes:[{slug:"removal-viewer",path:`/settings/?site=${SITE_ID}`,ready:"Only an account owner or admin can remove a site.",forbid:["Review permanent removal","Review camera selection"]}]},
  {name:"directory-return",overrides:accountView,routes:[{slug:"directory-return",path:"/admin/tenants/",ready:"No matches on this page"}]},
  {name:"queue-pages",overrides:{...accountView,wl_platform_billing:{by_plan:[],by_status:[],trials_expiring:[],transactions:[]}},routes:[{slug:"queue-pages",path:"/admin/billing/",ready:"Show more matches"}]},
  {name:"invalid-window",overrides:{...restaurantOverrides,wl_my_report_window:misplacedWindow},routes:[
    {slug:"invalid-window",path:`/reports/?site=${SITE_ID}&view=week`,ready:"Saved reports did not match this site and period.",expect:["Retry report"],forbid:["Demand across the period","Outside reporting range"]},
    {slug:"history-independent",path:`/reports/?site=${SITE_ID}&view=yesterday&date=${dayKey}`,ready:"Retry history",expect:["When was it busiest?"],forbid:["Outside reporting range"]},
    {slug:"home-independent",path:`/home/?site=${SITE_ID}`,ready:"Some parts of this overview could not be refreshed",forbid:["Outside reporting range"]}
  ]},
  {name:"ambiguous-alert",overrides:{wl_notifications:[{...notifications[1],href:`/incidents/?site=${SITE_ID}&incident=n2&moment=4`}]},routes:[{slug:"ambiguous-alert",path:`/notifications/?site=${SITE_ID}&filter=security`,ready:"Review evidence"}]},
  {name:"failed-receipt",overrides:{wl_notifications:[notifications[1]],wl_notification_mark_read:{ok:false}},routes:[{slug:"failed-receipt",path:`/notifications/?site=${SITE_ID}&filter=security`,ready:"Review evidence"}]},
  {name:"camera-first",overrides:{wl_ai_context:{...context,business_context:{captured:true},onboarding:{steps:[]},cameras:[{id:"c1",channel:1,name:"Door",monitor:true,purpose:"general"}]}},routes:[{slug:"camera-first",path:`/setup/?site=${SITE_ID}`,ready:"Save cameras"}]},
  {name:"setup-code",overrides:{wl_ai_context:awaitingComputer},routes:[{slug:"setup-code",path:`/setup/?site=${SITE_ID}`,ready:"Create setup code"}]},
  {name:"setup-code-viewer",overrides:{wl_ai_context:awaitingComputer,wl_my_role:"viewer",wl_sites:[{...sites[0],open_code:"WL-AAAA-BBBB"}]},routes:[{slug:"setup-code-viewer",path:`/setup/?site=${SITE_ID}`,ready:"Ask an account owner or admin",forbid:["WL-AAAA-BBBB","Copy code","Create setup code"]}]},
  {name:"create-verify",overrides:accountView,routes:[{slug:"create-verify",path:"/admin/tenants/",ready:"New customer"}]},
  {name:"support-directory",overrides:{...accountView,wl_platform_me:{role:"platform_support"}},routes:[{slug:"support-directory",path:"/admin/tenants/",ready:"No customers match these filters",forbid:["Add customer","Create customer & issue code"]}]},
  {name:"camera-scope",overrides:cameraAccount,routes:[{slug:"camera-scope",path:approvalPath+"door",ready:"No recorded approvals for this camera.",forbid:["Entry camera","Read-only review","Enroll site","Record or change authorization"]}]},
  {name:"camera-denied",overrides:cameraAccount,routes:[{slug:"camera-denied",path:approvalPath+"unknown",ready:"This camera could not be verified",forbid:["Entry camera","Enroll site","Record or change authorization"]}]},
  {name:"equipment-role",overrides:{...cameraAccount,wl_platform_me:{role:"platform_support"}},routes:[{slug:"equipment-role",path:"/admin/tenants/?tenant="+TENANT_ID+"&site="+SITE_ID+"&tab=sites",ready:"Only platform administrators and owners can inspect equipment",forbid:["Issue enrollment code","Review computers","Refresh site checks","Review site removal and recovery","Installation and site history"]}]},
  ...["duplicate","site","hours"].map(k=>({name:"history-check-"+k,overrides:{wl_office_period:{enabled:false}},routes:[{slug:"history-check-"+k,path:"/analytics/?site="+SITE_ID+"&days=30",ready:"Retry daily counts",expect:["2026-09-01 to 2026-09-30","2 scheduled days returned","Reception peak"],forbid:["Retry daily counts","08-31"]}]})),
  {name:"wrong-office-site",overrides:{wl_office_period:{...officePeriod,site_id:SITE_2_ID}},routes:[{slug:"wrong-office-site",path:"/analytics/?site="+SITE_ID,ready:"Insights did not match the selected site and period.",forbid:["Reception peak"]}]},
  ...["link","retry"].map(k=>({name:"analytics-journey-"+k,overrides:{...accountView,wl_platform_commercial:{payments:[],invoices:[],support_notes:[],contracts:[]}},routes:[{slug:"analytics-journey-"+k,path:"/admin/tenants/?tenant="+TENANT_ID+"&site="+SITE_ID+"&tab=analytics",ready:k==="retry"?"Retry":"Scoped camera",forbid:["Forbidden camera"]}]})),
  {name:"month-scope",overrides:{...restaurantOverrides,wl_my_report_window:{site_id:SITE_ID,days:30,period:{start_service_date:"2026-09-01",end_service_date:dayKey},saved_reports:[]}},routes:[{slug:"month-scope",path:`/analytics/?site=${SITE_ID}&days=30`,ready:"Service-day reports",expect:["Last 30 completed calendar days"],forbid:["Retry insights"]}]},
  {name:"period-mismatch",overrides:{...restaurantOverrides,wl_my_report_window:{...restaurantOverrides.wl_my_report_window,site_id:SITE_2_ID}},routes:[{slug:"period-mismatch",path:`/analytics/?site=${SITE_ID}&days=7`,ready:"Insights did not match the selected site and period.",forbid:["Service-day reports","Completed service days"]}]},
  {name:"wrong-day",overrides:{...restaurantOverrides,wl_restaurant_day:{enabled:true,service_date:"2025-04-22"}},routes:[{slug:"wrong-day",path:`/reports/?site=${SITE_ID}&view=yesterday&date=${dayKey}`,ready:"Service-day records did not match this site and date.",forbid:["When was it busiest?"]}]},
  {name:"source-review",overrides:{wl_my_crm_share_status:null,wl_my_association_pilot:null},routes:[{slug:"source-review",path:`/settings/?site=${SITE_ID}`,ready:"Retry contact details",expect:["Choose a business date to compare sales records with the saved report."],forbid:["Select a completed operating date","No source configured.","Monitoring was not activated."]}]},
  {name:"owner-plan",overrides:accountPlan,routes:[{slug:"owner-plan",path:`/settings/account/?site=${SITE_ID}`,ready:"Cancellation requested",expect:["Draft price","Before changing service"],forbid:["Cancel at period end","Your history stays available","Choose example"]}]},
  {name:"documents-unavailable",overrides:{...accountPlan,wl_customer_documents:null},routes:[{slug:"documents-unavailable",path:"/settings/account/",ready:"Retry documents",forbid:["No invoices have been added"]}]},
  {name:"account-failed",overrides:{...accountPlan,wl_trial_status:null},routes:[{slug:"account-failed",path:"/settings/account/",ready:"Retry account details",forbid:["Loading your account","No plans are listed","No sites yet."]}]},
  {name:"plan-viewer",overrides:{...accountPlan,wl_my_role:"viewer"},routes:[{slug:"plan-viewer",path:"/settings/account/",ready:"Plan changes are owner-managed.",forbid:["Cancel at period end","No invoices have been added","Retry documents"]}]},

  {name:"invite-review",overrides:{},routes:[{slug:"invite-review",path:"/invite/?resume=1",ready:"Review team invitation",expect:["Join team"],forbid:["You are in"]}]},
  {name:"invite-resume",overrides:{wl_my_tenant:null,wl_my_account:null},routes:[{slug:"invite-resume",path:"/onboarding/",ready:"Join your existing team",expect:["Review invitation"],forbid:["Set up your first site"]}]},
  {name:"invite-missing",overrides:{},routes:[{slug:"invite-missing",path:"/invite/",ready:"Reopen the original invitation link",forbid:["You are in"]}]},
  {name:"people-viewer",overrides:{wl_my_role:"viewer"},routes:[{slug:"people-viewer",path:`/people/?site=${SITE_ID}&tab=today`,ready:"Only an owner or admin can see and manage people.",forbid:["Loading people","Reload People"]}]},
  {name:"people-site",overrides:{...peopleOps,wl_my_people_settings:{site_id:SITE_2_ID,enabled:false}},routes:[{slug:"people-site",path:`/people/?site=${SITE_ID}&tab=people`,ready:"People and camera settings could not be verified",forbid:["Put up the sign"]}]},
  ...["counts","missing","zero","other","duplicate","partial","retry"].map(kind=>{
    const empty=kind==="missing",clear=empty?0:6;
    const rec={site_id:SITE_ID,from:dayKey,to:dayKey,views:empty?0:12,faces_clear:clear,faces_small:0,named:0,named_body:0,
      visitors:kind==="partial"?null:clear,unsure:0,people:[],cameras:empty?[]:[{site_id:kind==="other"?SITE_2_ID:SITE_ID,camera:"Test gate",views:12,faces_clear:clear,faces_small:0,named:0,named_body:0}]};
    const bad=["other","duplicate","partial","retry"].includes(kind);
    return {name:"observation-"+kind,overrides:{...peopleOps,wl_my_attendance:{date:dayKey,people:[],working_day:false},wl_my_face_sightings:[],
      wl_my_headcount:{date:dayKey,staff_today:0,visitors_today:37,hours:kind==="duplicate"?[{hour:3,staff:0},{hour:3,staff:0}]:[]},
      wl_my_people_recognition:kind==="zero"?{...rec,visitors:0,unsure:6}:rec},
      routes:[{slug:"observation-"+kind,path:"/people/?site="+SITE_ID+"&tab=today&date="+dayKey,ready:bad?"Observations could not be verified":empty?"No saved camera views":kind==="zero"?"0 unidentified":"6 unidentified",
      forbid:["37 visitors","Not a working day",...(bad&&kind!=="retry"?["Test gate","Compare recorded visits"]:[])]}]};
  }),
  ...["factory","stale","denied"].map(kind=>({name:"profile-guide-"+kind,
    overrides:{wl_my_business_discovery:{site_id:SITE_ID,site_name:"Plant",timezone:"Asia/Karachi",can_edit:true,revision:4,draft:{industry:"factory",schedule_confirmed:true,working_days:[1,2],open_time:"09:00",close_time:"17:00",answers:{},skipped:[]}}},
    routes:[{slug:"profile-guide-"+kind,path:"/business-profile/?site="+SITE_ID+(kind==="denied"?"&site="+SITE_2_ID:""),ready:kind==="denied"?"This site is unavailable":"Choose what applies",forbid:kind==="denied"?["Manufacturing","Save and continue"]:[]}]
  })),
  {name:"people-date",overrides:{...peopleOps,wl_my_people_checks:{date:"2025-01-01",names:[],possible:[],visitors:[]}},routes:[{slug:"people-date",path:`/people/?site=${SITE_ID}&tab=checks&date=2026-09-30`,ready:"Sightings could not be verified",forbid:["Nothing to check for this day."]}]},
  {name:"team-unavailable",overrides:{wl_invitations:null},routes:[{slug:"team-unavailable",path:"/team/",ready:"Reload team",forbid:["Create invite","No members yet."]}]},
  {name:"team-read",overrides:{wl_members:[{user_id:USER_ID,is_you:true,role:"viewer",email:"viewer@example.com"}]},routes:[{slug:"team-read",path:"/team/",ready:"Read-only team access",forbid:["Create invite","Revoke","Invite someone"]}]},

  {name:"views-denied",overrides:{},routes:[{slug:"views-denied",path:"/control-room/?site=unassigned",ready:"Retry camera views",forbid:["Loading recent view","Checking this site's cameras"]}]},
  {name:"views-wrong-camera",overrides:{wl_ai_context:{...mappedSite,permissions:{approve:false}},wl_camera_config_snapshot:{camera_id:"different"}},routes:[{slug:"views-wrong-camera",path:`/control-room/?site=${SITE_ID}`,ready:"View unavailable",expect:["Owner or admin can refresh"],forbid:["Refresh view"]}]},
  {name:"note-reason",overrides:{...accountView,wl_platform_commercial:{support_notes:[],payments:[],invoices:[],contracts:[]}},routes:[{slug:"note-reason",path:`/admin/tenants/?tenant=${TENANT_ID}&tab=support`,ready:"Reason for the activity log"}]},
  {name:"conversation-scope",overrides:accountView,routes:[{slug:"conversation-scope",path:`/admin/tenants/?tenant=${TENANT_ID}&site=${SITE_ID}&tab=communications`,ready:"Reason for access",forbid:["Wrong thread"]}]},
  {name:"delivery-scope",overrides:{...accountView,wl_platform_site_history:{site_id:SITE_ID,recipients:[],items:[{channel:"email",status:"sent",report_date:dayKey}]}},routes:[{slug:"delivery-scope",path:`/admin/tenants/?tenant=${TENANT_ID}&site=${SITE_ID}&tab=communications&channel=delivery`,ready:"Report delivery history",expect:["Marked sent"],forbid:["Reason for access"]}]},
  {name:"customer-audit",overrides:accountView,routes:[{slug:"customer-audit",path:`/admin/tenants/?tenant=${TENANT_ID}&site=${SITE_ID}&tab=audit`,ready:"Recent platform actions",expect:["No reason recorded","Account activity across all sites"]}]},
  {name:"customer-mismatch",overrides:{...accountView,wl_platform_tenant:{tenant:{id:"different",name:"Wrong account"},sites,members:[]}},routes:[{slug:"customer-mismatch",path:`/admin/tenants/?tenant=${TENANT_ID}`,ready:"Retry customer details",forbid:["Wrong account","No sites yet."]}]},

  {name:"secondary-choice",overrides:{wl_ai_context:{...mappedSite,onboarding:{site_id:SITE_ID,steps:setupSteps.slice(0,1)},recorders:mappedSite.recorders.map(r=>({...r,state:"healthy",camera_count:0,camera_ids:[]})),cameras:mappedSite.cameras.map(c=>({...c,monitor:false}))}},routes:[{slug:"secondary-choice",path:`/setup/?site=${SITE_ID}&step=cameras`,ready:"Return to setup"}]},
  {name:"camera-edit",overrides:{wl_ai_context:mappedSite},routes:[{slug:"camera-edit",path:`/setup/?site=${SITE_ID}&step=cameras`,ready:"Return to setup",expect:["Main building recorder · Camera 1","Loading area recorder · Camera 1"],forbid:["Approve setup"]}]},
  {name:"camera-view",overrides:{wl_ai_context:mappedSite,wl_my_role:"viewer"},routes:[{slug:"camera-view",path:`/setup/?site=${SITE_ID}&step=cameras`,ready:"Return to setup",forbid:["Save cameras","Approve setup"]}]},
  {name:"control-denied",overrides:{},routes:[{slug:"control-denied",path:"/site-control/?site=unassigned",ready:"Retry camera settings",forbid:["Camera channels","No site assigned yet"]}]},
  {name:"health-denied",overrides:{},routes:[{slug:"health-denied",path:"/site-health/?site=unassigned",ready:"Retry site health",forbid:["No site to check yet.","Review cameras and areas"]}]},
  {name:"health-mismatch",overrides:{wl_ai_context:{...mappedSite,site:{id:SITE_2_ID}}},routes:[{slug:"health-mismatch",path:`/site-health/?site=${SITE_ID}`,ready:"Retry site health",forbid:["Main building recorder","No site to check yet."]}]},
  {name:"control-empty",overrides:{wl_sites:[]},routes:[{slug:"control-empty",path:"/site-control/",ready:"No site assigned yet",forbid:["Retry camera settings"]}]},
  {name:"support-expired",overrides:{wl_platform_me:{role:"platform_support"},wl_platform_support_session:{id:71,tenant_id:TENANT_ID,expires_at:"2000-01-01T00:00:00Z",customer:{tenant:{id:TENANT_ID,name:"Expired account"}}}},
    routes:[{slug:"support-expired",path:"/admin/support/?session=71",ready:"Support session unavailable",forbid:["Expired account","WATCHLOG SUPPORT MODE"]}]},
  {name:"support-reason",overrides:{wl_platform_me:{role:"platform_support"},wl_platform_tenants:{items:[{id:TENANT_ID,name:"First account"},{id:SITE_2_ID,name:"Second account"}]}},
    routes:[{slug:"support-reason",path:`/admin/support/?tenant=${TENANT_ID}`,ready:"Enter at least four characters"}]},
  {name:"finance-denied",overrides:{wl_platform_me:{role:"platform_support"}},
    routes:[{slug:"finance-denied",path:"/admin/billing/",ready:"Financial reports require",forbid:["Loading commercial status","No follow-up matches"]}]},
  {name:"finance-scope",overrides:{wl_platform_me:{role:"platform_admin"},wl_platform_tenants:{total:1,items:[{id:TENANT_ID,name:"Example account",subscription_status:"past_due",requested_plan:"standard"}]},wl_platform_management_overview:{sites:[],finance:null},wl_platform_billing:{by_plan:[],by_status:[{status:"past_due",tenants:1}],trials_expiring:[],transactions:[]}},
    routes:[{slug:"finance-scope",path:"/admin/billing/",ready:"Commercial action queue"}]},
  {name:"payment-access",overrides:{wl_platform_me:{role:"platform_support"},wl_platform_tenants:{items:[]},wl_platform_tenant:{tenant:{id:TENANT_ID,name:"Example account"},sites,members:[]},wl_platform_commercial:{support_notes:[],payments:[],invoices:[],contracts:[]},wl_platform_management_overview:{sites:[],finance:null}},
    routes:[{slug:"payment-access",path:`/admin/tenants/?tenant=${TENANT_ID}&tab=billing&billing=payments`,ready:"Only a platform owner or administrator can record payments.",forbid:["Invoice (optional)"]}]},
  {name:"missing-incident",overrides:{wl_operations_incidents_v2:[{id:101,site_id:SITE_ID,camera:"Entrance",incident_type:"after_hours",review_status:"open",severity:"warning",started_at:"2026-10-01T06:55:00Z"}]},
    routes:[{slug:"missing-incident",path:`/incidents/?site=${SITE_ID}&incident=999&attention=security`,ready:"The requested item was not found",expect:["Return to alerts","Select an incident to review it."]}]},
  {name:"wrong-moment",overrides:{wl_my_moment_detail:{id:22,site_id:SITE_2_ID,title:"Other location",has_view:true},wl_operations_incidents_v2:[]},
    routes:[{slug:"wrong-moment",path:`/incidents/?site=${SITE_ID}&moment=22`,ready:"The requested item was not found",forbid:["Other location"]}]},
  {name:"invalid-alert",overrides:{wl_notifications:[{...notifications[1],href:`/incidents/?site=${SITE_2_ID}&incident=23`}]},
    routes:[{slug:"invalid-alert",path:`/notifications/?site=${SITE_ID}&filter=security`,ready:"Review evidence"}]},
  {name:"same-site-name",overrides:{},routes:[{slug:"same-site-name",path:`/settings/?site=${SITE_ID}`,ready:"Add site"}]},
  {name:"setup-recorders",overrides:{wl_ai_context:{...multiRecorderOverrides.wl_ai_context,site:{id:SITE_ID},business_context:{captured:true},onboarding:{site_id:SITE_ID,steps:[]}}},
   routes:[{slug:"setup-many",path:`/setup/?site=${SITE_ID}`,ready:"Which cameras should WatchLog monitor?",expect:["1 of 2 recorders healthy"],forbid:["Install WatchLog for Windows"]}]},
  {name:"approved-offline",overrides:{wl_ai_context:{...context,site:{id:SITE_ID},connectivity:{agent_online:false},business_context:{captured:true},onboarding:{site_id:SITE_ID,steps:setupSteps}}},
   routes:[{slug:"approved-offline",path:`/setup/?site=${SITE_ID}`,ready:"Site connection needs attention",expect:["Current setup"],forbid:["WatchLog is connected","Monitoring is active for this site.","Approve setup"]}]},
  {name:"delivery-date",overrides:{wl_recipients:[],wl_my_delivery_history_v2:{site_id:SITE_ID,schema:"delivery-history-v2",timezone:"Asia/Karachi",items:[
   {id:"other",date:"2026-01-01",channel:"email",status:"failed"},{id:"matching",date:dayKey,channel:"whatsapp",status:"provider_accepted"}]}},
   routes:[{slug:"delivery-date",path:`/reports/delivery/?site=${SITE_ID}&view=yesterday&date=${dayKey}`,ready:"WhatsApp · Sent · delivery unconfirmed",expect:["Delivery for "+dayKey,"confirm receipt"]}]},
  {name:"proposal-review",overrides:{wl_my_role:"admin",wl_my_site_quotes:{site_id:SITE_ID,quotes:[{id:"proposal-a",site_id:SITE_ID,currency:"PKR",state:"offered",camera_ids:["c1"],camera_labels:{c1:"Lobby"},monthly_minor:100,base_rate_minor:100,expires_at:"2030-05-04T12:00:00Z",features:[{camera_id:"c1",feature_key:"visitor_flow",rate_minor:0}]}]},wl_my_camera_features:{site_id:SITE_ID,managed:true,features:[]}},
   routes:[{slug:"proposal-review",path:`/settings/?site=${SITE_ID}#service-proposals`,ready:"No current authorization recorded",expect:["Awaiting account owner review"],forbid:["Acknowledge proposal"]}]},
  {name:"proposal-denied",overrides:{wl_my_site_quotes:{site_id:SITE_ID,quotes:[{id:"wrong",site_id:SITE_2_ID,currency:"PKR",monthly_minor:100,camera_ids:["c1"],features:[],state:"offered"}]}},
   routes:[{slug:"proposal-denied",path:`/settings/?site=${SITE_ID}`,ready:"Proposals could not be verified.",forbid:["Acknowledge proposal","Awaiting verified proposals."]}]},
  {name:"setup-delay",overrides:{},routes:[{slug:"loading-setup",path:`/setup/?site=${SITE_ID}`,ready:"Set up Harbour Branch with WatchLog",forbid:["Set up your first site","Add a site first"]}]},
  {name:"directory-delay",overrides:{wl_platform_me:{role:"platform_admin"},wl_platform_management_overview:{sites:[],finance:null},wl_platform_tenants:{total:0,items:[]}},routes:[{slug:"loading-list",path:"/admin/tenants/",ready:"No customers match these filters."}]},
  ...["unconfigured","other","date"].map(kind=>({
    name:"saved-people-"+kind,overrides:{wl_my_report_snapshot:{...gapSnapshot,payload:{...gapSnapshot.payload,incidents:[],
      staff:{site_id:kind==="other"?SITE_2_ID:SITE_ID,date:kind==="date"?"2024-02-01":dayKey,visitors:17,on_list:0},
      review_completeness:{schema:"review-completeness-v1",status:"not_eligible"},
      business_measurements:{...gapSnapshot.payload.business_measurements,coverage:{known:false},window:{source:"unconfigured",state:"unknown"}}
    }}},routes:[{slug:"saved-people-"+kind,path:reportPath,ready:"Operating hours were not configured for this report.",expect:kind==="unconfigured"?["17 sighting groups","Attendance cannot be inferred."]:[],forbid:kind==="unconfigured"?["17 visitors"]:["17 sighting groups"]}]
  })),
  {name:"readiness",overrides:{wl_my_report_snapshot:gapSnapshot},routes:[
    {slug:"report-gap",path:`/reports/?site=${SITE_ID}&view=yesterday&date=${dayKey}`,ready:"Business results unavailable for",expect:["No operating observations were saved.","99% monitoring availability","0 of 44"],forbid:["0 fully qualify","complete offered observations"]},
    {slug:"home-gap",path:`/home/?site=${SITE_ID}`,ready:"Latest saved report ·",expect:["Business results unavailable for","Open saved report"]}
  ]},
  {name:"setup-required",overrides:{wl_sites:[{...sites[1],agents:0,setup_state:"awaiting_agent"}],wl_my_daily_intelligence:{meta:{site_id:SITE_2_ID,date:dayKey}},wl_my_report_snapshot:null},routes:[
    {slug:"report-setup",path:`/reports/?site=${SITE_2_ID}&view=yesterday`,ready:"Finish site setup",forbid:["Ask WatchLog about this report"]}
  ]},
  {name:"service-queue",overrides:{wl_platform_me:{role:"platform_admin"},wl_platform_management_overview:{sites:[{tenant_id:TENANT_ID,site_id:SITE_ID,configured_cameras:2,evidence_24h:4,latest_report:{date:dayKey}}]},wl_platform_operations:{sites:[{tenant_id:TENANT_ID,site_id:SITE_ID,tenant:"QA account",site:"Harbour Branch",agent_online:true,report_failures_7d:1}]}},
    routes:[{slug:"service-queue",path:"/admin/operations/",ready:"Review delivery history"}]},
  {name:"customer-context",overrides:{wl_platform_me:{role:"platform_admin"},wl_platform_management_overview:{sites:[],finance:null},
    wl_platform_site_history:{site_id:SITE_2_ID,id:"saved-a",date:dayKey,revision:2,coverage:0.99,business_evidence:{has_measurements:false},pdf_recorded:true,items:[{id:"saved-a",report_date:dayKey,revision:2,coverage_ratio:0.99}],total:1},
    wl_platform_tenants:{items:[],total:0},wl_platform_tenant:{tenant:{id:TENANT_ID,name:"QA account"},sites,members:[]}
  },routes:[{slug:"site-scope",path:`/admin/tenants/?tenant=${TENANT_ID}&site=${SITE_ID}&tab=sites`,ready:"Connect a site computer"}]},

  { name:"site-timeout", overrides:{}, routes:[{slug:"timeout",path:"/home/",ready:"WatchLog could not load your sites.",forbid:["Set up your first site"]}] },
  { name:"site-empty", overrides:{wl_sites:[]}, routes:[{slug:"empty",path:"/home/",ready:"Set up your first site",forbid:["Retry overview"]}] },
  { name:"admin-health", overrides:{wl_platform_me:{role:"platform_admin"},wl_platform_management_overview:{sites:[],finance:null}}, routes:[{slug:"admin-health",path:"/admin/",ready:"Customer health",expect:["No established sites yet."]}] },
  { name: "office", overrides: {}, routes },
  { name: "warehouse", overrides: warehouseOverrides, routes: warehouseRoutes },
  { name: "factory", overrides: factoryOverrides, routes: factoryRoutes },
  { name: "retail", overrides: retailOverrides, routes: retailRoutes },
  { name: "restaurant", overrides: restaurantOverrides, routes: restaurantRoutes },
  { name: "coverage-complete", overrides: fullyVerifiedOverrides, routes: fullyVerifiedRoutes },
  { name: "multi-recorder", overrides: multiRecorderOverrides, routes: multiRecorderRoutes },
  { name: "profile-named-recorder", overrides: profileRecorderOverrides, routes: profileRecorderRoutes },
  { name: "recorder-storage", overrides: storageRecorderOverrides, routes: storageRecorderRoutes },
];

const viewports = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
];

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });

const factoryFixture=scenarios.find(x=>x.name==="plant-links").overrides;
for(const kind of ["manager","foreign","viewer"]){
 const name="estimate-"+kind;
 const snapshot={...gapSnapshot,payload:{...gapSnapshot.payload,business_measurements:{...gapSnapshot.payload.business_measurements,
  measurements:[{key:"area",label:"Peak people seen at once · Packing",value:1,unit:"people in one view",denominator:2,denominator_unit:"qualified camera observations"}]}}};
 scenarios.push({name,overrides:{...factoryFixture,wl_my_role:kind==="viewer"?"viewer":"owner",wl_my_report_snapshot:snapshot,
  wl_analytics_studio:{...factoryFixture.wl_analytics_studio,can_manage:kind!=="viewer"},
  wl_factory_estimate_day:{site_id:kind==="foreign"?SITE_2_ID:SITE_ID,date:dayKey,source:"local_estimate",hours:[{start_at:dayKey+"T04:00:00Z",peak:6,estimated:2}]}},
  routes:[{slug:name,path:"/reports/?site="+SITE_ID+"&view=yesterday&date="+dayKey,ready:kind==="manager"?"Estimated activity":"Activity by area",expect:["1 person in one view",...(kind==="manager"?["09:00 PKT","6 people"]:[])],forbid:kind==="manager"?[]:["Estimated activity"]}]});
}
const factoryDestinations=["factory/?area=production","factory/?area=warehouse","factory/?area=dispatch","factory/?area=vehicles","people/","people/?tab=people","analytics/","analytics/cameras/","analytics/studio/","analytics/schedules/","incidents/","reports/?view=yesterday","reports/?view=week&returnDate="+briefDate,"reports/?view=monthly&returnDate="+briefDate,"reports/delivery/","ai/","settings/","settings/account/","setup/","site-health/","archive/","team/","control-room/","business-profile/","notifications/","setup/?help=1","site-control/","executive/?days=30","operations/","dashboard/","incidents/evidence/","control-room/advanced/","control-room/reports/"];
scenarios.push({name:"plant-journeys",overrides:{...factoryFixture,wl_analytics_studio:{...factoryFixture.wl_analytics_studio,sites:[{id:SITE_2_ID,name:"Other site",site_type:"office_commercial",cameras:[]},...factoryFixture.wl_analytics_studio.sites.map(site=>({...site,name:sites[0].name}))]}},routes:factoryDestinations.map((dest,i)=>({
 slug:"journey-"+i,path:"/"+dest+(dest.includes("?")?"&":"?")+"site="+SITE_ID+(dest.includes("returnDate=")?"":"&date="+briefDate)+"&shift=Morning"
}))});

scenarios.push({name:"audit-register",overrides:{...factoryFixture,wl_my_visit_day:rpcData.wl_my_visit_day},routes:[
 {slug:"audit-register",path:"/people/?site="+SITE_ID+"&date="+briefDate+"&category=contractor#recorded-visits",ready:"No visit records for this date."}
]});
scenarios.push({name:"audit-period",overrides:{...factoryFixture,
 wl_sites:[{...sites[0],site_type:undefined}],wl_my_site_context:{site_type:"other"},
 wl_my_saved_report_period:periodFixture},
 routes:[{slug:"audit-period",path:"/reports/?view=executive&site="+SITE_ID+"&returnDate="+briefDate,ready:"Executive summary",forbid:["internal software","No saved report date returned","Report report"]}]});
const browser = await chromium.launch({ headless: true });
const manifest = [];

try {
  for (const scenario of scenarios) for (const viewport of viewports) {
    const contextBrowser = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
    });
    const page = await contextBrowser.newPage();
    // Freeze the clock at the fixture's "now" so time-relative views (last 24 hours) are deterministic.
    await page.clock.setFixedTime(new Date(now));
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(String(error.message || error)));
    let release;
    const discovery={mode:scenario.routes[0].slug,calls:0,fallback:0,gate:new Promise(resolve=>{release=resolve})};
    if(["invite-review","invite-resume"].includes(discovery.mode))await page.addInitScript(()=>sessionStorage.setItem("wl_invite","fixture-only"));
    let overrides=scenario.overrides;
    if(discovery.mode==="video-play"){
      // Generate a short local test pattern in the hosted browser. No camera input.
      const generator=await contextBrowser.newPage();
      const data_b64=await generator.evaluate(async()=>{
        const canvas=document.createElement("canvas");canvas.width=96;canvas.height=64;
        const context=canvas.getContext("2d"),stream=canvas.captureStream(15);
        const recorder=new MediaRecorder(stream,{mimeType:"video/webm;codecs=vp8"});
        const chunks=[];recorder.ondataavailable=e=>chunks.push(e.data);
        const stopped=new Promise(resolve=>recorder.onstop=resolve);
        recorder.start();
        for(let i=0;i<12;i++){
          context.fillStyle=i%2?"#ffffff":"#000000";context.fillRect(0,0,96,64);
          await new Promise(r=>setTimeout(r,80));
        }
        recorder.stop();await stopped;stream.getTracks().forEach(t=>t.stop());
        return btoa(String.fromCharCode(...new Uint8Array(await new Blob(chunks).arrayBuffer())));
      });
      await generator.close();
      const bytes=Buffer.from(data_b64,"base64");
      const clip={request_id:"test-pattern",status:"ready",start_at:clipScope.start_at,end_at:clipScope.end_at,expires_at:"2026-10-02T08:00:00Z",chunks:1,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),content_type:"video/webm",file_extension:"webm"};
      overrides={...overrides,wl_incident_media:{...clipScope,clips:[clip]},wl_incident_clip_chunk:{request_id:clip.request_id,sequence_no:0,data_b64}};
    }
    await installFixture(page, overrides,discovery);

    for (const route of scenario.routes) {
      const target = BASE + route.path;
      if(route.path.startsWith("/people/")&&!route.slug.startsWith("journey-")){
        const forbidden=[];
        const watch=req=>{if(/rpc\/wl_(?:my_people|my_staff|register_visit|my_visit|add_person|set_people)/.test(req.url()))forbidden.push(req.url())};
        page.on("request",watch);
        await page.goto(target,{waitUntil:"domcontentloaded"});
        const main=page.locator("main");
        await main.getByText("🔒 Coming soon",{exact:true}).waitFor({timeout:10000});
        const back=new URL(await main.getByRole("link",{name:"Back to overview"}).getAttribute("href"),BASE);
        if(back.pathname!=="/home/"||forbidden.length||await main.locator("form, input, button").count()||await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error("Locked workforce access or layout regression");
        page.off("request",watch);
        const filename=route.slug+"-"+viewport.name+".png";
        await page.screenshot({path:path.join(OUT,filename),fullPage:true});
        manifest.push({route:route.slug,viewport:viewport.name,url:target,screenshot:filename,pageErrors:[...pageErrors]});
        pageErrors.length=0;
        continue;
      }
      await page.goto(target, { waitUntil: "domcontentloaded" });
      if(route.slug.startsWith("journey-")){
        const check=async()=>{
          const menu=page.locator('nav[aria-label="Factory navigation"]');
          await menu.waitFor({state:"attached",timeout:12000});
          const links=await menu.locator("a").evaluateAll(list=>list.map(a=>a.href));
          if(!links.length)throw Error("Empty navigation");
          for(const href of links){
            const url=new URL(href,BASE);
            if(url.searchParams.get("site")!==SITE_ID||(url.searchParams.get("date")||url.searchParams.get("returnDate"))!==briefDate||url.searchParams.get("shift")!=="Morning")throw Error("Scope lost "+url.pathname);
          }
          if(await menu.locator("a[href^='/factory/']").count()!==4)throw Error("Missing department links");
          if(route.path.startsWith("/control-room/advanced/"))await page.getByRole("heading",{name:"What needs attention at "+sites[0].name}).waitFor({timeout:6000});
          if(route.path.startsWith("/control-room/reports/"))await page.getByRole("heading",{name:sites[0].name+" operations report"}).waitFor({timeout:6000});
          if(route.path.startsWith("/analytics/schedules/")){
            const selected=page.getByRole("combobox",{name:"Site",exact:true});
            if(await selected.inputValue({timeout:5000})!==SITE_ID)throw Error("Wrong site for schedules");
          }
          if(route.path.startsWith("/setup/?help="))await page.getByText("What needs attention?",{exact:true}).waitFor({timeout:6000});
          if(route.path.startsWith("/executive/")&&new URL(page.url()).searchParams.get("view")!=="monthly")throw Error("Invalid report period");
          if(route.path.startsWith("/factory/"))await page.getByText(/area=(production|warehouse)/.test(route.path)?"🔒 Coming soon":"Choose cameras and areas",{exact:true}).waitFor({timeout:5000});
          const layout=await page.evaluate(()=>{
            const main=document.querySelector("main");
            if(!main)return "Main region missing";
            if(document.documentElement.scrollWidth>innerWidth+2)return "Layout exceeds screen";
            if(/Times use undefined|undefined · location type/.test(main.innerText))return "Site label missing";
            for(const el of main.querySelectorAll(".ow-tabs,.factory-actions,.ow-note")){
              if(!el.clientWidth)continue;
              if(el.scrollWidth>el.clientWidth+2)return "Hidden controls in "+el.className;
              if(innerWidth<=760){
                for(const a of el.querySelectorAll("a,button")){
                  const box=a.getBoundingClientRect();
                  if(box.width&&box.height<40)return "Short touch target in "+el.className;
                }
              }
            }
            return "";
          });
          if(layout)throw Error(layout);
        };
        try{await check();await page.reload({waitUntil:"domcontentloaded"});await check()}
        catch(e){console.error("Navigation",route.slug,viewport.name,page.url(),String(e).slice(0,90));pageErrors.push(route.slug+" lost site navigation or period")}
        const screenshot=route.slug+"-"+viewport.name+".png";
        await page.screenshot({path:path.join(OUT,screenshot),fullPage:true});
        manifest.push({route:route.slug,viewport:viewport.name,url:target,screenshot,pageErrors:[...pageErrors]});
        pageErrors.length=0;
        continue;
      }
      if(["loading-list","loading-setup"].includes(route.slug)){
        const dir=route.slug==="loading-list";
        try{
          await page.getByText(dir?"Loading customers…":"Checking your site setup…").first().waitFor({timeout:10000});
          const pending=await page.locator("main").innerText();
          if(/No customers match|0 customers|Add a site first|Set up your first site/.test(pending))throw Error("False empty state during discovery");
        }finally{release()}
        if(dir)await page.getByRole("button",{name:"Retry customer list"}).click({timeout:8000});
      }
      if(route.slug==="timeout"){
        try{await page.getByText("Loading your sites…",{exact:true}).first().waitFor({timeout:10000})}
        finally{release()}
      }
      try {
        const ready=["home","plant-viewer"].includes(route.slug)?page.locator("#management-attention h2").filter({hasText:route.ready}):page.getByText(route.ready, { exact: false }).first();
        await ready.waitFor({ state: "visible", timeout: 15000 });
      } catch (error) {
        // Preserve the failure AND capture diagnostics for the remaining routes.
        pageErrors.push("Required content not visible: " + route.ready);
        const diagnostic = await page.locator("body").innerText().catch(()=>"Body unavailable");
        await fs.writeFile(path.join(OUT, `${route.slug}-${viewport.name}-failure.txt`), diagnostic);
      }
      await page.waitForTimeout(500);
      if(route.slug==="home"&&viewport.name==="mobile"){
        const trigger=page.locator('[aria-controls="site-navigation"]');
        if(await page.locator("#site-navigation").isVisible())pageErrors.push("Closed navigation visible on mobile");
        await trigger.click({timeout:5000});
        await page.locator(".ow-nav.open").waitFor({timeout:5000});
        await page.keyboard.press("Escape");
        await page.locator(".ow-nav.open").waitFor({state:"detached",timeout:5000});
        if(!await trigger.evaluate(el=>el===document.activeElement))pageErrors.push("Navigation did not return focus");
      }
      if(route.slug==="attention"){
        await page.getByRole("tab",{name:/^Staff/}).click({timeout:5000});
        if(!await page.locator('button.ow-btn').filter({hasText:"Mark all read"}).first().isDisabled())pageErrors.push("Filtered bulk read enabled");
        await page.getByRole("button",{name:"Show all alerts"}).click({timeout:5000});
      }
      if(["reports","insights","register"].includes(route.slug)){
        const link=page.locator(".ow-next a[href*='site=']").first();
        const url=new URL(await link.getAttribute("href",{timeout:5000}),BASE);
        if(url.searchParams.get("site")!==SITE_ID)pageErrors.push("Lost site context on "+route.slug);
      }
      if(route.slug==="admin-health"){
        await page.getByRole("button",{name:"Refresh data"}).click({timeout:5000});
        await page.getByText("Customer health",{exact:true}).first().waitFor({timeout:5000});
        if(discovery.fallback)pageErrors.push("Unexpected platform fallback");
      }
      if(["timeout","empty"].includes(route.slug)&&discovery.calls!==1)pageErrors.push("Expected one site request, saw "+discovery.calls);
      if(["health-denied","health-mismatch"].includes(route.slug)&&await page.locator('section[aria-label="Needs attention"]').count())throw Error("Health panel shown without authorized site");
      if(discovery.unscoped)throw Error("Unassigned site triggered a camera request");
      if(route.slug==="camera-view"&&await page.locator("input[aria-label*='Name for camera']:enabled").count())throw Error("Viewer can edit cameras");
      if(route.slug==="camera-first"){
        await page.getByRole("button",{name:"Save cameras"}).click();
        await page.getByText("0 of 1 camera updates confirmed",{exact:false}).waitFor({timeout:5000});
        if(discovery.advanced)throw Error("Unverified camera mapping advanced setup");
      }
      if(route.slug==="secondary-choice"){
        const picker=page.getByLabel("Filter cameras by recorder");
        await picker.selectOption("rec-b");
        const monitor=page.getByLabel("Loading area recorder · Monitor camera 1",{exact:true});
        await monitor.check({timeout:5000});
        if(await page.getByLabel("Main building recorder · Monitor camera 1",{exact:true}).count())throw Error("Unrelated input in recorder selection");
        await page.getByRole("button",{name:"Save cameras"}).click({timeout:5000});
        await page.getByText("Camera changes saved.",{exact:false}).first().waitFor({timeout:5000});
        const [args]=discovery.saved||[];
        if(discovery.advanced||discovery.saved?.length!==1||args.p_site_id!==SITE_ID||args.p_camera_id!=="c3"||args.p_monitor!==true)throw Error("Secondary choice crossed recorder scope");
        await page.reload();
        await monitor.waitFor({timeout:8000});
        if(!await monitor.isChecked()||await page.getByLabel("Main building recorder · Monitor camera 1",{exact:true}).isChecked())throw Error("Secondary camera choice lost");
      }
      if(route.slug==="camera-edit"){
        const save=page.getByRole("button",{name:"Save cameras"});
        if(!await save.isDisabled())throw Error("Unchanged cameras can be submitted");
        await page.getByLabel("Main building recorder · Name for camera 1",{exact:true}).fill("Front door",{timeout:5000});
        await page.getByRole("searchbox",{name:"Find a camera"}).fill("Rear access");
        if(!await save.isDisabled())throw Error("Hidden edits must block save");
        await page.getByText("Some changes are hidden.",{exact:false}).first().waitFor({timeout:5000});
        await page.getByRole("button",{name:"Show all cameras"}).click();
        await save.click({timeout:5000});
        await page.getByText("Camera changes saved.",{exact:false}).first().waitFor({timeout:5000});
        await page.getByText("No changes to save.").first().waitFor({timeout:5000});
        const [args]=discovery.saved||[];
        if(discovery.advanced||discovery.saved?.length!==1||args.p_site_id!==SITE_ID||args.p_camera_id!=="c1"||args.p_name!=="Front door")throw Error("Wrong camera write scope");
      }
      if(route.slug==="note-reason"){
        const submit=page.getByRole("button",{name:"Add note",exact:true});
        await page.getByLabel("Internal note",{exact:true}).fill("Reviewed setup",{timeout:5000});
        if(!await submit.isDisabled())throw Error("Support note would supply its own audit reason");
        await page.getByLabel("Reason for the activity log").fill("Case 720",{timeout:5000});
        if(!await submit.isEnabled())throw Error("Separate note reason not accepted");
      }
      if(route.slug==="ticket-site"||route.slug==="ticket-denied"){
        if(route.slug==="ticket-site"){
          if(discovery.ticketSite)throw Error("Unexpected fallback to another queue");
          await page.locator("select").filter({has:page.locator('option[value="'+SITE_ID+'"]')}).first().selectOption(SITE_ID);
        }else{
          discovery.retryTicket=true;
          await page.getByRole("button",{name:"Refresh",exact:true}).first().click();
        }
        await page.getByText("No matching tickets in the returned queue.").first().waitFor({timeout:6000});
        if(discovery.ticketSite!==SITE_ID)throw Error("Wrong site on recovery");
      }
      if(route.slug==="visit-map-overview"){
        const jump=page.getByRole("link",{name:/^Contractor, 5 recorded, 2 missing/});
        const target=new URL(await jump.getAttribute("href",{timeout:5000}),BASE);
        if(target.searchParams.get("site")!==SITE_ID||target.searchParams.get("date")!==briefDate||target.searchParams.get("category")!=="contractor"||target.hash!=="#recorded-visits")throw Error("Gate category scope");
      }
      if(["visit-map-busy","visit-map-closed"].includes(route.slug)){
        const block=page.locator("#recorded-visits"),rows=block.locator("li");
        const click=name=>block.getByRole("button",{name,exact:true}).click({timeout:4000});
        if(await rows.count()!==5)throw Error("Unfiltered visit list");
        if(route.slug==="visit-map-closed"&&await block.getByRole("button",{name:"Record departure"}).count())throw Error("Closed visit action");
        await click("Show missing departures");
        if(await rows.count()!==2)throw Error("Missing departures mismatch");
        const search=block.getByRole("searchbox");
        await search.fill("GATE-117");
        if(await rows.count()!==1)throw Error("Reference mismatch");
        await search.fill("gate-102");
        await block.getByText("No matching visits.",{exact:false}).waitFor({timeout:4000});
        if(route.slug==="visit-map-busy"&&!await page.getByRole("button",{name:"Close reviewed register"}).isDisabled())throw Error("Filter bypassed day close");
        await click("Clear filters");await click("Next");await click("Next");
        if(await rows.count()!==5||await block.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Last visit page layout");
        await click("Previous");
      }
      if(["visit-cycle","visit-recover"].includes(route.slug)){
        const click=name=>page.getByRole("button",{name,exact:true}).click({timeout:5000});
        await click("Record arrival");
        if(route.slug==="visit-recover"){
          await page.getByText("The change could not be confirmed.",{exact:false}).first().waitFor({timeout:5000});
          await click("Refresh register");await click("Retry same arrival");
          await page.getByText("No duplicate was added.",{exact:false}).first().waitFor({timeout:5000});
        }
        await page.getByRole("button",{name:"Record departure"}).waitFor({timeout:5000});
        if(!await page.getByRole("button",{name:"Close reviewed register"}).isDisabled())throw Error("Open departure allowed reviewed closure");
        await click("Record departure");await page.getByText("Departure recorded.",{exact:true}).waitFor({timeout:5000});
        page.once("dialog",d=>d.accept());await click("Close reviewed register");
        await page.getByText("Visit register closed.",{exact:true}).waitFor({timeout:5000});
        if(await page.getByRole("button",{name:"Record arrival"}).count()||discovery.day.records.length!==1)throw Error("Invalid closed register");
      }
      if(route.slug.startsWith("ticket-proof-")&&route.slug!=="ticket-proof-duplicate"){
        const k=route.slug.slice("ticket-proof-".length),button=name=>page.getByRole("button",{name,exact:true});
        await page.getByRole("row").filter({hasText:"Repair example"}).getByRole("button",{name:"Open",exact:true}).click({timeout:5000});
        if(k==="scope"){
          await button("Retry ticket details").waitFor({timeout:5000});
          if(!await button("Attach evidence reference").isDisabled())throw Error("Unverified reference allowed");
        }else if(k==="evidence"||k==="missing"){
          await page.getByLabel("Existing event ID").fill("19",{timeout:5000});
          await page.getByLabel("Evidence note").fill("Fixture note");
          await button("Attach evidence reference").click({timeout:5000});
          await page.getByText(k==="missing"?"The latest details did not confirm":"Evidence reference confirmed.",{exact:false}).first().waitFor({timeout:6000});
          if(k==="evidence")await page.getByText("Event #19",{exact:true}).first().waitFor({timeout:5000});
        }else{
          const action=page.locator("select").filter({has:page.locator('option',{hasText:"Select action"})});
          for(const name of k==="verify"?["verify","close","reopen"]:[k==="assign"||k==="reject"?k:"verify"]){
            await action.selectOption(name,{timeout:6000});
            if(name==="assign")await page.locator("select").filter({has:page.locator("option",{hasText:"Select operator"})}).first().selectOption({label:"operator@example.invalid"},{timeout:5000});
            await page.getByLabel("Reason or resolution details").fill("Checked fixture");
            await button("Save action").click({timeout:5000});
            if(["history","actor"].includes(k)){
              await page.getByText(k==="actor"?"The ticket changed or left this queue":"The latest details did not confirm",{exact:false}).first().waitFor({timeout:6000});break;
            }
            await page.getByText("Change saved.",{exact:true}).waitFor({timeout:6000});
          }
          if(k==="verify"&&(discovery.row?.state!=="reopened"||discovery.audit?.length!==3||await button("Publish resolution").count()))throw Error("Reopen not verified");
        }
      }
      if(["ticket-cycle","ticket-stale","ticket-wrong-state","ticket-self"].includes(route.slug)){
        await page.getByRole("row").filter({hasText:"Service example"}).getByRole("button",{name:"Open",exact:true}).click({timeout:5000});
        await page.getByText("Action history",{exact:true}).waitFor({timeout:5000});
        const action=page.locator('select').filter({has:page.locator('option',{hasText:"Select action"})});
        if(route.slug==="ticket-self"){
          await page.getByText("No evidence references",{exact:false}).first().waitFor({timeout:5000});
          if(await action.locator('option[value="verify"]').count())throw Error("Self verification available");
        }else{
          for(const [i,value] of ["acknowledge","start","submit"].entries()){
            await action.selectOption(value,{timeout:6000});
            await page.getByLabel("Reason or resolution details").fill("Checked locally");
            await page.getByRole("button",{name:"Save action",exact:true}).click({timeout:5000});
            if(route.slug!=="ticket-cycle"){
              await page.getByText(route.slug==="ticket-stale"?"Ticket changed.":"Change could not be confirmed.",{exact:false}).first().waitFor({timeout:5000});
              if(await page.getByText("Change saved.",{exact:true}).count())throw Error("False ticket receipt");
              break;
            }
            await page.getByText("Revision "+(i+2),{exact:false}).first().waitFor({timeout:6000});
          }
        }
      }
      if(route.recovery){
        const href=await page.getByRole("link",{name:route.recovery,exact:true}).first().getAttribute("href",{timeout:5000});
        const recovery=new URL(href,BASE);
        if(discovery.wrongRead||recovery.searchParams.get("site")!==SITE_ID||recovery.searchParams.getAll("site").length!==1||["date","moment","incident","reportDay"].some(k=>recovery.searchParams.has(k)))throw Error("Ambiguous link caused a data read or unsafe recovery: "+route.slug);
      }
      if(route.slug.startsWith("goal-check-")){
        const kind=route.slug.slice(11),panel=page.locator("#management-goals");
        const button=name=>panel.getByRole("button",{name,exact:true});
        const see=text=>panel.getByText(text,{exact:false}).first().waitFor({state:"visible",timeout:5000});
        if(kind==="missing"){
          await see("Not measured");await see("0 met · 0 below target · 1 without a result");
          if(await button("Request service review").count())throw Error("Missing result offered a service ticket");
        }else if(kind.startsWith("policy")){
          await button("Automatic review settings").click();
          await panel.getByRole("checkbox").click();
          await panel.getByRole("spinbutton").fill("90");
          await panel.getByRole("textbox").fill("Fixture check");
          if(kind!=="policy-off")page.once("dialog",d=>d.accept());
          await button("Save automatic review").click();
          await see(kind==="policy"?"Automatic review authorization saved.":kind==="policy-off"?"Automatic review disabled.":"Automatic review settings could not be confirmed");
        }else{
          await see("0 of 7 completed business days");
          page.once("dialog",d=>d.accept());
          await button("Request service review").click();
          await see(kind==="created"?"Service review requested. Ticket 83.":kind==="older"?"An earlier service ticket is still open":"Request could not be confirmed");
          if(kind==="older")await see("period ending 2026-09-23");
          if(await button("Request service review").count())throw Error("Duplicate service ticket offered");
          if(kind==="scope"){
            await button("Refresh goals").click();
            await see("Service ticket 83");
          }
        }
      }
      if(route.slug==="goal-period"){
        const href=await page.locator("#management-goals").getByRole("link",{name:"Review register",exact:true}).getAttribute("href");
        const target=new URL(href,BASE);
        if(target.pathname!=="/people/"||target.hash!=="#register-closing"||target.searchParams.get("date")!=="2026-09-30"||target.searchParams.has("tab")||target.searchParams.get("site")!==SITE_ID)throw Error("Register must match the missed goal period and site");
      }
      if(route.slug==="review-pending"){
        await page.getByRole("button",{name:"Approve",exact:true}).first().click({timeout:5000});
        await page.getByText("The updated state could not be confirmed.",{exact:false}).first().waitFor({timeout:6000});
      }
      if(route.slug.startsWith("shift-preview-")){
        const week=page.getByRole("group",{name:"Weekly shift preview"});
        if(route.slug==="shift-preview-retry"){
          if(await week.count())throw Error("Foreign calendar visible");
          await page.getByRole("button",{name:"Retry calendar"}).click();
        }
        await week.waitFor({timeout:5000});
        if(await week.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Shift preview overflow");
        if(route.slug==="shift-preview-approved"){
          await week.getByText("22:00–02:00 +1",{exact:true}).waitFor({timeout:3000});
          if(await page.getByRole("button",{name:"Approve operating calendar"}).count())throw Error("Viewer approval");
        }else{
          if(await week.locator("summary").filter({hasText:"Not set"}).count()!==7)throw Error("Unconfirmed week labelled closed");
          const monday=week.locator("details").first();
          await monday.locator("summary").click();
          const add=monday.getByRole("button",{name:"Add operating interval"});
          await add.click();await add.click();
          await monday.getByText("Check the times",{exact:true}).waitFor({timeout:3000});
          if(await page.getByRole("button",{name:"Approve operating calendar"}).isEnabled())throw Error("Overlapping shifts allowed");
          await monday.getByRole("button",{name:"Remove interval"}).last().click();
          await monday.getByText("09:00–17:00",{exact:true}).waitFor({timeout:3000});
        }
      }
      if(route.slug==="pilot-switch"){
        await page.getByText("Prepare association pilot",{exact:true}).click();
        await page.locator('article[role="button"]').filter({hasText:"North Warehouse"}).first().click();
        await page.waitForURL(url=>url.searchParams.get("site")===SITE_2_ID);
        await page.reload();
        await page.getByText("Review permanent removal",{exact:true}).waitFor({timeout:6500});
        if(await page.getByText("Site Association pilot",{exact:true}).count())throw Error("Pilot scope leaked on reload");
        await page.goto(BASE+"/settings/?site="+SITE_ID);
        await page.getByText("Prepare association pilot",{exact:true}).waitFor({timeout:8000});
        await page.goBack();
        await page.getByText("Review permanent removal",{exact:true}).waitFor({timeout:8000});
        if(new URL(page.url()).searchParams.get("site")!==SITE_2_ID||await page.getByText("Site Association pilot",{exact:true}).count())throw Error("Pilot scope leaked on browser Back");
      }
      if(route.slug==="home-scope-retry"){
        if(discovery.homeReads!==1||await page.getByText("Open saved report",{exact:true}).count())throw Error("Unverified report offered");
        await page.getByRole("button",{name:"Retry site summary",exact:true}).click({timeout:5000});
        await page.getByText("Latest saved report ·",{exact:false}).first().waitFor({timeout:6000});
        if(discovery.homeReads!==2)throw Error("Report recovery changed scope");
      }
      if(route.slug.startsWith("history-check-")){
        await page.getByRole("button",{name:"Retry daily counts",exact:true}).click({timeout:5000});
        await page.getByText("2 scheduled days returned",{exact:false}).first().waitFor({timeout:5000});
        if(discovery.historyReads!==2)throw Error("Daily count retry changed scope");
      }
      if(route.slug.startsWith("analytics-journey")){
        if(route.slug==="analytics-journey-retry"){
          if(await page.getByText("Forbidden camera",{exact:true}).count())throw Error("Unrelated camera appeared");
          await page.getByRole("button",{name:"Retry",exact:true}).first().click({timeout:5000});
        }
        await page.getByText("Scoped camera",{exact:true}).first().waitFor({timeout:5000});
        await page.getByRole("button",{name:"Reload site profile",exact:true}).click({timeout:5000});
        await page.getByRole("button",{name:"Save business profile",exact:true}).waitFor({timeout:5000});
        const link=page.getByRole("link",{name:/Open support workflow/}).first();
        await link.click({timeout:5000});
        await page.getByText("Support Mode and internal notes apply to the whole customer account.",{exact:false}).first().waitFor({timeout:5000});
        const q=new URL(page.url()).searchParams;
        if(q.get("tenant")!==TENANT_ID||q.get("site")!==SITE_ID||q.get("tab")!=="support")throw Error("Lost support scope");
        if(!await page.getByRole("button",{name:"Open Support Mode",exact:true}).isDisabled())throw Error("Support requires reason");
        await page.goBack();
        await page.getByText("Scoped camera",{exact:true}).first().waitFor({timeout:7000});
      }
      if(route.slug==="month-scope"){
        const link=new URL(await page.getByRole("link",{name:"Check report status",exact:true}).getAttribute("href"),page.url());
        if(link.searchParams.get("site")!==SITE_ID||link.searchParams.get("view")!=="monthly")throw Error("Monthly report route lost scope");
      }
      if(route.slug.startsWith("saved-day-")){
        const check=page.getByRole("button",{name:"Check for updates",exact:true});
        await check.click({timeout:5000});
        if(route.slug!=="saved-day-missing"){
          await page.getByText("The previous saved report is still shown.",{exact:false}).waitFor({timeout:5000});
          if(await page.getByText("Observed queue",{exact:false}).count())throw Error("Unverified revision shown");
          await page.getByRole("button",{name:"Retry saved report",exact:true}).click({timeout:5000});
        }
        await page.getByText("Showing saved revision 3",{exact:false}).waitFor({timeout:5000});
        if(discovery.reads!==(route.slug==="saved-day-missing"?2:3))throw Error("Unexpected saved report read count");
      }
      if(route.slug==="audit-register"){
        const category=page.getByRole("combobox",{name:"Filter visits"});
        if(await category.inputValue({timeout:4500})!=="contractor")throw Error("Missing contractor scope");
        await category.selectOption("visitor");
        const url=new URL(page.url());
        if(url.searchParams.get("site")!==SITE_ID||url.searchParams.get("date")!==briefDate||url.searchParams.get("category")!=="visitor")throw Error("Wrong visit category");
        await page.getByRole("button",{name:"Clear filters"}).click({timeout:3000});
        if(new URL(page.url()).searchParams.has("category"))throw Error("Stale category");
      }
      if(route.slug==="audit-period"){
        const select=page.getByLabel("Select report date");
        await select.waitFor({timeout:6000});
        const strip=page.locator(".wl-days button");
        if(await strip.count()!==7)throw Error("Expected seven daily choices");
        await strip.last().click();
        if(!(await strip.last().getAttribute("aria-label")).startsWith(await select.inputValue()))throw Error("Period selection mismatch");
        await page.getByRole("tab",{name:"Completed day"}).click();
        await page.waitForURL(url=>url.searchParams.get("date")===briefDate&&url.searchParams.get("site")===SITE_ID,{timeout:4500});
      }
      if(route.slug==="period-retry"){
        await page.getByRole("button",{name:"Compare saved reports"}).click({timeout:5000});
        await page.getByRole("button",{name:"Retry comparison"}).click({timeout:5000});
        const download=page.getByRole("link",{name:"Open printable report",exact:false});
        await download.waitFor({timeout:5000});
        const html=await download.evaluate(async a=>(await fetch(a.href)).text());
        if(!html.includes("1 provisional")||!html.includes("5 missing")||!html.includes("0 people"))throw Error("Print qualification missing");
        await page.getByLabel("Select report date").selectOption("2026-09-28");
        if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2))throw Error("Saved report comparison overflows");
      }
      if(route.slug==="report-link"){
        const href=await page.getByRole("link",{name:"Review incident 872",exact:true}).evaluate(a=>a.href);
        const u=new URL(href);
        if(u.pathname!=="/incidents/"||u.searchParams.get("incident")!=="872"||u.searchParams.get("site")!==SITE_ID||u.searchParams.get("reportDay")!==dayKey)throw Error("Direct incident scope lost");
      }
      if(route.slug==="media-late"){
        await page.locator('img[alt^="Incident image"]').first().waitFor({timeout:5000});
        if(discovery.reads!==2)throw Error("Expected a single availability retry");
      }
      if(route.slug==="report-day"){
        await page.getByRole("button").filter({hasText:"West door"}).first().waitFor({timeout:6000});
        const url=new URL(await page.getByRole("link",{name:"Return to report"}).evaluate(a=>a.href));
        if(url.searchParams.get("site")!==SITE_ID||url.searchParams.get("date")!=="2026-10-01"||url.pathname!=="/reports/")throw Error("Report scope lost");
      }
      if(["moment-missing-time","moment-wrong-id"].includes(route.slug)){
        await page.getByRole("button",{name:"Show camera view"}).click({timeout:5000});
        await page.getByRole("button",{name:"Retry camera view"}).waitFor({timeout:5000});
        if(await page.locator('img[alt^="Camera view at"]').count())throw Error("Unverified review image");
      }
      if(route.slug==="queue-cycle"){
        await page.getByRole("button",{name:"Acknowledge",exact:true}).click({timeout:5000});
        await page.getByText("Incident acknowledged.",{exact:false}).waitFor({timeout:5000});
        await page.getByRole("button",{name:"Resolve",exact:true}).click({timeout:5000});
        await page.getByText("Incident resolved.",{exact:false}).waitFor({timeout:5000});
      }
      if(route.slug==="media-gap"){
        await page.locator("summary").filter({hasText:"Intervals without ready footage"}).click({timeout:5000});
        await page.getByRole("button",{name:"Load video"}).first().click({timeout:5000});
        await page.getByText("Retry footage",{exact:true}).waitFor({timeout:5000});
      }
      if(["receipt-wrong","receipt-stale"].includes(route.slug)){
        await page.getByRole("button",{name:"Acknowledge",exact:true}).click({timeout:5000});
        await page.getByText("before trying again.",{exact:false}).first().waitFor({timeout:5000});
      }
      if(route.slug==="video-play"){
        await page.getByRole("button",{name:"Load video"}).click({timeout:5000});
        await page.locator("video").first().evaluate(v=>v.play(),null,{timeout:6000});
        await page.waitForFunction(()=>{const v=document.querySelector("video");return v?.videoWidth===96&&v.currentTime>0},null,{timeout:5000});
      }
      if(route.slug==="media-clips"){
        await page.getByRole("button",{name:"Prepare download",exact:true}).click();
        await page.getByRole("link",{name:"Download verified footage"}).waitFor({timeout:5000});
      }
      if(route.slug==="image-other"&&discovery.imageLoads)throw Error("Unrelated camera requested");
      if(["only-later","image-recovery","image-order"].includes(route.slug)){
        if(route.slug==="image-recovery")await page.getByRole("button",{name:"Retry image"}).click({timeout:5000});
        await page.getByText("Saved after trigger",{exact:false}).first().waitFor({timeout:5000});
        const picture=page.locator('img[alt^="Incident image"]').first();
        await picture.waitFor({timeout:5000});
        if(!await picture.evaluate(img=>img.complete&&img.naturalWidth>0)||discovery.imageLoads!==(route.slug==="image-recovery"?2:1))throw Error("Image recovery did not finish");
      }
      if(route.slug==="media-match"){
        await page.getByRole("navigation",{name:"Incident timeline"}).getByRole("button").last().click();
        await page.getByText("Recorded image",{exact:false}).first().waitFor({timeout:5000});
        await page.locator('img[alt^="Incident image"]').first().waitFor({timeout:5000});
        const order=await page.locator('section[aria-label="Supporting evidence"],section[aria-label="Management action"]').first().getAttribute("aria-label");
        if(order!=="Supporting evidence")throw Error("Evidence follows management");
      }
      if(route.slug.startsWith("signup-")){
        const activate=page.getByRole("button",{name:"Activate",exact:true});
        if(route.slug==="signup-support"){
          if(await activate.count())throw Error("Support can activate accounts");
        }else if(route.slug==="signup-retry"){
          await page.getByRole("button",{name:"Retry sign-ups"}).click({timeout:5000});
          await activate.waitFor({timeout:5000});
        }else{
          page.once("dialog",d=>d.accept());await activate.click({timeout:5000});
          await page.getByText(route.slug==="signup-confirm"?"pending@example.test email confirmed":"Activation could not be confirmed",{exact:false}).first().waitFor({timeout:6000});
          if(discovery.signups!==2||!discovery.activation)throw Error("Missing activation readback");
        }
      }
      if(route.slug.startsWith("inventory-")){
        const panel=page.locator("section").filter({has:page.getByRole("heading",{name:"Installer inventory"})}).last();
        if(route.slug==="inventory-retry"){
          await panel.getByRole("button",{name:"Refresh",exact:true}).click({timeout:5000});
          await page.getByText("Recovered computer",{exact:true}).waitFor({timeout:5000});
        }else{
          await panel.locator("select").selectOption("unknown",{timeout:5000});
          await panel.getByText("1 matching of 2 returned.",{exact:false}).waitFor({timeout:5000});
          if(await panel.getByText("Desk fixture").count())throw Error("Connected installation in unknown filter");
          const href=await panel.getByRole("link",{name:"Example office"}).getAttribute("href",{timeout:5000});
          if(href!=="/admin/tenants/?tenant="+TENANT_ID+"&tab=overview")throw Error("Unconfirmed site linked as selected");
        }
      }
      if(route.slug==="board-unmapped"){
        const filter=page.getByLabel("Equipment filter");
        for(const key of ["alerts","unassigned"]){
          await filter.selectOption(key);
          await page.getByText("3 unresolved alerts outside",{exact:false}).waitFor({timeout:5000});
          if(await page.getByText("No equipment matches these filters.").count())throw Error("Unassigned equipment hidden");
        }
        await page.getByRole("button",{name:"Clear equipment filters"}).click();
        await page.getByText("Showing 1 site · 2 recorders",{exact:false}).waitFor({timeout:5000});
      }
      if(route.slug==="recipient-switch"){
        await page.locator("select").filter({has:page.locator('option[value="'+SITE_2_ID+'"]')}).first().selectOption(SITE_2_ID,{timeout:6000});
        await page.getByText("No report recipients yet",{exact:false}).first().waitFor({timeout:5000});
        const u=new URL(page.url());
        if(u.searchParams.has("date")||u.searchParams.get("site")!==SITE_2_ID||await page.getByText("Operations desk").count())throw Error("Recipient scope carried across sites");
      }
      if(route.slug==="recipient-cycle"||route.slug==="recipient-stale"){
        await page.getByRole("button",{name:"Pause",exact:true}).click({timeout:5000});
        if(route.slug==="recipient-stale"){
          await page.getByText("Recipient change unconfirmed.",{exact:false}).waitFor({timeout:5000});
          if(await page.getByText("Recipient paused.",{exact:true}).count())throw Error("False pause confirmation");
        }else{
          await page.getByText("Recipient paused.",{exact:true}).waitFor({timeout:5000});
          await page.getByRole("button",{name:"Resume",exact:true}).click({timeout:5000});
          await page.getByText("Recipient resumed.",{exact:true}).waitFor({timeout:5000});
        }
      }
      if(route.slug.startsWith("factory-security-")){
        const block=page.getByRole("region",{name:"Factory security",exact:true});
        const queue=block.getByRole("link",{name:/Unresolved · all dates/});
        const total=route.slug.endsWith("mapped")?"5":route.slug.endsWith("empty")?"0":"Unknown";
        await queue.getByText(total,{exact:true}).waitFor({timeout:4000});
        const u=new URL(await queue.getAttribute("href"),BASE);
        if(u.searchParams.get("site")!==SITE_ID||u.searchParams.get("queue")!=="unresolved"||u.searchParams.has("camera"))throw Error("All-site queue scope");
        const h=new URL(await block.getByRole("link",{name:/Incident history/}).getAttribute("href"),BASE);
        if(h.searchParams.get("site")!==SITE_ID||h.searchParams.get("reportDay")!==briefDate||h.searchParams.has("queue"))throw Error("Security date scope");
        if(total==="5"){
          await block.locator("summary").click();
          const link=block.locator('a[href*="camera="]');
          if(await link.count()!==1||await link.getAttribute("href")!==queueUrl)throw Error("Camera queue mismatch");
          if(await block.getByText(/Private label|Restricted channel/).count())throw Error("Restricted camera shown");
          await block.getByText("2 outside the listed views.").waitFor({timeout:4000});
        }else if(await block.locator("details").count())throw Error("Unsupported camera breakdown");
        if(await block.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Security summary overflow");
      }
      if(route.slug.startsWith("area-check-")){
        const area=page.getByRole("region",{name:"Operations coverage"});
        if(route.slug==="area-check-unavailable"){
          if(await area.locator("details").count())throw Error("False totals for missing inventory");
        }else{
          const stock=area.locator("details").filter({hasText:"Warehouse & packing"});
          await stock.locator("summary").click({timeout:4000});
          await stock.getByText("2 / 5 selected · 1 recent",{exact:true}).waitFor({timeout:4000});
          await stock.getByText("Coverage unknown · Disconnected",{exact:true}).waitFor({timeout:4000});
          const href=new URL(await stock.getByRole("link",{name:/Review warehouse/}).getAttribute("href"),BASE);
          if(href.searchParams.get("site")!==SITE_ID||href.searchParams.get("use")!=="stock")throw Error("Area link scope");
          if(await area.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Area overflow");
          await area.getByRole("button",{name:"Needs checks"}).click();
          if(await area.getByText("Loading & dispatch",{exact:true}).count())throw Error("Healthy area in checks");
          await area.getByRole("button",{name:"Show all areas"}).click();
          await area.getByText("Loading & dispatch",{exact:true}).waitFor({timeout:4000});
        }
      }
      if(route.slug.startsWith("plant-")){
        if(route.slug==="plant-viewer"){
          if(await page.locator('[aria-label="Factory navigation"]').count())throw Error("Viewer leaked manager controls");
        }else{
          if(await page.locator(".ow-bottom:visible").count()!==(viewport.name==="mobile"?1:0)||await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error("Factory layout overflow");
          if(viewport.name==="mobile"){
            await page.getByRole("button",{name:"More",exact:true}).click({timeout:3000});
            await page.getByRole("navigation",{name:"Factory navigation"}).getByText("Workforce · Locked",{exact:true}).waitFor({timeout:3000});
            await page.getByRole("button",{name:"Close WatchLog navigation"}).click({timeout:3000});
          }
          const links=page.getByRole("link",{name:"Plan camera coverage"});
          if(await links.count()!==2)throw Error("Expected both module planners");
          for(const [i,area] of ["dispatch","vehicles"].entries()){
            const url=new URL(await links.nth(i).getAttribute("href"),BASE);
            if(url.searchParams.get("area")!==area||url.searchParams.get("site")!==SITE_ID||url.searchParams.get("date")!==briefDate||route.slug==="plant-shift"&&url.searchParams.get("shift")!=="Morning")throw Error("Lost module scope");
          }
          if(route.slug==="plant-empty")await page.getByText("Reload goals",{exact:true}).waitFor({timeout:5000});
          else await page.getByText("Team goal · 95 loads",{exact:true}).waitFor({timeout:5000});
          if(route.slug==="plant-shift"){
            await page.getByRole("spinbutton",{name:/Target/}).fill("92",{timeout:4000});
            await page.getByRole("button",{name:"Save team goal"}).click({timeout:3000});
            await page.getByText("Team goal · 92 loads",{exact:true}).waitFor({timeout:4000});
          }
        }
      }
      if(route.slug==="brief-case-factory"){
        const u=new URL(await page.getByRole("link",{name:"Report for "+briefDate,exact:true}).first().getAttribute("href"),BASE);
        if(u.searchParams.get("site")!==SITE_ID||u.searchParams.get("date")!==briefDate)throw Error("Wrong factory scope");
      }
      if(route.slug==="brief-case-factory"){
        const proof=page.getByRole("region",{name:"Daily report evidence"});
        await proof.getByText("Saved report · business results unavailable",{exact:true}).waitFor({timeout:6000});
        if(await proof.locator("progress").count())throw Error("Unconfigured report showed coverage");
        await proof.getByRole("button",{name:"Check again"}).click();
        await proof.getByRole("button",{name:"Retry report"}).click({timeout:5000});
        await proof.getByText("No report saved for this day").waitFor({timeout:4000});
        await proof.getByRole("button",{name:"Check again"}).click();
        await proof.getByText("10 / 32",{exact:true}).waitFor({timeout:4000});
        if(await proof.locator("progress").count()!==2||await proof.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Report preview layout");
        const plot=page.getByRole("region",{name:"Hourly camera activity"});
        await plot.getByText("12:00 · 42 grouped sightings").waitFor({timeout:6000});
        await plot.getByRole("button",{name:"AM",exact:true}).click();
        await plot.getByText("00:00 · 0 grouped sightings").waitFor({timeout:3000});
        await plot.getByRole("button",{name:"01:00 no record"}).click();
        await plot.getByText("01:00 · No record").waitFor({timeout:3000});
        await plot.getByRole("button",{name:"PM",exact:true}).click();
        if(await plot.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Chart overflow");
        await page.getByText(/Business analytics are off/).waitFor({timeout:4000});
        if(await page.locator("#register-arrival, #register-closing").count())throw Error("Entry form in overview");
        const staffLink=new URL(await page.locator('article a[href$="#staff-source"]').first().getAttribute("href"),BASE);
        if(staffLink.searchParams.get("date")!==briefDate||staffLink.searchParams.get("site")!==SITE_ID)throw Error("Attendance scope lost");
        if(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1))throw Error("Factory overview overflow");
        await page.getByRole("button",{name:"Review seven days"}).click({timeout:5000});
        await page.getByText("13:00:00 – 13:01:00 · 3 of 16 cameras unverified").waitFor({timeout:8000});
        await page.getByText("Staff · Unavailable",{exact:true}).waitFor({timeout:4000});
        const history=page.getByRole("region",{name:"Factory review by date"});
        await history.getByText("83%",{exact:true}).waitFor({timeout:3000});
        await history.getByRole("figure",{name:"Where camera gaps occurred"}).waitFor({timeout:4000});
        if(await history.getByRole("link").count()!==7)throw Error("Incomplete week");
        await page.evaluate(()=>{const body=document.body,add=body.appendChild.bind(body);body.appendChild=n=>{const v=add(n);if(n instanceof HTMLIFrameElement){n.contentWindow.print=()=>{};delete body.appendChild}return v}});
        await page.getByRole("button",{name:"Print or save review"}).click({timeout:3000});
        const print=page.frameLocator('iframe[title="Print review"]');
        await print.getByText("Seven-day register review").waitFor({timeout:4000});
        await print.getByText("Staff · Unavailable",{exact:true}).waitFor({timeout:4000});
        if(await print.locator("button,input,form,a").count())throw Error("Unexpected controls in print");
        await page.getByRole("button",{name:"Refresh seven days"}).click({timeout:3000});
        await page.locator('iframe[title="Print review"]').waitFor({state:"detached",timeout:4000});
        await page.getByText(/Full-day coverage could not be verified/).waitFor({timeout:6000});
        await page.getByRole("button",{name:"Close seven-day review"}).click();
        await history.getByRole("button",{name:"Review seven days",expanded:false}).waitFor({timeout:3000});
        if(await history.locator("a,figure").count()||await history.getByRole("button",{name:"Print or save review"}).count())throw Error("Closed review still visible");
      }
      if(route.slug==="brief-case-retry"){
        await page.getByRole("button",{name:"Recheck sources"}).click({timeout:5000});
        await page.getByText("9 present of 12 scheduled").first().waitFor({timeout:5000});
      }
      if(route.slug==="brief-case-wrong"&&await page.getByText(/8 unidentified sightings|9 present of 12 scheduled/).count())throw Error("Conflicting day shown");
      if(route.slug.startsWith("staff-link-")){
        const panel=page.locator("#staff-source");
        const figure=panel.getByRole("figure",{name:"Attendance from the register"});
        const edit=panel.getByText("Approve or revise attendance source",{exact:true});
        if((await edit.count())!==(route.slug==="staff-link-owner"?1:0))throw Error("Source approval role");
        if(["staff-link-admin","staff-link-owner"].includes(route.slug)){
          await figure.waitFor({timeout:4000});
          if(await figure.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Attendance figure overflow");
          const inputs=panel.locator('input[type="number"]');
          for(const [i,n] of ["12","9","2","0"].entries())await inputs.nth(i).fill(n,{timeout:3000});
          await panel.getByText("1 short of scheduled").waitFor({timeout:3000});
          await inputs.last().fill("1");
          await panel.getByText("Counts match").waitFor({timeout:3000});
          if(await panel.getByRole("button",{name:"Record attendance revision"}).isEnabled())throw Error("Missing source reference accepted");
          await panel.getByRole("button",{name:"Hide attendance source"}).click();
          if(await figure.count()||new URL(page.url()).hash)throw Error("Attendance close failed");
        }else if(await figure.count()||await panel.locator("form").count())throw Error("Unverified attendance visible");
      }
      if(route.slug==="brief-case-ok"){
        const brief=page.getByRole("article",{name:"Daily People brief"});
        await brief.getByText("8 unidentified sightings").waitFor({timeout:5000});
        const link=new URL(await brief.getByRole("link",{name:/Attendance review/}).getAttribute("href"),BASE);
        if(link.searchParams.get("site")!==SITE_ID||link.searchParams.get("use")!=="attendance")throw Error("Wrong task or site");
        await page.getByRole("button",{name:"Hide daily brief"}).click();
        if(await brief.count())throw Error("Brief still open");
      }
      if(route.slug==="plan-check-retry"){
        await page.getByRole("button",{name:"Retry camera plan"}).click({timeout:5000});
        await page.getByText("16 of 80 mapped cameras selected").first().waitFor({timeout:5000});
      }
      if(route.slug==="plan-check-ok"){
        const toggle=page.getByText("Camera map · 80 channels",{exact:true});
        await toggle.click({timeout:5000});
        const map=page.getByRole("region",{name:"Recorder 2 channels",exact:true});
        if(await map.getByRole("button").count()!==16||await map.evaluate(el=>el.scrollWidth>el.clientWidth+1))throw Error("Recorder grid failed");
        await map.getByRole("button",{name:/^R2 channel 3 · Delivery gate/}).click();
        await map.getByText("R2 · Channel 3",{exact:true}).waitFor({timeout:3000});
        if(await map.getByRole("link",{name:/Review rules/}).count())throw Error("Unselected camera rule action");
        await map.getByRole("button",{name:/^R2 channel 5 · Restricted channel/}).click();
        await map.getByText("This view is restricted.",{exact:false}).waitFor({timeout:3000});
        if(await map.locator("a").count()||await map.getByText("Private label").count())throw Error("Restricted camera leak");
        await toggle.click();
        const list=page.locator("#plan-list");
        if(await list.getByText("Private label").count())throw Error("Restricted label shown");
        await list.getByRole("button",{name:"Next",exact:true}).click({timeout:5000});
        await list.getByText("Page 2 of 8").waitFor({timeout:5000});
        if(await page.getByRole("button",{name:/Attendance review/}).count())throw Error("Unreleased task offered");
        await list.getByRole("button",{name:"Reset filters"}).click();
        await list.getByRole("searchbox").fill("Attendance terminal");
        await list.locator("summary").first().click({timeout:5000});
        const u=new URL(await list.getByRole("link",{name:/Review rules/}).getAttribute("href"),BASE);
        if(u.searchParams.get("site")!==SITE_ID||u.searchParams.get("camera")!=="v0-0")throw Error("Camera route");
        await list.getByRole("button",{name:"Reset filters"}).click();
        await list.getByRole("combobox",{name:"Recorder",exact:true}).selectOption("box1");
        await list.getByRole("searchbox").fill("Delivery");
        await list.getByText("R2 · Channel 3",{exact:true}).waitFor({timeout:5000});
        if(await list.locator("summary").count()!==1)throw Error("Recorder filter");
      }
      if(route.slug==="preview-channels-visible"){
        await page.getByLabel("Equipment filter").selectOption("recent-unmonitored");
        await page.locator("summary").filter({hasText:"Recorder 1"}).click({timeout:5000});
        await page.getByText("Channel 7 · Channel view 1",{exact:true}).waitFor({timeout:5000});
        await page.getByText("Camera list is over a day old.",{exact:false}).first().waitFor({timeout:5000});
        if(await page.getByText("Channel 7 · Channel view 0",{exact:true}).count())throw Error("Filtered recorder leak");
        const board=await page.getByRole("region",{name:"Recorder inventory"}).innerText();
        if(/saved image|capture gap|image review|check capture|retained image/i.test(board))throw Error("Internal details exposed in customer camera list");
        const target=new URL(await page.getByRole("link",{name:"Continue business profile"}).getAttribute("href"),BASE);
        if(target.searchParams.get("site")!==SITE_ID)throw Error("Inventory to profile lost site");
      }
      if(route.slug==="factory-resume"){
        await page.getByRole("button",{name:"Revisit Important areas"}).click({timeout:5000});
        await page.getByRole("button",{name:"Loading bay",exact:true}).click({timeout:5000});
        if(!await page.getByRole("button",{name:"Check draft hours"}).isDisabled())throw Error("Unsaved edits can be lost");
      }
      if(route.slug==="equipment-board"){
        await page.locator("summary").filter({hasText:"Trace unresolved alerts"}).click({timeout:5000});
        if(await page.locator('a[href*="queue=unresolved"]').count())throw Error("Admin linked into tenant incidents");
        await page.locator("summary").filter({hasText:"Trace unresolved alerts"}).click();
        await page.getByLabel("Equipment filter").selectOption("unmonitored");
        await page.locator('summary').filter({hasText:"Recorder 1"}).click();
        await page.getByText("Channel 1 · Channel view 1").waitFor({timeout:5000});
        if(await page.getByText("Channel 1 · Channel view 0").count())throw Error("Overlapping channel mixed");
        await page.getByRole("button",{name:"Refresh inventory"}).click();
        await page.getByText("Discovery count unknown",{exact:false}).first().waitFor({state:"attached",timeout:5000});
      }
      if(route.slug==="report-pin-duplicate"&&discovery.detailHit)throw Error("Read ambiguous report");
      if(route.slug==="report-pin-drift"){
        await page.getByRole("button",{name:"Return to report library",exact:true}).click({timeout:5000});
        await page.getByText("31–31 of 31").waitFor({timeout:5000});
        if(discovery.libraryHit!==30||new URL(page.url()).searchParams.has("reportRevision"))throw Error("Lost library page");
      }
      if(route.slug==="library-return"){
        const button=name=>page.getByRole("button",{name,exact:true}).first();
        await button("Next").click({timeout:5000});
        await button("Return to first page").waitFor({timeout:5000});
        if(await page.getByText("2026-08-31").count())throw Error("Wrong site report visible");
        await button("Retry").click();
        await page.getByText("31–31 of 31").waitFor({timeout:5000});
        await button("Open report →").click();
        await button("Return to report library").waitFor({timeout:5000});
        if(await page.getByText("Unverified revision").count())throw Error("Wrong revision visible");
        await button("Retry").click();
        await page.getByText("Daily report · 2026-08-31").waitFor({timeout:5000});
        await page.getByText("Full-day observation coverage is unconfirmed here.",{exact:false}).waitFor({timeout:5000});
        const pin=new URL(page.url()).searchParams;
        if(pin.get("reportRevision")!=="3"||pin.get("reportDay")!=="2026-08-31"||pin.get("reportOffset")!=="30")throw Error("Missing report pin");
        await page.reload();
        await page.getByText("Daily report · 2026-08-31").waitFor({timeout:5000});
        await button("← Report library").click();
        await page.getByText("31–31 of 31").waitFor({timeout:5000});
        if(new URL(page.url()).searchParams.has("report")||discovery.pages!==3)throw Error("Report return lost page");
      }
      if(route.slug==="conversation-scope"){
        const reason=page.getByLabel("Reason for access");
        await reason.fill("Case 122",{timeout:5000});
        await page.getByRole("button",{name:"Review conversations"}).click({timeout:5000});
        await page.getByRole("button",{name:/Test case/}).click({timeout:5000});
        await page.getByRole("button",{name:"Retry",exact:true}).first().waitFor({timeout:5000});
        if(await page.getByText("Wrong thread").count())throw Error("Unexpected conversation shown");
        await page.getByRole("button",{name:"Close conversation review"}).click({timeout:5000});
        if(await reason.inputValue({timeout:5000}))throw Error("Reason retained after closing review");
      }
      if(["profile-guide-factory","profile-guide-stale"].includes(route.slug)){
        const option=page.getByRole("button",{name:"Manufacturing",exact:true});
        await option.click({timeout:5000});
        if(await page.getByRole("textbox",{name:"Your business",exact:true}).inputValue()!=="Manufacturing"||discovery.savedProfile)throw Error("Selection must remain a draft");
        await page.getByRole("button",{name:"Save and continue",exact:true}).click({timeout:5000});
        await page.getByText(route.slug==="profile-guide-stale"?"The saved profile could not be confirmed":"Compare entrance and exit activity",{exact:false}).first().waitFor({timeout:6000});
        if(!discovery.savedProfile)throw Error("Profile save not exercised");
      }
      if(route.slug==="observation-retry"){
        await page.getByRole("button",{name:"Reload People"}).click();
        await page.getByText("6 unidentified",{exact:false}).first().waitFor({timeout:8000});
      }
      if(route.slug==="report-gap"||route.slug.startsWith("estimate-")){
        const status=page.getByRole("region",{name:"Saved report status"});
        const readable=await status.locator(".ow-row-main").evaluate(el=>el.clientWidth>=170&&el.scrollWidth<=el.clientWidth+2);
        if(!readable)throw Error("Report status text clipped");
      }
      if(route.slug==="observation-counts"||route.slug==="report-gap"){
        const list=route.slug==="report-gap"?["Visit register for "+dayKey,"Camera observations for "+dayKey]:["Compare recorded visits","Open report for "+dayKey];
        for(const name of list){
          const target=new URL(await page.getByRole("link",{name,exact:true}).getAttribute("href",{timeout:5000}),BASE);
          if(target.searchParams.get("site")!==SITE_ID||target.searchParams.get("date")!==dayKey)throw Error("Daily source scope lost");
        }
      }
      if(route.slug==="people-date"){
        const url=new URL(await page.getByRole("link",{name:"Daily register",exact:true}).getAttribute("href",{timeout:5000}),page.url());
        if(url.searchParams.get("site")!==SITE_ID||url.searchParams.get("date")!=="2026-09-30")throw Error("Lost observation date or site");
      }
      if(route.slug==="source-review"){
        const link=await page.getByRole("link",{name:"Review cameras",exact:true}).first().getAttribute("href",{timeout:5000});
        const q=new URL(link,page.url()).searchParams;
        if(q.get("site")!==SITE_ID||q.get("step")!=="cameras")throw Error("Camera site or setup step lost");
        if(await page.getByRole("button",{name:"Inspect warehouse records",exact:true}).count())throw Error("Unreleased warehouse controls visible");
        await page.getByRole("button",{name:"Manage POS source",exact:true}).click({timeout:5000});
        if(await page.getByText("Site Association pilot",{exact:true}).count())throw Error("Pilot leaked to unrelated site");
      }
      if(route.slug==="month-scope"&&(discovery.windowArgs?.p_days!==30||discovery.windowArgs.p_site_id!==SITE_ID||discovery.windowArgs.p_end_date!==dayKey))throw Error("Wrong service date or period");
      if(route.slug==="support-reason"){
        const reason=page.getByLabel("Reason for access");
        await reason.fill("Reviewing the connection",{timeout:5000});
        await page.getByRole("button",{name:/Second account/}).click({timeout:5000});
        if(await reason.inputValue()||!await page.getByRole("button",{name:"Open Support Mode"}).isDisabled())throw Error("Support reason crossed customers");
      }
      if(route.slug==="finance-scope"){
        const href=await page.getByRole("link",{name:/Example account/}).getAttribute("href",{timeout:5000});
        const q=new URL(href,page.url()).searchParams;
        if(q.get("tenant")!==TENANT_ID||q.get("billing")!=="invoices"||q.get("tab")!=="billing")throw Error("Billing action lost scope");
      }
      if(route.slug==="finance-scope"){
        await page.getByLabel("Follow-up type").selectOption("trialing");
        await page.getByText("No follow-up matches in the accounts checked.").waitFor({timeout:5000});
        await page.getByLabel("Follow-up type").selectOption("requests");
        const target=await page.getByRole("link",{name:/Example account/}).getAttribute("href");
        if(target!=="/admin/tenants/?tenant="+TENANT_ID+"&tab=billing&billing=subscription")throw Error("Plan request lost customer context");
      }
      if(route.slug==="directory-return"){
        const search=page.getByLabel("Search customers",{exact:true});
        await search.fill("Example");
        await page.getByLabel("Subscription status",{exact:true}).selectOption("active");
        await page.getByRole("button",{name:"Search",exact:true}).click();
        await page.getByRole("button",{name:"Next customers"}).click();
        await page.getByRole("button",{name:"Retry customer list"}).click({timeout:5000});
        await page.getByText("Accounts 201–201 of 201").waitFor({timeout:5000});
        await page.getByLabel("Account group").selectOption("all");
        const target=page.getByRole("link",{name:"Example business",exact:true});
        await target.click();
        await page.getByText("Customer 360",{exact:true}).first().waitFor({timeout:5000});
        if(page.url().includes("Example"))throw Error("Directory query exposed");
        await page.goBack();
        await target.waitFor({timeout:5000});
        if(await search.inputValue()!=="Example"||await page.getByLabel("Subscription status",{exact:true}).inputValue()!=="active"||await page.getByLabel("Account group").inputValue()!=="all")throw Error("Directory selection lost");
        await page.getByRole("button",{name:"Previous customers"}).click();
        await page.getByText("Accounts 1–200 of 201").waitFor({timeout:5000});
        await page.getByLabel("Account group").selectOption("established");
      }
      if(route.slug==="queue-pages"){
        await page.getByText("Show more matches",{exact:true}).click();
        await page.getByText("Account 20",{exact:true}).waitFor({timeout:5000});
        await page.getByLabel("Follow-up type").selectOption("past_due");
        await page.getByText("Check next accounts",{exact:true}).click();
        await page.getByText("Final account",{exact:true}).waitFor({timeout:5000});
        if(await page.getByText("Check next accounts",{exact:true}).count())throw Error("Queue pagination did not finish");
      }
      if(route.slug==="failed-receipt"){
        await page.getByRole("button",{name:"Review evidence",exact:true}).first().click();
        await page.getByText("Read status could not be confirmed.",{exact:false}).first().waitFor({timeout:5000});
        if(discovery.followup!=="wl_notification_mark_read"||!await page.getByRole("button",{name:"Mark read",exact:true}).count()||new URL(page.url()).pathname!=="/notifications/")throw Error("Unverified read changed alert");
      }
      if(route.slug==="invalid-alert"||route.slug==="ambiguous-alert"){
        await page.getByRole("button",{name:"Review evidence",exact:true}).first().click({timeout:5000});
        await page.getByText("This alert link is unavailable.",{exact:false}).first().waitFor({timeout:5000});
      }
      if(route.slug==="missing-incident"){
        const q=new URL(await page.getByRole("link",{name:"Return to alerts"}).getAttribute("href"),page.url()).searchParams;
        if(q.get("site")!==SITE_ID||q.get("filter")!=="security")throw Error("Lost alert queue");
      }
      if(["missing-incident","wrong-moment","invalid-alert","ambiguous-alert"].includes(route.slug)&&discovery.followup)throw Error(route.slug+" unexpected followup "+discovery.followup);
      if(route.slug.startsWith("account-check-")){
        const action=page.getByRole("button",{name:"Suspend customer",exact:true});
        if(route.slug==="account-check-cycle"){
          for(const [label,next,field] of [["Suspend customer","Reactivate customer","pausing"],["Reactivate customer","Suspend customer","restoring"]]){
            const control=page.getByRole("button",{name:label,exact:true});
            const reason=page.getByPlaceholder("Reason for "+field+" access");
            await reason.waitFor({timeout:5000});
            if(await reason.inputValue()||!await control.isDisabled())throw Error("Missing account reason guard");
            await reason.fill("Fixture only");
            page.once("dialog",d=>d.accept());
            await control.click({timeout:5000});
            await page.getByRole("button",{name:next,exact:true}).waitFor({timeout:5000});
          }
          await page.getByText("Customer access reactivated.",{exact:false}).first().waitFor({timeout:5000});
          if(discovery.accessCount!==2||discovery.accountState!=="active")throw Error("Access cycle incomplete");
        }else if(route.slug==="account-check-restricted"){
          await page.getByPlaceholder("Reason for pausing access").fill("Fixture only",{timeout:5000});
          if(!await action.isDisabled())throw Error("Support could suspend account");
          if(!await page.getByRole("button",{name:"Send owner password reset",exact:true}).isDisabled())throw Error("Support could reset owner");
        }else{
          const reset=route.slug==="account-check-recipient";
          discovery.confirmingAccess=true;
          if(!reset)await page.getByPlaceholder("Reason for pausing access").fill("Fixture only",{timeout:5000});
          page.once("dialog",d=>d.accept());
          await (reset?page.getByRole("button",{name:"Send owner password reset",exact:true}):action).click({timeout:5000});
          const message=reset?"No reset email was requested.":route.slug==="account-check-stale"?"No change was sent.":"Could not confirm the result.";
          await page.getByText(message,{exact:false}).first().waitFor({timeout:5000});
        }
        if(discovery.resetRequested||Boolean(discovery.accessWrite)!==["account-check-unconfirmed","account-check-drift","account-check-cycle"].includes(route.slug))throw Error("Unexpected account mutation");
      }
      if(route.slug.startsWith("remove-case-")){
        const key=route.slug.slice("remove-case-".length);
        await page.getByRole("button",{name:"Review permanent removal"}).click({timeout:5000});
        const form=page.getByRole("group",{name:"Remove site",exact:true});
        await form.getByRole("textbox").fill(sites[0].name);
        discovery.confirmingRemoval=true;
        await form.getByRole("button",{name:"Remove site",exact:true}).click({timeout:5000});
        await page.getByText(key==="success"?"The site list was rechecked.":"Reload site list",{exact:false}).first().waitFor({timeout:5000});
        if(Boolean(discovery.removed)===["role","stale"].includes(key))throw Error("Removal gate failed "+key+" "+discovery.roleReads+" "+discovery.inventoryReads);
        if(key==="success"&&new URL(page.url()).searchParams.has("site"))throw Error("Unrelated site selected after removal");
      }
      if(route.slug==="access-test-duplicate"&&discovery.opened)throw Error("Ambiguous session read");
      if(route.slug==="access-test-focus"){
        const href=await page.getByRole("link",{name:"Open Customer 360",exact:true}).first().getAttribute("href");
        const q=new URL(href,page.url()).searchParams;
        if(q.get("tenant")!==TENANT_ID||q.get("site")!==SITE_ID||q.get("tab")!=="support")throw Error("Support scope lost");
      }
      if(route.slug==="access-test-exit"){
        await page.getByRole("button",{name:"Exit Support Mode"}).click({timeout:5000});
        await page.getByText("Support session unavailable",{exact:true}).waitFor({timeout:5000});
      }
      if(["archive-review","removal-review"].includes(route.slug)){
        const panel=page.locator("details").filter({has:page.locator("summary").filter({hasText:"Review archive or recovery options"})}).last();
        await panel.locator("summary").click({timeout:5000});
        await panel.getByRole("combobox").selectOption("restore");
        await panel.getByText("Before restoring service",{exact:true}).waitFor({timeout:5000});
        if(!(await panel.innerText()).includes(SITE_ID))throw Error("Wrong recovery site");
        if(route.slug==="archive-review"){
          await page.getByLabel("Selected site for",{exact:false}).selectOption(SITE_2_ID);
          await panel.locator("summary").click({timeout:5000});
          if((await panel.getByRole("combobox").inputValue())!=="archive"||(await panel.innerText()).includes(SITE_ID))throw Error("Stale recovery context");
        }else await panel.locator("summary").click();
      }
      if(route.slug==="removal-review"){
        const open=page.getByRole("button",{name:"Review permanent removal"});
        const form=page.getByRole("group",{name:"Remove site",exact:true});
        const review=async()=>{
          await open.click({timeout:5000});
          await form.getByRole("textbox").fill("Wrong site");
          if(!await form.getByRole("button",{name:"Remove site",exact:true}).isDisabled())throw Error("Wrong name allowed");
        };
        await review();
        await form.getByRole("button",{name:"Cancel"}).click();
        await review();
        await page.locator('article[role="button"]').filter({hasText:"North Warehouse"}).first().click();
        await page.waitForURL(url=>url.searchParams.get("site")===SITE_2_ID);
        if(await form.count())throw Error("Removal review survived site change");
        for(const [name,path] of [["Check this connection","/site-health/"],["Review camera selection","/setup/"]]){
          const target=new URL(await page.getByRole("link",{name,exact:true}).getAttribute("href"),page.url());
          if(target.pathname!==path||target.searchParams.get("site")!==SITE_2_ID||(path==="/setup/"&&target.searchParams.get("step")!=="cameras"))throw Error("Recovery scope lost");
        }
        if(discovery.unscoped)throw Error("Unexpected equipment action");
      }
      if(route.slug==="same-site-name"){
        await page.getByLabel("New site name",{exact:true}).fill(sites[0].name,{timeout:5000});
        await page.getByRole("button",{name:"Add site",exact:true}).click({timeout:5000});
        await page.waitForURL(url=>url.pathname==="/setup/"&&url.searchParams.get("site")===SITE_2_ID,{timeout:8000});
        await page.getByText("Set up Harbour Branch with WatchLog",{exact:true}).first().waitFor({timeout:5000});
      }
      if(route.slug==="service-queue"){
        await page.getByLabel("Filter sites").selectOption("report_failures");
        await page.reload({waitUntil:"domcontentloaded"});
        await page.getByText("Review delivery history",{exact:true}).waitFor({timeout:5000});
        if(await page.getByLabel("Filter sites").inputValue()!=="report_failures")throw Error("Queue filter lost");
        for(const [name,tab] of [["Review delivery history","communications"],["Site support","support"]]){
          const q=new URL(await page.getByRole("link",{name,exact:true}).getAttribute("href"),page.url()).searchParams;
          if(q.get("tenant")!==TENANT_ID||q.get("site")!==SITE_ID||q.get("tab")!==tab||(tab==="communications"&&q.get("channel")!=="delivery"))throw Error("Site handoff lost");
        }
      }
      if(route.slug==="camera-scope"){
        const review=page.getByRole("region",{name:"Camera approval review"});
        if(!await review.getByText(/Entry camera/).count()||!await review.getByText(/Read-only review/).count()||await page.getByText("Record or change authorization").count())throw Error("Selected camera not verified read-only");
        const back=new URL(await page.getByRole("link",{name:"Return to site equipment"}).getAttribute("href",{timeout:5000}),page.url());
        if(back.searchParams.get("site")!==SITE_ID||back.searchParams.get("tenant")!==TENANT_ID||back.searchParams.get("tab")!=="sites")throw Error("Lost return site");
        await page.getByLabel("Selected site for QA account").selectOption(SITE_2_ID,{timeout:5000});
        if(new URL(page.url()).searchParams.has("camera")||await page.getByText("Read-only review.",{exact:false}).count())throw Error("Stale camera after switching site");
      }
      if(route.slug==="setup-code"){
        await page.getByRole("button",{name:"Create setup code"}).click();
        await page.getByText("The active code changed.",{exact:false}).waitFor({timeout:5000});
        if(await page.getByText(/WL-(AAAA|CCCC)/).count())throw Error("Unconfirmed or unrelated code exposed");
        await page.getByRole("button",{name:"Check active code"}).click();
        await page.getByText("WL-1111-2222",{exact:true}).waitFor({timeout:5000});
        if(discovery.issued!==1)throw Error("Retry issued another code");
      }
      if(route.slug==="create-verify"){
        await page.getByRole("button",{name:"Add customer",exact:true}).click();
        const modal=page.getByRole("dialog");
        await modal.getByLabel("Verified owner email").fill("owner@example.test");
        await modal.getByLabel("Company name").fill("Example business");
        await modal.getByLabel("Reason for creating account").fill("Hosted fixture");
        page.once("dialog",dialog=>dialog.accept());
        await modal.getByRole("button",{name:"Create customer & issue code"}).click();
        const retry=modal.getByRole("button",{name:"Recheck owner and site"});
        await retry.waitFor({timeout:5000});
        if(await modal.getByText("WL-AAAA-BBBB").count())throw Error("Code visible before confirmation");
        await retry.click();
        await modal.getByText("Owner and site verified",{exact:false}).waitFor({timeout:5000});
        const link=await modal.getByRole("link").getAttribute("href");
        if(discovery.creates!==1||link!=="/admin/tenants/?tenant="+TENANT_ID+"&site="+SITE_ID+"&tab=sites")throw Error("Creation repeated or wrong site");
        await modal.getByText("WL-AAAA-BBBB").waitFor();
        await modal.getByText("Hide code and close").click();
        if(await page.getByText("WL-AAAA-BBBB").count())throw Error("Code remained after close");
      }
      if(route.slug==="site-scope"){
        await page.getByText("Finish connecting the site computer",{exact:true}).waitFor({timeout:5000});
        await page.locator("form select").first().selectOption(SITE_2_ID,{timeout:5000});
        await page.getByRole("button",{name:"Retry site checks"}).waitFor({timeout:5000});
        if(await page.getByText("Wrong site camera").count())throw Error("Mismatched camera exposed");
        await page.getByRole("button",{name:"Retry site checks"}).click();
        await page.getByText("Review camera capture",{exact:true}).waitFor({timeout:5000});
        await page.getByLabel("Show cameras").selectOption("gaps");
        if(await page.getByText("Office camera",{exact:true}).count()||!await page.getByText("Dock door",{exact:true}).count())throw Error("Incorrect camera filter");
        await page.getByRole("button",{name:"Review computers"}).click({timeout:5000});
        await page.getByRole("button",{name:"Retry computer list"}).click({timeout:5000});
        await page.getByText("Dock computer",{exact:true}).waitFor({timeout:5000});
        if(await page.getByText(/Other customer|Other location/).count()||!await page.getByText(/inventory may be incomplete/).count())throw Error("Installation scope or completeness mismatch");
        for(const label of ["Review site removal and recovery","Disconnect or replace Dock computer","Stop, replace or remove Dock door"]){
          const panel=page.locator("details").filter({has:page.getByText(label,{exact:true})}).last();
          await panel.locator("summary").first().click({timeout:5000});
          await panel.getByText("Review only.",{exact:false}).waitFor({timeout:5000});
          const href=new URL(await panel.getByRole("link",{name:/support/i}).getAttribute("href"),page.url());
          if(href.searchParams.get("tenant")!==TENANT_ID||href.searchParams.get("site")!==SITE_2_ID||href.searchParams.get("tab")!=="support")throw Error("Lost support scope");
          await panel.locator("summary").first().click();
        }
        if(discovery.unscoped)throw Error("Review triggered a write");
        const cameraUrl=new URL(await page.getByRole("link",{name:"Check approvals for Dock door"}).getAttribute("href",{timeout:5000}),page.url());
        if(cameraUrl.searchParams.get("camera")!=="c-1"||cameraUrl.searchParams.get("site")!==SITE_2_ID||cameraUrl.searchParams.get("tenant")!==TENANT_ID)throw Error("Lost camera handoff");
        const detailUrl=new URL(await page.getByRole("link",{name:/Saved report ·/}).getAttribute("href"),page.url());
        if(detailUrl.searchParams.get("site")!==SITE_2_ID||detailUrl.searchParams.get("report")!=="saved-a")throw Error("Wrong site report link");
        await page.getByRole("tab",{name:"Reports",exact:true}).click({timeout:5000});
        const checkSite=async()=>{
          const q=new URL(page.url()).searchParams;
          if(q.get("site")!==SITE_2_ID||q.get("tenant")!==TENANT_ID)throw Error("Lost Customer 360 context");
          const picker=page.getByLabel("Selected site for QA account");
          await picker.waitFor({timeout:5000});
          if(await picker.inputValue()!==SITE_2_ID)throw Error("Customer context reset");
          const active=page.locator("main select").last();
          if(await active.inputValue()!==SITE_2_ID)throw Error("Workspace context reset");
        };
        await checkSite();
        await page.getByText("Open report →",{exact:true}).click({timeout:5000});
        await page.getByText("Business results unavailable",{exact:true}).waitFor({timeout:5000});
        if(new URL(page.url()).searchParams.get("report")!=="saved-a")throw Error("Lost revision");
        await page.reload({waitUntil:"domcontentloaded"});
        await checkSite();
        await page.getByText("Business results unavailable",{exact:true}).waitFor({timeout:5000});
        await page.getByText("← Report library",{exact:true}).click({timeout:5000});
        if(new URL(page.url()).searchParams.has("report"))throw Error("Stale revision");
        await page.getByText("Open report →",{exact:true}).waitFor({timeout:5000});
      }
      if(route.slug==="report-setup"&&!((await page.getByText("Finish site setup",{exact:true}).getAttribute("href"))||"").includes(SITE_2_ID))throw Error("Setup target lost site");
      if(route.slug==="home-gap"&&!((await page.getByText("Open saved report",{exact:true}).first().getAttribute("href"))||"").includes(dayKey))throw Error("Report target lost date");
      // Truth guard: a page must never claim no unverified period while also reporting unverified time.
      const bodyText = await page.locator("body").innerText();
      // An unverified AMOUNT ("58 min / 1h 05m / 4% of today could not be verified"), not the section heading.
      const unverifiedAmount = /\b\d+\s*(?:min|h\b[^\n]*?)\s*(?:\d+m\s*)?could not be verified|\b\d+% (?:of today )?could not be verified/i;
      if (/No unverified period today/i.test(bodyText) && unverifiedAmount.test(bodyText)) {
        pageErrors.push("contradictory coverage: 'No unverified period today' shown alongside unverified time");
      }
      // Scenario truth guards: wording that must (expect) or must never (forbid) be on the page. The
      // side rail is hidden on narrow screens, so rail-only wording is expected on desktop only.
      const has = needle => needle instanceof RegExp ? needle.test(bodyText) : bodyText.includes(needle);
      const expected = [...(route.expect || []), ...(viewport.name === "desktop" ? route.expectDesktop || [] : [])];
      for (const needle of expected) if (!has(needle)) pageErrors.push(`missing expected text: ${needle}`);
      for (const needle of route.forbid || []) if (has(needle)) pageErrors.push(`forbidden text shown: ${needle}`);
      if(route.slug.startsWith("plant-"))await page.evaluate(()=>window.scrollTo(0,0));
      const filename = `${route.slug}-${viewport.name}.png`;
      await page.screenshot({ path: path.join(OUT, filename), fullPage: true });
      manifest.push({
        route: route.slug,
        viewport: viewport.name,
        url: target,
        screenshot: filename,
        pageErrors: [...pageErrors],
      });
      if(route.slug==="timeout"){
        discovery.mode="success";
        await page.getByRole("button",{name:"Retry overview"}).click({timeout:5000});
        await page.locator("#management-attention h2").waitFor({timeout:15000});
        if(discovery.calls!==2||await page.getByText("Sites unavailable",{exact:true}).count())throw Error("Site retry did not recover cleanly");
      }
      pageErrors.length = 0;
    }

    await contextBrowser.close();
  }
} finally {
  await browser.close();
}

await fs.writeFile(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
const uncaught = manifest.flatMap(x => x.pageErrors.map(error => `${x.route}/${x.viewport}: ${error}`));
if (uncaught.length) {
  console.error("Visual QA page errors:\n" + uncaught.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Visual QA captured ${manifest.length} screenshots across ${scenarios.reduce((n, x) => n + x.routes.length, 0)} owner routes with no uncaught page errors.`);
}
