const state = {
  conversations: [],
  activeConversationId: null,
  messages: [],
  memories: [],
  documents: [],
  selectedMemoryId: null,
  selectedDocumentId: null,
  selectedDocument: null,
  libraryTab: "memories",
  showMemoryHistory: false,
  showPinnedOnly: false,
  chatSearchQuery: "",
  chatSearchResults: [],
  chatSearchTimer: null,
  graph: null,
  graphKindFilter: "all",
  graphTextFilter: "",
  graphShowSuperseded: false,
  selectedGraphNodeId: null,
  graphModalOpen: false,
  busy: false,
  streaming: false,
  streamAbort: null,
  attachedFile: null,
  evalReport: null,
  evalRunning: false,
  chatModel: "qwen2.5:7b",
  embeddingModel: "nomic-embed-text",
  models: null,
  pendingImport: null,
};

const els = {
  banner: document.getElementById("banner"),
  statusText: document.getElementById("statusText"),
  chatTitle: document.getElementById("chatTitle"),
  conversationList: document.getElementById("conversationList"),
  chatSearchInput: document.getElementById("chatSearchInput"),
  summarizeChatBtn: document.getElementById("summarizeChatBtn"),
  sessionSummaryCard: document.getElementById("sessionSummaryCard"),
  sessionSummaryText: document.getElementById("sessionSummaryText"),
  pinnedOnlyToggle: document.getElementById("pinnedOnlyToggle"),
  messages: document.getElementById("messages"),
  memoryList: document.getElementById("memoryList"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  sendBtn: document.getElementById("sendBtn"),
  stopBtn: document.getElementById("stopBtn"),
  chatAttachFile: document.getElementById("chatAttachFile"),
  chatAttachStatus: document.getElementById("chatAttachStatus"),
  chatAttachName: document.getElementById("chatAttachName"),
  clearChatAttachBtn: document.getElementById("clearChatAttachBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  modelPill: document.getElementById("modelPill"),
  memoryEditor: document.getElementById("memoryEditor"),
  memoryFields: document.getElementById("memoryFields"),
  editText: document.getElementById("editText"),
  editType: document.getElementById("editType"),
  editTags: document.getElementById("editTags"),
  editImportance: document.getElementById("editImportance"),
  saveMemoryBtn: document.getElementById("saveMemoryBtn"),
  closeEditorBtn: document.getElementById("closeEditorBtn"),
  privacyBadge: document.getElementById("privacyBadge"),
  privacyDetail: document.getElementById("privacyDetail"),
  exportBtn: document.getElementById("exportBtn"),
  importBtn: document.getElementById("importBtn"),
  importFile: document.getElementById("importFile"),
  importModeSelect: document.getElementById("importModeSelect"),
  importReplaceConfirm: document.getElementById("importReplaceConfirm"),
  importReplaceConfirmInput: document.getElementById("importReplaceConfirmInput"),
  importReplaceConfirmBtn: document.getElementById("importReplaceConfirmBtn"),
  importReplaceCancelBtn: document.getElementById("importReplaceCancelBtn"),
  importSummary: document.getElementById("importSummary"),
  chatModelSelect: document.getElementById("chatModelSelect"),
  embedModelSelect: document.getElementById("embedModelSelect"),
  refreshModelsBtn: document.getElementById("refreshModelsBtn"),
  applyModelsBtn: document.getElementById("applyModelsBtn"),
  reembedBtn: document.getElementById("reembedBtn"),
  embedSwitchWarning: document.getElementById("embedSwitchWarning"),
  modelsStatus: document.getElementById("modelsStatus"),
  ollamaReachableBadge: document.getElementById("ollamaReachableBadge"),
  ollamaModelsDetail: document.getElementById("ollamaModelsDetail"),
  wipeBtn: document.getElementById("wipeBtn"),
  wipeConfirm: document.getElementById("wipeConfirm"),
  wipeConfirmInput: document.getElementById("wipeConfirmInput"),
  wipeConfirmBtn: document.getElementById("wipeConfirmBtn"),
  wipeCancelBtn: document.getElementById("wipeCancelBtn"),
  showHistoryToggle: document.getElementById("showHistoryToggle"),
  memoriesTabBtn: document.getElementById("memoriesTabBtn"),
  documentsTabBtn: document.getElementById("documentsTabBtn"),
  graphTabBtn: document.getElementById("graphTabBtn"),
  evalsTabBtn: document.getElementById("evalsTabBtn"),
  memoriesPanel: document.getElementById("memoriesPanel"),
  documentsPanel: document.getElementById("documentsPanel"),
  graphPanel: document.getElementById("graphPanel"),
  evalsPanel: document.getElementById("evalsPanel"),
  expandGraphBtn: document.getElementById("expandGraphBtn"),
  graphKindFilter: document.getElementById("graphKindFilter"),
  graphTextFilter: document.getElementById("graphTextFilter"),
  graphSupersededToggle: document.getElementById("graphSupersededToggle"),
  graphResetBtn: document.getElementById("graphResetBtn"),
  graphCanvas: document.getElementById("graphCanvas"),
  graphTooltip: document.getElementById("graphTooltip"),
  graphStats: document.getElementById("graphStats"),
  graphInspector: document.getElementById("graphInspector"),
  graphFields: document.getElementById("graphFields"),
  graphNeighbors: document.getElementById("graphNeighbors"),
  graphInspectBtn: document.getElementById("graphInspectBtn"),
  graphCloseInspectorBtn: document.getElementById("graphCloseInspectorBtn"),
  graphOverlay: document.getElementById("graphOverlay"),
  graphModalCloseBtn: document.getElementById("graphModalCloseBtn"),
  graphModalKindFilter: document.getElementById("graphModalKindFilter"),
  graphModalTextFilter: document.getElementById("graphModalTextFilter"),
  graphModalSupersededToggle: document.getElementById("graphModalSupersededToggle"),
  graphModalResetBtn: document.getElementById("graphModalResetBtn"),
  graphModalCanvas: document.getElementById("graphModalCanvas"),
  graphModalTooltip: document.getElementById("graphModalTooltip"),
  graphModalInspector: document.getElementById("graphModalInspector"),
  graphModalFields: document.getElementById("graphModalFields"),
  graphModalNeighbors: document.getElementById("graphModalNeighbors"),
  graphModalInspectBtn: document.getElementById("graphModalInspectBtn"),
  runRetrievalEvalBtn: document.getElementById("runRetrievalEvalBtn"),
  runFullEvalBtn: document.getElementById("runFullEvalBtn"),
  evalStatus: document.getElementById("evalStatus"),
  evalScores: document.getElementById("evalScores"),
  evalCategories: document.getElementById("evalCategories"),
  evalCaseList: document.getElementById("evalCaseList"),
  documentUpload: document.getElementById("documentUpload"),
  documentFile: document.getElementById("documentFile"),
  uploadDocumentBtn: document.getElementById("uploadDocumentBtn"),
  documentList: document.getElementById("documentList"),
  documentInspector: document.getElementById("documentInspector"),
  documentFields: document.getElementById("documentFields"),
  chunkList: document.getElementById("chunkList"),
  closeDocumentBtn: document.getElementById("closeDocumentBtn"),
  themeToggle: document.getElementById("themeToggle"),
  settingsBtn: document.getElementById("settingsBtn"),
  settingsOverlay: document.getElementById("settingsOverlay"),
  settingsPanel: document.getElementById("settingsPanel"),
  settingsCloseBtn: document.getElementById("settingsCloseBtn"),
};

const THEME_STORAGE_KEY = "mnemos-theme";

function readStoredTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch (err) {
    return "light";
  }
}

function currentTheme() {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

function updateThemeToggle(theme) {
  if (!els.themeToggle) return;
  const nextLabel = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  els.themeToggle.setAttribute("aria-label", nextLabel);
  els.themeToggle.setAttribute("title", nextLabel);
}

function applyTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", next);
  document.documentElement.style.colorScheme = next;
  updateThemeToggle(next);
  if (typeof drawGraph === "function") drawGraph();
}

function persistTheme(theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme === "dark" ? "dark" : "light");
  } catch (err) {
    // Ignore storage failures and keep the in-memory theme.
  }
}

function toggleTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  applyTheme(next);
  persistTheme(next);
}

function isSettingsOpen() {
  return Boolean(els.settingsOverlay && !els.settingsOverlay.classList.contains("hidden"));
}

function setSettingsOpen(open) {
  if (!els.settingsOverlay || !els.settingsBtn) return;
  els.settingsOverlay.classList.toggle("hidden", !open);
  els.settingsBtn.setAttribute("aria-expanded", open ? "true" : "false");
  els.settingsBtn.setAttribute("aria-label", open ? "Close settings" : "Open settings");
  if (open) {
    loadModels().catch((err) => showBanner(err.message));
    if (els.settingsCloseBtn) els.settingsCloseBtn.focus();
    return;
  }
  setWipeConfirmVisible(false);
  setImportReplaceConfirmVisible(false);
  els.settingsBtn.focus();
}

function toggleSettings() {
  setSettingsOpen(!isSettingsOpen());
}

function showBanner(message) {
  if (!message) {
    els.banner.classList.add("hidden");
    els.banner.textContent = "";
    return;
  }
  els.banner.textContent = message;
  els.banner.classList.remove("hidden");
}

async function api(path, options) {
  const timeoutMs = (options && options.timeoutMs) || 180000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchOptions = Object.assign({}, options || {}, { signal: controller.signal });
  delete fetchOptions.timeoutMs;
  try {
    const response = await fetch(path, fetchOptions);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "Request failed");
      error.data = data;
      throw error;
    }
    return data;
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("The chat request took too long and was stopped. Try again.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function formatScore(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "n/a";
  return number.toFixed(3);
}

function matchModeLabel(mode) {
  if (mode === "hybrid") return "Hybrid";
  if (mode === "lexical") return "Lexical";
  if (mode === "semantic") return "Semantic";
  return "";
}

function renderMatchBreakdown(item) {
  const wrap = document.createElement("div");
  wrap.className = "match-breakdown";
  const mode = item && item.matchMode;
  const label = matchModeLabel(mode);
  if (label) {
    const badge = document.createElement("span");
    badge.className = "match-badge match-badge-" + mode;
    badge.textContent = label;
    wrap.appendChild(badge);
  }
  const scores = document.createElement("div");
  scores.className = "used-scores match-scores";
  const lexical = item && (item.lexicalScore != null ? item.lexicalScore : item.bm25);
  scores.textContent =
    "lexical " +
    formatScore(lexical) +
    " · semantic " +
    formatScore(item && item.similarity) +
    " · RRF " +
    formatScore(item && item.rrfScore) +
    (item && item.lexicalRank != null ? " · lexical rank " + String(item.lexicalRank) : "") +
    (item && item.vectorRank != null ? " · vector rank " + String(item.vectorRank) : "");
  wrap.appendChild(scores);
  return wrap;
}

function formatWhen(value) {
  if (!value) return "never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function lifecycleLabel(memory) {
  if (memory && (memory.pinned || memory.lifecycle === "pinned")) return "pinned · no decay";
  if (memory && memory.lifecycleReason) return memory.lifecycleReason;
  const stateName = memory.lifecycle || "stable";
  if (stateName === "boosted") return "boosted by recall";
  if (stateName === "decayed") return "decayed over time";
  return "stable";
}

function relatedSummary(memory) {
  const related = Array.isArray(memory.related) ? memory.related : [];
  if (!related.length) return "none";
  return related.map((item) => item.text || item.id).join(" · ");
}

function usedMemoriesFor(message) {
  if (Array.isArray(message.usedMemories) && message.usedMemories.length) {
    return message.usedMemories;
  }
  if (!Array.isArray(message.memoriesUsed) || !message.memoriesUsed.length) {
    return [];
  }
  return message.memoriesUsed.map((id) => {
    const memory = state.memories.find((item) => item.id === id);
    return memory ? { id, text: memory.text } : { id, text: id };
  });
}

const PIN_ICON_PATH =
  "M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z";

function createPinIcon(filled) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "pin-icon" + (filled ? " filled" : ""));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PIN_ICON_PATH);
  if (filled) {
    path.setAttribute("fill", "currentColor");
  } else {
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.25");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("stroke-linecap", "round");
  }
  svg.appendChild(path);
  return svg;
}

function sortedConversations(list) {
  const pinned = [];
  const rest = [];
  for (const conversation of list || []) {
    if (conversation && conversation.pinned) pinned.push(conversation);
    else rest.push(conversation);
  }
  return pinned.concat(rest);
}

function renderConversationRow(conversation, snippet, role) {
  const item = document.createElement("li");
  item.className = "conversation-row" + (conversation.pinned ? " pinned" : "");
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = "chat-pin" + (conversation.pinned ? " active" : "");
  pin.setAttribute("aria-label", conversation.pinned ? "Unpin chat" : "Pin chat");
  pin.title = conversation.pinned ? "Unpin chat" : "Pin chat";
  pin.appendChild(createPinIcon(Boolean(conversation.pinned)));
  pin.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleChatPin(conversation.id, !conversation.pinned);
  });
  const button = document.createElement("button");
  button.type = "button";
  button.className = "conversation-open";
  const title = document.createElement("span");
  title.className = "conversation-title";
  title.textContent = conversation.title || "New chat";
  button.appendChild(title);
  if (snippet) {
    const match = document.createElement("span");
    match.className = "conversation-snippet";
    match.textContent = (role ? role + " · " : "") + snippet;
    button.appendChild(match);
  }
  if (conversation.id === state.activeConversationId) {
    button.classList.add("active");
  }
  button.addEventListener("click", () => selectConversation(conversation.id));
  item.appendChild(pin);
  item.appendChild(button);
  return item;
}

function renderConversations() {
  els.conversationList.innerHTML = "";
  const query = String(state.chatSearchQuery || "").trim();
  if (query) {
    if (!state.chatSearchResults.length) {
      const empty = document.createElement("li");
      empty.className = "empty";
      empty.textContent = "No matching chats.";
      els.conversationList.appendChild(empty);
      return;
    }
    for (const result of state.chatSearchResults) {
      els.conversationList.appendChild(renderConversationRow(result, result.snippet, result.role));
    }
    return;
  }
  for (const conversation of sortedConversations(state.conversations)) {
    els.conversationList.appendChild(renderConversationRow(conversation));
  }
}

function renderSessionSummary() {
  const active = state.conversations.find((item) => item.id === state.activeConversationId);
  const summary = active && active.summary ? String(active.summary) : "";
  if (!els.sessionSummaryCard || !els.sessionSummaryText) return;
  if (!summary) {
    els.sessionSummaryCard.classList.add("hidden");
    els.sessionSummaryText.textContent = "";
    return;
  }
  els.sessionSummaryCard.classList.remove("hidden");
  els.sessionSummaryText.textContent = summary;
}

function consolidationNote(message) {
  const merged = Array.isArray(message.memories_merged) ? message.memories_merged : [];
  const superseded = Array.isArray(message.memories_superseded) ? message.memories_superseded : [];
  if (!merged.length && !superseded.length) return "";
  const parts = [];
  if (superseded.length) {
    parts.push(
      superseded.length === 1
        ? "Updated an older memory."
        : "Updated " + String(superseded.length) + " older memories."
    );
  }
  if (merged.length) {
    parts.push(
      merged.length === 1 ? "Reinforced an existing memory." : "Reinforced " + String(merged.length) + " existing memories."
    );
  }
  return parts.join(" ");
}

function renderUsedMemories(message, bubble) {
  const used = usedMemoriesFor(message);
  const box = document.createElement("div");
  box.className = "used-memories";
  const heading = document.createElement("p");
  heading.className = "used-heading";
  heading.textContent = used.length ? "Memories used" : "Memories used: none";
  box.appendChild(heading);
  if (!used.length) {
    bubble.appendChild(box);
    return;
  }
  const list = document.createElement("ul");
  for (const memory of used) {
    const item = document.createElement("li");
    const text = document.createElement("div");
    text.className = "used-text";
    const kind = memory.matchType === "related" ? "Related" : "Direct";
    text.textContent = kind + " · " + (memory.text || memory.id);
    item.appendChild(text);
    if (memory.matchMode || memory.rrfScore != null || memory.lexicalScore != null || memory.lexicalRank != null) {
      item.appendChild(renderMatchBreakdown(memory));
    }
    if (memory.matchType === "related") {
      const related = document.createElement("div");
      related.className = "used-related";
      related.textContent =
        "Related to " +
        (memory.relatedToText || memory.relatedTo || "a direct hit") +
        (memory.relatedReason ? " · " + memory.relatedReason : "") +
        (memory.relatedSimilarity != null ? " · hop similarity " + formatScore(memory.relatedSimilarity) : "");
      item.appendChild(related);
    }
    if (memory.score != null || memory.similarity != null) {
      const scores = document.createElement("div");
      scores.className = "used-scores";
      scores.textContent =
        "similarity " +
        formatScore(memory.similarity) +
        " · recency " +
        formatScore(memory.recency) +
        " · effective importance " +
        formatScore(memory.effectiveImportance != null ? memory.effectiveImportance : memory.importance) +
        " · combined " +
        formatScore(memory.score);
      item.appendChild(scores);
    }
    if (memory.recallCount != null || memory.lastRecalledAt) {
      const life = document.createElement("div");
      life.className = "used-scores";
      life.textContent =
        "recalled " +
        String(memory.recallCount || 0) +
        " · last recalled " +
        formatWhen(memory.lastRecalledAt);
      item.appendChild(life);
    }
    list.appendChild(item);
  }
  box.appendChild(list);
  if (message.ranking && message.ranking.weights) {
    const weights = document.createElement("p");
    weights.className = "used-weights";
    weights.textContent =
      "Ranked by similarity " +
      formatScore(message.ranking.weights.similarity) +
      ", recency " +
      formatScore(message.ranking.weights.recency) +
      ", importance " +
      formatScore(message.ranking.weights.importance) +
      " (effective). Considered " +
      String(message.ranking.considered || used.length) +
      " memories" +
      (message.ranking.related ? ", including " + String(message.ranking.related) + " related" : "") +
      ".";
    box.appendChild(weights);
  }
  bubble.appendChild(box);
}

function citationsFor(message) {
  return Array.isArray(message.usedCitations) ? message.usedCitations : [];
}

function renderDocumentRead(message, bubble) {
  const read = message.documentRead;
  if (!read) return;
  const box = document.createElement("div");
  box.className = "document-read";
  box.textContent =
    "Read full document " +
    (read.filename || "attachment") +
    " · " +
    String(read.characters || 0) +
    " characters · " +
    String(read.sections || 1) +
    " section" +
    (Number(read.sections) === 1 ? "" : "s") +
    (read.storedAfterRead ? " · stored " + String(read.chunkCount || 0) + " chunks after the read" : "");
  bubble.appendChild(box);
}

function renderUsedCitations(message, bubble) {
  const citations = citationsFor(message);
  if (!citations.length) return;
  const box = document.createElement("div");
  box.className = "used-citations";
  const heading = document.createElement("p");
  heading.className = "used-heading";
  heading.textContent = "Document citations";
  box.appendChild(heading);
  const list = document.createElement("ul");
  for (const citation of citations) {
    const item = document.createElement("li");
    const text = document.createElement("div");
    text.className = "used-text";
    const section = citation.section || citation.heading || citation.pageLabel || "excerpt";
    text.textContent = (citation.filename || "document") + " · " + section;
    item.appendChild(text);
    if (citation.matchMode || citation.rrfScore != null || citation.lexicalScore != null || citation.lexicalRank != null) {
      item.appendChild(renderMatchBreakdown(citation));
    }
    const scores = document.createElement("div");
    scores.className = "used-scores";
    scores.textContent = "similarity " + formatScore(citation.similarity);
    item.appendChild(scores);
    if (citation.snippet) {
      const snippet = document.createElement("div");
      snippet.className = "used-scores";
      snippet.textContent = citation.snippet;
      item.appendChild(snippet);
    }
    list.appendChild(item);
  }
  box.appendChild(list);
  bubble.appendChild(box);
}

function renderMessages() {
  els.messages.innerHTML = "";
  if (!state.messages.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No messages yet. Say hello, or tell Mnemos something to remember.";
    els.messages.appendChild(empty);
    return;
  }
  for (const message of state.messages) {
    const bubble = document.createElement("article");
    bubble.className = "bubble " + message.role;
    const role = document.createElement("span");
    role.className = "role";
    role.textContent = message.role === "user" ? "You" : "Mnemos";
    const body = document.createElement("div");
    body.className = "bubble-body";
    body.textContent = message.content || "";
    if (message.streaming) {
      const cursor = document.createElement("span");
      cursor.className = "stream-cursor";
      cursor.setAttribute("aria-hidden", "true");
      body.appendChild(cursor);
    }
    bubble.appendChild(role);
    bubble.appendChild(body);
    if (message.role === "assistant" && (message.streamStatus || message.stopped)) {
      const status = document.createElement("p");
      status.className = message.stopped ? "stream-status stream-stopped" : "stream-status";
      status.textContent = message.stopped ? "Stopped" : message.streamStatus;
      bubble.appendChild(status);
    }
    const showRecall =
      message.role === "assistant" &&
      (message.streaming ||
        message.stopped ||
        message.usedMemories ||
        message.usedCitations ||
        (message.content !== "Thinking…" && message.content !== "Reading the full document…"));
    if (showRecall && message.content !== "Thinking…" && message.content !== "Reading the full document…") {
      const note = consolidationNote(message);
      if (note) {
        const consolidation = document.createElement("p");
        consolidation.className = "consolidation-note";
        consolidation.textContent = note;
        bubble.appendChild(consolidation);
      }
      renderDocumentRead(message, bubble);
      renderUsedMemories(message, bubble);
      renderUsedCitations(message, bubble);
    } else if (message.role === "assistant" && (message.streaming || message.stopped)) {
      renderDocumentRead(message, bubble);
      renderUsedMemories(message, bubble);
      renderUsedCitations(message, bubble);
    }
    els.messages.appendChild(bubble);
  }
  els.messages.scrollTop = els.messages.scrollHeight;
}

function embeddingLabel(memory) {
  const embedding = memory.embedding || {};
  if (!embedding.stored) return "embedding missing";
  return (
    "embedding stored · " +
    String(embedding.dimensions || 0) +
    " dims · " +
    (embedding.model || "unknown model")
  );
}

function renderMemories() {
  if (els.showHistoryToggle) {
    els.showHistoryToggle.checked = Boolean(state.showMemoryHistory);
  }
  if (els.pinnedOnlyToggle) {
    els.pinnedOnlyToggle.checked = Boolean(state.showPinnedOnly);
  }
  els.memoryList.innerHTML = "";
  let visible = state.showMemoryHistory
    ? state.memories
    : state.memories.filter((memory) => !memory.status || memory.status === "active");
  if (state.showPinnedOnly) {
    visible = visible.filter((memory) => memory.pinned);
  }
  if (!visible.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "Nothing remembered yet.";
    els.memoryList.appendChild(empty);
    renderEditor();
    return;
  }
  for (const memory of visible) {
    const superseded = memory.status === "superseded";
    const item = document.createElement("li");
    item.className = "memory-item" + (superseded ? " superseded" : "");
    if (memory.id === state.selectedMemoryId) item.classList.add("selected");
    if (superseded) {
      const badge = document.createElement("span");
      badge.className = "memory-badge superseded-badge";
      badge.textContent = "Superseded";
      item.appendChild(badge);
    }
    if (memory.pinned) {
      const badge = document.createElement("span");
      badge.className = "memory-badge pinned-badge";
      badge.appendChild(createPinIcon(true));
      const badgeLabel = document.createElement("span");
      badgeLabel.textContent = "Pinned";
      badge.appendChild(badgeLabel);
      item.appendChild(badge);
    }
    const text = document.createElement("p");
    text.textContent = memory.text;
    const meta = document.createElement("p");
    meta.className = "memory-meta";
    meta.textContent =
      (memory.type || "factual") +
      " · recalled " +
      String(memory.recallCount || 0) +
      " · last " +
      formatWhen(memory.lastRecalledAt) +
      " · base " +
      formatScore(memory.baseImportance != null ? memory.baseImportance : memory.importance) +
      " · effective " +
      formatScore(memory.effectiveImportance != null ? memory.effectiveImportance : memory.importance) +
      " · " +
      lifecycleLabel(memory) +
      " · " +
      embeddingLabel(memory);
    item.appendChild(text);
    item.appendChild(meta);
    if (superseded) {
      const newer = document.createElement("p");
      newer.className = "memory-meta superseded-ref";
      newer.textContent =
        "Replaced by " + (memory.supersededByText || memory.supersededBy || memory.superseded_by || "a newer memory");
      item.appendChild(newer);
    }
    const actions = document.createElement("div");
    actions.className = "memory-actions";
    const inspect = document.createElement("button");
    inspect.type = "button";
    inspect.className = "memory-inspect";
    inspect.textContent = "Inspect";
    inspect.addEventListener("click", () => selectMemory(memory.id));
    actions.appendChild(inspect);
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "memory-pin" + (memory.pinned ? " active" : "");
    pin.setAttribute("aria-label", memory.pinned ? "Unpin memory" : "Pin memory");
    pin.title = memory.pinned ? "Unpin memory" : "Pin memory";
    pin.appendChild(createPinIcon(Boolean(memory.pinned)));
    const pinLabel = document.createElement("span");
    pinLabel.textContent = memory.pinned ? "Unpin" : "Pin";
    pin.appendChild(pinLabel);
    pin.addEventListener("click", () => toggleMemoryPin(memory.id, !memory.pinned));
    actions.appendChild(pin);
    if (superseded) {
      const restore = document.createElement("button");
      restore.type = "button";
      restore.className = "memory-restore";
      restore.textContent = "Restore";
      restore.addEventListener("click", () => restoreMemory(memory.id));
      actions.appendChild(restore);
    }
    const del = document.createElement("button");
    del.type = "button";
    del.className = "memory-delete";
    del.textContent = "Delete";
    del.addEventListener("click", () => deleteMemory(memory.id));
    actions.appendChild(del);
    item.appendChild(actions);
    els.memoryList.appendChild(item);
  }
  renderEditor();
}

function addField(label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value;
  els.memoryFields.appendChild(dt);
  els.memoryFields.appendChild(dd);
}

function renderEditor() {
  const memory = state.memories.find((item) => item.id === state.selectedMemoryId);
  if (!memory) {
    els.memoryEditor.classList.add("hidden");
    return;
  }
  els.memoryEditor.classList.remove("hidden");
  els.memoryFields.innerHTML = "";
  addField("id", memory.id);
  addField("text", memory.text);
  addField("type", memory.type || "");
  addField("tags", (memory.tags || []).join(", "));
  addField("base importance", formatScore(memory.baseImportance != null ? memory.baseImportance : memory.importance));
  addField(
    "effective importance",
    formatScore(memory.effectiveImportance != null ? memory.effectiveImportance : memory.importance) +
      " · " +
      lifecycleLabel(memory)
  );
  addField("recall count", String(memory.recallCount || 0));
  addField("last recalled", formatWhen(memory.lastRecalledAt));
  addField("related", relatedSummary(memory));
  addField("timestamp", memory.updatedAt || memory.createdAt || "");
  addField("created", memory.createdAt || "");
  addField("source", memory.source || "");
  addField("status", memory.status || "active");
  addField("pinned", memory.pinned ? "yes · pinned · no decay" : "no");
  addField("superseded by", memory.supersededByText || memory.supersededBy || memory.superseded_by || "none");
  addField(
    "supersedes",
    Array.isArray(memory.supersedes) && memory.supersedes.length
      ? memory.supersedes.map((item) => item.text || item.id).join(" · ")
      : "none"
  );
  addField("embedding", embeddingLabel(memory));
  els.editText.value = memory.text || "";
  els.editType.value = memory.type || "factual";
  els.editTags.value = (memory.tags || []).join(", ");
  els.editImportance.value =
    memory.baseImportance != null ? String(memory.baseImportance) : memory.importance == null ? "" : String(memory.importance);
}

function renderLibraryTabs() {
  const tab =
    state.libraryTab === "documents" || state.libraryTab === "evals" || state.libraryTab === "graph"
      ? state.libraryTab
      : "memories";
  els.memoriesTabBtn.classList.toggle("active", tab === "memories");
  els.documentsTabBtn.classList.toggle("active", tab === "documents");
  if (els.graphTabBtn) els.graphTabBtn.classList.toggle("active", tab === "graph");
  els.evalsTabBtn.classList.toggle("active", tab === "evals");
  els.memoriesTabBtn.setAttribute("aria-selected", tab === "memories" ? "true" : "false");
  els.documentsTabBtn.setAttribute("aria-selected", tab === "documents" ? "true" : "false");
  if (els.graphTabBtn) els.graphTabBtn.setAttribute("aria-selected", tab === "graph" ? "true" : "false");
  els.evalsTabBtn.setAttribute("aria-selected", tab === "evals" ? "true" : "false");
  els.memoriesPanel.classList.toggle("hidden", tab !== "memories");
  els.documentsPanel.classList.toggle("hidden", tab !== "documents");
  if (els.graphPanel) els.graphPanel.classList.toggle("hidden", tab !== "graph");
  els.evalsPanel.classList.toggle("hidden", tab !== "evals");
}

function formatRate(value) {
  if (value == null || !Number.isFinite(Number(value))) return "n/a";
  return (Number(value) * 100).toFixed(1) + "%";
}

function renderEvals() {
  const report = state.evalReport;
  els.runRetrievalEvalBtn.disabled = state.evalRunning;
  els.runFullEvalBtn.disabled = state.evalRunning;
  if (state.evalRunning) {
    els.evalStatus.textContent = "Eval run in progress. This uses an isolated temporary directory.";
  } else if (!report) {
    els.evalStatus.textContent = "No eval report yet. Runs use an isolated temporary directory.";
  } else {
    els.evalStatus.textContent =
      "Latest " +
      report.mode +
      " run finished " +
      formatWhen(report.finishedAt) +
      ". Isolated from live data.";
  }

  els.evalScores.innerHTML = "";
  els.evalCategories.innerHTML = "";
  els.evalCaseList.innerHTML = "";
  if (!report || !report.metrics) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "Run the benchmark to see headline scores and per-case results.";
    els.evalCaseList.appendChild(empty);
    return;
  }

  const metrics = report.metrics;
  const rows = [
    ["Cases passed", metrics.passed + " / " + metrics.cases],
    ["Retrieval Top-1", formatRate(metrics.retrievalTop1)],
    ["Recall@3", formatRate(metrics.recallAt3)],
    ["MRR", metrics.mrr == null ? "n/a" : Number(metrics.mrr).toFixed(3)],
    ["Negative false-positive rate", formatRate(metrics.negativeFalsePositiveRate)],
    ["Lifecycle pass rate", formatRate(metrics.lifecyclePassRate)],
    ["Document citation hit rate", formatRate(metrics.documentCitationHitRate)],
    ["Contradiction freshness", formatRate(metrics.contradictionFreshnessRate)],
    ["Hybrid exact-match rate", formatRate(metrics.hybridExactMatchRate)],
  ];
  if (report.mode === "full") {
    rows.push(["Groundedness pass rate", formatRate(metrics.groundednessPassRate)]);
    rows.push(["Unanswerable abstention rate", formatRate(metrics.unanswerableAbstentionRate)]);
    if (metrics.latency) {
      rows.push(["Latency p50 / p95", metrics.latency.p50Ms + " / " + metrics.latency.p95Ms + " ms"]);
    }
  }
  for (const [label, value] of rows) {
    const row = document.createElement("div");
    row.className = "eval-score";
    row.innerHTML = "<span></span><strong></strong>";
    row.querySelector("span").textContent = label;
    row.querySelector("strong").textContent = value;
    els.evalScores.appendChild(row);
  }

  const categories = metrics.categories || {};
  for (const name of Object.keys(categories)) {
    const item = categories[name];
    const line = document.createElement("p");
    line.className = "memory-meta";
    line.textContent = name + ": " + item.passed + " / " + item.total + " (" + formatRate(item.passRate) + ")";
    els.evalCategories.appendChild(line);
  }

  for (const item of report.cases || []) {
    const row = document.createElement("li");
    row.className = "memory-item" + (item.pass ? " eval-pass" : " eval-fail");
    const title = document.createElement("p");
    title.textContent = (item.pass ? "PASS" : "FAIL") + " · " + item.id;
    const meta = document.createElement("p");
    meta.className = "memory-meta";
    meta.textContent = item.category + " · " + item.query;
    row.appendChild(title);
    row.appendChild(meta);
    els.evalCaseList.appendChild(row);
  }
}

const graphSim = {
  nodes: [],
  edges: [],
  alpha: 0,
  raf: 0,
  hoverId: null,
  dragId: null,
  dragMoved: false,
  pointer: null,
  canvas: null,
};

function cssToken(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function graphColors() {
  return {
    background: cssToken("--background", "#F5F3ED"),
    surface: cssToken("--surface", "#FFFFFF"),
    text: cssToken("--text-primary", "#20262D"),
    muted: cssToken("--text-secondary", "#737D87"),
    border: cssToken("--border", "#DEDCD3"),
    factual: cssToken("--secondary", "#087F78"),
    preference: cssToken("--primary", "#F26A2E"),
    document: cssToken("--text-primary", "#20262D"),
    selected: cssToken("--primary", "#F26A2E"),
  };
}

function mixHex(left, right, amount) {
  function parse(hex) {
    const value = String(hex || "").replace("#", "");
    if (value.length !== 6) return [128, 128, 128];
    return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
  }
  const a = parse(left);
  const b = parse(right);
  const mix = a.map((channel, index) => Math.round(channel + (b[index] - channel) * amount));
  return "rgb(" + mix.join(",") + ")";
}

function graphNodeColor(node, colors) {
  if (!node) return colors.muted;
  if (node.kind === "document") return colors.document;
  if (node.status === "superseded") return colors.muted;
  if (node.type === "preference") return colors.preference;
  if (node.type === "episodic") return mixHex(colors.preference, colors.factual, 0.5);
  return colors.factual;
}

function graphNodeRadius(node) {
  if (!node) return 8;
  if (node.kind === "document") return 11;
  const importance = Number(node.effective_importance != null ? node.effective_importance : 0.5);
  const radius = 7 + Math.max(0, Math.min(1, importance)) * 10;
  if (node.status === "superseded") return Math.max(6, radius - 2);
  return radius;
}

function graphNodeLabel(node) {
  if (!node) return "";
  return node.kind === "document" ? node.title || node.filename || "Document" : node.label || node.text || "Memory";
}

function graphNodeMatches(node) {
  const kind = state.graphKindFilter || "all";
  if (kind === "document" && node.kind !== "document") return false;
  if (kind === "factual" || kind === "preference" || kind === "episodic") {
    if (node.kind !== "memory" || node.type !== kind) return false;
  }
  const query = String(state.graphTextFilter || "")
    .trim()
    .toLowerCase();
  if (!query) return true;
  const haystack = [
    node.text,
    node.label,
    node.title,
    node.filename,
    node.type,
    node.status,
    Array.isArray(node.tags) ? node.tags.join(" ") : "",
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

function visibleGraph() {
  const graph = state.graph || { nodes: [], edges: [], stats: {} };
  const nodes = (graph.nodes || []).filter(graphNodeMatches);
  const ids = new Set(nodes.map((node) => node.id));
  const edges = (graph.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  return { nodes, edges };
}

function graphNeighborsOf(id) {
  const graph = state.graph || { nodes: [], edges: [] };
  const byId = new Map((graph.nodes || []).map((node) => [node.id, node]));
  const neighbors = [];
  for (const edge of graph.edges || []) {
    let otherId = null;
    if (edge.source === id) otherId = edge.target;
    else if (edge.target === id && edge.kind !== "superseded") otherId = edge.source;
    else if (edge.target === id && edge.kind === "superseded") otherId = edge.source;
    if (!otherId) continue;
    const other = byId.get(otherId);
    if (!other) continue;
    neighbors.push({
      id: other.id,
      label: graphNodeLabel(other),
      kind: edge.kind,
      similarity: edge.similarity != null ? edge.similarity : edge.weight,
    });
  }
  neighbors.sort((a, b) => Number(b.similarity || 0) - Number(a.similarity || 0));
  return neighbors;
}

function syncGraphControls() {
  const kind = state.graphKindFilter || "all";
  const text = state.graphTextFilter || "";
  const superseded = Boolean(state.graphShowSuperseded);
  if (els.graphKindFilter) els.graphKindFilter.value = kind;
  if (els.graphModalKindFilter) els.graphModalKindFilter.value = kind;
  if (els.graphTextFilter && els.graphTextFilter.value !== text) els.graphTextFilter.value = text;
  if (els.graphModalTextFilter && els.graphModalTextFilter.value !== text) els.graphModalTextFilter.value = text;
  if (els.graphSupersededToggle) els.graphSupersededToggle.checked = superseded;
  if (els.graphModalSupersededToggle) els.graphModalSupersededToggle.checked = superseded;
}

function seedGraphLayout(nodes, width, height) {
  const existing = new Map(graphSim.nodes.map((node) => [node.id, node]));
  const cx = width / 2;
  const cy = height / 2;
    const radius = Math.max(72, Math.min(width, height) * 0.34);
  graphSim.nodes = nodes.map((node, index) => {
    const previous = existing.get(node.id);
    if (previous) {
      return { ...previous, ...node, x: previous.x, y: previous.y, vx: previous.vx || 0, vy: previous.vy || 0 };
    }
    const angle = (Math.PI * 2 * index) / Math.max(nodes.length, 1);
    return {
      ...node,
      x: cx + Math.cos(angle) * radius,
      y: cy + Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
    };
  });
  graphSim.edges = visibleGraph().edges;
}

function resetGraphLayout() {
  const canvas = activeGraphCanvas();
  const size = canvasSize(canvas);
  graphSim.nodes = [];
  seedGraphLayout(visibleGraph().nodes, size.width, size.height);
  graphSim.alpha = 1;
  startGraphLoop();
}

function activeGraphCanvas() {
  return state.graphModalOpen && els.graphModalCanvas ? els.graphModalCanvas : els.graphCanvas;
}

function activeGraphTooltip() {
  return state.graphModalOpen && els.graphModalTooltip ? els.graphModalTooltip : els.graphTooltip;
}

function canvasSize(canvas) {
  if (!canvas) return { width: 340, height: 280 };
  const rect = canvas.getBoundingClientRect();
  return {
    width: Math.max(160, Math.floor(rect.width || canvas.clientWidth || 340)),
    height: Math.max(160, Math.floor(rect.height || canvas.clientHeight || 280)),
  };
}

function resizeGraphCanvas(canvas) {
  if (!canvas) return canvasSize(canvas);
  const size = canvasSize(canvas);
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(size.width * ratio) || canvas.height !== Math.floor(size.height * ratio)) {
    canvas.width = Math.floor(size.width * ratio);
    canvas.height = Math.floor(size.height * ratio);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return size;
}

function graphNodeAt(x, y) {
  for (let i = graphSim.nodes.length - 1; i >= 0; i -= 1) {
    const node = graphSim.nodes[i];
    const radius = graphNodeRadius(node) + 3;
    const dx = x - node.x;
    const dy = y - node.y;
    if (dx * dx + dy * dy <= radius * radius) return node;
  }
  return null;
}

function canvasPoint(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  };
}

function tickGraph(width, height) {
  const nodes = graphSim.nodes;
  const edges = graphSim.edges;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const repulsion = 2200;
  const spring = 0.016;
  const springLength = 118;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i];
      const b = nodes[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const force = repulsion / (dist * dist);
      dx = (dx / dist) * force;
      dy = (dy / dist) * force;
      if (graphSim.dragId !== a.id) {
        a.vx += dx;
        a.vy += dy;
      }
      if (graphSim.dragId !== b.id) {
        b.vx -= dx;
        b.vy -= dy;
      }
    }
  }
  for (const edge of edges) {
    const a = byId.get(edge.source);
    const b = byId.get(edge.target);
    if (!a || !b) continue;
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const weight = Number(edge.similarity != null ? edge.similarity : edge.weight) || 0.4;
    const force = (dist - springLength) * spring * (0.6 + weight);
    dx = (dx / dist) * force;
    dy = (dy / dist) * force;
    if (graphSim.dragId !== a.id) {
      a.vx += dx;
      a.vy += dy;
    }
    if (graphSim.dragId !== b.id) {
      b.vx -= dx;
      b.vy -= dy;
    }
  }
  const cx = width / 2;
  const cy = height / 2;
  for (const node of nodes) {
    if (graphSim.dragId === node.id) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx += (cx - node.x) * 0.01;
    node.vy += (cy - node.y) * 0.01;
    node.vx *= 0.82;
    node.vy *= 0.82;
    node.x += node.vx * graphSim.alpha;
    node.y += node.vy * graphSim.alpha;
    const pad = graphNodeRadius(node) + 8;
    node.x = Math.max(pad, Math.min(width - pad, node.x));
    node.y = Math.max(pad, Math.min(height - pad, node.y));
  }
  graphSim.alpha *= 0.96;
}

function drawArrow(ctx, from, to, color) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.sqrt(dx * dx + dy * dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;
  const startR = graphNodeRadius(from) + 1;
  const endR = graphNodeRadius(to) + 6;
  const x1 = from.x + ux * startR;
  const y1 = from.y + uy * startR;
  const x2 = to.x - ux * endR;
  const y2 = to.y - uy * endR;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - ux * 8 - uy * 4, y2 - uy * 8 + ux * 4);
  ctx.lineTo(x2 - ux * 8 + uy * 4, y2 - uy * 8 - ux * 4);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawGraph() {
  const canvases = [els.graphCanvas, state.graphModalOpen ? els.graphModalCanvas : null].filter(Boolean);
  const colors = graphColors();
  for (const canvas of canvases) {
    const size = resizeGraphCanvas(canvas);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size.width, size.height);
    ctx.fillStyle = colors.background;
    ctx.fillRect(0, 0, size.width, size.height);
    const byId = new Map(graphSim.nodes.map((node) => [node.id, node]));
    for (const edge of graphSim.edges) {
      const from = byId.get(edge.source);
      const to = byId.get(edge.target);
      if (!from || !to) continue;
      const weight = Number(edge.similarity != null ? edge.similarity : edge.weight) || 0.4;
      if (edge.kind === "superseded") {
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.4;
        drawArrow(ctx, from, to, colors.muted);
        ctx.setLineDash([]);
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      if (edge.kind === "doc_link") {
        ctx.setLineDash([]);
        ctx.strokeStyle = colors.preference;
        ctx.lineWidth = 1.2 + weight;
      } else {
        ctx.setLineDash([]);
        ctx.strokeStyle = colors.factual;
        ctx.globalAlpha = 0.35 + weight * 0.5;
        ctx.lineWidth = 0.8 + weight * 1.6;
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    for (const node of graphSim.nodes) {
      const radius = graphNodeRadius(node);
      const selected = node.id === state.selectedGraphNodeId;
      ctx.beginPath();
      if (node.kind === "document") {
        ctx.rect(node.x - radius, node.y - radius, radius * 2, radius * 2);
      } else {
        ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
      }
      ctx.fillStyle = graphNodeColor(node, colors);
      ctx.globalAlpha = node.status === "superseded" || node.lifecycle === "decayed" ? 0.55 : 1;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = selected ? 2.4 : node.status === "superseded" ? 1.6 : 1;
      ctx.strokeStyle = selected ? colors.selected : node.status === "superseded" ? colors.muted : colors.surface;
      if (node.status === "superseded") ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (selected || node.id === graphSim.hoverId) {
        ctx.fillStyle = colors.text;
        ctx.font = "11px Segoe UI, sans-serif";
        ctx.textAlign = "center";
        const label = graphNodeLabel(node);
        ctx.fillText(label.length > 28 ? label.slice(0, 27) + "…" : label, node.x, node.y + radius + 12);
      }
    }
  }
}

function startGraphLoop() {
  if (graphSim.raf) return;
  const step = () => {
    graphSim.raf = 0;
    const canvas = activeGraphCanvas();
    if (!canvas || (state.libraryTab !== "graph" && !state.graphModalOpen)) return;
    const size = canvasSize(canvas);
    if (graphSim.alpha > 0.03 || graphSim.dragId) {
      tickGraph(size.width, size.height);
    }
    drawGraph();
    if (graphSim.alpha > 0.03 || graphSim.dragId) {
      graphSim.raf = requestAnimationFrame(step);
    }
  };
  graphSim.raf = requestAnimationFrame(step);
}

function fillGraphFields(list, node) {
  list.innerHTML = "";
  function add(label, value, options) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    if (options && options.pin) {
      dd.className = "graph-pin-value" + (node && node.pinned ? " active" : "");
      dd.appendChild(createPinIcon(Boolean(node && node.pinned)));
      const text = document.createElement("span");
      text.textContent = value;
      dd.appendChild(text);
    } else {
      dd.textContent = value;
    }
    list.appendChild(dt);
    list.appendChild(dd);
  }
  if (!node) return;
  add("kind", node.kind);
  if (node.kind === "document") {
    add("title", node.title || "");
    add("filename", node.filename || "");
    add("chunks", String(node.chunkCount || 0));
    add("created", node.created_at || "");
  } else {
    add("text", node.text || "");
    add("type", node.type || "");
    add("status", node.status || "active");
    add("tags", (node.tags || []).join(", ") || "none");
    add("base importance", formatScore(node.base_importance));
    add("effective importance", formatScore(node.effective_importance));
    add("recall count", String(node.recall_count || 0));
    add("pinned", node.pinned ? "yes · pinned · no decay" : "no", { pin: true });
    add("superseded by", node.superseded_by || "none");
  }
}

function fillGraphNeighbors(list, node) {
  list.innerHTML = "";
  if (!node) return;
  const neighbors = graphNeighborsOf(node.id);
  if (!neighbors.length) {
    const empty = document.createElement("li");
    empty.textContent = "No linked neighbors above the current threshold.";
    list.appendChild(empty);
    return;
  }
  for (const neighbor of neighbors) {
    const item = document.createElement("li");
    const score = neighbor.similarity != null ? Number(neighbor.similarity).toFixed(2) : "n/a";
    item.textContent = neighbor.kind + " · " + neighbor.label + " · " + score;
    list.appendChild(item);
  }
}

function renderGraphInspector() {
  const graph = state.graph || { nodes: [] };
  const node = (graph.nodes || []).find((item) => item.id === state.selectedGraphNodeId) || null;
  const inspectors = [
    { panel: els.graphInspector, fields: els.graphFields, neighbors: els.graphNeighbors, keepOpen: false },
    { panel: els.graphModalInspector, fields: els.graphModalFields, neighbors: els.graphModalNeighbors, keepOpen: true },
  ];
  for (const inspector of inspectors) {
    if (!inspector.panel || !inspector.fields || !inspector.neighbors) continue;
    if (!node && !inspector.keepOpen) {
      inspector.panel.classList.add("hidden");
      continue;
    }
    inspector.panel.classList.remove("hidden");
    fillGraphFields(inspector.fields, node);
    fillGraphNeighbors(inspector.neighbors, node);
    if (!node) {
      inspector.fields.innerHTML = "";
      const empty = document.createElement("p");
      empty.className = "memory-meta";
      empty.textContent = "Select a node to inspect its links.";
      inspector.neighbors.innerHTML = "";
      inspector.neighbors.appendChild(empty);
    }
  }
}

function renderGraphPanel() {
  if (!els.graphPanel) return;
  syncGraphControls();
  const stats = (state.graph && state.graph.stats) || null;
  if (els.graphStats) {
    if (!stats) {
      els.graphStats.textContent = "Open the Graph tab to load links.";
    } else {
      els.graphStats.textContent =
        String(stats.memories || 0) +
        " memories · " +
        String(stats.documents || 0) +
        " documents · " +
        String(stats.edges || 0) +
        " edges · threshold " +
        formatScore(stats.minSimilarity);
    }
  }
  renderGraphInspector();
  if (state.libraryTab === "graph" || state.graphModalOpen) {
    const visible = visibleGraph();
    const canvas = activeGraphCanvas();
    const size = canvasSize(canvas);
    seedGraphLayout(visible.nodes, size.width, size.height);
    graphSim.edges = visible.edges;
    if (graphSim.alpha < 0.2) graphSim.alpha = 0.35;
    startGraphLoop();
    drawGraph();
  }
}

async function loadGraph() {
  const params = new URLSearchParams();
  if (state.graphShowSuperseded) params.set("includeSuperseded", "1");
  const query = params.toString();
  const data = await api("/api/graph" + (query ? "?" + query : ""));
  state.graph = data;
  if (state.selectedGraphNodeId && !(data.nodes || []).some((node) => node.id === state.selectedGraphNodeId)) {
    state.selectedGraphNodeId = null;
  }
  renderGraphPanel();
}

function selectGraphNode(id) {
  state.selectedGraphNodeId = id || null;
  renderGraphInspector();
  drawGraph();
}

function setGraphKindFilter(value) {
  state.graphKindFilter = value || "all";
  renderGraphPanel();
}

function setGraphTextFilter(value) {
  state.graphTextFilter = value || "";
  renderGraphPanel();
}

async function setGraphSuperseded(show) {
  state.graphShowSuperseded = Boolean(show);
  try {
    await loadGraph();
  } catch (err) {
    showBanner(err.message);
  }
}

function setGraphModalOpen(open) {
  state.graphModalOpen = Boolean(open);
  if (els.graphOverlay) els.graphOverlay.classList.toggle("hidden", !state.graphModalOpen);
  if (state.graphModalOpen) {
    graphSim.nodes = [];
    renderGraphPanel();
    resetGraphLayout();
    if (els.graphModalCloseBtn) els.graphModalCloseBtn.focus();
  } else {
    hideGraphTooltip();
    renderGraphPanel();
  }
}

function hideGraphTooltip() {
  if (els.graphTooltip) els.graphTooltip.classList.add("hidden");
  if (els.graphModalTooltip) els.graphModalTooltip.classList.add("hidden");
}

function showGraphTooltip(node, event, canvas) {
  const tooltip = canvas === els.graphModalCanvas ? els.graphModalTooltip : els.graphTooltip;
  if (!tooltip || !node) {
    hideGraphTooltip();
    return;
  }
  tooltip.classList.remove("hidden");
  tooltip.textContent = graphNodeLabel(node);
  const stage = canvas.parentElement.getBoundingClientRect();
  tooltip.style.left = Math.max(8, event.clientX - stage.left + 12) + "px";
  tooltip.style.top = Math.max(8, event.clientY - stage.top + 12) + "px";
}

async function inspectSelectedGraphNode() {
  const graph = state.graph || { nodes: [] };
  const node = (graph.nodes || []).find((item) => item.id === state.selectedGraphNodeId);
  if (!node) return;
  setGraphModalOpen(false);
  if (node.kind === "document") {
    await selectDocument(node.id);
    return;
  }
  if (node.status === "superseded") {
    state.showMemoryHistory = true;
    await loadMemories();
  }
  setLibraryTab("memories");
  selectMemory(node.id);
}

function bindGraphCanvas(canvas) {
  if (!canvas) return;
  canvas.addEventListener("pointerdown", (event) => {
    const point = canvasPoint(canvas, event);
    const node = graphNodeAt(point.x, point.y);
    graphSim.pointer = point;
    graphSim.dragMoved = false;
    if (!node) {
      selectGraphNode(null);
      return;
    }
    graphSim.dragId = node.id;
    canvas.setPointerCapture(event.pointerId);
    graphSim.alpha = Math.max(graphSim.alpha, 0.4);
    startGraphLoop();
  });
  canvas.addEventListener("pointermove", (event) => {
    const point = canvasPoint(canvas, event);
    if (graphSim.dragId) {
      const node = graphSim.nodes.find((item) => item.id === graphSim.dragId);
      if (node) {
        if (
          graphSim.pointer &&
          (Math.abs(point.x - graphSim.pointer.x) > 2 || Math.abs(point.y - graphSim.pointer.y) > 2)
        ) {
          graphSim.dragMoved = true;
        }
        node.x = point.x;
        node.y = point.y;
        node.vx = 0;
        node.vy = 0;
      }
      hideGraphTooltip();
      drawGraph();
      return;
    }
    const hover = graphNodeAt(point.x, point.y);
    graphSim.hoverId = hover ? hover.id : null;
    if (hover) showGraphTooltip(hover, event, canvas);
    else hideGraphTooltip();
  });
  canvas.addEventListener("pointerup", (event) => {
    const point = canvasPoint(canvas, event);
    if (graphSim.dragId && !graphSim.dragMoved) {
      selectGraphNode(graphSim.dragId);
    } else if (!graphSim.dragId) {
      const node = graphNodeAt(point.x, point.y);
      if (node) selectGraphNode(node.id);
    }
    graphSim.dragId = null;
    graphSim.pointer = null;
  });
  canvas.addEventListener("pointerleave", () => {
    hideGraphTooltip();
    graphSim.hoverId = null;
  });
}

function renderDocuments() {
  els.documentList.innerHTML = "";
  if (!state.documents.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No documents ingested yet.";
    els.documentList.appendChild(empty);
    renderDocumentInspector();
    return;
  }
  for (const documentItem of state.documents) {
    const item = document.createElement("li");
    item.className = "memory-item";
    if (documentItem.id === state.selectedDocumentId) item.classList.add("selected");
    const text = document.createElement("p");
    text.textContent = documentItem.filename;
    const meta = document.createElement("p");
    meta.className = "memory-meta";
    meta.textContent =
      String(documentItem.chunkCount || 0) +
      " chunks · " +
      String(documentItem.byteSize || 0) +
      " bytes · " +
      formatWhen(documentItem.updatedAt || documentItem.createdAt);
    const actions = document.createElement("div");
    actions.className = "memory-actions";
    const inspect = document.createElement("button");
    inspect.type = "button";
    inspect.className = "memory-inspect";
    inspect.textContent = "Inspect";
    inspect.addEventListener("click", () => selectDocument(documentItem.id));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "memory-delete";
    del.textContent = "Delete";
    del.addEventListener("click", () => deleteDocument(documentItem.id));
    actions.appendChild(inspect);
    actions.appendChild(del);
    item.appendChild(text);
    item.appendChild(meta);
    item.appendChild(actions);
    els.documentList.appendChild(item);
  }
  renderDocumentInspector();
}

function renderDocumentInspector() {
  const documentItem = state.selectedDocument;
  if (!documentItem || documentItem.id !== state.selectedDocumentId) {
    els.documentInspector.classList.add("hidden");
    return;
  }
  els.documentInspector.classList.remove("hidden");
  els.documentFields.innerHTML = "";
  const addDocField = (label, value) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    els.documentFields.appendChild(dt);
    els.documentFields.appendChild(dd);
  };
  addDocField("filename", documentItem.filename || "");
  addDocField("chunks", String(documentItem.chunkCount || (documentItem.chunks || []).length));
  addDocField("uploaded", formatWhen(documentItem.createdAt));
  els.chunkList.innerHTML = "";
  for (const chunk of documentItem.chunks || []) {
    const item = document.createElement("li");
    item.className = "chunk-item";
    const heading = document.createElement("p");
    heading.className = "memory-meta";
    heading.textContent =
      "Chunk " +
      String((chunk.index || 0) + 1) +
      (chunk.heading ? " · " + chunk.heading : "") +
      (chunk.pageLabel ? " · " + chunk.pageLabel : "");
    const body = document.createElement("p");
    body.textContent = chunk.text || chunk.snippet || "";
    item.appendChild(heading);
    item.appendChild(body);
    els.chunkList.appendChild(item);
  }
}

function renderAttachStatus() {
  const file = state.attachedFile;
  if (!file) {
    els.chatAttachStatus.classList.add("hidden");
    els.chatAttachName.textContent = "";
    return;
  }
  els.chatAttachStatus.classList.remove("hidden");
  els.chatAttachName.textContent = "Attached " + file.name;
}

function render() {
  const active = state.conversations.find((item) => item.id === state.activeConversationId);
  els.chatTitle.textContent = (active && active.title) || "New chat";
  renderConversations();
  renderSessionSummary();
  renderMessages();
  renderLibraryTabs();
  renderMemories();
  renderDocuments();
  renderGraphPanel();
  renderEvals();
  renderAttachStatus();
}

function applyState(data) {
  state.conversations = data.conversations || [];
  state.activeConversationId = data.activeConversationId || null;
  state.messages = data.messages || [];
  state.memories = data.memories || [];
  state.documents = data.documents || [];
  if (state.selectedMemoryId && !state.memories.some((item) => item.id === state.selectedMemoryId)) {
    state.selectedMemoryId = null;
  }
  if (state.selectedDocumentId && !state.documents.some((item) => item.id === state.selectedDocumentId)) {
    state.selectedDocumentId = null;
    state.selectedDocument = null;
  }
  if (data.model) state.chatModel = data.model;
  if (data.embeddingModel) state.embeddingModel = data.embeddingModel;
  updateModelReadout();
  render();
}

function modelReadout() {
  return (state.chatModel || "qwen2.5:7b") + " · " + (state.embeddingModel || "nomic-embed-text");
}

function updateModelReadout() {
  const label = modelReadout();
  if (els.modelPill) els.modelPill.textContent = label;
  if (els.statusText && /^Ready/.test(els.statusText.textContent || "")) {
    els.statusText.textContent = "Ready · " + label;
  }
}

function fillModelSelect(select, names, active) {
  if (!select) return;
  const current = select.value;
  select.innerHTML = "";
  const list = Array.isArray(names) ? names.slice() : [];
  if (active && !list.includes(active)) list.unshift(active);
  for (const name of list) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    select.appendChild(option);
  }
  if (active && list.includes(active)) select.value = active;
  else if (current && list.includes(current)) select.value = current;
}

function updateEmbedSwitchWarning() {
  if (!els.embedSwitchWarning || !els.embedModelSelect) return;
  const changed = Boolean(els.embedModelSelect.value) && els.embedModelSelect.value !== state.embeddingModel;
  els.embedSwitchWarning.classList.toggle("hidden", !changed);
}

function renderModels(payload) {
  state.models = payload || state.models;
  if (!payload) return;
  state.chatModel = payload.activeChatModel || state.chatModel;
  state.embeddingModel = payload.activeEmbedModel || state.embeddingModel;
  fillModelSelect(els.chatModelSelect, payload.chatModels, payload.activeChatModel);
  fillModelSelect(els.embedModelSelect, payload.embedModels, payload.activeEmbedModel);
  if (els.ollamaReachableBadge) {
    const reachable = Boolean(payload.ollamaReachable);
    els.ollamaReachableBadge.textContent = reachable ? "Ollama reachable" : "Ollama unreachable";
    els.ollamaReachableBadge.classList.toggle("ok", reachable);
    els.ollamaReachableBadge.classList.toggle("warn", !reachable);
  }
  if (els.ollamaModelsDetail) {
    els.ollamaModelsDetail.textContent = payload.ollamaReachable
      ? "Installed local models are grouped below. Active defaults stay visible."
      : "Ollama is unreachable. Active models stay selected until the local server is back.";
  }
  updateEmbedSwitchWarning();
  updateModelReadout();
}

async function loadModels() {
  const data = await api("/api/models");
  renderModels(data);
  return data;
}

async function refreshModels() {
  if (els.refreshModelsBtn) els.refreshModelsBtn.disabled = true;
  try {
    await loadModels();
    if (els.modelsStatus) els.modelsStatus.textContent = "Model list refreshed.";
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    if (els.refreshModelsBtn) els.refreshModelsBtn.disabled = false;
  }
}

async function applyModels() {
  if (!els.chatModelSelect || !els.embedModelSelect) return;
  if (els.applyModelsBtn) els.applyModelsBtn.disabled = true;
  try {
    const data = await api("/api/settings/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chatModel: els.chatModelSelect.value,
        embedModel: els.embedModelSelect.value,
      }),
    });
    state.chatModel = data.activeChatModel || data.chatModel || state.chatModel;
    state.embeddingModel = data.activeEmbedModel || data.embedModel || state.embeddingModel;
    await loadModels();
    await refreshHealth();
    if (els.modelsStatus) {
      els.modelsStatus.textContent = data.embeddingModelChanged
        ? "Models applied. Re-embed memories and documents for the new embedding model."
        : "Models applied. Chat, streaming, and write-back now use the selected models.";
    }
    updateEmbedSwitchWarning();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    if (els.applyModelsBtn) els.applyModelsBtn.disabled = false;
  }
}

async function reembedAll() {
  if (els.reembedBtn) els.reembedBtn.disabled = true;
  try {
    const data = await api("/api/settings/reembed", {
      method: "POST",
      timeoutMs: 300000,
    });
    await loadState();
    if (els.modelsStatus) {
      els.modelsStatus.textContent =
        "Re-embedded " +
        String(data.memoriesUpdated || 0) +
        " memories and " +
        String(data.chunksUpdated || 0) +
        " document chunks with " +
        (data.embeddingModel || state.embeddingModel) +
        ".";
    }
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    if (els.reembedBtn) els.reembedBtn.disabled = false;
  }
}

function renderPrivacy(encryption) {
  if (!encryption) {
    els.privacyBadge.textContent = "Encryption unknown";
    els.privacyBadge.classList.remove("ok");
    els.privacyBadge.classList.add("warn");
    return;
  }
  const encrypted = Boolean(encryption.atRest);
  els.privacyBadge.textContent = encrypted ? "Encrypted at rest" : "Encryption incomplete";
  els.privacyBadge.classList.toggle("ok", encrypted);
  els.privacyBadge.classList.toggle("warn", !encrypted);
  const leftovers = Array.isArray(encryption.leftoverUnencryptedBackups)
    ? encryption.leftoverUnencryptedBackups.length
    : 0;
  els.privacyDetail.textContent =
    (encryption.algorithm || "AES-256-GCM") +
    " · key protected with " +
    (encryption.keyProtection || "Windows DPAPI CurrentUser") +
    (leftovers ? " · leftover unencrypted backup kept" : "");
}

async function refreshHealth() {
  try {
    const health = await api("/api/health");
    renderPrivacy(health.encryption);
    if (!health.ok) {
      els.statusText.textContent = health.embedding === false && health.model ? "Embedding unavailable" : "Ollama unavailable";
      showBanner(health.error || "Ollama is not ready.");
      return false;
    }
    if (health.modelName) state.chatModel = health.modelName;
    if (health.embeddingModel) state.embeddingModel = health.embeddingModel;
    els.statusText.textContent = "Ready · " + health.modelName + " · " + health.embeddingModel;
    els.modelPill.textContent = health.modelName + " · " + health.embeddingModel;
    showBanner("");
    return true;
  } catch (err) {
    els.statusText.textContent = "Server error";
    showBanner("Mnemos could not check Ollama. " + err.message);
    return false;
  }
}

async function loadMemories() {
  const path = state.showMemoryHistory ? "/api/memories?includeSuperseded=1" : "/api/memories";
  const data = await api(path);
  state.memories = data.memories || [];
  if (state.selectedMemoryId && !state.memories.some((item) => item.id === state.selectedMemoryId)) {
    state.selectedMemoryId = null;
  }
  renderMemories();
}

async function loadState() {
  const data = await api("/api/state");
  applyState(data);
  if (state.showMemoryHistory) {
    await loadMemories();
  }
}

async function selectConversation(id) {
  if (state.busy) return;
  const data = await api("/api/conversations/" + id + "/select", { method: "POST" });
  applyState(data);
}

async function newChat() {
  if (state.busy) return;
  const data = await api("/api/conversations", { method: "POST" });
  applyState(data);
  els.input.focus();
}

function selectMemory(id) {
  state.selectedMemoryId = id;
  renderMemories();
}

async function deleteMemory(id) {
  try {
    await api("/api/memories/" + encodeURIComponent(id), { method: "DELETE" });
    if (state.selectedMemoryId === id) state.selectedMemoryId = null;
    await loadMemories();
  } catch (err) {
    showBanner(err.message);
  }
}

async function restoreMemory(id) {
  try {
    await api("/api/memories/" + encodeURIComponent(id) + "/restore", { method: "POST" });
    state.showMemoryHistory = true;
    await loadMemories();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  }
}

async function toggleMemoryHistory() {
  state.showMemoryHistory = Boolean(els.showHistoryToggle && els.showHistoryToggle.checked);
  try {
    await loadMemories();
  } catch (err) {
    showBanner(err.message);
  }
}

function togglePinnedOnly() {
  state.showPinnedOnly = Boolean(els.pinnedOnlyToggle && els.pinnedOnlyToggle.checked);
  renderMemories();
}

async function toggleMemoryPin(id, pinned) {
  try {
    await api("/api/memories/" + encodeURIComponent(id) + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: Boolean(pinned) }),
    });
    await loadMemories();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  }
}

async function toggleChatPin(id, pinned) {
  try {
    const data = await api("/api/chats/" + encodeURIComponent(id) + "/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: Boolean(pinned) }),
    });
    if (data.conversations) state.conversations = data.conversations;
    renderConversations();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  }
}

async function searchChatsLive() {
  const query = String((els.chatSearchInput && els.chatSearchInput.value) || "").trim();
  state.chatSearchQuery = query;
  if (!query) {
    state.chatSearchResults = [];
    renderConversations();
    return;
  }
  try {
    const data = await api("/api/chats/search?q=" + encodeURIComponent(query));
    if (String(state.chatSearchQuery || "").trim() !== query) return;
    state.chatSearchResults = data.results || [];
    renderConversations();
  } catch (err) {
    showBanner(err.message);
  }
}

function onChatSearchInput() {
  if (state.chatSearchTimer) clearTimeout(state.chatSearchTimer);
  state.chatSearchTimer = setTimeout(() => {
    searchChatsLive().catch((err) => showBanner(err.message));
  }, 120);
}

async function summarizeActiveChat() {
  if (!state.activeConversationId || state.busy) return;
  if (els.summarizeChatBtn) els.summarizeChatBtn.disabled = true;
  try {
    const data = await api("/api/chats/" + encodeURIComponent(state.activeConversationId) + "/summarize", {
      method: "POST",
    });
    if (data.conversations) state.conversations = data.conversations;
    if (data.memories) state.memories = data.memories;
    render();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    if (els.summarizeChatBtn) els.summarizeChatBtn.disabled = false;
  }
}

async function saveMemory() {
  if (!state.selectedMemoryId) return;
  els.saveMemoryBtn.disabled = true;
  try {
    const data = await api("/api/memories/" + encodeURIComponent(state.selectedMemoryId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: els.editText.value,
        type: els.editType.value,
        tags: els.editTags.value,
        importance: els.editImportance.value,
      }),
    });
    await loadMemories();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    els.saveMemoryBtn.disabled = false;
  }
}

function setLibraryTab(tab) {
  state.libraryTab = tab === "documents" || tab === "evals" || tab === "graph" ? tab : "memories";
  render();
  if (state.libraryTab === "evals") {
    loadLatestEval().catch((err) => showBanner(err.message));
  }
  if (state.libraryTab === "graph") {
    loadGraph().catch((err) => showBanner(err.message));
  }
}

async function loadLatestEval() {
  const data = await api("/api/eval/latest");
  state.evalReport = data.report || null;
  state.evalRunning = Boolean(data.running);
  renderEvals();
}

async function runEval(mode) {
  if (state.evalRunning) return;
  state.evalRunning = true;
  state.libraryTab = "evals";
  render();
  showBanner("");
  try {
    const data = await api("/api/eval/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
      timeoutMs: mode === "full" ? 900000 : 300000,
    });
    state.evalReport = data.report || null;
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    state.evalRunning = false;
    renderEvals();
  }
}

async function selectDocument(id) {
  try {
    const data = await api("/api/documents/" + encodeURIComponent(id));
    state.selectedDocumentId = id;
    state.selectedDocument = data.document || null;
    state.libraryTab = "documents";
    render();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  }
}

async function deleteDocument(id) {
  try {
    const data = await api("/api/documents/" + encodeURIComponent(id), { method: "DELETE" });
    state.documents = data.documents || [];
    if (state.selectedDocumentId === id) {
      state.selectedDocumentId = null;
      state.selectedDocument = null;
    }
    renderDocuments();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  }
}

async function uploadDocument(event) {
  event.preventDefault();
  const file = els.documentFile.files && els.documentFile.files[0];
  if (!file || state.busy) return;
  state.busy = true;
  els.uploadDocumentBtn.disabled = true;
  try {
    const body = new FormData();
    body.append("file", file, file.name);
    const data = await api("/api/documents", { method: "POST", body });
    state.documents = data.documents || [];
    state.libraryTab = "documents";
    if (data.document) {
      state.selectedDocumentId = data.document.id;
      state.selectedDocument = data.document;
    }
    els.documentFile.value = "";
    render();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    state.busy = false;
    els.uploadDocumentBtn.disabled = false;
  }
}

function attachedFile() {
  return (els.chatAttachFile.files && els.chatAttachFile.files[0]) || state.attachedFile || null;
}

function clearAttachedFile() {
  state.attachedFile = null;
  els.chatAttachFile.value = "";
  renderAttachStatus();
}

function setComposerBusy(busy, streaming) {
  state.busy = busy;
  state.streaming = Boolean(streaming);
  els.sendBtn.disabled = busy;
  els.input.disabled = busy;
  els.chatAttachFile.disabled = busy;
  if (els.stopBtn) {
    els.stopBtn.classList.toggle("hidden", !streaming);
    els.stopBtn.disabled = !streaming;
  }
}

function memoryNotice(data) {
  const saved = Array.isArray(data && (data.memories_saved || data.addedMemories))
    ? data.memories_saved || data.addedMemories
    : [];
  const merged = Array.isArray(data && data.memories_merged) ? data.memories_merged : [];
  const superseded = Array.isArray(data && data.memories_superseded) ? data.memories_superseded : [];
  const parts = [];
  if (saved.length) {
    parts.push(saved.length === 1 ? "Saved 1 memory." : "Saved " + String(saved.length) + " memories.");
  }
  if (superseded.length) {
    parts.push(
      superseded.length === 1 ? "Updated 1 older memory." : "Updated " + String(superseded.length) + " older memories."
    );
  }
  if (merged.length) {
    parts.push(merged.length === 1 ? "Reinforced 1 memory." : "Reinforced " + String(merged.length) + " memories.");
  }
  return parts.join(" ");
}

function parseSseBuffer(buffer) {
  const events = [];
  const parts = buffer.split(/\n\n/);
  const rest = parts.pop();
  for (const part of parts) {
    let eventName = "message";
    const dataLines = [];
    for (const rawLine of part.split(/\n/)) {
      const line = rawLine.replace(/\r$/, "");
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length) events.push({ event: eventName, data: dataLines.join("\n") });
  }
  return { events, rest: rest || "" };
}

function updateStreamingAssistant(patch) {
  const messages = state.messages.slice();
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return;
  messages[messages.length - 1] = Object.assign({}, last, patch);
  state.messages = messages;
  renderMessages();
}

async function sendChatFallback(message, file) {
  if (file) {
    const body = new FormData();
    if (state.activeConversationId) body.append("conversationId", state.activeConversationId);
    body.append("message", message);
    body.append("file", file, file.name);
    return api("/api/chat", { method: "POST", body, timeoutMs: 240000 });
  }
  return api("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    timeoutMs: 180000,
    body: JSON.stringify({
      conversationId: state.activeConversationId,
      message,
    }),
  });
}

async function readChatStream(response, handlers) {
  if (!response.body || typeof response.body.getReader !== "function") {
    throw new Error("This browser cannot read a streaming chat reply.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.rest;
    for (const item of parsed.events) {
      let payload = {};
      try {
        payload = item.data ? JSON.parse(item.data) : {};
      } catch (err) {
        payload = { error: item.data };
      }
      if (item.event === "recall" && handlers.onRecall) handlers.onRecall(payload);
      else if (item.event === "token" && handlers.onToken) handlers.onToken(payload);
      else if (item.event === "done" && handlers.onDone) handlers.onDone(payload);
      else if (item.event === "error") {
        const error = new Error(payload.error || "Streaming chat failed.");
        error.data = payload;
        throw error;
      }
    }
  }
}

async function sendMessage(event) {
  event.preventDefault();
  const message = els.input.value.trim();
  const file = attachedFile();
  if ((!message && !file) || state.busy) return;
  setComposerBusy(true, true);
  showBanner("");
  const preview = file
    ? "Attached " + file.name + (message ? "\n" + message : "\nPlease read the attached document fully, then summarize it.")
    : message;
  state.messages = state.messages.concat([
    { role: "user", content: preview },
    {
      role: "assistant",
      content: file ? "Reading the full document…" : "Thinking…",
      streaming: true,
      streamStatus: "Generating...",
    },
  ]);
  renderMessages();
  els.input.value = "";
  const controller = new AbortController();
  state.streamAbort = controller;
  let sawRecall = false;
  let assembled = "";
  try {
    let response;
    if (file) {
      const body = new FormData();
      if (state.activeConversationId) body.append("conversationId", state.activeConversationId);
      body.append("message", message);
      body.append("file", file, file.name);
      response = await fetch("/api/chat/stream", { method: "POST", body, signal: controller.signal });
    } else {
      response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          conversationId: state.activeConversationId,
          message,
        }),
      });
    }
    const contentType = String(response.headers.get("content-type") || "");
    if (!response.ok || !contentType.includes("text/event-stream")) {
      const data = await response.json().catch(() => ({}));
      const streamError = new Error(data.error || "Streaming chat is unavailable.");
      streamError.status = response.status;
      streamError.fallback = !sawRecall;
      throw streamError;
    }
    let donePayload = null;
    await readChatStream(response, {
      onRecall(payload) {
        sawRecall = true;
        if (payload.conversationId) state.activeConversationId = payload.conversationId;
        updateStreamingAssistant({
          content: "",
          streaming: true,
          streamStatus: "Generating...",
          usedMemories: payload.usedMemories || [],
          usedCitations: payload.usedCitations || [],
          ranking: payload.ranking || null,
          memoriesUsed: (payload.usedMemories || []).map((item) => item.id),
        });
        els.statusText.textContent = "Generating...";
      },
      onToken(payload) {
        assembled += payload && payload.delta ? String(payload.delta) : "";
        updateStreamingAssistant({
          content: assembled,
          streaming: true,
          streamStatus: "Generating...",
        });
      },
      onDone(payload) {
        donePayload = payload;
      },
    });
    if (!donePayload) {
      throw new Error("The streaming reply ended before it finished.");
    }
    clearAttachedFile();
    if (donePayload.documents) state.documents = donePayload.documents;
    if (donePayload.document) {
      state.libraryTab = "documents";
      state.selectedDocumentId = donePayload.document.id;
      state.selectedDocument = donePayload.document;
    }
    await loadState();
    if (state.showMemoryHistory) await loadMemories();
    const notice = memoryNotice(donePayload);
    if (notice) showBanner(notice);
    els.statusText.textContent = "Ready · " + modelReadout();
  } catch (err) {
    if (err && (err.name === "AbortError" || controller.signal.aborted)) {
      updateStreamingAssistant({
        content: assembled || "",
        streaming: false,
        stopped: true,
        streamStatus: "Stopped",
      });
      await loadMemories().catch(() => undefined);
      els.statusText.textContent = "Stopped";
    } else if (!sawRecall) {
      try {
        const data = await sendChatFallback(message, file);
        clearAttachedFile();
        if (data.documents) state.documents = data.documents;
        if (data.document) {
          state.libraryTab = "documents";
          state.selectedDocumentId = data.document.id;
          state.selectedDocument = data.document;
        }
        await loadState();
        els.statusText.textContent = "Ready · " + modelReadout();
      } catch (fallbackErr) {
        await loadState().catch(() => undefined);
        showBanner(fallbackErr.message || err.message);
        els.statusText.textContent = "Error";
      }
    } else {
      await loadState().catch(() => undefined);
      showBanner(err.message);
      els.statusText.textContent = "Error";
    }
  } finally {
    state.streamAbort = null;
    setComposerBusy(false, false);
    els.input.focus();
  }
}

function stopStreaming() {
  if (state.streamAbort) state.streamAbort.abort();
}

async function exportJson() {
  els.exportBtn.disabled = true;
  try {
    const response = await fetch("/api/export");
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Export failed");
    }
    const blob = await response.blob();
    const disposition = response.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : "mnemos-export.json";
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    els.exportBtn.disabled = false;
  }
}

function setImportReplaceConfirmVisible(visible) {
  if (!els.importReplaceConfirm) return;
  els.importReplaceConfirm.classList.toggle("hidden", !visible);
  if (!visible) {
    if (els.importReplaceConfirmInput) els.importReplaceConfirmInput.value = "";
    if (els.importReplaceConfirmBtn) els.importReplaceConfirmBtn.disabled = true;
  } else if (els.importReplaceConfirmInput) {
    els.importReplaceConfirmInput.focus();
  }
}

function importSummaryText(result) {
  const imported = (result && result.imported) || {};
  const skipped = (result && result.skipped) || {};
  return (
    "Imported " +
    String(imported.memories || 0) +
    " memories, " +
    String(imported.chats || 0) +
    " chats, " +
    String(imported.documents || 0) +
    " documents, and " +
    String(imported.chunks || 0) +
    " chunks. Skipped " +
    String(skipped.memories || 0) +
    " memory, " +
    String(skipped.chats || 0) +
    " chat, " +
    String(skipped.documents || 0) +
    " document, and " +
    String(skipped.chunks || 0) +
    " chunk ID collisions."
  );
}

async function readImportFile() {
  const file = els.importFile && els.importFile.files && els.importFile.files[0];
  if (!file) {
    throw new Error("Choose a Mnemos JSON export to import.");
  }
  const text = await file.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (err) {
    throw new Error("The selected file is not valid JSON.");
  }
  return payload;
}

async function postImport(payload, mode, confirm) {
  const body = Object.assign({}, payload, { mode: mode || "merge" });
  if (confirm) body.confirm = confirm;
  return api("/api/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    timeoutMs: 300000,
  });
}

async function finishImport(result) {
  setImportReplaceConfirmVisible(false);
  state.pendingImport = null;
  if (els.importFile) els.importFile.value = "";
  await loadState();
  if (state.showMemoryHistory) await loadMemories();
  if (els.importSummary) els.importSummary.textContent = importSummaryText(result);
  showBanner("");
}

async function importJson() {
  if (els.importBtn) els.importBtn.disabled = true;
  try {
    const payload = await readImportFile();
    const mode = els.importModeSelect && els.importModeSelect.value === "replace" ? "replace" : "merge";
    if (mode === "replace") {
      state.pendingImport = payload;
      setImportReplaceConfirmVisible(true);
      return;
    }
    const result = await postImport(payload, "merge");
    await finishImport(result);
  } catch (err) {
    showBanner(err.message);
  } finally {
    if (els.importBtn) els.importBtn.disabled = false;
  }
}

async function confirmReplaceImport() {
  if (!els.importReplaceConfirmInput || els.importReplaceConfirmInput.value.trim() !== "REPLACE") {
    showBanner("Type REPLACE to confirm replacing current data.");
    return;
  }
  if (els.importReplaceConfirmBtn) els.importReplaceConfirmBtn.disabled = true;
  try {
    const payload = state.pendingImport || (await readImportFile());
    const result = await postImport(payload, "replace", "REPLACE");
    await finishImport(result);
  } catch (err) {
    showBanner(err.message);
    if (els.importReplaceConfirmBtn) {
      els.importReplaceConfirmBtn.disabled = els.importReplaceConfirmInput.value.trim() !== "REPLACE";
    }
  }
}

function setWipeConfirmVisible(visible) {
  els.wipeConfirm.classList.toggle("hidden", !visible);
  if (!visible) {
    els.wipeConfirmInput.value = "";
    els.wipeConfirmBtn.disabled = true;
  } else {
    els.wipeConfirmInput.focus();
  }
}

async function wipeAllData() {
  if (els.wipeConfirmInput.value.trim() !== "WIPE") {
    showBanner("Type WIPE to confirm the full wipe.");
    return;
  }
  els.wipeConfirmBtn.disabled = true;
  try {
    await api("/api/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "WIPE" }),
    });
    setWipeConfirmVisible(false);
    state.selectedMemoryId = null;
    state.selectedDocumentId = null;
    state.selectedDocument = null;
    await loadState();
    showBanner("All memories, documents, and chats were wiped.");
  } catch (err) {
    showBanner(err.message);
    els.wipeConfirmBtn.disabled = els.wipeConfirmInput.value.trim() !== "WIPE";
  }
}

if (els.themeToggle) {
  els.themeToggle.addEventListener("click", toggleTheme);
}
if (els.settingsBtn) {
  els.settingsBtn.addEventListener("click", toggleSettings);
}
if (els.settingsCloseBtn) {
  els.settingsCloseBtn.addEventListener("click", () => setSettingsOpen(false));
}
if (els.settingsOverlay) {
  els.settingsOverlay.addEventListener("click", (event) => {
    if (event.target === els.settingsOverlay) setSettingsOpen(false);
  });
}
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isSettingsOpen()) {
    event.preventDefault();
    setSettingsOpen(false);
  }
});
applyTheme(readStoredTheme());

els.composer.addEventListener("submit", sendMessage);
if (els.stopBtn) {
  els.stopBtn.addEventListener("click", stopStreaming);
}
els.chatAttachFile.addEventListener("change", () => {
  state.attachedFile = (els.chatAttachFile.files && els.chatAttachFile.files[0]) || null;
  renderAttachStatus();
});
els.clearChatAttachBtn.addEventListener("click", clearAttachedFile);
els.newChatBtn.addEventListener("click", newChat);
if (els.chatSearchInput) {
  els.chatSearchInput.addEventListener("input", onChatSearchInput);
}
if (els.summarizeChatBtn) {
  els.summarizeChatBtn.addEventListener("click", summarizeActiveChat);
}
if (els.showHistoryToggle) {
  els.showHistoryToggle.addEventListener("change", toggleMemoryHistory);
}
if (els.pinnedOnlyToggle) {
  els.pinnedOnlyToggle.addEventListener("change", togglePinnedOnly);
}
els.memoriesTabBtn.addEventListener("click", () => setLibraryTab("memories"));
els.documentsTabBtn.addEventListener("click", () => setLibraryTab("documents"));
if (els.graphTabBtn) els.graphTabBtn.addEventListener("click", () => setLibraryTab("graph"));
els.evalsTabBtn.addEventListener("click", () => setLibraryTab("evals"));
if (els.expandGraphBtn) els.expandGraphBtn.addEventListener("click", () => setGraphModalOpen(true));
if (els.graphModalCloseBtn) els.graphModalCloseBtn.addEventListener("click", () => setGraphModalOpen(false));
if (els.graphOverlay) {
  els.graphOverlay.addEventListener("click", (event) => {
    if (event.target === els.graphOverlay) setGraphModalOpen(false);
  });
}
if (els.graphKindFilter) {
  els.graphKindFilter.addEventListener("change", () => setGraphKindFilter(els.graphKindFilter.value));
}
if (els.graphModalKindFilter) {
  els.graphModalKindFilter.addEventListener("change", () => setGraphKindFilter(els.graphModalKindFilter.value));
}
if (els.graphTextFilter) {
  els.graphTextFilter.addEventListener("input", () => setGraphTextFilter(els.graphTextFilter.value));
}
if (els.graphModalTextFilter) {
  els.graphModalTextFilter.addEventListener("input", () => setGraphTextFilter(els.graphModalTextFilter.value));
}
if (els.graphSupersededToggle) {
  els.graphSupersededToggle.addEventListener("change", () => setGraphSuperseded(els.graphSupersededToggle.checked));
}
if (els.graphModalSupersededToggle) {
  els.graphModalSupersededToggle.addEventListener("change", () =>
    setGraphSuperseded(els.graphModalSupersededToggle.checked)
  );
}
if (els.graphResetBtn) els.graphResetBtn.addEventListener("click", resetGraphLayout);
if (els.graphModalResetBtn) els.graphModalResetBtn.addEventListener("click", resetGraphLayout);
if (els.graphInspectBtn) els.graphInspectBtn.addEventListener("click", () => inspectSelectedGraphNode());
if (els.graphModalInspectBtn) els.graphModalInspectBtn.addEventListener("click", () => inspectSelectedGraphNode());
if (els.graphCloseInspectorBtn) {
  els.graphCloseInspectorBtn.addEventListener("click", () => selectGraphNode(null));
}
bindGraphCanvas(els.graphCanvas);
bindGraphCanvas(els.graphModalCanvas);
window.addEventListener("resize", () => {
  if (state.libraryTab === "graph" || state.graphModalOpen) drawGraph();
});
els.runRetrievalEvalBtn.addEventListener("click", () => runEval("retrieval-only"));
els.runFullEvalBtn.addEventListener("click", () => runEval("full"));
els.documentUpload.addEventListener("submit", uploadDocument);
els.closeDocumentBtn.addEventListener("click", () => {
  state.selectedDocumentId = null;
  state.selectedDocument = null;
  renderDocuments();
});
els.saveMemoryBtn.addEventListener("click", saveMemory);
els.exportBtn.addEventListener("click", exportJson);
if (els.importBtn) els.importBtn.addEventListener("click", importJson);
if (els.importReplaceCancelBtn) {
  els.importReplaceCancelBtn.addEventListener("click", () => {
    state.pendingImport = null;
    setImportReplaceConfirmVisible(false);
  });
}
if (els.importReplaceConfirmInput) {
  els.importReplaceConfirmInput.addEventListener("input", () => {
    els.importReplaceConfirmBtn.disabled = els.importReplaceConfirmInput.value.trim() !== "REPLACE";
  });
}
if (els.importReplaceConfirmBtn) els.importReplaceConfirmBtn.addEventListener("click", confirmReplaceImport);
if (els.refreshModelsBtn) els.refreshModelsBtn.addEventListener("click", refreshModels);
if (els.applyModelsBtn) els.applyModelsBtn.addEventListener("click", applyModels);
if (els.reembedBtn) els.reembedBtn.addEventListener("click", reembedAll);
if (els.embedModelSelect) els.embedModelSelect.addEventListener("change", updateEmbedSwitchWarning);
if (els.chatModelSelect) els.chatModelSelect.addEventListener("change", updateEmbedSwitchWarning);
els.wipeBtn.addEventListener("click", () => setWipeConfirmVisible(true));
els.wipeCancelBtn.addEventListener("click", () => setWipeConfirmVisible(false));
els.wipeConfirmInput.addEventListener("input", () => {
  els.wipeConfirmBtn.disabled = els.wipeConfirmInput.value.trim() !== "WIPE";
});
els.wipeConfirmBtn.addEventListener("click", wipeAllData);
els.closeEditorBtn.addEventListener("click", () => {
  state.selectedMemoryId = null;
  renderMemories();
});
els.input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    els.composer.requestSubmit();
  }
});

refreshHealth();
loadState()
  .then(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("theme") === "dark" || params.get("theme") === "light") {
      applyTheme(params.get("theme"));
    }
    if (params.get("tab") === "evals" || window.location.hash === "#evals") {
      setLibraryTab("evals");
    }
    if (params.get("tab") === "graph" || window.location.hash === "#graph") {
      if (params.get("superseded") === "1") state.graphShowSuperseded = true;
      setLibraryTab("graph");
    }
    const afterHistory =
      params.get("history") === "1"
        ? ((state.showMemoryHistory = true), loadMemories())
        : Promise.resolve();
    return afterHistory.then(() => {
      if (params.get("settings") === "1") {
        setSettingsOpen(true);
      }
      if (state.libraryTab === "graph") {
        return loadGraph().then(() => {
          const select = params.get("graphSelect");
          if (select === "first" && state.graph && state.graph.nodes && state.graph.nodes[0]) {
            selectGraphNode(state.graph.nodes[0].id);
          } else if (select) {
            selectGraphNode(select);
          }
          if (params.get("expand") === "1") setGraphModalOpen(true);
        });
      }
      return undefined;
    });
  })
  .catch((err) => showBanner(err.message));
setInterval(refreshHealth, 15000);
