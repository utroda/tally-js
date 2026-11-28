# Tally

A Mac desktop app for inventory counts: scan barcodes, see the matching Shopify product, and export an Excel file that flags counts that don't match Shopify's on-hand.

> **Status:** mid-rewrite from the original CLI to Electron + Vue 3. See [`docs/PLAN.md`](docs/PLAN.md) for the plan and milestones and [`docs/mockups/`](docs/mockups/) for the screen designs. Scanning, Shopify lookup and Review work; Excel export and sounds are not built yet.

This was born out of my need to speed up year-end inventory at a retail store.

## Requirements

- macOS
- Node.js 22.12+ (pinned with [Volta](https://volta.sh) in `package.json`)
- A barcode scanner in keyboard mode that sends Enter after each code (default for the Symbol LS2208). No `sudo` or Input Monitoring permission needed.

## Shopify setup

1. In Shopify's **Dev Dashboard**, create an app in the same organization as the store, with the read-only scopes `read_products`, `read_inventory` and `read_locations`, and install it on the store.
2. In Tally, open **Settings**, enter the store domain, client ID and client secret, and click **Save & test connection**. Pick the location if the store has more than one.

The client ID and secret are encrypted with the macOS Keychain (Electron `safeStorage`) and only sent to `*.myshopify.com`. Tally never writes to Shopify.

## Development

```sh
npm install
npm run dev        # launch the app with hot reload
npm test           # unit tests (Vitest)
npm run typecheck
npm run build      # typecheck + production bundles in out/
npm run dist:mac   # unsigned universal .dmg in dist/ (Apple Silicon + Intel)
npm run icon       # re-render build/icon.png + build/icon.icns from build/icon.svg
```

The app is unsigned for now, so the first launch on each Mac is blocked: open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**.

Each count is a folder in `~/Library/Application Support/Tally/sessions/<id>/` with three lowdb JSON files: `session.json` (details and cached totals), `snapshot.json` (the Shopify catalog, written only on download, refresh or row sync) and `counts.json` (counts and the scan log, written on every scan). Counts saved in the older single-file format are converted on first launch, keeping the original as `legacy-v1.json`. For a scratch run that doesn't touch your real counts:

```sh
TALLY_USER_DATA=/tmp/tally-dev npm run dev
```

`TALLY_SHOPIFY_BASE_URL=http://127.0.0.1:4599` sends Shopify requests to a local mock instead. Both variables are ignored in packaged builds.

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
