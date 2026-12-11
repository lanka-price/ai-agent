import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface FetchOptions {
  timeoutMs?: number;
  maxRetries?: number;
  maxSizeInBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  bypassCache?: boolean;
  signal?: AbortSignal;
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  html?: string;
  body?: Uint8Array;
  isExtractable: boolean;
  statusTag: "ok" | "fetch_error" | "size_exceeded" | "unsupported_content_type" | "dynamic_or_unextractable";
  durationMs: number;
  error?: string;
}

function isForbiddenIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 0 && parts[2] === 2) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && parts[2] === 113);
}

function isForbiddenAddress(address: string): boolean {
  const normalized = address.toLocaleLowerCase();
  if (isIP(normalized) === 4) return isForbiddenIpv4(normalized);
  if (isIP(normalized) !== 6) return true;
  if (normalized === "::" || normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(normalized)) return true;
  const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  return mapped ? isForbiddenIpv4(mapped) : false;
}

export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error("Invalid remote URL."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only HTTP and HTTPS URLs are allowed.");
  if (url.username || url.password) throw new Error("URLs containing credentials are not allowed.");
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLocaleLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("Local network destinations are not allowed.");
  }
  const addresses = isIP(hostname) ? [{ address: hostname }] : await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isForbiddenAddress(address))) {
    throw new Error("Private, reserved, or link-local destinations are not allowed.");
  }
  return url;
}

async function readBoundedBytes(response: Response, maxSize: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxSize) throw new Error("RESPONSE_SIZE_EXCEEDED");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
  return combined;
}

async function readRangedBytes(
  url: URL,
  totalBytes: number,
  signal: AbortSignal,
  headers: Record<string, string>,
): Promise<Uint8Array> {
  const partSize = 256 * 1024;
  const ranges = Array.from({ length: Math.ceil(totalBytes / partSize) }, (_, index) => {
    const start = index * partSize;
    return { start, end: Math.min(totalBytes - 1, start + partSize - 1) };
  });
  const parts: Array<{ start: number; bytes: Uint8Array }> = new Array(ranges.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(3, ranges.length) }, async () => {
    while (nextIndex < ranges.length) {
      const index = nextIndex++;
      const { start, end } = ranges[index];
      const response = await fetch(url, { signal, redirect: "error", headers: { ...headers, Range: `bytes=${start}-${end}` } });
      const expected = end - start + 1;
      if (response.status !== 206 || !response.headers.get("content-range")?.startsWith(`bytes ${start}-${end}/`)) {
        await response.body?.cancel();
        throw new Error("RANGE_DOWNLOAD_UNSUPPORTED");
      }
      const bytes = await readBoundedBytes(response, expected);
      if (bytes.byteLength !== expected) throw new Error("RANGE_DOWNLOAD_INCOMPLETE");
      parts[index] = { start, bytes };
    }
  }));
  const combined = new Uint8Array(totalBytes);
  for (const part of parts) combined.set(part.bytes, part.start);
  return combined;
}

export class FetchEngine {
  private defaultUserAgent = "LankaPriceAgriBot/1.0 (+https://lankaprice.lk/bot; agri-intel)";
  private hostLastAccess = new Map<string, number>();
  private hostMinIntervalMs = 500;
  private cache = new Map<string, { result: FetchResult; cachedAt: number }>();
  private cacheTtlMs = 10 * 60 * 1000;

  public clearCache(): void { this.cache.clear(); }

  public async fetch(rawUrl: string, options: FetchOptions = {}): Promise<FetchResult> {
    const cached = this.cache.get(rawUrl);
    if (!options.bypassCache && cached && Date.now() - cached.cachedAt < this.cacheTtlMs) return cached.result;
    const startTime = Date.now();
    // Some Sri Lankan public-sector origins stream multi-megabyte bulletins slowly.
    // Keep the operation bounded, but allow the ingestion service a long-download budget.
    const timeoutMs = Math.min(options.timeoutMs ?? 8_000, 10 * 60_000);
    const maxRetries = Math.min(options.maxRetries ?? 2, 3);
    const maxSize = Math.min(options.maxSizeInBytes ?? 2 * 1024 * 1024, 20 * 1024 * 1024);
    const maxRedirects = Math.min(options.maxRedirects ?? 5, 10);
    const userAgent = options.userAgent ?? this.defaultUserAgent;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const abort = () => controller.abort(options.signal?.reason);
      options.signal?.addEventListener("abort", abort, { once: true });
      const timeoutId = setTimeout(() => controller.abort(new Error("Fetch timeout")), timeoutMs);
      try {
        let current = await assertSafeRemoteUrl(rawUrl);
        await this.applyRateLimit(current.hostname);
        let response: Response | undefined;
        for (let redirect = 0; redirect <= maxRedirects; redirect++) {
          response = await fetch(current, {
            signal: controller.signal, redirect: "manual",
            headers: {
              "User-Agent": userAgent,
              Accept: "text/html,application/xhtml+xml,application/pdf;q=0.95,application/xml;q=0.8,*/*;q=0.7",
              "Accept-Language": "en-US,en;q=0.9,si;q=0.8,ta;q=0.7",
            },
          });
          if (![301, 302, 303, 307, 308].includes(response.status)) break;
          const location = response.headers.get("location");
          await response.body?.cancel();
          if (!location) throw new Error("Redirect response did not include a location.");
          if (redirect === maxRedirects) throw new Error("Redirect limit exceeded.");
          current = await assertSafeRemoteUrl(new URL(location, current).toString());
          await this.applyRateLimit(current.hostname);
        }
        if (!response) throw new Error("No response received.");
        const contentType = response.headers.get("content-type") ?? "";
        const isPdf = contentType.includes("application/pdf") || (contentType.includes("application/octet-stream") && current.pathname.toLowerCase().endsWith(".pdf"));
        const isHtml = contentType.includes("text/html") || contentType.includes("application/xhtml");
        if (!isHtml && !isPdf) {
          await response.body?.cancel();
          return this.result(rawUrl, current.toString(), response.status, contentType, "unsupported_content_type", startTime);
        }
        const contentLength = Number(response.headers.get("content-length") ?? 0);
        if (contentLength > maxSize) {
          await response.body?.cancel();
          return this.result(rawUrl, current.toString(), response.status, contentType, "size_exceeded", startTime);
        }
        let body: Uint8Array;
        try {
          const supportsRanges = isPdf && contentLength > 512 * 1024 && response.headers.get("accept-ranges")?.toLowerCase() === "bytes";
          if (supportsRanges) {
            await response.body?.cancel();
            body = await readRangedBytes(current, contentLength, controller.signal, {
              "User-Agent": userAgent,
              Accept: "application/pdf",
              "Accept-Language": "en-US,en;q=0.9,si;q=0.8,ta;q=0.7",
            });
          } else body = await readBoundedBytes(response, maxSize);
        }
        catch (error) {
          if (error instanceof Error && error.message === "RESPONSE_SIZE_EXCEEDED") {
            return this.result(rawUrl, current.toString(), response.status, contentType, "size_exceeded", startTime);
          }
          throw error;
        }
        if (isPdf) {
          const magic = new TextDecoder().decode(body.slice(0, 5));
          if (magic !== "%PDF-") return this.result(rawUrl, current.toString(), response.status, contentType, "unsupported_content_type", startTime);
          const result: FetchResult = { ...this.result(rawUrl, current.toString(), response.status, "application/pdf", "ok", startTime), body, isExtractable: true };
          this.cache.set(rawUrl, { result, cachedAt: Date.now() });
          return result;
        }
        const html = new TextDecoder().decode(body);
        const textOnly = (html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? html).replace(/<[^>]*>/g, "").trim();
        const dynamic = textOnly.length < 150 && /enable JavaScript|<noscript|id=["'](?:root|app)["']/i.test(html);
        const result: FetchResult = {
          ...this.result(rawUrl, current.toString(), response.status, contentType, dynamic ? "dynamic_or_unextractable" : "ok", startTime),
          html, isExtractable: !dynamic,
        };
        if (!dynamic) this.cache.set(rawUrl, { result, cachedAt: Date.now() });
        return result;
      } catch (error) {
        if (attempt === maxRetries || options.signal?.aborted) {
          return { ...this.result(rawUrl, rawUrl, 0, "", "fetch_error", startTime), error: error instanceof Error ? error.message : String(error) };
        }
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
      } finally {
        clearTimeout(timeoutId);
        options.signal?.removeEventListener("abort", abort);
      }
    }
    return { ...this.result(rawUrl, rawUrl, 0, "", "fetch_error", startTime), error: "Max retries exceeded" };
  }

  private result(url: string, finalUrl: string, statusCode: number, contentType: string, statusTag: FetchResult["statusTag"], startTime: number): FetchResult {
    return { url, finalUrl, statusCode, contentType, isExtractable: statusTag === "ok", statusTag, durationMs: Date.now() - startTime };
  }

  private async applyRateLimit(hostname: string): Promise<void> {
    const remaining = this.hostMinIntervalMs - (Date.now() - (this.hostLastAccess.get(hostname) ?? 0));
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    this.hostLastAccess.set(hostname, Date.now());
  }
}
