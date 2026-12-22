import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export function useElementSize<T extends HTMLElement>(ref: RefObject<T | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }))
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return size
}

/** True when keyboard focus is in a text field (so global shortcuts should not fire). */
export function isTyping(e: KeyboardEvent | ReactKeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  if (!t) return false
  const tag = t.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
}

export function useLatest<T>(v: T) {
  const r = useRef(v)
  r.current = v
  return r
}

export function useNow(intervalMs = 30000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),iframe,video[controls],audio[controls],[tabindex]:not([tabindex="-1"])'

/**
 * Modal focus handling: moves focus into `ref` on mount (unless something inside already has it),
 * keeps Tab / Shift+Tab inside, and gives focus back to whatever had it before on unmount.
 */
export function useFocusTrap<T extends HTMLElement>(ref: RefObject<T | null>, active = true) {
  useEffect(() => {
    if (!active) return
    const el = ref.current
    if (!el) return
    const before = document.activeElement as HTMLElement | null
    if (!el.contains(document.activeElement)) {
      const first = el.querySelector<HTMLElement>('[autofocus],[data-autofocus]') ?? el
      if (first === el && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
      first.focus({ preventScroll: true })
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (x) => x.offsetParent !== null || x === document.activeElement,
      )
      if (!items.length) {
        e.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const cur = document.activeElement as HTMLElement | null
      if (!cur || !el.contains(cur)) {
        e.preventDefault()
        first.focus()
      } else if (e.shiftKey && (cur === first || cur === el)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && cur === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (before && document.contains(before)) before.focus({ preventScroll: true })
    }
  }, [ref, active])
}

/** Live `window.matchMedia(query).matches`. */
export function useMediaQuery(query: string): boolean {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = () => setM(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return m
}

/** Below this window width the filter panel floats over the content instead of taking a column. */
export const NARROW_FILTERS = '(max-width: 1279px)'
/** Below this window width the sidebar starts collapsed. */
export const NARROW_SIDEBAR = '(max-width: 1099px)'
