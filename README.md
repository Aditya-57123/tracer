<p align="center">
  <img src="app/public/favicon.svg" width="96" height="96" alt="Tracer logo: a round brown radar with one glowing target">
</p>

<h1 align="center">Tracer</h1>

<p align="center">
  <b>Find and map every photo, video and document on your Windows PC, privately.</b><br>
  Your drives are indexed on your own computer. Nothing is uploaded.
</p>

<p align="center">
  <a href="https://github.com/Aditya-57123/tracer/actions/workflows/ci.yml"><img src="https://github.com/Aditya-57123/tracer/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Aditya-57123/tracer/releases"><img src="https://img.shields.io/github/v/release/Aditya-57123/tracer?include_prereleases&label=download" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-a8774a" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-5a3519" alt="Windows 10/11">
</p>

<p align="center">
  <img src="docs/screenshots/dark-home.png" width="860" alt="Tracer home screen">
</p>

## What it does

- **Search everything.** Search by file name, folder, the text inside PDFs and Office files, and the text in screenshots and scans (OCR). You can also describe a photo, for example *"kids at the beach"*, and Tracer finds photos that match. Shortcuts such as `type:pdf in:Office year:2024` work too. Press **Ctrl+K** anywhere.
- **See the whole picture.** The Map page has three views:
  - **Explore**: a sunburst or treemap of Drive → Area → Project → Folder;
  - **Graph**: a calm knowledge map;
  - **Galaxy**: one star per file.

  The **Folders** page is a classic explorer tree with counts and sizes.
- **Everyday views:** Files (smooth with 100k+ files), Timeline, Duplicates, a built-in Viewer, tags, and five themes.
- **Private by design.** The index, thumbnails and AI models all stay on your machine. The engine listens only on `127.0.0.1`, behind a random access key made fresh for each session. Tracer never moves or deletes your files.

| | |
|---|---|
| <img src="docs/screenshots/dark-map-graph.png" alt="Knowledge map graph"> | <img src="docs/screenshots/dark-map-galaxy.png" alt="Galaxy view"> |
| <img src="docs/screenshots/dark-search-photos.png" alt="Search photos by meaning"> | <img src="docs/screenshots/light-folders.png" alt="Folder explorer"> |

<sub>Screenshots use a generated test library, not real files.</sub>

## Download and install

1. Get `Tracer_<version>_x64-setup.exe` from [**Releases**](https://github.com/Aditya-57123/tracer/releases).
2. Run it. It installs for your user only, so no admin rights are needed. The AI models and FFmpeg are included.
3. On first start, pick the folders and drives to index.

> **"Windows protected your PC"?** Builds are not code-signed yet (that is planned through
> [SignPath Foundation](CODE_SIGNING_POLICY.md)). Click **More info → Run anyway**. To be sure you have the
> real file, compare its SHA-256 with `SHA256SUMS.txt` on the release page:
> `Get-FileHash .\Tracer_0.1.0_x64-setup.exe -Algorithm SHA256`

**Where your data lives:** everything is in `%LOCALAPPDATA%\Tracer`:
- the index (`tracer.db`);
- thumbnails;
- `settings.json`, `rules.json`, `jobs.json`;
- logs.

Uninstalling keeps your index unless you tick *Delete the application data*.

## How it works

```
┌──────────── Tracer.exe (Tauri 2, Rust) ────────────┐
│  window + React 19 UI (TypeScript, Vite, Tailwind)  │
│        │  HTTP on 127.0.0.1 + one-time token        │
│        ▼                                            │
│  tracer-engine.exe (Python, FastAPI)                │
│   ├─ scanner → SQLite index (FTS5)                  │
│   ├─ text: PDF / Office / plain text                │
│   ├─ OCR: RapidOCR (ONNX)                           │
│   ├─ photos by meaning: CLIP ViT-B/32 (ONNX)        │
│   └─ thumbnails, duplicates, rules, map data        │
└─────────────────────────────────────────────────────┘
```

The full design and API contract are in [docs/SPEC.md](docs/SPEC.md).

| Folder | What |
|---|---|
| [`engine/`](engine) | Python engine (`tracer_engine`): indexer, search, AI/OCR, HTTP API, tests |
| [`app/`](app) | React + TypeScript UI |
| [`app/src-tauri/`](app/src-tauri) | Tauri (Rust) shell: window, icon, starts and stops the engine |
| [`app/qa/`](app/qa) | Generated test library, API contract check, Playwright screenshots |
| [`installer/`](installer) | Release build: frozen engine, models, NSIS installer ([README](installer/README.md)) |
| [`rules/`](rules) | Default sorting rules, plus an example of personal rules |

## Build from source

You need Windows 10/11, **Python 3.12**, **Node.js 20+** and **Rust** (stable).

```powershell
git clone https://github.com/Aditya-57123/tracer.git
cd tracer

# Engine
python -m venv engine\.venv
engine\.venv\Scripts\python -m pip install -e "engine[dev]"
engine\.venv\Scripts\python -m pytest -q engine     # ~4 min

# App in a real window (starts the engine for you)
cd app
npm ci
npx tauri dev
```

Photo search needs the CLIP models once:
- run `engine\.venv\Scripts\python installer\copy_models.py --download`;
- then set `TRACER_MODELS` to `installer\dist\models` before `npx tauri dev`.

To build the full installer:
- run `installer\build_all.ps1` (see [installer/README.md](installer/README.md));
- or push a `v*` tag, and the [Release workflow](.github/workflows/release.yml) builds it on GitHub.

## Contributing

Contributions are welcome: bug reports, ideas, docs and code. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and
the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in
[SECURITY.md](SECURITY.md).

## Licence

Tracer is [MIT-licensed](LICENSE). It bundles open-source AI models (CLIP ViT-B/32: MIT and Apache-2.0;
RapidOCR/PaddleOCR: Apache-2.0), an LGPL build of FFmpeg, and other libraries. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
