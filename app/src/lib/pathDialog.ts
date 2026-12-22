import { create } from 'zustand'

export interface PathRequest {
  title: string
  /** Runs on submit; throw (or return a message) to keep the dialog open with an error. */
  submit?: (path: string) => Promise<void | string> | void | string
  resolve: (path: string | null) => void
}

export const usePathDialog = create<{ req: PathRequest | null }>(() => ({ req: null }))

/** In-app "type a folder path" dialog: the browser fallback for the native folder picker. */
export function askFolderPath(title: string, submit?: PathRequest['submit']): Promise<string | null> {
  return new Promise((resolve) => {
    usePathDialog.getState().req?.resolve(null)
    usePathDialog.setState({ req: { title, submit, resolve } })
  })
}
