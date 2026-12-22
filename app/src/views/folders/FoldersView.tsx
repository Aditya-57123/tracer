import { useRef } from 'react'
import { FolderTree } from 'lucide-react'
import { fetchJson } from '@/lib/api'
import { useOpenFilesFromRecord } from '@/lib/openFiles'
import { useThemeColors } from '@/features/map/theme'
import { selectFilterQuery, useUI } from '@/store/ui'
import FolderExplorer from './FolderExplorer'

/** Folders: every indexed drive as an explorer tree. The filter panel on the right narrows it. */
export default function FoldersView() {
  const ref = useRef<HTMLDivElement>(null)
  const theme = useThemeColors(ref)
  const query = useUI((s) => selectFilterQuery(s))
  const onOpenFiles = useOpenFilesFromRecord()
  return (
    <div ref={ref} className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-3 border-b border-line px-[var(--view-pad)] py-3">
        <div className="flex size-9 items-center justify-center rounded-lg bg-accent-softer text-accent">
          <FolderTree className="size-4.5" aria-hidden />
        </div>
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight text-fg">Folders</h1>
          <div className="text-xs text-muted">Your indexed drives and folders, with file counts and sizes. The filters on the right apply here too.</div>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {theme && <FolderExplorer query={query} fetchJson={fetchJson} onOpenFiles={onOpenFiles} theme={theme} />}
      </div>
    </div>
  )
}
