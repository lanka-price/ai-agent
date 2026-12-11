import { describe, expect, it } from "vitest";
import { assertSafeRemoteUrl } from "../../src/search/fetch/engine.js";

describe("remote fetch SSRF guard", () => {
  it.each([
    "http://localhost/admin",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.2/",
    "http://[::1]/",
    "file:///etc/passwd",
    "ftp://example.com/file",
  ])("blocks %s", async (url) => {
    await expect(assertSafeRemoteUrl(url)).rejects.toThrow();
  });
});
