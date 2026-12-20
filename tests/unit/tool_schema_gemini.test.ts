import { describe, expect, it } from "vitest";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { toolCatalog } from "../../src/graphs/farmer/catalog.js";
import { GUIDE_CROPS } from "../../src/graphs/farmer/official-guides.js";

describe("tool schemas sent to the model", () => {
  it("never use the JSON Schema keyword const, which Gemini function declarations reject", () => {
    for (const tool of toolCatalog) {
      const schema = JSON.stringify(toJsonSchema(tool.schema));
      expect(schema, tool.name).not.toMatch(/"const":/);
    }
  });

  it("still accepts a section number or harvest for read_crop_guide", () => {
    const schema = toolCatalog.find((tool) => tool.name === "read_crop_guide")!.schema;
    const crop = GUIDE_CROPS[0].key;
    expect(schema.safeParse({ crop, section: 3 }).success).toBe(true);
    expect(schema.safeParse({ crop, section: "harvest" }).success).toBe(true);
    expect(schema.safeParse({ crop, section: "pests" }).success).toBe(false);
  });
});
