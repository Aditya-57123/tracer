import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'

/** [r, g, b, a] with r/g/b in 0..255 and a in 0..1 */
export type RGBA = [number, number, number, number]

export interface ThemeColors {
  bg: RGBA
  surface: RGBA
  fg: RGBA
  muted: RGBA
  subtle: RGBA
  border: RGBA
  accent: RGBA
  dark: boolean
}

// ---------------------------------------------------------------- parsing

let probeCtx: CanvasRenderingContext2D | null = null
const parseCache = new Map<string, RGBA>()

/**
 * Parse any CSS colour the browser understands (hex, rgb(), oklab(), color-mix() results...)
 * by painting it onto a 1x1 canvas. Cached.
 */
export function parseColor(css: string, fallback: RGBA = [128, 128, 128, 1]): RGBA {
  const key = css.trim()
  if (!key) return fallback
  const hit = parseCache.get(key)
  if (hit) return hit
  if (!probeCtx) {
    const c = document.createElement('canvas')
    c.width = c.height = 1
    probeCtx = c.getContext('2d', { willReadFrequently: true })
  }
  if (!probeCtx) return fallback
  probeCtx.clearRect(0, 0, 1, 1)
  probeCtx.fillStyle = '#010203' // sentinel: invalid colours leave this in place
  probeCtx.fillStyle = key
  probeCtx.fillRect(0, 0, 1, 1)
  const d = probeCtx.getImageData(0, 0, 1, 1).data
  const out: RGBA = [d[0], d[1], d[2], Math.round((d[3] / 255) * 1000) / 1000]
  const val = out[0] === 1 && out[1] === 2 && out[2] === 3 && key !== '#010203' ? fallback : out
  parseCache.set(key, val)
  return val
}

export function css([r, g, b, a]: RGBA): string {
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`
}

/** Linear blend: t=0 -> a, t=1 -> b. Alpha is blended too. */
export function mix(a: RGBA, b: RGBA, t: number): RGBA {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]
}

/** Composite a (possibly translucent) colour over an opaque background. */
export function flatten(c: RGBA, over: RGBA): RGBA {
  const a = c[3]
  return [c[0] * a + over[0] * (1 - a), c[1] * a + over[1] * (1 - a), c[2] * a + over[2] * (1 - a), 1]
}

export function withAlpha(c: RGBA, a: number): RGBA {
  return [c[0], c[1], c[2], a]
}

export function luminance([r, g, b]: RGBA): number {
  const f = (v: number) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

/** Readable text colour (near-white or near-black) for a given fill. */
export function textOn(fill: RGBA): string {
  return luminance(fill) > 0.42 ? 'rgba(17, 17, 24, 0.92)' : 'rgba(255, 255, 255, 0.96)'
}

// ---------------------------------------------------------------- theme

/** Resolve a CSS custom property (with fallbacks) in the cascade context of `el`. */
function resolveVar(el: HTMLElement, expr: string, fallback: RGBA): RGBA {
  const probe = document.createElement('span')
  probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none'
  probe.style.color = expr
  el.appendChild(probe)
  const v = getComputedStyle(probe).color
  probe.remove()
  return parseColor(v, fallback)
}

export function readTheme(el: HTMLElement | null): ThemeColors {
  const host = el ?? document.body
  const bg0 = resolveVar(host, 'var(--bg, #ffffff)', [255, 255, 255, 1])
  const bg = flatten(bg0, [255, 255, 255, 1])
  const surface = flatten(resolveVar(host, 'var(--surface, var(--bg, #ffffff))', bg), bg)
  const fg = resolveVar(host, 'var(--fg, var(--text, #17171c))', [23, 23, 28, 1])
  const muted = resolveVar(host, 'var(--fg-muted, var(--muted, var(--text, #666)))', [100, 100, 110, 1])
  const subtle = resolveVar(host, 'var(--fg-subtle, var(--fg-muted, var(--muted, #888)))', [130, 130, 140, 1])
  const border = flatten(resolveVar(host, 'var(--border-strong, var(--border, #ddd))', [220, 220, 225, 1]), surface)
  const accent = resolveVar(host, 'var(--accent, #6e62f5)', [110, 98, 245, 1])
  return { bg, surface, fg, muted, subtle, border, accent, dark: luminance(bg) < 0.2 }
}

/**
 * Theme colours, re-read whenever `data-theme` (or inline style / class, e.g. the accent picker)
 * changes on <html>, <body> or the nearest themed ancestor.
 */
export function useThemeColors(ref: RefObject<HTMLElement | null>): ThemeColors | null {
  const [theme, setTheme] = useState<ThemeColors | null>(null)

  useLayoutEffect(() => {
    setTheme(readTheme(ref.current))
  }, [ref])

  useEffect(() => {
    let raf = 0
    const update = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setTheme(readTheme(ref.current)))
    }
    const mo = new MutationObserver(update)
    const opts = { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] }
    mo.observe(document.documentElement, opts)
    if (document.body) mo.observe(document.body, opts)
    const themed = ref.current?.parentElement?.closest('[data-theme]')
    if (themed && themed !== document.documentElement && themed !== document.body) mo.observe(themed, opts)
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener?.('change', update)
    return () => {
      cancelAnimationFrame(raf)
      mo.disconnect()
      mq?.removeEventListener?.('change', update)
    }
  }, [ref])

  return theme
}

// ---------------------------------------------------------------- misc hooks

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/** Element content-box size, tracked with ResizeObserver. */
export function useElementSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const set = () => {
      const r = el.getBoundingClientRect()
      setSize((prev) =>
        Math.round(prev.width) === Math.round(r.width) && Math.round(prev.height) === Math.round(r.height)
          ? prev
          : { width: Math.round(r.width), height: Math.round(r.height) },
      )
    }
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return size
}

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
