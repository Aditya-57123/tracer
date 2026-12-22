/**
 * Folders page: a classic explorer tree (Drive > Folder > Sub-folder) with file counts, sizes and a
 * share bar per row. Children load lazily from /api/folders when a row is opened, and every request
 * carries the current filters from the filter panel. Keyboard: Up/Down move, Right/Left open/close,
 * Enter shows the files.
 */
import clsx from 'clsx'
import { ChevronRight, Folder, FolderOpen, FolderTree, HardDrive, LoaderCircle, Search, Usb } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { css, withAlpha, type ThemeColors } from '@/features/map/theme'
import { fmtBytes, fmtFiles } from '@/features/map/tree'

interface Props {
  query: string
  fetchJson: <T = unknown>(path: string) => Promise<T>
  onOpenFiles: (filters: Record<string, string>) => void
  theme: ThemeColors
}

interface RootRow {
  id: number
  label: string
  path?: string
  kind?: string
  online?: boolean | number
  files?: number
  size?: number
}
interface FolderItem {
  source: string
  folder: string
  name: string
  n: number
  s: number
}
interface Listing {
  here: { n: number; s: number }
  folders: FolderItem[]
}
interface Kids {
  loading: boolean
  error?: string
  items: FolderItem[]
  here?: { n: number; s: number }
}
interface Row {
  key: string
  source: string
  folder: string // '' for a drive
  name: string
  n: number
  s: number
  depth: number
  parentN: number
  kind?: string
  online?: boolean
}

const keyOf = (source: string, folder: string) => `${source}\u0001${folder}`
const FOLDER = '#f2b84b' // classic folder amber

export default function FolderExplorer({ query, fetchJson, onOpenFiles, theme }: Props) {
  const [roots, setRoots] = useState<RootRow[] | null>(null)
  const [rootErr, setRootErr] = useState<string | null>(null)
  const [kids, setKids] = useState<Map<string, Kids>>(new Map())
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [sel, setSel] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const fetchRef = useRef(fetchJson)
  fetchRef.current = fetchJson
  const q = query.replace(/^\?/, '').trim()

  // drives
  useEffect(() => {
    let alive = true
    fetchRef
      .current<RootRow[] | { roots: RootRow[] }>('/api/roots')
      .then((d) => {
        if (!alive) return
        const list = Array.isArray(d) ? d : (d?.roots ?? [])
        setRoots(list)
        // open the biggest drive by default
        const top = [...list].sort((a, b) => (b.files ?? 0) - (a.files ?? 0))[0]
        if (top) {
          setOpen(new Set([keyOf(top.label, '')]))
          setSel(keyOf(top.label, ''))
        }
      })
      .catch((e: unknown) => alive && setRootErr(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [])

  // filters changed: forget loaded children (they are reloaded for open rows below)
  useEffect(() => {
    setKids(new Map())
  }, [q])

  const load = useCallback(
    (source: string, folder: string) => {
      const k = keyOf(source, folder)
      setKids((m) => {
        if (m.get(k)?.loading || (m.get(k) && !m.get(k)!.error)) return m
        const next = new Map(m)
        next.set(k, { loading: true, items: [] })
        return next
      })
      const params = new URLSearchParams(q)
      params.delete('source')
      params.delete('folder')
      params.append('source', source)
      if (folder) params.set('folder', folder)
      fetchRef
        .current<Listing>('/api/folders?' + params.toString())
        .then((d) =>
          setKids((m) => {
            const next = new Map(m)
            next.set(k, { loading: false, items: (d?.folders ?? []).filter((f) => f.source === source), here: d?.here })
            return next
          }),
        )
        .catch((e: unknown) =>
          setKids((m) => {
            const next = new Map(m)
            next.set(k, { loading: false, items: [], error: e instanceof Error ? e.message : String(e) })
            return next
          }),
        )
    },
    [q],
  )

  // make sure every open row has its children
  useEffect(() => {
    for (const k of open) {
      if (!kids.has(k)) {
        const [source, folder] = k.split('\u0001')
        load(source, folder)
      }
    }
  }, [open, kids, load])

  // flatten the visible tree
  const rows = useMemo(() => {
    const out: Row[] = []
    const list = [...(roots ?? [])].sort((a, b) => (b.files ?? 0) - (a.files ?? 0))
    const totalN = list.reduce((t, r) => t + (r.files ?? 0), 0) || 1
    const walk = (source: string, folder: string, depth: number, parentN: number) => {
      const k = keyOf(source, folder)
      if (!open.has(k)) return
      const ch = kids.get(k)
      if (!ch) return
      for (const f of ch.items) {
        out.push({ key: keyOf(f.source, f.folder), source: f.source, folder: f.folder, name: f.name, n: f.n, s: f.s, depth, parentN })
        walk(f.source, f.folder, depth + 1, f.n)
      }
    }
    for (const r of list) {
      out.push({
        key: keyOf(r.label, ''),
        source: r.label,
        folder: '',
        name: r.label,
        n: r.files ?? 0,
        s: r.size ?? 0,
        depth: 0,
        parentN: totalN,
        kind: r.kind,
        online: r.online == null ? true : !!r.online,
      })
      walk(r.label, '', 1, r.files ?? 0)
    }
    return out
  }, [roots, open, kids])

  const shown = useMemo(() => {
    const f = find.trim().toLowerCase()
    return f ? rows.filter((r) => r.depth === 0 || r.name.toLowerCase().includes(f)) : rows
  }, [rows, find])

  const toggle = (k: string) =>
    setOpen((s) => {
      const next = new Set(s)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  const openFiles = (r: Row) => onOpenFiles(r.folder ? { source: r.source, folder: r.folder } : { source: r.source })

  const selRow = shown.find((r) => r.key === sel) ?? null
  const selKids = sel ? kids.get(sel) : undefined

  // keyboard navigation
  const onKey = (e: KeyboardEvent) => {
    if (!shown.length) return
    const i = Math.max(0, shown.findIndex((r) => r.key === sel))
    const cur = shown[i]
    if (e.key === 'ArrowDown') setSel(shown[Math.min(shown.length - 1, i + 1)].key)
    else if (e.key === 'ArrowUp') setSel(shown[Math.max(0, i - 1)].key)
    else if (e.key === 'ArrowRight' && cur && !open.has(cur.key)) toggle(cur.key)
    else if (e.key === 'ArrowLeft' && cur) {
      if (open.has(cur.key)) toggle(cur.key)
      else {
        const parent = cur.folder.includes('/') ? keyOf(cur.source, cur.folder.slice(0, cur.folder.lastIndexOf('/'))) : keyOf(cur.source, '')
        if (cur.folder) setSel(parent)
      }
    } else if (e.key === 'Enter' && cur) openFiles(cur)
    else return
    e.preventDefault()
  }
  useEffect(() => {
    if (!sel) return
    listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(sel)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const barColor = css(withAlpha(theme.accent, theme.dark ? 0.55 : 0.45))
  const barTrack = css(withAlpha(theme.fg, theme.dark ? 0.08 : 0.07))

  if (rootErr)
    return <div className="flex h-full items-center justify-center p-6 text-sm text-muted">The folders couldn't load: {rootErr}</div>
  if (!roots)
    return (
      <div className="flex h-full items-center justify-center text-subtle">
        <LoaderCircle className="size-5 animate-spin" />
      </div>
    )

  return (
    <div className="flex h-full min-h-0 w-full">
      {/* tree */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2">
          <div className="relative w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-subtle" aria-hidden />
            <input
              type="search"
              value={find}
              onChange={(e) => setFind(e.target.value)}
              placeholder="Filter open folders…"
              aria-label="Filter the open folders by name"
              className="h-8 w-full rounded-lg border border-line bg-surface pr-2 pl-8 text-sm text-fg outline-none placeholder:text-faint focus:border-accent-line"
            />
          </div>
          <span className="text-xs text-subtle">Click to select · double-click or Enter to see the files · arrow keys to move</span>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_140px_90px_90px] border-b border-line bg-surface-2/60 px-4 py-1.5 text-2xs font-medium tracking-wide text-subtle uppercase">
          <span>Name</span>
          <span>Share</span>
          <span className="text-right">Files</span>
          <span className="text-right">Size</span>
        </div>
        <div
          ref={listRef}
          role="tree"
          aria-label="Folders"
          tabIndex={0}
          onKeyDown={onKey}
          className="min-h-0 flex-1 overflow-auto py-1 outline-none focus-visible:ring-2 focus-visible:ring-accent-line focus-visible:ring-inset"
        >
          {shown.map((r) => {
            const isOpen = open.has(r.key)
            const ch = kids.get(r.key)
            const share = r.parentN > 0 ? Math.min(1, r.n / r.parentN) : 0
            const drive = r.depth === 0
            const DriveIcon = r.kind === 'external' ? Usb : HardDrive
            return (
              <div
                key={r.key}
                data-key={r.key}
                role="treeitem"
                aria-expanded={isOpen}
                aria-selected={sel === r.key}
                aria-level={r.depth + 1}
                onClick={() => setSel(r.key)}
                onDoubleClick={() => openFiles(r)}
                className={clsx(
                  'group grid cursor-default grid-cols-[minmax(0,1fr)_140px_90px_90px] items-center px-4 text-sm transition-colors duration-100',
                  drive ? 'h-10' : 'h-8',
                  sel === r.key ? 'bg-accent-soft' : 'hover:bg-hover',
                )}
              >
                <div className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: r.depth * 18 }}>
                  <button
                    type="button"
                    aria-label={isOpen ? 'Close' : 'Open'}
                    onClick={(e) => {
                      e.stopPropagation()
                      setSel(r.key)
                      toggle(r.key)
                    }}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-subtle hover:bg-hover hover:text-fg"
                  >
                    {ch?.loading && isOpen ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <ChevronRight className={clsx('size-3.5 transition-transform duration-150', isOpen && 'rotate-90')} />
                    )}
                  </button>
                  {drive ? (
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                      <DriveIcon className="size-3.5" />
                    </span>
                  ) : isOpen ? (
                    <FolderOpen className="size-4 shrink-0" style={{ color: FOLDER }} />
                  ) : (
                    <Folder className="size-4 shrink-0" style={{ color: FOLDER }} />
                  )}
                  <span className={clsx('truncate', drive ? 'font-semibold text-fg' : 'text-fg')} title={r.folder || r.name}>
                    {r.name}
                  </span>
                  {drive && r.online === false && <span className="rounded bg-hover px-1.5 text-2xs text-subtle">offline</span>}
                  {isOpen && ch && !ch.loading && !ch.items.length && <span className="text-2xs text-subtle">no sub-folders</span>}
                  {ch?.error && <span className="text-2xs text-danger">couldn't load</span>}
                </div>
                <div className="pr-4">
                  <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ background: barTrack }}>
                    <div className="h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(2, share * 100)}%`, background: barColor }} />
                  </div>
                </div>
                <span className="text-right text-xs tabular-nums text-muted">{fmtFiles(r.n).replace(/ files?$/, '')}</span>
                <span className="text-right text-xs tabular-nums text-muted">{fmtBytes(r.s)}</span>
              </div>
            )
          })}
          {!shown.length && (
            <div className="flex flex-col items-center gap-2 p-10 text-center text-sm text-subtle">
              <FolderTree className="size-6" />
              No folders indexed yet. Add folders or drives in Settings.
            </div>
          )}
        </div>
      </div>

      {/* details */}
      <aside className="hidden w-80 shrink-0 flex-col border-l border-line bg-surface lg:flex">
        {selRow ? (
          <div className="flex min-h-0 flex-1 flex-col p-4">
            <div className="flex items-center gap-3">
              <span className="flex size-11 items-center justify-center rounded-xl bg-accent-soft text-accent">
                {selRow.depth === 0 ? <HardDrive className="size-5" /> : <FolderOpen className="size-5" />}
              </span>
              <div className="min-w-0">
                <div className="truncate text-base font-semibold text-fg">{selRow.name}</div>
                <div className="truncate text-xs text-subtle">{[selRow.source, ...selRow.folder.split('/').filter(Boolean)].join(' › ')}</div>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <div className="rounded-lg bg-hover/60 px-3 py-2">
                <div className="text-2xs text-subtle">Files</div>
                <div className="text-lg font-semibold tabular-nums text-fg">{selRow.n.toLocaleString()}</div>
              </div>
              <div className="rounded-lg bg-hover/60 px-3 py-2">
                <div className="text-2xs text-subtle">Size</div>
                <div className="text-lg font-semibold tabular-nums text-fg">{fmtBytes(selRow.s)}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => openFiles(selRow)}
              className="mt-3 flex h-8 items-center justify-center gap-1.5 rounded-lg bg-accent text-sm font-medium text-accent-fg hover:opacity-90"
            >
              <FolderOpen className="size-4" /> Show these files
            </button>

            <div className="mt-5 mb-2 text-2xs font-medium tracking-wide text-subtle uppercase">Biggest sub-folders</div>
            {!open.has(selRow.key) && !selKids ? (
              <button type="button" onClick={() => toggle(selRow.key)} className="text-left text-xs text-accent hover:underline">
                Open this folder to see inside
              </button>
            ) : selKids?.loading ? (
              <LoaderCircle className="size-4 animate-spin text-subtle" />
            ) : selKids && selKids.items.length ? (
              <ul className="min-h-0 space-y-2 overflow-auto">
                {selKids.items.slice(0, 10).map((f) => {
                  const pct = selRow.n ? f.n / selRow.n : 0
                  return (
                    <li key={f.folder}>
                      <button
                        type="button"
                        onClick={() => {
                          if (!open.has(selRow.key)) toggle(selRow.key)
                          setSel(keyOf(f.source, f.folder))
                        }}
                        className="w-full text-left"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate text-fg">{f.name}</span>
                          <span className="shrink-0 tabular-nums text-subtle">{Math.round(pct * 100)}%</span>
                        </div>
                        <div className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ background: barTrack }}>
                          <div className="h-full rounded-full" style={{ width: `${Math.max(2, pct * 100)}%`, background: barColor }} />
                        </div>
                      </button>
                    </li>
                  )
                })}
                {selKids.here && selKids.here.n > 0 && (
                  <li className="text-2xs text-subtle">+ {selKids.here.n.toLocaleString()} files directly in this folder</li>
                )}
              </ul>
            ) : (
              <div className="text-xs text-subtle">No sub-folders. Everything is directly inside.</div>
            )}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-subtle">Select a folder to see what's inside.</div>
        )}
      </aside>
    </div>
  )
}
