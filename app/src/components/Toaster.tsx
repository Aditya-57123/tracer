import { useEffect } from 'react'
import { CircleCheck, CircleX, Info, LoaderCircle, X } from 'lucide-react'
import { useToasts, type Toast } from '@/lib/toast'
import { cn } from '@/lib/cn'

function ToastItem({ t }: { t: Toast }) {
  const dismiss = useToasts((s) => s.dismiss)
  useEffect(() => {
    if (t.kind === 'loading') return
    const timer = setTimeout(() => dismiss(t.id), t.duration)
    return () => clearTimeout(timer)
  }, [t, dismiss])
  const Icon = t.kind === 'success' ? CircleCheck : t.kind === 'error' ? CircleX : t.kind === 'loading' ? LoaderCircle : Info
  return (
    <div
      role="status"
      className="pointer-events-auto flex w-80 items-start gap-3 rounded-lg bg-elevated p-3 pr-2 shadow-xl animate-slide-up"
    >
      <Icon
        className={cn(
          'mt-0.5 size-4 shrink-0',
          t.kind === 'success' && 'text-success',
          t.kind === 'error' && 'text-danger',
          t.kind === 'info' && 'text-accent-text',
          t.kind === 'loading' && 'animate-spin text-subtle',
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-fg">{t.title}</div>
        {t.description && <div className="mt-0.5 text-xs break-words text-muted">{t.description}</div>}
        {t.action && (
          <button
            className="mt-2 text-xs font-semibold text-accent-text hover:underline"
            onClick={() => {
              t.action!.run()
              dismiss(t.id)
            }}
          >
            {t.action.label}
          </button>
        )}
      </div>
      <button aria-label="Dismiss" onClick={() => dismiss(t.id)} className="rounded-sm p-0.5 text-subtle hover:bg-hover hover:text-fg">
        <X className="size-3.5" />
      </button>
    </div>
  )
}

export function Toaster() {
  const toasts = useToasts((s) => s.toasts)
  return (
    <div className="pointer-events-none fixed right-4 bottom-10 z-[90] flex flex-col items-end gap-2">
      {toasts.map((t) => (
        <ToastItem key={t.id} t={t} />
      ))}
    </div>
  )
}
