import { useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft, ArrowRight, Brain, Check, FileText, FolderPlus, House, LoaderCircle, Lock, Search, ShieldCheck, Sparkles, type LucideIcon,
} from 'lucide-react'
import { isTauri } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fmtBytes, fmtNum, pct } from '@/lib/format'
import { useAddRoot, useDrives, useJobs, useRoots, useSaveSettings, useStartJob, useStats } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { Logo } from '@/shell/Sidebar'
import { jobLabel } from '@/lib/jobs'
import { Button, Checkbox, ProgressBar, Skeleton } from '@/components/ui'
import { normPath, rootIcon } from '@/lib/locations'
import { pickFolder } from '@/lib/pickFolder'

type Step = 'welcome' | 'folders' | 'indexing'
const STEPS: { id: Step; label: string }[] = [
  { id: 'welcome', label: 'Welcome' },
  { id: 'folders', label: 'Choose folders' },
  { id: 'indexing', label: 'Indexing' },
]

interface Candidate {
  path: string
  label: string
  kind: string
  detail?: string
  icon?: LucideIcon
  checked: boolean
}

function StepDots({ step }: { step: Step }) {
  const idx = STEPS.findIndex((s) => s.id === step)
  return (
    <div className="flex items-center gap-2">
      {STEPS.map((s, i) => (
        <div key={s.id} className="flex items-center gap-2">
          <div
            className={cn(
              'flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-all duration-200',
              i === idx ? 'bg-accent-soft text-accent-text' : i < idx ? 'text-muted' : 'text-subtle',
            )}
          >
            <span
              className={cn(
                'flex size-4 items-center justify-center rounded-full text-2xs font-semibold',
                i <= idx ? 'bg-accent-solid text-accent-solid-fg' : 'bg-surface-3 text-subtle',
              )}
            >
              {i < idx ? <Check className="size-2.5" strokeWidth={3.5} /> : i + 1}
            </span>
            {s.label}
          </div>
          {i < STEPS.length - 1 && <div className={cn('h-px w-6', i < idx ? 'bg-accent-line' : 'bg-line')} />}
        </div>
      ))}
    </div>
  )
}

const FEATURES: { icon: LucideIcon; title: string; desc: string }[] = [
  { icon: Search, title: 'Find anything instantly', desc: 'By name, folder, or the words inside documents.' },
  { icon: Brain, title: 'Search photos by meaning', desc: '“Birthday cake”, “receipts”, “mountains at dusk”.' },
  { icon: Sparkles, title: 'Sorted for you', desc: 'Areas, projects, timeline and duplicates.' },
  { icon: ShieldCheck, title: 'Completely private', desc: 'Everything stays on this computer. Always.' },
]

function Welcome({ onNext, onSkip }: { onNext: () => void; onSkip: () => void }) {
  return (
    <div className="flex flex-col items-center text-center animate-slide-up">
      <div className="relative mb-7">
        <div className="absolute inset-0 -m-10 rounded-full bg-accent-soft blur-3xl" />
        <div className="relative drop-shadow-xl">
          <Logo size={84} />
        </div>
      </div>
      <h1 className="text-3xl font-semibold tracking-tight text-fg">Welcome to Tracer</h1>
      <p className="mt-2 max-w-md text-md text-muted">
        One calm place for every photo, video and document across your laptop and drives.
      </p>
      <div className="mt-9 grid w-full max-w-xl grid-cols-2 gap-3 text-left">
        {FEATURES.map((f, i) => (
          <div
            key={f.title}
            className="flex gap-3 rounded-xl border border-line bg-surface/70 p-3.5 shadow-xs animate-slide-up"
            style={{ animationDelay: `${120 + i * 60}ms` }}
          >
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-softer">
              <f.icon className="size-4 text-accent-text" />
            </div>
            <div>
              <div className="text-sm font-medium text-fg">{f.title}</div>
              <div className="mt-0.5 text-xs text-subtle">{f.desc}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-9 flex items-center gap-3">
        <Button variant="primary" size="lg" iconRight={ArrowRight} onClick={onNext} autoFocus>
          Get started
        </Button>
        <Button variant="ghost" size="lg" onClick={onSkip}>
          Skip for now
        </Button>
      </div>
    </div>
  )
}

function Folders({ onBack, onStart }: { onBack: () => void; onStart: (c: Candidate[]) => Promise<boolean> }) {
  const drives = useDrives()
  const roots = useRoots()
  const [home, setHome] = useState<string | null>(null)
  const [extra, setExtra] = useState<Candidate[]>([])
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isTauri) return
    import('@tauri-apps/api/path')
      .then((m) => m.homeDir())
      .then((h) => setHome(h.replace(/[\\/]+$/, '')))
      .catch(() => {})
  }, [])

  const existing = useMemo(() => new Set((roots.data ?? []).map((r) => normPath(r.path))), [roots.data])

  const candidates: Candidate[] = useMemo(() => {
    const list: Candidate[] = []
    if (home) list.push({ path: home, label: 'Your user folder', kind: 'folder', detail: 'Documents, Desktop, Pictures, Downloads…', icon: House, checked: true })
    for (const d of drives.data ?? []) {
      const sys = /^c:/i.test(d.path)
      const external = d.kind === 'external' || d.kind === 'removable'
      list.push({
        path: d.path,
        label: d.label || d.path,
        kind: d.kind || 'drive',
        detail: d.total > 0 ? `${fmtBytes(d.total - d.free)} used of ${fmtBytes(d.total)}${sys ? ' · system drive' : external ? ' · external' : ''}` : undefined,
        checked: !sys && !external,
      })
    }
    for (const e of extra) if (!list.some((c) => normPath(c.path) === normPath(e.path))) list.push(e)
    return list
      .filter((c) => !existing.has(normPath(c.path)))
      .map((c) => ({ ...c, checked: overrides[c.path] ?? c.checked }))
  }, [home, drives.data, extra, existing, overrides])

  const selected = candidates.filter((c) => c.checked)
  const already = roots.data ?? []

  const add = async () => {
    const p = await pickFolder('Choose a folder for Tracer to index')
    if (!p) return
    setExtra((x) => [...x, { path: p, label: p.split(/[\\/]/).filter(Boolean).pop() || p, kind: 'folder', detail: p, checked: true }])
    setOverrides((o) => ({ ...o, [p]: true }))
  }

  return (
    <div className="flex w-full flex-col animate-slide-up">
      <h1 className="text-2xl font-semibold tracking-tight text-fg">What should Tracer index?</h1>
      <p className="mt-1.5 text-sm text-muted">
        Pick folders and drives. External disks stay searchable even when unplugged. You can change this any time in Settings.
      </p>

      <div className="mt-6 max-h-[40vh] min-h-24 overflow-y-auto rounded-xl border border-line bg-surface shadow-xs">
        {already.map((r) => {
          const Icon = rootIcon(r.kind)
          return (
            <div key={`root-${r.id}`} className="flex items-center gap-3.5 border-b border-line px-4 py-3 opacity-70">
              <Checkbox checked />
              <Icon className="size-4.5 text-subtle" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-fg">{r.label || r.path}</div>
                <div className="truncate font-mono text-2xs text-subtle">{r.path}</div>
              </div>
              <span className="text-2xs text-subtle">already added</span>
            </div>
          )
        })}
        {drives.isLoading && !home && (
          <div className="space-y-3 p-4">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        )}
        {candidates.map((c) => {
          const Icon = c.icon ?? rootIcon(c.kind)
          return (
            <button
              key={c.path}
              onClick={() => setOverrides((o) => ({ ...o, [c.path]: !c.checked }))}
              aria-pressed={c.checked}
              className={cn(
                'flex w-full items-center gap-3.5 border-b border-line px-4 py-3 text-left transition-colors duration-100 last:border-b-0',
                c.checked ? 'bg-accent-softer/60' : 'hover:bg-hover',
              )}
            >
              <Checkbox checked={c.checked} />
              <div className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', c.checked ? 'bg-accent-soft text-accent-text' : 'bg-surface-2 text-subtle')}>
                <Icon className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-fg">{c.label}</span>
                  {c.label !== c.path && <span className="truncate font-mono text-2xs text-subtle">{c.path}</span>}
                </div>
                {c.detail && <div className="mt-0.5 truncate text-xs text-subtle">{c.detail}</div>}
              </div>
            </button>
          )
        })}
        {!drives.isLoading && candidates.length === 0 && already.length === 0 && (
          <div className="p-6 text-center text-sm text-subtle">No drives detected. Add a folder below.</div>
        )}
        <button
          onClick={add}
          className="flex w-full items-center gap-3.5 px-4 py-3 text-left text-sm font-medium text-accent-text transition-colors hover:bg-hover"
        >
          <span className="size-4" />
          <div className="flex size-8 items-center justify-center rounded-lg border border-dashed border-accent-line">
            <FolderPlus className="size-4" />
          </div>
          Add another folder…
        </button>
      </div>

      <div className="mt-3 flex items-center gap-2 text-xs text-subtle">
        <Lock className="size-3.5" /> Tracer only reads. It never moves, renames or deletes your files.
      </div>

      <div className="mt-8 flex items-center gap-3">
        <Button variant="ghost" icon={ArrowLeft} onClick={onBack}>
          Back
        </Button>
        <div className="flex-1" />
        <span className="text-xs text-subtle">
          {selected.length} {selected.length === 1 ? 'location' : 'locations'} selected
        </span>
        <Button
          variant="primary"
          size="lg"
          iconRight={ArrowRight}
          loading={busy}
          disabled={selected.length === 0 && already.length === 0}
          onClick={async () => {
            setBusy(true)
            const ok = await onStart(selected)
            if (!ok) setBusy(false)
          }}
        >
          Start indexing
        </Button>
      </div>
    </div>
  )
}

// Same order as the engine's "all" job: scan -> text -> ai -> ocr (steps like "Scanning D:", "Reading documents").
const PHASES: { label: string; match: RegExp; key: 'docs' | 'ocr' | 'ai' | null }[] = [
  { label: 'Find files', match: /^scan|scanning|duplicates/i, key: null },
  { label: 'Read documents', match: /^text$|documents/i, key: 'docs' },
  { label: 'Understand photos', match: /^ai$|photos/i, key: 'ai' },
  { label: 'Read text in images', match: /^ocr$|in images/i, key: 'ocr' },
]
const phaseIndex = (step: string | null | undefined) => {
  if (!step) return 0
  const i = PHASES.findIndex((p) => p.match.test(step))
  return i < 0 ? 0 : i
}

function Indexing({ jobId, onFinish }: { jobId: number | string | null; onFinish: () => void }) {
  const jobs = useJobs()
  const stats = useStats()
  // a short grace period before "no job at all" counts as finished (the job may not be listed yet)
  const [grace, setGrace] = useState(true)
  useEffect(() => {
    const t = setTimeout(() => setGrace(false), 4000)
    return () => clearTimeout(t)
  }, [])
  const list = jobs.data ?? []
  const job = jobId != null ? list.find((j) => String(j.id) === String(jobId)) : undefined
  const active = list.find((j) => j.state === 'running') ?? list.find((j) => j.state === 'queued')
  const shown = job && (job.state === 'running' || job.state === 'queued') ? job : (active ?? job)
  const finished =
    (job && ['done', 'failed', 'cancelled', 'interrupted'].includes(job.state)) ||
    (!job && !active && !grace && jobs.isFetched)
  const s = stats.data

  const metrics: { icon: LucideIcon; label: string; value: string }[] = [
    { icon: FileText, label: 'Files found', value: fmtNum(s?.files ?? 0) },
    { icon: Search, label: 'Documents read', value: s ? `${fmtNum(s.docs.done)}` : '0' },
    { icon: Brain, label: 'Photos understood', value: s ? `${fmtNum(s.ai.done)}` : '0' },
  ]

  return (
    <div className="flex w-full flex-col items-center text-center animate-slide-up">
      <div className="relative mb-6 flex size-20 items-center justify-center">
        <div className={cn('absolute inset-0 rounded-full bg-accent-soft', !finished && 'animate-ping [animation-duration:2.4s]')} />
        <div className="relative flex size-16 items-center justify-center rounded-2xl border border-line bg-surface shadow-md">
          {finished ? <Check className="size-7 text-success" strokeWidth={2.5} /> : <Sparkles className="size-7 text-accent-text" />}
        </div>
      </div>
      <h1 className="text-2xl font-semibold tracking-tight text-fg">{finished ? 'You’re all set' : 'Building your tracer…'}</h1>
      <p className="mt-1.5 max-w-md text-sm text-muted">
        {finished
          ? 'Your index is ready. Tracer keeps it up to date in the background.'
          : 'You can start exploring right away; results fill in as indexing continues.'}
      </p>

      <div className="mt-8 grid w-full grid-cols-3 gap-3">
        {metrics.map((m) => (
          <div key={m.label} className="rounded-xl border border-line bg-surface p-4 text-left shadow-xs">
            <m.icon className="size-4 text-subtle" />
            <div className="tabular mt-3 text-xl font-semibold tracking-tight text-fg">{m.value}</div>
            <div className="text-xs text-subtle">{m.label}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 w-full rounded-xl border border-line bg-surface p-4 text-left shadow-xs">
        {shown && !finished && (
          <div className="mb-3.5">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-medium text-fg">{jobLabel(shown)}</span>
              <span className="tabular text-xs text-subtle">
                {shown.total ? `${fmtNum(shown.done)} / ${fmtNum(shown.total)}` : shown.state === 'queued' ? 'Waiting…' : 'Working…'}
              </span>
            </div>
            <ProgressBar className="mt-2.5" value={pct(shown.done, shown.total)} indeterminate={!shown.total} />
          </div>
        )}
        <ol className="grid grid-cols-2 gap-x-4 gap-y-2">
          {PHASES.map((ph, i) => {
            const cur = finished ? PHASES.length : phaseIndex(shown?.step)
            const state = i < cur ? 'done' : i === cur ? 'now' : 'todo'
            const p = ph.key ? s?.[ph.key] : null
            return (
              <li key={ph.label} className="flex items-center gap-2 text-xs">
                {state === 'done' ? (
                  <Check className="size-3.5 shrink-0 text-success" strokeWidth={3} />
                ) : state === 'now' ? (
                  <LoaderCircle className="size-3.5 shrink-0 animate-spin text-accent-text" />
                ) : (
                  <span className="mx-1 size-1.5 shrink-0 rounded-full bg-surface-3" />
                )}
                <span className={cn('flex-1', state === 'todo' ? 'text-subtle' : 'text-fg')}>{ph.label}</span>
                {p && p.total > 0 && (
                  <span className="tabular text-subtle">
                    {fmtNum(p.done)}/{fmtNum(p.total)}
                  </span>
                )}
              </li>
            )
          })}
        </ol>
      </div>
      {job?.state === 'failed' && <div className="mt-4 text-sm text-danger">Indexing stopped with an error. You can retry from Settings → Indexing.</div>}

      <div className="mt-9">
        <Button variant={finished ? 'primary' : 'secondary'} size="lg" iconRight={ArrowRight} onClick={onFinish}>
          {finished ? 'Open Tracer' : 'Continue in the background'}
        </Button>
      </div>
    </div>
  )
}

export default function FirstRun({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>('welcome')
  const [jobId, setJobId] = useState<number | string | null>(null)
  const addRoot = useAddRoot()
  const startJob = useStartJob()
  const roots = useRoots()
  const save = useSaveSettings()

  /** Adds the chosen locations and starts indexing. Returns false (stay on this step) if nothing could be added. */
  const start = async (selected: Candidate[]): Promise<boolean> => {
    let added = 0
    for (const c of selected) {
      try {
        await addRoot.mutateAsync({ path: c.path, kind: c.kind, label: c.label !== c.path ? c.label : undefined })
        added++
      } catch (e) {
        toast.error(`Could not add ${c.label}`, e)
      }
    }
    if (selected.length > 0 && added === 0 && (roots.data?.length ?? 0) === 0) return false
    try {
      const res = await startJob.mutateAsync({ type: 'all' })
      setJobId(res?.job_id ?? null)
    } catch {
      /* toast already shown */
    }
    setStep('indexing')
    return true
  }

  const finish = () => save.mutate({ first_run_done: true }, { onSettled: onDone })

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-bg">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(60% 50% at 50% 0%, var(--accent-softer), transparent 70%), radial-gradient(40% 40% at 90% 100%, color-mix(in oklab, var(--accent) 6%, transparent), transparent 70%)',
        }}
      />
      <header className="relative flex h-14 shrink-0 items-center justify-between px-6" data-tauri-drag-region>
        <div className="flex items-center gap-2.5">
          <Logo size={22} />
          <span className="text-sm font-semibold text-fg">Tracer</span>
        </div>
        <StepDots step={step} />
        <div className="w-24 text-right">
          {step !== 'indexing' && (
            <button onClick={onDone} className="text-xs font-medium text-subtle hover:text-fg">
              Skip for now
            </button>
          )}
        </div>
      </header>
      {/* m-auto (not items-center) so tall steps scroll instead of being cut off at the top on small windows */}
      <main className="relative flex min-h-0 flex-1 overflow-y-auto px-6 py-8">
        <div key={step} className="m-auto flex w-full max-w-[640px] justify-center">
          {step === 'welcome' && <Welcome onNext={() => setStep('folders')} onSkip={onDone} />}
          {step === 'folders' && <Folders onBack={() => setStep('welcome')} onStart={start} />}
          {step === 'indexing' && <Indexing jobId={jobId} onFinish={finish} />}
        </div>
      </main>
    </div>
  )
}
