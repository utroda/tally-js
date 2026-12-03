# Tally

A Mac desktop app for inventory counts. Scan barcodes, see the matching Shopify product as you go, then review what's over, short or missing against Shopify's on-hand and jump straight to each product in Shopify admin to fix it.

It started as a way to speed up year-end inventory at a retail store. Tally only reads from Shopify; you make the corrections yourself in Shopify admin.

![Scanning a count: newest scans first, with counted vs. Shopify on-hand](docs/screenshots/scan.png)

<table>
  <tr>
    <td><img src="docs/screenshots/review.png" alt="Review: mismatches, lost and found value, links to Shopify admin"></td>
    <td><img src="docs/screenshots/sessions.png" alt="Sessions: saved counts with units and mismatches"></td>
  </tr>
  <tr>
    <td align="center">Review</td>
    <td align="center">Counts</td>
  </tr>
</table>

<sub>Screenshots use a made-up store and products.</sub>

## Status

Version 2 is a rewrite of the original Node CLI as an Electron + Vue 3 app. It's an alpha (`2.0.0-alpha.0`) and usable for real counts. It's built for the store's own Macs, not for public distribution.

| Area | State |
| --- | --- |
| Scanning (keyboard-mode scanners, manual entry) | ✅ Done |
| Shopify connection, catalog download, lookup by SKU or barcode | ✅ Done |
| Scan screen: live table, search, locked counts with overwrite dialog | ✅ Done |
| Review: status filters, links to Shopify admin, refresh and per-row sync, lost/found value | ✅ Done |
| Alert sounds for unknown, duplicate and unsaved scans | ✅ Done |
| Unsigned universal `.dmg` | ✅ Done |

## How a count works

1. **Settings.** Connect to Shopify once per Mac and test the scanner.
2. **New count.** Name the count. Tally downloads a snapshot of every variant: SKU, barcode, titles, image, on-hand at your location, cost and price.
3. **Scan.** Each scan is matched to a product locally, so it's instant and works if the connection drops. The table shows newest scans first: the row you just scanned flashes, and the **Last scan** column reads "just now", "2 minutes ago" and so on. Counts are locked, and changing one goes through the pencil's **Overwrite count** dialog. Codes that match nothing, or match several products, are flagged.
4. **Review.** Filter by *Mismatched*, *Not counted*, *Unknown codes* or *Duplicates*. Products that are over, short or not counted link straight to Shopify admin, where you fix on-hand. After you fix one, sync its row to pull the new number. **Refresh Shopify numbers** re-downloads everything if the store kept selling during the count. The **Lost / Found / Net** tiles value the differences at cost and at retail, measured against on-hand when the count started.

Counts are saved on every scan. You can close the app at any point and continue a count later from the Sessions screen.

## Install

1. Build `Tally-<version>-universal.dmg` with `npm run dist:mac` (see [Development](#development)). It runs on Apple Silicon and Intel.
2. Drag **Tally** into Applications.
3. Tally is for our own Macs, not public distribution, so it isn't signed and macOS blocks the first launch. Open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. You only do this once per Mac.

## Requirements

- macOS
- A barcode scanner in keyboard mode that sends Enter after each code. The Symbol LS2208 does this by default. No `sudo` or Input Monitoring permission is needed.
- A Shopify store you can add an app to

## Shopify setup

1. In Shopify's **Dev Dashboard**, create an app in the same organization as the store. Give it the read-only scopes `read_products`, `read_inventory` and `read_locations`, then install it on the store.
2. In Tally, open **Settings**, enter the store domain, client ID and client secret, and click **Save & test connection**. If the store has more than one location, pick the one you're counting.

<img src="docs/screenshots/settings.png" alt="Settings: Shopify connection and scanner test" width="720">

The client ID and secret are encrypted with the macOS Keychain (Electron `safeStorage`) and are only sent to `*.myshopify.com`. Tally exchanges them for a short-lived access token when it needs one.

The catalog downloads with a single Shopify bulk export. If Shopify refuses the bulk request, Tally falls back to paging through the catalog, which is slower but gives the same result.

## Scanner

The scanner "types" each code quickly and presses Enter. Tally counts it as a scan when the keystrokes are no more than 50 ms apart and the code is at least 3 characters, so human typing is never mistaken for a scan. You can change the gap in **Settings → Scanner**, where test scans show how fast the scanner reads.

- Scans work wherever focus is in the window, except in another text field such as search or a dialog. Those fields never add counts.
- Typing a code slowly into the scan field and pressing Enter records a manual entry, for damaged labels.
- If Tally isn't the front app, the scan bar turns red, because scans would go to whichever app is in front.
- Codes are matched by SKU or barcode. UPC-A and EAN-13 match with or without a leading zero.
- Problem scans play an alert so you don't have to watch the screen: a rising two-tone for unknown codes, a falling one for duplicates, and a low buzz when a scan wasn't saved or arrived while the overwrite dialog was open. The scanner already beeps on every read, so found scans are silent unless you turn on the quiet tick. Both are in **Settings → Scanner**, with previews.

## Development

Requires Node.js 22.12+. The exact version is pinned with [Volta](https://volta.sh) in `package.json`.

```sh
npm install
npm run dev        # launch the app with hot reload
npm test           # unit tests (Vitest)
npm run typecheck
npm run build      # typecheck + production bundles in out/
npm run dist:mac   # unsigned universal .dmg in dist/
npm run icon       # re-render build/icon.png and build/icon.icns from build/icon.svg
```

Two environment variables help in development. Both are ignored in packaged builds.

```sh
# Scratch data folder, so a test run doesn't touch your real counts
TALLY_USER_DATA=/tmp/tally-dev npm run dev

# Send Shopify requests to a local mock
TALLY_SHOPIFY_BASE_URL=http://127.0.0.1:4599 npm run dev
```

### Where data lives

Each count is a folder in `~/Library/Application Support/Tally/sessions/<id>/` holding three [lowdb](https://github.com/typicode/lowdb) JSON files:

| File | Contents | Written |
| --- | --- | --- |
| `session.json` | Name, dates, location, cached totals | On changes |
| `snapshot.json` | The Shopify catalog for this count | On download, refresh or row sync |
| `counts.json` | Counts and the scan log | On every scan |

Counts saved in the older single-file format are converted on first launch, and the original is kept as `legacy-v1.json`.

### Layout

```
src/
  main/       Electron main process: Shopify client, credentials, session files, settings, IPC
  preload/    exposes the typed window.tally API to the renderer
  renderer/   Vue 3 UI: screens/, components/, composables/ (useScanner, useCatalogDownload)
  shared/     types and pure logic used by both sides: scan timing, code matching, status rules
build/        app icon sources
```

The renderer never touches the network, files or the Keychain. It goes through `window.tally`, and the main process does the work.

## License

ISC
