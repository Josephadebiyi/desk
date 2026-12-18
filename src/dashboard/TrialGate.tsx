import { Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { formatMoney, guessBillingCurrency, guessRegion, PLAN_PRICES, TRIAL_FEE, type BillingCurrency } from '../lib/currency'
import type { PlanKey } from '../lib/plans'
import { useT } from '../i18n'
import { useMembers } from './store'
import { useWorkspace } from './workspace'

const PLANS: { id: PlanKey; name: string }[] = [
  { id: 'essentials', name: 'Essentials' },
  { id: 'plus', name: 'Ministry Plus' },
  { id: 'max', name: 'Ministry Max' },
]

/**
 * New churches start here: pick a plan and pay 1 (in their billing currency, set by location) for a 7-day trial.
 * Stripe then moves them onto the plan automatically when the trial ends.
 */
export default function TrialGate() {
  const { t, locale } = useT()
  const { role } = useMembers()
  const { settings, reload } = useWorkspace()
  const [params] = useSearchParams()
  const returned = params.get('trial')
  const [plan, setPlan] = useState<PlanKey>((settings.plan as PlanKey) || 'essentials')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(returned === 'failed' ? t('trialGate.failed') : '')
  // The billing currency is fixed by location (or already saved on the church); there is no switching.
  const currency = (settings.billingCurrency as BillingCurrency | null) ?? guessBillingCurrency()
  const money = (n: number) => formatMoney(n, currency, locale)
  const fee = money(TRIAL_FEE)

  // Back from the payment page: the payment is confirmed by a webhook, which takes a few seconds.
  useEffect(() => {
    if (returned !== 'started') return
    const id = window.setInterval(() => void reload(), 3000)
    return () => window.clearInterval(id)
  }, [returned, reload])

  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await api<{ link: string }>('/billing/trial', { plan, country: guessRegion() })
      window.location.href = r.link
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.somethingWrong'))
      setBusy(false)
    }
  }

  if (returned === 'started')
    return (
      <div className="d-page">
        <section className="d-panel d-paywall" role="status">
          <span className="spinner dark" />
          <h1>{t('trialGate.confirming')}</h1>
          <p>{t('trialGate.confirmingText')}</p>
        </section>
      </div>
    )

  return (
    <div className="d-page">
      <section className="d-panel trial-gate">
        <h1>{t('trialGate.title', { fee })}</h1>
        <p className="trial-gate-sub">{t('trialGate.sub', { fee })}</p>
        {role === 'admin' ? (
          <>
            <div className="trial-plans" role="radiogroup" aria-label={t('trialGate.choose')}>
              {PLANS.map((p) => (
                <button key={p.id} type="button" role="radio" aria-checked={plan === p.id} className={`trial-plan ${plan === p.id ? 'is-on' : ''}`} onClick={() => setPlan(p.id)}>
                  <span className="trial-plan-dot">{plan === p.id && <Check size={13} strokeWidth={3} />}</span>
                  <b>{p.name}</b>
                  <span>{t('trialGate.then', { price: money(PLAN_PRICES[currency][p.id]) })}</span>
                </button>
              ))}
            </div>
            {error && <p className="trial-gate-error" role="alert">{error}</p>}
            <button type="button" className="d-btn d-btn-ink trial-gate-go" disabled={busy} onClick={start}>
              {busy ? t('common.loading') : t('trialGate.start', { fee })}
            </button>
            <small className="trial-gate-note">{t('trialGate.note', { price: money(PLAN_PRICES[currency][plan]), fee })}</small>
          </>
        ) : (
          <p className="d-muted">{t('trialGate.askAdmin')}</p>
        )}
      </section>
    </div>
  )
}
