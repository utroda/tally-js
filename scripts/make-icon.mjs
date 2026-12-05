// Renders build/icon.svg to build/icon.png (1024 px) and build/icon.icns.
// Run with `npm run icon` (uses the project's Electron to rasterize, and
// macOS sips + iconutil for the .icns).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";

const dir = join(import.meta.dirname, "..", "build");
const svg = readFileSync(join(dir, "icon.svg"), "utf8");

// No top-level await before 'ready': in an ESM main script it delays the event.
app.dock?.hide();
setTimeout(() => {
  console.error("Timed out rendering the icon");
  app.exit(1);
}, 30_000).unref();
app
  .whenReady()
  .then(render)
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });

async function render() {
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true, deviceScaleFactor: 1 },
  });
  const html = `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 300));
  let image = await win.webContents.capturePage({
    x: 0,
    y: 0,
    width: 1024,
    height: 1024,
  });
  if (image.getSize().width !== 1024)
    image = image.resize({ width: 1024, height: 1024, quality: "best" });
  const png = join(dir, "icon.png");
  writeFileSync(png, image.toPNG());

  const iconset = join(dir, "icon.iconset");
  rmSync(iconset, { recursive: true, force: true });
  mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const px = size * scale;
      const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
      execFileSync(
        "sips",
        ["-z", String(px), String(px), png, "--out", join(iconset, name)],
        { stdio: "ignore" },
      );
    }
  }
  execFileSync("iconutil", [
    "-c",
    "icns",
    iconset,
    "-o",
    join(dir, "icon.icns"),
  ]);
  rmSync(iconset, { recursive: true, force: true });
  console.log("Wrote build/icon.png and build/icon.icns");
  app.quit();
}
