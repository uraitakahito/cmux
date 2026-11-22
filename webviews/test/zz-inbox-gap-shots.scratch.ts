// SCRATCH (not committed): crops of agent-pane.turn-boundary-gaps woken variants, and the boxes.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { galleryFrame, warmGalleryFrame } from "./support/galleryFrame";

const out = process.argv[2]!;
mkdirSync(out, { recursive: true });
const ENTRY = "agent-pane.turn-boundary-gaps";
const { createServer } = await import("vite");
const webviews = path.resolve(import.meta.dir, "..");
const vite = await createServer({
  configFile: path.join(webviews, "vite.config.gallery-dev.ts"),
  server: { port: 0, host: "127.0.0.1", strictPort: false },
  logLevel: "error",
});
await vite.listen();
const browser = await chromium.launch({ headless: true });
await warmGalleryFrame(vite, ENTRY, { browser, params: { variant: "woken-inbox" } });
const port = (vite.httpServer!.address() as { port: number }).port;
const report: Record<string, unknown> = {};
for (const variant of ["woken-inbox", "woken-one", "woken-lines", "inbox"]) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 2 });
  await page.goto(
    `http://127.0.0.1:${port}${galleryFrame(ENTRY, { variant, width: 900, theme: "Catppuccin Mocha", reducedMotion: "true" })}`,
  );
  await page.waitForFunction(() => document.documentElement.dataset.galleryReady === "1", undefined, { timeout: 120_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("article.acpmux-row")].map((element) => {
      const box = element.getBoundingClientRect();
      return { id: element.dataset.rowId, cls: element.className, top: box.top, bottom: box.bottom, text: (element.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 60) };
    }),
  );
  report[variant] = rows;
  const reply = rows.find((row) => row.id === "gap-reply");
  const last = rows.at(-1);
  if (reply && last) {
    const top = Math.max(0, reply.top - 12);
    await page.screenshot({
      path: path.join(out, `${variant}.png`),
      clip: { x: 0, y: top, width: 1000, height: Math.min(900 - top, last.bottom - top + 16) },
    });
  }
  await page.close();
}
writeFileSync(path.join(out, "rows.json"), JSON.stringify(report, null, 2));
await browser.close();
await vite.close();
process.exit(0);
