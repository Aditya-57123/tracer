import { useMemo, useState } from 'react'
import { Check, Plus, Search, Tag as TagIcon } from 'lucide-react'
import { areaColor, KNOWN_AREAS } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { useFacets, useStats } from '@/lib/queries'
import { Button } from './ui'

/** Pick an area (existing or new) and optional project. */
export function AreaPicker({
  initialArea, initialProject, onApply, onCancel, busy,
}: {
  initialArea?: string | null
  initialProject?: string | null
  onApply: (area: string, project: string | null) => void
  onCancel: () => void
  busy?: boolean
}) {
  const stats = useStats()
  const [area, setArea] = useState(initialArea ?? '')
  const [project, setProject] = useState(initialProject ?? '')
  const [find, setFind] = useState('')
  const projects = useFacets(area ? `area=${encodeURIComponent(area)}` : '')

  const areas = useMemo(() => {
    const names = new Set<string>()
    for (const a of stats.data?.areas ?? []) names.add(String(a.v))
    for (const a of KNOWN_AREAS) names.add(a)
    const f = find.trim().toLowerCase()
    return [...names].filter((n) => !f || n.toLowerCase().includes(f))
  }, [stats.data, find])

  const projectOptions = (projects.data?.project ?? []).map((p) => String(p.v)).filter(Boolean).slice(0, 8)
  const canCreate = find.trim() && !areas.some((a) => a.toLowerCase() === find.trim().toLowerCase())

  return (
    <div className="w-72 p-1.5">
      <div className="mb-1 flex h-8 items-center gap-2 rounded-md bg-surface-2 px-2">
        <Search className="size-3.5 text-subtle" />
        <input
          autoFocus
          value={find}
          onChange={(e) => setFind(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canCreate) setArea(find.trim())
          }}
          placeholder="Find or create an area…"
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-subtle"
        />
      </div>
      <div className="max-h-52 overflow-y-auto">
        {canCreate && (
          <button
            onClick={() => setArea(find.trim())}
            className="flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm text-accent-text hover:bg-hover"
          >
            <Plus className="size-3.5" /> Create “{find.trim()}”
          </button>
        )}
        {areas.map((a) => (
          <button
            key={a}
            onClick={() => setArea(a)}
            className={cn('flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-hover', area === a && 'bg-active')}
          >
            <span className="size-2 shrink-0 rounded-full" style={{ background: areaColor(a) }} />
            <span className="flex-1 truncate">{a}</span>
            {area === a && <Check className="size-3.5 text-accent-text" />}
          </button>
        ))}
      </div>
      <div className="mt-1.5 border-t border-line px-1 pt-2.5">
        <label className="mb-1 block text-2xs font-semibold tracking-wide text-subtle uppercase">Project (optional)</label>
        <input
          value={project}
          onChange={(e) => setProject(e.target.value)}
          placeholder="e.g. Website redesign"
          className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm outline-none focus:border-accent-line"
          onKeyDown={(e) => e.key === 'Enter' && area && onApply(area, project.trim() || null)}
        />
        {projectOptions.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {projectOptions.map((p) => (
              <button
                key={p}
                onClick={() => setProject(p)}
                className={cn(
                  'h-5.5 max-w-full truncate rounded-sm px-1.5 text-2xs font-medium',
                  project === p ? 'bg-accent-soft text-accent-text' : 'bg-surface-2 text-muted hover:text-fg',
                )}
              >
                {p}
              </button>
            ))}
          </div>
        )}
        <div className="mt-3 flex justify-end gap-1.5 pb-1">
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" disabled={!area} loading={busy} onClick={() => onApply(area, project.trim() || null)}>
            Apply
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Type a tag (with suggestions from the index). */
export function TagInput({
  onAdd, placeholder = 'Add a tag…', exclude = [], autoFocus,
}: {
  onAdd: (tag: string) => void
  placeholder?: string
  exclude?: string[]
  autoFocus?: boolean
}) {
  const [v, setV] = useState('')
  const facets = useFacets('')
  const sugg = useMemo(() => {
    const f = v.trim().toLowerCase()
    return (facets.data?.tag ?? [])
      .map((t) => String(t.v))
      .filter((t) => !exclude.includes(t) && (!f || t.toLowerCase().includes(f)))
      .slice(0, 6)
  }, [facets.data, v, exclude])
  const submit = (t: string) => {
    const tag = t.trim()
    if (!tag) return
    onAdd(tag)
    setV('')
  }
  return (
    <div>
      <div className="flex h-8 items-center gap-2 rounded-md border border-line bg-surface px-2 focus-within:border-accent-line">
        <TagIcon className="size-3.5 text-subtle" />
        <input
          autoFocus={autoFocus}
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit(v)
          }}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-subtle"
          spellCheck={false}
        />
      </div>
      {sugg.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {sugg.map((t) => (
            <button key={t} onClick={() => submit(t)} className="h-5.5 rounded-sm bg-surface-2 px-1.5 text-2xs font-medium text-muted hover:bg-surface-3 hover:text-fg">
              {t}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
