# LinkUp design report

Deliverables:

- `docs/DesignReport.pdf` — 8-page A4 report, rendered from the HTML below.
- `docs/design/report.html` — standalone editable HTML (images live in `assets/`).
- `docs/design/report.template.html` — source template with `{{PLACEHOLDER}}` slots.
- `docs/design/assets/` — UI screenshots and logo used by the report.

Regenerate everything:

```powershell
# 1. Seed an isolated PGlite database, start the real server, capture screenshots.
node docs/design/capture-screenshots.cjs

# 2. Compute charts/tables from docs/benchmarks/native/results.json and print the PDF.
node docs/design/build-report.cjs
```

`build-report.cjs` needs Playwright with the `msedge` channel installed. It prints the measured
height of every A4 sheet and refuses to write a PDF if any sheet exceeds the 275 mm printable
area. Benchmark numbers are read from `docs/benchmarks/native/results.json`; the report never
hard-codes measured values.

The screenshots are real UI captures against seeded data, not mockups. The capture script creates
7 accounts, 3 friendships, 2 groups, 9 private messages, 7 group messages, one WAV voice message
and 3 friend requests in a throwaway database, so reruns are reproducible.
