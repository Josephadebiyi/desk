import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Check } from 'lucide-react'
import { useT } from '../i18n'

const STEP_MS = 1700

/**
 * The log-in page's picture of ZionDesk at work: one Sunday's running order that looks after itself.
 * Each moment waits, then opens into a card with what ZionDesk did. It plays once and stays finished.
 */
export default function SundayRundown() {
  const { t, locale } = useT()
  const reduce = useReducedMotion()
  const [played, setPlayed] = useState(0)

  const time = (h: number, m: number) => new Date(2000, 0, 2, h, m).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  const usd = (n: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n)
  const moments = [
    { at: time(9, 0), what: t('auth.login.doors'), big: new Intl.NumberFormat(locale).format(248), done: t('auth.login.checkedIn') },
    { at: time(10, 45), what: t('site.timeline.offering'), big: usd(4820), done: t('site.timeline.receipts') },
    { at: time(12, 10), what: t('auth.login.newcomer'), big: 'Grace Okafor', done: t('site.timeline.callThu') },
    { at: time(18, 0), what: t('site.timeline.study'), big: t('site.timeline.invited'), done: t('site.timeline.invites') },
  ]
  const total = moments.length
  const shown = reduce ? total : played

  useEffect(() => {
    if (reduce || played >= total) return
    const id = setTimeout(() => setPlayed((n) => n + 1), played === 0 ? 900 : STEP_MS)
    return () => clearTimeout(id)
  }, [played, total, reduce])

  return (
    <div className="sunday">
      <h1>
        {t('auth.login.stageA')} <em>{t('auth.login.stageB')}</em>
      </h1>
      {/* An illustration with sample data, so it is skipped by screen readers. */}
      <ol className="sunday-list" aria-hidden="true">
        {moments.map((m, i) => {
          const done = i < shown
          const latest = i === Math.max(0, shown - 1)
          return (
            <li key={i} className={`sunday-row ${done ? 'is-done' : ''} ${latest ? 'is-latest' : ''}`}>
              <time>{m.at}</time>
              <span className="sunday-dot">{done && <Check size={11} strokeWidth={3.5} />}</span>
              <div className="sunday-card">
                <span className="sunday-what">{m.what}</span>
                <AnimatePresence initial={false}>
                  {done && (
                    <motion.div
                      className="sunday-result"
                      initial={reduce ? false : { height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                    >
                      <b>{m.big}</b>
                      <small>{m.done}</small>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
