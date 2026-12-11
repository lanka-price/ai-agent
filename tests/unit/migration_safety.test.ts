import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("durable crop/PDF migration safety", () => {
  const sql = readFileSync(new URL("../../docs/sql/60_durable_crop_pdf.sql", import.meta.url), "utf8");

  it("is atomic and never mutates or deletes canonical price rows", () => {
    expect(sql).toMatch(/\bbegin\s*;/i);
    expect(sql).toMatch(/\bcommit\s*;/i);
    expect(sql).not.toMatch(/\b(?:delete\s+from|update|insert\s+into|truncate(?:\s+table)?|drop\s+table|alter\s+table)\s+(?:public\.)?price\b/i);
  });

  it("does not grant destructive access to checkpoint tables", () => {
    expect(sql).not.toMatch(/grant[^;]*\bdelete\b[^;]*crop_/i);
    expect(sql).toContain("revoke all on public.crop_graph_checkpoints from anon, authenticated");
  });
});
