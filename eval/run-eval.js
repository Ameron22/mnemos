"use strict";

const { runEval } = require("./harness");

function parseArgs(argv) {
  const args = argv.slice(2);
  let mode = "full";
  if (args.includes("--retrieval-only") || args.includes("--mode=retrieval-only")) {
    mode = "retrieval-only";
  }
  const modeFlag = args.find((item) => item === "--mode" || item.startsWith("--mode="));
  if (modeFlag === "--mode") {
    const next = args[args.indexOf("--mode") + 1];
    if (next === "retrieval-only" || next === "full") mode = next;
  } else if (modeFlag && modeFlag.startsWith("--mode=")) {
    const next = modeFlag.slice("--mode=".length);
    if (next === "retrieval-only" || next === "full") mode = next;
  }
  return { mode };
}

async function main() {
  const options = parseArgs(process.argv);
  console.log("Mnemos eval starting in " + options.mode + " mode");
  console.log("Each run uses an isolated temporary directory. Live data/ is not opened.");
  const report = await runEval(options);
  const metrics = report.metrics || {};
  console.log("Finished " + report.cases.length + " cases. Passed " + metrics.passed + ".");
  console.log("Retrieval Top-1: " + metrics.retrievalTop1);
  console.log("Recall@3: " + metrics.recallAt3);
  console.log("MRR: " + metrics.mrr);
  console.log("Negative false-positive rate: " + metrics.negativeFalsePositiveRate);
  console.log("Lifecycle pass rate: " + metrics.lifecyclePassRate);
  console.log("Document citation hit rate: " + metrics.documentCitationHitRate);
  console.log("Contradiction freshness: " + metrics.contradictionFreshnessRate);
  console.log("Hybrid exact-match rate: " + metrics.hybridExactMatchRate);
  console.log("Hybrid exact-match Top-1: " + metrics.hybridExactMatchTop1);
  if (options.mode === "full") {
    console.log("Groundedness pass rate: " + metrics.groundednessPassRate);
    console.log("Unanswerable abstention rate: " + metrics.unanswerableAbstentionRate);
    if (metrics.latency) {
      console.log(
        "Latency mean/p50/p95 ms: " +
          metrics.latency.meanMs +
          " / " +
          metrics.latency.p50Ms +
          " / " +
          metrics.latency.p95Ms
      );
    }
  }
  console.log("Wrote eval/results/latest-report.json");
  console.log("Wrote eval/results/latest-report.md");
}

main().catch((err) => {
  console.error("Mnemos eval failed:", err && err.message ? err.message : err);
  process.exit(1);
});
