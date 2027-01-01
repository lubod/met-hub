import express, { Request, Response, NextFunction } from "express";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import cors from "cors";
import path from "path";
import helmet from "helmet";
import router from "./router";
import { keepRawBody, mirrorToShadow } from "./shadowMirror";
import { AppError } from "./state";

const app = express();
app.set("trust proxy", 1);

const publicDirectoryPath = path.join(__dirname, "html");

const limiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
});

// GoGen ME 3900 posts every ~16s → ~38 req/10min per station.
// A user can have up to 3 stations → ~113 req/10min. 600 gives ~5x headroom.
const ingestMax = parseInt(process.env.INGEST_RATE_LIMIT || "", 10) || 600;
const ingestLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: ingestMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { code: 429, msg: "Too many ingestion requests from this IP" },
});

app.use(helmet());
app.use(
  helmet.contentSecurityPolicy({
    directives: {
      defaultSrc: [`'self'`],
      scriptSrc: [`'self'`, `*.google.com`, `*.chatademian.com`],
      frameSrc: [`'self'`, `*.google.com`, `*.chatademian.com`],
      connectSrc: [`'self'`, `*.google.com`],
      imgSrc: [`'self'`, `*.openstreetmap.org`, `unpkg.com`, `data:`],
      frameAncestors: [`'self'`, `chatademian.com`, `*.chatademian.com`],
      workerSrc: [`'self'`, `blob:`],
    },
  }),
);

const corsOrigin = process.env.CORS_ORIGIN;
if (!corsOrigin && process.env.ENV !== "dev") {
  throw new Error("CORS_ORIGIN environment variable is not set");
}
const finalCorsOrigin = corsOrigin || "http://localhost:8089";
app.use(cors({ origin: finalCorsOrigin, credentials: true }));

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  next();
});

const NO_CACHE_STATIC_FILES = new Set([
  "index.html",
  "sw.js",
  "index.js",
  "index.css",
  "tailwind.css",
]);

export function setStaticCacheHeaders(res: Response, filePath: string): void {
  if (NO_CACHE_STATIC_FILES.has(path.basename(filePath))) {
    res.setHeader("Cache-Control", "no-cache");
  }
}

app.use(express.static(publicDirectoryPath, { setHeaders: setStaticCacheHeaders }));
app.use(express.urlencoded({ extended: true, limit: "32kb", verify: keepRawBody }));
app.use(cookieParser());
app.use(express.json({ limit: "32kb", verify: keepRawBody }));

// Health check is before the rate limiter so it doesn't count against limits
app.get("/health", (req: Request, res: Response) => {
  res.status(200).json({ status: "ok" });
});

const ingestPaths = [
  "/setData",
  "/setDomData",
  "/weatherstation/updateweatherstation.php",
  "/data/report",
  "/api/ingest",
];
app.use(ingestPaths, ingestLimiter);

app.use(limiter);

app.use(ingestPaths, mirrorToShadow);

const sendIndexHtml = (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(__dirname, "html/index.html"));
};

app.get("/", sendIndexHtml);
app.get("/settings", sendIndexHtml);

app.use(router);

// eslint-disable-next-line no-unused-vars
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  const code =
    typeof err.statusCode === "number"
      ? err.statusCode
      : typeof err.status === "number"
      ? err.status
      : typeof err.code === "number"
      ? err.code
      : 500;
  console.error("ERROR:", code, err.msg ?? err.message, err.stack);
  res
    .status(code)
    .json({ code, msg: err instanceof AppError ? err.msg : "Internal Server Error" });
});

export default app;
