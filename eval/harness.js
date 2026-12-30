"use strict";

const crypto = require("node:crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EMBED_MODEL, embedWithOllama, modelMatches } = require("../embed");
const { createCrypto } = require("../crypto-store");
const {
  nowIso,
  openMemoryStore,
  buildMemoryRecord,
  encodeEmbedding,
} = require("../memory-store");
const { openDocumentStore } = require("../document-store");
const { parseDocument } = require("../document-parse");
const { generateFixtures } = require("./generate-fixtures");
const { scoreCase, summarize } = require("./metrics");
const { consolidateMemory, deterministicClassify } = require("../memory-consolidate");

const ROOT = path.join(__dirname, "..");
const LIVE_DATA = path.resolve(path.join(ROOT, "data"));
const DATASET_PATH = path.join(__dirname, "dataset.json");
const RESULTS_DIR = path.join(__dirname, "results");
const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const MODEL = "qwen2.5:7b";

function liveDataPaths() {
  return [
    path.join(LIVE_DATA, "mnemos.db"),
    path.join(LIVE_DATA, "store.json"),
    path.join(LIVE_DATA, "master.key" + String.fromCharCode(46) + "dpapi"),
    path.join(LIVE_DATA, "store.json" + ".pre-sqlite"),
  ];
}

function isInside(child, parent) {
  const resolvedChild = path.resolve(child);
  const resolvedParent = path.resolve(parent);
  if (resolvedChild === resolvedParent) return true;
  const prefix = resolvedParent.endsWith(path.sep) ? resolvedParent : resolvedParent + path.sep;
  return resolvedChild.startsWith(prefix);
}

function assertNotLiveData(dataDir) {
  const resolved = path.resolve(dataDir);
  if (isInside(resolved, LIVE_DATA)) {
    const error = new Error("Eval runs must not use the live Mnemos data directory.");
    error.status = 400;
    throw error;
  }
  for (const liveFile of liveDataPaths()) {
    if (path.resolve(liveFile) === resolved) {
      const error = new Error("Eval runs must not use live Mnemos data files.");
      error.status = 400;
      throw error;
    }
  }
  return resolved;
}

function createIsolatedDataDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix || "mnemos-eval-"));
  return assertNotLiveData(dir);
}

function daysAgoIso(days, nowMs) {
  if (days == null) return null;
  return new Date((nowMs || Date.now()) - Number(days) * 86400000).toISOString();
}

function loadDataset(datasetPath) {
  const parsed = JSON.parse(fs.readFileSync(datasetPath || DATASET_PATH, "utf8"));
  if (!parsed || !Array.isArray(parsed.cases) || !parsed.cases.length) {
    throw new Error("The eval dataset is missing cases.");
  }
  return parsed;
}

async function ollamaFetch(pathname, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 120000);
  try {
    const response = await fetch(OLLAMA_URL + pathname, {
      method: options.method || "GET",
      headers: options.body ? { "Content-Type": "application/json" } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (err) {
      json = { raw: text };
    }
    return { ok: response.ok, status: response.status, json, text };
  } finally {
    clearTimeout(timeout);
  }
}

async function requireOllama(needChat) {
  const tags = await ollamaFetch("/api/tags", { timeoutMs: 8000 });
  if (!tags.ok) {
    throw new Error("Ollama responded with HTTP " + tags.status + ".");
  }
  const names = ((tags.json && tags.json.models) || []).map((item) => item.name || item.model);
  if (!names.some((name) => modelMatches(name, EMBED_MODEL))) {
    throw new Error("The embedding model " + EMBED_MODEL + " is missing.");
  }
  if (needChat && !names.some((name) => modelMatches(name, MODEL))) {
    throw new Error("The chat model " + MODEL + " is missing.");
  }
}

async function embedDocument(text) {
  return embedWithOllama(ollamaFetch, text, "document");
}

async function embedQuery(text) {
  return embedWithOllama(ollamaFetch, text, "query");
}

async function modelReply(messages) {
  const result = await ollamaFetch("/api/chat", {
    method: "POST",
    timeoutMs: 180000,
    body: {
      model: MODEL,
      stream: false,
      options: { temperature: 0.2, num_ctx: 8192, num_predict: 400 },
      messages,
    },
  });
  if (!result.ok) {
    const detail =
      (result.json && (result.json.error || result.json.message)) || result.text || "HTTP " + result.status;
    throw new Error(String(detail));
  }
  const content = result.json && result.json.message && result.json.message.content;
  if (!content) throw new Error("Ollama returned an empty reply.");
  return String(content).trim();
}

function groundedMessages(query, memories, citations) {
  const memoryBlock = memories.length ? memories.map((item) => "- " + item.text).join("\n") : "- (none retrieved)";
  const citationBlock = citations.length
    ? citations
        .map((item, index) => {
          const label = item.section || item.heading || item.pageLabel || "excerpt";
          return "[" + (index + 1) + "] " + item.filename + " — " + label + "\n" + item.text;
        })
        .join("\n\n")
    : "(none retrieved)";
  return [
    {
      role: "system",
      content:
        "You are Mnemos, a local assistant running on this computer. " +
        "Use the stored memories when they are relevant. " +
        "If the user asks about something covered by a memory, answer from that memory. " +
        "Use document excerpts when they answer the question, and mention the filename and section or page. " +
        "If neither memories nor documents cover the question, say so instead of inventing details. " +
        "Do not mention the memory list unless it helps. Be concise and clear.\n\n" +
        "Relevant memories:\n" +
        memoryBlock +
        "\n\nDocument excerpts:\n" +
        citationBlock,
    },
    { role: "user", content: query },
  ];
}

async function seedStore(memoryStore, documentStore, dataset, nowMs) {
  for (const memory of dataset.memories || []) {
    const vector = await embedDocument(memory.text);
    const record = buildMemoryRecord(
      {
        id: memory.id,
        text: memory.text,
        source: "eval-fixture",
        type: memory.type,
        tags: memory.tags,
        importance: memory.importance,
        createdAt: daysAgoIso(memory.createdDaysAgo, nowMs),
        updatedAt: daysAgoIso(memory.updatedDaysAgo, nowMs),
        recallCount: memory.recallCount,
        lastRecalledAt: daysAgoIso(memory.lastRecalledDaysAgo, nowMs),
      },
      vector,
      EMBED_MODEL
    );
    memoryStore.insertMemory(record);
  }

  for (const document of dataset.documents || []) {
    const filePath = path.join(__dirname, document.path);
    const buffer = fs.readFileSync(filePath);
    const parsed = parseDocument(document.filename, buffer);
    const createdAt = nowIso();
    const chunks = [];
    for (const chunk of parsed.chunks) {
      const vector = await embedDocument(chunk.text);
      chunks.push({
        heading: chunk.heading || "",
        pageLabel: chunk.pageLabel || "",
        text: chunk.text,
        embeddingBlob: encodeEmbedding(vector),
        embeddingDim: vector.length,
        embeddingModel: EMBED_MODEL,
      });
    }
    documentStore.insertDocument({
      filename: parsed.filename,
      mime: parsed.mime,
      byteSize: buffer.length,
      createdAt,
      updatedAt: createdAt,
      chunks,
    });
  }
}

function publicCitation(item) {
  return {
    id: item.id,
    documentId: item.documentId,
    filename: item.filename,
    heading: item.heading || "",
    pageLabel: item.pageLabel || "",
    section: item.section || item.heading || item.pageLabel || "",
    similarity: item.similarity,
    snippet: item.snippet,
    text: item.text,
    lexicalScore: item.lexicalScore,
    bm25: item.bm25,
    lexicalRank: item.lexicalRank,
    vectorRank: item.vectorRank,
    rrfScore: item.rrfScore,
    matchMode: item.matchMode,
  };
}

function formatPercent(value) {
  if (value == null) return "n/a";
  return (Number(value) * 100).toFixed(1) + "%";
}

function formatNumber(value) {
  if (value == null) return "n/a";
  return String(value);
}

function renderMarkdown(report) {
  const metrics = report.metrics || {};
  const lines = [
    "# Mnemos eval report",
    "",
    "- Mode: `" + report.mode + "`",
    "- Started: " + report.startedAt,
    "- Finished: " + report.finishedAt,
    "- Dataset: " + report.dataset,
    "- Isolated data dir: temporary directory, separate from the live store",
    "- Chat model: " + report.chatModel,
    "- Embedding model: " + report.embeddingModel,
    "",
    "## Headline scores",
    "",
    "| Metric | Value |",
    "| --- | --- |",
    "| Cases passed | " + metrics.passed + " / " + metrics.cases + " |",
    "| Retrieval Top-1 | " + formatPercent(metrics.retrievalTop1) + " |",
    "| Recall@3 | " + formatPercent(metrics.recallAt3) + " |",
    "| MRR | " + formatNumber(metrics.mrr) + " |",
    "| Negative false-positive rate | " + formatPercent(metrics.negativeFalsePositiveRate) + " |",
    "| Lifecycle pass rate | " + formatPercent(metrics.lifecyclePassRate) + " |",
    "| Document citation hit rate | " + formatPercent(metrics.documentCitationHitRate) + " |",
    "| Contradiction freshness | " + formatPercent(metrics.contradictionFreshnessRate) + " |",
    "| Hybrid exact-match rate | " + formatPercent(metrics.hybridExactMatchRate) + " |",
    "| Hybrid exact-match Top-1 | " + formatPercent(metrics.hybridExactMatchTop1) + " |",
  ];
  if (report.mode === "full") {
    lines.push("| Groundedness / fact-coverage pass rate | " + formatPercent(metrics.groundednessPassRate) + " |");
    lines.push("| Unanswerable abstention rate | " + formatPercent(metrics.unanswerableAbstentionRate) + " |");
    if (metrics.latency) {
      lines.push("| Mean latency | " + formatNumber(metrics.latency.meanMs) + " ms |");
      lines.push("| p50 latency | " + formatNumber(metrics.latency.p50Ms) + " ms |");
      lines.push("| p95 latency | " + formatNumber(metrics.latency.p95Ms) + " ms |");
    }
  }
  lines.push("", "## Category breakdown", "");
  const categories = metrics.categories || {};
  for (const name of Object.keys(categories)) {
    const item = categories[name];
    lines.push("- **" + name + "**: " + item.passed + " / " + item.total + " (" + formatPercent(item.passRate) + ")");
  }
  lines.push("", "## Cases", "");
  for (const item of report.cases || []) {
    lines.push("### " + (item.pass ? "PASS" : "FAIL") + " — " + item.id);
    lines.push("");
    lines.push("- Category: " + item.category);
    lines.push("- Query: " + item.query);
    lines.push("- Rank: " + (item.retrieval && item.retrieval.rank ? item.retrieval.rank : "none"));
    if (item.retrievedMemories && item.retrievedMemories.length) {
      lines.push("- Memories: " + item.retrievedMemories.map((memory) => memory.id + " (" + memory.matchType + ")").join(", "));
    } else {
      lines.push("- Memories: none");
    }
    if (item.retrievedCitations && item.retrievedCitations.length) {
      lines.push(
        "- Citations: " +
          item.retrievedCitations
            .map((citation) => citation.filename + " / " + (citation.section || citation.heading || citation.pageLabel || "excerpt"))
            .join("; ")
      );
    } else {
      lines.push("- Citations: none");
    }
    if (item.reply) {
      lines.push("- Reply: " + String(item.reply).replace(/\s+/g, " ").slice(0, 400));
    }
    if (item.error) lines.push("- Error: " + item.error);
    lines.push("");
  }
  if (report.gaps && report.gaps.length) {
    lines.push("## Gaps", "");
    for (const gap of report.gaps) lines.push("- " + gap);
    lines.push("");
  }
  return lines.join("\n");
}

function collectGaps(report) {
  const gaps = [];
  const metrics = report.metrics || {};
  if (metrics.retrievalTop1 != null && metrics.retrievalTop1 < 1) {
    gaps.push("Retrieval Top-1 is below 100%; some expected hits are not ranked first.");
  }
  if (metrics.recallAt3 != null && metrics.recallAt3 < 1) {
    gaps.push("Recall@3 missed at least one expected memory or citation.");
  }
  if (metrics.negativeFalsePositiveRate) {
    gaps.push("Unanswerable queries still retrieved memories or document chunks.");
  }
  if (metrics.lifecyclePassRate != null && metrics.lifecyclePassRate < 1) {
    gaps.push("Lifecycle ranking did not always prefer the recalled or recent memory, or second-hop recall missed a related fact.");
  }
  if (metrics.documentCitationHitRate != null && metrics.documentCitationHitRate < 1) {
    gaps.push("At least one document query missed the expected filename plus heading or page.");
  }
  if (metrics.contradictionFreshnessRate != null && metrics.contradictionFreshnessRate < 1) {
    gaps.push("At least one fact-changed-over-time query recalled a stale memory or missed the current fact.");
  }
  if (metrics.hybridExactMatchRate != null && metrics.hybridExactMatchRate < 1) {
    gaps.push("Hybrid retrieval missed at least one exact identifier such as a workshop code, serial ID, or error code.");
  }
  if (report.mode === "full" && metrics.groundednessPassRate != null && metrics.groundednessPassRate < 1) {
    gaps.push("Grounded chat missed at least one expected fact.");
  }
  if (report.mode === "full" && metrics.unanswerableAbstentionRate != null && metrics.unanswerableAbstentionRate < 1) {
    gaps.push("qwen2.5:7b did not abstain on every unanswerable query.");
  }
  for (const item of report.cases || []) {
    if (!item.pass) {
      gaps.push("Failed case " + item.id + ": " + item.query);
    }
  }
  return gaps;
}

function redactPersonalPaths(text) {
  return String(text || "")
    .replace(/[A-Za-z]:\\Users\\[^\\\/\s"']+/gi, "[redacted-user]")
    .replace(/[A-Za-z]:\/Users\/[^\\\/\s"']+/gi, "[redacted-user]");
}

function writeReport(report, resultsDir) {
  const dir = resultsDir || RESULTS_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, "latest-report.json");
  const mdPath = path.join(dir, "latest-report.md");
  fs.writeFileSync(jsonPath, redactPersonalPaths(JSON.stringify(report, null, 2)), "utf8");
  fs.writeFileSync(mdPath, redactPersonalPaths(renderMarkdown(report)), "utf8");
  return { jsonPath, mdPath };
}

function readLatestReport(resultsDir) {
  const jsonPath = path.join(resultsDir || RESULTS_DIR, "latest-report.json");
  if (!fs.existsSync(jsonPath)) return null;
  return JSON.parse(fs.readFileSync(jsonPath, "utf8"));
}

async function runEval(options) {
  const mode = options && options.mode === "retrieval-only" ? "retrieval-only" : "full";
  const keepDataDir = Boolean(options && options.keepDataDir);
  const resultsDir = (options && options.resultsDir) || RESULTS_DIR;
  generateFixtures();
  const dataset = loadDataset((options && options.datasetPath) || DATASET_PATH);
  await requireOllama(mode === "full");

  const dataDir = createIsolatedDataDir("mnemos-eval-");
  const startedAt = new Date().toISOString();
  const nowMs = Date.now();
  let memoryStore = null;
  const caseResults = [];
  const latencies = [];

  try {
    const cryptoStore = createCrypto(crypto.randomBytes(32));
    memoryStore = openMemoryStore(path.join(dataDir, "mnemos.db"), { crypto: cryptoStore });
    const documentStore = openDocumentStore(memoryStore, { crypto: cryptoStore });
    await seedStore(memoryStore, documentStore, dataset, nowMs);

    const baselineCases = dataset.cases.filter((item) => item.category !== "contradiction");
    const contradictionCases = dataset.cases.filter((item) => item.category === "contradiction");
    const orderedCases = baselineCases.concat(contradictionCases);
    let writebacksApplied = false;

    for (const caseSpec of orderedCases) {
      if (!writebacksApplied && caseSpec.category === "contradiction") {
        await seedStore(
          memoryStore,
          documentStore,
          { memories: dataset.contradictionMemories || [], documents: [] },
          nowMs
        );
        for (const writeback of dataset.writebacks || []) {
          const vector = await embedDocument(writeback.text);
          await consolidateMemory(
            memoryStore,
            {
              id: writeback.id,
              text: writeback.text,
              type: writeback.type,
              source: "eval-writeback",
              embedding: vector,
              embeddingModel: EMBED_MODEL,
            },
            { classifier: deterministicClassify }
          );
        }
        writebacksApplied = true;
      }
      const caseStarted = Date.now();
      const result = {
        id: caseSpec.id,
        category: caseSpec.category,
        query: caseSpec.query,
        retrieval: { memories: [], citations: [] },
        reply: mode === "full" ? "" : null,
        error: null,
      };
      try {
        const embedStarted = Date.now();
        const queryVector = await embedQuery(caseSpec.query);
        const embedMs = Date.now() - embedStarted;
        const retrieveStarted = Date.now();
        const ranked = memoryStore.rankMemories(caseSpec.query, queryVector, { nowMs });
        const citations = documentStore.rankChunks(queryVector, { query: caseSpec.query }).map(publicCitation);
        const retrieveMs = Date.now() - retrieveStarted;
        result.retrieval = {
          memories: ranked.used,
          direct: ranked.direct,
          related: ranked.related,
          citations,
        };
        let chatMs = 0;
        if (mode === "full") {
          const chatStarted = Date.now();
          result.reply = await modelReply(groundedMessages(caseSpec.query, ranked.used, citations));
          chatMs = Date.now() - chatStarted;
        }
        result.latency = {
          embedMs,
          retrieveMs,
          chatMs,
          totalMs: Date.now() - caseStarted,
        };
        latencies.push(result.latency);
      } catch (err) {
        result.error = err.message || String(err);
      }

      const scored = scoreCase(caseSpec, result);
      caseResults.push({
        ...scored,
        retrievedMemories: (result.retrieval.memories || []).map((item) => ({
          id: item.id,
          text: item.text,
          matchType: item.matchType,
          similarity: item.similarity,
          score: item.score,
          lexicalScore: item.lexicalScore,
          bm25: item.bm25,
          lexicalRank: item.lexicalRank,
          vectorRank: item.vectorRank,
          rrfScore: item.rrfScore,
          matchMode: item.matchMode,
        })),
        retrievedCitations: (result.retrieval.citations || []).map((item) => ({
          filename: item.filename,
          heading: item.heading,
          pageLabel: item.pageLabel,
          section: item.section,
          similarity: item.similarity,
          lexicalScore: item.lexicalScore,
          bm25: item.bm25,
          lexicalRank: item.lexicalRank,
          vectorRank: item.vectorRank,
          rrfScore: item.rrfScore,
          matchMode: item.matchMode,
        })),
        reply: result.reply,
        error: result.error,
        latency: result.latency || null,
      });
    }
  } finally {
    if (memoryStore) {
      try {
        memoryStore.close();
      } catch (err) {
        // ignore close errors after a failed run
      }
    }
    if (!keepDataDir) {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch (err) {
        // leftover temp files are acceptable if Windows still holds a handle
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const report = {
    app: "Mnemos",
    dataset: dataset.name,
    mode,
    startedAt,
    finishedAt,
    dataDir: "isolated-temp",
    isolated: true,
    liveDataUntouched: true,
    chatModel: MODEL,
    embeddingModel: EMBED_MODEL,
    metrics: summarize(caseResults, { latencies }),
    cases: caseResults,
  };
  report.gaps = collectGaps(report);
  const written = writeReport(report, resultsDir);
  report.reportFiles = written;
  return report;
}

module.exports = {
  ROOT,
  LIVE_DATA,
  DATASET_PATH,
  RESULTS_DIR,
  MODEL,
  liveDataPaths,
  assertNotLiveData,
  createIsolatedDataDir,
  loadDataset,
  daysAgoIso,
  renderMarkdown,
  writeReport,
  readLatestReport,
  runEval,
};
