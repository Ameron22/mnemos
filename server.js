"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const {
  nowIso,
  normalizeFact,
  nameFactValue,
  titleCaseName,
  preferMemoryText,
  classifyMemory,
  extractTags,
  sameFact,
  parseTags,
  openMemoryStore,
  buildMemoryRecord,
  decodeEmbedding,
  encodeEmbedding,
} = require("./memory-store");
const { EMBED_MODEL, modelMatches, embedWithOllama } = require("./embed");
const { createCrypto } = require("./crypto-store");
const { loadOrCreateMasterKey } = require("./dpapi");
const {
  parseDocument,
  extractDocumentText,
  splitDocumentForRead,
  MAX_PDF_BYTES,
  safeFilename,
} = require("./document-parse");
const { openDocumentStore } = require("./document-store");
const { spawn } = require("child_process");
const { readLatestReport } = require("./eval/harness");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = process.env.MNEMOS_DATA_DIR
  ? path.resolve(process.env.MNEMOS_DATA_DIR)
  : path.join(ROOT, "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");
const STORE_BACKUP_PATH = path.join(DATA_DIR, "store.json" + ".pre-sqlite");
const DB_PATH = path.join(DATA_DIR, "mnemos.db");
const KEY_PATH = path.join(DATA_DIR, "master.key" + String.fromCharCode(46) + "dpapi");
const PORT = Number(process.env.MNEMOS_PORT || 3847);
const HOST = "127.0.0.1";
const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const MODEL = "qwen2.5:7b";
const MAX_HISTORY = 24;
const WIPE_CONFIRM = "WIPE";
const MAX_UPLOAD_BYTES = MAX_PDF_BYTES + 64 * 1024;
const MAX_CHAT_BYTES = MAX_UPLOAD_BYTES + 2_000_000;
const DEFAULT_DOCUMENT_READ_CHARS = 16000;
const DEFAULT_ATTACH_PROMPT = "Please read the attached document fully, then summarize it.";
let pendingDocumentRead = null;
let evalRun = { running: false, mode: null, startedAt: null };

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

let store = emptyStore();
let memoryStore = null;
let documentStore = null;
let cryptoStore = null;
let masterKeyCreated = false;
let encryptionMigration = { memories: 0, conversations: 0, vacuumed: false };
let writeChain = Promise.resolve();

function emptyStore() {
  return {
    conversations: [],
    memories: [],
    activeConversationId: null,
    migratedToSqlite: false,
  };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function leftoverUnencryptedBackups() {
  ensureDataDir();
  const leftovers = [];
  for (const name of fs.readdirSync(DATA_DIR)) {
    if (name === "store.json" || name === "mnemos.db" || name === "mnemos.db-wal" || name === "mnemos.db-shm") {
      continue;
    }
    if (name === "master.key" + String.fromCharCode(46) + "dpapi" || name === ".gitkeep" || name.endsWith(".tmp")) continue;
    if (!/pre-sqlite|backup|plaintext|\.bak$/i.test(name)) continue;
    leftovers.push(path.join(DATA_DIR, name));
  }
  if (fs.existsSync(STORE_BACKUP_PATH) && !leftovers.includes(STORE_BACKUP_PATH)) {
    leftovers.push(STORE_BACKUP_PATH);
  }
  return leftovers;
}

function decryptUsedMemories(list) {
  if (!Array.isArray(list)) return list;
  return list.map((item) => {
    if (!item || typeof item !== "object") return item;
    const copy = { ...item };
    if (copy.text) copy.text = cryptoStore.decryptString(copy.text);
    return copy;
  });
}

function encryptUsedMemories(list) {
  if (!Array.isArray(list)) return list;
  return list.map((item) => {
    if (!item || typeof item !== "object") return item;
    const copy = { ...item };
    if (copy.text) copy.text = cryptoStore.encryptString(copy.text);
    return copy;
  });
}

function decryptCitation(item) {
  if (!item || typeof item !== "object") return item;
  const copy = { ...item };
  if (copy.filename) copy.filename = cryptoStore.decryptString(copy.filename);
  if (copy.heading) copy.heading = cryptoStore.decryptString(copy.heading);
  if (copy.pageLabel) copy.pageLabel = cryptoStore.decryptString(copy.pageLabel);
  if (copy.section) copy.section = cryptoStore.decryptString(copy.section);
  if (copy.snippet) copy.snippet = cryptoStore.decryptString(copy.snippet);
  if (copy.text) copy.text = cryptoStore.decryptString(copy.text);
  return copy;
}

function encryptCitation(item) {
  if (!item || typeof item !== "object") return item;
  const copy = { ...item };
  if (copy.filename) copy.filename = cryptoStore.encryptString(copy.filename);
  if (copy.heading) copy.heading = cryptoStore.encryptString(copy.heading);
  if (copy.pageLabel) copy.pageLabel = cryptoStore.encryptString(copy.pageLabel);
  if (copy.section) copy.section = cryptoStore.encryptString(copy.section);
  if (copy.snippet) copy.snippet = cryptoStore.encryptString(copy.snippet);
  if (copy.text) copy.text = cryptoStore.encryptString(copy.text);
  return copy;
}

function decryptCitations(list) {
  if (!Array.isArray(list)) return list;
  return list.map(decryptCitation);
}

function encryptCitations(list) {
  if (!Array.isArray(list)) return list;
  return list.map(encryptCitation);
}

function decryptDocumentRead(item) {
  if (!item || typeof item !== "object") return item;
  const copy = { ...item };
  if (copy.filename) copy.filename = cryptoStore.decryptString(copy.filename);
  return copy;
}

function encryptDocumentRead(item) {
  if (!item || typeof item !== "object") return item;
  const copy = { ...item };
  if (copy.filename) copy.filename = cryptoStore.encryptString(copy.filename);
  return copy;
}

function decryptMessage(message) {
  if (!message || typeof message !== "object") return message;
  const copy = { ...message };
  if (copy.content) copy.content = cryptoStore.decryptString(copy.content);
  if (copy.usedMemories) copy.usedMemories = decryptUsedMemories(copy.usedMemories);
  if (Array.isArray(copy.rankedMemories)) copy.rankedMemories = decryptUsedMemories(copy.rankedMemories);
  if (copy.usedCitations) copy.usedCitations = decryptCitations(copy.usedCitations);
  if (copy.documentRead) copy.documentRead = decryptDocumentRead(copy.documentRead);
  return copy;
}

function encryptMessage(message) {
  if (!message || typeof message !== "object") return message;
  const copy = { ...message };
  if (copy.content) copy.content = cryptoStore.encryptString(copy.content);
  if (copy.usedMemories) copy.usedMemories = encryptUsedMemories(copy.usedMemories);
  if (Array.isArray(copy.rankedMemories)) copy.rankedMemories = encryptUsedMemories(copy.rankedMemories);
  if (copy.usedCitations) copy.usedCitations = encryptCitations(copy.usedCitations);
  if (copy.documentRead) copy.documentRead = encryptDocumentRead(copy.documentRead);
  return copy;
}

function decryptConversation(conversation) {
  if (!conversation || typeof conversation !== "object") return conversation;
  return {
    ...conversation,
    title: conversation.title ? cryptoStore.decryptString(conversation.title) : conversation.title,
    messages: Array.isArray(conversation.messages) ? conversation.messages.map(decryptMessage) : [],
  };
}

function encryptConversation(conversation) {
  if (!conversation || typeof conversation !== "object") return conversation;
  return {
    ...conversation,
    title: conversation.title ? cryptoStore.encryptString(conversation.title) : conversation.title,
    messages: Array.isArray(conversation.messages) ? conversation.messages.map(encryptMessage) : [],
  };
}

function conversationNeedsEncryption(conversation) {
  if (!conversation) return false;
  if (conversation.title && !cryptoStore.isEncryptedString(conversation.title)) return true;
  for (const message of conversation.messages || []) {
    if (message && message.content && !cryptoStore.isEncryptedString(message.content)) return true;
    if (message && Array.isArray(message.usedMemories)) {
      for (const used of message.usedMemories) {
        if (used && used.text && !cryptoStore.isEncryptedString(used.text)) return true;
      }
    }
    if (message && Array.isArray(message.usedCitations)) {
      for (const citation of message.usedCitations) {
        if (citation && citation.filename && !cryptoStore.isEncryptedString(citation.filename)) return true;
        if (citation && citation.snippet && !cryptoStore.isEncryptedString(citation.snippet)) return true;
        if (citation && citation.text && !cryptoStore.isEncryptedString(citation.text)) return true;
      }
    }
    if (message && message.documentRead && message.documentRead.filename && !cryptoStore.isEncryptedString(message.documentRead.filename)) {
      return true;
    }
  }
  return false;
}

function decryptMemoryRecord(item) {
  if (!item || typeof item !== "object") return item;
  return {
    ...item,
    text: item.text ? cryptoStore.decryptString(item.text) : item.text,
    source: item.source ? cryptoStore.decryptString(item.source) : item.source,
  };
}

function encryptMemoryRecord(item) {
  if (!item || typeof item !== "object") return item;
  return {
    ...item,
    text: item.text ? cryptoStore.encryptString(item.text) : item.text,
    source: item.source ? cryptoStore.encryptString(item.source) : item.source,
  };
}

function decryptStorePayload(parsed) {
  return {
    conversations: Array.isArray(parsed.conversations) ? parsed.conversations.map(decryptConversation) : [],
    memories: Array.isArray(parsed.memories) ? parsed.memories.map(decryptMemoryRecord) : [],
    activeConversationId: parsed.activeConversationId || null,
    migratedToSqlite: Boolean(parsed.migratedToSqlite),
  };
}

function loadStore() {
  ensureDataDir();
  if (!fs.existsSync(STORE_PATH)) {
    const next = emptyStore();
    saveStore(next);
    return next;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
    return decryptStorePayload(parsed);
  } catch (err) {
    const backup = STORE_PATH + ".corrupt-" + Date.now();
    fs.copyFileSync(STORE_PATH, backup);
    const next = emptyStore();
    saveStore(next);
    return next;
  }
}

function saveStore(current) {
  ensureDataDir();
  const payload = {
    conversations: (current.conversations || []).map(encryptConversation),
    memories: current.migratedToSqlite ? [] : (current.memories || []).map(encryptMemoryRecord),
    activeConversationId: current.activeConversationId,
    migratedToSqlite: Boolean(current.migratedToSqlite),
  };
  const tmp = STORE_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  try {
    fs.renameSync(tmp, STORE_PATH);
  } catch (err) {
    fs.copyFileSync(tmp, STORE_PATH);
    fs.unlinkSync(tmp);
  }
}

function migrateStoreEncryption() {
  if (!fs.existsSync(STORE_PATH)) {
    saveStore(store);
    return { changed: 1 };
  }
  const parsed = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
  const conversations = Array.isArray(parsed.conversations) ? parsed.conversations : [];
  const memories = Array.isArray(parsed.memories) ? parsed.memories : [];
  const needs =
    conversations.some(conversationNeedsEncryption) ||
    memories.some((item) => item && item.text && !cryptoStore.isEncryptedString(item.text));
  if (!needs) return { changed: 0 };
  saveStore(store);
  return { changed: 1 };
}

function collapseDuplicateNameMemories(current) {
  const seen = new Set();
  current.memories = current.memories.filter((item) => {
    const name = nameFactValue(item.text);
    if (!name) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    item.text = "The user's name is " + titleCaseName(name) + ".";
    return true;
  });
}

function withStore(mutator) {
  const run = writeChain.then(async () => {
    const result = await mutator(store);
    saveStore(store);
    return result;
  });
  writeChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function sendJson(res, status, body, extraHeaders) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(extraHeaders || {}),
  });
  res.end(payload);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const error = new Error("Request too large");
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function readBody(req) {
  return readRawBody(req, 1_000_000).then((rawBuffer) => {
    const raw = rawBuffer.toString("utf8");
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new Error("Invalid JSON");
    }
  });
}

function multipartBoundary(contentType) {
  const match = String(contentType || "").match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  return match ? String(match[1] || match[2] || "").trim() : "";
}

function parseMultipartForm(buffer, contentType) {
  const boundary = multipartBoundary(contentType);
  if (!boundary) {
    const error = new Error("The upload is missing a multipart boundary.");
    error.status = 400;
    throw error;
  }
  const source = buffer.toString("latin1");
  const parts = source.split("--" + boundary);
  const fields = {};
  let file = null;
  for (const part of parts) {
    if (!part || part === "--" || part === "--\r\n" || part === "--\n") continue;
    const splitAt = part.indexOf("\r\n\r\n") >= 0 ? part.indexOf("\r\n\r\n") : part.indexOf("\n\n");
    if (splitAt < 0) continue;
    const headerBlock = part.slice(0, splitAt);
    let body = part.slice(splitAt + (part.indexOf("\r\n\r\n") >= 0 ? 4 : 2));
    if (body.endsWith("\r\n")) body = body.slice(0, -2);
    else if (body.endsWith("\n")) body = body.slice(0, -1);
    if (body.endsWith("--")) body = body.slice(0, -2);
    const disposition = headerBlock.match(/content-disposition:\s*form-data;([^\r\n]+)/i);
    if (!disposition) continue;
    const nameMatch = disposition[1].match(/name="([^"]+)"/i);
    const fileMatch = disposition[1].match(/filename="([^"]*)"/i);
    const fieldName = nameMatch ? nameMatch[1] : "";
    if (fileMatch || fieldName === "file" || fieldName === "document") {
      file = {
        filename: fileMatch ? fileMatch[1] : "",
        buffer: Buffer.from(body, "latin1"),
      };
      continue;
    }
    if (fieldName) {
      fields[fieldName] = Buffer.from(body, "latin1").toString("utf8");
    }
  }
  return { fields, file };
}

function parseMultipart(buffer, contentType) {
  const parsed = parseMultipartForm(buffer, contentType);
  if (parsed.file) {
    return parsed.file;
  }
  const error = new Error("The upload did not include a document file.");
  error.status = 400;
  throw error;
}

function documentReadBudget() {
  const raw = Number(process.env.MNEMOS_DOCUMENT_READ_CHARS || DEFAULT_DOCUMENT_READ_CHARS);
  if (!Number.isFinite(raw) || raw < 80) return DEFAULT_DOCUMENT_READ_CHARS;
  return Math.floor(raw);
}

async function readChatRequest(req) {
  const contentType = String(req.headers["content-type"] || "");
  const raw = await readRawBody(req, MAX_CHAT_BYTES);
  if (contentType.includes("multipart/form-data")) {
    const parsed = parseMultipartForm(raw, contentType);
    const file = parsed.file
      ? { filename: safeFilename(parsed.file.filename), buffer: parsed.file.buffer }
      : null;
    return {
      conversationId: parsed.fields.conversationId || null,
      message: parsed.fields.message || "",
      file,
    };
  }
  let body = {};
  if (raw.length) {
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch (err) {
      const error = new Error("Invalid JSON");
      error.status = 400;
      throw error;
    }
  }
  let file = null;
  if (body && body.contentBase64 && body.filename) {
    file = {
      filename: safeFilename(body.filename),
      buffer: Buffer.from(String(body.contentBase64), "base64"),
    };
  }
  return {
    conversationId: (body && body.conversationId) || null,
    message: (body && body.message) || "",
    file,
  };
}

async function readDocumentUpload(req) {
  const contentType = String(req.headers["content-type"] || "");
  const raw = await readRawBody(req, MAX_UPLOAD_BYTES);
  if (contentType.includes("multipart/form-data")) {
    const parsed = parseMultipart(raw, contentType);
    return { filename: safeFilename(parsed.filename), buffer: parsed.buffer };
  }
  if (contentType.includes("application/json") || (!contentType && raw.length && raw[0] === 0x7b)) {
    let body;
    try {
      body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    } catch (err) {
      const error = new Error("Invalid JSON");
      error.status = 400;
      throw error;
    }
    const filename = safeFilename(body.filename || req.headers["x-filename"] || "");
    if (!body.contentBase64) {
      const error = new Error("JSON uploads must include filename and contentBase64.");
      error.status = 400;
      throw error;
    }
    return { filename, buffer: Buffer.from(String(body.contentBase64), "base64") };
  }
  const headerName = req.headers["x-filename"] || "";
  if (!headerName) {
    const error = new Error("Upload a .md, .txt, or .pdf file.");
    error.status = 400;
    throw error;
  }
  return { filename: safeFilename(headerName), buffer: raw };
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

function embeddingUnavailableError(detail) {
  const error = new Error(
    detail ||
      "The local embedding model " +
        EMBED_MODEL +
        " is unavailable. Pull it with: ollama pull " +
        EMBED_MODEL
  );
  error.status = 503;
  return error;
}

function encryptionStatus() {
  const dbStatus = memoryStore ? memoryStore.encryptionStatus() : null;
  const documentStatus = documentStore ? documentStore.encryptionStatus() : null;
  let conversationsEncrypted = true;
  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
      conversationsEncrypted = !(parsed.conversations || []).some(conversationNeedsEncryption);
    } catch (err) {
      conversationsEncrypted = false;
    }
  }
  return {
    atRest:
      Boolean(cryptoStore) &&
      Boolean(dbStatus && dbStatus.atRest) &&
      Boolean(documentStatus && documentStatus.atRest) &&
      conversationsEncrypted,
    algorithm: "AES-256-GCM",
    keyProtection: "Windows DPAPI CurrentUser",
    keyFile: KEY_PATH,
    keyCreatedThisBoot: masterKeyCreated,
    memories: dbStatus,
    documents: documentStatus,
    conversationsEncrypted,
    migratedMemories: encryptionMigration.memories,
    migratedConversations: encryptionMigration.conversations,
    vacuumed: encryptionMigration.vacuumed,
    leftoverUnencryptedBackups: leftoverUnencryptedBackups(),
  };
}

function withEncryption(health) {
  return {
    ...health,
    encryption: encryptionStatus(),
  };
}

async function getHealth() {
  try {
    const tags = await ollamaFetch("/api/tags", { timeoutMs: 5000 });
    if (!tags.ok) {
      return withEncryption({
        ok: false,
        ollama: false,
        model: false,
        embedding: false,
        error: "Ollama responded with HTTP " + tags.status + ". Is the server running?",
      });
    }
    const models = (tags.json && tags.json.models) || [];
    const names = models.map((m) => m.name || m.model);
    const hasModel = names.some((name) => modelMatches(name, MODEL));
    const hasEmbedding = names.some((name) => modelMatches(name, EMBED_MODEL));
    if (!hasModel) {
      return withEncryption({
        ok: false,
        ollama: true,
        model: false,
        embedding: hasEmbedding,
        error: "Ollama is running, but the model " + MODEL + " is missing. Pull it with: ollama pull " + MODEL,
        models: names,
      });
    }
    if (!hasEmbedding) {
      return withEncryption({
        ok: false,
        ollama: true,
        model: true,
        embedding: false,
        modelName: MODEL,
        embeddingModel: EMBED_MODEL,
        error:
          "Ollama is running, but the embedding model " +
          EMBED_MODEL +
          " is missing. Pull it with: ollama pull " +
          EMBED_MODEL,
        models: names,
      });
    }
    return withEncryption({
      ok: true,
      ollama: true,
      model: true,
      embedding: true,
      modelName: MODEL,
      embeddingModel: EMBED_MODEL,
      models: names,
    });
  } catch (err) {
    const reason = err && err.name === "AbortError" ? "timed out" : err.message || "connection failed";
    return withEncryption({
      ok: false,
      ollama: false,
      model: false,
      embedding: false,
      error: "Cannot reach Ollama at " + OLLAMA_URL + " (" + reason + "). Start Ollama and try again.",
    });
  }
}

function extractHeuristicFacts(message) {
  const facts = [];
  const text = String(message || "").trim();
  if (!text) return facts;

  const nameMatch = text.match(
    /\b(?:my name is|i am called|i'm called|call me|remember that my name is)\s+([A-Za-z][A-Za-z' -]{0,40})/i
  );
  if (nameMatch) {
    const name = nameMatch[1].replace(/[.!,;:]+$/, "").trim();
    if (name) facts.push("The user's name is " + name + ".");
  }

  const rememberMatch = text.match(/^\s*remember(?:\s+that)?\s+(.+)$/i);
  if (rememberMatch) {
    const remembered = rememberMatch[1].replace(/[.]+$/, "").trim();
    if (remembered && !/^my name is\b/i.test(remembered)) {
      facts.push(remembered.charAt(0).toUpperCase() + remembered.slice(1) + (remembered.endsWith(".") ? "" : "."));
    }
  }

  return facts.map(normalizeFact).filter(Boolean);
}

function parseJsonObject(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch (inner) {
        return null;
      }
    }
    return null;
  }
}

async function extractFactsWithModel(message) {
  const result = await ollamaFetch("/api/chat", {
    method: "POST",
    timeoutMs: 90000,
    body: {
      model: MODEL,
      stream: false,
      format: {
        type: "object",
        properties: {
          facts: {
            type: "array",
            items: { type: "string" },
          },
        },
        required: ["facts"],
      },
      options: { temperature: 0 },
      messages: [
        {
          role: "system",
          content:
            "Extract durable facts the user stated about themselves, their preferences, tasks, or people they mention. " +
            "Return JSON only: {\"facts\":[\"...\"]}. Use short third-person sentences. " +
            "If the user stated no lasting fact, return {\"facts\":[]}. Do not invent facts. Do not store questions.",
        },
        { role: "user", content: message },
      ],
    },
  });
  if (!result.ok || !result.json || !result.json.message) return [];
  const parsed = parseJsonObject(result.json.message.content);
  if (!parsed || !Array.isArray(parsed.facts)) return [];
  return parsed.facts.map(normalizeFact).filter((fact) => fact.length >= 3 && fact.length <= 240);
}

async function requireEmbeddingHealth() {
  const health = await getHealth();
  if (!health.ok) {
    const error = new Error(health.error);
    error.status = 503;
    error.health = health;
    throw error;
  }
  return health;
}

async function embedDocument(text) {
  try {
    return await embedWithOllama(ollamaFetch, text, "document");
  } catch (err) {
    throw embeddingUnavailableError(err.message);
  }
}

async function embedQuery(text) {
  try {
    return await embedWithOllama(ollamaFetch, text, "query");
  } catch (err) {
    throw embeddingUnavailableError(err.message);
  }
}

async function upsertMemories(facts, sourceMessage) {
  const added = [];
  for (const fact of facts) {
    const cleaned = normalizeFact(fact);
    if (!cleaned) continue;
    let storedText = cleaned;
    const incomingName = nameFactValue(cleaned);
    if (incomingName) {
      storedText = "The user's name is " + titleCaseName(incomingName) + ".";
    }
    const existing = memoryStore.findDuplicate(storedText);
    if (existing) {
      const nextText = preferMemoryText(existing.text, storedText);
      const classified = classifyMemory(nextText, existing.type);
      const vector = await embedDocument(nextText);
      memoryStore.updateRow(existing.id, {
        text: nextText,
        source: sourceMessage || existing.source,
        updatedAt: nowIso(),
        tags: classified.tags,
        type: existing.type || classified.type,
        importance: existing.baseImportance || existing.importance || classified.importance,
        baseImportance: existing.baseImportance || existing.importance || classified.importance,
        recallCount: existing.recallCount,
        lastRecalledAt: existing.lastRecalledAt,
        embeddingBlob: encodeEmbedding(vector),
        embeddingDim: vector.length,
        embeddingModel: EMBED_MODEL,
      });
      continue;
    }
    const vector = await embedDocument(storedText);
    const record = buildMemoryRecord(
      {
        text: storedText,
        source: sourceMessage,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      },
      vector,
      EMBED_MODEL
    );
    memoryStore.insertMemory(record);
    added.push(memoryStore.getPublic(record.id));
  }
  return added;
}

async function retrieveMemories(query, queryVector) {
  const listed = memoryStore.listPublic();
  if (!listed.length) {
    return { used: [], ranked: [], weights: null };
  }
  const missing = memoryStore.listRows().some((row) => !decodeEmbedding(row.embedding));
  if (missing) {
    await backfillEmbeddings();
  }
  const vector = queryVector || (await embedQuery(query));
  return memoryStore.rankMemories(query, vector);
}

async function retrieveDocumentChunks(queryVector) {
  if (!documentStore || !documentStore.chunkCount()) return [];
  return documentStore.rankChunks(queryVector);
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
  };
}

function getConversation(id) {
  return store.conversations.find((item) => item.id === id) || null;
}

function ensureActiveConversation() {
  let conversation = store.activeConversationId ? getConversation(store.activeConversationId) : null;
  if (!conversation) {
    conversation = {
      id: randomUUID(),
      title: "New chat",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      messages: [],
    };
    store.conversations.unshift(conversation);
    store.activeConversationId = conversation.id;
  }
  return conversation;
}

function conversationSummary(conversation) {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    messageCount: conversation.messages.length,
  };
}

function publicState() {
  const conversation = ensureActiveConversation();
  return {
    conversations: store.conversations.map(conversationSummary),
    activeConversationId: conversation.id,
    messages: conversation.messages,
    memories: memoryStore.listPublic(),
    documents: documentStore ? documentStore.listPublic() : [],
    pendingDocumentRead: pendingDocumentRead
      ? {
          filename: pendingDocumentRead.filename,
          characters: pendingDocumentRead.characters,
          extracted: true,
          stored: false,
        }
      : null,
    model: MODEL,
    embeddingModel: EMBED_MODEL,
    encryption: encryptionStatus(),
    storage: {
      conversations: STORE_PATH,
      memories: DB_PATH,
      key: KEY_PATH,
    },
  };
}

function titleFromMessage(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "New chat";
  return clean.length > 42 ? clean.slice(0, 42) + "…" : clean;
}

async function modelReply(messages, options) {
  const result = await ollamaFetch("/api/chat", {
    method: "POST",
    timeoutMs: (options && options.timeoutMs) || 180000,
    body: {
      model: MODEL,
      stream: false,
      options: {
        temperature: options && options.temperature != null ? options.temperature : 0.2,
        num_ctx: (options && options.numCtx) || 8192,
        num_predict: (options && options.numPredict) || 700,
      },
      messages,
    },
  });
  if (!result.ok) {
    const detail =
      (result.json && (result.json.error || result.json.message)) ||
      result.text ||
      "HTTP " + result.status;
    const error = new Error(String(detail));
    error.status = result.status;
    throw error;
  }
  const content = result.json && result.json.message && result.json.message.content;
  if (!content) {
    throw new Error("Ollama returned an empty reply.");
  }
  return String(content).trim();
}

async function readFullDocumentWithModel(extracted) {
  const budget = documentReadBudget();
  const sections = splitDocumentForRead(extracted.text, budget);
  if (!sections.length) {
    const error = new Error("The document is empty.");
    error.status = 400;
    throw error;
  }
  if (sections.length === 1) {
    return {
      characters: extracted.text.length,
      sections: 1,
      modelReads: 0,
      notes: extracted.text,
      coveredChars: extracted.text.length,
      usedFullText: true,
    };
  }
  const notes = [];
  for (let index = 0; index < sections.length; index += 1) {
    const note = await modelReply(
      [
        {
          role: "system",
          content:
            "You are Mnemos, a local assistant. Read this document section completely. " +
            "Write compact notes that keep every name, date, heading, number, and claim from this section. " +
            "Do not repeat the section verbatim and do not add facts that are not in the section.",
        },
        {
          role: "user",
          content:
            "Document: " +
            extracted.filename +
            "\nSection " +
            (index + 1) +
            " of " +
            sections.length +
            " covering characters " +
            String(
              sections.slice(0, index).reduce((sum, part) => sum + part.length, 0) + 1
            ) +
            "-" +
            String(sections.slice(0, index + 1).reduce((sum, part) => sum + part.length, 0)) +
            " of " +
            extracted.text.length +
            ".\n\n" +
            sections[index],
        },
      ],
      {
        temperature: 0,
        numCtx: Math.min(32768, Math.max(8192, Math.ceil(budget / 3) + 2048)),
        numPredict: 450,
        timeoutMs: 120000,
      }
    );
    notes.push("Section " + (index + 1) + " of " + sections.length + ":\n" + note);
  }
  return {
    characters: extracted.text.length,
    sections: sections.length,
    modelReads: sections.length,
    notes: notes.join("\n\n"),
    coveredChars: sections.reduce((sum, part) => sum + part.length, 0),
  };
}

async function chatWithModel(conversation, userText, memories, citations, documentRead) {
  const history = conversation.messages.slice(-MAX_HISTORY).map((msg) => ({
    role: msg.role,
    content: msg.content,
  }));
  const memoryBlock = memories.length
    ? memories.map((item) => "- " + item.text).join("\n")
    : "- (none retrieved)";
  const citationBlock = (citations || []).length
    ? citations
        .map((item, index) => {
          const label = item.section || item.heading || item.pageLabel || "excerpt";
          return (
            "[" +
            (index + 1) +
            "] " +
            item.filename +
            " — " +
            label +
            " (similarity " +
            item.similarity +
            ")\n" +
            item.text
          );
        })
        .join("\n\n")
    : "(none retrieved)";
  const messages = [
    {
      role: "system",
      content:
        "You are Mnemos, a local assistant running on this computer. " +
        "Use the stored memories when they are relevant. " +
        "If the user asks about something covered by a memory, answer from that memory. " +
        "Use document excerpts when they answer the question, and mention the filename and section or page. " +
        (documentRead
          ? documentRead.usedFullText
            ? "The attached document text is included in full below. Read all of it before answering. Chunks are stored only after this reply. "
            : "The attached document was read in full, section by section, before any chunks were stored. Answer from those full-document notes. "
          : "") +
        "If neither memories nor documents cover the question, say so instead of inventing details. " +
        "Do not mention the memory list unless it helps. Be concise and clear.\n\n" +
        "Relevant memories:\n" +
        memoryBlock +
        "\n\nDocument excerpts:\n" +
        citationBlock +
        (documentRead
          ? (documentRead.usedFullText ? "\n\nFull document text for " : "\n\nFull-document notes for ") +
            documentRead.filename +
            " (" +
            documentRead.characters +
            " characters, " +
            documentRead.sections +
            " section" +
            (documentRead.sections === 1 ? "" : "s") +
            "):\n" +
            documentRead.notes
          : ""),
    },
    ...history,
    { role: "user", content: userText },
  ];
  return modelReply(messages, {
    temperature: 0.4,
    numCtx: documentRead && documentRead.usedFullText ? 16384 : 8192,
    numPredict: 700,
    timeoutMs: 120000,
  });
}

async function storeParsedDocument(parsed, byteSize) {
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
  return documentStore.insertDocument({
    filename: parsed.filename,
    mime: parsed.mime,
    byteSize,
    createdAt,
    updatedAt: createdAt,
    chunks,
  });
}

async function handleChat(body) {
  await requireEmbeddingHealth();
  const attached = body && body.file ? body.file : null;
  const typed = String((body && body.message) || "").trim();
  if (!typed && !attached) {
    const error = new Error("Message is empty.");
    error.status = 400;
    throw error;
  }
  const text = typed || DEFAULT_ATTACH_PROMPT;
  let extracted = null;
  if (attached) {
    extracted = extractDocumentText(attached.filename, attached.buffer);
  }
  const displayText = attached
    ? "Attached " + extracted.filename + (typed ? "\n" + typed : "\n" + DEFAULT_ATTACH_PROMPT)
    : text;

  const conversationId = (body && body.conversationId) || store.activeConversationId;
  return withStore(async () => {
    let conversation = conversationId ? getConversation(conversationId) : null;
    if (!conversation) conversation = ensureActiveConversation();
    store.activeConversationId = conversation.id;

    const userMessage = {
      id: randomUUID(),
      role: "user",
      content: displayText,
      createdAt: nowIso(),
    };
    conversation.messages.push(userMessage);
    if (conversation.messages.filter((m) => m.role === "user").length === 1) {
      conversation.title = titleFromMessage(attached ? extracted.filename : text);
    }
    conversation.updatedAt = nowIso();

    const factSource = typed;
    let addedMemories = [];
    if (factSource) {
      const heuristicFacts = extractHeuristicFacts(factSource);
      let modelFacts = [];
      try {
        modelFacts = await extractFactsWithModel(factSource);
      } catch (err) {
        modelFacts = [];
      }
      addedMemories = await upsertMemories([...heuristicFacts, ...modelFacts], factSource);
    }
    saveStore(store);
    const queryVector = await embedQuery(text);
    const retrieval = await retrieveMemories(text, queryVector);
    const memories = retrieval.used;
    const citedChunks = await retrieveDocumentChunks(queryVector);
    const citations = citedChunks.map(publicCitation);
    let fullRead = null;
    try {
      if (extracted) {
        pendingDocumentRead = {
          filename: extracted.filename,
          characters: extracted.text.length,
        };
        fullRead = await readFullDocumentWithModel(extracted);
      }
      const replyBody = await chatWithModel(conversation, text, memories, citedChunks, fullRead
        ? {
            filename: extracted.filename,
            characters: fullRead.characters,
            sections: fullRead.sections,
            notes: fullRead.notes,
            usedFullText: Boolean(fullRead.usedFullText),
          }
        : null);
      let storedDocument = null;
      if (extracted) {
        const parsed = parseDocument(attached.filename, attached.buffer);
        storedDocument = await storeParsedDocument(parsed, attached.buffer.length);
      }
      const reply = extracted
        ? "I read the full document " +
          extracted.filename +
          " (" +
          fullRead.characters +
          " characters, " +
          fullRead.sections +
          " section" +
          (fullRead.sections === 1 ? "" : "s") +
          ") before storing " +
          storedDocument.chunkCount +
          " overlapping chunks.\n\n" +
          replyBody
        : replyBody;
      const recalledAt = nowIso();
      const boosted = memoryStore.recordRecalls(
        memories.map((item) => item.id),
        recalledAt
      );
      const boostedById = new Map(boosted.map((item) => [item.id, item]));
      const usedMemories = memories.map((item) => {
        const latest = boostedById.get(item.id);
        if (!latest) return item;
        return {
          ...item,
          recallCount: latest.recallCount,
          lastRecalledAt: latest.lastRecalledAt,
        };
      });
      const documentRead = extracted
        ? {
            filename: extracted.filename,
            characters: fullRead.characters,
            sections: fullRead.sections,
            modelReads: fullRead.modelReads,
            coveredChars: fullRead.coveredChars,
            storedAfterRead: true,
            chunkCount: storedDocument.chunkCount,
            documentId: storedDocument.id,
          }
        : null;
      const assistantMessage = {
        id: randomUUID(),
        role: "assistant",
        content: reply,
        createdAt: nowIso(),
        memoriesUsed: usedMemories.map((item) => item.id),
        usedMemories,
        usedCitations: citations,
        documentRead,
        ranking: {
          weights: retrieval.weights,
          considered: retrieval.ranked.length,
          related: (retrieval.related || []).length,
          documents: citations.length,
        },
      };
      conversation.messages.push(assistantMessage);
      conversation.updatedAt = nowIso();
      pendingDocumentRead = null;

      return {
        conversationId: conversation.id,
        userMessage,
        assistantMessage,
        memories: memoryStore.listPublic(),
        documents: documentStore.listPublic(),
        document: storedDocument,
        documentRead,
        addedMemories,
        usedMemories,
        usedCitations: citations,
        conversations: store.conversations.map(conversationSummary),
      };
    } catch (err) {
      pendingDocumentRead = null;
      conversation.updatedAt = nowIso();
      saveStore(store);
      throw err;
    }
  });
}

async function ingestDocument(req) {
  await requireEmbeddingHealth();
  const upload = await readDocumentUpload(req);
  const parsed = parseDocument(upload.filename, upload.buffer);
  const document = await storeParsedDocument(parsed, upload.buffer.length);
  return { document, documents: documentStore.listPublic() };
}

async function addMemoryFromBody(body) {
  await requireEmbeddingHealth();
  const text = normalizeFact(body && body.text);
  if (!text) {
    const error = new Error("Memory text is empty.");
    error.status = 400;
    throw error;
  }
  const existing = memoryStore.findDuplicate(text);
  const vector = await embedDocument(text);
  if (existing) {
    const classified = classifyMemory(text, body.type || existing.type);
    const updated = memoryStore.updateRow(existing.id, {
      text: preferMemoryText(existing.text, text),
      source: body.source || existing.source || "manual",
      updatedAt: nowIso(),
      tags: Array.isArray(body.tags) && body.tags.length ? parseTags(body.tags) : classified.tags,
      type: body.type || existing.type || classified.type,
      importance: body.importance == null ? existing.baseImportance || existing.importance : body.importance,
      baseImportance: body.importance == null ? existing.baseImportance || existing.importance : body.importance,
      recallCount: existing.recallCount,
      lastRecalledAt: existing.lastRecalledAt,
      embeddingBlob: encodeEmbedding(vector),
      embeddingDim: vector.length,
      embeddingModel: EMBED_MODEL,
    });
    return { memory: updated, memories: memoryStore.listPublic(), updated: true };
  }
  const record = buildMemoryRecord(
    {
      text,
      source: (body && body.source) || "manual",
      type: body && body.type,
      tags: body && body.tags,
      importance: body && body.importance,
    },
    vector,
    EMBED_MODEL
  );
  const memory = memoryStore.insertMemory(record);
  return { memory, memories: memoryStore.listPublic(), updated: false };
}

async function editMemory(id, body) {
  await requireEmbeddingHealth();
  const existing = memoryStore.getPublic(id);
  if (!existing) {
    const error = new Error("Memory not found.");
    error.status = 404;
    throw error;
  }
  const text = normalizeFact(body && body.text != null ? body.text : existing.text);
  if (!text) {
    const error = new Error("Memory text is empty.");
    error.status = 400;
    throw error;
  }
  const duplicate = memoryStore.findDuplicate(text, id);
  if (duplicate) {
    const error = new Error("Another memory already stores that fact.");
    error.status = 409;
    throw error;
  }
  const classified = classifyMemory(text, body && body.type);
  const tags =
    body && Array.isArray(body.tags)
      ? parseTags(body.tags)
      : body && typeof body.tags === "string"
        ? parseTags(body.tags)
        : classified.tags;
  const importance =
    body && body.importance != null && body.importance !== ""
      ? Number(body.importance)
      : classified.importance;
  const vector = await embedDocument(text);
  const memory = memoryStore.updateRow(id, {
    text,
    source: existing.source,
    updatedAt: nowIso(),
    tags,
    type: (body && body.type) || classified.type,
    importance,
    baseImportance: importance,
    recallCount: existing.recallCount,
    lastRecalledAt: existing.lastRecalledAt,
    embeddingBlob: encodeEmbedding(vector),
    embeddingDim: vector.length,
    embeddingModel: EMBED_MODEL,
  });
  return { memory, memories: memoryStore.listPublic() };
}

function localDateStamp(date) {
  const value = date || new Date();
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}

function buildExport() {
  return {
    app: "Mnemos",
    exportedAt: nowIso(),
    encryption: {
      algorithm: "AES-256-GCM",
      keyProtection: "Windows DPAPI CurrentUser",
    },
    memories: memoryStore.listPublic().map((memory) => ({
      id: memory.id,
      text: memory.text,
      type: memory.type,
      tags: memory.tags,
      importance: memory.importance,
      baseImportance: memory.baseImportance,
      effectiveImportance: memory.effectiveImportance,
      recallCount: memory.recallCount,
      lastRecalledAt: memory.lastRecalledAt,
      lifecycle: memory.lifecycle,
      source: memory.source,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
      embedding: memory.embedding,
    })),
    conversations: store.conversations.map((conversation) => ({
      id: conversation.id,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      messages: conversation.messages,
    })),
    documents: documentStore ? documentStore.listExport() : [],
    activeConversationId: store.activeConversationId,
  };
}

function evalModeFromBody(body) {
  const raw = String((body && (body.mode || body.kind)) || "full")
    .trim()
    .toLowerCase();
  if (raw === "retrieval-only" || raw === "retrieval" || raw === "retrieval_only") return "retrieval-only";
  if (raw === "full" || raw === "") return "full";
  const error = new Error('Eval mode must be "retrieval-only" or "full".');
  error.status = 400;
  throw error;
}

function runEvalProcess(mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, "eval", "run-eval.js"), "--mode", mode], {
      cwd: ROOT,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) {
        const error = new Error(output.trim() || "Eval run failed with exit code " + code + ".");
        error.status = 500;
        reject(error);
        return;
      }
      resolve(output);
    });
  });
}

async function handleEvalRun(body) {
  if (evalRun.running) {
    const error = new Error("An eval run is already in progress.");
    error.status = 409;
    throw error;
  }
  const mode = evalModeFromBody(body);
  evalRun = { running: true, mode, startedAt: nowIso() };
  try {
    await runEvalProcess(mode);
    const report = readLatestReport();
    if (!report) {
      const error = new Error("The eval finished without writing a report.");
      error.status = 500;
      throw error;
    }
    return report;
  } finally {
    evalRun = { running: false, mode: null, startedAt: null };
  }
}

function sendExport(res) {
  const filename = "mnemos-export-" + localDateStamp() + ".json";
  const payload = JSON.stringify(buildExport(), null, 2);
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": 'attachment; filename="' + filename + '"',
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function wipeAll(body) {
  if (!body || body.confirm !== WIPE_CONFIRM) {
    const error = new Error('Wipe requires an explicit confirmation payload: { "confirm": "WIPE" }.');
    error.status = 400;
    throw error;
  }
  return withStore(async () => {
    if (documentStore) documentStore.clearAll();
    memoryStore.clearAll();
    store.conversations = [];
    store.memories = [];
    store.activeConversationId = null;
    store.migratedToSqlite = true;
    return {
      wiped: true,
      memories: [],
      conversations: [],
      documents: [],
      vacuumed: true,
    };
  });
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const relative = urlPath === "/" ? "/index.html" : urlPath;
  const filePath = path.normalize(path.join(PUBLIC_DIR, relative));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
}

async function migrateFromJson() {
  if (memoryStore.getMeta("migrated") === "1" || store.migratedToSqlite) {
    store.migratedToSqlite = true;
    memoryStore.setMeta("migrated", "1");
    return { migrated: false, imported: 0 };
  }
  if (!fs.existsSync(STORE_BACKUP_PATH) && fs.existsSync(STORE_PATH)) {
    fs.copyFileSync(STORE_PATH, STORE_BACKUP_PATH);
  }
  const migrationBag = { memories: Array.isArray(store.memories) ? store.memories.slice() : [] };
  collapseDuplicateNameMemories(migrationBag);
  const sourceMemories = migrationBag.memories;
  let imported = 0;
  for (const item of sourceMemories) {
    const text = normalizeFact(item && item.text);
    if (!text) continue;
    const duplicate = memoryStore.findDuplicate(text);
    if (duplicate) {
      const nextText = preferMemoryText(duplicate.text, text);
      if (nextText !== duplicate.text) {
        memoryStore.updateRow(duplicate.id, {
          text: nextText,
          source: duplicate.source,
          updatedAt: item.updatedAt || duplicate.updatedAt,
          tags: duplicate.tags,
          type: duplicate.type,
          importance: duplicate.baseImportance || duplicate.importance,
          baseImportance: duplicate.baseImportance || duplicate.importance,
          recallCount: duplicate.recallCount,
          lastRecalledAt: duplicate.lastRecalledAt,
          embeddingBlob: null,
          embeddingDim: null,
          embeddingModel: null,
        });
      }
      continue;
    }
    const classified = classifyMemory(text);
    memoryStore.insertMemory({
      id: item.id || randomUUID(),
      text: nameFactValue(text) ? "The user's name is " + titleCaseName(nameFactValue(text)) + "." : text,
      source: item.source || "",
      createdAt: item.createdAt || nowIso(),
      updatedAt: item.updatedAt || item.createdAt || nowIso(),
      tags: classified.tags,
      type: classified.type,
      importance: classified.importance,
      baseImportance: classified.importance,
      recallCount: 0,
      lastRecalledAt: null,
      embeddingBlob: null,
      embeddingDim: null,
      embeddingModel: null,
    });
    imported += 1;
  }
  store.memories = [];
  store.migratedToSqlite = true;
  memoryStore.setMeta("migrated", "1");
  memoryStore.setMeta("migratedAt", nowIso());
  saveStore(store);
  return { migrated: true, imported };
}

function refreshStoredTags() {
  for (const row of memoryStore.listRows()) {
    const tags = extractTags(row.text);
    const current = parseTags(row.tags);
    if (JSON.stringify(tags) === JSON.stringify(current)) continue;
    memoryStore.updateRow(row.id, {
      text: row.text,
      source: row.source,
      updatedAt: row.updated_at,
      tags,
      type: row.type,
      importance: row.base_importance != null ? row.base_importance : row.importance,
      baseImportance: row.base_importance != null ? row.base_importance : row.importance,
      recallCount: row.recall_count,
      lastRecalledAt: row.last_recalled_at,
      embeddingBlob: row.embedding,
      embeddingDim: row.embedding_dim,
      embeddingModel: row.embedding_model,
    });
  }
}

function collapseStoredDuplicates() {
  const kept = [];
  for (const memory of memoryStore.listPublic()) {
    const duplicate = kept.find((item) => sameFact(item.text, memory.text));
    if (!duplicate) {
      kept.push(memory);
      continue;
    }
    const memoryTime = Date.parse(memory.updatedAt || memory.createdAt || 0);
    const duplicateTime = Date.parse(duplicate.updatedAt || duplicate.createdAt || 0);
    const keep = memoryTime >= duplicateTime ? memory : duplicate;
    const drop = keep.id === memory.id ? duplicate : memory;
    if (keep.id === memory.id) {
      kept[kept.indexOf(duplicate)] = memory;
    }
    memoryStore.deleteMemory(drop.id);
  }
}

async function backfillEmbeddings() {
  const health = await getHealth();
  if (!health.embedding) {
    return { updated: 0, skipped: true, reason: health.error };
  }
  let updated = 0;
  for (const row of memoryStore.listRows()) {
    if (decodeEmbedding(row.embedding) && row.embedding_model === EMBED_MODEL) continue;
    const vector = await embedDocument(row.text);
    memoryStore.updateRow(row.id, {
      text: row.text,
      source: row.source,
      updatedAt: row.updated_at,
      tags: parseTags(row.tags),
      type: row.type,
      importance: row.base_importance != null ? row.base_importance : row.importance,
      baseImportance: row.base_importance != null ? row.base_importance : row.importance,
      recallCount: row.recall_count,
      lastRecalledAt: row.last_recalled_at,
      embeddingBlob: encodeEmbedding(vector),
      embeddingDim: vector.length,
      embeddingModel: EMBED_MODEL,
    });
    updated += 1;
  }
  return { updated, skipped: false };
}

function initStorage() {
  ensureDataDir();
  const loaded = loadOrCreateMasterKey(KEY_PATH);
  cryptoStore = createCrypto(loaded.key);
  masterKeyCreated = loaded.created;
  store = loadStore();
  collapseDuplicateNameMemories(store);
  memoryStore = openMemoryStore(DB_PATH, { crypto: cryptoStore });
  documentStore = openDocumentStore(memoryStore, { crypto: cryptoStore });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://" + HOST + ":" + PORT);
  try {
    if (req.method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, await getHealth());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      sendJson(res, 200, publicState());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/export") {
      sendExport(res);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/eval/latest") {
      const report = readLatestReport();
      sendJson(res, 200, {
        report,
        running: evalRun.running,
        mode: evalRun.mode,
        startedAt: evalRun.startedAt,
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/eval/run") {
      const body = await readBody(req);
      const report = await handleEvalRun(body);
      sendJson(res, 200, { report, running: false });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/wipe") {
      const body = await readBody(req);
      const result = await wipeAll(body);
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/documents") {
      sendJson(res, 200, { documents: documentStore.listPublic() });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/documents/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/documents/".length));
      const document = documentStore.getPublic(id, true);
      if (!document) {
        sendJson(res, 404, { error: "Document not found." });
        return;
      }
      sendJson(res, 200, { document });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/documents") {
      const result = await withStore(async () => ingestDocument(req));
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/documents/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/documents/".length));
      const result = await withStore(async () => {
        const removed = documentStore.deleteDocument(id);
        if (!removed) {
          const error = new Error("Document not found.");
          error.status = 404;
          throw error;
        }
        return { documents: documentStore.listPublic() };
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/memories") {
      sendJson(res, 200, { memories: memoryStore.listPublic() });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/memories/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/memories/".length));
      const memory = memoryStore.getPublic(id);
      if (!memory) {
        sendJson(res, 404, { error: "Memory not found." });
        return;
      }
      sendJson(res, 200, { memory });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/memories") {
      const body = await readBody(req);
      const result = await withStore(async () => addMemoryFromBody(body));
      sendJson(res, 200, result);
      return;
    }
    if ((req.method === "PATCH" || req.method === "PUT") && url.pathname.startsWith("/api/memories/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/memories/".length));
      const body = await readBody(req);
      const result = await withStore(async () => editMemory(id, body));
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/conversations") {
      const created = await withStore(async () => {
        const conversation = {
          id: randomUUID(),
          title: "New chat",
          createdAt: nowIso(),
          updatedAt: nowIso(),
          messages: [],
        };
        store.conversations.unshift(conversation);
        store.activeConversationId = conversation.id;
        return publicState();
      });
      sendJson(res, 200, created);
      return;
    }
    if (req.method === "POST" && url.pathname.startsWith("/api/conversations/") && url.pathname.endsWith("/select")) {
      const id = url.pathname.split("/")[3];
      const selected = await withStore(async () => {
        const conversation = getConversation(id);
        if (!conversation) {
          const error = new Error("Conversation not found.");
          error.status = 404;
          throw error;
        }
        store.activeConversationId = conversation.id;
        return publicState();
      });
      sendJson(res, 200, selected);
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/memories/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/memories/".length));
      const result = await withStore(async () => {
        const removed = memoryStore.deleteMemory(id);
        if (!removed) {
          const error = new Error("Memory not found.");
          error.status = 404;
          throw error;
        }
        return { memories: memoryStore.listPublic() };
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await readChatRequest(req);
      const result = await handleChat(body);
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "GET") {
      serveStatic(req, res);
      return;
    }
    sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    const status = err.status || 500;
    sendJson(res, status, {
      error: err.message || "Unexpected server error",
      health: err.health || undefined,
    });
  }
});

async function boot() {
  initStorage();
  const migration = await migrateFromJson();
  encryptionMigration.memories = memoryStore.migrateEncryption().changed;
  encryptionMigration.vacuumed = encryptionMigration.memories > 0;
  encryptionMigration.conversations = migrateStoreEncryption().changed;
  refreshStoredTags();
  collapseStoredDuplicates();
  let backfill = { updated: 0, skipped: true };
  try {
    backfill = await backfillEmbeddings();
  } catch (err) {
    console.error("Embedding backfill failed:", err.message);
  }
  const leftovers = leftoverUnencryptedBackups();
  server.listen(PORT, HOST, () => {
    console.log("Mnemos is running at http://" + HOST + ":" + PORT);
    console.log("Chat model: " + MODEL);
    console.log("Embedding model: " + EMBED_MODEL);
    console.log("Conversations: " + STORE_PATH);
    console.log("Memories: " + DB_PATH);
    console.log("Documents: encrypted chunks in " + DB_PATH);
    console.log("Master key: " + KEY_PATH + " (Windows DPAPI CurrentUser)");
    console.log("Encryption: AES-256-GCM at rest");
    if (migration.migrated) {
      console.log("Migrated " + migration.imported + " memories from store.json");
    }
    if (encryptionMigration.memories) {
      console.log("Encrypted " + encryptionMigration.memories + " memory rows and vacuumed mnemos.db");
    }
    if (encryptionMigration.conversations) {
      console.log("Encrypted conversation store");
    }
    if (backfill.updated) {
      console.log("Embedded " + backfill.updated + " memories");
    }
    if (leftovers.length) {
      console.log("Leftover unencrypted backups (not deleted):");
      for (const file of leftovers) console.log("  " + file);
    }
  });
}

boot().catch((err) => {
  console.error("Mnemos failed to start:", err);
  process.exit(1);
});
