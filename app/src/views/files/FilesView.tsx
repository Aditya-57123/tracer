import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, FileSearch, FolderSearch, LayoutGrid, List, RefreshCw, SearchX,
} from 'lucide-react'
import type { TracerFile, SortKey } from '@/lib/api'
import { cn } from '@/lib/cn'
import { countFilters } from '@/lib/filters'
import { fmtNum } from '@/lib/format'
import { useElementSize, useLatest } from '@/lib/hooks'
import { useEscape } from '@/lib/escape'
import { openFile, usePagedFiles } from '@/lib/queries'
import { useQueryString, useUI } from '@/store/ui'
import { FilterChips } from '@/shell/FilterChips'
import { Menu, MenuItem, MenuLabel, MenuSeparator, Popover } from '@/components/Popover'
import { Button, EmptyState, Segmented, Skeleton, Spinner } from '@/components/ui'
import { CAPTION_H, GridCard, LIST_COLS, ListRow, type CardHandlers } from './FileCards'
import { SelectionBar } from './SelectionBar'

const SORTS: { value: SortKey; label: string }[] = [
  { value: 'relevance', label: 'Best match' },
  { value: 'date', label: 'Newest first' },
  { value: 'date_asc', label: 'Oldest first' },
  { value: 'recent', label: 'Recently added' },
  { value: 'size', label: 'Largest first' },
  { value: 'name', label: 'Name' },
]

function SortMenu() {
  const sort = useUI((s) => s.sort)
  const setSort = useUI((s) => s.setSort)
  const q = useUI((s) => s.q)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const effective = sort === 'relevance' && !q.trim() ? 'date' : sort
  return (
    <>
      <Button ref={ref} size="sm" variant="ghost" icon={ArrowUpDown} onClick={() => setOpen(!open)}>
        {SORTS.find((s) => s.value === effective)?.label}
      </Button>
      <Popover anchor={ref} open={open} onClose={() => setOpen(false)} align="end">
        <Menu>
          <MenuLabel>Sort by</MenuLabel>
          {SORTS.map((s) => (
            <MenuItem
              key={s.value}
              checked={effective === s.value}
              disabled={s.value === 'relevance' && !q.trim()}
              onSelect={() => {
                setSort(s.value)
                setOpen(false)
              }}
            >
              {s.label}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </>
  )
}

interface Ctx {
  x: number
  y: number
  index: number
}

export default function FilesView() {
  const qs = useQueryString()
  const q = useUI((s) => s.q)
  const sortPref = useUI((s) => s.sort)
  const sort: SortKey = sortPref === 'relevance' && !q.trim() ? 'date' : sortPref
  const layout = useUI((s) => s.layout)
  const setLayout = useUI((s) => s.setLayout)
  const setSort = useUI((s) => s.setSort)
  const density = useUI((s) => s.density)
  const selection = useUI((s) => s.selection)
  const anchor = useUI((s) => s.anchor)
  const setSelection = useUI((s) => s.setSelection)
  const clearSelection = useUI((s) => s.clearSelection)
  const openViewer = useUI((s) => s.openViewer)
  const nFilters = useUI((s) => countFilters(s.filters))
  const clearFilters = useUI((s) => s.clearFilters)
  const setQ = useUI((s) => s.setQ)

  const paged = usePagedFiles(qs, sort)
  const total = paged.total ?? 0

  const scrollRef = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(scrollRef)
  const [focus, setFocus] = useState<number | null>(null)
  const [ctx, setCtx] = useState<Ctx | null>(null)
  const ctxAnchor = useRef<HTMLDivElement>(null)

  // geometry
  const compact = density === 'compact'
  const pad = compact ? 20 : 28
  const gap = compact ? 8 : 14
  const minTile = compact ? 148 : 196
  const inner = Math.max(0, width - pad * 2)
  const cols = layout === 'grid' ? Math.max(1, Math.floor((inner + gap) / (minTile + gap))) : 1
  const tileW = layout === 'grid' ? (inner - gap * (cols - 1)) / cols : inner
  const imgH = Math.round(tileW * 0.75)
  const rowH = layout === 'grid' ? imgH + CAPTION_H + gap : compact ? 30 : 38
  const rowCount = Math.ceil(total / cols)

  const virt = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH,
    overscan: layout === 'grid' ? 3 : 12,
    paddingStart: layout === 'grid' ? 4 : 0,
    paddingEnd: 96,
  })

  useEffect(() => {
    virt.measure()
  }, [rowH, cols, virt])

  // scroll to top + reset focus when the query changes
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
    setFocus(null)
  }, [qs, sort])

  const vItems = virt.getVirtualItems()
  const firstRow = vItems[0]?.index ?? 0
  const lastRow = vItems[vItems.length - 1]?.index ?? 0
  const { ensureRange } = paged
  useEffect(() => {
    ensureRange(firstRow * cols, (lastRow + 1) * cols - 1)
  }, [firstRow, lastRow, cols, ensureRange])

  // selection helpers
  const pagedRef = useLatest(paged)
  const listRef = useLatest({ qs, sort })
  const idAt = useCallback((i: number) => pagedRef.current.getItem(i)?.id, [pagedRef])
  const openAt = useCallback(
    (i: number) => {
      const p = pagedRef.current
      const f = p.getItem(i)
      if (f) openViewer(f.id, [f.id], { ...listRef.current, total: p.total ?? 0, index: i })
    },
    [pagedRef, listRef, openViewer],
  )

  // Coming back from the viewer: keep the last file shown in view and focused.
  const viewer = useUI((s) => s.viewer)
  const lastViewed = useRef<number | null>(null)
  useEffect(() => {
    if (viewer?.source && viewer.source.qs === listRef.current.qs) {
      lastViewed.current = viewer.source.index
      return
    }
    if (!viewer && lastViewed.current != null) {
      const i = lastViewed.current
      lastViewed.current = null
      setFocus(i)
      virt.scrollToIndex(Math.floor(i / cols), { align: 'auto' })
    }
  }, [viewer, listRef, virt, cols])

  const handlers: CardHandlers = useMemo(
    () => ({
      onClick: (e: MouseEvent, i: number) => {
        const id = idAt(i)
        if (id == null) return
        setFocus(i)
        const sel = useUI.getState().selection
        const anc = useUI.getState().anchor
        if (e.shiftKey && anc != null) {
          const next = new Set(e.ctrlKey || e.metaKey ? sel : [])
          const [a, b] = anc < i ? [anc, i] : [i, anc]
          for (let k = a; k <= b; k++) {
            const x = idAt(k)
            if (x != null) next.add(x)
          }
          setSelection(next)
        } else if (e.ctrlKey || e.metaKey) {
          const next = new Set(sel)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          setSelection(next, i)
        } else {
          setSelection(new Set([id]), i)
        }
      },
      onToggle: (i: number) => {
        const id = idAt(i)
        if (id == null) return
        const next = new Set(useUI.getState().selection)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        setSelection(next, i)
        setFocus(i)
      },
      onDoubleClick: (i: number) => openAt(i),
      onContextMenu: (e: MouseEvent, i: number) => {
        e.preventDefault()
        const id = idAt(i)
        if (id == null) return
        if (!useUI.getState().selection.has(id)) setSelection(new Set([id]), i)
        setFocus(i)
        setCtx({ x: e.clientX, y: e.clientY, index: i })
      },
    }),
    [idAt, openAt, setSelection],
  )

  useEscape(clearSelection, selection.size > 0 && !ctx)

  const moveFocus = (next: number, extend: boolean) => {
    if (!total) return
    const i = Math.max(0, Math.min(total - 1, next))
    setFocus(i)
    virt.scrollToIndex(Math.floor(i / cols), { align: 'auto' })
    const id = idAt(i)
    if (id == null) return
    if (extend && anchor != null) {
      const next = new Set<number>()
      const [a, b] = anchor < i ? [anchor, i] : [i, anchor]
      for (let k = a; k <= b; k++) {
        const x = idAt(k)
        if (x != null) next.add(x)
      }
      setSelection(next)
    } else if (!extend) {
      setSelection(new Set([id]), i)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const f = focus ?? -1
    const mod = e.ctrlKey || e.metaKey
    switch (e.key) {
      case 'ArrowRight':
        e.preventDefault()
        moveFocus(f + 1, e.shiftKey)
        break
      case 'ArrowLeft':
        e.preventDefault()
        moveFocus(f - 1, e.shiftKey)
        break
      case 'ArrowDown':
        e.preventDefault()
        moveFocus(f < 0 ? 0 : f + cols, e.shiftKey)
        break
      case 'ArrowUp':
        e.preventDefault()
        moveFocus(f - cols, e.shiftKey)
        break
      case 'Home':
        e.preventDefault()
        moveFocus(0, e.shiftKey)
        break
      case 'End':
        e.preventDefault()
        moveFocus(total - 1, e.shiftKey)
        break
      case 'PageDown':
        e.preventDefault()
        moveFocus(f + cols * Math.max(1, vItems.length - 2), e.shiftKey)
        break
      case 'PageUp':
        e.preventDefault()
        moveFocus(f - cols * Math.max(1, vItems.length - 2), e.shiftKey)
        break
      case 'Enter':
        if (focus != null) {
          e.preventDefault()
          openAt(focus)
        }
        break
      case ' ':
        if (focus != null) {
          e.preventDefault()
          handlers.onToggle(focus)
        }
        break
      case 'a':
      case 'A':
        if (mod) {
          e.preventDefault()
          setSelection(new Set(paged.loadedIds()), 0)
        }
        break
    }
  }

  const selectedIds = useMemo(() => [...selection], [selection])
  const selectedFiles = useMemo(() => {
    const out: TracerFile[] = []
    if (!selection.size || paged.total == null) return out
    const n = Math.min(paged.total, 20000)
    for (let i = 0; i < n && out.length < selection.size; i++) {
      const f = paged.getItem(i)
      if (f && selection.has(f.id)) out.push(f)
    }
    return out
  }, [selection, paged])

  const ctxFile = ctx ? paged.getItem(ctx.index) : undefined

  const header = (
    <div className="flex shrink-0 flex-col gap-2.5 px-[var(--view-pad)] pt-4 pb-3">
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="text-lg font-semibold tracking-tight text-fg">{q.trim() ? 'Results' : 'All files'}</h1>
          <span className="tabular text-sm text-subtle">
            {paged.total == null ? (paged.error ? '' : <Skeleton className="inline-block h-3 w-16 align-middle" />) : `${fmtNum(total)} ${total === 1 ? 'file' : 'files'}`}
          </span>
          {paged.fetching && paged.total != null && <Spinner className="size-3.5" />}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <SortMenu />
          <Segmented
            value={layout}
            onChange={setLayout}
            options={[
              { value: 'grid', icon: LayoutGrid, tip: 'Grid' },
              { value: 'list', icon: List, tip: 'List' },
            ]}
          />
        </div>
      </div>
      <FilterChips showQuery />
    </div>
  )

  let body
  if (paged.error && paged.total == null) {
    body = (
      <EmptyState
        icon={SearchX}
        title="Couldn’t load files"
        action={
          <Button icon={RefreshCw} onClick={() => paged.refetch()}>
            Try again
          </Button>
        }
      >
        {paged.error.message}
      </EmptyState>
    )
  } else if (paged.total === 0) {
    body = (
      <EmptyState
        icon={FileSearch}
        title={q.trim() || nFilters ? 'No files match' : 'No files yet'}
        action={
          q.trim() || nFilters ? (
            <>
              {q.trim() && (
                <Button variant="secondary" onClick={() => setQ('')}>
                  Clear search
                </Button>
              )}
              {nFilters > 0 && (
                <Button variant="secondary" onClick={clearFilters}>
                  Clear filters
                </Button>
              )}
            </>
          ) : (
            <Button variant="primary" onClick={() => useUI.getState().go('settings', 'folders')}>
              Add folders
            </Button>
          )
        }
      >
        {q.trim() || nFilters
          ? 'Try fewer words, another search mode, or remove a filter. Typos are forgiven, so a near match should still show up.'
          : 'Add a folder or drive and Tracer will index it on this computer.'}
      </EmptyState>
    )
  }

  return (
    <div className="flex h-full flex-col">
      {header}
      {layout === 'list' && !body && (
        <div
          className={cn('mx-[var(--view-pad)] grid shrink-0 gap-4 border-b border-line px-3 pb-2 text-2xs font-semibold tracking-wide text-subtle uppercase', LIST_COLS)}
        >
          {(
            [
              ['Name', 'name'],
              ['Area › Project', null],
              ['Date', 'date'],
              ['Size', 'size'],
              ['Drive', null],
            ] as [string, SortKey | null][]
          ).map(([label, key]) => (
            <button
              key={label}
              disabled={!key}
              onClick={() => key && setSort(key === 'date' && sort === 'date' ? 'date_asc' : key)}
              className={cn('flex items-center gap-1 text-left uppercase', label === 'Size' && 'justify-end', key && 'hover:text-fg')}
            >
              {label}
              {key && (sort === key || (key === 'date' && sort === 'date_asc')) &&
                (sort === 'date_asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
            </button>
          ))}
        </div>
      )}
      <div
        ref={scrollRef}
        tabIndex={0}
        role={layout === 'grid' ? 'grid' : 'table'}
        aria-label="Files"
        aria-multiselectable
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          // tabbing into the grid shows where the keyboard is (first visible file)
          if (e.target === e.currentTarget && focus == null && total > 0) setFocus(Math.min(total - 1, firstRow * cols))
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) clearSelection()
        }}
        className={cn(
          'relative min-h-0 flex-1 overflow-y-auto outline-none focus-visible:outline-none',
          paged.stale && 'opacity-60 transition-opacity duration-200',
        )}
      >
        {body ??
          (paged.total == null ? (
            <SkeletonGrid layout={layout} cols={cols} imgH={imgH} rowH={rowH} pad={pad} gap={gap} />
          ) : (
            <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
              {vItems.map((row) => (
                <div
                  key={row.key}
                  className={cn('absolute inset-x-0', layout === 'grid' ? 'grid' : '')}
                  style={{
                    top: row.start,
                    height: row.size,
                    paddingLeft: pad,
                    paddingRight: pad,
                    gridTemplateColumns: layout === 'grid' ? `repeat(${cols}, minmax(0, 1fr))` : undefined,
                    columnGap: gap,
                  }}
                >
                  {Array.from({ length: cols }, (_, c) => {
                    const i = row.index * cols + c
                    if (i >= total) return null
                    const f = paged.getItem(i)
                    const sel = f ? selection.has(f.id) : false
                    return layout === 'grid' ? (
                      <GridCard
                        key={c}
                        file={f}
                        index={i}
                        selected={sel}
                        focused={focus === i}
                        imgH={imgH}
                        handlers={handlers}
                        selecting={selection.size > 0}
                      />
                    ) : (
                      <ListRow key={c} file={f} index={i} selected={sel} focused={focus === i} handlers={handlers} height={rowH} />
                    )
                  })}
                </div>
              ))}
            </div>
          ))}
      </div>

      <SelectionBar ids={selectedIds} files={selectedFiles} />

      {ctx && <div ref={ctxAnchor} className="fixed size-0" style={{ left: ctx.x, top: ctx.y }} />}
      <Popover anchor={ctxAnchor} open={!!ctx} onClose={() => setCtx(null)} offset={2}>
        <Menu>
          {ctxFile && (
            <MenuLabel>{selection.size > 1 ? `${fmtNum(selection.size)} selected` : <span className="font-medium tracking-normal normal-case" title={ctxFile.name}>{ctxFile.name}</span>}</MenuLabel>
          )}
          <MenuItem
            icon={ExternalLink}
            hint="Enter"
            onSelect={() => {
              if (ctx) openAt(ctx.index)
              setCtx(null)
            }}
          >
            Open preview
          </MenuItem>
          <MenuItem
            icon={ExternalLink}
            onSelect={() => {
              if (ctxFile) openFile(ctxFile.id, 'open')
              setCtx(null)
            }}
          >
            Open in Windows
          </MenuItem>
          <MenuItem
            icon={FolderSearch}
            onSelect={() => {
              if (ctxFile) openFile(ctxFile.id, 'reveal')
              setCtx(null)
            }}
          >
            Show in Explorer
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={LayoutGrid}
            onSelect={() => {
              if (ctxFile?.folder && ctxFile.source) {
                useUI.getState().openFiles({ ...useUI.getState().filters, source: [ctxFile.source], folder: ctxFile.folder }, '')
              }
              setCtx(null)
            }}
            disabled={!ctxFile?.folder}
          >
            Show files in this folder
          </MenuItem>
        </Menu>
      </Popover>
    </div>
  )
}

function SkeletonGrid({ layout, cols, imgH, rowH, pad, gap }: { layout: 'grid' | 'list'; cols: number; imgH: number; rowH: number; pad: number; gap: number }) {
  if (layout === 'list') {
    return (
      <div style={{ paddingLeft: pad, paddingRight: pad }}>
        {Array.from({ length: 14 }, (_, i) => (
          <div key={i} className={cn('grid items-center gap-4 px-3', LIST_COLS)} style={{ height: rowH }}>
            <Skeleton className="h-3" style={{ width: `${40 + ((i * 37) % 45)}%` }} />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-3 w-16" />
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="grid pt-1" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, columnGap: gap, rowGap: gap, paddingLeft: pad, paddingRight: pad }}>
      {Array.from({ length: cols * 3 }, (_, i) => (
        <div key={i} className="flex flex-col gap-2" style={{ animationDelay: `${i * 30}ms` }}>
          <Skeleton className="w-full rounded-lg" style={{ height: imgH }} />
          <Skeleton className="h-3 w-3/4" />
          <Skeleton className="h-2.5 w-1/2" />
        </div>
      ))}
    </div>
  )
}
