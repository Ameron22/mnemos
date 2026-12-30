"use strict";

const {
  nowIso,
  normalizeFact,
  sameFact,
  preferMemoryText,
  classifyMemory,
  extractTags,
  parseTags,
  cosineSimilarity,
  decodeEmbedding,
  encodeEmbedding,
  NEAR_DUPLICATE_SIMILARITY,
  CANDIDATE_SIMILARITY,
  CANDIDATE_LIMIT,
} = require("./memory-store");

const UPDATE_CUE_RE =
  /\b(now|currently|moved|relocated|switched|changed|updated|no longer|instead|previously|used to|these days)\b/i;

function tokenSet(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .replace(/'/g, "")
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 1)
  );
}

function jaccard(left, right) {
  const a = tokenSet(left);
  const b = tokenSet(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  return shared / (a.size + b.size - shared);
}

function capture(text, pattern) {
  const match = String(text || "").match(pattern);
  if (!match) return null;
  return String(match[1] || "")
    .replace(/[.!,;:]+$/, "")
    .trim()
    .toLowerCase();
}

function factSlots(text) {
  const value = normalizeFact(text);
  const slots = {};
  const residence =
    capture(value, /\b(?:lives?|living|moved|relocated|based)\s+(?:in|to)\s+([A-Za-z][A-Za-z' -]{1,40})/i) ||
    capture(value, /\bthe user lives in\s+(.+)$/i);
  if (residence) slots.residence = residence;

  const workplace =
    capture(value, /\b(?:works?|working|employed)\s+(?:at|for)\s+(.+)$/i) ||
    capture(value, /\b(?:job|role) is\s+(.+)$/i);
  if (workplace) slots.workplace = workplace;

  const commute = capture(value, /\bcommutes?\s+(?:by|on|via)\s+(.+)$/i);
  if (commute) slots.commute = commute;

  const drink =
    capture(value, /\b(?:prefers?|likes?|favorite|favourite|usually (?:wants?|orders?|drinks?))\s+(?:an?\s+)?(.+)$/i);
  if (drink && /\b(coffee|cortado|tea|latte|espresso|drink|milk|oat|cocoa|juice)\b/i.test(value + " " + drink)) {
    slots.drink = drink;
  }

  const meeting =
    capture(value, /\b(?:meets?|met)\s+visitors\s+in\s+(.+)$/i) ||
    capture(value, /\bvisitor(?:s)?\s+(?:in|at)\s+(.+)$/i);
  if (meeting) slots.meeting = meeting;

  const spareKey =
    capture(value, /\bspare (?:apartment )?key\b.*\b(?:in|inside)\s+(.+)$/i) ||
    capture(value, /\bkeeps the spare .+\s+in\s+(.+)$/i);
  if (spareKey) slots.spareKey = spareKey;

  const schedule =
    capture(value, /\b(?:hours?|schedule)\s+(?:are|is|now)\s+(.+)$/i) ||
    capture(value, /\b(?:works?|open)\s+from\s+(.+)$/i);
  if (schedule) slots.schedule = schedule;

  return slots;
}

function sharedSlotKeys(left, right) {
  const a = factSlots(left);
  const b = factSlots(right);
  return Object.keys(a).filter((key) => b[key]);
}

function slotConflict(left, right) {
  const a = factSlots(left);
  const b = factSlots(right);
  const conflicts = [];
  for (const key of Object.keys(a)) {
    if (!b[key]) continue;
    if (a[key] !== b[key]) conflicts.push({ key, previous: a[key], next: b[key] });
  }
  return conflicts;
}

function topicOverlap(existing, incoming) {
  const existingText = existing && existing.text ? existing.text : existing;
  const incomingText = incoming && incoming.text ? incoming.text : incoming;
  if (sameFact(existingText, incomingText)) return true;
  if (sharedSlotKeys(existingText, incomingText).length) return true;
  if (jaccard(existingText, incomingText) >= 0.34) return true;
  const existingTags = parseTags(existing && existing.tags);
  const incomingTags = parseTags((incoming && incoming.tags) || extractTags(incomingText));
  const shared = existingTags.filter((tag) => incomingTags.map((item) => item.toLowerCase()).includes(String(tag).toLowerCase()));
  return shared.length >= 2;
}

function deterministicClassify(existing, incoming) {
  const existingText = existing && existing.text ? existing.text : String(existing || "");
  const incomingText = incoming && incoming.text ? incoming.text : String(incoming || "");
  if (!existingText || !incomingText) {
    return { relation: "unrelated", reason: "Missing memory text.", source: "deterministic" };
  }
  if (sameFact(existingText, incomingText)) {
    return { relation: "duplicate", reason: "The incoming memory restates the same fact.", source: "deterministic" };
  }
  const conflicts = slotConflict(existingText, incomingText);
  if (conflicts.length) {
    const first = conflicts[0];
    return {
      relation: "contradiction",
      reason:
        "The " +
        first.key +
        " changed from " +
        first.previous +
        " to " +
        first.next +
        ".",
      source: "deterministic",
    };
  }
  const similarity =
    existing && incoming && existing.vector && incoming.vector
      ? cosineSimilarity(existing.vector, incoming.vector)
      : existing && existing.similarity != null
        ? Number(existing.similarity)
        : 0;
  const overlap = jaccard(existingText, incomingText);
  if (
    (similarity >= NEAR_DUPLICATE_SIMILARITY && overlap >= 0.7) ||
    (overlap >= 0.82 && Math.abs(tokenSet(existingText).size - tokenSet(incomingText).size) <= 2)
  ) {
    return { relation: "duplicate", reason: "The memories are near-duplicates of the same fact.", source: "deterministic" };
  }
  if (topicOverlap({ text: existingText, tags: existing && existing.tags }, { text: incomingText, tags: incoming && incoming.tags })) {
    if (UPDATE_CUE_RE.test(incomingText) && overlap >= 0.28) {
      return {
        relation: "update",
        reason: "The incoming memory updates an overlapping earlier fact.",
        source: "deterministic",
      };
    }
    return { relation: "compatible", reason: "The memories overlap but can both stay active.", source: "deterministic" };
  }
  return { relation: "unrelated", reason: "The memories do not describe the same fact.", source: "deterministic" };
}

function mergeTags(left, right) {
  const tags = [];
  for (const tag of [...parseTags(left), ...parseTags(right)]) {
    const value = String(tag).trim();
    if (value && !tags.includes(value)) tags.push(value);
  }
  return tags.slice(0, 12);
}

function emptyConsolidation(memory) {
  return {
    action: "inserted",
    memory,
    merged: false,
    updated: false,
    memories_merged: [],
    memories_superseded: [],
  };
}

async function resolveClassifier(classifier, existing, incoming) {
  if (typeof classifier === "function") {
    const verdict = await classifier(existing, incoming);
    if (verdict && verdict.relation) return verdict;
  }
  return deterministicClassify(existing, incoming);
}

function candidateMemories(memoryStore, incoming, vector) {
  const byId = new Map();
  const similar = memoryStore.similarActive
    ? memoryStore.similarActive(vector, { limit: CANDIDATE_LIMIT, minSimilarity: CANDIDATE_SIMILARITY })
    : [];
  for (const item of similar) byId.set(item.id, item);
  for (const memory of memoryStore.listPublic()) {
    if (byId.has(memory.id)) continue;
    if (!topicOverlap(memory, incoming)) continue;
    const embedding = memory.vector || null;
    const similarity = embedding && vector ? Math.max(0, cosineSimilarity(vector, embedding)) : 0;
    byId.set(memory.id, { ...memory, similarity });
  }
  return Array.from(byId.values()).sort((a, b) => (b.similarity || 0) - (a.similarity || 0));
}

function mergeIntoExisting(memoryStore, existing, incoming, options) {
  const nextText = preferMemoryText(existing.text, incoming.text);
  const classified = classifyMemory(nextText, incoming.type || existing.type);
  const tags = mergeTags(existing.tags, incoming.tags && incoming.tags.length ? incoming.tags : classified.tags);
  const importance = Math.max(
    Number(existing.baseImportance != null ? existing.baseImportance : existing.importance) || 0,
    Number(incoming.importance != null ? incoming.importance : classified.importance) || 0
  );
  const vector = incoming.embedding || decodeEmbedding(existing.embeddingBlob);
  const updated = memoryStore.updateRow(existing.id, {
    text: nextText,
    source: incoming.source || existing.source,
    updatedAt: (options && options.now) || nowIso(),
    tags,
    type: existing.type || classified.type,
    importance,
    baseImportance: importance,
    recallCount: existing.recallCount,
    lastRecalledAt: existing.lastRecalledAt,
    embeddingBlob: vector ? encodeEmbedding(vector) : existing.embeddingBlob || null,
    embeddingDim: vector ? vector.length : existing.embedding && existing.embedding.dimensions,
    embeddingModel: incoming.embeddingModel || (existing.embedding && existing.embedding.model) || null,
  });
  return {
    action: "merged",
    memory: updated,
    merged: true,
    updated: true,
    memories_merged: [{ id: existing.id, text: existing.text, into: updated.id }],
    memories_superseded: [],
  };
}

async function consolidateMemory(memoryStore, input, options) {
  const text = normalizeFact(input && input.text);
  if (!text) {
    const error = new Error("Memory text is empty.");
    error.status = 400;
    throw error;
  }
  const incoming = {
    text,
    source: (input && input.source) || "",
    type: input && input.type,
    tags: input && input.tags,
    importance: input && input.importance,
    embedding: input && input.embedding,
    embeddingModel: input && input.embeddingModel,
    vector: input && input.embedding,
  };
  const classifier = options && options.classifier;
  const now = (options && options.now) || nowIso();

  const duplicate = memoryStore.findDuplicate(text);
  if (duplicate) {
    return mergeIntoExisting(memoryStore, duplicate, incoming, { now });
  }

  const candidates = candidateMemories(memoryStore, incoming, incoming.embedding);
  const contradictions = [];
  for (const candidate of candidates) {
    const verdict = await resolveClassifier(classifier, candidate, incoming);
    if (verdict.relation === "duplicate") {
      return mergeIntoExisting(memoryStore, candidate, incoming, { now });
    }
    if (verdict.relation === "contradiction" || verdict.relation === "update") {
      contradictions.push({ candidate, verdict });
    }
  }

  const classified = classifyMemory(text, incoming.type);
  const record = {
    id: input && input.id,
    text,
    source: incoming.source,
    type: incoming.type || classified.type,
    tags: Array.isArray(incoming.tags) && incoming.tags.length ? parseTags(incoming.tags) : classified.tags,
    importance: incoming.importance == null || incoming.importance === "" ? classified.importance : incoming.importance,
    createdAt: now,
    updatedAt: now,
  };

  if (!contradictions.length) {
    const memory = memoryStore.insertMemory({
      ...require("./memory-store").buildMemoryRecord(record, incoming.embedding, incoming.embeddingModel),
    });
    return emptyConsolidation(memory);
  }

  const inserted = memoryStore.insertMemory(
    require("./memory-store").buildMemoryRecord(record, incoming.embedding, incoming.embeddingModel)
  );
  const superseded = [];
  for (const item of contradictions) {
    const reason = item.verdict.reason || "Superseded by a newer memory.";
    const previous = memoryStore.markSuperseded(item.candidate.id, inserted.id, reason, now);
    superseded.push({
      id: item.candidate.id,
      text: item.candidate.text,
      supersededBy: inserted.id,
      superseded_by: inserted.id,
      reason,
      memory: previous,
    });
  }
  return {
    action: "superseded",
    memory: memoryStore.getPublic(inserted.id),
    merged: false,
    updated: false,
    memories_merged: [],
    memories_superseded: superseded,
  };
}

module.exports = {
  NEAR_DUPLICATE_SIMILARITY,
  factSlots,
  slotConflict,
  topicOverlap,
  deterministicClassify,
  consolidateMemory,
};
