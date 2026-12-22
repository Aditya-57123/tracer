import { useEffect, useMemo, useRef } from 'react'
import { Copy, FolderOpen, HardDrive, Sparkles } from 'lucide-react'
import type { TracerFile, DupGroup } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { fmtBytes, fmtDate, fmtNum } from '@/lib/format'
import { openFile, useDups } from '@/lib/queries'
import { useQueryString, useUI } from '@/store/ui'
import { Button, EmptyState, IconButton, Skeleton, Spinner } from '@/components/ui'
import { FileThumb, FileBadges } from '@/components/FileThumb'
import { FilterChips } from '@/shell/FilterChips'

function CopyCard({ f, ids }: { f: TracerFile; ids: number[] }) {
  const openViewer = useUI((s) => s.openViewer)
  const path = [f.source, f.folder].filter(Boolean).join(' › ')
  return (
    <div className="group flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface-2/40 transition-colors hover:border-line-strong">
      <button
        onClick={() => openViewer(f.id, ids)}
        className="relative aspect-[4/3] w-full overflow-hidden bg-surface-2"
        aria-label={`Open ${f.name}`}
      >
        <FileThumb file={f} className="transition-transform duration-300 group-hover:scale-[1.02]" />
        <FileBadges file={{ ...f, dup: 0 }} className="absolute top-2 left-2" />
      </button>
      <div className="flex items-start gap-2 p-2.5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-fg" data-tip={f.name}>
            {f.name}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-subtle">
            <HardDrive className="size-3 shrink-0" />
            <span className="truncate" data-tip={path} data-selectable>
              {path || '—'}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-2xs text-subtle">
            {f.area && <span className="size-1.5 rounded-full" style={{ background: areaColor(f.area) }} />}
            <span className="truncate">{[f.area, fmtDate(f.date)].filter(Boolean).join(' · ')}</span>
          </div>
        </div>
        <IconButton icon={FolderOpen} label="Show in Explorer" size="sm" onClick={() => openFile(f.id, 'reveal')} />
      </div>
    </div>
  )
}

function GroupCard({ g }: { g: DupGroup }) {
  const ids = useMemo(() => g.files.map((f) => f.id), [g.files])
  const copies = g.n ?? g.files.length
  const wasted = g.size * Math.max(0, copies - 1)
  const name = g.files[0]?.name ?? 'Duplicate'
  return (
    <section className="rounded-xl border border-line bg-surface p-4 shadow-xs">
      <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Copy className="size-4 text-subtle" />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{name}</h3>
        <span className="tabular text-xs text-muted">
          {copies} copies · {fmtBytes(g.size)} each
        </span>
        <span className="tabular inline-flex h-5 items-center rounded-sm bg-warning/15 px-1.5 text-2xs font-semibold text-warning">
          {fmtBytes(wasted)} wasted
        </span>
      </header>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
        {g.files.map((f) => (
          <CopyCard key={f.id} f={f} ids={ids} />
        ))}
      </div>
    </section>
  )
}

export default function DuplicatesView() {
  const qs = useQueryString()
  const dups = useDups(qs)
  const sentinel = useRef<HTMLDivElement>(null)
  const groups = useMemo(() => dups.data?.pages.flatMap((p) => p.groups) ?? [], [dups.data])
  const head = dups.data?.pages[0]
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = dups

  useEffect(() => {
    const el = sentinel.current
    if (!el || !hasNextPage) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNextPage) fetchNextPage()
      },
      { rootMargin: '600px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, groups.length])

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-5 px-[var(--view-pad)] py-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-fg">Duplicates</h1>
            <div className="mt-0.5 text-sm text-muted">
              Identical files stored in more than one place. Tracer never deletes anything; reveal a copy in Explorer to tidy up yourself.
            </div>
          </div>
          {head && head.total_groups > 0 && (
            <div className="flex items-center gap-6 rounded-xl border border-line bg-surface px-5 py-3 shadow-xs">
              <div>
                <div className="text-2xs font-semibold tracking-wide text-subtle uppercase">Wasted space</div>
                <div className="tabular text-xl font-semibold text-fg">{fmtBytes(head.wasted)}</div>
              </div>
              <div className="h-8 w-px bg-line" />
              <div>
                <div className="text-2xs font-semibold tracking-wide text-subtle uppercase">Groups</div>
                <div className="tabular text-xl font-semibold text-fg">{fmtNum(head.total_groups)}</div>
              </div>
            </div>
          )}
        </div>

        <FilterChips showQuery />

        {dups.error ? (
          <EmptyState icon={Copy} title="Couldn’t load duplicates">
            {(dups.error as Error).message}
          </EmptyState>
        ) : dups.isLoading ? (
          <div className="flex flex-col gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="rounded-xl border border-line bg-surface p-4">
                <Skeleton className="mb-3 h-4 w-64" />
                <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
                  {[0, 1, 2].map((j) => (
                    <Skeleton key={j} className="aspect-[4/3] w-full rounded-lg" />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : groups.length === 0 ? (
          <EmptyState icon={Sparkles} title="No duplicate files found — nice and tidy">
            When the same file exists in more than one place, the copies are grouped here, biggest savings first.
          </EmptyState>
        ) : (
          <div className="flex flex-col gap-4">
            {groups.map((g, i) => (
              <GroupCard key={`${g.files[0]?.id ?? 'g'}-${i}`} g={g} />
            ))}
            <div ref={sentinel} className="flex h-12 items-center justify-center">
              {isFetchingNextPage ? (
                <Spinner />
              ) : hasNextPage ? (
                <Button variant="ghost" size="sm" onClick={() => fetchNextPage()}>
                  Load more
                </Button>
              ) : (
                <span className="text-xs text-subtle">That’s all {fmtNum(groups.length)} groups</span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
