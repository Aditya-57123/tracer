import { useCallback } from 'react'
import { filtersFromRecord } from '@/lib/filters'
import { useUI } from '@/store/ui'

/** Open the Files list with a plain filter record (from the Map or the Folders page), keeping the
 *  current list filters for any key the record leaves empty. */
export function useOpenFilesFromRecord() {
  const openFiles = useUI((s) => s.openFiles)
  return useCallback(
    (rec: Record<string, string>) => {
      const cur = useUI.getState().filters
      const add = filtersFromRecord(rec)
      const next = { ...cur, ...add }
      for (const [k, v] of Object.entries(add)) {
        if (Array.isArray(v) && v.length === 0) (next as Record<string, unknown>)[k] = (cur as Record<string, unknown>)[k]
      }
      openFiles(next)
    },
    [openFiles],
  )
}
