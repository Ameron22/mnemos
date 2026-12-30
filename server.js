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
const { consolidateMemory, deterministicClassify } = require("./memory-consolidate");
const { embeddingModelName, setEmbeddingModel, modelMatches, embedWithOllama } = require("./embed");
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
const { buildGraph, parseIncludeSuperseded, parseMinSimilarity } = require("./graph");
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
const DEFAULT_CHAT_MODEL = "qwen2.5:7b";
const DEFAULT_EMBED_MODEL = process.env.MNEMOS_EMBED_MODEL || "nomic-embed-text";
let chatModel = DEFAULT_CHAT_MODEL;
const MODEL_NAME_RE = /^[A-Za-z0-9._:+\/-]{1,128}$/;
const MAX_IMPORT_BYTES = 20_000_000;
const REPLACE_CONFIRM = "REPLACE";
const MAX_HISTORY = 24;
const WIPE_CONFIRM = "WIPE";
const MAX_UPLOAD_BYTES = MAX_PDF_BYTES + 64 * 1024;
const MAX_CHAT_BYTES = MAX_UPLOAD_BYTES + 2_000_000;
const DEFAULT_DOCUMENT_READ_CHARS = 16000;
const DEFAULT_ATTACH_PROMPT = "Please read the attached document fully, then summarize it.";
let pendingDocumentRead = null;
let evalRun = { running: false, mode: null, startedAt: null };

function loadInjectedStreamHandler() {
  const handlerPath = process.env.MNEMOS_STREAM_HANDLER;
  if (!handlerPath) return null;
  const resolved = path.isAbsolute(handlerPath) ? handlerPath : path.resolve(ROOT, handlerPath);
  const loaded = require(resolved);
  const handler = typeof loaded === "function" ? loaded : loaded && (loaded.streamChat || loaded.default);
  if (typeof handler !== "function") {
    throw new Error("MNEMOS_STREAM_HANDLER must export a streamChat function.");
  }
  return handler;
}

const injectedStreamHandler = loadInjectedStreamHandler();

function loadInjectedEmbedder() {
  const handlerPath = process.env.MNEMOS_EMBED_HANDLER;
  if (!handlerPath) return null;
  const resolved = path.isAbsolute(handlerPath) ? handlerPath : path.resolve(ROOT, handlerPath);
  const loaded = require(resolved);
  const handler = typeof loaded === "function" ? loaded : loaded && (loaded.embed || loaded.embedText || loaded.default);
  if (typeof handler !== "function") {
    throw new Error("MNEMOS_EMBED_HANDLER must export an embed function.");
  }
  return handler;
}

const injectedEmbedder = loadInjectedEmbedder();

function loadInjectedSummarizer() {
  const handlerPath = process.env.MNEMOS_SUMMARIZE_HANDLER;
  if (!handlerPath) return null;
  const resolved = path.isAbsolute(handlerPath) ? handlerPath : path.resolve(ROOT, handlerPath);
  const loaded = require(resolved);
  const handler = typeof loaded === "function" ? loaded : loaded && (loaded.summarize || loaded.summarizeChat || loaded.default);
  if (typeof handler !== "function") {
    throw new Error("MNEMOS_SUMMARIZE_HANDLER must export a summarize function.");
  }
  return handler;
}

const injectedSummarizer = loadInjectedSummarizer();
const SUMMARY_MESSAGE_THRESHOLD = 6;
const SUMMARY_EXCHANGE_THRESHOLD = 3;
const SUMMARY_SOURCE_PREFIX = "session-summary:";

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
    summary: conversation.summary ? cryptoStore.decryptString(conversation.summary) : conversation.summary,
    messages: Array.isArray(conversation.messages) ? conversation.messages.map(decryptMessage) : [],
  };
}

function encryptConversation(conversation) {
  if (!conversation || typeof conversation !== "object") return conversation;
  return {
    ...conversation,
    title: conversation.title ? cryptoStore.encryptString(conversation.title) : conversation.title,
    summary: conversation.summary ? cryptoStore.encryptString(conversation.summary) : conversation.summary,
    messages: Array.isArray(conversation.messages) ? conversation.messages.map(encryptMessage) : [],
  };
}

function conversationNeedsEncryption(conversation) {
  if (!conversation) return false;
  if (conversation.title && !cryptoStore.isEncryptedString(conversation.title)) return true;
  if (conversation.summary && !cryptoStore.isEncryptedString(conversation.summary)) return true;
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
        embeddingModelName() +
        " is unavailable. Pull it with: ollama pull " +
        embeddingModelName()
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
    const hasModel = names.some((name) => modelMatches(name, chatModel));
    const hasEmbedding = names.some((name) => modelMatches(name, embeddingModelName()));
    if (!hasModel) {
      return withEncryption({
        ok: false,
        ollama: true,
        model: false,
        embedding: hasEmbedding,
        error: "Ollama is running, but the model " + chatModel + " is missing. Pull it with: ollama pull " + chatModel,
        models: names,
      });
    }
    if (!hasEmbedding) {
      return withEncryption({
        ok: false,
        ollama: true,
        model: true,
        embedding: false,
        modelName: chatModel,
        embeddingModel: embeddingModelName(),
        error:
          "Ollama is running, but the embedding model " +
          embeddingModelName() +
          " is missing. Pull it with: ollama pull " +
          embeddingModelName(),
        models: names,
      });
    }
    return withEncryption({
      ok: true,
      ollama: true,
      model: true,
      embedding: true,
      modelName: chatModel,
      embeddingModel: embeddingModelName(),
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
      model: chatModel,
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
    if (injectedEmbedder) {
      return await injectedEmbedder(text, "document", embeddingModelName());
    }
    return await embedWithOllama(ollamaFetch, text, "document");
  } catch (err) {
    throw embeddingUnavailableError(err.message);
  }
}

async function embedQuery(text) {
  try {
    if (injectedEmbedder) {
      return await injectedEmbedder(text, "query", embeddingModelName());
    }
    return await embedWithOllama(ollamaFetch, text, "query");
  } catch (err) {
    throw embeddingUnavailableError(err.message);
  }
}

function isEmbeddingModelName(name) {
  const value = String(name || "").toLowerCase();
  if (!value) return false;
  if (value.includes("embed")) return true;
  if (value.includes("nomic-embed-text")) return true;
  if (/(^|\/|:)mxbai-embed/.test(value) || value.startsWith("mxbai-embed")) return true;
  if (/(^|\/|:)bge-/.test(value) || value.startsWith("bge-")) return true;
  if (value.includes("snowflake-arctic-embed")) return true;
  return false;
}

function uniqueModelNames(names) {
  const seen = new Set();
  const out = [];
  for (const name of names || []) {
    const value = String(name || "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function applyRuntimeModels(nextChat, nextEmbed) {
  if (nextChat) chatModel = nextChat;
  if (nextEmbed) setEmbeddingModel(nextEmbed);
}

function loadPersistedModels() {
  const storedChat = memoryStore.getSetting("chatModel");
  const storedEmbed = memoryStore.getSetting("embedModel");
  applyRuntimeModels(
    storedChat && MODEL_NAME_RE.test(storedChat) ? storedChat : chatModel || DEFAULT_CHAT_MODEL,
    storedEmbed && MODEL_NAME_RE.test(storedEmbed) ? storedEmbed : embeddingModelName() || DEFAULT_EMBED_MODEL
  );
  if (!memoryStore.getSetting("chatModel")) memoryStore.setSetting("chatModel", chatModel);
  if (!memoryStore.getSetting("embedModel")) memoryStore.setSetting("embedModel", embeddingModelName());
}

function persistRuntimeModels() {
  memoryStore.setSetting("chatModel", chatModel);
  memoryStore.setSetting("embedModel", embeddingModelName());
}

async function listOllamaModels() {
  const activeChatModel = chatModel;
  const activeEmbedModel = embeddingModelName();
  let names = [];
  let ollamaReachable = false;
  try {
    const tags = await ollamaFetch("/api/tags", { timeoutMs: 5000 });
    if (tags.ok) {
      ollamaReachable = true;
      names = ((tags.json && tags.json.models) || []).map((item) => item.name || item.model).filter(Boolean);
    }
  } catch (err) {
    ollamaReachable = false;
  }
  const chatModels = uniqueModelNames(
    names.filter((name) => !isEmbeddingModelName(name)).concat([activeChatModel, DEFAULT_CHAT_MODEL])
  );
  const embedModels = uniqueModelNames(
    names.filter((name) => isEmbeddingModelName(name)).concat([activeEmbedModel, DEFAULT_EMBED_MODEL])
  );
  return {
    activeChatModel,
    activeEmbedModel,
    chatModels,
    embedModels,
    ollamaReachable,
  };
}

function validateModelName(value, label) {
  const name = String(value || "").trim();
  if (!name || !MODEL_NAME_RE.test(name)) {
    const error = new Error(label + " must be a valid Ollama model name.");
    error.status = 400;
    throw error;
  }
  return name;
}

async function updateModelSettings(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    const error = new Error("Model settings must be a JSON object.");
    error.status = 400;
    throw error;
  }
  const nextChat = body.chatModel != null && body.chatModel !== "" ? validateModelName(body.chatModel, "chatModel") : null;
  const nextEmbed = body.embedModel != null && body.embedModel !== "" ? validateModelName(body.embedModel, "embedModel") : null;
  if (!nextChat && !nextEmbed) {
    const error = new Error("Provide chatModel and/or embedModel.");
    error.status = 400;
    throw error;
  }
  const listed = await listOllamaModels();
  if (listed.ollamaReachable) {
    if (nextChat && !listed.chatModels.some((name) => modelMatches(name, nextChat) || name === nextChat)) {
      const error = new Error("Chat model " + nextChat + " is not installed in local Ollama.");
      error.status = 400;
      throw error;
    }
    if (nextEmbed && !listed.embedModels.some((name) => modelMatches(name, nextEmbed) || name === nextEmbed)) {
      const error = new Error("Embedding model " + nextEmbed + " is not installed in local Ollama.");
      error.status = 400;
      throw error;
    }
  }
  const previousEmbed = embeddingModelName();
  applyRuntimeModels(nextChat, nextEmbed);
  persistRuntimeModels();
  return {
    activeChatModel: chatModel,
    activeEmbedModel: embeddingModelName(),
    chatModel,
    embedModel: embeddingModelName(),
    embeddingModelChanged: previousEmbed !== embeddingModelName(),
    model: chatModel,
    embeddingModel: embeddingModelName(),
  };
}

function memoryEmbeddingNeedsRefresh(row) {
  const vector = decodeEmbedding(row.embedding);
  return !vector || !vector.length || row.embedding_model !== embeddingModelName();
}

async function reembedAll() {
  let memoriesUpdated = 0;
  let chunksUpdated = 0;
  for (const row of memoryStore.listRows()) {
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
      embeddingModel: embeddingModelName(),
    });
    memoriesUpdated += 1;
  }
  if (documentStore) {
    for (const chunk of documentStore.listChunksForEmbed()) {
      const vector = await embedDocument(chunk.text);
      documentStore.updateChunkEmbedding(chunk.id, encodeEmbedding(vector), vector.length, embeddingModelName());
      chunksUpdated += 1;
    }
  }
  return {
    memoriesUpdated,
    chunksUpdated,
    embeddingModel: embeddingModelName(),
  };
}

async function classifyMemoryPair(existing, incoming) {
  const fallback = deterministicClassify(existing, incoming);
  if (fallback.relation === "duplicate" || fallback.relation === "contradiction") {
    return fallback;
  }
  try {
    const result = await ollamaFetch("/api/chat", {
      method: "POST",
      timeoutMs: 45000,
      body: {
        model: chatModel,
        stream: false,
        format: {
          type: "object",
          properties: {
            relation: { type: "string" },
            reason: { type: "string" },
          },
          required: ["relation"],
        },
        options: { temperature: 0 },
        messages: [
          {
            role: "system",
            content:
              "Compare two stored facts about the same user. Return JSON only: " +
              '{"relation":"duplicate|contradiction|update|compatible|unrelated","reason":"..."}. ' +
              "duplicate means the same fact or preference. contradiction or update means the newer fact replaces the older one, " +
              "such as a moved city, changed job, switched preference, or updated schedule. " +
              "compatible means both can stay true. unrelated means they are about different things.",
          },
          {
            role: "user",
            content: "Existing memory: " + existing.text + "\nIncoming memory: " + incoming.text,
          },
        ],
      },
    });
    if (!result.ok || !result.json || !result.json.message) return fallback;
    const parsed = parseJsonObject(result.json.message.content);
    const relation = parsed && String(parsed.relation || "").toLowerCase();
    if (!["duplicate", "contradiction", "update", "compatible", "unrelated"].includes(relation)) {
      return fallback;
    }
    return {
      relation,
      reason: (parsed && parsed.reason) || fallback.reason,
      source: "model",
    };
  } catch (err) {
    return fallback;
  }
}

function emptyWriteback() {
  return { added: [], memories_merged: [], memories_superseded: [] };
}

async function writeBackMemory(input) {
  const vector = input.embedding || (await embedDocument(input.text));
  return consolidateMemory(
    memoryStore,
    {
      ...input,
      embedding: vector,
      embeddingModel: embeddingModelName(),
    },
    { classifier: classifyMemoryPair }
  );
}

async function upsertMemories(facts, sourceMessage) {
  const result = emptyWriteback();
  for (const fact of facts) {
    const cleaned = normalizeFact(fact);
    if (!cleaned) continue;
    let storedText = cleaned;
    const incomingName = nameFactValue(cleaned);
    if (incomingName) {
      storedText = "The user's name is " + titleCaseName(incomingName) + ".";
    }
    const written = await writeBackMemory({
      text: storedText,
      source: sourceMessage,
    });
    if (written.action === "inserted" || written.action === "superseded") {
      result.added.push(written.memory);
    }
    result.memories_merged.push(...(written.memories_merged || []));
    result.memories_superseded.push(...(written.memories_superseded || []));
  }
  return result;
}

async function retrieveMemories(query, queryVector) {
  const listed = memoryStore.listPublic();
  if (!listed.length) {
    return { used: [], ranked: [], weights: null };
  }
  const missing = memoryStore.listRows().some((row) => (!row.status || row.status === "active") && !decodeEmbedding(row.embedding));
  if (missing) {
    await backfillEmbeddings();
  }
  const vector = queryVector || (await embedQuery(query));
  return memoryStore.recallMemories(query, vector);
}

async function retrieveDocumentChunks(query, queryVector) {
  if (!documentStore || !documentStore.chunkCount()) return [];
  return documentStore.rankChunks(queryVector, { query });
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
    lexicalScore: item.lexicalScore,
    bm25: item.bm25,
    lexicalRank: item.lexicalRank,
    vectorRank: item.vectorRank,
    rrfScore: item.rrfScore,
    matchMode: item.matchMode,
  };
}

function getConversation(id) {
  return store.conversations.find((item) => item.id === id) || null;
}

function conversationPinned(conversation) {
  return Boolean(conversation && (conversation.pinned === true || conversation.pinned === 1 || conversation.pinned === "1"));
}

function orderedConversations() {
  const pinned = [];
  const rest = [];
  for (const conversation of store.conversations) {
    if (conversationPinned(conversation)) pinned.push(conversation);
    else rest.push(conversation);
  }
  return pinned.concat(rest);
}

function chatIndex() {
  return memoryStore && memoryStore.lexicalIndex ? memoryStore.lexicalIndex : null;
}

function syncConversationIndex(conversation) {
  const index = chatIndex();
  if (!index || !conversation) return;
  index.upsertConversation(conversation);
}

function removeConversationIndex(id) {
  const index = chatIndex();
  if (!index || !id) return;
  index.removeConversation(id);
}

function hydrateConversationIndex() {
  const index = chatIndex();
  if (!index) return;
  index.hydrateConversations(store.conversations);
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
      pinned: false,
    };
    store.conversations.unshift(conversation);
    store.activeConversationId = conversation.id;
    syncConversationIndex(conversation);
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
    pinned: conversationPinned(conversation),
    summary: conversation.summary || null,
    summarized_at: conversation.summarized_at || conversation.summarizedAt || null,
    summarizedAt: conversation.summarized_at || conversation.summarizedAt || null,
    summarized_message_count:
      conversation.summarized_message_count != null
        ? conversation.summarized_message_count
        : conversation.summarizedMessageCount || 0,
    summaryMemoryId: conversation.summaryMemoryId || null,
  };
}

function publicState() {
  const conversation = ensureActiveConversation();
  return {
    conversations: orderedConversations().map(conversationSummary),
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
    model: chatModel,
    embeddingModel: embeddingModelName(),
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
      model: chatModel,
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

function buildChatMessages(conversation, userText, memories, citations, documentRead) {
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
  return [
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
}

async function chatWithModel(conversation, userText, memories, citations, documentRead) {
  const messages = buildChatMessages(conversation, userText, memories, citations, documentRead);
  return modelReply(messages, {
    temperature: 0.4,
    numCtx: documentRead && documentRead.usedFullText ? 16384 : 8192,
    numPredict: 700,
    timeoutMs: 120000,
  });
}

function isAbortError(err) {
  return Boolean(
    err &&
      (err.aborted ||
        err.name === "AbortError" ||
        err.code === "ABORT_ERR" ||
        err.code === "ERR_ABORTED")
  );
}

function sseHeaders() {
  return {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  };
}

async function writeSse(res, event, data) {
  if (!res || res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(data);
  const chunk = "event: " + event + "\ndata: " + payload + "\n\n";
  const flushed = res.write(chunk);
  if (!flushed) {
    await new Promise((resolve) => res.once("drain", resolve));
  }
  if (typeof res.flush === "function") {
    try {
      res.flush();
    } catch (err) {
      // Some Node builds do not expose flush; the write already queued the event.
    }
  }
}

function chatReplyOptions(documentRead) {
  return {
    temperature: 0.4,
    numCtx: documentRead && documentRead.usedFullText ? 16384 : 8192,
    numPredict: 700,
    timeoutMs: 120000,
  };
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    const error = new Error("The chat stream was stopped.");
    error.name = "AbortError";
    error.aborted = true;
    throw error;
  }
}

async function streamOllamaChat(messages, options, onDelta, signal) {
  const payload = {
    model: chatModel,
    stream: true,
    options: {
      temperature: options && options.temperature != null ? options.temperature : 0.4,
      num_ctx: (options && options.numCtx) || 8192,
      num_predict: (options && options.numPredict) || 700,
    },
    messages,
  };
  let assembled = "";

  if (injectedStreamHandler) {
    for await (const chunk of injectedStreamHandler(payload, { signal })) {
      throwIfAborted(signal);
      const delta =
        typeof chunk === "string"
          ? chunk
          : chunk && chunk.delta != null
            ? String(chunk.delta)
            : "";
      if (!delta) continue;
      assembled += delta;
      await onDelta(delta);
    }
    throwIfAborted(signal);
    if (!assembled.trim()) {
      throw new Error("Ollama returned an empty reply.");
    }
    return assembled.trim();
  }

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), (options && options.timeoutMs) || 180000);
  const onAbort = () => timeoutController.abort();
  if (signal) {
    if (signal.aborted) timeoutController.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const response = await fetch(OLLAMA_URL + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: timeoutController.signal,
    });
    if (!response.ok) {
      const text = await response.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch (err) {
        json = { raw: text };
      }
      const detail = (json && (json.error || json.message)) || text || "HTTP " + response.status;
      const error = new Error(String(detail));
      error.status = response.status;
      throw error;
    }
    if (!response.body) {
      throw new Error("Ollama returned an empty stream.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        throwIfAborted(signal);
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line) continue;
          let json = null;
          try {
            json = JSON.parse(line);
          } catch (err) {
            continue;
          }
          if (json && json.error) {
            throw new Error(String(json.error));
          }
          const delta = json && json.message && json.message.content ? String(json.message.content) : "";
          if (!delta) continue;
          assembled += delta;
          await onDelta(delta);
        }
      }
      const tail = buffer.trim();
      if (tail) {
        try {
          const json = JSON.parse(tail);
          const delta = json && json.message && json.message.content ? String(json.message.content) : "";
          if (delta) {
            assembled += delta;
            await onDelta(delta);
          }
        } catch (err) {
          // Ignore a trailing partial NDJSON line.
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch (err) {
        // The upstream reader may already be closed after abort.
      }
    }
  } catch (err) {
    if (signal && signal.aborted) {
      const abortError = new Error("The chat stream was stopped.");
      abortError.name = "AbortError";
      abortError.aborted = true;
      throw abortError;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }

  if (!assembled.trim()) {
    throw new Error("Ollama returned an empty reply.");
  }
  return assembled.trim();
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
      embeddingModel: embeddingModelName(),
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
  const result = await withStore(async () => {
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
    syncConversationIndex(conversation);

    const factSource = typed;
    let addedMemories = [];
    let memoriesMerged = [];
    let memoriesSuperseded = [];
    if (factSource) {
      const heuristicFacts = extractHeuristicFacts(factSource);
      let modelFacts = [];
      try {
        modelFacts = await extractFactsWithModel(factSource);
      } catch (err) {
        modelFacts = [];
      }
      const written = await upsertMemories([...heuristicFacts, ...modelFacts], factSource);
      addedMemories = written.added;
      memoriesMerged = written.memories_merged;
      memoriesSuperseded = written.memories_superseded;
    }
    saveStore(store);
    const queryVector = await embedQuery(text);
    const retrieval = await retrieveMemories(text, queryVector);
    const memories = retrieval.used;
    const citedChunks = await retrieveDocumentChunks(text, queryVector);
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
        memories_merged: memoriesMerged,
        memories_superseded: memoriesSuperseded,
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
      syncConversationIndex(conversation);

      return {
        conversationId: conversation.id,
        userMessage,
        assistantMessage,
        memories: memoryStore.listPublic(),
        documents: documentStore.listPublic(),
        document: storedDocument,
        documentRead,
        addedMemories,
        memories_merged: memoriesMerged,
        memories_superseded: memoriesSuperseded,
        usedMemories,
        usedCitations: citations,
        conversations: listedChats(),
      };
    } catch (err) {
      pendingDocumentRead = null;
      conversation.updatedAt = nowIso();
      syncConversationIndex(conversation);
      saveStore(store);
      throw err;
    }
  });
  scheduleAutoSummary(result && result.conversationId);
  return result;
}

function publicChatSummary(conversation) {
  return {
    ...conversationSummary(conversation),
    messages: conversation.messages,
  };
}

function listedChats() {
  return orderedConversations().map(conversationSummary);
}

function searchChats(query) {
  const index = chatIndex();
  if (!index) return [];
  const hits = index.searchConversations(query, { limit: 24 });
  return hits
    .map((hit) => {
      const conversation = getConversation(hit.id);
      if (!conversation) return null;
      return {
        ...conversationSummary(conversation),
        snippet: hit.snippet,
        role: hit.role,
        score: hit.score,
        bm25: hit.bm25,
        rank: hit.rank,
        messageId: hit.messageId,
      };
    })
    .filter(Boolean);
}

function shouldAutoSummarize(conversation) {
  const count = Array.isArray(conversation && conversation.messages) ? conversation.messages.length : 0;
  if (count < SUMMARY_MESSAGE_THRESHOLD) return false;
  const last = Math.max(
    0,
    Math.floor(Number(conversation.summarized_message_count || conversation.summarizedMessageCount) || 0)
  );
  if (!conversation.summary) return true;
  const newMessages = count - last;
  return newMessages >= SUMMARY_EXCHANGE_THRESHOLD * 2;
}

function findSummaryMemory(conversation) {
  if (!conversation) return null;
  if (conversation.summaryMemoryId) {
    const existing = memoryStore.getPublic(conversation.summaryMemoryId);
    if (existing) return existing;
  }
  const source = SUMMARY_SOURCE_PREFIX + conversation.id;
  return memoryStore.listPublic({ includeSuperseded: true }).find((memory) => memory.source === source) || null;
}

async function generateChatSummary(conversation) {
  if (injectedSummarizer) {
    const result = await injectedSummarizer({
      id: conversation.id,
      title: conversation.title,
      messages: conversation.messages,
    });
    const text = result && typeof result === "object" ? result.summary || result.text : result;
    const summary = String(text || "").trim();
    if (!summary) throw new Error("The summarizer returned an empty summary.");
    return summary;
  }
  const transcript = (conversation.messages || [])
    .map((message) => (message.role === "assistant" ? "Mnemos" : "User") + ": " + (message.content || ""))
    .join("\n");
  const result = await ollamaFetch("/api/chat", {
    method: "POST",
    timeoutMs: 180000,
    body: {
      model: DEFAULT_CHAT_MODEL,
      stream: false,
      options: {
        temperature: 0.2,
        num_ctx: 8192,
        num_predict: 280,
      },
      messages: [
        {
          role: "system",
          content:
            "You are Mnemos, a local assistant. Write a concise session summary of this chat. " +
            "Keep names, decisions, and durable facts. Do not add details that were not said.",
        },
        {
          role: "user",
          content: "Title: " + (conversation.title || "New chat") + "\n\n" + transcript,
        },
      ],
    },
  });
  if (!result.ok) {
    const detail = (result.json && (result.json.error || result.json.message)) || result.text || "HTTP " + result.status;
    const error = new Error(String(detail));
    error.status = result.status;
    throw error;
  }
  const content = result.json && result.json.message && result.json.message.content;
  const summary = String(content || "").trim();
  if (!summary) throw new Error("Ollama returned an empty summary.");
  return summary;
}

async function upsertSummaryMemory(conversation, summary) {
  const text = "Session summary: " + summary;
  const source = SUMMARY_SOURCE_PREFIX + conversation.id;
  const existing = findSummaryMemory(conversation);
  const vector = await embedDocument(text);
  if (existing) {
    const updated = memoryStore.updateRow(existing.id, {
      text,
      source,
      updatedAt: nowIso(),
      tags: extractTags(text),
      type: "episodic",
      importance: existing.baseImportance != null ? existing.baseImportance : existing.importance,
      baseImportance: existing.baseImportance != null ? existing.baseImportance : existing.importance,
      recallCount: existing.recallCount,
      lastRecalledAt: existing.lastRecalledAt,
      embeddingBlob: encodeEmbedding(vector),
      embeddingDim: vector.length,
      embeddingModel: embeddingModelName(),
    });
    conversation.summaryMemoryId = updated.id;
    return updated;
  }
  const created = memoryStore.insertMemory(
    buildMemoryRecord(
      {
        text,
        source,
        type: "episodic",
        importance: 0.48,
        tags: extractTags(text),
      },
      vector,
      embeddingModelName()
    )
  );
  conversation.summaryMemoryId = created.id;
  return created;
}

async function summarizeChat(id) {
  await requireEmbeddingHealth();
  const conversation = getConversation(id);
  if (!conversation) {
    const error = new Error("Conversation not found.");
    error.status = 404;
    throw error;
  }
  if (!conversation.messages.length) {
    const error = new Error("This chat has no messages to summarize.");
    error.status = 400;
    throw error;
  }
  const summary = await generateChatSummary(conversation);
  return withStore(async () => {
    const current = getConversation(id);
    if (!current) {
      const error = new Error("Conversation not found.");
      error.status = 404;
      throw error;
    }
    current.summary = summary;
    current.summarized_at = nowIso();
    current.summarized_message_count = current.messages.length;
    const memory = await upsertSummaryMemory(current, summary);
    saveStore(store);
    return {
      chat: conversationSummary(current),
      summary,
      summarized_at: current.summarized_at,
      summarized_message_count: current.summarized_message_count,
      memory,
      memories: memoryStore.listPublic(),
      conversations: listedChats(),
    };
  });
}

function scheduleAutoSummary(conversationId) {
  if (!conversationId) return;
  setImmediate(() => {
    const conversation = getConversation(conversationId);
    if (!conversation || !shouldAutoSummarize(conversation)) return;
    summarizeChat(conversationId).catch((err) => {
      console.error("Auto-summary failed:", err && err.message ? err.message : err);
    });
  });
}

async function handleChatStream(body, req, res, signal, startSse) {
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
  const result = await withStore(async () => {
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
    syncConversationIndex(conversation);

    const factSource = typed;
    let addedMemories = [];
    let memoriesMerged = [];
    let memoriesSuperseded = [];
    if (factSource) {
      const heuristicFacts = extractHeuristicFacts(factSource);
      let modelFacts = [];
      try {
        modelFacts = await extractFactsWithModel(factSource);
      } catch (err) {
        modelFacts = [];
      }
      const written = await upsertMemories([...heuristicFacts, ...modelFacts], factSource);
      addedMemories = written.added;
      memoriesMerged = written.memories_merged;
      memoriesSuperseded = written.memories_superseded;
    }
    saveStore(store);
    throwIfAborted(signal);

    const queryVector = await embedQuery(text);
    const retrieval = await retrieveMemories(text, queryVector);
    const memories = retrieval.used;
    const citedChunks = await retrieveDocumentChunks(text, queryVector);
    const citations = citedChunks.map(publicCitation);
    const ranking = {
      weights: retrieval.weights,
      considered: retrieval.ranked.length,
      related: (retrieval.related || []).length,
      documents: citations.length,
    };

    await startSse();
    await writeSse(res, "recall", {
      conversationId: conversation.id,
      chat: publicChatSummary(conversation),
      userMessage,
      usedMemories: memories,
      usedCitations: citations,
      ranking,
      memories_saved: addedMemories,
      memories_merged: memoriesMerged,
      memories_superseded: memoriesSuperseded,
      memoryCount: memoryStore.listPublic().length,
    });
    throwIfAborted(signal);

    let fullRead = null;
    try {
      if (extracted) {
        pendingDocumentRead = {
          filename: extracted.filename,
          characters: extracted.text.length,
        };
        fullRead = await readFullDocumentWithModel(extracted);
      }
      throwIfAborted(signal);
      const documentReadForModel = fullRead
        ? {
            filename: extracted.filename,
            characters: fullRead.characters,
            sections: fullRead.sections,
            notes: fullRead.notes,
            usedFullText: Boolean(fullRead.usedFullText),
          }
        : null;
      const messages = buildChatMessages(conversation, text, memories, citedChunks, documentReadForModel);
      const replyBody = await streamOllamaChat(
        messages,
        chatReplyOptions(documentReadForModel),
        async (delta) => {
          throwIfAborted(signal);
          await writeSse(res, "token", { delta });
        },
        signal
      );
      throwIfAborted(signal);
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
        memories_merged: memoriesMerged,
        memories_superseded: memoriesSuperseded,
        ranking,
      };
      conversation.messages.push(assistantMessage);
      conversation.updatedAt = nowIso();
      pendingDocumentRead = null;
      syncConversationIndex(conversation);
      saveStore(store);

      const donePayload = {
        chat: publicChatSummary(conversation),
        message: assistantMessage,
        memories_saved: addedMemories,
        memories_merged: memoriesMerged,
        memories_superseded: memoriesSuperseded,
        memoryCount: memoryStore.listPublic().length,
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
        conversations: listedChats(),
      };
      await writeSse(res, "done", donePayload);
      if (!res.writableEnded) res.end();
      return donePayload;
    } catch (err) {
      pendingDocumentRead = null;
      conversation.updatedAt = nowIso();
      syncConversationIndex(conversation);
      saveStore(store);
      if (isAbortError(err) || (signal && signal.aborted)) {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end();
          } catch (endErr) {
            // The client already closed the stream.
          }
        }
        return { aborted: true, conversationId: conversation.id, userMessage };
      }
      throw err;
    }
  });
  scheduleAutoSummary(result && result.conversationId);
  return result;
}

async function handleChatStreamRequest(req, res) {
  const abort = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abort.abort();
  };
  req.on("aborted", onClose);
  res.on("close", onClose);

  let started = false;
  try {
    const body = await readChatRequest(req);
    await handleChatStream(body, req, res, abort.signal, async () => {
      if (started || res.headersSent) return;
      res.writeHead(200, sseHeaders());
      if (typeof res.flushHeaders === "function") res.flushHeaders();
      if (res.socket) res.socket.setNoDelay(true);
      started = true;
    });
  } catch (err) {
    if (isAbortError(err) || abort.signal.aborted) {
      if (started && !res.writableEnded) {
        try {
          res.end();
        } catch (endErr) {
          // The client already closed the stream.
        }
      } else if (!res.headersSent) {
        res.writeHead(499, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "The chat stream was stopped." }));
      }
      return;
    }
    if (started) {
      await writeSse(res, "error", {
        error: err.message || "Unexpected server error",
        health: err.health || undefined,
      });
      if (!res.writableEnded) res.end();
      return;
    }
    throw err;
  } finally {
    req.off("close", onClose);
    res.off("close", onClose);
  }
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
  const written = await writeBackMemory({
    text,
    source: (body && body.source) || "manual",
    type: body && body.type,
    tags: body && body.tags,
    importance: body && body.importance,
  });
  return {
    memory: written.memory,
    memories: memoryStore.listPublic(),
    updated: Boolean(written.merged),
    memories_merged: written.memories_merged,
    memories_superseded: written.memories_superseded,
  };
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
    embeddingModel: embeddingModelName(),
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
    memories: memoryStore.listPublic({ includeSuperseded: true }).map((memory) => ({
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
      lifecycleReason: memory.lifecycleReason,
      pinned: Boolean(memory.pinned),
      source: memory.source,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
      embedding: memory.embedding,
      status: memory.status,
      supersededBy: memory.supersededBy,
      supersededAt: memory.supersededAt,
      supersedeReason: memory.supersedeReason,
      supersedes: memory.supersedes,
    })),
    conversations: orderedConversations().map((conversation) => ({
      id: conversation.id,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      pinned: conversationPinned(conversation),
      summary: conversation.summary || null,
      summarized_at: conversation.summarized_at || conversation.summarizedAt || null,
      summarized_message_count:
        conversation.summarized_message_count != null
          ? conversation.summarized_message_count
          : conversation.summarizedMessageCount || 0,
      summaryMemoryId: conversation.summaryMemoryId || null,
      messages: conversation.messages,
    })),
    documents: documentStore ? documentStore.listExport() : [],
    activeConversationId: store.activeConversationId,
  };
}

function importError(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireStringId(value, label) {
  const id = String(value || "").trim();
  if (!id) throw importError(label + " is missing an id.");
  return id;
}

function normalizeImportPayload(body) {
  if (!isPlainObject(body)) throw importError("Import payload must be a JSON object.");
  const modeRaw = body.mode == null || body.mode === "" ? "merge" : String(body.mode).trim().toLowerCase();
  if (modeRaw !== "merge" && modeRaw !== "replace") {
    throw importError('Import mode must be "merge" or "replace".');
  }
  if (modeRaw === "replace" && body.confirm !== REPLACE_CONFIRM) {
    throw importError('Replace import requires an explicit confirmation payload: { "confirm": "REPLACE" }.');
  }
  const source = isPlainObject(body.payload) ? body.payload : body;
  if (source.memories != null && !Array.isArray(source.memories)) throw importError("memories must be an array.");
  const chats = source.chats != null ? source.chats : source.conversations;
  if (source.chats != null && !Array.isArray(source.chats)) throw importError("chats must be an array.");
  if (source.conversations != null && !Array.isArray(source.conversations)) {
    throw importError("conversations must be an array.");
  }
  if (source.documents != null && !Array.isArray(source.documents)) throw importError("documents must be an array.");
  if (source.document_chunks != null && !Array.isArray(source.document_chunks)) {
    throw importError("document_chunks must be an array.");
  }
  const memories = Array.isArray(source.memories) ? source.memories : [];
  const conversations = Array.isArray(chats) ? chats : [];
  const documents = Array.isArray(source.documents) ? source.documents : [];
  const documentChunks = Array.isArray(source.document_chunks) ? source.document_chunks : [];
  if (!memories.length && !conversations.length && !documents.length && !documentChunks.length && modeRaw !== "replace") {
    throw importError("Import payload must include chats, memories, documents, or document_chunks.");
  }
  for (const memory of memories) {
    if (!isPlainObject(memory)) throw importError("Each memory must be an object.");
    requireStringId(memory.id, "Memory");
    if (typeof memory.text !== "string" || !String(memory.text).trim()) {
      throw importError("Each memory must include text.");
    }
    const status = memory.status == null || memory.status === "" ? "active" : String(memory.status);
    if (status !== "active" && status !== "superseded") {
      throw importError("Memory status must be active or superseded.");
    }
  }
  for (const conversation of conversations) {
    if (!isPlainObject(conversation)) throw importError("Each chat must be an object.");
    requireStringId(conversation.id, "Chat");
    if (conversation.messages != null && !Array.isArray(conversation.messages)) {
      throw importError("Chat messages must be an array.");
    }
    for (const message of conversation.messages || []) {
      if (!isPlainObject(message)) throw importError("Each chat message must be an object.");
      if (message.content != null && typeof message.content !== "string") {
        throw importError("Chat message content must be a string.");
      }
    }
  }
  for (const document of documents) {
    if (!isPlainObject(document)) throw importError("Each document must be an object.");
    requireStringId(document.id, "Document");
    if (typeof document.filename !== "string" || !String(document.filename).trim()) {
      throw importError("Each document must include a filename.");
    }
    if (document.chunks != null && !Array.isArray(document.chunks)) {
      throw importError("Document chunks must be an array.");
    }
    for (const chunk of document.chunks || []) {
      if (!isPlainObject(chunk)) throw importError("Each document chunk must be an object.");
      if (typeof chunk.text !== "string") throw importError("Each document chunk must include text.");
    }
  }
  for (const chunk of documentChunks) {
    if (!isPlainObject(chunk)) throw importError("Each document chunk must be an object.");
    requireStringId(chunk.id, "Document chunk");
    if (!chunk.documentId && !chunk.document_id) throw importError("Each document chunk must include documentId.");
    if (typeof chunk.text !== "string") throw importError("Each document chunk must include text.");
  }
  return {
    mode: modeRaw,
    memories,
    conversations,
    documents,
    documentChunks,
    activeConversationId: source.activeConversationId || null,
  };
}

function importedVector(record) {
  if (Array.isArray(record && record.vector) && record.vector.length) return record.vector;
  if (Array.isArray(record && record.embedding) && record.embedding.length && typeof record.embedding[0] === "number") {
    return record.embedding;
  }
  return null;
}

function importedEmbeddingModel(record) {
  if (record && record.embedding && typeof record.embedding === "object" && record.embedding.model) {
    return record.embedding.model;
  }
  return (record && (record.embeddingModel || record.embedding_model)) || null;
}

async function ensureImportedEmbedding(text, record) {
  const vector = importedVector(record);
  const model = importedEmbeddingModel(record);
  if (vector && model === embeddingModelName()) {
    return { vector, reused: true };
  }
  return { vector: await embedDocument(text), reused: false };
}

function existingIds(list, getter) {
  return new Set((list || []).map(getter).filter(Boolean));
}

async function importStore(body) {
  const parsed = normalizeImportPayload(body);
  const preparedMemories = [];
  for (const memory of parsed.memories) {
    const text = normalizeFact(memory.text);
    if (!text) throw importError("Each memory must include text.");
    const embedded = await ensureImportedEmbedding(text, memory);
    preparedMemories.push({ memory, text, vector: embedded.vector });
  }
  const documentsById = new Map();
  for (const document of parsed.documents) {
    documentsById.set(document.id, {
      ...document,
      chunks: Array.isArray(document.chunks) ? document.chunks.slice() : [],
    });
  }
  for (const chunk of parsed.documentChunks) {
    const documentId = chunk.documentId || chunk.document_id;
    if (!documentsById.has(documentId)) {
      throw importError("document_chunks references an unknown documentId.");
    }
    documentsById.get(documentId).chunks.push(chunk);
  }
  const preparedDocuments = [];
  for (const document of documentsById.values()) {
    const chunks = [];
    for (const chunk of document.chunks || []) {
      const embedded = await ensureImportedEmbedding(chunk.text, chunk);
      chunks.push({ chunk, vector: embedded.vector });
    }
    preparedDocuments.push({ document, chunks });
  }

  return withStore(async () => {
    const summary = {
      mode: parsed.mode,
      imported: { memories: 0, chats: 0, documents: 0, chunks: 0 },
      skipped: { memories: 0, chats: 0, documents: 0, chunks: 0 },
    };
    if (parsed.mode === "replace") {
      if (documentStore) documentStore.clearAll();
      memoryStore.clearAll();
      store.conversations = [];
      store.memories = [];
      store.activeConversationId = null;
      store.migratedToSqlite = true;
      hydrateConversationIndex();
    }
    const memoryIds = existingIds(memoryStore.listRows(), (row) => row.id);
    const chatIds = existingIds(store.conversations, (item) => item.id);
    const documentIds = existingIds(documentStore.listPublic(), (item) => item.id);
    const chunkIds = existingIds(documentStore.listRawChunks(), (item) => item.id);

    for (const item of preparedMemories) {
      const memory = item.memory;
      if (parsed.mode === "merge" && memoryIds.has(memory.id)) {
        summary.skipped.memories += 1;
        continue;
      }
      memoryStore.insertMemory(
        buildMemoryRecord(
          {
            id: memory.id,
            text: item.text,
            source: memory.source || "",
            createdAt: memory.createdAt || memory.created_at || nowIso(),
            updatedAt: memory.updatedAt || memory.updated_at || memory.createdAt || nowIso(),
            tags: memory.tags,
            type: memory.type,
            importance: memory.baseImportance != null ? memory.baseImportance : memory.importance,
            recallCount: memory.recallCount || memory.recall_count || 0,
            lastRecalledAt: memory.lastRecalledAt || memory.last_recalled_at || null,
            pinned: Boolean(memory.pinned),
            status: memory.status || "active",
            supersededBy: memory.supersededBy || memory.superseded_by || null,
            supersededAt: memory.supersededAt || memory.superseded_at || null,
            supersedeReason: memory.supersedeReason || memory.supersede_reason || null,
          },
          item.vector,
          embeddingModelName()
        )
      );
      memoryIds.add(memory.id);
      summary.imported.memories += 1;
    }

    for (const conversation of parsed.conversations) {
      if (parsed.mode === "merge" && chatIds.has(conversation.id)) {
        summary.skipped.chats += 1;
        continue;
      }
      store.conversations.push({
        id: conversation.id,
        title: conversation.title || "New chat",
        createdAt: conversation.createdAt || conversation.created_at || nowIso(),
        updatedAt: conversation.updatedAt || conversation.updated_at || conversation.createdAt || nowIso(),
        pinned: Boolean(conversation.pinned),
        summary: conversation.summary || null,
        summarized_at: conversation.summarized_at || conversation.summarizedAt || null,
        summarized_message_count:
          conversation.summarized_message_count != null
            ? conversation.summarized_message_count
            : conversation.summarizedMessageCount || 0,
        summaryMemoryId: conversation.summaryMemoryId || conversation.summary_memory_id || null,
        messages: Array.isArray(conversation.messages)
          ? conversation.messages.map((message) => ({
              ...message,
              id: message.id || randomUUID(),
              role: message.role === "assistant" ? "assistant" : "user",
              content: message.content || "",
              createdAt: message.createdAt || message.created_at || nowIso(),
            }))
          : [],
      });
      chatIds.add(conversation.id);
      summary.imported.chats += 1;
    }

    for (const item of preparedDocuments) {
      const document = item.document;
      if (parsed.mode === "merge" && documentIds.has(document.id)) {
        summary.skipped.documents += 1;
        summary.skipped.chunks += item.chunks.length;
        continue;
      }
      const chunks = [];
      for (const prepared of item.chunks) {
        const chunk = prepared.chunk;
        const chunkId = chunk.id || randomUUID();
        if (parsed.mode === "merge" && chunkIds.has(chunkId)) {
          summary.skipped.chunks += 1;
          continue;
        }
        chunks.push({
          id: chunkId,
          index: chunk.index != null ? chunk.index : chunk.chunk_index,
          heading: chunk.heading || "",
          pageLabel: chunk.pageLabel || chunk.page_label || "",
          text: chunk.text,
          embeddingBlob: encodeEmbedding(prepared.vector),
          embeddingDim: prepared.vector.length,
          embeddingModel: embeddingModelName(),
        });
        chunkIds.add(chunkId);
        summary.imported.chunks += 1;
      }
      documentStore.insertDocument({
        id: document.id,
        filename: document.filename,
        mime: document.mime || "",
        byteSize: document.byteSize || document.byte_size || 0,
        createdAt: document.createdAt || document.created_at || nowIso(),
        updatedAt: document.updatedAt || document.updated_at || document.createdAt || nowIso(),
        chunks,
      });
      documentIds.add(document.id);
      summary.imported.documents += 1;
    }

    if (parsed.activeConversationId && getConversation(parsed.activeConversationId)) {
      store.activeConversationId = parsed.activeConversationId;
    } else if (!store.activeConversationId && store.conversations.length) {
      store.activeConversationId = store.conversations[0].id;
    }

    memoryStore.lexicalIndex.hydrateMemories(memoryStore.listRows());
    if (documentStore) documentStore.hydrateLexicalChunks();
    hydrateConversationIndex();

    return {
      ok: true,
      ...summary,
      memories: memoryStore.listPublic({ includeSuperseded: true }),
      conversations: listedChats(),
      documents: documentStore.listPublic(),
      fts: {
        memories: memoryStore.lexicalIndex.memoryCount(),
        chunks: memoryStore.lexicalIndex.chunkCount(),
      },
    };
  });
}

async function readImportBody(req) {
  const rawBuffer = await readRawBody(req, MAX_IMPORT_BYTES);
  const raw = rawBuffer.toString("utf8");
  if (!raw) throw importError("Import payload is empty.");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw importError("Invalid JSON");
  }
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
    hydrateConversationIndex();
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
    if (decodeEmbedding(row.embedding) && row.embedding_model === embeddingModelName()) continue;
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
      embeddingModel: embeddingModelName(),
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
  hydrateConversationIndex();
  loadPersistedModels();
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
    if (req.method === "GET" && url.pathname === "/api/chats/search") {
      const query = url.searchParams.get("q") || "";
      sendJson(res, 200, { query, results: searchChats(query) });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/chats") {
      sendJson(res, 200, { chats: listedChats(), conversations: listedChats() });
      return;
    }
    if (req.method === "POST" && /^\/api\/chats\/[^/]+\/pin$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split("/")[3]);
      const body = await readBody(req);
      const result = await withStore(async () => {
        const conversation = getConversation(id);
        if (!conversation) {
          const error = new Error("Conversation not found.");
          error.status = 404;
          throw error;
        }
        if (body && Object.prototype.hasOwnProperty.call(body, "pinned")) {
          conversation.pinned = Boolean(body.pinned);
        } else {
          conversation.pinned = !conversationPinned(conversation);
        }
        conversation.updatedAt = nowIso();
        syncConversationIndex(conversation);
        return { chat: conversationSummary(conversation), conversations: listedChats() };
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "POST" && /^\/api\/chats\/[^/]+\/summarize$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split("/")[3]);
      sendJson(res, 200, await summarizeChat(id));
      return;
    }
    if (req.method === "POST" && /^\/api\/chats\/[^/]+\/rename$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split("/")[3]);
      const body = await readBody(req);
      const result = await withStore(async () => {
        const conversation = getConversation(id);
        if (!conversation) {
          const error = new Error("Conversation not found.");
          error.status = 404;
          throw error;
        }
        const title = String((body && body.title) || "").trim();
        if (!title) {
          const error = new Error("Chat title is empty.");
          error.status = 400;
          throw error;
        }
        conversation.title = title;
        conversation.updatedAt = nowIso();
        syncConversationIndex(conversation);
        return { chat: conversationSummary(conversation), conversations: listedChats() };
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "DELETE" && /^\/api\/chats\/[^/]+$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.slice("/api/chats/".length));
      const result = await withStore(async () => {
        const index = store.conversations.findIndex((item) => item.id === id);
        if (index < 0) {
          const error = new Error("Conversation not found.");
          error.status = 404;
          throw error;
        }
        store.conversations.splice(index, 1);
        removeConversationIndex(id);
        if (store.activeConversationId === id) {
          store.activeConversationId = store.conversations[0] ? store.conversations[0].id : null;
        }
        return { deleted: true, conversations: listedChats() };
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/export") {
      sendExport(res);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/models") {
      sendJson(res, 200, await listOllamaModels());
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/settings/models") {
      const body = await readBody(req);
      sendJson(res, 200, await updateModelSettings(body));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/settings/reembed") {
      const result = await withStore(async () => reembedAll());
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/import") {
      const body = await readImportBody(req);
      const result = await importStore(body);
      sendJson(res, 200, result);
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
    if (req.method === "GET" && url.pathname === "/api/graph") {
      const includeSuperseded = parseIncludeSuperseded(url.searchParams.get("includeSuperseded"));
      const minSimilarity = parseMinSimilarity(url.searchParams.get("minSimilarity"));
      sendJson(
        res,
        200,
        buildGraph(memoryStore, documentStore, {
          includeSuperseded,
          minSimilarity,
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/memories") {
      const includeSuperseded = url.searchParams.get("includeSuperseded") === "1" || url.searchParams.get("includeSuperseded") === "true";
      sendJson(res, 200, { memories: memoryStore.listPublic({ includeSuperseded }) });
      return;
    }
    if (req.method === "POST" && /^\/api\/memories\/[^/]+\/pin$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split("/")[3]);
      const body = await readBody(req);
      const result = await withStore(async () => {
        const existing = memoryStore.getPublic(id);
        if (!existing) {
          const error = new Error("Memory not found.");
          error.status = 404;
          throw error;
        }
        const pinned = body && Object.prototype.hasOwnProperty.call(body, "pinned") ? Boolean(body.pinned) : null;
        const memory = memoryStore.setPinned(id, pinned);
        return { memory, memories: memoryStore.listPublic({ includeSuperseded: true }) };
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "POST" && /^\/api\/memories\/[^/]+\/restore$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split("/")[3]);
      const result = await withStore(async () => {
        const existing = memoryStore.getPublic(id);
        if (!existing) {
          const error = new Error("Memory not found.");
          error.status = 404;
          throw error;
        }
        const memory = memoryStore.restoreMemory(id);
        return { memory, memories: memoryStore.listPublic({ includeSuperseded: true }) };
      });
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/memories/")) {
      const id = decodeURIComponent(url.pathname.slice("/api/memories/".length).split("/")[0]);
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
      const id = decodeURIComponent(url.pathname.slice("/api/memories/".length).split("/")[0]);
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
          pinned: false,
        };
        store.conversations.unshift(conversation);
        store.activeConversationId = conversation.id;
        syncConversationIndex(conversation);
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
      const id = decodeURIComponent(url.pathname.slice("/api/memories/".length).split("/")[0]);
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
    if (req.method === "POST" && url.pathname === "/api/chat/stream") {
      await handleChatStreamRequest(req, res);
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
    console.log("Chat model: " + chatModel);
    console.log("Embedding model: " + embeddingModelName());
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
