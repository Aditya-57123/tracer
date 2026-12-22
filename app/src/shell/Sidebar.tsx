import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useStats } from '@/lib/queries'
import { areaColor } from '@/lib/areas'
import { fmtCompact } from '@/lib/format'
import { emptyFilters } from '@/lib/filters'
import { toggleSidebar, useUI } from '@/store/ui'
import { NARROW_SIDEBAR, useMediaQuery } from '@/lib/hooks'
import { IconButton } from '@/components/ui'
import { NAV } from './nav'

export function Logo({ size = 28 }: { size?: number }) {
  // A round brown radar instrument with one target found. Drawn once in public/favicon.svg (also the app icon's source).
  return <img src="/favicon.svg" width={size} height={size} alt="" aria-hidden draggable={false} className="shrink-0 select-none" />
}

export function Sidebar() {
  const view = useUI((s) => s.view)
  const go = useUI((s) => s.go)
  const narrow = useMediaQuery(NARROW_SIDEBAR)
  // narrow windows start collapsed; expanding there lasts for the session
  const collapsed = useUI((s) => s.sidebarCollapsed || (narrow && !s.sidebarPeek))
  const filters = useUI((s) => s.filters)
  const openFiles = useUI((s) => s.openFiles)
  const stats = useStats()
  const areas = (stats.data?.areas ?? []).filter((a) => a.n > 0).slice(0, 9)

  return (
    <aside
      className={cn(
        'flex h-full shrink-0 flex-col border-r border-line bg-sidebar transition-[width] duration-200 ease-out-soft',
        collapsed ? 'w-[60px]' : 'w-[228px]',
      )}
    >
      <div className={cn('flex h-13 shrink-0 items-center gap-2.5 px-4', collapsed && 'justify-center px-0')}>
        <button onClick={() => go('home')} className="flex min-w-0 items-center gap-2.5 rounded-md" aria-label="Tracer home">
          <Logo size={26} />
          {!collapsed && <span className="text-md font-semibold tracking-tight text-fg">Tracer</span>}
        </button>
        {!collapsed && (
          <IconButton
            icon={PanelLeftClose}
            label="Collapse sidebar"
            kbd="Ctrl B"
            size="sm"
            className="ml-auto"
            onClick={toggleSidebar}
          />
        )}
      </div>

      <nav className={cn('flex flex-col gap-0.5 px-2.5 pt-1', collapsed && 'items-center px-0')}>
        {NAV.map(({ view: v, label, icon: Icon, kbd }) => {
          const active = view === v
          return (
            <button
              key={v}
              onClick={() => go(v)}
              aria-current={active ? 'page' : undefined}
              aria-label={label}
              data-tip={collapsed ? label : undefined}
              data-tip-kbd={collapsed ? kbd : undefined}
              data-tip-side="right"
              className={cn(
                'group relative flex h-8 items-center gap-2.5 rounded-md text-sm font-medium transition-colors duration-150',
                collapsed ? 'w-9 justify-center' : 'px-2.5',
                active ? 'bg-active text-fg' : 'text-muted hover:bg-hover hover:text-fg',
              )}
            >
              {active && !collapsed && <span className="absolute top-1.5 bottom-1.5 -left-2.5 w-[3px] rounded-r-full bg-accent" />}
              <Icon className={cn('size-4 shrink-0', active ? 'text-accent-text' : 'text-subtle group-hover:text-muted')} />
              {!collapsed && <span className="truncate">{label}</span>}
            </button>
          )
        })}
      </nav>

      {!collapsed && areas.length > 0 && (
        <div className="mt-6 min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
          <div className="mb-1.5 px-2.5 text-2xs font-semibold tracking-wide text-subtle uppercase">Areas</div>
          {areas.map((a) => {
            const name = String(a.v)
            const active = filters.area.length === 1 && filters.area[0] === name && view === 'files'
            return (
              <button
                key={name}
                onClick={() => openFiles({ ...emptyFilters(), area: [name] }, '')}
                className={cn(
                  'flex h-7 w-full items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150',
                  active ? 'bg-active text-fg' : 'text-muted hover:bg-hover hover:text-fg',
                )}
              >
                <span className="size-2 shrink-0 rounded-full" style={{ background: areaColor(name), boxShadow: `0 0 0 3px color-mix(in oklab, ${areaColor(name)} 18%, transparent)` }} />
                <span className="min-w-0 flex-1 truncate text-left">{name}</span>
                <span className="tabular text-2xs text-subtle">{fmtCompact(a.n)}</span>
              </button>
            )
          })}
        </div>
      )}
      {(collapsed || areas.length === 0) && <div className="flex-1" />}

      {collapsed && (
        <div className="flex justify-center pb-3">
          <IconButton icon={PanelLeftOpen} label="Expand sidebar" kbd="Ctrl B" tipSide="right" size="sm" onClick={toggleSidebar} />
        </div>
      )}
    </aside>
  )
}
