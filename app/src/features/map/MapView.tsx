import clsx from 'clsx'
import { ChartPie, Compass, LayoutGrid, RefreshCw, Sparkles, TriangleAlert, Waypoints } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import ExploreView, { type ChartKind } from './ExploreView'
import GalaxyView from './GalaxyView'
import GraphView from './GraphView'
import { useThemeColors } from './theme'
import type { MapGraphData, MapTreeNode, MapViewProps, SizeBy } from './types'

type Mode = 'explore' | 'graph' | 'galaxy'

interface Loadable<T> {
  key: string
  data: T | null
  error: string | null
  loading: boolean
}

const idle = <T,>(): Loadable<T> => ({ key: '', data: null, error: null, loading: false })

function withParams(query: string, extra: string) {
  const q = query.replace(/^\?/, '').trim()
  return q ? `${q}&${extra}` : extra
}

/** Fetch `path` whenever `enabled` and the key changes; keeps the previous data while reloading. */
function useLoad<T>(enabled: boolean, path: string, fetchJson: MapViewProps['fetchJson'], nonce: number): Loadable<T> {
  const [state, setState] = useState<Loadable<T>>(idle)
  const fetchRef = useRef(fetchJson)
  fetchRef.current = fetchJson
  const key = `${path}#${nonce}`
  useEffect(() => {
    if (!enabled || state.key === key) return
    let alive = true
    let done = false
    setState((s) => ({ ...s, key, loading: true, error: null }))
    fetchRef
      .current<T>(path)
      .then((data) => {
        done = true
        if (alive) setState({ key, data, error: null, loading: false })
      })
      .catch((e: unknown) => {
        done = true
        if (alive) setState((s) => ({ ...s, key, error: e instanceof Error ? e.message : String(e), loading: false }))
      })
    return () => {
      alive = false
      // Abandoned mid-flight (mode switched / query changed): forget the key so it is fetched again.
      if (!done) setState((s) => (s.key === key ? { ...s, key: '', loading: false } : s))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key])
  return state
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  size = 'md',
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string; icon?: ReactNode }[]
  label: string
  size?: 'sm' | 'md'
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-line bg-surface-2 p-0.5">
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
              e.preventDefault()
              const i = options.findIndex((x) => x.value === value)
              const next = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length]
              onChange(next.value)
              ;(e.currentTarget.parentElement?.children[options.indexOf(next)] as HTMLElement | undefined)?.focus()
            }}
            tabIndex={on ? 0 : -1}
            className={clsx(
              'flex items-center gap-1.5 rounded-sm font-medium transition-colors duration-150',
              size === 'sm' ? 'px-2 py-0.5 text-xs' : 'px-2.5 py-1 text-sm',
              on ? 'bg-surface text-fg shadow-xs' : 'text-muted hover:text-fg',
            )}
          >
            {o.icon}
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

function Skeleton({ mode }: { mode: Mode }) {
  return (
    <div className="flex h-full w-full animate-fade-in" aria-busy aria-label="Loading map">
      <div className="flex flex-1 items-center justify-center p-8">
        {mode === 'explore' ? (
          <div className="relative aspect-square h-[min(70%,520px)] animate-pulse rounded-full bg-surface-2">
            <div className="absolute inset-[30%] rounded-full bg-bg" />
          </div>
        ) : (
          <div className="relative h-[60%] w-[70%] animate-pulse">
            {Array.from({ length: 14 }, (_, i) => (
              <span
                key={i}
                className="absolute rounded-full bg-surface-3"
                style={{
                  left: `${(i * 37) % 90 + 3}%`,
                  top: `${(i * 53) % 85 + 5}%`,
                  width: 10 + ((i * 7) % 22),
                  height: 10 + ((i * 7) % 22),
                }}
              />
            ))}
          </div>
        )}
      </div>
      {mode === 'explore' && (
        <div className="w-72 shrink-0 space-y-3 border-l border-line bg-surface p-4 xl:w-80">
          <div className="h-3 w-24 animate-pulse rounded bg-surface-3" />
          <div className="h-5 w-40 animate-pulse rounded bg-surface-3" />
          <div className="h-8 w-full animate-pulse rounded-md bg-surface-2" />
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="space-y-1.5 pt-2">
              <div className="h-3 animate-pulse rounded bg-surface-3" style={{ width: `${85 - i * 7}%` }} />
              <div className="h-1 animate-pulse rounded bg-surface-2" style={{ width: `${90 - i * 9}%` }} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Message({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex h-full w-full items-center justify-center p-8">
      <div className="flex max-w-sm flex-col items-center text-center animate-fade-in">
        <div className="mb-3 flex size-11 items-center justify-center rounded-xl bg-surface-2 text-muted">{icon}</div>
        <div className="text-md font-semibold text-fg">{title}</div>
        <p className="mt-1 text-sm text-muted">{body}</p>
        {action && <div className="mt-4">{action}</div>}
      </div>
    </div>
  )
}

export default function MapView(props: MapViewProps) {
  const { query, fetchJson, onFilter, onOpenFiles, areaColor } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const theme = useThemeColors(rootRef)
  const [mode, setMode] = useState<Mode>('explore')
  const [chart, setChart] = useState<ChartKind>('sunburst')
  const [sizeBy, setSizeBy] = useState<SizeBy>('n')
  const [nonce, setNonce] = useState(0)

  const tree = useLoad<MapTreeNode>(mode === 'explore', '/api/map/tree?' + withParams(query, 'depth=4'), fetchJson, nonce)
  const graph = useLoad<MapGraphData>(mode === 'graph' || mode === 'galaxy', '/api/map/graph' + (query.trim() ? '?' + query.replace(/^\?/, '') : ''), fetchJson, nonce)

  const active = mode === 'explore' ? tree : graph
  const retry = (
    <button
      type="button"
      onClick={() => setNonce((n) => n + 1)}
      className="flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-sm text-fg hover:bg-hover"
    >
      <RefreshCw className="size-3.5" aria-hidden /> Try again
    </button>
  )

  let body: ReactNode
  if (!theme || (active.loading && !active.data)) body = <Skeleton mode={mode} />
  else if (active.error && !active.data)
    body = (
      <Message
        icon={<TriangleAlert className="size-5" />}
        title="The map couldn't load"
        body={`The engine returned an error: ${active.error}`}
        action={retry}
      />
    )
  else if (mode === 'explore') {
    const d = tree.data
    if (!d || !(d.n > 0) || !d.children?.length)
      body = (
        <Message
          icon={<Compass className="size-5" />}
          title={query ? 'Nothing matches these filters' : 'No files indexed yet'}
          body={
            query
              ? 'Try removing a filter or two to see more of your drives.'
              : 'Add folders or drives in Settings and run a scan. Your map fills in as files are indexed.'
          }
        />
      )
    else
      body = (
        <ExploreView
          data={d}
          sizeBy={sizeBy}
          chart={chart}
          theme={theme}
          query={query}
          areaColor={areaColor}
          onFilter={onFilter}
          onOpenFiles={onOpenFiles}
        />
      )
  } else {
    const d = graph.data
    if (!d || !d.nodes?.length)
      body = (
        <Message
          icon={<Waypoints className="size-5" />}
          title={query ? 'No connections for these filters' : 'No graph yet'}
          body="The graph links drives, areas, projects and tags once files have been indexed and sorted."
        />
      )
    else
      body =
        mode === 'galaxy' ? (
          <GalaxyView data={d} theme={theme} areaColor={areaColor} onFilter={onFilter} onOpenFiles={onOpenFiles} />
        ) : (
          <GraphView data={d} theme={theme} areaColor={areaColor} onFilter={onFilter} onOpenFiles={onOpenFiles} />
        )
  }

  return (
    <div ref={rootRef} className="flex h-full min-h-0 w-full flex-col bg-bg text-fg">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
        <Segmented<Mode>
          label="Map mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'explore', label: 'Explore', icon: <ChartPie className="size-3.5" aria-hidden /> },
            { value: 'graph', label: 'Graph', icon: <Waypoints className="size-3.5" aria-hidden /> },
            { value: 'galaxy', label: 'Galaxy', icon: <Sparkles className="size-3.5" aria-hidden /> },
          ]}
        />
        {mode === 'explore' && (
          <>
            <Segmented<ChartKind>
              label="Chart"
              size="sm"
              value={chart}
              onChange={setChart}
              options={[
                { value: 'sunburst', label: 'Sunburst', icon: <ChartPie className="size-3" aria-hidden /> },
                { value: 'treemap', label: 'Treemap', icon: <LayoutGrid className="size-3" aria-hidden /> },
              ]}
            />
            <Segmented<SizeBy>
              label="Size by"
              size="sm"
              value={sizeBy}
              onChange={setSizeBy}
              options={[
                { value: 'n', label: 'Files' },
                { value: 's', label: 'Bytes' },
              ]}
            />
          </>
        )}
        <div className="ml-auto flex items-center gap-2 text-xs text-subtle">
          {active.loading && active.data && (
            <span className="flex items-center gap-1.5">
              <RefreshCw className="size-3 animate-spin" aria-hidden /> Updating…
            </span>
          )}
          {active.error && active.data && <span className="text-danger">Couldn't refresh: {active.error}</span>}
        </div>
      </header>
      <div className="relative min-h-0 flex-1">{body}</div>
    </div>
  )
}
