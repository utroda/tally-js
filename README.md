# Tally

A Mac desktop app for inventory counts: scan barcodes, see the matching Shopify product, and export an Excel file that flags counts that don't match Shopify's on-hand.

> **Status:** mid-rewrite from the original CLI to Electron + Vue 3. See [`docs/PLAN.md`](docs/PLAN.md) for the plan and milestones and [`docs/mockups/`](docs/mockups/) for the screen designs. Shopify lookup, Review and Excel export are not built yet.

This was born out of my need to speed up year-end inventory at a retail store.

## Requirements

- macOS
- Node.js 22.12+ (pinned with [Volta](https://volta.sh) in `package.json`)
- A barcode scanner in keyboard mode that sends Enter after each code (default for the Symbol LS2208). No `sudo` or Input Monitoring permission needed.

## Development

```sh
npm install
npm run dev        # launch the app with hot reload
npm test           # unit tests (Vitest)
npm run typecheck
npm run build      # typecheck + production bundles in out/
```

Counts are saved one JSON file per count in `~/Library/Application Support/Tally/sessions/`. For a scratch run that doesn't touch your real counts:

```sh
TALLY_USER_DATA=/tmp/tally-dev npm run dev
```

## Layout

```
src/
  main/       Electron main process: session files (lowdb), settings, IPC
  preload/    exposes the typed window.tally API to the renderer
  renderer/   Vue 3 UI: screens/, components/, composables/useScanner.ts
  shared/     types and pure logic used by both sides (scan timing, counts)
```

## How scans are detected

The scanner "types" the code fast and presses Enter. `useScanner()` treats keystrokes less than 50 ms apart followed by Enter as a scan, so human typing is never mistaken for one. Scans are ignored while another text field (search, dialogs) has focus. Slow typing into the scan field followed by Enter counts as a manual entry, for damaged labels.
