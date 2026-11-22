// l10n-allow-file: scratch capture script, never committed (a1315 tooltip gaps Before/After).
// Runs on the fleet only (cmux-ci test): the real stylesheets and the real tooltip and card code in
// Chromium, base (595944fe) beside this tree, light and dark. Writes PNGs to $FAST_CHECKS_OUT.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright";

const out = process.env.FAST_CHECKS_OUT ?? "/tmp/shots";
fs.mkdirSync(out, { recursive: true });
const src = path.resolve(import.meta.dir, "..");
const read = (file: string) => fs.readFileSync(path.join(src, file), "utf8");
const shared = ["ui/popupSurface.css", "ui/ui.css", "ui/glass/glass.css"].map(read).join("\n");
const css = {
  before: (read("ui/zz-base-desktop.css.txt") + "\n" + shared).replace(/^@import .*$/gm, ""),
  after: (read("pages/shared/desktop.css") + "\n" + shared).replace(/^@import .*$/gm, ""),
};

async function bundle(code: string, name: string): Promise<{ js: string; css: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shots-"));
  const entry = path.join(dir, `${name}.tsx`);
  fs.writeFileSync(entry, code);
  const built = await Bun.build({ entrypoints: [entry], target: "browser", define: { "process.env.NODE_ENV": '"development"' } });
  if (!built.success) throw new Error(built.logs.join("\n"));
  let js = "";
  let style = "";
  for (const output of built.outputs) {
    if (output.path.endsWith(".css")) style += await output.text();
    else js += await output.text();
  }
  return { js, css: style };
}

const tips = {
  before: await bundle(
    `import { installTooltips } from ${JSON.stringify(path.join(src, "ui/zzBaseTitleTooltips.ts"))};
     (window as any).install = () => void installTooltips(document);`,
    "before",
  ),
  after: await bundle(
    `import { installTooltips } from ${JSON.stringify(path.join(src, "ui/titleTooltips.ts"))};
     (window as any).install = () => void installTooltips(document);`,
    "after",
  ),
};
const card = await bundle(
  `import { createRoot } from "react-dom/client";
   import { WithFacts } from ${JSON.stringify(path.join(src, "agent-session/acpmux/chips/FactsHoverCard.tsx"))};
   const PATH = "/Users/you/fun/cmux-worktrees/payments-service/apps/checkout";
   function Row({ facts }: { facts: boolean }) {
     const span = (props: object) => <span {...props} id="project" style={{ color: "var(--cmux-text)", opacity: 0.6, maxWidth: 90, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "inline-block", verticalAlign: "bottom" }}>checkout</span>;
     return (
       <div style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 14px", width: 340, font: "13px system-ui", color: "var(--cmux-text)" }}>
         <span style={{ flex: 1 }}>Fix the retry banner</span>
         {facts ? <WithFacts facts={[{ value: PATH, code: true }]}>{(trigger) => span(trigger)}</WithFacts> : span({ "aria-description": PATH })}
         <span style={{ opacity: 0.5 }}>3m</span>
       </div>
     );
   }
   (window as any).mount = (facts: boolean) => createRoot(document.getElementById("root")!).render(<Row facts={facts} />);`,
  "card",
);

const themes = {
  dark: "--cmux-surface-solid:rgb(30,30,46);--cmux-popup-surface:rgb(52,49,68);--cmux-text:rgb(224,222,244);--cmux-text-secondary:rgba(224,222,244,0.64);--cmux-separator:rgba(128,128,128,0.25);background:rgb(30,30,46);color-scheme:dark",
  light: "--cmux-surface-solid:rgb(250,250,250);--cmux-popup-surface:rgb(255,255,255);--cmux-text:rgb(36,41,47);--cmux-text-secondary:rgba(36,41,47,0.64);--cmux-separator:rgba(128,128,128,0.25);background:rgb(250,250,250);color-scheme:light",
};

const browser = await chromium.launch({ headless: true });
async function page(theme: keyof typeof themes, look: "before" | "after", body: string, scripts: string[], style = ""): Promise<Page> {
  const p = await browser.newPage({ viewport: { width: 420, height: 200 }, deviceScaleFactor: 2 });
  await p.setContent(
    `<!doctype html><html style="${themes[theme]}"><head><style>${css[look]}\n${style}</style></head><body style="margin:0">${body}</body></html>`,
  );
  p.on("pageerror", (error) => console.log(`pageerror ${look} ${theme}: ${error.stack ?? error}`));
  p.on("console", (message) => message.type() === "error" && console.log(`console ${look} ${theme}: ${message.text().slice(0, 600)}`));
  await p.addScriptTag({ content: "window.addEventListener('error', (e) => console.error('STACK ' + (e.error && e.error.stack)));" });
  for (const content of scripts) await p.addScriptTag({ content, type: "module" });
  return p;
}

const LONG = "Open the pull request for the payments service in a new tab beside this chat";
for (const theme of ["light", "dark"] as const)
  for (const look of ["before", "after"] as const) {
    // A long title on an icon button: two lines before, one line with an ellipsis after.
    const p = await page(
      theme,
      look,
      `<button id="b" title="${LONG}&#10;Opens beside this chat." data-tooltip-detail="Keeps this chat as it is." style="position:absolute;left:24px;top:24px;width:28px;height:28px"></button>`,
      [tips[look].js],
    );
    await p.waitForFunction(() => typeof (window as any).install === "function");
    await p.evaluate(() => (window as any).install());
    await p.mouse.move(380, 180);
    const box = (await p.locator("#b").boundingBox())!;
    await p.mouse.move(box.x + 14, box.y + 14);
    await p.waitForFunction(() => !document.querySelector<HTMLElement>(".ui-title-tooltip")?.hidden, null, { timeout: 5000 });
    await p.screenshot({ path: path.join(out, `tooltip-${look}-${theme}.png`), clip: { x: 0, y: 0, width: 420, height: 150 } });
    await p.close();

    // A cut folder name: nothing on hover before, its whole path on the hover card after.
    const q = await page(theme, look, `<div id="root"></div>`, [card.js], card.css);
    await q.waitForFunction(() => typeof (window as any).mount === "function");
    await q.evaluate((facts) => (window as any).mount(facts), look === "after");
    await q.waitForSelector("#project");
    await q.mouse.move(400, 190);
    const project = (await q.locator("#project").boundingBox())!;
    await q.mouse.move(project.x + 10, project.y + project.height / 2, { steps: 12 });
    await q.mouse.move(project.x + 12, project.y + project.height / 2, { steps: 2 });
    if (look === "after") {
      const state = async () =>
        q.evaluate(() => {
          const card = document.querySelector<HTMLElement>("[data-facts-card]");
          const popup = card?.closest<HTMLElement>(".ui-tooltip");
          const positioner = popup?.parentElement;
          return {
            attached: !!card,
            popup: popup ? getComputedStyle(popup).cssText.length && { opacity: getComputedStyle(popup).opacity, visibility: getComputedStyle(popup).visibility, display: getComputedStyle(popup).display, rect: JSON.stringify(popup.getBoundingClientRect()) } : null,
            positioner: positioner ? positioner.getAttribute("style") : null,
            described: document.querySelector("#project")?.getAttribute("aria-describedby"),
          };
        });
      let opened = "none";
      try {
        await q.waitForSelector("[data-facts-card]", { timeout: 8000, state: "attached" });
        opened = "hover";
      } catch {
        console.log(`card ${theme}: hover state`, JSON.stringify(await state()));
        await q.locator("#project").evaluate((el) => el.dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
        await q.waitForSelector("[data-facts-card]", { timeout: 5000, state: "attached" }).then(() => (opened = "focus")).catch(() => {});
      }
      console.log(`card ${theme}: opened by ${opened}`, JSON.stringify(await state()));
    }
    else await q.waitForTimeout(1600); // fixed-wait: the before page has no card to wait for; past the 1.3 s card dwell
    await q.screenshot({ path: path.join(out, `card-${look}-${theme}.png`), clip: { x: 0, y: 0, width: 420, height: 120 } });
    await q.close();
  }
await browser.close();
console.log("shots written:", fs.readdirSync(out).join(", "));
