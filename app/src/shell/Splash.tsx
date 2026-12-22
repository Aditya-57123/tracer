import { RefreshCw, Unplug } from 'lucide-react'
import { isTauri, retryNow } from '@/lib/api'
import { Button } from '@/components/ui'
import { Logo } from './Sidebar'

/**
 * Shown while connecting to the engine. After a while (`slow`) it explains what is going on
 * and offers a retry, instead of spinning forever without a word.
 */
export function Splash({ message, slow, stuck }: { message: string; slow?: boolean; stuck?: boolean }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 bg-bg px-6" data-tauri-drag-region>
      <div className="relative animate-fade-in">
        <div className="absolute inset-0 -m-8 rounded-full bg-accent-soft blur-2xl" />
        <div className="relative">
          <Logo size={64} />
        </div>
      </div>
      <div className="flex flex-col items-center gap-3 text-center animate-slide-up" role="status" aria-live="polite">
        <div className="text-xl font-semibold tracking-tight text-fg">Tracer</div>
        {!stuck && (
          <div className="relative h-0.5 w-40 overflow-hidden rounded-full bg-surface-3">
            <div className="progress-indeterminate absolute inset-y-0 w-2/5 rounded-full bg-accent" />
          </div>
        )}
        {stuck ? (
          <div className="flex max-w-md flex-col items-center gap-3">
            <div className="flex items-center gap-2 text-md font-medium text-fg">
              <Unplug className="size-4.5 text-warning" /> The Tracer engine isn’t responding
            </div>
            <p className="text-sm text-muted">
              {isTauri
                ? 'The background engine didn’t start. It may still be loading on a slow disk, or something (like antivirus) blocked it. Tracer keeps trying.'
                : 'No engine answered. Tracer keeps trying in the background.'}
            </p>
            <p className="font-mono text-2xs text-subtle">{message}</p>
            {!isTauri && (
              <p className="text-xs text-subtle">
                Dev: start it with
                <code className="mx-1 rounded-xs bg-surface-2 px-1 py-px font-mono text-2xs text-muted">python -m tracer_engine.server --port 8770 --token dev</code>
                or set <code className="font-mono text-2xs">VITE_TRACER_URL</code>.
              </p>
            )}
            <Button variant="primary" icon={RefreshCw} onClick={retryNow} autoFocus>
              Try again now
            </Button>
          </div>
        ) : (
          <>
            <div className="text-sm text-muted">{message}</div>
            {slow && <div className="text-xs text-subtle">This can take a moment the first time.</div>}
          </>
        )}
      </div>
    </div>
  )
}
