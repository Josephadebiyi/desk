/**
 * WhatsApp Cloud API (Meta) — https://developers.facebook.com/docs/whatsapp/cloud-api
 *
 * Setup (once): Meta Business → WhatsApp → API Setup gives the Phone number ID; create a System User
 * token with whatsapp_business_messaging; create + get approved a template with one body variable
 * {{1}} in each language you use (en, es, fr, de, pt_PT). WhatsApp only allows free-form text to
 * people who wrote to you in the last 24 hours, so church broadcasts use the template.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from './env'

const GRAPH = 'https://graph.facebook.com/v21.0'
const TEMPLATE_LANG: Record<string, string> = { en: 'en', es: 'es', fr: 'fr', de: 'de', pt: 'pt_PT' }

/** Meta answered "no": the message was not accepted. */
export class WhatsAppError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message)
  }
}

async function post(body: unknown) {
  const res = await fetch(`${GRAPH}/${env.waPhoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.waToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } }
  if (!res.ok) throw new WhatsAppError(data.error?.message ?? `WhatsApp ${res.status}`, data.error?.code)
  return data.messages?.[0]?.id
}

/** Sends `text` to an international number (+234…). Uses the approved template when configured. */
export async function sendWhatsApp(to: string, text: string, lang = 'en', opts: { freeform?: boolean } = {}): Promise<string | undefined> {
  const number = to.replace(/[^\d]/g, '')
  if (env.waTemplate && !opts.freeform) {
    // Template parameters can't contain new lines or more than 4 spaces in a row.
    const param = text.replace(/\s*\n+\s*/g, ' · ').replace(/ {4,}/g, ' ').slice(0, 1000)
    return post({
      messaging_product: 'whatsapp',
      to: number,
      type: 'template',
      template: { name: env.waTemplate, language: { code: TEMPLATE_LANG[lang] ?? 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: param }] }] },
    })
  }
  return post({ messaging_product: 'whatsapp', to: number, type: 'text', text: { body: text.slice(0, 4096), preview_url: true } })
}

/** X-Hub-Signature-256 check for webhooks (WHATSAPP_APP_SECRET or META_APP_SECRET). */
export function validSignature(raw: Buffer, header: string | undefined) {
  if (!header?.startsWith('sha256=')) return false
  const got = Buffer.from(header.slice(7))
  // ZionDesk's own WhatsApp app and the Branded WhatsApp (Tech Provider) app may be different Meta apps.
  return [...new Set([env.waAppSecret, env.metaAppSecret].filter(Boolean))].some((secret) => {
    const want = Buffer.from(createHmac('sha256', secret).update(raw).digest('hex'))
    return want.length === got.length && timingSafeEqual(want, got)
  })
}
