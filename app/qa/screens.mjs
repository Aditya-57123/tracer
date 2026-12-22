// Visual QA: opens every Tracer view in Chromium for each theme and saves PNGs to qa/shots/.
//   node qa/screens.mjs [--themes dark,light] [--only home,files] [--base http://localhost:1421]
// Needs: the engine on ENGINE (default http://127.0.0.1:8790, token dev) with a synthetic index,
// and Vite on BASE started with VITE_TRACER_URL / VITE_TRACER_TOKEN pointing at that engine.
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : def
}
const BASE = arg('base', 'http://localhost:1421')
const ENGINE = arg('engine', 'http://127.0.0.1:8790')
const TOKEN = arg('token', 'dev')
const THEMES = arg('themes', 'dark,light,midnight,graphite,paper').split(',')
const ONLY = arg('only', '')?.split(',').filter(Boolean) ?? []
const OUT = path.join(here, 'shots')
fs.mkdirSync(OUT, { recursive: true })

const H = { 'X-Tracer-Token': TOKEN, 'Content-Type': 'application/json' }
const engine = (p, init = {}) => fetch(ENGINE + p, { ...init, headers: H }).then((r) => r.json())

// Synthetic drives for the first-run wizard (never show the real machine's drives).
const FAKE_DRIVES = [
  { path: 'C:\\', label: 'Windows (C:)', kind: 'fixed', free: 120e9, total: 512e9 },
  { path: 'E:\\', label: 'Archive (E:)', kind: 'fixed', free: 400e9, total: 1000e9 },
  { path: 'F:\\', label: 'Passport (F:)', kind: 'removable', free: 900e9, total: 2000e9 },
]

const settle = (page, ms = 700) => page.waitForTimeout(ms)
async function idle(page, ms = 900) {
  await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
  
  await settle(page, ms)
}

async function goto(page, hash, ms) {
  await page.evaluate((h) => (window.location.hash = h), hash)
  await idle(page, ms)
}

async function openViewerOn(page, hash) {
  await goto(page, hash)
  const card = page.locator('[data-index="0"]').first()
  await card.waitFor({ timeout: 8000 })
  await card.dblclick()
  await idle(page, 1400)
}

const SHOTS = [
  ['home', async (p) => goto(p, '#/home', 1200)],
  ['search', async (p) => goto(p, '#/search?q=proj', 1200)],
  ['search-ops', async (p) => goto(p, '#/search?q=' + encodeURIComponent('type:pdf in:Projects year:2024'), 1200)],
  ['search-photos', async (p) => goto(p, '#/search?q=beach%20sunset&mode=photos', 2500)],
  ['files-grid', async (p) => {
    await goto(p, '#/files')
    await p.evaluate(() => {}) // layout comes from persisted state (grid by default)
  }],
  ['files-list', async (p) => {
    await goto(p, '#/files?kind=Documents')
    await p.getByRole('radio', { name: /list/i }).first().click().catch(async () => {
      await p.locator('[aria-label*="List" i]').first().click().catch(() => {})
    })
    await idle(p)
  }],
  ['viewer-image', (p) => openViewerOn(p, '#/files?kind=Photos&q=goa')],
  ['viewer-pdf', (p) => openViewerOn(p, '#/files?q=' + encodeURIComponent('type:pdf invoice'))],
  ['viewer-docx', (p) => openViewerOn(p, '#/files?q=' + encodeURIComponent('type:docx resume'))],
  ['map-sunburst', async (p) => goto(p, '#/map', 2500)],
  ['map-treemap', async (p) => {
    await goto(p, '#/map', 1500)
    await p.getByRole('button', { name: /treemap/i }).first().click().catch(() => p.getByText(/treemap/i).first().click())
    await idle(p, 1500)
  }],
  ['map-graph', async (p) => {
    await goto(p, '#/map', 1500)
    await p.getByRole('radio', { name: /^graph$/i }).first().click().catch(() => p.getByText(/^graph$/i).first().click())
    await idle(p, 2500)
  }],
  ['map-galaxy', async (p) => {
    await goto(p, '#/map', 1500)
    await p.getByRole('radio', { name: /^galaxy$/i }).first().click().catch(() => p.getByText(/^galaxy$/i).first().click())
    await idle(p, 2500)
  }],
  ['folders', async (p) => {
    await goto(p, '#/folders', 1500)
    await p.locator('[role=treeitem][aria-level="2"] button').first().click().catch(() => {})
    await idle(p, 1200)
  }],
  ['timeline', async (p) => goto(p, '#/timeline', 1500)],
  ['dups', async (p) => goto(p, '#/dups', 1500)],
  ['settings-appearance', async (p) => goto(p, '#/settings/appearance')],
  ['settings-folders', async (p) => goto(p, '#/settings/folders')],
  ['settings-rules', async (p) => goto(p, '#/settings/rules')],
  ['settings-indexing', async (p) => goto(p, '#/settings/indexing')],
  ['palette', async (p) => {
    await goto(p, '#/home')
    await p.keyboard.press('Control+k')
    await settle(p, 300)
    await p.keyboard.type('goa', { delay: 40 })
    await idle(p, 1500)
  }],
  ['firstrun', async (p) => {
    // Wizard look: pretend this is a fresh install (mocked settings/roots/drives).
    await p.route('**/api/settings', async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const s = await engine('/api/settings')
      await route.fulfill({ json: { ...s, first_run_done: false } })
    })
    await p.route('**/api/roots', (route) => route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue())
    await p.reload()
    await idle(p, 1500)
  }],
  ['firstrun-folders', async (p) => {
    await p.getByRole('button', { name: /get started/i }).click()
    await idle(p, 1200)
  }],
]

const logs = []
const browser = await chromium.launch()
try {
  for (const theme of THEMES) {
    await engine('/api/settings', { method: 'PUT', body: JSON.stringify({ theme, first_run_done: true }) })
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    await ctx.addInitScript((t) => {
      const cur = JSON.parse(localStorage.getItem('tracer-ui') || '{"state":{},"version":1}')
      cur.state.theme = t
      localStorage.setItem('tracer-ui', JSON.stringify(cur))
    }, theme)
    await ctx.route('**/api/drives', (r) => r.fulfill({ json: FAKE_DRIVES }))
    const page = await ctx.newPage()
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') logs.push({ theme, type: m.type(), text: m.text().slice(0, 400) })
    })
    page.on('pageerror', (e) => logs.push({ theme, type: 'pageerror', text: String(e).slice(0, 600) }))
    page.on('requestfailed', (r) => {
      const err = r.failure()?.errorText ?? ''
      if (!/ERR_ABORTED/.test(err)) logs.push({ theme, type: 'requestfailed', text: `${r.url()} ${err}` })
    })
    page.on('response', (r) => {
      if (r.status() >= 400) logs.push({ theme, type: 'http', text: `${r.status()} ${r.url()}` })
    })
    await page.goto(BASE + '/#/home')
    await idle(page, 1500)
    for (const [name, fn] of SHOTS) {
      if (ONLY.length && !ONLY.includes(name)) continue
      try {
        await page.keyboard.press('Escape').catch(() => {})
        await fn(page)
        await page.screenshot({ path: path.join(OUT, `${theme}-${name}.png`) })
        console.log('shot', theme, name)
      } catch (e) {
        logs.push({ theme, type: 'script', text: `${name}: ${String(e).slice(0, 300)}` })
        console.log('FAILED', theme, name, String(e).slice(0, 200))
      }
    }
    await ctx.close()
  }
} finally {
  await browser.close()
  await engine('/api/settings', { method: 'PUT', body: JSON.stringify({ theme: 'dark' }) }).catch(() => {})
}
fs.writeFileSync(path.join(OUT, 'console.json'), JSON.stringify(logs, null, 2))
const uniq = [...new Set(logs.map((l) => `${l.type}: ${l.text}`))]
console.log(`\n${uniq.length} distinct console/network problems` + (uniq.length ? ':\n' + uniq.slice(0, 40).join('\n') : ''))
