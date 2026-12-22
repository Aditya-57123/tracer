# Tracer: build spec (shared by everyone working on it)

Tracer is a private desktop app for Windows. It keeps one index of every photo, video and document on the
laptop, its drives and external disks, and lets you search, filter and explore it: a structured map, a
file grid, a timeline, duplicates and tags. It is installed as a normal Windows app with its own icon.
Other people can install it too and pick their own folders on first run.

## Hard rules (privacy and safety)

- **Nothing leaves the computer.**
  - No telemetry, no CDNs, no web fonts. Fonts come from `@fontsource-variable/*`, already installed.
  - No remote images, no map tiles.
  - The engine listens only on `127.0.0.1`.
- **Build and test only on generated data.**
  - Never open, read or print the user's real files, or anything from a real index (`%LOCALAPPDATA%\Tracer`, `%LOCALAPPDATA%\PhotoVault`).
  - Tests create their own temp folders.
- **Tracer never moves or deletes user files.** Tags and area changes live only in the index.
- **Key and password files** (`.pem`, `.key`, `.pfx`, `.env`, names with password / secret / token / credential / recovery codes / access keys) are listed by name only. Their contents are never shown or served, and never text-indexed.
- **Cloud-only OneDrive placeholders are never opened**, because opening one downloads it. Detect them with `st_file_attributes & (0x400000 | 0x40000 | 0x1000)`.
- **Windows only.** Long paths need the `\\?\` prefix (see `fsutil.lp`).

## Layout

```
Tracer/
  engine/                 Python 3.12 package `tracer_engine` (venv: engine/.venv)
    tracer_engine/
      config.py           data dir, settings.json, models dir, version
      db.py               SQLite schema + migrations, connect()
      fsutil.py media.py imaging.py   (ported from photo-vault; see "Reuse")
      rules.py            sorting rules loaded from JSON (default + user file)
      scanner.py          walk roots, classify, dates, duplicates, incremental, drive serials
      text.py             document text (PDF, Office, HTML, text) + OCR of screenshots / scanned pages
      ai.py               CLIP (fastembed ONNX): image embeddings, scene tags, memory/screenshot/document guess
      search.py           query parser, hybrid search, suggest
      mapdata.py          hierarchy (Drive > Area > Project > Folder), graph, treemap data
      jobs.py             background job runner (scan / text / ocr / ai) with progress + cancel
      previews.py         thumbnails for photos, video frames, PDF page 1, Office, text, zip; lock card
      api.py              FastAPI app (routes below)
      server.py           entry point: `tracer-engine --port N --token T [--data-dir D] [--models-dir M]`
    tests/
  app/                    Tauri 2 + React 19 + TypeScript + Vite + Tailwind v4
    src/                  React UI
    src-tauri/            Rust shell: window, icon, starts the engine as a child process
  rules/default.json      generic rules every user gets
  rules/personal.example.json   example of personal project keywords
  installer/              build scripts: engine (PyInstaller onedir), models, Tauri bundle (NSIS .exe installer)
  docs/
```

**Origin:** Tracer grew out of an earlier personal photo-organizer project (PhotoVault). File utilities, media and image helpers, CLIP model loading, previews and the classification rules were ported from it rather than imported.

## Engine: runtime

- `tracer-engine --port 0 --token T --data-dir D --models-dir M`.
  - Port 0 means pick a free port.
  - It prints exactly one line, `TRACER_READY {"port": 51234, "version": "0.1.0"}`, to stdout when ready.
  - It exits when stdin closes, which happens when the app quits.
- Data dir defaults to `%LOCALAPPDATA%\Tracer`. It holds `tracer.db`, `thumbs/`, `settings.json` and `rules.json` (the user's rules).
- Models dir: `--models-dir`, else the env var `TRACER_MODELS`, else `<exe dir>/models`, else `%LOCALAPPDATA%\Tracer\models`.
  - The CLIP models are the fastembed cache folders `Qdrant/clip-ViT-B-32-vision` and `Qdrant/clip-ViT-B-32-text`.
  - RapidOCR ships its own ONNX models inside its package.
- **Auth:** every request needs the header `X-Tracer-Token: T`, or `?t=T` for `<img>`, `<video>` and `<iframe>` URLs.
  - CORS allows only `http://tauri.localhost`, `https://tauri.localhost`, `tauri://localhost` and `http://localhost:1420` (Vite dev).
  - The Host header must be `127.0.0.1` or `localhost`.
- **Dev mode:** `python -m tracer_engine.server --port 8770 --token dev`. The UI dev server reads `VITE_TRACER_URL` (`http://127.0.0.1:8770`) and `VITE_TRACER_TOKEN` (`dev`).

## Engine: data model (SQLite, WAL)

- `roots`: id, path, label, volume (serial), kind (`folder` | `drive` | `external` | `code`), online, last_scan, added.
- `files`, with these columns:
  - Identity: id, root_id, rel, name, ext.
  - kind: `Photos` | `Videos` | `Documents` | `Archives` | `Audio` | `Design files` | `Code & data` | `Keys & certificates` | `Installers` | `DICOM scans` | `Web pages & emails` | `Other`.
  - Size and dates: size, mtime, date (YYYY-MM-DD), year, month, date_src (`exif` | `filename` | `modified`).
  - Sorting: area, project, area_by (`rule` | `ai` | `user`), folder (rel folder path).
  - State: cloud, qhash, dup (group id or 0), camera, width, height, text_state, ocr_state, clip_state, seen.
- `fts_words`: FTS5 `unicode61 remove_diacritics 2` over (name, path, body). Ranked with bm25.
- `fts_tri`: FTS5 `trigram` over (name, path). Used for substring matches and partial words.
- `tags`(file_id, tag, src `ai` | `user`). `clip`(file_id, vec float16[512]).
- `meta`(key, value): schema version etc.

**Areas** (default rules; each user can rename and add):
- Personal, Office, Projects, Deployment, Design & logos, Software & installers.
- Project data, Telegram, Code repos, Keys & secrets, Photo library, Old backups, Duplicates, Unsorted.

## Engine: API (JSON; every list endpoint takes the common filters)

**Common filters** (query string):
- **Lists** (repeat the key for more than one value): `area`, `project`, `kind`, `source` (root label), `ext`, `year`, `tag`.
- **Single values:**
  - `month=YYYY-MM`, `from=YYYY-MM-DD`, `to=YYYY-MM-DD`, `min_mb`, `max_mb`.
  - `folder` (rel folder, includes sub-folders, use together with `source`) and `dup=1`.
  - `code=1` to include Code & data, which is hidden by default.
  - `q` (search text, see below) and `mode=all|names|text|photos`.

**Search text `q`** supports these operators, mixed freely with plain words:
- `type:pdf`, which maps to an extension or a kind (`type:photo` means kind Photos).
- `in:Office` (area), `project:Helios`, `tag:beach`, `year:2024`, `before:2024-06`, `after:2023`.
- `size>10mb`, `drive:"D: drive"`, and `"exact phrase"`.

**Ranking:**
- With `mode=all`, results are ranked by name-trigram match, then words in the name and path (bm25), then document/OCR text (bm25), with a small recency boost.
- With `mode=photos`, results come from CLIP text-to-image similarity.
- When nothing matches exactly, typos are allowed: trigram similarity on names at 0.3 or more.

| Method | Path | Returns |
|---|---|---|
| GET | /api/health | `{ok, version}` |
| GET | /api/stats | `{files, size, size_bytes, roots:[{id,label,path,kind,online,last_scan,files}], docs:{done,total}, ocr:{done,total}, ai:{done,total}, dups:{files,wasted}, areas:[{v,n,s}]}` |
| GET | /api/suggest?q= | `{files:[File]*8, folders:[{source,folder,n}]*5, facets:[{key,v,n}]*8, photos:[File]*8}`: instant results for the Ctrl+K palette, within 150 ms on 300k files |
| GET | /api/files?…&sort=relevance\|date\|date_asc\|size\|name\|recent&offset&limit | `{total, items:[File]}` |
| GET | /api/facets?… | `{area,project,kind,source,ext,year,tag:[{v,n,s}], total:{n,s}}`; each facet is counted without its own filter |
| GET | /api/map/tree?…&depth=4 | `{name:"All", n, s, children:[{name, type:"source"\|"area"\|"project"\|"folder", key, n, s, children}]}`, sizes in bytes as `s` |
| GET | /api/map/graph?… | `{nodes:[{id,type,label,n,s,area}], edges:[{a,b,w}]}`: areas, projects, drives, top tags; at most 150 nodes |
| GET | /api/timeline?… | `[{y,m,area,n}]` |
| GET | /api/dups?…&offset&limit | `{total_groups, wasted, groups:[{size, files:[File]}]}` |
| GET | /api/file/{id} | File plus `{full_path, width, height, camera, tags:[{t,u}], copies:[path]}` |
| GET | /api/file/{id}/text | `{text}`: the stored text, or extracted live. Secrets give `{text:null, locked:true}` |
| GET | /thumb/{id}?t= | image/jpeg (or svg with a sandbox CSP). 404 means show the type icon |
| GET | /file/{id}?t= | the raw file for viewing. html/svg/xml are served as text/plain; secrets give 403 |
| POST | /api/open | `{id, how:"open"\|"reveal"}`: opens with Windows, or Explorer /select |
| POST | /api/tags | `{ids, add:[..], remove:[..]}` |
| POST | /api/area | `{ids, area, project}`: index only |
| GET/POST/DELETE | /api/roots | add `{path, label?, kind?}` / remove `?id=`. Removing deletes only the index rows |
| GET/PUT | /api/settings | `{theme, accent, density, timezone, ai_enabled, ocr_enabled, skip_dirs:[..], first_run_done}` |
| GET/PUT | /api/rules | rules JSON (see `rules/default.json`) |
| POST | /api/jobs | `{type:"scan"\|"text"\|"ocr"\|"ai"\|"all", roots?:[id]}` returns `{job_id}`. Jobs run one after another on a worker thread |
| GET | /api/jobs | `[{id,type,state:"queued"\|"running"\|"done"\|"failed"\|"cancelled",step,done,total,started,finished,result}]` |
| POST | /api/jobs/{id}/cancel | |
| GET | /api/drives | Windows drives `[{path,label,kind,free,total}]` for first-run setup |

**File** = `{id, name, ext, kind, size, hsize, date, date_src, area, project, folder, source, online, cloud, dup, tags:[{t,u}], has_text, has_thumb}`.

## App (UI)

- **Shell:**
  - A left sidebar with these views: Home, Search, Map, Files, Folders, Timeline, Duplicates, Settings.
  - A top bar with a global search field. **Ctrl+K** opens a command palette with instant grouped results from `/api/suggest` (files, folders, filters, photos by meaning) plus actions ("Rescan", "Theme: Dark"…).
  - Job progress shows in the status bar.
- **Home:** totals, area cards (count, size, colour), recent files, drives (online/offline), and a "continue setup" prompt.
- **Files:** virtualised grid and list (TanStack Virtual) that stays smooth with 100k results.
  - Thumbnails are lazy.
  - Multi-select with Ctrl/Shift and keyboard navigation.
  - Facet filters in a collapsible right or left panel, with search-as-you-type facet values.
  - Applied-filter chips.
  - Sort control.
- **Viewer:** an overlay with image, video and audio, PDF (iframe), and a text view for documents.
  - Info panel: path, drive, area/project (editable), date, size, camera, tags (editable), copies.
  - Arrow keys go prev/next. Buttons: Open in Windows, Show in Explorer.
- **Map:**
  1. **Explore (sunburst/treemap):** Drive, then Area, then Project, then Folder, sized by files or bytes (toggle). Click to drill down, with breadcrumbs.
  2. **Graph:** Sigma.js with ForceAtlas2 computed in a web worker, colour by area, labels shown by zoom level, a search-to-focus box, click to filter, and double-click to open Files.
- **Timeline:** months stacked by area, with brush-select of a range, which sets from/to.
- **Duplicates:** groups ordered by wasted space, with copies side by side. Reveal in Explorer only, no delete.
- **Settings:** themes, folders/drives (add, remove, rescan), rules editor (areas and project keywords), AI and OCR toggles, data location, about.
- **First run:** welcome, pick folders/drives (Tauri dialog plugin) with sensible defaults (user folder, other fixed drives), then start indexing and show progress live.
- **Themes:** CSS variables on `<html data-theme>`. Ship **Light, Dark, Midnight (deep blue), Graphite (neutral dark), Paper (warm light)**, plus an accent colour picker and comfortable/compact density.
  - Font: Inter Variable. Mono: JetBrains Mono.
- **Feel:** calm and premium.
  - Soft surfaces and an 8px radius scale.
  - Subtle shadows.
  - 150–200 ms transitions, and `prefers-reduced-motion` respected.
  - Empty states with guidance.
  - Skeleton loaders.
  - Everything reachable by keyboard.
- **Data:** TanStack Query for server state, zustand for UI state (filters, theme, selection). Filters are kept in the URL hash so views are linkable and Back works.
- **Engine connection:**
  - In Tauri, `invoke("engine_info")` returns `{url, token}`.
  - In the browser (dev), use `VITE_TRACER_URL` and `VITE_TRACER_TOKEN`.
  - A single `api.ts` client adds the header and builds `?t=` URLs for media.

## Tauri shell

- Window "Tracer" at 1280×800 (minimum 960×600), with the app icon from `app/src-tauri/icons/`.
- **Starting the engine:**
  - On startup it launches the engine: the dev venv Python in debug builds, or `resources/engine/tracer-engine.exe` in release.
  - The engine gets `--port 0 --token <random> --models-dir <resources>/models`.
  - The shell reads the `TRACER_READY` line and exposes `engine_info`.
  - The engine is killed when the app exits, through Job Object / child kill.
  - While it starts, a small splash/loader is shown.
- **Plugins:** dialog (pick folders) and opener.
- **CSP:** `connect-src`, `img-src` and `media-src` allow `http://127.0.0.1:*`. No other remote origins.
- **Bundle:** an NSIS installer (`.exe`) for the current user (no admin rights needed).
  - Resources: `engine/` (PyInstaller onedir output) and `models/` (CLIP fastembed cache).
  - WebView2: the bootstrapper is embedded.
