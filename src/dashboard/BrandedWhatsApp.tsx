import { BadgeCheck, Clock, Link2Off } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { WhatsAppLogo } from '../components/WhatsApp'
import { useT } from '../i18n'
import { api } from '../lib/api'
import { useMembers } from './store'
import { useWorkspace } from './workspace'

type Status =
  | { available: boolean; setup: { appId: string; configId: string } | null; connected: false }
  | { available: boolean; setup: { appId: string; configId: string } | null; connected: true; phone: string; name: string; templateStatus: string; ready: boolean }

type FBLogin = (cb: (r: { authResponse?: { code?: string } | null }) => void, opts: Record<string, unknown>) => void
declare global {
  interface Window {
    FB?: { init: (o: Record<string, unknown>) => void; login: FBLogin }
    fbAsyncInit?: () => void
  }
}

/** Loads Meta's JavaScript SDK once (only when someone clicks Connect). */
let sdk: Promise<void> | null = null
function loadSdk(appId: string) {
  sdk ??= new Promise<void>((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: 'v21.0' })
      resolve()
    }
    const s = document.createElement('script')
    s.src = 'https://connect.facebook.net/en_US/sdk.js'
    s.async = true
    s.crossOrigin = 'anonymous'
    s.onerror = () => {
      sdk = null
      reject(new Error('sdk'))
    }
    document.body.appendChild(s)
  })
  return sdk
}

/** Whether churches can connect Branded WhatsApp yet (until then the limit message doesn't point to it). */
export function useBrandedAvailable() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let live = true
    api<Status>('/whatsapp/branded').then(
      (s) => live && setOn(s.available || s.connected),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [])
  return on
}

/**
 * Branded WhatsApp: the church connects its own WhatsApp Business number through Meta's signup window.
 * Messages then go out from the church's own number and name, with no ZionDesk limit (Meta bills the church).
 */
export function BrandedWhatsApp() {
  const { t } = useT()
  const { role } = useMembers()
  const { reloadChannels } = useWorkspace()
  const admin = role === 'admin'
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      setStatus(await api<Status>('/whatsapp/branded'))
    } catch {
      setStatus(null)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const connect = async () => {
    if (!status?.setup) return
    setBusy(true)
    setError('')
    const { appId, configId } = status.setup
    try {
      await loadSdk(appId)
    } catch {
      setBusy(false)
      return setError(t('bw.sdkError'))
    }
    // Meta's window posts the WhatsApp account and phone number ids; FB.login returns a one-time code.
    let ids: { waba_id?: string; phone_number_id?: string } = {}
    const onMessage = (e: MessageEvent) => {
      if (!/(^|\.)facebook\.com$/.test(new URL(e.origin).hostname)) return
      try {
        const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data
        if (d?.type === 'WA_EMBEDDED_SIGNUP' && d.data?.phone_number_id) ids = d.data
        if (d?.type === 'WA_EMBEDDED_SIGNUP' && d.event === 'CANCEL') setError(t('bw.cancelled'))
      } catch {
        /* other messages */
      }
    }
    window.addEventListener('message', onMessage)
    window.FB!.login(
      (r) => {
        const code = r.authResponse?.code
        // The ids message can arrive just after the login callback.
        window.setTimeout(async () => {
          window.removeEventListener('message', onMessage)
          if (!code || !ids.phone_number_id || !ids.waba_id) {
            setBusy(false)
            if (!code) setError((e) => e || t('bw.cancelled'))
            else setError(t('bw.noNumber'))
            return
          }
          try {
            setStatus(await api<Status>('/whatsapp/branded', { code, wabaId: ids.waba_id, phoneNumberId: ids.phone_number_id }))
            await reloadChannels()
          } catch (err) {
            setError(err instanceof Error ? err.message : t('common.somethingWrong'))
          } finally {
            setBusy(false)
          }
        }, 800)
      },
      { config_id: configId, response_type: 'code', override_default_response_type: true, extras: { setup: {}, sessionInfoVersion: '3' } },
    )
  }

  const disconnect = async () => {
    if (!window.confirm(t('bw.confirmDisconnect'))) return
    setBusy(true)
    setError('')
    try {
      setStatus(await api<Status>('/whatsapp/branded', undefined, 'DELETE'))
      await reloadChannels()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.somethingWrong'))
    } finally {
      setBusy(false)
    }
  }

  if (!status) return null
  const connected = status.connected

  return (
    <section className={`d-panel bw ${connected ? 'is-connected' : ''}`} aria-labelledby="bw-title">
      <span className="bw-logo" aria-hidden="true">
        <WhatsAppLogo size={26} />
      </span>
      <div className="bw-main">
        <h2 id="bw-title">{t('bw.title')}</h2>
        {!connected ? (
          <>
            <p>{t('bw.sub')}</p>
            {admin && status.available && <p className="bw-steps">{t('bw.steps')}</p>}
            {!status.available && <p className="bw-soon">{t('bw.soon')}</p>}
          </>
        ) : (
          <>
            <p className="bw-number">
              <b>{status.name}</b> <span>{status.phone}</span>
            </p>
            <p className={`bw-state ${status.ready ? 'is-ready' : status.templateStatus === 'REJECTED' ? 'is-bad' : ''}`}>
              {status.ready ? <BadgeCheck size={15} /> : <Clock size={15} />}
              {status.ready ? t('bw.ready') : status.templateStatus === 'REJECTED' ? t('bw.rejected') : t('bw.pending')}
            </p>
          </>
        )}
        {error && (
          <p className="bw-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {admin && !connected && status.available && (
        <button type="button" className="d-btn d-btn-ink bw-go" disabled={busy} onClick={connect}>
          <WhatsAppLogo size={15} mono /> {busy ? t('bw.connecting') : t('bw.connect')}
        </button>
      )}
      {admin && connected && (
        <button type="button" className="d-btn bw-off" disabled={busy} onClick={disconnect}>
          <Link2Off size={14} /> {t('bw.disconnect')}
        </button>
      )}
    </section>
  )
}
