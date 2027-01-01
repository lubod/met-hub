// Takes the same pictures of the old and the new frontend and compares them pixel by pixel.
//   node visual/compare.ts [part of a scene name]
// Needs both builds: `node esbuild.mjs` in the main folder and `npm run build` here. Pictures go to $OUT.
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { NOW, serve } from "./fakeServer.ts";

const web = path.resolve(import.meta.dirname, "..");
const root = path.resolve(web, "..");
const out = process.env.OUT ?? path.join(web, "node_modules/.visual");
const only = process.argv[2] ?? "";
fs.mkdirSync(out, { recursive: true });

interface Scene { name: string; signedIn?: boolean; path?: string; station?: string; lang?: string; width?: number; act?: (page: Page) => Promise<unknown> }
const sensor = (index: number) => async (page: Page) => {
  await page.locator("button", { hasText: /°C|Temperature/ }).filter({ has: page.locator("svg") }).last().click();
  await page.getByRole("option").nth(index).click();
};
const scenes: Scene[] = [
  { name: "public" },
  { name: "public-sk", lang: "sk" },
  { name: "public-phone", width: 390 },
  { name: "public-tablet", width: 820 },
  { name: "station", signedIn: true },
  { name: "station-phone", signedIn: true, width: 390 },
  { name: "forecast-6h", act: (p) => p.getByText("6 hours", { exact: true }).first().click() },
  { name: "forecast-1h", act: (p) => p.getByText("1 hour", { exact: true }).first().click() },
  ...[0, 3, 4, 13, 18].map((i): Scene => ({ name: `history-${i}`, signedIn: true, act: sensor(i) })),
  { name: "menu", signedIn: true, act: (p) => p.getByText("Ada", { exact: true }).click() },
  { name: "stations", signedIn: true, act: (p) => p.getByText("Garden", { exact: true }).first().click() },
  { name: "add-station", signedIn: true, act: async (p) => { await p.getByText("Ada", { exact: true }).click(); await p.getByText("Add new station").click(); } },
  { name: "card-hover", act: (p) => p.locator(".metric-card").first().hover() },
  { name: "tooltip", signedIn: true, act: async (p) => { const c = p.locator(".recharts-surface").last(); await c.scrollIntoViewIfNeeded(); await c.hover(); } },
  { name: "home", signedIn: true, station: "dom" },
  { name: "home-phone", signedIn: true, station: "dom", width: 390 },
  { name: "home-all", signedIn: true, station: "dom", act: (p) => p.getByText("All", { exact: false }).first().click() },
  { name: "settings", signedIn: true, path: "/settings" },
  { name: "settings-phone", signedIn: true, path: "/settings", width: 390 },
];

async function shot(browser: Browser, url: string, scene: Scene): Promise<{ png: PNG; height: number; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: scene.width ?? 1440, height: (scene.width ?? 1440) < 800 ? 4400 : 3400 }, timezoneId: "Europe/Bratislava", locale: "en-GB", reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  // Only the date stands still, animations have to run to their end.
  await page.addInitScript((now) => {
    const Real = Date;
    window.Date = class extends Real {
      constructor(...args: []) { if (args.length === 0) super(now); else super(...args); }

      static now() { return now; }
    } as DateConstructor;
  }, NOW);
  // Nothing from outside, except the style of the map that the old page takes from the net.
  await page.route((u) => u.hostname !== "127.0.0.1", (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === "unpkg.com") return route.fulfill({ path: path.join(web, "node_modules", u.pathname.slice(1).replace(/@[\d.]+/, "")), headers: { "access-control-allow-origin": "*" } });
    return route.abort();
  });
  await page.addInitScript(([lang, station]) => { localStorage.setItem("met_hub_lang", lang); if (station) localStorage.setItem("lastStationID", station); }, [scene.lang ?? "en", scene.station ?? ""] as const);
  await page.goto(url + (scene.path ?? "/"), { waitUntil: "load" });
  await page.waitForTimeout(1200);
  await page.addStyleTag({ content: ".animate-spin { animation: none !important }" });
  if (scene.act) { await scene.act(page); await page.waitForTimeout(700); }
  // Recharts draws its first picture with an animation
  await page.waitForTimeout(scene.signedIn ? 2000 : 200);
  const height = await page.evaluate(() => document.getElementById("app")!.scrollHeight);
  // The window is high enough for everything. A picture of the "full page" resizes it, and that restarts the charts.
  const image = await page.screenshot({ animations: "disabled" });
  await context.close();
  return { png: PNG.sync.read(image), height, errors: errors.filter((e) => !e.includes("ERR_FAILED") && !e.includes("404") && !e.includes("ServiceWorker")) };
}

const builds = { old: [path.join(root, "esdist/fe"), path.join(root, "public"), path.join(root, "client"), path.join(web, "public")], new: [path.join(web, "dist")] };
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const servers = Object.fromEntries(await Promise.all(Object.entries(builds).flatMap(([kind, dirs]) => [true, false].map(async (s) => [`${kind}-${s}`, await serve(dirs, s)] as const))));

const todo = scenes.filter((s) => s.name.includes(only));
let bad = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let scene = todo.shift(); scene; scene = todo.shift()) {
    const s = scene;
    try {
      const [a, b] = await Promise.all(["old", "new"].map((kind) => shot(browser, servers[`${kind}-${s.signedIn === true}`].url, s)));
      const { width, height } = a.png;
      const diff = new PNG({ width, height });
      const count = pixelmatch(a.png.data, b.png.data, diff.data, width, height, { threshold: 0.1 });
      for (const [n, p] of [["old", a.png], ["new", b.png], ["diff", diff]] as const) fs.writeFileSync(path.join(out, `${s.name}-${n}.png`), PNG.sync.write(p));
      const share = (100 * count) / (width * height);
      if (share > 0.3 || a.height !== b.height || b.errors.length > 0) bad += 1;
      console.log(`${s.name.padEnd(18)} ${share.toFixed(3).padStart(7)} %  height ${a.height} -> ${b.height}${b.errors.length ? `  errors: ${[...new Set(b.errors)].join(" | ").slice(0, 300)}` : ""}`);
    } catch (e) { bad += 1; console.log(`${s.name.padEnd(18)} failed: ${String(e).slice(0, 300)}`); }
  }
}));
await browser.close();
for (const s of Object.values(servers)) s.close();
console.log(bad === 0 ? "same" : `${bad} scenes differ`);
process.exit(bad === 0 ? 0 : 1);
