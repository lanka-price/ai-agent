import { DeepSeekModelProvider } from "../../src/models/providers/deepseek.js";

type Outcome = "PASS" | "FAIL" | "UNSUPPORTED";

async function run(name: string, fn: () => Promise<unknown>): Promise<{ name: string; outcome: Outcome; detail: string; ms: number }> {
  const start = Date.now();
  try {
    const result = await fn();
    return { name, outcome: "PASS", detail: JSON.stringify(result).slice(0, 400), ms: Date.now() - start };
  } catch (e: any) {
    return { name, outcome: "FAIL", detail: e?.message ?? String(e), ms: Date.now() - start };
  }
}

async function main() {
  const provider = new DeepSeekModelProvider();
  const results = [];

  results.push(await run("understandIntent", () =>
    provider.understandIntent("What is the price of tomato in Dambulla today?")
  ));

  results.push(await run("planTasks", () =>
    provider.planTasks("What is the price of tomato in Dambulla today?", "PRICE_LOOKUP")
  ));

  results.push(await run("extractObservations", () =>
    provider.extractObservations("My tomato leaves have yellow curling edges and there are tiny white insects underneath.", "en")
  ));

  const testObservations = [
    { id: "obs-1", concept: "leaf_edge_symptom", value: "yellow curling leaf edges", source: "user_text", confidence: 0.8 },
    { id: "obs-2", concept: "pest_sighting", value: "tiny white insects on leaf underside", source: "user_text", confidence: 0.9 },
  ];

  const hypotheses = await run("generateHypotheses", () =>
    provider.generateHypotheses("tomato", testObservations)
  );
  results.push(hypotheses);

  let hypothesesForQuestions: any[] = [];
  try {
    hypothesesForQuestions = JSON.parse(hypotheses.detail).hypotheses ?? [];
  } catch {
    hypothesesForQuestions = [];
  }

  results.push(await run("generateCandidateQuestions", () =>
    provider.generateCandidateQuestions(
      "tomato",
      hypothesesForQuestions,
      testObservations,
      "en"
    )
  ));

  results.push(await run("evaluateCaseUnderstanding", () =>
    provider.evaluateCaseUnderstanding(testObservations, hypothesesForQuestions)
  ));

  results.push(await run("synthesizeResearch", () =>
    provider.synthesizeResearch(
      "What causes yellowing curling tomato leaves with whiteflies?",
      [{ source: "test-evidence", text: "Whiteflies (Bemisia tabaci) are a common vector associated with tomato leaf curl symptoms." }],
      "en"
    )
  ));

  console.log("\n=== DeepSeek model-facing contract smoke results ===");
  for (const r of results) {
    console.log(`${r.outcome.padEnd(6)} ${r.name.padEnd(28)} ${r.ms}ms  ${r.outcome === "FAIL" ? r.detail : ""}`);
  }
  const failed = results.filter((r) => r.outcome === "FAIL");
  if (failed.length) {
    console.error(`\n${failed.length}/${results.length} operations FAILED.`);
    process.exit(1);
  }
  console.log(`\nAll ${results.length}/${results.length} operations PASSED against real DeepSeek.`);
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});
