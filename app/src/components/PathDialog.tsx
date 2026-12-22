import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleAlert, FolderPlus } from 'lucide-react'
import { useEscape } from '@/lib/escape'
import { usePathDialog, type PathRequest as Request } from '@/lib/pathDialog'
import { useFocusTrap } from '@/lib/hooks'
import { Button, Input } from './ui'

const WIN_PATH = /^(?:[a-zA-Z]:[\\/]?|\\\\[^\\/]+[\\/][^\\/]+)/

export function PathDialogHost() {
  const req = usePathDialog((s) => s.req)
  if (!req) return null
  return createPortal(<PathDialog key={req.title + String(req.resolve)} req={req} />, document.body)
}

function PathDialog({ req }: { req: Request }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useFocusTrap(ref)

  const finish = (p: string | null) => {
    usePathDialog.setState({ req: null })
    req.resolve(p)
  }
  useEscape(() => !busy && finish(null))

  const submit = async () => {
    const p = value.trim().replace(/^"(.*)"$/, '$1')
    if (!p) return setError('Type or paste a folder path.')
    if (!WIN_PATH.test(p)) return setError('Use a full path, like D:\\Photos or \\\\nas\\share.')
    setError(null)
    if (req.submit) {
      setBusy(true)
      try {
        const msg = await req.submit(p)
        if (typeof msg === 'string' && msg) {
          setError(msg)
          return
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
        return
      } finally {
        setBusy(false)
      }
    }
    finish(p)
  }

  return (
    <div ref={ref} role="dialog" aria-modal aria-labelledby="path-dialog-title" className="fixed inset-0 z-[85] flex items-start justify-center px-4 pt-[18vh]">
      <div className="absolute inset-0 bg-scrim backdrop-blur-[2px] animate-fade-in" onClick={() => !busy && finish(null)} />
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        className="relative w-full max-w-[480px] rounded-xl bg-elevated p-5 shadow-xl animate-pop-in"
      >
        <div className="flex items-start gap-3.5">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft">
            <FolderPlus className="size-5 text-accent-text" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="path-dialog-title" className="text-md font-semibold text-fg">
              {req.title}
            </h2>
            <p className="mt-0.5 text-sm text-muted">Paste the full path of a folder or drive on this computer.</p>
          </div>
        </div>
        <Input
          autoFocus
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          placeholder="D:\Photos"
          aria-label="Folder path"
          aria-invalid={!!error}
          aria-describedby={error ? 'path-dialog-error' : undefined}
          className="font-mono text-sm"
          wrapClassName={error ? 'mt-4 h-9 border-danger/60' : 'mt-4 h-9'}
        />
        <div id="path-dialog-error" role={error ? 'alert' : undefined} className="mt-2 min-h-5 text-xs">
          {error ? (
            <span className="flex items-start gap-1.5 text-danger">
              <CircleAlert className="mt-px size-3.5 shrink-0" />
              {error}
            </span>
          ) : (
            <span className="text-subtle">Tip: in Explorer, Shift + right-click a folder and choose “Copy as path”.</span>
          )}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => finish(null)} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Add folder
          </Button>
        </div>
      </form>
    </div>
  )
}
