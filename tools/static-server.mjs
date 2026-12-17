// Paint — a tiny server for the checks.
//
// No dependency, no build: it serves the repository as it is and mirrors the
// in-memory collaboration room routes so the headless browser checks can join
// a link on a second browser context.

import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as rooms from "../server/rooms.mjs";
import { eventStream } from "../server/sse.mjs";
import { BODY_LIMITS, readJson, requestIp, sameOrigin } from "../server/security.mjs";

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
};

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  response.end(JSON.stringify(body));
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
    throw Object.assign(new Error("That request came from another origin."), { status: 403 });
  }
  if (pathname === "/healthz" || pathname === "/api/healthz") {
    sendJson(response, 200, { ok: true, ...rooms.roomStats() });
    return;
  }
  if (pathname === "/api/rooms" && method === "POST") {
    const body = await readJson(request, BODY_LIMITS.page);
    const created = rooms.createRoom(body.doc, {
      actor: typeof body.actor === "string" ? body.actor : "",
      passphrase: typeof body.passphrase === "string" ? body.passphrase : "",
      ip: requestIp(request),
    });
    sendJson(response, 201, created);
    return;
  }
  const match = pathname.match(/^\/api\/rooms\/([^/]+)(?:\/(ops|events|presence))?$/);
  if (!match) {
    sendJson(response, 404, { error: "Not found." });
    return;
  }
  const roomId = decodeURIComponent(match[1]);
  const sub = match[2] || "";
  const key = roomKey(request);
  if (!sub && method === "GET") {
    sendJson(response, 200, rooms.getRoom(roomId, key));
    return;
  }
  if (sub === "ops") {
    if (method === "POST") {
      const body = await readJson(request, BODY_LIMITS.ops);
      sendJson(response, 200, rooms.appendRoomOps(roomId, body.ops, body.clientId, key));
      return;
    }
    if (method === "GET") {
      sendJson(response, 200, rooms.listRoomOps(roomId, parseSince(request, url), key));
      return;
    }
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  if (sub === "events" && method === "GET") {
    rooms.getRoom(roomId, key);
    eventStream(request, response, roomId, parseSince(request, url), key);
    return;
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
      sendJson(response, 200, { presence });
      return;
    }
    if (method === "GET") {
      sendJson(response, 200, { presence: rooms.roomPresence(roomId, key) });
      return;
    }
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  sendJson(response, 404, { error: "Not found." });
}

function roomKey(request) {
  const raw = request.headers["x-room-key"];
  return typeof raw === "string" ? raw : "";
}

/**
 * Serve root on 127.0.0.1. Resolves { server, port, url, close }.
 *
 * This mirrors the real server's rules on purpose, so the checks exercise the
 * same containment: a decoded path, a resolved path that must stay inside the
 * root, and no dotfile may be read. `tests.html` loads `tools/` and `spec/`,
 * which the production allowlist does not serve, so this server is slightly
 * wider — but it must never escape the repository or serve a dotfile.
 */
export function startServer(root, port = 0) {
  const base = path.resolve(root);
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname.startsWith("/api/") || url.pathname === "/healthz") {
        try {
          await handleApi(request, response, url);
        } catch (error) {
          if (response.headersSent) {
            response.end();
            return;
          }
          const status = Number.isFinite(error && error.status) ? error.status : 500;
          const headers = error && error.retryAfter ? { "retry-after": String(error.retryAfter) } : {};
          sendJson(
            response,
            status,
            { ...(error && error.data ? error.data : {}), error: error.message || "That request could not be finished." },
            headers,
          );
        }
        return;
      }
      let file;
      try {
        file = decodeURIComponent(url.pathname);
      } catch (error) {
        response.writeHead(400, { "content-type": "text/plain" });
        response.end("Bad path");
        return;
      }
      if (file.includes("\0")) {
        response.writeHead(400, { "content-type": "text/plain" });
        response.end("Bad path");
        return;
      }
      if (file.endsWith("/")) file += "index.html";
      const relative = file.replace(/^\/+/, "");
      const segments = relative.split("/");
      if (!relative || segments.some((part) => part.startsWith(".") || part === "..")) {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("Not found");
        return;
      }
      const resolved = path.resolve(base, relative);
      if (resolved !== base && !resolved.startsWith(base + path.sep)) {
        response.writeHead(403, { "content-type": "text/plain" });
        response.end("Forbidden");
        return;
      }
      const data = await readFile(resolved);
      response.writeHead(200, {
        "content-type": MIME[path.extname(resolved).toLowerCase()] || "application/octet-stream",
        "cache-control": "no-store",
      });
      response.end(data);
    } catch (error) {
      if (!response.headersSent) {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("Not found");
      }
    }
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        port: address.port,
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
