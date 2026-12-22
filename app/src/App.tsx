import { lazy, Suspense, useEffect } from 'react'
import { startRouter } from '@/lib/router'
import { useAppearanceSync } from '@/lib/theme'
import { useSettings } from '@/lib/queries'
import { isTyping, NARROW_FILTERS, useMediaQuery } from '@/lib/hooks'
import { toggleFilters, toggleSidebar, useUI, type View } from '@/store/ui'
import { Sidebar } from '@/shell/Sidebar'
import { TopBar } from '@/shell/TopBar'
import { FILTER_VIEWS } from '@/shell/nav'
import { FilterPanel } from '@/shell/FilterPanel'
import { StatusBar } from '@/shell/StatusBar'
import { CommandPalette } from '@/shell/CommandPalette'
import { ConnectionBanner } from '@/shell/ConnectionBanner'
import { Toaster } from '@/components/Toaster'
import { PathDialogHost } from '@/components/PathDialog'
import { Tooltips } from '@/components/Tooltips'
import HomeView from '@/views/home/HomeView'
import SearchView from '@/views/search/SearchView'
import FilesView from '@/views/files/FilesView'
import Viewer from '@/views/viewer/Viewer'
import MapRoute from '@/views/MapRoute'

// Less central views load on demand (and are prefetched once the app is idle, so switching stays instant).
const loadFolders = () => import('@/views/folders/FoldersView')
const loadTimeline = () => import('@/views/timeline/TimelineView')
const loadDups = () => import('@/views/dups/DuplicatesView')
const loadSettings = () => import('@/views/settings/SettingsView')
const FoldersView = lazy(loadFolders)
const TimelineView = lazy(loadTimeline)
const DuplicatesView = lazy(loadDups)
const SettingsView = lazy(loadSettings)
const FirstRun = lazy(() => import('@/views/firstrun/FirstRun'))

function usePrefetchViews() {
  useEffect(() => {
    const run = () => [loadFolders, loadTimeline, loadDups, loadSettings].forEach((l) => l().catch(() => {}))
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number }
    const t = w.requestIdleCallback ? w.requestIdleCallback(run) : window.setTimeout(run, 1500)
    return () => {
      if (!w.requestIdleCallback) window.clearTimeout(t)
    }
  }, [])
}

const ViewFallback = () => <div className="h-full" aria-busy />

const VIEW_KEYS: Record<string, View> = { '1': 'home', '2': 'search', '3': 'map', '4': 'files', '5': 'folders', '6': 'timeline', '7': 'dups', ',': 'settings' }

function useGlobalShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUI.getState()
      const mod = e.ctrlKey || e.metaKey
      if (!mod || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'k' || (k === 'p' && !e.shiftKey)) {
        e.preventDefault()
        ui.setPaletteOpen(!ui.paletteOpen)
      } else if (k === 'b' && !isTyping(e)) {
        e.preventDefault()
        toggleSidebar()
      } else if (k === '.') {
        e.preventDefault()
        toggleFilters()
      } else if (VIEW_KEYS[k] && !e.shiftKey) {
        e.preventDefault()
        ui.go(VIEW_KEYS[k])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

function CurrentView() {
  const view = useUI((s) => s.view)
  switch (view) {
    case 'home':
      return <HomeView />
    case 'search':
      return <SearchView />
    case 'map':
      return <MapRoute />
    case 'files':
      return <FilesView />
    case 'folders':
      return <FoldersView />
    case 'timeline':
      return <TimelineView />
    case 'dups':
      return <DuplicatesView />
    case 'settings':
      return <SettingsView />
  }
}

export default function App({ version }: { version: string }) {
  useEffect(() => startRouter(), [])
  useAppearanceSync()
  useGlobalShortcuts()
  usePrefetchViews()

  const view = useUI((s) => s.view)
  const filtersOpen = useUI((s) => s.filtersOpen)
  const filterDrawer = useUI((s) => s.filterDrawer)
  const narrow = useMediaQuery(NARROW_FILTERS)
  const showFilters = FILTER_VIEWS.includes(view) && (narrow ? filterDrawer : filtersOpen)
  const viewer = useUI((s) => s.viewer)
  const settings = useSettings()
  const wizardDismissed = useUI((s) => s.wizardDismissed)
  const setWizardDismissed = useUI((s) => s.setWizardDismissed)
  const showWizard = settings.data && settings.data.first_run_done === false && !wizardDismissed

  if (showWizard) {
    return (
      <>
        <Suspense fallback={<ViewFallback />}>
          <FirstRun onDone={() => setWizardDismissed(true)} />
        </Suspense>
        <Toaster />
        <PathDialogHost />
        <Tooltips />
      </>
    )
  }

  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <ConnectionBanner />
          <div className="relative flex min-h-0 flex-1">
            <main key={view} className="@container relative min-w-0 flex-1 overflow-hidden animate-fade-in">
              <Suspense fallback={<ViewFallback />}>
                <CurrentView />
              </Suspense>
            </main>
            {showFilters && <FilterPanel drawer={narrow} />}
          </div>
        </div>
      </div>
      <StatusBar version={version} />
      {viewer && <Viewer />}
      <CommandPalette />
      <Toaster />
      <PathDialogHost />
      <Tooltips />
    </div>
  )
}
