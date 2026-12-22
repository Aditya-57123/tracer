/**
 * Galaxy: the same map data as the graph, drawn as a spiral galaxy.
 *
 *   core          your drives, as bright stars around a warm glowing centre
 *   spiral arms   one per area, in the area's colour; more files = a longer, denser, brighter arm
 *   star systems  projects, placed along their area's arm and named
 *
 * Canvas 2D. The soft nebula/core glow is painted once into an offscreen canvas; stars, twinkle
 * and labels are drawn per frame. Positions come from a seeded random generator, so the galaxy
 * looks the same every time for the same data. Rotation is very slow, can be paused, and is off
 * with prefers-reduced-motion.
 */
import clsx from 'clsx'
import { Filter, FolderOpen, Maximize2, Minus, Pause, Play, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { css, mix, parseColor, prefersReducedMotion, type RGBA, type ThemeColors } from './theme'
import { FILTER_KEY, fmtBytes, fmtFiles, TYPE_LABEL } from './tree'
import type { MapGraphData, MapGraphNode } from './types'

interface Props {
  data: MapGraphData
  theme: ThemeColors
  areaColor: (a: string) => string
  onFilter: (key: string, value: string) => void
  onOpenFiles: (filters: Record<string, string>) => void
}

const R = 1000 // galaxy radius in world units
const TWIST = 2.7 // radians an arm turns from core to rim
const ROT_PERIOD_S = 300 // one revolution every 5 minutes
const STAR_BUDGET = 6500
const filterKeyFor = (type: string) => FILTER_KEY[type] ?? type

// ------------------------------------------------------------------ seeded random

function hashStr(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const gauss = (r: () => number) => {
  const u = Math.max(1e-9, r())
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r())
}

// ------------------------------------------------------------------ model

interface Star {
  x: number
  y: number
  size: number // px on screen
  bucket: number // index into colour buckets (batched fillStyle)
  tw: number // twinkle phase, or -1 for steady stars
}
interface Body {
  node: MapGraphNode
  x: number
  y: number
  size: number // core radius in px
  color: RGBA
  kind: 'drive' | 'project'
}
interface ArmLabel {
  node: MapGraphNode
  x: number
  y: number
  color: RGBA
}
interface Nebula {
  x: number
  y: number
  r: number
  color: RGBA
  a: number
}
interface Galaxy {
  stars: Star[]
  buckets: string[]
  bodies: Body[]
  arms: ArmLabel[]
  nebulae: Nebula[]
  key: string
}

function armPoint(offset: number, t: number) {
  const r = 70 + t * (R - 70)
  const th = offset + t * TWIST
  return { x: r * Math.cos(th), y: r * Math.sin(th), th }
}

function buildGalaxy(data: MapGraphData, areaColor: (a: string) => string, accent: RGBA): Galaxy {
  const seen = new Set<string>()
  const nodes: MapGraphNode[] = []
  for (const n of data.nodes) {
    if (!n || n.id == null || seen.has(String(n.id))) continue
    seen.add(String(n.id))
    nodes.push({ ...n, id: String(n.id), n: Math.max(0, Number(n.n) || 0), s: Math.max(0, Number(n.s) || 0) })
  }
  const areas = nodes.filter((n) => n.type === 'area').sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
  const drives = nodes.filter((n) => n.type === 'source' || n.type === 'drive').sort((a, b) => b.n - a.n)
  const projects = nodes.filter((n) => n.type === 'project')
  const key = nodes.map((n) => n.id).join('|')
  const rand = rng(hashStr(key))

  const white: RGBA = [255, 255, 255, 1]
  const warm: RGBA = [255, 226, 180, 1]
  const cool: RGBA = [190, 210, 255, 1]
  const buckets: string[] = []
  const bucketOf = new Map<string, number>()
  const bucket = (c: RGBA, a: number) => {
    const k = `${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a}`
    let i = bucketOf.get(k)
    if (i == null) {
      i = buckets.length
      buckets.push(`rgba(${k})`)
      bucketOf.set(k, i)
    }
    return i
  }
  const alphas = [0.35, 0.55, 0.75, 0.95]
  const stars: Star[] = []
  const nebulae: Nebula[] = []
  const pushStar = (x: number, y: number, c: RGBA, bright = 0) => {
    const a = alphas[Math.min(3, Math.floor(rand() * 3.2) + bright)]
    const size = 0.6 + rand() * rand() * 1.9 + bright * 0.5
    stars.push({ x, y, size, bucket: bucket(c, a), tw: rand() < 0.12 ? rand() * Math.PI * 2 : -1 })
  }

  // background disk + core
  for (let i = 0; i < 1100; i++) {
    const r = Math.abs(gauss(rand)) * R * 0.42
    const th = rand() * Math.PI * 2
    pushStar(r * Math.cos(th), r * Math.sin(th), mix(cool, white, rand()), 0)
  }
  for (let i = 0; i < 650; i++) {
    const r = Math.abs(gauss(rand)) * 75
    const th = rand() * Math.PI * 2
    pushStar(r * Math.cos(th), r * Math.sin(th), mix(warm, white, rand() * 0.6), 1)
  }
  nebulae.push({ x: 0, y: 0, r: 260, color: warm, a: 0.55 })
  nebulae.push({ x: 0, y: 0, r: 120, color: white, a: 0.5 })

  // arms
  const maxN = Math.max(1, ...areas.map((a) => a.n))
  const weights = areas.map((a) => Math.pow(a.n + 1, 0.55))
  const wSum = weights.reduce((t, w) => t + w, 0) || 1
  const arms: ArmLabel[] = []
  const armOf = new Map<string, { offset: number; tMax: number; color: RGBA }>()
  areas.forEach((a, i) => {
    const offset = (i / Math.max(1, areas.length)) * Math.PI * 2 - Math.PI / 2
    const tMax = 0.42 + 0.56 * Math.sqrt(a.n / maxN)
    const color = parseColor(areaColor(a.label), accent)
    armOf.set(a.label, { offset, tMax, color })
    const count = Math.max(70, Math.round((STAR_BUDGET * weights[i]) / wSum))
    for (let k = 0; k < count; k++) {
      const t = tMax * Math.pow(rand(), 0.75)
      const p = armPoint(offset, t)
      const spread = 14 + 75 * t
      const nx = -Math.sin(p.th)
      const ny = Math.cos(p.th)
      const g = gauss(rand) * spread
      const along = gauss(rand) * 10
      const c = mix(color, white, 0.15 + rand() * 0.6)
      pushStar(p.x + nx * g + Math.cos(p.th) * along, p.y + ny * g + Math.sin(p.th) * along, c, rand() < 0.08 ? 1 : 0)
    }
    // nebula clouds along the arm
    const clouds = 6 + Math.round(10 * Math.sqrt(a.n / maxN))
    for (let k = 0; k < clouds; k++) {
      const t = (tMax * (k + 0.6)) / clouds
      const p = armPoint(offset, t)
      const off = gauss(rand) * (10 + 30 * t)
      nebulae.push({
        x: p.x - Math.sin(p.th) * off,
        y: p.y + Math.cos(p.th) * off,
        r: 55 + 110 * t + rand() * 40,
        color,
        a: 0.16 + 0.1 * (1 - t),
      })
    }
    const tip = armPoint(offset, Math.min(1.04, tMax + 0.07))
    arms.push({ node: a, x: tip.x, y: tip.y, color })
  })

  // star systems: projects along their area's arm, drives in the core
  const bodies: Body[] = []
  const byArea = new Map<string, MapGraphNode[]>()
  for (const p of projects) {
    const k = p.area && armOf.has(p.area) ? p.area : ''
    if (!byArea.has(k)) byArea.set(k, [])
    byArea.get(k)!.push(p)
  }
  for (const [area, list] of byArea) {
    list.sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
    const arm = armOf.get(area)
    list.forEach((p, k) => {
      let x: number
      let y: number
      let color: RGBA
      if (arm) {
        const t = arm.tMax * (0.22 + (0.74 * (k + 0.5)) / list.length)
        const pt = armPoint(arm.offset, t)
        const side = (k % 2 ? 1 : -1) * (18 + 36 * t) * (0.5 + rand() * 0.6)
        x = pt.x - Math.sin(pt.th) * side
        y = pt.y + Math.cos(pt.th) * side
        color = mix(arm.color, white, 0.35)
      } else {
        const r = R * (0.35 + rand() * 0.5)
        const th = rand() * Math.PI * 2
        x = r * Math.cos(th)
        y = r * Math.sin(th)
        color = cool
      }
      bodies.push({ node: p, x, y, size: 1.8 + 1.3 * Math.log10(p.n + 1), color, kind: 'project' })
    })
  }
  drives.forEach((d, i) => {
    const r = drives.length > 1 ? 34 + 14 * (i % 2) : 0
    const th = (i / Math.max(1, drives.length)) * Math.PI * 2 + 0.4
    bodies.push({ node: d, x: r * Math.cos(th), y: r * Math.sin(th), size: 2.6 + 1.2 * Math.log10(d.n + 1), color: white, kind: 'drive' })
  })

  // sort stars by bucket so the canvas changes fillStyle rarely
  stars.sort((a, b) => a.bucket - b.bucket)
  return { stars, buckets, bodies, arms, nebulae, key }
}

/** A soft round glow sprite in one colour (cached). */
const spriteCache = new Map<string, HTMLCanvasElement>()
function glowSprite(c: RGBA) {
  const k = `${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])}`
  let s = spriteCache.get(k)
  if (s) return s
  s = document.createElement('canvas')
  s.width = s.height = 64
  const g = s.getContext('2d')!
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, `rgba(${k},1)`)
  grad.addColorStop(0.25, `rgba(${k},0.45)`)
  grad.addColorStop(0.6, `rgba(${k},0.1)`)
  grad.addColorStop(1, `rgba(${k},0)`)
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  spriteCache.set(k, s)
  return s
}

/** Nebulae + core glow, painted once into a square offscreen canvas covering the galaxy. */
function paintNebula(gx: Galaxy, px: number) {
  const c = document.createElement('canvas')
  c.width = c.height = px
  const g = c.getContext('2d')!
  const s = px / (2.3 * R)
  g.translate(px / 2, px / 2)
  g.scale(s, s)
  g.globalCompositeOperation = 'lighter'
  for (const n of gx.nebulae) {
    g.globalAlpha = n.a
    g.drawImage(glowSprite(n.color), n.x - n.r, n.y - n.r, n.r * 2, n.r * 2)
  }
  return c
}

// ------------------------------------------------------------------ component

interface View {
  x: number
  y: number
  k: number
}
interface Hit {
  id: string
  x: number
  y: number
  r: number
}

export default function GalaxyView({ data, theme, areaColor, onFilter, onOpenFiles }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const view = useRef<View>({ x: 0, y: 0, k: 1 })
  const fitK = useRef(1)
  const angle = useRef(0)
  const hits = useRef<Hit[]>([])
  const dirty = useRef(true)
  const focusRef = useRef<string | null>(null)
  const callbacks = useRef({ onFilter, onOpenFiles })
  callbacks.current = { onFilter, onOpenFiles }

  const reduced = useMemo(() => prefersReducedMotion(), [])
  const [playing, setPlaying] = useState(!reduced)
  const playingRef = useRef(playing)
  playingRef.current = playing
  const [hover, setHover] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)

  const galaxy = useMemo(() => buildGalaxy(data, areaColor, theme.accent), [data, areaColor, theme.accent])
  const nebula = useMemo(() => paintNebula(galaxy, 1600), [galaxy])
  const byId = useMemo(() => {
    const m = new Map<string, { node: MapGraphNode; color: RGBA }>()
    for (const b of galaxy.bodies) m.set(b.node.id, { node: b.node, color: b.color })
    for (const a of galaxy.arms) m.set(a.node.id, { node: a.node, color: a.color })
    return m
  }, [galaxy])
  const links = useMemo(() => {
    const m = new Map<string, Map<string, number>>()
    for (const e of data.edges) {
      const a = String(e.a)
      const b = String(e.b)
      if (!byId.has(a) || !byId.has(b)) continue
      for (const [p, q] of [
        [a, b],
        [b, a],
      ]) {
        if (!m.has(p)) m.set(p, new Map())
        m.get(p)!.set(q, (m.get(p)!.get(q) ?? 0) + (Number(e.w) || 0))
      }
    }
    return m
  }, [data, byId])

  focusRef.current = hover ?? pinned
  useEffect(() => {
    dirty.current = true
  }, [hover, pinned])

  // far background stars (screen space, fixed)
  const sky = useMemo(() => {
    const r = rng(7)
    return Array.from({ length: 260 }, () => ({ x: r(), y: r(), a: 0.15 + r() * 0.45, s: r() < 0.1 ? 1.4 : 0.8 }))
  }, [])

  const fit = () => {
    const el = wrapRef.current
    if (!el) return
    const w = el.clientWidth || 800
    const h = el.clientHeight || 600
    const k = Math.min(w, h) / (2 * R * 1.12)
    fitK.current = k
    view.current = { x: 0, y: 0, k }
    dirty.current = true
  }

  // ---------------------------------------------------------- render loop
  useEffect(() => {
    const canvas = canvasRef.current
    const el = wrapRef.current
    if (!canvas || !el) return
    const ctx = canvas.getContext('2d')!
    let raf = 0
    let last = performance.now()
    let dpr = 1

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.max(1, Math.round(el.clientWidth * dpr))
      canvas.height = Math.max(1, Math.round(el.clientHeight * dpr))
      dirty.current = true
    }
    resize()
    fit()
    const ro = new ResizeObserver(() => {
      resize()
      if (Math.abs(view.current.k - fitK.current) < 1e-6 && !view.current.x && !view.current.y) fit()
    })
    ro.observe(el)

    const draw = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      const animate = playingRef.current
      if (animate) {
        angle.current += (dt * Math.PI * 2) / ROT_PERIOD_S
        dirty.current = true
      }
      if (dirty.current) {
        dirty.current = false
        render(now / 1000, animate)
      }
      raf = requestAnimationFrame(draw)
    }

    const render = (time: number, twinkle: boolean) => {
      const W = canvas.width
      const H = canvas.height
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, W, H)
      ctx.scale(dpr, dpr)
      const w = W / dpr
      const h = H / dpr

      // fixed far stars
      ctx.fillStyle = '#fff'
      for (const s of sky) {
        ctx.globalAlpha = s.a
        ctx.fillRect(s.x * w, s.y * h, s.s, s.s)
      }
      ctx.globalAlpha = 1

      const { x: vx, y: vy, k } = view.current
      const cx = w / 2 + vx
      const cy = h / 2 + vy
      const cos = Math.cos(angle.current)
      const sin = Math.sin(angle.current)
      const toScreen = (x: number, y: number) => ({ x: cx + k * (x * cos - y * sin), y: cy + k * (x * sin + y * cos) })
      const focus = focusRef.current
      const near = focus ? links.get(focus) : undefined
      const dimAll = !!focus

      ctx.save()
      ctx.translate(cx, cy)
      ctx.scale(k, k)
      ctx.rotate(angle.current)
      ctx.globalCompositeOperation = 'lighter'

      // nebulae + core glow
      ctx.globalAlpha = dimAll ? 0.55 : 1
      const span = 2.3 * R
      ctx.drawImage(nebula, -span / 2, -span / 2, span, span)

      // stars, batched by colour; size stays constant on screen
      const inv = 1 / k
      const zoomBoost = Math.min(1.6, Math.max(0.8, Math.sqrt(k / fitK.current)))
      let cur = -1
      ctx.globalAlpha = dimAll ? 0.6 : 1
      for (const s of galaxy.stars) {
        if (s.bucket !== cur) {
          cur = s.bucket
          ctx.fillStyle = galaxy.buckets[cur]
        }
        const sz = s.size * zoomBoost * inv
        if (s.tw >= 0 && twinkle) {
          const a = 0.55 + 0.45 * Math.sin(time * 2.2 + s.tw)
          ctx.globalAlpha = (dimAll ? 0.6 : 1) * a
          ctx.fillRect(s.x - sz / 2, s.y - sz / 2, sz, sz)
          ctx.globalAlpha = dimAll ? 0.6 : 1
        } else ctx.fillRect(s.x - sz / 2, s.y - sz / 2, sz, sz)
      }
      ctx.restore()

      // bodies (screen space so they stay round and crisp)
      ctx.globalCompositeOperation = 'lighter'
      const newHits: Hit[] = []
      for (const b of galaxy.bodies) {
        const p = toScreen(b.x, b.y)
        if (p.x < -40 || p.y < -40 || p.x > w + 40 || p.y > h + 40) continue
        const on = !focus || b.node.id === focus || !!near?.has(b.node.id)
        const size = b.size * zoomBoost * (b.node.id === focus ? 1.5 : 1)
        const glow = size * (b.kind === 'drive' ? 9 : 7)
        ctx.globalAlpha = on ? 0.9 : 0.15
        ctx.drawImage(glowSprite(b.color), p.x - glow / 2, p.y - glow / 2, glow, glow)
        ctx.globalAlpha = on ? 1 : 0.25
        ctx.fillStyle = '#fff'
        ctx.beginPath()
        ctx.arc(p.x, p.y, size * 0.55, 0, Math.PI * 2)
        ctx.fill()
        // cross flare on drives and focus
        if (b.kind === 'drive' || b.node.id === focus) {
          ctx.globalAlpha = on ? 0.5 : 0.1
          ctx.fillRect(p.x - size * 4, p.y - 0.5, size * 8, 1)
          ctx.fillRect(p.x - 0.5, p.y - size * 4, 1, size * 8)
        }
        newHits.push({ id: b.node.id, x: p.x, y: p.y, r: Math.max(9, size * 2.2) })
      }
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1

      // connection threads to the focused body
      if (focus && near) {
        const f = galaxy.bodies.find((b) => b.node.id === focus) ?? null
        const fa = f ? null : galaxy.arms.find((a) => a.node.id === focus)
        const from = f ? toScreen(f.x, f.y) : fa ? toScreen(fa.x, fa.y) : null
        if (from) {
          ctx.lineWidth = 1
          for (const id of near.keys()) {
            const b = galaxy.bodies.find((x) => x.node.id === id)
            const a = b ? null : galaxy.arms.find((x) => x.node.id === id)
            const to = b ? toScreen(b.x, b.y) : a ? toScreen(a.x, a.y) : null
            if (!to) continue
            const grad = ctx.createLinearGradient(from.x, from.y, to.x, to.y)
            grad.addColorStop(0, 'rgba(255,255,255,0.55)')
            grad.addColorStop(1, 'rgba(255,255,255,0.05)')
            ctx.strokeStyle = grad
            ctx.beginPath()
            ctx.moveTo(from.x, from.y)
            ctx.lineTo(to.x, to.y)
            ctx.stroke()
          }
        }
      }

      // labels: arms (areas) at their tips, then drives and the bigger projects, skipping overlaps
      const boxes: { x0: number; y0: number; x1: number; y1: number }[] = []
      const free = (x0: number, y0: number, x1: number, y1: number) => {
        for (const b of boxes) if (x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0) return false
        boxes.push({ x0, y0, x1, y1 })
        return true
      }
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      for (const a of galaxy.arms) {
        const p = toScreen(a.x, a.y)
        const on = !focus || a.node.id === focus || !!near?.has(a.node.id)
        ctx.font = '600 12px Inter Variable, Inter, system-ui, sans-serif'
        const label = a.node.label.toUpperCase()
        const tw = ctx.measureText(label).width + label.length * 1.2
        if (!free(p.x - tw / 2 - 4, p.y - 10, p.x + tw / 2 + 4, p.y + 22)) continue
        ctx.globalAlpha = on ? 1 : 0.25
        ctx.textAlign = 'center'
        ctx.letterSpacing = '1.2px'
        ctx.fillStyle = css(mix(a.color, [255, 255, 255, 1], 0.35))
        ctx.fillText(label, p.x, p.y)
        ctx.letterSpacing = '0px'
        ctx.font = '500 10.5px Inter Variable, Inter, system-ui, sans-serif'
        ctx.fillStyle = 'rgba(255,255,255,0.55)'
        ctx.fillText(`${a.node.n.toLocaleString()} files`, p.x, p.y + 14)
        newHits.push({ id: a.node.id, x: p.x, y: p.y + 4, r: Math.max(18, tw / 2) })
      }
      const order = [...galaxy.bodies].sort((a, b) =>
        a.node.id === focus ? -1 : b.node.id === focus ? 1 : (b.kind === 'drive' ? 1 : 0) - (a.kind === 'drive' ? 1 : 0) || b.node.n - a.node.n,
      )
      const rel = k / fitK.current
      const maxLabels = Math.round(18 * rel * rel + 8)
      let shown = 0
      for (const b of order) {
        const isFocus = b.node.id === focus
        const linked = !!near?.has(b.node.id)
        if (!isFocus && !linked && shown >= maxLabels) continue
        if (focus && !isFocus && !linked) continue
        const p = toScreen(b.x, b.y)
        if (p.x < 0 || p.y < 0 || p.x > w || p.y > h) continue
        ctx.font = `${isFocus ? 600 : b.kind === 'drive' ? 600 : 500} ${b.kind === 'drive' ? 12 : 11}px Inter Variable, Inter, system-ui, sans-serif`
        const label = b.node.label.length > 22 ? b.node.label.slice(0, 21) + '…' : b.node.label
        const tw = ctx.measureText(label).width
        const lx = p.x + b.size * 2 + 6
        if (!isFocus && !free(lx - 2, p.y - 8, lx + tw + 2, p.y + 8)) continue
        if (isFocus) boxes.push({ x0: lx, y0: p.y - 8, x1: lx + tw, y1: p.y + 8 })
        ctx.textAlign = 'left'
        ctx.globalAlpha = 1
        ctx.strokeStyle = 'rgba(4,6,18,0.85)'
        ctx.lineWidth = 3
        ctx.strokeText(label, lx, p.y)
        ctx.fillStyle = isFocus ? '#fff' : b.kind === 'drive' ? 'rgba(255,255,255,0.92)' : 'rgba(226,232,255,0.8)'
        ctx.fillText(label, lx, p.y)
        shown++
      }
      ctx.globalAlpha = 1
      hits.current = newHits
    }

    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [galaxy, nebula, links, sky])

  // ---------------------------------------------------------- interaction
  const pick = (mx: number, my: number) => {
    let best: Hit | null = null
    let bd = Infinity
    for (const h of hits.current) {
      const d = Math.hypot(h.x - mx, h.y - my)
      if (d <= h.r && d < bd) {
        best = h
        bd = d
      }
    }
    return best?.id ?? null
  }
  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrapRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const zoomAt = (f: number, mx?: number, my?: number) => {
    const el = wrapRef.current
    if (!el) return
    const v = view.current
    const k = Math.min(fitK.current * 10, Math.max(fitK.current * 0.6, v.k * f))
    const px = (mx ?? el.clientWidth / 2) - el.clientWidth / 2
    const py = (my ?? el.clientHeight / 2) - el.clientHeight / 2
    // keep the point under the cursor fixed
    view.current = { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k }
    dirty.current = true
  }
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const p = local(e)
      zoomAt(Math.exp(-e.deltaY * 0.0016), p.x, p.y)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const clickTimer = useRef(0)

  const info = (hover ?? pinned) ? byId.get((hover ?? pinned)!) : undefined
  const topLinks = info
    ? [...(links.get(info.node.id) ?? new Map<string, number>()).entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([id, w]) => ({ x: byId.get(id)!, w }))
        .filter((x) => x.x)
    : []

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <div
        ref={wrapRef}
        className={clsx('relative min-h-0 flex-1 touch-none overflow-hidden select-none', hover ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing')}
        style={{
          background:
            'radial-gradient(ellipse 70% 60% at 50% 50%, #141a3a 0%, #0a0d22 45%, #04050d 100%), #04050d',
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          drag.current = { x: e.clientX, y: e.clientY, vx: view.current.x, vy: view.current.y, moved: false }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d) {
            const dx = e.clientX - d.x
            const dy = e.clientY - d.y
            if (d.moved || Math.hypot(dx, dy) > 4) {
              if (!d.moved) (e.currentTarget as Element).setPointerCapture?.(e.pointerId)
              d.moved = true
              view.current = { ...view.current, x: d.vx + dx, y: d.vy + dy }
              dirty.current = true
              return
            }
          }
          const p = local(e)
          const id = pick(p.x, p.y)
          if (id !== hover) setHover(id)
        }}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          if (d?.moved) {
            ;(e.currentTarget as Element).releasePointerCapture?.(e.pointerId)
            return
          }
          const p = local(e)
          const id = pick(p.x, p.y)
          window.clearTimeout(clickTimer.current)
          clickTimer.current = window.setTimeout(() => setPinned((cur) => (id ? (cur === id ? null : id) : null)), 200)
        }}
        onDoubleClick={(e) => {
          window.clearTimeout(clickTimer.current)
          const p = local(e)
          const id = pick(p.x, p.y)
          const n = id ? byId.get(id)?.node : undefined
          if (n) callbacks.current.onOpenFiles({ [filterKeyFor(n.type)]: n.label })
        }}
        onPointerLeave={() => setHover(null)}
      >
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-label="Galaxy map of your drives, areas and projects" />

        {/* controls */}
        <div
          className="absolute top-3 left-3 z-10 flex h-8 items-center rounded-lg border border-white/10 bg-white/5 text-white/70 shadow-sm backdrop-blur"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <Btn label={playing ? 'Pause rotation' : 'Rotate'} onClick={() => setPlaying((p) => !p)}>
            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </Btn>
          <span className="h-4 w-px bg-white/10" aria-hidden />
          <Btn label="Zoom out" onClick={() => zoomAt(1 / 1.35)}>
            <Minus className="size-3.5" />
          </Btn>
          <Btn label="Zoom in" onClick={() => zoomAt(1.35)}>
            <Plus className="size-3.5" />
          </Btn>
          <Btn
            label="Fit to screen"
            onClick={() => {
              setPinned(null)
              fit()
            }}
          >
            <Maximize2 className="size-3.5" />
          </Btn>
        </div>

        {/* info card */}
        {info && (
          <div
            className={clsx(
              'absolute right-3 bottom-3 z-10 w-72 rounded-xl border border-white/10 bg-[#0b0f24]/85 p-3.5 text-xs text-white/80 shadow-2xl backdrop-blur-md',
              pinned === info.node.id ? 'pointer-events-auto' : 'pointer-events-none',
            )}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <span className="size-3 shrink-0 rounded-full" style={{ background: css(info.color), boxShadow: `0 0 10px ${css(info.color)}` }} />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-white">{info.node.label}</span>
              {pinned === info.node.id && (
                <button type="button" aria-label="Close" onClick={() => setPinned(null)} className="rounded-sm p-0.5 text-white/50 hover:bg-white/10 hover:text-white">
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <div className="mt-0.5 text-white/50">
              {info.node.type === 'area' ? 'Area (spiral arm)' : info.node.type === 'project' ? 'Project (star system)' : (TYPE_LABEL[info.node.type] ?? info.node.type)}
              {info.node.area && info.node.type !== 'area' ? ` · ${info.node.area}` : ''}
            </div>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <div className="rounded-md bg-white/5 px-2 py-1.5">
                <div className="text-2xs text-white/45">Files</div>
                <div className="text-sm font-semibold tabular-nums text-white">{fmtFiles(info.node.n)}</div>
              </div>
              <div className="rounded-md bg-white/5 px-2 py-1.5">
                <div className="text-2xs text-white/45">Size</div>
                <div className="text-sm font-semibold tabular-nums text-white">{fmtBytes(info.node.s)}</div>
              </div>
            </div>
            {topLinks.length > 0 && (
              <div className="mt-2.5">
                <div className="mb-1 text-2xs font-medium tracking-wide text-white/45 uppercase">Most connected</div>
                <ul className="space-y-0.5">
                  {topLinks.map(({ x, w }) => (
                    <li key={x.node.id} className="flex items-center gap-1.5">
                      <span className="size-2 shrink-0 rounded-full" style={{ background: css(x.color) }} />
                      <span className="min-w-0 flex-1 truncate">{x.node.label}</span>
                      <span className="tabular-nums text-white/45">{fmtFiles(w)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {pinned === info.node.id ? (
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => callbacks.current.onOpenFiles({ [filterKeyFor(info.node.type)]: info.node.label })}
                  className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md bg-white/90 px-2 text-xs font-medium text-[#0b0f24] hover:bg-white"
                >
                  <FolderOpen className="size-3.5" aria-hidden /> Show files
                </button>
                <button
                  type="button"
                  onClick={() => callbacks.current.onFilter(filterKeyFor(info.node.type), info.node.label)}
                  className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md border border-white/15 px-2 text-xs text-white hover:bg-white/10"
                >
                  <Filter className="size-3.5" aria-hidden /> Filter map
                </button>
              </div>
            ) : (
              <div className="mt-2.5 text-2xs text-white/45">Click to pin · double-click to open its files</div>
            )}
          </div>
        )}

        <div className="pointer-events-none absolute bottom-3 left-3 text-2xs text-white/40">
          Core = drives · arms = areas · named stars = projects · brighter, longer arms hold more files
        </div>
      </div>
    </div>
  )
}

function Btn({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="flex h-7 w-8 items-center justify-center rounded-md hover:bg-white/10 hover:text-white">
      {children}
    </button>
  )
}
