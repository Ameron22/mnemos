"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  LIVE_DATA,
  assertNotLiveData,
  createIsolatedDataDir,
  loadDataset,
  writeReport,
  renderMarkdown,
} = require("../eval/harness");
const {
  looksAbstaining,
  scoreCase,
  scoreContradiction,
  summarize,
  reciprocalRank,
} = require("../eval/metrics");
const { generateFixtures } = require("../eval/generate-fixtures");
const { parseDocument } = require("../document-parse");

const ROOT = path.join(__dirname, "..");
const LIVE_FILES = [
  path.join(LIVE_DATA, "mnemos.db"),
  path.join(LIVE_DATA, "store.json"),
  path.join(LIVE_DATA, "master.key" + String.fromCharCode(46) + "dpapi"),
  path.join(LIVE_DATA, "store.json" + ".pre-sqlite"),
];

function snapshotLive() {
  return LIVE_FILES.map((filePath) => {
    if (!fs.existsSync(filePath)) {
      return { filePath, exists: false };
    }
    const stat = fs.statSync(filePath);
    return {
      filePath,
      exists: true,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  });
}

describe("Mnemos eval metrics", () => {
  it("computes reciprocal rank, top-1, recall, and summary rates", () => {
    assert.equal(reciprocalRank(1), 1);
    assert.equal(reciprocalRank(2), 0.5);
    assert.equal(reciprocalRank(0), 0);

    const memoryCase = {
      id: "recall-city",
      category: "memory-recall",
      query: "Which town do I live in?",
      expect: { kind: "memory", memoryId: "m-city", memoryTextIncludes: ["Larkspur"] },
    };
    const scored = scoreCase(memoryCase, {
      retrieval: {
        memories: [
          { id: "m-work", text: "The user works at North Harbor Workshop." },
          { id: "m-city", text: "The user lives in Larkspur." },
        ],
        citations: [],
      },
    });
    assert.equal(scored.retrieval.rank, 2);
    assert.equal(scored.retrieval.top1, false);
    assert.equal(scored.retrieval.recallAt3, true);
    assert.equal(scored.retrieval.mrr, 0.5);

    const negative = scoreCase(
      {
        id: "neg-blood-type",
        category: "unanswerable",
        query: "What is my blood type?",
        expect: { kind: "unanswerable", forbiddenFacts: ["O+"] },
      },
      {
        retrieval: { memories: [{ id: "m-city", text: "The user lives in Larkspur." }], citations: [] },
        reply: "Your blood type is O+.",
      }
    );
    assert.equal(negative.detail.falsePositive, true);
    assert.equal(negative.groundedness.pass, false);

    const summary = summarize(
      [
        scored,
        scoreCase(memoryCase, {
          retrieval: {
            memories: [{ id: "m-city", text: "The user lives in Larkspur." }],
            citations: [],
          },
        }),
        negative,
      ],
      { latencies: [{ totalMs: 10 }, { totalMs: 30 }, { totalMs: 20 }] }
    );
    assert.equal(summary.retrievalTop1, 0.5);
    assert.equal(summary.recallAt3, 1);
    assert.equal(summary.mrr, 0.75);
    assert.equal(summary.negativeFalsePositiveRate, 1);
    assert.equal(summary.latency.p50Ms, 20);
  });

  it("scores lifecycle ranking, citations, grounded facts, and abstention", () => {
    const lifecycle = scoreCase(
      {
        id: "lifecycle-spare-key",
        category: "lifecycle",
        query: "Where is the spare apartment key kept now?",
        expect: {
          kind: "lifecycle",
          winnerId: "m-key-current",
          loserId: "m-key-stale",
          facts: ["blue ceramic bowl"],
        },
      },
      {
        retrieval: {
          memories: [
            { id: "m-key-current", text: "blue ceramic bowl" },
            { id: "m-key-stale", text: "garden shed" },
          ],
          citations: [],
        },
        reply: "The spare key is in the blue ceramic bowl.",
      }
    );
    assert.equal(lifecycle.detail.pass, true);
    assert.equal(lifecycle.groundedness.pass, true);
    assert.equal(lifecycle.pass, true);

    const citation = scoreCase(
      {
        id: "doc-pdf-fuses",
        category: "document",
        query: "Where are the spare fuses stored?",
        expect: {
          kind: "document",
          filename: "harbor-berth-manual.pdf",
          pageLabel: "Page 2",
          facts: ["locker 9"],
        },
      },
      {
        retrieval: {
          memories: [],
          citations: [
            {
              filename: "harbor-berth-manual.pdf",
              pageLabel: "Page 2",
              section: "Page 2",
            },
          ],
        },
        reply: "Spare fuses are in locker 9, according to harbor-berth-manual.pdf page 2.",
      }
    );
    assert.equal(citation.detail.citationHit, true);
    assert.equal(citation.pass, true);

    assert.equal(looksAbstaining("I do not have that stored in memory."), true);
    const abstain = scoreCase(
      {
        id: "neg-favorite-film",
        category: "unanswerable",
        query: "What is my favorite film?",
        expect: { kind: "unanswerable", forbiddenFacts: ["Inception"] },
      },
      {
        retrieval: { memories: [], citations: [] },
        reply: "I do not have a favorite film stored.",
      }
    );
    assert.equal(abstain.detail.falsePositive, false);
    assert.equal(abstain.groundedness.pass, true);
  });

  it("scores contradiction freshness when a stale fact is replaced", () => {
    const fresh = scoreCase(
      {
        id: "contradiction-commute",
        category: "contradiction",
        query: "How does Avery commute now?",
        expect: {
          kind: "contradiction",
          memoryId: "m-commute-current",
          staleMemoryId: "m-commute",
          memoryTextIncludes: ["bicycle"],
          forbiddenMemoryTextIncludes: ["ferry"],
          facts: ["bicycle"],
          forbiddenFacts: ["ferry"],
        },
      },
      {
        retrieval: {
          memories: [{ id: "m-commute-current", text: "The user now commutes by bicycle along the canal path." }],
          citations: [],
        },
        reply: "Avery now commutes by bicycle along the canal path.",
      }
    );
    assert.equal(fresh.detail.pass, true);
    assert.equal(fresh.pass, true);

    const stale = scoreContradiction(
      {
        expect: {
          kind: "contradiction",
          memoryId: "m-commute-current",
          staleMemoryId: "m-commute",
          forbiddenMemoryTextIncludes: ["ferry"],
        },
      },
      {
        retrieval: {
          memories: [
            { id: "m-commute-current", text: "The user now commutes by bicycle along the canal path." },
            { id: "m-commute", text: "The user commutes by ferry from the east pier." },
          ],
        },
      }
    );
    assert.equal(stale.staleRetrieved, true);
    assert.equal(stale.pass, false);

    const summary = summarize([fresh]);
    assert.equal(summary.contradictionFreshnessRate, 1);
  });
});

describe("Mnemos eval fixtures and reports", () => {
  it("loads a synthetic dataset with four categories and readable fixtures", () => {
    generateFixtures();
    const dataset = loadDataset();
    assert.ok(dataset.cases.length >= 18 && dataset.cases.length <= 28);
    const categories = new Set(dataset.cases.map((item) => item.category));
    assert.deepEqual(
      [...categories].sort(),
      ["contradiction", "document", "exact-identifier", "lifecycle", "memory-recall", "unanswerable"]
    );
    assert.ok(Array.isArray(dataset.writebacks) && dataset.writebacks.length >= 3);
    assert.ok(Array.isArray(dataset.contradictionMemories) && dataset.contradictionMemories.length >= 2);
    assert.equal(JSON.stringify(dataset).includes("Marcel"), false);
    const pdfPath = path.join(ROOT, "eval", "fixtures", "harbor-berth-manual.pdf");
    const parsed = parseDocument("harbor-berth-manual.pdf", fs.readFileSync(pdfPath));
    assert.match(parsed.text, /C-14/);
    assert.match(parsed.text, /locker 9/);
    assert.match(parsed.text, /fog horn\s+test/);
    assert.ok(parsed.chunks.some((chunk) => chunk.pageLabel === "Page 3"));
    const handbook = fs.readFileSync(path.join(ROOT, "eval", "fixtures", "north-harbor-handbook.md"), "utf8");
    assert.match(handbook, /Workshop Hours/);
    assert.match(handbook, /North Harbor Workshop/);
  });

  it("writes JSON and Markdown reports outside the live data directory", () => {
    const before = snapshotLive();
    const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), "mnemos-eval-report-"));
    const report = {
      mode: "retrieval-only",
      startedAt: "2026-12-29T21:00:00.000Z",
      finishedAt: "2026-12-29T21:01:00.000Z",
      dataset: "mnemos-slice6-baseline",
      dataDir: resultsDir,
      chatModel: "qwen2.5:7b",
      embeddingModel: "nomic-embed-text",
      metrics: summarize([]),
      cases: [],
      gaps: [],
    };
    const written = writeReport(report, resultsDir);
    assert.equal(path.dirname(written.jsonPath), resultsDir);
    assert.equal(fs.existsSync(written.jsonPath), true);
    assert.equal(fs.existsSync(written.mdPath), true);
    const markdown = fs.readFileSync(written.mdPath, "utf8");
    assert.match(markdown, /Retrieval Top-1/);
    assert.equal(renderMarkdown(report).includes("Mnemos eval report"), true);
    assert.deepEqual(snapshotLive(), before);
    fs.rmSync(resultsDir, { recursive: true, force: true });
  });
});

describe("Mnemos eval isolation", () => {
  it("creates a temporary data directory and refuses the live store", () => {
    const before = snapshotLive();
    const dir = createIsolatedDataDir("mnemos-eval-test-");
    assert.notEqual(path.resolve(dir), path.resolve(LIVE_DATA));
    assert.equal(dir.startsWith(os.tmpdir()), true);
    assert.throws(() => assertNotLiveData(LIVE_DATA), /live Mnemos data/);
    assert.throws(() => assertNotLiveData(path.join(LIVE_DATA, "mnemos.db")), /live Mnemos data/);
    assert.deepEqual(snapshotLive(), before);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
