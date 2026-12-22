# Security policy

Tracer indexes private files, so security reports are taken seriously.

## Reporting a vulnerability

Please **do not open a public issue.** Use GitHub's private reporting instead:

1. Go to the repo's [**Security** tab → **Report a vulnerability**](https://github.com/Aditya-57123/tracer/security/advisories/new).
2. Describe the problem, the affected version, and the steps to reproduce it. Use test data only.

You will get an answer within 7 days. Once a fix is released, the advisory is published with credit to you,
unless you prefer to stay anonymous.

## Supported versions

Only the latest release receives security fixes.

## Security model, in short

- The engine listens only on `127.0.0.1`. Every request needs a random token that the app creates for each
  session.
- No data leaves the computer. The AI models are bundled and loaded offline.
- Tracer never deletes or moves files by itself. Key and password files (`.pem`, `.key`, keystores and similar)
  are listed by name only and never opened, previewed or OCR'd.
- Installers are built on GitHub Actions from tagged source. The release page lists their SHA-256 checksums.
