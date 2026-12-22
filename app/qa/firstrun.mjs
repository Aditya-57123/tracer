// First-run wizard, end to end, against a FRESH engine data dir (see qa/README.md).
//   node qa/firstrun.mjs --base http://localhost:1422 --engine http://127.0.0.1:8791 --folder <synthetic folder>
// /api/drives is replaced by one synthetic "drive" (the given folder), so nothing real is ever indexed.
import { chromium } from 'playwright'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`)
  return i > 0 ? process.argv[i + 1] : d
}
const BASE = arg('base', 'http://localhost:1422')
const ENGINE = arg('engine', 'http://127.0.0.1:8791')
const FOLDER = arg('folder')
if (!FOLDER) throw new Error('--folder <synthetic folder> is required')
const H = { 'X-Tracer-Token': 'dev', 'Content-Type': 'application/json' }
const engine = (p, init = {}) => fetch(ENGINE + p, { ...init, headers: H }).then((r) => r.json())

const before = await engine('/api/settings')
if (before.first_run_done) throw new Error('engine is not fresh (first_run_done is already true)')

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const problems = []
page.on('pageerror', (e) => problems.push(String(e)))
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
await page.route('**/api/drives', (r) =>
  r.fulfill({ json: [{ path: FOLDER, label: 'QA drive (Q:)', kind: 'fixed', free: 50e9, total: 250e9 }] }),
)
const shot = (n) => page.screenshot({ path: path.join(here, 'shots', `firstrun-${n}.png`) })

await page.goto(BASE + '/')
await page.getByRole('button', { name: /get started/i }).waitFor({ timeout: 30000 })
await shot('1-welcome')
await page.getByRole('button', { name: /get started/i }).click()
await page.getByText('QA drive (Q:)').waitFor()
const row = page.getByRole('button', { name: /QA drive/ })
if ((await row.getAttribute('aria-pressed')) !== 'true') await row.click() // paths on C: start unchecked (system drive)
await shot('2-folders')
await page.getByRole('button', { name: /start indexing/i }).click()
await page.waitForTimeout(2500)
await shot('3-indexing')
await page.getByRole('button', { name: /open tracer/i }).waitFor({ timeout: 15 * 60_000 })
await shot('4-done')
await page.getByRole('button', { name: /open tracer/i }).click()
await page.waitForTimeout(2500)
await shot('5-home')

const after = await engine('/api/settings')
const roots = await engine('/api/roots')
const stats = await engine('/api/stats')
await browser.close()
console.log({ first_run_done: after.first_run_done, roots: roots.map((r) => [r.label, r.kind, r.files]), files: stats.files })
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no console errors')
if (!after.first_run_done || !roots.length || !stats.files) process.exit(1)
