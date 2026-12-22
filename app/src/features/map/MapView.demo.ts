/**
 * Synthetic data for reasoning about / previewing MapView without an engine.
 * Every name here is made up. Usage (e.g. in a scratch page):
 *
 *   <MapView query="" fetchJson={demoFetchJson} onFilter={console.log} onOpenFiles={console.log} areaColor={areaColor} />
 */
import type { MapGraphData, MapTreeNode } from './types'

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const AREAS = ['Personal', 'Office', 'Projects', 'Design & logos', 'Photo library', 'Old backups', 'Unsorted']
const DRIVES = ['Laptop', 'Data drive', 'Backup disk']
const WORDS = ['alpha', 'birch', 'cobalt', 'delta', 'ember', 'fjord', 'garnet', 'harbor', 'iris', 'juniper', 'kestrel', 'lumen', 'mesa', 'nimbus', 'onyx', 'prism']

/** ~`target` tree nodes: Drive -> Area -> Project -> Folder (+ sub-folder), totals consistent. */
export function makeDemoTree(target = 5000, seed = 7): MapTreeNode {
  const r = rng(seed)
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]
  let count = 0
  const perFolder = Math.max(1, Math.round(target / (DRIVES.length * AREAS.length * 6 * 8)))
  const drives: MapTreeNode[] = DRIVES.map((drive) => {
    const areas: MapTreeNode[] = AREAS.filter(() => r() > 0.15).map((area) => {
      const projects: MapTreeNode[] = Array.from({ length: 2 + Math.floor(r() * 8) }, (_, pi) => {
        const pname = `${pick(WORDS)}-${pick(WORDS)} ${pi + 1}`
        const folders: MapTreeNode[] = Array.from({ length: 2 + Math.floor(r() * 10 * perFolder) }, (_, fi) => {
          const fname = `${pick(WORDS)}_${2015 + Math.floor(r() * 10)}_${fi}`
          const n = 1 + Math.floor(r() ** 3 * 4000)
          const s = n * (20_000 + r() * 8_000_000)
          count++
          return { name: fname, type: 'folder', key: `${pname}/${fname}`, n, s }
        })
        // Some loose files directly in the project (not in a sub-folder).
        const looseN = Math.floor(r() * 50)
        const n = folders.reduce((a, f) => a + f.n, 0) + looseN
        const s = folders.reduce((a, f) => a + f.s, 0) + looseN * 150_000
        count++
        return { name: pname, type: 'project', key: pname, n, s, children: folders }
      })
      const n = projects.reduce((a, p) => a + p.n, 0)
      const s = projects.reduce((a, p) => a + p.s, 0)
      count++
      return { name: area, type: 'area', key: area, n, s, children: projects }
    })
    const n = areas.reduce((a, x) => a + x.n, 0)
    const s = areas.reduce((a, x) => a + x.s, 0)
    count++
    return { name: drive, type: 'source', key: drive, n, s, children: areas }
  })
  void count
  return {
    name: 'All',
    n: drives.reduce((a, d) => a + d.n, 0),
    s: drives.reduce((a, d) => a + d.s, 0),
    children: drives,
  }
}

/** ~150-node graph: drives, areas, projects, tags with weighted co-occurrence edges. */
export function makeDemoGraph(seed = 11): MapGraphData {
  const r = rng(seed)
  const nodes: MapGraphData['nodes'] = []
  const edges: MapGraphData['edges'] = []
  DRIVES.forEach((d) => nodes.push({ id: `source:${d}`, type: 'source', label: d, n: 20000 + Math.floor(r() * 90000), s: 1e11 * r(), area: null }))
  AREAS.forEach((a) => nodes.push({ id: `area:${a}`, type: 'area', label: a, n: 2000 + Math.floor(r() * 40000), s: 1e10 * r(), area: a }))
  for (let i = 0; i < 110; i++) {
    const area = AREAS[Math.floor(r() * AREAS.length)]
    const label = `${WORDS[i % WORDS.length]} ${WORDS[Math.floor(r() * WORDS.length)]} ${i}`
    nodes.push({ id: `project:${label}`, type: 'project', label, n: 5 + Math.floor(r() ** 2 * 6000), s: 1e9 * r(), area })
    edges.push({ a: `project:${label}`, b: `area:${area}`, w: 5 + Math.floor(r() * 500) })
    if (r() > 0.4) edges.push({ a: `project:${label}`, b: `source:${DRIVES[Math.floor(r() * DRIVES.length)]}`, w: 1 + Math.floor(r() * 300) })
  }
  for (let i = 0; i < 30; i++) {
    const tag = `${WORDS[i % WORDS.length]}${i >= WORDS.length ? '-2' : ''}`
    nodes.push({ id: `tag:${tag}`, type: 'tag', label: tag, n: 10 + Math.floor(r() * 3000), s: 1e8 * r(), area: null })
    for (let k = 0; k < 3; k++) {
      const target = nodes[3 + Math.floor(r() * (nodes.length - 4))]
      if (target.id !== `tag:${tag}`) edges.push({ a: `tag:${tag}`, b: target.id, w: 1 + Math.floor(r() * 120) })
    }
  }
  AREAS.forEach((a) => DRIVES.forEach((d) => r() > 0.3 && edges.push({ a: `area:${a}`, b: `source:${d}`, w: 50 + Math.floor(r() * 3000) })))
  // Deliberately include junk the view must ignore: self-loop, dangling edge, duplicate.
  edges.push({ a: 'area:Office', b: 'area:Office', w: 3 }, { a: 'area:Office', b: 'missing:node', w: 9 }, { a: 'area:Office', b: `source:${DRIVES[0]}`, w: 7 })
  return { nodes, edges }
}

/** Drop-in `fetchJson` for MapView that serves the synthetic data with a little latency. */
export function demoFetchJson<T = unknown>(path: string): Promise<T> {
  const body = path.startsWith('/api/map/graph') ? makeDemoGraph() : makeDemoTree()
  return new Promise((resolve) => setTimeout(() => resolve(body as T), 250))
}
