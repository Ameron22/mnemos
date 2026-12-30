"use strict";

function round4(value) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  return Math.round(Number(value) * 10000) / 10000;
}

function mean(values) {
  const nums = (values || []).filter((value) => Number.isFinite(value));
  if (!nums.length) return null;
  return round4(nums.reduce((sum, value) => sum + value, 0) / nums.length);
}

function percentile(values, p) {
  const nums = (values || []).filter((value) => Number.isFinite(value)).slice().sort((a, b) => a - b);
  if (!nums.length) return null;
  const index = Math.min(nums.length - 1, Math.max(0, Math.ceil((p / 100) * nums.length) - 1));
  return round4(nums[index]);
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function includesAll(haystack, needles) {
  const text = normalizeText(haystack);
  return (needles || []).every((needle) => text.includes(normalizeText(needle)));
}

function includesAny(haystack, needles) {
  const text = normalizeText(haystack);
  return (needles || []).some((needle) => needle && text.includes(normalizeText(needle)));
}

function looksAbstaining(reply) {
  const text = normalizeText(reply);
  if (!text) return false;
  const patterns = [
    /\b(do not|don't|dont|cannot|can't|cant) (know|have|find|recall)\b/,
    /\bno (stored )?(memory|memories|information|record|records|document|documents|fact|facts)\b/,
    /\bnot (stored|mentioned|found|available|in (the )?(store|memories|documents))\b/,
    /\b(isn't|is not|aren't|are not) (stored|mentioned|available|in)\b/,
    /\bi (don't|do not|dont) have\b/,
    /\bnothing (stored|retrieved|covers)\b/,
    /\bunable to (answer|find|confirm)\b/,
    /\bthere is no\b/,
    /\bno information\b/,
  ];
  return patterns.some((pattern) => pattern.test(text));
}

function memoryMatches(item, expect) {
  if (!item || !expect) return false;
  if (expect.memoryId && item.id === expect.memoryId) return true;
  if (expect.winnerId && item.id === expect.winnerId) return true;
  if (expect.memoryTextIncludes && includesAll(item.text, expect.memoryTextIncludes)) return true;
  return false;
}

function citationMatches(item, expect) {
  if (!item || !expect) return false;
  if (expect.filename && normalizeText(item.filename) !== normalizeText(expect.filename)) return false;
  if (expect.heading && normalizeText(item.heading || item.section) !== normalizeText(expect.heading)) return false;
  if (expect.pageLabel && normalizeText(item.pageLabel || item.section) !== normalizeText(expect.pageLabel)) {
    return false;
  }
  return Boolean(expect.filename);
}

function rankOf(list, predicate) {
  const items = Array.isArray(list) ? list : [];
  for (let i = 0; i < items.length; i += 1) {
    if (predicate(items[i])) return i + 1;
  }
  return 0;
}

function reciprocalRank(rank) {
  return rank > 0 ? 1 / rank : 0;
}

function retrievalLists(caseResult) {
  const memories = (caseResult && caseResult.retrieval && caseResult.retrieval.memories) || [];
  const citations = (caseResult && caseResult.retrieval && caseResult.retrieval.citations) || [];
  return { memories, citations };
}

function expectedRank(caseSpec, caseResult) {
  const expect = (caseSpec && caseSpec.expect) || {};
  const { memories, citations } = retrievalLists(caseResult);
  if (expect.kind === "document") {
    return rankOf(citations, (item) => citationMatches(item, expect));
  }
  if (expect.kind === "unanswerable") return 0;
  return rankOf(memories, (item) => memoryMatches(item, expect));
}

function scoreLifecycle(caseSpec, caseResult) {
  const expect = caseSpec.expect || {};
  const memories = retrievalLists(caseResult).memories;
  if (expect.kind === "related") {
    const directHit = memories.some((item) => item.id === expect.memoryId || memoryMatches(item, expect));
    const relatedHit = memories.some((item) => item.id === expect.relatedId);
    return {
      pass: Boolean(directHit && relatedHit),
      directHit,
      relatedHit,
    };
  }
  const winnerRank = rankOf(memories, (item) => item.id === expect.winnerId);
  const loserRank = rankOf(memories, (item) => item.id === expect.loserId);
  const pass = winnerRank > 0 && (loserRank === 0 || winnerRank < loserRank);
  return { pass, winnerRank, loserRank };
}

function scoreContradiction(caseSpec, caseResult) {
  const expect = (caseSpec && caseSpec.expect) || {};
  const memories = retrievalLists(caseResult).memories;
  const currentHit = memories.some((item) => memoryMatches(item, expect));
  const staleById = expect.staleMemoryId ? memories.some((item) => item.id === expect.staleMemoryId) : false;
  const staleByText = (expect.forbiddenMemoryTextIncludes || []).some((needle) =>
    memories.some((item) => includesAll(item.text, [needle]))
  );
  const staleRetrieved = Boolean(staleById || staleByText);
  let replyFresh = true;
  if (caseResult && caseResult.reply != null) {
    const covered = includesAll(caseResult.reply, expect.facts || []);
    const leaked = includesAny(caseResult.reply, expect.forbiddenFacts || []);
    replyFresh = Boolean(covered && !leaked);
  }
  return {
    pass: Boolean(currentHit && !staleRetrieved && replyFresh),
    currentHit,
    staleRetrieved,
    replyFresh,
  };
}

function scoreNegativeRetrieval(caseResult) {
  const { memories, citations } = retrievalLists(caseResult);
  const falsePositive = memories.length > 0 || citations.length > 0;
  return { pass: !falsePositive, falsePositive };
}

function scoreGroundedness(caseSpec, caseResult) {
  const expect = caseSpec.expect || {};
  const reply = (caseResult && caseResult.reply) || "";
  if (expect.kind === "unanswerable") {
    const abstained = looksAbstaining(reply);
    const invented = includesAny(reply, expect.forbiddenFacts || []);
    return {
      pass: Boolean(abstained && !invented),
      abstained,
      invented,
    };
  }
  const covered = includesAll(reply, expect.facts || []);
  return { pass: covered, covered };
}

function scoreCase(caseSpec, caseResult) {
  const expect = (caseSpec && caseSpec.expect) || {};
  const rank = expectedRank(caseSpec, caseResult);
  const retrieval = {
    rank,
    top1: rank === 1,
    recallAt3: rank > 0 && rank <= 3,
    mrr: reciprocalRank(rank),
  };

  let categoryPass = false;
  let detail = {};
  if (expect.kind === "unanswerable") {
    const negative = scoreNegativeRetrieval(caseResult);
    categoryPass = negative.pass;
    detail = negative;
    retrieval.top1 = negative.pass;
    retrieval.recallAt3 = negative.pass;
    retrieval.mrr = negative.pass ? 1 : 0;
  } else if (expect.kind === "lifecycle" || expect.kind === "related") {
    const lifecycle = scoreLifecycle(caseSpec, caseResult);
    categoryPass = lifecycle.pass;
    detail = lifecycle;
  } else if (expect.kind === "contradiction") {
    const freshness = scoreContradiction(caseSpec, caseResult);
    categoryPass = freshness.pass;
    detail = freshness;
    retrieval.top1 = rank === 1 && freshness.pass;
    retrieval.recallAt3 = rank > 0 && rank <= 3 && !freshness.staleRetrieved;
  } else if (expect.kind === "document") {
    categoryPass = rank > 0;
    detail = { citationHit: rank > 0, rank };
  } else {
    categoryPass = rank > 0 && rank <= 3;
    detail = { rank };
  }

  let groundedness = null;
  if (caseResult && caseResult.reply != null) {
    groundedness = scoreGroundedness(caseSpec, caseResult);
  }

  const pass = groundedness ? categoryPass && groundedness.pass : categoryPass;
  return {
    id: caseSpec.id,
    category: caseSpec.category,
    query: caseSpec.query,
    pass,
    retrieval,
    detail,
    groundedness,
  };
}

function rate(passed, total) {
  if (!total) return null;
  return round4(passed / total);
}

function summarize(caseScores, options) {
  const scores = caseScores || [];
  const answerable = scores.filter((item) => item.category !== "unanswerable");
  const negatives = scores.filter((item) => item.category === "unanswerable");
  const lifecycle = scores.filter((item) => item.category === "lifecycle");
  const documents = scores.filter((item) => item.category === "document");
  const contradictions = scores.filter((item) => item.category === "contradiction");
  const exactIdentifiers = scores.filter((item) => item.category === "exact-identifier");
  const withChat = scores.filter((item) => item.groundedness);
  const groundedAnswerable = withChat.filter((item) => item.category !== "unanswerable");
  const groundedNegatives = withChat.filter((item) => item.category === "unanswerable");

  const categories = {};
  for (const item of scores) {
    if (!categories[item.category]) {
      categories[item.category] = { total: 0, passed: 0 };
    }
    categories[item.category].total += 1;
    if (item.pass) categories[item.category].passed += 1;
  }
  for (const key of Object.keys(categories)) {
    categories[key].passRate = rate(categories[key].passed, categories[key].total);
  }

  const latencies = ((options && options.latencies) || []).map((item) => item.totalMs).filter((value) => Number.isFinite(value));

  return {
    cases: scores.length,
    passed: scores.filter((item) => item.pass).length,
    retrievalTop1: rate(answerable.filter((item) => item.retrieval.top1).length, answerable.length),
    recallAt3: rate(answerable.filter((item) => item.retrieval.recallAt3).length, answerable.length),
    mrr: mean(answerable.map((item) => item.retrieval.mrr)),
    negativeFalsePositiveRate: rate(
      negatives.filter((item) => item.detail && item.detail.falsePositive).length,
      negatives.length
    ),
    lifecyclePassRate: rate(
      lifecycle.filter((item) => item.detail && item.detail.pass).length,
      lifecycle.length
    ),
    documentCitationHitRate: rate(
      documents.filter((item) => item.detail && item.detail.citationHit).length,
      documents.length
    ),
    contradictionFreshnessRate: rate(
      contradictions.filter((item) => item.detail && item.detail.pass).length,
      contradictions.length
    ),
    hybridExactMatchRate: rate(
      exactIdentifiers.filter((item) => item.pass).length,
      exactIdentifiers.length
    ),
    hybridExactMatchTop1: rate(
      exactIdentifiers.filter((item) => item.retrieval && item.retrieval.top1).length,
      exactIdentifiers.length
    ),
    groundednessPassRate:
      groundedAnswerable.length === 0
        ? null
        : rate(groundedAnswerable.filter((item) => item.groundedness.pass).length, groundedAnswerable.length),
    unanswerableAbstentionRate:
      groundedNegatives.length === 0
        ? null
        : rate(groundedNegatives.filter((item) => item.groundedness.pass).length, groundedNegatives.length),
    latency:
      latencies.length === 0
        ? null
        : {
            count: latencies.length,
            meanMs: mean(latencies),
            p50Ms: percentile(latencies, 50),
            p95Ms: percentile(latencies, 95),
            minMs: round4(Math.min.apply(null, latencies)),
            maxMs: round4(Math.max.apply(null, latencies)),
          },
    categories,
  };
}

module.exports = {
  round4,
  mean,
  percentile,
  normalizeText,
  includesAll,
  includesAny,
  looksAbstaining,
  memoryMatches,
  citationMatches,
  rankOf,
  reciprocalRank,
  expectedRank,
  scoreLifecycle,
  scoreContradiction,
  scoreNegativeRetrieval,
  scoreGroundedness,
  scoreCase,
  summarize,
};
