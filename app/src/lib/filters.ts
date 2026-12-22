import type { SearchMode, SortKey } from './api'

export const LIST_KEYS = ['area', 'project', 'kind', 'source', 'ext', 'year', 'tag'] as const
export const SINGLE_KEYS = ['month', 'from', 'to', 'min_mb', 'max_mb', 'folder', 'dup', 'code'] as const
export type ListKey = (typeof LIST_KEYS)[number]
export type SingleKey = (typeof SINGLE_KEYS)[number]
export type FilterKey = ListKey | SingleKey

export type Filters = { [K in ListKey]: string[] } & { [K in SingleKey]?: string }

export const isListKey = (k: string): k is ListKey => (LIST_KEYS as readonly string[]).includes(k)
export const isSingleKey = (k: string): k is SingleKey => (SINGLE_KEYS as readonly string[]).includes(k)

export function emptyFilters(): Filters {
  return { area: [], project: [], kind: [], source: [], ext: [], year: [], tag: [] }
}

export const FILTER_LABELS: Record<FilterKey, string> = {
  area: 'Area',
  project: 'Project',
  kind: 'Type',
  source: 'Drive',
  ext: 'Extension',
  year: 'Year',
  tag: 'Tag',
  month: 'Month',
  from: 'From',
  to: 'To',
  min_mb: 'Min size',
  max_mb: 'Max size',
  folder: 'Folder',
  dup: 'Duplicates',
  code: 'Code',
}

export function filtersToParams(f: Filters, extra?: { q?: string; mode?: SearchMode; sort?: SortKey }): URLSearchParams {
  const sp = new URLSearchParams()
  for (const k of LIST_KEYS) for (const v of f[k]) sp.append(k, v)
  for (const k of SINGLE_KEYS) {
    const v = f[k]
    if (v != null && v !== '') sp.set(k, v)
  }
  if (extra?.q?.trim()) sp.set('q', extra.q.trim())
  if (extra?.mode && extra.mode !== 'all') sp.set('mode', extra.mode)
  if (extra?.sort) sp.set('sort', extra.sort)
  return sp
}

export function paramsToFilters(sp: URLSearchParams): Filters {
  const f = emptyFilters()
  for (const k of LIST_KEYS) f[k] = sp.getAll(k).filter(Boolean)
  for (const k of SINGLE_KEYS) {
    const v = sp.get(k)
    if (v) f[k] = v
  }
  return f
}

export function filtersFromRecord(rec: Record<string, string | string[]>): Filters {
  const f = emptyFilters()
  for (const [k, v] of Object.entries(rec)) {
    if (isListKey(k)) f[k] = Array.isArray(v) ? v.map(String) : [String(v)]
    else if (isSingleKey(k)) f[k] = Array.isArray(v) ? String(v[0]) : String(v)
  }
  return f
}

export function countFilters(f: Filters): number {
  let n = 0
  for (const k of LIST_KEYS) n += f[k].length
  for (const k of SINGLE_KEYS) if (f[k]) n++
  return n
}

export function hasFilter(f: Filters, key: string, value: string): boolean {
  if (isListKey(key)) return f[key].includes(value)
  if (isSingleKey(key)) return f[key] === value
  return false
}

/** Toggle a value: list keys add/remove, single keys set/clear. Returns a new object. */
export function toggleFilter(f: Filters, key: string, value: string): Filters {
  const next: Filters = { ...f }
  if (isListKey(key)) {
    const cur = f[key]
    next[key] = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value]
  } else if (isSingleKey(key)) {
    if (f[key] === value) delete next[key]
    else next[key] = value
  }
  return next
}

export function removeFilter(f: Filters, key: string, value?: string): Filters {
  const next: Filters = { ...f }
  if (isListKey(key)) next[key] = value == null ? [] : f[key].filter((x) => x !== value)
  else if (isSingleKey(key)) delete next[key]
  return next
}

/** Human chip text for a single applied value. */
export function chipLabel(key: FilterKey, value: string): string {
  switch (key) {
    case 'min_mb':
      return `≥ ${value} MB`
    case 'max_mb':
      return `≤ ${value} MB`
    case 'dup':
      return 'Has copies'
    case 'code':
      return 'Including code'
    case 'folder':
      return value.split(/[\\/]/).filter(Boolean).slice(-2).join(' / ') || value
    default:
      return value
  }
}

/** Search operators documented in the SPEC (shown in the palette and search view). */
export const OPERATORS: { op: string; hint: string }[] = [
  { op: 'type:pdf', hint: 'extension or kind' },
  { op: 'in:Office', hint: 'area' },
  { op: 'project:Name', hint: 'project' },
  { op: 'tag:beach', hint: 'tag' },
  { op: 'year:2024', hint: 'year' },
  { op: 'before:2024-06', hint: 'date' },
  { op: 'after:2023', hint: 'date' },
  { op: 'size>10mb', hint: 'size' },
  { op: 'drive:"D: drive"', hint: 'drive' },
  { op: '"exact phrase"', hint: 'phrase' },
]
