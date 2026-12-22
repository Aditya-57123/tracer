import { Braces, Cpu, HardDrive, Info, Palette, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useUI } from '@/store/ui'
import { Appearance } from './Appearance'
import { FoldersSettings } from './FoldersSettings'
import { Indexing } from './Indexing'
import { Rules } from './Rules'
import { About } from './About'

const TABS: { id: string; label: string; icon: LucideIcon; desc: string }[] = [
  { id: 'appearance', label: 'Appearance', icon: Palette, desc: 'Theme, accent, density' },
  { id: 'folders', label: 'Folders & drives', icon: HardDrive, desc: 'What Tracer indexes' },
  { id: 'indexing', label: 'Indexing', icon: Cpu, desc: 'AI, OCR and jobs' },
  { id: 'rules', label: 'Rules', icon: Braces, desc: 'Areas and projects' },
  { id: 'about', label: 'About', icon: Info, desc: 'Version and privacy' },
]

export default function SettingsView() {
  const sub = useUI((s) => s.sub)
  const go = useUI((s) => s.go)
  const tab = TABS.some((t) => t.id === sub) ? sub : 'appearance'

  return (
    <div className="flex h-full">
      <nav className="w-56 shrink-0 border-r border-line px-3 py-6" aria-label="Settings sections">
        <div className="mb-2 px-2.5 text-2xs font-semibold tracking-wide text-subtle uppercase">Settings</div>
        <div className="flex flex-col gap-0.5">
          {TABS.map((t) => {
            const active = t.id === tab
            return (
              <button
                key={t.id}
                onClick={() => go('settings', t.id)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'group flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors duration-150',
                  active ? 'bg-active' : 'hover:bg-hover',
                )}
              >
                <t.icon className={cn('size-4 shrink-0', active ? 'text-accent-text' : 'text-subtle group-hover:text-muted')} />
                <div className="min-w-0">
                  <div className={cn('text-sm font-medium', active ? 'text-fg' : 'text-muted group-hover:text-fg')}>{t.label}</div>
                  <div className={cn('truncate text-2xs', active ? 'text-muted' : 'text-subtle')}>{t.desc}</div>
                </div>
              </button>
            )
          })}
        </div>
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div key={tab} className="mx-auto max-w-[760px] animate-fade-in" style={{ padding: 'calc(var(--view-pad) + 4px) var(--view-pad)' }}>
          {tab === 'appearance' && <Appearance />}
          {tab === 'folders' && <FoldersSettings />}
          {tab === 'indexing' && <Indexing />}
          {tab === 'rules' && <Rules />}
          {tab === 'about' && <About />}
        </div>
      </div>
    </div>
  )
}
