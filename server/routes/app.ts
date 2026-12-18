/**
 * Signed-in endpoints (Supabase session + x-church-id). Each checks the caller's role.
 *   POST /api/campaigns/:id/send     send now (admin, leader)
 *   POST /api/team/invite            invite a teammate by email (admin)
 *   POST /api/claims/:id/confirm     confirm a bank transfer → gift + receipt (admin, finance)
 *   POST /api/claims/:id/decline     (admin, finance)
 *   POST /api/members/:id/birthday-send  send one member a birthday message by Email, WhatsApp or SMS (admin, leader)
 *   POST /api/care/birthdays          Ellen: today's birthday prayers to this church's celebrants, every channel (admin, leader)
 *   GET  /api/care/newcomers          who the Monday follow-up would reach (admin, leader)
 *   POST /api/care/newcomers          Ellen: thank-you + prayer to last Sunday's newcomers, every channel (admin, leader)
 */
import { Router } from 'express'
import { asEmailLang } from '../../src/emails/strings'
import { connectBranded, disconnectBranded, statusOf as brandedStatus } from '../brandedWhatsApp'
import { db, HttpError, requireCaller, route } from '../db'
import { configured, env } from '../env'
import { churchBrand, compose, sendEmail, sendEmails } from '../mail'
import { claimDeliveries, personalize, phoneOf, sendCampaign, sendChat, settleDelivery } from '../messaging'
import { logOutbound } from '../inbox'
import { withChurchName } from '../../src/emails/sender'
import { ageOn, birthdayPrayers, prayersEnabled } from '../prayers'
import { messagingOf, reserveMessages } from '../messageQuota'
import { MESSAGE_CHANNELS, type MessageChannel } from '../../src/lib/channels'
import { teamNote, welcomeMember } from '../welcomes'
import { lastSunday, runBirthdays, runNewcomerFollowups, sundayNewcomers } from '../care'

export const appRoutes = Router()

/** How this church can message members: what the plan includes, what is switched on and what is left. */
appRoutes.get('/messaging/channels', requireCaller(), route(async (req, res) => { res.json(await messagingOf(req.caller!.churchId)) }))

/** Switch a channel on or off for every message to members. At least one stays on. */
appRoutes.post(
  '/messaging/channels',
  requireCaller(['admin']),
  route(async (req, res) => {
    const id = String(req.body?.channel ?? '') as MessageChannel
    if (!MESSAGE_CHANNELS.includes(id) || typeof req.body?.on !== 'boolean') throw new HttpError(400, 'Choose WhatsApp, Email or SMS, on or off.')
    const churchId = req.caller!.churchId
    const { channels } = await messagingOf(churchId)
    if (!channels.find((c) => c.id === id)!.included) throw new HttpError(403, 'This channel is not included in your plan.')
    if (!req.body.on && !channels.some((c) => c.id !== id && c.open)) throw new HttpError(409, 'Keep at least one way to reach members switched on.')
    const switches = Object.fromEntries(channels.map((c) => [c.id, c.id === id ? req.body.on : c.on]))
    const { error } = await db().from('churches').update({ message_channels: switches }).eq('id', churchId)
    if (error) throw new HttpError(503, 'Could not save this. Please try again.')
    res.json(await messagingOf(churchId))
  }),
)

/* Branded WhatsApp: the church's own WhatsApp number (Meta Embedded Signup). */
appRoutes.get('/whatsapp/branded', requireCaller(), route(async (req, res) => { res.json(await brandedStatus(req.caller!.churchId)) }))
appRoutes.post(
  '/whatsapp/branded',
  requireCaller(['admin']),
  route(async (req, res) => {
    const b = req.body ?? {}
    res.json(await connectBranded(req.caller!.churchId, req.caller!.userId, { code: String(b.code ?? ''), wabaId: String(b.wabaId ?? ''), phoneNumberId: String(b.phoneNumberId ?? '') }))
  }),
)
appRoutes.delete(
  '/whatsapp/branded',
  requireCaller(['admin']),
  route(async (req, res) => {
    await disconnectBranded(req.caller!.churchId)
    res.json(await brandedStatus(req.caller!.churchId))
  }),
)

/** For desktop and browser windows still open on the version before /messaging/channels. */
appRoutes.get('/sms/usage', requireCaller(), route(async (req, res) => {
  const sms = (await messagingOf(req.caller!.churchId)).channels.find((c) => c.id === 'SMS')!
  const limit = sms.limit ?? 100_000
  res.json({ used: sms.used, limit, remaining: Math.max(0, limit - sms.used) })
}))

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ROLE_NAME: Record<string, Record<string, string>> = {
  en: { admin: 'Administrator', finance: 'Finance', leader: 'Ministry leader', branch: 'Branch leader', department: 'Department head' },
  es: { admin: 'Administrador', finance: 'Finanzas', leader: 'Líder de ministerio', branch: 'Líder de sede', department: 'Jefe de departamento' },
  fr: { admin: 'Administrateur', finance: 'Finances', leader: 'Responsable de ministère', branch: 'Responsable d’antenne', department: 'Responsable de département' },
  de: { admin: 'Administrator', finance: 'Finanzen', leader: 'Bereichsleiter', branch: 'Standortleiter', department: 'Abteilungsleiter' },
  pt: { admin: 'Administrador', finance: 'Finanças', leader: 'Líder de ministério', branch: 'Líder de filial', department: 'Chefe de departamento' },
}
const LOCALE: Record<string, string> = { en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'de-DE', pt: 'pt-PT' }

appRoutes.post(
  '/campaigns/:id/send',
  requireCaller(['admin', 'leader', 'department']),
  route(async (req, res) => {
    const { data: c } = await db().from('campaigns').select('id, church_id, scheduled_for, status, audience').eq('id', req.params.id).maybeSingle()
    if (!c || c.church_id !== req.caller!.churchId) throw new HttpError(404, 'Message not found')
    // Department heads: only when allowed to send, and only to their own departments.
    if (req.caller!.role === 'department') {
      const a = c.audience as { type?: string; value?: string } | null
      if (!req.caller!.canSendMessages) throw new HttpError(403, 'Your access does not include sending messages.')
      if (a?.type !== 'department' || !req.caller!.departments.includes(String(a.value))) throw new HttpError(403, 'You can only message your own department.')
    }
    if (c.status === 'Sent') throw new HttpError(409, 'This message was already sent')
    // Scheduled messages are sent by the cron job when their time comes.
    if (c.scheduled_for && new Date(c.scheduled_for) > new Date()) return res.json({ scheduled: true })
    res.json(await sendCampaign(c.id, req.caller!.name || 'ZionDesk'))
  }),
)

appRoutes.post(
  '/team/invite',
  requireCaller(['admin']),
  route(async (req, res) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 120)
    const email = String(req.body?.email ?? '').trim().toLowerCase()
    const role = ['admin', 'finance', 'leader', 'branch', 'department'].includes(req.body?.role) ? req.body.role : 'leader'
    const lang = asEmailLang(req.body?.language)
    if (!name || !EMAIL_RE.test(email)) throw new HttpError(400, 'Name and a valid email are required')
    const churchId = req.caller!.churchId
    const { data: church } = await db().from('churches').select('name, branches, departments').eq('id', churchId).single()
    // A branch leader is tied to one of the church's branches.
    const branch = role === 'branch' ? String(req.body?.branch ?? '').trim() : null
    if (role === 'branch' && !((church?.branches as string[] | null) ?? []).includes(branch!)) throw new HttpError(400, 'Choose one of your branches for this branch leader.')
    // A department head is tied to one or more of the church's departments, with two switches.
    const known = (church?.departments as string[] | null) ?? []
    const departments = role === 'department' ? [...new Set((Array.isArray(req.body?.departments) ? req.body.departments : []).map(String))].filter((d): d is string => known.includes(d as string)) : null
    if (role === 'department' && !departments!.length) throw new HttpError(400, 'Choose at least one department for this department head.')
    const access = role === 'department' ? { departments, can_edit_members: req.body?.canEditMembers === true, can_send_messages: req.body?.canSendMessages === true } : {}

    await db().from('team_invites').upsert({ church_id: churchId, name, email, role, branch, language: lang, status: 'Invited', ...access }, { onConflict: 'church_id,email' })

    // Existing ZionDesk user → add straight away and send a sign-in link; new user → invite link.
    const { data: existing } = await db().from('profiles').select('id').eq('email', email).maybeSingle()
    let url = `${env.siteUrl}/login`
    if (existing) {
      await db().from('church_users').upsert({ church_id: churchId, user_id: existing.id, role, branch, ...access }, { onConflict: 'church_id,user_id' })
      await db().from('team_invites').update({ status: 'Accepted' }).eq('church_id', churchId).eq('email', email)
    } else {
      const { data, error } = await db().auth.admin.generateLink({
        type: 'invite',
        email,
        options: { redirectTo: `${env.siteUrl}/reset-password?invite=1`, data: { full_name: name, ui_language: lang, comm_language: lang } },
      })
      if (error) throw new HttpError(400, error.message)
      url = data.properties.action_link
    }
    if (configured.email) {
      const vars = { name: name.split(' ')[0], inviter: req.caller!.name || req.caller!.email, church: church?.name ?? '', role: ROLE_NAME[lang][role], email }
      // New to ZionDesk: Ellen's welcome with the "Create my password" link. Already has an account: the sign-in invite.
      if (existing) await sendEmail(compose('teamInvite', lang, email, vars, url))
      else await sendEmail(compose('teamWelcome', lang, email, { ...vars, ellen: await teamNote({ firstName: vars.name, church: vars.church, lang, role: vars.role }) }, url))
    }
    res.json({ ok: true, emailed: configured.email })
  }),
)

/** Ellen's welcome email to a member just added in the dashboard (sent once; skipped when welcomes are off). */
/**
 * Merge duplicate member records into one (Members → Duplicates). Keeps `keep`, fills its empty details from the
 * others, moves their history (notes, gifts, check-ins, messages, conversations) onto it, then removes the copies.
 */
appRoutes.post(
  '/members/merge',
  requireCaller(['admin']),
  route(async (req, res) => {
    const churchId = req.caller!.churchId
    const keep = String(req.body?.keep ?? '')
    const others = (Array.isArray(req.body?.remove) ? req.body.remove : []).map(String).filter((x: string) => x !== keep).slice(0, 20)
    if (!/^[0-9a-f-]{36}$/i.test(keep) || !others.length || others.some((x: string) => !/^[0-9a-f-]{36}$/i.test(x))) throw new HttpError(400, 'Choose the records to merge.')
    const { data: rows } = await db().from('members').select('*').eq('church_id', churchId).in('id', [keep, ...others])
    const main = rows?.find((r) => r.id === keep)
    const dupes = (rows ?? []).filter((r) => r.id !== keep)
    if (!main || dupes.length !== others.length) throw new HttpError(404, 'Member not found')
    // Fill blanks on the kept record from the copies (never overwrite what it already has).
    const patch: Record<string, unknown> = {}
    for (const k of ['phone', 'whatsapp', 'email', 'gender', 'dob', 'address', 'branch', 'department'] as const) if (!main[k]) for (const d of dupes) if (d[k] && !patch[k]) patch[k] = d[k]
    const notes = [main.notes, ...dupes.map((d) => d.notes)].filter(Boolean)
    if (notes.length > 1) patch.notes = [...new Set(notes)].join(' · ').slice(0, 2000)
    const earliest = [main.date_joined, ...dupes.map((d) => d.date_joined)].filter(Boolean).sort()[0]
    if (earliest && earliest !== main.date_joined) patch.date_joined = earliest
    if (Object.keys(patch).length) await db().from('members').update(patch).eq('id', keep)
    // Check-ins: one per person per service — drop the copies' check-ins on days the kept record already has.
    const { data: have } = await db().from('attendance').select('service_date').eq('member_id', keep)
    const days = (have ?? []).map((a) => a.service_date)
    if (days.length) await db().from('attendance').delete().in('member_id', others).in('service_date', days)
    for (const table of ['communications', 'gifts', 'attendance', 'deliveries', 'conversations']) {
      const { error } = await db().from(table).update({ member_id: keep }).in('member_id', others).eq('church_id', churchId)
      if (error && error.code !== '42P01') throw new HttpError(500, `Could not move ${table}: ${error.message}`)
    }
    await db().from('members').delete().in('id', others).eq('church_id', churchId)
    console.log(`[members] ${churchId}: merged ${others.length} duplicate(s) into ${keep}`)
    res.json({ ok: true, merged: others.length })
  }),
)

appRoutes.post(
  '/members/:id/welcome',
  requireCaller(['admin', 'leader', 'department']),
  route(async (req, res) => {
    const { data: m } = await db().from('members').select('id, church_id, department').eq('id', req.params.id).maybeSingle()
    if (!m || m.church_id !== req.caller!.churchId) throw new HttpError(404, 'Member not found')
    if (req.caller!.role === 'department' && !(req.caller!.canEditMembers && req.caller!.departments.includes(m.department))) throw new HttpError(404, 'Member not found')
    res.json({ sent: await welcomeMember(m.id) })
  }),
)

appRoutes.post(
  '/claims/:id/:action',
  requireCaller(['admin', 'finance']),
  route(async (req, res) => {
    if (!['confirm', 'decline'].includes(String(req.params.action))) throw new HttpError(404, 'Not found')
    const { data: claim } = await db().from('transfer_claims').select('*').eq('id', req.params.id).maybeSingle()
    if (!claim || claim.church_id !== req.caller!.churchId) throw new HttpError(404, 'Transfer not found')
    if (claim.status !== 'Pending') throw new HttpError(409, 'Already handled')
    if (req.params.action === 'decline') {
      await db().from('transfer_claims').update({ status: 'Declined' }).eq('id', claim.id)
      return res.json({ ok: true })
    }
    const { data: member } = claim.email
      ? await db().from('members').select('id').eq('church_id', claim.church_id).ilike('email', claim.email.replace(/[\\%_]/g, '\\$&')).maybeSingle()
      : { data: null }
    await db().from('gifts').insert({ church_id: claim.church_id, member_id: member?.id ?? null, donor: claim.name, date: claim.date, amount: claim.amount, fund: claim.fund, method: 'Transfer' })
    await db().from('transfer_claims').update({ status: 'Confirmed' }).eq('id', claim.id)
    if (claim.email && configured.email) {
      const { data: church } = await db().from('churches').select('name, currency').eq('id', claim.church_id).single()
      const loc = LOCALE[claim.language] ?? 'en-US'
      await sendEmail(
        compose('giftReceipt', claim.language, claim.email, {
          church: church?.name ?? '',
          name: claim.name.split(' ')[0],
          amount: new Intl.NumberFormat(loc, { style: 'currency', currency: church?.currency ?? 'USD' }).format(claim.amount),
          fund: claim.fund,
          date: new Date(claim.date + 'T00:00:00').toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric' }),
        }, undefined, { church: await churchBrand(claim.church_id) }),
      ).catch((e) => console.error('[receipt]', e))
    }
    res.json({ ok: true, memberId: member?.id ?? null })
  }),
)

/** A fresh AI birthday prayer for one member (Overview → Birthdays), to copy or send. */
appRoutes.post(
  '/members/:id/birthday-prayer',
  requireCaller(['admin', 'leader']),
  route(async (req, res) => {
    if (!prayersEnabled()) throw new HttpError(503, 'Birthday prayers need ANTHROPIC_API_KEY on the server.')
    const { data: m } = await db().from('members').select('id, church_id, full_name, dob, gender, department, stage, language').eq('id', req.params.id).maybeSingle()
    if (!m || m.church_id !== req.caller!.churchId) throw new HttpError(404, 'Member not found')
    const { data: church } = await db().from('churches').select('name').eq('id', m.church_id).single()
    const out = await birthdayPrayers(church?.name ?? '', [{ id: m.id, firstName: m.full_name.split(' ')[0], age: m.dob ? ageOn(String(m.dob)) : null, gender: m.gender, department: m.department, stage: m.stage, language: asEmailLang(m.language) }])
    if (!out[m.id]) throw new HttpError(502, 'The prayer could not be written right now. Please try again.')
    res.json({ prayer: out[m.id] })
  }),
)

/**
 * Birthday message to one member, sent by hand (Overview → Birthdays). Once per member, channel and day: a double
 * click or a second teammate gets "already sent", and the automatic greeting skips anyone greeted by hand.
 * A failed attempt can be retried.
 */
appRoutes.post(
  '/members/:id/birthday-send',
  requireCaller(['admin', 'leader']),
  route(async (req, res) => {
    const caller = req.caller!
    const channel = String(req.body?.channel ?? '') as 'Email' | 'WhatsApp' | 'SMS'
    if (!['Email', 'WhatsApp', 'SMS'].includes(channel)) throw new HttpError(400, 'Choose Email, WhatsApp or SMS.')
    const raw = String(req.body?.text ?? '').trim()
    if (raw.length < 2 || raw.length > 1200) throw new HttpError(400, 'Write a message (up to 1,200 characters).')
    const { data: m } = await db().from('members').select('id, church_id, full_name, email, whatsapp, phone, language').eq('id', req.params.id).maybeSingle()
    if (!m || m.church_id !== caller.churchId) throw new HttpError(404, 'Member not found')
    const ready = channel === 'Email' ? configured.email : channel === 'WhatsApp' ? configured.whatsapp : configured.sms
    if (!ready) throw new HttpError(503, `${channel} isn't switched on yet.`)
    const to = channel === 'Email' ? (m.email ?? '').trim() : phoneOf(channel === 'WhatsApp' ? m.whatsapp || m.phone || '' : m.phone || '')
    if (!to) throw new HttpError(400, channel === 'Email' ? 'This member has no email address.' : 'This member has no phone number.')
    const { data: church } = await db().from('churches').select('name, sms_sender').eq('id', m.church_id).single()
    const lang = asEmailLang(m.language)
    const first = m.full_name.split(' ')[0]
    const text = personalize(raw, lang, {}, first, church?.name ?? '')
    const body = channel === 'Email' ? text : withChurchName(text, church?.name ?? '')
    const key = `birthday:${new Date().toISOString().slice(0, 10)}:${m.id}:${channel}`

    // Claim; a failed earlier attempt today is taken over so it can be retried.
    let [claim]: ({ id: string; dedupe_key: string } | undefined)[] = await claimDeliveries([{ church_id: m.church_id, member_id: m.id, channel, language: lang, to_address: to, dedupe_key: key, body }])
    if (!claim) {
      const { data: retry } = await db().from('deliveries').update({ status: 'sending', error: null, to_address: to, body }).eq('dedupe_key', key).eq('status', 'failed').select('id, dedupe_key')
      claim = retry?.[0]
      if (!claim) throw new HttpError(409, `${first} already got a birthday ${channel === 'Email' ? 'email' : `${channel} message`} today.`)
    }
    try {
      let providerId: string | undefined
      if (channel === 'Email') {
        await reserveMessages(m.church_id, 'Email')
        ;[providerId] = await sendEmails([compose('birthdayPrayer', lang, to, { church: church?.name ?? '', name: first, prayer: text }, undefined, { church: await churchBrand(m.church_id) })])
      } else providerId = await sendChat(channel, to, body, { church: { id: m.church_id, name: church?.name, sms_sender: church?.sms_sender }, lang })
      await settleDelivery(claim.id, { status: 'sent', providerId })
      const byName = caller.name || 'ZionDesk'
      await db().from('communications').insert({ church_id: m.church_id, member_id: m.id, date: new Date().toISOString().slice(0, 10), channel, summary: text.slice(0, 90), by_name: byName })
      if (channel !== 'Email') await logOutbound({ churchId: m.church_id, memberId: m.id, name: m.full_name, to, channel, body, providerId, byName }).catch(() => undefined)
      res.json({ ok: true, channel })
    } catch (e) {
      const reason = e instanceof Error ? e.message : 'Sending failed'
      await settleDelivery(claim.id, { status: 'failed', error: reason })
      throw e instanceof HttpError ? e : new HttpError(502, reason)
    }
  }),
)

/* ───────── Ellen's care actions (run on request, for this church) ───────── */

appRoutes.post(
  '/care/birthdays',
  requireCaller(['admin', 'leader']),
  route(async (req, res) => {
    res.json(await runBirthdays({ churchId: req.caller!.churchId, byName: `Ellen (approved by ${req.caller!.name || 'the team'})` }))
  }),
)

appRoutes.get(
  '/care/newcomers',
  requireCaller(['admin', 'leader']),
  route(async (req, res) => {
    const people = await sundayNewcomers(req.caller!.churchId)
    const ids = people.map((p) => p.id)
    const { data: done } = ids.length ? await db().from('deliveries').select('member_id').in('member_id', ids).like('dedupe_key', 'newcomer:%') : { data: [] }
    const already = new Set((done ?? []).map((d) => d.member_id))
    res.json({
      sunday: lastSunday(),
      people: people.map((p) => ({ id: p.id, name: p.full_name, stage: p.stage, whatsapp: Boolean(p.whatsapp || p.phone), sms: Boolean(p.phone), email: Boolean(p.email), done: already.has(p.id) })),
      channels: { whatsapp: configured.whatsapp, sms: configured.sms, email: configured.email },
    })
  }),
)

appRoutes.post(
  '/care/newcomers',
  requireCaller(['admin', 'leader']),
  route(async (req, res) => {
    res.json(await runNewcomerFollowups({ churchId: req.caller!.churchId, byName: `Ellen (approved by ${req.caller!.name || 'the team'})` }))
  }),
)
