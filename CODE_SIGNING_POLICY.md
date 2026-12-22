# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by
[SignPath Foundation](https://signpath.org/).

> **Status:** an application to SignPath Foundation is planned. Until it is approved, release installers are
> **unsigned**. Windows SmartScreen will warn on first run, so check the SHA-256 in `SHA256SUMS.txt` on the
> release page.

## What gets signed

- Only release builds made by the [Release workflow](.github/workflows/release.yml) on GitHub Actions, from a
  tagged commit of this repository.
- The signed files are the NSIS installer (`Tracer_<version>_x64-setup.exe`) and the Tracer executables inside it.
- Nothing built on a personal machine is ever signed.

## Team roles

| Role | Members |
|---|---|
| Committers and reviewers | [Members of the repository](https://github.com/Aditya-57123/tracer/graphs/contributors) with write access |
| Approvers (approve each signing request) | [@Aditya-57123](https://github.com/Aditya-57123) |

All committers and approvers use multi-factor authentication on GitHub and SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by
the user or the person installing or operating it.

- Tracer indexes files only on the user's computer.
- The AI models (CLIP for photo search, RapidOCR for text in images) run locally and are bundled with the app.
- The local engine accepts connections only from `127.0.0.1`.
- Tracer contains no telemetry, analytics, crash uploading or automatic update checks.
