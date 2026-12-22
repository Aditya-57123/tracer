import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent } from 'react'
import { truncate } from './text'
import { css, easeInOut, prefersReducedMotion, textOn, type RGBA, type ThemeColors } from './theme'
import { isAncestorOf, type BuiltTree, type PNode } from './tree'

export interface ChartProps {
  tree: BuiltTree
  focus: PNode
  hoverId: string | null
  colors: Map<string, RGBA>
  theme: ThemeColors
  width: number
  height: number
  onHover: (n: PNode | null, client?: { x: number; y: number }) => void
  onPick: (n: PNode) => void
  onUp: () => void
}

const RINGS = 3
const TAU = Math.PI * 2
const DURATION = 300
const FONT = '500 11px "Inter Variable", ui-sans-serif, system-ui, "Segoe UI", sans-serif'

interface View {
  x0: number
  x1: number
  depth: number
}


function geometry(w: number, h: number) {
  const R = Math.max(24, Math.min(w, h) / 2 - 6)
  const hole = R * 0.3
  return { cx: w / 2, cy: h / 2, R, hole, ringW: (R - hole) / RINGS }
}

export default function Sunburst(props: ChartProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const viewRef = useRef<View>({ x0: props.focus.x0, x1: props.focus.x1, depth: props.focus.depth })
  const animRef = useRef(0)
  const nodesRef = useRef<PNode[]>([])
  const treeRef = useRef<BuiltTree | null>(null)
  const centerHover = useRef(false)

  if (treeRef.current !== props.tree) {
    treeRef.current = props.tree
    nodesRef.current = props.tree.root.descendants() as PNode[]
  }

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const { width: w, height: h, colors, theme, hoverId, tree, focus } = propsRef.current
    const dpr = window.devicePixelRatio || 1
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (w < 40 || h < 40) return

    const { cx, cy, R, hole, ringW } = geometry(w, h)
    const v = viewRef.current
    const span = Math.max(1e-9, v.x1 - v.x0)
    const hover = hoverId ? tree.byId.get(hoverId) ?? null : null
    const sep = css(theme.surface)
    const labels: { n: PNode; a0: number; a1: number; r0: number; r1: number; fill: RGBA; dim: boolean }[] = []

    ctx.lineWidth = 1
    ctx.strokeStyle = sep
    for (const d of nodesRef.current) {
      const rel = d.depth - v.depth
      if (rel <= 0 || rel > RINGS + 1) continue
      let r0 = hole + (rel - 1) * ringW
      let r1 = r0 + ringW
      if (r1 <= hole + 0.5 || r0 >= R) continue
      r0 = Math.max(r0, hole)
      r1 = Math.min(r1, R)
      const t0 = Math.max(0, Math.min(1, (d.x0 - v.x0) / span))
      const t1 = Math.max(0, Math.min(1, (d.x1 - v.x0) / span))
      if (t1 - t0 <= 0 || (t1 - t0) * TAU * r1 < 0.35) continue
      const a0 = t0 * TAU - Math.PI / 2
      const a1 = t1 * TAU - Math.PI / 2
      const fill = colors.get(d.id) ?? theme.muted
      const dim = !!hover && !(isAncestorOf(d, hover) || isAncestorOf(hover, d))
      ctx.globalAlpha = dim ? 0.32 : 1
      ctx.fillStyle = css(fill)
      ctx.beginPath()
      if (t1 - t0 >= 0.9999) {
        ctx.arc(cx, cy, r1 - 0.5, 0, TAU)
        ctx.arc(cx, cy, r0 + 0.5, TAU, 0, true)
      } else {
        ctx.arc(cx, cy, r1 - 0.5, a0, a1)
        ctx.arc(cx, cy, r0 + 0.5, a1, a0, true)
      }
      ctx.closePath()
      ctx.fill()
      if ((t1 - t0) * TAU * r1 > 3) ctx.stroke()
      if (d.id === hoverId) {
        ctx.globalAlpha = 1
        ctx.save()
        ctx.lineWidth = 2
        ctx.strokeStyle = css(theme.fg)
        ctx.stroke()
        ctx.restore()
      }
      const mid = (r0 + r1) / 2
      if (ringW >= 30 && (t1 - t0) * TAU * mid >= 13) labels.push({ n: d, a0, a1, r0, r1, fill, dim })
    }
    ctx.globalAlpha = 1

    // Labels, oriented radially and flipped on the left half so they read left-to-right.
    ctx.font = FONT
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const l of labels) {
      const text = truncate(ctx, l.n.data.name || '(unnamed)', l.r1 - l.r0 - 12)
      if (!text) continue
      const theta = (l.a0 + l.a1) / 2
      const mid = (l.r0 + l.r1) / 2
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(theta)
      ctx.translate(mid, 0)
      const norm = ((theta % TAU) + TAU) % TAU
      if (norm > Math.PI / 2 && norm < (3 * Math.PI) / 2) ctx.rotate(Math.PI)
      ctx.globalAlpha = l.dim ? 0.4 : 1
      ctx.fillStyle = textOn(l.fill)
      ctx.fillText(text, 0, 0.5)
      ctx.restore()
    }

    // Centre disc.
    ctx.beginPath()
    ctx.arc(cx, cy, hole - 3, 0, TAU)
    ctx.fillStyle = css(centerHover.current && focus.parent ? theme.bg : theme.surface)
    ctx.fill()
    ctx.lineWidth = 1
    ctx.strokeStyle = css(theme.border)
    ctx.stroke()
  }, [])

  // Animate the view toward the focus node.
  const lastTree = useRef(props.tree)
  useEffect(() => {
    const to: View = { x0: props.focus.x0, x1: props.focus.x1, depth: props.focus.depth }
    cancelAnimationFrame(animRef.current)
    const treeChanged = lastTree.current !== props.tree
    lastTree.current = props.tree
    const from = { ...viewRef.current }
    if (treeChanged || prefersReducedMotion()) {
      viewRef.current = to
      draw()
      return
    }
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / DURATION)
      const e = easeInOut(t)
      viewRef.current = {
        x0: from.x0 + (to.x0 - from.x0) * e,
        x1: from.x1 + (to.x1 - from.x1) * e,
        depth: from.depth + (to.depth - from.depth) * e,
      }
      draw()
      if (t < 1) animRef.current = requestAnimationFrame(step)
    }
    animRef.current = requestAnimationFrame(step)
    return () => cancelAnimationFrame(animRef.current)
  }, [props.focus, props.tree, draw])

  useLayoutEffect(() => {
    draw()
  }, [props.width, props.height, props.colors, props.theme, props.hoverId, draw])

  /** Node (or 'center') under a canvas-relative point, using the target view. */
  const hit = (x: number, y: number): PNode | 'center' | null => {
    const { width: w, height: h, focus } = propsRef.current
    const { cx, cy, R, hole, ringW } = geometry(w, h)
    const dx = x - cx
    const dy = y - cy
    const r = Math.hypot(dx, dy)
    if (r < hole - 3) return 'center'
    if (r > R) return null
    const ring = Math.floor((r - hole) / ringW) + 1
    let ang = Math.atan2(dy, dx) + Math.PI / 2
    if (ang < 0) ang += TAU
    const t = focus.x0 + (ang / TAU) * (focus.x1 - focus.x0)
    let node: PNode | null = focus
    for (let k = 0; k < ring && node; k++) {
      const kids = (node.children ?? []) as PNode[]
      node = kids.find((c) => (c.value ?? 0) > 0 && c.x0 <= t && t < c.x1) ?? null
    }
    return node
  }

  const local = (e: MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  return (
    <canvas
      ref={canvasRef}
      style={{ width: props.width, height: props.height, display: 'block' }}
      onMouseMove={(e) => {
        const { x, y } = local(e)
        const h = hit(x, y)
        const isCenter = h === 'center'
        if (isCenter !== centerHover.current) {
          centerHover.current = isCenter
          draw()
        }
        const canvas = canvasRef.current!
        canvas.style.cursor = (isCenter && propsRef.current.focus.parent) || (h && h !== 'center') ? 'pointer' : 'default'
        props.onHover(h && h !== 'center' ? h : null, { x: e.clientX, y: e.clientY })
      }}
      onMouseLeave={() => {
        centerHover.current = false
        props.onHover(null)
        draw()
      }}
      onClick={(e) => {
        const { x, y } = local(e)
        const h = hit(x, y)
        if (h === 'center') props.onUp()
        else if (h) props.onPick(h)
      }}
      aria-hidden
    />
  )
}

