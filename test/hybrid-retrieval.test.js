"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const {
  openMemoryStore,
  buildMemoryRecord,
  encodeEmbedding,
  cosineSimilarity,
} = require("../memory-store");
const { openDocumentStore } = require("../document-store");
const { createCrypto } = require("../crypto-store");
const { sanitizeFtsQuery, extractIdentifiers, isStrongLexicalHit } = require("../lexical-index");

const ROOT = path.join(__dirname, "..");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_CODE = "NH-742B";
const SECRET_ERROR = "ERR-409";
const SECRET_TEXT = "MNEMOS_HYBRID_SECRET_PLAINTEXT_ZEPHYR";

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  assert.notEqual(path.resolve(dir), path.resolve(LIVE_DATA));
  assert.equal(path.resolve(dir).startsWith(path.resolve(LIVE_DATA)), false);
  return dir;
}

function fileContains(filePath, needle) {
  if (!fs.existsSync(filePath)) return false;
  return fs.readFileSync(filePath).includes(Buffer.from(needle, "utf8"));
}

function fakeEmbed(text) {
  const vector = [0, 0, 0, 0, 0, 0, 0, 0];
  const tokens = String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const token of tokens) {
    let hash = 0;
    for (let i = 0; i < token.length; i += 1) hash = (hash * 31 + token.charCodeAt(i)) >>> 0;
    vector[hash % vector.length] += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

function insertMemory(store, fields) {
  return store.insertMemory(
    buildMemoryRecord(
      {
        id: fields.id,
        text: fields.text,
        type: fields.type || "factual",
        tags: fields.tags || [],
        importance: fields.importance == null ? 0.66 : fields.importance,
        createdAt: fields.createdAt || "2026-12-20T12:00:00.000Z",
        updatedAt: fields.updatedAt || "2026-12-20T12:00:00.000Z",
        status: fields.status || "active",
      },
      fields.vector || fakeEmbed(fields.text),
      "nomic-embed-text"
    )
  );
}

function sqliteHasFts(dbPath) {
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare("SELECT name, sql FROM sqlite_master").all();
  db.close();
  return rows.some((row) => /fts5|memories_fts|chunks_fts/i.test(String(row.name) + " " + String(row.sql || "")));
}

describe("Mnemos hybrid retrieval", () => {
  let dataDir;
  let dbPath;
  let store;
  let documents;
  let cryptoStore;

  before(() => {
    dataDir = makeTempDir("mnemos-hybrid-");
    dbPath = path.join(dataDir, "mnemos.db");
    cryptoStore = createCrypto(crypto.randomBytes(32));
    store = openMemoryStore(dbPath, { crypto: cryptoStore });
    documents = openDocumentStore(store, { crypto: cryptoStore });
  });

  after(() => {
    if (store) store.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (err) {
      // Isolated temp dir; Windows may keep a short WAL lock after close.
    }
  });

  it("keeps the FTS5 index in :memory: and syncs add, edit, supersede, restore, delete, and wipe", () => {
    assert.equal(store.lexicalIndex.path, ":memory:");
    insertMemory(store, {
      id: "mem-code",
      text: "The user's workshop access code is " + SECRET_CODE + ".",
      tags: ["workshop", "code"],
    });
    insertMemory(store, {
      id: "mem-city",
      text: "The user lives in Larkspur.",
      tags: ["larkspur"],
    });
    assert.equal(store.lexicalIndex.memoryCount(), 2);
    assert.ok(store.lexicalIndex.searchMemories(SECRET_CODE).some((hit) => hit.id === "mem-code"));

    store.updateRow("mem-city", {
      text: "The user lives in Millford.",
      source: "edit",
      updatedAt: "2026-12-21T12:00:00.000Z",
      tags: ["millford"],
      type: "factual",
      importance: 0.7,
      embeddingBlob: encodeEmbedding(fakeEmbed("The user lives in Millford.")),
      embeddingDim: 8,
      embeddingModel: "nomic-embed-text",
    });
    const millfordHits = store.lexicalIndex.searchMemories("Millford");
    assert.ok(millfordHits.some((hit) => hit.id === "mem-city"));
    assert.equal(store.lexicalIndex.searchMemories("Larkspur").some((hit) => hit.id === "mem-city"), false);

    store.markSuperseded("mem-code", "mem-city", "Replaced for the sync test.", "2026-12-22T12:00:00.000Z");
    assert.equal(store.lexicalIndex.searchMemories(SECRET_CODE).some((hit) => hit.id === "mem-code"), false);
    assert.equal(store.lexicalIndex.activeMemoryIds().includes("mem-code"), false);

    store.restoreMemory("mem-code");
    assert.ok(store.lexicalIndex.searchMemories(SECRET_CODE).some((hit) => hit.id === "mem-code"));

    store.deleteMemory("mem-city");
    assert.equal(store.lexicalIndex.searchMemories("Millford").some((hit) => hit.id === "mem-city"), false);

    const stored = documents.insertDocument({
      filename: "bench-notes.md",
      mime: "text/markdown",
      byteSize: 48,
      createdAt: "2026-12-22T12:00:00.000Z",
      chunks: [
        {
          heading: "Faults",
          pageLabel: "",
          text: "Bench fault " + SECRET_ERROR + " means the spindle interlock is open.",
          embeddingBlob: encodeEmbedding(fakeEmbed("Bench fault " + SECRET_ERROR)),
          embeddingDim: 8,
          embeddingModel: "nomic-embed-text",
        },
      ],
    });
    assert.equal(store.lexicalIndex.chunkCount(), 1);
    assert.ok(store.lexicalIndex.searchChunks(SECRET_ERROR).length >= 1);

    documents.deleteDocument(stored.id);
    assert.equal(store.lexicalIndex.chunkCount(), 0);

    documents.insertDocument({
      filename: "wipe-notes.md",
      mime: "text/markdown",
      byteSize: 24,
      createdAt: "2026-12-22T12:00:00.000Z",
      chunks: [
        {
          heading: "Wipe",
          text: SECRET_TEXT,
          embeddingBlob: encodeEmbedding(fakeEmbed(SECRET_TEXT)),
          embeddingDim: 8,
          embeddingModel: "nomic-embed-text",
        },
      ],
    });
    documents.clearAll();
    store.clearAll();
    assert.equal(store.lexicalIndex.memoryCount(), 0);
    assert.equal(store.lexicalIndex.chunkCount(), 0);
    assert.equal(store.count(), 0);
  });

  it("escapes FTS5 queries with error codes, hyphens, colons, paths, and quotes", () => {
    const queries = [
      "ERR-409",
      "NH-742B",
      "code:ERR-409",
      'lookup "NH-742B"',
      "C:\\workshop\\NH-742B.txt",
      "path:C:/tmp/ERR-409",
      "foo:bar AND baz",
      "NEAR(error code)",
    ];
    for (const query of queries) {
      const match = sanitizeFtsQuery(query);
      assert.ok(match, "expected a sanitized MATCH string for " + query);
      assert.doesNotThrow(() => store.lexicalIndex.searchMemories(query));
      assert.doesNotThrow(() => store.lexicalIndex.searchChunks(query));
    }
    assert.equal(sanitizeFtsQuery("what is my"), null);
    assert.ok(extractIdentifiers("What happened with error ERR-409?").includes("err-409"));
    insertMemory(store, {
      id: "mem-escaped",
      text: "The last bench error code was " + SECRET_ERROR + ".",
      tags: ["error"],
    });
    const ranked = store.rankMemories("What happened with error ERR-409?", fakeEmbed("What happened with error ERR-409?"));
    assert.ok(ranked.used.some((item) => item.id === "mem-escaped"));
    const quoted = store.lexicalIndex.searchMemories('lookup "NH-742B" path:C:\\tmp');
    assert.ok(Array.isArray(quoted));
    store.deleteMemory("mem-escaped");
  });

  it("writes no plaintext FTS tables or secret strings into mnemos.db", () => {
    insertMemory(store, {
      id: "mem-secret",
      text: SECRET_TEXT + " workshop access code " + SECRET_CODE + ".",
      tags: ["secret"],
    });
    store.checkpoint();
    assert.equal(sqliteHasFts(dbPath), false);
    assert.equal(fileContains(dbPath, SECRET_TEXT), false);
    assert.equal(fileContains(dbPath, SECRET_CODE), false);
    const raw = store.listRawRows().find((row) => row.id === "mem-secret");
    assert.match(String(raw.text), /^enc:v1:/);
    const ranked = store.rankMemories("workshop access code " + SECRET_CODE, fakeEmbed(SECRET_CODE));
    assert.ok(ranked.used.some((item) => item.id === "mem-secret"));
    store.deleteMemory("mem-secret");
  });

  it("lifts an exact identifier above a closer pure-vector decoy", () => {
    insertMemory(store, {
      id: "mem-decoy",
      text: "The user works at North Harbor Workshop on hull inspections.",
      tags: ["workshop", "harbor"],
      vector: [0.99, 0.1, 0, 0, 0, 0, 0, 0],
    });
    insertMemory(store, {
      id: "mem-lift",
      text: "The user's workshop access code is " + SECRET_CODE + ".",
      tags: ["code"],
      vector: [0.72, 0.69, 0, 0, 0, 0, 0, 0],
    });
    insertMemory(store, {
      id: "mem-other",
      text: "The user prefers an oat-milk cortado.",
      tags: ["cortado"],
      vector: [0, 0, 1, 0, 0, 0, 0, 0],
    });

    const query = "What is workshop access code " + SECRET_CODE + "?";
    const queryVector = [1, 0, 0, 0, 0, 0, 0, 0];
    const decoySim = cosineSimilarity(queryVector, [0.99, 0.1, 0, 0, 0, 0, 0, 0]);
    const liftSim = cosineSimilarity(queryVector, [0.72, 0.69, 0, 0, 0, 0, 0, 0]);
    assert.ok(decoySim > liftSim);

    const ranked = store.rankMemories(query, queryVector, { minSimilarity: 0.2 });
    assert.equal(ranked.direct[0].id, "mem-lift");
    assert.ok(ranked.direct[0].lexicalRank >= 1);
    assert.ok(ranked.direct[0].rrfScore > 0);
    assert.ok(["hybrid", "lexical"].includes(ranked.direct[0].matchMode));
    assert.ok(ranked.direct[0].vectorRank > 1);

    store.deleteMemory("mem-decoy");
    store.deleteMemory("mem-lift");
    store.deleteMemory("mem-other");
  });

  it("keeps negative unrelated queries from retrieving memories or documents", () => {
    insertMemory(store, {
      id: "mem-name",
      text: "The user's name is Avery Quinn.",
      tags: ["name"],
      vector: [0.2, 0.9, 0, 0, 0, 0, 0, 0],
    });
    insertMemory(store, {
      id: "mem-work",
      text: "The user works at North Harbor Workshop.",
      tags: ["workshop"],
      vector: [0.1, 0.2, 0.9, 0, 0, 0, 0, 0],
    });
    documents.insertDocument({
      filename: "handbook.md",
      mime: "text/markdown",
      byteSize: 40,
      createdAt: "2026-12-22T12:00:00.000Z",
      chunks: [
        {
          heading: "Workshop Hours",
          text: "The North Harbor Workshop is open Tuesday through Saturday.",
          embeddingBlob: encodeEmbedding([0, 0, 0, 1, 0, 0, 0, 0]),
          embeddingDim: 8,
          embeddingModel: "nomic-embed-text",
        },
      ],
    });

    const negatives = [
      "What is my blood type?",
      "What is my favorite film?",
      "When is my sister's birthday?",
      "What is the capital of France?",
      "what is my",
    ];
    for (const query of negatives) {
      assert.equal(isStrongLexicalHit(query, "The user's name is Avery Quinn."), false);
      const ranked = store.rankMemories(query, [0, 0, 0, 0, 0, 0, 0, 1]);
      assert.equal(ranked.used.length, 0, "memory false positive for " + query);
      const citations = documents.rankChunks([0, 0, 0, 0, 0, 0, 0, 1], { query });
      assert.equal(citations.length, 0, "document false positive for " + query);
    }

    store.deleteMemory("mem-name");
    store.deleteMemory("mem-work");
    documents.clearAll();
  });
});
