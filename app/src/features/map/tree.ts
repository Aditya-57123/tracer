import { hierarchy, partition, type HierarchyRectangularNode } from 'd3-hierarchy'
import { css, mix, parseColor, type RGBA, type ThemeColors } from './theme'
import type { MapTreeNode, SizeBy } from './types'

// ---------------------------------------------------------------- formatting (local, no app deps)

const nf = new Intl.NumberFormat()
const cf = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

export const fmtNum = (n: number) => nf.format(Math.round(n))
export const fmtCompact = (n: number) => (n < 10000 ? nf.format(Math.round(n)) : cf.format(n))

export function fmtBytes(b: number): string {
  if (!isFinite(b)) return '–'
  if (b < 1024) return `${Math.round(b)} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let v = b / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

export const fmtFiles = (n: number) => `${fmtCompact(n)} ${n === 1 ? 'file' : 'files'}`

export const fmtValue = (v: number, by: SizeBy) => (by === 's' ? fmtBytes(v) : fmtFiles(v))

export function fmtPct(part: number, whole: number): string {
  if (!(whole > 0)) return ''
  const p = (part / whole) * 100
  return p >= 10 ? `${p.toFixed(0)}%` : p >= 0.1 ? `${p.toFixed(1)}%` : '<0.1%'
}

// ---------------------------------------------------------------- hierarchy

export type PNode = HierarchyRectangularNode<MapTreeNode> & { id: string }

export interface BuiltTree {
  root: PNode
  byId: Map<string, PNode>
  byData: Map<MapTreeNode, PNode>
  total: number
  by: SizeBy
}

const SEP = '␟'

/** Own value of a node = its total minus its children's totals (files directly inside it). */
export function ownValue(d: MapTreeNode, by: SizeBy): number {
  const total = Math.max(0, Number(d[by]) || 0)
  if (!d.children?.length) return total
  let sum = 0
  for (const c of d.children) sum += Math.max(0, Number(c[by]) || 0)
  return Math.max(0, total - sum)
}

export const valueAccessor = (by: SizeBy) => (d: MapTreeNode) => ownValue(d, by)

/** Build a partitioned hierarchy (x0..x1 in [0,1]) with stable path ids. */
export function buildTree(data: MapTreeNode, by: SizeBy): BuiltTree {
  const h = hierarchy<MapTreeNode>(data, (d) => d.children)
    .sum(valueAccessor(by))
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
  const root = partition<MapTreeNode>().size([1, 1])(h) as PNode
  const byId = new Map<string, PNode>()
  const byData = new Map<MapTreeNode, PNode>()
  root.each((n) => {
    const node = n as PNode
    node.id = node.parent ? `${node.parent.id}${SEP}${node.data.type ?? ''}:${node.data.key ?? node.data.name}` : 'root'
    byId.set(node.id, node)
    byData.set(node.data, node)
  })
  return { root, byId, byData, total: root.value ?? 0, by }
}

export function hasKids(n: PNode | null | undefined): boolean {
  return !!n?.children?.some((c) => (c.value ?? 0) > 0)
}

export function isAncestorOf(a: PNode, b: PNode): boolean {
  let p: PNode | null = b
  while (p) {
    if (p === a) return true
    p = p.parent as PNode | null
  }
  return false
}

export function visibleChildren(n: PNode): PNode[] {
  return ((n.children ?? []) as PNode[]).filter((c) => (c.value ?? 0) > 0)
}

// ---------------------------------------------------------------- filters

export const FILTER_KEY: Record<string, string> = {
  source: 'source',
  drive: 'source',
  area: 'area',
  project: 'project',
  folder: 'folder',
  tag: 'tag',
  kind: 'kind',
  year: 'year',
}

export const TYPE_LABEL: Record<string, string> = {
  root: 'Everything',
  source: 'Drive',
  drive: 'Drive',
  area: 'Area',
  project: 'Project',
  folder: 'Folder',
  tag: 'Photo tag',
  kind: 'File type',
  year: 'Year',
}

export function filterValue(d: MapTreeNode): string {
  return d.key ?? d.name
}

/** Filters that describe a node: every typed ancestor's constraint, root first. */
export function nodeFilters(n: PNode): Record<string, string> {
  const out: Record<string, string> = {}
  for (const a of n.ancestors().reverse()) {
    const k = FILTER_KEY[a.data.type ?? '']
    if (k && a.parent) out[k] = filterValue(a.data)
  }
  return out
}

// ---------------------------------------------------------------- colours

/** Name of the area a node belongs to (nearest ancestor-or-self of type area). */
export function areaOf(n: PNode): string | null {
  let p: PNode | null = n
  while (p) {
    if (p.data.type === 'area') return p.data.name
    p = p.parent as PNode | null
  }
  return null
}

/**
 * Fill colour per node: area hue; descendants step toward the background (lighter in light
 * themes, deeper in dark ones). Nodes above any area (drives) get a neutral tone.
 */
export function computeColors(tree: BuiltTree, theme: ThemeColors, areaColor: (a: string) => string): Map<string, RGBA> {
  const out = new Map<string, RGBA>()
  const areaCache = new Map<string, RGBA>()
  const neutral = mix(theme.muted, theme.bg, 0.45)
  const step = theme.dark ? 0.2 : 0.2
  tree.root.each((n) => {
    const node = n as PNode
    if (!node.parent) {
      out.set(node.id, theme.surface)
      return
    }
    let areaNode: PNode | null = node
    while (areaNode && areaNode.data.type !== 'area') areaNode = areaNode.parent as PNode | null
    if (!areaNode) {
      // Drives / untyped: neutral, slightly varying by depth.
      out.set(node.id, mix(neutral, theme.bg, Math.min(0.5, (node.depth - 1) * 0.12)))
      return
    }
    const name = areaNode.data.name
    let base = areaCache.get(name)
    if (!base) {
      base = parseColor(areaColor(name), theme.accent)
      areaCache.set(name, base)
    }
    const k = node.depth - areaNode.depth
    out.set(node.id, k === 0 ? base : mix(base, theme.bg, Math.min(0.62, k * step + 0.04)))
  })
  return out
}

export function cssColor(colors: Map<string, RGBA>, id: string, fallback: RGBA): string {
  return css(colors.get(id) ?? fallback)
}
