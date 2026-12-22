import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { createPortal } from 'react-dom'
import {
  Camera, ChevronLeft, ChevronRight, Cloud, Copy, ExternalLink, FileQuestion, FolderSearch, HardDrive, Info, Lock, PanelRightClose,
  Pencil, Ruler, Sparkles, X,
} from 'lucide-react'
import { api, ApiError, fileUrl, thumbUrl, truthy, type FileDetail } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { fmtBytes, fmtDate, fmtNum } from '@/lib/format'
import { isTyping, useFocusTrap, useLatest } from '@/lib/hooks'
import { useEscape } from '@/lib/escape'
import { kindStyle, rendererFor } from '@/lib/kinds'
import { fileIdAt, openFile, useAreaMutation, useFile, useFileText, useTagMutation } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { useUI } from '@/store/ui'
import { Popover } from '@/components/Popover'
import { AreaPicker, TagInput } from '@/components/Pickers'
import { TypeTile } from '@/components/FileThumb'
import { Badge, Button, IconButton, Skeleton, Spinner } from '@/components/ui'

const isOffline = (f: Pick<FileDetail, 'online'>) => f.online !== undefined && f.online !== null && !truthy(f.online)

const DATE_SRC: Record<string, string> = { exif: 'from camera', filename: 'from file name', modified: 'last modified' }

function copyText(t: string, what = 'Copied') {
  navigator.clipboard?.writeText(t).then(
    () => toast.success(what),
    () => toast.error('Could not copy'),
  )
}

// ---------------------------------------------------------------- stage

function ImageStage({ f }: { f: FileDetail }) {
  const [state, setState] = useState<'loading' | 'ok' | 'thumb' | 'err'>('loading')
  const src = state === 'thumb' ? thumbUrl(f.id) : fileUrl(f.id)
  if (state === 'err') return <FallbackStage f={f} />
  return (
    <div className="relative flex size-full items-center justify-center p-6">
      {state === 'loading' && truthy(f.has_thumb) && (
        <img src={thumbUrl(f.id)} alt="" className="absolute max-h-[calc(100%-48px)] max-w-[calc(100%-48px)] scale-[1.01] object-contain opacity-60 blur-md" />
      )}
      <img
        key={src}
        src={src}
        alt={f.name}
        draggable={false}
        onLoad={() => state === 'loading' && setState('ok')}
        onError={() => setState(state === 'thumb' ? 'err' : 'thumb')}
        className={cn(
          'relative max-h-full max-w-full rounded-md object-contain shadow-xl transition-opacity duration-300',
          state === 'loading' ? 'opacity-0' : 'opacity-100',
        )}
      />
      {state === 'loading' && <Spinner className="absolute size-5" />}
    </div>
  )
}

function TextStage({ f }: { f: FileDetail }) {
  const t = useFileText(f.id, true)
  if (t.isLoading)
    return (
      <div className="mx-auto w-full max-w-3xl space-y-2.5 p-10">
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="h-3" style={{ width: `${50 + ((i * 41) % 50)}%` }} />
        ))}
      </div>
    )
  if (t.data?.locked || f.kind === 'Keys & certificates') return <LockedStage />
  const text = t.data?.text
  if (!text) return <FallbackStage f={f} note="No readable text in this file." />
  const MAX = 300_000
  const shown = text.length > MAX ? text.slice(0, MAX) + '\n\n… (truncated)' : text
  const mono = MONO_EXT.has(f.ext.toLowerCase()) || f.kind === 'Code & data'
  const { icon: Icon, color } = kindStyle(f.kind)
  return (
    <div className="size-full overflow-auto px-6 py-8">
      <article className="mx-auto min-h-full max-w-[760px] rounded-xl border border-line bg-surface shadow-xl">
        <header className="flex items-center gap-2.5 border-b border-line px-8 py-4">
          <Icon className="size-4 shrink-0" style={{ color }} />
          <span className="truncate text-sm font-medium text-fg">{f.name}</span>
          <span className="ml-auto shrink-0 text-2xs tracking-wide text-subtle uppercase">Text preview</span>
        </header>
        {mono ? (
          <pre data-selectable className="overflow-x-auto px-8 py-6 font-mono text-xs leading-relaxed whitespace-pre text-fg">
            {shown}
          </pre>
        ) : (
          <div data-selectable className="space-y-3 px-8 py-7 text-[14.5px] leading-7 text-fg [overflow-wrap:anywhere]">
            {paragraphs(shown).map((p, i) => (
              <p key={i} className={cn('whitespace-pre-line', i === 0 && p.length < 80 && 'text-lg font-semibold leading-7')}>
                {p}
              </p>
            ))}
          </div>
        )}
      </article>
    </div>
  )
}

/** "C:\\a\\b\\c\\d\\file" -> "…\\b\\c\\d" (the end of a folder path is the informative part). */
function shortDir(p: string): string {
  const parts = p.split(/[\\/]/).slice(0, -1)
  return parts.length > 4 ? '…\\' + parts.slice(-3).join('\\') : parts.join('\\')
}

const MONO_EXT = new Set(['.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.log', '.ini', '.toml', '.py', '.js', '.ts', '.tsx', '.sql'])

/** Split extracted text into readable paragraphs (blank lines, else single lines for short-line documents). */
function paragraphs(t: string): string[] {
  const norm = t.replace(/\r\n?/g, '\n').trim()
  let parts = norm.split(/\n\s*\n/)
  if (parts.length === 1) parts = norm.split('\n')
  return parts.map((p) => p.trim()).filter(Boolean).slice(0, 4000)
}

function LockedStage() {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-4 text-center">
      <div className="flex size-16 items-center justify-center rounded-2xl border border-line bg-surface shadow-lg">
        <Lock className="size-7 text-warning" />
      </div>
      <div>
        <div className="text-md font-semibold text-fg">Contents hidden</div>
        <p className="mt-1 max-w-sm text-sm text-muted">
          Keys, certificates and password files are listed by name only. Tracer never reads, shows or indexes what’s inside.
        </p>
      </div>
    </div>
  )
}

function FallbackStage({ f, note, canOpen = true }: { f: FileDetail; note?: string; canOpen?: boolean }) {
  const thumb = truthy(f.has_thumb)
  return (
    <div className="flex size-full flex-col items-center justify-center gap-5 p-8 text-center">
      {thumb ? (
        <img src={thumbUrl(f.id)} alt="" className="max-h-[60%] max-w-[70%] rounded-lg object-contain shadow-xl" />
      ) : (
        <div className="size-40 overflow-hidden rounded-2xl border border-line shadow-lg">
          <TypeTile kind={f.kind} ext={f.ext} />
        </div>
      )}
      <div>
        <p className="max-w-md text-sm text-muted">{note ?? 'No preview for this kind of file.'}</p>
        {canOpen && (
          <Button className="mt-3" variant="primary" icon={ExternalLink} onClick={() => openFile(f.id, 'open')}>
            Open in Windows
          </Button>
        )}
      </div>
    </div>
  )
}

function Stage({ f }: { f: FileDetail }) {
  if (truthy(f.cloud)) return <FallbackStage f={f} note="Cloud-only file. Tracer doesn’t open it, because that would download it from OneDrive." />
  if (isOffline(f))
    return <FallbackStage f={f} canOpen={false} note={`${f.source ?? 'The drive this file is on'} isn’t connected right now. Plug it in to open or preview the file; it stays searchable meanwhile.`} />
  const r = rendererFor(f.ext, f.kind, truthy(f.has_text), truthy(f.has_thumb))
  switch (r) {
    case 'image':
      return <ImageStage key={f.id} f={f} />
    case 'video':
      return (
        <div className="flex size-full items-center justify-center p-6">
          <video key={f.id} src={fileUrl(f.id)} poster={truthy(f.has_thumb) ? thumbUrl(f.id) : undefined} controls autoPlay className="max-h-full max-w-full rounded-md bg-black shadow-xl" />
        </div>
      )
    case 'audio': {
      const { icon: Icon, color } = kindStyle(f.kind)
      return (
        <div className="flex size-full flex-col items-center justify-center gap-6">
          <div className="flex size-36 items-center justify-center rounded-3xl border border-line shadow-xl" style={{ background: `radial-gradient(circle at 30% 20%, color-mix(in oklab, ${color} 35%, var(--surface)), var(--surface))` }}>
            <Icon className="size-14" style={{ color }} strokeWidth={1.4} />
          </div>
          <audio key={f.id} src={fileUrl(f.id)} controls autoPlay className="w-96 max-w-[80%]" />
        </div>
      )
    }
    case 'pdf':
      return <iframe key={f.id} src={fileUrl(f.id)} title={f.name} className="size-full border-0 bg-white" />
    case 'text':
      return <TextStage key={f.id} f={f} />
    case 'thumb':
      return <FallbackStage f={f} note="This is a preview. Open it in Windows to see the full file." />
    default:
      return <FallbackStage f={f} />
  }
}

// ---------------------------------------------------------------- info panel

function Row({ icon: Icon, label, children }: { icon?: typeof Info; label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_1fr] items-start gap-3 py-1.5 text-sm">
      <div className="flex items-center gap-1.5 text-xs text-subtle">
        {Icon && <Icon className="size-3.5" />}
        {label}
      </div>
      <div className="min-w-0 text-fg">{children}</div>
    </div>
  )
}

function InfoPanel({ f }: { f: FileDetail }) {
  const tags = useTagMutation()
  const area = useAreaMutation()
  const [editArea, setEditArea] = useState(false)
  const areaRef = useRef<HTMLButtonElement>(null)
  const userTags = f.tags.filter((t) => truthy(t.u))
  const aiTags = f.tags.filter((t) => !truthy(t.u))

  return (
    <aside className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-l border-line bg-surface animate-slide-left">
      <div className="border-b border-line p-5">
        <div data-selectable className="text-md font-semibold break-words text-fg">
          {f.name}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge icon={kindStyle(f.kind).icon}>{f.kind}</Badge>
          {f.ext && <Badge className="font-mono uppercase">{f.ext.replace(/^\./, '')}</Badge>}
          {f.dup > 0 && <Badge tone="warning">Has copies</Badge>}
          {truthy(f.cloud) && <Badge tone="accent" icon={Cloud}>Cloud only</Badge>}
        </div>
      </div>

      <div className="border-b border-line px-5 py-3">
        <Row label="Area">
          <button
            ref={areaRef}
            onClick={() => setEditArea(!editArea)}
            className="group -mx-1.5 flex max-w-full items-center gap-2 rounded-md px-1.5 py-0.5 text-left hover:bg-hover"
          >
            <span className="size-2 shrink-0 rounded-full" style={{ background: areaColor(f.area) }} />
            <span className="truncate">
              {f.area ?? 'Unsorted'}
              {f.project && <span className="text-muted"> › {f.project}</span>}
            </span>
            <Pencil className="size-3 shrink-0 text-subtle opacity-0 transition-opacity group-hover:opacity-100" />
          </button>
        </Row>
        <Row label="Date">
          {fmtDate(f.date)}
          {f.date_src && <span className="ml-1.5 text-xs text-subtle">{DATE_SRC[f.date_src] ?? f.date_src}</span>}
        </Row>
        <Row label="Size">
          <span className="tabular">{f.hsize || fmtBytes(f.size)}</span>
        </Row>
        {f.width != null && f.height != null && f.width > 0 && (
          <Row label="Dimensions" icon={Ruler}>
            <span className="tabular">
              {f.width} × {f.height}
            </span>
          </Row>
        )}
        {f.camera && (
          <Row label="Camera" icon={Camera}>
            {f.camera}
          </Row>
        )}
        <Row label="Drive" icon={HardDrive}>
          <span className="flex items-center gap-1.5">
            {f.source ?? '—'}
            {f.online !== undefined && !truthy(f.online) && <Badge tone="warning">offline</Badge>}
          </span>
        </Row>
      </div>

      <div className="border-b border-line px-5 py-4">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-xs text-subtle">Location</span>
          <button onClick={() => copyText(f.full_path, 'Path copied')} className="flex items-center gap-1 text-xs text-subtle hover:text-fg" data-tip="Copy path">
            <Copy className="size-3" /> Copy
          </button>
        </div>
        <div data-selectable className="rounded-md bg-surface-2 px-2.5 py-2 font-mono text-2xs leading-relaxed break-all text-muted">
          {f.full_path}
        </div>
      </div>

      <div className="border-b border-line px-5 py-4">
        <div className="mb-2 text-xs text-subtle">Tags</div>
        {f.tags.length === 0 && <div className="mb-2 text-xs text-subtle">No tags yet.</div>}
        <div className="mb-2.5 flex flex-wrap gap-1.5">
          {userTags.map((t) => (
            <span key={t.t} className="group inline-flex h-6 items-center gap-1 rounded-md bg-accent-soft pr-1 pl-2 text-xs font-medium text-accent-text">
              {t.t}
              <button
                aria-label={`Remove tag ${t.t}`}
                onClick={() => tags.mutate({ ids: [f.id], remove: [t.t] })}
                className="rounded-xs p-0.5 opacity-60 hover:bg-accent/20 hover:opacity-100"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          {aiTags.map((t) => (
            <span
              key={t.t}
              data-tip="Suggested by on-device AI"
              className="group inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-line-strong pr-1 pl-1.5 text-xs text-muted"
            >
              <Sparkles className="size-3 text-subtle" />
              {t.t}
              <button
                aria-label={`Remove tag ${t.t}`}
                onClick={() => tags.mutate({ ids: [f.id], remove: [t.t] })}
                className="rounded-xs p-0.5 opacity-0 group-hover:opacity-100 hover:bg-hover"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
        <TagInput exclude={f.tags.map((t) => t.t)} onAdd={(t) => tags.mutate({ ids: [f.id], add: [t] })} />
      </div>

      {f.copies?.length > 0 && (
        <div className="px-5 py-4">
          <div className="mb-2 text-xs text-subtle">
            {f.copies.length} other {f.copies.length === 1 ? 'copy' : 'copies'}
          </div>
          <ul className="space-y-1">
            {f.copies.map((p) => (
              <li key={p} className="group flex items-start gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover">
                <Copy className="mt-0.5 size-3.5 shrink-0 text-subtle" />
                <span data-selectable className="min-w-0 flex-1" data-tip={p}>
                  <span className="block truncate text-xs font-medium text-fg">{p.split(/[\\/]/).pop()}</span>
                  <span className="block truncate text-2xs text-subtle">{shortDir(p)}</span>
                </span>
                <button onClick={() => copyText(p, 'Path copied')} className="text-2xs text-subtle opacity-0 group-hover:opacity-100 hover:text-fg">
                  Copy
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Popover anchor={areaRef} open={editArea} onClose={() => setEditArea(false)} className="p-0">
        <AreaPicker
          initialArea={f.area}
          initialProject={f.project}
          busy={area.isPending}
          onCancel={() => setEditArea(false)}
          onApply={(a, p) => area.mutate({ ids: [f.id], area: a, project: p }, { onSuccess: () => setEditArea(false) })}
        />
      </Popover>
    </aside>
  )
}

// ---------------------------------------------------------------- overlay

function LoadError({ error, onClose }: { error: unknown; onClose: () => void }) {
  const status = error instanceof ApiError ? error.status : 0
  const gone = status === 404
  return (
    <div className="flex size-full flex-col items-center justify-center gap-4 p-8 text-center animate-fade-in">
      <div className="flex size-16 items-center justify-center rounded-2xl border border-line bg-surface shadow-lg">
        <FileQuestion className="size-7 text-subtle" />
      </div>
      <div>
        <div className="text-md font-semibold text-fg">{gone ? 'This file is no longer in the index' : 'Couldn’t load this file'}</div>
        <p className="mt-1 max-w-sm text-sm text-muted">
          {gone
            ? 'It may have been moved, renamed or deleted since the last scan. A rescan will tidy up the index.'
            : error instanceof Error
              ? error.message
              : 'Something went wrong while asking the engine for this file.'}
        </p>
      </div>
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
    </div>
  )
}

export default function Viewer() {
  const viewer = useUI((s) => s.viewer)!
  const close = useUI((s) => s.closeViewer)
  const openViewer = useUI((s) => s.openViewer)
  const [info, setInfo] = useState(() => localStorage.getItem('tracer-viewer-info') !== '0')
  const file = useFile(viewer.id)
  const f = file.error ? undefined : file.data
  const qc = useQueryClient()
  const dialog = useRef<HTMLDivElement>(null)
  useFocusTrap(dialog)

  // Position in the list it was opened from. A paged source (Files view) walks every page.
  const src = viewer.source
  const idx = src ? src.index : viewer.ids.indexOf(viewer.id)
  const count = src ? src.total : viewer.ids.length
  const hasPrev = idx > 0
  const hasNext = idx >= 0 && idx < count - 1
  const [moving, setMoving] = useState(false)

  const step = async (dir: -1 | 1) => {
    const i = idx + dir
    if (i < 0 || i >= count) return
    if (!src) {
      openViewer(viewer.ids[i], viewer.ids)
      return
    }
    setMoving(true)
    try {
      const id = await fileIdAt(qc, src.qs, src.sort, i)
      if (id != null && useUI.getState().viewer) openViewer(id, viewer.ids, { ...src, index: i })
    } catch (e) {
      toast.error('Couldn’t load the next file', e)
    } finally {
      setMoving(false)
    }
  }
  const stepRef = useLatest(step)

  useEscape(close)

  // prefetch neighbours so prev/next feels instant
  useEffect(() => {
    let alive = true
    const near = [idx - 1, idx + 1].filter((i) => i >= 0 && i < count)
    for (const i of near) {
      const idP = src ? fileIdAt(qc, src.qs, src.sort, i).catch(() => null) : Promise.resolve(viewer.ids[i] ?? null)
      idP.then((id) => {
        if (alive && id != null) qc.prefetchQuery({ queryKey: ['file', id], queryFn: () => api.get<FileDetail>(`/api/file/${id}`), staleTime: 30_000 })
      })
    }
    return () => {
      alive = false
    }
  }, [idx, count, src, viewer.ids, qc])

  useEffect(() => {
    localStorage.setItem('tracer-viewer-info', info ? '1' : '0')
  }, [info])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return
      if (useUI.getState().paletteOpen) return
      const t = e.target as HTMLElement | null
      if (t?.closest('video,audio')) return // let media controls use the arrow keys
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        stepRef.current(-1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        stepRef.current(1)
      } else if (e.key === 'i' || e.key === 'I') {
        setInfo((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stepRef])

  const navBtn =
    'absolute top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-line bg-elevated/90 text-muted opacity-0 shadow-lg backdrop-blur transition-opacity duration-150 group-hover/stage:opacity-100 focus-visible:opacity-100 hover:text-fg disabled:opacity-0'

  return createPortal(
    <div
      ref={dialog}
      className="fixed inset-0 z-[60] flex flex-col bg-bg/95 outline-none backdrop-blur-xl animate-fade-in focus-visible:outline-none"
      role="dialog"
      aria-modal
      aria-label={f ? `Preview of ${f.name}` : 'File preview'}
    >
      <header className="flex h-13 shrink-0 items-center gap-2 border-b border-line px-4">
        <IconButton icon={X} label="Close" kbd="Esc" onClick={close} />
        <div className="min-w-0 flex-1 pl-1">
          <div className="truncate text-sm font-semibold text-fg" title={f?.name}>
            {f?.name ?? (file.error ? 'Unavailable' : <Skeleton className="h-3.5 w-48" />)}
          </div>
          {f && (
            <div className="truncate text-xs text-subtle" title={f.full_path}>
              {[f.area, f.project].filter(Boolean).join(' › ')}
              {f.folder ? ` — ${f.folder}` : ''}
            </div>
          )}
        </div>
        {count > 1 && idx >= 0 && (
          <span className="tabular mr-1 flex shrink-0 items-center gap-1.5 text-xs text-subtle" aria-live="polite">
            {moving && <Spinner className="size-3" />}
            {fmtNum(idx + 1)} / {fmtNum(count)}
          </span>
        )}
        <Button size="sm" variant="secondary" icon={ExternalLink} disabled={!f || isOffline(f)} onClick={() => f && openFile(f.id, 'open')} tip={f && isOffline(f) ? 'The drive isn’t connected' : 'Open in Windows'} className="max-lg:w-7 max-lg:px-0 max-lg:[&>span]:sr-only" aria-label="Open in Windows">
          <span>Open in Windows</span>
        </Button>
        <Button size="sm" variant="secondary" icon={FolderSearch} disabled={!f || isOffline(f)} onClick={() => f && openFile(f.id, 'reveal')} tip={f && isOffline(f) ? 'The drive isn’t connected' : 'Show in Explorer'} className="max-lg:w-7 max-lg:px-0 max-lg:[&>span]:sr-only" aria-label="Show in Explorer">
          <span>Show in Explorer</span>
        </Button>
        <IconButton icon={info ? PanelRightClose : Info} label={info ? 'Hide details' : 'Show details'} kbd="I" active={info} onClick={() => setInfo(!info)} aria-pressed={info} />
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="group/stage relative min-w-0 flex-1">
          {file.isLoading ? (
            <div className="flex size-full items-center justify-center">
              <Spinner className="size-6" />
            </div>
          ) : file.error || !f ? (
            <LoadError error={file.error} onClose={close} />
          ) : (
            <Stage f={f} />
          )}
          {count > 1 && (
            <>
              <button aria-label="Previous file" disabled={!hasPrev} onClick={() => step(-1)} className={cn(navBtn, 'left-4')} data-tip="Previous" data-tip-kbd="←">
                <ChevronLeft className="size-5" />
              </button>
              <button aria-label="Next file" disabled={!hasNext} onClick={() => step(1)} className={cn(navBtn, 'right-4')} data-tip="Next" data-tip-kbd="→">
                <ChevronRight className="size-5" />
              </button>
            </>
          )}
        </div>
        {info && f && !file.error && <InfoPanel key={f.id} f={f} />}
      </div>
    </div>,
    document.body,
  )
}
