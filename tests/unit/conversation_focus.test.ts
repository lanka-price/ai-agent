import { describe, expect, it, beforeEach } from "vitest";
import { applyPriceFocus, clearConversationForTests, rememberFocus, resolveFocus } from "../../src/graphs/farmer/conversation.js";
import { formatRupees } from "../../src/graphs/farmer/price-format.js";
import { spokenPriceAnalysis } from "../../src/graphs/farmer/analysis-answer.js";
import { explicitPriceTarget, screenContextApplies } from "../../src/graphs/farmer/references.js";
import { groupsForQuestion } from "../../src/graphs/farmer/catalog.js";
import { classifyPricePosition, classificationFromPercentile, sameMonthLastYear } from "../../src/graphs/farmer/price-position.js";
import { isFixtureReference } from "../../src/ingestion/fixture-guard.js";
import { equivalentUnits } from "../../src/domain/price-unit.js";

describe("screen and conversation focus", () => {
  beforeEach(() => clearConversationForTests());

  it("points Sinhala and Tamil demonstratives at the open card", () => {
    const card = { commodityName: "Big Onion", marketName: "Narahenpita" };
    expect(screenContextApplies("මෙය අසාමාන්‍යද?")).toBe(true);
    expect(screenContextApplies("පසුගිය වසරට සාපේක්ෂව මෙය කෙසේද?")).toBe(true);
    expect(screenContextApplies("இது அசாதாரணமானதா?")).toBe(true);
    expect(screenContextApplies("Is this unusual?")).toBe(true);
    const unusual = resolveFocus("මෙය අසාමාන්‍යද?", card);
    expect(unusual).toMatchObject({ commodity: "Big Onion", market: "Narahenpita", cardApplies: true, analysis: "unusual" });
    const year = resolveFocus("පසුගිය වසරට සාපේක්ෂව මෙය කෙසේද?", { commodityName: "Nadu Rice", marketName: "Narahenpita" });
    expect(year).toMatchObject({ commodity: "Nadu Rice", market: "Narahenpita", analysis: "year" });
    expect(groupsForQuestion("මෙය අසාමාන්‍යද?")).toContain("MARKET");
  });

  it("lets a Badulla cultivation question override the price card", () => {
    const focus = resolveFocus("I live in Badulla. What vegetables should I grow?", {
      commodityName: "Big Onion",
      marketName: "Narahenpita",
    });
    expect(focus.cardApplies).toBe(false);
    expect(focus.commodity).toBeUndefined();
  });

  it("keeps the crop and changes only the named market", () => {
    rememberFocus("sess_1", { commodity: "Tomato", market: "Dambulla" });
    const next = resolveFocus("What about Colombo?", undefined, "sess_1");
    expect(next.commodity).toBe("Tomato");
    expect(next.market).toBe("Colombo");
    expect(applyPriceFocus("get_current_price", { commodity: "Rice", market: "Dambulla" }, next)).toMatchObject({
      commodity: "Tomato",
      market: "Colombo",
    });
  });

  it("leaves a document question on the tool loop", () => {
    expect(explicitPriceTarget("Which documents support this price?", {
      commodityName: "Tomato",
      marketName: "Dambulla",
    })).toBeUndefined();
    expect(explicitPriceTarget("What is today's tomato price in Dambulla?")).toMatchObject({
      commodity: "Tomato",
      market: "Dambulla",
    });
  });
});

describe("price position", () => {
  it("classifies a high price, a normal price, and a thin history", () => {
    const history = [100, 110, 120, 130, 140, 150, 160, 170];
    expect(classifyPricePosition(200, history).classification).toBe("historically_high");
    expect(classifyPricePosition(140, history).classification).toBe("within_normal_variation");
    expect(classifyPricePosition(90, history).classification).toBe("historically_low");
    expect(classifyPricePosition(200, [100, 110]).classification).toBe("insufficient_history");
    expect(classificationFromPercentile(0, 0, 0).classification).toBe("insufficient_history");
  });

  it("uses the same month one year earlier", () => {
    expect(sameMonthLastYear("2026-12-10")).toEqual({
      currentStart: "2026-12-01",
      currentEnd: "2026-12-10",
      priorStart: "2025-12-01",
      priorEnd: "2025-12-10",
    });
  });
});

describe("spoken price analysis", () => {
  it("prints Rs. 400/kg and keeps this year separate from last year", () => {
    expect(formatRupees(610, "Rs./kg")).toBe("Rs. 610/kg");
    const text = spokenPriceAnalysis([{
      name: "compare_periods",
      args: {},
      envelope: {
        status: "OK",
        data: {
          commodity: "Nadu Rice",
          market: "Narahenpita",
          priceType: "retail",
          unit: "Rs./kg",
          recentMean: 230,
          earlierMean: 230.71,
          recentCount: 8,
          earlierCount: 7,
          changePercent: -0.31,
          comparison: "year",
          modalPrice: 230,
          observedDate: "2026-12-10",
        },
      },
    }], "si");
    expect(text).toContain("මෙම කාලයේ සාමාන්‍යය Rs. 230/kg (නිරීක්ෂණ 8)");
    expect(text).toContain("Rs. 230.71/kg (නිරීක්ෂණ 7)");
  });

  it("speaks a missing price in Sinhala instead of the English tool warning", () => {
    const text = spokenPriceAnalysis([{
      name: "get_market_statistics",
      args: { commodity: "Ash Plantain", market: "Narahenpita" },
      envelope: {
        status: "NO_DATA",
        warnings: ["No verified price data available."],
      },
    }], "si");
    expect(text).toContain("තහවුරු මිල වාර්තාවක් නැත");
    expect(text).not.toMatch(/No verified price/i);
  });
});

describe("price unit spelling", () => {
  it("treats Rs/kg and Rs./kg as the same measure", () => {
    expect(equivalentUnits("Rs./kg")).toEqual(["Rs/kg", "Rs./kg"]);
    expect(equivalentUnits("Rs/kg")).toEqual(["Rs/kg", "Rs./kg"]);
    expect(equivalentUnits("Rs/egg")).toEqual(["Rs/egg", "Rs./egg"]);
  });
});

describe("fixture isolation", () => {
  it("rejects the leaked persistence fixture and keeps an official host", () => {
    expect(isFixtureReference({ url: "https://fixtures.lankaprice.invalid/official-weekly-bulletin.pdf", title: "Lanka Price PDF persistence fixture" })).toBe(true);
    expect(isFixtureReference({ title: "essential_items.pdf" })).toBe(true);
    expect(isFixtureReference({ url: "https://www.harti.gov.lk/daily-price.php", title: "HARTI daily prices" })).toBe(false);
  });
});
