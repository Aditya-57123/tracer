/** Canvas label truncation with an ellipsis (cached per font/text/width). */
const truncCache = new Map<string, string>()
export function truncate(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (maxW < 12) return ''
  const key = `${ctx.font}|${text}|${Math.floor(maxW)}`
  const hit = truncCache.get(key)
  if (hit !== undefined) return hit
  let out = text
  if (ctx.measureText(text).width > maxW) {
    let lo = 0
    let hi = text.length
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid
      else hi = mid - 1
    }
    out = lo > 0 ? text.slice(0, lo) + '…' : ''
  }
  if (truncCache.size > 5000) truncCache.clear()
  truncCache.set(key, out)
  return out
}
