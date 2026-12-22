import { useEffect, useRef } from 'react'

/**
 * Layered Escape handling: only the most recently registered active handler
 * runs, so Esc closes the top-most popover / dialog / viewer first.
 */
type Entry = { id: number; fn: () => void }
const stack: Entry[] = []
let seq = 0
let installed = false

function install() {
  if (installed) return
  installed = true
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const top = stack[stack.length - 1]
      if (top) {
        e.preventDefault()
        e.stopPropagation()
        top.fn()
      }
    },
    true,
  )
}

export function useEscape(fn: () => void, active = true) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (!active) return
    install()
    const entry = { id: ++seq, fn: () => ref.current() }
    stack.push(entry)
    return () => {
      const i = stack.findIndex((x) => x.id === entry.id)
      if (i >= 0) stack.splice(i, 1)
    }
  }, [active])
}

export const escapeLayers = () => stack.length
