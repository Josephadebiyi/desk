/**
 * Currencies. Shared by the browser and the server.
 *
 * - A church picks its currency at sign-up (pre-selected from the visitor's region).
 * - Giving is charged in the church's currency when Flutterwave can collect it, else USD.
 * - Visitors see prices in their own currency, picked from their location (time zone first, then browser region).
 *   African churches pay in their own currency through Flutterwave (NGN, GHS, KES, ZAR, UGX, TZS, RWF, XOF,
 *   XAF, ZMW — one Flutterwave account). Everyone else pays through Stripe in USD, EUR, GBP, CAD or AUD.
 * - The 7-day trial costs 1 in the billing currency (TRIAL_FEE).
 * - New churches are billed by location: AUD, CAD, GBP, EUR or USD (all of Africa → USD). Churches already paying in
 *   an African currency keep it, so their running subscriptions keep renewing.
 *   Local prices are set by hand (not live exchange rates) so a church's monthly bill never
 *   moves with the exchange rate. Review them a few times a year.
 */
import type { PlanKey as PlanId } from './plans'

/** Currencies Flutterwave collects in (cards + local methods). Anything else falls back to USD. */
export const FLW_CURRENCIES = ['USD', 'EUR', 'GBP', 'NGN', 'GHS', 'KES', 'ZAR', 'UGX', 'TZS', 'RWF', 'XOF', 'XAF', 'ZMW', 'MWK', 'EGP'] as const
export type FlwCurrency = (typeof FLW_CURRENCIES)[number]

/** Choices offered to churches: Flutterwave currencies plus a few common ones that fall back to USD for payments. */
export const CHURCH_CURRENCIES = [...FLW_CURRENCIES, 'CAD', 'AUD', 'BRL', 'MXN', 'INR'] as const

export const isFlwCurrency = (c: unknown): c is FlwCurrency => FLW_CURRENCIES.includes(c as FlwCurrency)

/** The currency money is actually collected in. */
export const chargeCurrency = (c: unknown): FlwCurrency => (isFlwCurrency(c) ? c : 'USD')

/** The currency ZionDesk's prices are set in. */
export const BASE_CURRENCY = 'USD' as const

/** Currencies churches are billed in: Stripe (USD, EUR, GBP, CAD, AUD) and Flutterwave (African currencies). Others → USD. */
export const BILLING_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NGN', 'GHS', 'KES', 'ZAR', 'UGX', 'TZS', 'RWF', 'XOF', 'XAF', 'ZMW'] as const
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number]
/** Charged through Stripe. */
export const STRIPE_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'] as const
export type StripeCurrency = (typeof STRIPE_CURRENCIES)[number]
export const isStripeCurrency = (c: unknown): c is StripeCurrency => STRIPE_CURRENCIES.includes(c as StripeCurrency)
/** African currencies charged through Flutterwave (one account covers all of them). */
export const AFRICAN_CURRENCIES: BillingCurrency[] = ['NGN', 'GHS', 'KES', 'ZAR', 'UGX', 'TZS', 'RWF', 'XOF', 'XAF', 'ZMW']
/** African currencies Paystack can charge (one Paystack account per country) — kept as an alternative to Flutterwave. */
export const PAYSTACK_CURRENCIES: BillingCurrency[] = ['NGN', 'GHS', 'KES', 'ZAR', 'XOF']

type PriceCurrency = BillingCurrency
/** Monthly plan prices (USD is the main price; the others are fixed, rounded local prices). */
export const PLAN_PRICES: Record<PriceCurrency, Record<PlanId, number>> = {
  EUR: { essentials: 8, plus: 19.99, max: 39.99 },
  USD: { essentials: 8.99, plus: 21.99, max: 43.99 },
  GBP: { essentials: 6.99, plus: 16.99, max: 34.99 },
  CAD: { essentials: 11.99, plus: 29.99, max: 59.99 },
  AUD: { essentials: 13.99, plus: 32.99, max: 65.99 },
  NGN: { essentials: 13000, plus: 33000, max: 66000 },
  GHS: { essentials: 129, plus: 319, max: 639 },
  KES: { essentials: 1150, plus: 2850, max: 5690 },
  ZAR: { essentials: 159, plus: 399, max: 799 },
  UGX: { essentials: 32000, plus: 80000, max: 160000 },
  TZS: { essentials: 23000, plus: 58000, max: 116000 },
  RWF: { essentials: 12500, plus: 31000, max: 62000 },
  XOF: { essentials: 5200, plus: 13100, max: 26200 },
  XAF: { essentials: 5200, plus: 13100, max: 26200 },
  ZMW: { essentials: 229, plus: 579, max: 1159 },
}

/** Currency the church's plan is billed in: its own when we have prices for it, else USD. */
export const billingCurrency = (churchCurrency: unknown): BillingCurrency =>
  BILLING_CURRENCIES.includes(churchCurrency as BillingCurrency) ? (churchCurrency as BillingCurrency) : 'USD'

/** The USD price and, when the church/visitor uses another currency we have a price for, that local price
 *  (`billed`: true when that's the currency they're actually charged in, i.e. NGN). */
export const priceWithLocal = (plan: PlanId, currency: unknown) => {
  const base = { currency: BASE_CURRENCY as string, amount: PLAN_PRICES.USD![plan] }
  const c = typeof currency === 'string' ? (currency as FlwCurrency) : 'USD'
  const amount = c !== 'USD' ? PLAN_PRICES[c as PriceCurrency]?.[plan] : undefined
  return { base, local: amount ? { currency: c as string, amount, billed: billingCurrency(c) === c } : null }
}

/** Extra designer flyer request (beyond the monthly allowance), per billing currency (≈ $10). */
export const EXTRA_DESIGN_PRICE: Record<BillingCurrency, number> = {
  USD: 10, EUR: 9, GBP: 8, CAD: 14, AUD: 15, NGN: 14500, GHS: 145, KES: 1300, ZAR: 175, UGX: 36000, TZS: 26000, RWF: 14000, XOF: 5800, XAF: 5800, ZMW: 255,
}

/** The 7-day trial costs 1 in the church's billing currency ($1, €1, £1, C$1, A$1). */
export const TRIAL_FEE = 1

export const planPrice = (plan: PlanId, churchCurrency: unknown) => {
  const currency = billingCurrency(churchCurrency)
  return { currency, amount: PLAN_PRICES[currency][plan] }
}

export const formatMoney = (amount: number, currency: string, locale = 'en-US') =>
  new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(amount)

const REGION_CURRENCY: Record<string, string> = {
  US: 'USD', GB: 'GBP', IE: 'EUR', FR: 'EUR', DE: 'EUR', ES: 'EUR', PT: 'EUR', IT: 'EUR', NL: 'EUR', BE: 'EUR', AT: 'EUR', FI: 'EUR',
  MT: 'EUR', GR: 'EUR', LU: 'EUR', SK: 'EUR', SI: 'EUR', EE: 'EUR', LV: 'EUR', LT: 'EUR', HR: 'EUR', CY: 'EUR', MC: 'EUR', AD: 'EUR', SM: 'EUR', VA: 'EUR', ME: 'EUR', XK: 'EUR',
  NG: 'NGN', GH: 'GHS', KE: 'KES', ZA: 'ZAR', UG: 'UGX', TZ: 'TZS', RW: 'RWF', ZM: 'ZMW', MW: 'MWK', EG: 'EGP',
  SN: 'XOF', CI: 'XOF', BJ: 'XOF', TG: 'XOF', BF: 'XOF', ML: 'XOF', NE: 'XOF', CM: 'XAF', GA: 'XAF', CG: 'XAF', TD: 'XAF', CF: 'XAF', GQ: 'XAF',
  CA: 'CAD', AU: 'AUD', BR: 'BRL', MX: 'MXN', IN: 'INR',
}
const TZ_REGION: Record<string, string> = {
  'Africa/Lagos': 'NG', 'Africa/Accra': 'GH', 'Africa/Nairobi': 'KE', 'Africa/Johannesburg': 'ZA', 'Africa/Kampala': 'UG', 'Africa/Dar_es_Salaam': 'TZ',
  'Africa/Kigali': 'RW', 'Africa/Lusaka': 'ZM', 'Africa/Blantyre': 'MW', 'Africa/Cairo': 'EG', 'Africa/Dakar': 'SN', 'Africa/Abidjan': 'CI', 'Africa/Douala': 'CM',
  'Europe/London': 'GB', 'Europe/Belfast': 'GB', 'Europe/Guernsey': 'GB', 'Europe/Jersey': 'GB', 'Europe/Isle_of_Man': 'GB',
  'Europe/Dublin': 'IE', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE', 'Europe/Busingen': 'DE', 'Europe/Madrid': 'ES', 'Africa/Ceuta': 'ES', 'Atlantic/Canary': 'ES',
  'Europe/Lisbon': 'PT', 'Atlantic/Madeira': 'PT', 'Atlantic/Azores': 'PT', 'Europe/Rome': 'IT', 'Europe/Amsterdam': 'NL', 'Europe/Brussels': 'BE',
  'Europe/Vienna': 'AT', 'Europe/Helsinki': 'FI', 'Europe/Mariehamn': 'FI', 'Europe/Malta': 'MT', 'Europe/Athens': 'GR', 'Europe/Luxembourg': 'LU',
  'Europe/Bratislava': 'SK', 'Europe/Ljubljana': 'SI', 'Europe/Tallinn': 'EE', 'Europe/Riga': 'LV', 'Europe/Vilnius': 'LT', 'Europe/Zagreb': 'HR',
  'Asia/Nicosia': 'CY', 'Asia/Famagusta': 'CY', 'Europe/Nicosia': 'CY', 'Europe/Monaco': 'MC', 'Europe/Andorra': 'AD', 'Europe/San_Marino': 'SM',
  'Europe/Vatican': 'VA', 'Europe/Podgorica': 'ME',
  'America/Toronto': 'CA', 'America/Vancouver': 'CA', 'America/Edmonton': 'CA', 'America/Winnipeg': 'CA', 'America/Halifax': 'CA', 'America/St_Johns': 'CA',
  'America/Regina': 'CA', 'America/Moncton': 'CA', 'America/Glace_Bay': 'CA', 'America/Goose_Bay': 'CA', 'America/Whitehorse': 'CA', 'America/Dawson': 'CA',
  'America/Yellowknife': 'CA', 'America/Iqaluit': 'CA', 'America/Swift_Current': 'CA', 'America/Dawson_Creek': 'CA', 'America/Fort_Nelson': 'CA',
  'America/Creston': 'CA', 'America/Cambridge_Bay': 'CA', 'America/Rankin_Inlet': 'CA', 'America/Resolute': 'CA', 'America/Atikokan': 'CA',
  'America/Blanc-Sablon': 'CA', 'America/Inuvik': 'CA', 'America/Nipigon': 'CA', 'America/Thunder_Bay': 'CA', 'America/Rainy_River': 'CA', 'America/Montreal': 'CA',
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Los_Angeles': 'US', 'America/Phoenix': 'US', 'America/Anchorage': 'US',
  'America/Detroit': 'US', 'Pacific/Honolulu': 'US', 'America/Boise': 'US', 'America/Indiana/Indianapolis': 'US',
}

/** Region from the time zone (Australia's zones all map to AU). */
function regionOfTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (TZ_REGION[tz]) return TZ_REGION[tz]
    if (tz.startsWith('Australia/') || tz === 'Antarctica/Macquarie') return 'AU'
  } catch {
    /* fall through */
  }
  return undefined
}

/** Local currency for a country, when ZionDesk supports it. */
export const currencyForRegion = (region: string): string | undefined => REGION_CURRENCY[region]

/** The visitor's country (ISO code), from their time zone or browser language. */
export function guessRegion(): string {
  const byZone = regionOfTimeZone()
  if (byZone) return byZone
  try {
    for (const l of navigator.languages ?? [navigator.language]) {
      const region = new Intl.Locale(l).maximize().region
      if (region) return region
    }
  } catch {
    /* fall through */
  }
  return 'US'
}

/** The visitor's local currency from their location (time zone first). Used as the church's giving currency. */
export function guessCurrency(): string {
  const byZone = regionOfTimeZone()
  if (byZone && REGION_CURRENCY[byZone]) return REGION_CURRENCY[byZone]
  try {
    for (const l of navigator.languages ?? [navigator.language]) {
      const region = new Intl.Locale(l).maximize().region
      if (region && REGION_CURRENCY[region]) return REGION_CURRENCY[region]
    }
  } catch {
    /* fall through */
  }
  return 'USD'
}

/**
 * The currency a church in this country pays ZionDesk in. Set by location only (no switching):
 * Australia → AUD, Canada → CAD, UK → GBP, euro countries → EUR, everyone else (all of Africa included) → USD.
 */
const EURO_REGIONS = new Set(Object.entries(REGION_CURRENCY).filter(([, c]) => c === 'EUR').map(([r]) => r))
export const billingCurrencyForRegion = (region: string | null | undefined): StripeCurrency => {
  const r = (region ?? '').toUpperCase()
  if (r === 'AU') return 'AUD'
  if (r === 'CA') return 'CAD'
  if (r === 'GB') return 'GBP'
  if (EURO_REGIONS.has(r)) return 'EUR'
  return 'USD'
}
/** The currency this visitor sees prices in and will be charged in. */
export const guessBillingCurrency = () => billingCurrencyForRegion(guessRegion())

/** African countries (billed in USD, collected through Flutterwave when it is set up). */
const AFRICAN_REGIONS = new Set(['NG', 'GH', 'KE', 'ZA', 'UG', 'TZ', 'RW', 'ZM', 'MW', 'EG', 'SN', 'CI', 'BJ', 'TG', 'BF', 'ML', 'NE', 'CM', 'GA', 'CG', 'TD', 'CF', 'GQ',
  'DZ', 'MA', 'TN', 'LY', 'SD', 'SS', 'ET', 'ER', 'DJ', 'SO', 'CD', 'AO', 'NA', 'BW', 'ZW', 'MZ', 'MG', 'MU', 'SC', 'KM', 'LS', 'SZ', 'GM', 'GN', 'GW', 'SL', 'LR', 'MR', 'CV', 'ST', 'BI'])
export const isAfricanRegion = (region: string | null | undefined) => AFRICAN_REGIONS.has((region ?? '').toUpperCase())

/** Quick-pick gift amounts that make sense in each currency. */
const GIFT_PRESETS: Record<string, number[]> = {
  NGN: [2000, 5000, 10000, 20000],
  GHS: [50, 100, 200, 500],
  KES: [500, 1000, 2000, 5000],
  ZAR: [100, 200, 500, 1000],
  UGX: [10000, 20000, 50000, 100000],
  TZS: [10000, 20000, 50000, 100000],
  RWF: [5000, 10000, 20000, 50000],
  XOF: [2000, 5000, 10000, 20000],
  XAF: [2000, 5000, 10000, 20000],
  ZMW: [50, 100, 200, 500],
  MWK: [5000, 10000, 20000, 50000],
  EGP: [100, 250, 500, 1000],
  INR: [500, 1000, 2000, 5000],
}
export const giftPresets = (currency: string) => GIFT_PRESETS[currency] ?? [10, 25, 50, 100]
