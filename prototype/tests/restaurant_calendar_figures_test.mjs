import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {restaurantCalendarDayFigures,restaurantCalendarPeriodFigures} from "../supabase/functions/watchlog-ai/restaurant_figures.mjs";
const day={
  "schema": "restaurant-business-day-v2",
  "calendar_contract": "business-day-v2",
  "enabled": true,
  "site_id": "site-fixture",
  "service_date": "2026-11-25",
  "reconciliation": {
    "ready": true
  },
  "cover_scope": "full_service_day",
  "metrics": {
    "estimated_covers": 15,
    "cover_sample_sessions": 5,
    "estimated_table_sessions": 6,
    "session_sample_size": 6,
    "average_party_size": 3,
    "party_size_sample_sessions": 5,
    "median_time_to_first_service_minutes": 0,
    "first_service_sample_sessions": 3,
    "median_time_to_first_served_items_minutes": 8,
    "served_items_time_sample_sessions": 0,
    "median_minimum_observed_dwell_minutes": 4,
    "dwell_sample_sessions": 2
  }
};
const rows=[
  {
    "service_date": "2026-11-19",
    "calendar_complete": true,
    "reconciliation_ready": true,
    "table_sessions": 6,
    "session_sample_size": 6,
    "cover_sample_sessions": 5,
    "estimated_covers": 15
  },
  {
    "service_date": "2026-11-20",
    "calendar_complete": true,
    "reconciliation_ready": true,
    "table_sessions": 6,
    "session_sample_size": 6,
    "cover_sample_sessions": 5,
    "estimated_covers": 15
  },
  {
    "service_date": "2026-11-21",
    "calendar_complete": true,
    "reconciliation_ready": true,
    "table_sessions": 6,
    "session_sample_size": 6,
    "cover_sample_sessions": 5,
    "estimated_covers": 15
  },
  {
    "service_date": "2026-11-22",
    "calendar_complete": true,
    "reconciliation_ready": true,
    "table_sessions": 6,
    "session_sample_size": 6,
    "cover_sample_sessions": 5,
    "estimated_covers": 15
  },
  {
    "service_date": "2026-11-23",
    "calendar_complete": true,
    "reconciliation_ready": true,
    "table_sessions": 6,
    "session_sample_size": 6,
    "cover_sample_sessions": 0,
    "estimated_covers": null
  },
  {
    "service_date": "2026-11-24",
    "calendar_complete": true,
    "reconciliation_ready": true,
    "table_sessions": null,
    "session_sample_size": 0,
    "cover_sample_sessions": 0,
    "estimated_covers": null
  },
  {
    "service_date": "2026-11-25",
    "calendar_complete": true,
    "reconciliation_ready": true,
    "table_sessions": null,
    "session_sample_size": 0,
    "cover_sample_sessions": 0,
    "estimated_covers": null
  }
];
const period={
  "schema": "restaurant-business-period-v2",
  "calendar_contract": "business-dates-v2",
  "enabled": true,
  "site_id": "site-fixture",
  "days": 7,
  "selected_service_days": 7,
  "period": {
    "start_service_date": "2026-11-19",
    "end_service_date": "2026-11-25"
  },
  "daily": [
    {
      "service_date": "2026-11-19",
      "calendar_complete": true,
      "reconciliation_ready": true,
      "table_sessions": 6,
      "session_sample_size": 6,
      "cover_sample_sessions": 5,
      "estimated_covers": 15
    },
    {
      "service_date": "2026-11-20",
      "calendar_complete": true,
      "reconciliation_ready": true,
      "table_sessions": 6,
      "session_sample_size": 6,
      "cover_sample_sessions": 5,
      "estimated_covers": 15
    },
    {
      "service_date": "2026-11-21",
      "calendar_complete": true,
      "reconciliation_ready": true,
      "table_sessions": 6,
      "session_sample_size": 6,
      "cover_sample_sessions": 5,
      "estimated_covers": 15
    },
    {
      "service_date": "2026-11-22",
      "calendar_complete": true,
      "reconciliation_ready": true,
      "table_sessions": 6,
      "session_sample_size": 6,
      "cover_sample_sessions": 5,
      "estimated_covers": 15
    },
    {
      "service_date": "2026-11-23",
      "calendar_complete": true,
      "reconciliation_ready": true,
      "table_sessions": 6,
      "session_sample_size": 6,
      "cover_sample_sessions": 0,
      "estimated_covers": null
    },
    {
      "service_date": "2026-11-24",
      "calendar_complete": true,
      "reconciliation_ready": true,
      "table_sessions": null,
      "session_sample_size": 0,
      "cover_sample_sessions": 0,
      "estimated_covers": null
    },
    {
      "service_date": "2026-11-25",
      "calendar_complete": true,
      "reconciliation_ready": true,
      "table_sessions": null,
      "session_sample_size": 0,
      "cover_sample_sessions": 0,
      "estimated_covers": null
    }
  ],
  "summary": {
    "reconciled_service_days": 5,
    "cover_service_days": 4,
    "total_table_sessions": 30,
    "total_estimated_covers": 60,
    "avg_estimated_covers_per_qualified_day": 15,
    "avg_table_sessions_per_reconciled_day": 6,
    "average_party_size": 3,
    "party_size_sample_sessions": 20,
    "median_time_to_first_service_minutes": 0,
    "first_service_sample_sessions": 3,
    "median_time_to_first_served_items_minutes": 8,
    "served_items_time_sample_sessions": 0
  }
};
function cases(assert){
 const d=restaurantCalendarDayFigures(day,"site-fixture","2026-11-25");assert(d.covers===15,"qualified covers");assert(d.scope==="represented_period","never infer full-day scope");assert(d.firstService===0,"observed timing zero valid");assert(d.food===null,"missing denominator");
 assert(restaurantCalendarDayFigures(day,"other")===null,"site mismatch");
 assert(restaurantCalendarDayFigures(day,null,"2026-11-24")===null,"date mismatch");
 assert(restaurantCalendarDayFigures({...day,schema:"restaurant-business-day-v1"})===null,"legacy payload withheld");
 assert(restaurantCalendarDayFigures({...day,metrics:{...day.metrics,session_sample_size:0}})===null,"mapping only is not measurement");
 assert(restaurantCalendarDayFigures({...day,metrics:{...day.metrics,cover_sample_sessions:7}}).covers===null,"invalid denominator");
 const p=restaurantCalendarPeriodFigures(period,"site-fixture",7);assert(p.averageCovers===15&&p.coverDays===4&&p.represented===5,"cover denominator is separate");
 assert(p.averageSessions===6&&p.averageParty===3,"qualified session aggregates");assert(p.firstService===0&&p.food===null,"period timing denominator");
 assert(restaurantCalendarPeriodFigures({...period,summary:{...period.summary,avg_estimated_covers_per_qualified_day:12}}).averageCovers===null,"wrong divisor rejected");
 assert(restaurantCalendarPeriodFigures({...period,daily:rows.slice(0,6)})===null,"incomplete response");
 assert(restaurantCalendarPeriodFigures({...period,daily:[rows[0],rows[0],...rows.slice(2)]})===null,"duplicate date");
 assert(restaurantCalendarPeriodFigures({...period,daily:[{...rows[0],calendar_complete:false},...rows.slice(1)]})===null,"in-progress day not reconciled");
 assert(restaurantCalendarPeriodFigures({...period,summary:{...period.summary,cover_service_days:5}})===null,"mapping-only denominator rejected");
 assert(restaurantCalendarPeriodFigures({...period,schema:"restaurant-business-period-v1"})===null,"legacy period rejected");
 assert(restaurantCalendarPeriodFigures(period,"other",7)===null,"period scope mismatch");
 assert(restaurantCalendarPeriodFigures(period,"site-fixture",30)===null,"requested period mismatch");
 const fewer=rows.map((r,i)=>i===3?{...r,estimated_covers:null,cover_sample_sessions:0}:r);
 const limited=restaurantCalendarPeriodFigures({...period,daily:fewer,summary:{...period.summary,cover_service_days:3,total_estimated_covers:45,party_size_sample_sessions:15}});
 assert(limited.averageCovers===null&&limited.averageSessions===6,"cover-days gate independent of session-days gate");
}
cases((truth,name)=>assert(truth,name));
assert.equal(readFileSync(new URL("../supabase/functions/watchlog-ai/restaurant_figures.mjs",import.meta.url),"utf8"),readFileSync(new URL("../../portal/app/owner/restaurant-figures.mjs",import.meta.url),"utf8"));
console.log("PASS 21 calendar-scoped qualification assertions and portal/AI parity");
