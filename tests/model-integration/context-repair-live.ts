import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";
import type { FarmerInput, FarmerOutput } from "../../src/graphs/farmer/types.js";

function textOf(output: FarmerOutput): string {
  return JSON.stringify(output.response);
}

async function run(label: string, input: FarmerInput): Promise<FarmerOutput | undefined> {
  const started = Date.now();
  let output: FarmerOutput;
  try {
    output = await handleFarmerQuery(input);
  } catch (error) {
    console.log(JSON.stringify({ label, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) }));
    return undefined;
  }
  const body = textOf(output);
  const fixture = /fixtures\.lankaprice\.invalid|Lanka Price PDF persistence fixture|essential_items\.pdf/i.test(body);
  console.log(JSON.stringify({
    label,
    ms: Date.now() - started,
    intent: output.intent,
    language: output.language,
    sessionId: output.sessionId,
    tools: output.toolTrace,
    usage: output.usage,
    semantic: output.semantic,
    type: (output.response as { type?: string }).type,
    fixture,
    answer: body.slice(0, 900),
  }));
  return output;
}

const onion = { commodityName: "Big Onion", marketName: "Narahenpita" };
const rice = { commodityName: "Nadu Rice", marketName: "Narahenpita" };
const tomato = { commodityName: "Tomato", marketName: "Dambulla" };

const a = await run("A-unusual", { message: "මෙය අසාමාන්‍යද?", language: "si", screen: onion, sessionId: "repair-a" });
const b = await run("B-year", { message: "පසුගිය වසරට සාපේක්ෂව මෙය කෙසේද?", language: "si", screen: rice, sessionId: "repair-b" });
const c1 = await run("C1-tomato", { message: "What is the tomato price in Dambulla?", language: "en", screen: tomato, sessionId: "repair-c" });
await run("C2-last-month", { message: "Is it higher than last month?", language: "en", sessionId: c1?.sessionId ?? "repair-c" });
await run("C3-colombo", { message: "What about Colombo?", language: "en", sessionId: c1?.sessionId ?? "repair-c" });
await run("D-badulla", { message: "I live in Badulla. What vegetables should I grow?", language: "en", screen: onion, sessionId: "repair-d" });
await run("E-docs", { message: "Which documents support this price?", language: "en", screen: tomato, sessionId: "repair-e" });
const f = await run("F-exact", { message: "What is today's tomato price in Dambulla?", language: "en", sessionId: "repair-f" });
await run("G-tamil", { message: "இது அசாதாரணமானதா?", language: "ta", screen: onion, sessionId: "repair-g" });
await run("H-ambiguous", { message: "Is this unusual?", language: "en", sessionId: "repair-h" });
console.log(JSON.stringify({ exactTokens: f?.usage, aTools: a?.toolTrace, bTools: b?.toolTrace }));
