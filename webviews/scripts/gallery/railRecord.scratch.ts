// Scratch: records the rail-reveal gesture per arm (before = immediate, after = intent).
import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright";

const webviews = process.cwd();
const out = process.env.FAST_CHECKS_OUT ?? "/tmp/rail-out";
mkdirSync(out, { recursive: true });
const { createServer } = await import("vite");
const vite = await createServer({
  configFile: path.join(webviews, "vite.config.gallery-dev.ts"),
  server: { port: 0, host: "127.0.0.1" },
  logLevel: "error",
});
await vite.listen();
const port = (vite.httpServer!.address() as { port: number }).port;
const browser = await chromium.launch({ headless: true });
const VIEW = { width: 360, height: 680 };
const log: any[] = [];

const url = (arm: string, width: string) =>
  `http://127.0.0.1:${port}/gallery/frame.html?entry=agent-pane.thread-minimap-reveal&variant=resting&exp=thread-minimap-reveal&arm=${arm}&width=${width}`;

async function load(page: Page, arm: string, width: string, label: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(url(arm, width));
    try {
      await page.waitForSelector('html[data-gallery-ready="1"]', { timeout: 90_000 });
      await page.waitForSelector(".acpmux-minimap__strip", { timeout: 30_000, state: "attached" });
      break;
    } catch (e) {
      if (attempt === 2) throw e;
    }
  }
  await page.evaluate((label) => {
    const dot = document.createElement("div");
    dot.id = "rec-cursor";
    Object.assign(dot.style, {
      position: "fixed", width: "14px", height: "14px", borderRadius: "50%", background: "rgba(255,60,60,0.85)",
      border: "2px solid white", pointerEvents: "none", zIndex: "2147483647", left: "-50px", top: "-50px",
      transform: "translate(-50%,-50%)", boxShadow: "0 0 4px black",
    });
    document.documentElement.appendChild(dot);
    const tag = document.createElement("div");
    tag.id = "rec-tag";
    tag.textContent = label;
    Object.assign(tag.style, {
      position: "fixed", right: "4px", bottom: "4px", left: "4px", font: "600 12px -apple-system,sans-serif",
      color: "white", background: "rgba(0,0,0,0.75)", padding: "4px 6px", borderRadius: "4px",
      pointerEvents: "none", zIndex: "2147483646",
    });
    document.documentElement.appendChild(tag);
    const sel = document.createElement("div");
    sel.id = "rec-state";
    Object.assign(sel.style, {
      position: "fixed", right: "4px", bottom: "30px", left: "4px", font: "11px ui-monospace,monospace",
      color: "white", background: "rgba(0,0,0,0.6)", padding: "3px 6px", borderRadius: "4px",
      pointerEvents: "none", zIndex: "2147483646", whiteSpace: "pre",
    });
    document.documentElement.appendChild(sel);
    const update = () => {
      const rail = document.querySelector(".acpmux-minimap__rail") as HTMLElement | null;
      const card = document.querySelector(".acpmux-minimap__card");
      const s = String(getSelection() ?? "").replace(/\s+/g, " ");
      sel.textContent =
        `rail: ${rail && !rail.hasAttribute("data-occluded") ? "REVEALED" : "hidden"}  card: ${card ? "SHOWN" : "none"}\n` +
        `selected: ${s.length} chars`;
      requestAnimationFrame(update);
    };
    update();
    addEventListener("pointermove", (e) => { dot.style.left = e.clientX + "px"; dot.style.top = e.clientY + "px"; }, true);
    addEventListener("pointerdown", () => { dot.style.background = "rgba(255,200,0,0.95)"; }, true);
    addEventListener("pointerup", () => { dot.style.background = "rgba(255,60,60,0.85)"; }, true);
  }, label);
  await page.waitForTimeout(400);
}

async function state(page: Page) {
  return page.evaluate(() => {
    const rail = document.querySelector(".acpmux-minimap__rail") as HTMLElement | null;
    return {
      railRevealed: !!rail && !rail.hasAttribute("data-occluded"),
      card: !!document.querySelector(".acpmux-minimap__card"),
      selected: String(getSelection() ?? "").length,
    };
  });
}

async function glide(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, ms: number) {
  const steps = Math.max(2, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await page.waitForTimeout(16);
  }
}

/** Press in a reply's text, drag left and down into the edge strip and along it, release, then rest. */
async function gesture(page: Page, arm: string, width: string, shots?: string) {
  const strip = (await page.locator(".acpmux-minimap__strip").first().boundingBox())!;
  // A reply paragraph whose middle is in view, right of the strip.
  const start = await page.evaluate((stripRight) => {
    const ps = [...document.querySelectorAll(".cv-assistant p, .cv-assistant, .cv-user__bubble")] as HTMLElement[];
    for (const p of ps) {
      const r = p.getBoundingClientRect();
      if (r.top > 80 && r.bottom < innerHeight - 160 && r.right > stripRight + 40)
        return { x: Math.min(r.right - 10, Math.max(stripRight + 50, r.left + r.width * 0.7)), y: r.top + Math.min(8, r.height / 2) };
    }
    return { x: stripRight + 80, y: innerHeight / 3 };
  }, strip.x + strip.width);
  const edge = { x: strip.x + strip.width / 2, y: start.y + 40 };
  await page.mouse.move(start.x + 20, start.y - 20);
  await glide(page, { x: start.x + 20, y: start.y - 20 }, start, 250);
  await page.waitForTimeout(250);
  await page.mouse.down();
  await glide(page, start, { x: start.x - 20, y: start.y + 18 }, 300);
  await glide(page, { x: start.x - 20, y: start.y + 18 }, edge, 700);
  const mid1 = await state(page);
  // Along the strip, still pressed: the selection should keep extending.
  await glide(page, edge, { x: edge.x, y: edge.y + 120 }, 900);
  await page.waitForTimeout(500);
  const mid = await state(page);
  if (shots) await page.screenshot({ path: `${shots}-drag.png` });
  await page.mouse.up();
  await page.waitForTimeout(150);
  // A rest on the strip with no button down.
  await page.waitForTimeout(900);
  const rest = await state(page);
  if (shots) await page.screenshot({ path: `${shots}-rest.png` });
  await glide(page, { x: edge.x, y: edge.y + 120 }, { x: start.x + 40, y: edge.y + 120 }, 300);
  await page.waitForTimeout(400);
  log.push({ arm, width, strip, start, enteredStrip: mid1, dragAlongStrip: mid, restAfterRelease: rest });
}

const names: Record<string, string> = { narrow: "quarter 160px", normal: "third 220px", wide: "half 320px" };
for (const [arm, tag] of [["immediate", "BEFORE (old: immediate)"], ["intent", "AFTER (fix: intent)"]] as const) {
  const dir = path.join(out, `video-${arm}`);
  mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({ viewport: VIEW, recordVideo: { dir, size: VIEW } });
  const page = await context.newPage();
  for (const width of ["narrow", "normal"]) {
    await load(page, arm, width, `${tag} · ${names[width]}`);
    await gesture(page, arm, width, path.join(out, `${arm}-${width}`));
  }
  const video = page.video();
  await context.close();
  if (video) renameSync(await video.path(), path.join(out, `rail-${arm === "immediate" ? "before" : "after"}.webm`));
}
// Stills: the intent arm mid-drag at half too, plus quarter/third from above.
{
  const context = await browser.newContext({ viewport: VIEW });
  const page = await context.newPage();
  for (const arm of ["immediate", "intent"]) {
    await load(page, arm, "wide", `${arm === "immediate" ? "BEFORE" : "AFTER"} · ${names.wide}`);
    await gesture(page, arm, "wide", path.join(out, `${arm}-wide`));
  }
  await context.close();
}
writeFileSync(path.join(out, "states.json"), JSON.stringify(log, null, 2));
console.log(JSON.stringify(log, null, 1));
await browser.close();
await vite.close();
console.log("files:", readdirSync(out));
