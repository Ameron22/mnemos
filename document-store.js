"use strict";

const { randomUUID } = require("crypto");
const { asBuffer } = require("./crypto-store");
const { decodeEmbedding, cosineSimilarity } = require("./memory-store");
const { fuseRrf, matchMode, hasPositiveLexicalScore, lexicalScoreForHit, isStrongLexicalHit, extractIdentifiers } = require("./lexical-index");

const DOC_TOP_K = 4;
const DOC_MIN_SIMILARITY = 0.6;
const DOC_RELATIVE_GAP = 0.1;
const SNIPPET_LEN = 220;

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function snippetOf(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= SNIPPET_LEN) return value;
  return value.slice(0, SNIPPET_LEN - 1).trim() + "…";
}

function openDocumentStore(memoryStore, options) {
  const db = memoryStore && memoryStore.db;
  if (!db) {
    throw new Error("Document store requires the shared SQLite connection.");
  }
  const cryptoStore = options && options.crypto ? options.crypto : null;
  const lexicalIndex = (options && options.lexicalIndex) || (memoryStore && memoryStore.lexicalIndex) || null;

  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      mime TEXT,
      byte_size INTEGER NOT NULL,
      chunk_count INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS document_chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      heading TEXT,
      page_label TEXT,
      text TEXT NOT NULL,
      embedding BLOB,
      embedding_dim INTEGER,
      embedding_model TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_document_chunks_document_id ON document_chunks(document_id);
  `);

  const statements = {
    listDocs: db.prepare("SELECT * FROM documents ORDER BY updated_at DESC, created_at DESC"),
    getDoc: db.prepare("SELECT * FROM documents WHERE id = ?"),
    insertDoc: db.prepare(`
      INSERT INTO documents (id, filename, mime, byte_size, chunk_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    deleteDoc: db.prepare("DELETE FROM documents WHERE id = ?"),
    clearDocs: db.prepare("DELETE FROM documents"),
    countDocs: db.prepare("SELECT COUNT(*) AS n FROM documents"),
    listChunks: db.prepare("SELECT * FROM document_chunks WHERE document_id = ? ORDER BY chunk_index ASC"),
    listAllChunks: db.prepare("SELECT * FROM document_chunks ORDER BY document_id ASC, chunk_index ASC"),
    insertChunk: db.prepare(`
      INSERT INTO document_chunks (
        id, document_id, chunk_index, heading, page_label, text, embedding, embedding_dim, embedding_model, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateChunkEmbedding: db.prepare(`
      UPDATE document_chunks
      SET embedding = ?, embedding_dim = ?, embedding_model = ?
      WHERE id = ?
    `),
    deleteChunks: db.prepare("DELETE FROM document_chunks WHERE document_id = ?"),
    clearChunks: db.prepare("DELETE FROM document_chunks"),
    countChunks: db.prepare("SELECT COUNT(*) AS n FROM document_chunks"),
  };

  function encryptText(value) {
    if (value == null) return value;
    if (!cryptoStore) return String(value);
    return cryptoStore.encryptString(String(value));
  }

  function decryptText(value) {
    if (value == null) return value;
    if (!cryptoStore) return value;
    return cryptoStore.decryptString(value);
  }

  function encryptEmbedding(blob) {
    if (!blob) return null;
    const bytes = asBuffer(blob);
    if (!cryptoStore) return bytes;
    if (cryptoStore.isEncryptedBlob(bytes)) return bytes;
    return cryptoStore.encryptBuffer(bytes);
  }

  function decryptEmbedding(blob) {
    if (!blob) return null;
    const bytes = asBuffer(blob);
    if (!cryptoStore) return bytes;
    return cryptoStore.decryptBuffer(bytes);
  }

  function decryptDoc(row) {
    if (!row) return row;
    return {
      ...row,
      filename: decryptText(row.filename),
    };
  }

  function decryptChunk(row) {
    if (!row) return row;
    return {
      ...row,
      heading: row.heading == null ? row.heading : decryptText(row.heading),
      page_label: row.page_label == null ? row.page_label : decryptText(row.page_label),
      text: decryptText(row.text),
      embedding: row.embedding ? decryptEmbedding(row.embedding) : null,
    };
  }

  function publicChunk(row, includeText) {
    const embedding = decodeEmbedding(row.embedding);
    const chunk = {
      id: row.id,
      documentId: row.document_id,
      index: Number(row.chunk_index),
      heading: row.heading || "",
      pageLabel: row.page_label || "",
      snippet: snippetOf(row.text),
      embedding: {
        stored: Boolean(embedding && embedding.length),
        dimensions: embedding ? embedding.length : Number(row.embedding_dim) || 0,
        model: row.embedding_model || null,
      },
    };
    if (includeText) chunk.text = row.text;
    return chunk;
  }

  function publicDocument(row, chunks) {
    return {
      id: row.id,
      filename: row.filename,
      mime: row.mime || "",
      byteSize: Number(row.byte_size) || 0,
      chunkCount: Number(row.chunk_count) || (chunks ? chunks.length : 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      chunks: chunks || undefined,
    };
  }

  function listRawDocuments() {
    return statements.listDocs.all();
  }

  function listRawChunks() {
    return statements.listAllChunks.all();
  }

  function listPublic() {
    return listRawDocuments().map((row) => publicDocument(decryptDoc(row)));
  }

  function getPublic(id, includeChunkText) {
    const row = decryptDoc(statements.getDoc.get(id));
    if (!row) return null;
    const chunks = statements.listChunks.all(id).map((chunk) => publicChunk(decryptChunk(chunk), includeChunkText !== false));
    return publicDocument(row, chunks);
  }

  function insertDocument(record) {
    const id = record.id || randomUUID();
    const createdAt = record.createdAt;
    statements.insertDoc.run(
      id,
      encryptText(record.filename),
      record.mime || "",
      Number(record.byteSize) || 0,
      (record.chunks || []).length,
      createdAt,
      record.updatedAt || createdAt
    );
    (record.chunks || []).forEach((chunk, index) => {
      const chunkId = chunk.id || randomUUID();
      const chunkIndex =
        chunk.index != null && Number.isFinite(Number(chunk.index))
          ? Number(chunk.index)
          : chunk.chunk_index != null && Number.isFinite(Number(chunk.chunk_index))
            ? Number(chunk.chunk_index)
            : index;
      statements.insertChunk.run(
        chunkId,
        id,
        chunkIndex,
        encryptText(chunk.heading || ""),
        encryptText(chunk.pageLabel || chunk.page_label || ""),
        encryptText(chunk.text),
        encryptEmbedding(chunk.embeddingBlob || null),
        chunk.embeddingDim || null,
        chunk.embeddingModel || null,
        createdAt
      );
      if (lexicalIndex) {
        lexicalIndex.upsertChunk({
          id: chunkId,
          documentId: id,
          filename: record.filename,
          heading: chunk.heading || "",
          pageLabel: chunk.pageLabel || "",
          text: chunk.text,
        });
      }
    });
    return getPublic(id, true);
  }

  function deleteDocument(id) {
    const existing = statements.getDoc.get(id);
    if (!existing) return false;
    statements.deleteChunks.run(id);
    statements.deleteDoc.run(id);
    if (lexicalIndex) lexicalIndex.removeDocument(id);
    return true;
  }

  function count() {
    return Number(statements.countDocs.get().n || 0);
  }

  function chunkCount() {
    return Number(statements.countChunks.get().n || 0);
  }

  function clearAll() {
    statements.clearChunks.run();
    statements.clearDocs.run();
    if (lexicalIndex) lexicalIndex.clearChunks();
    return count();
  }

  function listExport() {
    return listRawDocuments().map((row) => {
      const document = decryptDoc(row);
      const chunks = statements.listChunks.all(row.id).map((chunk) => {
        const decrypted = decryptChunk(chunk);
        const embedding = decodeEmbedding(decrypted.embedding);
        return {
          id: decrypted.id,
          index: Number(decrypted.chunk_index),
          heading: decrypted.heading || "",
          pageLabel: decrypted.page_label || "",
          text: decrypted.text,
          embedding: {
            stored: Boolean(embedding && embedding.length),
            dimensions: embedding ? embedding.length : Number(decrypted.embedding_dim) || 0,
            model: decrypted.embedding_model || null,
          },
        };
      });
      return {
        id: document.id,
        filename: document.filename,
        mime: document.mime || "",
        byteSize: Number(document.byte_size) || 0,
        chunkCount: Number(document.chunk_count) || chunks.length,
        createdAt: document.created_at,
        updatedAt: document.updated_at,
        chunks,
      };
    });
  }

  function listChunksForEmbed() {
    return listRawChunks().map((raw) => {
      const chunk = decryptChunk(raw);
      return {
        id: chunk.id,
        documentId: chunk.document_id,
        text: chunk.text,
        embedding: decodeEmbedding(chunk.embedding),
        embeddingModel: chunk.embedding_model || null,
        embeddingDim: chunk.embedding_dim,
      };
    });
  }

  function updateChunkEmbedding(id, embeddingBlob, embeddingDim, embeddingModel) {
    const existing = statements.listAllChunks.all().find((row) => row.id === id);
    if (!existing) return false;
    statements.updateChunkEmbedding.run(
      encryptEmbedding(embeddingBlob || null),
      embeddingDim || null,
      embeddingModel || null,
      id
    );
    return true;
  }

  function hydrateLexicalChunks() {
    if (!lexicalIndex) return;
    const documents = new Map(listRawDocuments().map((row) => [row.id, decryptDoc(row)]));
    const rows = [];
    for (const raw of listRawChunks()) {
      const chunk = decryptChunk(raw);
      const document = documents.get(chunk.document_id);
      if (!document) continue;
      rows.push({
        id: chunk.id,
        documentId: chunk.document_id,
        filename: document.filename,
        heading: chunk.heading || "",
        pageLabel: chunk.page_label || "",
        text: chunk.text,
      });
    }
    lexicalIndex.hydrateChunks(rows);
  }

  function rankChunks(queryVector, options) {
    const limit = (options && options.limit) || DOC_TOP_K;
    const minSimilarity = options && options.minSimilarity != null ? options.minSimilarity : DOC_MIN_SIMILARITY;
    const query = (options && options.query) || "";
    const documents = new Map(listRawDocuments().map((row) => [row.id, decryptDoc(row)]));
    const ranked = [];
    for (const raw of listRawChunks()) {
      const chunk = decryptChunk(raw);
      const vector = decodeEmbedding(chunk.embedding);
      if (!vector || !vector.length) continue;
      const document = documents.get(chunk.document_id);
      if (!document) continue;
      const similarity = Math.max(0, cosineSimilarity(queryVector, vector));
      ranked.push({
        id: chunk.id,
        documentId: chunk.document_id,
        filename: document.filename,
        heading: chunk.heading || "",
        pageLabel: chunk.page_label || "",
        section: chunk.heading || chunk.page_label || "",
        text: chunk.text,
        snippet: snippetOf(chunk.text),
        similarity: round4(similarity),
        index: Number(chunk.chunk_index),
      });
    }
    ranked.sort((a, b) => b.similarity - a.similarity);
    if (!ranked.length) return [];
    ranked.forEach((item, index) => {
      item.vectorRank = index + 1;
    });

    const lexicalById = new Map();
    if (lexicalIndex && query) {
      const lexicalHits = lexicalIndex.searchChunks(query, { limit: Math.max(limit * 6, 24) });
      let lexicalRank = 0;
      for (const hit of lexicalHits) {
        const candidate = ranked.find((item) => item.id === hit.id);
        if (!candidate) continue;
        const body = [candidate.filename, candidate.heading, candidate.pageLabel, candidate.text].join(" ");
        if (!isStrongLexicalHit(query, body)) continue;
        const lexicalScore = lexicalScoreForHit(query, body, hit.bm25);
        if (!hasPositiveLexicalScore(lexicalScore)) continue;
        lexicalRank += 1;
        lexicalById.set(hit.id, {
          lexicalRank,
          lexicalScore,
          bm25: round4(hit.bm25),
        });
      }
    }

    for (const item of ranked) {
      const lexical = lexicalById.get(item.id);
      item.lexicalRank = lexical ? lexical.lexicalRank : null;
      item.lexicalScore = lexical ? lexical.lexicalScore : 0;
      item.bm25 = lexical ? lexical.bm25 : null;
      item.rrfScore = fuseRrf(item.vectorRank, item.lexicalRank);
      item.matchMode = matchMode(item.vectorRank, item.lexicalRank, item.lexicalScore);
    }

    ranked.sort((a, b) => b.rrfScore - a.rrfScore || b.similarity - a.similarity);
    const best = ranked.reduce((max, item) => Math.max(max, item.similarity), 0);
    const cutoff = Math.max(minSimilarity, best - DOC_RELATIVE_GAP);
    const identifierQuery = extractIdentifiers(query).length > 0;
    return ranked
      .filter((item) => item.similarity >= cutoff || (identifierQuery && Boolean(item.lexicalRank)))
      .slice(0, limit);
  }

  function encryptionStatus() {
    const docs = listRawDocuments();
    const chunks = listRawChunks();
    const encryptedDocs = docs.filter((row) => !cryptoStore || cryptoStore.isEncryptedString(row.filename)).length;
    const encryptedChunks = chunks.filter((row) => {
      if (!cryptoStore) return false;
      if (!cryptoStore.isEncryptedString(row.text)) return false;
      if (row.heading && !cryptoStore.isEncryptedString(row.heading)) return false;
      if (row.page_label && !cryptoStore.isEncryptedString(row.page_label)) return false;
      if (row.embedding && !cryptoStore.isEncryptedBlob(asBuffer(row.embedding))) return false;
      return true;
    }).length;
    return {
      enabled: Boolean(cryptoStore),
      documents: docs.length,
      encryptedDocuments: encryptedDocs,
      chunks: chunks.length,
      encryptedChunks,
      atRest:
        Boolean(cryptoStore) &&
        encryptedDocs === docs.length &&
        encryptedChunks === chunks.length,
    };
  }

  const api = {
    listPublic,
    getPublic,
    insertDocument,
    deleteDocument,
    count,
    chunkCount,
    clearAll,
    listExport,
    rankChunks,
    encryptionStatus,
    listRawDocuments,
    listRawChunks,
    hydrateLexicalChunks,
    listChunksForEmbed,
    updateChunkEmbedding,
  };
  hydrateLexicalChunks();
  return api;
}

module.exports = {
  DOC_TOP_K,
  DOC_MIN_SIMILARITY,
  openDocumentStore,
  snippetOf,
};
