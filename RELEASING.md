# Releasing

Each public release is a snapshot of the private code taken with `scripts/export-public.ts`, not a live mirror.

- This export: ZGI 3.7, CLI 0.4.0, private commit 7cf2dde3fa.
- Bump the CLI version for every ZGI release (the `VERSIONS.json` file records both).
- A release becomes MIT-licensed two years after it is published (FSL-1.1-MIT); keep the publish date of every release.
- Before publishing: run the tests, build, and scan the exported tree for secrets (for example `gitleaks dir`).
