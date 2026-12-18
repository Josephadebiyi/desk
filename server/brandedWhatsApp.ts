/**
 * Branded WhatsApp — a church sends from its own WhatsApp Business number.
 *
 * The church clicks "Connect WhatsApp" in Settings → Messaging, finishes Meta's Embedded Signup window
 * (Facebook login → business → phone number + code → payment method), and the browser hands us a one-time code
 * plus the WhatsApp account and phone number ids. We swap the code for a business token, register the number,
 * subscribe ZionDesk's Meta app to its webhooks and create our message template in the church's account.
 *
 * Meta bills the church for these messages, so ZionDesk's WhatsApp allowance doesn't apply.
 * Setup (once, by ZionDesk): a Meta app approved as a Tech Provider; META_APP_ID, META_APP_SECRET,
 * META_ES_CONFIG_ID and BRANDED_WHATSAPP_KEY on the server; the app's webhook pointed at /api/whatsapp/webhook.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto'
import { db, HttpError } from './db'
import { configured, env } from './env'
import { WhatsAppError } from './whatsapp'

const GRAPH = 'https://graph.facebook.com/v21.0'
export const BRANDED_TEMPLATE = 'ziondesk_church_message'
const TEMPLATE_LANGS: { code: string; app: string; head: (church: string) => string; foot: string }[] = [
  { code: 'en', app: 'en', head: (c) => `A message from ${c}:`, foot: 'Reply here to talk with us.' },
  { code: 'es', app: 'es', head: (c) => `Un mensaje de ${c}:`, foot: 'Responde aquí para hablar con nosotros.' },
  { code: 'fr', app: 'fr', head: (c) => `Un message de ${c} :`, foot: 'Répondez ici pour nous parler.' },
  { code: 'de', app: 'de', head: (c) => `Eine Nachricht von ${c}:`, foot: 'Antworte hier, um mit uns zu sprechen.' },
  { code: 'pt_PT', app: 'pt', head: (c) => `Uma mensagem de ${c}:`, foot: 'Responda aqui para falar connosco.' },
]
const LANG_CODE: Record<string, string> = Object.fromEntries(TEMPLATE_LANGS.map((l) => [l.app, l.code]))

/* ── Token encryption (AES-256-GCM). The key comes from BRANDED_WHATSAPP_KEY (or, failing that, the service key). ── */
const key = () => createHash('sha256').update(`branded-wa:${env.brandedWaKey || env.supabaseServiceKey}`).digest()
function seal(text: string) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key(), iv)
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()])
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join(':')
}
function open(sealed: string) {
  const [v, iv, tag, body] = sealed.split(':')
  if (v !== 'v1') throw new Error('Unknown token format')
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'))
  d.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8')
}

async function graph<T>(path: string, token: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${GRAPH}/${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number; error_user_msg?: string } }
  if (!res.ok) throw new WhatsAppError(data.error?.error_user_msg ?? data.error?.message ?? `Meta ${res.status}`, data.error?.code)
  return data
}

export interface Branded {
  churchId: string
  wabaId: string
  phoneNumberId: string
  displayPhone: string
  verifiedName: string
  templateStatus: string
  token: string
}

const cache = new Map<string, { at: number; value: Branded | null }>()
/** The church's connected number, or null. Cached for a minute (sending loops call this per message). */
export async function brandedOf(churchId: string): Promise<Branded | null> {
  const hit = cache.get(churchId)
  if (hit && Date.now() - hit.at < 60_000) return hit.value
  const { data, error } = await db().from('church_whatsapp').select('*').eq('church_id', churchId).maybeSingle()
  // Table missing (UPDATE-9 not run yet) → behave as "not connected".
  let value: Branded | null = null
  if (!error && data && typeof data.token === 'string' && data.phone_number_id && data.waba_id) {
    try {
      value = { churchId, wabaId: data.waba_id, phoneNumberId: data.phone_number_id, displayPhone: data.display_phone ?? '', verifiedName: data.verified_name ?? '', templateStatus: data.template_status ?? 'PENDING', token: open(data.token) }
    } catch {
      // Token can't be read (key changed): treat as not connected; the church reconnects.
      console.error('[branded-wa] could not read the saved token for a church — ask it to reconnect')
    }
  }
  cache.set(churchId, { at: Date.now(), value })
  return value
}
const forget = (churchId: string) => cache.delete(churchId)

/** Which church a webhook from Meta belongs to (by the receiving phone number id). */
export async function churchForPhoneNumberId(phoneNumberId: string | undefined): Promise<string | null> {
  if (!phoneNumberId) return null
  const { data } = await db().from('church_whatsapp').select('church_id').eq('phone_number_id', phoneNumberId).maybeSingle()
  return data?.church_id ?? null
}

/** Finishes Embedded Signup for a church. */
export async function connectBranded(churchId: string, userId: string, p: { code: string; wabaId: string; phoneNumberId: string }) {
  if (!configured.brandedWhatsapp) throw new HttpError(503, 'Branded WhatsApp is not switched on for ZionDesk yet.')
  if (!/^\d{5,25}$/.test(p.wabaId) || !/^\d{5,25}$/.test(p.phoneNumberId) || !p.code) throw new HttpError(400, 'Meta did not send the WhatsApp details. Please try connecting again.')
  const { data: taken } = await db().from('church_whatsapp').select('church_id').eq('phone_number_id', p.phoneNumberId).maybeSingle()
  if (taken && taken.church_id !== churchId) throw new HttpError(409, 'This WhatsApp number is already connected to another church on ZionDesk.')

  // 1. One-time code → business token.
  const q = new URLSearchParams({ client_id: env.metaAppId, client_secret: env.metaAppSecret, code: p.code })
  const tokenRes = await fetch(`${GRAPH}/oauth/access_token?${q}`)
  const tokenData = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } }
  if (!tokenRes.ok || !tokenData.access_token) throw new HttpError(502, `Meta refused the connection: ${tokenData.error?.message ?? tokenRes.status}`)
  const token = tokenData.access_token

  // 2. Webhooks for this WhatsApp account come to ZionDesk (replies → Inbox, delivery receipts).
  await graph(`${p.wabaId}/subscribed_apps`, token, { method: 'POST' })
  // 3. Register the number for Cloud API (a fresh two-step PIN; already-registered numbers answer with an error we can ignore).
  await graph(`${p.phoneNumberId}/register`, token, { method: 'POST', body: { messaging_product: 'whatsapp', pin: String(randomInt(100000, 999999)) } }).catch((e: unknown) => {
    if (!(e instanceof WhatsAppError)) throw e
    console.warn('[branded-wa] register:', e.message)
  })
  const phone = await graph<{ display_phone_number?: string; verified_name?: string }>(`${p.phoneNumberId}?fields=display_phone_number,verified_name`, token)

  const { data: church } = await db().from('churches').select('name').eq('id', churchId).single()
  const row = {
    church_id: churchId,
    waba_id: p.wabaId,
    phone_number_id: p.phoneNumberId,
    display_phone: phone.display_phone_number ?? '',
    verified_name: phone.verified_name ?? church?.name ?? '',
    token: seal(token),
    template_status: 'PENDING',
    connected_by: userId,
    connected_at: new Date().toISOString(),
  }
  const { error } = await db().from('church_whatsapp').upsert(row, { onConflict: 'church_id' })
  if (error) throw new HttpError(503, error.code === '42P01' ? 'Branded WhatsApp needs the latest database update (supabase/UPDATE-9-run-this.sql).' : 'Could not save the WhatsApp connection.')
  forget(churchId)
  // 4. Our template, in every language, in the church's own WhatsApp account (Meta reviews it, usually within minutes).
  await createTemplates(p.wabaId, token, church?.name || phone.verified_name || 'your church')
  return statusOf(churchId)
}

async function createTemplates(wabaId: string, token: string, churchName: string) {
  const name = churchName.slice(0, 60)
  for (const l of TEMPLATE_LANGS) {
    await graph(`${wabaId}/message_templates`, token, {
      method: 'POST',
      body: {
        name: BRANDED_TEMPLATE,
        language: l.code,
        category: 'MARKETING',
        components: [{ type: 'BODY', text: `${l.head(name)}\n\n{{1}}\n\n${l.foot}`, example: { body_text: [['Sunday service starts at 10am. Bring a friend!']] } }],
      },
    }).catch((e: unknown) => {
      // "already exists" is fine (reconnecting); anything else is logged, and the status check shows it.
      if (e instanceof WhatsAppError) console.warn(`[branded-wa] template ${l.code}:`, e.message)
      else throw e
    })
  }
}

/** Asks Meta whether our template has been approved yet, and saves the answer. */
async function refreshTemplate(b: Branded): Promise<string> {
  if (b.templateStatus === 'APPROVED') return b.templateStatus
  const r = await graph<{ data?: { name: string; language: string; status: string }[] }>(`${b.wabaId}/message_templates?name=${BRANDED_TEMPLATE}&fields=name,language,status`, b.token).catch(() => ({ data: [] }))
  const ours = (r.data ?? []).filter((t) => t.name === BRANDED_TEMPLATE)
  const status = ours.some((t) => t.status === 'APPROVED') ? 'APPROVED' : ours.some((t) => t.status === 'REJECTED') ? 'REJECTED' : 'PENDING'
  if (status !== b.templateStatus) {
    await db().from('church_whatsapp').update({ template_status: status }).eq('church_id', b.churchId)
    forget(b.churchId)
  }
  return status
}

/** What Settings → Messaging shows. */
export async function statusOf(churchId: string) {
  const b = await brandedOf(churchId)
  const setup = configured.brandedWhatsapp ? { appId: env.metaAppId, configId: env.metaConfigId } : null
  if (!b) return { available: Boolean(setup), setup, connected: false as const }
  const templateStatus = await refreshTemplate(b)
  return { available: Boolean(setup), setup, connected: true as const, phone: b.displayPhone, name: b.verifiedName, templateStatus, ready: templateStatus === 'APPROVED' }
}

/** For tests only. */
export const _sealForTests = (text: string) => seal(text)

export async function disconnectBranded(churchId: string) {
  const b = await brandedOf(churchId)
  if (b) await graph(`${b.wabaId}/subscribed_apps`, b.token, { method: 'DELETE' }).catch(() => undefined)
  await db().from('church_whatsapp').delete().eq('church_id', churchId)
  forget(churchId)
}

/**
 * Sends from the church's own number. Inside the 24-hour window (freeform) as plain text; otherwise with our
 * approved template. Returns null when the template isn't approved yet, so the caller can use ZionDesk's number.
 */
export async function sendBranded(b: Branded, to: string, text: string, lang = 'en', opts: { freeform?: boolean } = {}): Promise<string | null | undefined> {
  const number = to.replace(/[^\d]/g, '')
  let body: unknown
  if (opts.freeform) body = { messaging_product: 'whatsapp', to: number, type: 'text', text: { body: text.slice(0, 4096), preview_url: true } }
  else {
    if (b.templateStatus !== 'APPROVED') return null
    const param = text.replace(/\s*\n+\s*/g, ' · ').replace(/ {4,}/g, ' ').slice(0, 1000)
    body = {
      messaging_product: 'whatsapp',
      to: number,
      type: 'template',
      template: { name: BRANDED_TEMPLATE, language: { code: LANG_CODE[lang] ?? 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: param }] }] },
    }
  }
  try {
    const r = await graph<{ messages?: { id: string }[] }>(`${b.phoneNumberId}/messages`, b.token, { method: 'POST', body })
    return r.messages?.[0]?.id
  } catch (e) {
    // 132001: this language of the template isn't approved (yet) — send the English one instead.
    if (!opts.freeform && e instanceof WhatsAppError && e.code === 132001 && LANG_CODE[lang] && lang !== 'en') return sendBranded(b, to, text, 'en', opts)
    throw e
  }
}
