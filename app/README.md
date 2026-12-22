# Tracer app (UI)

React 19 + TypeScript + Vite + Tailwind v4, shipped inside the Tauri 2 shell (`src-tauri/`).
See `../docs/SPEC.md` ("App (UI)") for the brief.

- `npm run dev` — Vite on http://localhost:1420. In a plain browser the UI talks to
  `VITE_TRACER_URL` (default `http://127.0.0.1:8770`) with `VITE_TRACER_TOKEN` (default `dev`),
  e.g. an engine started with `python -m tracer_engine.server --port 8770 --token dev --data-dir <temp dir>`.
- `npm run build` — type-check and build to `dist/`.

Layout: `src/lib` (API client, queries, filters, theme, router), `src/store` (zustand UI state),
`src/components` (UI kit), `src/shell` (sidebar, top bar, filters, palette, status bar),
`src/views/*` (one folder per view), `src/features/map` (map module).
