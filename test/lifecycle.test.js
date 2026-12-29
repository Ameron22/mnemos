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
  IMPORTANCE_FLOOR,
  encodeEmbedding,
  openMemoryStore,
  buildMemoryRecord,
  boostedImportance,
  effectiveImportance,
} = require("../memory-store");
const { createCrypto } = require("../crypto-store");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_MEMORY = "MNEMOS_LIFECYCLE_SECRET_MEMORY_ONYX_PINE";
const SECRET_CHAT = "MNEMOS_LIFECYCLE_SECRET_CHAT_AMBER_FIELD";
const SECRET_TAG = "lifecycletagsecret";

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

function seedOldSchema(dataDir, memoryText, chatText, tag) {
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
      embedding_model TEXT
    );
  `);
  db.prepare("INSERT INTO meta(key, value) VALUES(?, ?)").run("migrated", "1");
  const embedding = encodeEmbedding([0, 0, 0, 1]);
  db.prepare(`
    INSERT INTO memories (
      id, text, source, created_at, updated_at, tags, type, importance, embedding, embedding_dim, embedding_model
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "mem-life-1",
    memoryText,
    chatText,
    "2026-12-01T12:00:00.000Z",
    "2026-12-01T12:00:00.000Z",
    JSON.stringify([tag, "lifecycle"]),
    "factual",
    0.7,
    embedding,
    4,
    "nomic-embed-text"
  );
  db.close();

  const store = {
    conversations: [
      {
        id: "conv-life-1",
        title: chatText,
        createdAt: "2026-12-01T12:00:00.000Z",
        updatedAt: "2026-12-01T12:00:00.000Z",
        messages: [
          {
            id: "msg-life-1",
            role: "user",
            content: chatText,
            createdAt: "2026-12-01T12:00:00.000Z",
          },
        ],
      },
    ],
    memories: [],
    activeConversationId: "conv-life-1",
    migratedToSqlite: true,
  };
  fs.writeFileSync(path.join(dataDir, "store.json"), JSON.stringify(store, null, 2), "utf8");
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

function insertTestMemory(store, fields) {
  const record = buildMemoryRecord(
    {
      id: fields.id,
      text: fields.text,
      type: fields.type,
      tags: fields.tags,
      importance: fields.importance,
      createdAt: fields.createdAt,
      updatedAt: fields.updatedAt,
      lastRecalledAt: fields.lastRecalledAt,
      recallCount: fields.recallCount,
    },
    fields.vector,
    "nomic-embed-text"
  );
  return store.insertMemory(record);
}

describe("Mnemos lifecycle store", () => {
  let dataDir;
  let dbPath;
  let store;
  let cryptoStore;

  before(() => {
    dataDir = makeTempDir("mnemos-lifecycle-store-");
    dbPath = path.join(dataDir, "mnemos.db");
    seedOldSchema(dataDir, SECRET_MEMORY, SECRET_CHAT, SECRET_TAG);
    cryptoStore = createCrypto(crypto.randomBytes(32));
    store = openMemoryStore(dbPath, { crypto: cryptoStore });
    store.migrateEncryption();
  });

  after(() => {
    if (store) store.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (err) {
      // Windows can keep a short WAL lock after close; the temp dir is isolated either way.
    }
  });

  it("migrates an old schema and keeps encrypted memories readable", () => {
    const inspect = new DatabaseSync(dbPath);
    const columns = inspect.prepare("PRAGMA table_info(memories)").all().map((column) => column.name);
    inspect.close();
    assert.ok(columns.includes("recall_count"));
    assert.ok(columns.includes("last_recalled_at"));
    assert.ok(columns.includes("base_importance"));

    const raw = store.listRawRows();
    assert.equal(raw.length, 1);
    assert.match(String(raw[0].text), /^enc:v1:/);
    assert.equal(fileContains(dbPath, SECRET_MEMORY), false);

    const memory = store.getPublic("mem-life-1");
    assert.equal(memory.text, SECRET_MEMORY);
    assert.equal(memory.importance, 0.7);
    assert.equal(memory.baseImportance, 0.7);
    assert.equal(memory.recallCount, 0);
    assert.equal(memory.lastRecalledAt, null);
    assert.ok(memory.effectiveImportance > IMPORTANCE_FLOOR);
    assert.equal(store.encryptionStatus().atRest, true);
  });

  it("boosts recalled memories with diminishing returns and a 1.0 cap", () => {
    insertTestMemory(store, {
      id: "mem-boost",
      text: "The user practices guitar after dinner.",
      type: "preference",
      tags: ["guitar", "practice"],
      importance: 0.6,
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:00:00.000Z",
      vector: [0.2, 0.8, 0.1, 0.05],
    });

    const first = store.recordRecalls(["mem-boost"], "2026-12-29T12:00:00.000Z")[0];
    assert.equal(first.recallCount, 1);
    assert.equal(first.lastRecalledAt, "2026-12-29T12:00:00.000Z");
    assert.ok(first.effectiveImportance > first.baseImportance);
    assert.equal(first.lifecycle, "boosted");

    const firstBoost = boostedImportance(0.6, 1);
    const secondBoost = boostedImportance(0.6, 2);
    const tenthBoost = boostedImportance(0.6, 10);
    assert.ok(secondBoost - firstBoost < firstBoost - 0.6);
    assert.ok(tenthBoost <= 1);
    assert.ok(boostedImportance(0.98, 40) <= 1);
    assert.ok(boostedImportance(0.98, 40) > 0.98);

    let latest = first;
    for (let i = 0; i < 12; i += 1) {
      latest = store.recordRecalls(["mem-boost"], "2026-12-29T12:00:00.000Z")[0];
    }
    assert.ok(latest.recallCount >= 13);
    assert.ok(latest.effectiveImportance <= 1);
    assert.ok(latest.effectiveImportance > first.effectiveImportance);
  });

  it("decays unused episodic memories faster than factual or preference memories", () => {
    const nowMs = Date.parse("2026-12-29T12:00:00.000Z");
    const old = "2026-11-29T12:00:00.000Z";
    const episodic = {
      type: "episodic",
      importance: 0.7,
      base_importance: 0.7,
      recall_count: 0,
      updated_at: old,
      created_at: old,
    };
    const factual = { ...episodic, type: "factual" };
    const preference = { ...episodic, type: "preference" };
    const episodicEffective = effectiveImportance(episodic, nowMs);
    const factualEffective = effectiveImportance(factual, nowMs);
    const preferenceEffective = effectiveImportance(preference, nowMs);

    assert.ok(episodicEffective < factualEffective);
    assert.ok(factualEffective < preferenceEffective);
    assert.ok(episodicEffective >= IMPORTANCE_FLOOR);
    assert.ok(factualEffective >= IMPORTANCE_FLOOR);
    assert.equal(store.count() >= 1, true);
  });

  it("lets a manual importance edit replace base importance cleanly", () => {
    const before = store.getPublic("mem-boost");
    const updated = store.updateRow("mem-boost", {
      text: before.text,
      source: before.source,
      updatedAt: "2026-12-29T13:00:00.000Z",
      tags: before.tags,
      type: before.type,
      importance: 0.41,
      baseImportance: 0.41,
      recallCount: before.recallCount,
      lastRecalledAt: before.lastRecalledAt,
      embeddingBlob: encodeEmbedding([0.2, 0.8, 0.1, 0.05]),
      embeddingDim: 4,
      embeddingModel: "nomic-embed-text",
    });
    assert.equal(updated.baseImportance, 0.41);
    assert.equal(updated.importance, 0.41);
    assert.equal(updated.recallCount, before.recallCount);
  });

  it("surfaces related second-hop memories beside direct semantic hits", () => {
    insertTestMemory(store, {
      id: "mem-direct",
      text: "The user owns a cedar guitar.",
      type: "factual",
      tags: ["guitar", "cedar"],
      importance: 0.7,
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:00:00.000Z",
      vector: [1, 0, 0, 0],
    });
    insertTestMemory(store, {
      id: "mem-related",
      text: "The user keeps spare guitar strings in the desk drawer.",
      type: "factual",
      tags: ["guitar", "strings"],
      importance: 0.66,
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:00:00.000Z",
      vector: [0.86, 0.5, 0, 0],
    });
    insertTestMemory(store, {
      id: "mem-unrelated",
      text: "The user files taxes in April.",
      type: "factual",
      tags: ["taxes", "april"],
      importance: 0.66,
      createdAt: "2026-12-29T10:00:00.000Z",
      updatedAt: "2026-12-29T10:00:00.000Z",
      vector: [0, 0, 1, 0],
    });

    const ranked = store.rankMemories("cedar guitar", [1, 0, 0, 0], {
      nowMs: Date.parse("2026-12-29T12:00:00.000Z"),
    });
    assert.ok(ranked.direct.some((item) => item.id === "mem-direct" && item.matchType === "direct"));
    assert.ok(ranked.related.some((item) => item.id === "mem-related" && item.matchType === "related"));
    assert.equal(ranked.related.some((item) => item.id === "mem-unrelated"), false);
    assert.ok(ranked.related.length <= 2);
    const related = ranked.used.find((item) => item.id === "mem-related");
    assert.equal(related.matchType, "related");
    assert.equal(related.relatedTo, "mem-direct");
    assert.ok(related.effectiveImportance != null);
    assert.ok(ranked.direct[0].similarity != null);
    assert.ok(ranked.direct[0].recency != null);
  });
});

describe("Mnemos lifecycle HTTP export", () => {
  let dataDir;
  let port;
  let child;

  before(async () => {
    dataDir = makeTempDir("mnemos-lifecycle-http-");
    seedOldSchema(dataDir, SECRET_MEMORY, SECRET_CHAT, SECRET_TAG);
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("keeps encryption and exports lifecycle metadata", async () => {
    const memories = await jsonFetch(port, "/api/memories");
    assert.equal(memories.response.status, 200);
    assert.equal(memories.json.memories.length, 1);
    assert.equal(memories.json.memories[0].text, SECRET_MEMORY);
    assert.equal(memories.json.memories[0].recallCount, 0);
    assert.equal(memories.json.memories[0].baseImportance, 0.7);
    assert.ok(memories.json.memories[0].effectiveImportance != null);
    assert.ok(Array.isArray(memories.json.memories[0].related));

    const health = await jsonFetch(port, "/api/health");
    assert.equal(health.json.encryption.atRest, true);

    const exported = await jsonFetch(port, "/api/export");
    assert.equal(exported.response.status, 200);
    assert.equal(exported.json.memories[0].text, SECRET_MEMORY);
    assert.equal(exported.json.memories[0].importance, 0.7);
    assert.equal(exported.json.memories[0].baseImportance, 0.7);
    assert.equal(exported.json.memories[0].recallCount, 0);
    assert.equal(exported.json.memories[0].lastRecalledAt, null);
    assert.ok(exported.json.memories[0].effectiveImportance != null);
    assert.ok(exported.json.memories[0].lifecycle);
    assert.equal(JSON.stringify(exported.json).includes("enc:v1:"), false);

    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const row = db.prepare("SELECT text, recall_count, base_importance FROM memories").get();
    db.close();
    assert.match(String(row.text), /^enc:v1:/);
    assert.equal(Number(row.recall_count), 0);
    assert.equal(Number(row.base_importance), 0.7);
    assert.equal(fileContains(path.join(dataDir, "mnemos.db"), SECRET_MEMORY), false);
  });
});
