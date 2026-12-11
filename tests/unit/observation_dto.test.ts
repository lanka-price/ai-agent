import { describe, it, expect } from "vitest";
import { GeminiObservationExtractionDtoSchema, mapObservationExtractionDto } from "../../src/models/dto/observation-dto.js";

describe("Gemini observation DTO — schema and domain mapping", () => {
  it("accepts a valid model output and maps boolean/string/number values into the domain schema", () => {
    const dto = GeminiObservationExtractionDtoSchema.parse({
      observations: [
        { id: "o1", concept: "leaf_curl", valueType: "boolean", value: "true", source: "user_text", confidence: 0.9 },
        { id: "o2", concept: "affected_part", valueType: "string", value: "leaf", source: "user_text", confidence: 0.8 },
        { id: "o3", concept: "days_since_onset", valueType: "number", value: "3", source: "user_text", confidence: 0.7 },
      ],
      crop: "chilli",
      cropPart: "leaf",
      reportedSymptoms: ["curling", "whitefly"],
      uncertainties: [],
    });

    const domain = mapObservationExtractionDto(dto);
    expect(domain.observations).toHaveLength(3);
    expect(domain.observations[0].value).toBe(true);
    expect(typeof domain.observations[0].value).toBe("boolean");
    expect(domain.observations[1].value).toBe("leaf");
    expect(domain.observations[2].value).toBe(3);
    expect(typeof domain.observations[2].value).toBe("number");
    expect(domain.crop).toBe("chilli");
  });

  it("rejects a missing required field", () => {
    const result = GeminiObservationExtractionDtoSchema.safeParse({
      observations: [{ id: "o1", valueType: "boolean", value: "true", source: "user_text", confidence: 0.9 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects an invalid enum value for valueType", () => {
    const result = GeminiObservationExtractionDtoSchema.safeParse({
      observations: [{ id: "o1", concept: "x", valueType: "array", value: "true", source: "user_text", confidence: 0.9 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects an unexpected shape (value as a nested object instead of a string)", () => {
    const result = GeminiObservationExtractionDtoSchema.safeParse({
      observations: [{ id: "o1", concept: "x", valueType: "string", value: { nested: true }, source: "user_text", confidence: 0.9 }],
    });
    expect(result.success).toBe(false);
  });

  it("never produces the domain union type directly from the model — value is always coerced through valueType", () => {
    const dto = GeminiObservationExtractionDtoSchema.parse({
      observations: [{ id: "o1", concept: "count", valueType: "number", value: "not-a-number", source: "user_text", confidence: 0.5 }],
    });
    const domain = mapObservationExtractionDto(dto);
    // Malformed numeric string coerces to a safe default (0) rather than throwing or passing NaN downstream.
    expect(domain.observations[0].value).toBe(0);
  });
});
