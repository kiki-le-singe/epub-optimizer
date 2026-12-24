import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { uiMessages, type UiKey } from "./translations.js";

/** A refusal shown to the user: the page translates `code`, other clients read the message. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: UiKey;
  constructor(status: number, code: UiKey) {
    super(uiMessages.en[code]);
    this.code = code;
    this.status = status;
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

// Names the download after the uploaded book, like batch output ("book-optimized.epub").
// The quoted ASCII fallback serves old clients; filename* carries the exact UTF-8 name.
export function attachment(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\%;]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase()
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  );
}

/** Address of a request; only this computer's own names are accepted, against DNS rebinding. */
export function localAddress(req: IncomingMessage): URL {
  const host = req.headers.host ?? "";
  if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host)) throw new HttpError(403, "localOnly");
  let origin: URL;
  try {
    origin = new URL(`http://${host}`);
  } catch {
    throw new HttpError(403, "invalidAddress");
  }
  if (!req.url?.startsWith("/") || req.url.startsWith("//"))
    throw new HttpError(400, "invalidAddress");
  return new URL(req.url, origin);
}

function equal(value: string | string[] | undefined, token: string): boolean {
  return (
    typeof value === "string" &&
    value.length === token.length &&
    Buffer.byteLength(value) === Buffer.byteLength(token) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(token))
  );
}

/** Session cookie, one per port: several interfaces can run on the same computer. */
export function sessionCookie(url: URL): string {
  return `epub_ui_${url.port || "80"}`;
}

/** Lets only the page served by this process read the jobs, and only from itself change them. */
export function checkSession(req: IncomingMessage, url: URL, token: string): void {
  const name = sessionCookie(url);
  const cookie = req.headers.cookie
    ?.split(/;\s*/)
    .find((entry) => entry.startsWith(name + "="))
    ?.slice(name.length + 1);
  if (!equal(cookie, token) || req.headers["sec-fetch-site"] === "cross-site")
    throw new HttpError(403, "sessionExpired");
  if (
    req.method !== "GET" &&
    (!equal(req.headers["x-epub-token"], token) || req.headers.origin !== url.origin)
  )
    throw new HttpError(403, "forbidden");
}
