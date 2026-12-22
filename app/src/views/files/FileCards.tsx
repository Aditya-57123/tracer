import { memo, type MouseEvent } from 'react'
import type { TracerFile } from '@/lib/api'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { fmtBytes, fmtDate } from '@/lib/format'
import { kindStyle } from '@/lib/kinds'
import { FileBadges, FileThumb } from '@/components/FileThumb'
import { Checkbox, Skeleton } from '@/components/ui'

export interface CardHandlers {
  onClick: (e: MouseEvent, index: number) => void
  onDoubleClick: (index: number) => void
  onContextMenu: (e: MouseEvent, index: number) => void
  onToggle: (index: number) => void
}

export const CAPTION_H = 46

export const GridCard = memo(function GridCard({
  file, index, selected, focused, imgH, handlers, selecting,
}: {
  file: TracerFile | undefined
  index: number
  selected: boolean
  focused: boolean
  imgH: number
  handlers: CardHandlers
  selecting: boolean
}) {
  if (!file) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="w-full rounded-lg" style={{ height: imgH }} />
        <Skeleton className="h-3 w-3/4" />
        <Skeleton className="h-2.5 w-1/2" />
      </div>
    )
  }
  return (
    <div
      role="gridcell"
      aria-selected={selected}
      data-index={index}
      onClick={(e) => handlers.onClick(e, index)}
      onDoubleClick={() => handlers.onDoubleClick(index)}
      onContextMenu={(e) => handlers.onContextMenu(e, index)}
      className="group flex flex-col"
    >
      <div
        className={cn(
          'relative overflow-hidden rounded-lg border bg-surface-2 transition-[box-shadow,border-color,transform] duration-150',
          selected
            ? 'border-accent shadow-[0_0_0_2px_var(--accent)]'
            : focused
              ? 'border-line-strong shadow-[0_0_0_2px_var(--ring)]'
              : 'border-line group-hover:border-line-strong group-hover:shadow-md',
        )}
        style={{ height: imgH }}
      >
        <FileThumb file={file} />
        <div
          className={cn(
            'pointer-events-none absolute inset-0 bg-gradient-to-b from-black/25 via-transparent to-transparent transition-opacity duration-150',
            selected || selecting ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        />
        <div
          className={cn(
            'absolute top-2 left-2 transition-opacity duration-150',
            selected || selecting ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
          onClick={(e) => {
            e.stopPropagation()
            handlers.onToggle(index)
          }}
        >
          <Checkbox checked={selected} className={cn(!selected && 'border-white/80 bg-black/20')} />
        </div>
        <FileBadges file={file} className="absolute right-2 bottom-2" />
        {file.area && (
          <span
            className="absolute top-2.5 right-2.5 size-2 rounded-full ring-2 ring-black/15"
            style={{ background: areaColor(file.area) }}
            data-tip={[file.area, file.project].filter(Boolean).join(' › ')}
          />
        )}
      </div>
      <div className="px-0.5 pt-2" style={{ height: CAPTION_H }}>
        <div className={cn('truncate text-sm font-medium', selected ? 'text-accent-text' : 'text-fg')} title={file.name}>
          {file.name}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-subtle">
          <span>{fmtDate(file.date)}</span>
          <span className="text-faint" aria-hidden>·</span>
          <span className="tabular">{file.hsize || fmtBytes(file.size)}</span>
        </div>
      </div>
    </div>
  )
})

export const LIST_COLS = 'grid-cols-[minmax(0,1fr)_minmax(0,0.55fr)_110px_84px_minmax(0,0.35fr)]'

export const ListRow = memo(function ListRow({
  file, index, selected, focused, handlers, height,
}: {
  file: TracerFile | undefined
  index: number
  selected: boolean
  focused: boolean
  handlers: CardHandlers
  height: number
}) {
  if (!file) {
    return (
      <div className={cn('grid items-center gap-4 px-3', LIST_COLS)} style={{ height }}>
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-12" />
        <Skeleton className="h-3 w-16" />
      </div>
    )
  }
  const { icon: Icon, color } = kindStyle(file.kind)
  return (
    <div
      role="row"
      aria-selected={selected}
      data-index={index}
      onClick={(e) => handlers.onClick(e, index)}
      onDoubleClick={() => handlers.onDoubleClick(index)}
      onContextMenu={(e) => handlers.onContextMenu(e, index)}
      className={cn(
        'grid items-center gap-4 rounded-md px-3 text-sm transition-colors duration-75',
        LIST_COLS,
        selected ? 'bg-accent-soft' : focused ? 'bg-active' : 'hover:bg-hover',
        focused && 'shadow-[inset_0_0_0_1px_var(--ring)]',
      )}
      style={{ height }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Icon className="size-4 shrink-0" style={{ color }} />
        <span className={cn('truncate', selected ? 'font-medium text-fg' : 'text-fg')} title={file.name}>
          {file.name}
        </span>
        <FileBadges file={file} className="shrink-0 [&>span]:h-4 [&>span]:bg-surface-3 [&>span]:text-muted [&>span]:backdrop-blur-none" />
      </div>
      <div className="flex min-w-0 items-center gap-2 text-muted">
        {file.area && <span className="size-1.5 shrink-0 rounded-full" style={{ background: areaColor(file.area) }} />}
        <span className="truncate">
          {file.area ?? '—'}
          {file.project && <span className="text-subtle"> › {file.project}</span>}
        </span>
      </div>
      <div className="tabular truncate text-muted">{fmtDate(file.date)}</div>
      <div className="tabular truncate text-right text-muted">{file.hsize || fmtBytes(file.size)}</div>
      <div className="truncate text-subtle" title={file.folder ?? ''}>
        {file.source ?? '—'}
      </div>
    </div>
  )
})
