"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const MEMORY_TEXT = "Avery Quinn stores the cedar clinic night-desk badge in locker 19.";
const QUERY_TEXT = "Where does Avery Quinn keep the cedar clinic night-desk badge?";
const STREAM_REPLY = "Avery Quinn keeps the cedar clinic night-desk badge in locker 19.";
const CHAT_REPLY = "The night-desk badge stays in locker 19 at the cedar clinic.";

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

function fakeEmbed(text) {
  const vector = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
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

function startMockOllama(port, state) {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            models: [{ name: "qwen2.5:7b" }, { name: "nomic-embed-text" }],
          })
        );
        return;
      }
      if (req.method === "POST" && (req.url === "/api/embed" || req.url === "/api/embeddings")) {
        const body = await readJsonBody(req);
        const input = body.input || body.prompt || "";
        const vector = fakeEmbed(input);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(req.url === "/api/embed" ? { embeddings: [vector] } : { embedding: vector }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/chat") {
        const body = await readJsonBody(req);
        const system = (((body.messages || [])[0] || {}).content || "").toLowerCase();
        if (body.stream) {
          state.streamStarted = (state.streamStarted || 0) + 1;
          res.writeHead(200, { "Content-Type": "application/x-ndjson" });
          const tokens = STREAM_REPLY.split(/(\s+)/).filter(Boolean);
          let closed = false;
          req.on("close", () => {
            closed = true;
            state.upstreamClosed = true;
          });
          for (const token of tokens) {
            if (closed || req.aborted) {
              state.upstreamAborted = true;
              break;
            }
            res.write(JSON.stringify({ message: { role: "assistant", content: token }, done: false }) + "\n");
            await new Promise((resolve) => setTimeout(resolve, state.streamDelayMs || 15));
          }
          if (!closed && !req.aborted) {
            res.write(JSON.stringify({ message: { role: "assistant", content: "" }, done: true }) + "\n");
            res.end();
          } else {
            state.upstreamAborted = true;
            try {
              res.end();
            } catch (err) {
              // The Mnemos stream already closed the upstream request.
            }
          }
          return;
        }
        let content = CHAT_REPLY;
        if (system.includes("extract durable facts")) {
          content = JSON.stringify({ facts: [] });
        } else if (system.includes("compare two stored facts")) {
          content = JSON.stringify({ relation: "unrelated", reason: "mock classifier" });
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: { role: "assistant", content }, done: true }));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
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
      MNEMOS_STREAM_HANDLER: extraEnv.MNEMOS_STREAM_HANDLER || "",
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

function parseSse(text) {
  const events = [];
  const blocks = String(text || "").split(/\n\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = "message";
    const dataLines = [];
    for (const line of block.split(/\n/)) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) continue;
    events.push({ event: eventName, data: JSON.parse(dataLines.join("\n")) });
  }
  return events;
}

async function readSse(port, body, options) {
  const controller = (options && options.controller) || new AbortController();
  const response = await fetch("http://127.0.0.1:" + port + "/api/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: controller.signal,
  });
  const events = [];
  if (!response.body) {
    const text = await response.text();
    return { response, events, text };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\n\n/);
      buffer = parts.pop();
      for (const part of parts) {
        if (!part.trim()) continue;
        let eventName = "message";
        const dataLines = [];
        for (const line of part.split(/\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (!dataLines.length) continue;
        const event = { event: eventName, data: JSON.parse(dataLines.join("\n")) };
        events.push(event);
        if (options && typeof options.onEvent === "function") {
          await options.onEvent(event, controller);
        }
      }
    }
  } catch (err) {
    if (!(options && options.allowAbort && (err.name === "AbortError" || controller.signal.aborted))) {
      throw err;
    }
  }
  return { response, events, text: buffer };
}

describe("Mnemos streaming chat", { timeout: 120000 }, () => {
  let dataDir;
  let port;
  let ollamaPort;
  let child;
  let mockOllama;
  let mockState;
  let handlerPath;
  let abortFlagPath;

  before(async () => {
    dataDir = makeTempDir("mnemos-stream-");
    port = await freePort();
    ollamaPort = await freePort();
    mockState = { streamDelayMs: 12 };
    mockOllama = await startMockOllama(ollamaPort, mockState);
    abortFlagPath = path.join(dataDir, "stream-abort.flag");
    handlerPath = path.join(dataDir, "stream-handler.js");
    fs.writeFileSync(
      handlerPath,
      [
        '"use strict";',
        "const fs = require('fs');",
        "module.exports = async function* streamChat(payload, ctx) {",
        "  const delay = Number(process.env.MNEMOS_TEST_STREAM_DELAY_MS || 20);",
        "  const reply = " + JSON.stringify(STREAM_REPLY) + ";",
        "  const parts = reply.split(/(\\s+)/).filter(Boolean);",
        "  for (const part of parts) {",
        "    if (ctx && ctx.signal && ctx.signal.aborted) {",
        "      fs.writeFileSync(" + JSON.stringify(abortFlagPath) + ", 'aborted');",
        "      const error = new Error('aborted');",
        "      error.name = 'AbortError';",
        "      throw error;",
        "    }",
        "    yield { delta: part };",
        "    await new Promise((resolve) => setTimeout(resolve, delay));",
        "    if (ctx && ctx.signal && ctx.signal.aborted) {",
        "      fs.writeFileSync(" + JSON.stringify(abortFlagPath) + ", 'aborted');",
        "      const error = new Error('aborted');",
        "      error.name = 'AbortError';",
        "      throw error;",
        "    }",
        "  }",
        "};",
        "",
      ].join("\n"),
      "utf8"
    );
    child = await startServer(dataDir, port, {
      OLLAMA_URL: "http://127.0.0.1:" + ollamaPort,
      MNEMOS_STREAM_HANDLER: handlerPath,
    });
  });

  after(async () => {
    await stopServer(child);
    if (mockOllama) {
      await new Promise((resolve) => mockOllama.close(resolve));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("emits recall with hybrid scores before the first token", async () => {
    const created = await jsonFetch(port, "/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: MEMORY_TEXT, tags: ["avery", "badge", "clinic"] }),
    });
    assert.equal(created.response.status, 200, created.text);

    const streamed = await readSse(port, { message: QUERY_TEXT });
    assert.equal(streamed.response.status, 200);
    assert.match(String(streamed.response.headers.get("content-type") || ""), /text\/event-stream/);
    const names = streamed.events.map((item) => item.event);
    const recallIndex = names.indexOf("recall");
    const tokenIndex = names.indexOf("token");
    assert.ok(recallIndex >= 0, "recall event is present");
    assert.ok(tokenIndex >= 0, "token event is present");
    assert.ok(recallIndex < tokenIndex, "recall arrives before the first token");

    const recall = streamed.events[recallIndex].data;
    assert.ok(Array.isArray(recall.usedMemories));
    assert.ok(recall.usedMemories.length >= 1, "hybrid recall returned at least one memory");
    const hit = recall.usedMemories.find((item) => String(item.text || "").includes("locker 19"));
    assert.ok(hit, "recalled the seeded Avery Quinn memory");
    assert.equal(typeof hit.similarity, "number");
    assert.equal(typeof hit.lexicalScore, "number");
    assert.equal(typeof hit.rrfScore, "number");
    assert.ok(hit.matchMode === "hybrid" || hit.matchMode === "lexical" || hit.matchMode === "semantic");
    assert.ok(recall.chat && recall.chat.id);
  });

  it("assembles token deltas into the full reply", async () => {
    const streamed = await readSse(port, { message: "Remind me about the cedar clinic badge." });
    const tokens = streamed.events.filter((item) => item.event === "token").map((item) => item.data.delta);
    assert.ok(tokens.length >= 2, "reply arrived as multiple token deltas");
    assert.equal(tokens.join(""), STREAM_REPLY);
    const done = streamed.events.find((item) => item.event === "done");
    assert.ok(done, "done event is present");
    assert.equal(done.data.message.content, STREAM_REPLY);
  });

  it("persists the chat on done and runs write-back plus consolidation", async () => {
    const first = await readSse(port, {
      message: "Remember that Avery Quinn lives in Larkspur.",
    });
    const firstDone = first.events.find((item) => item.event === "done");
    assert.ok(firstDone);
    assert.ok(firstDone.data.chat && firstDone.data.chat.id);
    assert.ok(firstDone.data.message && firstDone.data.message.role === "assistant");
    assert.ok(Array.isArray(firstDone.data.memories_saved));
    assert.ok(firstDone.data.memories_saved.length >= 1);
    assert.equal(typeof firstDone.data.memoryCount, "number");
    assert.ok(firstDone.data.memoryCount >= 1);

    const stateAfterFirst = await jsonFetch(port, "/api/state");
    assert.equal(stateAfterFirst.response.status, 200);
    const assistant = (stateAfterFirst.json.messages || []).find((item) => item.role === "assistant");
    assert.ok(assistant);
    assert.equal(assistant.content, STREAM_REPLY);
    assert.ok(
      (stateAfterFirst.json.memories || []).some((item) => /larkspur/i.test(item.text || "")),
      "write-back stored the Larkspur memory"
    );

    const second = await readSse(port, {
      message: "Remember that Avery Quinn now lives in Millford.",
    });
    const secondDone = second.events.find((item) => item.event === "done");
    assert.ok(secondDone);
    assert.ok(Array.isArray(secondDone.data.memories_merged));
    assert.ok(Array.isArray(secondDone.data.memories_superseded));
    assert.ok(
      secondDone.data.memories_superseded.length >= 1 || secondDone.data.memories_merged.length >= 1,
      "consolidation updated or reinforced the earlier residence memory"
    );

    const memories = await jsonFetch(port, "/api/memories?includeSuperseded=1");
    const texts = (memories.json.memories || []).map((item) => item.text + ":" + (item.status || "active"));
    assert.ok(texts.some((text) => /millford/i.test(text)));
  });

  it("cancels upstream generation cleanly when the client aborts", async () => {
    try {
      fs.unlinkSync(abortFlagPath);
    } catch (err) {
      // The abort flag is created only when a stream is stopped.
    }
    const controller = new AbortController();
    let sawToken = false;
    const streamed = await readSse(
      port,
      { message: "Please write a longer reminder about the cedar clinic badge." },
      {
        controller,
        allowAbort: true,
        async onEvent(event) {
          if (event.event === "token" && !sawToken) {
            sawToken = true;
            controller.abort();
          }
        },
      }
    );
    assert.equal(sawToken, true);
    assert.equal(
      streamed.events.some((item) => item.event === "done"),
      false,
      "an aborted stream does not finish as a completed turn"
    );

    await new Promise((resolve) => setTimeout(resolve, 250));
    const health = await jsonFetch(port, "/api/health");
    assert.equal(health.response.status, 200);
    assert.equal(health.json.ok, true);

    const state = await jsonFetch(port, "/api/state");
    assert.equal(state.response.status, 200);
    const last = (state.json.messages || [])[state.json.messages.length - 1];
    assert.ok(last);
    assert.equal(last.role, "user", "aborted streams do not persist a partial assistant reply");
    assert.equal(fs.existsSync(abortFlagPath), true, "injected stream handler observed the abort");
  });

  it("keeps POST /api/chat working unchanged", async () => {
    const chat = await jsonFetch(port, "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What is stored about the cedar clinic badge?" }),
    });
    assert.equal(chat.response.status, 200, chat.text);
    assert.equal(chat.json.assistantMessage.role, "assistant");
    assert.equal(chat.json.assistantMessage.content, CHAT_REPLY);
    assert.ok(Array.isArray(chat.json.usedMemories));
    assert.ok(chat.json.conversationId);
  });
});
