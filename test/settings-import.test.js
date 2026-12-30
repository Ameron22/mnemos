"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const { DatabaseSync } = require("node:sqlite");
const { matchMode, hasPositiveLexicalScore } = require("../lexical-index");
const { openMemoryStore, buildMemoryRecord, encodeEmbedding } = require("../memory-store");
const { createCrypto } = require("../crypto-store");
const crypto = require("node:crypto");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_MEMORY = "MNEMOS_SETTINGS_SECRET_MEMORY_ZEPHYR_LANTERN";
const SECRET_OLD = "MNEMOS_SETTINGS_SECRET_SUPERSEDED_COBALT";
const SECRET_CHAT = "MNEMOS_SETTINGS_SECRET_CHAT_MAPLE_ORBIT";
const SECRET_DOC = "MNEMOS_SETTINGS_SECRET_DOC_AMBER_FIELD.md";
const SECRET_CHUNK = "MNEMOS_SETTINGS_SECRET_CHUNK_HARBOR_CODE";
const KEEP_MEMORY = "MNEMOS_SETTINGS_KEEP_MEMORY_EXISTING_ROW";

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

function fakeEmbed(text, dims) {
  const size = dims || 8;
  const vector = Array.from({ length: size }, () => 0);
  const cleaned = String(text || "")
    .replace(/^search_(query|document):\s*/i, "")
    .toLowerCase();
  const tokens = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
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
        res.end(
          JSON.stringify({
            models: [
              { name: "qwen2.5:7b" },
              { name: "llama3.2:3b" },
              { name: "nomic-embed-text" },
              { name: "mxbai-embed-large" },
              { name: "bge-m3" },
              { name: "snowflake-arctic-embed" },
            ],
          })
        );
        return;
      }
      if (req.method === "POST" && (req.url === "/api/embed" || req.url === "/api/embeddings")) {
        const body = await readJsonBody(req);
        const model = String(body.model || "");
        const dims = model.includes("mxbai") ? 6 : 8;
        const vector = fakeEmbed(body.input || body.prompt || "", dims);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(req.url === "/api/embed" ? { embeddings: [vector] } : { embedding: vector }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/chat") {
        const body = await readJsonBody(req);
        const system = (((body.messages || [])[0] || {}).content || "").toLowerCase();
        let content = "Imported memories are available.";
        if (system.includes("extract durable facts")) content = JSON.stringify({ facts: [] });
        else if (system.includes("compare two stored facts")) {
          content = JSON.stringify({ relation: "unrelated", reason: "mock classifier" });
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
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      MNEMOS_DATA_DIR: dataDir,
      MNEMOS_PORT: String(port),
      OLLAMA_URL: extraEnv.OLLAMA_URL,
      MNEMOS_EMBED_HANDLER: extraEnv.MNEMOS_EMBED_HANDLER || "",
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

function writeEmbedHandler(dir) {
  const handlerPath = path.join(dir, "embed-handler.js");
  fs.writeFileSync(
    handlerPath,
    `"use strict";
function fakeEmbed(text, dims) {
  const size = dims || 8;
  const vector = Array.from({ length: size }, () => 0);
  const cleaned = String(text || "").replace(/^search_(query|document):\\s*/i, "").toLowerCase();
  const tokens = cleaned.split(/[^a-z0-9]+/).filter(Boolean);
  for (const token of tokens) {
    let hash = 0;
    for (let i = 0; i < token.length; i += 1) hash = (hash * 31 + token.charCodeAt(i)) >>> 0;
    vector[hash % vector.length] += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}
module.exports = function embed(text, kind, model) {
  const dims = String(model || "").includes("mxbai") ? 6 : 8;
  return fakeEmbed(text, dims);
};
`,
    "utf8"
  );
  return handlerPath;
}

describe("Mnemos settings and import", { timeout: 120000 }, () => {
  let dataDir;
  let port;
  let ollamaPort;
  let child;
  let mock;
  let embedHandler;

  before(async () => {
    dataDir = makeTempDir("mnemos-settings-");
    embedHandler = writeEmbedHandler(dataDir);
    ollamaPort = await freePort();
    mock = await startMockOllama(ollamaPort);
    port = await freePort();
    child = await startServer(dataDir, port, {
      OLLAMA_URL: "http://127.0.0.1:" + ollamaPort,
      MNEMOS_EMBED_HANDLER: embedHandler,
    });
  });

  after(async () => {
    await stopServer(child);
    if (mock) {
      await new Promise((resolve) => mock.close(resolve));
    }
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("lists grouped Ollama models and persists a live model switch", async () => {
    const listed = await jsonFetch(port, "/api/models");
    assert.equal(listed.response.status, 200);
    assert.equal(listed.json.ollamaReachable, true);
    assert.equal(listed.json.activeChatModel, "qwen2.5:7b");
    assert.equal(listed.json.activeEmbedModel, "nomic-embed-text");
    assert.ok(listed.json.chatModels.includes("qwen2.5:7b"));
    assert.ok(listed.json.chatModels.includes("llama3.2:3b"));
    assert.ok(listed.json.embedModels.includes("nomic-embed-text"));
    assert.ok(listed.json.embedModels.includes("mxbai-embed-large"));
    assert.ok(listed.json.embedModels.includes("bge-m3"));
    assert.ok(listed.json.embedModels.includes("snowflake-arctic-embed"));
    assert.equal(listed.json.chatModels.includes("nomic-embed-text"), false);

    const updated = await jsonFetch(port, "/api/settings/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatModel: "llama3.2:3b", embedModel: "nomic-embed-text" }),
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.json.activeChatModel, "llama3.2:3b");

    const state = await jsonFetch(port, "/api/state");
    assert.equal(state.json.model, "llama3.2:3b");
    const health = await jsonFetch(port, "/api/health");
    assert.equal(health.json.modelName, "llama3.2:3b");

    await stopServer(child);
    child = await startServer(dataDir, port, {
      OLLAMA_URL: "http://127.0.0.1:" + ollamaPort,
      MNEMOS_EMBED_HANDLER: embedHandler,
    });
    const persisted = await jsonFetch(port, "/api/models");
    assert.equal(persisted.json.activeChatModel, "llama3.2:3b");
    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("chatModel");
    db.close();
    assert.equal(row.value, "llama3.2:3b");
  });

  it("round-trips export and import in merge and replace while preserving history", async () => {
    const added = await jsonFetch(port, "/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: SECRET_MEMORY, source: "settings-test" }),
    });
    assert.equal(added.response.status, 200);
    const old = await jsonFetch(port, "/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: SECRET_OLD, source: "settings-test" }),
    });
    assert.equal(old.response.status, 200);

    await stopServer(child);
    child = null;
    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    db.prepare(
      "UPDATE memories SET status = 'superseded', superseded_by = ?, superseded_at = ?, supersede_reason = ? WHERE id = ?"
    ).run(added.json.memory.id, "2026-12-30T00:00:00.000Z", "enc-placeholder", old.json.memory.id);
    db.close();

    child = await startServer(dataDir, port, {
      OLLAMA_URL: "http://127.0.0.1:" + ollamaPort,
      MNEMOS_EMBED_HANDLER: embedHandler,
    });

    const history = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    const superseded = history.json.memories.find((item) => item.id === old.json.memory.id);
    assert.equal(superseded.status, "superseded");

    const created = await jsonFetch(port, "/api/conversations", { method: "POST" });
    assert.equal(created.response.status, 200);
    const chatId = created.json.activeConversationId;
    await stopServer(child);
    child = null;
    const storePath = path.join(dataDir, "store.json");
    const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
    const conversation = store.conversations.find((item) => item.id === chatId) || store.conversations[0];
    conversation.title = SECRET_CHAT;
    conversation.messages = [
      {
        id: "msg-settings-1",
        role: "user",
        content: SECRET_CHAT,
        createdAt: "2026-12-30T00:00:00.000Z",
      },
    ];
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2), "utf8");

    child = await startServer(dataDir, port, {
      OLLAMA_URL: "http://127.0.0.1:" + ollamaPort,
      MNEMOS_EMBED_HANDLER: embedHandler,
    });

    const uploaded = await fetch("http://127.0.0.1:" + port + "/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: SECRET_DOC,
        contentBase64: Buffer.from("# Harbor\n" + SECRET_CHUNK + " is stored in the north locker.\n", "utf8").toString("base64"),
      }),
    });
    assert.equal(uploaded.status, 200);

    const exported = await jsonFetch(port, "/api/export");
    assert.equal(exported.response.status, 200);
    assert.ok(exported.json.memories.some((item) => item.text === SECRET_MEMORY));
    assert.ok(exported.json.memories.some((item) => item.status === "superseded" && item.text === SECRET_OLD));
    assert.ok((exported.json.conversations || exported.json.chats).some((item) => item.title === SECRET_CHAT));
    assert.ok(exported.json.documents.some((item) => item.filename === SECRET_DOC));
    assert.ok(exported.json.documents[0].chunks.some((chunk) => String(chunk.text).includes(SECRET_CHUNK)));

    const snapshot = exported.json;
    const memoryCount = snapshot.memories.length;
    const chatCount = snapshot.conversations.length;
    const documentCount = snapshot.documents.length;

    const merged = await jsonFetch(port, "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ mode: "merge" }, snapshot)),
    });
    assert.equal(merged.response.status, 200);
    assert.equal(merged.json.imported.memories, 0);
    assert.ok(merged.json.skipped.memories >= 1);

    const keep = await jsonFetch(port, "/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: KEEP_MEMORY }),
    });
    assert.equal(keep.response.status, 200);

    const mergeNew = await jsonFetch(port, "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "merge",
        memories: [
          {
            id: "imported-merge-memory",
            text: "MNEMOS_SETTINGS_MERGED_MEMORY_NEW_ROW",
            type: "factual",
            tags: ["merged"],
            status: "active",
          },
        ],
        chats: [
          {
            id: "imported-merge-chat",
            title: "Merged chat",
            createdAt: "2026-12-30T00:00:00.000Z",
            updatedAt: "2026-12-30T00:00:00.000Z",
            messages: [],
          },
        ],
      }),
    });
    assert.equal(mergeNew.response.status, 200);
    assert.equal(mergeNew.json.imported.memories, 1);
    const afterMerge = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    assert.ok(afterMerge.json.memories.some((item) => item.text === KEEP_MEMORY));
    assert.ok(afterMerge.json.memories.some((item) => item.id === "imported-merge-memory"));

    const replaced = await jsonFetch(port, "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ mode: "replace", confirm: "REPLACE" }, snapshot)),
    });
    assert.equal(replaced.response.status, 200);
    const restored = await jsonFetch(port, "/api/export");
    assert.equal(restored.json.memories.length, memoryCount);
    assert.equal(restored.json.conversations.length, chatCount);
    assert.equal(restored.json.documents.length, documentCount);
    assert.ok(restored.json.memories.some((item) => item.text === SECRET_MEMORY));
    assert.ok(restored.json.memories.some((item) => item.status === "superseded" && item.text === SECRET_OLD));
    assert.equal(restored.json.memories.some((item) => item.text === KEEP_MEMORY), false);
    assert.ok(restored.json.conversations.some((item) => item.title === SECRET_CHAT));
    assert.ok(restored.json.documents.some((item) => item.filename === SECRET_DOC));
    assert.ok(restored.json.documents[0].chunks.some((chunk) => String(chunk.text).includes(SECRET_CHUNK)));

    const chat = await jsonFetch(port, "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Where is " + SECRET_CHUNK + "?" }),
    });
    assert.equal(chat.response.status, 200);
    const cited = (chat.json.usedCitations || []).some((item) => String(item.snippet || item.text || "").includes(SECRET_CHUNK) || item.filename === SECRET_DOC);
    assert.equal(cited, true);

    await stopServer(child);
    child = null;
    assert.equal(fileContains(path.join(dataDir, "mnemos.db"), SECRET_MEMORY), false);
    assert.equal(fileContains(path.join(dataDir, "mnemos.db"), SECRET_OLD), false);
    assert.equal(fileContains(path.join(dataDir, "mnemos.db"), SECRET_CHUNK), false);
    assert.equal(fileContains(path.join(dataDir, "mnemos.db"), SECRET_DOC), false);
    assert.equal(fileContains(path.join(dataDir, "store.json"), SECRET_CHAT), false);
    const rawDb = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const rawMemory = rawDb.prepare("SELECT text FROM memories WHERE id = ?").get(snapshot.memories.find((item) => item.text === SECRET_MEMORY).id);
    rawDb.close();
    assert.match(String(rawMemory.text), /^enc:v1:/);

    child = await startServer(dataDir, port, {
      OLLAMA_URL: "http://127.0.0.1:" + ollamaPort,
      MNEMOS_EMBED_HANDLER: embedHandler,
    });
    const afterRestart = await jsonFetch(port, "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Where is " + SECRET_CHUNK + "?" }),
    });
    assert.equal(afterRestart.response.status, 200);
  });

  it("rejects malformed import payloads without changing stored data", async () => {
    const beforeMemories = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    const malformed = await fetch("http://127.0.0.1:" + port + "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    assert.equal(malformed.status, 400);

    const invalid = await jsonFetch(port, "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "merge", memories: "nope" }),
    });
    assert.equal(invalid.response.status, 400);

    const missingConfirm = await jsonFetch(port, "/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "replace", memories: [] }),
    });
    assert.equal(missingConfirm.response.status, 400);

    const afterMemories = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    assert.equal(afterMemories.json.memories.length, beforeMemories.json.memories.length);
  });

  it("re-embeds after an embedding model switch, including a dimension change", async () => {
    const switched = await jsonFetch(port, "/api/settings/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embedModel: "mxbai-embed-large" }),
    });
    assert.equal(switched.response.status, 200);
    assert.equal(switched.json.activeEmbedModel, "mxbai-embed-large");
    const reembedded = await jsonFetch(port, "/api/settings/reembed", { method: "POST" });
    assert.equal(reembedded.response.status, 200);
    assert.ok(reembedded.json.memoriesUpdated >= 1);
    assert.ok(reembedded.json.chunksUpdated >= 1);
    const memories = await jsonFetch(port, "/api/memories");
    assert.equal(memories.json.memories[0].embedding.model, "mxbai-embed-large");
    assert.equal(memories.json.memories[0].embedding.dimensions, 6);
  });
});

describe("Mnemos lexical matchMode polish", () => {
  it("treats a zero lexical score as semantic, not hybrid", () => {
    assert.equal(hasPositiveLexicalScore(0), false);
    assert.equal(hasPositiveLexicalScore(0.0000), false);
    assert.equal(matchMode(1, 1, 0), "semantic");
    assert.equal(matchMode(1, 1, 0.42), "hybrid");
    assert.equal(matchMode(2, null, 0), "semantic");
  });

  it("keeps hybrid retrieval for a real lexical identifier hit", () => {
    const dataDir = makeTempDir("mnemos-matchmode-");
    const store = openMemoryStore(path.join(dataDir, "mnemos.db"), {
      crypto: createCrypto(crypto.randomBytes(32)),
    });
    store.insertMemory(
      buildMemoryRecord(
        {
          id: "mem-code",
          text: "The user's workshop access code is NH-742B.",
          tags: ["code"],
        },
        fakeEmbed("The user's workshop access code is NH-742B."),
        "nomic-embed-text"
      )
    );
    const ranked = store.rankMemories("What is workshop access code NH-742B?", fakeEmbed("What is workshop access code NH-742B?"), {
      minSimilarity: 0.1,
    });
    const hit = ranked.ranked.find((item) => item.id === "mem-code");
    assert.ok(hit);
    assert.ok(hit.lexicalScore > 0);
    assert.ok(["hybrid", "lexical"].includes(hit.matchMode));
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});
