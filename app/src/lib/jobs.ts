import type { Job } from './api'

export const JOB_LABEL: Record<string, string> = {
  scan: 'Scanning files',
  text: 'Reading documents',
  ocr: 'Reading text in images',
  ai: 'Understanding photos',
  all: 'Indexing everything',
}

export function jobLabel(j: Pick<Job, 'type'>) {
  return JOB_LABEL[j.type] ?? `Job: ${j.type}`
}
