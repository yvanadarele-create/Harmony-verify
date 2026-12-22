import { createServer, request } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Serves the learner website and passes /v1/... to the API.
 *
 * The site and the API must look like one origin to the browser: the session
 * is an HttpOnly cookie, and the API sends no CORS headers on purpose. In
 * development this server does that; in production a reverse proxy (or the
 * host's rewrite rules) must do the same, sending /v1/* to the API.
 *
 *   PORT        where this listens            (default 4200)
 *   API_ORIGIN  where the API is               (default http://127.0.0.1:4000)
 */

const ROOT = fileURLToPath(new URL("./site/", import.meta.url));
const PORT = Number(process.env.PORT ?? 4200);
const API = new URL(process.env.API_ORIGIN ?? "http://127.0.0.1:4000");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// The page loads only its own files. Video may come from any https host
// once one is chosen; nothing else leaves the site.
const PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; media-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
};

function proxy(req, res) {
  const upstream = request(
    { host: API.hostname, port: API.port, method: req.method, path: req.url, headers: { ...req.headers, host: API.host } },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  upstream.on("error", () => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "api_unreachable", message: `The API at ${API.origin} is not answering.` } }));
  });
  req.pipe(upstream);
}

async function serveFile(req, res) {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT.replace(/[\\/]$/, "") + sep) && file !== ROOT.replace(/[\\/]$/, "")) {
    res.writeHead(400).end();
    return;
  }
  try {
    if ((await stat(file)).isDirectory()) file = join(file, "index.html");
  } catch {
    // Every unknown path is the app: the router reads the hash.
    file = join(ROOT, "index.html");
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      "cache-control": extname(file) === ".woff2" ? "public, max-age=31536000, immutable" : "no-cache",
      ...PAGE_HEADERS,
    });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
}

createServer((req, res) => {
  if (req.url?.startsWith("/v1/")) proxy(req, res);
  else void serveFile(req, res);
}).listen(PORT, () => {
  process.stdout.write(`learn site on http://localhost:${PORT}  (API: ${API.origin})\n`);
});
