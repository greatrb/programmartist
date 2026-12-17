// Headers, same-origin checks, body limits and JSON helpers for the server.

export const BODY_LIMITS = {
  small: 64 * 1024,
  ops: 1024 * 1024,
  page: 16 * 1024 * 1024 + 128 * 1024,
};

export class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function requestHost(request) {
  const trust = process.env.TRUST_PROXY === "1";
  const forwarded = trust ? String(request.headers["x-forwarded-host"] || "") : "";
  return (forwarded || String(request.headers.host || "127.0.0.1")).split(",")[0].trim();
}

function requestOrigin(request) {
  const trust = process.env.TRUST_PROXY === "1";
  const forwarded = trust ? String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim() : "";
  const proto = forwarded || (request.socket && request.socket.encrypted ? "https" : "http");
  return `${proto}://${requestHost(request)}`;
}

export function allowedOrigin(request) {
  const configured = process.env.APP_ORIGIN && String(process.env.APP_ORIGIN).trim();
  if (configured) return configured.replace(/\/+$/, "");
  return requestOrigin(request);
}

/** The host part of an origin, or "" when it is not a usable origin. */
function hostOf(origin) {
  try {
    return new URL(origin).host.toLowerCase();
  } catch (error) {
    return "";
  }
}

/**
 * Reject a write that came from another site.
 *
 * The host is compared, not the scheme: the container is reached over https at a
 * proxy that forwards plain http, and `x-forwarded-proto` is not always present,
 * so comparing the full origin would reject the studio's own requests. A cross-
 * site request differs in its host, which this still catches; and the request
 * also has to be a JSON body, which a cross-site form cannot send.
 */
export function sameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin || origin === "null") return !origin;
  const configured = process.env.APP_ORIGIN && String(process.env.APP_ORIGIN).trim();
  const expectedHost = configured ? hostOf(configured) : requestHost(request).toLowerCase();
  const actualHost = hostOf(origin);
  if (!actualHost || !expectedHost) return false;
  return actualHost === expectedHost;
}

export function applySecurityHeaders(request, response) {
  response.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob: https:",
    "font-src 'self'",
    "connect-src 'self' https://api.openai.com https://generativelanguage.googleapis.com https://api.stability.ai",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "upgrade-insecure-requests",
  ].join("; "));
  response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=()");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
  // A collaboration link is a capability, so it must not leak to a third party
  // through the Referer header; the policy above already sends none.
  response.setHeader("X-Permitted-Cross-Domain-Policies", "none");
}

export function json(response, status, body, headers = {}) {
  const text = JSON.stringify(body);
  const merged = {
    ...response.getHeaders(),
    ...headers,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  };
  response.writeHead(status, merged);
  response.end(text);
}

export function text(response, status, body, headers = {}) {
  const merged = {
    ...response.getHeaders(),
    ...headers,
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  };
  response.writeHead(status, merged);
  response.end(body);
}

export async function readJson(request, limit = BODY_LIMITS.small) {
  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    request.resume();
    throw new HttpError(413, "That request is too large.");
  }
  const type = String(request.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type && type !== "application/json") {
    throw new HttpError(415, "Send JSON with Content-Type: application/json.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "That request is too large.");
    chunks.push(chunk);
  }
  if (!size) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    throw new HttpError(400, "That request is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Send a JSON object.");
  }
  return parsed;
}

/**
 * The client address for rate limiting.
 *
 * `x-forwarded-for` is client-controlled unless a trusted proxy wrote it, and a
 * spoofer would otherwise mint a fresh bucket per request. The rightmost entry is
 * the one the nearest proxy appended, so that is the only part read; when
 * TRUST_PROXY is unset the socket address is used and the header is ignored.
 */
export function requestIp(request) {
  const trust = process.env.TRUST_PROXY === "1";
  if (trust) {
    const forwarded = request.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      const parts = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1].slice(0, 64);
    }
    const real = request.headers["x-real-ip"];
    if (typeof real === "string" && real.trim()) return real.trim().slice(0, 64);
  }
  const socket = request.socket && request.socket.remoteAddress;
  return socket ? String(socket).slice(0, 64) : "unknown";
}

/** True when the request looks like it came over HTTPS (directly or via a proxy). */
export function isSecureRequest(request) {
  const proto = String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (proto) return proto === "https";
  return Boolean(request.socket && request.socket.encrypted);
}
