"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const { DatabaseSync } = require("node:sqlite");
const {
  IMPORTANCE_FLOOR,
  encodeEmbedding,
  openMemoryStore,
  buildMemoryRecord,
  boostedImportance,
  computeEffectiveImportance,
  effectiveImportance,
} = require("../memory-store");
const { openLexicalIndex, sanitizeFtsQuery } = require("../lexical-index");
const { createCrypto } = require("../crypto-store");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_TITLE = "MNEMOS_CHATSEARCH_TITLE_CEDAR_LANTERN";
const SECRET_MESSAGE = "MNEMOS_CHATSEARCH_MESSAGE_AMBER_ORBIT";
const SECRET_DELETE = "MNEMOS_CHATSEARCH_DELETE_MAPLE_FIELD";
const SECRET_IMPORT = "MNEMOS_CHATSEARCH_IMPORT_HARBOR_CODE";
const SECRET_WIPE = "MNEMOS_CHATSEARCH_WIPE_ONYX_PINE";
const SECRET_MEMORY = "MNEMOS_CHATSEARCH_PINNED_MEMORY_ZEPHYR";
const SECRET_SUMMARY = "MNEMOS_CHATSEARCH_SESSION_SUMMARY_QUARTZ";
const PERSONA_LINE = "Avery Quinn keeps the night-desk notes in locker 19.";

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
  assert.equal(path.resolve(dir).startsWith(path.resolve(LIVE_DATA)), false);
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
      assert.equal(fileContains(filePath, needle), false, name + " stored plaintext for " + needle);
    }
  }
}

function fakeEmbed(text) {
  const vector = [0, 0, 0, 0, 0, 0, 0, 0];
  const tokens = String(text || "")
    .replace(/^search_(query|document):\s*/i, "")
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function startMockOllama(port) {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "qwen2.5:7b" }, { name: "nomic-embed-text" }] }));
        return;
      }
      if (req.method === "POST" && (req.url === "/api/embed" || req.url === "/api/embeddings")) {
        const body = await readJsonBody(req);
        const vector = fakeEmbed(body.input || body.prompt || "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(req.url === "/api/embed" ? { embeddings: [vector] } : { embedding: vector }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/chat") {
        const body = await readJsonBody(req);
        const system = (((body.messages || [])[0] || {}).content || "").toLowerCase();
        if (body.stream) {
          res.writeHead(200, { "Content-Type": "application/x-ndjson" });
          const reply = "Avery Quinn noted the locker 19 reminder.";
          for (const token of reply.split(/(\s+)/).filter(Boolean)) {
            res.write(JSON.stringify({ message: { role: "assistant", content: token }, done: false }) + "\n");
          }
          res.write(JSON.stringify({ message: { role: "assistant", content: "" }, done: true }) + "\n");
          res.end();
          return;
        }
        let content = "Avery Quinn noted the locker 19 reminder.";
        if (system.includes("extract durable facts")) content = JSON.stringify({ facts: [] });
        else if (system.includes("compare two stored facts")) {
          content = JSON.stringify({ relation: "unrelated", reason: "mock classifier" });
        } else if (system.includes("session summary")) {
          content = SECRET_SUMMARY + " from the mock model.";
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: { role: "assistant", content }, done: true }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    } catch (err) {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
  return new Promise((resolve, reject) => {
    server.listen(port, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
  });
}

function startServer(dataDir, port, extraEnv) {
  assert.notEqual(path.resolve(dataDir), path.resolve(LIVE_DATA));
  assert.notEqual(Number(port), 3847);
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      MNEMOS_DATA_DIR: dataDir,
      MNEMOS_PORT: String(port),
      OLLAMA_URL: extraEnv.OLLAMA_URL,
      MNEMOS_SUMMARIZE_HANDLER: extraEnv.MNEMOS_SUMMARIZE_HANDLER || "",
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

async function waitFor(fn, timeoutMs) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return last;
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
      embedding_model TEXT
    );
  `);
  db.prepare("INSERT INTO meta(key, value) VALUES(?, ?)").run("migrated", "1");
  db.prepare(`
    INSERT INTO memories (
      id, text, source, created_at, updated_at, tags, type, importance, embedding, embedding_dim, embedding_model
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "mem-pin-old",
    SECRET_MEMORY,
    "seed",
    "2026-01-01T12:00:00.000Z",
    "2026-01-01T12:00:00.000Z",
    JSON.stringify(["pinned"]),
    "episodic",
    0.48,
    encodeEmbedding([0, 0, 0, 1, 0, 0, 0, 0]),
    8,
    "nomic-embed-text"
  );
  db.close();
}

describe("Mnemos conversation search index", () => {
  it("searches titles and messages in the in-memory FTS5 index with safe escaping", () => {
    const index = openLexicalIndex();
    try {
      assert.equal(index.path, ":memory:");
      index.upsertConversation({
        id: "chat-title",
        title: SECRET_TITLE,
        messages: [{ id: "m1", role: "user", content: "Unrelated packing list." }],
      });
      index.upsertConversation({
        id: "chat-message",
        title: "Evening notes",
        messages: [
          { id: "m2", role: "user", content: SECRET_MESSAGE },
          { id: "m3", role: "assistant", content: "Stored the evening notes." },
        ],
      });
      const titleHits = index.searchConversations("cedar lantern");
      assert.equal(titleHits.length, 1);
      assert.equal(titleHits[0].id, "chat-title");
      assert.equal(titleHits[0].role, "title");
      assert.ok(titleHits[0].snippet);
      assert.ok(Number.isFinite(titleHits[0].score));

      const messageHits = index.searchConversations("amber orbit");
      assert.equal(messageHits.length, 1);
      assert.equal(messageHits[0].id, "chat-message");
      assert.equal(messageHits[0].role, "user");
      assert.match(messageHits[0].snippet, /AMBER_ORBIT|amber/i);

      const escaped = sanitizeFtsQuery('cedar" OR lantern *');
      assert.ok(escaped);
      assert.equal(escaped.includes("*"), false);
      const injection = index.searchConversations('cedar" OR x:*');
      assert.equal(Array.isArray(injection), true);

      index.removeConversation("chat-title");
      assert.equal(index.searchConversations("cedar lantern").length, 0);
      index.hydrateConversations([
        {
          id: "chat-import",
          title: SECRET_IMPORT,
          messages: [{ id: "m4", role: "user", content: SECRET_IMPORT }],
        },
      ]);
      assert.equal(index.searchConversations("harbor code").length, 1);
      index.clearConversations();
      assert.equal(index.conversationIndexCount(), 0);
      assert.equal(index.searchConversations("harbor code").length, 0);
    } finally {
      index.close();
    }
  });
});

describe("Mnemos pinned memory store", () => {
  let dataDir;
  let dbPath;
  let store;

  before(() => {
    dataDir = makeTempDir("mnemos-pin-store-");
    dbPath = path.join(dataDir, "mnemos.db");
    seedOldSchema(dataDir);
    store = openMemoryStore(dbPath, { crypto: createCrypto(crypto.randomBytes(32)) });
    store.migrateEncryption();
  });

  after(() => {
    if (store) store.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (err) {
      // Isolated temp dir; Windows can keep a short WAL lock after close.
    }
  });

  it("adds a backward-compatible pinned column and keeps decay from touching pinned memories", () => {
    const inspect = new DatabaseSync(dbPath);
    const columns = inspect.prepare("PRAGMA table_info(memories)").all().map((column) => column.name);
    inspect.close();
    assert.ok(columns.includes("pinned"));

    const listed = store.listPublic({ includeSuperseded: true });
    assert.equal(listed[0].pinned, false);

    const pinned = store.setPinned("mem-pin-old", true);
    assert.equal(pinned.pinned, true);
    assert.equal(pinned.lifecycleReason, "pinned · no decay");

    const nowMs = Date.parse("2026-12-30T12:00:00.000Z");
    const decayed = computeEffectiveImportance(
      {
        type: "episodic",
        base_importance: 0.48,
        recall_count: 0,
        created_at: "2026-01-01T12:00:00.000Z",
        pinned: 0,
      },
      nowMs
    );
    const immune = computeEffectiveImportance(
      {
        type: "episodic",
        base_importance: 0.48,
        recall_count: 0,
        created_at: "2026-01-01T12:00:00.000Z",
        pinned: 1,
      },
      nowMs
    );
    const boosted = computeEffectiveImportance(
      {
        type: "episodic",
        base_importance: 0.48,
        recall_count: 8,
        created_at: "2026-01-01T12:00:00.000Z",
        pinned: 1,
      },
      nowMs
    );
    assert.ok(decayed < 0.48);
    assert.ok(decayed >= IMPORTANCE_FLOOR);
    assert.equal(immune, 0.48);
    assert.equal(effectiveImportance({ type: "episodic", base_importance: 0.48, pinned: true, recall_count: 0, created_at: "2026-01-01T12:00:00.000Z" }, nowMs), 0.48);
    assert.ok(boosted > immune);
    assert.ok(boosted <= 1);
    assert.equal(boostedImportance(0.48, 8) <= 1, true);
  });
});

describe("Mnemos chat search, pins, and summaries", { timeout: 120000 }, () => {
  let dataDir;
  let port;
  let ollamaPort;
  let child;
  let mockOllama;
  let summarizerPath;

  before(async () => {
    dataDir = makeTempDir("mnemos-chat-search-");
    port = await freePort();
    ollamaPort = await freePort();
    mockOllama = await startMockOllama(ollamaPort);
    summarizerPath = path.join(dataDir, "summarizer.js");
    fs.writeFileSync(
      summarizerPath,
      [
        "module.exports = {",
        "  summarize(conversation) {",
        "    return " + JSON.stringify(SECRET_SUMMARY) + ' + " for Avery Quinn after " + String((conversation.messages || []).length) + " messages.";',
        "  },",
        "};",
        "",
      ].join("\n"),
      "utf8"
    );
    const store = {
      conversations: [
        {
          id: "chat-search-1",
          title: SECRET_TITLE,
          createdAt: "2026-12-20T12:00:00.000Z",
          updatedAt: "2026-12-20T12:00:00.000Z",
          messages: [
            {
              id: "msg-search-1",
              role: "user",
              content: SECRET_MESSAGE,
              createdAt: "2026-12-20T12:00:00.000Z",
            },
          ],
        },
        {
          id: "chat-search-2",
          title: "Avery Quinn packing",
          createdAt: "2026-12-21T12:00:00.000Z",
          updatedAt: "2026-12-21T12:00:00.000Z",
          messages: [
            {
              id: "msg-search-2",
              role: "user",
              content: PERSONA_LINE,
              createdAt: "2026-12-21T12:00:00.000Z",
            },
          ],
        },
      ],
      memories: [],
      activeConversationId: "chat-search-1",
      migratedToSqlite: true,
    };
    fs.writeFileSync(path.join(dataDir, "store.json"), JSON.stringify(store, null, 2), "utf8");
    child = await startServer(dataDir, port, {
      OLLAMA_URL: "http://127.0.0.1:" + ollamaPort,
      MNEMOS_SUMMARIZE_HANDLER: summarizerPath,
    });
  });

  after(async () => {
    await stopServer(child);
    if (mockOllama) {
      await new Promise((resolve) => mockOllama.close(resolve));
    }
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (err) {
      // Isolated temp dir.
    }
  });

  it("searches encrypted chats, syncs add/delete/import/wipe, and writes no plaintext", async () => {
    const titleSearch = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent("cedar lantern"));
    assert.equal(titleSearch.response.status, 200);
    assert.equal(titleSearch.json.results.length, 1);
    assert.equal(titleSearch.json.results[0].id, "chat-search-1");
    assert.ok(titleSearch.json.results[0].snippet);
    assert.ok(titleSearch.json.results[0].role);
    assert.ok(Number.isFinite(titleSearch.json.results[0].score));

    const messageSearch = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent("amber orbit"));
    assert.equal(messageSearch.json.results[0].id, "chat-search-1");
    assert.equal(messageSearch.json.results[0].role, "user");

    const escaped = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent('cedar" OR *'));
    assert.equal(escaped.response.status, 200);
    assert.equal(Array.isArray(escaped.json.results), true);

    const created = await jsonFetch(port, "/api/conversations", { method: "POST" });
    assert.equal(created.response.status, 200);
    const renamedId = created.json.activeConversationId;
    const renamed = await jsonFetch(port, "/api/chats/" + renamedId + "/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: SECRET_DELETE }),
    });
    assert.equal(renamed.response.status, 200);
    const deleteSearch = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent("maple field"));
    assert.equal(deleteSearch.json.results.some((item) => item.id === renamedId), true);

    const removed = await jsonFetch(port, "/api/chats/" + renamedId, { method: "DELETE" });
    assert.equal(removed.response.status, 200);
    const afterDelete = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent("maple field"));
    assert.equal(afterDelete.json.results.length, 0);

    const imported = await jsonFetch(port, "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "merge",
        chats: [
          {
            id: "chat-imported",
            title: SECRET_IMPORT,
            messages: [{ id: "msg-imported", role: "user", content: SECRET_IMPORT }],
          },
        ],
      }),
    });
    assert.equal(imported.response.status, 200);
    const importSearch = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent("harbor code"));
    assert.equal(importSearch.json.results.some((item) => item.id === "chat-imported"), true);

    assertNoPlaintext(dataDir, [SECRET_TITLE, SECRET_MESSAGE, SECRET_IMPORT, PERSONA_LINE]);

    const wiped = await jsonFetch(port, "/api/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "WIPE" }),
    });
    assert.equal(wiped.response.status, 200);
    const afterWipe = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent("cedar lantern"));
    assert.equal(afterWipe.json.results.length, 0);
  });

  it("pins memories, keeps export/import round-trip, and lists pinned chats first", async () => {
    const memory = await jsonFetch(port, "/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: SECRET_MEMORY, type: "episodic", importance: 0.48 }),
    });
    assert.equal(memory.response.status, 200);
    const memoryId = memory.json.memory.id;
    const pinnedMemory = await jsonFetch(port, "/api/memories/" + memoryId + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(pinnedMemory.response.status, 200);
    assert.equal(pinnedMemory.json.memory.pinned, true);
    assert.equal(pinnedMemory.json.memory.lifecycleReason, "pinned · no decay");

    const unpinnedMemory = await jsonFetch(port, "/api/memories/" + memoryId + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: false }),
    });
    assert.equal(unpinnedMemory.response.status, 200);
    assert.equal(unpinnedMemory.json.memory.pinned, false);
    const listedUnpinned = await jsonFetch(port, "/api/memories");
    assert.equal(listedUnpinned.json.memories.some((item) => item.id === memoryId && item.pinned), false);

    const repinnedMemory = await jsonFetch(port, "/api/memories/" + memoryId + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(repinnedMemory.response.status, 200);
    assert.equal(repinnedMemory.json.memory.pinned, true);

    const listed = await jsonFetch(port, "/api/memories");
    assert.equal(listed.json.memories.some((item) => item.id === memoryId && item.pinned), true);

    const graph = await jsonFetch(port, "/api/graph");
    const node = (graph.json.nodes || []).find((item) => item.id === memoryId);
    assert.equal(node.pinned, true);

    const exported = await jsonFetch(port, "/api/export");
    assert.equal(exported.json.memories.some((item) => item.id === memoryId && item.pinned), true);

    const chat = await jsonFetch(port, "/api/conversations", { method: "POST" });
    const chatId = chat.json.activeConversationId;
    const pinnedChat = await jsonFetch(port, "/api/chats/" + chatId + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(pinnedChat.json.chat.pinned, true);
    const unpinnedChat = await jsonFetch(port, "/api/chats/" + chatId + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: false }),
    });
    assert.equal(unpinnedChat.response.status, 200);
    assert.equal(unpinnedChat.json.chat.pinned, false);
    const repinnedChat = await jsonFetch(port, "/api/chats/" + chatId + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(repinnedChat.response.status, 200);
    assert.equal(repinnedChat.json.chat.pinned, true);
    const chats = await jsonFetch(port, "/api/chats");
    assert.equal(chats.json.chats[0].id, chatId);
    assert.equal(chats.json.chats[0].pinned, true);

    const roundTrip = await jsonFetch(port, "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "replace",
        confirm: "REPLACE",
        memories: exported.json.memories,
        chats: [
          {
            id: chatId,
            title: "Pinned Avery chat",
            pinned: true,
            messages: [],
          },
        ],
      }),
    });
    assert.equal(roundTrip.response.status, 200);
    const restored = await jsonFetch(port, "/api/memories");
    assert.equal(restored.json.memories.some((item) => item.pinned && item.text === SECRET_MEMORY), true);
    const restoredChats = await jsonFetch(port, "/api/chats");
    assert.equal(restoredChats.json.chats[0].pinned, true);
  });

  it("summarizes a chat, auto-summarizes at the threshold, and updates one episodic memory", async () => {
    const created = await jsonFetch(port, "/api/conversations", { method: "POST" });
    const chatId = created.json.activeConversationId;
    const first = await jsonFetch(port, "/api/chats/" + chatId + "/summarize", { method: "POST" });
    assert.equal(first.response.status, 400);

    for (let i = 0; i < 3; i += 1) {
      const sent = await jsonFetch(port, "/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: chatId,
          message: "Avery Quinn exchange " + String(i + 1) + " about locker 19.",
        }),
      });
      assert.equal(sent.response.status, 200);
    }

    const summarized = await waitFor(async () => {
      const chats = await jsonFetch(port, "/api/chats");
      const chat = (chats.json.chats || []).find((item) => item.id === chatId);
      return chat && chat.summary ? chat : null;
    }, 8000);
    assert.ok(summarized);
    assert.match(summarized.summary, new RegExp(SECRET_SUMMARY));
    assert.ok(summarized.summarized_at);
    assert.ok(summarized.summarized_message_count >= 6);

    const memories = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    const summaryMemories = memories.json.memories.filter((item) => String(item.source || "").includes(chatId));
    assert.equal(summaryMemories.length, 1);
    assert.equal(summaryMemories[0].type, "episodic");

    const refreshed = await jsonFetch(port, "/api/chats/" + chatId + "/summarize", { method: "POST" });
    assert.equal(refreshed.response.status, 200);
    const after = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    const again = after.json.memories.filter((item) => String(item.source || "").includes(chatId));
    assert.equal(again.length, 1);
    assert.equal(again[0].id, summaryMemories[0].id);

    const streamChat = await jsonFetch(port, "/api/conversations", { method: "POST" });
    const streamId = streamChat.json.activeConversationId;
    const streamResponse = await fetch("http://127.0.0.1:" + port + "/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId: streamId, message: "Avery Quinn streams a locker note." }),
    });
    const streamText = await streamResponse.text();
    assert.equal(streamResponse.status, 200);
    assert.match(streamText, /event: token/);
    const streamSearch = await jsonFetch(port, "/api/chats/search?q=" + encodeURIComponent("locker note"));
    assert.equal(streamSearch.json.results.some((item) => item.id === streamId), true);

    assertNoPlaintext(dataDir, [SECRET_SUMMARY, SECRET_MEMORY]);
  });

  it("returns 404 for unknown pin ids instead of Method not allowed", async () => {
    const missingChat = await jsonFetch(port, "/api/chats/missing-chat-id/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(missingChat.response.status, 404);
    assert.notEqual(missingChat.json && missingChat.json.error, "Method not allowed");

    const missingMemory = await jsonFetch(port, "/api/memories/missing-memory-id/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(missingMemory.response.status, 404);
    assert.notEqual(missingMemory.json && missingMemory.json.error, "Method not allowed");
  });
});

describe("Mnemos pin UI wiring", () => {
  it("posts pin toggles to the chat and memory pin routes", () => {
    const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
    assert.match(app, /async function toggleChatPin\(id, pinned\)/);
    assert.match(app, /async function toggleMemoryPin\(id, pinned\)/);
    assert.match(
      app,
      /await api\("\/api\/chats\/" \+ encodeURIComponent\(id\) \+ "\/pin", \{\s*method: "POST",\s*headers: \{ "Content-Type": "application\/json" \},\s*body: JSON\.stringify\(\{ pinned: Boolean\(pinned\) \}\),/
    );
    assert.match(
      app,
      /await api\("\/api\/memories\/" \+ encodeURIComponent\(id\) \+ "\/pin", \{\s*method: "POST",\s*headers: \{ "Content-Type": "application\/json" \},\s*body: JSON\.stringify\(\{ pinned: Boolean\(pinned\) \}\),/
    );
    assert.match(app, /toggleChatPin\(conversation\.id, !conversation\.pinned\)/);
    assert.match(app, /toggleMemoryPin\(memory\.id, !memory\.pinned\)/);
  });

  it("renders compact SVG pin controls and does not mark titles with a pin emoji", () => {
    const app = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
    const css = fs.readFileSync(path.join(ROOT, "public", "styles.css"), "utf8");
    assert.match(app, /function createPinIcon\(filled\)/);
    assert.match(app, /pin\.appendChild\(createPinIcon\(Boolean\(conversation\.pinned\)\)\)/);
    assert.match(app, /title\.textContent = conversation\.title \|\| "New chat"/);
    assert.doesNotMatch(app, /📌/);
    assert.doesNotMatch(app, /📍/);
    assert.doesNotMatch(app, /conversation\.pinned \? "📌 "/);
    assert.match(app, /badge\.appendChild\(createPinIcon\(true\)\)/);
    assert.match(app, /add\("pinned", node\.pinned \? "yes · pinned · no decay" : "no", \{ pin: true \}\)/);
    assert.match(css, /\.pin-icon/);
    assert.match(css, /\.conversation-row:hover \.chat-pin/);
    assert.match(css, /\[data-theme="dark"\]/);
    assert.match(css, /\[data-theme="light"\]/);
    assert.doesNotMatch(css, /grid-template-columns:\s*32px 1fr/);
  });
});
