-- SoLight Solar Monitor: initial schema
-- Every table has row-level security. Clients only ever see their own plants;
-- SoLight staff see everything. The poller writes with the service role key,
-- which bypasses RLS and never reaches the browser.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- enums
create type member_role as enum ('staff_admin', 'staff_tech', 'client_owner', 'client_viewer');
create type alarm_severity as enum ('critical', 'warning', 'info');

-- ---------------------------------------------------------------- tables
create table clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  contact_email text,
  phone text,
  created_at timestamptz not null default now()
);

-- One row per brand cloud login (e.g. SoLight's SolisCloud account).
-- The secret itself is NOT stored here: secret_env names the server env var
-- (e.g. SOLIS_KEY_SECRET) that holds it in Vercel.
create table brand_accounts (
  id uuid primary key default gen_random_uuid(),
  brand text not null check (brand in ('solis','mock','huawei','growatt','sungrow','deye')),
  label text not null,
  api_url text,
  key_id text,
  secret_env text,
  enabled boolean not null default true,
  last_polled_at timestamptz,
  poll_started_at timestamptz,  -- poll lock: set while a poll runs, so runs never overlap
  last_error text,
  created_at timestamptz not null default now()
);

create table plants (
  id uuid primary key default gen_random_uuid(),
  brand_account_id uuid not null references brand_accounts(id) on delete restrict,
  brand_plant_id text not null,
  client_id uuid references clients(id) on delete set null,
  name text not null,
  place text,
  capacity_kwp numeric not null check (capacity_kwp > 0),
  battery_kwh numeric,
  latitude double precision,
  longitude double precision,
  tilt_deg numeric default 10,
  azimuth_deg numeric default 0, -- Open-Meteo convention: 0 = facing south (equator), -90 east, 90 west
  utility text default 'Meralco',
  import_rate_php numeric,       -- null = use settings default
  export_rate_php numeric,
  system_price_php numeric,
  install_date date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (brand_account_id, brand_plant_id)
);
create index plants_client_idx on plants (client_id);

create table devices (
  id uuid primary key default gen_random_uuid(),
  plant_id uuid not null references plants(id) on delete cascade,
  brand_device_id text not null,
  kind text not null check (kind in ('inverter','datalogger','meter','battery')),
  serial text not null,
  model text,
  online boolean,
  warranty_end date,
  updated_at timestamptz not null default now(),
  unique (plant_id, brand_device_id)
);

-- 5-minute snapshots. Kept 90 days at full detail, then rolled up hourly.
create table readings (
  plant_id uuid not null references plants(id) on delete cascade,
  ts timestamptz not null,
  pv_kw real,
  load_kw real,
  grid_kw real,        -- + import, - export
  battery_kw real,     -- + discharge, - charge
  battery_soc real,
  irradiance real,     -- W/m2 on the panel plane (Open-Meteo GTI)
  fetched_at timestamptz not null default now(),
  primary key (plant_id, ts)
);

-- One row per plant per Manila day. Completed days are final and never re-fetched.
create table energy_daily (
  plant_id uuid not null references plants(id) on delete cascade,
  day date not null,
  pv_kwh real,
  load_kwh real,
  import_kwh real,
  export_kwh real,
  charge_kwh real,
  discharge_kwh real,
  poa_kwh_m2 real,
  pr real,
  savings_php real,
  rain_mm real,
  final boolean not null default false,
  fetched_at timestamptz not null default now(),
  primary key (plant_id, day)
);

create table alarms (
  id uuid primary key default gen_random_uuid(),
  plant_id uuid not null references plants(id) on delete cascade,
  brand_alarm_id text not null,
  device_serial text,
  code text,
  message text not null,
  severity alarm_severity not null,
  started_at timestamptz not null,
  cleared_at timestamptz,
  acknowledged_by uuid references auth.users(id),
  acknowledged_at timestamptz,
  note text,
  unique (plant_id, brand_alarm_id)
);
create index alarms_open_idx on alarms (plant_id) where cleared_at is null;

create table weather_hourly (
  plant_id uuid not null references plants(id) on delete cascade,
  ts timestamptz not null,
  temp_c real,
  cloud_pct real,
  gti_wm2 real,
  rain_mm real,
  weather_code smallint,
  fetched_at timestamptz not null default now(),
  primary key (plant_id, ts)
);

create table memberships (
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id uuid references clients(id) on delete cascade, -- null for SoLight staff
  role member_role not null,
  invited_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check ((role in ('staff_admin','staff_tech')) = (client_id is null))
);
create unique index memberships_unique on memberships (user_id, coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into settings (key, value) values
  ('tariff', '{"import_rate_php": 13.00, "export_rate_php": 6.50, "source": "sample Meralco rate, update monthly"}'),
  ('co2_kg_per_kwh', '0.70');

create table audit_log (
  id bigint generated always as identity primary key,
  actor uuid references auth.users(id),
  action text not null,
  detail jsonb,
  at timestamptz not null default now()
);

-- ---------------------------------------------------------------- access helpers
-- security definer so policies can call them without recursive RLS checks.
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships where user_id = auth.uid() and role in ('staff_admin','staff_tech'));
$$;

create or replace function public.is_staff_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships where user_id = auth.uid() and role = 'staff_admin');
$$;

create or replace function public.my_client_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select client_id from memberships where user_id = auth.uid() and client_id is not null;
$$;

create or replace function public.visible_plant_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from plants
  where public.is_staff() or client_id in (select public.my_client_ids());
$$;

create or replace function public.is_client_owner(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select cid is not null and exists (select 1 from memberships where user_id = auth.uid() and client_id = cid and role = 'client_owner');
$$;

-- ---------------------------------------------------------------- RLS
alter table clients enable row level security;
alter table brand_accounts enable row level security;
alter table plants enable row level security;
alter table devices enable row level security;
alter table readings enable row level security;
alter table energy_daily enable row level security;
alter table alarms enable row level security;
alter table weather_hourly enable row level security;
alter table memberships enable row level security;
alter table settings enable row level security;
alter table audit_log enable row level security;

create policy clients_read on clients for select to authenticated
  using (public.is_staff() or id in (select public.my_client_ids()));
create policy clients_admin on clients for all to authenticated
  using (public.is_staff_admin()) with check (public.is_staff_admin());

create policy brand_accounts_admin on brand_accounts for all to authenticated
  using (public.is_staff_admin()) with check (public.is_staff_admin());

create policy plants_read on plants for select to authenticated
  using (id in (select public.visible_plant_ids()));
create policy plants_admin on plants for all to authenticated
  using (public.is_staff_admin()) with check (public.is_staff_admin());

create policy devices_read on devices for select to authenticated
  using (plant_id in (select public.visible_plant_ids()));
create policy readings_read on readings for select to authenticated
  using (plant_id in (select public.visible_plant_ids()));
create policy energy_daily_read on energy_daily for select to authenticated
  using (plant_id in (select public.visible_plant_ids()));
create policy weather_read on weather_hourly for select to authenticated
  using (plant_id in (select public.visible_plant_ids()));

create policy alarms_read on alarms for select to authenticated
  using (plant_id in (select public.visible_plant_ids()));
create policy alarms_ack on alarms for update to authenticated
  using (public.is_staff()) with check (public.is_staff());

create policy memberships_read on memberships for select to authenticated
  using (user_id = auth.uid() or public.is_staff_admin() or public.is_client_owner(client_id));
create policy memberships_admin on memberships for all to authenticated
  using (public.is_staff_admin()) with check (public.is_staff_admin());

create policy settings_read on settings for select to authenticated using (true);
create policy settings_admin on settings for all to authenticated
  using (public.is_staff_admin()) with check (public.is_staff_admin());

create policy audit_admin on audit_log for select to authenticated using (public.is_staff_admin());

-- ---------------------------------------------------------------- housekeeping
-- Roll 5-minute readings older than 90 days up to hourly averages.
create or replace function public.rollup_old_readings() returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into readings (plant_id, ts, pv_kw, load_kw, grid_kw, battery_kw, battery_soc, irradiance, fetched_at)
  select plant_id, date_trunc('hour', ts), avg(pv_kw), avg(load_kw), avg(grid_kw), avg(battery_kw), avg(battery_soc), avg(irradiance), max(fetched_at)
  from readings
  where ts < now() - interval '90 days' and ts <> date_trunc('hour', ts)
  group by plant_id, date_trunc('hour', ts)
  on conflict (plant_id, ts) do update set
    pv_kw = excluded.pv_kw, load_kw = excluded.load_kw, grid_kw = excluded.grid_kw,
    battery_kw = excluded.battery_kw, battery_soc = excluded.battery_soc, irradiance = excluded.irradiance;
  delete from readings where ts < now() - interval '90 days' and ts <> date_trunc('hour', ts);
  -- Weather is only needed for today's curve and PR; daily PR is kept in energy_daily.
  delete from weather_hourly where ts < now() - interval '14 days';
end $$;

-- Run the rollup nightly at 1:00 AM Manila (17:00 UTC) with Supabase's pg_cron.
create extension if not exists pg_cron;
select cron.schedule('rollup-old-readings', '0 17 * * *', $$select public.rollup_old_readings()$$);

-- Latest snapshot per plant (fleet list reads this instead of all readings).
create or replace view public.plant_latest with (security_invoker = true) as
select distinct on (plant_id) plant_id, ts, pv_kw, load_kw, grid_kw, battery_soc, irradiance, fetched_at
from readings
where ts > now() - interval '2 days'
order by plant_id, ts desc;

-- Latest weather per plant at or before now.
create or replace view public.weather_now with (security_invoker = true) as
select distinct on (plant_id) plant_id, ts, temp_c, cloud_pct, gti_wm2, rain_mm, weather_code
from weather_hourly
where ts <= now() and ts > now() - interval '1 day'
order by plant_id, ts desc;

-- Lifetime totals per plant.
create or replace view public.plant_lifetime with (security_invoker = true) as
select plant_id, count(*) as days, sum(pv_kwh) as pv_kwh, sum(savings_php) as savings_php
from energy_daily group by plant_id;

-- Housekeeping is for the scheduler only, not callable through the API.
revoke execute on function public.rollup_old_readings() from public, anon, authenticated;
