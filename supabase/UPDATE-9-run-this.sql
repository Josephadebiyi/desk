-- UPDATE 9 — Branded WhatsApp (each church can connect its own WhatsApp number).
-- Run in Supabase → SQL Editor after UPDATE-8. Safe to run more than once.

-- Branded WhatsApp: a church connects its own WhatsApp Business number (Meta Embedded Signup).
-- Messages then go out from the church's own number and name, Meta bills the church directly,
-- and ZionDesk's WhatsApp allowance doesn't apply. One number per church. Server only.

create table if not exists public.church_whatsapp (
  church_id uuid primary key references public.churches(id) on delete cascade,
  waba_id text not null,
  phone_number_id text not null unique,
  display_phone text not null default '',
  verified_name text not null default '',
  -- The business token from Meta, encrypted by the server (AES-256-GCM). Never sent to the browser.
  token text not null,
  -- Our message template in the church's WhatsApp account: 'PENDING' until Meta approves it, then 'APPROVED'.
  -- Until then, messages to people who haven't written in 24 hours go out the usual ZionDesk way.
  template_status text not null default 'PENDING',
  connected_by uuid,
  connected_at timestamptz not null default now()
);

alter table public.church_whatsapp enable row level security;
revoke all on public.church_whatsapp from anon, authenticated;
grant all on public.church_whatsapp to service_role;
