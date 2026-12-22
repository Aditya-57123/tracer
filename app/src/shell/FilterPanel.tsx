import { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  Calendar, ChevronDown, Code, Copy, FolderTree, HardDrive, Hash, Layers, Search, Tag, Weight, X, type LucideIcon,
} from 'lucide-react'
import type { ApiError, FacetKey, FacetValue } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { FILTER_LABELS, type ListKey } from '@/lib/filters'
import { fmtBytes, fmtCompact, fmtNum } from '@/lib/format'
import { kindStyle, KindsIcon } from '@/lib/kinds'
import { useFacets } from '@/lib/queries'
import { useEscape } from '@/lib/escape'
import { useQueryString, useUI } from '@/store/ui'
import { Checkbox, IconButton, Skeleton, Switch } from '@/components/ui'

const GROUPS: { key: FacetKey; icon: LucideIcon; open: boolean }[] = [
  { key: 'area', icon: Layers, open: true },
  { key: 'kind', icon: KindsIcon, open: true },
  { key: 'year', icon: Calendar, open: true },
  { key: 'source', icon: HardDrive, open: true },
  { key: 'project', icon: FolderTree, open: false },
  { key: 'tag', icon: Tag, open: false },
  { key: 'ext', icon: Hash, open: false },
]

const COLLAPSED_COUNT = 6

const FacetGroup = memo(function FacetGroup({
  fkey, icon: Icon, values, selected, defaultOpen, loading,
}: {
  fkey: FacetKey
  icon: LucideIcon
  values: FacetValue[] | undefined
  selected: string[]
  defaultOpen: boolean
  loading: boolean
}) {
  const toggle = useUI((s) => s.toggle)
  const remove = useUI((s) => s.remove)
  const [open, setOpen] = useState(defaultOpen || selected.length > 0)
  const [find, setFind] = useState('')
  const [more, setMore] = useState(false)

  const list = useMemo(() => {
    let vs = (values ?? []).map((v) => ({ ...v, v: String(v.v) }))
    if (fkey === 'year') vs = vs.sort((a, b) => b.v.localeCompare(a.v))
    // keep selected values visible even if the engine omitted them
    for (const s of selected) if (!vs.some((v) => v.v === s)) vs.unshift({ v: s, n: 0, s: 0 })
    if (find.trim()) {
      const f = find.trim().toLowerCase()
      vs = vs.filter((v) => v.v.toLowerCase().includes(f))
    }
    return vs
  }, [values, selected, find, fkey])

  const max = Math.max(1, ...list.map((v) => v.n))
  const shown = more || find ? list : list.slice(0, COLLAPSED_COUNT)
  const searchable = (values?.length ?? 0) > 8

  return (
    <section className="border-b border-line px-3 py-2 last:border-b-0">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="group flex h-7 w-full items-center gap-2 rounded-md px-1 text-left text-xs font-semibold text-muted hover:text-fg"
      >
        <Icon className="size-3.5 text-subtle" />
        <span className="flex-1">{FILTER_LABELS[fkey]}</span>
        {selected.length > 0 && (
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation()
              remove(fkey)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.stopPropagation()
                remove(fkey)
              }
            }}
            data-tip="Clear"
            className="inline-flex h-4.5 items-center gap-1 rounded-full bg-accent-soft px-1.5 text-2xs font-semibold text-accent-text hover:bg-accent/25"
          >
            {selected.length}
            <X className="size-2.5" />
          </span>
        )}
        <ChevronDown className={cn('size-3.5 text-subtle transition-transform duration-200', !open && '-rotate-90')} />
      </button>

      {open && (
        <div className="mt-1 animate-fade-in">
          {searchable && (
            <div className="mb-1 flex h-7 items-center gap-1.5 rounded-md bg-surface-2 px-2 focus-within:ring-1 focus-within:ring-accent-line">
              <Search className="size-3 text-subtle" />
              <input
                value={find}
                onChange={(e) => setFind(e.target.value)}
                placeholder={`Find ${FILTER_LABELS[fkey].toLowerCase()}…`}
                aria-label={`Find ${FILTER_LABELS[fkey].toLowerCase()}`}
                className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-subtle"
                spellCheck={false}
              />
              {find && (
                <button onClick={() => setFind('')} aria-label="Clear" className="text-subtle hover:text-fg">
                  <X className="size-3" />
                </button>
              )}
            </div>
          )}
          {loading && !values ? (
            <div className="space-y-1.5 px-1 py-1">
              {[70, 55, 80, 40].map((w, i) => (
                <Skeleton key={i} className="h-4" style={{ width: `${w}%` }} />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <div className="px-1 py-1.5 text-xs text-subtle">{find ? 'No matches' : 'Nothing here yet'}</div>
          ) : (
            <ul className="flex flex-col">
              {shown.map((v) => {
                const on = selected.includes(v.v)
                const color = fkey === 'area' ? areaColor(v.v) : fkey === 'kind' ? kindStyle(v.v).color : null
                const KIcon = fkey === 'kind' ? kindStyle(v.v).icon : null
                return (
                  <li key={v.v}>
                    <button
                      onClick={() => toggle(fkey, v.v)}
                      aria-pressed={on}
                      className={cn(
                        'group relative flex h-7 w-full items-center gap-2 overflow-hidden rounded-md px-1 text-left text-sm transition-colors duration-100',
                        on ? 'text-fg' : 'text-muted hover:bg-hover hover:text-fg',
                      )}
                    >
                      <span
                        className="pointer-events-none absolute inset-y-1 left-0 rounded-sm opacity-60 transition-[width] duration-300"
                        style={{
                          width: `${(v.n / max) * 100}%`,
                          background: on ? 'var(--accent-softer)' : 'color-mix(in oklab, var(--fg) 3.5%, transparent)',
                        }}
                      />
                      <Checkbox checked={on} className="relative" />
                      {KIcon ? (
                        <KIcon className="relative size-3.5 shrink-0" style={{ color: color ?? undefined }} />
                      ) : color ? (
                        <span className="relative size-2 shrink-0 rounded-full" style={{ background: color }} />
                      ) : null}
                      <span className="relative min-w-0 flex-1 truncate">{v.v || '(none)'}</span>
                      <span className="tabular relative shrink-0 text-2xs text-subtle" data-tip={v.s ? fmtBytes(v.s) : undefined}>
                        {fmtCompact(v.n)}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {!find && list.length > COLLAPSED_COUNT && (
            <button onClick={() => setMore(!more)} className="mt-0.5 h-6 px-1 text-xs font-medium text-accent-text hover:underline">
              {more ? 'Show less' : `Show ${list.length - COLLAPSED_COUNT} more`}
            </button>
          )}
        </div>
      )}
    </section>
  )
})

function NumberField({ label, value, onCommit, placeholder }: { label: string; value?: string; onCommit: (v: string) => void; placeholder: string }) {
  const [v, setV] = useState(value ?? '')
  const [prev, setPrev] = useState(value)
  if (prev !== value) {
    setPrev(value)
    setV(value ?? '')
  }
  return (
    <label className="flex h-7 flex-1 items-center gap-1 rounded-md bg-surface-2 px-2 text-xs text-subtle focus-within:ring-1 focus-within:ring-accent-line">
      {label}
      <input
        value={v}
        inputMode="decimal"
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value.replace(/[^0-9.]/g, ''))}
        onBlur={() => v !== (value ?? '') && onCommit(v)}
        onKeyDown={(e) => e.key === 'Enter' && onCommit(v)}
        className="tabular w-full min-w-0 bg-transparent text-fg outline-none placeholder:text-faint"
      />
    </label>
  )
}

export function FilterPanel({ drawer = false }: { drawer?: boolean }) {
  const qs = useQueryString()
  const setDrawer = useUI((s) => s.setFilterDrawer)
  const panel = useRef<HTMLElement>(null)
  useEscape(() => setDrawer(false), drawer)
  // drawer: close on a click outside (but not on the toggle button, which toggles itself)
  useEffect(() => {
    if (!drawer) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement
      if (panel.current?.contains(t) || t.closest('[data-filters-toggle],[role=dialog],[role=tooltip]')) return
      setDrawer(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [drawer, setDrawer])
  const filters = useUI((s) => s.filters)
  const setFilters = useUI((s) => s.setFilters)
  const facets = useFacets(qs)
  const total = facets.data?.total

  const setSingle = (k: 'min_mb' | 'max_mb' | 'dup' | 'code', v: string) => {
    const next = { ...filters }
    if (v) next[k] = v
    else delete next[k]
    setFilters(next)
  }

  return (
    <aside
      ref={panel}
      aria-label="Filters"
      className={cn(
        'flex h-full w-[272px] shrink-0 flex-col border-l border-line animate-slide-left',
        drawer ? 'absolute inset-y-0 right-0 z-30 bg-surface shadow-xl' : 'bg-surface/60',
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-4">
        <div>
          <div className="text-sm font-semibold text-fg">Filters</div>
        </div>
        <div className="tabular text-right text-xs text-subtle">
          {total ? (
            <>
              <span className="font-medium text-muted">{fmtNum(total.n)}</span> files · {fmtBytes(total.s)}
            </>
          ) : facets.isLoading ? (
            <Skeleton className="h-3 w-20" />
          ) : null}
        </div>
        {drawer && <IconButton icon={X} label="Close filters" kbd="Esc" size="sm" className="-mr-2" onClick={() => setDrawer(false)} />}
      </div>
      <div className={cn('min-h-0 flex-1 overflow-y-auto transition-opacity duration-200', facets.isPlaceholderData && 'opacity-70')}>
        {facets.error && !facets.data ? (
          (facets.error as ApiError).status === 0 ? (
            <div className="p-4 text-xs text-subtle">Filters come back as soon as the engine reconnects.</div>
          ) : (
            <div className="p-4 text-xs text-danger">Couldn’t load filters. {(facets.error as Error).message}</div>
          )
        ) : (
          GROUPS.map((g) => (
            <FacetGroup
              key={g.key}
              fkey={g.key}
              icon={g.icon}
              values={facets.data?.[g.key]}
              selected={filters[g.key as ListKey]}
              defaultOpen={g.open}
              loading={facets.isLoading}
            />
          ))
        )}
        <section className="space-y-2.5 px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-muted">
            <Weight className="size-3.5 text-subtle" /> Size
          </div>
          <div className="flex gap-2">
            <NumberField label="Min" value={filters.min_mb} placeholder="MB" onCommit={(v) => setSingle('min_mb', v)} />
            <NumberField label="Max" value={filters.max_mb} placeholder="MB" onCommit={(v) => setSingle('max_mb', v)} />
          </div>
          <label className="flex h-7 items-center gap-2 text-sm text-muted">
            <Copy className="size-3.5 text-subtle" />
            <span className="flex-1">Only files with copies</span>
            <Switch checked={filters.dup === '1'} onChange={(v) => setSingle('dup', v ? '1' : '')} label="Only files with copies" />
          </label>
          <label className="flex h-7 items-center gap-2 text-sm text-muted">
            <Code className="size-3.5 text-subtle" />
            <span className="flex-1">Include code & data</span>
            <Switch checked={filters.code === '1'} onChange={(v) => setSingle('code', v ? '1' : '')} label="Include code and data" />
          </label>
        </section>
      </div>
    </aside>
  )
}
