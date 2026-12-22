import { lazy, Suspense, type ComponentType } from 'react'
import { Map as MapIcon } from 'lucide-react'
import { fetchJson } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { useOpenFilesFromRecord } from '@/lib/openFiles'
import { selectFilterQuery, useUI } from '@/store/ui'
import { EmptyState, Spinner } from '@/components/ui'

/** Mirrors src/features/map/types.ts (owned by the map module). */
interface MapViewProps {
  query: string
  fetchJson: <T = unknown>(path: string) => Promise<T>
  onFilter: (key: string, value: string) => void
  onOpenFiles: (filters: Record<string, string>) => void
  areaColor: (area: string) => string
}

// Loaded only if the map module exists, so the app builds without it.
const loaders = import.meta.glob<{ default: ComponentType<MapViewProps> }>('/src/features/map/MapView.tsx')
const loader = loaders['/src/features/map/MapView.tsx']
const MapView = loader ? lazy(loader) : null

export default function MapRoute() {
  const query = useUI((s) => selectFilterQuery(s))
  const q = useUI((s) => s.q)
  const toggle = useUI((s) => s.toggle)
  const fullQuery = q.trim() ? [query, `q=${encodeURIComponent(q.trim())}`].filter(Boolean).join('&') : query

  const onOpenFiles = useOpenFilesFromRecord()

  if (!MapView) {
    return (
      <EmptyState icon={MapIcon} title="Map is on its way" className="h-full">
        The interactive map (sunburst, treemap and graph of drives, areas and projects) isn’t part of this build yet.
      </EmptyState>
    )
  }
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center">
          <Spinner className="size-5" />
        </div>
      }
    >
      <MapView query={fullQuery} fetchJson={fetchJson} onFilter={toggle} onOpenFiles={onOpenFiles} areaColor={areaColor} />
    </Suspense>
  )
}
