import { isTauri } from './api'
import { toast } from './toast'
import { askFolderPath } from './pathDialog'

/**
 * Ask the user for a folder: native dialog in Tauri, an in-app path dialog in a browser.
 * `submit` (optional) runs with the chosen path; if it throws, the browser dialog stays open
 * and shows the error inline (in Tauri the error is shown as a toast).
 */
export async function pickFolder(title = 'Choose a folder to index', submit?: (path: string) => Promise<void>): Promise<string | null> {
  if (isTauri) {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const res = await open({ directory: true, multiple: false, title })
      const p = !res ? null : Array.isArray(res) ? (res[0] ?? null) : res
      if (p && submit) {
        try {
          await submit(p)
        } catch (e) {
          toast.error('Could not add the folder', e)
          return null
        }
      }
      return p
    } catch {
      /* fall through to the in-app dialog */
    }
  }
  return askFolderPath(title, submit)
}
