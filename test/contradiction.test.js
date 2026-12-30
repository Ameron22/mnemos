"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { DatabaseSync } = require("node:sqlite");
const {
  encodeEmbedding,
  openMemoryStore,
  buildMemoryRecord,
} = require("../memory-store");
const { createCrypto } = require("../crypto-store");
const { consolidateMemory, deterministicClassify } = require("../memory-consolidate");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_OLD = "MNEMOS_CONTRADICTION_SECRET_OLD_CITY_LARKSPUR";
const SECRET_NEW = "MNEMOS_CONTRADICTION_SECRET_NEW_CITY_MILLFORD";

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

function seedOldSchema(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      source TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      tags TEXT NOT NULL,
      type TEXT NOT NULL,
      importance REAL NOT NULL,
      embedding BLOB,
      embedding_dim INTEGER,
      embedding_model TEXT,
      recall_count INTEGER NOT NULL DEFAULT 0,
      last_recalled_at TEXT,
      base_importance REAL
    );
  `);
  db.prepare("INSERT INTO meta(key, value) VALUES(?, ?)").run("migrated", "1");
  const embedding = encodeEmbedding(fakeEmbed("The user lives in Larkspur."));
  db.prepare(`
    INSERT INTO memories (
      id, text, source, created_at, updated_at, tags, type, importance, embedding, embedding_dim, embedding_model,
      recall_count, last_recalled_at, base_importance
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "mem-city-old",
    "The user lives in Larkspur.",
    "seed",
    "2026-11-01T12:00:00.000Z",
    "2026-11-01T12:00:00.000Z",
    JSON.stringify(["lives", "larkspur"]),
    "factual",
    0.7,
    embedding,
    8,
    "nomic-embed-text",
    0,
    null,
    0.7
  );
  db.close();
  fs.writeFileSync(
    path.join(dataDir, "store.json"),
    JSON.stringify(
      {
        conversations: [],
        memories: [],
        activeConversationId: null,
        migratedToSqlite: true,
      },
      null,
      2
    ),
    "utf8"
  );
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
      },
      fields.vector || fakeEmbed(fields.text),
      "nomic-embed-text"
    )
  );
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

async function jsonFetch(port, pathname, options) {
  const response = await fetch("http://127.0.0.1:" + port + pathname, options);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (err) {
    json = { raw: text };
  }
  return { response, json, text };
}

describe("Mnemos contradiction store", () => {
  let dataDir;
  let dbPath;
  let store;
  let cryptoStore;

  before(() => {
    dataDir = makeTempDir("mnemos-contradiction-store-");
    dbPath = path.join(dataDir, "mnemos.db");
    seedOldSchema(dataDir);
    cryptoStore = createCrypto(crypto.randomBytes(32));
    store = openMemoryStore(dbPath, { crypto: cryptoStore });
    store.migrateEncryption();
  });

  after(() => {
    if (store) store.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (err) {
      // Isolated temp dir; Windows may keep a short WAL lock after close.
    }
  });

  it("migrates an old schema and defaults existing memories to active", () => {
    const inspect = new DatabaseSync(dbPath);
    const columns = inspect.prepare("PRAGMA table_info(memories)").all().map((column) => column.name);
    inspect.close();
    assert.ok(columns.includes("status"));
    assert.ok(columns.includes("superseded_by"));
    assert.ok(columns.includes("superseded_at"));
    assert.ok(columns.includes("supersede_reason"));

    const memory = store.getPublic("mem-city-old");
    assert.equal(memory.status, "active");
    assert.equal(memory.supersededBy, null);
    assert.equal(store.listPublic().length, 1);
  });

  it("consolidates a near-duplicate into the existing memory", async () => {
    insertMemory(store, {
      id: "mem-drink",
      text: "The user prefers an oat-milk cortado.",
      type: "preference",
      tags: ["prefers", "cortado"],
    });
    const before = store.getPublic("mem-drink");
    const written = await consolidateMemory(
      store,
      {
        text: "The user prefers an oat-milk cortado.",
        source: "reinforce",
        embedding: fakeEmbed("The user prefers an oat-milk cortado."),
        embeddingModel: "nomic-embed-text",
      },
      { classifier: deterministicClassify, now: "2026-12-20T12:00:00.000Z" }
    );
    assert.equal(written.action, "merged");
    assert.equal(written.memories_merged.length, 1);
    assert.equal(written.memory.id, "mem-drink");
    assert.equal(written.memory.updatedAt, "2026-12-20T12:00:00.000Z");
    assert.ok(Date.parse(written.memory.updatedAt) >= Date.parse(before.updatedAt));
    assert.equal(store.listPublic().filter((item) => /cortado/i.test(item.text)).length, 1);
  });

  it("supersedes a contradicted city memory and keeps the reason encrypted", async () => {
    const written = await consolidateMemory(
      store,
      {
        id: "mem-city-new",
        text: "The user lives in Millford.",
        source: "moved",
        embedding: fakeEmbed("The user lives in Millford."),
        embeddingModel: "nomic-embed-text",
      },
      { classifier: deterministicClassify, now: "2026-12-21T12:00:00.000Z" }
    );
    assert.equal(written.action, "superseded");
    assert.equal(written.memories_superseded.length, 1);
    assert.equal(written.memories_superseded[0].id, "mem-city-old");
    assert.equal(written.memory.id, "mem-city-new");
    assert.equal(written.memory.status, "active");

    const previous = store.getPublic("mem-city-old");
    assert.equal(previous.status, "superseded");
    assert.equal(previous.supersededBy, "mem-city-new");
    assert.equal(previous.superseded_by, "mem-city-new");
    assert.equal(previous.supersededAt, "2026-12-21T12:00:00.000Z");
    assert.match(String(previous.supersedeReason || ""), /residence|changed|Millford|Larkspur/i);

    const inspected = store.getPublic("mem-city-new");
    assert.ok(inspected.supersedes.some((item) => item.id === "mem-city-old"));

    const raw = store.listRawRows().find((row) => row.id === "mem-city-old");
    assert.match(String(raw.supersede_reason), /^enc:v1:/);
    store.checkpoint();
    assert.equal(fileContains(dbPath, "The user lives in Larkspur."), false);
  });

  it("returns only active memories from recall by default", () => {
    const ranked = store.recallMemories("Where does the user live?", fakeEmbed("The user lives in Millford."), {
      minSimilarity: 0.1,
    });
    assert.equal(ranked.used.some((item) => item.id === "mem-city-old"), false);
    assert.ok(ranked.used.some((item) => item.id === "mem-city-new"));
    assert.equal(store.listPublic().some((item) => item.id === "mem-city-old"), false);
    assert.equal(store.listPublic({ includeSuperseded: true }).some((item) => item.id === "mem-city-old"), true);
  });

  it("restores a superseded memory to active status", () => {
    const restored = store.restoreMemory("mem-city-old");
    assert.equal(restored.status, "active");
    assert.equal(restored.supersededBy, null);
    assert.equal(store.listPublic().some((item) => item.id === "mem-city-old"), true);
    store.markSuperseded("mem-city-old", "mem-city-new", "Restored fixture for later HTTP checks.", "2026-12-22T12:00:00.000Z");
  });
});

describe("Mnemos contradiction HTTP history", () => {
  let dataDir;
  let port;
  let child;

  before(async () => {
    dataDir = makeTempDir("mnemos-contradiction-http-");
    const dbPath = path.join(dataDir, "mnemos.db");
    fs.mkdirSync(dataDir, { recursive: true });
    const store = openMemoryStore(dbPath);
    insertMemory(store, {
      id: "mem-http-old",
      text: SECRET_OLD,
      tags: ["lives", "larkspur"],
    });
    insertMemory(store, {
      id: "mem-http-new",
      text: SECRET_NEW,
      tags: ["lives", "millford"],
    });
    store.markSuperseded("mem-http-old", "mem-http-new", "City updated to Millford.", "2026-12-21T12:00:00.000Z");
    store.close();
    fs.writeFileSync(
      path.join(dataDir, "store.json"),
      JSON.stringify({ conversations: [], memories: [], activeConversationId: null, migratedToSqlite: true }, null, 2),
      "utf8"
    );
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("lists superseded history, exposes the chain, and restores a memory", async () => {
    const active = await jsonFetch(port, "/api/memories");
    assert.equal(active.response.status, 200);
    assert.equal(active.json.memories.some((item) => item.id === "mem-http-old"), false);
    assert.equal(active.json.memories.some((item) => item.id === "mem-http-new"), true);

    const history = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    assert.equal(history.response.status, 200);
    const oldMemory = history.json.memories.find((item) => item.id === "mem-http-old");
    assert.ok(oldMemory);
    assert.equal(oldMemory.status, "superseded");
    assert.equal(oldMemory.supersededBy, "mem-http-new");

    const inspectedNew = await jsonFetch(port, "/api/memories/mem-http-new");
    assert.equal(inspectedNew.response.status, 200);
    assert.ok(inspectedNew.json.memory.supersedes.some((item) => item.id === "mem-http-old"));

    const inspectedOld = await jsonFetch(port, "/api/memories/mem-http-old");
    assert.equal(inspectedOld.json.memory.superseded_by, "mem-http-new");

    const restored = await jsonFetch(port, "/api/memories/mem-http-old/restore", { method: "POST" });
    assert.equal(restored.response.status, 200);
    assert.equal(restored.json.memory.status, "active");

    const after = await jsonFetch(port, "/api/memories");
    assert.equal(after.json.memories.some((item) => item.id === "mem-http-old"), true);

    const html = await fetch("http://127.0.0.1:" + port + "/");
    const page = await html.text();
    assert.match(page, /id="showHistoryToggle"/);
    assert.match(page, /Show history \/ superseded/);
    assert.match(page, /id="settingsBtn"/);
    assert.match(page, /Settings &amp; Privacy/);
  });
});
