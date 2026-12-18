-- UPDATE 8 — paid $1 trial + billing by location.
-- Run this in Supabase → SQL Editor AFTER UPDATE-7, BEFORE deploying the server.
-- Safe to run more than once.

-- Paid 7-day trial and billing by location.
-- 1. New churches start as 'pending': they pick a plan and pay 1 (USD/EUR/GBP/CAD/AUD) to start a 7-day trial.
--    Churches that exist today keep their status and dates.
-- 2. churches.billing_currency / billing_country: set once, from the church's location, at its first payment.
--    Australia → AUD, Canada → CAD, UK → GBP, euro countries → EUR, everyone else (all of Africa) → USD.
--    Left empty for churches already paying, so their running subscriptions keep renewing as they are.
-- 3. A trial payment is recorded in online_payments with kind 'trial'.

alter table churches add column if not exists billing_currency text;
alter table churches add column if not exists billing_country text;
alter table churches add column if not exists trial_paid_at timestamptz;

alter table churches drop constraint if exists churches_plan_status_check;
alter table churches add constraint churches_plan_status_check check (plan_status in ('pending', 'trial', 'active', 'past_due', 'cancelled', 'expired'));
alter table churches alter column plan_status set default 'pending';
alter table churches alter column trial_ends_at set default null;

alter table online_payments drop constraint if exists online_payments_kind_check;
alter table online_payments add constraint online_payments_kind_check check (kind in ('gift', 'subscription', 'design_request', 'trial'));

-- The app can't change billing columns itself (only the server can).
create or replace function protect_billing_columns() returns trigger language plpgsql as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') = 'authenticated' then
    new.id := old.id;
    new.plan := old.plan;
    new.plan_status := old.plan_status;
    new.plan_renews_at := old.plan_renews_at;
    new.trial_ends_at := old.trial_ends_at;
    new.trial_paid_at := old.trial_paid_at;
    new.billing_currency := old.billing_currency;
    new.billing_country := old.billing_country;
    new.flw_subaccount_id := old.flw_subaccount_id;
    new.flw_subscription_email := old.flw_subscription_email;
    new.payout_account := old.payout_account;
    new.google_meet_email := old.google_meet_email;
    new.welcome_sent_at := old.welcome_sent_at;
    new.signup_code := old.signup_code;
    new.followup_enabled := old.followup_enabled;
    new.paystack_customer_code := old.paystack_customer_code;
    new.paystack_subscription_code := old.paystack_subscription_code;
    new.paystack_email_token := old.paystack_email_token;
    new.stripe_customer_id := old.stripe_customer_id;
    new.stripe_subscription_id := old.stripe_subscription_id;
    new.parent_church_id := old.parent_church_id;
    new.parent_branch := old.parent_branch;
    new.created_at := old.created_at;
  end if;
  return new;
end $$;

-- A church that hasn't paid for its trial sends nothing.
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
  if c.plan_status in ('expired', 'pending') then return 0; end if;
  if c.plan_status = 'trial' then return 5; end if;
  if c.plan = 'max' or p_channel = 'Email' then return null; end if;
  base := case when p_channel = 'WhatsApp' then case c.plan when 'plus' then 75 else 30 end
               else case c.plan when 'plus' then 20 else 0 end end;
  select monthly into extra from message_allowances where church_id = p_church and channel = p_channel;
  return greatest(base, coalesce(extra, 0));
end $$;
