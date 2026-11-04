-- =====================================================================
-- 0188 — Incidents from detections are on by default.
--
-- Owner decision (4 Nov 2026): a finished feature stays switched on. 0186 ran only for sites
-- that set notification_prefs.detection_incidents = 'on'; now every site with a recent Agent
-- runs it unless the site sets detection_incidents = 'off' (Chai Wala is set off: its dashboard
-- is not to change). A site without business hours is "always in hours" (0186), so it raises
-- only object removed / left and crowd incidents until its hours are set.
-- =====================================================================

create or replace function public.wl_raise_all_detection_incidents()
returns integer
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare v_site uuid; v_n int := 0;
begin
  for v_site in
    select s.id from sites s
      left join site_business_context bc on bc.site_id = s.id
     where lower(coalesce(bc.notification_prefs->>'detection_incidents','on')) not in ('off','false')
       and exists (select 1 from agents a where a.site_id = s.id and a.last_seen_at > now() - interval '1 day')
  loop
    begin
      perform public.wl_raise_detection_incidents(v_site);
      v_n := v_n + 1;
    exception when others then
      raise warning 'detection incidents failed for site %: %', v_site, sqlerrm;
    end;
  end loop;
  return v_n;
end $$;
revoke all on function public.wl_raise_all_detection_incidents() from public, anon, authenticated;
grant execute on function public.wl_raise_all_detection_incidents() to service_role;
