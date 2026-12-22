import { Fragment, useMemo, useState } from 'react'
import { ArrowRight, Folder, Funnel, RefreshCw, Search, SearchX, Sparkles } from 'lucide-react'
import type { TracerFile, SearchMode } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { emptyFilters, FILTER_LABELS, isListKey, OPERATORS, toggleFilter, type FilterKey } from '@/lib/filters'
import { fmtCompact, fmtDate, fmtNum } from '@/lib/format'
import { kindStyle } from '@/lib/kinds'
import { useFileList, useStats, useSuggest } from '@/lib/queries'
import { selectQuery, useUI } from '@/store/ui'
import { FilterChips } from '@/shell/FilterChips'
import { MODES } from '@/shell/nav'
import { FileBadges, FileThumb } from '@/components/FileThumb'
import { Button, EmptyState, SectionTitle, Segmented, Skeleton } from '@/components/ui'

/** Plain words of the query (operators and quotes removed) for highlighting. */
function terms(q: string): string[] {
  return q
    .replace(/\b\w+:("[^"]*"|\S+)/g, ' ')
    .replace(/size[<>]=?\S+/gi, ' ')
    .replace(/"/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1)
}

function Highlight({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  const parts = text.split(re)
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-xs bg-accent-soft px-px text-accent-text">
            {p}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  )
}

function ResultRow({ f, words, onOpen }: { f: TracerFile; words: string[]; onOpen: () => void }) {
  const { icon: Icon, color } = kindStyle(f.kind)
  return (
    <button
      onClick={onOpen}
      className="group flex w-full items-center gap-3.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-100 hover:bg-hover focus-visible:bg-hover"
    >
      <div className="relative size-12 shrink-0 overflow-hidden rounded-md border border-line">
        <FileThumb file={f} compact />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <Icon className="size-3.5 shrink-0" style={{ color }} />
          <span className="truncate text-sm font-medium text-fg" title={f.name}>
            <Highlight text={f.name} words={words} />
          </span>
          <FileBadges file={f} className="shrink-0 [&>span]:h-4 [&>span]:bg-surface-3 [&>span]:text-muted [&>span]:backdrop-blur-none" />
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-subtle">
          {f.area && <span className="size-1.5 shrink-0 rounded-full" style={{ background: areaColor(f.area) }} />}
          <span className="shrink-0">{[f.area, f.project].filter(Boolean).join(' › ') || 'Unsorted'}</span>
          {f.folder && (
            <>
              <span className="text-faint" aria-hidden>·</span>
              <span className="truncate" title={`${f.source ?? ''} — ${f.folder}`}>
                <Highlight text={`${f.source ?? ''} ${f.folder}`} words={words} />
              </span>
            </>
          )}
        </div>
      </div>
      <div className="hidden shrink-0 text-right text-xs text-subtle sm:block">
        <div className="tabular">{fmtDate(f.date)}</div>
        <div className="tabular">{f.hsize}</div>
      </div>
    </button>
  )
}

function PhotoGrid({ items, loading, big, onOpen }: { items: TracerFile[]; loading: boolean; big?: boolean; onOpen: (f: TracerFile) => void }) {
  return (
    <div className={cn('grid gap-2', big ? 'grid-cols-[repeat(auto-fill,minmax(180px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(120px,1fr))]')}>
      {loading
        ? Array.from({ length: big ? 18 : 8 }, (_, i) => <Skeleton key={i} className="aspect-square rounded-lg" />)
        : items.map((f) => (
            <button
              key={f.id}
              onClick={() => onOpen(f)}
              className="group relative aspect-square overflow-hidden rounded-lg border border-line transition-shadow hover:shadow-md"
              data-tip={f.name}
              aria-label={f.name}
            >
              <FileThumb file={f} className="transition-transform duration-300 group-hover:scale-[1.04]" />
            </button>
          ))}
    </div>
  )
}

const EXAMPLES: { q: string; mode?: SearchMode; label?: string }[] = [
  { q: 'invoice 2024' },
  { q: 'type:pdf in:Office' },
  { q: 'sunset at the beach', mode: 'photos', label: 'Photos: sunset at the beach' },
  { q: 'size>500mb' },
  { q: 'passport', mode: 'text', label: 'Text: passport' },
  { q: 'year:2023 type:photo' },
]

function SearchHome() {
  const setQ = useUI((s) => s.setQ)
  const setMode = useUI((s) => s.setMode)
  return (
    <div className="mx-auto max-w-2xl px-6 pt-16 pb-12 text-center animate-fade-in">
      <div className="mx-auto mb-5 flex size-14 items-center justify-center rounded-2xl border border-line bg-surface shadow-md">
        <Search className="size-6 text-accent-text" />
      </div>
      <h2 className="text-xl font-semibold tracking-tight text-fg">Search everything</h2>
      <p className="mx-auto mt-1.5 max-w-md text-sm text-muted">
        Names, folder paths, words inside documents and scanned images — or describe a photo and Tracer finds it by meaning.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {EXAMPLES.map((e) => (
          <button
            key={e.q}
            onClick={() => {
              setMode(e.mode ?? 'all')
              setQ(e.q)
            }}
            className="h-8 rounded-full border border-line bg-surface px-3.5 text-sm text-muted shadow-xs transition-colors hover:border-line-strong hover:text-fg"
          >
            {e.label ?? e.q}
          </button>
        ))}
      </div>
      <div className="mt-10 rounded-xl border border-line bg-surface p-5 text-left">
        <div className="mb-3 text-2xs font-semibold tracking-wide text-subtle uppercase">Operators — mix them with plain words</div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-2">
          {OPERATORS.map((o) => (
            <div key={o.op} className="flex items-center justify-between gap-3 text-sm">
              <code className="font-mono text-xs text-fg">{o.op}</code>
              <span className="text-xs text-subtle">{o.hint}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default function SearchView() {
  const q = useUI((s) => s.q)
  const mode = useUI((s) => s.mode)
  const setMode = useUI((s) => s.setMode)
  const filters = useUI((s) => s.filters)
  const openViewer = useUI((s) => s.openViewer)
  const openFiles = useUI((s) => s.openFiles)
  const go = useUI((s) => s.go)
  const setSort = useUI((s) => s.setSort)
  const stats = useStats()
  const [more, setMore] = useState(false)
  const [moreFor, setMoreFor] = useState(q)
  if (moreFor !== q) {
    setMoreFor(q)
    setMore(false)
  }

  const has = q.trim().length > 0
  const qs = useMemo(() => selectQuery({ filters, q, mode }), [filters, q, mode])
  const photoQs = useMemo(() => selectQuery({ filters, q, mode: 'photos' }), [filters, q])
  const aiReady = (stats.data?.ai.done ?? 0) > 0
  const isPhotos = mode === 'photos'

  const best = useFileList(qs, 'relevance', isPhotos ? 60 : 40, has)
  const photos = useFileList(photoQs, 'relevance', 16, has && mode === 'all' && aiReady)
  const suggest = useSuggest(has ? q : '')
  const words = useMemo(() => terms(q), [q])

  const items = best.data?.items ?? []
  const total = best.data?.total ?? 0
  const shown = more ? items : items.slice(0, 12)
  const folders = suggest.data?.folders ?? []
  const facets = (suggest.data?.facets ?? []).filter((f) => isListKey(f.key))

  const showAll = () => {
    setSort('relevance')
    go('files')
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[1040px] px-[var(--view-pad)] pt-6 pb-16">
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold tracking-tight text-fg">{has ? <>Results for “{q.trim()}”</> : 'Search'}</h1>
            {has && (
              <div className="tabular mt-0.5 text-sm text-subtle">
                {best.isLoading ? 'Searching…' : `${fmtNum(total)} ${total === 1 ? 'match' : 'matches'}`}
              </div>
            )}
          </div>
          <Segmented value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m.value, label: m.label, tip: m.tip }))} />
        </div>
        <FilterChips className="mb-5" />

        {!has ? (
          <SearchHome />
        ) : best.error ? (
          <EmptyState
            icon={SearchX}
            title="Search failed"
            action={
              <Button icon={RefreshCw} onClick={() => best.refetch()}>
                Try again
              </Button>
            }
          >
            {(best.error as Error).message}
          </EmptyState>
        ) : !best.isLoading && total === 0 && folders.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title="Nothing found"
            action={
              mode !== 'all' ? (
                <Button onClick={() => setMode('all')}>Search all text instead</Button>
              ) : !aiReady ? undefined : (
                <Button icon={Sparkles} onClick={() => setMode('photos')}>
                  Look for photos by meaning
                </Button>
              )
            }
          >
            No file names, paths or document text match. Check the spelling, use fewer words, or remove a filter.
          </EmptyState>
        ) : (
          <div className={cn('space-y-10 transition-opacity duration-200', best.isPlaceholderData && 'opacity-60')}>
            {facets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs text-subtle">Narrow to</span>
                {facets.slice(0, 6).map((fa) => (
                  <button
                    key={`${fa.key}:${fa.v}`}
                    onClick={() => useUI.getState().setFilters(toggleFilter(filters, fa.key, String(fa.v)))}
                    className="inline-flex h-6 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-xs text-muted shadow-xs hover:border-line-strong hover:text-fg"
                  >
                    {fa.key === 'area' ? (
                      <span className="size-1.5 rounded-full" style={{ background: areaColor(String(fa.v)) }} />
                    ) : (
                      <Funnel className="size-3" />
                    )}
                    <span className="text-subtle">{FILTER_LABELS[fa.key as FilterKey]}</span> {String(fa.v)}
                    <span className="tabular text-subtle">{fmtCompact(fa.n)}</span>
                  </button>
                ))}
              </div>
            )}

            {isPhotos ? (
              <section>
                <SectionTitle>Photos that match</SectionTitle>
                <PhotoGrid big items={items} loading={best.isLoading} onOpen={(f) => openViewer(f.id, items.map((x) => x.id))} />
              </section>
            ) : (
              <section>
                <SectionTitle
                  right={
                    total > 0 && (
                      <Button size="xs" variant="ghost" iconRight={ArrowRight} onClick={showAll}>
                        Show all {fmtNum(total)} in Files
                      </Button>
                    )
                  }
                >
                  Best matches
                </SectionTitle>
                <div className="-mx-2.5">
                  {best.isLoading
                    ? Array.from({ length: 6 }, (_, i) => (
                        <div key={i} className="flex items-center gap-3.5 px-2.5 py-2">
                          <Skeleton className="size-12 rounded-md" />
                          <div className="flex-1 space-y-2">
                            <Skeleton className="h-3 w-1/2" />
                            <Skeleton className="h-2.5 w-1/3" />
                          </div>
                        </div>
                      ))
                    : shown.map((f) => <ResultRow key={f.id} f={f} words={words} onOpen={() => openViewer(f.id, items.map((x) => x.id))} />)}
                </div>
                {!more && items.length > 12 && (
                  <Button size="sm" variant="ghost" className="mt-2" onClick={() => setMore(true)}>
                    Show {Math.min(items.length, 40) - 12} more
                  </Button>
                )}
                {more && total > items.length && (
                  <Button size="sm" variant="ghost" className="mt-2" iconRight={ArrowRight} onClick={showAll}>
                    See all {fmtNum(total)} in Files
                  </Button>
                )}
              </section>
            )}

            {mode === 'all' && aiReady && (photos.isLoading || (photos.data?.items.length ?? 0) > 0) && (
              <section>
                <SectionTitle
                  right={
                    <Button size="xs" variant="ghost" icon={Sparkles} onClick={() => setMode('photos')}>
                      More photos
                    </Button>
                  }
                >
                  Photos by meaning
                </SectionTitle>
                <PhotoGrid items={photos.data?.items ?? []} loading={photos.isLoading} onOpen={(f) => openViewer(f.id, (photos.data?.items ?? []).map((x) => x.id))} />
              </section>
            )}

            {folders.length > 0 && (
              <section>
                <SectionTitle>Folders</SectionTitle>
                <div className="grid gap-2 sm:grid-cols-2">
                  {folders.map((fo) => (
                    <button
                      key={`${fo.source}:${fo.folder}`}
                      onClick={() => openFiles({ ...emptyFilters(), source: [fo.source], folder: fo.folder }, '')}
                      className="flex items-center gap-3 rounded-lg border border-line bg-surface p-3 text-left shadow-xs transition-all hover:border-line-strong hover:shadow-sm"
                    >
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-2">
                        <Folder className="size-4 text-accent-text" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-fg">
                          <Highlight text={fo.folder.split(/[\\/]/).filter(Boolean).pop() || fo.folder} words={words} />
                        </div>
                        <div className="truncate text-xs text-subtle" title={`${fo.source} — ${fo.folder}`}>
                          {fo.source} — {fo.folder}
                        </div>
                      </div>
                      <span className="tabular text-xs text-subtle">{fmtCompact(fo.n)}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
