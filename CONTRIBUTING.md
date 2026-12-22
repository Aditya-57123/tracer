# Contributing to Tracer

Thanks for helping. Bug reports, ideas, docs fixes and code are all welcome.

## Ground rules

- **Be kind.** This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- **Never commit real personal data.** Tracer indexes people's private files. Issues, pull requests, tests, logs
  and screenshots must use the generated test library only (`app/qa/make_world.py`). Never use your own
  `%LOCALAPPDATA%\Tracer` index, file names or document text. If a log contains real paths, redact them.
- **Security problems go to [SECURITY.md](SECURITY.md)**, not to public issues.
- **Licence.** By sending a contribution you agree that it is released under the project's [MIT licence](LICENSE).

## Ways to help

- **Bugs:** use the *Bug report* issue form. Include your Windows version, the Tracer version
  (**Settings → About**), what you expected and what happened.
- **Ideas:** use the *Feature request* form. Explain the problem before the solution.
- **Code:** for anything bigger than a small fix, open an issue first, so we can agree on the approach before
  you spend time on it.

## Development setup

Requirements: Windows 10/11, Python 3.12, Node.js 20+, Rust stable (`rustup`).

```powershell
git clone https://github.com/<you>/tracer.git
cd tracer

python -m venv engine\.venv
engine\.venv\Scripts\python -m pip install -e "engine[dev]"

cd app
npm ci
npx tauri dev          # real window; starts the engine from engine\.venv
```

**UI only, in a browser:**
1. Start an engine on a throw-away folder:
   `engine\.venv\Scripts\python -m tracer_engine.server --port 8770 --token dev --data-dir %TEMP%\tracer-dev`
2. Run `npm run dev` in `app\`.

**Photo search:** to work on it, fetch the models once with
`engine\.venv\Scripts\python installer\copy_models.py --download`, then set
`TRACER_MODELS=installer\dist\models`.

## Before you open a pull request

Run the same checks as CI:

```powershell
# engine
engine\.venv\Scripts\python -m pytest -q engine

# app
cd app
npx tsc -b
npx oxlint src
npx vite build
cargo check --manifest-path src-tauri\Cargo.toml
```

For UI changes, also attach before/after screenshots taken against the generated test library. See
[app/qa/README.md](app/qa/README.md): `node qa/screens.mjs --themes dark,light --only <view>`.

## Project conventions

- **Engine:** Python 3.11+.
  - The backend stays in Python; please don't move indexing or search to Rust or Node.
  - Keep functions small and add a test next to the code you change (`engine/tests/`).
  - Tests must not touch the network or real user folders.
- **UI:** React 19 + TypeScript (strict) + Tailwind v4.
  - Reuse the components in `app/src/components`.
  - Colours come from theme tokens, never hard-coded hex values, so all five themes keep working.
- **Shell:** Rust in `app/src-tauri`. It only manages the window and the engine process.
- **Safety:** Tracer never moves or deletes user files on its own. "Move to Recycle Bin" is always an explicit
  user action. Key and password files are listed by name only and never opened.
- **Commits:** small and focused, with a short imperative title, e.g. `map: keep labels inside the viewport`.
- **Dependencies:** must be under an OSI-approved licence compatible with MIT, and must be added to
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). No GPL-only libraries in the shipped app.

## Pull request flow

1. Fork the repo and create a branch from `main` (`fix/…`, `feat/…`, `docs/…`).
2. Make your change with tests, and keep the PR focused on one thing.
3. Open the PR and fill in the template. CI must pass.
4. A maintainer reviews it. Changes may be requested; that's normal.
5. Maintainers squash-merge into `main`.

## Releases (maintainers)

1. Bump the version in `app/src-tauri/tauri.conf.json`, `app/src-tauri/Cargo.toml` and `engine/pyproject.toml`.
2. Tag `vX.Y.Z` and push the tag.
3. The [Release workflow](.github/workflows/release.yml) builds the installer and attaches it to a **draft**
   GitHub release, with `SHA256SUMS.txt`.
4. Check the draft and publish it. Signing is described in [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).
