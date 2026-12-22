import { useRef, useState } from 'react'
import { Check, Pipette, Rows3, Rows4 } from 'lucide-react'
import type { Density, ThemeName } from '@/lib/api'
import { cn } from '@/lib/cn'
import { ACCENTS, THEMES } from '@/lib/theme'
import { DEFAULT_ACCENT, useUI } from '@/store/ui'
import { Card } from '@/components/ui'
import { PageHeader, Section } from './shared'

function ThemePreview({ theme }: { theme: ThemeName }) {
  return (
    <div data-theme={theme} className="pointer-events-none flex h-28 overflow-hidden rounded-lg border border-line bg-bg">
      <div className="flex w-12 flex-col gap-1.5 border-r border-line bg-sidebar p-2">
        <div className="mb-1 size-3 rounded-[4px] bg-accent" />
        <div className="h-1.5 w-full rounded-full bg-active" />
        <div className="h-1.5 w-4/5 rounded-full bg-hover" />
        <div className="h-1.5 w-3/5 rounded-full bg-hover" />
        <div className="h-1.5 w-4/5 rounded-full bg-hover" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-5 items-center border-b border-line px-2">
          <div className="h-2.5 w-2/3 rounded-[3px] border border-line bg-surface" />
        </div>
        <div className="grid flex-1 grid-cols-3 gap-1.5 p-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className={cn('rounded-[4px] border border-line', i === 1 ? 'bg-accent-soft' : 'bg-surface-2')}>
              <div className="m-1 h-1 w-3/5 rounded-full" style={{ background: i === 1 ? 'var(--accent)' : 'var(--fg-faint)' }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

const isHex = (c: string) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)

export function Appearance() {
  const theme = useUI((s) => s.theme)
  const accent = useUI((s) => s.accent)
  const density = useUI((s) => s.density)
  const setTheme = useUI((s) => s.setTheme)
  const setAccent = useUI((s) => s.setAccent)
  const setDensity = useUI((s) => s.setDensity)
  const colorInput = useRef<HTMLInputElement>(null)
  const [hex, setHex] = useState(accent)
  const [prevAccent, setPrevAccent] = useState(accent)
  if (prevAccent !== accent) {
    setPrevAccent(accent)
    setHex(accent)
  }
  const custom = !ACCENTS.some((a) => a.value.toLowerCase() === accent.toLowerCase())

  return (
    <>
      <PageHeader title="Appearance" desc="Make Tracer feel like yours. Changes apply instantly and are remembered." />

      <Section title="Theme">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {THEMES.map((t) => {
            const active = t.id === theme
            return (
              <button
                key={t.id}
                onClick={() => setTheme(t.id)}
                aria-pressed={active}
                className={cn(
                  'group rounded-xl border bg-surface p-2 text-left transition-all duration-150',
                  active ? 'border-accent shadow-[0_0_0_3px_var(--accent-softer)]' : 'border-line hover:border-line-strong hover:shadow-sm',
                )}
              >
                <ThemePreview theme={t.id} />
                <div className="flex items-center gap-2 px-1 pt-2 pb-0.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-fg">{t.name}</div>
                    <div className="text-xs text-subtle">{t.desc}</div>
                  </div>
                  <span
                    className={cn(
                      'flex size-4.5 items-center justify-center rounded-full border transition-colors',
                      active ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong',
                    )}
                  >
                    {active && <Check className="size-3" strokeWidth={3} />}
                  </span>
                </div>
              </button>
            )
          })}
        </div>
      </Section>

      <Section title="Accent colour" desc="Used for selection, focus and highlights.">
        <Card className="p-4">
          <div className="flex flex-wrap items-center gap-2.5">
            {ACCENTS.map((a) => {
              const active = a.value.toLowerCase() === accent.toLowerCase()
              return (
                <button
                  key={a.value}
                  onClick={() => setAccent(a.value)}
                  data-tip={a.name}
                  aria-label={a.name}
                  aria-pressed={active}
                  className={cn(
                    'flex size-8 items-center justify-center rounded-full transition-transform duration-150 hover:scale-110',
                    active && 'ring-2 ring-offset-2 ring-offset-surface',
                  )}
                  style={{ background: a.value, ['--tw-ring-color' as string]: a.value }}
                >
                  {active && <Check className="size-4 text-white drop-shadow" strokeWidth={3} />}
                </button>
              )
            })}
            <div className="mx-1 h-6 w-px bg-line" />
            <button
              onClick={() => colorInput.current?.click()}
              data-tip="Custom colour"
              aria-label="Custom colour"
              className={cn(
                'relative flex size-8 items-center justify-center rounded-full border border-line-strong transition-transform hover:scale-110',
                custom && 'ring-2 ring-accent ring-offset-2 ring-offset-surface',
              )}
              style={{ background: custom ? accent : 'conic-gradient(#f43f5e,#f59e0b,#22a35a,#0ea5e9,#6e62f5,#ec4899,#f43f5e)' }}
            >
              <Pipette className="size-3.5 text-white drop-shadow" />
            </button>
            <input
              ref={colorInput}
              type="color"
              value={isHex(accent) && accent.length === 7 ? accent : DEFAULT_ACCENT}
              onChange={(e) => setAccent(e.target.value)}
              className="sr-only"
              tabIndex={-1}
              aria-hidden
            />
            <label className="ml-auto flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2.5 text-xs text-subtle focus-within:border-accent-line">
              Hex
              <input
                value={hex}
                spellCheck={false}
                onChange={(e) => {
                  const v = e.target.value.trim()
                  setHex(v)
                  const withHash = v.startsWith('#') ? v : `#${v}`
                  if (isHex(withHash)) setAccent(withHash.toLowerCase())
                }}
                className="w-20 bg-transparent font-mono text-xs text-fg uppercase outline-none"
              />
            </label>
          </div>
          <div className="mt-4 flex items-center gap-2 border-t border-line pt-4">
            <span className="inline-flex h-7 items-center rounded-md bg-accent-solid px-3 text-xs font-medium text-accent-solid-fg">Primary</span>
            <span className="inline-flex h-7 items-center rounded-md bg-accent-soft px-3 text-xs font-medium text-accent-text">Selected</span>
            <span className="inline-flex h-7 items-center rounded-md border border-accent-line px-3 text-xs font-medium text-accent-text">Focus</span>
            <span className="text-xs text-subtle">Preview</span>
          </div>
        </Card>
      </Section>

      <Section title="Density" desc="How much fits on screen in grids and lists.">
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              { id: 'comfortable', name: 'Comfortable', desc: 'Larger thumbnails, more breathing room', icon: Rows3 },
              { id: 'compact', name: 'Compact', desc: 'More files per screen', icon: Rows4 },
            ] as { id: Density; name: string; desc: string; icon: typeof Rows3 }[]
          ).map((d) => {
            const active = d.id === density
            return (
              <button
                key={d.id}
                onClick={() => setDensity(d.id)}
                aria-pressed={active}
                className={cn(
                  'flex items-center gap-3 rounded-xl border bg-surface p-4 text-left transition-all duration-150',
                  active ? 'border-accent shadow-[0_0_0_3px_var(--accent-softer)]' : 'border-line hover:border-line-strong',
                )}
              >
                <div className={cn('flex size-9 items-center justify-center rounded-lg', active ? 'bg-accent-soft text-accent-text' : 'bg-surface-2 text-subtle')}>
                  <d.icon className="size-4.5" />
                </div>
                <div>
                  <div className="text-sm font-medium text-fg">{d.name}</div>
                  <div className="text-xs text-subtle">{d.desc}</div>
                </div>
              </button>
            )
          })}
        </div>
      </Section>
    </>
  )
}
