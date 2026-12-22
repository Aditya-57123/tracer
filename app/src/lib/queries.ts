import { useCallback, useMemo, useRef, useState } from 'react'
import {
  keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, QueryClient,
} from '@tanstack/react-query'
import {
  api, asList, joinQuery, type TracerFile, type Drive, type DupsPage, type Facets, type FileDetail, type FilesPage,
  type Job, type JobType, type Root, type Settings, type SortKey, type Stats, type Suggest, type TimelinePoint, type TreeNode,
} from './api'
import { toast } from './toast'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
  },
})

// ---------------------------------------------------------------- reads

export function useJobs() {
  return useQuery<Job[]>({
    queryKey: ['jobs'],
    queryFn: ({ signal }) => api.get<unknown>('/api/jobs', undefined, signal).then((d) => asList<Job>(d, 'jobs')),
    refetchInterval: (q) => (q.state.data?.some((j) => j.state === 'running' || j.state === 'queued') ? 2000 : 15000),
    staleTime: 1000,
  })
}

export const useRunningJob = () => {
  const { data } = useJobs()
  return data?.find((j) => j.state === 'running') ?? data?.find((j) => j.state === 'queued') ?? null
}

export function useStats() {
  const running = !!useRunningJob()
  return useQuery({
    queryKey: ['stats'],
    queryFn: ({ signal }) => api.get<Stats>('/api/stats', undefined, signal),
    refetchInterval: running ? 4000 : 30000,
    placeholderData: keepPreviousData,
  })
}

export function useFacets(qs: string) {
  return useQuery({
    queryKey: ['facets', qs],
    queryFn: ({ signal }) => api.get<Facets>('/api/facets', qs, signal),
    placeholderData: keepPreviousData,
  })
}

export function useSuggest(q: string) {
  const t = q.trim()
  return useQuery({
    queryKey: ['suggest', t],
    queryFn: ({ signal }) => api.get<Suggest>('/api/suggest', { q: t }, signal),
    enabled: t.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
}

/** A small fixed list of files (search sections, recent strip). */
export function useFileList(qs: string, sort: SortKey, limit: number, enabled = true) {
  return useQuery({
    queryKey: ['files', qs, sort, 'list', limit],
    queryFn: ({ signal }) => api.get<FilesPage>('/api/files', joinQuery(qs, { sort, offset: 0, limit }), signal),
    enabled,
    placeholderData: keepPreviousData,
  })
}

export function useTree(params: string, enabled = true) {
  return useQuery({
    queryKey: ['tree', params],
    queryFn: ({ signal }) => api.get<TreeNode>('/api/map/tree', params, signal),
    enabled,
    placeholderData: keepPreviousData,
  })
}

export interface FolderListing {
  here: { n: number; s: number }
  folders: { source: string; folder: string; name: string; n: number; s: number }[]
}

/** Sub-folders of `folder` within `source` (engine extra: /api/folders). */
export function useFolders(params: string, enabled = true) {
  return useQuery<FolderListing>({
    queryKey: ['folders', params],
    queryFn: ({ signal }) => api.get<FolderListing>('/api/folders', params, signal),
    enabled,
    placeholderData: keepPreviousData,
  })
}

export function useTimeline(qs: string) {
  return useQuery<TimelinePoint[]>({
    queryKey: ['timeline', qs],
    queryFn: ({ signal }) => api.get<unknown>('/api/timeline', qs, signal).then((d) => asList<TimelinePoint>(d)),
    placeholderData: keepPreviousData,
  })
}

const DUP_PAGE = 40
export function useDups(qs: string) {
  return useInfiniteQuery({
    queryKey: ['dups', qs],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api.get<DupsPage>('/api/dups', joinQuery(qs, { offset: pageParam, limit: DUP_PAGE }), signal),
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((a, p) => a + p.groups.length, 0)
      return loaded < last.total_groups && last.groups.length > 0 ? loaded : undefined
    },
  })
}

export function useFile(id: number | null) {
  return useQuery({
    queryKey: ['file', id],
    queryFn: ({ signal }) => api.get<FileDetail>(`/api/file/${id}`, undefined, signal),
    enabled: id != null,
    placeholderData: keepPreviousData,
  })
}

export function useFileText(id: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ['file-text', id],
    queryFn: ({ signal }) => api.get<{ text: string | null; locked?: boolean }>(`/api/file/${id}/text`, undefined, signal),
    enabled: enabled && id != null,
    staleTime: 60_000,
  })
}

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: ({ signal }) => api.get<Settings>('/api/settings', undefined, signal),
    staleTime: 60_000,
  })
}

export function useRules() {
  return useQuery({
    queryKey: ['rules'],
    queryFn: ({ signal }) => api.get<unknown>('/api/rules', undefined, signal),
    staleTime: Infinity,
  })
}

export function useDrives(enabled = true) {
  return useQuery<Drive[]>({
    queryKey: ['drives'],
    queryFn: ({ signal }) => api.get<unknown>('/api/drives', undefined, signal).then((d) => asList<Drive>(d, 'drives')),
    enabled,
    staleTime: 30_000,
  })
}

export function useRoots() {
  return useQuery<Root[]>({
    queryKey: ['roots'],
    queryFn: ({ signal }) => api.get<unknown>('/api/roots', undefined, signal).then((d) => asList<Root>(d, 'roots')),
  })
}

// ---------------------------------------------------------------- paged files (sparse, for 100k+ results)

export const FILE_PAGE = 200

/** Query options for one 200-item page of /api/files (shared by the grid and the viewer). */
export const filesPageQuery = (qs: string, sort: SortKey, p: number) => ({
  queryKey: ['files', qs, sort, p],
  queryFn: ({ signal }: { signal?: AbortSignal }) =>
    api.get<FilesPage>('/api/files', joinQuery(qs, { sort, offset: p * FILE_PAGE, limit: FILE_PAGE }), signal),
  staleTime: 30_000,
})

/** Id of the file at `index` in a paged result list (fetches the page if needed). */
export async function fileIdAt(qc: QueryClient, qs: string, sort: SortKey, index: number): Promise<number | null> {
  const p = Math.floor(index / FILE_PAGE)
  const page = await qc.fetchQuery(filesPageQuery(qs, sort, p))
  return page.items[index % FILE_PAGE]?.id ?? null
}

interface Snapshot {
  key: string
  total: number | null
  pages: Map<number, TracerFile[]>
}

/**
 * Loads only the 200-item pages the virtualizer is showing, so jumping
 * anywhere in a huge list is instant. While a new query loads, the previous
 * results stay on screen (marked `stale`) instead of flashing skeletons.
 */
export function usePagedFiles(qs: string, sort: SortKey) {
  const qc = useQueryClient()
  const [wanted, setWanted] = useState<number[]>([0])
  const key = `${qs}|${sort}`
  const pages = useMemo(() => (wanted.includes(0) ? wanted : [0, ...wanted]), [wanted])

  const results = useQueries({
    queries: pages.map((p) => filesPageQuery(qs, sort, p)),
  })

  const current: Snapshot = { key, total: null, pages: new Map() }
  results.forEach((r, i) => {
    if (r.data) {
      current.pages.set(pages[i], r.data.items)
      current.total = r.data.total
    }
  })
  const lastGood = useRef<Snapshot | null>(null)
  const first = results[0]
  const ready = current.total != null
  if (ready) lastGood.current = current
  const shown = ready ? current : lastGood.current
  const stale = !ready && !!shown

  const getItem = useCallback(
    (i: number): TracerFile | undefined => {
      const p = Math.floor(i / FILE_PAGE)
      const fromShown = shown?.pages.get(p)?.[i % FILE_PAGE]
      if (fromShown) return fromShown
      if (shown && shown.key !== key) return undefined
      return qc.getQueryData<FilesPage>(['files', qs, sort, p])?.items[i % FILE_PAGE]
    },
    [shown, key, qc, qs, sort],
  )

  const ensureRange = useCallback((start: number, end: number) => {
    const a = Math.max(0, Math.floor(start / FILE_PAGE))
    const b = Math.max(a, Math.floor(Math.max(start, end) / FILE_PAGE))
    const next: number[] = []
    for (let p = a; p <= b; p++) next.push(p)
    setWanted((cur) => (cur.length === next.length && cur.every((x, i) => x === next[i]) ? cur : next))
  }, [])

  /** All ids currently loaded, in order (for viewer prev/next and select-all). */
  const loadedIds = useCallback((): number[] => {
    if (!shown || shown.total == null) return []
    const ids: number[] = []
    const n = Math.ceil(shown.total / FILE_PAGE)
    for (let p = 0; p < n; p++) {
      const items = shown.pages.get(p) ?? qc.getQueryData<FilesPage>(['files', qs, sort, p])?.items
      if (items) for (const it of items) ids.push(it.id)
    }
    return ids
  }, [shown, qc, qs, sort])

  return {
    total: shown?.total ?? null,
    getItem,
    ensureRange,
    loadedIds,
    loading: first?.isLoading && !shown,
    fetching: results.some((r) => r.isFetching),
    stale,
    error: first?.error as Error | null,
    refetch: () => qc.invalidateQueries({ queryKey: ['files', qs, sort] }),
  }
}

// ---------------------------------------------------------------- writes

function useInvalidateIndex() {
  const qc = useQueryClient()
  return useCallback(() => {
    for (const k of ['files', 'file', 'facets', 'stats', 'suggest', 'tree', 'timeline', 'dups', 'folders']) qc.invalidateQueries({ queryKey: [k] })
  }, [qc])
}

export function useTagMutation() {
  const inv = useInvalidateIndex()
  return useMutation({
    mutationFn: (b: { ids: number[]; add?: string[]; remove?: string[] }) =>
      api.post('/api/tags', { ids: b.ids, add: b.add ?? [], remove: b.remove ?? [] }),
    onSuccess: inv,
    onError: (e) => toast.error('Could not update tags', e),
  })
}

export function useAreaMutation() {
  const inv = useInvalidateIndex()
  return useMutation({
    mutationFn: (b: { ids: number[]; area: string; project: string | null }) => api.post('/api/area', b),
    onSuccess: inv,
    onError: (e) => toast.error('Could not change area', e),
  })
}

export async function openFile(id: number, how: 'open' | 'reveal') {
  try {
    await api.post('/api/open', { id, how })
  } catch (e) {
    toast.error(how === 'open' ? 'Could not open the file' : 'Could not show it in Explorer', e)
  }
}

export function useStartJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (b: { type: JobType; roots?: number[] }) => api.post<{ job_id: number | string }>('/api/jobs', b),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs'] }),
    onError: (e) => toast.error('Could not start the job', e),
  })
}

export function useCancelJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number | string) => api.post(`/api/jobs/${id}/cancel`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs'] }),
    onError: (e) => toast.error('Could not cancel', e),
  })
}

export function useAddRoot() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (b: { path: string; label?: string; kind?: string }) => api.post<Root | { id: number }>('/api/roots', b),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['roots'] })
      qc.invalidateQueries({ queryKey: ['stats'] })
    },
    // errors are shown by the caller (inline in the path dialog, or as a toast)
  })
}

export function useRemoveRoot() {
  const inv = useInvalidateIndex()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api.del('/api/roots', { id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['roots'] })
      inv()
    },
    onError: (e) => toast.error('Could not remove the folder', e),
  })
}

export function useSaveSettings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (patch: Partial<Settings>) => {
      const cur = qc.getQueryData<Settings>(['settings']) ?? (await api.get<Settings>('/api/settings'))
      const next = { ...cur, ...patch }
      qc.setQueryData(['settings'], next)
      const saved = await api.put<Settings | null>('/api/settings', next)
      return saved && typeof saved === 'object' ? { ...next, ...saved } : next
    },
    onSuccess: (s) => qc.setQueryData(['settings'], s),
    onError: (e) => {
      toast.error('Could not save settings', e)
      qc.invalidateQueries({ queryKey: ['settings'] })
    },
  })
}

export function useSaveRules() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (rules: unknown) => api.put('/api/rules', rules),
    onSuccess: (_d, rules) => {
      qc.setQueryData(['rules'], rules)
      toast.success('Rules saved', 'Run a rescan to re-sort files with the new rules.')
    },
    onError: (e) => toast.error('Could not save rules', e),
  })
}
