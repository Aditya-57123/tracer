/**
 * Two-way sync between the UI store and the URL hash:
 *   #/files?area=Office&year=2024&q=invoice&mode=text
 *   #/settings/appearance
 * View or filter changes push a history entry (Back works); typing in the
 * search box only replaces the current entry.
 */
import { paramsToFilters } from './filters'
import type { SearchMode } from './api'
import { isView, selectQuery, useUI, type View } from '@/store/ui'

const MODES: SearchMode[] = ['all', 'names', 'text', 'photos']

interface Route {
  view: View
  sub: string
  query: string
}

function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '')
  const [path, query = ''] = raw.split('?')
  const [v = 'home', ...rest] = path.split('/')
  return {
    view: isView(v) ? v : 'home',
    sub: rest.map(decodeURIComponent).join('/'),
    query,
  }
}

function buildHash(view: View, sub: string, query: string): string {
  const path = sub ? `${view}/${sub.split('/').map(encodeURIComponent).join('/')}` : view
  return `#/${path}${query ? `?${query}` : ''}`
}

function currentHash() {
  const s = useUI.getState()
  return buildHash(s.view, s.sub, selectQuery(s))
}

let applying = false

function applyHash() {
  const r = parseHash(window.location.hash)
  const sp = new URLSearchParams(r.query)
  const modeParam = sp.get('mode') as SearchMode | null
  applying = true
  useUI.setState({
    view: r.view,
    sub: r.sub,
    filters: paramsToFilters(sp),
    q: sp.get('q') ?? '',
    mode: modeParam && MODES.includes(modeParam) ? modeParam : 'all',
    selection: new Set(),
    anchor: null,
    viewer: null,
  })
  applying = false
}

export function startRouter(): () => void {
  if (window.location.hash && window.location.hash !== '#' && window.location.hash !== '#/') applyHash()
  else history.replaceState(null, '', currentHash())

  let last = useUI.getState()
  const unsub = useUI.subscribe((s) => {
    const prev = last
    last = s
    if (applying) return
    if (s.view === prev.view && s.sub === prev.sub && s.filters === prev.filters && s.q === prev.q && s.mode === prev.mode) return
    const next = currentHash()
    if (next === window.location.hash) return
    const navigational = s.view !== prev.view || s.sub !== prev.sub || s.filters !== prev.filters || s.mode !== prev.mode
    if (navigational) history.pushState(null, '', next)
    else history.replaceState(null, '', next)
  })
  const onPop = () => applyHash()
  window.addEventListener('popstate', onPop)
  return () => {
    unsub()
    window.removeEventListener('popstate', onPop)
  }
}
