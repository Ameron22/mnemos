"use strict";

const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("crypto");
const { asBuffer } = require("./crypto-store");
const {
  openLexicalIndex,
  fuseRrf,
  matchMode,
  hasPositiveLexicalScore,
  lexicalScoreForHit,
  isStrongLexicalHit,
  extractIdentifiers,
} = require("./lexical-index");

const MEMORY_TYPES = ["episodic", "factual", "preference"];
const RANK_WEIGHTS = {
  similarity: 0.7,
  recency: 0.15,
  importance: 0.15,
};
const RECENCY_HALF_LIFE_DAYS = 21;
const TOP_K = 6;
const MIN_SIMILARITY = 0.55;
const RELATIVE_SIMILARITY_GAP = 0.12;
const NAME_QUERY_RE = /\b(name|who am i|what is my name|who are you talking to)\b/i;
const IDENTITY_QUERY_RE =
  /\b(?:who am i|who i am|what(?:'s| is) my name|call me|introduce myself|how should i introduce|say i am|who should i say|what should i (?:say|tell))\b/i;
const IMPORTANCE_FLOOR = 0.18;
const RECALL_BOOST_STEP = 0.22;
const DECAY_HALF_LIFE_DAYS = {
  episodic: 12,
  factual: 55,
  preference: 80,
};
const RELATED_LIMIT = 2;
const RELATED_SEED_COUNT = 3;
const RELATED_MIN_SIMILARITY = 0.68;
const RELATED_MIN_TAG_SIMILARITY = 0.52;
const RELATED_MIN_SHARED_TAGS = 2;
const MEMORY_STATUSES = ["active", "superseded"];
const NEAR_DUPLICATE_SIMILARITY = 0.92;
const CANDIDATE_SIMILARITY = 0.55;
const CANDIDATE_LIMIT = 6;

function nowIso() {
  return new Date().toISOString();
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function normalizeFact(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-*]\s*/, "");
}

function factKey(text) {
  return normalizeFact(text).toLowerCase();
}

function isIdentityQuery(query) {
  const text = String(query || "");
  if (IDENTITY_QUERY_RE.test(text)) return true;
  return NAME_QUERY_RE.test(text);
}

function nameFactValue(text) {
  const value = normalizeFact(text);
  const patterns = [
    /\bthe user's name is\s+([A-Za-z][A-Za-z' -]{0,40})/i,
    /\buser's name is\s+([A-Za-z][A-Za-z' -]{0,40})/i,
    /^([A-Za-z][A-Za-z' -]{0,40})\s+is the user's name\b/i,
    /\bmy name is\s+([A-Za-z][A-Za-z' -]{0,40})/i,
  ];
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) return match[1].replace(/[.!,;:]+$/, "").trim().toLowerCase();
  }
  return null;
}

function titleCaseName(name) {
  return String(name || "").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const STOP = new Set([
  "the",
  "a",
  "an",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "that",
  "this",
  "these",
  "those",
  "user",
  "users",
  "my",
  "i",
  "me",
  "mine",
  "their",
  "them",
  "they",
  "of",
  "to",
  "and",
  "or",
  "for",
  "in",
  "on",
  "at",
  "with",
  "from",
  "as",
  "by",
]);

function stemToken(token) {
  if (token.endsWith("ies") && token.length > 4) return token.slice(0, -3) + "y";
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) return token.slice(0, -1);
  return token;
}

function contentTokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/'/g, "")
    .split(/[^a-z0-9]+/)
    .map(stemToken)
    .filter((token) => token.length > 1 && !STOP.has(token));
}

function sameFact(left, right) {
  const a = normalizeFact(left);
  const b = normalizeFact(right);
  if (!a || !b) return false;
  if (factKey(a) === factKey(b)) return true;
  const nameA = nameFactValue(a);
  const nameB = nameFactValue(b);
  if (nameA && nameB) return nameA === nameB;
  const tokensA = new Set(contentTokens(a));
  const tokensB = new Set(contentTokens(b));
  if (!tokensA.size || !tokensB.size) return false;
  let shared = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) shared += 1;
  }
  const union = tokensA.size + tokensB.size - shared;
  const jaccard = union ? shared / union : 0;
  if (jaccard >= 0.8 && Math.abs(tokensA.size - tokensB.size) <= 1) return true;
  const smaller = tokensA.size <= tokensB.size ? tokensA : tokensB;
  const larger = tokensA.size <= tokensB.size ? tokensB : tokensA;
  if (smaller.size >= 2) {
    let contained = true;
    for (const token of smaller) {
      if (!larger.has(token)) {
        contained = false;
        break;
      }
    }
    if (contained) return true;
  }
  return false;
}

function preferMemoryText(current, incoming) {
  const currentName = nameFactValue(current);
  const incomingName = nameFactValue(incoming);
  if (currentName || incomingName) {
    const name = currentName || incomingName;
    return "The user's name is " + titleCaseName(name) + ".";
  }
  const a = normalizeFact(current);
  const b = normalizeFact(incoming);
  if (b.length > a.length) return /[.!?]$/.test(b) ? b : b + ".";
  if (!/[.!?]$/.test(a) && a.length > 0) return a + ".";
  return a;
}

function extractTags(text) {
  const tags = [];
  const name = nameFactValue(text);
  if (name) tags.push("name", "identity");
  for (const token of contentTokens(text)) {
    if (!tags.includes(token)) tags.push(token);
    if (tags.length >= 8) break;
  }
  return tags;
}

function classifyMemory(text, requestedType) {
  const value = normalizeFact(text);
  if (MEMORY_TYPES.includes(requestedType)) {
    return {
      type: requestedType,
      importance: defaultImportance(requestedType, value),
      tags: extractTags(value),
    };
  }
  if (nameFactValue(value)) {
    return { type: "factual", importance: 0.95, tags: extractTags(value) };
  }
  if (/\b(like|likes|prefer|prefers|favorite|favourite|love|loves|enjoy|enjoys)\b/i.test(value)) {
    return { type: "preference", importance: 0.78, tags: extractTags(value) };
  }
  if (/\b(yesterday|today|tonight|visited|went|met|happened|remember when)\b/i.test(value)) {
    return { type: "episodic", importance: 0.48, tags: extractTags(value) };
  }
  return { type: "factual", importance: 0.66, tags: extractTags(value) };
}

function defaultImportance(type, text) {
  if (nameFactValue(text)) return 0.95;
  if (type === "preference") return 0.78;
  if (type === "episodic") return 0.48;
  return 0.66;
}

function encodeEmbedding(vector) {
  const floats = Float32Array.from(vector);
  return Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
}

function decodeEmbedding(blob) {
  if (!blob) return null;
  const bytes = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (!bytes.length || bytes.length % 4 !== 0) return null;
  const copy = Buffer.from(bytes);
  return Array.from(new Float32Array(copy.buffer, copy.byteOffset, copy.length / 4));
}

function cosineSimilarity(left, right) {
  if (!left || !right || !left.length || left.length !== right.length) return 0;
  let dot = 0;
  let normLeft = 0;
  let normRight = 0;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    dot += a * b;
    normLeft += a * a;
    normRight += b * b;
  }
  if (!normLeft || !normRight) return 0;
  return dot / (Math.sqrt(normLeft) * Math.sqrt(normRight));
}

function recencyScore(iso, nowMs) {
  const then = Date.parse(iso || "");
  if (!Number.isFinite(then)) return 0.5;
  const ageDays = Math.max(0, (nowMs - then) / 86400000);
  return Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS);
}

function decayHalfLifeDays(type) {
  return DECAY_HALF_LIFE_DAYS[type] || DECAY_HALF_LIFE_DAYS.factual;
}

function boostedImportance(baseImportance, recallCount) {
  const base = clamp(Number(baseImportance) || 0, 0, 1);
  const recalls = Math.max(0, Math.floor(Number(recallCount) || 0));
  let value = base;
  for (let i = 1; i <= recalls; i += 1) {
    const room = 1 - value;
    if (room <= 0) break;
    value = Math.min(1, value + room * (RECALL_BOOST_STEP / i));
    if (1 - value < 1e-6) return 1;
  }
  return value;
}

function lifecycleAnchor(row) {
  return row.last_recalled_at || row.lastRecalledAt || row.updated_at || row.updatedAt || row.created_at || row.createdAt || null;
}

function isPinnedFlag(value) {
  return value === true || value === 1 || value === "1";
}

function rowPinned(row) {
  if (!row) return false;
  if (row.pinned != null) return isPinnedFlag(row.pinned);
  return false;
}

function computeEffectiveImportance(row, nowMs) {
  const base = row.base_importance != null ? row.base_importance : row.baseImportance != null ? row.baseImportance : row.importance;
  const boosted = boostedImportance(base, row.recall_count != null ? row.recall_count : row.recallCount);
  if (rowPinned(row)) return round4(clamp(boosted, 0, 1));
  if (boosted <= IMPORTANCE_FLOOR) return round4(boosted);
  const then = Date.parse(lifecycleAnchor(row) || "");
  const ageDays = Number.isFinite(then) ? Math.max(0, ((nowMs || Date.now()) - then) / 86400000) : 0;
  const factor = Math.pow(0.5, ageDays / decayHalfLifeDays(row.type));
  const decayed = IMPORTANCE_FLOOR + (boosted - IMPORTANCE_FLOOR) * factor;
  return round4(clamp(decayed, IMPORTANCE_FLOOR, 1));
}

function effectiveImportance(row, nowMs) {
  return computeEffectiveImportance(row, nowMs);
}

function lifecycleReason(memory) {
  if (memory && (memory.pinned || memory.lifecycle === "pinned")) return "pinned · no decay";
  const stateName = (memory && memory.lifecycle) || "stable";
  if (stateName === "boosted") return "boosted by recall";
  if (stateName === "decayed") return "decayed over time";
  return "stable";
}

function lifecycleIndicator(baseImportance, boosted, effective, pinned) {
  if (pinned) return "pinned";
  const base = Number(baseImportance) || 0;
  if (effective > base + 0.005) return "boosted";
  if (effective < base - 0.005) return "decayed";
  if (boosted > base + 0.005 && effective + 0.005 < boosted) return "boosted";
  return "stable";
}

function sharedTags(left, right) {
  const other = new Set((right || []).map((tag) => String(tag).toLowerCase()));
  return (left || []).map((tag) => String(tag).toLowerCase()).filter((tag) => other.has(tag));
}

function parseTags(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : [];
  } catch (err) {
    return String(raw)
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
}

function publicMemory(row, includeVector, nowMs) {
  const embedding = decodeEmbedding(row.embedding);
  const baseImportance = clamp(
    Number(row.base_importance != null ? row.base_importance : row.importance) || 0,
    0,
    1
  );
  const recallCount = Math.max(0, Math.floor(Number(row.recall_count) || 0));
  const boosted = boostedImportance(baseImportance, recallCount);
  const pinned = rowPinned(row);
  const effective = effectiveImportance(
    {
      ...row,
      base_importance: baseImportance,
      recall_count: recallCount,
      pinned,
    },
    nowMs || Date.now()
  );
  const memory = {
    id: row.id,
    text: row.text,
    source: row.source || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tags: parseTags(row.tags),
    type: row.type,
    importance: Number(row.importance),
    baseImportance: round4(baseImportance),
    effectiveImportance: effective,
    recallCount,
    lastRecalledAt: row.last_recalled_at || null,
    pinned,
    lifecycle: lifecycleIndicator(baseImportance, boosted, effective, pinned),
    lifecycleReason: pinned ? "pinned · no decay" : lifecycleReason({ lifecycle: lifecycleIndicator(baseImportance, boosted, effective, pinned) }),
    embedding: {
      stored: Boolean(embedding && embedding.length),
      dimensions: embedding ? embedding.length : Number(row.embedding_dim) || 0,
      model: row.embedding_model || null,
    },
    status: MEMORY_STATUSES.includes(row.status) ? row.status : "active",
    supersededBy: row.superseded_by || null,
    superseded_by: row.superseded_by || null,
    supersededAt: row.superseded_at || null,
    supersedeReason: row.supersede_reason || null,
    supersedes: [],
  };
  if (includeVector) memory.vector = embedding;
  return memory;
}

function isActiveRow(row) {
  return !row || !row.status || row.status === "active";
}

function openMemoryStore(dbPath, options) {
  const cryptoStore = options && options.crypto ? options.crypto : null;
  const lexicalIndex = (options && options.lexicalIndex) || openLexicalIndex();
  const ownsLexicalIndex = !(options && options.lexicalIndex);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_settings (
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
      base_importance REAL,
      status TEXT NOT NULL DEFAULT 'active',
      superseded_by TEXT,
      superseded_at TEXT,
      supersede_reason TEXT,
      pinned INTEGER NOT NULL DEFAULT 0
    );
  `);

  function columnNames() {
    return db.prepare("PRAGMA table_info(memories)").all().map((column) => column.name);
  }

  function migrateLifecycle() {
    const columns = new Set(columnNames());
    if (!columns.has("recall_count")) {
      db.exec("ALTER TABLE memories ADD COLUMN recall_count INTEGER NOT NULL DEFAULT 0");
    }
    if (!columns.has("last_recalled_at")) {
      db.exec("ALTER TABLE memories ADD COLUMN last_recalled_at TEXT");
    }
    if (!columns.has("base_importance")) {
      db.exec("ALTER TABLE memories ADD COLUMN base_importance REAL");
    }
    db.exec("UPDATE memories SET recall_count = 0 WHERE recall_count IS NULL");
    db.exec("UPDATE memories SET base_importance = importance WHERE base_importance IS NULL");
  }

  function migrateContradiction() {
    const columns = new Set(columnNames());
    if (!columns.has("status")) {
      db.exec("ALTER TABLE memories ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    }
    if (!columns.has("superseded_by")) {
      db.exec("ALTER TABLE memories ADD COLUMN superseded_by TEXT");
    }
    if (!columns.has("superseded_at")) {
      db.exec("ALTER TABLE memories ADD COLUMN superseded_at TEXT");
    }
    if (!columns.has("supersede_reason")) {
      db.exec("ALTER TABLE memories ADD COLUMN supersede_reason TEXT");
    }
    db.exec("UPDATE memories SET status = 'active' WHERE status IS NULL OR status = ''");
  }

  function migratePinned() {
    const columns = new Set(columnNames());
    if (!columns.has("pinned")) {
      db.exec("ALTER TABLE memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    }
    db.exec("UPDATE memories SET pinned = 0 WHERE pinned IS NULL");
  }

  migrateLifecycle();
  migrateContradiction();
  migratePinned();

  const statements = {
    getMeta: db.prepare("SELECT value FROM meta WHERE key = ?"),
    setMeta: db.prepare(
      "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ),
    getSetting: db.prepare("SELECT value FROM app_settings WHERE key = ?"),
    setSetting: db.prepare(
      "INSERT INTO app_settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ),
    list: db.prepare("SELECT * FROM memories ORDER BY updated_at DESC, created_at DESC"),
    get: db.prepare("SELECT * FROM memories WHERE id = ?"),
    insert: db.prepare(`
      INSERT INTO memories (
        id, text, source, created_at, updated_at, tags, type, importance, embedding, embedding_dim, embedding_model,
        recall_count, last_recalled_at, base_importance, status, superseded_by, superseded_at, supersede_reason, pinned
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    update: db.prepare(`
      UPDATE memories
      SET text = ?, source = ?, updated_at = ?, tags = ?, type = ?, importance = ?, embedding = ?, embedding_dim = ?, embedding_model = ?,
          recall_count = ?, last_recalled_at = ?, base_importance = ?
      WHERE id = ?
    `),
    markSuperseded: db.prepare(`
      UPDATE memories
      SET status = 'superseded', superseded_by = ?, superseded_at = ?, supersede_reason = ?
      WHERE id = ?
    `),
    restore: db.prepare(`
      UPDATE memories
      SET status = 'active', superseded_by = NULL, superseded_at = NULL, supersede_reason = NULL
      WHERE id = ?
    `),
    setReason: db.prepare("UPDATE memories SET supersede_reason = ? WHERE id = ?"),
    setPinned: db.prepare("UPDATE memories SET pinned = ? WHERE id = ?"),
    recordRecall: db.prepare(`
      UPDATE memories
      SET recall_count = ?, last_recalled_at = ?
      WHERE id = ?
    `),
    delete: db.prepare("DELETE FROM memories WHERE id = ?"),
    clear: db.prepare("DELETE FROM memories"),
    count: db.prepare("SELECT COUNT(*) AS n FROM memories"),
  };

  function decryptRow(row) {
    if (!row) return row;
    if (!cryptoStore) return row;
    const embeddingBytes = row.embedding ? asBuffer(row.embedding) : null;
    return {
      ...row,
      text: cryptoStore.decryptString(row.text),
      source: row.source == null ? row.source : cryptoStore.decryptString(row.source),
      tags: cryptoStore.decryptString(row.tags),
      embedding: embeddingBytes ? cryptoStore.decryptBuffer(embeddingBytes) : null,
      supersede_reason:
        row.supersede_reason == null || row.supersede_reason === ""
          ? row.supersede_reason
          : cryptoStore.decryptString(row.supersede_reason),
    };
  }

  function encryptText(value) {
    if (!cryptoStore) return value;
    return cryptoStore.encryptString(value == null ? "" : String(value));
  }

  function encryptTags(tags) {
    const json = JSON.stringify(tags || []);
    return cryptoStore ? cryptoStore.encryptString(json) : json;
  }

  function encryptEmbedding(blob) {
    if (!blob) return null;
    const bytes = asBuffer(blob);
    if (!cryptoStore) return bytes;
    if (cryptoStore.isEncryptedBlob(bytes)) return bytes;
    return cryptoStore.encryptBuffer(bytes);
  }

  function rowNeedsEncryption(row) {
    if (!cryptoStore || !row) return false;
    if (!cryptoStore.isEncryptedString(row.text)) return true;
    if (row.source && !cryptoStore.isEncryptedString(row.source)) return true;
    if (row.tags && !cryptoStore.isEncryptedString(row.tags)) return true;
    if (row.embedding && !cryptoStore.isEncryptedBlob(asBuffer(row.embedding))) return true;
    if (row.supersede_reason && !cryptoStore.isEncryptedString(row.supersede_reason)) return true;
    return false;
  }

  function getMeta(key) {
    const row = statements.getMeta.get(key);
    return row ? row.value : null;
  }

  function setMeta(key, value) {
    statements.setMeta.run(key, String(value));
  }

  function getSetting(key) {
    const row = statements.getSetting.get(key);
    return row ? row.value : null;
  }

  function setSetting(key, value) {
    statements.setSetting.run(key, String(value));
  }

  function listRawRows() {
    return statements.list.all();
  }

  function listRows() {
    return listRawRows().map(decryptRow);
  }

  function currentNow(options) {
    return (options && options.nowMs) || Date.now();
  }

  function attachRelated(memories, nowMs) {
    return memories.map((memory) => ({
      ...memory,
      related: relatedForMemory(memory.id, memories, RELATED_LIMIT, nowMs),
    }));
  }

  function relatedForMemory(id, memories, limit, nowMs) {
    const source = memories.find((item) => item.id === id);
    if (!source || !source.vector) return [];
    const scored = [];
    for (const candidate of memories) {
      if (candidate.id === id || !candidate.vector) continue;
      const similarity = Math.max(0, cosineSimilarity(source.vector, candidate.vector));
      const overlap = sharedTags(source.tags, candidate.tags);
      const qualifies =
        similarity >= RELATED_MIN_SIMILARITY ||
        (overlap.length >= RELATED_MIN_SHARED_TAGS && similarity >= RELATED_MIN_TAG_SIMILARITY);
      if (!qualifies) continue;
      scored.push({
        id: candidate.id,
        text: candidate.text,
        type: candidate.type,
        tags: candidate.tags,
        similarity: round4(similarity),
        sharedTags: overlap,
        reason: similarity >= RELATED_MIN_SIMILARITY && overlap.length ? "vector+tags" : similarity >= RELATED_MIN_SIMILARITY ? "vector" : "tags",
        effectiveImportance: candidate.effectiveImportance,
      });
    }
    scored.sort((a, b) => b.similarity - a.similarity || b.sharedTags.length - a.sharedTags.length);
    return scored.slice(0, limit || RELATED_LIMIT);
  }

  function includeSuperseded(options) {
    return Boolean(options && options.includeSuperseded);
  }

  function visibleRows(options) {
    const rows = listRows();
    if (includeSuperseded(options)) return rows;
    return rows.filter(isActiveRow);
  }

  function supersedesFor(id, rows, nowMs) {
    return (rows || [])
      .filter((row) => row.superseded_by === id)
      .map((row) => {
        const memory = publicMemory(row, false, nowMs);
        return {
          id: memory.id,
          text: memory.text,
          status: memory.status,
          supersededAt: memory.supersededAt,
          supersedeReason: memory.supersedeReason,
        };
      });
  }

  function attachChain(memory, rows, nowMs) {
    memory.supersedes = supersedesFor(memory.id, rows, nowMs);
    if (memory.supersededBy) {
      const replacement = rows.find((row) => row.id === memory.supersededBy);
      memory.supersededByText = replacement ? replacement.text : null;
    } else {
      memory.supersededByText = null;
    }
    return memory;
  }

  function listPublic(options) {
    const nowMs = currentNow(options);
    const allRows = listRows();
    const memories = visibleRows(options).map((row) => attachChain(publicMemory(row, true, nowMs), allRows, nowMs));
    return attachRelated(memories, nowMs).map((memory) => {
      const copy = { ...memory };
      delete copy.vector;
      return copy;
    });
  }

  function getPublic(id, options) {
    const nowMs = currentNow(options);
    const row = decryptRow(statements.get.get(id));
    if (!row) return null;
    const allRows = listRows();
    const memory = attachChain(publicMemory(row, false, nowMs), allRows, nowMs);
    const listed = allRows.filter(isActiveRow).map((item) => publicMemory(item, true, nowMs));
    memory.related = relatedForMemory(id, listed, RELATED_LIMIT, nowMs);
    return memory;
  }

  function findDuplicate(text, exceptId) {
    const row = listRows().find((item) => item.id !== exceptId && isActiveRow(item) && sameFact(item.text, text));
    return row ? publicMemory(row, false) : null;
  }

  function similarActive(vector, options) {
    const limit = (options && options.limit) || CANDIDATE_LIMIT;
    const minSimilarity = options && options.minSimilarity != null ? options.minSimilarity : CANDIDATE_SIMILARITY;
    const exceptId = options && options.exceptId;
    const scored = [];
    for (const row of listRows()) {
      if (!isActiveRow(row) || row.id === exceptId) continue;
      const embedding = decodeEmbedding(row.embedding);
      if (!embedding || !embedding.length || !vector) continue;
      const similarity = Math.max(0, cosineSimilarity(vector, embedding));
      if (similarity < minSimilarity) continue;
      scored.push({
        ...publicMemory(row, true),
        similarity: round4(similarity),
      });
    }
    scored.sort((a, b) => b.similarity - a.similarity);
    return scored.slice(0, limit);
  }

  function storedImportance(record, existing) {
    if (record && record.baseImportance != null && record.baseImportance !== "") {
      return clamp(Number(record.baseImportance), 0, 1);
    }
    if (record && record.importance != null && record.importance !== "") {
      return clamp(Number(record.importance), 0, 1);
    }
    if (existing && existing.base_importance != null) return clamp(Number(existing.base_importance), 0, 1);
    if (existing && existing.importance != null) return clamp(Number(existing.importance), 0, 1);
    return 0.66;
  }

  function insertMemory(record) {
    const importance = storedImportance(record);
    statements.insert.run(
      record.id,
      encryptText(record.text),
      encryptText(record.source || ""),
      record.createdAt,
      record.updatedAt,
      encryptTags(record.tags || []),
      record.type,
      importance,
      encryptEmbedding(record.embeddingBlob || null),
      record.embeddingDim || null,
      record.embeddingModel || null,
      Math.max(0, Math.floor(Number(record.recallCount) || 0)),
      record.lastRecalledAt || null,
      importance,
      MEMORY_STATUSES.includes(record.status) ? record.status : "active",
      record.supersededBy || record.superseded_by || null,
      record.supersededAt || record.superseded_at || null,
      record.supersedeReason || record.supersede_reason
        ? encryptText(record.supersedeReason || record.supersede_reason)
        : null,
      record.pinned ? 1 : 0
    );
    lexicalIndex.upsertMemory({
      id: record.id,
      text: record.text,
      tags: record.tags || [],
      source: record.source || "",
      status: MEMORY_STATUSES.includes(record.status) ? record.status : "active",
    });
    return getPublic(record.id);
  }

  function updateRow(id, record) {
    const existing = statements.get.get(id);
    if (!existing) return null;
    const importance = storedImportance(record, existing);
    const recallCount =
      record.recallCount != null ? Math.max(0, Math.floor(Number(record.recallCount) || 0)) : Math.max(0, Math.floor(Number(existing.recall_count) || 0));
    const lastRecalledAt = record.lastRecalledAt !== undefined ? record.lastRecalledAt : existing.last_recalled_at || null;
    statements.update.run(
      encryptText(record.text),
      encryptText(record.source || ""),
      record.updatedAt,
      encryptTags(record.tags || []),
      record.type,
      importance,
      encryptEmbedding(record.embeddingBlob || null),
      record.embeddingDim || null,
      record.embeddingModel || null,
      recallCount,
      lastRecalledAt,
      importance,
      id
    );
    const updated = getPublic(id);
    if (updated) {
      lexicalIndex.upsertMemory({
        id: updated.id,
        text: updated.text,
        tags: updated.tags,
        source: updated.source,
        status: updated.status,
      });
    }
    return updated;
  }

  function recordRecalls(ids, recalledAt) {
    const stamp = recalledAt || nowIso();
    const updated = [];
    for (const id of ids || []) {
      const existing = statements.get.get(id);
      if (!existing) continue;
      const nextCount = Math.max(0, Math.floor(Number(existing.recall_count) || 0)) + 1;
      statements.recordRecall.run(nextCount, stamp, id);
      updated.push(getPublic(id));
    }
    return updated;
  }

  function markSuperseded(id, replacementId, reason, supersededAt) {
    const existing = statements.get.get(id);
    if (!existing) return null;
    statements.markSuperseded.run(
      replacementId || null,
      supersededAt || nowIso(),
      reason ? encryptText(reason) : null,
      id
    );
    lexicalIndex.setMemoryStatus(id, "superseded");
    return getPublic(id);
  }

  function restoreMemory(id) {
    const existing = statements.get.get(id);
    if (!existing) return null;
    statements.restore.run(id);
    lexicalIndex.setMemoryStatus(id, "active");
    return getPublic(id);
  }

  function setPinned(id, pinned) {
    const existing = statements.get.get(id);
    if (!existing) return null;
    const next = pinned == null ? (rowPinned(existing) ? 0 : 1) : pinned ? 1 : 0;
    statements.setPinned.run(next, id);
    return getPublic(id);
  }

  function deleteMemory(id) {
    const before = statements.get.get(id);
    if (!before) return false;
    statements.delete.run(id);
    lexicalIndex.removeMemory(id);
    return true;
  }

  function count() {
    return Number(statements.count.get().n || 0);
  }

  function checkpoint() {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  function vacuum() {
    checkpoint();
    db.exec("VACUUM");
    checkpoint();
  }

  function migrateEncryption() {
    if (!cryptoStore) return { changed: 0, vacuumed: false };
    let changed = 0;
    for (const row of listRawRows()) {
      if (!rowNeedsEncryption(row)) continue;
      const decrypted = decryptRow(row);
      const tags = parseTags(decrypted.tags);
      statements.update.run(
        encryptText(decrypted.text),
        encryptText(decrypted.source || ""),
        decrypted.updated_at,
        encryptTags(tags),
        decrypted.type,
        decrypted.importance,
        encryptEmbedding(decrypted.embedding),
        decrypted.embedding_dim,
        decrypted.embedding_model,
        Math.max(0, Math.floor(Number(decrypted.recall_count) || 0)),
        decrypted.last_recalled_at || null,
        decrypted.base_importance != null ? decrypted.base_importance : decrypted.importance,
        decrypted.id
      );
      if (decrypted.supersede_reason) {
        statements.setReason.run(encryptText(decrypted.supersede_reason), decrypted.id);
      }
      lexicalIndex.upsertMemory({
        id: decrypted.id,
        text: decrypted.text,
        tags,
        source: decrypted.source || "",
        status: decrypted.status || "active",
      });
      changed += 1;
    }
    if (changed) {
      setMeta("encryption", "aes-256-gcm");
      setMeta("encryptedAt", nowIso());
      vacuum();
    } else {
      setMeta("encryption", "aes-256-gcm");
      checkpoint();
    }
    return { changed, vacuumed: changed > 0 };
  }

  function clearAll() {
    statements.clear.run();
    lexicalIndex.clearMemories();
    vacuum();
    return count();
  }

  function encryptionStatus() {
    const raw = listRawRows();
    const encryptedRows = raw.filter((row) => cryptoStore && cryptoStore.isEncryptedString(row.text)).length;
    return {
      enabled: Boolean(cryptoStore),
      algorithm: cryptoStore ? "AES-256-GCM" : null,
      rows: raw.length,
      encryptedRows,
      atRest: Boolean(cryptoStore) && encryptedRows === raw.length,
    };
  }

  function rankMemories(query, queryVector, options) {
    const nowMs = (options && options.nowMs) || Date.now();
    const limit = (options && options.limit) || TOP_K;
    const minSimilarity = options && options.minSimilarity != null ? options.minSimilarity : MIN_SIMILARITY;
    const nameQuery = isIdentityQuery(query);
    const ranked = [];
    const vectors = new Map();

    const includeHistory = Boolean(options && options.includeSuperseded);
    for (const row of listRows()) {
      if (!includeHistory && !isActiveRow(row)) continue;
      const vector = decodeEmbedding(row.embedding);
      if (!vector || !vector.length) {
        const error = new Error(
          "A stored memory is missing its embedding. Recall cannot continue until every memory is embedded with the local embedding model."
        );
        error.status = 503;
        throw error;
      }
      vectors.set(row.id, vector);
      let similarity = Math.max(0, cosineSimilarity(queryVector, vector));
      const recency = recencyScore(row.updated_at || row.created_at, nowMs);
      const published = publicMemory(row, false, nowMs);
      const importance = published.effectiveImportance;
      if (nameQuery && nameFactValue(row.text)) {
        similarity = Math.max(similarity, 0.92);
      }
      const score =
        RANK_WEIGHTS.similarity * similarity +
        RANK_WEIGHTS.recency * recency +
        RANK_WEIGHTS.importance * importance;
      ranked.push({
        id: row.id,
        text: row.text,
        type: row.type,
        tags: parseTags(row.tags),
        importance: round4(importance),
        baseImportance: published.baseImportance,
        effectiveImportance: published.effectiveImportance,
        recallCount: published.recallCount,
        lastRecalledAt: published.lastRecalledAt,
        lifecycle: published.lifecycle,
        pinned: published.pinned,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        similarity: round4(similarity),
        recency: round4(recency),
        score: round4(score),
        matchType: "direct",
        status: row.status || "active",
      });
    }

    ranked.sort((a, b) => b.score - a.score || b.similarity - a.similarity);
    ranked.forEach((item, index) => {
      item.vectorRank = index + 1;
    });

    const lexicalHits = lexicalIndex.searchMemories(query, {
      includeSuperseded: includeHistory,
      limit: Math.max(limit * 4, 24),
    });
    const lexicalById = new Map();
    let lexicalRank = 0;
    for (const hit of lexicalHits) {
      const candidate = ranked.find((item) => item.id === hit.id);
      if (!candidate) continue;
      const lexicalText = candidate.text + " " + (candidate.tags || []).join(" ");
      if (!isStrongLexicalHit(query, lexicalText)) continue;
      const lexicalScore = lexicalScoreForHit(query, lexicalText, hit.bm25);
      if (!hasPositiveLexicalScore(lexicalScore)) continue;
      lexicalRank += 1;
      lexicalById.set(hit.id, {
        lexicalRank,
        lexicalScore,
        bm25: round4(hit.bm25),
      });
    }

    for (const item of ranked) {
      const lexical = lexicalById.get(item.id);
      item.lexicalRank = lexical ? lexical.lexicalRank : null;
      item.lexicalScore = lexical ? lexical.lexicalScore : 0;
      item.bm25 = lexical ? lexical.bm25 : null;
      item.rrfScore = fuseRrf(item.vectorRank, item.lexicalRank);
      item.matchMode = matchMode(item.vectorRank, item.lexicalRank, item.lexicalScore);
    }

    ranked.sort(
      (a, b) =>
        b.rrfScore - a.rrfScore ||
        b.score - a.score ||
        b.similarity - a.similarity
    );

    const bestSimilarity = ranked.reduce((max, item) => Math.max(max, item.similarity), 0);
    const cutoff = Math.max(minSimilarity, bestSimilarity - RELATIVE_SIMILARITY_GAP);
    const identifierQuery = extractIdentifiers(query).length > 0;
    const selected = [];
    for (const item of ranked) {
      const lexicalLift = identifierQuery && Boolean(item.lexicalRank);
      if (item.similarity >= cutoff || lexicalLift) {
        selected.push(item);
      }
      if (selected.length >= limit) break;
    }
    if (nameQuery) {
      const nameHit = ranked.find((item) => nameFactValue(item.text));
      if (nameHit && !selected.some((item) => item.id === nameHit.id)) {
        selected.unshift(nameHit);
      }
    }
    const direct = selected.slice(0, limit).map((item) => ({ ...item, matchType: "direct" }));
    const related = relatedFromDirect(direct, ranked, vectors, RELATED_LIMIT);
    return {
      used: direct.concat(related),
      direct,
      related,
      ranked,
      weights: RANK_WEIGHTS,
    };
  }

  function relatedFromDirect(direct, ranked, vectors, limit) {
    const selectedIds = new Set(direct.map((item) => item.id));
    const seeds = direct.slice(0, RELATED_SEED_COUNT);
    const best = new Map();
    for (const seed of seeds) {
      const seedVector = vectors.get(seed.id);
      if (!seedVector) continue;
      for (const candidate of ranked) {
        if (selectedIds.has(candidate.id)) continue;
        const candidateVector = vectors.get(candidate.id);
        if (!candidateVector) continue;
        const similarity = Math.max(0, cosineSimilarity(seedVector, candidateVector));
        const overlap = sharedTags(seed.tags, candidate.tags);
        const qualifies =
          similarity >= RELATED_MIN_SIMILARITY ||
          (overlap.length >= RELATED_MIN_SHARED_TAGS && similarity >= RELATED_MIN_TAG_SIMILARITY);
        if (!qualifies) continue;
        const previous = best.get(candidate.id);
        if (previous && previous.relatedSimilarity >= similarity) continue;
        best.set(candidate.id, {
          ...candidate,
          matchType: "related",
          relatedTo: seed.id,
          relatedToText: seed.text,
          relatedSimilarity: round4(similarity),
          sharedTags: overlap,
          relatedReason:
            similarity >= RELATED_MIN_SIMILARITY && overlap.length
              ? "vector+tags"
              : similarity >= RELATED_MIN_SIMILARITY
                ? "vector"
                : "tags",
        });
      }
    }
    return Array.from(best.values())
      .sort((a, b) => b.relatedSimilarity - a.relatedSimilarity || b.score - a.score)
      .slice(0, limit || RELATED_LIMIT);
  }

  const api = {
    db,
    dbPath,
    lexicalIndex,
    getMeta,
    setMeta,
    getSetting,
    setSetting,
    listPublic,
    getPublic,
    findDuplicate,
    insertMemory,
    updateRow,
    recordRecalls,
    deleteMemory,
    count,
    rankMemories,
    recallMemories: rankMemories,
    similarActive,
    markSuperseded,
    restoreMemory,
    setPinned,
    migratePinned,
    listRows,
    listRawRows,
    migrateEncryption,
    migrateLifecycle,
    migrateContradiction,
    vacuum,
    checkpoint,
    clearAll,
    encryptionStatus,
    close() {
      checkpoint();
      db.close();
      if (ownsLexicalIndex) lexicalIndex.close();
    },
  };
  lexicalIndex.hydrateMemories(listRows());
  return api;
}

function buildMemoryRecord(input, embedding, embeddingModel) {
  const text = normalizeFact(input.text);
  const classified = classifyMemory(text, input.type);
  const tags = Array.isArray(input.tags) && input.tags.length ? parseTags(input.tags) : classified.tags;
  const importance =
    input.importance == null || input.importance === ""
      ? classified.importance
      : clamp(Number(input.importance), 0, 1);
  const createdAt = input.createdAt || nowIso();
  const updatedAt = input.updatedAt || createdAt;
  return {
    id: input.id || randomUUID(),
    text,
    source: input.source || "",
    createdAt,
    updatedAt,
    tags,
    type: MEMORY_TYPES.includes(input.type) ? input.type : classified.type,
    importance: Number.isFinite(importance) ? importance : classified.importance,
    baseImportance: Number.isFinite(importance) ? importance : classified.importance,
    recallCount: Math.max(0, Math.floor(Number(input.recallCount) || 0)),
    lastRecalledAt: input.lastRecalledAt || null,
    embeddingBlob: embedding ? encodeEmbedding(embedding) : null,
    embeddingDim: embedding ? embedding.length : null,
    embeddingModel: embedding ? embeddingModel : null,
    status: MEMORY_STATUSES.includes(input.status) ? input.status : "active",
    supersededBy: input.supersededBy || input.superseded_by || null,
    supersededAt: input.supersededAt || input.superseded_at || null,
    supersedeReason: input.supersedeReason || input.supersede_reason || null,
    pinned: Boolean(input.pinned),
  };
}

module.exports = {
  MEMORY_TYPES,
  RANK_WEIGHTS,
  TOP_K,
  MIN_SIMILARITY,
  IMPORTANCE_FLOOR,
  DECAY_HALF_LIFE_DAYS,
  RELATED_LIMIT,
  RELATED_MIN_SIMILARITY,
  MEMORY_STATUSES,
  NEAR_DUPLICATE_SIMILARITY,
  CANDIDATE_SIMILARITY,
  CANDIDATE_LIMIT,
  nowIso,
  normalizeFact,
  factKey,
  nameFactValue,
  isIdentityQuery,
  titleCaseName,
  sameFact,
  preferMemoryText,
  classifyMemory,
  extractTags,
  parseTags,
  encodeEmbedding,
  decodeEmbedding,
  cosineSimilarity,
  recencyScore,
  boostedImportance,
  effectiveImportance,
  computeEffectiveImportance,
  lifecycleIndicator,
  lifecycleReason,
  isPinnedFlag,
  publicMemory,
  isActiveRow,
  openMemoryStore,
  buildMemoryRecord,
};
