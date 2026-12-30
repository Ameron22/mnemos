"use strict";

const { DatabaseSync } = require("node:sqlite");

const RRF_K = 60;
const FTS_STOP = new Set([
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
  "what",
  "which",
  "where",
  "when",
  "who",
  "whom",
  "whose",
  "why",
  "how",
  "does",
  "did",
  "do",
  "can",
  "could",
  "would",
  "should",
  "please",
  "tell",
  "about",
  "into",
  "than",
  "then",
  "there",
  "here",
  "just",
  "also",
  "any",
  "all",
  "not",
  "no",
  "yes",
  "if",
  "so",
  "it",
  "its",
  "you",
  "your",
  "we",
  "our",
  "am",
]);

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function stemToken(token) {
  if (token.endsWith("ies") && token.length > 4) return token.slice(0, -3) + "y";
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) return token.slice(0, -1);
  return token;
}

function rawTokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

function contentTokens(text) {
  return rawTokens(text)
    .map(stemToken)
    .filter((token) => token.length > 1 && !FTS_STOP.has(token) && !FTS_STOP.has(stemToken(token)));
}

function extractIdentifiers(text) {
  const value = String(text || "");
  const found = [];
  const patterns = [
    /\b[A-Za-z]{1,16}[-_][A-Za-z0-9][-_A-Za-z0-9]{0,32}\b/g,
    /\b[A-Za-z]*\d+[A-Za-z0-9][-A-Za-z0-9]{0,24}\b/g,
    /\b[A-Za-z]{2,}\d{2,}[A-Za-z0-9]*\b/g,
  ];
  for (const pattern of patterns) {
    const matches = value.match(pattern) || [];
    for (const match of matches) {
      const normalized = match.toLowerCase();
      if (normalized.length >= 4 && !found.includes(normalized)) found.push(normalized);
    }
  }
  return found;
}

function normalizeIdentifier(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function textHasIdentifier(text, identifier) {
  const haystack = String(text || "").toLowerCase();
  const needle = String(identifier || "").toLowerCase();
  if (!needle) return false;
  if (haystack.includes(needle)) return true;
  const compactHay = normalizeIdentifier(haystack);
  const compactNeedle = normalizeIdentifier(needle);
  return compactNeedle.length >= 4 && compactHay.includes(compactNeedle);
}

function quoteFtsToken(token) {
  return '"' + String(token || "").replace(/"/g, '""') + '"';
}

function sanitizeFtsQuery(query) {
  const tokens = [];
  for (const token of rawTokens(query)) {
    if (FTS_STOP.has(token) || FTS_STOP.has(stemToken(token))) continue;
    if (!tokens.includes(token)) tokens.push(token);
  }
  for (const identifier of extractIdentifiers(query)) {
    for (const part of rawTokens(identifier)) {
      if (!tokens.includes(part) && !FTS_STOP.has(part)) tokens.push(part);
    }
  }
  if (!tokens.length) return null;
  return tokens.map(quoteFtsToken).join(" OR ");
}

function lexicalScoreFromBm25(bm25) {
  const value = Number(bm25);
  if (!Number.isFinite(value)) return 0;
  return round4(Math.max(0, -value));
}

function overlapLexicalScore(query, text) {
  const identifiers = extractIdentifiers(query);
  if (identifiers.length && identifiers.some((identifier) => textHasIdentifier(text, identifier))) {
    return 1;
  }
  const queryTokens = contentTokens(query);
  if (!queryTokens.length) return 0;
  const docTokens = new Set(contentTokens(text));
  const shared = queryTokens.filter((token) => docTokens.has(token));
  if (!shared.length) return 0;
  return round4(shared.length / queryTokens.length);
}

function lexicalScoreForHit(query, text, bm25) {
  return round4(Math.max(lexicalScoreFromBm25(bm25), overlapLexicalScore(query, text)));
}

function rrfContribution(rank) {
  const value = Number(rank);
  if (!Number.isFinite(value) || value < 1) return 0;
  return 1 / (RRF_K + value);
}

function fuseRrf(vectorRank, lexicalRank) {
  return round4(rrfContribution(vectorRank) + rrfContribution(lexicalRank));
}

function hasPositiveLexicalScore(lexicalScore) {
  const value = Number(lexicalScore);
  return Number.isFinite(value) && value > 0;
}

function matchMode(vectorRank, lexicalRank, lexicalScore) {
  const hasVector = Number(vectorRank) >= 1;
  const hasLexical = Number(lexicalRank) >= 1 && (lexicalScore == null || hasPositiveLexicalScore(lexicalScore));
  if (hasVector && hasLexical) return "hybrid";
  if (hasLexical) return "lexical";
  return "semantic";
}

function isStrongLexicalHit(query, text) {
  const identifiers = extractIdentifiers(query);
  if (identifiers.length) {
    return identifiers.some((identifier) => textHasIdentifier(text, identifier));
  }
  const queryTokens = contentTokens(query);
  if (!queryTokens.length) return false;
  const docTokens = new Set(contentTokens(text));
  const shared = queryTokens.filter((token) => docTokens.has(token));
  if (!shared.length) return false;
  if (shared.length >= 2) return true;
  return shared[0].length >= 5;
}

function openLexicalIndex() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE VIRTUAL TABLE memories_fts USING fts5(
      memory_id UNINDEXED,
      status UNINDEXED,
      body,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE chunks_fts USING fts5(
      chunk_id UNINDEXED,
      document_id UNINDEXED,
      body,
      tokenize = 'unicode61 remove_diacritics 2'
    );
  `);

  const statements = {
    deleteMemory: db.prepare("DELETE FROM memories_fts WHERE memory_id = ?"),
    insertMemory: db.prepare("INSERT INTO memories_fts(memory_id, status, body) VALUES (?, ?, ?)"),
    clearMemories: db.prepare("DELETE FROM memories_fts"),
    countMemories: db.prepare("SELECT COUNT(*) AS n FROM memories_fts"),
    deleteChunk: db.prepare("DELETE FROM chunks_fts WHERE chunk_id = ?"),
    deleteDocumentChunks: db.prepare("DELETE FROM chunks_fts WHERE document_id = ?"),
    insertChunk: db.prepare("INSERT INTO chunks_fts(chunk_id, document_id, body) VALUES (?, ?, ?)"),
    clearChunks: db.prepare("DELETE FROM chunks_fts"),
    countChunks: db.prepare("SELECT COUNT(*) AS n FROM chunks_fts"),
  };

  function memoryBody(record) {
    const tags = Array.isArray(record && record.tags) ? record.tags.join(" ") : record && record.tags ? String(record.tags) : "";
    return [record && record.text, tags, record && record.source].filter(Boolean).join(" ");
  }

  function chunkBody(record) {
    return [record && record.filename, record && record.heading, record && record.pageLabel, record && record.page_label, record && record.text]
      .filter(Boolean)
      .join(" ");
  }

  function upsertMemory(record) {
    if (!record || !record.id) return;
    statements.deleteMemory.run(record.id);
    const status = record.status === "superseded" ? "superseded" : "active";
    statements.insertMemory.run(record.id, status, memoryBody(record));
  }

  function removeMemory(id) {
    if (!id) return;
    statements.deleteMemory.run(id);
  }

  function setMemoryStatus(id, status) {
    if (!id) return;
    const row = db.prepare("SELECT memory_id, status, body FROM memories_fts WHERE memory_id = ?").get(id);
    if (!row) return;
    statements.deleteMemory.run(id);
    statements.insertMemory.run(id, status === "superseded" ? "superseded" : "active", row.body);
  }

  function upsertChunk(record) {
    if (!record || !record.id) return;
    statements.deleteChunk.run(record.id);
    statements.insertChunk.run(record.id, record.documentId || record.document_id || "", chunkBody(record));
  }

  function removeChunk(id) {
    if (!id) return;
    statements.deleteChunk.run(id);
  }

  function removeDocument(documentId) {
    if (!documentId) return;
    statements.deleteDocumentChunks.run(documentId);
  }

  function clearMemories() {
    statements.clearMemories.run();
  }

  function clearChunks() {
    statements.clearChunks.run();
  }

  function clearAll() {
    clearMemories();
    clearChunks();
  }

  function hydrateMemories(rows) {
    clearMemories();
    for (const row of rows || []) {
      upsertMemory({
        id: row.id,
        text: row.text,
        tags: row.tags,
        source: row.source,
        status: row.status,
      });
    }
  }

  function hydrateChunks(rows) {
    clearChunks();
    for (const row of rows || []) {
      upsertChunk({
        id: row.id,
        documentId: row.documentId || row.document_id,
        filename: row.filename,
        heading: row.heading,
        pageLabel: row.pageLabel || row.page_label,
        text: row.text,
      });
    }
  }

  function searchMemories(query, options) {
    const match = sanitizeFtsQuery(query);
    if (!match) return [];
    const includeSuperseded = Boolean(options && options.includeSuperseded);
    const limit = (options && options.limit) || 24;
    let rows = [];
    try {
      if (includeSuperseded) {
        rows = db
          .prepare(
            "SELECT memory_id AS id, status, body, bm25(memories_fts) AS bm25 FROM memories_fts WHERE memories_fts MATCH ? ORDER BY bm25(memories_fts) ASC LIMIT ?"
          )
          .all(match, limit);
      } else {
        rows = db
          .prepare(
            "SELECT memory_id AS id, status, body, bm25(memories_fts) AS bm25 FROM memories_fts WHERE memories_fts MATCH ? AND status = 'active' ORDER BY bm25(memories_fts) ASC LIMIT ?"
          )
          .all(match, limit);
      }
    } catch (err) {
      return [];
    }
    return rows.map((row, index) => ({
      id: row.id,
      status: row.status,
      body: row.body,
      bm25: Number(row.bm25),
      lexicalScore: lexicalScoreFromBm25(row.bm25),
      lexicalRank: index + 1,
    }));
  }

  function searchChunks(query, options) {
    const match = sanitizeFtsQuery(query);
    if (!match) return [];
    const limit = (options && options.limit) || 24;
    let rows = [];
    try {
      rows = db
        .prepare(
          "SELECT chunk_id AS id, document_id AS documentId, body, bm25(chunks_fts) AS bm25 FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY bm25(chunks_fts) ASC LIMIT ?"
        )
        .all(match, limit);
    } catch (err) {
      return [];
    }
    return rows.map((row, index) => ({
      id: row.id,
      documentId: row.documentId,
      body: row.body,
      bm25: Number(row.bm25),
      lexicalScore: lexicalScoreFromBm25(row.bm25),
      lexicalRank: index + 1,
    }));
  }

  function memoryCount() {
    return Number(statements.countMemories.get().n || 0);
  }

  function chunkCount() {
    return Number(statements.countChunks.get().n || 0);
  }

  function activeMemoryIds() {
    return db.prepare("SELECT memory_id AS id FROM memories_fts WHERE status = 'active'").all().map((row) => row.id);
  }

  return {
    db,
    path: ":memory:",
    upsertMemory,
    removeMemory,
    setMemoryStatus,
    upsertChunk,
    removeChunk,
    removeDocument,
    hydrateMemories,
    hydrateChunks,
    searchMemories,
    searchChunks,
    clearMemories,
    clearChunks,
    clearAll,
    memoryCount,
    chunkCount,
    activeMemoryIds,
    close() {
      db.close();
    },
  };
}

module.exports = {
  RRF_K,
  FTS_STOP,
  rawTokens,
  contentTokens,
  extractIdentifiers,
  textHasIdentifier,
  sanitizeFtsQuery,
  lexicalScoreFromBm25,
  overlapLexicalScore,
  lexicalScoreForHit,
  rrfContribution,
  fuseRrf,
  matchMode,
  hasPositiveLexicalScore,
  isStrongLexicalHit,
  openLexicalIndex,
};
