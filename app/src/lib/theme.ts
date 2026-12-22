import { useEffect, useRef } from 'react'
import type { Density, ThemeName } from './api'
import { useSaveSettings, useSettings } from './queries'
import { DEFAULT_ACCENT, useUI } from '@/store/ui'

export const THEMES: { id: ThemeName; name: string; desc: string; dark: boolean }[] = [
  { id: 'light', name: 'Light', desc: 'Clean and bright', dark: false },
  { id: 'dark', name: 'Dark', desc: 'Easy on the eyes', dark: true },
  { id: 'midnight', name: 'Midnight', desc: 'Deep blue night', dark: true },
  { id: 'graphite', name: 'Graphite', desc: 'Neutral dark grey', dark: true },
  { id: 'paper', name: 'Paper', desc: 'Warm and soft', dark: false },
]

export const ACCENTS: { name: string; value: string }[] = [
  { name: 'Periwinkle', value: '#6d8cff' },
  { name: 'Iris', value: '#6e62f5' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Sky', value: '#0ea5e9' },
  { name: 'Teal', value: '#14b8a6' },
  { name: 'Green', value: '#22a35a' },
  { name: 'Amber', value: '#f59e0b' },
  { name: 'Orange', value: '#f97316' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Pink', value: '#ec4899' },
  { name: 'Slate', value: '#64748b' },
]

const isTheme = (t: unknown): t is ThemeName => THEMES.some((x) => x.id === t)
const isHex = (c: unknown): c is string => typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)

type RGB = [number, number, number]

function hexToRgb(hex: string): RGB {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB
}
const rgbToHex = (c: RGB) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')
const mixRgb = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

function lum([r, g, b]: RGB) {
  const f = (v: number) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const contrast = (a: RGB, b: RGB) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

const WHITE: RGB = [255, 255, 255]
const INK: RGB = [17, 17, 20]

/**
 * Fill + text colour for accent surfaces that carry text (primary buttons, badges).
 * Keeps white text when the accent only needs a slight deepening to reach WCAG AA (4.5:1);
 * very light accents (amber, sky, teal) get dark text instead.
 */
export function accentSolid(accent: string): { solid: string; fg: string } {
  const a = hexToRgb(isHex(accent) ? accent : DEFAULT_ACCENT)
  for (let t = 0; t <= 0.25; t += 0.01) {
    const c = mixRgb(a, [0, 0, 0], t)
    if (contrast(c, WHITE) >= 4.5) return { solid: rgbToHex(c), fg: '#ffffff' }
  }
  return { solid: rgbToHex(a), fg: rgbToHex(INK) }
}

/** Text colour that reads well on top of the raw accent (icons, checkmarks). */
export function accentForeground(accent: string): string {
  if (!isHex(accent)) return '#ffffff'
  const a = hexToRgb(accent)
  return contrast(a, INK) > contrast(a, WHITE) * 1.6 ? rgbToHex(INK) : '#ffffff'
}

/**
 * Accent-coloured text that stays AA-readable on the theme's surfaces and on the accent tint
 * used for selected items: darkened on light themes, lightened on dark ones.
 */
function accentText(accent: string, root: HTMLElement): string | null {
  const cs = getComputedStyle(root)
  const read = (v: string) => {
    const x = cs.getPropertyValue(v).trim()
    return isHex(x) ? hexToRgb(x) : null
  }
  const surfaces = ['--surface', '--surface-2', '--bg', '--elevated'].map(read).filter(Boolean) as RGB[]
  if (!surfaces.length) return null
  const a = hexToRgb(accent)
  const dark = lum(surfaces[0]) < 0.2
  // the accent-soft tint (16%) over each surface, where selected items show accent text
  const backs = surfaces.flatMap((s) => [s, mixRgb(s, a, 0.16)])
  const toward = dark ? WHITE : ([0, 0, 0] as RGB)
  for (let t = 0; t <= 1; t += 0.02) {
    const c = mixRgb(a, toward, t)
    if (Math.min(...backs.map((b) => contrast(c, b))) >= 4.6) return rgbToHex(c)
  }
  return rgbToHex(dark ? WHITE : INK)
}

let themingTimer: number | undefined

export function applyAppearance(theme: ThemeName, accent: string, density: Density, animate: boolean) {
  const root = document.documentElement
  if (animate && root.dataset.theme !== theme && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.classList.add('theming')
    window.clearTimeout(themingTimer)
    themingTimer = window.setTimeout(() => root.classList.remove('theming'), 260)
  }
  root.dataset.theme = theme
  root.dataset.density = density
  const a = isHex(accent) ? accent : DEFAULT_ACCENT
  const { solid, fg } = accentSolid(a)
  root.style.setProperty('--accent', a)
  root.style.setProperty('--accent-fg', accentForeground(a))
  root.style.setProperty('--accent-solid', solid)
  root.style.setProperty('--accent-solid-fg', fg)
  root.style.removeProperty('--accent-text')
  const text = accentText(a, root)
  if (text) root.style.setProperty('--accent-text', text)
}

/** Read before the store writes anything: did this WebView already have saved appearance? */
const HAD_LOCAL = (() => {
  try {
    return !!JSON.parse(localStorage.getItem('tracer-ui') || '{}').state?.theme
  } catch {
    return false
  }
})()

/**
 * Applies theme/accent/density to <html>, and keeps them in sync with /api/settings.
 * The local copy (painted before first frame by index.html) wins; the engine's copy is only
 * adopted when this WebView has none (fresh install / cleared storage). Changes are saved
 * shortly after they happen, and right away when the window is closing.
 */
export function useAppearanceSync() {
  const theme = useUI((s) => s.theme)
  const accent = useUI((s) => s.accent)
  const density = useUI((s) => s.density)
  const first = useRef(true)
  useEffect(() => {
    applyAppearance(theme, accent, density, !first.current)
    first.current = false
  }, [theme, accent, density])

  const settings = useSettings()
  const save = useSaveSettings()
  const adopted = useRef(false)
  useEffect(() => {
    if (adopted.current || !settings.data) return
    adopted.current = true
    if (HAD_LOCAL) return
    const s = settings.data
    const patch: Partial<{ theme: ThemeName; accent: string; density: Density }> = {}
    if (isTheme(s.theme)) patch.theme = s.theme
    if (isHex(s.accent)) patch.accent = s.accent
    if (s.density === 'compact' || s.density === 'comfortable') patch.density = s.density
    if (Object.keys(patch).length) useUI.setState(patch)
  }, [settings.data])

  const saveRef = useRef(save.mutate)
  saveRef.current = save.mutate
  useEffect(() => {
    if (!adopted.current) return
    const s = settings.data
    if (s && s.theme === theme && s.accent === accent && s.density === density) return
    const flush = () => saveRef.current({ theme, accent, density })
    const t = setTimeout(flush, 400)
    window.addEventListener('pagehide', flush)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pagehide', flush)
    }
  }, [theme, accent, density, settings.data])
}
