import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { langOfPath, LANGS, useT } from '../i18n'
import { BASE_CURRENCY, formatMoney, planPrice } from '../lib/currency'
import { publicOrigin } from '../lib/site'

const HOME = new Set(['/', ...LANGS.map((l) => `/${l.code}`)])
const LEGAL: Record<string, string> = { '/privacy': 'privacy', '/terms': 'terms', '/cookies': 'cookies', '/dpa': 'dpa', '/subprocessors': 'subprocessors', '/refunds': 'refunds', '/acceptable-use': 'aup' }

function tag(selector: string, make: () => HTMLElement, set: (el: HTMLElement) => void) {
  let el = document.head.querySelector<HTMLElement>(selector)
  if (!el) document.head.appendChild((el = make()))
  set(el)
}
const meta = (name: string, content: string) =>
  tag(`meta[name="${name}"]`, () => Object.assign(document.createElement('meta'), { name }), (el) => el.setAttribute('content', content))

/**
 * Title, description, canonical address and indexing for the page being shown. The website and its policies are
 * for search engines; sign-in, the dashboard and church forms are not.
 */
export default function PageMeta() {
  const { pathname } = useLocation()
  const { t, locale } = useT()

  useEffect(() => {
    const path = pathname.replace(/\/+$/, '') || '/'
    const home = HOME.has(path)
    const { amount, currency } = planPrice('essentials', BASE_CURRENCY)
    const name = home
      ? null
      : path === '/download'
        ? t('dl.title')
        : path === '/legal'
          ? t('legal.hub.title')
          : LEGAL[path]
            ? t(`legal.docs.${LEGAL[path]}`)
            : path === '/login'
              ? t('site.nav.login')
              : path === '/register'
                ? t('auth.signUp')
                : ''
    document.title = home ? t('site.metaTitle') : !name ? 'ZionDesk' : name.includes('ZionDesk') ? name : `${name} | ZionDesk`
    meta('description', t('site.metaDesc', { price: formatMoney(amount, currency, locale) }))
    const listed = home || path === '/download' || path === '/register' || path === '/legal' || path in LEGAL
    meta('robots', listed ? 'index, follow, max-image-preview:large' : 'noindex, follow')
    // One address per page: /es etc. for the translated website, "/" for English.
    const lang = langOfPath(path)
    const url = publicOrigin() + (home ? (lang ? `/${lang}` : '/') : path)
    if (listed) tag('link[rel="canonical"]', () => Object.assign(document.createElement('link'), { rel: 'canonical' }), (el) => el.setAttribute('href', url))
    else document.head.querySelector('link[rel="canonical"]')?.remove()
  }, [pathname, t, locale])

  return null
}
