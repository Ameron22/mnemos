"use strict";

const DEFAULT_EMBED_MODEL = process.env.MNEMOS_EMBED_MODEL || "nomic-embed-text";
let currentEmbedModel = DEFAULT_EMBED_MODEL;

function embeddingModelName() {
  return currentEmbedModel;
}

function setEmbeddingModel(name) {
  const next = String(name || "").trim();
  if (!next) return currentEmbedModel;
  currentEmbedModel = next;
  return currentEmbedModel;
}

function modelMatches(name, expected) {
  return name === expected || name === expected + ":latest" || String(name || "").startsWith(expected + ":");
}

function withPrefix(text, kind) {
  const value = String(text || "").trim();
  if (!value) return value;
  if (/^search_(query|document):\s/i.test(value)) return value;
  return (kind === "query" ? "search_query: " : "search_document: ") + value;
}

async function embedWithOllama(ollamaFetch, text, kind) {
  const model = currentEmbedModel;
  const prompt = withPrefix(text, kind);
  let result = await ollamaFetch("/api/embed", {
    method: "POST",
    timeoutMs: 60000,
    body: {
      model,
      input: prompt,
    },
  });

  if (result.ok && result.json) {
    const embeddings = result.json.embeddings;
    if (Array.isArray(embeddings) && Array.isArray(embeddings[0]) && embeddings[0].length) {
      return embeddings[0];
    }
    if (Array.isArray(result.json.embedding) && result.json.embedding.length) {
      return result.json.embedding;
    }
  }

  result = await ollamaFetch("/api/embeddings", {
    method: "POST",
    timeoutMs: 60000,
    body: {
      model,
      prompt,
    },
  });
  if (!result.ok) {
    const detail =
      (result.json && (result.json.error || result.json.message)) ||
      result.text ||
      "HTTP " + result.status;
    const error = new Error("Embedding request failed: " + detail);
    error.status = 503;
    throw error;
  }
  const vector = result.json && result.json.embedding;
  if (!Array.isArray(vector) || !vector.length) {
    const error = new Error("The embedding model returned an empty vector.");
    error.status = 503;
    throw error;
  }
  return vector;
}

module.exports = {
  EMBED_MODEL: DEFAULT_EMBED_MODEL,
  DEFAULT_EMBED_MODEL,
  embeddingModelName,
  setEmbeddingModel,
  modelMatches,
  withPrefix,
  embedWithOllama,
};
