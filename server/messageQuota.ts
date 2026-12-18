/**
 * Which channels a church may use and how many messages it has left. The database decides (reserve_messages,
 * migration 0022), so the plan, the church's on/off switches and the allowance hold for every message:
 * campaigns, birthdays, follow-ups, replies and scheduled sends.
 */
import { brandedOf } from './brandedWhatsApp'
import { db, HttpError } from './db'
import { autoChannels, channelStates, remainingOf, type ChannelState, type ChannelSwitches, type MessageChannel } from '../src/lib/channels'

const LABEL: Record<MessageChannel, string> = { WhatsApp: 'WhatsApp', Email: 'Email', SMS: 'Text messaging' }
const NEEDS_UPDATE = 'Message allowances need the latest database update (supabase/UPDATE-7-run-this.sql).'

/** The church can't send this right now: switched off, not on its plan, or the allowance is used up. */
export class QuotaError extends HttpError {
  constructor(
    readonly reason: 'off' | 'plan' | 'limit',
    channel: MessageChannel,
    message?: string,
  ) {
    super(
      reason === 'limit' ? 429 : 403,
      message ??
        (reason === 'off'
          ? `${LABEL[channel]} is switched off for your church. Turn it on under Messaging.`
          : reason === 'plan'
            ? `${LABEL[channel]} is not included in your plan.`
            : `Your church has used all its ${channel === 'SMS' ? 'text' : channel} messages for now.`),
    )
  }
}

export interface Messaging {
  trial: boolean
  channels: ChannelState[]
  /** Channels Ellen uses by herself, already narrowed to those that are open. */
  auto: MessageChannel[]
  /** Branded WhatsApp: the church's own number (unlimited WhatsApp, billed by Meta). */
  branded: { phone: string; name: string; ready: boolean } | null
}

export async function messagingOf(churchId: string): Promise<Messaging> {
  const { data: church, error } = await db().from('churches').select('plan, plan_status, message_channels').eq('id', churchId).single()
  if (error || !church) throw new HttpError(503, error?.code === '42703' ? NEEDS_UPDATE : 'Could not read the messaging settings.')
  const trial = church.plan_status === 'trial'
  const month = trial ? '2000-01-01' : new Date().toISOString().slice(0, 7) + '-01'
  const [usage, extra] = await Promise.all([
    db().from('message_usage').select('channel, used').eq('church_id', churchId).eq('month', month),
    db().from('message_allowances').select('channel, monthly').eq('church_id', churchId),
  ])
  if (usage.error || extra.error) throw new HttpError(503, NEEDS_UPDATE)
  const channels = channelStates({
    plan: church.plan,
    status: church.plan_status,
    switches: church.message_channels as ChannelSwitches | null,
    used: Object.fromEntries((usage.data ?? []).map((u) => [u.channel, u.used])),
    extra: Object.fromEntries((extra.data ?? []).map((x) => [x.channel, x.monthly])),
  })
  // Own WhatsApp number connected: no ZionDesk limit on WhatsApp (Meta bills the church). Once its template is approved.
  const own = await brandedOf(churchId).catch(() => null)
  const branded = own ? { phone: own.displayPhone, name: own.verifiedName, ready: own.templateStatus === 'APPROVED' } : null
  if (branded?.ready) for (const c of channels) if (c.id === 'WhatsApp' && c.included) c.limit = null
  const auto = autoChannels(church.plan, church.plan_status).filter((id) => channels.some((c) => c.id === id && c.open))
  return { trial, channels, auto, branded }
}

/** Refuses a whole send up front when it can't all go out, so nobody gets half a campaign. */
export async function assertCanSend(churchId: string, channel: MessageChannel, units: number) {
  const c = (await messagingOf(churchId)).channels.find((x) => x.id === channel)!
  if (!c.included) throw new QuotaError('plan', channel)
  if (!c.on) throw new QuotaError('off', channel)
  const left = remainingOf(c)
  if (units > left) throw new QuotaError('limit', channel, `This needs ${units} ${channel === 'SMS' ? 'text' : channel} message${units === 1 ? '' : 's'} and your church has ${left} left. Nothing was sent.`)
}

/** Counts messages just before they are sent; throws when they may not go. Fails closed if the database can't answer. */
export async function reserveMessages(churchId: string, channel: MessageChannel, units = 1) {
  const { data, error } = await db().rpc('reserve_messages', { p_church: churchId, p_channel: channel, p_units: units })
  if (error) throw new HttpError(503, error.code === 'PGRST202' || error.code === '42883' ? NEEDS_UPDATE : 'Could not check the message allowance. Please try again later.')
  if (data !== 'ok') throw new QuotaError(data === 'off' || data === 'plan' ? data : 'limit', channel)
}

/**
 * Gives messages back when the provider definitely refused them (never accepted, so not delivered or billed).
 * Network errors and timeouts stay counted — the message may have gone out.
 */
export async function releaseMessages(churchId: string, channel: MessageChannel, units = 1) {
  await db().rpc('release_messages', { p_church: churchId, p_channel: channel, p_units: units }).then(() => undefined, () => undefined)
}
