import { memo, useState } from 'react'
import { Cloud, Copy, HardDriveDownload } from 'lucide-react'
import { thumbUrl, truthy, type TracerFile } from '@/lib/api'
import { kindStyle } from '@/lib/kinds'
import { cn } from '@/lib/cn'

/** Tasteful file-type tile used when there is no thumbnail. */
export function TypeTile({ kind, ext, className, compact }: { kind: string; ext: string; className?: string; compact?: boolean }) {
  const { icon: Icon, color } = kindStyle(kind)
  const e = (ext || '').replace(/^\./, '').toUpperCase().slice(0, 5)
  return (
    <div
      className={cn('flex size-full flex-col items-center justify-center gap-2 overflow-hidden', className)}
      style={{
        background: `radial-gradient(120% 90% at 50% 0%, color-mix(in oklab, ${color} 16%, var(--surface-2)), var(--surface-2))`,
      }}
    >
      <Icon className={cn(compact ? 'size-5' : 'size-[30%] max-h-12 max-w-12 min-h-5 min-w-5')} style={{ color }} strokeWidth={1.5} />
      {e && !compact && (
        <span
          className="rounded-xs px-1.5 py-px font-mono text-2xs font-semibold tracking-wider"
          style={{ color, background: `color-mix(in oklab, ${color} 14%, transparent)` }}
        >
          {e}
        </span>
      )}
    </div>
  )
}

/** Lazy thumbnail with fade-in and a graceful type-tile fallback (404 → icon). */
interface ThumbProps {
  file: Pick<TracerFile, 'id' | 'kind' | 'ext' | 'has_thumb'>
  className?: string
  fit?: 'cover' | 'contain'
  compact?: boolean
}

export const FileThumb = memo(function FileThumb(props: ThumbProps) {
  return <ThumbInner key={props.file.id} {...props} />
})

function ThumbInner({ file, className, fit = 'cover', compact }: ThumbProps) {
  const [state, setState] = useState<'loading' | 'ok' | 'err'>('loading')
  const want = truthy(file.has_thumb)
  if (!want || state === 'err') return <TypeTile kind={file.kind} ext={file.ext} className={className} compact={compact} />
  return (
    <div className={cn('relative size-full overflow-hidden bg-surface-2', className)}>
      {state === 'loading' && <div className="skeleton absolute inset-0 rounded-none" />}
      <img
        src={thumbUrl(file.id)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setState('ok')}
        onError={() => setState('err')}
        className={cn(
          'size-full transition-opacity duration-300',
          fit === 'cover' ? 'object-cover' : 'object-contain',
          fit === 'cover' && file.kind !== 'Photos' && file.kind !== 'Videos' && 'object-top', // pages: show the title, not the middle
          state === 'ok' ? 'opacity-100' : 'opacity-0',
        )}
      />
    </div>
  )
}

export function FileBadges({ file, className }: { file: Pick<TracerFile, 'dup' | 'cloud' | 'online'>; className?: string }) {
  const copies = file.dup > 0
  const cloud = truthy(file.cloud)
  const offline = file.online !== undefined && !truthy(file.online)
  if (!copies && !cloud && !offline) return null
  return (
    <div className={cn('flex items-center gap-1', className)}>
      {copies && (
        <span data-tip="Has copies elsewhere" className="inline-flex h-5 items-center gap-1 rounded-sm bg-black/55 px-1.5 text-2xs font-medium text-white backdrop-blur-md">
          <Copy className="size-3" /> copies
        </span>
      )}
      {cloud && (
        <span data-tip="Cloud only (OneDrive placeholder, not downloaded)" className="inline-flex h-5 items-center gap-1 rounded-sm bg-black/55 px-1.5 text-2xs font-medium text-white backdrop-blur-md">
          <Cloud className="size-3" /> cloud
        </span>
      )}
      {offline && (
        <span data-tip="Drive is not connected" className="inline-flex h-5 items-center gap-1 rounded-sm bg-black/55 px-1.5 text-2xs font-medium text-white backdrop-blur-md">
          <HardDriveDownload className="size-3" /> offline
        </span>
      )}
    </div>
  )
}
