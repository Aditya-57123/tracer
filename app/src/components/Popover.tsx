import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useEscape } from '@/lib/escape'

export interface PopoverProps {
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  children: ReactNode
  align?: 'start' | 'end' | 'center'
  side?: 'bottom' | 'top'
  className?: string
  /** Match anchor width. */
  matchWidth?: boolean
  offset?: number
}

/** Anchored floating panel rendered in a portal; closes on outside click and Esc. */
export function Popover({ anchor, open, onClose, children, align = 'start', side = 'bottom', className, matchWidth, offset = 6 }: PopoverProps) {
  const panel = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number; width?: number; flip: boolean } | null>(null)

  useEscape(onClose, open)

  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      return
    }
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      const p = panel.current
      if (!a || !p) return
      const pw = matchWidth ? a.width : p.offsetWidth
      const ph = p.offsetHeight
      let left = align === 'start' ? a.left : align === 'end' ? a.right - pw : a.left + a.width / 2 - pw / 2
      left = Math.max(8, Math.min(left, window.innerWidth - pw - 8))
      let flip = side === 'top'
      if (!flip && a.bottom + offset + ph > window.innerHeight - 8 && a.top - offset - ph > 8) flip = true
      if (flip && a.top - offset - ph < 8 && a.bottom + offset + ph < window.innerHeight) flip = false
      const top = flip ? a.top - offset - ph : a.bottom + offset
      setPos({ top, left, width: matchWidth ? a.width : undefined, flip })
    }
    place()
    const ro = new ResizeObserver(place)
    if (panel.current) ro.observe(panel.current)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, anchor, align, side, matchWidth, offset])

  // closing: give focus back to the anchor if it was inside the panel (keyboard users keep their place)
  useEffect(() => {
    if (!open) return
    const p = panel
    const a = anchor
    return () => {
      const active = document.activeElement
      if (!active || active === document.body || p.current?.contains(active)) a.current?.focus({ preventScroll: true })
    }
  }, [open, anchor])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (panel.current?.contains(t) || anchor.current?.contains(t)) return
      onClose()
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open, onClose, anchor])

  if (!open) return null
  return createPortal(
    <div
      ref={panel}
      className={cn(
        'fixed z-[70] rounded-lg bg-elevated p-1 shadow-lg animate-pop-in',
        // opacity (not visibility) while measuring, so autoFocus inside the panel still works
        !pos && 'pointer-events-none opacity-0',
        className,
      )}
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, width: pos?.width, transformOrigin: pos?.flip ? 'bottom' : 'top' }}
    >
      {children}
    </div>,
    document.body,
  )
}

/** Arrow-key navigation among [role=menuitem] children. */
function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem],[role=menuitemradio]'))
  if (!items.length) return
  e.preventDefault()
  const i = items.indexOf(document.activeElement as HTMLElement)
  let n = 0
  if (e.key === 'ArrowDown') n = i < 0 ? 0 : (i + 1) % items.length
  else if (e.key === 'ArrowUp') n = i <= 0 ? items.length - 1 : i - 1
  else if (e.key === 'End') n = items.length - 1
  items[n].focus()
}

export function Menu({ children, className, autoFocus = true }: { children: ReactNode; className?: string; autoFocus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    const el = ref.current?.querySelector<HTMLElement>('[aria-checked=true],[role=menuitem]')
    el?.focus({ preventScroll: true })
  }, [autoFocus])
  return (
    <div ref={ref} role="menu" onKeyDown={onMenuKeyDown} className={cn('flex max-w-80 min-w-44 flex-col', className)}>
      {children}
    </div>
  )
}

export function MenuItem({
  icon: Icon, children, hint, onSelect, checked, danger, disabled, right,
}: {
  icon?: LucideIcon
  children: ReactNode
  hint?: ReactNode
  onSelect: () => void
  checked?: boolean
  danger?: boolean
  disabled?: boolean
  right?: ReactNode
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none transition-colors duration-100',
        'hover:bg-hover focus-visible:bg-hover focus-visible:outline-none focus:bg-hover disabled:opacity-40',
        danger ? 'text-danger' : 'text-fg',
      )}
    >
      {Icon && <Icon className={cn('size-4 shrink-0', danger ? 'text-danger' : 'text-subtle')} />}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-xs text-subtle">{hint}</span>}
      {right}
      {checked !== undefined && <Check className={cn('size-4 shrink-0 text-accent-text', !checked && 'invisible')} />}
    </button>
  )
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <div className="truncate px-2 pt-2 pb-1 text-2xs font-semibold tracking-wide text-subtle uppercase" title={typeof children === 'string' ? children : undefined}>
      {children}
    </div>
  )
}

export function MenuSeparator() {
  return <div className="-mx-1 my-1 h-px bg-line" />
}
