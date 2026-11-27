# Tally UI mockups

Design references for the five screens in `../PLAN.md`. They were made on a Claude design canvas:
https://claude.ai/artifact/HKTpMHpdcrc3VCuzQd4Ecu

These `.dc.html` files are the canvas's source format. They load a canvas-only runtime (`support.js`) and use its template syntax (`{{ }}`, `<sc-for>`, `<sc-if>`, `<x-dc>`), so they will **not** render on their own in a browser. Read them as markup specs: layout, copy, colors, sizes and states are all in the HTML and inline styles.

| File | Screen |
| --- | --- |
| `Sessions.dc.html` | 1 · Sessions (home) |
| `NewCount.dc.html` | 2 · New count + Shopify download |
| `Main.dc.html` | 3 · Scan (table layout, locked counts, Overwrite count dialog) |
| `Review.dc.html` | 4 · Review + export |
| `Setup.dc.html` | Settings / first run |

Window size in the mockups: 1280×800. Product names are `[Product title]` placeholders and all numbers are sample data.

## Design tokens used

| Token | Value |
| --- | --- |
| Font | Inter (UI), JetBrains Mono (SKUs, barcodes, scan field) |
| Background | `#F4F5F7` |
| Surface | `#FFFFFF`, border `#E2E4E9`, radius 12–16 px |
| Text / muted | `#16181D` / `#4A505C` |
| Primary button | `#16181D` on white text |
| Accent (focus, links, scan field) | `#1F5FBF` |
| Found / ready | `#1A7F37` on `#E8F5EC` |
| Over | `#8A4B00` on `#FDF0DC` |
| Short / not counted | `#9A2A2A` on `#FBE7E7` |
| Unknown code | `#9A3A0A` on `#FFF4EC` |
| Latest-scan row tint | `#EEF4FD` |
