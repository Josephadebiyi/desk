/** Plan rules for messages: the app (src/lib/channels.ts) and the database (migration 0022) must agree. Run: npm run test:messages */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { channelStates, MESSAGE_CHANNELS, messageLimit } from '../src/lib/channels'

const sql = ['UPDATE-7-run-this.sql', 'UPDATE-10-run-this.sql'].map((f) => readFileSync(new URL(`../supabase/${f}`, import.meta.url), 'utf8')).join('\n')
const ids = { early: '00000000-0000-0000-0000-000000000001' }

async function database() {
  const pg = new PGlite()
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create type plan_id as enum ('essentials', 'plus', 'max');
    create table churches (id uuid primary key default gen_random_uuid(), plan plan_id not null default 'essentials', plan_status text not null default 'trial');
    create table events (id uuid primary key);
    create table sms_monthly_usage (church_id uuid references churches, month date, used integer, primary key (church_id, month));
    insert into churches values ('${ids.early}', 'essentials', 'active');
    insert into sms_monthly_usage values ('${ids.early}', date_trunc('month', now() at time zone 'UTC')::date, 4);`)
  await pg.exec(sql)
  await pg.exec(sql) // safe to run twice
  const church = async (plan: string, status = 'active') => (await pg.query<{ id: string }>('insert into churches (plan, plan_status) values ($1, $2) returning id', [plan, status])).rows[0].id
  const reserve = async (id: string, channel: string, n = 1) => (await pg.query<{ r: string }>('select reserve_messages($1, $2, $3) r', [id, channel, n])).rows[0].r
  return { pg, church, reserve }
}

test('database and app use the same limits', async () => {
  const { pg, church } = await database()
  for (const plan of ['essentials', 'plus', 'max'])
    for (const status of ['trial', 'active', 'past_due', 'cancelled', 'expired']) {
      const id = await church(plan, status)
      for (const channel of MESSAGE_CHANNELS) {
        const db = (await pg.query<{ a: number | null }>('select message_allowance($1, $2) a', [id, channel])).rows[0].a
        assert.equal(db, messageLimit(plan, status, channel), `${plan} ${status} ${channel}`)
      }
    }
})

test('allowances, switches, trial and refunds', async () => {
  const { pg, church, reserve } = await database()
  const basic = await church('essentials')
  assert.equal(await reserve(basic, 'SMS'), 'plan')
  assert.equal(await reserve(basic, 'Email', 5000), 'ok')
  assert.equal(await reserve(basic, 'WhatsApp', 51), 'limit')
  assert.equal(await reserve(basic, 'WhatsApp', 50), 'ok')
  assert.equal(await reserve(basic, 'WhatsApp'), 'limit')
  assert.equal(await reserve(basic, 'WhatsApp', 0), 'ok', 'a reply in an open chat is still allowed')
  await pg.query("select release_messages($1, 'WhatsApp', 1)", [basic])
  assert.equal(await reserve(basic, 'WhatsApp'), 'ok')

  const max = await church('max')
  for (const c of MESSAGE_CHANNELS) assert.equal(await reserve(max, c, 100000), 'ok')
  await pg.query(`update churches set message_channels = '{"SMS": false}' where id = $1`, [max])
  assert.equal(await reserve(max, 'SMS'), 'off')
  assert.equal(await reserve(max, 'WhatsApp'), 'ok')

  const trial = await church('max', 'trial')
  for (const c of MESSAGE_CHANNELS) {
    assert.equal(await reserve(trial, c, 5), 'ok')
    assert.equal(await reserve(trial, c), 'limit')
  }
  await pg.query("update churches set plan_status = 'active' where id = $1", [trial])
  assert.equal(await reserve(trial, 'SMS', 500), 'ok', 'paying opens the plan straight away')
})

test('only churches created after the update get the guided setup', async () => {
  const { pg, church } = await database()
  const fresh = await church('plus', 'trial')
  const rows = (await pg.query<{ id: string; setup: unknown }>('select id, setup from churches')).rows
  assert.deepEqual(rows.find((r) => r.id === ids.early)!.setup, { done: true })
  assert.equal(rows.find((r) => r.id === fresh)!.setup, null)
})

test('churches already on Essentials keep 10 texts, with this month’s use carried over', async () => {
  const { reserve } = await database()
  assert.equal(await reserve(ids.early, 'SMS', 7), 'limit')
  assert.equal(await reserve(ids.early, 'SMS', 6), 'ok')
})

test('channel states for the dashboard', () => {
  const s = (p: Parameters<typeof channelStates>[0]) => Object.fromEntries(channelStates(p).map((c) => [c.id, c.open]))
  assert.deepEqual(s({ plan: 'essentials', status: 'active' }), { WhatsApp: true, Email: true, SMS: false })
  assert.deepEqual(s({ plan: 'max', status: 'active', switches: { WhatsApp: false } }), { WhatsApp: false, Email: true, SMS: true })
})
