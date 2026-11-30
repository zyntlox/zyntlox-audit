# Releasing

Each public release is a snapshot of the private code taken with `scripts/export-public.ts`, not a live mirror.

- This export: ZGI 2.7, CLI 0.1.0, private commit a1a3e133d4.
- Bump the CLI version for every ZGI release (the `VERSIONS.json` file records both).
- A release becomes MIT-licensed two years after it is published (FSL-1.1-MIT); keep the publish date of every release.
- Before publishing: run the tests, build, and scan the exported tree for secrets (for example `gitleaks dir`).
