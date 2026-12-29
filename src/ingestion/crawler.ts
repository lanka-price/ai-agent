import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import { assertSafeRemoteUrl } from "../search/fetch/engine.js";

export const AGRI_USER_AGENT = "Mozilla/5.0 (compatible; LankaPriceAgriBot/1.0; agricultural knowledge index)";
const ROBOTS_TOKEN = "lankapriceagribot";

export interface FetchedResource {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: Buffer;
  lastModified?: string;
}

interface RobotsRule { allow: boolean; pattern: string }
interface RobotsPolicy { rules: RobotsRule[]; crawlDelayMs?: number }

/** Parses the group for our user agent, or "*" when there is none. */
export function parseRobots(text: string, token = ROBOTS_TOKEN): RobotsPolicy {
  const groups: Array<{ agents: string[]; rules: RobotsRule[]; delay?: number }> = [];
  let current: (typeof groups)[number] | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const match = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "disallow" && value) current.rules.push({ allow: false, pattern: value });
    else if (key === "allow" && value) current.rules.push({ allow: true, pattern: value });
    else if (key === "crawl-delay" && Number.isFinite(Number(value))) current.delay = Number(value);
  }
  const group = groups.find((item) => item.agents.some((agent) => agent !== "*" && token.includes(agent)))
    ?? groups.find((item) => item.agents.includes("*"));
  return { rules: group?.rules ?? [], crawlDelayMs: group?.delay !== undefined ? group.delay * 1000 : undefined };
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`).test(path);
}

/** Longest matching rule wins; Allow wins a tie. */
export function robotsAllows(policy: RobotsPolicy, pathAndQuery: string): boolean {
  let best: RobotsRule | undefined;
  for (const rule of policy.rules) {
    if (!patternMatches(rule.pattern, pathAndQuery)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CrawlerOptions {
  minDelayMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** Hosts that still only speak TLS 1.0/1.1. Certificates are still verified. */
  legacyTlsHosts?: string[];
}

export class PoliteCrawler {
  private readonly robots = new Map<string, Promise<RobotsPolicy>>();
  private readonly hostQueue = new Map<string, Promise<void>>();
  private readonly nextSlot = new Map<string, number>();
  private readonly minDelayMs: number;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly legacyTls = new Set<string>();
  private readonly networkFailures = new Map<string, number>();
  private legacyAgent?: Dispatcher;

  constructor(options: CrawlerOptions = {}) {
    this.minDelayMs = Math.max(options.minDelayMs ?? 2_000, 2_000);
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.maxBytes = options.maxBytes ?? 60 * 1024 * 1024;
    for (const host of options.legacyTlsHosts ?? []) this.legacyTls.add(host.toLowerCase());
  }

  public allowLegacyTls(host: string): void {
    this.legacyTls.add(host.toLowerCase());
  }

  private dispatcher(host: string): Dispatcher | undefined {
    if (!this.legacyTls.has(host)) return undefined;
    this.legacyAgent ??= new Agent({ connect: { minVersion: "TLSv1", ciphers: "DEFAULT@SECLEVEL=0" } });
    return this.legacyAgent;
  }

  private policy(url: URL): Promise<RobotsPolicy> {
    const key = url.origin;
    let pending = this.robots.get(key);
    if (!pending) {
      pending = this.raw(new URL("/robots.txt", url), 512 * 1024, undefined, 20_000)
        .then((result) => (result.status >= 200 && result.status < 300 && /text\/plain|octet-stream/i.test(result.contentType)
          ? parseRobots(result.body.toString("utf8"))
          : { rules: [] }))
        .catch(() => ({ rules: [] }));
      this.robots.set(key, pending);
    }
    return pending;
  }

  public async allowed(rawUrl: string): Promise<boolean> {
    const url = new URL(rawUrl);
    return robotsAllows(await this.policy(url), `${url.pathname}${url.search}`);
  }

  /** One request per host at a time, at least minDelayMs (or the site's Crawl-delay) apart. */
  private async slot(url: URL): Promise<() => void> {
    const host = url.host;
    const policy = await this.policy(url);
    const delay = Math.max(this.minDelayMs, policy.crawlDelayMs ?? 0);
    const previous = this.hostQueue.get(host) ?? Promise.resolve();
    let release!: () => void;
    const turn = new Promise<void>((resolve) => { release = resolve; });
    this.hostQueue.set(host, previous.then(() => turn));
    await previous;
    const wait = (this.nextSlot.get(host) ?? 0) - Date.now();
    if (wait > 0) await sleep(wait);
    return () => {
      this.nextSlot.set(host, Date.now() + delay);
      release();
    };
  }

  /** `form` sends a urlencoded POST; some government catalogues only list files behind search forms. */
  public async fetch(rawUrl: string, options: { maxBytes?: number; form?: Record<string, string>; timeoutMs?: number } = {}): Promise<FetchedResource> {
    const url = await assertSafeRemoteUrl(rawUrl);
    // Old pages embed images from hosts that no longer answer; stop waiting on them after a few timeouts.
    if ((this.networkFailures.get(url.host) ?? 0) >= 3) throw new Error(`HOST_UNREACHABLE: ${url.host}`);
    if (!robotsAllows(await this.policy(url), `${url.pathname}${url.search}`)) throw new Error(`ROBOTS_DISALLOWED: ${url.toString()}`);
    const done = await this.slot(url);
    try {
      const result = await this.raw(url, options.maxBytes ?? this.maxBytes, options.form, options.timeoutMs);
      this.networkFailures.delete(url.host);
      return result;
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith("SOURCE_SIZE_EXCEEDED"))) {
        this.networkFailures.set(url.host, (this.networkFailures.get(url.host) ?? 0) + 1);
      }
      throw error;
    } finally {
      done();
    }
  }

  /**
   * Large files from throttling servers. Some only send the first few hundred KB of a connection
   * quickly, so the file is read in bounded Range requests; a request that goes quiet for idleMs is
   * dropped and retried from the bytes already received.
   */
  public async download(rawUrl: string, options: { maxBytes?: number; idleMs?: number; deadlineMs?: number; attempts?: number; rangeBytes?: number } = {}): Promise<FetchedResource> {
    const url = await assertSafeRemoteUrl(rawUrl);
    if (!robotsAllows(await this.policy(url), `${url.pathname}${url.search}`)) throw new Error(`ROBOTS_DISALLOWED: ${url.toString()}`);
    const maxBytes = options.maxBytes ?? this.maxBytes;
    const deadline = Date.now() + (options.deadlineMs ?? 45 * 60_000);
    const parts: Buffer[] = [];
    let received = 0;
    let total: number | undefined;
    let last: Omit<FetchedResource, "body"> | undefined;
    const rangeBytes = options.rangeBytes ?? 256 * 1024;
    let failures = 0;
    while (failures < (options.attempts ?? 10) && Date.now() < deadline) {
      const done = await this.slot(url);
      const controller = new AbortController();
      let idle: NodeJS.Timeout | undefined;
      const touch = () => {
        clearTimeout(idle);
        idle = setTimeout(() => controller.abort(), options.idleMs ?? 60_000);
      };
      try {
        touch();
        const response = await undiciFetch(url, {
          headers: { "User-Agent": AGRI_USER_AGENT, Accept: "*/*", Range: `bytes=${received}-${received + rangeBytes - 1}` },
          redirect: "follow",
          signal: controller.signal,
          dispatcher: this.dispatcher(url.hostname.toLowerCase()),
        });
        last = {
          url: url.toString(),
          finalUrl: response.url || url.toString(),
          // The assembled body is the whole file, whatever status each range reply had.
          status: response.status === 206 ? 200 : response.status,
          contentType: (response.headers.get("content-type") ?? "").toLowerCase(),
          lastModified: response.headers.get("last-modified") ?? undefined,
        };
        if (received && response.status !== 206) {
          // The server ignored Range: start over.
          parts.length = 0;
          received = 0;
        }
        if (response.status !== 200 && response.status !== 206) {
          await response.body?.cancel();
          return { ...last, status: response.status, body: Buffer.alloc(0) };
        }
        const range = response.headers.get("content-range")?.match(/\/(\d+)$/);
        total = range ? Number(range[1]) : Number(response.headers.get("content-length") ?? 0) || total;
        if (total && total > maxBytes) {
          await response.body?.cancel();
          throw new Error(`SOURCE_SIZE_EXCEEDED: ${total} bytes at ${url.toString()}`);
        }
        if (response.body) {
          for await (const part of response.body) {
            touch();
            received += part.byteLength;
            if (received > maxBytes) throw new Error(`SOURCE_SIZE_EXCEEDED: over ${maxBytes} bytes at ${url.toString()}`);
            parts.push(Buffer.from(part));
            // Hosts that ignore Range may send the whole file and leave the stream open.
            if (total && received >= total) {
              await response.body.cancel();
              return { ...last, status: 200, body: Buffer.concat(parts) };
            }
          }
        }
        // Some hosts ignore Range and keep the HTTP/2 stream open after the last byte.
        if (response.status === 200 || !total || received >= total) return { ...last, status: 200, body: Buffer.concat(parts) };
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("SOURCE_SIZE_EXCEEDED")) throw error;
        if (last && total && received >= total && parts.length) return { ...last, status: 200, body: Buffer.concat(parts) };
        failures += 1;
      } finally {
        clearTimeout(idle);
        done();
      }
    }
    throw new Error(`DOWNLOAD_INCOMPLETE: ${received}${total ? `/${total}` : ""} bytes at ${url.toString()}`);
  }

  private async raw(url: URL, maxBytes: number, form?: Record<string, string>, timeoutMs = this.timeoutMs): Promise<FetchedResource> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await undiciFetch(url, {
        method: form ? "POST" : "GET",
        body: form ? new URLSearchParams(form).toString() : undefined,
        headers: {
          "User-Agent": AGRI_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/pdf,application/json,image/*,*/*;q=0.8",
          ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        redirect: "follow",
        signal: controller.signal,
        dispatcher: this.dispatcher(url.hostname.toLowerCase()),
      });
      const declared = Number(response.headers.get("content-length") ?? 0);
      if (declared > maxBytes) {
        await response.body?.cancel();
        throw new Error(`SOURCE_SIZE_EXCEEDED: ${declared} bytes at ${url.toString()}`);
      }
      const parts: Buffer[] = [];
      let size = 0;
      if (response.body) {
        for await (const part of response.body) {
          size += part.byteLength;
          if (size > maxBytes) {
            controller.abort();
            throw new Error(`SOURCE_SIZE_EXCEEDED: over ${maxBytes} bytes at ${url.toString()}`);
          }
          parts.push(Buffer.from(part));
        }
      }
      return {
        url: url.toString(),
        finalUrl: response.url || url.toString(),
        status: response.status,
        contentType: (response.headers.get("content-type") ?? "").toLowerCase(),
        body: Buffer.concat(parts),
        lastModified: response.headers.get("last-modified") ?? undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
