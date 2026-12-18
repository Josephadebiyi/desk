import { useEffect, useState } from 'react'
import { remote, supabase } from './supabase'

let cache: Promise<boolean> | null = null
/**
 * Whether to show "Continue with Google". Shown whenever Supabase is connected, unless Supabase's own settings say
 * Google sign-in is switched off. A slow or failed settings check no longer hides the buttons.
 */
export function useGoogleEnabled() {
  const [on, setOn] = useState(remote)
  useEffect(() => {
    if (!remote || !supabase) return
    const url = import.meta.env.VITE_SUPABASE_URL as string
    const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string
    cache ??= fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } })
      .then((r) => (r.ok ? r.json() : {}))
      .then((s: { external?: { google?: boolean } }) => s.external?.google !== false)
      .catch(() => true)
    cache.then(setOn)
  }, [])
  return on
}
