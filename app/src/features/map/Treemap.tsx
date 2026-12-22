import { hierarchy, treemap, treemapSquarify } from 'd3-hierarchy'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type MouseEvent } from 'react'
import type { ChartProps } from './Sunburst'
import { truncate } from './text'
import { css, easeInOut, prefersReducedMotion, textOn } from './theme'
import { fmtValue, isAncestorOf, ownValue, type BuiltTree, type PNode } from './tree'
import type { MapTreeNode } from './types'

interface Tile {
  node: PNode
  depth: 1 | 2
  x0: number
  y0: number
  x1: number
  y1: number
  header: boolean
}

interface Layout {
  focusId: string
  tiles: Tile[]
  byId: Map<string, Tile>
}

const DURATION = 300
const HEADER = 20
const FONT = '500 11px "Inter Variable", ui-sans-serif, system-ui, "Segoe UI", sans-serif'
const FONT_BOLD = '600 11.5px "Inter Variable", ui-sans-serif, system-ui, "Segoe UI", sans-serif'
const FONT_SMALL = '400 10.5px "Inter Variable", ui-sans-serif, system-ui, "Segoe UI", sans-serif'

/** Two-level squarified treemap of `focus` (its children, and their children). */
function computeLayout(tree: BuiltTree, focus: PNode, w: number, h: number): Layout {
  const by = tree.by
  const level1 = new Set<MapTreeNode>(focus.data.children ?? [])
  const level2 = new Set<MapTreeNode>()
  for (const c of level1) for (const g of c.children ?? []) level2.add(g)
  const root = hierarchy<MapTreeNode>(focus.data, (d) => (d === focus.data || level1.has(d) ? d.children : undefined))
    .sum((d) => (level2.has(d) ? Math.max(0, Number(d[by]) || 0) : ownValue(d, by)))
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
  const laid = treemap<MapTreeNode>()
    .tile(treemapSquarify.ratio(1.25))
    .size([Math.max(1, w), Math.max(1, h)])
    .paddingInner(3)
    .paddingTop((d) => (d.depth === 1 && d.children && d.y1 - d.y0 > 46 && d.x1 - d.x0 > 64 ? HEADER : d.depth === 1 && d.children ? 3 : 0))
    .paddingRight((d) => (d.depth === 1 && d.children ? 3 : 0))
    .paddingBottom((d) => (d.depth === 1 && d.children ? 3 : 0))
    .paddingLeft((d) => (d.depth === 1 && d.children ? 3 : 0))
    .round(true)(root)

  const tiles: Tile[] = []
  const byId = new Map<string, Tile>()
  laid.each((d) => {
    if (d.depth < 1 || d.depth > 2) return
    if ((d.value ?? 0) <= 0 || d.x1 - d.x0 < 1 || d.y1 - d.y0 < 1) return
    const node = tree.byData.get(d.data)
    if (!node) return
    const t: Tile = {
      node,
      depth: d.depth as 1 | 2,
      x0: d.x0,
      y0: d.y0,
      x1: d.x1,
      y1: d.y1,
      header: d.depth === 1 && !!d.children && d.y1 - d.y0 > 46 && d.x1 - d.x0 > 64,
    }
    tiles.push(t)
    byId.set(node.id, t)
  })
  return { focusId: focus.id, tiles, byId }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, rr)
}

interface Xf {
  sx: number
  sy: number
  tx: number
  ty: number
}
const IDENTITY: Xf = { sx: 1, sy: 1, tx: 0, ty: 0 }

export default function Treemap(props: ChartProps) {
  const { tree, focus, width, height } = props
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const layout = useMemo(() => computeLayout(tree, focus, width, height), [tree, focus, width, height])
  const layoutRef = useRef(layout)
  const xfRef = useRef<Xf>(IDENTITY)
  const alphaRef = useRef(1)
  const animRef = useRef(0)

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const { width: w, height: h, colors, theme, hoverId, tree: t } = propsRef.current
    const dpr = window.devicePixelRatio || 1
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const L = layoutRef.current
    const xf = xfRef.current
    const hover = hoverId ? t.byId.get(hoverId) ?? null : null
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    ctx.clip()

    for (const pass of [1, 2] as const) {
      for (const tile of L.tiles) {
        if (tile.depth !== pass) continue
        const x = tile.x0 * xf.sx + xf.tx
        const y = tile.y0 * xf.sy + xf.ty
        const tw = (tile.x1 - tile.x0) * xf.sx
        const th = (tile.y1 - tile.y0) * xf.sy
        if (x > w || y > h || x + tw < 0 || y + th < 0 || tw < 0.5 || th < 0.5) continue
        const fill = colors.get(tile.node.id) ?? theme.muted
        const dim = !!hover && !(isAncestorOf(tile.node, hover) || isAncestorOf(hover, tile.node))
        ctx.globalAlpha = alphaRef.current * (dim ? 0.35 : 1)
        ctx.fillStyle = css(fill)
        roundRect(ctx, x, y, tw, th, pass === 1 ? 6 : 4)
        ctx.fill()
        if (tile.node.id === hoverId) {
          ctx.lineWidth = 2
          ctx.strokeStyle = css(theme.fg)
          ctx.stroke()
        }

        // Labels.
        const ink = textOn(fill)
        ctx.fillStyle = ink
        ctx.textBaseline = 'middle'
        const name = tile.node.data.name || '(unnamed)'
        const val = fmtValue(tile.node.value ?? 0, propsRef.current.tree.by)
        if (pass === 1 && tile.header) {
          ctx.font = FONT_BOLD
          ctx.textAlign = 'left'
          const valW = tw > 150 ? ctx.measureText(val).width + 12 : 0
          ctx.fillText(truncate(ctx, name, tw - 14 - valW), x + 7, y + HEADER / 2 + 1)
          if (valW) {
            ctx.font = FONT_SMALL
            ctx.textAlign = 'right'
            ctx.globalAlpha *= 0.8
            ctx.fillText(val, x + tw - 7, y + HEADER / 2 + 1)
          }
        } else if ((pass === 2 || !tile.node.children) && tw > 40 && th > 18) {
          ctx.font = FONT
          ctx.textAlign = 'left'
          ctx.fillText(truncate(ctx, name, tw - 12), x + 6, y + 11)
          if (th > 34) {
            ctx.font = FONT_SMALL
            ctx.globalAlpha *= 0.78
            ctx.fillText(truncate(ctx, val, tw - 12), x + 6, y + 26)
          }
        }
      }
    }
    ctx.restore()
    ctx.globalAlpha = 1
  }, [])

  // Animate between layouts when the focus changes (zoom in from the clicked tile / out to the parent).
  const prev = useRef<{ layout: Layout; tree: BuiltTree; focus: PNode } | null>(null)
  useEffect(() => {
    const before = prev.current
    prev.current = { layout, tree, focus }
    layoutRef.current = layout
    cancelAnimationFrame(animRef.current)
    let from: Xf | null = null
    if (before && before.tree === tree && before.focus !== focus && !prefersReducedMotion()) {
      const w = Math.max(1, width)
      const h = Math.max(1, height)
      if (isAncestorOf(before.focus, focus)) {
        // Zoom in: new layout grows out of the rect the target occupied in the old layout.
        let n: PNode | null = focus
        let r: Tile | undefined
        while (n && !(r = before.layout.byId.get(n.id))) n = n.parent as PNode | null
        if (r) from = { sx: (r.x1 - r.x0) / w, sy: (r.y1 - r.y0) / h, tx: r.x0, ty: r.y0 }
      } else if (isAncestorOf(focus, before.focus)) {
        // Zoom out: start magnified on where the old focus sits in the new layout.
        let n: PNode | null = before.focus
        let r: Tile | undefined
        while (n && !(r = layout.byId.get(n.id))) n = n.parent as PNode | null
        if (r && r.x1 - r.x0 > 0 && r.y1 - r.y0 > 0) {
          const sx = w / (r.x1 - r.x0)
          const sy = h / (r.y1 - r.y0)
          from = { sx, sy, tx: -r.x0 * sx, ty: -r.y0 * sy }
        }
      }
    }
    if (!from) {
      xfRef.current = IDENTITY
      alphaRef.current = 1
      draw()
      return
    }
    const f = from
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / DURATION)
      const e = easeInOut(t)
      xfRef.current = {
        sx: f.sx + (1 - f.sx) * e,
        sy: f.sy + (1 - f.sy) * e,
        tx: f.tx * (1 - e),
        ty: f.ty * (1 - e),
      }
      alphaRef.current = 0.35 + 0.65 * Math.min(1, t * 1.6)
      draw()
      if (t < 1) animRef.current = requestAnimationFrame(step)
    }
    animRef.current = requestAnimationFrame(step)
    return () => cancelAnimationFrame(animRef.current)
  }, [layout, tree, focus, width, height, draw])

  useLayoutEffect(() => {
    draw()
  }, [props.colors, props.theme, props.hoverId, draw])

  const hit = (x: number, y: number): PNode | null => {
    const tiles = layoutRef.current.tiles
    let best: Tile | null = null
    for (const t of tiles) {
      if (x >= t.x0 && x < t.x1 && y >= t.y0 && y < t.y1 && (!best || t.depth > best.depth)) best = t
    }
    return best?.node ?? null
  }

  const local = (e: MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  return (
    <canvas
      ref={canvasRef}
      style={{ width, height, display: 'block' }}
      onMouseMove={(e) => {
        const { x, y } = local(e)
        const n = hit(x, y)
        canvasRef.current!.style.cursor = n ? 'pointer' : 'default'
        props.onHover(n, { x: e.clientX, y: e.clientY })
      }}
      onMouseLeave={() => props.onHover(null)}
      onClick={(e) => {
        const { x, y } = local(e)
        const n = hit(x, y)
        if (n) props.onPick(n)
      }}
      onContextMenu={(e) => {
        if (focus.parent) {
          e.preventDefault()
          props.onUp()
        }
      }}
      aria-hidden
    />
  )
}
