# Open dataset: build and release

`scripts/build-dataset.ts` turns the scanner's `summary-*.csv` files into the release table.

```
npx tsx scripts/build-dataset.ts --in scans --out dist --date 2026-12-14 --list-id Y82ZG --domains domains.csv
```

- `--in` holds `<date>/light/summary-*.csv` (unzipped scan artifacts side by side).
- The highest `attempt` per domain is kept.
- Output per scan date: `scan_date=<date>/summary.csv`, `summary.csv.gz`, `MANIFEST.json` (counts, versions, list ID, SHA-256), `missing_domains.txt` when the scan did not cover the whole frozen list. `DATA_DICTIONARY.md` is generated from the column list in the script.
- Nothing is written if a rule breaks: unknown status, score outside 0-100, a score on a row that is not `ok`, no score on an `ok` row, duplicate domain, a domain outside the frozen list, a bad date.
- Empty means not measured, never zero.

The same domain list (`domains.csv`, every 5th Tranco rank, frozen once) is rescanned every month, so each domain gets one row per `scan_date`.
