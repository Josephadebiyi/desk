import type { PlanKey } from './plans'

/**
 * How a church may message its members, per plan. Shared by the web app and the API server.
 * The database applies the same numbers when a message is sent (message_allowance(), migration 0022):
 * change both together — tests/message-channels.test.ts checks that they match.
 */
export type MessageChannel = 'WhatsApp' | 'Email' | 'SMS'
export const MESSAGE_CHANNELS: MessageChannel[] = ['WhatsApp', 'Email', 'SMS']

/** Messages per calendar month (UTC). `null` = unlimited, 0 = not on this plan. SMS counts segments. */
export const MESSAGE_LIMIT: Record<PlanKey, Record<MessageChannel, number | null>> = {
  essentials: { Email: null, WhatsApp: 50, SMS: 0 },
  plus: { Email: null, WhatsApp: 150, SMS: 20 },
  max: { Email: null, WhatsApp: null, SMS: null },
}
/** A free trial gets this many on each channel in total, whichever plan was picked. */
export const TRIAL_MESSAGES = 5

/** Channels for messages Ellen sends by herself (birthdays, newcomers, missed Sundays). */
const AUTO: Record<PlanKey, MessageChannel[]> = { essentials: ['Email'], plus: ['Email', 'WhatsApp'], max: ['Email', 'WhatsApp', 'SMS'] }

const planOf = (plan: string | null | undefined): PlanKey => (plan === 'plus' || plan === 'max' ? plan : 'essentials')

/** `extra`: a monthly amount ZionDesk granted this church (message_allowances); the larger one counts. */
export function messageLimit(plan: string | null | undefined, status: string | null | undefined, channel: MessageChannel, extra = 0): number | null {
  if (status === 'expired' || status === 'pending') return 0
  if (status === 'trial') return TRIAL_MESSAGES
  const limit = MESSAGE_LIMIT[planOf(plan)][channel]
  return limit === null ? null : Math.max(limit, extra)
}

export const autoChannels = (plan: string | null | undefined, status: string | null | undefined): MessageChannel[] => (status === 'trial' ? ['Email'] : AUTO[planOf(plan)])

/** The cheapest plan that includes a channel (for "Available on …"). */
export const planWith = (channel: MessageChannel): PlanKey => (['essentials', 'plus', 'max'] as const).find((p) => MESSAGE_LIMIT[p][channel] !== 0) ?? 'max'

/** The church's own on/off switches. Missing = on. */
export type ChannelSwitches = Partial<Record<MessageChannel, boolean>>

export interface ChannelState {
  id: MessageChannel
  /** On the church's plan. */
  included: boolean
  /** Switched on by the church. */
  on: boolean
  limit: number | null
  used: number
  /** Included and switched on: messages can be sent this way. */
  open: boolean
}

export function channelStates(p: { plan?: string | null; status?: string | null; switches?: ChannelSwitches | null; used?: Partial<Record<MessageChannel, number>>; extra?: Partial<Record<MessageChannel, number>> }): ChannelState[] {
  return MESSAGE_CHANNELS.map((id) => {
    const limit = messageLimit(p.plan, p.status, id, p.extra?.[id])
    const included = limit !== 0
    const on = p.switches?.[id] !== false
    return { id, included, on, limit, used: p.used?.[id] ?? 0, open: included && on }
  })
}
export const remainingOf = (c: Pick<ChannelState, 'limit' | 'used'>) => (c.limit === null ? Infinity : Math.max(0, c.limit - c.used))
