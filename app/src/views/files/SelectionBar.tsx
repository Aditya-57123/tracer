import { useRef, useState } from 'react'
import { useElementSize } from '@/lib/hooks'
import { ExternalLink, FolderSearch, Layers, Tag, TagsIcon, X } from 'lucide-react'
import type { TracerFile } from '@/lib/api'
import { fmtNum } from '@/lib/format'
import { openFile, useAreaMutation, useTagMutation } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { useUI } from '@/store/ui'
import { Popover } from '@/components/Popover'
import { AreaPicker, TagInput } from '@/components/Pickers'
import { Button, IconButton } from '@/components/ui'

export function SelectionBar({ ids, files }: { ids: number[]; files: TracerFile[] }) {
  const clear = useUI((s) => s.clearSelection)
  const openViewer = useUI((s) => s.openViewer)
  const tags = useTagMutation()
  const area = useAreaMutation()
  const [open, setOpen] = useState<'add' | 'remove' | 'area' | null>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const remRef = useRef<HTMLButtonElement>(null)
  const areaRef = useRef<HTMLButtonElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(wrap)
  const compact = width > 0 && width < 760
  // compact: icon-only buttons, the label moves into the tooltip (and stays the accessible name)
  const label = (t: string) => (compact ? <span className="sr-only">{t}</span> : t)
  const tip = (t: string) => (compact ? t : undefined)

  const n = ids.length
  if (!n && open) setOpen(null)
  const present = [...new Set(files.flatMap((f) => f.tags?.map((t) => t.t) ?? []))].sort()

  return (
    <div ref={wrap} className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center px-3">
      {n > 0 && (
      <div role="toolbar" aria-label="Selected files" className="pointer-events-auto flex max-w-full items-center gap-1 rounded-xl bg-elevated p-1.5 pl-3 shadow-xl animate-slide-up">
        <span className="tabular mr-2 text-sm font-medium whitespace-nowrap text-fg">{fmtNum(n)} selected</span>
        <div className="mx-1 h-5 w-px bg-line" />
        <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => openViewer(ids[0], ids)} tip={tip('Open')}>
          {label('Open')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={FolderSearch}
          onClick={() => openFile(ids[0], 'reveal')}
          tip={n > 1 ? 'Show the first selected file in Explorer' : tip('Show in Explorer')}
        >
          {label('Reveal')}
        </Button>
        <Button ref={addRef} size="sm" variant="ghost" icon={Tag} onClick={() => setOpen(open === 'add' ? null : 'add')} tip={tip('Add tag')} aria-expanded={open === 'add'}>
          {label('Add tag')}
        </Button>
        <Button
          ref={remRef}
          size="sm"
          variant="ghost"
          icon={TagsIcon}
          disabled={present.length === 0}
          onClick={() => setOpen(open === 'remove' ? null : 'remove')}
          tip={present.length === 0 ? undefined : tip('Remove tag')}
          aria-expanded={open === 'remove'}
        >
          {label('Remove tag')}
        </Button>
        <Button ref={areaRef} size="sm" variant="ghost" icon={Layers} onClick={() => setOpen(open === 'area' ? null : 'area')} tip={tip('Set area')} aria-expanded={open === 'area'}>
          {label('Set area')}
        </Button>
        <div className="mx-1 h-5 w-px bg-line" />
        <IconButton icon={X} label="Clear selection" kbd="Esc" size="sm" onClick={clear} />
      </div>
      )}

      <Popover anchor={addRef} open={open === 'add'} onClose={() => setOpen(null)} side="top" className="w-72 p-2.5">
        <TagInput
          autoFocus
          placeholder={`Tag ${n} file${n === 1 ? '' : 's'}…`}
          onAdd={(t) =>
            tags.mutate(
              { ids, add: [t] },
              {
                onSuccess: () => {
                  // only files that didn't already have the tag lose it on undo
                  const had = new Set(files.filter((f) => f.tags?.some((x) => x.t === t)).map((f) => f.id))
                  const added = ids.filter((id) => !had.has(id))
                  toast.undoable(`Tagged ${fmtNum(n)} file${n === 1 ? '' : 's'}`, `“${t}”`, () =>
                    tags.mutate({ ids: added, remove: [t] }, { onSuccess: () => toast.info('Tag removed again') }),
                  )
                },
              },
            )
          }
        />
        <p className="mt-2 text-2xs text-subtle">Tags live only in Tracer’s index; your files are never changed.</p>
      </Popover>

      <Popover anchor={remRef} open={open === 'remove'} onClose={() => setOpen(null)} side="top" className="w-64 p-2">
        <div className="mb-1.5 px-1 text-2xs font-semibold tracking-wide text-subtle uppercase">Remove from selection</div>
        <div className="flex max-h-56 flex-wrap gap-1 overflow-y-auto">
          {present.map((t) => (
            <button
              key={t}
              onClick={() => {
                const had = files.filter((f) => f.tags?.some((x) => x.t === t)).map((f) => f.id)
                tags.mutate(
                  { ids, remove: [t] },
                  { onSuccess: () => toast.undoable(`Removed “${t}”`, undefined, () => tags.mutate({ ids: had, add: [t] })) },
                )
              }}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-surface-2 px-2 text-xs text-fg hover:bg-danger/15 hover:text-danger"
            >
              {t}
              <X className="size-3" />
            </button>
          ))}
        </div>
      </Popover>

      <Popover anchor={areaRef} open={open === 'area'} onClose={() => setOpen(null)} side="top" className="p-0">
        <AreaPicker
          busy={area.isPending}
          onCancel={() => setOpen(null)}
          onApply={(a, p) =>
            area.mutate(
              { ids, area: a, project: p },
              {
                onSuccess: () => {
                  setOpen(null)
                  // remember where each file was, so Undo can put them back group by group
                  const before = new Map<string, number[]>()
                  for (const f of files) {
                    const k = JSON.stringify([f.area ?? 'Unsorted', f.project ?? null])
                    before.set(k, [...(before.get(k) ?? []), f.id])
                  }
                  toast.undoable(`Moved ${fmtNum(n)} file${n === 1 ? '' : 's'} to ${a}${p ? ` › ${p}` : ''}`, 'Only the index changes; files stay where they are.', () => {
                    for (const [k, groupIds] of before) {
                      const [ba, bp] = JSON.parse(k) as [string, string | null]
                      area.mutate({ ids: groupIds, area: ba, project: bp })
                    }
                    toast.info('Moved back')
                  })
                },
              },
            )
          }
        />
      </Popover>
    </div>
  )
}
