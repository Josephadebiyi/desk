/** Paid trial + billing by location. Run: npm run test:messages */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { MESSAGE_CHANNELS, messageLimit } from '../src/lib/channels'
import { billingCurrencyForRegion, isAfricanRegion, PLAN_PRICES, TRIAL_FEE } from '../src/lib/currency'

const read = (f: string) => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')

async function database() {
  const pg = new PGlite()
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create type plan_id as enum ('essentials', 'plus', 'max');
    create table churches (id uuid primary key default gen_random_uuid(), plan plan_id not null default 'essentials',
      plan_status text not null default 'trial' constraint churches_plan_status_check check (plan_status in ('trial','active','past_due','cancelled','expired')),
      trial_ends_at timestamptz default now() + interval '7 days');
    create table events (id uuid primary key);
    create table sms_monthly_usage (church_id uuid references churches, month date, used integer, primary key (church_id, month));
    create table online_payments (id uuid primary key default gen_random_uuid(), kind text constraint online_payments_kind_check check (kind in ('gift','subscription','design_request')));
    insert into churches (plan, plan_status) values ('plus', 'active');`)
  await pg.exec(read('UPDATE-7-run-this.sql'))
  await pg.exec(read('UPDATE-8-run-this.sql'))
  await pg.exec(read('UPDATE-8-run-this.sql')) // safe to run twice
  return pg
}

test('new churches wait for the trial payment; existing ones are untouched', async () => {
  const pg = await database()
  const old = (await pg.query<{ plan_status: string }>('select plan_status from churches')).rows[0]
  assert.equal(old.plan_status, 'active')
  const fresh = (await pg.query<{ id: string; plan_status: string; trial_ends_at: string | null }>('insert into churches default values returning id, plan_status, trial_ends_at')).rows[0]
  assert.equal(fresh.plan_status, 'pending')
  assert.equal(fresh.trial_ends_at, null)
  for (const c of MESSAGE_CHANNELS) {
    const a = (await pg.query<{ a: number | null }>('select message_allowance($1, $2) a', [fresh.id, c])).rows[0].a
    assert.equal(a, 0)
    assert.equal(messageLimit('essentials', 'pending', c), 0)
    assert.notEqual((await pg.query<{ r: string }>('select reserve_messages($1, $2, 1) r', [fresh.id, c])).rows[0].r, 'ok', 'nothing is sent before the trial is paid')
  }
  await pg.query("insert into online_payments (kind) values ('trial')")
  await assert.rejects(pg.query("update churches set plan_status = 'free'"))
})

test('billing currency follows location; all of Africa pays in USD', () => {
  const cases: [string, string][] = [['AU', 'AUD'], ['CA', 'CAD'], ['GB', 'GBP'], ['MT', 'EUR'], ['ES', 'EUR'], ['DE', 'EUR'], ['US', 'USD'], ['NG', 'USD'], ['GH', 'USD'], ['KE', 'USD'], ['ZA', 'USD'], ['', 'USD']]
  for (const [region, cur] of cases) assert.equal(billingCurrencyForRegion(region), cur, region)
  assert.ok(isAfricanRegion('NG') && isAfricanRegion('ke') && !isAfricanRegion('MT'))
  assert.equal(TRIAL_FEE, 1)
  for (const c of ['USD', 'EUR', 'GBP', 'CAD', 'AUD'] as const) for (const p of ['essentials', 'plus', 'max'] as const) assert.ok(PLAN_PRICES[c][p] > TRIAL_FEE)
})
