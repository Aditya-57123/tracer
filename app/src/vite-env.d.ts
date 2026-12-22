/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TRACER_URL?: string
  readonly VITE_TRACER_TOKEN?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
