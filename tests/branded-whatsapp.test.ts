/** Branded WhatsApp: a church's own number sends its WhatsApp messages, outside ZionDesk's allowance. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
process.env.SUPABASE_URL = 'https://example.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key'
process.env.WHATSAPP_TOKEN = 'zion-token'
process.env.WHATSAPP_PHONE_NUMBER_ID = 'zion-number'
process.env.WHATSAPP_TEMPLATE = 'church_message'
const { env } = await import('../server/env')
const { admin } = await import('../server/db')
const { sendChat } = await import('../server/messaging')
const { _sealForTests } = await import('../server/brandedWhatsApp')

test('database table is server-only and one number belongs to one church', async () => {
  const pg = new PGlite()
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create table churches (id uuid primary key default gen_random_uuid());`)
  const sql = readFileSync(new URL('../supabase/UPDATE-9-run-this.sql', import.meta.url), 'utf8')
  await pg.exec(sql)
  await pg.exec(sql) // safe to run twice
  const [a, b] = (await pg.query<{ id: string }>('insert into churches values (default), (default) returning id')).rows
  await pg.query("insert into church_whatsapp (church_id, waba_id, phone_number_id, token) values ($1, '1', '111', 'x')", [a.id])
  await assert.rejects(pg.query("insert into church_whatsapp (church_id, waba_id, phone_number_id, token) values ($1, '2', '111', 'y')", [b.id]))
  const grants = await pg.query<{ grantee: string }>("select grantee from information_schema.role_table_grants where table_name = 'church_whatsapp'")
  assert.ok(!grants.rows.some((g) => g.grantee === 'anon' || g.grantee === 'authenticated'))
})

test('sends from the church’s own number, uncounted; falls back while the template is in review', async () => {
  const units: number[] = []
  const originalRpc = admin!.rpc
  admin!.rpc = (async (_fn: string, args: { p_units: number }) => {
    units.push(args.p_units)
    return { data: 'ok', error: null }
  }) as unknown as typeof admin.rpc
  const original = { ...env }
  Object.assign(env, { waToken: 'zion-token', waPhoneId: 'zion-number', waTemplate: 'church_message' })
  const rows: Record<string, unknown> = {
    'church-approved': { church_id: 'church-approved', waba_id: '900', phone_number_id: '777', display_phone: '+234 800', verified_name: 'Grace', template_status: 'APPROVED', token: _sealForTests('church-token') },
    'church-pending': { church_id: 'church-pending', waba_id: '901', phone_number_id: '778', display_phone: '+234 801', verified_name: 'Hope', template_status: 'PENDING', token: _sealForTests('church-token-2') },
  }
  const sent: { url: string; auth: string; body: Record<string, unknown> }[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url, init) => {
    const u = String(url)
    if (u.includes('example.supabase.co')) {
      const id = decodeURIComponent(u).match(/church_id=eq\.([\w-]+)/)?.[1] ?? ''
      return new Response(rows[id] ? JSON.stringify(rows[id]) : '', { status: rows[id] ? 200 : 406, headers: { 'Content-Type': 'application/json' } })
    }
    sent.push({ url: u, auth: String((init?.headers as Record<string, string>)?.Authorization), body: JSON.parse(String(init?.body)) })
    return new Response(JSON.stringify({ messages: [{ id: 'wamid-x' }] }), { status: 200 })
  }) as typeof fetch
  try {
    assert.equal(await sendChat('WhatsApp', '+2348031234567', 'Service at 10', { church: { id: 'church-approved' }, lang: 'fr' }), 'wamid-x')
    assert.match(sent[0].url, /\/777\/messages$/)
    assert.equal(sent[0].auth, 'Bearer church-token')
    assert.deepEqual((sent[0].body.template as { name: string; language: { code: string } }).name, 'ziondesk_church_message')
    assert.equal((sent[0].body.template as { language: { code: string } }).language.code, 'fr')
    assert.deepEqual(units, [0], 'not counted against ZionDesk’s allowance')

    units.length = 0
    await sendChat('WhatsApp', '+2348031234567', 'Thanks!', { church: { id: 'church-pending' }, freeform: true })
    assert.match(sent[1].url, /\/778\/messages$/, 'replies in an open chat use the church’s number at once')

    units.length = 0
    await sendChat('WhatsApp', '+2348031234567', 'Service at 10', { church: { id: 'church-pending' } })
    assert.match(sent[2].url, /\/zion-number\/messages$/, 'template still in review → ZionDesk’s number')
    assert.deepEqual(units, [0, 1], 'and then it counts as usual')
  } finally {
    globalThis.fetch = originalFetch
    admin!.rpc = originalRpc
    Object.assign(env, original)
  }
})
