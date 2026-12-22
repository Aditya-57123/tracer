# Tracer QA (dev tooling only)

Everything here runs against **synthetic data**. Never point it at real folders or a real index
(`%LOCALAPPDATA%\Tracer`, `%LOCALAPPDATA%\PhotoVault`, your user folders, other drives).

Commands below are for Git Bash from the repo root. `Q` is a scratch folder.

```bash
Q=$LOCALAPPDATA/Temp/tracer-qa

# 1. A fake file world (~2k files: photos with EXIF, screenshots with text, Office docs, PDFs, code, dups)
engine/.venv/Scripts/python app/qa/make_world.py "$Q/world"

# 2. Engine on 8790 with a fresh data dir. TRACER_DEV_ORIGINS lets the Vite port below through CORS.
#    The CLIP models are public files; any fastembed cache with Qdrant/clip-ViT-B-32-* works.
TRACER_DEV_ORIGINS=http://localhost:1421 engine/.venv/Scripts/python -m tracer_engine.server \
  --port 8790 --token dev --data-dir "$Q/data" --models-dir "<models dir>" --no-stdin-watch

# 3. Add the fake locations and index them (wait until GET /api/jobs says "done")
H='X-Tracer-Token: dev'; J='Content-Type: application/json'; W=$(cygpath -w "$Q/world" | sed 's/\\/\\\\/g')
curl -H "$H" -H "$J" -X POST localhost:8790/api/roots -d "{\"path\":\"$W\\\\Laptop\",\"label\":\"Laptop\"}"
curl -H "$H" -H "$J" -X POST localhost:8790/api/roots -d "{\"path\":\"$W\\\\D_drive\",\"label\":\"D: drive\",\"kind\":\"drive\"}"
curl -H "$H" -H "$J" -X POST localhost:8790/api/roots -d "{\"path\":\"$W\\\\Repos\",\"label\":\"Repos\",\"kind\":\"code\"}"
curl -H "$H" -H "$J" -X POST localhost:8790/api/jobs -d '{"type":"all"}'

# 4. API contract check (shapes vs docs/SPEC.md, search cases, suggest timings, CORS)
engine/.venv/Scripts/python app/qa/contract.py
engine/.venv/Scripts/python app/qa/stress.py      # 800 parallel thumbnail/text requests

# 5. UI on Vite 1421, then screenshots of every view in every theme -> app/qa/shots/
cd app
npm i && npx playwright install chromium          # once
VITE_TRACER_URL=http://127.0.0.1:8790 VITE_TRACER_TOKEN=dev npx vite --port 1421 --strictPort &
node qa/screens.mjs                                # all themes; or --themes dark --only home,map-graph
```

`screens.mjs` sets `first_run_done` on the engine, replaces `/api/drives` with fake drives, and
writes `shots/console.json` with console errors, failed requests and HTTP errors (it prints a summary).
Open the PNGs and look at them.

## First-run wizard, end to end

Needs a second engine with an **empty** data dir and its own Vite:

```bash
TRACER_DEV_ORIGINS=http://localhost:1422 engine/.venv/Scripts/python -m tracer_engine.server \
  --port 8791 --token dev --data-dir "$Q/data-fresh" --models-dir "<models dir>" --no-stdin-watch
cd app && VITE_TRACER_URL=http://127.0.0.1:8791 VITE_TRACER_TOKEN=dev npx vite --port 1422 --strictPort &
node qa/firstrun.mjs --folder "$(cygpath -w "$Q/world/Laptop/Documents")"
```

It walks Welcome -> Choose folders (the only "drive" offered is the synthetic folder) -> Indexing ->
Open Tracer, saves `shots/firstrun-*.png`, and fails unless `first_run_done` is saved and files got indexed.

## UX / robustness / a11y pass

`ux.mjs` drives scenarios against the same kind of synthetic setup (defaults: Vite on 1430, engine on 8810):

```bash
node qa/ux.mjs                         # everything (~15 min)
node qa/ux.mjs --only sizes,viewer     # themes sizes slow down splash empty huge viewer palette select map timeline settings keyboard
```

It saves PNGs to `shots/ux/` and `shots/ux/report.json` with: console errors, controls without an
accessible name, text below WCAG AA contrast (computed from the real rendered colours), focused
elements without a visible focus indicator, 100k-file scroll performance (fps, long tasks), and
pass/fail checks (engine-down banner and reconnect, splash retry, viewer paging across pages,
focus traps, timeline brush, appearance persistence, …). `empty`, `huge`, `slow`, `down` and
`splash` fake engine responses in the browser; nothing is written to the engine except tags on
synthetic files and appearance settings (restored afterwards).

To add edge-case files (long/RTL/emoji names, deep folders, real mp4/wav, an old date) to a world,
run `engine/.venv/Scripts/python app/qa/make_edge_cases.py "$Q/world"` (needs ffmpeg on PATH for the clip).
