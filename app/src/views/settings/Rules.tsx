import { useMemo, useState } from 'react'
import { Braces, CircleCheck, CircleX, Folder, RotateCcw, Save, Shapes } from 'lucide-react'
import { areaColor } from '@/lib/areas'
import { cn } from '@/lib/cn'
import { useRules, useSaveRules } from '@/lib/queries'
import { Button, Card, EmptyState, Kbd, Skeleton } from '@/components/ui'
import { PageHeader, Section } from './shared'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string' || typeof x === 'number').map(String) : typeof v === 'string' ? [v] : []

const KEYWORD_KEYS = ['keywords', 'words', 'match', 'patterns', 'contains', 'names', 'paths', 'regex', 'folders']

function keywordsOf(o: unknown): string[] {
  if (Array.isArray(o)) return strs(o)
  if (!isObj(o)) return strs(o)
  for (const k of KEYWORD_KEYS) if (k in o) return strs(o[k])
  return []
}

interface AreaRow {
  name: string
  keywords: string[]
}
interface ProjectRow {
  name: string
  area: string | null
  keywords: string[]
}

/** Readable words from a rules regex: "resum|\\bcv\\b|job description" -> ["resum", "cv", "job description"]. */
function regexWords(v: unknown): string[] {
  const out: string[] = []
  for (const s of strs(v)) {
    const clean = s
      .replace(/\\b/g, '')
      .replace(/\\s[*+]?/g, ' ')
      .replace(/\(\?:/g, '(')
      .replace(/[()^$]/g, '')
    for (const w of clean.split('|')) {
      const t = w.trim()
      if (t && !out.includes(t)) out.push(t)
    }
  }
  return out
}

const folderWords = (v: unknown, prefix = 'folder ') => strs(v).map((x) => `${prefix}${x}`)

/**
 * Read areas and project keywords from the rules. Knows Tracer's own rules shape (areas list plus
 * per-area keys like `personal`, `office_groups`, `deploy`), and falls back to a generic read.
 */
function summarize(rules: unknown): { areas: AreaRow[]; projects: ProjectRow[] } {
  const areas: AreaRow[] = []
  const projects: ProjectRow[] = []
  if (!isObj(rules)) return { areas, projects }

  const areaFolders = new Set(strs(rules.area_folders))
  const known: Record<string, () => string[]> = {
    Personal: () => [...regexWords(rules.personal), ...regexWords(rules.family)],
    Office: () => [
      ...(Array.isArray(rules.office_groups) ? rules.office_groups.filter(isObj).map((g) => String(g.name)) : []),
      ...(typeof rules.work_onedrive_prefix === 'string' && rules.work_onedrive_prefix ? [`${rules.work_onedrive_prefix.trim()} …`] : []),
      ...regexWords(rules.company),
    ],
    Projects: () => (Array.isArray(rules.projects) ? rules.projects.filter(isObj).map((x) => String(x.name ?? '?')) : []),
    Deployment: () => regexWords(rules.deploy),
    'Software & installers': () => ['kind Installers'],
    'Design & logos': () => ['kind Design files'],
    Telegram: () => folderWords(rules.telegram_folders),
    'Code repos': () => ['code locations', ...strs(rules.code_names)],
    'Keys & secrets': () => [
      ...(Array.isArray(rules.kinds)
        ? rules.kinds.filter(isObj).filter((k) => k.kind === 'Keys & certificates').flatMap((k) => strs(k.ext))
        : []),
      ...regexWords(rules.secret),
    ],
    'Photo library': () => folderWords(rules.library_markers),
    'Old backups': () => folderWords(rules.old_backup_folders),
    Duplicates: () => folderWords(rules.duplicate_folders),
    Unsorted: () => ['everything else'],
  }

  const a = rules.areas
  if (Array.isArray(a)) {
    for (const x of a) {
      if (typeof x === 'string') {
        const words = [...(areaFolders.has(x) ? [`folder ${x}`] : []), ...(known[x]?.() ?? [])]
        areas.push({ name: x, keywords: words })
      } else if (isObj(x)) areas.push({ name: String(x.name ?? x.area ?? x.label ?? '?'), keywords: keywordsOf(x) })
    }
  } else if (isObj(a)) {
    for (const [name, v] of Object.entries(a)) areas.push({ name, keywords: keywordsOf(v) })
  }

  const p = rules.projects ?? rules.project_keywords ?? rules.personal_projects
  if (Array.isArray(p)) {
    for (const x of p) {
      if (isObj(x))
        projects.push({
          name: String(x.name ?? x.project ?? x.label ?? '?'),
          area: x.area != null ? String(x.area) : 'Projects',
          keywords: typeof x.match === 'string' ? regexWords(x.match) : keywordsOf(x),
        })
    }
  } else if (isObj(p)) {
    for (const [name, v] of Object.entries(p))
      projects.push({ name, area: isObj(v) && v.area != null ? String(v.area) : null, keywords: keywordsOf(v) })
  }
  return { areas, projects }
}

function KeywordChips({ words }: { words: string[] }) {
  if (!words.length) return <span className="text-xs text-subtle">–</span>
  const shown = words.slice(0, 8)
  return (
    <div className="flex flex-wrap gap-1">
      {shown.map((w, i) => {
        const m = /^(folder|kind) (.+)$/.exec(w)
        if (m) {
          const Icon = m[1] === 'folder' ? Folder : Shapes
          return (
            <span key={i} className="inline-flex items-center gap-1 rounded-xs border border-line bg-surface px-1.5 py-px text-2xs text-fg">
              <Icon className="size-3 text-subtle" />
              {m[2]}
            </span>
          )
        }
        return (
          <code key={i} className="rounded-xs bg-surface-2 px-1.5 py-px font-mono text-2xs text-muted">
            {w}
          </code>
        )
      })}
      {words.length > shown.length && <span className="text-2xs text-subtle">+{words.length - shown.length}</span>}
    </div>
  )
}

function parse(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const m = /position (\d+)/.exec(msg)
    if (m) {
      const pos = Number(m[1])
      const before = text.slice(0, pos)
      const line = before.split('\n').length
      const col = pos - before.lastIndexOf('\n')
      return { ok: false, error: `Line ${line}, column ${col}: ${msg.replace(/ in JSON at position \d+.*$/, '')}` }
    }
    return { ok: false, error: msg }
  }
}

function Editor({ initial }: { initial: unknown }) {
  const save = useSaveRules()
  const pristine = useMemo(() => JSON.stringify(initial ?? {}, null, 2), [initial])
  const [text, setText] = useState(pristine)
  const result = useMemo(() => parse(text), [text])
  const dirty = text !== pristine
  const summary = useMemo(() => (result.ok ? summarize(result.value) : null), [result])

  const doSave = () => {
    if (result.ok && dirty) save.mutate(result.value)
  }

  return (
    <>
      {summary && (summary.areas.length > 0 || summary.projects.length > 0) && (
        <Section title="Overview" desc="A friendly read of the rules below. Edit the JSON to change them.">
          <div className="space-y-3">
            {summary.areas.length > 0 && (
              <Card className="overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-2xs tracking-wide text-subtle uppercase">
                      <th className="w-56 px-4 py-2.5 font-semibold">Area</th>
                      <th className="px-2 py-2.5 font-semibold">Matches</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.areas.map((a, i) => (
                      <tr key={`${a.name}-${i}`} className="border-b border-line align-top last:border-b-0">
                        <td className="px-4 py-2.5">
                          <span className="flex items-center gap-2 font-medium text-fg">
                            <span className="size-2 rounded-full" style={{ background: areaColor(a.name) }} />
                            {a.name}
                          </span>
                        </td>
                        <td className="px-2 py-2.5">
                          <KeywordChips words={a.keywords} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
            {summary.projects.length > 0 && (
              <Card className="overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-2xs tracking-wide text-subtle uppercase">
                      <th className="w-56 px-4 py-2.5 font-semibold">Project</th>
                      <th className="w-40 px-2 py-2.5 font-semibold">Area</th>
                      <th className="px-2 py-2.5 font-semibold">Keywords</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.projects.map((p, i) => (
                      <tr key={`${p.name}-${i}`} className="border-b border-line align-top last:border-b-0">
                        <td className="px-4 py-2.5 font-medium text-fg">{p.name}</td>
                        <td className="px-2 py-2.5 text-xs text-muted">
                          {p.area ? (
                            <span className="flex items-center gap-1.5">
                              <span className="size-1.5 rounded-full" style={{ background: areaColor(p.area) }} />
                              {p.area}
                            </span>
                          ) : (
                            '–'
                          )}
                        </td>
                        <td className="px-2 py-2.5">
                          <KeywordChips words={p.keywords} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
          </div>
        </Section>
      )}

      <Section
        title="Rules JSON"
        desc="Your personal rules file. Saved changes apply on the next scan."
        right={
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              icon={Braces}
              disabled={!result.ok}
              onClick={() => result.ok && setText(JSON.stringify(result.value, null, 2))}
            >
              Format
            </Button>
            <Button size="sm" variant="ghost" icon={RotateCcw} disabled={!dirty} onClick={() => setText(pristine)}>
              Revert
            </Button>
            <Button size="sm" variant="primary" icon={Save} disabled={!dirty || !result.ok} loading={save.isPending} onClick={doSave} kbd="Ctrl S">
              Save
            </Button>
          </div>
        }
      >
        <Card className={cn('overflow-hidden transition-colors', (!result.ok || save.error) && 'border-danger/50')}>
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              if (save.error) save.reset()
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                doSave()
              } else if (e.key === 'Tab') {
                e.preventDefault()
                const el = e.currentTarget
                const { selectionStart: a, selectionEnd: b } = el
                const next = text.slice(0, a) + '  ' + text.slice(b)
                setText(next)
                requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2))
              }
            }}
            spellCheck={false}
            aria-label="Rules JSON"
            className="block h-[460px] w-full resize-y bg-surface p-4 font-mono text-xs leading-relaxed text-fg outline-none"
          />
          <div
            role={!result.ok || save.error ? 'alert' : undefined}
            className={cn('flex min-h-9 items-center gap-2 border-t border-line px-4 py-2 text-xs', result.ok && !save.error ? 'text-subtle' : 'bg-danger/8 text-danger')}
          >
            {result.ok && save.error ? (
              <>
                <CircleX className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 break-words">
                  <span className="font-semibold">Tracer couldn’t use these rules:</span> {save.error.message}
                </span>
              </>
            ) : result.ok ? (
              <>
                <CircleCheck className="size-3.5 text-success" />
                Valid JSON{dirty ? ' · unsaved changes' : ''}
                <span className="ml-auto flex items-center gap-1">
                  <Kbd>Ctrl</Kbd>
                  <Kbd>S</Kbd> to save
                </span>
              </>
            ) : (
              <>
                <CircleX className="size-3.5" />
                <span className="truncate">{result.error}</span>
              </>
            )}
          </div>
        </Card>
      </Section>
    </>
  )
}

export function Rules() {
  const rules = useRules()
  return (
    <>
      <PageHeader title="Rules" desc="How Tracer sorts files into areas and projects. Defaults work for everyone; add your own project keywords here." />
      {rules.isLoading ? (
        <Card className="space-y-2 p-4">
          {[90, 70, 80, 50, 65].map((w, i) => (
            <Skeleton key={i} className="h-3.5" style={{ width: `${w}%` }} />
          ))}
        </Card>
      ) : rules.error ? (
        <EmptyState icon={Braces} title="Couldn’t load rules">
          {(rules.error as Error).message}
        </EmptyState>
      ) : (
        <Editor key={JSON.stringify(rules.data ?? {})} initial={rules.data} />
      )}
    </>
  )
}
