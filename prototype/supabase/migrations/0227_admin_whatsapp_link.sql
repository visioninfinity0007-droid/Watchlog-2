-- 0227 — Admin: link the WatchLog WhatsApp number from the admin portal (12 Nov 2026).
--
-- Linking a WhatsApp number needs a QR code that the phone scans within about a minute; sending it
-- around in chats always expired. Admin > WhatsApp now shows the gateway's live state and a QR code (or
-- a pairing code) that refreshes itself until the phone links.
--
-- The browser never sees the gateway key: the database calls the WhatsApp gateway (Evolution API) with
-- pg_net, using the URL and key in Vault (wl_evolution_url, wl_evolution_key; instance name in
-- wl_whatsapp_instance, default "WatchLog Reports"). Calls are asynchronous: request, then read the result.
-- Platform owners and admins only.

create table if not exists public.platform_whatsapp_requests (
  id bigint primary key,                     -- pg_net request id
  action text not null check (action in ('state', 'qr', 'pair')),
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table public.platform_whatsapp_requests enable row level security;
revoke all on table public.platform_whatsapp_requests from public, anon, authenticated;

create or replace function public.wl_platform_whatsapp_request(p_action text, p_number text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_url text; v_key text; v_inst text; v_path text; v_req bigint; v_num text;
begin
  if coalesce(public.wl_platform_role(), '') not in ('platform_owner', 'platform_admin') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_action not in ('state', 'qr', 'pair') then raise exception 'unknown action' using errcode = '22023'; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'wl_evolution_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'wl_evolution_key';
  select decrypted_secret into v_inst from vault.decrypted_secrets where name = 'wl_whatsapp_instance';
  v_inst := coalesce(nullif(v_inst, ''), 'WatchLog Reports');
  if coalesce(v_url, '') = '' or coalesce(v_key, '') = '' then
    raise exception 'The WhatsApp gateway is not set up yet' using errcode = '22023';
  end if;
  v_num := regexp_replace(coalesce(p_number, ''), '[^0-9]', '', 'g');
  if p_action = 'pair' and length(v_num) < 10 then raise exception 'Enter the full phone number' using errcode = '22023'; end if;
  if v_num like '03%' then v_num := '92' || substr(v_num, 2); end if;      -- 0333... -> 92333...
  v_path := case p_action
              when 'state' then '/instance/connectionState/'
              else '/instance/connect/' end || replace(v_inst, ' ', '%20')
            || case when p_action = 'pair' then '?number=' || v_num else '' end;
  v_req := net.http_get(url := rtrim(v_url, '/') || v_path, headers := jsonb_build_object('apikey', v_key),
                        timeout_milliseconds := 15000);
  insert into platform_whatsapp_requests (id, action, created_by) values (v_req, p_action, auth.uid());
  delete from platform_whatsapp_requests where created_at < now() - interval '1 day';
  return jsonb_build_object('request_id', v_req, 'action', p_action, 'instance', v_inst);
end $$;

-- The answer to one request: {ready:false} until the gateway answered; then the connection state, the
-- QR code (a data: image) and/or the pairing code. Nothing else from the gateway is passed on.
create or replace function public.wl_platform_whatsapp_result(p_request_id bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; v_body jsonb; v_action text;
begin
  if coalesce(public.wl_platform_role(), '') not in ('platform_owner', 'platform_admin') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select action into v_action from platform_whatsapp_requests where id = p_request_id;
  if v_action is null then raise exception 'unknown request' using errcode = '22023'; end if;
  select status_code, content, timed_out, error_msg into r from net._http_response where id = p_request_id;
  if not found then return jsonb_build_object('ready', false); end if;
  begin v_body := r.content::jsonb; exception when others then v_body := null; end;
  return jsonb_build_object(
    'ready', true,
    'action', v_action,
    'ok', coalesce(r.status_code between 200 and 299, false) and not coalesce(r.timed_out, false),
    'status', r.status_code,
    'state', coalesce(v_body->'instance'->>'state', v_body->>'state'),
    'qr', case when coalesce(v_body->>'base64', '') like 'data:image/%' then v_body->>'base64' end,
    'pairing_code', v_body->>'pairingCode',
    'error', case when coalesce(r.timed_out, false) then 'The WhatsApp gateway did not answer in time'
                  when r.status_code is null or r.status_code >= 300 then 'The WhatsApp gateway refused the request' end);
end $$;

revoke all on function public.wl_platform_whatsapp_request(text, text) from public, anon;
revoke all on function public.wl_platform_whatsapp_result(bigint) from public, anon;
grant execute on function public.wl_platform_whatsapp_request(text, text) to authenticated;
grant execute on function public.wl_platform_whatsapp_result(bigint) to authenticated;
