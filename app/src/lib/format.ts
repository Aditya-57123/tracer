const nf = new Intl.NumberFormat()
const cf = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

export const fmtNum = (n: number | null | undefined) => (n == null ? '–' : nf.format(n))
export const fmtCompact = (n: number | null | undefined) => (n == null ? '–' : n < 10000 ? nf.format(n) : cf.format(n))

export function fmtBytes(b: number | null | undefined, digits = 1): string {
  if (b == null || isNaN(b)) return '–'
  if (b < 1024) return `${b} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let v = b / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(digits)} ${units[i]}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const monthName = (m: number, long = false) => (long ? MONTHS_LONG : MONTHS)[(m - 1 + 12) % 12]

/** "2024-06-03" -> "3 Jun 2024" */
export function fmtDate(d: string | null | undefined): string {
  if (!d) return '–'
  const [y, m, day] = d.split('-').map(Number)
  if (!y) return d
  if (!m) return String(y)
  if (!day) return `${monthName(m)} ${y}`
  return `${day} ${monthName(m)} ${y}`
}

/** ISO timestamp / epoch seconds -> relative "3 min ago" */
export function fmtRelative(t: string | number | null | undefined): string {
  if (t == null || t === '') return 'never'
  const ms = typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t)
  if (isNaN(ms)) return String(t)
  const diff = (Date.now() - ms) / 1000
  if (diff < 0) return 'just now'
  if (diff < 45) return 'just now'
  if (diff < 3600) return `${Math.round(diff / 60)} min ago`
  if (diff < 86400) return `${Math.round(diff / 3600)} h ago`
  if (diff < 86400 * 30) return `${Math.round(diff / 86400)} d ago`
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export function fmtDuration(sec: number): string {
  if (!isFinite(sec) || sec < 0) return ''
  if (sec < 60) return `${Math.round(sec)}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`
  return `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m`
}

export const pct = (done: number, total: number) => (total > 0 ? Math.min(100, (done / total) * 100) : 0)

export function plural(n: number, one: string, many = one + 's') {
  return `${fmtNum(n)} ${n === 1 ? one : many}`
}

/** Last path segment of a Windows or POSIX path. */
export const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
