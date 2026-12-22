import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Kbd } from './ui'

interface Tip {
  text: string
  kbd?: string
  x: number
  y: number
  side: 'top' | 'bottom' | 'left' | 'right'
}

/**
 * One global tooltip layer. Any element with `data-tip="…"` (and optional
 * `data-tip-kbd`, `data-tip-side`) gets a tooltip after a short hover delay.
 */
export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const current = useRef<HTMLElement | null>(null)
  const warm = useRef(0)

  useEffect(() => {
    const hide = () => {
      window.clearTimeout(timer.current)
      current.current = null
      setTip((t) => {
        if (t) warm.current = Date.now()
        return null
      })
    }
    const show = (el: HTMLElement) => {
      const text = el.dataset.tip
      if (!text) return
      const r = el.getBoundingClientRect()
      const side = (el.dataset.tipSide as Tip['side']) || (r.bottom + 40 > window.innerHeight ? 'top' : 'bottom')
      const pos =
        side === 'right' ? { x: r.right + 8, y: r.top + r.height / 2 }
        : side === 'left' ? { x: r.left - 8, y: r.top + r.height / 2 }
        : side === 'top' ? { x: r.left + r.width / 2, y: r.top - 8 }
        : { x: r.left + r.width / 2, y: r.bottom + 8 }
      setTip({ text, kbd: el.dataset.tipKbd, side, ...pos })
    }
    const onOver = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null
      if (el === current.current) return
      window.clearTimeout(timer.current)
      if (!el || !el.dataset.tip) {
        hide()
        return
      }
      current.current = el
      const delay = Date.now() - warm.current < 600 ? 60 : 480
      setTip(null)
      timer.current = window.setTimeout(() => show(el), delay)
    }
    // keyboard users get the same tooltips when a control receives visible focus
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null
      if (!t?.matches?.(':focus-visible')) return
      const el = t.closest('[data-tip]') as HTMLElement | null
      window.clearTimeout(timer.current)
      if (!el?.dataset.tip) return hide()
      current.current = el
      timer.current = window.setTimeout(() => show(el), 120)
    }
    const onFocusOut = () => hide()
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    document.addEventListener('pointerover', onOver)
    document.addEventListener('pointerdown', hide, true)
    const onKey = (e: KeyboardEvent) => e.key !== 'Shift' && hide()
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('blur', hide)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('pointerover', onOver)
      document.removeEventListener('pointerdown', hide, true)
      document.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('blur', hide)
    }
  }, [])

  // keep it inside the window (tooltips near the edges would be cut off)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.marginLeft = '0px'
    const r = el.getBoundingClientRect()
    const dx = r.left < 6 ? 6 - r.left : r.right > window.innerWidth - 6 ? window.innerWidth - 6 - r.right : 0
    if (dx) el.style.marginLeft = `${dx}px`
  }, [tip])

  if (!tip) return null
  const transform =
    tip.side === 'right' ? 'translate(0,-50%)'
    : tip.side === 'left' ? 'translate(-100%,-50%)'
    : tip.side === 'top' ? 'translate(-50%,-100%)'
    : 'translate(-50%,0)'
  return createPortal(
    <div
      ref={box}
      role="tooltip"
      className="pointer-events-none fixed z-[100] flex max-w-72 items-center gap-2 rounded-md border border-line bg-elevated px-2 py-1 text-xs font-medium text-fg shadow-md animate-fade-in"
      style={{ left: tip.x, top: tip.y, transform }}
    >
      <span>{tip.text}</span>
      {tip.kbd && <Kbd>{tip.kbd}</Kbd>}
    </div>,
    document.body,
  )
}
