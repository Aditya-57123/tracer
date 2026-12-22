import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export function PageHeader({ title, desc, right }: { title: string; desc?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-8 flex items-start justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-fg">{title}</h1>
        {desc && <p className="mt-1 text-sm text-muted">{desc}</p>}
      </div>
      {right}
    </div>
  )
}

export function Section({ title, desc, children, right, className }: { title: string; desc?: ReactNode; children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <section className={cn('mb-10', className)}>
      <div className="mb-3 flex items-end justify-between gap-4">
        <div>
          <h2 className="text-md font-semibold text-fg">{title}</h2>
          {desc && <p className="mt-0.5 text-sm text-muted">{desc}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  )
}

/** A label/description on the left and a control on the right. */
export function Row({ title, desc, children, icon }: { title: ReactNode; desc?: ReactNode; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-center gap-4 border-b border-line px-4 py-3.5 last:border-b-0">
      {icon}
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-fg">{title}</div>
        {desc && <div className="mt-0.5 text-xs text-subtle">{desc}</div>}
      </div>
      {children}
    </div>
  )
}
