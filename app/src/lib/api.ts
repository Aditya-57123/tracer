/**
 * The single client for the Tracer engine (see docs/SPEC.md, "Engine: API").
 * - In Tauri, the shell exposes `engine_info` -> {url, token}.
 * - In a plain browser (dev), VITE_TRACER_URL / VITE_TRACER_TOKEN are used.
 * Every request carries the X-Tracer-Token header; media URLs get `?t=`.
 */

// ---------------------------------------------------------------- models

export type Kind =
  | 'Photos' | 'Videos' | 'Documents' | 'Archives' | 'Audio' | 'Design files' | 'Code & data'
  | 'Keys & certificates' | 'Installers' | 'DICOM scans' | 'Web pages & emails' | 'Other'

export type SearchMode = 'all' | 'names' | 'text' | 'photos'
export type SortKey = 'relevance' | 'date' | 'date_asc' | 'size' | 'name' | 'recent'

/** `u` is truthy for tags the user added, falsy for AI tags. */
export interface Tag {
  t: string
  u: boolean | number
}

export interface TracerFile {
  id: number
  name: string
  ext: string
  kind: Kind | string
  size: number
  hsize: string
  date: string | null
  date_src: 'exif' | 'filename' | 'modified' | string | null
  area: string | null
  project: string | null
  folder: string | null
  source: string | null
  online: boolean | number
  cloud: boolean | number
  dup: number
  tags: Tag[]
  has_text: boolean | number
  has_thumb: boolean | number
}

export interface FileDetail extends TracerFile {
  full_path: string
  width: number | null
  height: number | null
  camera: string | null
  copies: string[]
}

export interface Root {
  id: number
  label: string
  path: string
  kind: 'folder' | 'drive' | 'external' | 'code' | string
  online: boolean | number
  last_scan: string | number | null
  files: number
  added?: string | number | null
  volume?: string | null
}

export interface Progress {
  done: number
  total: number
}

export interface FacetValue {
  v: string | number
  n: number
  s: number
}

export interface Stats {
  files: number
  size: string
  size_bytes: number
  roots: Root[]
  docs: Progress
  ocr: Progress
  ai: Progress
  dups: { files: number; wasted: number }
  areas: FacetValue[]
  /** files with no date (not on the timeline) */
  undated?: number
  /** work not done yet on connected drives */
  pending?: { text: number; ocr: number; ai: number }
}

export type FacetKey = 'area' | 'project' | 'kind' | 'source' | 'ext' | 'year' | 'tag'
export type Facets = Record<FacetKey, FacetValue[]> & { total: { n: number; s: number } }

export interface FilesPage {
  total: number
  items: TracerFile[]
}

export interface SuggestFolder {
  source: string
  folder: string
  n: number
}
export interface SuggestFacet {
  key: string
  v: string | number
  n: number
}
export interface Suggest {
  files: TracerFile[]
  folders: SuggestFolder[]
  facets: SuggestFacet[]
  photos: TracerFile[]
}

export type TreeType = 'source' | 'area' | 'project' | 'folder'
export interface TreeNode {
  name: string
  type?: TreeType
  key?: string
  n: number
  s: number
  children?: TreeNode[]
}

export interface TimelinePoint {
  y: number
  m: number
  area: string | null
  n: number
}

export interface DupGroup {
  size: number
  /** all copies in the group (files holds at most 50) */
  n?: number
  files: TracerFile[]
}
export interface DupsPage {
  total_groups: number
  wasted: number
  groups: DupGroup[]
}

export type JobType = 'scan' | 'text' | 'ocr' | 'ai' | 'all'
export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'
export interface Job {
  id: number | string
  type: JobType | string
  state: JobState
  step: string | null
  done: number
  total: number
  started: string | number | null
  finished: string | number | null
  result: unknown
}

export type ThemeName = 'light' | 'dark' | 'midnight' | 'graphite' | 'paper'
export type Density = 'comfortable' | 'compact'

export interface Settings {
  theme: ThemeName
  accent: string
  density: Density
  timezone: string
  ai_enabled: boolean
  ocr_enabled: boolean
  skip_dirs: string[]
  first_run_done: boolean
  [k: string]: unknown
}

export interface Drive {
  path: string
  label: string
  kind: string
  free: number
  total: number
}

export interface Health {
  ok: boolean
  version: string
}

// ---------------------------------------------------------------- engine connection

export interface EngineInfo {
  url: string
  token: string
}

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

let engine: EngineInfo | null = null

export class ApiError extends Error {
  status: number
  body: unknown
  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** Sleep that `retryNow()` can cut short (splash "Try again" button). */
let wake: (() => void) | null = null
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      wake = null
      r()
    }
    wake = done
  })
export const retryNow = () => wake?.()

async function resolveInfo(): Promise<EngineInfo> {
  if (isTauri) {
    const { invoke } = await import('@tauri-apps/api/core')
    const info = await invoke<EngineInfo>('engine_info')
    return { ...info, url: info.url.replace(/\/+$/, '') }
  }
  return {
    url: (import.meta.env.VITE_TRACER_URL || 'http://127.0.0.1:8770').replace(/\/+$/, ''),
    token: import.meta.env.VITE_TRACER_TOKEN || 'dev',
  }
}

// ---------------------------------------------------------------- connection state (mid-session drops)

type ConnListener = (down: boolean) => void
let engineDown = false
const connListeners = new Set<ConnListener>()
function setDown(v: boolean) {
  if (engineDown === v) return
  engineDown = v
  connListeners.forEach((l) => l(v))
}
export const isEngineDown = () => engineDown
export function onEngineConnection(l: ConnListener): () => void {
  connListeners.add(l)
  return () => connListeners.delete(l)
}

/** One health check (re-reading url/token in Tauri, in case the shell restarted the engine). */
export async function pingEngine(): Promise<boolean> {
  try {
    const info = await resolveInfo()
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 3000)
    const res = await fetch(`${info.url}/api/health`, { headers: { 'X-Tracer-Token': info.token }, signal: ctl.signal })
    clearTimeout(t)
    if (!res.ok) return false
    engine = info
    setDown(false)
    return true
  } catch {
    return false
  }
}

/**
 * Resolve engine url/token and wait until /api/health answers.
 * `onStatus` receives short human messages for the splash screen.
 */
export async function connectEngine(onStatus?: (msg: string, attempt: number) => void): Promise<EngineInfo & { version: string }> {
  let found: EngineInfo | null = null
  let attempt = 0
  while (!found) {
    try {
      found = await resolveInfo()
    } catch {
      onStatus?.('Starting Tracer engine…', attempt++)
      await sleep(Math.min(250 + attempt * 100, 1000))
    }
  }
  let info: EngineInfo = found
  attempt = 0
  for (;;) {
    try {
      const res = await fetch(`${info.url}/api/health`, { headers: { 'X-Tracer-Token': info.token } })
      if (res.ok) {
        const h = (await res.json()) as Health
        engine = info
        return { ...info, version: h.version }
      }
      onStatus?.(res.status === 401 || res.status === 403 ? 'The engine refused the connection (token mismatch).' : `Engine answered ${res.status}, retrying…`, attempt++)
    } catch {
      onStatus?.(attempt < 6 ? 'Starting Tracer engine…' : `Waiting for the engine at ${info.url}…`, attempt++)
    }
    await sleep(Math.min(300 + attempt * 150, 2000))
    if (isTauri) info = await resolveInfo().catch(() => info)
  }
}

export function engineInfo(): EngineInfo {
  if (!engine) throw new Error('Engine not connected')
  return engine
}

// ---------------------------------------------------------------- requests

export type Params = URLSearchParams | string | Record<string, string | number | boolean | null | undefined | (string | number)[]>

export function toSearch(params?: Params): string {
  if (!params) return ''
  if (typeof params === 'string') return params.replace(/^\?/, '')
  if (params instanceof URLSearchParams) return params.toString()
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, String(x)))
    else sp.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v))
  }
  return sp.toString()
}

/** Join a path with extra query string parts. */
export function withQuery(path: string, ...parts: (Params | undefined)[]): string {
  const qs = parts.map(toSearch).filter(Boolean).join('&')
  if (!qs) return path
  return path + (path.includes('?') ? '&' : '?') + qs
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const e = engineInfo()
  const headers: Record<string, string> = { 'X-Tracer-Token': e.token }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(e.url + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err
    setDown(true)
    throw new ApiError(0, 'Can’t reach the Tracer engine. It may have stopped; reconnecting…')
  }
  if (engineDown) setDown(false)
  const text = await res.text()
  let data: unknown = undefined
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
  }
  if (!res.ok) {
    const detail = data && typeof data === 'object' && 'detail' in data ? formatDetail((data as { detail: unknown }).detail) : typeof data === 'string' && data.length < 300 ? data : res.statusText
    throw new ApiError(res.status, detail || `Request failed (${res.status})`, data)
  }
  return data as T
}

/** FastAPI errors: a string, or a list of {loc, msg} validation problems. */
export function formatDetail(d: unknown): string {
  if (typeof d === 'string') return d
  if (Array.isArray(d)) {
    return d
      .map((x) => {
        if (x && typeof x === 'object' && 'msg' in x) {
          const loc = Array.isArray((x as { loc?: unknown }).loc) ? ((x as { loc: unknown[] }).loc.filter((p) => p !== 'body').join(' › ')) : ''
          return loc ? `${loc}: ${String((x as { msg: unknown }).msg)}` : String((x as { msg: unknown }).msg)
        }
        return typeof x === 'string' ? x : JSON.stringify(x)
      })
      .join('; ')
  }
  if (d && typeof d === 'object') {
    const o = d as Record<string, unknown>
    if (typeof o.message === 'string') return o.message
    if (typeof o.error === 'string') return o.error
    return JSON.stringify(d)
  }
  return String(d ?? '')
}

export const api = {
  get: <T>(path: string, params?: Params, signal?: AbortSignal) => request<T>('GET', withQuery(path, params), undefined, signal),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  del: <T>(path: string, params?: Params) => request<T>('DELETE', withQuery(path, params)),
}

/** For MapView and other consumers that just want JSON for a path. */
export const fetchJson = <T = unknown>(path: string): Promise<T> => request<T>('GET', path)

/** URL for <img>/<video>/<iframe>: auth goes in `t=`. */
export function mediaUrl(path: string): string {
  const e = engineInfo()
  return `${e.url}${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(e.token)}`
}
export const thumbUrl = (id: number) => mediaUrl(`/thumb/${id}`)
export const fileUrl = (id: number) => mediaUrl(`/file/${id}`)

/** Engines may return lists bare or wrapped; accept both. */
export function asList<T>(v: unknown, key?: string): T[] {
  if (Array.isArray(v)) return v as T[]
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (key && Array.isArray(o[key])) return o[key] as T[]
    for (const k of ['items', 'roots', 'jobs', 'drives', 'data']) if (Array.isArray(o[k])) return o[k] as T[]
  }
  return []
}

export const truthy = (v: unknown) => v === true || v === 1 || v === '1'

/** Join several query fragments into one querystring (no leading '?'). */
export const joinQuery = (...parts: (Params | undefined)[]) => parts.map(toSearch).filter(Boolean).join('&')
