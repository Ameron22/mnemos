"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { openMemoryStore, buildMemoryRecord, encodeEmbedding } = require("../memory-store");
const { openDocumentStore } = require("../document-store");
const { buildGraph, DEFAULT_MIN_SIMILARITY, DEFAULT_NEIGHBOR_CAP } = require("../graph");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  assert.notEqual(path.resolve(dir), path.resolve(LIVE_DATA));
  return dir;
}

function unit(values) {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0)) || 1;
  return values.map((value) => value / norm);
}

function startServer(dataDir, port) {
  assert.notEqual(path.resolve(dataDir), path.resolve(LIVE_DATA));
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      MNEMOS_DATA_DIR: dataDir,
      MNEMOS_PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString("utf8");
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Server did not start.\n" + output));
    }, 30000);
    const check = () => {
      if (output.includes("Mnemos is running at")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", check);
    child.stderr.on("data", check);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("Server exited with " + code + ".\n" + output));
    });
    check();
  });
  return ready.then(() => child);
}

async function stopServer(child) {
  if (!child || child.killed) return;
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 4000);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function insertMemory(store, fields) {
  return store.insertMemory(
    buildMemoryRecord(
      {
        id: fields.id,
        text: fields.text,
        type: fields.type || "factual",
        tags: fields.tags,
        importance: fields.importance || 0.7,
        createdAt: fields.createdAt || "2026-12-01T12:00:00.000Z",
        updatedAt: fields.updatedAt || "2026-12-01T12:00:00.000Z",
        status: fields.status,
        supersededBy: fields.supersededBy,
      },
      fields.vector,
      "nomic-embed-text"
    )
  );
}

describe("Mnemos memory and document graph", { timeout: 60000 }, () => {
  it("returns an empty graph for an empty store over HTTP", async () => {
    const dataDir = makeTempDir("mnemos-graph-empty-");
    const port = await freePort();
    assert.notEqual(port, 3847);
    const child = await startServer(dataDir, port);
    try {
      const response = await fetch("http://127.0.0.1:" + port + "/api/graph");
      const graph = await response.json();
      assert.equal(response.status, 200);
      assert.deepEqual(graph.nodes, []);
      assert.deepEqual(graph.edges, []);
      assert.equal(graph.stats.nodes, 0);
      assert.equal(graph.stats.edges, 0);
      assert.equal(graph.stats.minSimilarity, DEFAULT_MIN_SIMILARITY);
      assert.equal(graph.stats.includeSuperseded, false);
    } finally {
      await stopServer(child);
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("builds memory and document nodes with similarity, doc_link, and superseded edges", () => {
    const dataDir = makeTempDir("mnemos-graph-build-");
    const memoryStore = openMemoryStore(path.join(dataDir, "mnemos.db"));
    const documentStore = openDocumentStore(memoryStore);
    try {
      insertMemory(memoryStore, {
        id: "mem-harbor",
        text: "Avery Quinn keeps a tide log at North Harbor.",
        type: "factual",
        tags: ["harbor", "tide"],
        vector: unit([1, 0.05, 0, 0]),
      });
      insertMemory(memoryStore, {
        id: "mem-prefer",
        text: "Avery Quinn prefers the harbor workshop radio.",
        type: "preference",
        tags: ["harbor", "radio"],
        vector: unit([0.96, 0.12, 0, 0]),
      });
      insertMemory(memoryStore, {
        id: "mem-visit",
        text: "Avery Quinn visited the mill yesterday.",
        type: "episodic",
        tags: ["mill"],
        vector: unit([0, 0, 1, 0]),
      });
      insertMemory(memoryStore, {
        id: "mem-city-old",
        text: "Avery Quinn lives in Millford.",
        type: "factual",
        tags: ["millford"],
        status: "superseded",
        supersededBy: "mem-city-new",
        vector: unit([0, 1, 0, 0]),
      });
      insertMemory(memoryStore, {
        id: "mem-city-new",
        text: "Avery Quinn now lives in Larkspur.",
        type: "factual",
        tags: ["larkspur"],
        vector: unit([0.1, 0.95, 0, 0]),
      });
      documentStore.insertDocument({
        id: "doc-handbook",
        filename: "north-harbor-handbook.md",
        mime: "text/markdown",
        byteSize: 120,
        createdAt: "2026-12-02T12:00:00.000Z",
        updatedAt: "2026-12-02T12:00:00.000Z",
        chunks: [
          {
            heading: "Harbor watch",
            text: "North Harbor tide log and workshop radio checks.",
            embeddingBlob: encodeEmbedding(unit([0.98, 0.08, 0, 0])),
            embeddingDim: 4,
            embeddingModel: "nomic-embed-text",
          },
        ],
      });

      const hidden = buildGraph(memoryStore, documentStore, { includeSuperseded: false });
      assert.equal(hidden.nodes.some((node) => node.id === "mem-city-old"), false);
      assert.equal(hidden.edges.some((edge) => edge.kind === "superseded"), false);
      const memoryNode = hidden.nodes.find((node) => node.id === "mem-harbor");
      assert.equal(memoryNode.kind, "memory");
      assert.equal(memoryNode.type, "factual");
      assert.equal(memoryNode.status, "active");
      assert.ok(Array.isArray(memoryNode.tags));
      assert.equal(typeof memoryNode.base_importance, "number");
      assert.equal(typeof memoryNode.effective_importance, "number");
      assert.equal(typeof memoryNode.recall_count, "number");
      const documentNode = hidden.nodes.find((node) => node.id === "doc-handbook");
      assert.equal(documentNode.kind, "document");
      assert.equal(documentNode.filename, "north-harbor-handbook.md");
      assert.equal(documentNode.chunkCount, 1);
      assert.ok(documentNode.title);
      assert.ok(documentNode.created_at);

      const similarity = hidden.edges.find(
        (edge) =>
          edge.kind === "similarity" &&
          ((edge.source === "mem-harbor" && edge.target === "mem-prefer") ||
            (edge.source === "mem-prefer" && edge.target === "mem-harbor"))
      );
      assert.ok(similarity, "expected a similarity edge between related harbor memories");
      assert.ok(similarity.similarity >= DEFAULT_MIN_SIMILARITY);
      const docLink = hidden.edges.find(
        (edge) => edge.kind === "doc_link" && edge.source === "mem-harbor" && edge.target === "doc-handbook"
      );
      assert.ok(docLink, "expected a document link from the harbor memory");
      assert.ok(docLink.similarity >= DEFAULT_MIN_SIMILARITY);
      assert.equal(
        hidden.edges.some((edge) => edge.kind === "similarity" && (edge.source === "mem-visit" || edge.target === "mem-visit")),
        false
      );

      const shown = buildGraph(memoryStore, documentStore, { includeSuperseded: true });
      assert.equal(shown.nodes.some((node) => node.id === "mem-city-old" && node.status === "superseded"), true);
      const superseded = shown.edges.find((edge) => edge.kind === "superseded");
      assert.ok(superseded);
      assert.equal(superseded.source, "mem-city-old");
      assert.equal(superseded.target, "mem-city-new");
    } finally {
      memoryStore.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("filters edges by minSimilarity and caps neighbors per node", () => {
    const dataDir = makeTempDir("mnemos-graph-cap-");
    const memoryStore = openMemoryStore(path.join(dataDir, "mnemos.db"));
    const documentStore = openDocumentStore(memoryStore);
    try {
      insertMemory(memoryStore, {
        id: "mem-a",
        text: "Harbor lantern checks happen at dawn.",
        vector: unit([1, 0, 0]),
      });
      insertMemory(memoryStore, {
        id: "mem-b",
        text: "Harbor lantern oil is stored below deck.",
        vector: unit([0.6, 0.8, 0]),
      });
      insertMemory(memoryStore, {
        id: "mem-c",
        text: "The mill keeps a separate grain tally.",
        vector: unit([0, 0, 1]),
      });
      const loose = buildGraph(memoryStore, documentStore, { minSimilarity: 0.5 });
      const tight = buildGraph(memoryStore, documentStore, { minSimilarity: 0.7 });
      assert.equal(
        loose.edges.some((edge) => edge.kind === "similarity"),
        true
      );
      assert.equal(
        tight.edges.some((edge) => edge.kind === "similarity"),
        false
      );

      for (let i = 0; i < 8; i += 1) {
        insertMemory(memoryStore, {
          id: "mem-cap-" + i,
          text: "Shared workshop note " + i + " about the same radio check.",
          vector: unit([1, 0.01 * i, 0]),
        });
      }
      const capped = buildGraph(memoryStore, documentStore, { minSimilarity: 0.55 });
      const similarityEdges = capped.edges.filter((edge) => edge.kind === "similarity");
      const degree = new Map();
      for (const edge of similarityEdges) {
        degree.set(edge.source, (degree.get(edge.source) || 0) + 1);
        degree.set(edge.target, (degree.get(edge.target) || 0) + 1);
      }
      for (const count of degree.values()) {
        assert.ok(count <= DEFAULT_NEIGHBOR_CAP, "similarity degree exceeded neighbor cap");
      }
      assert.ok(similarityEdges.length < (8 * 7) / 2);
      assert.equal(capped.stats.neighborCap, DEFAULT_NEIGHBOR_CAP);
    } finally {
      memoryStore.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
