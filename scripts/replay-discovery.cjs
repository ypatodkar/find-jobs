// Re-extract saved retrievals using the configured OpenAI and Jev budgets.
// Run locally with node --env-file=.env scripts/replay-discovery.cjs RUN_ID [RUN_ID ...].
const { poolFromEnv } = require("../aws/lambda/match-store.cjs");
const { createIntelligenceStore } = require("../aws/lambda/intelligence/store.cjs");
async function main() {
  const pool = poolFromEnv(process.env);
  try {
    const store = createIntelligenceStore(pool, { ...process.env, EXA_API_KEY: "" });
    const args = process.argv.slice(2);
    const rescore = args[0] === "--rescore";
    let run = await store.replay(rescore ? args.slice(1) : args, { rescore });
    console.log("Replay", run.id);
    while (run.status === "ready") {
      run = await store.step(run.id, run.version);
      console.log(run.version, run.phase, run.status, run.found, run.error || "");
    }
    if (run.status !== "complete") process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
