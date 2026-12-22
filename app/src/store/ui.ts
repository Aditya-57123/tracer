import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Density, SearchMode, SortKey, ThemeName } from '@/lib/api'
import { emptyFilters, removeFilter, toggleFilter, type Filters } from '@/lib/filters'

export const VIEWS = ['home', 'search', 'map', 'files', 'folders', 'timeline', 'dups', 'settings'] as const
export type View = (typeof VIEWS)[number]
export const isView = (v: string): v is View => (VIEWS as readonly string[]).includes(v)

export type Layout = 'grid' | 'list'

/** A paged result list the viewer can walk through (Files view): prev/next work across all pages. */
export interface ViewerSource {
  qs: string
  sort: SortKey
  total: number
  index: number
}

export interface ViewerState {
  id: number
  /** Ordered ids of the context it was opened from (for prev/next). */
  ids: number[]
  source?: ViewerSource
}

export interface UIState {
  // navigation (mirrored into the URL hash)
  view: View
  filters: Filters
  q: string
  mode: SearchMode
  sort: SortKey
  /** Optional sub-section, e.g. settings tab or folders path. */
  sub: string

  // files view
  layout: Layout
  selection: Set<number>
  anchor: number | null

  viewer: ViewerState | null

  // chrome
  sidebarCollapsed: boolean
  filtersOpen: boolean
  /** Narrow windows: the filter panel is a drawer over the content (session only). */
  filterDrawer: boolean
  /** Narrow windows: the sidebar was expanded on purpose (session only). */
  sidebarPeek: boolean
  paletteOpen: boolean
  /** First-run wizard dismissed for this session ("Skip for now"). */
  wizardDismissed: boolean

  // appearance (persisted + synced to /api/settings)
  theme: ThemeName
  accent: string
  density: Density

  go: (view: View, sub?: string) => void
  setQ: (q: string) => void
  setMode: (m: SearchMode) => void
  setSort: (s: SortKey) => void
  setFilters: (f: Filters) => void
  toggle: (key: string, value: string) => void
  remove: (key: string, value?: string) => void
  clearFilters: () => void
  /** Replace filters and jump to Files. */
  openFiles: (f: Filters, q?: string) => void

  setLayout: (l: Layout) => void
  setSelection: (s: Set<number>, anchor?: number | null) => void
  clearSelection: () => void

  openViewer: (id: number, ids?: number[], source?: ViewerSource) => void
  closeViewer: () => void

  setSidebarCollapsed: (v: boolean) => void
  setFiltersOpen: (v: boolean) => void
  setFilterDrawer: (v: boolean) => void
  setSidebarPeek: (v: boolean) => void
  setPaletteOpen: (v: boolean) => void
  setWizardDismissed: (v: boolean) => void

  setTheme: (t: ThemeName) => void
  setAccent: (a: string) => void
  setDensity: (d: Density) => void
}

export const DEFAULT_ACCENT = '#6d8cff'

export const useUI = create<UIState>()(
  persist(
    (set) => ({
      view: 'home',
      filters: emptyFilters(),
      q: '',
      mode: 'all',
      sort: 'date',
      sub: '',

      layout: 'grid',
      selection: new Set(),
      anchor: null,
      viewer: null,

      sidebarCollapsed: false,
      filtersOpen: true,
      filterDrawer: false,
      sidebarPeek: false,
      paletteOpen: false,
      wizardDismissed: false,

      theme: 'dark',
      accent: DEFAULT_ACCENT,
      density: 'comfortable',

      go: (view, sub = '') => set({ view, sub, viewer: null, filterDrawer: false }),
      setQ: (q) => set({ q, selection: new Set(), anchor: null }),
      setMode: (mode) => set({ mode, selection: new Set(), anchor: null }),
      setSort: (sort) => set({ sort }),
      setFilters: (filters) => set({ filters, selection: new Set(), anchor: null }),
      toggle: (key, value) => set((s) => ({ filters: toggleFilter(s.filters, key, value), selection: new Set(), anchor: null })),
      remove: (key, value) => set((s) => ({ filters: removeFilter(s.filters, key, value), selection: new Set(), anchor: null })),
      clearFilters: () => set({ filters: emptyFilters(), selection: new Set(), anchor: null }),
      openFiles: (filters, q) =>
        set((s) => ({ filters, q: q ?? s.q, view: 'files', sub: '', selection: new Set(), anchor: null, viewer: null, filterDrawer: false })),

      setLayout: (layout) => set({ layout }),
      setSelection: (selection, anchor) => set((s) => ({ selection, anchor: anchor === undefined ? s.anchor : anchor })),
      clearSelection: () => set({ selection: new Set(), anchor: null }),

      openViewer: (id, ids, source) => set({ viewer: { id, ids: ids ?? [id], source } }),
      closeViewer: () => set({ viewer: null }),

      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      setFiltersOpen: (filtersOpen) => set({ filtersOpen }),
      setFilterDrawer: (filterDrawer) => set({ filterDrawer }),
      setSidebarPeek: (sidebarPeek) => set({ sidebarPeek }),
      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
      setWizardDismissed: (wizardDismissed) => set({ wizardDismissed }),

      setTheme: (theme) => set({ theme }),
      setAccent: (accent) => set({ accent }),
      setDensity: (density) => set({ density }),
    }),
    {
      name: 'tracer-ui',
      version: 1,
      partialize: (s) => ({
        theme: s.theme,
        accent: s.accent,
        density: s.density,
        layout: s.layout,
        sort: s.sort,
        sidebarCollapsed: s.sidebarCollapsed,
        filtersOpen: s.filtersOpen,
      }),
    },
  ),
)

/** Current filter querystring (without '?'), including search text and mode. */
export function selectQuery(s: Pick<UIState, 'filters' | 'q' | 'mode'>): string {
  const sp = new URLSearchParams()
  const f = s.filters
  for (const [k, v] of Object.entries(f)) {
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, x))
    else if (v) sp.set(k, v)
  }
  if (s.q.trim()) sp.set('q', s.q.trim())
  if (s.mode !== 'all' && s.q.trim()) sp.set('mode', s.mode)
  return sp.toString()
}

/** Filter-only querystring (no search text). */
export function selectFilterQuery(s: Pick<UIState, 'filters'>): string {
  return selectQuery({ filters: s.filters, q: '', mode: 'all' })
}

export const useQueryString = () => useUI((s) => selectQuery(s))

const narrowFilters = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1279px)').matches
const narrowSidebar = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1099px)').matches

/** Toggle the filter panel: a column on wide windows, a drawer on narrow ones. */
export function toggleFilters() {
  const s = useUI.getState()
  if (narrowFilters()) s.setFilterDrawer(!s.filterDrawer)
  else s.setFiltersOpen(!s.filtersOpen)
}

/** Toggle the sidebar; on narrow windows it starts collapsed and expanding is per-session. */
export function toggleSidebar() {
  const s = useUI.getState()
  if (narrowSidebar()) {
    const expanded = s.sidebarPeek && !s.sidebarCollapsed
    useUI.setState({ sidebarPeek: !expanded, sidebarCollapsed: false })
  } else s.setSidebarCollapsed(!s.sidebarCollapsed)
}
