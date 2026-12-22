import { useState } from 'react'
import { FolderPlus, Plus, RefreshCw, Trash } from 'lucide-react'
import { normPath, RootIcon } from '@/lib/locations'
import { truthy, type Drive, type Root } from '@/lib/api'
import { cn } from '@/lib/cn'
import { fmtBytes, fmtNum, fmtRelative, pct } from '@/lib/format'
import { useAddRoot, useDrives, useRemoveRoot, useRoots, useStartJob, useStats } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { Badge, Button, Card, EmptyState, ProgressBar, Skeleton } from '@/components/ui'
import { pickFolder } from '@/lib/pickFolder'
import { PageHeader, Section } from './shared'


function RootRow({ root }: { root: Root }) {
  const start = useStartJob()
  const remove = useRemoveRoot()
  const [confirm, setConfirm] = useState(false)
  const online = truthy(root.online)
  return (
    <div className="group flex items-center gap-3.5 border-b border-line px-4 py-3 last:border-b-0">
      <div className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', online ? 'bg-accent-softer text-accent-text' : 'bg-surface-2 text-subtle')}>
        <RootIcon kind={root.kind} className="size-4.5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-fg">{root.label || root.path}</span>
          {online ? <Badge tone="success">online</Badge> : <Badge tone="warning">offline</Badge>}
          {root.kind && root.kind !== 'folder' && <Badge>{root.kind}</Badge>}
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-xs text-subtle">
          <span className="truncate font-mono text-2xs" data-selectable>
            {root.path}
          </span>
        </div>
      </div>
      <div className="hidden shrink-0 text-right sm:block">
        <div className="tabular text-sm text-fg">{fmtNum(root.files ?? 0)}</div>
        <div className="text-2xs text-subtle">scanned {fmtRelative(root.last_scan)}</div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          icon={RefreshCw}
          disabled={!online}
          loading={start.isPending}
          onClick={() => start.mutate({ type: 'scan', roots: [root.id] }, { onSuccess: () => toast.info(`Rescanning ${root.label || root.path}`) })}
          tip={online ? 'Rescan this location' : 'Connect the drive to rescan'}
        >
          Rescan
        </Button>
        {confirm ? (
          <div className="flex items-center gap-1 animate-fade-in">
            <Button
              size="sm"
              variant="danger"
              loading={remove.isPending}
              onClick={() =>
                remove.mutate(root.id, {
                  onSuccess: () => toast.success('Removed from Tracer', 'Your files were not touched; only the index entries were removed.'),
                  onSettled: () => setConfirm(false),
                })
              }
            >
              Remove
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="ghost" icon={Trash} onClick={() => setConfirm(true)} tip="Stop indexing this location" aria-label="Remove" />
        )}
      </div>
    </div>
  )
}

function DriveRow({ drive, onAdd, adding }: { drive: Drive; onAdd: () => void; adding: boolean }) {
  const used = drive.total > 0 ? drive.total - drive.free : 0
  return (
    <div className="flex items-center gap-3.5 border-b border-line px-4 py-3 last:border-b-0">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-subtle">
        <RootIcon kind={drive.kind} className="size-4.5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-fg">{drive.label || drive.path}</span>
          <span className="font-mono text-2xs text-subtle">{drive.path}</span>
        </div>
        {drive.total > 0 && (
          <div className="mt-1.5 flex items-center gap-2">
            <ProgressBar value={pct(used, drive.total)} className="h-1 w-32" color="var(--fg-faint)" />
            <span className="text-2xs text-subtle">
              {fmtBytes(drive.free)} free of {fmtBytes(drive.total)}
            </span>
          </div>
        )}
      </div>
      <Button size="sm" variant="subtle" icon={Plus} loading={adding} onClick={onAdd}>
        Add
      </Button>
    </div>
  )
}

export function FoldersSettings() {
  const roots = useRoots()
  const stats = useStats()
  const drives = useDrives()
  const add = useAddRoot()
  const start = useStartJob()
  const [adding, setAdding] = useState<string | null>(null)

  // engine may give counts only in /api/stats; merge them in
  const counts = new Map((stats.data?.roots ?? []).map((r) => [r.id, r]))
  const list: Root[] = (roots.data ?? stats.data?.roots ?? []).map((r) => ({ ...counts.get(r.id), ...r, files: r.files ?? counts.get(r.id)?.files ?? 0 }))
  const known = new Set(list.map((r) => normPath(r.path)))
  const suggestions = (drives.data ?? []).filter((d) => !known.has(normPath(d.path)))

  const addPath = async (path: string, kind?: string, label?: string) => {
    setAdding(path)
    try {
      const res = await add.mutateAsync({ path, kind, label })
      const id = res && typeof res === 'object' && 'id' in res ? Number(res.id) : null
      toast.success('Location added', 'Scanning it now; progress shows in the status bar.')
      start.mutate(id != null ? { type: 'scan', roots: [id] } : { type: 'scan' })
    } finally {
      setAdding(null)
    }
  }

  const addDrive = (d: Drive) => addPath(d.path, d.kind, d.label).catch((e) => toast.error('Could not add the drive', e))

  const addFolder = () => pickFolder('Add a folder to Tracer', (p) => addPath(p, 'folder'))

  return (
    <>
      <PageHeader
        title="Folders & drives"
        desc="Tracer indexes only the locations listed here. It never moves, changes or deletes your files."
        right={
          <Button variant="primary" icon={FolderPlus} onClick={addFolder} loading={add.isPending && adding == null}>
            Add folder
          </Button>
        }
      />

      <Section title="Indexed locations" right={list.length > 0 && <span className="text-xs text-subtle">{list.length} total</span>}>
        <Card>
          {roots.isLoading && !stats.data ? (
            <div className="space-y-3 p-4">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="size-9 rounded-lg" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-40" />
                    <Skeleton className="h-3 w-64" />
                  </div>
                </div>
              ))}
            </div>
          ) : list.length === 0 ? (
            <EmptyState
              icon={FolderPlus}
              title="Nothing indexed yet"
              action={
                <Button variant="primary" icon={FolderPlus} onClick={addFolder}>
                  Add a folder
                </Button>
              }
            >
              Add your user folder, a photo library or a whole drive. You can add external disks too; they stay searchable while unplugged.
            </EmptyState>
          ) : (
            list.map((r) => <RootRow key={r.id} root={r} />)
          )}
        </Card>
      </Section>

      {(suggestions.length > 0 || drives.isLoading) && (
        <Section title="Drives on this computer" desc="Add a whole drive to include everything on it.">
          <Card>
            {drives.isLoading ? (
              <div className="p-4">
                <Skeleton className="h-9 w-full" />
              </div>
            ) : (
              suggestions.map((d) => (
                <DriveRow key={d.path} drive={d} adding={adding === d.path} onAdd={() => addDrive(d)} />
              ))
            )}
          </Card>
        </Section>
      )}
    </>
  )
}
