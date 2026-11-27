# Tally — Desktop App Plan

Nov 27, 2026 · Jared

> Source of truth: https://claude.ai/artifact/E1KDH3RiD1NzQRsC57MiQ1 (exported to Markdown for local development)

## Overview

Tally becomes a Mac desktop app (Electron + Vue 3) that scans barcodes, shows the matching Shopify product as you scan, and exports an Excel file that flags counts that don't match Shopify's on-hand. It replaces the CLI in [utroda/tally-js](https://github.com/utroda/tally-js).

**Goals**

- Scan with the existing Symbol LS2208 (or any keyboard-mode scanner) without `sudo`.
- Show product name, variant and photo for each scan, looked up by SKU or barcode.
- Export an `.xlsx` with counted vs. Shopify on-hand and mismatches highlighted.
- Install on several Macs with nothing to host.

**Non-goals**

- Writing counts back to Shopify. The app is read-only against Shopify.
- Combining counts from several laptops. Each laptop runs its own independent count.
- Multiple Shopify locations. The store has one.
- Windows or Linux builds.

## Architecture

Electron with a Vue 3 renderer, scaffolded with electron-vite and written in TypeScript. The renderer never touches the network, files or credentials; it asks the main process through a small preload API.

```
 LS2208 scanner ──keystrokes──▶ Renderer (Vue 3) ◀──IPC──▶ Preload ◀──IPC──▶ Main process
 (keyboard mode,                Vue screens,              window.tally       Shopify, storage,
  code + Enter)                 useScanner()              typed bridge       export, tokens
                                                                                  │
                     ┌──────────────────────┬──────────────────────┬──────────────┴───────┐
                     ▼                      ▼                      ▼                      ▼
             Shopify Admin API       macOS Keychain          Session files          Excel workbook
             GraphQL, read-only      client ID + secret      lowdb JSON,            ExcelJS, 4 sheets,
             catalog + on-hand       via safeStorage         one file per count     macOS Save dialog
```

All Shopify, file and Keychain access stays in the main process. The scanner only ever talks to the renderer, as keystrokes.

```
src/
  main/        index.ts, shopify.ts, auth.ts, sessions.ts, export.ts
  preload/     index.ts            # exposes window.tally
  renderer/    App.vue, screens/, components/, composables/useScanner.ts
  shared/      types.ts, status.ts # status rules used by Review + export
```

What carries over from the current repo: lowdb, the session/count idea, and the export step. `node-hid`, `inquirer`, `chalk` and `json2xls` are dropped.

## Scanner input

The scanner is read as keyboard input in the renderer, replacing `node-hid` and `usbScanner.js`. The LS2208 types the code and sends Enter by default, so no `sudo` and no macOS Input Monitoring permission are needed.

`useScanner()` composable:

1. Listens to `keydown` on `window` while the Scan screen is active.
2. Buffers printable keys. If the gap between keys exceeds 50 ms, the buffer resets, so a person typing is never mistaken for a scan.
3. On Enter with 3+ buffered characters, emits the code (trimmed) and clears the buffer.
4. Ignores input when a text field other than the scan field has focus, so typing in search or settings never adds counts.

The Scan screen also has a visible manual-entry field, for damaged labels. A window-blur indicator warns when the app loses focus, since scans then go to whatever app is in front.

The 50 ms threshold should be checked against the real LS2208 in the first milestone and made a setting if needed.

## Shopify integration

The app downloads a read-only snapshot of the catalog when a count starts and looks up every scan locally. Nothing is written to Shopify.

**Access**

- New admin-created custom apps can't be made since Jan 1, 2026, so the app is created in Shopify's Dev Dashboard.
- Scopes: `read_products`, `read_inventory`, `read_locations`.
- Each Mac enters the store domain, client ID and client secret once in Settings. They're encrypted with Electron `safeStorage` (macOS Keychain) and never shipped in the build.
- The main process exchanges them for an access token (client credentials grant). Tokens last 24 hours, so the app fetches a new one on start and on any 401.

**Catalog snapshot** (GraphQL Admin API, pinned to version 2026-10)

- Page through `productVariants(first: 250)` for: variant ID, SKU, barcode, variant title, product title, featured image URL, and the `on_hand` quantity at the store's location.
- Show progress ("1,250 of 3,400 variants"). If catalogs grow past a few thousand variants, switch to a bulk operation.
- Store the snapshot with the count session along with its timestamp. Exports show that time so readers know what "Shopify on-hand" refers to.
- A "Refresh Shopify numbers" action re-downloads on-hand quantities before export, without touching counts.

**Lookup on scan**

- Build an in-memory index keyed by normalized SKU and normalized barcode (trimmed, upper-cased).
- For numeric codes, also try with and without one leading zero, since UPC-A (12 digits) and EAN-13 (13 digits) differ by a leading 0.
- Match by SKU first, then barcode. No match = an unknown code, counted and flagged, never dropped.
- Two variants sharing a SKU or barcode are flagged on the Review screen, since the count can't tell them apart.

**Images**: loaded from Shopify's CDN with a width parameter (about 160 px). If the network drops mid-count, scanning still works and only photos go missing.

## Data model and storage

Each count is a session saved as its own JSON file with lowdb, under `~/Library/Application Support/Tally/sessions/`. One file per session means an old count can be reopened and re-exported, and a corrupt file only affects one count.

| Record | Fields | Notes |
| --- | --- | --- |
| Session | id, name, createdAt, closedAt, locationId, snapshotAt | Name defaults to "Year-end 2026" |
| Snapshot variant | variantId, sku, barcode, productTitle, variantTitle, imageUrl, onHand | Copied from Shopify at start or refresh |
| Count | code, variantId (or null), count, firstScannedAt, lastScannedAt | Keyed by the scanned code |
| Scan event | code, at, delta (+1 per scan, or an overwrite to a set value) | Append-only; powers the newest-first order and the last-scan chip |

- Counts are derived from scan events and stored alongside them, so a crash never loses more than the scan in flight.
- Writes happen in the main process. The renderer calls through a typed `window.tally` API exposed by the preload script.
- Settings (store domain, location, scanner timing) live in a separate `settings.json`; credentials live only in the Keychain.

## Mismatch rules and Excel export

Every variant gets one status, and the export is built with ExcelJS (replacing the unmaintained `json2xls`) so mismatched rows can be colored.

| Status | Rule | Row color |
| --- | --- | --- |
| Match | counted = Shopify on-hand | none |
| Over | counted > on-hand | amber |
| Short | counted < on-hand, counted > 0 | red |
| Not counted | on-hand > 0, never scanned | red |
| Unknown code | scanned code matched no variant | grey |
| Duplicate | code matches 2+ variants | grey |

Variants with on-hand of 0 or less that were never scanned are left out entirely; they aren't a finding. Negative on-hand is shown as-is and always marked a mismatch.

**Workbook** — `Tally <session name> <yyyy-mm-dd>.xlsx`, saved via a macOS Save dialog:

1. **Summary** — session name, count date, Shopify snapshot time, store, totals by status, total units counted vs. on-hand.
2. **Counts** — every counted variant: SKU, barcode, product, variant, counted, Shopify on-hand, difference, status. Frozen header, filters on, sorted by status then product.
3. **Not counted** — variants Shopify has in stock that nobody scanned.
4. **Unknown codes** — scanned codes with no match, with their counts and first/last scan times.

Difference is written as an Excel formula (`=counted − on-hand`), so edits in the spreadsheet recalculate. Product photos are not embedded, to keep the file small.

## Screens

Five screens cover the whole flow; the mockups in `docs/mockups/` lock them down.

| Screen | Mockup file | Key elements |
| --- | --- | --- |
| Sessions (home) | `Sessions.dc.html` | List of counts (name, date, units, mismatched, status), New count, Continue, Export again, Settings link, Shopify connection status |
| New count | `NewCount.dc.html` | Count name, Shopify connection + location checks, download progress (n of N variants), Cancel, Start scanning (enabled when download finishes) |
| Scan | `Main.dc.html` | Scan field with "Scanner ready" state, totals (units, variants, unknown), last-scan chip, search, table of counted items newest first (photo, product/variant, SKU, barcode, counted, on-hand, diff, last scan). Counts are disabled inputs; a pencil button opens an "Overwrite count?" dialog (current count, on-hand, new count, Cancel / Overwrite). Unknown codes show as orange rows. |
| Review + export | `Review.dc.html` | Filter tabs (All counted, Mismatched, Not counted, Unknown codes, Duplicates) with counts, search, Refresh Shopify numbers, table with status pills and row tint, footer totals, Export to Excel |
| Settings / first run | `Setup.dc.html` | Store domain, client ID, client secret (Keychain note), location, Test connection; scanner test pad, keystroke-gap setting, sounds toggle |

The Scan screen is used standing up with a scanner in one hand, often a few feet from the laptop. It needs a distinct sound and color for found, unknown and duplicate scans, and no small click targets for common actions.

## Packaging and distribution

The app ships as a universal `.dmg` (Apple Silicon + Intel) built by `electron-builder`, published to GitHub Releases. Nothing is hosted.

- **Updates**: `electron-updater` checks GitHub Releases on launch. If the repo stays private, it needs a read-only token; making releases public avoids that.
- **Signing**: without an Apple Developer account ($99/yr), each Mac approves the app once under System Settings → Privacy & Security → Open Anyway. Unsigned apps also can't auto-update cleanly on macOS, so updates would be manual re-installs.
- **Recommendation**: start unsigned for the first count; sign and notarize if more than a few Macs or anyone non-technical will install it.
- **CI**: a GitHub Actions workflow on a `macos-latest` runner builds the `.dmg` on each version tag.

## Milestones

UI mockups come first; each milestone after that ends in something runnable on a Mac.

1. **Mockups locked** — Setup, Sessions, New count, Scan and Review screens agreed.
2. **Shell** — electron-vite + Vue 3 scaffold, preload API, sessions saved with lowdb, `useScanner()` working with the LS2208 (threshold confirmed).
3. **Shopify** — Settings + Keychain storage, token exchange, catalog snapshot with progress, scan lookup by SKU/barcode.
4. **Scan screen** — scan table, overwrite-count dialog, search, unknown and duplicate alerts, sounds.
5. **Review + export** — status rules, filters, ExcelJS workbook.
6. **Ship** — `.dmg` build, GitHub Actions release, install on one other Mac, dry-run count of one shelf.

## Open questions

- [ ] Do product labels carry your SKU, the manufacturer UPC, or both? This decides whether SKU or barcode is matched first.
- [ ] Roughly how many variants are in the catalog? Over ~5,000 means building the bulk-operation path now.
- [ ] Will the store be selling while the count runs? If yes, refresh Shopify numbers right before export.
- [ ] Unsigned to start, or buy the Apple Developer account up front?
- [ ] Should Review's count cells also be locked behind the overwrite dialog, like the Scan screen?
