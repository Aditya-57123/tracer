import { useEffect, useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { connectEngine } from '@/lib/api'
import { queryClient } from '@/lib/queries'
import { Splash } from '@/shell/Splash'
import App from './App'

/** Connects to the engine (showing the splash), then mounts the app. */
export function Root() {
  const [version, setVersion] = useState<string | null>(null)
  const [status, setStatus] = useState('Starting Tracer engine…')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    connectEngine((msg, n) => {
      if (!alive) return
      setStatus(msg)
      setAttempt(n)
    }).then((info) => alive && setVersion(info.version || '0.0.0'))
    return () => {
      alive = false
    }
  }, [])

  if (!version) return <Splash message={status} slow={attempt > 6} stuck={attempt > 14} />
  return (
    <QueryClientProvider client={queryClient}>
      <App version={version} />
    </QueryClientProvider>
  )
}
