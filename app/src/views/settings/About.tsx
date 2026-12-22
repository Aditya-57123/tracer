import { useQuery } from '@tanstack/react-query'
import { Cloud, EyeOff, HardDrive, KeyRound, Lock, ShieldCheck, type LucideIcon } from 'lucide-react'
import { api, isTauri, type Health } from '@/lib/api'
import { fmtBytes, fmtNum } from '@/lib/format'
import { useSettings, useStats } from '@/lib/queries'
import { Logo } from '@/shell/Sidebar'
import { Card, Skeleton } from '@/components/ui'
import { PageHeader, Row, Section } from './shared'

const PRIVACY: { icon: LucideIcon; title: string; desc: string }[] = [
  { icon: ShieldCheck, title: 'Nothing leaves this computer', desc: 'No accounts, no telemetry, no cloud. The engine only listens on 127.0.0.1.' },
  { icon: EyeOff, title: 'Read-only on your files', desc: 'Tracer never moves, renames or deletes files. Tags and areas live only in its index.' },
  { icon: KeyRound, title: 'Secrets stay secret', desc: 'Key and password files are listed by name only; their contents are never read or shown.' },
  { icon: Cloud, title: 'Cloud placeholders untouched', desc: 'OneDrive files that are online-only are never opened, so nothing gets downloaded.' },
  { icon: Lock, title: 'AI runs locally', desc: 'Photo understanding and OCR use models stored on this computer.' },
]

function pickDataDir(s: Record<string, unknown> | undefined): string | null {
  if (!s) return null
  for (const k of ['data_dir', 'data_location', 'data_path', 'datadir']) if (typeof s[k] === 'string' && s[k]) return s[k] as string
  return null
}

export function About() {
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get<Health>('/api/health'), staleTime: Infinity })
  const settings = useSettings()
  const stats = useStats()
  const dataDir = pickDataDir(settings.data) ?? '%LOCALAPPDATA%\\Tracer'
  const modelsDir = typeof settings.data?.models_dir === 'string' ? (settings.data.models_dir as string) : null

  return (
    <>
      <PageHeader title="About" />

      <Card className="relative mb-10 overflow-hidden p-6">
        <div className="pointer-events-none absolute -top-16 -right-10 size-56 rounded-full bg-accent-soft blur-3xl" />
        <div className="relative flex items-center gap-5">
          <Logo size={56} />
          <div>
            <div className="text-2xl font-semibold tracking-tight text-fg">Tracer</div>
            <div className="mt-0.5 text-sm text-muted">Every photo, video and document on your drives, in one calm place.</div>
            <div className="mt-2 flex items-center gap-3 text-xs text-subtle">
              {health.isLoading ? <Skeleton className="h-3 w-24" /> : <span className="font-mono">engine v{health.data?.version ?? '?'}</span>}
              <span>·</span>
              <span>{isTauri ? 'Desktop app' : 'Browser (development)'}</span>
              {stats.data && (
                <>
                  <span>·</span>
                  <span className="tabular">
                    {fmtNum(stats.data.files)} files · {stats.data.size || fmtBytes(stats.data.size_bytes)}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
      </Card>

      <Section title="Data location" desc="The index, thumbnails and your settings. Deleting it resets Tracer; your files are never affected.">
        <Card>
          <Row title="Index & thumbnails" icon={<HardDrive className="size-4.5 shrink-0 text-subtle" />}>
            <code data-selectable className="max-w-[60%] truncate rounded-sm bg-surface-2 px-2 py-1 font-mono text-xs text-muted">
              {dataDir}
            </code>
          </Row>
          {modelsDir && (
            <Row title="AI models" icon={<Lock className="size-4.5 shrink-0 text-subtle" />}>
              <code data-selectable className="max-w-[60%] truncate rounded-sm bg-surface-2 px-2 py-1 font-mono text-xs text-muted">
                {modelsDir}
              </code>
            </Row>
          )}
        </Card>
      </Section>

      <Section title="Privacy">
        <div className="grid gap-3 sm:grid-cols-2">
          {PRIVACY.map((p) => (
            <Card key={p.title} className="flex gap-3 p-4">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-softer">
                <p.icon className="size-4 text-accent-text" />
              </div>
              <div>
                <div className="text-sm font-medium text-fg">{p.title}</div>
                <div className="mt-0.5 text-xs leading-relaxed text-subtle">{p.desc}</div>
              </div>
            </Card>
          ))}
        </div>
      </Section>
    </>
  )
}
