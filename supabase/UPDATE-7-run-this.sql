-- ZionDesk update 7: message channels per plan. Paste into Supabase → SQL Editor → Run BEFORE deploying the new server. Safe to run more than once.
-- ZionDesk — how each church messages its members: on/off switches per channel and one monthly counter.
-- Essentials: unlimited email + 30 WhatsApp. Plus: unlimited email, 75 WhatsApp, 20 texts. Max: unlimited.
-- Free trial: 5 on each channel in total. Expired accounts send nothing.
-- The same numbers live in src/lib/channels.ts — change both together.

-- The church's own switches, e.g. {"SMS": false}. Missing = on.
alter table public.churches add column if not exists message_channels jsonb not null default '{}';

-- Guided setup for new churches (null = not done yet, so the dashboard offers it). Existing churches skip it.
alter table public.churches add column if not exists setup jsonb;
-- Email everyone invited the day before. Weekly services made by the guided setup only do so if the church asks.
alter table public.events add column if not exists remind boolean not null default true;

-- A monthly amount ZionDesk grants one church on top of its plan (the larger of the two counts). Server only.
create table if not exists public.message_allowances (
  church_id uuid not null references public.churches(id) on delete cascade,
  channel text not null check (channel in ('WhatsApp', 'Email', 'SMS')),
  monthly integer not null check (monthly >= 0),
  note text not null default '',
  created_at timestamptz not null default now(),
  primary key (church_id, channel)
);

-- Messages used per month. A free trial is counted in one bucket (2000-01-01), so it can't reset mid-trial.
create table if not exists public.message_usage (
  church_id uuid not null references public.churches(id) on delete cascade,
  month date not null,
  channel text not null check (channel in ('WhatsApp', 'Email', 'SMS')),
  used integer not null default 0 check (used >= 0),
  primary key (church_id, month, channel)
);

-- First run only: carry over this month's texts, and let churches already paying for Essentials keep the
-- 10 texts a month they signed up with.
do $$
begin
  if not exists (select 1 from public.message_usage) and not exists (select 1 from public.message_allowances) then
    insert into public.message_allowances (church_id, channel, monthly, note)
      select id, 'SMS', 10, 'Essentials before December 2026' from public.churches
      where plan = 'essentials' and plan_status in ('active', 'past_due', 'cancelled')
      on conflict do nothing;
    update public.churches set setup = '{"done": true}' where setup is null;
    insert into public.message_usage (church_id, month, channel, used)
      select church_id, month, 'SMS', used from public.sms_monthly_usage on conflict do nothing;
  end if;
end $$;

alter table public.message_allowances enable row level security;
alter table public.message_usage enable row level security;
revoke all on public.message_allowances, public.message_usage from anon, authenticated;
grant all on public.message_allowances, public.message_usage to service_role;

-- null = unlimited, 0 = not included.
create or replace function public.message_allowance(p_church uuid, p_channel text)
returns integer language plpgsql stable security definer set search_path = public as $$
declare
  c record;
  base integer;
  extra integer;
begin
  select plan::text as plan, plan_status into c from churches where id = p_church;
  if not found then raise exception 'Church not found'; end if;
  if p_channel not in ('WhatsApp', 'Email', 'SMS') then raise exception 'Unknown channel'; end if;
  if c.plan_status = 'expired' then return 0; end if;
  if c.plan_status = 'trial' then return 5; end if;
  if c.plan = 'max' or p_channel = 'Email' then return null; end if;
  base := case when p_channel = 'WhatsApp' then case c.plan when 'plus' then 75 else 30 end
               else case c.plan when 'plus' then 20 else 0 end end;
  select monthly into extra from message_allowances where church_id = p_church and channel = p_channel;
  return greatest(base, coalesce(extra, 0));
end $$;

create or replace function public.message_period(p_church uuid)
returns date language sql stable security definer set search_path = public as $$
  select case when plan_status = 'trial' then date '2000-01-01' else date_trunc('month', now() at time zone 'UTC')::date end
  from churches where id = p_church
$$;

-- Every message passes through here just before it is sent. Counts it and answers 'ok', or why it can't go:
-- 'off' (the church switched the channel off), 'plan' (not included) or 'limit' (allowance used up).
-- p_units = 0 only checks the switch and the plan (a reply inside WhatsApp's 24-hour window).
create or replace function public.reserve_messages(p_church uuid, p_channel text, p_units integer)
returns text language plpgsql security definer set search_path = public as $$
declare
  allowance integer;
  period date;
  changed integer;
begin
  if p_units is null or p_units < 0 then raise exception 'Invalid message count'; end if;
  allowance := message_allowance(p_church, p_channel);
  if exists (select 1 from churches where id = p_church and message_channels -> p_channel = 'false'::jsonb) then return 'off'; end if;
  if allowance = 0 then return 'plan'; end if;
  if p_units = 0 then return 'ok'; end if;
  period := message_period(p_church);
  insert into message_usage (church_id, month, channel, used) values (p_church, period, p_channel, 0) on conflict do nothing;
  update message_usage set used = used + p_units
    where church_id = p_church and month = period and channel = p_channel and (allowance is null or used + p_units <= allowance);
  get diagnostics changed = row_count;
  return case when changed = 1 then 'ok' else 'limit' end;
end $$;

-- Gives a message back when the provider definitely refused it.
create or replace function public.release_messages(p_church uuid, p_channel text, p_units integer)
returns void language sql security definer set search_path = public as $$
  update message_usage set used = greatest(0, used - greatest(p_units, 0))
  where church_id = p_church and channel = p_channel and month = message_period(p_church)
$$;

revoke all on function public.message_allowance(uuid, text), public.message_period(uuid), public.reserve_messages(uuid, text, integer), public.release_messages(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.message_allowance(uuid, text), public.message_period(uuid), public.reserve_messages(uuid, text, integer), public.release_messages(uuid, text, integer) to service_role;
