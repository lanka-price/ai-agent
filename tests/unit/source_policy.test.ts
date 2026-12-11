import { describe, it, expect } from "vitest";
import { classifySourceUrl } from "../../src/ingestion/source-policy.js";

describe("Source ingestion trust policy", () => {
  it("classifies a configured government domain as TRUSTED", () => {
    expect(classifySourceUrl("https://www.harti.gov.lk/report.pdf").decision).toBe("TRUSTED");
    expect(classifySourceUrl("https://doa.gov.lk/crop-info").decision).toBe("TRUSTED");
  });

  it("classifies an unlisted public domain as REVIEW_REQUIRED, never TRUSTED", () => {
    expect(classifySourceUrl("https://randomblog.example.com/post").decision).toBe("REVIEW_REQUIRED");
  });

  it("rejects structurally invalid or disallowed hosts", () => {
    expect(classifySourceUrl("not-a-url").decision).toBe("REJECTED");
    expect(classifySourceUrl("https://foo.test/").decision).toBe("REJECTED");
  });

  it("treats subdomains of trusted domains as TRUSTED", () => {
    expect(classifySourceUrl("https://data.cbsl.gov.lk/stats").decision).toBe("TRUSTED");
  });
});
