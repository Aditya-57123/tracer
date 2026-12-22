import { createElement } from 'react'
import { Code, Folder, HardDrive, Usb, type LucideIcon } from 'lucide-react'

const KIND_ICON: Record<string, LucideIcon> = { drive: HardDrive, fixed: HardDrive, external: Usb, removable: Usb, code: Code, folder: Folder }

/** Icon for an indexed location / drive kind. */
export const rootIcon = (kind: string): LucideIcon => KIND_ICON[kind] ?? Folder

/** <RootIcon kind=… /> without creating a component during render. */
export const RootIcon = ({ kind, className }: { kind: string; className?: string }) => createElement(rootIcon(kind), { className })

/** Comparable form of a Windows path (slashes, trailing separators, case). */
export const normPath = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
