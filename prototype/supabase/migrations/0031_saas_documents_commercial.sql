-- =====================================================================
-- 0031 - SaaS document and commercial operations layer
--
-- Adds the missing commercial/document lifecycle around the proven WatchLog
-- product: immutable daily-report records, branded document storage, invoices,
-- customer commercial profiles, service-agreement acceptance, and platform
-- administration. Document bytes stay in Postgres, matching the existing
-- snapshot security model: no service-role key is needed in the browser and
-- all reads are tenant-authorized RPCs.
-- =====================================================================

create sequence if not exists public.invoice_number_seq start 1;
create sequence if not exists public.contract_number_seq start 1;

create table if not exists public.commercial_profiles (
  tenant_id        uuid primary key references public.tenants(id) on delete cascade,
  legal_name       text not null,
  billing_email    text not null,
  billing_address  text,
  tax_id           text,
  contact_name     text,
  updated_at       timestamptz not null default now(),
  updated_by       uuid references auth.users(id) on delete set null
);

create table if not exists public.tenant_documents (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  kind             text not null check (kind in ('daily_report','invoice','contract','order_form')),
  document_number  text not null,
  title            text not null,
  filename         text not null,
  mime_type        text not null default 'application/pdf',
  content          bytea not null,
  html_content     text,
  bytes            integer not null,
  content_sha256   text not null,
  source_type      text,
  source_id        uuid,
  metadata         jsonb not null default '{}'::jsonb,
  render_version   text not null default 'watchlog-docs-v1',
  created_at       timestamptz not null default now(),
  created_by       uuid references auth.users(id) on delete set null,
  unique (tenant_id, kind, document_number),
  check (bytes > 0 and bytes <= 5242880)
);
create index if not exists tenant_documents_tenant_idx
  on public.tenant_documents(tenant_id, created_at desc);
create index if not exists tenant_documents_source_idx
  on public.tenant_documents(source_type, source_id);

create table if not exists public.daily_reports (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid not null references public.sites(id) on delete cascade,
  report_date      date not null,
  timezone         text not null,
  snapshot_json    jsonb not null,
  document_id      uuid references public.tenant_documents(id) on delete set null,
  generated_at     timestamptz not null default now(),
  generator_version text not null default 'watchlog-report-v1',
  unique (site_id, report_date)
);
create index if not exists daily_reports_tenant_date_idx
  on public.daily_reports(tenant_id, report_date desc);

create table if not exists public.invoices (
  id                     uuid primary key default gen_random_uuid(),
  tenant_id              uuid not null references public.tenants(id) on delete cascade,
  invoice_number         text not null unique,
  status                 text not null check (status in ('due','paid','void','refunded')),
  issue_date             date not null default current_date,
  due_date               date not null default current_date,
  paid_at                timestamptz,
  currency               text not null default 'PKR',
  subtotal_minor         integer not null check (subtotal_minor >= 0),
  tax_minor              integer not null default 0 check (tax_minor >= 0),
  total_minor            integer not null check (total_minor >= 0),
  plan                   text,
  billing_period_start   date,
  billing_period_end     date,
  line_items             jsonb not null default '[]'::jsonb,
  payment_transaction_id uuid unique references public.payment_transactions(id) on delete set null,
  subscription_id        uuid references public.subscriptions(id) on delete set null,
  document_id            uuid references public.tenant_documents(id) on delete set null,
  notes                  text,
  created_at             timestamptz not null default now(),
  created_by             uuid references auth.users(id) on delete set null
);
create index if not exists invoices_tenant_date_idx
  on public.invoices(tenant_id, issue_date desc);

create table if not exists public.contracts (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  contract_number     text not null unique,
  contract_type       text not null default 'saas_service_agreement'
                        check (contract_type in ('saas_service_agreement','order_form','enterprise_agreement')),
  terms_version       text not null,
  plan                text,
  status              text not null check (status in ('draft','accepted','superseded','cancelled')),
  effective_date      date not null default current_date,
  accepted_by         uuid references auth.users(id) on delete set null,
  accepted_at         timestamptz,
  legal_name_snapshot text not null,
  commercial_snapshot jsonb not null default '{}'::jsonb,
  document_id         uuid references public.tenant_documents(id) on delete set null,
  created_at          timestamptz not null default now(),
  created_by          uuid references auth.users(id) on delete set null
);
create index if not exists contracts_tenant_date_idx
  on public.contracts(tenant_id, created_at desc);

-- Browser roles never read the binary tables directly. All customer and
-- platform reads go through SECURITY DEFINER RPCs that check membership/role.
do $$
declare t text;
begin
  foreach t in array array['commercial_profiles','tenant_documents','daily_reports','invoices','contracts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Commercial profile
-- ---------------------------------------------------------------------
create or replace function public.wl_commercial_profile()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_tenant uuid := wl_my_tenant();
begin
  if v_tenant is null then return null; end if;
  return (select jsonb_build_object(
    'tenant_id',p.tenant_id,'legal_name',p.legal_name,'billing_email',p.billing_email,
    'billing_address',p.billing_address,'tax_id',p.tax_id,'contact_name',p.contact_name,
    'updated_at',p.updated_at)
    from commercial_profiles p where p.tenant_id=v_tenant);
end $$;

create or replace function public.wl_set_commercial_profile(
  p_legal_name text,
  p_billing_email text,
  p_billing_address text default null,
  p_tax_id text default null,
  p_contact_name text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_tenant uuid := wl_require_role(array['owner','admin']);
        v_email text := lower(btrim(coalesce(p_billing_email,'')));
begin
  if length(btrim(coalesce(p_legal_name,''))) < 2 then raise exception 'legal/company name is required'; end if;
  if position('@' in v_email) <= 1 or position('.' in split_part(v_email,'@',2)) = 0 then
    raise exception 'valid billing email is required';
  end if;
  insert into commercial_profiles(tenant_id,legal_name,billing_email,billing_address,tax_id,contact_name,updated_at,updated_by)
  values(v_tenant,btrim(p_legal_name),v_email,nullif(btrim(coalesce(p_billing_address,'')),''),
         nullif(btrim(coalesce(p_tax_id,'')),''),nullif(btrim(coalesce(p_contact_name,'')),''),now(),auth.uid())
  on conflict(tenant_id) do update set
    legal_name=excluded.legal_name,billing_email=excluded.billing_email,
    billing_address=excluded.billing_address,tax_id=excluded.tax_id,
    contact_name=excluded.contact_name,updated_at=now(),updated_by=auth.uid();
  return wl_commercial_profile();
end $$;

-- ---------------------------------------------------------------------
-- Immutable daily report snapshots. The reporter uses this before any
-- channel delivery. Re-running a day returns the existing record unchanged.
-- ---------------------------------------------------------------------
create or replace function public.wl_store_daily_report(
  p_site_id uuid, p_report_date date, p_timezone text, p_snapshot jsonb
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_tenant uuid; v_id uuid;
begin
  select tenant_id into v_tenant from sites where id=p_site_id;
  if v_tenant is null then raise exception 'site not found'; end if;
  insert into daily_reports(tenant_id,site_id,report_date,timezone,snapshot_json)
  values(v_tenant,p_site_id,p_report_date,coalesce(nullif(p_timezone,''),'UTC'),coalesce(p_snapshot,'{}'::jsonb))
  on conflict(site_id,report_date) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from daily_reports where site_id=p_site_id and report_date=p_report_date;
  end if;
  return v_id;
end $$;
revoke all on function public.wl_store_daily_report(uuid,date,text,jsonb) from public,anon,authenticated;

-- ---------------------------------------------------------------------
-- Internal document writer. The report-runner connects as the DB owner and
-- is the only application component that calls this. Client roles get no grant.
-- ---------------------------------------------------------------------
create or replace function public.wl_store_document(
  p_tenant_id uuid,
  p_kind text,
  p_document_number text,
  p_title text,
  p_filename text,
  p_mime_type text,
  p_content bytea,
  p_html_content text,
  p_source_type text,
  p_source_id uuid,
  p_metadata jsonb default '{}'::jsonb,
  p_render_version text default 'watchlog-docs-v1'
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_id uuid; v_bytes int := octet_length(p_content); v_sha text;
begin
  if p_kind not in ('daily_report','invoice','contract','order_form') then raise exception 'invalid document kind'; end if;
  if v_bytes is null or v_bytes < 1 or v_bytes > 5242880 then raise exception 'document size outside allowed range'; end if;
  v_sha := encode(digest(p_content,'sha256'),'hex');
  insert into tenant_documents(
    tenant_id,kind,document_number,title,filename,mime_type,content,html_content,bytes,
    content_sha256,source_type,source_id,metadata,render_version)
  values(p_tenant_id,p_kind,p_document_number,p_title,p_filename,coalesce(nullif(p_mime_type,''),'application/pdf'),
         p_content,p_html_content,v_bytes,v_sha,p_source_type,p_source_id,coalesce(p_metadata,'{}'::jsonb),
         coalesce(nullif(p_render_version,''),'watchlog-docs-v1'))
  on conflict(tenant_id,kind,document_number) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from tenant_documents
     where tenant_id=p_tenant_id and kind=p_kind and document_number=p_document_number;
  end if;
  return v_id;
end $$;
revoke all on function public.wl_store_document(uuid,text,text,text,text,text,bytea,text,text,uuid,jsonb,text)
  from public,anon,authenticated;

create or replace function public.wl_attach_daily_report_document(p_report_id uuid,p_document_id uuid)
returns void language sql security definer set search_path=public as $$
  update daily_reports r set document_id=p_document_id
   where r.id=p_report_id and exists(
     select 1 from tenant_documents d where d.id=p_document_id and d.tenant_id=r.tenant_id and d.kind='daily_report');
$$;
revoke all on function public.wl_attach_daily_report_document(uuid,uuid) from public,anon,authenticated;

create or replace function public.wl_attach_invoice_document(p_invoice_id uuid,p_document_id uuid)
returns void language sql security definer set search_path=public as $$
  update invoices i set document_id=p_document_id
   where i.id=p_invoice_id and exists(
     select 1 from tenant_documents d where d.id=p_document_id and d.tenant_id=i.tenant_id and d.kind='invoice');
$$;
revoke all on function public.wl_attach_invoice_document(uuid,uuid) from public,anon,authenticated;

create or replace function public.wl_attach_contract_document(p_contract_id uuid,p_document_id uuid)
returns void language sql security definer set search_path=public as $$
  update contracts c set document_id=p_document_id
   where c.id=p_contract_id and exists(
     select 1 from tenant_documents d where d.id=p_document_id and d.tenant_id=c.tenant_id
       and d.kind in ('contract','order_form'));
$$;
revoke all on function public.wl_attach_contract_document(uuid,uuid) from public,anon,authenticated;

-- ---------------------------------------------------------------------
-- Customer document library and binary download RPC
-- ---------------------------------------------------------------------
create or replace function public.wl_documents(p_kind text default null,p_limit int default 100)
returns jsonb
language plpgsql stable security definer set search_path=public
as $$
declare v_tenant uuid:=wl_my_tenant(); v_limit int:=least(greatest(coalesce(p_limit,100),1),250);
begin
  if v_tenant is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',d.id,'kind',d.kind,'document_number',d.document_number,'title',d.title,
    'filename',d.filename,'mime_type',d.mime_type,'bytes',d.bytes,'content_sha256',d.content_sha256,
    'metadata',d.metadata,'render_version',d.render_version,'created_at',d.created_at) order by d.created_at desc)
    from (select * from tenant_documents where tenant_id=v_tenant
          and (p_kind is null or p_kind='' or kind=p_kind)
          order by created_at desc limit v_limit) d),'[]'::jsonb);
end $$;

create or replace function public.wl_document_content(p_document_id uuid)
returns jsonb
language plpgsql stable security definer set search_path=public
as $$
declare v_tenant uuid:=wl_my_tenant(); d tenant_documents;
begin
  if v_tenant is null then raise exception 'tenant membership required' using errcode='42501'; end if;
  select * into d from tenant_documents where id=p_document_id and tenant_id=v_tenant;
  if d.id is null then raise exception 'document not found' using errcode='22023'; end if;
  return jsonb_build_object('id',d.id,'filename',d.filename,'mime_type',d.mime_type,
    'bytes',d.bytes,'content_sha256',d.content_sha256,'content_b64',encode(d.content,'base64'));
end $$;

create or replace function public.wl_invoices()
returns jsonb language plpgsql stable security definer set search_path=public
as $$
declare v_tenant uuid:=wl_my_tenant();
begin
  if v_tenant is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',i.id,'invoice_number',i.invoice_number,'status',i.status,'issue_date',i.issue_date,
    'due_date',i.due_date,'paid_at',i.paid_at,'currency',i.currency,'subtotal_minor',i.subtotal_minor,
    'tax_minor',i.tax_minor,'total_minor',i.total_minor,'plan',i.plan,'line_items',i.line_items,
    'document_id',i.document_id,'notes',i.notes) order by i.issue_date desc,i.created_at desc)
    from invoices i where i.tenant_id=v_tenant),'[]'::jsonb);
end $$;

create or replace function public.wl_contracts()
returns jsonb language plpgsql stable security definer set search_path=public
as $$
declare v_tenant uuid:=wl_my_tenant();
begin
  if v_tenant is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',c.id,'contract_number',c.contract_number,'contract_type',c.contract_type,
    'terms_version',c.terms_version,'plan',c.plan,'status',c.status,'effective_date',c.effective_date,
    'accepted_at',c.accepted_at,'document_id',c.document_id,'created_at',c.created_at)
    order by c.created_at desc) from contracts c where c.tenant_id=v_tenant),'[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Standard service agreement acceptance. The generated document references
-- the public WatchLog Terms of Service by immutable version and captures the
-- commercial profile and plan as accepted. The provider can supersede terms by
-- deploying a new version; prior acceptances remain immutable.
-- ---------------------------------------------------------------------
create or replace function public.wl_accept_service_agreement(
  p_plan text,
  p_acknowledge boolean
) returns jsonb
language plpgsql security definer set search_path=public
as $$
declare v_tenant uuid:=wl_require_role(array['owner']); p commercial_profiles;
        v_number text; v_id uuid; v_terms text:='2026-09-01';
begin
  if not coalesce(p_acknowledge,false) then raise exception 'agreement acknowledgement is required'; end if;
  if p_plan not in ('starter','growth','enterprise') then raise exception 'invalid plan'; end if;
  select * into p from commercial_profiles where tenant_id=v_tenant;
  if p.tenant_id is null then raise exception 'complete billing/company details before accepting the agreement'; end if;
  v_number := format('WL-SA-%s-%s',to_char(current_date,'YYYY'),lpad(nextval('contract_number_seq')::text,6,'0'));
  insert into contracts(tenant_id,contract_number,contract_type,terms_version,plan,status,
                        accepted_by,accepted_at,legal_name_snapshot,commercial_snapshot,created_by)
  values(v_tenant,v_number,'saas_service_agreement',v_terms,p_plan,'accepted',auth.uid(),now(),p.legal_name,
         jsonb_build_object('legal_name',p.legal_name,'billing_email',p.billing_email,
           'billing_address',p.billing_address,'tax_id',p.tax_id,'contact_name',p.contact_name,
           'plan',p_plan,'terms_version',v_terms),auth.uid())
  returning id into v_id;
  return jsonb_build_object('ok',true,'id',v_id,'contract_number',v_number,
                            'status','accepted','terms_version',v_terms);
end $$;

-- ---------------------------------------------------------------------
-- Automatic invoice creation for every successful payment transaction.
-- Invoice state is authoritative data; the PDF is materialized by the
-- always-on report/document service and attached afterward.
-- ---------------------------------------------------------------------
create or replace function public.wl_invoice_from_payment_trigger()
returns trigger language plpgsql security definer set search_path=public
as $$
declare v_number text; v_sub uuid; v_period_end date;
begin
  if new.status <> 'succeeded' then return new; end if;
  if exists(select 1 from invoices where payment_transaction_id=new.id) then return new; end if;
  select id,current_period_end::date into v_sub,v_period_end from subscriptions where tenant_id=new.tenant_id;
  v_number := format('WL-%s-%s',to_char(current_date,'YYYY'),lpad(nextval('invoice_number_seq')::text,6,'0'));
  insert into invoices(tenant_id,invoice_number,status,issue_date,due_date,paid_at,currency,
    subtotal_minor,tax_minor,total_minor,plan,billing_period_start,billing_period_end,line_items,
    payment_transaction_id,subscription_id,notes)
  values(new.tenant_id,v_number,'paid',current_date,current_date,new.created_at,coalesce(new.currency,'PKR'),
    coalesce(new.amount_minor,0),0,coalesce(new.amount_minor,0),new.plan,current_date,
    coalesce(v_period_end,current_date+30),
    jsonb_build_array(jsonb_build_object('description',coalesce(new.description,'WatchLog subscription'),
      'plan',new.plan,'quantity',1,'unit_amount_minor',coalesce(new.amount_minor,0),
      'amount_minor',coalesce(new.amount_minor,0))),new.id,v_sub,'Generated automatically from successful payment.');
  return new;
end $$;

drop trigger if exists trg_invoice_from_payment on public.payment_transactions;
create trigger trg_invoice_from_payment
after insert on public.payment_transactions
for each row execute function public.wl_invoice_from_payment_trigger();

-- Backfill successful historical transactions that predate this migration.
do $$
declare r payment_transactions%rowtype;
begin
  for r in select * from payment_transactions p where p.status='succeeded'
           and not exists(select 1 from invoices i where i.payment_transaction_id=p.id)
           order by p.created_at loop
    perform public.wl_invoice_from_payment_trigger_from_row(r.id);
  end loop;
exception when undefined_function then
  -- Helper is created immediately below; leave old transactions untouched on
  -- first pass rather than making the migration order-dependent.
  null;
end $$;

-- Helper for explicit/backfill invoice creation from a transaction id.
create or replace function public.wl_create_invoice_for_transaction(p_transaction_id uuid)
returns uuid language plpgsql security definer set search_path=public
as $$
declare p payment_transactions; v_number text; v_id uuid; v_sub uuid; v_period_end date;
begin
  select * into p from payment_transactions where id=p_transaction_id;
  if p.id is null or p.status<>'succeeded' then return null; end if;
  select id into v_id from invoices where payment_transaction_id=p.id;
  if v_id is not null then return v_id; end if;
  select id,current_period_end::date into v_sub,v_period_end from subscriptions where tenant_id=p.tenant_id;
  v_number:=format('WL-%s-%s',to_char(p.created_at,'YYYY'),lpad(nextval('invoice_number_seq')::text,6,'0'));
  insert into invoices(tenant_id,invoice_number,status,issue_date,due_date,paid_at,currency,
    subtotal_minor,tax_minor,total_minor,plan,billing_period_start,billing_period_end,line_items,
    payment_transaction_id,subscription_id,notes)
  values(p.tenant_id,v_number,'paid',p.created_at::date,p.created_at::date,p.created_at,coalesce(p.currency,'PKR'),
    coalesce(p.amount_minor,0),0,coalesce(p.amount_minor,0),p.plan,p.created_at::date,
    coalesce(v_period_end,p.created_at::date+30),
    jsonb_build_array(jsonb_build_object('description',coalesce(p.description,'WatchLog subscription'),
      'plan',p.plan,'quantity',1,'unit_amount_minor',coalesce(p.amount_minor,0),'amount_minor',coalesce(p.amount_minor,0))),
    p.id,v_sub,'Generated automatically from successful payment.') returning id into v_id;
  return v_id;
end $$;
revoke all on function public.wl_create_invoice_for_transaction(uuid) from public,anon,authenticated;

-- Now backfill cleanly after the helper exists.
do $$ declare r record; begin
  for r in select id from payment_transactions p where p.status='succeeded'
           and not exists(select 1 from invoices i where i.payment_transaction_id=p.id)
           order by p.created_at loop
    perform public.wl_create_invoice_for_transaction(r.id);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Platform-owner commercial operations for offline/manual cases.
-- ---------------------------------------------------------------------
create or replace function public.wl_platform_issue_invoice(
  p_tenant_id uuid,
  p_plan text,
  p_description text,
  p_amount_minor integer,
  p_due_date date,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner']); v_number text; v_id uuid;
begin
  if p_amount_minor < 0 then raise exception 'amount must be non-negative'; end if;
  if not exists(select 1 from tenants where id=p_tenant_id) then raise exception 'tenant not found'; end if;
  v_number:=format('WL-%s-%s',to_char(current_date,'YYYY'),lpad(nextval('invoice_number_seq')::text,6,'0'));
  insert into invoices(tenant_id,invoice_number,status,issue_date,due_date,currency,subtotal_minor,tax_minor,total_minor,
    plan,line_items,notes,created_by)
  values(p_tenant_id,v_number,'due',current_date,coalesce(p_due_date,current_date),'PKR',p_amount_minor,0,p_amount_minor,
    p_plan,jsonb_build_array(jsonb_build_object('description',coalesce(nullif(btrim(p_description),''),'WatchLog subscription'),
      'plan',p_plan,'quantity',1,'unit_amount_minor',p_amount_minor,'amount_minor',p_amount_minor)),p_reason,auth.uid())
  returning id into v_id;
  perform wl_platform_write_audit(p_tenant_id,'issue_invoice',p_reason,null,
    jsonb_build_object('invoice_id',v_id,'invoice_number',v_number,'amount_minor',p_amount_minor));
  return jsonb_build_object('ok',true,'id',v_id,'invoice_number',v_number);
end $$;

create or replace function public.wl_platform_mark_invoice_paid(p_invoice_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner']); i invoices;
begin
  select * into i from invoices where id=p_invoice_id;
  if i.id is null then raise exception 'invoice not found'; end if;
  update invoices set status='paid',paid_at=coalesce(paid_at,now()) where id=i.id and status='due';
  perform wl_platform_write_audit(i.tenant_id,'mark_invoice_paid',p_reason,to_jsonb(i),
    (select to_jsonb(x) from invoices x where x.id=i.id));
  return jsonb_build_object('ok',true,'invoice_number',i.invoice_number,'status','paid');
end $$;

create or replace function public.wl_platform_void_invoice(p_invoice_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner']); i invoices;
begin
  select * into i from invoices where id=p_invoice_id;
  if i.id is null then raise exception 'invoice not found'; end if;
  update invoices set status='void' where id=i.id and status in ('due','paid');
  perform wl_platform_write_audit(i.tenant_id,'void_invoice',p_reason,to_jsonb(i),
    (select to_jsonb(x) from invoices x where x.id=i.id));
  return jsonb_build_object('ok',true,'invoice_number',i.invoice_number,'status','void');
end $$;

create or replace function public.wl_platform_documents(p_tenant_id uuid default null,p_kind text default null,p_limit int default 200)
returns jsonb language plpgsql stable security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner','platform_admin','platform_support']);
        v_limit int:=least(greatest(coalesce(p_limit,200),1),500);
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',d.id,'tenant_id',d.tenant_id,'tenant',t.name,'kind',d.kind,'document_number',d.document_number,
    'title',d.title,'filename',d.filename,'bytes',d.bytes,'content_sha256',d.content_sha256,
    'created_at',d.created_at,'metadata',d.metadata) order by d.created_at desc)
    from (select * from tenant_documents where (p_tenant_id is null or tenant_id=p_tenant_id)
          and (p_kind is null or p_kind='' or kind=p_kind) order by created_at desc limit v_limit) d
    join tenants t on t.id=d.tenant_id),'[]'::jsonb);
end $$;

create or replace function public.wl_platform_document_content(p_document_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public
as $$
declare v_role text:=wl_platform_require(array['platform_owner','platform_admin','platform_support']); d tenant_documents;
begin
  select * into d from tenant_documents where id=p_document_id;
  if d.id is null then raise exception 'document not found'; end if;
  return jsonb_build_object('id',d.id,'filename',d.filename,'mime_type',d.mime_type,
    'bytes',d.bytes,'content_sha256',d.content_sha256,'content_b64',encode(d.content,'base64'));
end $$;

-- ---------------------------------------------------------------------
-- Plan-specific still retention, matching the public commercial promises.
-- Trial/unrecognised tenants keep 14 days. This affects only snapshot bytes;
-- events and report records are never deleted by this function.
-- ---------------------------------------------------------------------
create or replace function public.wl_retention_days_for_tenant(p_tenant_id uuid)
returns integer language sql stable security definer set search_path=public as $$
  select case coalesce(t.plan,'trial')
    when 'starter' then 7
    when 'growth' then 30
    when 'enterprise' then 90
    else 14 end
  from tenants t where t.id=p_tenant_id
$$;
revoke all on function public.wl_retention_days_for_tenant(uuid) from public,anon,authenticated;

create or replace function public.wl_prune_snapshots_by_plan()
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_deleted int;
begin
  delete from snapshots s
   where s.captured_at < now() - make_interval(days => coalesce(wl_retention_days_for_tenant(s.tenant_id),14));
  get diagnostics v_deleted=row_count;
  return jsonb_build_object('deleted',v_deleted,'remaining',(select count(*) from snapshots),
    'bytes_stored',(select coalesce(sum(bytes),0) from snapshots));
end $$;
revoke all on function public.wl_prune_snapshots_by_plan() from public,anon,authenticated;
-- Remove the old ability for browser/anon roles to invoke arbitrary pruning.
revoke execute on function public.wl_prune_snapshots(int,int) from anon,authenticated;

-- ---------------------------------------------------------------------
-- Grants for customer and platform RPC surfaces.
-- ---------------------------------------------------------------------
do $$ begin
  revoke all on function public.wl_commercial_profile() from public,anon;
  revoke all on function public.wl_set_commercial_profile(text,text,text,text,text) from public,anon;
  revoke all on function public.wl_documents(text,int) from public,anon;
  revoke all on function public.wl_document_content(uuid) from public,anon;
  revoke all on function public.wl_invoices() from public,anon;
  revoke all on function public.wl_contracts() from public,anon;
  revoke all on function public.wl_accept_service_agreement(text,boolean) from public,anon;
  revoke all on function public.wl_platform_issue_invoice(uuid,text,text,integer,date,text) from public,anon;
  revoke all on function public.wl_platform_mark_invoice_paid(uuid,text) from public,anon;
  revoke all on function public.wl_platform_void_invoice(uuid,text) from public,anon;
  revoke all on function public.wl_platform_documents(uuid,text,int) from public,anon;
  revoke all on function public.wl_platform_document_content(uuid) from public,anon;

  grant execute on function public.wl_commercial_profile() to authenticated;
  grant execute on function public.wl_set_commercial_profile(text,text,text,text,text) to authenticated;
  grant execute on function public.wl_documents(text,int) to authenticated;
  grant execute on function public.wl_document_content(uuid) to authenticated;
  grant execute on function public.wl_invoices() to authenticated;
  grant execute on function public.wl_contracts() to authenticated;
  grant execute on function public.wl_accept_service_agreement(text,boolean) to authenticated;
  grant execute on function public.wl_platform_issue_invoice(uuid,text,text,integer,date,text) to authenticated;
  grant execute on function public.wl_platform_mark_invoice_paid(uuid,text) to authenticated;
  grant execute on function public.wl_platform_void_invoice(uuid,text) to authenticated;
  grant execute on function public.wl_platform_documents(uuid,text,int) to authenticated;
  grant execute on function public.wl_platform_document_content(uuid) to authenticated;
end $$;
