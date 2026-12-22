import { useEffect, useRef, useState } from 'react'
import { Command, PanelRightClose, PanelRightOpen, Search, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { countFilters } from '@/lib/filters'
import { toggleFilters, useUI } from '@/store/ui'
import { NARROW_FILTERS, useMediaQuery } from '@/lib/hooks'
import { IconButton, Kbd } from '@/components/ui'
import { FILTER_VIEWS, LIVE_VIEWS, MODES, viewLabel } from './nav'

export function TopBar() {
  const view = useUI((s) => s.view)
  const q = useUI((s) => s.q)
  const mode = useUI((s) => s.mode)
  const setQ = useUI((s) => s.setQ)
  const setMode = useUI((s) => s.setMode)
  const go = useUI((s) => s.go)
  const narrow = useMediaQuery(NARROW_FILTERS)
  const filtersOpen = useUI((s) => (narrow ? s.filterDrawer : s.filtersOpen))
  const setPaletteOpen = useUI((s) => s.setPaletteOpen)
  const nFilters = useUI((s) => countFilters(s.filters))

  const [text, setText] = useState(q)
  const input = useRef<HTMLInputElement>(null)
  const typing = useRef(false)

  // store -> input (e.g. Back button, palette)
  useEffect(() => {
    if (!typing.current) setText(q)
  }, [q])

  // input -> store (debounced)
  useEffect(() => {
    if (text === useUI.getState().q) {
      typing.current = false
      return
    }
    const t = setTimeout(() => {
      typing.current = false
      setQ(text)
      const v = useUI.getState().view
      if (text.trim() && !LIVE_VIEWS.includes(v)) go('search')
    }, 220)
    return () => clearTimeout(t)
  }, [text, setQ, go])

  // "/" focuses search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !(e.target as HTMLElement)?.closest('input,textarea,[contenteditable]')) {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const submit = () => {
    typing.current = false
    setQ(text)
    if (!LIVE_VIEWS.includes(view) || view === 'map') go('search')
  }

  const showFilterToggle = FILTER_VIEWS.includes(view)

  return (
    <header className="flex h-13 shrink-0 items-center gap-3 border-b border-line bg-bg/80 px-4 backdrop-blur-xl">
      <div className="hidden w-36 min-w-0 shrink-0 text-sm font-semibold text-fg lg:block">{viewLabel(view)}</div>

      <div className="mx-auto flex w-full max-w-[720px] min-w-0 items-center">
        <div
          className={cn(
            'group flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-surface pr-1.5 pl-3 shadow-xs transition-[border-color,box-shadow] duration-150',
            'focus-within:border-accent-line focus-within:shadow-[0_0_0_3px_var(--accent-softer)]',
          )}
        >
          <Search className="size-4 shrink-0 text-subtle" />
          <input
            ref={input}
            value={text}
            spellCheck={false}
            onChange={(e) => {
              typing.current = true
              setText(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
              else if (e.key === 'Escape') {
                if (text) {
                  e.preventDefault()
                  e.stopPropagation()
                  setText('')
                  setQ('')
                } else input.current?.blur()
              } else if (e.key === 'ArrowDown' && text) {
                e.preventDefault()
                setPaletteOpen(true)
              }
            }}
            placeholder={mode === 'photos' ? 'Describe a photo… "kids at the beach"' : 'Search files, folders, text inside documents…'}
            className="h-full min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-subtle"
            aria-label="Search"
          />
          {text && (
            <button
              aria-label="Clear search"
              onClick={() => {
                setText('')
                setQ('')
                input.current?.focus()
              }}
              className="rounded-sm p-0.5 text-subtle hover:bg-hover hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          )}
          <div className="hidden items-center gap-0.5 rounded-md bg-surface-2 p-0.5 md:flex" role="radiogroup" aria-label="Search mode">
            {MODES.map((m) => (
              <button
                key={m.value}
                role="radio"
                aria-checked={mode === m.value}
                data-tip={m.tip}
                onClick={() => setMode(m.value)}
                className={cn(
                  'h-6 rounded-sm px-2 text-xs font-medium transition-all duration-150',
                  mode === m.value ? 'bg-surface text-fg shadow-sm' : 'text-subtle hover:text-fg',
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => setPaletteOpen(true)}
            data-tip="Command palette"
            className="hidden items-center gap-1 rounded-md px-1.5 py-1 text-subtle transition-colors hover:bg-hover sm:flex"
          >
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </button>
        </div>
      </div>

      <div className="flex w-36 shrink-0 items-center justify-end gap-1">
        <IconButton icon={Command} label="Command palette" kbd="Ctrl K" onClick={() => setPaletteOpen(true)} className="sm:hidden" />
        {showFilterToggle && (
          <button
            data-filters-toggle
            aria-expanded={filtersOpen}
            onClick={toggleFilters}
            data-tip={filtersOpen ? 'Hide filters' : 'Show filters'}
            data-tip-kbd="Ctrl ."
            className={cn(
              'relative inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors',
              filtersOpen ? 'text-fg hover:bg-hover' : 'text-muted hover:bg-hover hover:text-fg',
            )}
          >
            {filtersOpen ? <PanelRightClose className="size-4 text-subtle" /> : <PanelRightOpen className="size-4 text-subtle" />}
            Filters
            {nFilters > 0 && (
              <span className="tabular ml-0.5 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-accent-solid px-1 text-2xs font-semibold text-accent-solid-fg">
                {nFilters}
              </span>
            )}
          </button>
        )}
      </div>
    </header>
  )
}
