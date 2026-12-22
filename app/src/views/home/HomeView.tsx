import { useState } from 'react'
import {
  ArrowRight, Brain, Copy, FileText, FolderPlus, HardDrive, Image, Plus, ScanText, Search, Sparkles, Usb,
} from 'lucide-react'
import { truthy, type Root } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { emptyFilters } from '@/lib/filters'
import { fmtBytes, fmtCompact, fmtNum, fmtRelative, pct, plural } from '@/lib/format'
import { useFileList, useRunningJob, useSettings, useStats } from '@/lib/queries'
import { useUI } from '@/store/ui'
import { jobLabel } from '@/lib/jobs'
import { FileThumb } from '@/components/FileThumb'
import { Button, Card, Kbd, ProgressBar, SectionTitle, Skeleton } from '@/components/ui'

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

function HeroSearch() {
  const setQ = useUI((s) => s.setQ)
  const go = useUI((s) => s.go)
  const setPaletteOpen = useUI((s) => s.setPaletteOpen)
  const [v, setV] = useState('')
  return (
    <div className="group flex h-12 w-full max-w-2xl items-center gap-3 rounded-xl border border-line bg-surface px-4 shadow-md transition-[border-color,box-shadow] duration-150 focus-within:border-accent-line focus-within:shadow-[0_0_0_4px_var(--accent-softer)]">
      <Search className="size-5 text-subtle" />
      <input
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && v.trim()) {
            setQ(v.trim())
            go('search')
          }
        }}
        placeholder="Find anything… a name, words inside a document, or “photos of a beach”"
        className="h-full min-w-0 flex-1 bg-transparent text-md text-fg outline-none placeholder:text-subtle"
        spellCheck={false}
        aria-label="Search everything"
      />
      <button onClick={() => setPaletteOpen(true)} className="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-hover" data-tip="Command palette">
        <Kbd>Ctrl</Kbd>
        <Kbd>K</Kbd>
      </button>
    </div>
  )
}

function Stat({ label, value, sub, loading }: { label: string; value: string; sub?: string; loading?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-subtle">{label}</div>
      {loading ? (
        <Skeleton className="mt-1.5 h-7 w-24" />
      ) : (
        <div className="tabular mt-0.5 truncate text-2xl font-semibold tracking-tight text-fg">{value}</div>
      )}
      {sub && <div className="mt-0.5 truncate text-xs text-subtle">{sub}</div>}
    </div>
  )
}

function SetupCta({ noRoots }: { noRoots: boolean }) {
  const setWizardDismissed = useUI((s) => s.setWizardDismissed)
  const go = useUI((s) => s.go)
  return (
    <Card className="relative overflow-hidden p-6">
      <div className="pointer-events-none absolute -top-24 -right-16 size-72 rounded-full bg-accent-soft blur-3xl" />
      <div className="relative flex items-center gap-5">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-fg shadow-md">
          <FolderPlus className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-md font-semibold text-fg">{noRoots ? 'Add your first folders' : 'Finish setting up Tracer'}</div>
          <p className="mt-0.5 text-sm text-muted">
            Pick the folders and drives you want Tracer to know about. Everything stays on this computer.
          </p>
        </div>
        <Button variant="primary" iconRight={ArrowRight} onClick={() => setWizardDismissed(false)}>
          Continue setup
        </Button>
        <Button variant="ghost" onClick={() => go('settings', 'folders')}>
          Settings
        </Button>
      </div>
    </Card>
  )
}

function IndexStatus() {
  const stats = useStats()
  const running = useRunningJob()
  const s = stats.data
  const rows = [
    { icon: FileText, label: 'Documents read', p: s?.docs },
    { icon: ScanText, label: 'Text found in images', p: s?.ocr },
    { icon: Brain, label: 'Photos understood', p: s?.ai },
  ]
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-center justify-between">
        <div className="text-sm font-semibold text-fg">Index status</div>
        {running ? (
          <span className="flex items-center gap-1.5 text-xs text-accent-text">
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" />
              <span className="relative inline-flex size-2 rounded-full bg-accent" />
            </span>
            {jobLabel(running)}
          </span>
        ) : (
          <span className="text-xs text-subtle">On-device only</span>
        )}
      </div>
      <div className="space-y-3.5">
        {rows.map(({ icon: Icon, label, p }) => (
          <div key={label}>
            <div className="mb-1.5 flex items-center gap-2 text-sm">
              <Icon className="size-3.5 text-subtle" />
              <span className="flex-1 text-muted">{label}</span>
              <span className="tabular text-xs text-subtle">
                {p ? `${fmtCompact(p.done)} / ${fmtCompact(p.total)}` : '—'}
              </span>
            </div>
            {p ? <ProgressBar value={pct(p.done, p.total)} /> : <Skeleton className="h-1.5" />}
          </div>
        ))}
      </div>
      {running && running.total > 0 && (
        <div className="mt-4 rounded-lg bg-surface-2 px-3 py-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="truncate text-muted">{running.step || jobLabel(running)}</span>
            <span className="tabular text-subtle">{Math.round(pct(running.done, running.total))}%</span>
          </div>
          <ProgressBar className="mt-1.5 h-1" value={pct(running.done, running.total)} />
        </div>
      )}
    </Card>
  )
}

function DriveRow({ r }: { r: Root }) {
  const openFiles = useUI((s) => s.openFiles)
  const online = truthy(r.online)
  const Icon = r.kind === 'external' ? Usb : HardDrive
  return (
    <button
      onClick={() => openFiles({ ...emptyFilters(), source: [r.label] }, '')}
      className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-hover"
    >
      <div className={cn('flex size-8 shrink-0 items-center justify-center rounded-md', online ? 'bg-surface-2' : 'bg-surface-2 opacity-60')}>
        <Icon className="size-4 text-muted" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-fg">{r.label}</span>
          <span className={cn('size-1.5 shrink-0 rounded-full', online ? 'bg-success' : 'bg-faint')} data-tip={online ? 'Connected' : 'Not connected'} />
        </div>
        <div className="truncate text-xs text-subtle">
          {fmtNum(r.files)} files · scanned {fmtRelative(r.last_scan)}
        </div>
      </div>
    </button>
  )
}

export default function HomeView() {
  const stats = useStats()
  const settings = useSettings()
  const openFiles = useUI((s) => s.openFiles)
  const go = useUI((s) => s.go)
  const openViewer = useUI((s) => s.openViewer)
  const recent = useFileList('', 'recent', 18)
  const s = stats.data
  const areas = (s?.areas ?? []).filter((a) => a.n > 0)
  const maxArea = Math.max(1, ...areas.map((a) => a.s))
  const roots = s?.roots ?? []
  const needsSetup = settings.data?.first_run_done === false || (s != null && roots.length === 0)

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[1180px] px-[var(--view-pad)] pt-10 pb-16 min-[2200px]:max-w-[1440px]">
        {/* hero */}
        <section className="relative mb-10">
          <div className="pointer-events-none absolute -top-24 left-1/2 h-64 w-[720px] -translate-x-1/2 rounded-full bg-accent-softer blur-3xl" />
          <div className="relative flex flex-col items-start gap-5">
            <div>
              <div className="text-sm font-medium text-accent-text">{greeting()}</div>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight text-fg">
                {s && s.files > 0 ? (
                  <>
                    <span className="tabular">{fmtNum(s.files)}</span> {s.files === 1 ? 'file' : 'files'}, one place.
                  </>
                ) : (
                  'Everything you own, one place.'
                )}
              </h1>
            </div>
            <HeroSearch />
          </div>
        </section>

        {needsSetup && (
          <div className="mb-8">
            <SetupCta noRoots={roots.length === 0} />
          </div>
        )}

        {/* totals */}
        <Card className="mb-8 grid grid-cols-2 gap-6 p-5 md:grid-cols-4">
          <Stat label="Files" value={fmtNum(s?.files)} sub={s ? plural(areas.length, 'area') : undefined} loading={!s} />
          <Stat label="Total size" value={s ? s.size || fmtBytes(s.size_bytes) : ''} sub={s ? plural(roots.length, 'location') : undefined} loading={!s} />
          <button className="text-left" onClick={() => go('dups')}>
            <Stat label="Wasted by copies" value={s ? fmtBytes(s.dups.wasted) : ''} sub={s ? (s.dups.files ? `${fmtNum(s.dups.files)} duplicate files` : 'No duplicates found') : undefined} loading={!s} />
          </button>
          <Stat
            label="Photos understood"
            value={s ? (s.ai.total ? `${Math.round(pct(s.ai.done, s.ai.total))}%` : '–') : ''}
            sub={s ? (s.ai.total ? `${fmtCompact(s.ai.done)} of ${fmtCompact(s.ai.total)}` : 'No photos yet') : undefined}
            loading={!s}
          />
        </Card>

        {/* areas */}
        <section className="mb-10">
          <SectionTitle
            right={
              <Button size="xs" variant="ghost" iconRight={ArrowRight} onClick={() => go('map')}>
                Explore map
              </Button>
            }
          >
            Areas
          </SectionTitle>
          {!s ? (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-[92px] rounded-xl" />
              ))}
            </div>
          ) : areas.length === 0 ? (
            <Card className="p-6 text-sm text-muted">Areas appear here once your folders are indexed.</Card>
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
              {areas.map((a) => {
                const name = String(a.v)
                const c = areaColor(name)
                return (
                  <button
                    key={name}
                    onClick={() => openFiles({ ...emptyFilters(), area: [name] }, '')}
                    className="group relative overflow-hidden rounded-xl border border-line bg-surface p-4 text-left shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-md"
                  >
                    <div
                      className="pointer-events-none absolute -top-10 -right-10 size-28 rounded-full opacity-25 blur-2xl transition-opacity duration-300 group-hover:opacity-45"
                      style={{ background: c }}
                    />
                    <div className="relative flex items-center gap-2">
                      <span className="size-2.5 rounded-full" style={{ background: c, boxShadow: `0 0 0 3px color-mix(in oklab, ${c} 20%, transparent)` }} />
                      <span className="truncate text-sm font-semibold text-fg">{name}</span>
                    </div>
                    <div className="relative mt-3 flex items-baseline justify-between gap-2">
                      <span className="tabular text-xl font-semibold tracking-tight text-fg">{fmtCompact(a.n)}</span>
                      <span className="tabular text-xs text-subtle">{fmtBytes(a.s)}</span>
                    </div>
                    <div className="relative mt-2.5 h-1 overflow-hidden rounded-full bg-surface-3">
                      <div className="h-full rounded-full" style={{ width: `${Math.max(2, (a.s / maxArea) * 100)}%`, background: c }} />
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </section>

        {/* recent */}
        <section className="mb-10">
          <SectionTitle
            right={
              <Button
                size="xs"
                variant="ghost"
                iconRight={ArrowRight}
                onClick={() => {
                  useUI.getState().setSort('recent')
                  openFiles(emptyFilters(), '')
                }}
              >
                See all
              </Button>
            }
          >
            Recently added
          </SectionTitle>
          <div className="no-scrollbar -mx-1 flex gap-3 overflow-x-auto px-1 pb-1 [mask-image:linear-gradient(to_right,black_calc(100%-48px),transparent)]">
            {recent.isLoading
              ? Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[150px] w-[140px] shrink-0 rounded-lg" />)
              : (recent.data?.items ?? []).map((f, _i, all) => (
                  <button
                    key={f.id}
                    onClick={() => openViewer(f.id, all.map((x) => x.id))}
                    className="group w-[140px] shrink-0 text-left"
                    title={f.name}
                  >
                    <div className="h-[110px] overflow-hidden rounded-lg border border-line transition-all duration-200 group-hover:border-line-strong group-hover:shadow-md">
                      <FileThumb file={f} className="transition-transform duration-300 group-hover:scale-[1.03]" />
                    </div>
                    <div className="mt-1.5 truncate text-xs font-medium text-fg">{f.name}</div>
                    <div className="truncate text-2xs text-subtle">{f.area ?? f.source}</div>
                  </button>
                ))}
            {!recent.isLoading && (recent.data?.items.length ?? 0) === 0 && (
              <div className="py-6 text-sm text-subtle">Nothing yet. New files show up here after a scan.</div>
            )}
          </div>
        </section>

        {/* drives + index status */}
        <section className="grid gap-6 lg:grid-cols-[1fr_380px]">
          <div>
            <SectionTitle
              right={
                <Button size="xs" variant="ghost" icon={Plus} onClick={() => go('settings', 'folders')}>
                  Add
                </Button>
              }
            >
              Drives & folders
            </SectionTitle>
            <Card className="p-1.5">
              {!s ? (
                <div className="space-y-2 p-2">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-10" />
                  ))}
                </div>
              ) : roots.length === 0 ? (
                <div className="p-4 text-sm text-muted">No folders yet.</div>
              ) : (
                roots.map((r) => <DriveRow key={r.id} r={r} />)
              )}
            </Card>
          </div>
          <div>
            <SectionTitle>Index</SectionTitle>
            <IndexStatus />
          </div>
        </section>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-subtle">
          <span className="flex items-center gap-1.5">
            <Sparkles className="size-3.5" /> Try <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd> and type <code className="font-mono text-muted">type:pdf in:Office</code>
          </span>
          <button className="flex items-center gap-1.5 hover:text-fg" onClick={() => go('timeline')}>
            <Image className="size-3.5" /> Browse by time
          </button>
          <button className="flex items-center gap-1.5 hover:text-fg" onClick={() => go('dups')}>
            <Copy className="size-3.5" /> Find duplicates
          </button>
        </div>
      </div>
    </div>
  )
}
