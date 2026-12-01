# Industry intelligence dictionary

Canonical semantic catalogue. Status describes implementation capability, not data availability at any site. Never display raw detection totals as customer KPIs. Use approved site context and the governed report window, local timezone, coverage and configured camera purposes. Null means unknown.

## Office

Source: ai-harness/site-types/office.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| activity_detections | camera detection events or episodes in the report window | implemented | daily intelligence person activity per camera (events, 10-minute periods, first/last time) | Never call: unique_people, employee_count, visitor_count |
| peak_activity_hour | Not specified in policy; validate before use | implemented | daily intelligence peak hour | Not specified in policy; validate before use |
| opening_activity | Not specified in policy; validate before use | implemented | configured opening + first activity per camera | confidence depends on entrance mapping and monitoring coverage |
| closing_activity | Not specified in policy; validate before use | implemented | configured closing + last activity per camera | confidence depends on entrance mapping and monitoring coverage |
| after_hours_presence | visible presence outside configured business hours | implemented | configured after-hours window + daily intelligence | Not specified in policy; validate before use |
| attention_items | Not specified in policy; validate before use | implemented | incidents/attention | Not specified in policy; validate before use |
| monitoring_coverage | verified LIVE / RECOVERED / UNVERIFIED monitoring coverage for the window | implemented | live/recovered/unverified seconds | Not specified in policy; validate before use |
| period_comparison_7_30 | Not specified in policy; validate before use | implemented | office 7/30-day comparison (person activity, after-hours, attention, coverage) | Not specified in policy; validate before use |
| activity_rule_counts | Not specified in policy; validate before use | implemented | line crossing / zone presence counts per rule | Not specified in policy; validate before use |
| reception_activity | Not specified in policy; validate before use | derivable | activity episodes on reception cameras | Not specified in policy; validate before use |
| meeting_area_dwell | Not specified in policy; validate before use | derivable | per-camera person episode dwell_seconds on meeting_area cameras | Not specified in policy; validate before use |
| restricted_area_activity | only when the physical restricted-area camera mapping is confirmed | derivable | episodes on restricted/management cameras | only when the physical restricted-area camera mapping is confirmed |
| parking_vehicle_dwell | Not specified in policy; validate before use | derivable | per-camera vehicle episode dwell_seconds | Not specified in policy; validate before use |
| quiet_periods | Not specified in policy; validate before use | derivable | activity episodes + coverage classes for the same window | Not specified in policy; validate before use |
| vehicle_site_time | Not specified in policy; validate before use | requires_journey_logic | needs cross-camera vehicle correlation | Not specified in policy; validate before use |
| visitor_count | Not specified in policy; validate before use | field_gated | needs a validated counting line and visitor separation | Not specified in policy; validate before use |
| staff_vs_visitor_split | Not specified in policy; validate before use | field_gated | no validated staff/visitor separation | Not specified in policy; validate before use |
| attendance_or_hours_worked | Not specified in policy; validate before use | external_data_required | requires HR/access-control records | Not specified in policy; validate before use |

## School

Source: ai-harness/site-types/school.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| activity_detections | camera detection events or episodes in the report window | implemented | daily intelligence activity per camera | Never call: unique_people, attendance, students_present |
| people_entered | people the hourly review counted coming in on the named counting camera, added up per hour | implemented | review custom metric on the counting camera | an estimate from sampled camera views; hours not reviewed or not confirmed are left out, never zero; Never call: attendance, enrolment, unique_people |
| people_left | people the hourly review counted going out on the named counting camera, added up per hour | implemented | review custom metric on the counting camera | an estimate from sampled camera views; hours not reviewed or not confirmed are left out, never zero; Never call: attendance, unique_people |
| arrival_activity | gate and entrance activity around the configured opening time | implemented | configured opening + gate/entrance activity | confidence depends on gate/entrance coverage |
| dismissal_activity | gate and entrance activity around the end of the school day | derivable | configured close + gate/entrance activity | Not specified in policy; validate before use |
| after_hours_presence | visible presence outside configured school hours (the first 30 minutes after closing are staff and students leaving) | implemented | configured after-hours window + daily intelligence | Not specified in policy; validate before use |
| attention_items | Not specified in policy; validate before use | implemented | incidents/attention | Not specified in policy; validate before use |
| monitoring_coverage | verified LIVE / RECOVERED / UNVERIFIED monitoring coverage for the window | implemented | live/recovered/unverified seconds | Not specified in policy; validate before use |
| attendance | Not specified in policy; validate before use | external_data_required | needs the school's own attendance register | Not specified in policy; validate before use |

## Restaurant

Source: ai-harness/site-types/restaurant.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| visible_diners | Not specified in policy; validate before use | implemented | restaurant camera review of dining-floor cameras | Not specified in policy; validate before use |
| occupied_tables | Not specified in policy; validate before use | implemented | calibrated table anchors (calibrated sites only) | Not specified in policy; validate before use |
| table_utilization_pct | Not specified in policy; validate before use | implemented | calibrated table anchors over valid observations | Not specified in policy; validate before use |
| estimated_table_sessions | Not specified in policy; validate before use | implemented | calibrated table occupancy changes | Not specified in policy; validate before use |
| estimated_covers | Not specified in policy; validate before use | implemented | de-duplicated peak visible party size per estimated table session | Not specified in policy; validate before use |
| modeled_full_day_covers | Not specified in policy; validate before use | field_gated | represented covers plus explicit bounded model for unverified trading time | Not specified in policy; validate before use |
| visual_gender_presentation_estimate | Not specified in policy; validate before use | field_gated | de-duplicated diner/session-level visible presentation with unclear retained | Not specified in policy; validate before use |
| average_party_size | Not specified in policy; validate before use | derivable | estimated covers divided by qualifying table sessions | Not specified in policy; validate before use |
| party_size_mix | Not specified in policy; validate before use | derivable | qualifying table sessions grouped by neutral visible party-size buckets | Not specified in policy; validate before use |
| largest_visible_party | Not specified in policy; validate before use | derivable | maximum qualifying party size including joined-table parties | Not specified in policy; validate before use |
| session_starts_by_period | Not specified in policy; validate before use | derivable | qualifying estimated table-session starts grouped by business period | Not specified in policy; validate before use |
| table_turnover | Not specified in policy; validate before use | derivable | qualifying session starts per calibrated physical table/zone | Not specified in policy; validate before use |
| visible_table_service_actions | Not specified in policy; validate before use | implemented | defensible table-service actions in dining views | Not specified in policy; validate before use |
| observed_time_to_first_service_minutes | Not specified in policy; validate before use | derivable | seated-to-first visible table-service interaction; bounded by actual observation interval | Not specified in policy; validate before use |
| served_table_sessions | Not specified in policy; validate before use | implemented | food visibly present in an estimated table session | Not specified in policy; validate before use |
| served_session_rate | Not specified in policy; validate before use | derivable | served qualifying sessions divided by qualifying occupied sessions | Not specified in policy; validate before use |
| observed_time_to_food_minutes | Not specified in policy; validate before use | implemented | seated-to-food visible evidence; bounded by the actual observation interval | Not specified in policy; validate before use |
| minimum_observed_dwell_minutes | Not specified in policy; validate before use | implemented | first-to-last occupied observation | Not specified in policy; validate before use |
| kitchen_load | Not specified in policy; validate before use | implemented | restaurant camera review of kitchen cameras | Not specified in policy; validate before use |
| handoff_load | Not specified in policy; validate before use | implemented | restaurant camera review of service-handoff cameras | Not specified in policy; validate before use |
| opening_closing_activity | Not specified in policy; validate before use | implemented | configured service-day opening/closing + first/last activity per camera | Not specified in policy; validate before use |
| after_hours_activity | Not specified in policy; validate before use | implemented | configured after-hours window + daily intelligence | Not specified in policy; validate before use |
| peak_activity_hour | Not specified in policy; validate before use | implemented | daily intelligence peak hour | Not specified in policy; validate before use |
| attention_items | Not specified in policy; validate before use | implemented | incidents/attention | Not specified in policy; validate before use |
| monitoring_coverage | Not specified in policy; validate before use | implemented | live/recovered/unverified seconds | Not specified in policy; validate before use |
| activity_rule_counts | Not specified in policy; validate before use | implemented | line crossing / zone presence counts per rule | Not specified in policy; validate before use |
| period_comparison | Not specified in policy; validate before use | derivable | daily intelligence + restaurant reports across completed service days | Not specified in policy; validate before use |
| customer_footfall | Not specified in policy; validate before use | field_gated | needs a validated customer-entry counting line | Not specified in policy; validate before use |
| counter_queue_length | Not specified in policy; validate before use | field_gated | needs validated counter geometry | Not specified in policy; validate before use |
| staff_vs_customer_split | Not specified in policy; validate before use | field_gated | no validated staff/customer separation beyond role context | Not specified in policy; validate before use |
| sales_revenue_or_pos_timing | Not specified in policy; validate before use | external_data_required | requires POS data | Not specified in policy; validate before use |
| attendance | Not specified in policy; validate before use | external_data_required | requires HR/rota records | Not specified in policy; validate before use |

## Retail

Source: ai-harness/site-types/retail.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| person_activity | Not specified in policy; validate before use | implemented | daily intelligence person activity per camera (events, 10-minute periods, first/last time) | Not specified in policy; validate before use |
| peak_activity_hour | Not specified in policy; validate before use | implemented | daily intelligence peak hour | Not specified in policy; validate before use |
| opening_closing_activity | Not specified in policy; validate before use | implemented | configured opening/closing + first/last activity per camera | Not specified in policy; validate before use |
| after_hours_activity | activity outside configured trading hours, especially stock room and restricted areas | implemented | configured after-hours window + daily intelligence | Not specified in policy; validate before use |
| attention_items | Not specified in policy; validate before use | implemented | incidents/attention | Not specified in policy; validate before use |
| monitoring_coverage | verified LIVE / RECOVERED / UNVERIFIED monitoring coverage for the window | implemented | live/recovered/unverified seconds | Not specified in policy; validate before use |
| activity_rule_counts | crossings or zone presence counted by a configured activity rule | implemented | line crossing / zone presence counts per rule | Never call: unique_visitors, customers, footfall_unless_validated |
| entrance_activity | person activity events and activity periods on entrance cameras | derivable | daily intelligence + episodes on entrance cameras | Never call: footfall, unique_visitors, customers, conversion |
| sales_floor_activity | person activity on sales-floor, product and promotional cameras | derivable | activity episodes filtered by sales_floor/product_zone/promotional_zone purpose | Never call: sales, shoppers_converted, customer_count |
| zone_dwell | how long activity stayed continuously visible in one product or promotional camera view | derivable | per-camera person episode dwell_seconds | people are not separated into staff and customers; Never call: purchase_intent, promotion_uplift, sales |
| checkout_activity | person activity on checkout and waiting-area cameras | derivable | episodes on checkout/queue_area cameras | Never call: transactions, queue_length, wait_time, till_speed |
| quiet_periods | trading-hours periods with no activity on a camera that had verified coverage | derivable | activity episodes + coverage classes for the same window | only valid where coverage was verified; Never call: no_customers, lost_sales |
| stock_room_after_hours | Not specified in policy; validate before use | derivable | episodes on stock_room cameras outside configured hours | Not specified in policy; validate before use |
| period_comparison | Not specified in policy; validate before use | derivable | site-neutral period facts (wl_site_period, site-period-v1; pending migration 0143) | Not specified in policy; validate before use |
| footfall_unique_visitors | Not specified in policy; validate before use | field_gated | needs a validated counting line | Not specified in policy; validate before use |
| queue_length_or_wait | Not specified in policy; validate before use | field_gated | no validated queue capability | Not specified in policy; validate before use |
| staff_vs_customer_split | Not specified in policy; validate before use | field_gated | no validated staff/customer separation | Not specified in policy; validate before use |
| customer_journey_in_store | Not specified in policy; validate before use | requires_journey_logic | needs cross-camera correlation | Not specified in policy; validate before use |
| sales_or_revenue | Not specified in policy; validate before use | external_data_required | requires POS data | Not specified in policy; validate before use |
| conversion_rate | Not specified in policy; validate before use | external_data_required | requires POS transactions + validated footfall | Not specified in policy; validate before use |
| basket_or_till_timing | Not specified in policy; validate before use | external_data_required | requires POS data | Not specified in policy; validate before use |
| attendance | Not specified in policy; validate before use | external_data_required | requires HR/rota records | Not specified in policy; validate before use |

## Factory

Source: ai-harness/site-types/factory.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| person_activity | person activity events and activity periods per camera in the report window | implemented | daily intelligence person activity per camera (events, 10-minute periods, first/last time) | Never call: headcount, attendance, staff_productivity, workforce_size |
| peak_activity_hour | Not specified in policy; validate before use | implemented | daily intelligence peak hour | Not specified in policy; validate before use |
| opening_closing_activity | Not specified in policy; validate before use | implemented | configured opening/closing + first/last activity per camera | Not specified in policy; validate before use |
| after_hours_activity | activity outside configured business hours | implemented | configured after-hours window + daily intelligence | Not specified in policy; validate before use |
| attention_items | Not specified in policy; validate before use | implemented | incidents/attention | Not specified in policy; validate before use |
| monitoring_coverage | verified LIVE / RECOVERED / UNVERIFIED monitoring coverage for the window | implemented | live/recovered/unverified seconds | Not specified in policy; validate before use |
| activity_rule_counts | crossings or zone presence counted by a configured activity rule | implemented | line crossing / zone presence counts per rule | Never call: unique_people, units, output |
| production_area_activity | person activity on production, assembly and packing cameras | derivable | activity episodes filtered by production_zone/assembly/packing purpose | Never call: production_output, units_produced, oee, line_efficiency |
| quiet_periods | business-hours periods with no activity on a camera that had verified coverage | derivable | activity episodes + coverage classes for the same window | only valid where coverage was verified; Never call: machine_downtime, line_stoppage, idle_workers |
| materials_area_access | activity on raw-material and finished-goods cameras, including after hours | derivable | episodes on raw_materials/finished_goods cameras | Never call: stock_movement, material_consumption, theft |
| maintenance_after_hours | Not specified in policy; validate before use | derivable | episodes on maintenance cameras outside configured hours | Not specified in policy; validate before use |
| dispatch_vehicle_dwell | how long a vehicle stayed continuously visible on one dispatch or gate camera | derivable | per-camera vehicle episode dwell_seconds | one camera only; not a full vehicle visit; Never call: turnaround_time, site_time, loading_time |
| period_comparison | Not specified in policy; validate before use | derivable | site-neutral period facts (wl_site_period, site-period-v1; pending migration 0143) | Not specified in policy; validate before use |
| vehicle_site_time | Not specified in policy; validate before use | requires_journey_logic | needs cross-camera vehicle correlation | Not specified in policy; validate before use |
| shift_level_activity | Not specified in policy; validate before use | field_gated | only opening/closing are configured; shifts need configuration and validation | Not specified in policy; validate before use |
| ppe_safety_compliance | Not specified in policy; validate before use | field_gated | no validated PPE/safety capability | Not specified in policy; validate before use |
| staff_count_per_zone | Not specified in policy; validate before use | field_gated | no validated unique counting | Not specified in policy; validate before use |
| production_output | Not specified in policy; validate before use | external_data_required | requires MES/ERP production records | Not specified in policy; validate before use |
| machine_downtime_or_oee | Not specified in policy; validate before use | external_data_required | requires machine/MES data | Not specified in policy; validate before use |
| orders_or_tonnes | Not specified in policy; validate before use | external_data_required | requires ERP/dispatch/weighbridge data | Not specified in policy; validate before use |
| attendance | Not specified in policy; validate before use | external_data_required | requires HR/access-control records | Not specified in policy; validate before use |

## Warehouse

Source: ai-harness/site-types/warehouse.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| person_activity | person activity events and activity periods per camera in the report window | implemented | daily intelligence person activity per camera (events, 10-minute periods, first/last time) | Never call: headcount, unique_people, attendance, staff_productivity |
| peak_activity_hour | Not specified in policy; validate before use | implemented | daily intelligence peak hour | Not specified in policy; validate before use |
| opening_closing_activity | Not specified in policy; validate before use | implemented | configured opening/closing + first/last activity per camera | Not specified in policy; validate before use |
| after_hours_activity | activity outside configured business hours, especially storage and restricted areas | implemented | configured after-hours window + daily intelligence | Not specified in policy; validate before use |
| attention_items | Not specified in policy; validate before use | implemented | incidents/attention | Not specified in policy; validate before use |
| monitoring_coverage | verified LIVE / RECOVERED / UNVERIFIED monitoring coverage for the window | implemented | live/recovered/unverified seconds | Not specified in policy; validate before use |
| activity_rule_counts | crossings or zone presence counted by a configured activity rule | implemented | line crossing / zone presence counts per rule | Never call: unique_people, unique_vehicles, shipments |
| dock_activity | person and vehicle activity on receiving, loading-dock and dispatch cameras | derivable | activity episodes filtered by receiving/loading_dock/dispatch camera purpose | Never call: shipments, loads_completed, throughput, tonnes |
| dock_vehicle_dwell | how long a vehicle stayed continuously visible on one dock or yard camera | derivable | per-camera vehicle episode dwell_seconds | one camera only; not a full vehicle visit; Never call: turnaround_time, site_time, loading_time |
| gate_vehicle_activity | vehicle activity periods on gate cameras | derivable | vehicle episodes on gate cameras | Never call: deliveries, unique_vehicles, trucks_processed |
| quiet_periods | business-hours periods with no activity on a camera that had verified coverage | derivable | activity episodes + coverage classes for the same window | only valid where coverage was verified; Never call: downtime, idle_staff, no_work_done |
| restricted_storage_after_hours | Not specified in policy; validate before use | derivable | episodes on restricted_storage cameras outside configured hours | Not specified in policy; validate before use |
| period_comparison | Not specified in policy; validate before use | derivable | site-neutral period facts (wl_site_period, site-period-v1; pending migration 0143) | Not specified in policy; validate before use |
| vehicle_site_time | Not specified in policy; validate before use | requires_journey_logic | needs cross-camera vehicle correlation gate-to-dock-to-gate | Not specified in policy; validate before use |
| vehicle_turnaround | Not specified in policy; validate before use | requires_journey_logic | needs cross-camera vehicle correlation | Not specified in policy; validate before use |
| forklift_activity | Not specified in policy; validate before use | field_gated | no validated forklift object class (person/vehicle only) | Not specified in policy; validate before use |
| ppe_safety_compliance | Not specified in policy; validate before use | field_gated | no validated PPE/safety capability | Not specified in policy; validate before use |
| staff_vs_visitor_split | Not specified in policy; validate before use | field_gated | no validated staff/visitor separation | Not specified in policy; validate before use |
| unique_people_or_vehicles | Not specified in policy; validate before use | field_gated | no validated unique counting | Not specified in policy; validate before use |
| shipment_throughput | Not specified in policy; validate before use | external_data_required | requires WMS/dispatch records | Not specified in policy; validate before use |
| orders_or_tonnes | Not specified in policy; validate before use | external_data_required | requires WMS/ERP/weighbridge data | Not specified in policy; validate before use |
| attendance | Not specified in policy; validate before use | external_data_required | requires HR/access-control records | Not specified in policy; validate before use |

## Dark_Store

Source: ai-harness/site-types/dark_store.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| view_peak | Maximum people seen at once in one configured view in a completed window | derivable | Governed per-view occupancy measurements | Never call: unique_people, attendance, site_total |
| monitoring_coverage | Verified monitoring coverage; unknown gaps remain unknown | implemented | Governed business-day coverage | Not specified in policy; validate before use |
| attention_items | Evidence-backed authorized incidents and exceptions | implemented | Existing incident and attention records | Not specified in policy; validate before use |
| order_handover | Approved order-event mapping and evidence verification | field_gated | Approved order-event mapping and evidence verification | Never call: identity, attendance, misconduct |
| stock_discrepancy | Authorized warehouse or ERP records | field_gated | Authorized warehouse or ERP records | Never call: identity, attendance, misconduct |
| bottleneck | Calibrated zone and approved threshold | field_gated | Calibrated zone and approved threshold | Never call: identity, attendance, misconduct |

## Security_Company

Source: ai-harness/site-types/security_company.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| view_peak | Maximum people seen at once in one configured view in a completed window | derivable | Governed per-view occupancy measurements | Never call: unique_people, attendance, site_total |
| monitoring_coverage | Verified monitoring coverage; unknown gaps remain unknown | implemented | Governed business-day coverage | Not specified in policy; validate before use |
| attention_items | Evidence-backed authorized incidents and exceptions | implemented | Existing incident and attention records | Not specified in policy; validate before use |
| post_occupancy_rate | Validated sampled guard-post zone coverage and clear views | field_gated | Validated sampled guard-post zone coverage and clear views | Never call: identity, attendance, misconduct |
| uniform_compliance | Approved visible equipment criteria and human verification | field_gated | Approved visible equipment criteria and human verification | Never call: identity, attendance, misconduct |
| equipment_exception | Human verified exception with evidence | field_gated | Human verified exception with evidence | Never call: identity, attendance, misconduct |

## Site_Association

Source: ai-harness/site-types/site_association.yaml

| Metric | Semantic definition | Implementation | Source / prerequisites | Limitations |
|---|---|---|---|---|
| view_peak | Maximum people seen at once in one configured view in a completed window | derivable | Governed per-view occupancy measurements | Never call: unique_people, attendance, site_total |
| monitoring_coverage | Verified monitoring coverage; unknown gaps remain unknown | implemented | Governed business-day coverage | Not specified in policy; validate before use |
| attention_items | Evidence-backed authorized incidents and exceptions | implemented | Existing incident and attention records | Not specified in policy; validate before use |
| waste_collection_exception | Written common-area permission and verified evidence | field_gated | Written common-area permission and verified evidence | Never call: identity, attendance, misconduct |
| common_area_incident | Approved purpose and human-reviewed incident | field_gated | Approved purpose and human-reviewed incident | Never call: identity, attendance, misconduct |
