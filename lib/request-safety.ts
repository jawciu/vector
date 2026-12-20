/**
 * Small, dependency-free helpers for request-handling hygiene.
 *
 * Kept free of Node-only imports so Edge routes can use the size check too.
 * The constant-time compare lives in ./secure-compare (Node runtime only).
 */

/** Storage object names: keep letters, digits, dot, dash, underscore. Anything
 *  else (slashes, "..", control characters, spaces) becomes "_", so a
 *  user-supplied filename can never change the folder an object lands in. */
export function safeStorageName(name: string, maxLength = 120): string {
  const cleaned = String(name ?? "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^[._]+/, "");
  const trimmed = cleaned.slice(-maxLength);
  return trimmed || "file";
}

/** Content-Disposition for a download. The ASCII fallback strips quotes,
 *  backslashes and control characters; the RFC 5987 form carries the real
 *  name. Never throws on odd input. */
export function attachmentDisposition(fileName: string): string {
  const name = String(fileName ?? "download");
  const ascii = name.replace(/[^\x20-\x7E]+/g, "_").replace(/["\\]/g, "_") || "download";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Read a JSON body, refusing anything over `maxBytes` before parsing. Returns
 *  `{ tooLarge: true }` rather than throwing so routes can answer 413. */
export async function readJsonCapped<T>(
  req: Request,
  maxBytes: number
): Promise<{ ok: true; value: T } | { ok: false; tooLarge: boolean }> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, tooLarge: true };
  if (!req.body) return { ok: false, tooLarge: false };
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        return { ok: false, tooLarge: true };
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return { ok: true, value: JSON.parse(chunks.join("")) as T };
  } catch {
    return { ok: false, tooLarge: false };
  } finally {
    reader.releaseLock();
  }
}

/** Origins this deployment answers on: localhost in dev, the Vercel-assigned
 *  hosts, and NEXT_PUBLIC_APP_URL (the custom domain). */
export function isTrustedSelfOrigin(origin: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const url = new URL(origin);
    if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      return env.NODE_ENV !== "production" && ["http:", "https:"].includes(url.protocol);
    }
    if (url.protocol !== "https:") return false;
    const hosts = [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL];
    if (hosts.some(host => host && url.origin === `https://${host.toLowerCase()}`)) return true;
    return !!env.NEXT_PUBLIC_APP_URL && url.origin === new URL(env.NEXT_PUBLIC_APP_URL).origin;
  } catch {
    return false;
  }
}

/** The deployment's own origin, built from configuration rather than echoed
 *  back from the request. Returns null when `origin` isn't one of ours. Use
 *  this (not the request's origin) as the base for server-to-self fetches,
 *  so a forged Host header can never pick where the request goes. */
export function resolveSelfOrigin(origin: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isTrustedSelfOrigin(origin, env)) return null;
  const url = new URL(origin);
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    const port = Number(url.port);
    return Number.isInteger(port) && port > 0 && port < 65536
      ? `${url.protocol === "https:" ? "https" : "http"}://localhost:${port}`
      : `${url.protocol === "https:" ? "https" : "http"}://localhost`;
  }
  const hosts = [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL];
  for (const host of hosts) {
    if (host && url.origin === `https://${host.toLowerCase()}`) return `https://${host.toLowerCase()}`;
  }
  return env.NEXT_PUBLIC_APP_URL ? new URL(env.NEXT_PUBLIC_APP_URL).origin : null;
}
