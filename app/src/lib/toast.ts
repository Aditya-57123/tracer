import { create } from 'zustand'

export type ToastKind = 'info' | 'success' | 'error' | 'loading'

export interface Toast {
  id: number
  kind: ToastKind
  title: string
  description?: string
  action?: { label: string; run: () => void }
  duration: number
}

interface ToastState {
  toasts: Toast[]
  push: (t: Omit<Toast, 'id' | 'duration'> & { duration?: number }) => number
  dismiss: (id: number) => void
}

let nextId = 1

export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (t) => {
    const id = nextId++
    const duration = t.duration ?? (t.kind === 'error' ? 6000 : 3200)
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id, duration }] }))
    return id
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}))

export const toast = {
  info: (title: string, description?: string) => useToasts.getState().push({ kind: 'info', title, description }),
  success: (title: string, description?: string) => useToasts.getState().push({ kind: 'success', title, description }),
  /** Success with an action button (e.g. Undo); stays a little longer so there is time to click. */
  undoable: (title: string, description: string | undefined, run: () => void, label = 'Undo') =>
    useToasts.getState().push({ kind: 'success', title, description, action: { label, run }, duration: 6500 }),
  error: (title: string, err?: unknown) =>
    useToasts.getState().push({
      kind: 'error',
      title,
      description: err == null ? undefined : err instanceof Error ? err.message : String(err),
    }),
}
