// ProgrammArtist server: serves the zero-build studio and in-memory
// collaboration rooms. No database, cookies, accounts or sign-up.

import http from "node:http";
import path from "node:path";
import { readFile, realpath, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as rooms from "./rooms.mjs";
import { eventStream } from "./sse.mjs";
import {
  BODY_LIMITS,
  HttpError,
  applySecurityHeaders,
  json,
  readJson,
  requestIp,
  sameOrigin,
  text,
} from "./security.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = await realpath(path.resolve(HERE, ".."));
const PORT = Number(process.env.PORT || 8080);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".pdf": "application/pdf",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
// Served only from a top-level allowlist, so a file added to the repository
// cannot become publicly readable by accident — a stray key, a note, a config.
// Everything the studio loads is listed; anything else answers 404.
const SERVED_ROOT_DIRS = new Set(["css", "js", "spec", "docs"]);
const SERVED_ROOT_FILES = new Set([
  "index.html",
  "tests.html",
  "favicon.png",
  "apple-touch-icon.png",
  "icon.svg",
  "manifest.webmanifest",
  "sw.js",
]);
const SERVED_EXTENSIONS = new Set([
  ".html",
  ".css",
  ".js",
  ".mjs",
  ".json",
  ".md",
  ".svg",
  ".webmanifest",
  ".png",
  ".jpg",
  ".jpeg",
  ".pdf",
  ".ttf",
  ".woff2",
  ".mp4",
  ".webm",
  ".webp",
  ".txt",
  ".srt",
]);

// The service worker must be servable at the root to control the page.
// tests.html is served so the checks can run against the real server too.

function log(message) {
  console.info(message);
}

function isServablePath(relative) {
  if (!relative || relative.includes("\\")) return false;
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) return false;
  const first = parts[0];
  const basename = parts[parts.length - 1];
  if (first.startsWith(".") || basename.startsWith(".")) return false;
  const extension = path.extname(relative).toLowerCase();
  if (!SERVED_EXTENSIONS.has(extension)) return false;
  if (parts.length === 1) return SERVED_ROOT_FILES.has(relative);
  if (!SERVED_ROOT_DIRS.has(first)) return false;
  // `docs/` holds the brand notes and the promo footage; the video is large and
  // the notes are public anyway, so both stay served. `spec/` is the contract.
  return true;
}

async function serveStatic(request, response, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    text(response, 405, "Method not allowed");
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (error) {
    text(response, 400, "Bad path");
    return;
  }
  if (pathname.includes("\0")) {
    text(response, 400, "Bad path");
    return;
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const relative = pathname.replace(/^\/+/, "").replace(/\/+/g, "/");
  if (!relative) {
    text(response, 404, "Not found");
    return;
  }
  // A decoded `%2f` can turn one segment into many after the URL parser has
  // already normalized the path, so the allowlist is checked on a canonical
  // path that cannot contain `..`, a dotfile or a backslash.
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.startsWith(".") || part.includes("\\"))) {
    text(response, 404, "Not found");
    return;
  }
  if (!isServablePath(relative)) {
    text(response, 404, "Not found");
    return;
  }
  const resolved = path.resolve(ROOT, relative);
  if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) {
    text(response, 403, "Forbidden");
    return;
  }
  try {
    const info = await stat(resolved);
    if (!info.isFile()) {
      text(response, 404, "Not found");
      return;
    }
    const real = await realpath(resolved);
    if (real !== ROOT && !real.startsWith(ROOT + path.sep)) {
      text(response, 403, "Forbidden");
      return;
    }
    const canonical = path.relative(ROOT, real).split(path.sep).join("/");
    if (!canonical || !isServablePath(canonical)) {
      text(response, 404, "Not found");
      return;
    }
    const data = await readFile(real);
    const extension = path.extname(real).toLowerCase();
    response.writeHead(200, {
      ...response.getHeaders(),
      "content-type": MIME[extension] || "application/octet-stream",
      "content-length": String(data.length),
      "cache-control": extension === ".html" ? "no-cache" : "public, max-age=0, must-revalidate",
    });
    response.end(request.method === "HEAD" ? undefined : data);
  } catch (error) {
    text(response, 404, "Not found");
  }
}

function parseSince(request, url) {
  const header = request.headers["last-event-id"];
  const raw = url.searchParams.get("since") ?? (typeof header === "string" ? header : "0");
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

async function handleApi(request, response, url) {
  const method = request.method || "GET";
  const pathname = url.pathname;
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS" && !sameOrigin(request)) {
    throw new HttpError(403, "That request came from another origin.");
  }

  // A small liveness answer for the container healthcheck. It reports capacity
  // counters only, never room ids or page content. Two paths: /healthz for a
  // direct probe, /api/healthz because that is what reaches the container when a
  // hosting layer answers other paths itself.
  if ((pathname === "/healthz" || pathname === "/api/healthz") && (method === "GET" || method === "HEAD")) {
    json(response, 200, { ok: true, ...rooms.roomStats() });
    return;
  }

  if (pathname === "/api/rooms" && method === "POST") {
    const body = await readJson(request, BODY_LIMITS.page);
    const created = rooms.createRoom(body.doc, {
      actor: typeof body.actor === "string" ? body.actor : "",
      passphrase: typeof body.passphrase === "string" ? body.passphrase : "",
      ip: requestIp(request),
    });
    json(response, 201, created);
    return;
  }

  const match = pathname.match(/^\/api\/rooms\/([^/]+)(?:\/(ops|events|presence|key))?$/);
  if (!match) throw new HttpError(404, "Not found.");
  let roomId;
  try {
    roomId = decodeURIComponent(match[1]);
  } catch (error) {
    throw new HttpError(400, "Bad room id.");
  }
  const sub = match[2] || "";
  // A room that asks for a passphrase checks it on every request: joining,
  // streaming, presence and ops all present the same secret again.
  const key = roomKey(request);

  if (!sub && method === "GET") {
    json(response, 200, rooms.getRoom(roomId, key));
    return;
  }

  if (!sub && method === "DELETE") {
    json(response, 200, rooms.revokeRoom(roomId, key));
    return;
  }

  if (sub === "ops") {
    if (method === "POST") {
      const body = await readJson(request, BODY_LIMITS.ops);
      const result = rooms.appendRoomOps(roomId, body.ops, body.clientId, key);
      json(response, 200, result);
      return;
    }
    if (method === "GET") {
      json(response, 200, rooms.listRoomOps(roomId, parseSince(request, url), key));
      return;
    }
    throw new HttpError(405, "Method not allowed.");
  }

  if (sub === "events" && method === "GET") {
    rooms.getRoom(roomId, key);
    eventStream(request, response, roomId, parseSince(request, url), key);
    return;
  }

  if (sub === "key") {
    // Rotating or removing the room passphrase: the current one is checked by
    // findAccess through the same header, the edit role inside setRoomKey.
    if (method === "POST") {
      const body = await readJson(request, BODY_LIMITS.small);
      if (typeof body.passphrase !== "string") throw new HttpError(400, "Send the new passphrase, empty to remove it.");
      json(response, 200, rooms.setRoomKey(roomId, key, body.passphrase));
      return;
    }
    throw new HttpError(405, "Method not allowed.");
  }

  if (sub === "presence") {
    if (method === "POST") {
      const body = await readJson(request, BODY_LIMITS.small);
      const presence = rooms.touchRoomPresence(roomId, body.actor, {
        name: body.name,
        mode: body.mode,
        selection: body.selection,
        viewport: body.viewport,
      }, key);
      json(response, 200, { presence });
      return;
    }
    if (method === "GET") {
      json(response, 200, { presence: rooms.roomPresence(roomId, key) });
      return;
    }
    throw new HttpError(405, "Method not allowed.");
  }

  throw new HttpError(404, "Not found.");
}

/** The passphrase a room-protected request presents, from its header. */
function roomKey(request) {
  const raw = request.headers["x-room-key"];
  return typeof raw === "string" ? raw : "";
}

const server = http.createServer(async (request, response) => {
  applySecurityHeaders(request, response);
  let url;
  try {
    // A fixed base keeps the Host header out of URL parsing; only the path and
    // query are read here, and a malformed request line cannot throw outside
    // the handler's error boundary.
    url = new URL(request.url || "/", "http://localhost");
  } catch (error) {
    json(response, 400, { error: "Bad request." });
    return;
  }
  try {
    if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") {
      await handleApi(request, response, url);
    } else {
      await serveStatic(request, response, url);
    }
  } catch (error) {
    if (response.headersSent) {
      try {
        response.end();
      } catch (closeError) {
        // Nothing else can be sent.
      }
      return;
    }
    const status = error instanceof HttpError || Number.isFinite(error && error.status) ? error.status : 500;
    const headers = {};
    if (error && error.retryAfter) headers["retry-after"] = String(error.retryAfter);
    const message =
      status >= 500
        ? "The server could not finish that request."
        : error.message || "That request could not be finished.";
    if (status >= 500) console.error(`api error ${request.method} ${url.pathname}: ${error.message}`);
    json(response, status, { ...(error && error.data ? error.data : {}), error: message }, headers);
  }
});

// A slow or half-open request must not hold a socket forever. Event streams are
// exempt below, because they are long-lived by design.
server.headersTimeout = 20 * 1000;
server.requestTimeout = 60 * 1000;
server.keepAliveTimeout = 15 * 1000;
server.maxHeadersCount = 100;
server.maxRequestsPerSocket = 0;
server.on("clientError", (error, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

const sweeper = setInterval(() => rooms.sweepRooms(), 60 * 1000);
if (typeof sweeper.unref === "function") sweeper.unref();

server.listen(PORT, "0.0.0.0", () => {
  log(`ProgrammArtist listening on 0.0.0.0:${PORT} with in-memory collaboration rooms.`);
});

async function shutdown() {
  log("ProgrammArtist is shutting down.");
  clearInterval(sweeper);
  server.close();
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

export { server };
