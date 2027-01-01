import crypto from "node:crypto";
import http from "node:http";
import { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server } from "../harness";

// Signs its own "Google" tokens. Only the Rust server can be pointed to other keys, and only with ENV=dev.
describe.runIf(process.env.CONTRACT_TARGET === "rust")("login with Google", () => {
  const google = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  let downloads = 0;
  const certs = http.createServer((_req, res) => {
    downloads += 1;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ keys: [{ ...google.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] }));
  });
  let s: Server;
  beforeAll(async () => {
    await new Promise<void>((r) => { certs.listen(0, "127.0.0.1", r); });
    s = await Server.start({ env: { ENV: "dev", GOOGLE_CERTS_URL: `http://127.0.0.1:${(certs.address() as AddressInfo).port}/` } });
  });
  afterAll(async () => { await s?.stop(); certs.close(); });

  const now = () => Math.floor(Date.now() / 1000);
  const idToken = (claims: object = {}, key = google.privateKey, head: object = {}) => {
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const body = `${b64({ alg: "RS256", kid: "k1", typ: "JWT", ...head })}.${b64({
      iss: "https://accounts.google.com", aud: "contract-client-id", sub: "g-123", email: "new@example.test", email_verified: true, given_name: "Nora", family_name: "Ew", iat: now(), exp: now() + 3600, ...claims,
    })}`;
    return `${body}.${crypto.sign("sha256", Buffer.from(body), key).toString("base64url")}`;
  };
  const login = (token: string) => s.request("/api/googleLogin", { json: { token } });

  it("creates the user and a session", async () => {
    const r = await login(idToken());
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ id: "g-123", given_name: "Nora", family_name: "Ew", email: "new@example.test", createdAt: expect.any(Number), expiresAt: r.json.createdAt + 7 * 86_400_000 });
    const [cookie] = r.headers["set-cookie"]!;
    expect(cookie).toMatch(/^jwt=[\w-]+\.[\w-]+\.[\w-]+; Path=\/; Expires=.* GMT; HttpOnly; SameSite=Lax$/); // Secure only outside dev
    const me = await s.get("/api/getUserProfile", { headers: { cookie: cookie.split(";")[0] } });
    expect(me.json).toMatchObject({ isAdmin: false, user: { id: "g-123", email: "new@example.test" } });
    await login(idToken({ given_name: "Changed" }));
    expect((await s.pool.query("SELECT given_name, is_admin FROM users WHERE id = 'g-123'")).rows).toEqual([{ given_name: "Changed", is_admin: false }]);
  });

  it.each([
    ["another application", () => idToken({ aud: "someone-else" })], ["an old token", () => idToken({ exp: now() - 400 })], ["another issuer", () => idToken({ iss: "https://evil.example" })],
    ["another key", () => idToken({}, stranger.privateKey)], ["an unknown key id", () => idToken({}, google.privateKey, { kid: "k2" })], ["an unverified address", () => idToken({ email_verified: false })],
    ["no audience", () => idToken({ aud: undefined })], ["a symmetric signature", () => { const [h, b] = idToken({}, google.privateKey, { alg: "HS256" }).split("."); return `${h}.${b}.${crypto.createHmac("sha256", google.publicKey.export({ format: "pem", type: "spki" })).update(`${h}.${b}`).digest("base64url")}`; }],
  ])("refuses %s", async (_name, make) => {
    const r = await login(make());
    expect(r.status).toBe(401);
    expect(r.headers["set-cookie"]).toBeUndefined();
  });

  it("does not download the keys for every request", () => { expect(downloads).toBe(1); });
});
