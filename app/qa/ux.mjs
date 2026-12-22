// UX / robustness / a11y pass over a SYNTHETIC index (see qa/README.md).
//   node qa/ux.mjs [--base http://localhost:1430] [--engine http://127.0.0.1:8810] [--only sizes,down,...]
// Screenshots go to qa/shots/ux/, findings to qa/shots/ux/report.json (and a summary on stdout).
// Scenarios: themes, sizes, slow, down, splash, empty, huge, viewer, palette, select, map, timeline,
//            settings, keyboard.  Never point this at a real index.
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`)
  return i > 0 ? process.argv[i + 1] : d
}
const BASE = arg('base', 'http://localhost:1430')
const ENGINE = arg('engine', 'http://127.0.0.1:8810')
const ONLY = (arg('only', '') || '').split(',').filter(Boolean)
const OUT = path.join(here, 'shots', 'ux')
fs.mkdirSync(OUT, { recursive: true })
const H = { 'X-Tracer-Token': 'dev', 'Content-Type': 'application/json' }
const engine = (p, init = {}) => fetch(ENGINE + p, { ...init, headers: H }).then((r) => r.json())
const FAKE_DRIVES = [
  { path: 'C:\\', label: 'Windows (C:)', kind: 'fixed', free: 120e9, total: 512e9 },
  { path: 'E:\\', label: 'Archive (E:)', kind: 'fixed', free: 400e9, total: 1000e9 },
]

const report = { console: [], a11y: [], contrast: [], focus: [], perf: [], checks: [] }
const check = (name, ok, detail = '') => {
  report.checks.push({ name, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

const browser = await chromium.launch()

async function newPage({ w = 1440, h = 900, theme = 'dark', density = 'comfortable', block = false, realSettings = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })
  await ctx.addInitScript(
    ([t, d]) => {
      if (sessionStorage.getItem('qa-init')) return // only the first load, so reload tests see real persistence
      sessionStorage.setItem('qa-init', '1')
      const cur = JSON.parse(localStorage.getItem('tracer-ui') || '{"state":{},"version":1}')
      cur.state.theme = t
      cur.state.density = d
      localStorage.setItem('tracer-ui', JSON.stringify(cur))
    },
    [theme, density],
  )
  await ctx.route('**/api/drives', (r) => r.fulfill({ json: FAKE_DRIVES }))
  // the app saves appearance to the engine; keep the theme under test
  if (!realSettings) await ctx.route('**/api/settings', async (r) => {
    if (r.request().method() === 'GET') {
      const s = await engine('/api/settings')
      return r.fulfill({ json: { ...s, theme, density, first_run_done: true } })
    }
    return r.fulfill({ json: {} })
  })
  const page = await ctx.newPage()
  const tag = `${theme} ${w}x${h}`
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') report.console.push({ tag, type: m.type(), text: m.text().slice(0, 300) })
  })
  page.on('pageerror', (e) => report.console.push({ tag, type: 'pageerror', text: String(e).slice(0, 400) }))
  if (!block) {
    await page.goto(BASE + '/#/home')
    await page.waitForSelector('nav button', { timeout: 30000 })
    await page.waitForTimeout(800)
  }
  return { ctx, page }
}

const idle = async (page, ms = 700) => {
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {})
  await page.waitForTimeout(ms)
}
const go = async (page, hash, ms = 900) => {
  await page.evaluate((h) => (window.location.hash = h), hash)
  await idle(page, ms)
}
const shot = (page, name, full = false) => page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: full })

/** Interactive elements without an accessible name; text with contrast below AA; offscreen overflow. */
async function audit(page, tag) {
  const res = await page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05
    }
    const name = (el) =>
      (el.getAttribute('aria-label') ||
        (el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.textContent) ||
        el.textContent ||
        el.getAttribute('title') ||
        el.getAttribute('placeholder') ||
        (el.id && document.querySelector(`label[for="${el.id}"]`)?.textContent) ||
        el.closest('label')?.textContent ||
        '').trim()
    const unnamed = []
    for (const el of document.querySelectorAll('button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=radio],[role=switch],[role=menuitem],[tabindex="0"]')) {
      if (!vis(el) || el.closest('[aria-hidden=true]')) continue
      if (!name(el)) unnamed.push(el.outerHTML.slice(0, 160))
    }
    // contrast
    const parse = (c) => {
      const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c)
      if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]]
      // Chrome may report color(srgb r g b / a) or oklab for color-mix results: probe through a canvas
      const cv = document.createElement('canvas')
      cv.width = cv.height = 1
      const x = cv.getContext('2d')
      x.fillStyle = c
      x.fillRect(0, 0, 1, 1)
      const d = x.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2], d[3] / 255]
    }
    const lum = ([r, g, b]) => {
      const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const over = (c, b) => [0, 1, 2].map((i) => c[i] * c[3] + b[i] * (1 - c[3])).concat(1)
    const bgOf = (el) => {
      const layers = []
      for (let e = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e)
        if (cs.backgroundImage !== 'none' && !cs.backgroundImage.startsWith('linear-gradient(90deg')) return null // images/gradients: skip
        const c = parse(cs.backgroundColor)
        if (c[3] > 0) layers.push(c)
        if (c[3] >= 1) break
      }
      let b = [255, 255, 255, 1]
      for (const c of layers.reverse()) b = over(c, b)
      return b
    }
    const low = []
    const seen = new Set()
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let n
    while ((n = walker.nextNode())) {
      const t = n.textContent.trim()
      if (!t) continue
      const el = n.parentElement
      if (!el || !vis(el) || el.closest('[aria-hidden=true],svg,canvas,[disabled],:disabled,kbd')) continue
      let op = 1
      for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity)
      if (op < 0.95) continue // faded on purpose (stale data, disabled)
      const cs = getComputedStyle(el)
      const bg = bgOf(el)
      if (!bg) continue
      const fg = over(parse(cs.color), bg)
      const L1 = lum(fg), L2 = lum(bg)
      const cr = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
      const size = parseFloat(cs.fontSize)
      const big = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700)
      if (cr < (big ? 3 : 4.5)) {
        const key = `${cs.color}|${bg.join(',')}`
        if (seen.has(key)) continue
        seen.add(key)
        low.push({ text: t.slice(0, 40), ratio: Math.round(cr * 100) / 100, color: cs.color, cls: el.className?.toString?.().slice(0, 90) })
      }
    }
    // horizontal overflow of the page itself
    const overflow = document.documentElement.scrollWidth > window.innerWidth + 1
    return { unnamed, low, overflow }
  })
  for (const u of res.unnamed) report.a11y.push({ tag, el: u })
  for (const l of res.low) report.contrast.push({ tag, ...l })
  if (res.overflow) check(`${tag}: no page-level horizontal overflow`, false)
  return res
}

/** Tab through the page and flag focused elements with no visible focus indicator. */
async function tabWalk(page, tag, steps = 45) {
  await page.evaluate(() => document.activeElement?.blur())
  const out = []
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press('Tab')
    const r = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const cs = getComputedStyle(el)
      const visible =
        (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none')
      return { desc: `${el.tagName.toLowerCase()} ${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}`, visible }
    })
    if (!r) continue
    out.push(r.desc)
    if (!r.visible) report.focus.push({ tag, el: r.desc })
  }
  return out
}

const scenarios = {
  async themes() {
    for (const theme of ['light', 'dark', 'midnight', 'graphite', 'paper']) {
      const { ctx, page } = await newPage({ theme })
      for (const [name, hash] of [
        ['home', '#/home'],
        ['files', '#/files'],
        ['search', '#/search?q=invoice'],
        ['map', '#/map'],
        ['timeline', '#/timeline'],
        ['dups', '#/dups'],
        ['folders', '#/folders'],
        ['settings', '#/settings/appearance'],
        ['indexing', '#/settings/indexing'],
      ]) {
        await go(page, hash, 1400)
        await shot(page, `theme-${theme}-${name}`)
        await audit(page, `${theme} ${name}`)
      }
      await ctx.close()
    }
  },

  async sizes() {
    for (const [w, h] of [[960, 600], [1280, 800], [1920, 1080], [2560, 1440]]) {
      const { ctx, page } = await newPage({ w, h })
      for (const [name, hash] of [
        ['home', '#/home'],
        ['files', '#/files'],
        ['map', '#/map'],
        ['search', '#/search?q=report'],
        ['timeline', '#/timeline'],
        ['settings', '#/settings/folders'],
      ]) {
        await go(page, hash, 1500)
        await shot(page, `size-${w}-${name}`)
        await audit(page, `${w}x${h} ${name}`)
      }
      // selection bar + viewer at this size
      await go(page, '#/files')
      await page.locator('[data-index="0"]').first().click()
      await page.locator('[data-index="2"]').first().click({ modifiers: ['Shift'] })
      await page.waitForTimeout(400)
      await shot(page, `size-${w}-selection`)
      await page.locator('[data-index="0"]').first().dblclick()
      await idle(page, 1200)
      await shot(page, `size-${w}-viewer`)
      await ctx.close()
    }
  },

  async slow() {
    const { ctx, page } = await newPage()
    await ctx.route(ENGINE + '/api/**', async (r) => {
      await new Promise((res) => setTimeout(res, 2500))
      r.fallback()
    })
    for (const [name, hash] of [['files', '#/files?kind=Documents'], ['home', '#/home?x=1'], ['map', '#/map'], ['timeline', '#/timeline?year=2024']]) {
      await page.evaluate((h) => (window.location.hash = h), hash)
      await page.waitForTimeout(700)
      await shot(page, `slow-${name}`)
    }
    await ctx.close()
  },

  async down() {
    const { ctx, page } = await newPage()
    await go(page, '#/files')
    await ctx.route(ENGINE + '/api/**', (r) => r.abort('connectionrefused'))
    await go(page, '#/files?kind=Photos', 1500)
    await page.waitForTimeout(1500)
    const banner = await page.getByRole('alert').filter({ hasText: /lost connection/i }).count()
    check('engine down mid-session shows a banner', banner > 0)
    await shot(page, 'down-banner')
    await ctx.unroute(ENGINE + '/api/**')
    await page.waitForTimeout(9000)
    const gone = (await page.getByRole('alert').filter({ hasText: /lost connection/i }).count()) === 0
    check('banner clears and data reloads when the engine is back', gone)
    await shot(page, 'down-recovered')
    await ctx.close()
  },

  async splash() {
    const { ctx, page } = await newPage({ block: true })
    await ctx.route(ENGINE + '/api/**', (r) => r.abort('connectionrefused'))
    await page.goto(BASE + '/#/home')
    await page.waitForTimeout(3000)
    await shot(page, 'splash-early')
    await page.getByRole('button', { name: /try again/i }).waitFor({ timeout: 45000 })
    await shot(page, 'splash-stuck')
    await ctx.unroute(ENGINE + '/api/**')
    await page.getByRole('button', { name: /try again/i }).click()
    const ok = await page.locator('nav button').first().waitFor({ timeout: 8000 }).then(() => true, () => false)
    check('splash: Try again connects once the engine is up', ok)
    await ctx.close()
  },

  async empty() {
    const { ctx, page } = await newPage({ block: true })
    const E = '/api/'
    const empty = {
      stats: { files: 0, size: '0 B', size_bytes: 0, roots: [], docs: { done: 0, total: 0 }, ocr: { done: 0, total: 0 }, ai: { done: 0, total: 0 }, dups: { files: 0, wasted: 0 }, areas: [] },
      files: { total: 0, items: [] },
      facets: { area: [], project: [], kind: [], source: [], ext: [], year: [], tag: [], total: { n: 0, s: 0 } },
      'map/tree': { name: 'All', n: 0, s: 0, children: [] },
      'map/graph': { nodes: [], edges: [] },
      timeline: [],
      dups: { total_groups: 0, wasted: 0, groups: [] },
      roots: [],
      folders: { here: { n: 0, s: 0 }, folders: [] },
      jobs: [],
      suggest: { files: [], folders: [], facets: [], photos: [] },
    }
    await ctx.route(ENGINE + E + '**', (r) => {
      const p = new URL(r.request().url()).pathname.replace(E, '')
      if (p in empty && r.request().method() === 'GET') return r.fulfill({ json: empty[p] })
      return r.fallback()
    })
    await page.goto(BASE + '/#/home')
    await page.waitForSelector('nav button')
    for (const [name, hash] of [['home', '#/home'], ['files', '#/files'], ['map', '#/map'], ['timeline', '#/timeline'], ['dups', '#/dups'], ['folders', '#/folders'], ['search', '#/search?q=nothing'], ['settings', '#/settings/folders']]) {
      await go(page, hash, 900)
      await shot(page, `empty-${name}`)
      await audit(page, `empty ${name}`)
    }
    await ctx.close()
  },

  async huge() {
    const { ctx, page } = await newPage({ block: true })
    const TOTAL = 100_000
    const sample = (await engine('/api/files?limit=200&sort=date')).items
    await ctx.route(ENGINE + '/api/**', async (r) => {
      const u = new URL(r.request().url())
      if (u.pathname === '/api/files') {
        const off = Number(u.searchParams.get('offset') || 0)
        const lim = Number(u.searchParams.get('limit') || 200)
        const items = []
        for (let i = off; i < Math.min(TOTAL, off + lim); i++) {
          const s = sample[i % sample.length]
          items.push({ ...s, id: s.id, name: `${String(i).padStart(6, '0')} ${s.name}` })
        }
        return r.fulfill({ json: { total: TOTAL, items } })
      }
      if (u.pathname === '/api/stats') {
        const s = await engine('/api/stats')
        return r.fulfill({ json: { ...s, files: 1_234_567, size_bytes: 9.87e12, size: '8.98 TB', dups: { files: 45678, wasted: 1.3e11 }, areas: s.areas.map((a) => ({ ...a, n: a.n * 1789, s: a.s * 1789 })) } })
      }
      return r.fallback()
    })
    await page.goto(BASE + '/#/home')
    await page.waitForSelector('nav button')
    await idle(page, 1500)
    await shot(page, 'huge-home')
    await go(page, '#/files', 1500)
    await shot(page, 'huge-files')
    // scroll performance: long tasks + frame gaps while scrolling the virtual grid
    const perf = await page.evaluate(async () => {
      const el = document.querySelector('[aria-label="Files"]')
      const long = []
      const po = new PerformanceObserver((l) => l.getEntries().forEach((e) => long.push(e.duration)))
      po.observe({ type: 'longtask', buffered: false })
      const frames = []
      let last = performance.now()
      const t0 = last
      await new Promise((res) => {
        const step = () => {
          const now = performance.now()
          frames.push(now - last)
          last = now
          el.scrollTop += 140
          if (now - t0 < 4000) requestAnimationFrame(step)
          else res()
        }
        requestAnimationFrame(step)
      })
      // a big jump
      el.scrollTop = el.scrollHeight * 0.6
      await new Promise((r) => setTimeout(r, 1200))
      po.disconnect()
      frames.sort((a, b) => a - b)
      return {
        frames: frames.length,
        fps: Math.round((frames.length / 4) * 10) / 10,
        p95: Math.round(frames[Math.floor(frames.length * 0.95)]),
        longTasks: long.length,
        longest: Math.round(Math.max(0, ...long)),
      }
    })
    report.perf.push({ name: '100k grid scroll', ...perf })
    console.log('perf', perf)
    check('100k grid scroll ≥ 50 fps', perf.fps >= 50, JSON.stringify(perf))
    await shot(page, 'huge-files-jump')
    await page.getByRole('radio', { name: 'List' }).click()
    await idle(page, 800)
    await shot(page, 'huge-list')
    await ctx.close()
  },

  async viewer() {
    const { ctx, page } = await newPage()
    const open = async (name, q, patch) => {
      const res = await engine('/api/files?limit=5&q=' + encodeURIComponent(q))
      const f = res.items[0]
      if (!f) return check(`viewer ${name}: a file for "${q}"`, false)
      if (patch) {
        await ctx.route(new RegExp(`/api/file/${f.id}(\\?|$)`), async (r) => {
          const d = await engine(`/api/file/${f.id}`)
          r.fulfill({ json: { ...d, ...patch } })
        })
      }
      await page.evaluate(([id]) => {
        window.__tracerOpen?.(id)
      }, [f.id])
      // open through the UI: search list in Files, double-click the first card
      await go(page, '#/files?q=' + encodeURIComponent(q), 1000)
      await page.locator('[data-index="0"]').first().dblclick()
      await idle(page, 1800)
      await shot(page, `viewer-${name}`)
      await audit(page, `viewer ${name}`)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
    }
    await open('image', 'type:jpg goa')
    await open('video', 'test pattern clip')
    await open('audio', 'tone sample')
    await open('pdf', 'type:pdf invoice')
    await open('docx', 'type:docx')
    await open('xlsx', 'type:xlsx')
    await open('pptx', 'type:pptx')
    await open('code', 'type:md')
    await open('secret', 'type:pem')
    await open('cloud', 'type:docx report', { cloud: 1 })
    await open('offline', 'type:pdf', { online: 0 })
    await open('longname', 'extremely long file name')
    await open('rtl', 'تقرير')
    await open('emoji', 'Party pics')
    // missing file: id that does not exist
    await page.evaluate(() => {})
    await ctx.route(/\/api\/file\/\d+(\?|$)/, (r) => r.fulfill({ status: 404, json: { detail: 'not found' } }))
    await go(page, '#/files?q=' + encodeURIComponent('will be deleted'), 900)
    await page.locator('[data-index="0"]').first().dblclick()
    await idle(page, 1200)
    await shot(page, 'viewer-missing')
    await ctx.unroute(/\/api\/file\/\d+(\?|$)/)
    await page.keyboard.press('Escape')
    // prev/next across pages: open item 199 of a sorted list and step right into page 2
    await go(page, '#/files', 1200)
    await page.locator('[data-index="0"]').first().click()
    await page.keyboard.press('End')
    await page.waitForTimeout(800)
    await page.keyboard.press('Enter')
    await idle(page, 1200)
    const counter = await page.locator('[role=dialog] > header').innerText()
    check('viewer shows position across the whole list', /\d[\d,]* \/ \d/.test(counter), counter.replace(/\n/g, ' | '))
    await page.keyboard.press('ArrowLeft')
    await idle(page, 1000)
    const counter2 = await page.locator('[role=dialog] > header').innerText()
    check('viewer ← moves to the previous file', counter2 !== counter, counter2.replace(/\n/g, ' | '))
    // focus is trapped in the dialog
    for (let i = 0; i < 12; i++) await page.keyboard.press('Tab')
    const inside = await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))
    check('viewer keeps keyboard focus inside', inside)
    await shot(page, 'viewer-nav')
    await ctx.close()
  },

  async palette() {
    const { ctx, page } = await newPage()
    await page.keyboard.press('Control+k')
    await page.waitForTimeout(300)
    await shot(page, 'palette-empty')
    await page.keyboard.type('inv', { delay: 60 })
    await idle(page, 900)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await shot(page, 'palette-typing')
    await page.keyboard.press('Control+a')
    await page.keyboard.type('zzqxv nothing here', { delay: 20 })
    await idle(page, 900)
    await shot(page, 'palette-noresults')
    await page.keyboard.press('Control+a')
    await page.keyboard.type('>theme', { delay: 20 })
    await page.waitForTimeout(300)
    await shot(page, 'palette-commands')
    for (let i = 0; i < 8; i++) await page.keyboard.press('Tab')
    const inside = await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))
    check('palette keeps focus inside', inside)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    check('Esc closes palette', (await page.locator('[role=dialog]').count()) === 0)
    // error state
    await ctx.route(ENGINE + '/api/suggest**', (r) => r.fulfill({ status: 500, json: { detail: 'boom' } }))
    await page.keyboard.press('Control+k')
    await page.keyboard.type('error case', { delay: 20 })
    await idle(page, 1500)
    await shot(page, 'palette-error')
    await page.keyboard.press('Escape')
    // operators
    await go(page, '#/search?q=' + encodeURIComponent('type:pdf year:2024 invoice'), 1500)
    await shot(page, 'search-ops')
    await go(page, '#/search?q=' + encodeURIComponent('qqqzzz nomatch'), 1200)
    await shot(page, 'search-none')
    await ctx.close()
  },

  async select() {
    const { ctx, page } = await newPage()
    await go(page, '#/files?kind=Photos&kind=Documents&year=2024')
    await shot(page, 'filters-combo')
    await page.locator('[data-index="1"]').first().click()
    await page.locator('[data-index="4"]').first().click({ modifiers: ['Shift'] })
    await page.getByRole('button', { name: 'Add tag' }).click()
    await page.keyboard.type('qa-tag')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(700)
    await shot(page, 'select-tagged')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Remove tag' }).click()
    await page.waitForTimeout(300)
    await page.getByRole('button', { name: /qa-tag/ }).first().click()
    await page.waitForTimeout(700)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Clear all' }).click().catch(() => {})
    await idle(page)
    check('Clear all removes filters', !(await page.evaluate(() => location.hash.includes('kind='))))
    await page.setViewportSize({ width: 960, height: 600 })
    await go(page, '#/files?area=Office')
    await page.locator('[data-index="0"]').first().click({ button: 'right' })
    await page.waitForTimeout(300)
    await shot(page, 'select-context-960')
    await ctx.close()
  },

  async map() {
    const { ctx, page } = await newPage()
    await go(page, '#/map', 2000)
    await shot(page, 'map-sunburst')
    const first = page.locator('aside ul button').first()
    await first.click()
    await idle(page, 900)
    await shot(page, 'map-drill')
    await page.getByRole('button', { name: /filter by this/i }).click()
    await idle(page, 1200)
    await shot(page, 'map-filtered')
    await page.getByRole('button', { name: /open files/i }).click()
    await idle(page, 1200)
    check('map: Open files goes to Files', await page.evaluate(() => location.hash.startsWith('#/files')))
    await page.goBack()
    await idle(page, 1500)
    await page.getByRole('radio', { name: /graph/i }).click()
    await idle(page, 4000)
    await shot(page, 'map-graph')
    await page.setViewportSize({ width: 960, height: 600 })
    await idle(page, 1500)
    await shot(page, 'map-graph-960')
    await ctx.close()
  },

  async timeline() {
    const { ctx, page } = await newPage()
    await go(page, '#/timeline', 1500)
    const box = await page.locator('svg[aria-label^="Files per month"]').boundingBox()
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height / 2)
    await page.waitForTimeout(300)
    await shot(page, 'timeline-hover')
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()
    await idle(page, 1000)
    await shot(page, 'timeline-brushed')
    check('timeline brush sets from/to', await page.evaluate(() => /from=.*to=/.test(location.hash)))
    await ctx.close()
  },

  async settings() {
    const before = await engine('/api/settings')
    await engine('/api/settings', { method: 'PUT', body: JSON.stringify({ ...before, first_run_done: true, theme: 'dark', accent: '#6d8cff', density: 'comfortable' }) })
    const { ctx, page } = await newPage({ realSettings: true })
    await go(page, '#/settings/folders')
    await page.getByRole('button', { name: /add folder/i }).first().click()
    await page.waitForTimeout(400)
    await shot(page, 'settings-addfolder')
    await page.keyboard.type('Z:\\does\\not\\exist')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1200)
    await shot(page, 'settings-addfolder-error')
    await page.keyboard.press('Escape')
    await go(page, '#/settings/rules', 1200)
    const ta = page.getByRole('textbox', { name: 'Rules JSON' })
    await ta.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(',,')
    await page.waitForTimeout(300)
    await shot(page, 'settings-rules-invalid')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await ctx.route(ENGINE + '/api/rules', (r) =>
      r.request().method() === 'PUT'
        ? r.fulfill({ status: 422, json: { detail: [{ loc: ['body', 'areas', 0], msg: 'Input should be a valid string' }] } })
        : r.fallback(),
    )
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' ')
    await page.keyboard.press('Control+s')
    await page.waitForTimeout(800)
    await shot(page, 'settings-rules-engine-error')
    await go(page, '#/settings/appearance')
    await page.getByRole('button', { name: /^Paper/ }).click()
    await page.getByRole('button', { name: 'Teal' }).click()
    await page.getByRole('button', { name: /^Compact/ }).click()
    await page.waitForTimeout(300)
    await page.reload()
    await idle(page, 1200)
    const ui = await page.evaluate(() => JSON.parse(localStorage.getItem('tracer-ui')).state)
    check('appearance persists across reload', ui.theme === 'paper' && ui.accent === '#14b8a6' && ui.density === 'compact', JSON.stringify(ui))
    await shot(page, 'settings-appearance-paper-teal')
    await go(page, '#/settings/indexing')
    await shot(page, 'settings-indexing')
    await ctx.close()
    await engine('/api/settings', { method: 'PUT', body: JSON.stringify({ ...before, first_run_done: true }) })
  },

  async keyboard() {
    for (const theme of ['dark', 'light']) {
      const { ctx, page } = await newPage({ theme })
      for (const [name, hash] of [['home', '#/home'], ['files', '#/files'], ['settings', '#/settings/appearance'], ['map', '#/map'], ['folders', '#/folders']]) {
        await go(page, hash, 1200)
        const order = await tabWalk(page, `${theme} ${name}`)
        if (theme === 'dark') report.checks.push({ name: `tab order ${name}`, ok: true, detail: order.slice(0, 25).join(' → ') })
      }
      await go(page, '#/files', 1200)
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await shot(page, `keyboard-${theme}-focus`)
      await ctx.close()
    }
  },
}

try {
  for (const [name, fn] of Object.entries(scenarios)) {
    if (ONLY.length && !ONLY.includes(name)) continue
    console.log(`\n== ${name}`)
    try {
      await fn()
    } catch (e) {
      check(`scenario ${name} ran`, false, String(e).slice(0, 900))
    }
  }
} finally {
  await browser.close()
}
const dedupe = (a, k) => [...new Map(a.map((x) => [k(x), x])).values()]
report.a11y = dedupe(report.a11y, (x) => x.el)
report.focus = dedupe(report.focus, (x) => x.el)
report.contrast = dedupe(report.contrast, (x) => `${x.tag.split(' ')[0]}|${x.color}|${x.cls}`)
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2))
const uniqConsole = [...new Set(report.console.map((c) => `${c.type}: ${c.text}`))]
console.log(`\nconsole: ${uniqConsole.length} distinct`, uniqConsole.slice(0, 20))
console.log(`unnamed controls: ${report.a11y.length}`, report.a11y.slice(0, 15))
console.log(`low contrast: ${report.contrast.length}`, report.contrast.slice(0, 25))
console.log(`no focus ring: ${report.focus.length}`, report.focus.slice(0, 15))
console.log(`checks failed: ${report.checks.filter((c) => !c.ok).length}`)
