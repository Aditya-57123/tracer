import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { CircleCheck, CircleX, HardDrive, Square } from 'lucide-react'
import { truthy, type Job } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fmtBytes, fmtNum, pct } from '@/lib/format'
import { useCancelJob, useJobs, useStats } from '@/lib/queries'
import { useUI } from '@/store/ui'
import { jobLabel } from '@/lib/jobs'
import { ProgressBar } from '@/components/ui'

export function StatusBar({ version }: { version: string }) {
  const stats = useStats()
  const jobs = useJobs()
  const cancel = useCancelJob()
  const go = useUI((s) => s.go)
  const s = stats.data
  const running = jobs.data?.find((j) => j.state === 'running')
  const queued = jobs.data?.filter((j) => j.state === 'queued').length ?? 0
  const lastDone = !running ? jobs.data?.filter((j) => j.finished).sort((a, b) => String(b.finished).localeCompare(String(a.finished)))[0] : undefined
  // when a job finishes, refresh everything that shows index data
  const qc = useQueryClient()
  const prevRunning = useRef<Job['id'] | null>(null)
  useEffect(() => {
    const id = running?.id ?? null
    if (prevRunning.current != null && prevRunning.current !== id) {
      for (const k of ['files', 'file', 'facets', 'stats', 'suggest', 'tree', 'timeline', 'dups', 'folders', 'roots']) {
        qc.invalidateQueries({ queryKey: [k] })
      }
    }
    prevRunning.current = id
  }, [running?.id, qc])
  const roots = s?.roots ?? []
  const offline = roots.filter((r) => !truthy(r.online)).length

  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-sidebar px-3 text-2xs text-subtle">
      <div className="flex items-center gap-1.5">
        <span
          className={cn('size-1.5 rounded-full', stats.error ? 'bg-danger' : 'bg-success')}
          data-tip={stats.error ? 'Engine not responding' : 'Engine connected (local only)'}
        />
        {s ? (
          <span className="tabular">
            <span className="text-muted">{fmtNum(s.files)}</span> files · {s.size || fmtBytes(s.size_bytes)}
          </span>
        ) : (
          <span>{stats.error ? 'Engine not responding' : 'Connecting…'}</span>
        )}
      </div>
      {roots.length > 0 && (
        <button onClick={() => go('settings', 'folders')} className="flex items-center gap-1 hover:text-fg" data-tip="Folders & drives">
          <HardDrive className="size-3" />
          {roots.length} {roots.length === 1 ? 'location' : 'locations'}
          {offline > 0 && <span className="text-warning">· {offline} offline</span>}
        </button>
      )}

      <div className="flex-1" />

      {running ? (
        <div className="flex items-center gap-2 animate-fade-in">
          <span className="text-muted">{jobLabel(running)}</span>
          {running.step && <span className="max-w-60 truncate">{running.step}</span>}
          <ProgressBar
            className="h-1 w-28"
            value={pct(running.done, running.total)}
            indeterminate={!running.total}
          />
          {running.total > 0 && (
            <span className="tabular">
              {fmtNum(running.done)} / {fmtNum(running.total)}
            </span>
          )}
          {queued > 0 && <span>+{queued} queued</span>}
          <button
            onClick={() => cancel.mutate(running.id)}
            data-tip="Cancel"
            aria-label="Cancel job"
            className="inline-flex size-4 items-center justify-center rounded-xs hover:bg-hover hover:text-fg"
          >
            <Square className="size-2.5 fill-current" />
          </button>
        </div>
      ) : lastDone ? (
        <button onClick={() => go('settings', 'indexing')} className="flex items-center gap-1 hover:text-fg">
          {lastDone.state === 'failed' || lastDone.state === 'interrupted' ? <CircleX className="size-3 text-danger" /> : <CircleCheck className="size-3 text-success" />}
          {lastDone.state === 'failed' ? `${jobLabel(lastDone)} failed` : lastDone.state === 'cancelled' ? 'Cancelled' : lastDone.state === 'interrupted' ? 'Interrupted. Run again in Settings' : 'Index up to date'}
        </button>
      ) : null}

      {s && s.ai.total > 0 && s.ai.done < s.ai.total && !running && (
        <span className="tabular" data-tip="Photos understood by on-device AI">
          AI {Math.round(pct(s.ai.done, s.ai.total))}%
        </span>
      )}
      <span className="font-mono text-subtle">v{version}</span>
    </footer>
  )
}
