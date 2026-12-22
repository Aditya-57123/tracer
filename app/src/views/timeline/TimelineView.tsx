import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { scaleLinear } from 'd3-scale'
import { ArrowRight, CalendarRange, X } from 'lucide-react'
import type { TimelinePoint } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { filtersToParams } from '@/lib/filters'
import { fmtCompact, fmtNum, monthName } from '@/lib/format'
import { useElementSize } from '@/lib/hooks'
import { useStats, useTimeline } from '@/lib/queries'
import { useUI } from '@/store/ui'
import { Button, EmptyState, Skeleton } from '@/components/ui'
import { FilterChips } from '@/shell/FilterChips'

const NO_AREA = 'Unsorted'
const H = 320
const M = { top: 14, right: 12, bottom: 30, left: 44 }

interface Month {
  idx: number // y*12 + (m-1)
  y: number
  m: number
  total: number
  areas: Map<string, number>
}

const pad2 = (n: number) => String(n).padStart(2, '0')
const monthKey = (idx: number) => `${Math.floor(idx / 12)}-${pad2((idx % 12) + 1)}`
const firstDay = (idx: number) => `${monthKey(idx)}-01`
function lastDay(idx: number) {
  const y = Math.floor(idx / 12)
  const m = (idx % 12) + 1
  return `${monthKey(idx)}-${pad2(new Date(y, m, 0).getDate())}`
}

/** 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD' → month index; `end` picks December for bare years. */
function parseMonth(v: string | undefined, end: boolean): number | null {
  if (!v) return null
  const [y, m] = v.split('-').map(Number)
  if (!y) return null
  return y * 12 + ((m || (end ? 12 : 1)) - 1)
}

export default function TimelineView() {
  const filters = useUI((s) => s.filters)
  const q = useUI((s) => s.q)
  const mode = useUI((s) => s.mode)
  const setFilters = useUI((s) => s.setFilters)
  const toggle = useUI((s) => s.toggle)
  const openFiles = useUI((s) => s.openFiles)
  const go = useUI((s) => s.go)

  // The brush/month filters are excluded so the chart keeps its full range.
  const qs = useMemo(() => {
    const f = { ...filters }
    delete f.month
    delete f.from
    delete f.to
    return filtersToParams(f, { q, mode: q.trim() ? mode : 'all' }).toString()
  }, [filters, q, mode])

  const tl = useTimeline(qs)
  const undated = useStats().data?.undated ?? 0
  // cast: useTimeline's data type is widened by keepPreviousData inference in lib/queries
  const points = tl.data as TimelinePoint[] | undefined

  const { months, areas, total, years } = useMemo(() => {
    const byIdx = new Map<number, Month>()
    const areaTotals = new Map<string, number>()
    let total = 0
    for (const p of points ?? []) {
      if (!p.y || !p.m) continue
      const idx = p.y * 12 + (p.m - 1)
      let mo = byIdx.get(idx)
      if (!mo) {
        mo = { idx, y: p.y, m: p.m, total: 0, areas: new Map() }
        byIdx.set(idx, mo)
      }
      const a = p.area || NO_AREA
      mo.areas.set(a, (mo.areas.get(a) ?? 0) + p.n)
      mo.total += p.n
      areaTotals.set(a, (areaTotals.get(a) ?? 0) + p.n)
      total += p.n
    }
    const idxs = [...byIdx.keys()]
    const months: Month[] = []
    if (idxs.length) {
      const lo = Math.min(...idxs)
      const hi = Math.max(...idxs)
      for (let i = lo; i <= hi; i++) {
        months.push(byIdx.get(i) ?? { idx: i, y: Math.floor(i / 12), m: (i % 12) + 1, total: 0, areas: new Map() })
      }
    }
    const areas = [...areaTotals.entries()].sort((a, b) => b[1] - a[1])
    const yearMap = new Map<number, number>()
    for (const mo of months) yearMap.set(mo.y, (yearMap.get(mo.y) ?? 0) + mo.total)
    const years = [...yearMap.entries()].filter(([, n]) => n > 0).sort((a, b) => a[0] - b[0])
    return { months, areas, total, years }
  }, [points])

  const fromIdx = parseMonth(filters.from, false)
  const toIdx = parseMonth(filters.to, true)
  const monthIdx = parseMonth(filters.month, false)
  const hasRange = fromIdx != null || toIdx != null
  const rangeLo = hasRange ? (fromIdx ?? months[0]?.idx ?? 0) : monthIdx
  const rangeHi = hasRange ? (toIdx ?? months[months.length - 1]?.idx ?? 0) : monthIdx
  const inRange = (idx: number) => rangeLo == null || rangeHi == null || (idx >= rangeLo && idx <= rangeHi)
  const rangeCount = rangeLo == null ? total : months.filter((m) => inRange(m.idx)).reduce((a, m) => a + m.total, 0)

  const setRange = (lo: number, hi: number) => {
    const f = { ...filters }
    delete f.month
    f.from = firstDay(Math.min(lo, hi))
    f.to = lastDay(Math.max(lo, hi))
    setFilters(f)
  }
  const clearRange = () => {
    const f = { ...filters }
    delete f.month
    delete f.from
    delete f.to
    setFilters(f)
  }
  const openMonth = (idx: number) => {
    const f = { ...filters }
    delete f.from
    delete f.to
    f.month = monthKey(idx)
    openFiles(f)
  }

  const rangeLabel =
    rangeLo == null || rangeHi == null
      ? null
      : rangeLo === rangeHi
        ? `${monthName((rangeLo % 12) + 1, true)} ${Math.floor(rangeLo / 12)}`
        : `${monthName((rangeLo % 12) + 1)} ${Math.floor(rangeLo / 12)} – ${monthName((rangeHi % 12) + 1)} ${Math.floor(rangeHi / 12)}`

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-5 px-[var(--view-pad)] py-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-fg">Timeline</h1>
            <div className="mt-0.5 text-sm text-muted">
              {tl.isLoading ? (
                <Skeleton className="mt-1 h-4 w-56" />
              ) : (
                <>
                  <span className="tabular font-medium text-fg">{fmtNum(total)}</span> dated files
                  {months.length > 0 && (
                    <>
                      {' '}from {years[0]?.[0]} to {years[years.length - 1]?.[0]}
                    </>
                  )}
                  . Drag across the chart to pick a range, click a month to open it.
                  {undated > 0 && (
                    <span className="ml-1 text-subtle" data-tip="These files have no date in their photo data, name or file info">
                      {fmtNum(undated)} files have no date and aren't shown.
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
          {rangeLabel && (
            <div className="flex items-center gap-2 animate-fade-in">
              <span className="inline-flex h-8 items-center gap-2 rounded-md border border-accent-line bg-accent-softer px-3 text-sm">
                <CalendarRange className="size-4 text-accent-text" />
                <span className="font-medium text-fg">{rangeLabel}</span>
                <button onClick={clearRange} aria-label="Clear range" className="rounded-sm p-0.5 text-subtle hover:bg-hover hover:text-fg">
                  <X className="size-3.5" />
                </button>
              </span>
              <Button variant="primary" iconRight={ArrowRight} onClick={() => go('files')}>
                Show {fmtNum(rangeCount)} files
              </Button>
            </div>
          )}
        </div>

        <FilterChips showQuery />

        {tl.error ? (
          <EmptyState icon={CalendarRange} title="Couldn’t load the timeline">
            {(tl.error as Error).message}
          </EmptyState>
        ) : tl.isLoading ? (
          <Skeleton className="h-[320px] w-full rounded-xl" />
        ) : months.length === 0 ? (
          <EmptyState icon={CalendarRange} title="Nothing on the timeline yet">
            Files appear here once they have a date (from photo EXIF, the file name, or when they were modified). Try clearing filters or
            running a scan.
          </EmptyState>
        ) : (
          <div className={cn('rounded-xl border border-line bg-surface p-4 shadow-xs transition-opacity', tl.isPlaceholderData && 'opacity-70')}>
            <Chart months={months} areaOrder={areas.map((a) => a[0])} inRange={rangeLo == null ? null : inRange} onBrush={setRange} onMonth={openMonth} />
          </div>
        )}

        {areas.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {areas.map(([a, n]) => {
              const on = filters.area.includes(a)
              return (
                <button
                  key={a}
                  onClick={() => toggle('area', a)}
                  aria-pressed={on}
                  className={cn(
                    'inline-flex h-7 items-center gap-2 rounded-full border px-3 text-xs transition-colors',
                    on ? 'border-accent-line bg-accent-softer text-fg' : 'border-line bg-surface text-muted hover:border-line-strong hover:text-fg',
                  )}
                >
                  <span className="size-2 rounded-full" style={{ background: areaColor(a) }} />
                  <span className="font-medium">{a}</span>
                  <span className="tabular text-subtle">{fmtCompact(n)}</span>
                </button>
              )
            })}
          </div>
        )}

        {years.length > 1 && (
          <div>
            <div className="mb-2 text-xs font-semibold tracking-wide text-subtle uppercase">By year</div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
              {years.map(([y, n]) => {
                const max = Math.max(...years.map((x) => x[1]), 1)
                const active = rangeLo === y * 12 && rangeHi === y * 12 + 11
                return (
                  <button
                    key={y}
                    onClick={() => (active ? clearRange() : setRange(y * 12, y * 12 + 11))}
                    className={cn(
                      'flex flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors',
                      active ? 'border-accent-line bg-accent-softer' : 'border-line bg-surface hover:border-line-strong',
                    )}
                  >
                    <span className="tabular text-sm font-semibold text-fg">{y}</span>
                    <span className="tabular text-xs text-subtle">{fmtCompact(n)} files</span>
                    <span className="h-1 overflow-hidden rounded-full bg-surface-3">
                      <span className="block h-full rounded-full bg-accent" style={{ width: `${(n / max) * 100}%` }} />
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** A chart column: one month, or a long empty stretch squeezed into a small marker. */
type Slot = { kind: 'month'; m: Month; u: number } | { kind: 'gap'; from: number; to: number; u: number }

const GAP_MIN = 12 // empty months in a row before they are collapsed
const GAP_UNITS = 3 // width of a collapsed gap, in months

function toSlots(months: Month[]): Slot[] {
  const out: Slot[] = []
  for (let i = 0; i < months.length; ) {
    if (months[i].total === 0) {
      let j = i
      while (j < months.length && months[j].total === 0) j++
      if (j - i >= GAP_MIN) {
        out.push({ kind: 'gap', from: months[i].idx, to: months[j - 1].idx, u: GAP_UNITS })
        i = j
        continue
      }
    }
    out.push({ kind: 'month', m: months[i], u: 1 })
    i++
  }
  return out
}

const slotLo = (s: Slot) => (s.kind === 'month' ? s.m.idx : s.from)
const slotHi = (s: Slot) => (s.kind === 'month' ? s.m.idx : s.to)
const label = (idx: number, long = false) => `${monthName((idx % 12) + 1, long)} ${Math.floor(idx / 12)}`

function Chart({
  months, areaOrder, inRange, onBrush, onMonth,
}: {
  months: Month[]
  areaOrder: string[]
  inRange: ((idx: number) => boolean) | null
  onBrush: (lo: number, hi: number) => void
  onMonth: (idx: number) => void
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(wrap)
  const [hover, setHover] = useState<number | null>(null)
  const [drag, setDrag] = useState<{ a: number; b: number; x0: number } | null>(null)
  const [kb, setKb] = useState<number | null>(null)

  const slots = useMemo(() => toSlots(months), [months])
  const starts = useMemo(() => {
    const acc: number[] = []
    let u = 0
    for (const s of slots) {
      acc.push(u)
      u += s.u
    }
    acc.push(u)
    return acc
  }, [slots])
  const units = starts[starts.length - 1] || 1

  const W = Math.max(width, 200)
  const plotW = W - M.left - M.right
  const plotH = H - M.top - M.bottom
  const n = slots.length
  const bw = plotW / units
  const gap = bw > 6 ? Math.min(2, bw * 0.18) : 0
  const max = Math.max(1, ...months.map((m) => m.total))
  const y = scaleLinear().domain([0, max]).nice().range([plotH, 0])
  const ticks = y.ticks(4)

  const slotAtX = (x: number) => {
    const u = x / bw
    let i = 0
    while (i < n - 1 && starts[i + 1] <= u) i++
    return Math.max(0, Math.min(n - 1, i))
  }
  const idxAt = (clientX: number) => {
    const r = wrap.current?.getBoundingClientRect()
    if (!r) return null
    return slotAtX(clientX - r.left - M.left)
  }

  const commit = (a: number, b: number, moved: boolean) => {
    const lo = slotLo(slots[Math.min(a, b)])
    const hi = slotHi(slots[Math.max(a, b)])
    const s = slots[a]
    if (moved && hi > lo) onBrush(lo, hi)
    else if (s?.kind === 'month' && s.m.total) onMonth(s.m.idx)
  }

  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return
    const i = idxAt(e.clientX)
    if (i == null) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ a: i, b: i, x0: e.clientX })
  }
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const i = idxAt(e.clientX)
    setHover(i)
    setKb(null)
    if (drag && i != null && i !== drag.b) setDrag({ ...drag, b: i })
  }
  const onUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!drag) return
    setDrag(null)
    commit(drag.a, drag.b, Math.abs(e.clientX - drag.x0) > 4)
  }

  // Keyboard: ←/→ move between months, Shift extends a range, Enter opens the month / applies the range.
  const [kbAnchor, setKbAnchor] = useState<number | null>(null)
  const onKey = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    const cur = kb ?? hover ?? n - 1
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : Math.max(0, Math.min(n - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1)))
      if (e.shiftKey) setKbAnchor((a) => a ?? cur)
      else setKbAnchor(null)
      setKb(next)
      setHover(next)
    } else if (e.key === 'Enter' && kb != null) {
      e.preventDefault()
      commit(kbAnchor ?? kb, kb, kbAnchor != null && kbAnchor !== kb)
      setKbAnchor(null)
    }
  }

  // Year labels: January of each year, the first column, and the first month after a gap
  const yearMarks = slots
    .map((s, i) => ({ s, i }))
    .filter(({ s, i }) => s.kind === 'month' && (s.m.m === 1 || i === 0 || slots[i - 1]?.kind === 'gap'))
  const labelEvery = Math.max(1, Math.ceil(yearMarks.length / Math.max(1, Math.floor(plotW / 48))))

  const hi_ = hover != null ? slots[hover] : null
  const sel = drag ?? (kb != null && kbAnchor != null ? { a: kbAnchor, b: kb } : null)
  const dragLo = sel ? Math.min(sel.a, sel.b) : null
  const dragHi = sel ? Math.max(sel.a, sel.b) : null
  const hm = hi_?.kind === 'month' ? hi_.m : null

  return (
    <div ref={wrap} className="relative select-none">
      {width > 0 && (
        <svg
          width={W}
          height={H}
          className="block touch-none rounded-md"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerLeave={() => !drag && setHover(null)}
          onKeyDown={onKey}
          onBlur={() => {
            setKb(null)
            setKbAnchor(null)
            setHover(null)
          }}
          tabIndex={0}
          role="img"
          aria-label="Files per month, stacked by area. Use the arrow keys to move between months, Shift+arrows to select a range, Enter to apply."
        >
          <g transform={`translate(${M.left},${M.top})`}>
            {ticks.map((t) => (
              <g key={t} transform={`translate(0,${y(t)})`}>
                <line x1={0} x2={plotW} style={{ stroke: 'var(--border)' }} strokeDasharray={t === 0 ? undefined : '2 4'} />
                <text x={-8} dy="0.32em" textAnchor="end" className="tabular" style={{ fill: 'var(--fg-subtle)', fontSize: 10.5 }}>
                  {fmtCompact(t)}
                </text>
              </g>
            ))}

            {yearMarks.map(({ s, i }, k) => {
              const x = starts[i] * bw
              const m = (s as Extract<Slot, { kind: 'month' }>).m
              return (
                <g key={m.idx} transform={`translate(${x},0)`}>
                  {k > 0 && <line y1={0} y2={plotH + 6} style={{ stroke: 'var(--border)' }} />}
                  {k % labelEvery === 0 && (
                    <text x={4} y={plotH + 19} className="tabular" style={{ fill: 'var(--fg-muted)', fontSize: 11, fontWeight: 500 }}>
                      {m.y}
                    </text>
                  )}
                </g>
              )
            })}

            {slots.map((s, i) => {
              const x0 = starts[i] * bw
              if (s.kind === 'gap') {
                const w = s.u * bw
                return (
                  <g key={`gap-${s.from}`} opacity={dragLo != null && (i < dragLo || i > dragHi!) ? 0.4 : 1}>
                    <rect x={x0 + 1} y={0} width={Math.max(0, w - 2)} height={plotH} rx={3} style={{ fill: 'var(--hover)' }} />
                    <path
                      d={`M${x0 + w / 2 - 4},${plotH - 6} l4,-6 l0,12 l4,-6`}
                      fill="none"
                      style={{ stroke: 'var(--fg-subtle)' }}
                      strokeWidth={1.2}
                      strokeLinejoin="round"
                    />
                  </g>
                )
              }
              const m = s.m
              let acc = 0
              const dim = (inRange && !inRange(m.idx)) || (dragLo != null && (i < dragLo || i > dragHi!))
              const x = x0 + gap / 2
              const w = Math.max(0.5, bw - gap)
              return (
                <g key={m.idx} opacity={dim ? 0.28 : hover != null && hover !== i && !drag ? 0.82 : 1} style={{ transition: 'opacity 150ms' }}>
                  {areaOrder.map((a) => {
                    const v = m.areas.get(a)
                    if (!v) return null
                    const y0 = y(acc)
                    acc += v
                    const y1 = y(acc)
                    return <rect key={a} x={x} y={y1} width={w} height={Math.max(0.5, y0 - y1)} fill={areaColor(a)} rx={w > 6 ? 1.5 : 0} />
                  })}
                </g>
              )
            })}

            {dragLo != null && (
              <rect
                x={starts[dragLo] * bw}
                y={0}
                width={(starts[dragHi! + 1] - starts[dragLo]) * bw}
                height={plotH}
                style={{ fill: 'var(--accent-softer)', stroke: 'var(--accent-border)' }}
                rx={4}
                pointerEvents="none"
              />
            )}
            {hi_ && !sel && (
              <rect
                x={starts[hover!] * bw}
                y={0}
                width={hi_.u * bw}
                height={plotH}
                style={{ fill: 'var(--hover)', stroke: kb != null ? 'var(--ring)' : undefined }}
                pointerEvents="none"
              />
            )}
          </g>
        </svg>
      )}

      {hi_ && !drag && (
        <div
          className="pointer-events-none absolute top-2 z-10 w-52 rounded-lg bg-elevated p-3 text-xs shadow-lg animate-fade-in"
          style={{ left: Math.min(Math.max(M.left + (starts[hover!] + hi_.u / 2) * bw - 104, 0), W - 208) }}
        >
          {hi_.kind === 'gap' ? (
            <>
              <div className="font-semibold text-fg">
                {label(hi_.from)} – {label(hi_.to)}
              </div>
              <div className="mt-1 text-subtle">No dated files in these {Math.round((hi_.to - hi_.from + 1) / 12)} years (squeezed to save space).</div>
            </>
          ) : (
            <>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="font-semibold text-fg">
                  {monthName(hm!.m, true)} {hm!.y}
                </span>
                <span className="tabular text-muted">{fmtNum(hm!.total)}</span>
              </div>
              {hm!.total === 0 ? (
                <div className="text-subtle">No files</div>
              ) : (
                <div className="flex flex-col gap-1">
                  {[...hm!.areas.entries()]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 7)
                    .map(([a, v]) => (
                      <div key={a} className="flex items-center gap-2">
                        <span className="size-2 shrink-0 rounded-full" style={{ background: areaColor(a) }} />
                        <span className="min-w-0 flex-1 truncate text-muted">{a}</span>
                        <span className="tabular text-fg">{fmtNum(v)}</span>
                      </div>
                    ))}
                  {hm!.areas.size > 7 && <div className="text-subtle">+{hm!.areas.size - 7} more</div>}
                </div>
              )}
              {hm!.total > 0 && (
                <div className="mt-2 border-t border-line pt-1.5 text-2xs text-subtle">
                  {kb != null ? 'Enter to open · Shift+←/→ to select a range' : 'Click to open · drag to select a range'}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {sel && dragHi! > dragLo! && (
        <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-md bg-elevated px-2.5 py-1 text-xs font-medium text-fg shadow-md">
          {label(slotLo(slots[dragLo!]))} – {label(slotHi(slots[dragHi!]))}
          <span className="tabular ml-2 text-subtle">
            {fmtNum(slots.slice(dragLo!, dragHi! + 1).reduce((a, s) => a + (s.kind === 'month' ? s.m.total : 0), 0))} files
          </span>
        </div>
      )}
    </div>
  )
}
