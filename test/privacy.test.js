"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { DatabaseSync } = require("node:sqlite");
const { encodeEmbedding } = require("../memory-store");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_MEMORY = "MNEMOS_TEST_SECRET_MEMORY_ZEBRA_QUARTZ";
const SECRET_CHAT = "MNEMOS_TEST_SECRET_CHAT_LANTERN_ORBIT";
const SECRET_TAG = "zebratagsecret";
const WIPE_MEMORY = "MNEMOS_TEST_WIPE_MEMORY_COBALT_RIVER";
const WIPE_CHAT = "MNEMOS_TEST_WIPE_CHAT_MAPLE_STONE";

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

function assertNoPlaintext(dataDir, needles) {
  const files = ["mnemos.db", "mnemos.db-wal", "mnemos.db-shm", "store.json"];
  for (const name of files) {
    const filePath = path.join(dataDir, name);
    for (const needle of needles) {
      assert.equal(
        fileContains(filePath, needle),
        false,
        name + " still contains plaintext " + needle
      );
    }
  }
}

function seedPlaintext(dataDir, memoryText, chatText, tag) {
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
  const embedding = encodeEmbedding([0.11, 0.22, 0.33, 0.44]);
  db.prepare(`
    INSERT INTO memories (
      id, text, source, created_at, updated_at, tags, type, importance, embedding, embedding_dim, embedding_model
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "mem-test-1",
    memoryText,
    chatText,
    "2026-12-29T12:00:00.000Z",
    "2026-12-29T12:00:00.000Z",
    JSON.stringify([tag, "privacy"]),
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
        id: "conv-test-1",
        title: chatText,
        createdAt: "2026-12-29T12:00:00.000Z",
        updatedAt: "2026-12-29T12:00:00.000Z",
        messages: [
          {
            id: "msg-test-1",
            role: "user",
            content: chatText,
            createdAt: "2026-12-29T12:00:00.000Z",
          },
        ],
      },
    ],
    memories: [],
    activeConversationId: "conv-test-1",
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

describe("Mnemos privacy controls", () => {
  let dataDir;
  let port;
  let child;

  before(async () => {
    dataDir = makeTempDir("mnemos-privacy-");
    seedPlaintext(dataDir, SECRET_MEMORY, SECRET_CHAT, SECRET_TAG);
    assert.equal(fileContains(path.join(dataDir, "mnemos.db"), SECRET_MEMORY), true);
    assert.equal(fileContains(path.join(dataDir, "store.json"), SECRET_CHAT), true);
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("migrates plaintext rows and chats to encrypted storage", async () => {
    const memories = await jsonFetch(port, "/api/memories");
    assert.equal(memories.response.status, 200);
    assert.equal(memories.json.memories.length, 1);
    assert.equal(memories.json.memories[0].text, SECRET_MEMORY);
    assert.ok(Array.isArray(memories.json.memories[0].tags));
    assert.ok(memories.json.memories[0].tags.length > 0);
    assert.ok(memories.json.memories[0].tags.every((tag) => typeof tag === "string" && !tag.startsWith("enc:v1:")));

    const state = await jsonFetch(port, "/api/state");
    assert.equal(state.response.status, 200);
    assert.equal(state.json.messages[0].content, SECRET_CHAT);

    const health = await jsonFetch(port, "/api/health");
    assert.equal(health.response.status, 200);
    assert.equal(health.json.encryption.algorithm, "AES-256-GCM");
    assert.equal(health.json.encryption.keyProtection, "Windows DPAPI CurrentUser");
    assert.equal(health.json.encryption.atRest, true);
    assert.equal(fs.existsSync(path.join(dataDir, "master.key" + String.fromCharCode(46) + "dpapi")), true);
    const keyBytes = fs.readFileSync(path.join(dataDir, "master.key" + String.fromCharCode(46) + "dpapi"));
    assert.equal(keyBytes.includes(Buffer.from(SECRET_MEMORY)), false);
    assert.notEqual(keyBytes.length, 32);
  });

  it("keeps plaintext memory and chat strings out of raw storage files", () => {
    assertNoPlaintext(dataDir, [SECRET_MEMORY, SECRET_CHAT, SECRET_TAG]);
    const storeRaw = fs.readFileSync(path.join(dataDir, "store.json"), "utf8");
    assert.match(storeRaw, /enc:v1:/);
    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const row = db.prepare("SELECT text, tags, embedding FROM memories").get();
    db.close();
    assert.match(String(row.text), /^enc:v1:/);
    assert.match(String(row.tags), /^enc:v1:/);
    assert.equal(Buffer.from(row.embedding).subarray(0, 8).toString("utf8"), "MNEMGCM1");
  });

  it("exports complete decrypted JSON", async () => {
    const exported = await jsonFetch(port, "/api/export");
    assert.equal(exported.response.status, 200);
    const disposition = exported.response.headers.get("content-disposition") || "";
    assert.match(disposition, /mnemos-export-\d{4}-\d{2}-\d{2}\.json/);
    assert.equal(exported.json.memories.length, 1);
    assert.equal(exported.json.memories[0].text, SECRET_MEMORY);
    assert.equal(exported.json.memories[0].type, "factual");
    assert.ok(Array.isArray(exported.json.memories[0].tags));
    assert.ok(exported.json.memories[0].tags.length > 0);
    assert.equal(exported.json.memories[0].importance, 0.7);
    assert.ok(exported.json.memories[0].createdAt);
    assert.ok(exported.json.memories[0].updatedAt);
    assert.equal(exported.json.memories[0].embedding.stored, true);
    assert.equal(exported.json.memories[0].embedding.dimensions, 4);
    assert.equal(exported.json.memories[0].embedding.model, "nomic-embed-text");
    assert.equal(exported.json.memories[0].vector, undefined);
    assert.equal(exported.json.conversations.length, 1);
    assert.equal(exported.json.conversations[0].messages[0].content, SECRET_CHAT);
    assert.equal(JSON.stringify(exported.json).includes("[" + "0.11"), false);
  });
});

describe("Mnemos wipe", () => {
  let dataDir;
  let port;
  let child;

  before(async () => {
    dataDir = makeTempDir("mnemos-wipe-");
    seedPlaintext(dataDir, WIPE_MEMORY, WIPE_CHAT, "wipe-tag");
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("rejects unconfirmed wipe calls", async () => {
    const missing = await jsonFetch(port, "/api/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missing.response.status, 400);

    const wrong = await jsonFetch(port, "/api/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "please" }),
    });
    assert.equal(wrong.response.status, 400);

    const memories = await jsonFetch(port, "/api/memories");
    assert.equal(memories.json.memories.length, 1);
    assert.equal(memories.json.memories[0].text, WIPE_MEMORY);
  });

  it("wipes memories and conversations and vacuums sqlite", async () => {
    const wiped = await jsonFetch(port, "/api/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "WIPE" }),
    });
    assert.equal(wiped.response.status, 200);
    assert.equal(wiped.json.wiped, true);
    assert.equal(wiped.json.vacuumed, true);

    const memories = await jsonFetch(port, "/api/memories");
    assert.equal(memories.json.memories.length, 0);

    const exported = await jsonFetch(port, "/api/export");
    assert.equal(exported.json.memories.length, 0);
    assert.equal(exported.json.conversations.length, 0);

    await stopServer(child);
    child = null;

    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const count = db.prepare("SELECT COUNT(*) AS n FROM memories").get();
    assert.equal(Number(count.n), 0);
    db.close();

    assertNoPlaintext(dataDir, [WIPE_MEMORY, WIPE_CHAT]);
    const store = JSON.parse(fs.readFileSync(path.join(dataDir, "store.json"), "utf8"));
    assert.equal(store.conversations.length, 0);
  });
});
