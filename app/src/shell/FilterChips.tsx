import { X } from 'lucide-react'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { chipLabel, countFilters, FILTER_LABELS, LIST_KEYS, SINGLE_KEYS, type FilterKey } from '@/lib/filters'
import { kindStyle } from '@/lib/kinds'
import { useUI } from '@/store/ui'

function Chip({ k, v, onRemove }: { k: FilterKey; v: string; onRemove: () => void }) {
  const dot = k === 'area' ? areaColor(v) : k === 'kind' ? kindStyle(v).color : null
  return (
    <span className="inline-flex h-6 max-w-64 items-center gap-1.5 rounded-full border border-line bg-surface pr-1 pl-2.5 text-xs shadow-xs animate-pop-in">
      {dot && <span className="size-1.5 shrink-0 rounded-full" style={{ background: dot }} />}
      <span className="text-subtle">{FILTER_LABELS[k]}</span>
      <span className="truncate font-medium text-fg">{chipLabel(k, v)}</span>
      <button
        onClick={onRemove}
        aria-label={`Remove ${FILTER_LABELS[k]} ${v}`}
        className="ml-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-subtle transition-colors hover:bg-active hover:text-fg"
      >
        <X className="size-3" />
      </button>
    </span>
  )
}

/** Applied-filter chips. Renders nothing when no filters are set. */
export function FilterChips({ className, showQuery = false }: { className?: string; showQuery?: boolean }) {
  const filters = useUI((s) => s.filters)
  const q = useUI((s) => s.q)
  const remove = useUI((s) => s.remove)
  const clear = useUI((s) => s.clearFilters)
  const setQ = useUI((s) => s.setQ)
  const n = countFilters(filters)
  if (!n && !(showQuery && q)) return null
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {showQuery && q && (
        <span className="inline-flex h-6 max-w-72 items-center gap-1.5 rounded-full border border-accent-line bg-accent-softer pr-1 pl-2.5 text-xs">
          <span className="text-accent-text">Search</span>
          <span className="truncate font-medium text-fg">“{q}”</span>
          <button onClick={() => setQ('')} aria-label="Clear search" className="inline-flex size-4 items-center justify-center rounded-full text-subtle hover:bg-active hover:text-fg">
            <X className="size-3" />
          </button>
        </span>
      )}
      {LIST_KEYS.flatMap((k) => filters[k].map((v) => <Chip key={`${k}:${v}`} k={k} v={v} onRemove={() => remove(k, v)} />))}
      {SINGLE_KEYS.map((k) => (filters[k] ? <Chip key={k} k={k} v={filters[k]!} onRemove={() => remove(k)} /> : null))}
      {n > 1 && (
        <button onClick={clear} className="h-6 rounded-full px-2 text-xs font-medium text-subtle transition-colors hover:bg-hover hover:text-fg">
          Clear all
        </button>
      )}
    </div>
  )
}
