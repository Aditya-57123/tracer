import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Unplug } from 'lucide-react'
import { isEngineDown, onEngineConnection, pingEngine } from '@/lib/api'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui'

/**
 * Shown when the engine stops answering mid-session. Pings /api/health with backoff and,
 * once it is back, refetches everything so no view is left showing an error.
 */
export function ConnectionBanner() {
  const qc = useQueryClient()
  const [down, setDown] = useState(isEngineDown)
  const [checking, setChecking] = useState(false)

  useEffect(
    () =>
      onEngineConnection((v) => {
        setDown(v)
        if (!v) {
          // back online: refetch everything so no view is left showing an error
          qc.invalidateQueries()
          toast.success('Reconnected to the Tracer engine')
        }
      }),
    [qc],
  )

  useEffect(() => {
    if (!down) return
    let alive = true
    let delay = 1000
    let timer = 0
    const tick = async () => {
      if (!alive) return
      setChecking(true)
      const ok = await pingEngine()
      if (!alive) return
      setChecking(false)
      if (ok) return
      delay = Math.min(delay * 1.5, 8000)
      timer = window.setTimeout(tick, delay)
    }
    timer = window.setTimeout(tick, delay)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [down])

  if (!down) return null
  return (
    <div role="alert" className="flex h-9 shrink-0 items-center gap-2.5 border-b border-warning/30 bg-warning/12 px-4 text-sm text-fg animate-fade-in">
      <Unplug className="size-4 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium">Lost connection to the Tracer engine.</span>
        <span className="text-muted"> Reconnecting automatically; your index is safe.</span>
      </span>
      <Button
        size="xs"
        variant="ghost"
        icon={RefreshCw}
        loading={checking}
        onClick={async () => {
          setChecking(true)
          await pingEngine()
          setChecking(false)
        }}
      >
        Retry now
      </Button>
    </div>
  )
}
