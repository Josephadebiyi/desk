import { ArrowUpRight, Cake, CalendarDays, HandHeart, Plus, QrCode, Send, Sparkles, Upload, UserPlus, Users } from 'lucide-react'
import { GoogleMeetLogo } from '../components/GoogleMeet'
import { fmtDate, fmtTime, money, tEnum, today } from './kit'
import { useT } from '../i18n'
import { useSession } from '../lib/session'
import { useWorkspace } from './workspace'
import { useMemo, useState } from 'react'
import { api } from '../lib/api'
import { Link, useNavigate } from 'react-router-dom'
import { Initials } from './Members'
import { confirmAction } from './confirm'
import { tpl } from '../ai/tools'
import type { Member } from './types'
import { useMembers } from './store'
import { can, STAGES } from './types'

const TONES = ['purple', 'lavender', 'ink', 'lime', 'white', 'white']
const fmt = (d: string) => fmtDate(d, { month: 'short', day: 'numeric' })

export default function Overview() {
  const { members, role } = useMembers()
  const { events, anonGifts, settings, live } = useWorkspace()
  const { t, locale } = useT()
  // AI birthday prayers (Gemini): one fresh prayer per click, per member.
  const [prayer, setPrayer] = useState<{ id: string; text: string; busy: boolean; error?: string } | null>(null)
  const writePrayer = async (id: string) => {
    setPrayer({ id, text: '', busy: true })
    try {
      const r = await api<{ prayer: string }>(`/members/${id}/birthday-prayer`, {})
      setPrayer({ id, text: r.prayer, busy: false })
    } catch (e) {
      setPrayer({ id, text: '', busy: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  const [sending, setSending] = useState<Member | null>(null)
  const session = useSession()
  const navigate = useNavigate()
  const upcoming = events.filter((e) => e.date >= today()).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 4)
  const thisMonth = new Date().toISOString().slice(0, 7)

  const newcomers = useMemo(
    () => members.filter((m) => m.stage === 'Newcomer').sort((a, b) => b.dateJoined.localeCompare(a.dateJoined)).slice(0, 6),
    [members],
  )
  const counts = STAGES.map((s) => ({ s, n: members.filter((m) => m.stage === s).length }))
  const giving = members.flatMap((m) => m.giving)
  const givingTotal = giving.reduce((s, g) => s + g.amount, 0) + anonGifts.reduce((s, g) => s + g.amount, 0)
  const birthdays = useMemo(() => {
    const now = new Date()
    return members
      .filter((m) => m.dob)
      .map((m) => {
        const d = new Date(m.dob + 'T00:00:00')
        const next = new Date(now.getFullYear(), d.getMonth(), d.getDate())
        if (next < new Date(now.getFullYear(), now.getMonth(), now.getDate())) next.setFullYear(now.getFullYear() + 1)
        return { m, next, days: Math.round((+next - +now) / 864e5) }
      })
      .filter((x) => x.days <= 30)
      .sort((a, b) => +a.next - +b.next)
      .slice(0, 6)
  }, [members])

  return (
    <div className="d-page">
      <div className="d-head">
        <h1>
          {t('ov.hello')}
          <br />
          {session.remote ? (session.name || session.email).split(' ')[0] : 'Pastor Mike'}
        </h1>
        <div className="d-kpis">
          <div className="d-kpi">
            <span className="d-kpi-ico">
              <Users size={17} />
            </span>
            <div>
              <b>{members.length.toLocaleString(locale)}</b>
              <small>{t('ov.people')}</small>
            </div>
            <span className="d-pill d-pill-lime">
              {t('ov.month', { count: members.filter((m) => m.dateJoined.startsWith(thisMonth)).length })}
            </span>
          </div>
          <div className="d-kpi">
            <span className="d-kpi-ico">
              <UserPlus size={17} />
            </span>
            <div>
              <b>{counts[0].n}</b>
              <small>{t('ov.toFollow')}</small>
            </div>
            <span className="d-pill d-pill-purple">{t('common.today')}</span>
          </div>
          {can.viewGiving(role) && (
            <div className="d-kpi">
              <span className="d-kpi-ico">
                <HandHeart size={17} />
              </span>
              <div>
                <b>{money(givingTotal, settings.currency)}</b>
                <small>{t('ov.giving')}</small>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="d-ov-grid">
        <section className="d-panel d-ov-new">
          <div className="d-panel-head">
            <h2>{t('ov.newcomers')}</h2>
            <div>
              
              <Link to="/dashboard/members" className="d-circle" aria-label={t('ov.openMembers')}>
                <ArrowUpRight size={16} />
              </Link>
            </div>
          </div>
          <div className="d-cards">
            {newcomers.map((m, i) => (
              <button
                key={m.id}
                type="button"
                className={`d-mcard t-${TONES[i % TONES.length]}`}
                onClick={() => navigate(`/dashboard/members?id=${m.id}`)}
              >
                <span className="d-mcard-top">
                  <small>{t('ov.joined', { date: fmt(m.dateJoined) })}</small>
                  <span className="d-circle d-circle-sm">
                    <ArrowUpRight size={13} />
                  </span>
                </span>
                <span className="d-mcard-name">{m.fullName}</span>
                <span className="d-mcard-bottom">
                  <b>{m.branch}</b>
                  <Initials name={m.fullName} size={30} tone="w" />
                </span>
              </button>
            ))}
            {!newcomers.length && <p className="d-empty-sm">{t('ov.noNewcomers')}</p>}
          </div>
        </section>

        <section className="d-panel d-ov-funnel">
          <div className="d-panel-head">
            <h2>{t('ov.funnel')}</h2>
          </div>
          <div className="d-funnel-total">
            <b>{members.length}</b>
            <small>{t('ov.journey')}</small>
          </div>
          <div className="d-funnel">
            {counts.map(({ s, n }, i) => (
              <Link
                key={s}
                to="/dashboard/members"
                className="d-funnel-step"
                style={{ width: `${100 - i * 11}%` }}
              >
                <small>{t(`enums.stagePlural.${s}`)}</small>
                <b>{n}</b>
              </Link>
            ))}
          </div>
        </section>

        <section className="d-panel d-ov-bdays">
          <div className="d-panel-head">
            <h2>
              <Cake size={17} /> {t('ov.birthdays')}
            </h2>
          </div>
          <ul className="d-list">
            {birthdays.map(({ m, next, days }) => (
              <li key={m.id}>
                <Initials name={m.fullName} size={34} />
                <div>
                  <b>{m.fullName}</b>
                  <small>{next.toLocaleDateString(locale, { month: 'long', day: 'numeric' })}</small>
                </div>
                <span className={`d-pill ${days <= 7 ? 'd-pill-lime' : ''}`}>{days === 0 ? t('common.today') : t('common.inDays', { count: days })}</span>
                {live && (
                  <button type="button" className="d-icon-btn" title={t('ov.prayer')} aria-label={t('ov.prayer')} disabled={prayer?.busy} onClick={() => writePrayer(m.id)}>
                    <Sparkles size={15} />
                  </button>
                )}
                {live && can.sendMessages(role) && (
                  <button type="button" className="d-icon-btn" title={t('ov.bdaySend')} aria-label={t('ov.bdaySend')} onClick={() => setSending(sending?.id === m.id ? null : m)}>
                    <Send size={15} />
                  </button>
                )}
                {sending?.id === m.id && <BirthdaySend m={m} prayer={prayer?.id === m.id ? prayer.text : ''} onDone={() => setSending(null)} />}
                {prayer?.id === m.id && (
                  <div className="ov-prayer">
                    {prayer.busy ? <small>{t('ov.prayerWriting')}</small> : prayer.error ? <small className="d-errors">{prayer.error}</small> : <p>{prayer.text}</p>}
                    {prayer.text && (
                      <button type="button" className="d-btn" onClick={() => navigator.clipboard.writeText(prayer.text)}>
                        {t('ov.prayerCopy')}
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
            {!birthdays.length && <p className="d-empty-sm">{t('ov.noBirthdays')}</p>}
          </ul>
        </section>

        <section className="d-panel d-ov-events">
          <div className="d-panel-head">
            <h2>
              <CalendarDays size={17} /> {t('ov.comingUp')}
            </h2>
            <Link to="/dashboard/events" className="d-circle" aria-label={t('ov.openEvents')}>
              <ArrowUpRight size={16} />
            </Link>
          </div>
          <ul className="d-list">
            {upcoming.map((e) => (
              <li key={e.id}>
                <span className="ev-date">{fmt(e.date)}</span>
                <div>
                  <b>{e.title}</b>
                  <small>
                    {fmtTime(e.start)} · {tEnum('mode', e.mode)}
                  </small>
                </div>
                {e.googleMeet && <GoogleMeetLogo size={18} />}
              </li>
            ))}
            {!upcoming.length && <p className="d-empty-sm">{t('ov.noEvents')}</p>}
          </ul>
        </section>

        <section className="d-panel d-ov-quick">
          <div className="d-panel-head">
            <h2>{t('ov.quick')}</h2>
          </div>
          <div className="d-quick">
            <Link to="/dashboard/members?new=1" className="d-quick-btn t-lime">
              <Plus size={18} /> {t('ov.addMember')}
            </Link>
            <Link to="/dashboard/members?import=1" className="d-quick-btn t-ink">
              <Upload size={18} /> {t('ov.import')}
            </Link>
            <Link to="/dashboard/ai" className="d-quick-btn">
              <Sparkles size={18} /> {t('dash.nav.ai')}
            </Link>
            <Link to="/dashboard/links" className="d-quick-btn">
              <QrCode size={18} /> {t('dash.nav.links')}
            </Link>
            <Link to="/dashboard/members" className="d-quick-btn">
              <Users size={18} /> {t('ov.browse')}
            </Link>
          </div>
        </section>
      </div>
    </div>
  )
}

/** Send one member a birthday message by Email, WhatsApp or SMS (once per channel per day — the server checks). */
function BirthdaySend({ m, prayer, onDone }: { m: Member; prayer: string; onDone: () => void }) {
  const { t } = useT()
  const { channels: ways } = useWorkspace()
  const channels = (['Email', 'WhatsApp', 'SMS'] as const).filter((c) => ways.some((w) => w.id === c && w.open)).filter((c) => (c === 'Email' ? m.email : c === 'WhatsApp' ? m.whatsapp || m.phone : m.phone))
  const [channel, setChannel] = useState<(typeof channels)[number] | undefined>(channels[0])
  const [text, setText] = useState(() => prayer || tpl('birthday', {}, m.language))
  const [state, setState] = useState<{ busy?: boolean; ok?: string; error?: string }>({})
  if (!channels.length) return <div className="ov-prayer"><small className="d-errors">{t('ov.bdayNoContact')}</small></div>
  const send = async () => {
    if (!channel || !text.trim()) return
    const ok = await confirmAction({ title: t('ov.bdayConfirm', { name: m.fullName, channel }), body: text.trim().slice(0, 200), confirmLabel: t('ov.bdaySend') })
    if (!ok) return
    setState({ busy: true })
    try {
      await api('/members/' + m.id + '/birthday-send', { channel, text: text.trim() })
      setState({ ok: t('ov.bdaySent', { name: m.fullName.split(' ')[0], channel }) })
      setTimeout(onDone, 2500)
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : String(e) })
    }
  }
  return (
    <div className="ov-prayer ov-bday-send">
      <div className="ov-bday-ch" role="radiogroup" aria-label={t('ov.bdayChannel')}>
        {channels.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={channel === c} className={`d-pill ${channel === c ? 'd-pill-lime' : ''}`} onClick={() => setChannel(c)}>
            {c}
          </button>
        ))}
      </div>
      <textarea rows={3} maxLength={1200} value={text} onChange={(e) => setText(e.target.value)} />
      {state.ok ? <small className="st-billing-ok">{state.ok}</small> : state.error ? <small className="d-errors">{state.error}</small> : null}
      {!state.ok && (
        <button type="button" className="d-btn d-btn-ink" disabled={state.busy || !text.trim()} onClick={send}>
          <Send size={14} /> {state.busy ? t('ov.bdaySending') : t('ov.bdaySend')}
        </button>
      )}
    </div>
  )
}
