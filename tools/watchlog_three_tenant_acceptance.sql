-- WatchLog three-tenant evidence acceptance, read-only.
-- Never interpret missing snapshots as "nothing happened".
WITH governed(site_id) AS (
 VALUES ('1a1fab32-10b3-4082-b61c-180ec04c758c'::uuid),
 ('4e258665-c2b3-492e-b88d-10791c3754dc'::uuid),
 ('588cb40a-3325-4d0f-8ca7-5eee7eb6e443'::uuid)
)
SELECT t.name tenant,s.name site,
 (SELECT count(*) FROM public.cameras c WHERE c.site_id=s.id AND c.is_configured AND c.is_canonical) cameras,
 (SELECT max(a.last_seen_at) FROM public.agents a WHERE a.site_id=s.id) last_heartbeat,
 (SELECT max(e.received_at) FROM public.events e WHERE e.site_id=s.id) last_event,
 (SELECT max(sn.captured_at) FROM public.snapshots sn WHERE sn.site_id=s.id) last_image,
 (SELECT count(*) FROM public.snapshot_visual_reviews v WHERE v.site_id=s.id AND v.status='done') reviewed,
 (SELECT count(*) FROM public.snapshot_visual_reviews v WHERE v.site_id=s.id AND v.status='failed') failed,
 (SELECT count(*) FROM public.snapshot_visual_reviews v WHERE v.site_id=s.id AND v.status in ('pending','processing')) queued,
 (SELECT max(r.report_date) FROM public.report_snapshots r WHERE r.site_id=s.id) last_saved_report
FROM governed g JOIN public.sites s ON s.id=g.site_id JOIN public.tenants t ON t.id=s.tenant_id
ORDER BY t.name;

-- Last completed configured local working/service day per tenant.
WITH governed(site_id) AS (
 VALUES ('1a1fab32-10b3-4082-b61c-180ec04c758c'::uuid),
 ('4e258665-c2b3-492e-b88d-10791c3754dc'::uuid),
 ('588cb40a-3325-4d0f-8ca7-5eee7eb6e443'::uuid)
), candidate AS (
 SELECT s.id site_id,s.name site,t.name tenant,x.day::date report_date,
 ((x.day::date+b.open_time) AT TIME ZONE s.timezone) start_utc,
 ((x.day::date+b.close_time+CASE WHEN b.overnight THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE s.timezone) end_utc,
 row_number() OVER (PARTITION BY s.id ORDER BY x.day DESC) rn
 FROM governed g JOIN public.sites s ON s.id=g.site_id JOIN public.tenants t ON t.id=s.tenant_id
 JOIN public.site_business_context b ON b.site_id=s.id
 CROSS JOIN LATERAL generate_series((now() AT TIME ZONE 'Asia/Karachi')::date-interval '14 days',(now() AT TIME ZONE 'Asia/Karachi')::date,interval '1 day') x(day)
 WHERE extract(isodow FROM x.day)::int=ANY(b.working_days)
 AND ((x.day::date+b.close_time+CASE WHEN b.overnight THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE s.timezone)<=now()
)
SELECT c.tenant,c.site,c.report_date,c.start_utc,c.end_utc,
 (SELECT count(*) FROM public.snapshots sn WHERE sn.site_id=c.site_id AND sn.captured_at>=c.start_utc AND sn.captured_at<c.end_utc) images,
 (SELECT count(*) FROM public.snapshot_visual_reviews v WHERE v.site_id=c.site_id AND v.captured_at>=c.start_utc AND v.captured_at<c.end_utc AND v.status='done') reviewed,
 EXISTS(SELECT 1 FROM public.report_snapshots r WHERE r.site_id=c.site_id AND r.report_date=c.report_date) report_saved
FROM candidate c WHERE c.rn=1 ORDER BY c.tenant;
