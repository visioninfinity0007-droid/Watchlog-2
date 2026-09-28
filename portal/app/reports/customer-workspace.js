"use client";
import RichText from "../rich-text";
import {Nav} from "../shell";
import {withSite} from "../site-context";
import Mark from "../mark";
import ui from "../portal.module.css";
import styles from "./reports.module.css";
import useReport from "./use-report";

const VIEWS=[["daily","Today"],["yesterday","Yesterday"],["monthly","30 days"],["executive","Executive"]];
const RESTAURANT_VIEWS=[["daily","Today"],["yesterday","Yesterday"],["week","Last 7 days"],["monthly","Last 30 days"]];
const OFFICE_VIEWS=[["daily","Today"],["yesterday","Yesterday"],["week","Last 7 days"],["monthly","Last 30 days"]];
function dateLabel(v){if(!v)return"—";const d=new Date(v+"T12:00:00");return d.toLocaleDateString([], {weekday:"long",month:"long",day:"numeric",year:"numeric"})}
function shortDate(v){if(!v)return"—";const d=new Date(v+"T12:00:00");return d.toLocaleDateString([], {month:"short",day:"numeric"})}
function severityClass(v){return v==="critical"?styles.dotCritical:v==="attention"?styles.dotAttention:v==="none"||v==="clear"?styles.dotGood:""}
function val(v,suffix=""){return v==null?"—":String(v)+suffix}
function num(v){return v==null||Number.isNaN(Number(v))?null:Number(v)}
function pctWidth(v,max){const n=num(v),m=num(max);if(n==null||!m)return 0;return Math.max(3,Math.min(100,(n/m)*100))}
function coverageLabel(v){const n=num(v);return n==null?"—":Math.round(n*100)+"%"}
function signed(v,suffix=""){const n=num(v);if(n==null)return"—";return(n>0?"+":"")+String(n)+suffix}
function managementDate(v){return v?dateLabel(v):"selected service day"}
function scorePct(v){const n=num(v);return n==null?null:Math.round(Math.max(0,Math.min(1,n))*100)}
function roleLabel(v){return String(v||"").replaceAll("_"," ").replace(/\b\w/g,m=>m.toUpperCase())}

function AnalyticsQuality({quality}){
  const q=quality||{},cameras=q.camera_quality||[],recs=[...(q.recommendations||[])].sort((a,b)=>(a.severity==="high"?0:1)-(b.severity==="high"?0:1));
  const validation=q.accuracy_validation||{};
  if(!Number(q.scored_frames||0)&&!cameras.length){
    return <section className={styles.qualityShell}>
      <div className={styles.sectionHead}><div><h3>Analytics quality & improvement recommendations</h3><p>Camera geometry and image quality determine how trustworthy customer/table analytics can be.</p></div></div>
      <div className={styles.qualityWaiting}><b>Quality scoring is waiting for processed restaurant frames.</b><span>WatchLog will measure glare, overexposure, occlusion, obstruction, camera angle, visible-diner count confidence and movable-table tracking confidence. It will not publish a customer-count accuracy percentage until representative Floor 1 and Floor 2 frames are manually validated.</span></div>
    </section>;
  }
  return <section className={styles.qualityShell}>
    <div className={styles.sectionHead}><div><h3>Analytics quality & improvement recommendations</h3><p>Repeated camera-view problems are surfaced before WatchLog recommends operational changes.</p></div><span className={styles.qualityScored}>{val(q.scored_frames)} scored frames</span></div>
    <div className={styles.qualityGrid}>{cameras.map(c=>{
      const visibility=scorePct(c.visibility_quality),count=scorePct(c.people_count_confidence),tables=scorePct(c.table_tracking_confidence),glare=scorePct(c.glare_level),occ=scorePct(c.occlusion_level),angle=scorePct(c.camera_angle_adequacy);
      return <article className={styles.qualityCard} key={c.camera_id||c.camera}>
        <div className={styles.qualityCardHead}><div><b>{c.camera}</b><span>{roleLabel(c.role)}</span></div><strong>{visibility==null?"—":visibility+"%"}</strong></div>
        <div className={styles.qualityTrack}><div className={styles.qualityFill} style={{width:String(visibility||0)+"%"}}/></div>
        <div className={styles.qualityStats}>
          <span><small>Visibility</small><b>{visibility==null?"—":visibility+"%"}</b></span>
          {c.role==="dining_floor"&&<span><small>People count</small><b>{count==null?"—":count+"%"}</b></span>}
          {c.role==="dining_floor"&&<span><small>Table tracking</small><b>{tables==null?"—":tables+"%"}</b></span>}
          <span><small>Glare risk</small><b>{glare==null?"—":glare+"%"}</b></span>
          <span><small>Occlusion</small><b>{occ==null?"—":occ+"%"}</b></span>
          <span><small>Angle quality</small><b>{angle==null?"—":angle+"%"}</b></span>
        </div>
        {(c.blocked_regions||[]).length>0&&<div className={styles.blockedList}><small>Repeatedly blocked:</small>{c.blocked_regions.map((x,i)=><span key={i}>{x}</span>)}</div>}
      </article>
    })}</div>
    <div className={styles.improvementList}>{recs.length?recs.map((r,i)=><article className={styles.improvementCard+" "+(r.severity==="high"?styles.improvementHigh:styles.improvementMedium)} key={(r.camera||"camera")+"-"+i}>
      <div className={styles.improvementTop}><span>{String(r.severity||"medium").toUpperCase()}</span><b>{r.camera}</b></div>
      <h4>{r.issue}</h4>
      <p>{r.evidence}</p>
      <div className={styles.improvementAction}><b>Recommended improvement</b><span>{r.recommendation}</span></div>
      {(r.metrics_impacted||[]).length>0&&<small>Affects: {r.metrics_impacted.join(" · ")}</small>}
    </article>):<div className={styles.qualityClear}>No repeated camera-quality problem has crossed the recommendation threshold in the analyzed frames.</div>}</div>
    <div className={styles.accuracyNote}><b>Customer-count accuracy:</b> {validation.note||"Confidence is not the same as measured accuracy. Manual validation against representative Floor 1 and Floor 2 frames is required before publishing an accuracy percentage."}</div>
  </section>;
}

function RestaurantOperations({data,periodLabel}){
  if(!data?.enabled)return null;
  const quality=data.data_quality||{},sessions=data.sessions||{},hourly=(data.hourly||[]).filter(x=>Number(x.samples||0)>0),tables=data.tables||[],floors=(data.floors||[]).filter(x=>Number(x.samples||0)>0);
  const observations=Number(quality.camera_observations||0),tableObservations=Number(quality.table_observations||0),coverage=num(quality.business_analytics_coverage_ratio);
  if(observations===0&&tableObservations===0){
    return <section className={styles.restaurantShell}>
      <div className={styles.restaurantHead}><div><div className={styles.kicker}>Restaurant operations · {periodLabel||"service day"}</div><h2>Visual business analytics is configured.</h2><p>WatchLog is waiting for structured visual observations before showing restaurant figures. No estimates are being fabricated from unprocessed snapshots.</p></div><span className={styles.processingPill}>Processing</span></div>
      <AnalyticsQuality quality={data.analytics_quality}/>
      <div className={styles.truthNote}><b>Measurement boundary:</b> current cameras can report visible diners and table activity, but not true unique customer footfall. A clean customer-entry counting line is required for footfall.</div>
    </section>;
  }

  const peakVisible=hourly.reduce((m,x)=>Math.max(m,Number(x.peak_visible_customers||0)),0);
  const peakOccupied=hourly.reduce((m,x)=>Math.max(m,Number(x.peak_occupied_tables||0)),0);
  const activeTables=tables.filter(x=>Number(x.samples||0)>0);
  const maxBar=Math.max(1,...hourly.map(x=>Number(x.peak_visible_customers||0)));
  const peakKitchen=Math.max(0,...hourly.map(x=>Number(x.avg_kitchen_load||0)));
  const peakHandoff=Math.max(0,...hourly.map(x=>Number(x.avg_handoff_load||0)));
  return <section className={styles.restaurantShell}>
    <div className={styles.restaurantHead}><div><div className={styles.kicker}>Restaurant operations · {periodLabel||"service day"}</div><h2>{data.service_date?"Service day · "+dateLabel(data.service_date):"Restaurant service day"}</h2><p>Chai Wala operating view for the 4 PM–4 AM service window. Values marked estimated or observed are camera-derived, not POS data.</p></div><span className={styles.readyPill}>{coverage==null?observations+" analyzed frames":coverageLabel(coverage)+" coverage · "+observations+" frames"}</span></div>

    <div className={styles.restaurantMetrics}>
      <div className={styles.restaurantMetric}><strong>{val(peakVisible)}</strong><span>Peak visible diners</span><small>Complete dining-floor composite only</small></div>
      <div className={styles.restaurantMetric}><strong>{val(peakOccupied)}</strong><span>Peak occupied tables</span><small>Observed simultaneously occupied tables</small></div>
      <div className={styles.restaurantMetric}><strong>{val(sessions.estimated_covers)}</strong><span>Estimated covers</span><small>Camera-derived estimate across observed table sessions</small></div>
      <div className={styles.restaurantMetric}><strong>{val(sessions.served_sessions)}</strong><span>Served table sessions</span><small>Sessions where food became visibly present</small></div>
      <div className={styles.restaurantMetric}><strong>{sessions.median_observed_time_to_food_minutes==null?"—":String(sessions.median_observed_time_to_food_minutes)+" min"}</strong><span>Median observed time to food</span><small>Seated to first food visible, not POS timing</small></div>
      <div className={styles.restaurantMetric}><strong>{coverageLabel(coverage)}</strong><span>Analytics coverage</span><small>Actual analyzed samples versus configured target</small></div>
    </div>

    <AnalyticsQuality quality={data.analytics_quality}/>

    <div className={styles.restaurantGrid}>
      <div className={styles.restaurantPanel}>
        <div className={styles.sectionHead}><div><h3>Dining activity by hour</h3><p>Peak site-wide visible diners when both dining floors have a same-minute observation.</p></div></div>
        <div className={styles.hourChart}>{hourly.length?hourly.map(h=><div className={styles.hourRow} key={h.hour_start}>
          <span className={styles.hourLabel}>{h.local_hour}</span>
          <div className={styles.hourTrack}><div className={styles.hourFill} style={{width:String(pctWidth(h.peak_visible_customers,maxBar))+"%"}}/></div>
          <b>{val(h.peak_visible_customers)}</b>
        </div>):<div className={styles.restaurantEmpty}>No complete dining-floor hourly observations are available yet.</div>}</div>
      </div>

      <div className={styles.restaurantPanel}>
        <div className={styles.sectionHead}><div><h3>Floor comparison</h3><p>Keep Floor 1 and Floor 2 separate before using site-wide totals.</p></div></div>
        <div className={styles.floorCards}>{floors.length?floors.map(f=><div className={styles.floorCard} key={f.camera_id||f.floor}>
          <div className={styles.floorName}>{f.floor}</div>
          <div className={styles.floorStats}><span><b>{val(f.peak_visible_customers)}</b> peak diners</span><span><b>{val(f.peak_occupied_tables)}</b> peak tables</span><span><b>{val(f.avg_visible_customers)}</b> avg visible</span></div>
        </div>):<div className={styles.restaurantEmpty}>No floor-level observations are available yet.</div>}</div>
        <div className={styles.pressureStrip}>
          <div><span>Peak kitchen pressure</span><b>{peakKitchen?Math.round(peakKitchen*100)+"%":"—"}</b></div>
          <div><span>Peak handoff pressure</span><b>{peakHandoff?Math.round(peakHandoff*100)+"%":"—"}</b></div>
        </div>
      </div>
    </div>

    <div className={styles.restaurantPanel}>
      <div className={styles.sectionHead}><div><h3>Table utilization</h3><p>Share of valid analyzed observations where each calibrated table was occupied.</p></div></div>
      <div className={styles.tableColumns}>{activeTables.length?activeTables.map(t=><div className={styles.utilRow} key={t.table_key}>
        <div className={styles.utilTop}><span>{t.label||t.table_key}</span><b>{t.occupancy_pct==null?"—":String(t.occupancy_pct)+"%"}</b></div>
        <div className={styles.utilTrack}><div className={styles.utilFill} style={{width:String(Math.max(0,Math.min(100,Number(t.occupancy_pct||0))))+"%"}}/></div>
        <small>{t.samples} observations · peak party {val(t.peak_party)}</small>
      </div>):<div className={styles.restaurantEmpty}>Table calibration is ready; table observations are still being processed.</div>}</div>
    </div>

    <div className={styles.truthNote}><b>How to read this:</b> “visible diners” is concurrent visible people, not unique footfall. “Estimated covers” can be affected by occlusion or customers moving tables. “Observed time to food” starts when a party is first visibly seated and ends when food first becomes visible; it is not POS order-to-serve time. Missing observation periods are missing coverage, not zero activity.</div>
  </section>;
}

function RestaurantPeriodReport({data,days}){
  if(!data?.enabled)return null;
  const summary=data.summary||{},prev=data.previous_period||{},cmp=data.comparison||{},daily=data.daily||[],hours=data.hour_profile||[],floors=data.floor_profile||[],tables=data.table_profile||[],weekdays=data.weekday_profile||[],weeks=data.weekly_trend||[],dist=data.service_time_distribution||{};
  const observed=Number(summary.observed_service_days||0),coverage=num(summary.avg_coverage_ratio);
  const title=days===7?"7-day operations review":"30-day management review";
  const maxDaily=Math.max(1,...daily.map(x=>Number(x.estimated_covers||0)));
  const maxWeekly=Math.max(1,...weeks.map(x=>Number(x.estimated_covers||0)));
  const maxHour=Math.max(1,...hours.map(x=>Number(x.avg_peak_visible_diners||0)));
  const trend=days===7?daily:weeks;
  const maxTrend=days===7?maxDaily:maxWeekly;
  const topTables=tables.slice(0,10);
  const lowTables=[...tables].filter(x=>num(x.occupancy_pct)!=null).sort((a,b)=>Number(a.occupancy_pct)-Number(b.occupancy_pct)).slice(0,5);
  const busiestDay=summary.busiest_day||null,busiestHour=summary.busiest_hour||null;

  return <section className={styles.periodShell}>
    <div className={styles.periodHero}>
      <div><div className={styles.kicker}>Chai Wala · restaurant intelligence</div><h2>{title}</h2><p>{shortDate(data.period?.start_service_date)} – {shortDate(data.period?.end_service_date)} · service days run 4 PM–4 AM</p></div>
      <div className={styles.periodHeroFacts}>
        <span><b>{observed}</b>/{days} observed days</span>
        <span><b>{coverageLabel(coverage)}</b> avg coverage</span>
      </div>
    </div>

    {observed===0?<div className={styles.restaurantEmpty}>No processed restaurant observations are available in this period yet. The layout is ready, but WatchLog will not fabricate demand, cover or service-time figures.</div>:<>
      <div className={styles.periodMetrics}>
        <div className={styles.restaurantMetric}><strong>{val(summary.total_estimated_covers)}</strong><span>Estimated covers</span><small>Total camera-derived estimate for observed sessions</small></div>
        <div className={styles.restaurantMetric}><strong>{val(summary.avg_estimated_covers_per_observed_day)}</strong><span>Avg covers / observed day</span><small>Uses only service days with observations</small></div>
        <div className={styles.restaurantMetric}><strong>{val(summary.served_sessions)}</strong><span>Served table sessions</span><small>Food became visibly present</small></div>
        <div className={styles.restaurantMetric}><strong>{summary.median_observed_time_to_food_minutes==null?"—":summary.median_observed_time_to_food_minutes+" min"}</strong><span>Median observed time to food</span><small>Across observed sessions in this period</small></div>
        <div className={styles.restaurantMetric}><strong>{coverageLabel(coverage)}</strong><span>Average coverage</span><small>Missing time is never treated as zero demand</small></div>
        <div className={styles.restaurantMetric}><strong>{busiestHour?.local_hour||"—"}</strong><span>Busiest observed hour</span><small>{busiestHour?.avg_peak_visible_diners==null?"No complete composite":"Avg peak visible diners "+busiestHour.avg_peak_visible_diners}</small></div>
      </div>

      <div className={styles.compareStrip}>
        <div><span>Estimated covers vs prior {days} days</span><b>{signed(cmp.estimated_covers_delta)}</b><small>{cmp.estimated_covers_pct==null?"Prior period had no comparable covers":signed(cmp.estimated_covers_pct,"%")}</small></div>
        <div><span>Served sessions vs prior</span><b>{signed(cmp.served_sessions_delta)}</b><small>{cmp.served_sessions_pct==null?"No prior comparison":signed(cmp.served_sessions_pct,"%")}</small></div>
        <div><span>Median time-to-food change</span><b>{signed(cmp.median_time_to_food_delta_minutes," min")}</b><small>Current minus prior period; camera-observed</small></div>
        <div><span>Coverage change</span><b>{signed(cmp.coverage_delta_points," pts")}</b><small>Percentage-point change in analysis coverage</small></div>
      </div>

      <AnalyticsQuality quality={data.analytics_quality}/>

      <div className={styles.periodGrid}>
        <div className={styles.restaurantPanel}>
          <div className={styles.sectionHead}><div><h3>{days===7?"Service day trend":"Weekly trend"}</h3><p>{days===7?"Estimated covers by service day.":"Estimated covers grouped by calendar week."}</p></div></div>
          <div className={styles.trendChart}>{trend.length?trend.map((x,i)=>{
            const value=Number(x.estimated_covers||0),label=days===7?shortDate(x.service_date):shortDate(x.week_start);
            return <div className={styles.trendRow} key={(x.service_date||x.week_start||i)+"-"+i}><span>{label}</span><div className={styles.hourTrack}><div className={styles.trendFill} style={{width:String(pctWidth(value,maxTrend))+"%"}}/></div><b>{value}</b></div>
          }):<div className={styles.restaurantEmpty}>No trend data is available yet.</div>}</div>
          {busiestDay&&<div className={styles.panelFoot}>Busiest observed service day: <b>{managementDate(busiestDay.service_date)}</b> · estimated covers {val(busiestDay.estimated_covers)} · peak visible diners {val(busiestDay.peak_visible_diners)}</div>}
        </div>

        <div className={styles.restaurantPanel}>
          <div className={styles.sectionHead}><div><h3>Demand by hour</h3><p>Average peak visible diners across service days with a complete dining-floor composite.</p></div></div>
          <div className={styles.hourChart}>{hours.length?hours.map(h=><div className={styles.hourRow} key={h.local_hour}>
            <span className={styles.hourLabel}>{h.local_hour}</span><div className={styles.hourTrack}><div className={styles.hourFill} style={{width:String(pctWidth(h.avg_peak_visible_diners,maxHour))+"%"}}/></div><b>{val(h.avg_peak_visible_diners)}</b>
          </div>):<div className={styles.restaurantEmpty}>No complete hourly composites are available yet.</div>}</div>
        </div>
      </div>

      {days===30&&<div className={styles.restaurantPanel}>
        <div className={styles.sectionHead}><div><h3>Weekday pattern</h3><p>Average camera-derived demand and service timing by day of week.</p></div></div>
        <div className={styles.weekdayGrid}>{weekdays.map(w=><div className={styles.weekdayCard} key={w.iso_day}><b>{w.weekday}</b><strong>{val(w.avg_estimated_covers)}</strong><span>avg est. covers</span><small>{val(w.avg_peak_visible_diners)} avg peak diners · {w.avg_daily_median_time_to_food==null?"—":w.avg_daily_median_time_to_food+" min"} time to food</small></div>)}</div>
      </div>}

      <div className={styles.periodGrid}>
        <div className={styles.restaurantPanel}>
          <div className={styles.sectionHead}><div><h3>Floor comparison</h3><p>Customer-area demand by dining floor over this period.</p></div></div>
          <div className={styles.floorCards}>{floors.length?floors.map(f=><div className={styles.floorCard} key={f.camera_id||f.floor}><div className={styles.floorName}>{f.floor}</div><div className={styles.floorStats}><span><b>{val(f.peak_visible_diners)}</b> peak diners</span><span><b>{val(f.avg_visible_diners)}</b> avg visible</span><span><b>{val(f.peak_occupied_tables)}</b> peak occupied tables</span></div><small>{f.observed_days} observed service days · {f.samples} samples</small></div>):<div className={styles.restaurantEmpty}>No floor comparison is available yet.</div>}</div>
        </div>
        <div className={styles.restaurantPanel}>
          <div className={styles.sectionHead}><div><h3>Observed service-time distribution</h3><p>Seated/occupied to first food visible. This is not POS ticket time.</p></div></div>
          <div className={styles.distributionGrid}>
            <div><strong>{val(dist.under_15_minutes)}</strong><span>Under 15 min</span></div>
            <div><strong>{val(dist["15_to_30_minutes"])}</strong><span>15–30 min</span></div>
            <div><strong>{val(dist["30_to_45_minutes"])}</strong><span>30–45 min</span></div>
            <div><strong>{val(dist["45_plus_minutes"])}</strong><span>45+ min</span></div>
          </div>
          <div className={styles.panelFoot}>{val(dist.sample_sessions)} sessions had a defensible observed time-to-food measurement.</div>
        </div>
      </div>

      <div className={styles.periodGrid}>
        <div className={styles.restaurantPanel}>
          <div className={styles.sectionHead}><div><h3>Most-used calibrated tables</h3><p>Occupancy share across valid observations in this period.</p></div></div>
          <div className={styles.utilList}>{topTables.length?topTables.map(t=><div className={styles.utilRow} key={t.table_key}><div className={styles.utilTop}><span>{t.label||t.table_key}</span><b>{val(t.occupancy_pct,"%")}</b></div><div className={styles.utilTrack}><div className={styles.utilFill} style={{width:String(Math.max(0,Math.min(100,Number(t.occupancy_pct||0))))+"%"}}/></div><small>{t.observed_days} observed days · {t.samples} observations · peak party {val(t.peak_party)}</small></div>):<div className={styles.restaurantEmpty}>No table observations are available yet.</div>}</div>
        </div>
        <div className={styles.restaurantPanel}>
          <div className={styles.sectionHead}><div><h3>Lower-utilization tables</h3><p>Useful for layout review only when coverage is adequate and table anchors stayed visible.</p></div></div>
          <div className={styles.utilList}>{lowTables.length?lowTables.map(t=><div className={styles.utilRow} key={t.table_key}><div className={styles.utilTop}><span>{t.label||t.table_key}</span><b>{val(t.occupancy_pct,"%")}</b></div><div className={styles.utilTrack}><div className={styles.utilFill} style={{width:String(Math.max(0,Math.min(100,Number(t.occupancy_pct||0))))+"%"}}/></div><small>{t.observed_days} observed days · {t.samples} valid observations</small></div>):<div className={styles.restaurantEmpty}>No comparable table utilization is available yet.</div>}</div>
        </div>
      </div>
    </>}

    <div className={styles.truthNote}><b>Management boundary:</b> these are camera-derived operational measurements. Visible diners are not unique footfall; covers and sessions are estimates; service timing is visually observed, not POS order-to-serve. Period-to-period changes should only be acted on when coverage is sufficiently comparable.</div>
  </section>;
}

function OfficeOperations({data,config,periodLabel}){
  if(!data)return <div className={ui.emptyCard}>No office intelligence is available for this report day.</div>;
  const coverage=data.coverage||{},attention=data.attention||{},office=data.office||{},after=data.after_hours||{},bounds=data.day_boundaries||{};
  const ratio=num(coverage.coverage_ratio),activity=office?.coverage?.person_events;
  const mapping=config?.office_intelligence_context?.camera_identity||{};
  const confidence=num(bounds.confidence);
  return <section className={styles.periodShell}>
    <div className={styles.periodHero}>
      <div><div className={styles.kicker}>Office operations · {periodLabel||"report day"}</div><h2>{data.meta?.date?dateLabel(data.meta.date):"Office management view"}</h2><p>Security, office activity and monitoring reliability for the configured business day.</p></div>
      <div className={styles.periodHeroFacts}><span><b>{coverageLabel(ratio)}</b> monitoring coverage</span><span><b>{attention.incidents_total??0}</b> alerts/incidents</span></div>
    </div>
    <div className={styles.periodMetrics}>
      <div className={styles.restaurantMetric}><strong>{coverageLabel(ratio)}</strong><span>Monitoring coverage</span><small>Missing monitoring is missing evidence, not zero activity</small></div>
      <div className={styles.restaurantMetric}><strong>{val(attention.incidents_total, "")}</strong><span>Alerts / incidents</span><small>Review role-specific labels against current physical mapping</small></div>
      <div className={styles.restaurantMetric}><strong>{val(attention.critical, "")}</strong><span>Critical attention</span><small>Count of critical WatchLog attention items</small></div>
      <div className={styles.restaurantMetric}><strong>{val(after.count, "")}</strong><span>After-hours observations</span><small>Visible activity outside configured working hours</small></div>
      <div className={styles.restaurantMetric}><strong>{val(activity, "")}</strong><span>Activity detections</span><small>Camera detections, not unique people</small></div>
      <div className={styles.restaurantMetric}><strong>{confidence==null?"—":Math.round(confidence*100)+"%"}</strong><span>Open/close confidence</span><small>Lower when entrance mapping or coverage is incomplete</small></div>
    </div>
    <div className={styles.periodGrid}>
      <div className={styles.restaurantPanel}>
        <div className={styles.sectionHead}><div><h3>Operating-day boundary</h3><p>Observed office activity relative to configured 8 AM–7 PM hours.</p></div></div>
        <div className={styles.compareStrip}>
          <div><span>Observed opening signal</span><b>{bounds.opening_at||"—"}</b><small>{bounds.opening_basis||"Use as an activity signal, not a door-open timestamp."}</small></div>
          <div><span>Observed closing signal</span><b>{bounds.closing_at||"—"}</b><small>{bounds.model||"Derived from observed activity."}</small></div>
        </div>
      </div>
      <div className={styles.restaurantPanel}>
        <div className={styles.sectionHead}><div><h3>Camera mapping & reporting quality</h3><p>Business-area labels are used only when the physical view has been confirmed.</p></div></div>
        <div className={styles.qualityWaiting}>
          <b>{mapping.mapping_status==="needs_physical_view_reconfirmation"?"Physical role mapping needs re-confirmation":"Physical mapping status is available."}</b>
          <span>{mapping.rule||"Use canonical physical cameras only. Hidden transport/profile rows are not additional cameras."}</span>
        </div>
      </div>
    </div>
    <div className={styles.truthNote}><b>Office measurement boundary:</b> activity detections are not unique people. Reception, Directors Office, Armory Gate and Admin Entrance must not be attributed to a camera until the current physical view is re-confirmed. Coverage gaps can hide activity.</div>
  </section>;
}

function OfficePeriodReport({data,days}){
  if(!data?.enabled)return null;
  const s=data.summary||{},p=data.previous_period||{},c=data.comparison||{},daily=data.daily||[];
  const coverage=num(s.avg_coverage_ratio),maxActivity=Math.max(1,...daily.map(x=>Number(x.activity_detections||0)));
  const title=days===7?"7-working-day office review":"30-day office management review";
  return <section className={styles.periodShell}>
    <div className={styles.periodHero}>
      <div><div className={styles.kicker}>Office intelligence</div><h2>{title}</h2><p>{shortDate(data.period?.start_date)} – {shortDate(data.period?.end_date)} · {days===7?"completed configured working days":"completed calendar days"}</p></div>
      <div className={styles.periodHeroFacts}><span><b>{s.observed_days??0}</b>/{s.days??days} days observed</span><span><b>{coverageLabel(coverage)}</b> avg coverage</span></div>
    </div>
    <div className={styles.periodMetrics}>
      <div className={styles.restaurantMetric}><strong>{coverageLabel(coverage)}</strong><span>Average coverage</span><small>Coverage is the first condition for trusting trends</small></div>
      <div className={styles.restaurantMetric}><strong>{val(s.incidents_total)}</strong><span>Alerts / incidents</span><small>Across this reporting window</small></div>
      <div className={styles.restaurantMetric}><strong>{val(s.critical_total)}</strong><span>Critical attention</span><small>Requires review, especially where legacy mapping is involved</small></div>
      <div className={styles.restaurantMetric}><strong>{val(s.after_hours_total)}</strong><span>After-hours observations</span><small>Visible activity outside configured working hours</small></div>
      <div className={styles.restaurantMetric}><strong>{val(s.activity_detections)}</strong><span>Activity detections</span><small>Not a unique-person count</small></div>
      <div className={styles.restaurantMetric}><strong>{val(s.observed_days)}</strong><span>Days with evidence</span><small>Days with non-zero monitoring coverage</small></div>
    </div>
    <div className={styles.compareStrip}>
      <div><span>Coverage vs prior period</span><b>{signed(c.coverage_delta_points," pts")}</b><small>Percentage-point change</small></div>
      <div><span>Alerts / incidents change</span><b>{signed(c.incidents_delta)}</b><small>Current minus prior period</small></div>
      <div><span>Critical attention change</span><b>{signed(c.critical_delta)}</b><small>Current minus prior period</small></div>
      <div><span>After-hours change</span><b>{signed(c.after_hours_delta)}</b><small>Current minus prior period</small></div>
    </div>
    <div className={styles.periodGrid}>
      <div className={styles.restaurantPanel}>
        <div className={styles.sectionHead}><div><h3>Monitoring coverage by day</h3><p>Low bars mean WatchLog had less evidence for that day.</p></div></div>
        <div className={styles.trendChart}>{daily.map((d,i)=><div className={styles.trendRow} key={(d.date||i)+"-coverage"}><span>{shortDate(d.date)}</span><div className={styles.hourTrack}><div className={styles.qualityFill} style={{width:String(Math.max(0,Math.min(100,Number(d.coverage_ratio||0)*100)))+"%"}}/></div><b>{coverageLabel(d.coverage_ratio)}</b></div>)}</div>
      </div>
      <div className={styles.restaurantPanel}>
        <div className={styles.sectionHead}><div><h3>Observed activity signal</h3><p>Daily camera activity detections. These are not unique people.</p></div></div>
        <div className={styles.trendChart}>{daily.map((d,i)=><div className={styles.trendRow} key={(d.date||i)+"-activity"}><span>{shortDate(d.date)}</span><div className={styles.hourTrack}><div className={styles.trendFill} style={{width:String(pctWidth(d.activity_detections,maxActivity))+"%"}}/></div><b>{val(d.activity_detections)}</b></div>)}</div>
      </div>
    </div>
    <div className={styles.restaurantPanel}>
      <div className={styles.sectionHead}><div><h3>Working-day timing</h3><p>Observed opening/closing signals are shown only as evidence-supported activity boundaries.</p></div></div>
      <div className={styles.weekdayGrid}>{daily.filter(d=>d.working_day).slice(-7).map(d=><div className={styles.weekdayCard} key={d.date}><b>{shortDate(d.date)}</b><strong>{d.opening_at||"—"}</strong><span>opening signal</span><small>{d.closing_at||"—"} closing · {coverageLabel(d.coverage_ratio)} coverage</small></div>)}</div>
    </div>
    <div className={styles.truthNote}><b>Office trend boundary:</b> detector activity is not a headcount. Role-specific claims require confirmed physical mapping, and low-coverage days should not be compared as if they were fully observed.</div>
  </section>;
}

function ManagementReading({answer,label}){
  if(!answer)return null;
  return <section className={styles.managementReading}><div className={styles.kicker}>WatchLog management reading</div><h3>{label||"What the period suggests"}</h3><RichText text={answer}/></section>;
}

function InsightCards({items=[]}){
  if(!items.length)return null;
  return <div className={styles.findings}>{items.map((f,i)=><article className={styles.finding} key={`${f.title}-${i}`}><div className={styles.findingTop}><span className={`${styles.dot} ${severityClass(f.severity)}`}/><b>{f.title}</b></div>{f.value&&<div className={styles.metricValue} style={{fontSize:20,marginTop:9}}>{f.value}</div>}<p>{f.body}</p></article>)}</div>;
}

function EvidenceReport({snapshot}){
  const p=snapshot?.payload||{},metrics=p.metrics||[],incidents=p.incidents||[],coverage=p.coverage||{},cameras=p.camera_coverage||[],insights=p.site_insights||[],actions=p.priority_actions||[];
  const summary=p.ai_summary||p.executive_summary||"No management summary is available for this report.";
  return <div className={styles.report}>
    <section className={styles.hero}>
      <div className={styles.heroTop}><div className={styles.heroTitle}><div className={styles.heroMark}><Mark size={26}/></div><div><div className={styles.kicker}>Report day at a glance</div><h2>{p.title||"Report of Yesterday"}</h2></div></div><div className={styles.date}>{dateLabel(p.report_date||snapshot?.report_date)}</div></div>
      <p className={styles.summary}>{summary}</p>
      <div className={styles.meta}><span>{p.site_name||"Main site"}</span><span>Owner’s daily brief</span></div>
    </section>

    {metrics.length>0&&<section className={styles.metrics}>{metrics.map((m,i)=><div className={styles.metric} key={`${m.label}-${i}`}><div className={styles.metricValue}>{m.value}</div><div className={styles.metricLabel}>{m.label}</div>{m.note&&<div className={styles.metricNote}>{m.note}</div>}</div>)}</section>}

    <section className={styles.section}><div className={styles.sectionHead}><div><h3>Security & incidents</h3><p>Anything that needed the owner’s attention on this report day.</p></div></div><InsightCards items={incidents}/></section>

    <section className={styles.section}><div className={styles.sectionHead}><div><h3>What happened</h3><p>The most useful evidence-backed things to know about site activity.</p></div></div><InsightCards items={insights}/></section>

    <section className={styles.section}><div className={styles.sectionHead}><div><h3>Monitoring</h3><p>What WatchLog could see clearly, and what happened outside that window.</p></div></div><div className={styles.findings}><article className={styles.finding}><div className={styles.findingTop}><span className={styles.dot}/><b>{coverage.status||"Coverage overview"}</b></div><div className={styles.metricValue} style={{fontSize:20,marginTop:9}}>{coverage.period||"—"}</div><p>{coverage.summary||"Coverage information is not available."}</p></article>{coverage.note&&<article className={styles.finding}><div className={styles.findingTop}><span className={`${styles.dot} ${styles.dotAttention}`}/><b>What we could not see</b></div><p>{coverage.note}</p></article>}</div></section>

    {cameras.length>0&&<section className={styles.section}><div className={styles.sectionHead}><div><h3>Key areas</h3><p>A simple view of the parts of the site that mattered on this report day.</p></div></div><div className={styles.cameraGrid}>{cameras.map((c,i)=><article className={styles.camera} key={`${c.camera}-${i}`}><div className={styles.cameraTop}><div className={styles.cameraName}>{c.camera}</div><span className={styles.channel}>{c.status||"Covered"}</span></div><div className={styles.cameraStats}><div className={styles.cameraStat}><span>When</span><b>{c.period||"—"}</b></div><div className={styles.cameraStat}><span>What it means</span><b>{c.management_view||"Routine"}</b></div></div><p className={styles.assessment}>{c.assessment}</p></article>)}</div></section>}

    {actions.length>0&&<section className={styles.section}><div className={styles.sectionHead}><div><h3>What needs attention</h3><p>Only the practical things worth following up.</p></div></div><div className={styles.actions}>{actions.map((a,i)=><div className={styles.action} key={i}>{a}</div>)}</div></section>}
  </div>
}

export default function CustomerReports(){
  const r=useReport();
  const views=r.isChaiWalaRestaurant?RESTAURANT_VIEWS:r.isOffice?OFFICE_VIEWS:VIEWS;
  const label=views.find(([k])=>k===r.view)?.[1]||"Report";
  const restaurantPrompts={
    daily:"Explain today's Chai Wala restaurant operations. Focus on demand, tables, observed service timing, service pressure, coverage and any security attention.",
    yesterday:"Explain the latest completed Chai Wala service-day report. Focus on demand, tables, observed service timing, service pressure, coverage and any security attention.",
    week:"Explain the last 7 Chai Wala service days. Identify repeated demand, table-utilization and observed service-time patterns, and practical improvements supported by the evidence.",
    monthly:"Explain the last 30 Chai Wala service days. Identify weekly, weekday and hourly patterns, floor/table utilization, observed service-time trends and practical improvements supported by the evidence."
  };
  const officePrompts={
    daily:"Explain today's office report in plain management language. Focus on monitoring coverage, security attention, office activity, mapping limitations and practical improvements.",
    yesterday:"Explain the latest completed working-day office report. Do not treat detector counts as unique people or legacy area labels as confirmed mappings.",
    week:"Explain the last 7 completed office working days. Focus on monitoring reliability, security/after-hours patterns and recurring improvements.",
    monthly:"Explain the last 30 office calendar days, separating working-day and closed-day patterns and prioritizing monitoring/security improvements."
  };
  const prompt=r.isChaiWalaRestaurant?(restaurantPrompts[r.view]||restaurantPrompts.daily):r.isOffice?(officePrompts[r.view]||officePrompts.daily):(r.view==="yesterday"?"Explain the report for the latest completed business day for this site.":"Explain this management report and tell me the priority action.");

  let reportBody=null;
  if(r.isChaiWalaRestaurant){
    if(r.view==="daily"||r.view==="yesterday"){
      reportBody=<>
        <RestaurantOperations data={r.restaurant} periodLabel={r.view==="daily"?"Today":"Last completed service day"}/>
        <ManagementReading answer={r.answer} label={r.view==="daily"?"Today's management reading":"Last completed service-day reading"}/>
        {r.view==="yesterday"&&(r.snapshot?<EvidenceReport snapshot={r.snapshot}/>:<div className={ui.emptyCard}>No saved security/evidence report is available for this service day yet.</div>)}
      </>;
    }else if(r.view==="week"||r.view==="monthly"){
      const days=r.view==="week"?7:30;
      reportBody=<><RestaurantPeriodReport data={r.restaurantPeriod} days={days}/><ManagementReading answer={r.answer} label={days===7?"What the last 7 days suggest":"What the last 30 days suggest"}/></>;
    }
  }else if(r.isOffice){
    if(r.view==="daily"||r.view==="yesterday"){
      reportBody=<>
        <OfficeOperations data={r.office} config={r.reportConfig} periodLabel={r.view==="daily"?"Today":"Last completed working day"}/>
        <ManagementReading answer={r.answer} label={r.view==="daily"?"Today's management reading":"Last completed working-day reading"}/>
        {r.view==="yesterday"&&(r.snapshot?<EvidenceReport snapshot={r.snapshot}/>:<div className={ui.emptyCard}>No saved evidence report is available for this completed working day yet.</div>)}
      </>;
    }else if(r.view==="week"||r.view==="monthly"){
      const days=r.view==="week"?7:30;
      reportBody=<><OfficePeriodReport data={r.officePeriod} days={days}/><ManagementReading answer={r.answer} label={days===7?"What the last 7 working days suggest":"What the last 30 days suggest"}/></>;
    }
  }else{
    reportBody=r.view==="yesterday"?(r.snapshot?<EvidenceReport snapshot={r.snapshot}/>:<div className={ui.emptyCard}>No saved evidence report is available for this business day yet.</div>):<section className="daily-report-card"><div className="daily-report-head"><Mark size={26}/><b>{label} report</b></div><div className="daily-report-body">{r.answer?<RichText text={r.answer}/>:<p style={{margin:0}}>No report is available yet.</p>}</div></section>;
  }

  const title=r.isChaiWalaRestaurant?"Chai Wala management report":r.isOffice?"Office management report":"Management report";
  const subtitle=r.isChaiWalaRestaurant?"Demand, table utilization, observed service timing, operating pressure and monitoring coverage.":r.isOffice?"Security, operating-day activity, after-hours attention, monitoring reliability and practical improvements.":"What happened, what needs attention, and whether WatchLog was watching reliably.";
  return <div className="shell"><Nav active="Reports" email={r.email} currentSiteId={r.siteId}/><main className="main"><header className="target-page-head"><div><div className="target-eyebrow">Reports</div><h1>{title}</h1><p>{subtitle}</p></div><div className="target-actions"><a className={ui.secondaryLink} href={withSite("/reports/delivery/",r.siteId)}>Delivery</a></div></header>{r.error&&<div className="err">{r.error}</div>}<div className={ui.tabs}>{views.map(([k,l])=><button key={k} className={ui.tab+" "+(r.view===k?ui.tabActive:"")} onClick={()=>r.setView(k)}>{l}</button>)}</div>{r.busy?<div className={ui.emptyCard}>Preparing the report…</div>:reportBody}<div className={ui.sectionHead}><div><h2>Need more detail?</h2><p>Ask WatchLog about any part of this report.</p></div><a className={ui.primaryLink} href={withSite("/ai/?prompt="+encodeURIComponent(prompt),r.siteId)}>Ask WatchLog</a></div></main></div>;
}
