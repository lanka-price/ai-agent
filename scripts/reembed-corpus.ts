import { createEmbedder } from "../src/ingestion/embedder.js";
import { COHERE_INPUTS_PER_MINUTE, COHERE_TRIAL_MONTHLY_CALLS, estimateReembed, fileProgressStore, reembedCorpus } from "../src/ingestion/reembed.js";
import { SupabaseAgriRepository } from "../src/repositories/supabase_agri_repository.js";

const USAGE = `Usage: npm run reembed -- [--run] [--max-batches N] [--progress FILE]

  Without --run, only prints the estimate.
  --run             embed every agri_documents row that has no Cohere vector
  --max-batches N   stop after N batches of 96
  --progress FILE   checkpoint file (default .cache/reembed-cohere.json)`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let run = false;
  let maxBatches: number | undefined;
  let progress = ".cache/reembed-cohere.json";
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--run") run = true;
    else if (flag === "--max-batches") maxBatches = Number(argv[++index]);
    else if (flag === "--progress" && argv[index + 1]) progress = argv[++index];
    else throw new Error(USAGE);
  }
  if (maxBatches !== undefined && (!Number.isInteger(maxBatches) || maxBatches < 1)) throw new Error("--max-batches must be a positive integer");

  const repository = new SupabaseAgriRepository();
  const total = await repository.countRows();
  const migrated = await repository.assertCohereSchema().then(() => true, () => false);
  const pending = migrated ? await repository.countRows(true) : total;
  const estimate = estimateReembed(pending);
  console.log(`corpus ${total} rows, ${pending} to embed with Cohere`);
  console.log(`estimate: ${estimate.requests} requests of up to 96 texts (${(estimate.monthlyCallShare * 100).toFixed(1)}% of the ${COHERE_TRIAL_MONTHLY_CALLS} trial calls a month), at least ${estimate.minimumMinutes} min at ${COHERE_INPUTS_PER_MINUTE} inputs a minute`);
  if (!migrated) console.log("migration 73_embedding_cohere.sql is not applied");
  if (!run) return;

  const embedder = createEmbedder({ provider: "cohere" });
  const result = await reembedCorpus(repository, embedder, fileProgressStore(progress), { maxBatches, log: console.log });
  console.log(`re-embedded ${result.embedded} chunks in ${(result.elapsedMs / 1000).toFixed(1)}s using ${embedder.usage?.requests ?? 0} requests; ${result.remaining} remaining; ${result.failures.length} failures`);
  if (result.failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "reembed failed");
  process.exit(1);
});
