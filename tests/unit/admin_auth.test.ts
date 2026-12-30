import { describe, expect, it } from "vitest";
import { tokensMatch } from "../../src/admin/auth.js";

describe("admin token compare", () => {
  it("accepts the same token and rejects a different one of any length", () => {
    expect(tokensMatch("abcdefghijklmnopqrstuvwx", "abcdefghijklmnopqrstuvwx")).toBe(true);
    expect(tokensMatch("abcdefghijklmnopqrstuvwx", "abcdefghijklmnopqrstuvwy")).toBe(false);
    expect(tokensMatch("short", "abcdefghijklmnopqrstuvwx")).toBe(false);
  });
});
