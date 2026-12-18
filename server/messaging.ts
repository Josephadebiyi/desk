/**
 * Sends a campaign to each recipient in their own communication language.
 * Email → Resend. WhatsApp → Meta Cloud API (or Twilio). SMS → Twilio. Unconfigured channels stay "queued".
 */
import enTpl from '../src/i18n/locales/en/tpl'
import esTpl from '../src/i18n/locales/es/tpl'
import frTpl from '../src/i18n/locales/fr/tpl'
import deTpl from '../src/i18n/locales/de/tpl'
import ptTpl from '../src/i18n/locales/pt/tpl'
import { asEmailLang, type EmailLang } from '../src/emails/strings'
import { db, HttpError } from './db'
import { configured, env } from './env'
import { compose, sendEmails } from './mail'
import { brandedOf, sendBranded } from './brandedWhatsApp'
import { sendWhatsApp, WhatsAppError } from './whatsapp'
import { withChurchName } from '../src/emails/sender'
import { logOutbound } from './inbox'
import { defaultSmsSender, validSmsSender } from '../src/lib/smsSender'
import { assertCanSend, QuotaError, releaseMessages, reserveMessages } from './messageQuota'
import { smsSegments } from '../src/lib/smsUsage'
import { closingPrayers, withPrayer } from './prayers'

/** The church's SMS sender name: its saved choice, else one made from its name. */
export const smsSenderOf = (c: { name?: string | null; sms_sender?: string | null } | null) =>
  c?.sms_sender && validSmsSender(c.sms_sender) ? c.sms_sender : c?.name ? defaultSmsSender(c.name) : null

const TPL: Record<EmailLang, Record<string, string>> = { en: enTpl, es: esTpl, fr: frTpl, de: deTpl, pt: ptTpl }
const LOCALE: Record<EmailLang, string> = { en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', pt: 'pt-PT' }

export interface Audience {
  type: 'all' | 'stage' | 'department' | 'branch'
  value: string
}

interface MemberRow {
  id: string
  full_name: string
  phone: string
  whatsapp: string
  email: string
  stage: string
  department: string
  branch: string
  membership_status: string
  language: string
}

export async function audienceMembers(churchId: string, a: Audience): Promise<MemberRow[]> {
  let q = db().from('members').select('id, full_name, phone, whatsapp, email, stage, department, branch, membership_status, language').eq('church_id', churchId).neq('membership_status', 'Transferred')
  if (a.type === 'stage') q = q.eq('stage', a.value)
  if (a.type === 'department') q = q.eq('department', a.value)
  if (a.type === 'branch') q = q.eq('branch', a.value)
  const { data, error } = await q.limit(20000)
  if (error) throw error
  return (data ?? []) as MemberRow[]
}

/** Template text for a language (church overrides first), with dates/times in that language. */
export function personalize(raw: string, lang: EmailLang, vars: Record<string, string>, firstName: string, church: string) {
  const v: Record<string, string> = { ...vars }
  if (v.isoDate) v.date = new Date(v.isoDate + 'T00:00:00').toLocaleDateString(LOCALE[lang], { weekday: 'long', month: 'short', day: 'numeric' })
  if (v.isoTime) {
    const [h, m] = v.isoTime.split(':').map(Number)
    v.time = new Date(2000, 0, 1, h, m).toLocaleTimeString(LOCALE[lang], { hour: 'numeric', minute: '2-digit' })
  }
  v.first_name = firstName
  v.church = church
  return raw.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m)
}

/** Plain-language reasons for Twilio / WhatsApp error codes churches are likely to hit. */
const TWILIO_ERRORS: Record<string, string> = {
  '20003': 'Twilio refused the account: it is suspended, closed or the keys are wrong. Log in at twilio.com/console, check the account status and billing (a trial that ended, or a zero balance, does this), then update TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN on Render if they changed.',
  '20005': 'The Twilio account is suspended. Check the account status and billing at twilio.com/console.',
  '21656': 'The WhatsApp template in TWILIO_WHATSAPP_CONTENT_SID doesn’t match: it must be a Text or Quick Reply template with exactly one variable, {{1}} (see /api/health → whatsappTemplateCheck).',
  '63016': 'WhatsApp only allows free text within 24 hours of the member messaging you. Outside that window an approved WhatsApp template is needed (TWILIO_WHATSAPP_CONTENT_SID).',
  '63015': 'The Twilio WhatsApp sandbox only delivers to phones that first sent the sandbox "join" code.',
  '63003': 'This number is not on WhatsApp.',
  '63024': 'This number is not on WhatsApp.',
  '21211': 'The phone number is not valid. Save it with the country code, e.g. +234…',
  '21614': 'This number cannot receive SMS.',
  '21408': 'Sending to this country is not enabled in the Twilio account (Messaging → Geo permissions).',
  '21610': 'This person has replied STOP and opted out of messages.',
  '63032': 'WhatsApp (Meta) won’t deliver marketing templates to this number — it may be in Meta’s marketing experiment, or the person turned off marketing messages from you. Try a Utility template, or ask them to message you first.',
  '63049': 'WhatsApp (Meta) chose not to deliver this message. This happens with marketing-style messages to people who rarely interact.',
  '63007': 'The WhatsApp sender number is not set up on Twilio (check TWILIO_WHATSAPP_FROM).',
  '63112': 'The WhatsApp Business account behind the sender is disabled or not approved yet.',
  '63018': 'Too many WhatsApp messages too quickly. Try again later.',
  '30003': 'The phone is switched off or unreachable.',
  '30005': 'Unknown number: it may not exist.',
  '30006': 'This number can’t receive messages (e.g. a landline).',
  '30007': 'The carrier filtered this message as spam.',
  '30008': 'Delivery failed for an unknown reason on the carrier side.',
}
export const twilioReason = (code: string | number | undefined, fallback = '') => (code ? TWILIO_ERRORS[String(code)] ?? `Twilio error ${code}${fallback ? `: ${fallback}` : ''}` : fallback)

/** Twilio errors that mean "this sender name can't be used for this number" — resend from the shared sender. */
const SENDER_NAME_REFUSED = new Set([21212, 21612, 21606, 21659, 21660, 21661])
/** Countries where an unregistered sender name fails or is filtered (US/Canada: not allowed; Nigeria: needs registration). */
const NO_SENDER_NAME = (process.env.SMS_NAME_SKIP ?? '+1,+234').split(',').map((x) => x.trim()).filter(Boolean)

/** Twilio errors about the account itself (not one number): sending more messages can't work until it's fixed. */
export const TWILIO_ACCOUNT_ERRORS = new Set([20003, 20005, 20008, 20403, 21608, 30002])
export class TwilioError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message)
  }
}

/**
 * Sends one WhatsApp or SMS for a church. Every chat message goes through here: the church's plan, its on/off
 * switches and its allowance are checked and counted first (messageQuota.ts), then the provider is called.
 * `freeform`: a reply inside WhatsApp's 24-hour window — it needs no template and doesn't use the allowance.
 */
export async function sendChat(
  channel: 'SMS' | 'WhatsApp',
  to: string,
  body: string,
  opts: { church: { id: string; name?: string | null; sms_sender?: string | null }; lang?: string; freeform?: boolean },
): Promise<string | undefined> {
  if (!/^\+\d{8,15}$/.test(to)) throw new Error(TWILIO_ERRORS['21211'])
  // Branded WhatsApp: the church's own number, billed to the church by Meta — not counted against ZionDesk's
  // allowance (the switch and the plan status still apply). Falls through to ZionDesk's number while the church's
  // template is waiting for Meta's approval.
  if (channel === 'WhatsApp') {
    const own = await brandedOf(opts.church.id)
    if (own) {
      await reserveMessages(opts.church.id, channel, 0)
      const id = await sendBranded(own, to, body, opts.lang, { freeform: opts.freeform })
      if (id !== null) return id
    }
  }
  const units = channel === 'SMS' ? smsSegments(body) : opts.freeform ? 0 : 1
  await reserveMessages(opts.church.id, channel, units)
  try {
    return channel === 'WhatsApp' && configured.whatsappCloud
      ? await sendWhatsApp(to, body, opts.lang, { freeform: opts.freeform })
      : await twilio(channel, to, body, { freeform: opts.freeform, sender: channel === 'SMS' ? smsSenderOf(opts.church) : null })
  } catch (e) {
    // The provider answered "no": nothing was sent, so the church gets the message back.
    if (units && (e instanceof TwilioError || e instanceof WhatsAppError)) await releaseMessages(opts.church.id, channel, units)
    throw e
  }
}

/**
 * The bare Twilio call, without the plan and allowance checks: use sendChat for messages to members.
 * `sender`: SMS only — the church's own sender name (e.g. "GraceChapel"); falls back to ZionDesk's shared sender
 * where names aren't accepted.
 */
export async function twilio(channel: 'SMS' | 'WhatsApp', to: string, body: string, opts: { freeform?: boolean; sender?: string | null } = {}): Promise<string | undefined> {
  if (!/^\+\d{8,15}$/.test(to)) throw new Error(TWILIO_ERRORS['21211'])
  if (channel === 'SMS' && opts.sender && !NO_SENDER_NAME.some((p) => to.startsWith(p))) {
    try {
      return await twilioPost({ From: opts.sender, To: to, Body: body })
    } catch (e) {
      if (!(e instanceof TwilioError && e.code && SENDER_NAME_REFUSED.has(e.code))) throw e
      console.warn(`[sms] sender name "${opts.sender}" refused for ${to.slice(0, 4)}… (${e.code}) — using the shared sender`)
    }
  }
  const from = channel === 'SMS' ? env.twilioSmsFrom : env.twilioWhatsappFrom
  return twilioPost(
      channel === 'SMS' && env.twilioMessagingService
        ? { MessagingServiceSid: env.twilioMessagingService, To: to, Body: body }
        : channel === 'WhatsApp' && env.twilioWhatsappContentSid && !opts.freeform
          ? {
              From: `whatsapp:${from.replace(/^whatsapp:/, '')}`,
              To: `whatsapp:${to}`,
              ContentSid: env.twilioWhatsappContentSid,
              // WhatsApp template variables can't contain new lines or long runs of spaces.
              ContentVariables: JSON.stringify({ 1: body.replace(/\s*\n+\s*/g, ' · ').replace(/ {4,}/g, ' ').slice(0, 900) }),
            }
          : { From: channel === 'WhatsApp' ? `whatsapp:${from.replace(/^whatsapp:/, '')}` : from, To: channel === 'WhatsApp' ? `whatsapp:${to}` : to, Body: body },
  )
}

async function twilioPost(params: Record<string, string>) {
  // Twilio reports the final delivery result (delivered / failed + reason) to this webhook.
  const callback: Record<string, string> = env.apiUrl.startsWith('https://') ? { StatusCallback: `${env.apiUrl}/api/twilio/status` } : {}
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.twilioSid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${env.twilioSid}:${env.twilioToken}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...callback, ...params }),
  })
  const data = (await res.json().catch(() => ({}))) as { sid?: string; message?: string; code?: number }
  if (!res.ok) throw new TwilioError(twilioReason(data.code, data.message ?? `Twilio ${res.status}`), data.code)
  return data.sid
}

/** "+234 803…", "00234…" → "+234803…". Numbers without a country code are left as they are (and rejected with a clear reason). */
export const phoneOf = (s: string) => {
  const p = s.replace(/[^\d+]/g, '')
  return p.startsWith('00') ? '+' + p.slice(2) : p
}

/**
 * Claims one-off deliveries before anything is sent (birthdays, event reminders). Each row carries a dedupe_key;
 * rows whose key is already taken are skipped. Returns only the rows this call claimed — send to those alone,
 * then settle each with settleDelivery.
 */
export async function claimDeliveries(rows: (Record<string, unknown> & { dedupe_key: string })[]) {
  if (!rows.length) return [] as { id: string; dedupe_key: string }[]
  const { data, error } = await db().from('deliveries').upsert(rows.map((r) => ({ status: 'sending', ...r })), { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('id, dedupe_key')
  if (error) throw new Error(`Could not claim deliveries: ${error.message}`)
  return (data ?? []) as { id: string; dedupe_key: string }[]
}
/** Final state of a claimed delivery. provider_id = the provider's message id, so delivery reports can update it. */
export async function settleDelivery(id: string, p: { status: 'sent' | 'failed'; providerId?: string | null; error?: string | null; body?: string | null }) {
  await db().from('deliveries').update({ status: p.status, provider_id: p.providerId ?? null, error: p.error ?? null, ...(p.body !== undefined ? { body: p.body } : {}) }).eq('id', id)
}

/** Twilio's delivery report: final status for a message we sent. */
export async function recordDeliveryStatus(sid: string, status: string, errorCode?: string) {
  const final = status === 'delivered' || status === 'read' ? 'delivered' : status === 'failed' || status === 'undelivered' ? 'failed' : null
  if (!sid || !final) return
  console.log(`[delivery] ${sid} ${status}${errorCode ? ` code=${errorCode}` : ''}`)
  const { data: rows } = await db()
    .from('deliveries')
    .update({ status: final, error: final === 'failed' ? twilioReason(errorCode, status) : null })
    .eq('provider_id', sid)
    .select('campaign_id')
  const campaignId = rows?.[0]?.campaign_id
  if (!campaignId) return
  const { data: all } = await db().from('deliveries').select('status').eq('campaign_id', campaignId)
  const ok = (all ?? []).some((r) => r.status === 'sent' || r.status === 'delivered')
  await db().from('campaigns').update({ status: ok ? 'Sent' : 'Failed' }).eq('id', campaignId)
}

export async function sendCampaign(campaignId: string, byName: string) {
  const { data: c, error } = await db().from('campaigns').select('*').eq('id', campaignId).single()
  if (error || !c) throw new Error('Campaign not found')
  const { data: church } = await db().from('churches').select('*').eq('id', c.church_id).single()
  const { data: overrides } = await db().from('message_templates').select('key, lang, text').eq('church_id', c.church_id)
  const churchName = church?.name ?? ''
  const channel = c.channel as 'SMS' | 'WhatsApp' | 'Email'
  const all = await audienceMembers(c.church_id, c.audience as Audience)
  const recipients = all.filter((m) => (channel === 'Email' ? m.email : channel === 'WhatsApp' ? m.whatsapp || m.phone : m.phone))

  // Claim it: only one send per message, even if the button is pressed twice or the scheduler runs at the same time.
  const { data: claimed } = await db().from('campaigns').update({ status: 'Sending' }).eq('id', campaignId).in('status', ['Queued', 'Scheduled', 'Failed']).select('id')
  if (!claimed?.length) throw new HttpError(409, c.status === 'Sent' ? 'This message was already sent.' : 'This message is already being sent.')

  const rawFor = (lang: EmailLang) =>
    c.template ? (overrides ?? []).find((o) => o.key === c.template && o.lang === lang)?.text ?? TPL[lang][c.template] ?? c.body : c.body
  // A short closing prayer on every message (Settings → Ask Ellen → prayers), one per language, unless it already has one.
  const wantsPrayer = (church?.ai_settings as { prayerInMessages?: boolean } | null)?.prayerInMessages !== false
  const langs = [...new Set(recipients.map((m) => asEmailLang(m.language)))]
  const prayers = wantsPrayer && recipients.length ? await closingPrayers(churchName, rawFor(langs[0] ?? 'en'), langs).catch(() => ({}) as Record<string, string>) : {}
  const textFor = (m: MemberRow) => {
    const lang = asEmailLang(m.language)
    return { lang, text: withPrayer(personalize(rawFor(lang), lang, (c.vars ?? {}) as Record<string, string>, m.full_name.split(' ')[0], churchName), prayers[lang]) }
  }

  // Plan, on/off switches and allowance for the whole send, before anything goes out.
  try {
    const units = channel === 'SMS' ? recipients.reduce((n, m) => n + smsSegments(withChurchName(textFor(m).text, churchName)), 0) : recipients.length
    await assertCanSend(c.church_id, channel, units)
    if (channel === 'Email' && configured.email && recipients.length) await reserveMessages(c.church_id, 'Email', recipients.length)
  } catch (e) {
    // Failed, not Scheduled: the hourly job must not try it again and again. It can be sent once there is room.
    await db().from('campaigns').update({ status: 'Failed' }).eq('id', campaignId)
    throw e
  }

  const rows: Record<string, unknown>[] = []
  const comms: Record<string, unknown>[] = []
  const today = new Date().toISOString().slice(0, 10)

  if (channel === 'Email') {
    const out = recipients.map((m) => {
      const { lang, text } = textFor(m)
      const subject = c.subject || text.split(/[.!?\n]/)[0].slice(0, 80)
      return { m, lang, text, mail: compose('message', lang, m.email, { church: churchName, subject, text }, undefined, { church: { name: churchName, logoUrl: church?.logo_url, email: church?.email } }) }
    })
    let ids: (string | undefined)[] = []
    let failure = ''
    try {
      ids = configured.email ? await sendEmails(out.map((o) => o.mail)) : []
    } catch (e) {
      failure = e instanceof Error ? e.message : 'send failed'
      if (recipients.length) await releaseMessages(c.church_id, 'Email', recipients.length)
    }
    out.forEach((o, i) => {
      rows.push({ church_id: c.church_id, campaign_id: c.id, member_id: o.m.id, channel, language: o.lang, to_address: o.m.email, status: failure ? 'failed' : configured.email ? 'sent' : 'queued', provider_id: ids[i] ?? null, error: failure || null })
      comms.push({ church_id: c.church_id, member_id: o.m.id, date: today, channel, summary: (c.subject || o.text).slice(0, 90), by_name: byName })
    })
  } else {
    const ready = channel === 'SMS' ? configured.sms : configured.whatsapp
    // An account-level refusal (suspended account, wrong keys…) fails every message the same way: stop trying.
    let accountError: string | null = null
    for (const m of recipients) {
      const { lang, text: raw } = textFor(m)
      const text = withChurchName(raw, churchName)
      const to = phoneOf(channel === 'WhatsApp' ? m.whatsapp || m.phone : m.phone)
      let status = 'queued'
      let providerId: string | undefined
      let err: string | null = null
      if (ready && accountError) {
        status = 'failed'
        err = accountError
      } else if (ready) {
        try {
          providerId = await sendChat(channel, to, text, { church: { id: c.church_id, name: church?.name, sms_sender: church?.sms_sender }, lang })
          status = 'sent'
        } catch (e) {
          status = 'failed'
          err = e instanceof Error ? e.message : 'send failed'
          if (e instanceof QuotaError || (e instanceof TwilioError && e.code && TWILIO_ACCOUNT_ERRORS.has(e.code))) accountError = err
        }
      }
      rows.push({ church_id: c.church_id, campaign_id: c.id, member_id: m.id, channel, language: lang, to_address: to, status, provider_id: providerId ?? null, error: err })
      if (status === 'sent') await logOutbound({ churchId: c.church_id, memberId: m.id, name: m.full_name, to, channel, body: text, providerId, byName })
      comms.push({ church_id: c.church_id, member_id: m.id, date: today, channel, summary: text.slice(0, 90), by_name: byName })
    }
  }

  for (let i = 0; i < rows.length; i += 500) await db().from('deliveries').insert(rows.slice(i, i + 500))
  for (let i = 0; i < comms.length; i += 500) await db().from('communications').insert(comms.slice(i, i + 500))
  const failed = rows.filter((r) => r.status === 'failed').length
  const sent = rows.filter((r) => r.status === 'sent').length
  await db().from('campaigns').update({ status: failed && !sent ? 'Failed' : sent ? 'Sent' : 'Queued', recipients: rows.length }).eq('id', campaignId)
  const firstError = (rows.find((r) => r.error)?.error as string | undefined) ?? null
  // waiting: the channel isn't switched on for this server, so nothing could go out.
  const waiting = channel !== 'Email' ? !(channel === 'SMS' ? configured.sms : configured.whatsapp) : !configured.email
  console.log(`[campaign] ${campaignId} ${channel} recipients=${rows.length} sent=${sent} failed=${failed} queued=${rows.length - sent - failed}${waiting ? ' (channel not switched on)' : ''}${firstError ? ` firstError="${firstError}"` : ''}`)
  return { recipients: rows.length, sent, failed, queued: rows.length - sent - failed, error: firstError, waiting }
}

/**
 * Checks the Twilio WhatsApp template once (cached): it must be a Text or Quick Reply template, approved by WhatsApp,
 * with exactly one variable {{1}} — that's what twilio() fills. Shown on /api/health as whatsappTemplateCheck.
 */
let templateCheck: { at: number; result: string } | null = null
export async function whatsappTemplateCheck(): Promise<string> {
  if (!env.twilioWhatsappContentSid || !env.twilioSid || !env.twilioToken) return 'not set'
  if (templateCheck && Date.now() - templateCheck.at < 10 * 60_000) return templateCheck.result
  const auth = { Authorization: 'Basic ' + Buffer.from(`${env.twilioSid}:${env.twilioToken}`).toString('base64') }
  const base = `https://content.twilio.com/v1/Content/${env.twilioWhatsappContentSid}`
  let result = 'ok'
  try {
    const r = await fetch(base, { headers: auth })
    if (!r.ok) result = r.status === 404 ? 'template not found (wrong HX… id?)' : `could not read template (${r.status})`
    else {
      const c = (await r.json()) as { friendly_name?: string; types?: Record<string, unknown>; variables?: Record<string, string> }
      const types = Object.keys(c.types ?? {})
      const vars = Object.keys(c.variables ?? {})
      // Text or Quick Reply (buttons) both work: ZionDesk fills {{1}} with the message.
      if (!types.some((x) => x === 'twilio/text' || x === 'twilio/quick-reply')) result = `"${c.friendly_name}" is a ${types.join(', ').replace(/twilio\//g, '') || 'unknown'} template — it must be Text or Quick Reply`
      else if (vars.length !== 1 || vars[0] !== '1') result = `"${c.friendly_name}" has variables [${vars.join(', ') || 'none'}] — it must have exactly one: {{1}}`
      else {
        const a = await fetch(`${base}/ApprovalRequests`, { headers: auth })
        const st = a.ok ? ((await a.json()) as { whatsapp?: { status?: string; rejection_reason?: string } }).whatsapp : undefined
        if (st?.status && st.status !== 'approved') result = `"${c.friendly_name}" is ${st.status} by WhatsApp${st.rejection_reason ? `: ${st.rejection_reason}` : ''} — wait for Approved`
        else if (!st?.status) result = `"${c.friendly_name}" was never submitted for WhatsApp approval`
      }
    }
  } catch (e) {
    result = `could not check (${e instanceof Error ? e.message : 'network'})`
  }
  templateCheck = { at: Date.now(), result }
  return result
}
