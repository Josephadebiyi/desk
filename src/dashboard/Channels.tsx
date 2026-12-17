import { Lock, Mail, MessageSquareText } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { WhatsAppLogo } from '../components/WhatsApp'
import { useT } from '../i18n'
import { planWith } from '../lib/channels'
import { planName } from './kit'
import { useMembers } from './store'
import { useWorkspace, type Channel } from './workspace'

export function ChannelIcon({ id, size = 16 }: { id: Channel; size?: number }) {
  return id === 'WhatsApp' ? <WhatsAppLogo size={size} mono /> : id === 'Email' ? <Mail size={size} /> : <MessageSquareText size={size} />
}

/**
 * Messaging → ways to reach members: each channel with its switch and what is left. Switching one off stops every
 * message to members that way (the server enforces it), so admins only.
 */
export function ChannelSwitches() {
  const { t, locale } = useT()
  const { role } = useMembers()
  const { channels, channelsTrial, setChannel } = useWorkspace()
  const [busy, setBusy] = useState<Channel | null>(null)
  const [error, setError] = useState('')
  const admin = role === 'admin'
  const num = (n: number) => new Intl.NumberFormat(locale).format(n)
  const openCount = channels.filter((c) => c.open).length

  const toggle = async (id: Channel, on: boolean) => {
    setBusy(id)
    setError('')
    try {
      await setChannel(id, on)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.somethingWrong'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="d-panel ch-panel" aria-labelledby="ch-title">
      <div className="ch-head">
        <h2 id="ch-title">{t('msg.ch.title')}</h2>
        <p>{t(admin ? 'msg.ch.sub' : 'msg.ch.subTeam')}</p>
      </div>
      <ul className="ch-list">
        {channels.map((c) => {
          const last = c.open && openCount === 1
          const left = c.limit === null ? null : Math.max(0, c.limit - c.used)
          return (
            <li key={c.id} className={`ch-row ${c.open ? 'is-open' : ''}`}>
              <span className={`ch-ico ch-${c.id.toLowerCase()}`}>
                <ChannelIcon id={c.id} size={20} />
              </span>
              <div className="ch-main">
                <b>{t(`msg.ch.name.${c.id}`)}</b>
                <small>
                  {!c.included
                    ? t('msg.ch.locked', { plan: planName(planWith(c.id)) })
                    : c.limit === null
                      ? t('msg.ch.unlimited')
                      : t(channelsTrial ? 'msg.ch.leftTrial' : 'msg.ch.left', { left: num(left!), limit: num(c.limit) })}
                </small>
                {c.included && c.limit !== null && (
                  <span className="ch-meter" aria-hidden="true">
                    <i style={{ width: `${Math.min(100, (c.used / c.limit) * 100)}%` }} />
                  </span>
                )}
              </div>
              {c.included ? (
                <label className="d-switch" title={last ? t('msg.ch.last') : undefined}>
                  <input
                    type="checkbox"
                    role="switch"
                    checked={c.on}
                    disabled={!admin || last || busy !== null}
                    onChange={(e) => toggle(c.id, e.target.checked)}
                    aria-label={t('msg.ch.switch', { channel: t(`msg.ch.name.${c.id}`) })}
                  />
                </label>
              ) : admin ? (
                <Link className="d-btn" to="/dashboard/settings?tab=plan">
                  <Lock size={13} /> {t('msg.ch.upgrade')}
                </Link>
              ) : (
                <Lock size={15} />
              )}
            </li>
          )
        })}
      </ul>
      {error && <p className="d-errors" role="alert">{error}</p>}
    </section>
  )
}
