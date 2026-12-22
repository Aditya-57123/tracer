import { Brain, FileText, History, Play, RefreshCw, ScanText, Sparkles, Square, type LucideIcon } from 'lucide-react'
import type { Job, JobState, JobType } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fmtDuration, fmtNum, fmtRelative, pct } from '@/lib/format'
import { useCancelJob, useJobs, useSaveSettings, useSettings, useStartJob, useStats } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { jobLabel } from '@/lib/jobs'
import { Badge, Button, Card, ProgressBar, Skeleton, Switch } from '@/components/ui'
import { PageHeader, Row, Section } from './shared'

const JOBS: { type: JobType; title: string; desc: string; icon: LucideIcon }[] = [
  { type: 'scan', title: 'Scan', desc: 'Find new, changed and removed files', icon: RefreshCw },
  { type: 'text', title: 'Documents', desc: 'Read text inside PDFs and Office files', icon: FileText },
  { type: 'ocr', title: 'OCR', desc: 'Read text in screenshots and scans', icon: ScanText },
  { type: 'ai', title: 'Photo AI', desc: 'Understand photos for search by meaning', icon: Brain },
  { type: 'all', title: 'Everything', desc: 'All of the above, in order', icon: Sparkles },
]

const STATE_TONE: Record<JobState, 'neutral' | 'accent' | 'success' | 'danger' | 'warning'> = {
  queued: 'neutral',
  running: 'accent',
  done: 'success',
  failed: 'danger',
  cancelled: 'warning',
  interrupted: 'warning',
}

function toMs(t: string | number | null): number | null {
  if (t == null || t === '') return null
  const ms = typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t)
  return isNaN(ms) ? null : ms
}

/** The engine puts {error: "..."} in `result` when a job fails. */
function jobError(j: Job): string | null {
  if (j.state !== 'failed') return null
  const r = j.result
  if (r && typeof r === 'object' && 'error' in r && typeof (r as { error: unknown }).error === 'string') return (r as { error: string }).error
  return 'The job stopped with an error. See the engine log for details.'
}

function duration(j: Job) {
  const a = toMs(j.started)
  if (a == null) return ''
  const b = toMs(j.finished) ?? Date.now()
  return fmtDuration((b - a) / 1000)
}

function ProgressRow({ label, desc, done, total, loading }: { label: string; desc: string; done: number; total: number; loading: boolean }) {
  const p = pct(done, total)
  return (
    <div className="flex-1 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-fg">{label}</span>
        {loading ? <Skeleton className="h-3 w-10" /> : <span className="tabular text-sm font-semibold text-fg">{total ? `${Math.floor(p)}%` : '–'}</span>}
      </div>
      <ProgressBar value={p} className="mt-2.5" />
      <div className="tabular mt-2 text-2xs text-subtle">
        {total ? `${fmtNum(done)} of ${fmtNum(total)} ${desc}` : `No ${desc} yet`}
      </div>
    </div>
  )
}

export function Indexing() {
  const stats = useStats()
  const settings = useSettings()
  const save = useSaveSettings()
  const jobs = useJobs()
  const start = useStartJob()
  const cancel = useCancelJob()
  const s = stats.data
  const running = jobs.data?.find((j) => j.state === 'running')
  const history = [...(jobs.data ?? [])].reverse().sort((a, b) => (toMs(b.started) ?? Infinity) - (toMs(a.started) ?? Infinity))

  const run = (type: JobType) =>
    start.mutate({ type }, { onSuccess: () => toast.info(`${jobLabel({ type })} queued`, 'Progress shows in the status bar.') })

  return (
    <>
      <PageHeader title="Indexing" desc="Everything runs on this computer. Nothing is uploaded, ever." />

      <Section title="Index status">
        <Card className="flex flex-col divide-y divide-line sm:flex-row sm:divide-x sm:divide-y-0">
          <ProgressRow label="Documents read" desc="documents" done={s?.docs.done ?? 0} total={s?.docs.total ?? 0} loading={stats.isLoading} />
          <ProgressRow label="Text in images" desc="images" done={s?.ocr.done ?? 0} total={s?.ocr.total ?? 0} loading={stats.isLoading} />
          <ProgressRow label="Photos understood" desc="photos" done={s?.ai.done ?? 0} total={s?.ai.total ?? 0} loading={stats.isLoading} />
        </Card>
        {running && (
          <Card className="mt-3 flex items-center gap-4 border-accent-line bg-accent-softer p-4 animate-fade-in">
            <div className="flex size-9 items-center justify-center rounded-lg bg-accent-soft">
              <RefreshCw className="size-4.5 animate-spin text-accent-text [animation-duration:2s]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-medium text-fg">
                {jobLabel(running)}
                {running.step && <span className="truncate text-xs font-normal text-subtle">{running.step}</span>}
              </div>
              <ProgressBar className="mt-2" value={pct(running.done, running.total)} indeterminate={!running.total} />
              <div className="tabular mt-1.5 text-2xs text-subtle">
                {running.total ? `${fmtNum(running.done)} of ${fmtNum(running.total)}` : 'Working…'} · {duration(running)}
              </div>
            </div>
            <Button size="sm" variant="secondary" icon={Square} onClick={() => cancel.mutate(running.id)} loading={cancel.isPending}>
              Cancel
            </Button>
          </Card>
        )}
      </Section>

      <Section title="Features" desc="Turn off what you don’t need to save time and battery.">
        <Card>
          <Row
            title="Search photos by meaning"
            desc="On-device AI (CLIP) lets you search “beach at sunset” and adds scene tags. Models run locally."
            icon={<Brain className="size-4.5 shrink-0 text-subtle" />}
          >
            {settings.isLoading ? (
              <Skeleton className="h-5 w-9 rounded-full" />
            ) : (
              <Switch checked={!!settings.data?.ai_enabled} onChange={(v) => save.mutate({ ai_enabled: v })} label="Photo AI" />
            )}
          </Row>
          <Row
            title="Read text in images (OCR)"
            desc="Makes screenshots and scanned pages searchable by the words in them."
            icon={<ScanText className="size-4.5 shrink-0 text-subtle" />}
          >
            {settings.isLoading ? (
              <Skeleton className="h-5 w-9 rounded-full" />
            ) : (
              <Switch checked={!!settings.data?.ocr_enabled} onChange={(v) => save.mutate({ ocr_enabled: v })} label="OCR" />
            )}
          </Row>
        </Card>
      </Section>

      <Section title="Run now" desc="Jobs run one after another in the background.">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {JOBS.map((j) => (
            <button
              key={j.type}
              onClick={() => run(j.type)}
              disabled={start.isPending}
              className={cn(
                'group flex flex-col items-start gap-3 rounded-xl border border-line bg-surface p-3.5 text-left shadow-xs transition-all duration-150',
                'hover:-translate-y-px hover:border-line-strong hover:shadow-sm disabled:opacity-60',
                j.type === 'all' && 'border-accent-line bg-accent-softer',
              )}
            >
              <div className="flex w-full items-center justify-between">
                <j.icon className={cn('size-4.5', j.type === 'all' ? 'text-accent-text' : 'text-subtle')} />
                <Play className="size-3.5 text-faint opacity-0 transition-opacity group-hover:opacity-100" />
              </div>
              <div>
                <div className="text-sm font-medium text-fg">{j.title}</div>
                <div className="mt-0.5 text-2xs leading-snug text-subtle">{j.desc}</div>
              </div>
            </button>
          ))}
        </div>
      </Section>

      <Section title="History">
        <Card>
          {jobs.isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ) : history.length === 0 ? (
            <div className="flex items-center gap-3 p-5 text-sm text-subtle">
              <History className="size-4" /> No jobs have run yet.
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-2xs font-semibold tracking-wide text-subtle uppercase">
                  <th className="px-4 py-2.5 font-semibold">Job</th>
                  <th className="px-2 py-2.5 font-semibold">Status</th>
                  <th className="px-2 py-2.5 font-semibold">Progress</th>
                  <th className="px-2 py-2.5 font-semibold">Started</th>
                  <th className="px-2 py-2.5 font-semibold">Took</th>
                  <th className="w-10 px-4 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {history.slice(0, 25).map((j) => (
                  <tr key={j.id} className="border-b border-line last:border-b-0 hover:bg-hover">
                    <td className="px-4 py-2.5 font-medium text-fg">{jobLabel(j)}</td>
                    <td className="px-2 py-2.5">
                      <span data-tip={jobError(j) ?? undefined} tabIndex={jobError(j) ? 0 : undefined} className="inline-flex rounded-sm">
                        <Badge tone={STATE_TONE[j.state] ?? 'neutral'}>{j.state}</Badge>
                      </span>
                      {jobError(j) && <div className="mt-1 max-w-64 truncate text-2xs text-danger">{jobError(j)}</div>}
                    </td>
                    <td className="tabular px-2 py-2.5 text-xs text-muted">{j.total ? `${fmtNum(j.done)} / ${fmtNum(j.total)}` : '–'}</td>
                    <td className="px-2 py-2.5 text-xs text-muted">{j.started ? fmtRelative(j.started) : '–'}</td>
                    <td className="tabular px-2 py-2.5 text-xs text-muted">{duration(j) || '–'}</td>
                    <td className="px-4 py-2.5 text-right">
                      {(j.state === 'running' || j.state === 'queued') && (
                        <button
                          onClick={() => cancel.mutate(j.id)}
                          data-tip="Cancel"
                          aria-label="Cancel job"
                          className="inline-flex size-6 items-center justify-center rounded-sm text-subtle hover:bg-hover hover:text-fg"
                        >
                          <Square className="size-3 fill-current" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </Section>
    </>
  )
}
