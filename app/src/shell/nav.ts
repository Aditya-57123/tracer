import { CalendarRange, Copy, Files, FolderTree, House, Map, Search, Settings, type LucideIcon } from 'lucide-react'
import type { SearchMode } from '@/lib/api'
import type { View } from '@/store/ui'

export const NAV: { view: View; label: string; icon: LucideIcon; kbd: string }[] = [
  { view: 'home', label: 'Home', icon: House, kbd: 'Ctrl 1' },
  { view: 'search', label: 'Search', icon: Search, kbd: 'Ctrl 2' },
  { view: 'map', label: 'Map', icon: Map, kbd: 'Ctrl 3' },
  { view: 'files', label: 'Files', icon: Files, kbd: 'Ctrl 4' },
  { view: 'folders', label: 'Folders', icon: FolderTree, kbd: 'Ctrl 5' },
  { view: 'timeline', label: 'Timeline', icon: CalendarRange, kbd: 'Ctrl 6' },
  { view: 'dups', label: 'Duplicates', icon: Copy, kbd: 'Ctrl 7' },
  { view: 'settings', label: 'Settings', icon: Settings, kbd: 'Ctrl ,' },
]

export const viewLabel = (v: View) => NAV.find((n) => n.view === v)?.label ?? v

export const MODES: { value: SearchMode; label: string; tip: string }[] = [
  { value: 'all', label: 'All', tip: 'Names, paths and document text' },
  { value: 'names', label: 'Names', tip: 'File and folder names only' },
  { value: 'text', label: 'Text', tip: 'Inside documents and OCR text' },
  { value: 'photos', label: 'Photos', tip: 'Describe a photo, e.g. "sunset at the beach"' },
]

/** Views where the filter panel is meaningful. */
export const FILTER_VIEWS: View[] = ['files', 'search', 'timeline', 'dups', 'map', 'folders']
/** Views that react live to the search text. */
export const LIVE_VIEWS: View[] = ['files', 'search', 'timeline', 'dups', 'map']
