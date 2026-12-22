import { useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Command } from 'cmdk'
import {
  ArrowRight, CornerDownLeft, Folder, Funnel, Image, LayoutGrid, List, Moon, PanelLeft, PanelRight, RefreshCw, Rows3,
  Search, Sparkles, Sun, X, type LucideIcon,
} from 'lucide-react'
import type { TracerFile } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { emptyFilters, FILTER_LABELS, isListKey, isSingleKey, OPERATORS, toggleFilter, type FilterKey } from '@/lib/filters'
import { fmtCompact } from '@/lib/format'
import { useDebounced, useFocusTrap } from '@/lib/hooks'
import { useEscape } from '@/lib/escape'
import { useStartJob, useSuggest } from '@/lib/queries'
import { THEMES } from '@/lib/theme'
import { toast } from '@/lib/toast'
import { toggleFilters, toggleSidebar, useUI } from '@/store/ui'
import { FileThumb } from '@/components/FileThumb'
import { Kbd, Spinner } from '@/components/ui'
import { NAV } from './nav'

interface Action {
  id: string
  label: string
  group: 'Go to' | 'Actions' | 'Appearance'
  icon: LucideIcon
  hint?: string
  keywords?: string
  run: () => void
}

function useActions(close: () => void): Action[] {
  const { mutate: startJob } = useStartJob()
  return useMemo<Action[]>(() => {
    const ui = useUI.getState
    const go: Action[] = NAV.map((n) => ({
      id: `go-${n.view}`,
      label: `Go to ${n.label}`,
      group: 'Go to',
      icon: n.icon,
      hint: n.kbd,
      run: () => ui().go(n.view),
    }))
    const actions: Action[] = [
      {
        id: 'rescan',
        label: 'Rescan all folders',
        group: 'Actions',
        icon: RefreshCw,
        keywords: 'scan refresh update index',
        run: () => startJob({ type: 'scan' }, { onSuccess: () => toast.info('Rescan started', 'Progress shows in the status bar.') }),
      },
      {
        id: 'index-all',
        label: 'Index everything (scan, text, OCR, AI)',
        group: 'Actions',
        icon: Sparkles,
        keywords: 'ai ocr text all job',
        run: () => startJob({ type: 'all' }, { onSuccess: () => toast.info('Indexing started') }),
      },
      { id: 'filters', label: 'Toggle filters panel', group: 'Actions', icon: PanelRight, hint: 'Ctrl .', run: toggleFilters },
      { id: 'sidebar', label: 'Toggle sidebar', group: 'Actions', icon: PanelLeft, hint: 'Ctrl B', run: toggleSidebar },
      { id: 'clear', label: 'Clear all filters', group: 'Actions', icon: X, keywords: 'reset', run: () => ui().clearFilters() },
      { id: 'grid', label: 'Show files as grid', group: 'Actions', icon: LayoutGrid, keywords: 'layout view', run: () => ui().setLayout('grid') },
      { id: 'list', label: 'Show files as list', group: 'Actions', icon: List, keywords: 'layout view table', run: () => ui().setLayout('list') },
    ]
    const appearance: Action[] = [
      ...THEMES.map((t) => ({
        id: `theme-${t.id}`,
        label: `Theme: ${t.name}`,
        group: 'Appearance' as const,
        icon: t.dark ? Moon : Sun,
        keywords: 'switch theme colour color ' + t.desc,
        run: () => ui().setTheme(t.id),
      })),
      { id: 'density-compact', label: 'Density: Compact', group: 'Appearance', icon: Rows3, run: () => ui().setDensity('compact') },
      { id: 'density-comfy', label: 'Density: Comfortable', group: 'Appearance', icon: Rows3, run: () => ui().setDensity('comfortable') },
    ]
    return [...go, ...actions, ...appearance].map((a) => ({
      ...a,
      run: () => {
        close()
        a.run()
      },
    }))
  }, [close, startJob])
}

function Item({
  value, onSelect, children, className,
}: {
  value: string
  onSelect: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className={cn(
        'flex h-10 cursor-default items-center gap-3 rounded-md px-2.5 text-sm text-fg transition-colors duration-75',
        'data-[selected=true]:bg-active',
        className,
      )}
    >
      {children}
    </Command.Item>
  )
}

const groupCls =
  'px-2 pb-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-subtle [&_[cmdk-group-heading]]:uppercase'

function FileItem({ f, onOpen }: { f: TracerFile; onOpen: (f: TracerFile) => void }) {
  return (
    <Item value={`file-${f.id}`} onSelect={() => onOpen(f)} className="h-12">
      <div className="size-8 shrink-0 overflow-hidden rounded-md border border-line">
        <FileThumb file={f} compact />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{f.name}</div>
        <div className="flex items-center gap-1.5 truncate text-xs text-subtle">
          {f.area && <span className="size-1.5 shrink-0 rounded-full" style={{ background: areaColor(f.area) }} />}
          <span className="truncate">
            {[f.area, f.project, f.source].filter(Boolean).join(' · ')}
            {f.folder ? ` — ${f.folder}` : ''}
          </span>
        </div>
      </div>
      <span className="shrink-0 text-xs text-subtle">{f.hsize}</span>
    </Item>
  )
}

export function CommandPalette() {
  const open = useUI((s) => s.paletteOpen)
  if (!open) return null
  return createPortal(<PaletteDialog />, document.body)
}

function PaletteDialog() {
  const setOpen = useUI((s) => s.setPaletteOpen)
  const close = useMemo(() => () => setOpen(false), [setOpen])
  const [search, setSearch] = useState(() => useUI.getState().q)
  const debounced = useDebounced(search, 120)
  const commandsOnly = search.startsWith('>')
  const term = commandsOnly ? '' : debounced.trim()
  const suggest = useSuggest(term)
  const actions = useActions(close)

  useEscape(close)
  const dialog = useRef<HTMLDivElement>(null)
  useFocusTrap(dialog)

  const ui = useUI.getState

  const filteredActions = useMemo(() => {
    const t = (commandsOnly ? search.slice(1) : search).trim().toLowerCase()
    if (!t) return commandsOnly ? actions : actions.filter((a) => a.group !== 'Appearance').slice(0, 12)
    const words = t.split(/\s+/)
    return actions.filter((a) => {
      const hay = `${a.label} ${a.keywords ?? ''}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
  }, [actions, search, commandsOnly])

  const openFile = (f: TracerFile, list: TracerFile[]) => {
    close()
    ui().openViewer(f.id, list.map((x) => x.id))
  }

  const data = term ? suggest.data : undefined
  const hasResults = !!data && (data.files.length + data.folders.length + data.facets.length + data.photos.length > 0)
  const showServer = !!term && !commandsOnly

  return (
    <div ref={dialog} role="dialog" aria-modal aria-label="Command palette" className="fixed inset-0 z-[80] flex items-start justify-center px-4 pt-[12vh]">
      <div className="absolute inset-0 bg-scrim backdrop-blur-[2px] animate-fade-in" onClick={close} />
      <Command
        shouldFilter={false}
        loop
        label="Command palette"
        className="relative flex max-h-[min(640px,76vh)] w-full max-w-[680px] flex-col overflow-hidden rounded-xl bg-elevated shadow-xl animate-pop-in"
      >
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
          {suggest.isFetching && showServer ? <Spinner className="size-4.5" /> : <Search className="size-4.5 shrink-0 text-subtle" />}
          <Command.Input
            autoFocus
            value={search}
            onValueChange={setSearch}
            placeholder="Search files and folders, or type > for commands…"
            className="h-full min-w-0 flex-1 bg-transparent text-md text-fg outline-none placeholder:text-subtle"
          />
          <Kbd>Esc</Kbd>
        </div>

        <Command.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1.5 [&_[cmdk-list-sizer]]:flex [&_[cmdk-list-sizer]]:flex-col">
          {showServer && (
            <Command.Group heading="Search" className={groupCls}>
              <Item
                value="search-all"
                onSelect={() => {
                  close()
                  ui().setQ(search.trim())
                  ui().go('search')
                }}
              >
                <div className="flex size-8 items-center justify-center rounded-md bg-accent-soft">
                  <Search className="size-4 text-accent-text" />
                </div>
                <span className="min-w-0 flex-1 truncate">
                  Search everything for <span className="font-semibold">“{search.trim()}”</span>
                </span>
                <CornerDownLeft className="size-3.5 text-subtle" />
              </Item>
              <Item
                value="search-photos"
                onSelect={() => {
                  close()
                  ui().setQ(search.trim())
                  ui().setMode('photos')
                  ui().go('search')
                }}
              >
                <div className="flex size-8 items-center justify-center rounded-md bg-surface-2">
                  <Sparkles className="size-4 text-subtle" />
                </div>
                <span className="min-w-0 flex-1 truncate text-muted">
                  Find photos that look like <span className="font-medium text-fg">“{search.trim()}”</span>
                </span>
              </Item>
            </Command.Group>
          )}

          {showServer && data && data.files.length > 0 && (
            <Command.Group heading="Files" className={groupCls}>
              {data.files.map((f) => (
                <FileItem key={f.id} f={f} onOpen={(x) => openFile(x, data.files)} />
              ))}
            </Command.Group>
          )}

          {showServer && data && data.folders.length > 0 && (
            <Command.Group heading="Folders" className={groupCls}>
              {data.folders.map((fo) => (
                <Item
                  key={`${fo.source}:${fo.folder}`}
                  value={`folder-${fo.source}-${fo.folder}`}
                  onSelect={() => {
                    close()
                    ui().openFiles({ ...emptyFilters(), source: [fo.source], folder: fo.folder }, '')
                  }}
                >
                  <div className="flex size-8 items-center justify-center rounded-md bg-surface-2">
                    <Folder className="size-4 text-subtle" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{fo.folder.split(/[\\/]/).filter(Boolean).pop() || fo.folder}</div>
                    <div className="truncate text-xs text-subtle">
                      {fo.source} — {fo.folder}
                    </div>
                  </div>
                  <span className="tabular text-xs text-subtle">{fmtCompact(fo.n)}</span>
                </Item>
              ))}
            </Command.Group>
          )}

          {showServer && data && data.facets.length > 0 && (
            <Command.Group heading="Filters" className={groupCls}>
              {data.facets.map((fa) => {
                const key = fa.key as FilterKey
                const v = String(fa.v)
                const label = FILTER_LABELS[key] ?? fa.key
                return (
                  <Item
                    key={`${fa.key}:${v}`}
                    value={`facet-${fa.key}-${v}`}
                    onSelect={() => {
                      close()
                      if (isListKey(key) || isSingleKey(key)) {
                        const f = ui().filters
                        const already = isListKey(key) ? f[key].includes(v) : f[key] === v
                        ui().openFiles(already ? f : toggleFilter(f, key, v), '')
                      }
                    }}
                  >
                    <div className="flex size-8 items-center justify-center rounded-md bg-surface-2">
                      {key === 'area' ? (
                        <span className="size-2.5 rounded-full" style={{ background: areaColor(v) }} />
                      ) : (
                        <Funnel className="size-4 text-subtle" />
                      )}
                    </div>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="text-subtle">{label}:</span> <span className="font-medium">{v}</span>
                    </span>
                    <span className="tabular text-xs text-subtle">{fmtCompact(fa.n)} files</span>
                    <ArrowRight className="size-3.5 text-subtle" />
                  </Item>
                )
              })}
            </Command.Group>
          )}

          {showServer && data && data.photos.length > 0 && (
            <Command.Group heading="Photos by meaning" className={groupCls}>
              <div className="grid grid-cols-8 gap-1.5 px-1 pb-1">
                {data.photos.map((f) => (
                  <Command.Item
                    key={f.id}
                    value={`photo-${f.id}`}
                    onSelect={() => openFile(f, data.photos)}
                    className="aspect-square overflow-hidden rounded-md ring-accent ring-offset-2 ring-offset-elevated transition-shadow data-[selected=true]:ring-2"
                  >
                    <FileThumb file={f} />
                  </Command.Item>
                ))}
              </div>
            </Command.Group>
          )}

          {showServer && !hasResults && !suggest.isFetching && (
            <div className="px-5 py-6 text-center text-sm text-subtle">
              {suggest.error ? 'Search is unavailable right now.' : 'No instant matches. Press Enter to search everything.'}
            </div>
          )}

          {filteredActions.length > 0 && (
            <>
              {(['Go to', 'Actions', 'Appearance'] as const).map((g) => {
                const items = filteredActions.filter((a) => a.group === g)
                if (!items.length) return null
                return (
                  <Command.Group key={g} heading={g} className={groupCls}>
                    {items.map((a) => (
                      <Item key={a.id} value={a.id} onSelect={a.run} className="h-9">
                        <a.icon className="size-4 shrink-0 text-subtle" />
                        <span className="flex-1 truncate">{a.label}</span>
                        {a.hint && <span className="text-xs text-subtle">{a.hint}</span>}
                      </Item>
                    ))}
                  </Command.Group>
                )
              })}
            </>
          )}

          {!search && (
            <div className="px-4.5 pt-2 pb-3">
              <div className="mb-2 text-2xs font-semibold tracking-wide text-subtle uppercase">Search operators</div>
              <div className="flex flex-wrap gap-1.5">
                {OPERATORS.map((o) => (
                  <button
                    key={o.op}
                    onClick={() => setSearch(o.op.replace(/(Name|beach|Office|2024-06|2023|2024|"D: drive"|pdf|10mb)$/, ''))}
                    className="inline-flex h-6 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 text-xs hover:border-line-strong"
                  >
                    <code className="font-mono text-2xs text-fg">{o.op}</code>
                    <span className="text-subtle">{o.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </Command.List>

        <div className="flex h-9 shrink-0 items-center gap-4 border-t border-line bg-surface/50 px-4 text-2xs text-subtle">
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> navigate
          </span>
          <span className="flex items-center gap-1">
            <Kbd>↵</Kbd> open
          </span>
          <span className="flex items-center gap-1">
            <Kbd>&gt;</Kbd> commands
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <Image className="size-3" /> try <code className="font-mono text-muted">type:pdf in:Office invoice</code>
          </span>
        </div>
      </Command>
    </div>
  )
}
