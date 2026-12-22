/**
 * Shared, theme-independent colours per area. Known areas get hand-picked
 * hues; anything else gets a stable colour from a hash of its name.
 * Mid-saturation values chosen to read well on both light and dark surfaces.
 */
const KNOWN: Record<string, string> = {
  personal: '#e8618c',
  office: '#4f8ef7',
  projects: '#8b6cf6',
  deployment: '#f08a3c',
  'design & logos': '#d65bd0',
  'software & installers': '#5b7cfa',
  'project data': '#2fb59a',
  telegram: '#2aa3e0',
  'code repos': '#64748b',
  'keys & secrets': '#e5484d',
  'photo library': '#e0a526',
  'old backups': '#a0826d',
  duplicates: '#9a8fb0',
  unsorted: '#8a8f98',
}

const PALETTE = [
  '#4f8ef7', '#e8618c', '#2fb59a', '#f08a3c', '#8b6cf6', '#e0a526', '#2aa3e0', '#d65bd0',
  '#5fb848', '#e5484d', '#14b8c4', '#c27a4a', '#7a86f0', '#b5a12b', '#d9739f', '#46a37a',
]

const cache = new Map<string, string>()

function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function areaColor(area: string | null | undefined): string {
  const key = (area || 'Unsorted').trim().toLowerCase()
  let c = cache.get(key)
  if (!c) {
    c = KNOWN[key] ?? PALETTE[hash(key) % PALETTE.length]
    cache.set(key, c)
  }
  return c
}

export const KNOWN_AREAS = [
  'Personal', 'Office', 'Projects', 'Deployment', 'Design & logos', 'Software & installers',
  'Project data', 'Telegram', 'Code repos', 'Keys & secrets', 'Photo library', 'Old backups',
  'Duplicates', 'Unsorted',
]
