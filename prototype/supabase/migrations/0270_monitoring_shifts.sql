-- WL-28: explicit roster windows and named coverage segments; never video-derived staffing.
create table public.monitoring_shifts(
 id bigint generated always as identity primary key,
 site_id uuid not null references public.sites(id) on delete cascade,
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 label text not null check(length(label) between 2 and 80),
 starts_at timestamptz not null, ends_at timestamptz not null,
 required_operators integer not null check(required_operators between 1 and 20),
 escalation_note text not null check(length(escalation_note) between 4 and 240),
 cancelled_at timestamptz, created_by uuid not null,
 created_at timestamptz not null default now(),
 check(ends_at>starts_at and ends_at<=starts_at+interval '24 hours')
);
create index monitoring_shifts_site_time on public.monitoring_shifts(site_id,starts_at,ends_at);
create table public.monitoring_shift_segments(
 id bigint generated always as identity primary key,
 shift_id bigint not null references public.monitoring_shifts(id) on delete cascade,
 operator_id uuid not null,
 starts_at timestamptz not null, ends_at timestamptz not null,
 cancelled_at timestamptz,
 checked_in_at timestamptz, checked_out_at timestamptz,
 released_at timestamptz, released_by uuid, release_reason text,
 checklist jsonb, handover_note text, handover_ticket_ids bigint[],
 accepted_at timestamptz, accepted_by uuid, acceptance_note text,
 revision int not null default 1,
 check(ends_at>starts_at),
 check(checked_out_at is null or (checked_in_at is not null and checked_out_at>=checked_in_at))
);
create index monitoring_segments_operator_time on public.monitoring_shift_segments(operator_id,starts_at,ends_at);
create index monitoring_segments_shift on public.monitoring_shift_segments(shift_id);
create table public.monitoring_shift_history(
 id bigint generated always as identity primary key,
 shift_id bigint not null references public.monitoring_shifts(id) on delete cascade,
 segment_id bigint references public.monitoring_shift_segments(id) on delete cascade,
 actor uuid not null, action text not null, reason text not null,
 details jsonb not null, created_at timestamptz not null default now()
);
alter table public.monitoring_shifts enable row level security;
alter table public.monitoring_shift_segments enable row level security;
alter table public.monitoring_shift_history enable row level security;
revoke all on public.monitoring_shifts,public.monitoring_shift_segments,public.monitoring_shift_history from public,anon,authenticated,service_role;

create function public.wl_monitoring_shift_create(p_site uuid,p_label text,p_start timestamptz,p_end timestamptz,p_required integer,p_escalation text,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare s public.monitoring_shifts; tid uuid;
begin
 if coalesce(public.wl_ticket_role(p_site,auth.uid()),'') not in ('platform','supervisor') then
  raise exception 'Monitoring supervisor required' using errcode='42501';end if;
 if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
 or p_start<now()-interval '5 minutes' or p_start>now()+interval '90 days'
 or p_end<=p_start or p_end>p_start+interval '24 hours'
 or p_required is null or p_required not between 1 and 20
 or length(btrim(coalesce(p_label,''))) not between 2 and 80
 or length(btrim(coalesce(p_escalation,''))) not between 4 and 240
 or length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then
  raise exception 'Invalid shift requirements' using errcode='22023';end if;
 select tenant_id into tid from public.sites where id=p_site for update;
 if not found then raise exception 'Unknown site' using errcode='22023';end if;
 if exists(select 1 from public.monitoring_shifts where site_id=p_site and cancelled_at is null and starts_at<p_end and ends_at>p_start) then
  raise exception 'Overlapping site coverage requirement' using errcode='22023';end if;
 insert into public.monitoring_shifts(site_id,tenant_id,label,starts_at,ends_at,required_operators,escalation_note,created_by)
 values(p_site,tid,btrim(p_label),p_start,p_end,p_required,btrim(p_escalation),auth.uid()) returning * into s;
 insert into public.monitoring_shift_history(shift_id,actor,action,reason,details) values(s.id,auth.uid(),'create_shift',btrim(p_reason),to_jsonb(s));
 return to_jsonb(s);
end $$;

create function public.wl_monitoring_shift_assign(p_shift bigint,p_operator uuid,p_start timestamptz,p_end timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare s public.monitoring_shifts; a public.monitoring_shift_segments;
begin
 select * into s from public.monitoring_shifts where id=p_shift for update;
 if not found or coalesce(public.wl_ticket_role(s.site_id,auth.uid()),'') not in ('platform','supervisor') then
  raise exception 'Monitoring supervisor required' using errcode='42501';end if;
 if s.cancelled_at is not null or p_operator is null or public.wl_ticket_role(s.site_id,p_operator) is null
 or p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
 or p_start<s.starts_at or p_end>s.ends_at or p_end<=p_start or p_end<=now() or p_start<now()-interval '5 minutes'
 or length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then
  raise exception 'Invalid coverage assignment' using errcode='22023';end if;
 -- Serialize scheduling of the same person across all sites, without disclosing another site's details.
 perform pg_advisory_xact_lock(hashtextextended(p_operator::text,2801));
 if exists(select 1 from public.monitoring_shift_segments x join public.monitoring_shifts h on h.id=x.shift_id
 where x.operator_id=p_operator and x.cancelled_at is null and h.cancelled_at is null
 and x.starts_at<p_end and x.ends_at>p_start) then
  raise exception 'Operator already has overlapping coverage' using errcode='22023';end if;
 if (select count(*) from public.monitoring_shift_segments where shift_id=s.id)>=200 then
  raise exception 'Shift segment limit reached' using errcode='22023';end if;
 insert into public.monitoring_shift_segments(shift_id,operator_id,starts_at,ends_at)
 values(s.id,p_operator,p_start,p_end) returning * into a;
 insert into public.monitoring_shift_history(shift_id,segment_id,actor,action,reason,details)
 values(s.id,a.id,auth.uid(),'assign',btrim(p_reason),to_jsonb(a));
 return to_jsonb(a);
end $$;

create function public.wl_monitoring_shift_cancel(p_shift bigint,p_reason text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare s public.monitoring_shifts;
begin
 select * into s from public.monitoring_shifts where id=p_shift for update;
 if not found or coalesce(public.wl_ticket_role(s.site_id,auth.uid()),'') not in ('platform','supervisor') then
  raise exception 'Monitoring supervisor required' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 4 and 2000 or s.cancelled_at is not null
 or s.starts_at<=now() or exists(select 1 from public.monitoring_shift_segments where shift_id=s.id and checked_in_at is not null) then
  raise exception 'Only future unstarted shifts may be cancelled' using errcode='22023';end if;
 update public.monitoring_shifts set cancelled_at=now() where id=s.id;
 insert into public.monitoring_shift_history(shift_id,actor,action,reason,details)
 values(s.id,auth.uid(),'cancel_shift',btrim(p_reason),jsonb_build_object('cancelled_at',now()));
 return true;
end $$;

create function public.wl_monitoring_segment_action(p_segment bigint,p_revision integer,p_action text,p_reason text,
 p_checklist jsonb default null,p_ticket_ids bigint[] default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare s public.monitoring_shifts; a public.monitoring_shift_segments; r text; u uuid:=auth.uid(); t timestamptz:=clock_timestamp();
begin
 select h.* into s from public.monitoring_shifts h join public.monitoring_shift_segments x on x.shift_id=h.id where x.id=p_segment for update of h;
 if not found then raise exception 'Monitoring access denied' using errcode='42501';end if;
 r:=public.wl_ticket_role(s.site_id,u);
 if r is null then raise exception 'Monitoring access denied' using errcode='42501';end if;
 select * into a from public.monitoring_shift_segments where id=p_segment for update;
 if s.cancelled_at is not null or a.cancelled_at is not null or p_revision is distinct from a.revision then
  raise exception 'Inactive or stale coverage segment' using errcode='40001';end if;
 if length(btrim(coalesce(p_reason,''))) not between 4 and 2000 then raise exception 'Reason required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(a.operator_id::text,2801));
 if p_action='cancel' and r in ('platform','supervisor') and a.checked_in_at is null and a.ends_at>t then
  a.cancelled_at:=t;
 elsif p_action='check_in' and a.operator_id=u and a.checked_in_at is null
 and t>=a.starts_at and t<a.ends_at then
  if exists(select 1 from public.monitoring_shift_segments x where x.operator_id=u and x.id<>a.id and x.checked_in_at is not null and x.checked_out_at is null and x.released_at is null) then
   raise exception 'Previous coverage check-out required' using errcode='22023';end if;
  if jsonb_typeof(p_checklist) is distinct from 'object' then raise exception 'Start checklist required' using errcode='22023';end if;
  if (select count(*) from jsonb_object_keys(p_checklist))<>3
   or exists(select 1 from jsonb_each_text(p_checklist) k where k.key not in ('camera_availability','recorder_availability','pending_work') or k.value is null or k.value not in ('checked','issue','unknown')) then
   raise exception 'Invalid start checklist' using errcode='22023';end if;
  a.checked_in_at:=t;a.checklist:=p_checklist;
 elsif p_action='check_out' and a.operator_id=u and a.checked_in_at is not null and a.checked_out_at is null and a.released_at is null then
  if p_ticket_ids is null or cardinality(p_ticket_ids)>100 or exists(select 1 from unnest(p_ticket_ids) x
   where x is null or not exists(select 1 from public.operations_tickets y where y.id=x and y.site_id=s.site_id and y.tenant_id=s.tenant_id and y.state not in ('closed','cancelled')))
   or cardinality(p_ticket_ids)<>(select count(distinct x) from unnest(p_ticket_ids) x) then
   raise exception 'Invalid unresolved handover ticket references' using errcode='22023';end if;
  a.checked_out_at:=t;a.handover_note:=btrim(p_reason);a.handover_ticket_ids:=p_ticket_ids;
 elsif p_action='release_unclosed' and r in ('platform','supervisor') and a.operator_id<>u
 and a.checked_in_at is not null and a.checked_out_at is null and a.released_at is null then
  a.released_at:=t;a.released_by:=u;a.release_reason:=btrim(p_reason);
 elsif p_action='accept_handover' and r in ('platform','supervisor') and a.operator_id<>u and a.checked_out_at is not null and a.accepted_at is null then
  a.accepted_at:=t;a.accepted_by:=u;a.acceptance_note:=btrim(p_reason);
 else raise exception 'Monitoring action not permitted' using errcode='42501';
 end if;
 update public.monitoring_shift_segments set cancelled_at=a.cancelled_at,checked_in_at=a.checked_in_at,checked_out_at=a.checked_out_at,
 checklist=a.checklist,handover_note=a.handover_note,handover_ticket_ids=a.handover_ticket_ids,
 released_at=a.released_at,released_by=a.released_by,release_reason=a.release_reason,
 accepted_at=a.accepted_at,accepted_by=a.accepted_by,acceptance_note=a.acceptance_note,revision=revision+1
 where id=a.id returning * into a;
 insert into public.monitoring_shift_history(shift_id,segment_id,actor,action,reason,details)
 values(s.id,a.id,u,p_action,btrim(p_reason),to_jsonb(a));
 return to_jsonb(a);
end $$;

-- Explicit roster coverage: sweep all segment boundaries, no assumed coverage from a planned assignment.
create function public.wl_monitoring_workspace(p_site uuid,p_from timestamptz,p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare r text:=public.wl_ticket_role(p_site,auth.uid()); tid uuid; out_rows jsonb; roster_count int;
begin
 if r is null then raise exception 'Monitoring access denied' using errcode='42501';end if;
 if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_to<=p_from or p_to>p_from+interval '7 days' then
  raise exception 'Select at most seven days' using errcode='22023';end if;
 select tenant_id into tid from public.sites where id=p_site;
 if not found then raise exception 'Monitoring access denied' using errcode='42501';end if;
 select count(*) into roster_count from public.monitoring_shifts where site_id=p_site and tenant_id=tid and starts_at<p_to and ends_at>p_from;
 if roster_count>100 then raise exception 'Narrow the roster window; too many shifts' using errcode='22023';end if;
 select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object(
 'segments',coalesce((select jsonb_agg(to_jsonb(a)||jsonb_build_object('currently_authorized',public.wl_ticket_role(s.site_id,a.operator_id) is not null) order by a.starts_at,a.id)
 from public.monitoring_shift_segments a where a.shift_id=s.id and (r in ('platform','supervisor') or a.operator_id=auth.uid())),'[]'::jsonb),
 'current_declared_checkins',case when s.cancelled_at is null and s.starts_at<=now() and s.ends_at>now() then
   (select count(*) from public.monitoring_shift_segments a where a.shift_id=s.id and a.cancelled_at is null
    and a.starts_at<=now() and a.ends_at>now() and a.checked_in_at is not null and a.checked_out_at is null and a.released_at is null
    and public.wl_ticket_role(s.site_id,a.operator_id) is not null) else null end,
 'coverage_gaps',case when s.cancelled_at is not null then '[]'::jsonb else coalesce((
  with bounds as (select s.starts_at at_time union select s.ends_at union
   select a.starts_at from public.monitoring_shift_segments a where a.shift_id=s.id and a.cancelled_at is null union
   select a.ends_at from public.monitoring_shift_segments a where a.shift_id=s.id and a.cancelled_at is null),
  spans as(select at_time f,lead(at_time) over(order by at_time) t from bounds),
  measured as(select f,t,(select count(*) from public.monitoring_shift_segments a where a.shift_id=s.id and a.cancelled_at is null
   and public.wl_ticket_role(s.site_id,a.operator_id) is not null and a.starts_at<=f and a.ends_at>=t) planned from spans where t is not null)
  select jsonb_agg(jsonb_build_object('from',f,'to',t,'planned',planned,'required',s.required_operators) order by f) from measured where planned<s.required_operators
 ),'[]'::jsonb) end) order by s.starts_at,s.id),'[]'::jsonb)
 into out_rows from public.monitoring_shifts s where s.site_id=p_site and s.tenant_id=tid and s.starts_at<p_to and s.ends_at>p_from;
 return jsonb_build_object('site_id',p_site,'role',r,'shifts',out_rows,'qualification','Planned coverage and self-recorded check-ins, not attendance or proof of continuous monitoring.',
 'open_tickets',(select count(*) from public.operations_tickets where site_id=p_site and tenant_id=tid and state not in ('closed','cancelled')),
 'ack_overdue',(select count(*) from public.operations_tickets where site_id=p_site and tenant_id=tid and state not in ('closed','cancelled') and acknowledged_at is null and ack_due_at<now()),
 'unresolved_tickets',coalesce((select jsonb_agg(to_jsonb(t) order by t.id) from (select id,state,severity,ack_due_at from public.operations_tickets where site_id=p_site and tenant_id=tid and state not in ('closed','cancelled') order by id limit 100)t),'[]'::jsonb));
end $$;
revoke all on function public.wl_monitoring_shift_create(uuid,text,timestamptz,timestamptz,integer,text,text),
 public.wl_monitoring_shift_assign(bigint,uuid,timestamptz,timestamptz,text),public.wl_monitoring_shift_cancel(bigint,text),
 public.wl_monitoring_segment_action(bigint,integer,text,text,jsonb,bigint[]),public.wl_monitoring_workspace(uuid,timestamptz,timestamptz)
 from public,anon,authenticated,service_role;
grant execute on function public.wl_monitoring_shift_create(uuid,text,timestamptz,timestamptz,integer,text,text),
 public.wl_monitoring_shift_assign(bigint,uuid,timestamptz,timestamptz,text),public.wl_monitoring_shift_cancel(bigint,text),
 public.wl_monitoring_segment_action(bigint,integer,text,text,jsonb,bigint[]),public.wl_monitoring_workspace(uuid,timestamptz,timestamptz)
 to authenticated;
