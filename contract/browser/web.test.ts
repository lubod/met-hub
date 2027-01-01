import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, token, USERS, type Kind, type UserKey } from "../harness";
import { send } from "../payloads";

// The built frontend from web/dist in a real browser, on both servers: it has to work with either of them.
const DIST = path.resolve(import.meta.dirname, "../../web/dist");
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let browser: Browser;
beforeAll(async () => {
  if (!fs.existsSync(DIST)) throw new Error("run `npm run build` in web/ first");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
});
afterAll(async () => { await browser?.close(); });

describe.each<Kind>(["node", "rust"])("the web page on the %s server", (kind) => {
  let s: Server;
  let base: string;
  beforeAll(async () => {
    s = await Server.start({
      kind, html: DIST,
      seed: async (pool) => {
        for (const id of ["gogen001", "garni001"]) {
          await pool.query(`INSERT INTO station_${id} (timestamp, temp, humidity, winddir, windspeed, solarradiation, pressurerel, rainrate, hourlyrain, dailyrain, tempin)
            SELECT t, round((5 + 9 * sin(extract(epoch FROM t) / 9000))::numeric, 1), 60, 200, 4, 300, 1013.2, 0, 0.2, 0.2, 21.5
            FROM generate_series(now() - interval '1 day', now(), '5 minutes') t`);
        }
        await pool.query(`INSERT INTO station_dom (timestamp, temp, tarif, living_room_air, living_room_floor, living_room_heat)
          SELECT t, 1.5, 1, 22.5, 25.1, extract(minute FROM t) < 15 FROM generate_series(now() - interval '1 day', now(), '5 minutes') t`);
      },
    });
    base = `http://127.0.0.1:${s.port}`;
    await s.request(...send.gogen(new Date(), { tempf: "50" }));
    await s.request(...send.dom(new Date()));
  });
  afterAll(async () => { await s?.stop(); });

  /** Opens the page and collects everything the browser complains about. */
  async function open(as?: UserKey, url = "/", width = 1440): Promise<{ page: Page; context: BrowserContext; problems: string[] }> {
    const context = await browser.newContext({ viewport: { width, height: 1200 }, locale: "en-GB" });
    if (as) await context.addCookies([{ name: "jwt", value: token(USERS[as].id), url: base, httpOnly: true }]);
    await context.route((u) => u.hostname !== "127.0.0.1", (route) => {
      const { hostname } = new URL(route.request().url());
      return hostname.endsWith("openstreetmap.org") ? route.fulfill({ body: pixel, contentType: "image/png" }) : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    // The forecast comes from met.no, the fonts and the sign-in button from Google. None of it is here.
    const outside = /getForecast|getAstronomicalData|fonts\.g|gsi\/client|ERR_FAILED|An error has occured: 50\d/;
    page.on("console", (m) => { if (m.type() === "error" && !outside.test(`${m.text()} ${m.location().url}`)) problems.push(m.text()); });
    await page.goto(base + url);
    return { page, context, problems };
  }

  it("shows a public station to everybody and follows it live", async () => {
    const { page, context, problems } = await open();
    await page.getByText("www.met-hub.com").first().waitFor();
    await expect.poll(() => page.locator(".hero-temp-value").textContent()).toBe("10.0");
    expect(await page.getByText("GoGen garden").count()).toBeGreaterThan(0);
    expect(await page.locator(".recharts-surface").count()).toBe(0); // no history without signing in
    await s.request(...send.gogen(new Date(Date.now() + 1000), { tempf: "68" }));
    await expect.poll(() => page.locator(".hero-temp-value").textContent(), { timeout: 5000 }).toBe("20.0"); // no reload, pushed by the server
    await context.close();
    expect(problems).toEqual([]);
  });

  it("draws the history with the map for the owner and changes the sensor", async () => {
    const { page, context, problems } = await open("owner");
    await page.locator("#map .leaflet-marker-icon").waitFor();
    expect(await page.locator("#map .leaflet-marker-icon").evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    await expect.poll(async () => (await page.locator(".recharts-area-curve").last().getAttribute("d"))?.length ?? 0).toBeGreaterThan(1000);
    await page.locator("button", { hasText: /Temp.* °C/ }).last().click();
    await page.getByRole("option", { name: /Wind dir/i }).first().click();
    await expect.poll(() => page.locator(".recharts-scatter-symbol").count()).toBeGreaterThan(50);
    await page.locator("button", { hasText: /Wind dir/i }).last().click();
    await page.getByRole("option", { name: /ET/ }).first().click();
    await expect.poll(() => page.locator(".recharts-bar-rectangle").count()).toBeGreaterThan(50);
    await context.close();
    expect(problems).toEqual([]);
  });

  it("switches stations and remembers the last one", async () => {
    const { page, context, problems } = await open("owner");
    await page.locator("button", { hasText: "GoGen garden" }).click();
    await page.getByRole("option", { name: "Garni roof" }).click();
    await page.locator("button", { hasText: "Garni roof" }).waitFor();
    await page.reload();
    await page.locator("button", { hasText: "Garni roof" }).waitFor();
    await context.close();
    expect(problems).toEqual([]);
  });

  it("shows the home with its rooms and heating", async () => {
    const { page, context, problems } = await open("dom");
    await page.locator("button", { hasText: "GoGen garden" }).click();
    await page.getByRole("option").nth(1).click();
    await page.getByText(/living room/i).first().waitFor();
    await expect.poll(async () => (await page.locator(".recharts-area-curve").last().getAttribute("d"))?.length ?? 0).toBeGreaterThan(200);
    await context.close();
    expect(problems).toEqual([]);
  });

  it("manages a station: name, visibility, sharing", async () => {
    const { page, context, problems } = await open("owner", "/settings");
    const card = page.locator("div.rounded-xl", { hasText: "garni001" }).last();
    await card.getByPlaceholder("Station name").fill("New roof");
    await card.getByText("Save name").click();
    await expect.poll(async () => (await s.pool.query("SELECT place FROM stations WHERE id = 'garni001'")).rows[0].place).toBe("New roof");
    await card.getByRole("switch").click();
    await card.getByText("Public", { exact: true }).waitFor();
    await card.getByPlaceholder("user@gmail.com").fill("friend@example.test");
    await card.getByText("Share", { exact: true }).click();
    await card.getByText("friend@example.test").waitFor();
    await card.getByLabel("Revoke access for friend@example.test").click();
    await card.getByText("friend@example.test").waitFor({ state: "detached" });
    expect(await page.getByText(/MQTT/).count()).toBe(0);
    await context.close();
    expect(problems).toEqual([]);
  });

  it("lets the administrator change the settings of the server", async () => {
    const { page, context, problems } = await open("admin", "/settings");
    await page.getByRole("switch", { name: /Data retention enabled/ }).click();
    await page.getByLabel(/Keep history/).fill("800");
    await page.getByText("Save retention").click();
    await expect.poll(async () => (await s.get("/api/settings", { as: "admin" })).json.settings.retention).toEqual({ enabled: true, days: 800, hour: 3 });
    await page.getByLabel("Upstream Ecowitt URL").fill("https://ecowitt.example.test/data");
    await page.getByText("Save bridge").click();
    await expect.poll(async () => (await s.get("/api/settings", { as: "admin" })).json.settings.bridge.upstreamEcowittUrl).toBe("https://ecowitt.example.test/data");
    await context.close();
    expect(problems).toEqual([]);
  });

  it("adds a station and signs out", async () => {
    const { page, context, problems } = await open("viewer");
    await page.getByText("Vera", { exact: true }).click();
    await page.getByText("Add new station").click();
    await page.locator("#lat").fill("48.7");
    await page.locator("#lon").fill("19.1");
    await page.locator("#place").fill("Cottage");
    await page.locator("#passkey").fill("COTTAGE-PASSKEY-1");
    await page.getByRole("button", { name: "Submit" }).click();
    await expect.poll(async () => (await s.pool.query("SELECT type, is_public FROM stations WHERE place = 'Cottage'")).rows).toEqual([{ type: "GoGen Me 3900", is_public: true }]);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByText("Vera", { exact: true }).click();
    await page.getByText("Logout", { exact: false }).click();
    await page.getByText("Vera", { exact: true }).waitFor({ state: "detached" });
    await context.close();
    expect(problems).toEqual([]);
  });

  it("opens without the network from the service worker", async () => {
    const { page, context } = await open();
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload(); // now under the worker
    await page.getByText("www.met-hub.com").first().waitFor();
    await context.setOffline(true);
    await page.reload();
    await page.getByText("www.met-hub.com").first().waitFor();
    const names = await page.evaluate(() => window.caches.keys());
    expect(names).toEqual([expect.stringMatching(/^methub-[0-9a-f]{12}$/)]);
    await context.close();
  });
});
