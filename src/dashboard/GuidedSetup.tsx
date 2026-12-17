import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowLeft, ArrowRight, Building2, Check, Network, Plus, QrCode, UserPlus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import GrainField from '../components/GrainField'
import { LangMenu } from '../i18n/Flags'
import { useT } from '../i18n'
import { ChannelIcon } from './Channels'
import { DEPARTMENTS } from './seed'
import { useWorkspace, type Channel } from './workspace'
import './setup.css'

type Step = 'days' | 'times' | 'teams' | 'place' | 'reach'
interface Service {
  id: number
  /** 0 = Sunday … 6 = Saturday */
  day: number
  name: string
  start: string
}

const WEEKS = 8
/** Monday first, Sunday last, the way a church week reads. */
const WEEK = [1, 2, 3, 4, 5, 6, 0]
const MORE_TEAMS = ['Choir', 'Security', 'Hospitality', 'Protocol', 'Evangelism', 'Men', 'Women']

const pad = (n: number) => String(n).padStart(2, '0')
/** Two hours after the start, staying on the same day. */
const endOf = (start: string) => {
  const [h, m] = start.split(':').map(Number)
  return h >= 22 ? '23:59' : `${pad(h + 2)}:${pad(m)}`
}
/** The next `WEEKS` dates of a weekday, from today. */
const datesOf = (day: number) =>
  Array.from({ length: WEEKS }, (_, w) => {
    const d = new Date()
    d.setDate(d.getDate() + ((day - d.getDay() + 7) % 7) + w * 7)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  })

/**
 * First-run setup: five short questions, one at a time, that fill in the calendar, teams, locations and message
 * channels so a new church doesn't have to find each settings page. Everything can be changed later.
 */
export default function GuidedSetup() {
  const { t, locale } = useT()
  const navigate = useNavigate()
  const reduce = useReducedMotion()
  const { settings, updateSettings, saveEvent, events, channels, setChannel } = useWorkspace()

  const presets = t('setup.presets').split('|')
  const nextId = useRef(1)
  const suggest = (day: number): Service => ({
    id: nextId.current++,
    day,
    name: day === 0 ? presets[0] : day === 3 ? presets[1] : day === 5 ? presets[2] : day === 6 ? presets[3] : presets[5],
    start: day === 0 ? '09:00' : day === 6 ? '16:00' : '18:30',
  })

  const reachable = channels.filter((c) => c.included)
  const steps: Step[] = ['days', 'times', 'teams', 'place', ...(reachable.length > 1 ? (['reach'] as const) : [])]
  const [at, setAt] = useState(0)
  const [dir, setDir] = useState(1)
  const [services, setServices] = useState<Service[]>(() => [suggest(0)])
  const [remind, setRemind] = useState(false)
  const [teams, setTeams] = useState<string[]>(settings.departments.length ? settings.departments : DEPARTMENTS)
  const [offered, setOffered] = useState<string[]>(() => [...new Set([...settings.departments, ...DEPARTMENTS, ...MORE_TEAMS])])
  const [many, setMany] = useState(settings.branches.length > 1)
  const [places, setPlaces] = useState<string[]>(settings.branches.length > 1 ? settings.branches : [])
  const [ways, setWays] = useState<Partial<Record<Channel, boolean>>>(() => Object.fromEntries(reachable.map((c) => [c.id, c.on])))
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [state, setState] = useState<'ask' | 'saving' | 'done'>('ask')
  const [added, setAdded] = useState(0)

  const step = steps[at]
  const days = WEEK.filter((d) => services.some((s) => s.day === d))
  const ordered = useMemo(() => WEEK.flatMap((d) => services.filter((s) => s.day === d).sort((a, b) => a.start.localeCompare(b.start))), [services])
  // 4 Jan 2026 is a Sunday: any week gives the day names in the visitor's language.
  const dayName = (d: number, style: 'long' | 'short' = 'long') => new Date(2026, 0, 4 + d).toLocaleDateString(locale, { weekday: style })
  const clock = (s: string) => new Date(2026, 0, 4, ...(s.split(':').map(Number) as [number, number])).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })

  // Move the reader (and screen readers) to the new question.
  const question = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    question.current?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  }, [at, state])

  const go = (to: number) => {
    setError('')
    setDraft('')
    setDir(to > at ? 1 : -1)
    setAt(to)
  }
  const next = () => {
    if (step === 'times' && services.some((s) => !s.name.trim() || !s.start)) return setError(t('setup.needName'))
    let list = places
    if (step === 'place' && many) {
      // A name typed but not added yet still counts.
      if (draft.trim() && !places.includes(draft.trim())) setPlaces((list = [...places, draft.trim()]))
      if (!list.length) return setError(t('setup.needPlace'))
    }
    if (step === 'teams') addTeam(draft)
    if (at < steps.length - 1) go(at + 1)
    else void finish(list)
  }

  const toggleDay = (day: number) => setServices((all) => (all.some((s) => s.day === day) ? all.filter((s) => s.day !== day) : [...all, suggest(day)]))
  const patch = (id: number, p: Partial<Service>) => setServices((all) => all.map((s) => (s.id === id ? { ...s, ...p } : s)))
  const addTeam = (raw: string) => {
    const name = raw.trim().slice(0, 40)
    if (!name) return
    const known = offered.find((x) => x.toLowerCase() === name.toLowerCase())
    if (!known) setOffered((o) => [...o, name])
    setTeams((all) => (all.includes(known ?? name) ? all : [...all, known ?? name]))
    setDraft('')
  }

  const finish = async (locations: string[]) => {
    setState('saving')
    setError('')
    try {
      for (const c of reachable) if (ways[c.id] !== undefined && ways[c.id] !== c.on) await setChannel(c.id, ways[c.id]!)
      let count = 0
      for (const s of ordered)
        for (const date of datesOf(s.day)) {
          // Running setup again never doubles a service that is already in the calendar.
          if (events.some((e) => e.date === date && e.start === s.start && e.title === s.name.trim())) continue
          saveEvent({ title: s.name.trim(), date, start: s.start, end: endOf(s.start), mode: 'In person', location: '', googleMeet: false, audience: { type: 'all', value: '' }, invited: 0, attendance: null, notes: '', remind })
          count++
        }
      setAdded(count)
      updateSettings({ departments: teams, ...(many ? { branches: locations } : {}) })
      // A moment to see the week come together, then the result.
      await new Promise((r) => setTimeout(r, reduce ? 0 : 1100))
      setState('done')
    } catch (e) {
      console.error('[setup]', e)
      setError(e instanceof Error && e.message ? e.message : t('setup.error'))
      setState('ask')
    }
  }
  const leave = (to: string) => {
    updateSettings({ setupDone: true })
    navigate(to, { replace: true })
  }

  const slide = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : { initial: { opacity: 0, x: 48 * dir }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: -48 * dir } }

  return (
    <div className="gs">
      <aside className="gs-panel" aria-hidden="true">
        <GrainField tone="night" seed={2.7} />
        <img src="/brand/logo-lime.webp" alt="" className="gs-logo" />
        <div className="gs-week">
          <h2>{t('setup.buildTitle')}</h2>
          {!ordered.length && <p>{t('setup.buildEmpty')}</p>}
          <ul>
            <AnimatePresence initial={false}>
              {ordered.map((s) => (
                <motion.li
                  key={s.id}
                  layout={!reduce}
                  initial={reduce ? false : { opacity: 0, y: 16, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.97 }}
                  transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
                >
                  <span>{dayName(s.day, 'short')}</span>
                  <b>{s.name || '…'}</b>
                  <small>{clock(s.start)}</small>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          <div className="gs-facts">
            {(at >= 2 || state !== 'ask') && <span>{t('setup.teams', { count: teams.length })}</span>}
            {(at >= 3 || state !== 'ask') && <span>{t('setup.places', { count: many ? Math.max(1, places.length) : 1 })}</span>}
            {(at >= 4 || state !== 'ask') && reachable.filter((c) => ways[c.id]).map((c) => <ChannelIcon key={c.id} id={c.id} size={18} />)}
          </div>
        </div>
      </aside>

      <main className="gs-main">
        <div className="gs-top">
          {state === 'ask' && (
            <div className="gs-progress" role="progressbar" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={at + 1} aria-label={t('setup.step', { n: at + 1, total: steps.length })}>
              {steps.map((s, i) => (
                <i key={s} className={i <= at ? 'is-on' : ''} />
              ))}
            </div>
          )}
          <LangMenu />
        </div>

        <AnimatePresence mode="wait" initial={false}>
          {state === 'saving' ? (
            <motion.div key="saving" className="gs-body gs-center" {...slide} role="status">
              <span className="gs-spin" />
              <h1 ref={question} tabIndex={-1}>{t('setup.saving')}</h1>
            </motion.div>
          ) : state === 'done' ? (
            <motion.div key="done" className="gs-body" {...slide} transition={{ duration: 0.35 }}>
              <span className="gs-done">
                <Check size={26} strokeWidth={3} />
              </span>
              <h1 ref={question} tabIndex={-1}>{t('setup.doneQ', { church: settings.churchName })}</h1>
              <p className="gs-hint">{t('setup.doneH', { events: added })}</p>
              <h2 className="gs-sub">{t('setup.nextQ')}</h2>
              <div className="gs-cards">
                <button type="button" className="gs-card" onClick={() => leave('/dashboard/members')}>
                  <UserPlus size={22} />
                  <span>
                    <b>{t('setup.addMembers')}</b>
                    <small>{t('setup.addMembersH')}</small>
                  </span>
                  <ArrowRight size={18} />
                </button>
                <button type="button" className="gs-card" onClick={() => leave('/dashboard/links')}>
                  <QrCode size={22} />
                  <span>
                    <b>{t('setup.share')}</b>
                    <small>{t('setup.shareH')}</small>
                  </span>
                  <ArrowRight size={18} />
                </button>
              </div>
              <button type="button" className="gs-text" onClick={() => leave('/dashboard')}>
                {t('setup.look')}
              </button>
            </motion.div>
          ) : (
            <motion.form
              key={step}
              className="gs-body"
              {...slide}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              onSubmit={(e: FormEvent) => {
                e.preventDefault()
                next()
              }}
            >
              <h1 ref={question} tabIndex={-1}>{t(`setup.${step}Q`)}</h1>
              {step !== 'place' && <p className="gs-hint">{t(`setup.${step}H`)}</p>}

              {step === 'days' && (
                <div className="gs-days">
                  {WEEK.map((d) => (
                    <button key={d} type="button" aria-pressed={days.includes(d)} className={days.includes(d) ? 'is-on' : ''} onClick={() => toggleDay(d)}>
                      {dayName(d)} {days.includes(d) && <Check size={17} strokeWidth={2.5} />}
                    </button>
                  ))}
                </div>
              )}

              {step === 'times' && (
                <>
                  <div className="gs-times">
                    {days.map((d) => (
                      <fieldset key={d}>
                        <legend>{dayName(d)}</legend>
                        {services.filter((s) => s.day === d).map((s) => (
                          <div key={s.id} className="gs-time">
                            <input list="gs-presets" value={s.name} maxLength={80} onChange={(e) => patch(s.id, { name: e.target.value })} aria-label={t('setup.name')} placeholder={t('setup.name')} />
                            <input type="time" value={s.start} onChange={(e) => patch(s.id, { start: e.target.value })} aria-label={t('setup.starts')} required />
                            {services.filter((x) => x.day === d).length > 1 && (
                              <button type="button" className="gs-x" aria-label={t('setup.remove', { name: s.name })} onClick={() => setServices((all) => all.filter((x) => x.id !== s.id))}>
                                <X size={16} />
                              </button>
                            )}
                          </div>
                        ))}
                        <button type="button" className="gs-text" onClick={() => setServices((all) => [...all, { ...suggest(d), name: d === 0 ? presets[0] : '', start: d === 0 ? '11:30' : '19:00' }])}>
                          <Plus size={15} /> {t('setup.more', { day: dayName(d) })}
                        </button>
                      </fieldset>
                    ))}
                    <datalist id="gs-presets">
                      {presets.map((p) => (
                        <option key={p} value={p} />
                      ))}
                    </datalist>
                  </div>
                  <label className="gs-check">
                    <input type="checkbox" role="switch" checked={remind} onChange={(e) => setRemind(e.target.checked)} /> {t('setup.remind')}
                  </label>
                </>
              )}

              {step === 'teams' && (
                <>
                  <div className="gs-chips">
                    {offered.map((x) => (
                      <button key={x} type="button" aria-pressed={teams.includes(x)} className={teams.includes(x) ? 'is-on' : ''} onClick={() => setTeams((all) => (all.includes(x) ? all.filter((y) => y !== x) : [...all, x]))}>
                        {teams.includes(x) && <Check size={15} strokeWidth={2.5} />} {x}
                      </button>
                    ))}
                  </div>
                  <Adder value={draft} onChange={setDraft} onAdd={addTeam} label={t('setup.addTeam')} />
                </>
              )}

              {step === 'place' && (
                <>
                  <div className="gs-cards" role="radiogroup" aria-label={t('setup.placeQ')}>
                    {([[false, Building2, 'one'], [true, Network, 'many']] as const).map(([v, Icon, k]) => (
                      <button key={k} type="button" role="radio" aria-checked={many === v} className={`gs-card ${many === v ? 'is-on' : ''}`} onClick={() => { setMany(v); setError('') }}>
                        <Icon size={22} />
                        <span>
                          <b>{t(`setup.${k}`)}</b>
                          <small>{t(`setup.${k}H`)}</small>
                        </span>
                        {many === v && <Check size={18} strokeWidth={2.5} />}
                      </button>
                    ))}
                  </div>
                  <AnimatePresence initial={false}>
                    {many && (
                      <motion.div initial={reduce ? false : { height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
                        <div className="gs-chips gs-places">
                          {places.map((x) => (
                            <button key={x} type="button" className="is-on" aria-label={t('setup.remove', { name: x })} onClick={() => setPlaces((all) => all.filter((y) => y !== x))}>
                              {x} <X size={14} />
                            </button>
                          ))}
                        </div>
                        <Adder
                          value={draft}
                          onChange={setDraft}
                          label={t('setup.addPlace')}
                          onAdd={(v) => {
                            const name = v.trim().slice(0, 60)
                            if (name && !places.some((p) => p.toLowerCase() === name.toLowerCase())) setPlaces((all) => [...all, name])
                            setDraft('')
                            setError('')
                          }}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </>
              )}

              {step === 'reach' && (
                <div className="gs-cards">
                  {reachable.map((c) => {
                    const last = ways[c.id] && reachable.filter((x) => ways[x.id]).length === 1
                    return (
                      <label key={c.id} className={`gs-card ${ways[c.id] ? 'is-on' : ''}`}>
                        <ChannelIcon id={c.id} size={22} />
                        <span>
                          <b>{t(`msg.ch.name.${c.id}`)}</b>
                          {last && <small>{t('msg.ch.last')}</small>}
                        </span>
                        <input type="checkbox" role="switch" checked={Boolean(ways[c.id])} disabled={last} onChange={(e) => setWays((w) => ({ ...w, [c.id]: e.target.checked }))} />
                      </label>
                    )
                  })}
                </div>
              )}

              {error && <p className="gs-error" role="alert">{error}</p>}

              <div className="gs-nav">
                {at > 0 ? (
                  <button type="button" className="gs-back" onClick={() => go(at - 1)}>
                    <ArrowLeft size={17} /> {t('setup.back')}
                  </button>
                ) : (
                  <button type="button" className="gs-back" onClick={() => leave('/dashboard')}>
                    {t('setup.skip')}
                  </button>
                )}
                <button type="submit" className="gs-next" disabled={step === 'days' && !days.length}>
                  {t('setup.next')} <ArrowRight size={17} />
                </button>
              </div>
            </motion.form>
          )}
        </AnimatePresence>
      </main>
    </div>
  )
}

function Adder({ value, onChange, onAdd, label }: { value: string; onChange: (v: string) => void; onAdd: (v: string) => void; label: string }) {
  const { t } = useT()
  return (
    <div className="gs-add">
      <input
        value={value}
        maxLength={60}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Enter adds the name; with nothing typed it continues to the next question.
          if (e.key === 'Enter' && value.trim()) {
            e.preventDefault()
            onAdd(value)
          }
        }}
        placeholder={label}
        aria-label={label}
      />
      <button type="button" disabled={!value.trim()} onClick={() => onAdd(value)}>
        <Plus size={16} /> {t('setup.add')}
      </button>
    </div>
  )
}
