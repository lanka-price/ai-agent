import { DeepSeekModelProvider } from "../../src/models/providers/deepseek.js";

async function main() {
  const provider = new DeepSeekModelProvider();
  console.log("providerName:", provider.providerName);
  console.log("fastModelName:", provider.fastModelName);
  console.log("capabilities:", JSON.stringify(provider.capabilities));

  const start = Date.now();
  const result = await provider.understandIntent(
    "My chilli plants have curling yellow leaves and small black spots."
  );
  const elapsed = Date.now() - start;
  console.log("latency_ms:", elapsed);
  console.log("result:", JSON.stringify(result));
}

main().catch((e) => {
  console.error("ERROR:", e?.message ?? e);
  process.exit(1);
});
