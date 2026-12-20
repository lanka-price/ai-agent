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
      pending = this.raw(new URL("/robots.txt", url), 512 * 1024)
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

  public async fetch(rawUrl: string, options: { maxBytes?: number } = {}): Promise<FetchedResource> {
    const url = await assertSafeRemoteUrl(rawUrl);
    if (!robotsAllows(await this.policy(url), `${url.pathname}${url.search}`)) throw new Error(`ROBOTS_DISALLOWED: ${url.toString()}`);
    const done = await this.slot(url);
    try {
      return await this.raw(url, options.maxBytes ?? this.maxBytes);
    } finally {
      done();
    }
  }

  private async raw(url: URL, maxBytes: number): Promise<FetchedResource> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await undiciFetch(url, {
        headers: { "User-Agent": AGRI_USER_AGENT, Accept: "text/html,application/xhtml+xml,application/pdf,application/json,image/*,*/*;q=0.8" },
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
