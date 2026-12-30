"use strict";

const {
  decodeEmbedding,
  cosineSimilarity,
  publicMemory,
  isActiveRow,
  MIN_SIMILARITY,
} = require("./memory-store");

const DEFAULT_MIN_SIMILARITY = MIN_SIMILARITY;
const DEFAULT_NEIGHBOR_CAP = 6;
const LABEL_MAX = 42;

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function parseMinSimilarity(value) {
  if (value == null || value === "") return DEFAULT_MIN_SIMILARITY;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_MIN_SIMILARITY;
  return clamp(parsed, 0, 1);
}

function parseIncludeSuperseded(value) {
  return value === true || value === 1 || value === "1" || value === "true";
}

function nodeLabel(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= LABEL_MAX) return value;
  return value.slice(0, LABEL_MAX - 1).trim() + "…";
}

function documentTitle(filename) {
  const name = String(filename || "").trim();
  if (!name) return "Untitled document";
  return name.replace(/\.[A-Za-z0-9]{1,8}$/, "") || name;
}

function edgeKey(left, right) {
  return left < right ? left + "\0" + right : right + "\0" + left;
}

function memoryNode(row, nowMs) {
  const memory = publicMemory(row, false, nowMs);
  return {
    kind: "memory",
    id: memory.id,
    text: memory.text,
    label: nodeLabel(memory.text),
    type: memory.type,
    status: memory.status,
    tags: memory.tags,
    base_importance: memory.baseImportance,
    effective_importance: memory.effectiveImportance,
    recall_count: memory.recallCount,
    superseded_by: memory.supersededBy,
    lifecycle: memory.lifecycle,
    pinned: Boolean(memory.pinned),
  };
}

function documentNode(document) {
  return {
    kind: "document",
    id: document.id,
    title: documentTitle(document.filename),
    filename: document.filename,
    chunkCount: document.chunkCount,
    created_at: document.createdAt,
  };
}

function collectMemoryVectors(rows) {
  const vectors = new Map();
  for (const row of rows) {
    const vector = decodeEmbedding(row.embedding);
    if (vector && vector.length) vectors.set(row.id, vector);
  }
  return vectors;
}

function similarityPairs(activeRows, vectors, minSimilarity) {
  const pairs = [];
  for (let i = 0; i < activeRows.length; i += 1) {
    const left = activeRows[i];
    const leftVector = vectors.get(left.id);
    if (!leftVector) continue;
    for (let j = i + 1; j < activeRows.length; j += 1) {
      const right = activeRows[j];
      const rightVector = vectors.get(right.id);
      if (!rightVector) continue;
      const similarity = Math.max(0, cosineSimilarity(leftVector, rightVector));
      if (similarity < minSimilarity) continue;
      pairs.push({
        source: left.id,
        target: right.id,
        similarity: round4(similarity),
      });
    }
  }
  return pairs;
}

function capNeighborPairs(pairs, cap) {
  const limit = Math.max(1, Math.floor(Number(cap) || DEFAULT_NEIGHBOR_CAP));
  const neighbors = new Map();
  function addNeighbor(from, to, similarity) {
    if (!neighbors.has(from)) neighbors.set(from, []);
    neighbors.get(from).push({ id: to, similarity });
  }
  for (const pair of pairs) {
    addNeighbor(pair.source, pair.target, pair.similarity);
    addNeighbor(pair.target, pair.source, pair.similarity);
  }
  const allowed = new Set();
  for (const [id, list] of neighbors) {
    list.sort((a, b) => b.similarity - a.similarity || a.id.localeCompare(b.id));
    for (const neighbor of list.slice(0, limit)) {
      allowed.add(edgeKey(id, neighbor.id));
    }
  }
  let kept = pairs.filter((pair) => allowed.has(edgeKey(pair.source, pair.target)));
  let changed = true;
  while (changed) {
    changed = false;
    const degree = new Map();
    for (const pair of kept) {
      degree.set(pair.source, (degree.get(pair.source) || 0) + 1);
      degree.set(pair.target, (degree.get(pair.target) || 0) + 1);
    }
    const overflow = [];
    for (const [id, count] of degree) {
      if (count > limit) overflow.push(id);
    }
    if (!overflow.length) break;
    kept.sort((a, b) => a.similarity - b.similarity || edgeKey(a.source, a.target).localeCompare(edgeKey(b.source, b.target)));
    const drop = kept.find((pair) => overflow.includes(pair.source) || overflow.includes(pair.target));
    if (!drop) break;
    kept = kept.filter((pair) => pair !== drop);
    changed = true;
  }
  return kept;
}

function documentLinkEdges(activeRows, vectors, documentStore, minSimilarity) {
  if (!documentStore) return [];
  const documents = documentStore.listPublic();
  const chunks = documentStore.listChunksForEmbed();
  const chunksByDocument = new Map();
  for (const chunk of chunks) {
    if (!chunk.embedding || !chunk.embedding.length) continue;
    if (!chunksByDocument.has(chunk.documentId)) chunksByDocument.set(chunk.documentId, []);
    chunksByDocument.get(chunk.documentId).push(chunk);
  }
  const edges = [];
  for (const row of activeRows) {
    const vector = vectors.get(row.id);
    if (!vector) continue;
    for (const document of documents) {
      const docChunks = chunksByDocument.get(document.id) || [];
      let best = 0;
      for (const chunk of docChunks) {
        const similarity = Math.max(0, cosineSimilarity(vector, chunk.embedding));
        if (similarity > best) best = similarity;
      }
      if (best < minSimilarity) continue;
      edges.push({
        source: row.id,
        target: document.id,
        kind: "doc_link",
        similarity: round4(best),
        weight: round4(best),
      });
    }
  }
  return edges;
}

function supersededEdges(rows, nodeIds) {
  const edges = [];
  for (const row of rows) {
    if (!row || row.status !== "superseded" || !row.superseded_by) continue;
    if (!nodeIds.has(row.id) || !nodeIds.has(row.superseded_by)) continue;
    edges.push({
      source: row.id,
      target: row.superseded_by,
      kind: "superseded",
      weight: 1,
      similarity: 1,
    });
  }
  return edges;
}

function buildGraph(memoryStore, documentStore, options) {
  const includeSuperseded = parseIncludeSuperseded(options && options.includeSuperseded);
  const minSimilarity = parseMinSimilarity(options && options.minSimilarity);
  const neighborCap =
    options && options.neighborCap != null ? Number(options.neighborCap) : DEFAULT_NEIGHBOR_CAP;
  const nowMs = (options && options.nowMs) || Date.now();
  const rows = memoryStore && memoryStore.listRows ? memoryStore.listRows() : [];
  const visibleRows = includeSuperseded ? rows : rows.filter(isActiveRow);
  const activeRows = rows.filter(isActiveRow);
  const nodes = visibleRows.map((row) => memoryNode(row, nowMs));
  const documents = documentStore && documentStore.listPublic ? documentStore.listPublic() : [];
  for (const document of documents) {
    nodes.push(documentNode(document));
  }
  const nodeIds = new Set(nodes.map((node) => node.id));
  const vectors = collectMemoryVectors(activeRows);
  const similarityEdges = capNeighborPairs(
    similarityPairs(activeRows, vectors, minSimilarity),
    neighborCap
  ).map((pair) => ({
    source: pair.source,
    target: pair.target,
    kind: "similarity",
    similarity: pair.similarity,
    weight: pair.similarity,
  }));
  const docLinks = documentLinkEdges(activeRows, vectors, documentStore, minSimilarity);
  const historyEdges = includeSuperseded ? supersededEdges(rows, nodeIds) : [];
  const edges = similarityEdges.concat(docLinks, historyEdges);
  const memoryCount = nodes.filter((node) => node.kind === "memory").length;
  const documentCount = nodes.filter((node) => node.kind === "document").length;
  return {
    nodes,
    edges,
    stats: {
      nodes: nodes.length,
      memories: memoryCount,
      documents: documentCount,
      edges: edges.length,
      similarityEdges: similarityEdges.length,
      docLinkEdges: docLinks.length,
      supersededEdges: historyEdges.length,
      minSimilarity: round4(minSimilarity),
      includeSuperseded,
      neighborCap: Math.max(1, Math.floor(Number(neighborCap) || DEFAULT_NEIGHBOR_CAP)),
    },
  };
}

module.exports = {
  DEFAULT_MIN_SIMILARITY,
  DEFAULT_NEIGHBOR_CAP,
  parseMinSimilarity,
  parseIncludeSuperseded,
  buildGraph,
};
