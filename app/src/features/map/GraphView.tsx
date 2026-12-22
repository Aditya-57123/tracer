/**
 * Knowledge map: a calm, radial "constellation" of drives, areas, projects, photo tags, file types and years.
 *
 * Drawn as SVG with a fixed, deterministic layout (no physics), so nothing moves or flickers:
 *   centre   drives (sources)
 *   ring 1   areas, each owning a slice of the circle sized by how much hangs off it
 *   outside  that area's projects, then tags / file types / years, packed into rings inside the slice
 * Pan with drag, zoom with the wheel or the +/- buttons. Hover highlights a node's connections;
 * click pins it (with actions), double-click opens its files.
 */
import clsx from 'clsx'
import { Filter, FolderOpen, Maximize2, Minus, Plus, Search, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import { css, mix, parseColor, prefersReducedMotion, textOn, withAlpha, type RGBA, type ThemeColors } from './theme'
import { FILTER_KEY, fmtBytes, fmtFiles, TYPE_LABEL } from './tree'
import type { MapGraphData, MapGraphNode } from './types'

interface Props {
  data: MapGraphData
  theme: ThemeColors
  areaColor: (a: string) => string
  onFilter: (key: string, value: string) => void
  onOpenFiles: (filters: Record<string, string>) => void
}

// ------------------------------------------------------------------ groups (toggles)

type GroupKey = 'source' | 'project' | 'tag' | 'kind' | 'year'
const GROUPS: { key: GroupKey; label: string; types: string[]; on: boolean }[] = [
  { key: 'source', label: 'Drives', types: ['source', 'drive'], on: true },
  { key: 'project', label: 'Projects', types: ['project'], on: true },
  { key: 'tag', label: 'Photo tags', types: ['tag'], on: true },
  { key: 'kind', label: 'File types', types: ['kind'], on: false },
  { key: 'year', label: 'Years', types: ['year'], on: false },
]
const groupOf = (type: string): GroupKey | null => GROUPS.find((g) => g.types.includes(type))?.key ?? null
const SHOW_KEY = 'tracer-graph-show'

function loadShow(): Record<GroupKey, boolean> {
  const base = Object.fromEntries(GROUPS.map((g) => [g.key, g.on])) as Record<GroupKey, boolean>
  try {
    const saved = JSON.parse(localStorage.getItem(SHOW_KEY) || '{}')
    for (const g of GROUPS) if (typeof saved[g.key] === 'boolean') base[g.key] = saved[g.key]
  } catch {
    /* defaults */
  }
  return base
}

/** Fixed colours for satellites that don't belong to an area palette. */
const SAT_COLOR: Record<string, RGBA> = {
  tag: [245, 158, 11, 1], // amber
  kind: [20, 184, 166, 1], // teal
  year: [236, 72, 153, 1], // pink
}

const isHub = (t: string) => t === 'area' || t === 'source' || t === 'drive'
const filterKeyFor = (type: string) => FILTER_KEY[type] ?? type

// ------------------------------------------------------------------ layout

interface LNode extends MapGraphNode {
  x: number
  y: number
  r: number
  ring: number // 0 drives, 1 areas, 2+ satellite rings
}
interface LEdge {
  id: string
  a: string
  b: string
  w: number
  d: string
  colorArea: string | null
  width: number
}
interface Layout {
  nodes: LNode[]
  byId: Map<string, LNode>
  edges: LEdge[]
  neighbors: Map<string, Map<string, number>>
  rings: number[] // guide circle radii
  bounds: { x0: number; y0: number; x1: number; y1: number }
  key: string
}

const LABEL_MAX = 18
const CHAR_W = 6.4 // approx. width of one 11px Inter character in graph units
const RING_GAP = 62

const hubR = (n: number) => 22 + 9 * Math.log10(n + 1)
const satR = (n: number) => 5 + 2.6 * Math.log10(n + 1)
const short = (s: string, max = LABEL_MAX) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s)

function buildLayout(data: MapGraphData, show: Record<GroupKey, boolean>): Layout {
  // unique, visible nodes
  const seen = new Set<string>()
  const vis: MapGraphNode[] = []
  for (const n of data.nodes) {
    if (!n || n.id == null) continue
    const id = String(n.id)
    if (seen.has(id)) continue
    seen.add(id)
    const g = groupOf(n.type)
    if (g && !show[g]) continue
    vis.push({ ...n, id, n: Math.max(0, Number(n.n) || 0), s: Math.max(0, Number(n.s) || 0), area: n.area ?? null })
  }
  const sources = vis.filter((n) => n.type === 'source' || n.type === 'drive').sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
  const areas = vis.filter((n) => n.type === 'area').sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
  const areaNames = new Set(areas.map((a) => a.label))
  const typeRank: Record<string, number> = { project: 0, tag: 1, kind: 2, year: 3 }
  const sats = vis.filter((n) => !isHub(n.type))

  // satellites grouped by their main (visible) area
  const OTHER = '\u0000other'
  const groups = new Map<string, MapGraphNode[]>()
  for (const a of areas) groups.set(a.label, [])
  for (const s of sats) {
    const k = s.area && areaNames.has(s.area) ? s.area : OTHER
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(s)
  }
  for (const list of groups.values())
    list.sort(
      (a, b) =>
        (typeRank[a.type] ?? 9) - (typeRank[b.type] ?? 9) ||
        (a.type === 'year' ? a.label.localeCompare(b.label) : b.n - a.n || a.label.localeCompare(b.label)),
    )

  const out: LNode[] = []
  const rings: number[] = []

  // ring 0: drives
  const srcR = sources.map((s) => hubR(s.n))
  let R0 = 0
  if (sources.length > 1) {
    const circ = srcR.reduce((t, r) => t + 2 * r + 26, 0)
    R0 = Math.max(70, circ / (2 * Math.PI))
  }
  sources.forEach((s, i) => {
    const ang = -Math.PI / 2 + (i / Math.max(1, sources.length)) * Math.PI * 2
    out.push({ ...s, x: R0 * Math.cos(ang), y: R0 * Math.sin(ang), r: srcR[i], ring: 0 })
  })
  const maxSrc = Math.max(0, ...srcR)

  // ring 1: areas, each with a slice sized by its satellites
  const areaR = areas.map((a) => hubR(a.n))
  const maxArea = Math.max(0, ...areaR)
  const slices = [...areas.map((a) => a.label), ...(groups.get(OTHER)?.length ? [OTHER] : [])]
  const weight = (k: string) => 1.6 + (groups.get(k)?.length ?? 0)
  const W = slices.reduce((t, k) => t + weight(k), 0) || 1
  const R1 = Math.max(
    (sources.length ? R0 + maxSrc : 0) + maxArea + 90,
    areaR.reduce((t, r) => t + 2 * r + 30, 0) / (2 * Math.PI),
  )
  if (areas.length) rings.push(R1)

  // place slices, biggest area centred at the top
  let theta = -Math.PI / 2 - (Math.PI * 2 * weight(slices[0] ?? '')) / W / 2
  const satStart = R1 + maxArea + 70
  let maxRing = 0
  const raw = slices.map((k) => (Math.PI * 2 * weight(k)) / W)
  const minSpan = slices.map((k) => {
    const ai = areas.findIndex((a) => a.label === k)
    return ai >= 0 ? (2 * areaR[ai] + 40) / R1 : 0
  })
  let spans = raw.slice()
  for (let it = 0; it < 6; it++) {
    const fixed = spans.map((s, i) => s <= minSpan[i])
    const fixedSum = minSpan.reduce((t, m, i) => t + (fixed[i] ? m : 0), 0)
    const freeSum = raw.reduce((t, r, i) => t + (fixed[i] ? 0 : r), 0) || 1
    const scale = Math.max(0, Math.PI * 2 - fixedSum) / freeSum
    spans = raw.map((r, i) => (fixed[i] ? minSpan[i] : r * scale))
  }
  theta = -Math.PI / 2 - (spans[0] ?? 0) / 2
  slices.forEach((k, si) => {
    const span = spans[si]
    const mid = theta + span / 2
    const ai = areas.findIndex((a) => a.label === k)
    if (ai >= 0) out.push({ ...areas[ai], x: R1 * Math.cos(mid), y: R1 * Math.sin(mid), r: areaR[ai], ring: 1 })

    // satellites: fill rings outward inside the slice
    const list = groups.get(k) ?? []
    let ring = 0
    let i = 0
    while (i < list.length) {
      const R = satStart + ring * RING_GAP
      const avail = Math.max(40, span * R - 16)
      const row: { n: MapGraphNode; w: number; r: number }[] = []
      let used = 0
      while (i < list.length) {
        const n = list[i]
        const r = satR(n.n)
        const w = Math.max(2 * r + 12, Math.min(LABEL_MAX, n.label.length) * CHAR_W + 14)
        if (row.length && used + w > avail) break
        row.push({ n, w, r })
        used += w
        i++
      }
      // spread a little to breathe, but keep the row grouped around the slice centre
      const extra = row.length ? Math.min(28, Math.max(0, (avail - used) / row.length)) : 0
      const total = used + extra * row.length
      let pos = -total / 2
      for (const it of row) {
        const c = pos + (it.w + extra) / 2
        const ang = mid + c / R
        out.push({ ...it.n, x: R * Math.cos(ang), y: R * Math.sin(ang), r: it.r, ring: 2 + ring })
        pos += it.w + extra
      }
      maxRing = Math.max(maxRing, ring + 1)
      ring++
    }
    theta += span
  })
  for (let k = 0; k < maxRing; k++) rings.push(satStart + k * RING_GAP)

  relax(out)

  const byId = new Map(out.map((n) => [n.id, n]))
  // edges between visible nodes (merged, no self loops)
  const merged = new Map<string, { a: string; b: string; w: number }>()
  for (const e of data.edges) {
    const a = String(e.a)
    const b = String(e.b)
    if (a === b || !byId.has(a) || !byId.has(b)) continue
    const k = a < b ? `${a}\u0001${b}` : `${b}\u0001${a}`
    const cur = merged.get(k)
    const w = Math.max(0, Number(e.w) || 0)
    if (cur) cur.w += w
    else merged.set(k, { a, b, w })
  }
  const maxW = Math.max(1, ...[...merged.values()].map((e) => e.w))
  const neighbors = new Map<string, Map<string, number>>()
  const link = (p: string, q: string, w: number) => {
    if (!neighbors.has(p)) neighbors.set(p, new Map())
    neighbors.get(p)!.set(q, w)
  }
  const edges: LEdge[] = []
  for (const [id, e] of merged) {
    const p = byId.get(e.a)!
    const q = byId.get(e.b)!
    link(e.a, e.b, e.w)
    link(e.b, e.a, e.w)
    // gentle arc that bows toward the centre (a light "bundling" effect)
    const mx = (p.x + q.x) / 2
    const my = (p.y + q.y) / 2
    const pull = isHub(p.type) && isHub(q.type) ? 0.9 : 0.72
    const d = `M${p.x.toFixed(1)},${p.y.toFixed(1)}Q${(mx * pull).toFixed(1)},${(my * pull).toFixed(1)} ${q.x.toFixed(1)},${q.y.toFixed(1)}`
    const colorArea = p.type === 'area' ? p.label : q.type === 'area' ? q.label : (p.area ?? q.area ?? null)
    edges.push({ id, a: e.a, b: e.b, w: e.w, d, colorArea, width: 0.5 + 2.4 * Math.sqrt(e.w / maxW) })
  }
  edges.sort((x, y) => x.w - y.w) // heavy edges on top

  // bounds incl. labels below satellites
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const n of out) {
    const lw = isHub(n.type) ? 0 : (Math.min(LABEL_MAX, n.label.length) * CHAR_W) / 2
    x0 = Math.min(x0, n.x - Math.max(n.r, lw))
    x1 = Math.max(x1, n.x + Math.max(n.r, lw))
    y0 = Math.min(y0, n.y - n.r)
    y1 = Math.max(y1, n.y + n.r + (isHub(n.type) ? 0 : 18))
  }
  if (!out.length) {
    x0 = y0 = -100
    x1 = y1 = 100
  }
  return { nodes: out, byId, edges, neighbors, rings, bounds: { x0, y0, x1, y1 }, key: out.map((n) => n.id).join('|') }
}

const labelW = (n: { label: string }) => Math.min(LABEL_MAX, n.label.length) * CHAR_W

/** Push apart overlapping circles (and the label strip under satellites). Deterministic. */
function relax(nodes: LNode[]) {
  const pad = 6
  for (let it = 0; it < 30; it++) {
    let moved = false
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]
        const b = nodes[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        // satellite labels sit under the node: keep labels on the same line apart horizontally
        if (!isHub(a.type) && !isHub(b.type)) {
          const ly = Math.abs(b.y + b.r - (a.y + a.r))
          const need = (labelW(a) + labelW(b)) / 2 + 8
          if (ly < 15 && Math.abs(dx) < need) {
            const push = (need - Math.abs(dx)) / 2
            const sx = dx >= 0 ? 1 : -1
            a.x -= sx * push
            b.x += sx * push
            moved = true
            continue
          }
        }
        const min = a.r + b.r + pad + (!isHub(a.type) && !isHub(b.type) ? 10 : 0)
        const d2 = dx * dx + dy * dy
        if (d2 >= min * min) continue
        const d = Math.sqrt(d2) || 0.01
        const push = (min - d) / 2
        const ux = d2 ? dx / d : 1
        const uy = d2 ? dy / d : 0
        // hubs are heavier: satellites move out of their way
        const wa = isHub(a.type) && !isHub(b.type) ? 0.15 : !isHub(a.type) && isHub(b.type) ? 1.85 : 1
        const wb = 2 - wa
        a.x -= ux * push * wa
        a.y -= uy * push * wa
        b.x += ux * push * wb
        b.y += uy * push * wb
        moved = true
      }
    }
    if (!moved) break
  }
}

// ------------------------------------------------------------------ component

interface View {
  x: number
  y: number
  k: number
}

export default function GraphView({ data, theme, areaColor, onFilter, onOpenFiles }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const gRef = useRef<SVGGElement>(null)
  const view = useRef<View>({ x: 0, y: 0, k: 1 })
  const fitK = useRef(1)
  const touched = useRef(false) // user panned/zoomed: don't auto-fit on resize
  const anim = useRef(0)
  const callbacks = useRef({ onFilter, onOpenFiles })
  callbacks.current = { onFilter, onOpenFiles }

  const [show, setShow] = useState(loadShow)
  const [hover, setHover] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchIdx, setSearchIdx] = useState(0)

  useEffect(() => {
    try {
      localStorage.setItem(SHOW_KEY, JSON.stringify(show))
    } catch {
      /* ignore */
    }
  }, [show])

  const layout = useMemo(() => buildLayout(data, show), [data, show])
  const hubIndex = useMemo(() => new Map(layout.nodes.filter((n) => isHub(n.type)).map((n, i) => [n.id, i])), [layout])
  const counts = useMemo(() => {
    const c: Record<string, number> = {}
    const ids = new Set<string>()
    for (const n of data.nodes) {
      if (!n || ids.has(String(n.id))) continue
      ids.add(String(n.id))
      const g = groupOf(n.type)
      if (g) c[g] = (c[g] ?? 0) + 1
    }
    return c
  }, [data])

  // colours
  const colors = useMemo(() => {
    const area = new Map<string, RGBA>()
    const get = (a: string | null | undefined): RGBA => {
      if (!a) return mix(theme.muted, theme.bg, 0.2)
      let c = area.get(a)
      if (!c) {
        c = parseColor(areaColor(a), theme.accent)
        area.set(a, c)
      }
      return c
    }
    const node = (n: MapGraphNode): RGBA => {
      if (n.type === 'area') return get(n.label)
      if (n.type === 'project') return get(n.area)
      if (n.type === 'source' || n.type === 'drive') return theme.dark ? mix(theme.fg, theme.bg, 0.8) : mix(theme.fg, theme.bg, 0.06)
      return SAT_COLOR[n.type] ?? get(n.area)
    }
    return { area: get, node }
  }, [theme, areaColor])

  // ------------------------------------------------------------ camera
  const apply = () => {
    const { x, y, k } = view.current
    gRef.current?.setAttribute('transform', `translate(${x.toFixed(2)},${y.toFixed(2)}) scale(${k.toFixed(4)})`)
    const svg = svgRef.current
    if (svg) {
      // labels stay readable when zoomed out; satellites' labels hide when very far
      const rel = k / fitK.current
      svg.style.setProperty('--lf', `${(11 * Math.min(1.7, Math.max(1, 1 / k))).toFixed(2)}px`)
      svg.dataset.zoom = rel < 0.75 && k < 0.55 ? 'far' : 'near'
    }
  }
  const fitView = (b = layout.bounds) => {
    const el = wrapRef.current
    if (!el) return null
    const w = el.clientWidth || 800
    const h = el.clientHeight || 600
    const pad = 30
    const top = 58 // the toolbar floats over the top of the canvas
    const k = Math.min((w - 2 * pad) / Math.max(1, b.x1 - b.x0), (h - top - pad) / Math.max(1, b.y1 - b.y0), 2.2)
    fitK.current = k
    return { k, x: w / 2 - ((b.x0 + b.x1) / 2) * k, y: top + (h - top - pad) / 2 - ((b.y0 + b.y1) / 2) * k }
  }
  const animateTo = (to: View, ms = 420) => {
    cancelAnimationFrame(anim.current)
    if (prefersReducedMotion() || ms <= 0) {
      view.current = to
      apply()
      return
    }
    const from = { ...view.current }
    const t0 = performance.now()
    const ease = (t: number) => 1 - Math.pow(1 - t, 3)
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms)
      const e = ease(t)
      view.current = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e }
      apply()
      if (t < 1) anim.current = requestAnimationFrame(step)
    }
    anim.current = requestAnimationFrame(step)
  }
  const zoomBy = (f: number, cx?: number, cy?: number, ms = 220) => {
    const el = wrapRef.current
    if (!el) return
    const v = view.current
    const k = Math.min(fitK.current * 8, Math.max(fitK.current * 0.5, v.k * f))
    const px = cx ?? el.clientWidth / 2
    const py = cy ?? el.clientHeight / 2
    const gx = (px - v.x) / v.k
    const gy = (py - v.y) / v.k
    touched.current = true
    animateTo({ k, x: px - gx * k, y: py - gy * k }, ms)
  }

  // fit when the set of nodes changes (not on plain data refreshes with the same layout)
  useLayoutEffect(() => {
    const f = fitView()
    if (f) {
      view.current = f
      touched.current = false
      apply()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.key])

  // keep fitted on resize until the user moves the camera
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      if (touched.current) return
      const f = fitView()
      if (f) {
        view.current = f
        apply()
      }
    })
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout])

  // wheel zoom (non-passive so the page doesn't scroll)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      zoomBy(Math.exp(-e.deltaY * 0.0016), e.clientX - rect.left, e.clientY - rect.top, 0)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // drag to pan
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const onPointerDown = (e: RPointerEvent) => {
    if (e.button !== 0) return
    cancelAnimationFrame(anim.current)
    drag.current = { x: e.clientX, y: e.clientY, vx: view.current.x, vy: view.current.y, moved: false }
  }
  const onPointerMove = (e: RPointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    if (!d.moved) {
      d.moved = true
      ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    }
    touched.current = true
    view.current = { ...view.current, x: d.vx + dx, y: d.vy + dy }
    apply()
  }
  const endDrag = (e: RPointerEvent) => {
    const d = drag.current
    drag.current = null
    if (d?.moved) (e.currentTarget as Element).releasePointerCapture?.(e.pointerId)
    return d?.moved ?? false
  }

  // ------------------------------------------------------------ interactions
  const clickTimer = useRef(0)
  const nodeClick = (id: string) => {
    window.clearTimeout(clickTimer.current)
    clickTimer.current = window.setTimeout(() => setPinned((p) => (p === id ? null : id)), 200)
  }
  const nodeDouble = (n: LNode) => {
    window.clearTimeout(clickTimer.current)
    callbacks.current.onOpenFiles({ [filterKeyFor(n.type)]: n.label })
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinned(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    // pinned node may disappear after a toggle
    if (pinned && !layout.byId.has(pinned)) setPinned(null)
  }, [layout, pinned])

  const focusNode = (id: string) => {
    const n = layout.byId.get(id)
    const el = wrapRef.current
    if (!n || !el) return
    setPinned(id)
    setSearchOpen(false)
    const k = Math.max(view.current.k, fitK.current * 2)
    touched.current = true
    animateTo({ k, x: el.clientWidth / 2 - n.x * k, y: el.clientHeight / 2 - n.y * k }, 520)
  }
  const resetView = () => {
    setPinned(null)
    const f = fitView()
    if (f) {
      touched.current = false
      animateTo(f, 380)
    }
  }

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return []
    return layout.nodes
      .filter((n) => n.label.toLowerCase().includes(q))
      .sort((a, b) => (a.label.toLowerCase().startsWith(q) ? 0 : 1) - (b.label.toLowerCase().startsWith(q) ? 0 : 1) || b.n - a.n)
      .slice(0, 8)
  }, [search, layout])

  // ------------------------------------------------------------ render
  const focus = hover ?? pinned
  const near = focus ? layout.neighbors.get(focus) : undefined
  const isOn = (id: string) => !focus || id === focus || !!near?.has(id)
  const dark = theme.dark
  const info = focus ? layout.byId.get(focus) : undefined
  const topLinks = info
    ? [...(layout.neighbors.get(info.id) ?? new Map<string, number>()).entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([id, w]) => ({ n: layout.byId.get(id)!, w }))
        .filter((x) => x.n)
    : []

  const bgGlow = css(withAlpha(theme.accent, dark ? 0.1 : 0.07))
  const dot = css(withAlpha(theme.fg, dark ? 0.06 : 0.07))
  const labelColor = css(withAlpha(theme.fg, dark ? 0.72 : 0.7))
  const haloColor = css(withAlpha(theme.bg, 0.9))

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <div
        ref={wrapRef}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
        style={{
          backgroundColor: css(theme.bg),
          backgroundImage: `radial-gradient(ellipse 60% 55% at 50% 50%, ${bgGlow}, transparent 70%), radial-gradient(${dot} 1px, transparent 1.2px)`,
          backgroundSize: '100% 100%, 22px 22px',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => {
          const moved = endDrag(e)
          if (!moved && e.target === svgRef.current) setPinned(null)
        }}
        onPointerCancel={endDrag}
      >
        <style>{GRAPH_CSS}</style>
        <svg ref={svgRef} className="pk-graph absolute inset-0 h-full w-full" data-zoom="near" data-focus={focus ? 'on' : 'off'}>
          <defs>
            <filter id="pk-glow" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="14" />
            </filter>
            {layout.nodes
              .filter((n) => isHub(n.type))
              .map((n, i) => {
                const c = colors.node(n)
                return (
                  <radialGradient key={n.id} id={`pk-hub-${i}`} cx="35%" cy="30%" r="75%">
                    <stop offset="0%" stopColor={css(mix(c, [255, 255, 255, 1], n.type === 'area' ? 0.3 : dark ? 0.12 : 0.18))} />
                    <stop offset="100%" stopColor={css(c)} />
                  </radialGradient>
                )
              })}
          </defs>
          <g ref={gRef}>
            <g key={layout.key} className="pk-scene">
              {/* orbit guides */}
              <g className="pk-orbits" pointerEvents="none" fill="none" stroke={css(withAlpha(theme.fg, dark ? 0.06 : 0.07))} strokeDasharray="2 6">
                {layout.rings.map((r) => (
                  <circle key={r} r={r} />
                ))}
              </g>

              {/* edges */}
              <g fill="none" strokeLinecap="round">
                {layout.edges.map((e) => {
                  const on = focus ? e.a === focus || e.b === focus : false
                  const c = colors.area(e.colorArea)
                  return (
                    <path
                      key={e.id}
                      d={e.d}
                      className={clsx('pk-edge', on && 'pk-on')}
                      stroke={css(withAlpha(c, on ? 0.9 : dark ? 0.2 : 0.22))}
                      strokeWidth={on ? e.width + 0.9 : e.width}
                      opacity={focus && !on ? 0.12 : 1}
                    />
                  )
                })}
              </g>

              {/* glows under areas */}
              <g filter="url(#pk-glow)" className="pk-glows" pointerEvents="none">
                {layout.nodes
                  .filter((n) => n.type === 'area')
                  .map((n) => (
                    <circle key={n.id} cx={n.x} cy={n.y} r={n.r * 1.15} fill={css(colors.node(n))} opacity={isOn(n.id) ? (dark ? 0.42 : 0.3) : 0.05} />
                  ))}
              </g>

              {/* nodes */}
              {layout.nodes.map((n) => {
                  const c = colors.node(n)
                  const on = isOn(n.id)
                  const hub = isHub(n.type)
                  const delay = Math.min(600, n.ring * 90 + (hub ? 0 : 40))
                  return (
                    <g
                      key={n.id}
                      transform={`translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`}
                      className={clsx('pk-node', !on && 'pk-dim', n.id === pinned && 'pk-pinned')}
                      onPointerEnter={() => setHover(n.id)}
                      onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                      onPointerDown={(e) => e.stopPropagation()}
                      onPointerUp={(e) => e.stopPropagation()}
                      onClick={() => nodeClick(n.id)}
                      onDoubleClick={() => nodeDouble(n)}
                    >
                      <g className="pk-pop" style={{ animationDelay: `${delay}ms` }}>
                        {hub ? (
                          <HubNode n={n} fill={`url(#pk-hub-${hubIndex.get(n.id) ?? 0})`} base={c} theme={theme} />
                        ) : (
                          <SatNode n={n} color={c} theme={theme} />
                        )}
                      </g>
                    </g>
                  )
                })}

              {/* satellite labels on top of everything */}
              <g className="pk-labels" pointerEvents="none" textAnchor="middle" style={{ paintOrder: 'stroke' }} stroke={haloColor} strokeWidth={3.2} strokeLinejoin="round">
                {layout.nodes
                  .filter((n) => !isHub(n.type) || !hubText(n).fits)
                  .map((n) => {
                    const on = isOn(n.id)
                    const hub = isHub(n.type)
                    const strong = (focus && on) || hub
                    return (
                      <text
                        key={n.id}
                        x={n.x}
                        y={n.y + n.r + (hub ? 7 : 4)}
                        dominantBaseline="hanging"
                        className={clsx('pk-label', !on && 'pk-dim', strong && 'pk-strong')}
                        fill={strong ? css(theme.fg) : labelColor}
                        style={{ animationDelay: `${Math.min(700, n.ring * 90 + 120)}ms` }}
                      >
                        {short(n.label, hub ? 26 : LABEL_MAX)}
                      </text>
                    )
                  })}
              </g>
            </g>
          </g>
        </svg>

        {/* top bar: search, zoom, toggles */}
        <div className="pointer-events-none absolute top-3 right-3 left-3 z-10 flex flex-wrap items-start gap-2">
          <div className="pointer-events-auto relative w-60" onPointerDown={(e) => e.stopPropagation()}>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-subtle" aria-hidden />
            <input
              type="search"
              value={search}
              placeholder="Find in the map…"
              aria-label="Find a node in the map"
              onChange={(e) => {
                setSearch(e.target.value)
                setSearchIdx(0)
                setSearchOpen(true)
              }}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => window.setTimeout(() => setSearchOpen(false), 120)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setSearchIdx((i) => Math.min(matches.length - 1, i + 1))
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setSearchIdx((i) => Math.max(0, i - 1))
                } else if (e.key === 'Enter' && matches[searchIdx]) {
                  e.preventDefault()
                  focusNode(matches[searchIdx].id)
                } else if (e.key === 'Escape') {
                  setSearch('')
                  setSearchOpen(false)
                }
              }}
              className="h-8 w-full rounded-lg border border-line bg-surface/90 pr-7 pl-8 text-sm text-fg shadow-sm backdrop-blur outline-none placeholder:text-faint focus:border-accent-line"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-sm p-0.5 text-subtle hover:bg-hover hover:text-fg"
              >
                <X className="size-3.5" />
              </button>
            )}
            {searchOpen && search.trim() && (
              <ul className="absolute top-9 right-0 left-0 overflow-hidden rounded-lg border border-line bg-elevated py-1 shadow-lg" role="listbox">
                {matches.length === 0 && <li className="px-3 py-2 text-xs text-subtle">Nothing in the map matches</li>}
                {matches.map((m, i) => (
                  <li key={m.id} role="option" aria-selected={i === searchIdx}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => focusNode(m.id)}
                      onMouseEnter={() => setSearchIdx(i)}
                      className={clsx('flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm', i === searchIdx ? 'bg-hover' : '')}
                    >
                      <span className="size-2.5 shrink-0 rounded-full" style={{ background: css(colors.node(m)) }} />
                      <span className="min-w-0 flex-1 truncate text-fg">{m.label}</span>
                      <span className="text-2xs text-subtle">{TYPE_LABEL[m.type] ?? m.type}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div
            className="pointer-events-auto flex h-8 items-center rounded-lg border border-line bg-surface/90 shadow-sm backdrop-blur"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <IconBtn label="Zoom out" onClick={() => zoomBy(1 / 1.35)}>
              <Minus className="size-3.5" />
            </IconBtn>
            <IconBtn label="Zoom in" onClick={() => zoomBy(1.35)}>
              <Plus className="size-3.5" />
            </IconBtn>
            <span className="h-4 w-px bg-line" aria-hidden />
            <IconBtn label="Fit to screen" onClick={resetView}>
              <Maximize2 className="size-3.5" />
            </IconBtn>
          </div>

          <div
            className="pointer-events-auto flex flex-wrap items-center gap-1 rounded-lg border border-line bg-surface/90 p-0.5 shadow-sm backdrop-blur"
            role="group"
            aria-label="Show in the map"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {GROUPS.filter((g) => (counts[g.key] ?? 0) > 0).map((g) => {
              const on = show[g.key]
              const sw =
                g.key === 'source'
                  ? colors.node({ id: '', type: 'source', label: '', n: 0, s: 0 })
                  : g.key === 'project'
                    ? theme.accent
                    : SAT_COLOR[g.key]
              return (
                <button
                  key={g.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setShow((s) => ({ ...s, [g.key]: !s[g.key] }))}
                  className={clsx(
                    'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors duration-150',
                    on ? 'bg-hover text-fg' : 'text-subtle hover:text-muted',
                  )}
                >
                  <span
                    className="size-2.5 rounded-full transition-opacity"
                    style={{
                      background: g.key === 'source' ? css(sw) : 'transparent',
                      boxShadow: g.key === 'source' ? undefined : `inset 0 0 0 2px ${css(sw)}`,
                      opacity: on ? 1 : 0.4,
                    }}
                  />
                  {g.label}
                  <span className="tabular-nums text-subtle">{counts[g.key]}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* info card */}
        {info && (
          <div
            className={clsx(
              'absolute right-3 bottom-3 z-10 w-72 rounded-xl border border-line bg-elevated/95 p-3.5 text-xs shadow-lg backdrop-blur',
              pinned === info.id ? 'pointer-events-auto' : 'pointer-events-none',
            )}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <span className="size-3 shrink-0 rounded-full" style={{ background: css(colors.node(info)) }} />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{info.label}</span>
              {pinned === info.id && (
                <button type="button" aria-label="Close" onClick={() => setPinned(null)} className="rounded-sm p-0.5 text-subtle hover:bg-hover hover:text-fg">
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <div className="mt-0.5 text-subtle">
              {TYPE_LABEL[info.type] ?? info.type}
              {info.area && info.type !== 'area' ? ` · ${info.area}` : ''}
            </div>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <Stat label="Files" value={fmtFiles(info.n)} />
              <Stat label="Size" value={fmtBytes(info.s)} />
            </div>
            {topLinks.length > 0 && (
              <div className="mt-2.5">
                <div className="mb-1 text-2xs font-medium tracking-wide text-subtle uppercase">Most connected</div>
                <ul className="space-y-0.5">
                  {topLinks.map(({ n, w }) => (
                    <li key={n.id} className="flex items-center gap-1.5 text-muted">
                      <span className="size-2 shrink-0 rounded-full" style={{ background: css(colors.node(n)) }} />
                      <span className="min-w-0 flex-1 truncate">{n.label}</span>
                      <span className="tabular-nums text-subtle">{fmtFiles(w)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {pinned === info.id ? (
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => callbacks.current.onOpenFiles({ [filterKeyFor(info.type)]: info.label })}
                  className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md bg-accent px-2 text-xs font-medium text-accent-fg hover:opacity-90"
                >
                  <FolderOpen className="size-3.5" aria-hidden /> Show files
                </button>
                <button
                  type="button"
                  onClick={() => callbacks.current.onFilter(filterKeyFor(info.type), info.label)}
                  className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md border border-line px-2 text-xs text-fg hover:bg-hover"
                >
                  <Filter className="size-3.5" aria-hidden /> Filter map
                </button>
              </div>
            ) : (
              <div className="mt-2.5 text-2xs text-subtle">Click to pin · double-click to open its files</div>
            )}
          </div>
        )}
      </div>

      {/* legend */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-surface px-4 py-2 text-xs">
        {layout.nodes
          .filter((n) => n.type === 'area')
          .slice(0, 16)
          .map((n) => (
            <span key={n.id} className="flex items-center gap-1.5 text-2xs text-muted">
              <span className="size-2 rounded-full" style={{ background: css(colors.node(n)) }} />
              {n.label}
            </span>
          ))}
        <span className="ml-auto text-2xs text-subtle">Drag to move · scroll to zoom · circle size = number of files</span>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ pieces

/** Font size for a hub's inside text, and whether its name fits inside the circle. */
function hubText(n: { r: number; label: string }) {
  const fs = Math.max(9.5, Math.min(14, n.r * 0.34))
  const maxChars = Math.max(4, Math.floor((n.r * 1.7) / (fs * 0.56)))
  return { fs, fits: n.label.length <= maxChars }
}

function HubNode({ n, fill, base, theme }: { n: LNode; fill: string; base: RGBA; theme: ThemeColors }) {
  const ink = textOn(base)
  const { fs, fits } = hubText(n)
  const drive = n.type !== 'area'
  return (
    <>
      <circle r={n.r} fill={fill} stroke={drive ? css(withAlpha(theme.fg, theme.dark ? 0.28 : 0.12)) : css(withAlpha([255, 255, 255, 1], 0.22))} strokeWidth={drive ? 1.5 : 1} />
      <circle r={n.r + 5} fill="none" className="pk-ring" stroke={css(base)} strokeWidth={2} />
      {fits ? (
        <>
          <text textAnchor="middle" fill={ink} style={{ fontSize: fs, fontWeight: 600 }} y={-fs * 0.12}>
            {n.label}
          </text>
          <text textAnchor="middle" fill={ink} opacity={0.78} style={{ fontSize: fs * 0.82, fontVariantNumeric: 'tabular-nums' }} y={fs * 1.05}>
            {n.n.toLocaleString()}
          </text>
        </>
      ) : (
        <text textAnchor="middle" dominantBaseline="central" fill={ink} style={{ fontSize: fs * 1.05, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
          {n.n.toLocaleString()}
        </text>
      )}
    </>
  )
}

function SatNode({ n, color, theme }: { n: LNode; color: RGBA; theme: ThemeColors }) {
  return (
    <>
      <circle r={n.r} fill={css(theme.bg)} stroke={css(color)} strokeWidth={2.2} />
      <circle r={Math.max(1.6, n.r * 0.4)} fill={css(color)} opacity={0.85} />
      <circle r={n.r + 4} fill="none" className="pk-ring" stroke={css(color)} strokeWidth={1.6} />
    </>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-hover/60 px-2 py-1.5">
      <div className="text-2xs text-subtle">{label}</div>
      <div className="text-sm font-semibold tabular-nums text-fg">{value}</div>
    </div>
  )
}

function IconBtn({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="flex h-7 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg">
      {children}
    </button>
  )
}

const GRAPH_CSS = `
.pk-graph text { font-family: inherit; }
.pk-graph .pk-label { font-size: var(--lf, 11px); transition: opacity .18s ease, fill .18s ease; }
.pk-graph .pk-label.pk-strong { font-weight: 600; }
.pk-graph[data-zoom='far'] .pk-label:not(.pk-strong) { opacity: 0; }
.pk-graph .pk-node { cursor: pointer; transition: opacity .18s ease; }
.pk-graph .pk-dim { opacity: .14; }
.pk-graph .pk-edge { transition: opacity .18s ease, stroke .18s ease; }
.pk-graph .pk-edge.pk-on { stroke-dasharray: 5 7; animation: pk-flow 1.1s linear infinite; }
.pk-graph .pk-glows circle { transition: opacity .25s ease; }
.pk-graph .pk-ring { opacity: 0; transition: opacity .15s ease; }
.pk-graph .pk-node:hover .pk-ring, .pk-graph .pk-pinned .pk-ring { opacity: .55; }
.pk-graph .pk-pop { transform-box: fill-box; transform-origin: center; animation: pk-in .55s cubic-bezier(.2,.8,.2,1) backwards; }
.pk-graph .pk-scene > g:nth-child(2) { animation: pk-fade .7s ease .25s backwards; }
.pk-graph .pk-orbits { animation: pk-fade .9s ease backwards; }
.pk-graph .pk-labels text { animation: pk-fade .5s ease backwards; }
@keyframes pk-in { from { opacity: 0; transform: scale(.4); } to { opacity: 1; transform: scale(1); } }
@keyframes pk-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes pk-flow { to { stroke-dashoffset: -24; } }
@media (prefers-reduced-motion: reduce) {
  .pk-graph .pk-pop, .pk-graph .pk-scene > g, .pk-graph .pk-labels text { animation: none !important; }
  .pk-graph .pk-edge.pk-on { animation: none; stroke-dasharray: none; }
}
`
