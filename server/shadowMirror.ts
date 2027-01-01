import { Request, Response, NextFunction } from "express";

// Sends a copy of every sample to the new server in shadow mode (SHADOW_URL, see README.md).
// Nothing here waits for the shadow or fails together with it, a station gets its answer as always.
const MAX_IN_FLIGHT = 50;
let inFlight = 0;

type WithRawBody = Request & { rawBody?: Buffer };

export const shadowUrl = (): string => process.env.SHADOW_URL || "";

/** `verify` option of the body parsers, the shadow has to get exactly the same bytes. */
export function keepRawBody(req: unknown, _res: unknown, buf: Buffer): void {
  if (shadowUrl()) (req as WithRawBody).rawBody = buf;
}

async function send(req: WithRawBody, path: string, receivedAt: number, liveStatus: number): Promise<void> {
  if (inFlight >= MAX_IN_FLIGHT) {
    console.warn("shadow: too slow, a sample was not copied");
    return;
  }
  inFlight += 1;
  try {
    const headers: Record<string, string> = {
      "x-shadow-received-at": String(receivedAt),
      "x-forwarded-for": req.ip ?? "",
    };
    for (const name of ["content-type", "x-passkey"]) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    const res = await fetch(new URL(req.originalUrl, shadowUrl()), {
      method: req.method,
      headers,
      body: req.method === "GET" ? undefined : new Uint8Array(req.rawBody ?? []),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    await res.arrayBuffer();
    // Only the path: the query and the body hold passkeys.
    if (res.status !== liveStatus) {
      console.warn(`shadow: ${path} answered ${res.status} instead of ${liveStatus}`);
    }
  } catch (err) {
    console.warn("shadow: copy failed:", err instanceof Error ? err.message : err);
  } finally {
    inFlight -= 1;
  }
}

export function mirrorToShadow(req: Request, res: Response, next: NextFunction): void {
  if (shadowUrl()) {
    const receivedAt = Date.now();
    const [path] = req.originalUrl.split("?");
    res.once("finish", () => {
      send(req, path, receivedAt, res.statusCode);
    });
  }
  next();
}
