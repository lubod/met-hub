import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORS_ORIGIN, Server } from "../harness";

let s: Server;
beforeAll(async () => { s = await Server.start({ env: { INGEST_RATE_LIMIT: "3" } }); });
afterAll(async () => { await s?.stop(); });

it("health", async () => {
  const r = await s.get("/health");
  expect([r.status, r.json]).toEqual([200, { status: "ok" }]);
});

it("security headers", async () => {
  const { headers } = await s.get("/api/config");
  expect(headers).toMatchObject({
    "content-security-policy": "default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'self' chatademian.com *.chatademian.com;img-src 'self' *.openstreetmap.org unpkg.com data:;object-src 'none';script-src 'self' *.google.com *.chatademian.com;script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests;frame-src 'self' *.google.com *.chatademian.com;connect-src 'self' *.google.com;worker-src 'self' blob:",
    "cross-origin-opener-policy": "same-origin-allow-popups", "cross-origin-resource-policy": "same-origin", "origin-agent-cluster": "?1",
    "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-dns-prefetch-control": "off", "x-download-options": "noopen",
    "x-frame-options": "SAMEORIGIN", "x-permitted-cross-domain-policies": "none", "x-xss-protection": "0",
    "access-control-allow-origin": CORS_ORIGIN, "access-control-allow-credentials": "true", vary: "Origin",
    "content-type": "application/json; charset=utf-8",
  });
  expect(headers["strict-transport-security"]).toMatch(/^max-age=\d+; includeSubDomains$/);
  expect(headers).not.toHaveProperty("x-powered-by");
});

it("CORS preflight", async () => {
  const r = await s.request("/api/addStation", { method: "OPTIONS", headers: { origin: CORS_ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
  expect(r.status).toBe(204);
  expect(r.headers).toMatchObject({ "access-control-allow-origin": CORS_ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-methods": "GET,HEAD,PUT,PATCH,POST,DELETE", "access-control-allow-headers": "content-type" });
});

describe("static files", () => {
  it("the page is never cached, also on /settings", async () => {
    for (const url of ["/", "/settings", "/index.html"]) {
      const r = await s.get(url);
      expect([url, r.status, r.headers["cache-control"]]).toEqual([url, 200, "no-cache"]);
      expect(r.text).toContain("<title>contract</title>");
      expect(r.headers["content-type"]).toMatch(/^text\/html/);
    }
    expect((await s.get("/sw.js")).headers["cache-control"]).toBe("no-cache");
    expect((await s.get("/index.js")).headers["content-type"]).toMatch(/javascript/);
  });

  it("other files, missing files and no way out of the folder", async () => {
    expect((await s.get("/robots.txt")).text).toBe("User-agent: *\n");
    expect((await s.get("/nothing-here")).status).toBe(404);
    expect((await s.get("/%2e%2e/main.js")).status).toBeGreaterThanOrEqual(400);
    expect((await s.get("/..%2fmain.js")).status).toBeGreaterThanOrEqual(400);
  });
});

describe("request body", () => {
  it("limit is 32 kB", async () => {
    const big = await s.request("/setData", { json: { a: "x".repeat(33_000) } });
    expect([big.status, big.json]).toEqual([413, { code: 413, msg: "Internal Server Error" }]);
    expect((await s.request("/setData", { form: { a: "x".repeat(33_000) } })).status).toBe(413);
    expect((await s.request("/setData", { json: { a: "x".repeat(32_000) } })).status).toBe(400);
  });
  it("broken JSON is a 400", async () => {
    const r = await s.request("/setData", { body: "{broken", headers: { "content-type": "application/json" } });
    expect([r.status, r.json]).toEqual([400, { code: 400, msg: "Internal Server Error" }]);
    expect((await s.request("/setData", { body: "5", headers: { "content-type": "application/json" } })).status).toBe(400);
  });
  it("other content types are an empty body", async () => {
    const r = await s.request("/setData", { body: "PASSKEY=GOGEN-PASSKEY-1", headers: { "content-type": "text/plain" } });
    expect(r.json.msg).toBe("Invalid PASSKEY or ID");
  });
});

describe("rate limits", () => {
  it("ingestion has its own limit per client address, taken from the proxy", async () => {
    const hit = (ip: string) => s.request("/setData", { form: { PASSKEY: "x" }, headers: { "x-forwarded-for": `1.2.3.4, ${ip}` } });
    for (let i = 0; i < 3; i += 1) expect((await hit("203.0.113.1")).status).toBe(400);
    const r = await hit("203.0.113.1");
    expect([r.status, r.json]).toEqual([429, { code: 429, msg: "Too many ingestion requests from this IP" }]);
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(500);
    expect((await hit("203.0.113.2")).status).toBe(400);
    expect((await s.get("/api/config", { headers: { "x-forwarded-for": "203.0.113.1" } })).status).toBe(200);
  });
  it("everything else 1000 in ten minutes, health and files are free", async () => {
    const ip = { headers: { "x-forwarded-for": "203.0.113.9" } };
    const first = await s.get("/api/config", ip);
    expect(first.headers).toMatchObject({ "ratelimit-policy": "1000;w=600", "ratelimit-limit": "1000", "ratelimit-remaining": "999" });
    for (let i = 0; i < 20; i += 1) await Promise.all(Array.from({ length: 50 }, () => s.get("/api/config", ip)));
    expect((await s.get("/api/config", ip)).status).toBe(429);
    expect((await s.get("/health", ip)).status).toBe(200);
    expect((await s.get("/robots.txt", ip)).status).toBe(200);
  });
});
