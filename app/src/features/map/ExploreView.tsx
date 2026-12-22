import clsx from 'clsx'
import { ChevronRight, FolderOpen, Funnel, Home, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sunburst from './Sunburst'
import Treemap from './Treemap'
import { css, useElementSize, type ThemeColors } from './theme'
import {
  buildTree,
  computeColors,
  fmtBytes,
  fmtFiles,
  fmtPct,
  fmtValue,
  hasKids,
  nodeFilters,
  TYPE_LABEL,
  visibleChildren,
  type PNode,
} from './tree'
import type { MapTreeNode, SizeBy } from './types'

export type ChartKind = 'sunburst' | 'treemap'

interface Props {
  data: MapTreeNode
  sizeBy: SizeBy
  chart: ChartKind
  theme: ThemeColors
  query: string
  areaColor: (a: string) => string
  onFilter: (key: string, value: string) => void
  onOpenFiles: (filters: Record<string, string>) => void
}

const LIST_LIMIT = 200

export default function ExploreView({ data, sizeBy, chart, theme, query, areaColor, onFilter, onOpenFiles }: Props) {
  const tree = useMemo(() => buildTree(data, sizeBy), [data, sizeBy])
  const colors = useMemo(() => computeColors(tree, theme, areaColor), [tree, theme, areaColor])

  // Focus and selection are tracked by id, so they survive data refreshes and the Files/Bytes toggle.
  const [focusId, setFocusId] = useState('root')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const focus = tree.byId.get(focusId) ?? tree.root
  const selected = (selectedId && tree.byId.get(selectedId)) || null
  const active = selected ?? focus

  useEffect(() => {
    if (!tree.byId.has(focusId)) setFocusId('root')
    if (selectedId && !tree.byId.has(selectedId)) setSelectedId(null)
  }, [tree, focusId, selectedId])

  const chartBox = useRef<HTMLDivElement>(null)
  const size = useElementSize(chartBox)
  const tipRef = useRef<HTMLDivElement>(null)

  const zoomTo = useCallback((n: PNode) => {
    setFocusId(n.id)
    setSelectedId(null)
  }, [])

  const pick = useCallback(
    (n: PNode) => {
      if (hasKids(n)) zoomTo(n)
      else setSelectedId((cur) => (cur === n.id ? null : n.id))
    },
    [zoomTo],
  )

  const up = useCallback(() => {
    if (focus.parent) zoomTo(focus.parent as PNode)
  }, [focus, zoomTo])

  const onHover = useCallback((n: PNode | null, client?: { x: number; y: number }) => {
    setHoverId(n ? n.id : null)
    const tip = tipRef.current
    const box = chartBox.current
    if (!tip || !box) return
    if (!n || !client) {
      tip.style.opacity = '0'
      return
    }
    const r = box.getBoundingClientRect()
    let x = client.x - r.left + 14
    let y = client.y - r.top + 14
    const tw = tip.offsetWidth || 200
    const th = tip.offsetHeight || 60
    if (x + tw > r.width - 4) x = client.x - r.left - tw - 12
    if (y + th > r.height - 4) y = client.y - r.top - th - 12
    tip.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`
    tip.style.opacity = '1'
  }, [])

  const hovered = hoverId ? tree.byId.get(hoverId) ?? null : null
  const kids = useMemo(() => visibleChildren(focus), [focus])
  const maxKid = kids.length ? kids[0].value ?? 0 : 0

  const breadcrumbs = focus.ancestors().reverse() as PNode[]
  const present = useMemo(() => new URLSearchParams(query), [query])

  const filterActive = () => {
    const f = nodeFilters(active)
    for (const [k, v] of Object.entries(f)) if (!present.getAll(k).includes(v)) onFilter(k, v)
  }
  const openActive = () => {
    const base: Record<string, string> = {}
    present.forEach((v, k) => {
      if (!(k in base)) base[k] = v
    })
    onOpenFiles({ ...base, ...nodeFilters(active) })
  }

  const chartW = size.width
  const chartH = size.height
  // Inner hole of the sunburst (mirrors Sunburst geometry) so the centre label fits inside it.
  const holeR = (Math.max(24, Math.min(chartW - 24, chartH - 24) / 2 - 6) * 0.3) | 0

  return (
    <div
      className="flex h-full min-h-0 w-full"
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.key === 'Backspace' || e.key === 'Escape') && focus.parent) {
          e.preventDefault()
          up()
        }
      }}
    >
      {/* Chart column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <nav aria-label="Map location" className="flex min-h-9 flex-wrap items-center gap-0.5 px-4 pt-3 text-sm">
          {breadcrumbs.map((b, i) => {
            const last = i === breadcrumbs.length - 1
            return (
              <span key={b.id} className="flex items-center gap-0.5">
                {i > 0 && <ChevronRight className="size-3.5 text-faint" aria-hidden />}
                <button
                  type="button"
                  onClick={() => zoomTo(b)}
                  disabled={last}
                  className={clsx(
                    'flex max-w-56 items-center gap-1 truncate rounded-sm px-1.5 py-0.5 transition-colors duration-150',
                    last ? 'font-medium text-fg' : 'text-muted hover:bg-hover hover:text-fg',
                  )}
                >
                  {i === 0 && <Home className="size-3.5 shrink-0" aria-hidden />}
                  <span className="truncate">{i === 0 ? 'Everything' : b.data.name}</span>
                </button>
              </span>
            )
          })}
          {focus.parent && (
            <button
              type="button"
              onClick={up}
              className="ml-2 flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-subtle hover:bg-hover hover:text-fg"
              title="Up one level (Backspace)"
            >
              <Undo2 className="size-3.5" aria-hidden /> Up
            </button>
          )}
        </nav>

        <div ref={chartBox} className="relative min-h-0 flex-1 overflow-hidden">
          {chartW > 0 && chartH > 0 && (
            <div className="absolute inset-0 p-3">
              {chart === 'sunburst' ? (
                <Sunburst
                  tree={tree}
                  focus={focus}
                  hoverId={hoverId}
                  colors={colors}
                  theme={theme}
                  width={chartW - 24}
                  height={chartH - 24}
                  onHover={onHover}
                  onPick={pick}
                  onUp={up}
                />
              ) : (
                <Treemap
                  tree={tree}
                  focus={focus}
                  hoverId={hoverId}
                  colors={colors}
                  theme={theme}
                  width={chartW - 24}
                  height={chartH - 24}
                  onHover={onHover}
                  onPick={pick}
                  onUp={up}
                />
              )}
            </div>
          )}

          {/* Centre label for the sunburst */}
          {chart === 'sunburst' && chartW > 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="flex flex-col items-center overflow-hidden text-center" style={{ maxWidth: holeR * 1.6, maxHeight: holeR * 1.7 }}>
                <span className="text-2xs font-medium uppercase tracking-wide text-subtle">
                  {TYPE_LABEL[focus.data.type ?? (focus.parent ? '' : 'root')] ?? 'Group'}
                </span>
                <span className="line-clamp-2 text-md font-semibold break-all text-fg" title={focus.data.name}>
                  {focus.parent ? focus.data.name : 'Everything'}
                </span>
                <span className="mt-0.5 text-xs text-muted tabular-nums">{fmtFiles(focus.data.n)}</span>
                <span className="text-xs text-subtle tabular-nums">{fmtBytes(focus.data.s)}</span>
              </div>
            </div>
          )}

          {/* Tooltip (positioned imperatively for smooth tracking) */}
          <div
            ref={tipRef}
            role="tooltip"
            className="pointer-events-none absolute top-0 left-0 z-10 max-w-72 rounded-md border border-line bg-elevated px-3 py-2 text-xs shadow-md transition-opacity duration-150"
            style={{ opacity: 0 }}
          >
            {hovered && (
              <>
                <div className="flex items-center gap-1.5">
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: css(colors.get(hovered.id) ?? theme.muted) }} />
                  <span className="truncate font-medium text-fg">{hovered.data.name}</span>
                </div>
                <div className="mt-0.5 text-subtle">{TYPE_LABEL[hovered.data.type ?? ''] ?? 'Group'}</div>
                <div className="mt-1 flex gap-3 tabular-nums text-muted">
                  <span>{fmtFiles(hovered.data.n)}</span>
                  <span>{fmtBytes(hovered.data.s)}</span>
                  {hovered.parent && (
                    <span className="text-subtle">{fmtPct(hovered.value ?? 0, hovered.parent.value ?? 0)} of parent</span>
                  )}
                </div>
                <div className="mt-1 text-2xs text-subtle">{hasKids(hovered) ? 'Click to zoom in' : 'Click to select'}</div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Side panel: current node + children */}
      <aside className="flex w-72 shrink-0 flex-col border-l border-line bg-surface xl:w-80">
        <div className="border-b border-line px-4 py-3">
          <div className="text-2xs font-medium uppercase tracking-wide text-subtle">
            {selected ? 'Selected' : 'Current'} · {TYPE_LABEL[active.data.type ?? (active.parent ? '' : 'root')] ?? 'Group'}
          </div>
          <div className="mt-0.5 truncate text-md font-semibold text-fg" title={active.data.name}>
            {active.parent ? active.data.name : 'Everything'}
          </div>
          <div className="mt-0.5 flex gap-3 text-xs text-muted tabular-nums">
            <span>{fmtFiles(active.data.n)}</span>
            <span>{fmtBytes(active.data.s)}</span>
            {active.parent && <span className="text-subtle">{fmtPct(active.value ?? 0, tree.total)} of all</span>}
          </div>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={filterActive}
              disabled={!active.parent}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-line bg-surface-2 px-2.5 py-1.5 text-sm text-fg transition-colors duration-150 hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Funnel className="size-3.5" aria-hidden /> Filter by this
            </button>
            <button
              type="button"
              onClick={openActive}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-accent-solid px-2.5 py-1.5 text-sm font-medium text-accent-solid-fg transition-opacity duration-150 hover:opacity-90"
            >
              <FolderOpen className="size-3.5" aria-hidden /> Open files
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between px-4 pt-3 pb-1.5 text-2xs font-medium uppercase tracking-wide text-subtle">
          <span>Inside {focus.parent ? focus.data.name : 'everything'}</span>
          <span className="tabular-nums">{kids.length}</span>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" role="list">
          {kids.length === 0 && <li className="px-2 py-6 text-center text-sm text-subtle">Nothing further inside.</li>}
          {kids.slice(0, LIST_LIMIT).map((c) => {
            const v = c.value ?? 0
            const color = css(colors.get(c.id) ?? theme.muted)
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => pick(c)}
                  onMouseEnter={() => setHoverId(c.id)}
                  onMouseLeave={() => setHoverId(null)}
                  onFocus={() => setHoverId(c.id)}
                  onBlur={() => setHoverId(null)}
                  className={clsx(
                    'group w-full rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-hover focus-visible:bg-hover',
                    selectedId === c.id && 'bg-active',
                  )}
                >
                  <div className="flex items-center gap-2 text-sm">
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
                    <span className="min-w-0 flex-1 truncate text-fg" title={c.data.name}>
                      {c.data.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted tabular-nums">{fmtValue(v, sizeBy)}</span>
                    {hasKids(c) && <ChevronRight className="size-3.5 shrink-0 text-faint group-hover:text-muted" aria-hidden />}
                  </div>
                  <div className="mt-1 ml-4.5 h-1 overflow-hidden rounded-full bg-surface-3">
                    <div
                      className="h-full rounded-full transition-[width] duration-200"
                      style={{ width: `${maxKid > 0 ? Math.max(1.5, (v / maxKid) * 100) : 0}%`, background: color }}
                    />
                  </div>
                </button>
              </li>
            )
          })}
          {kids.length > LIST_LIMIT && (
            <li className="px-2 py-2 text-xs text-subtle">+{kids.length - LIST_LIMIT} more (zoom in or open files)</li>
          )}
        </ul>
      </aside>
    </div>
  )
}
