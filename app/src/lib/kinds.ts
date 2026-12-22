import {
  AudioLines, Boxes, Code, File, FileArchive, FileImage, FilePlay, FileText, Globe, KeyRound,
  Package, PenTool, Scan, type LucideIcon,
} from 'lucide-react'

export const KINDS = [
  'Photos', 'Videos', 'Documents', 'Archives', 'Audio', 'Design files', 'Code & data',
  'Keys & certificates', 'Installers', 'DICOM scans', 'Web pages & emails', 'Other',
] as const

interface KindStyle {
  icon: LucideIcon
  color: string
}

const STYLES: Record<string, KindStyle> = {
  Photos: { icon: FileImage, color: '#e0a526' },
  Videos: { icon: FilePlay, color: '#e8618c' },
  Documents: { icon: FileText, color: '#4f8ef7' },
  Archives: { icon: FileArchive, color: '#a0826d' },
  Audio: { icon: AudioLines, color: '#2fb59a' },
  'Design files': { icon: PenTool, color: '#d65bd0' },
  'Code & data': { icon: Code, color: '#64748b' },
  'Keys & certificates': { icon: KeyRound, color: '#e5484d' },
  Installers: { icon: Package, color: '#5b7cfa' },
  'DICOM scans': { icon: Scan, color: '#14b8c4' },
  'Web pages & emails': { icon: Globe, color: '#2aa3e0' },
  Other: { icon: File, color: '#8a8f98' },
}

export const kindStyle = (kind: string | null | undefined): KindStyle => STYLES[kind ?? ''] ?? STYLES.Other
export const KindsIcon = Boxes

const IMG_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'ico', 'jfif', 'pjpeg'])
const VIDEO_EXT = new Set(['mp4', 'webm', 'm4v', 'mov', 'ogv'])
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus'])
const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'xml', 'yaml', 'yml', 'ini', 'cfg', 'conf', 'toml',
  'html', 'htm', 'svg', 'py', 'js', 'ts', 'tsx', 'jsx', 'css', 'sql', 'sh', 'ps1', 'bat', 'rs', 'go', 'java',
  'c', 'cpp', 'h', 'cs', 'rtf', 'eml',
])

export type Renderer = 'image' | 'thumb' | 'video' | 'audio' | 'pdf' | 'text' | 'none'

/** How the viewer should show a file. */
export function rendererFor(ext: string, kind: string, hasText: boolean, hasThumb: boolean): Renderer {
  const e = (ext || '').toLowerCase().replace(/^\./, '')
  if (kind === 'Keys & certificates') return 'text'
  if (IMG_EXT.has(e)) return 'image'
  if (VIDEO_EXT.has(e)) return 'video'
  if (AUDIO_EXT.has(e)) return 'audio'
  if (e === 'pdf') return 'pdf'
  if (TEXT_EXT.has(e) || hasText) return 'text'
  if (hasThumb) return 'thumb'
  return 'none'
}
