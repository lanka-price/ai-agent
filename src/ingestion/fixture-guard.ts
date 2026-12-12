const FIXTURE_TITLE = /persistence fixture|essential_items\.pdf|lanka price pdf persistence/i;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** Test corpora must not be retrieved or stored as production evidence. */
export function isFixtureReference(parts: { url?: string; title?: string; text?: string }): boolean {
  const url = parts.url ?? "";
  const title = parts.title ?? "";
  const text = parts.text ?? "";
  const host = hostOf(url);
  if (host.endsWith(".invalid") || host.endsWith(".example") || host.endsWith(".test")) return true;
  if (/fixtures\.lankaprice/i.test(url) || /fixtures\.lankaprice/i.test(host)) return true;
  if (FIXTURE_TITLE.test(title) || FIXTURE_TITLE.test(url) || FIXTURE_TITLE.test(text.slice(0, 240))) return true;
  return false;
}
