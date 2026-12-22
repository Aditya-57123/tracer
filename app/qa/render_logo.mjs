// Render public/favicon.svg to PNG (transparent background) with Playwright.
//   node qa/render_logo.mjs <out.png> [size]          -> one square PNG (used for the app icon)
//   node qa/render_logo.mjs --preview <out.png>       -> sizes 256/64/32/16 on dark and light, for checking
//   node qa/render_logo.mjs --sheet <out.png> a.svg b.svg ...  -> compare several candidate SVGs side by side
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const svg = fs.readFileSync(path.join(here, '..', 'public', 'favicon.svg'), 'utf8')
const src = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
const args = process.argv.slice(2)
const preview = args[0] === '--preview'
const out = path.resolve(preview || args[0] === '--sheet' ? args[1] : args[0])
const size = Number(args[1]) || 1024

const browser = await chromium.launch()
const page = await browser.newPage()
if (args[0] === '--sheet') {
  const files = args.slice(2)
  const uri = (f) => 'data:image/svg+xml;base64,' + fs.readFileSync(f).toString('base64')
  const row = (bg, fg) =>
    `<div style="background:${bg};padding:18px;display:flex;gap:36px">` +
    files
      .map(
        (f) =>
          `<div style="display:flex;flex-direction:column;align-items:center;gap:10px;font:600 15px system-ui;color:${fg}">` +
          `<img src="${uri(f)}" width="200" height="200"><div style="display:flex;gap:12px;align-items:center">` +
          [64, 32, 20].map((s) => `<img src="${uri(f)}" width="${s}" height="${s}">`).join('') +
          `</div>${path.basename(f, '.svg')}</div>`,
      )
      .join('') +
    '</div>'
  await page.setViewportSize({ width: 300 * files.length, height: 400 })
  await page.setContent(`<body style="margin:0;display:inline-block">${row('#141414', '#ddd')}${row('#f4f4f5', '#333')}</body>`)
  await page.locator('body').screenshot({ path: path.resolve(args[1]) })
} else if (preview) {
  const row = (bg) =>
    `<div style="background:${bg};padding:16px;display:flex;gap:20px;align-items:center">` +
    [256, 64, 32, 28, 16].map((s) => `<img src="${src}" width="${s}" height="${s}">`).join('') +
    '</div>'
  await page.setContent(`<body style="margin:0">${row('#111')}${row('#f4f4f5')}</body>`)
  await page.screenshot({ path: out, fullPage: true })
} else {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<body style="margin:0;background:transparent"><img src="${src}" width="${size}" height="${size}" style="display:block"></body>`,
  )
  await page.screenshot({ path: out, omitBackground: true })
}
await browser.close()
console.log('wrote', out)
