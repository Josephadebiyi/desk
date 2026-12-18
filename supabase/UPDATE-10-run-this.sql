-- UPDATE 10 — more WhatsApp a month: Essentials 50, Ministry Plus 150, Ministry Max unlimited.
-- Run in Supabase → SQL Editor (after UPDATE-8). Safe to run more than once.

-- WhatsApp a month: Essentials 50 (was 30), Ministry Plus 150 (was 75), Ministry Max unlimited.
-- Same numbers as src/lib/channels.ts — change both together.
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
  base := case when p_channel = 'WhatsApp' then case c.plan when 'plus' then 150 else 50 end
               else case c.plan when 'plus' then 20 else 0 end end;
  select monthly into extra from message_allowances where church_id = p_church and channel = p_channel;
  return greatest(base, coalesce(extra, 0));
end $$;
