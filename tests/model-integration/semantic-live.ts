import { resetSemanticUsage, semanticUsage, verifySemanticClaim } from "../../src/claims/semantic.js";
import type { AtomicClaim } from "../../src/claims/atomic.js";
import type { EvidenceUnit } from "../../src/graphs/farmer/evidence-scope.js";

function claim(text: string): AtomicClaim {
  return { id: "c1", text, type: "OBSERVED_FACT", entities: [], evidenceIds: [], sentenceIndex: 0 };
}

function unit(text: string): EvidenceUnit {
  return { id: "ev1", tool: "search_rag", text, entities: [], dimensions: ["crop_suitability"], geographicScope: [], authorityDomains: ["cultivation"] };
}

const cases = [
  ["en-paraphrase", claim("Tomato is not suitable in the wet highland zone."), unit("Tomato is unsuitable for the up-country wet zone.")],
  ["si-paraphrase", claim("උඩරට තෙත් කලාපය තුළ තක්කාලි වගාව සුදුසු නැත."), unit("තක්කාලි උඩරට තෙත් කලාපයට නුසුදුසුය.")],
  ["ta-paraphrase", claim("மேட்டு ஈர மண்டலத்தில் தக்காளி சாகுபடி பொருத்தமாக இல்லை."), unit("தக்காளி மேட்டு ஈர மண்டலத்துக்கு பொருத்தமற்றது.")],
  ["treatment", claim("Use Product X on crops."), unit("Product X may be used for tomato blight.")],
] as const;

resetSemanticUsage();
for (const [name, item, evidence] of cases) {
  const result = await verifySemanticClaim(item, evidence);
  console.log(JSON.stringify({ name, verdict: result.verdict, modelCalled: result.modelCalled, cached: result.cached }));
}
console.log(JSON.stringify({ semantic: semanticUsage() }));
