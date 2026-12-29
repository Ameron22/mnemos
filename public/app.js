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
  busy: false,
  attachedFile: null,
  evalReport: null,
  evalRunning: false,
};

const els = {
  banner: document.getElementById("banner"),
  statusText: document.getElementById("statusText"),
  chatTitle: document.getElementById("chatTitle"),
  conversationList: document.getElementById("conversationList"),
  messages: document.getElementById("messages"),
  memoryList: document.getElementById("memoryList"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  sendBtn: document.getElementById("sendBtn"),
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
  wipeBtn: document.getElementById("wipeBtn"),
  wipeConfirm: document.getElementById("wipeConfirm"),
  wipeConfirmInput: document.getElementById("wipeConfirmInput"),
  wipeConfirmBtn: document.getElementById("wipeConfirmBtn"),
  wipeCancelBtn: document.getElementById("wipeCancelBtn"),
  memoriesTabBtn: document.getElementById("memoriesTabBtn"),
  documentsTabBtn: document.getElementById("documentsTabBtn"),
  evalsTabBtn: document.getElementById("evalsTabBtn"),
  memoriesPanel: document.getElementById("memoriesPanel"),
  documentsPanel: document.getElementById("documentsPanel"),
  evalsPanel: document.getElementById("evalsPanel"),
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

function formatWhen(value) {
  if (!value) return "never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function lifecycleLabel(memory) {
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

function renderConversations() {
  els.conversationList.innerHTML = "";
  for (const conversation of state.conversations) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = conversation.title || "New chat";
    if (conversation.id === state.activeConversationId) {
      button.classList.add("active");
    }
    button.addEventListener("click", () => selectConversation(conversation.id));
    item.appendChild(button);
    els.conversationList.appendChild(item);
  }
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
    body.textContent = message.content;
    bubble.appendChild(role);
    bubble.appendChild(body);
    if (message.role === "assistant" && message.content !== "Thinking…") {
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
  els.memoryList.innerHTML = "";
  if (!state.memories.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "Nothing remembered yet.";
    els.memoryList.appendChild(empty);
    renderEditor();
    return;
  }
  for (const memory of state.memories) {
    const item = document.createElement("li");
    item.className = "memory-item";
    if (memory.id === state.selectedMemoryId) item.classList.add("selected");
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
    const actions = document.createElement("div");
    actions.className = "memory-actions";
    const inspect = document.createElement("button");
    inspect.type = "button";
    inspect.className = "memory-inspect";
    inspect.textContent = "Inspect";
    inspect.addEventListener("click", () => selectMemory(memory.id));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "memory-delete";
    del.textContent = "Delete";
    del.addEventListener("click", () => deleteMemory(memory.id));
    actions.appendChild(inspect);
    actions.appendChild(del);
    item.appendChild(text);
    item.appendChild(meta);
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
  addField("embedding", embeddingLabel(memory));
  els.editText.value = memory.text || "";
  els.editType.value = memory.type || "factual";
  els.editTags.value = (memory.tags || []).join(", ");
  els.editImportance.value =
    memory.baseImportance != null ? String(memory.baseImportance) : memory.importance == null ? "" : String(memory.importance);
}

function renderLibraryTabs() {
  const tab = state.libraryTab === "documents" || state.libraryTab === "evals" ? state.libraryTab : "memories";
  els.memoriesTabBtn.classList.toggle("active", tab === "memories");
  els.documentsTabBtn.classList.toggle("active", tab === "documents");
  els.evalsTabBtn.classList.toggle("active", tab === "evals");
  els.memoriesTabBtn.setAttribute("aria-selected", tab === "memories" ? "true" : "false");
  els.documentsTabBtn.setAttribute("aria-selected", tab === "documents" ? "true" : "false");
  els.evalsTabBtn.setAttribute("aria-selected", tab === "evals" ? "true" : "false");
  els.memoriesPanel.classList.toggle("hidden", tab !== "memories");
  els.documentsPanel.classList.toggle("hidden", tab !== "documents");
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
  renderMessages();
  renderLibraryTabs();
  renderMemories();
  renderDocuments();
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
  render();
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

async function loadState() {
  const data = await api("/api/state");
  applyState(data);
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
    const data = await api("/api/memories/" + encodeURIComponent(id), { method: "DELETE" });
    state.memories = data.memories || [];
    if (state.selectedMemoryId === id) state.selectedMemoryId = null;
    renderMemories();
  } catch (err) {
    showBanner(err.message);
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
    state.memories = data.memories || [];
    renderMemories();
    showBanner("");
  } catch (err) {
    showBanner(err.message);
  } finally {
    els.saveMemoryBtn.disabled = false;
  }
}

function setLibraryTab(tab) {
  state.libraryTab = tab === "documents" || tab === "evals" ? tab : "memories";
  render();
  if (state.libraryTab === "evals") {
    loadLatestEval().catch((err) => showBanner(err.message));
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

async function sendMessage(event) {
  event.preventDefault();
  const message = els.input.value.trim();
  const file = attachedFile();
  if ((!message && !file) || state.busy) return;
  state.busy = true;
  els.sendBtn.disabled = true;
  els.input.disabled = true;
  els.chatAttachFile.disabled = true;
  showBanner("");
  const preview = file
    ? "Attached " + file.name + (message ? "\n" + message : "\nPlease read the attached document fully, then summarize it.")
    : message;
  state.messages = state.messages.concat([
    { role: "user", content: preview },
    {
      role: "assistant",
      content: file ? "Reading the full document…" : "Thinking…",
    },
  ]);
  renderMessages();
  els.input.value = "";
  try {
    let data;
    if (file) {
      const body = new FormData();
      if (state.activeConversationId) body.append("conversationId", state.activeConversationId);
      body.append("message", message);
      body.append("file", file, file.name);
      data = await api("/api/chat", { method: "POST", body, timeoutMs: 240000 });
    } else {
      data = await api("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        timeoutMs: 180000,
        body: JSON.stringify({
          conversationId: state.activeConversationId,
          message,
        }),
      });
    }
    clearAttachedFile();
    if (data.documents) state.documents = data.documents;
    if (data.document) {
      state.libraryTab = "documents";
      state.selectedDocumentId = data.document.id;
      state.selectedDocument = data.document;
    }
    await loadState();
    if (data.assistantMessage) {
      els.statusText.textContent = "Ready · qwen2.5:7b · nomic-embed-text";
    }
  } catch (err) {
    await loadState().catch(() => undefined);
    showBanner(err.message);
    els.statusText.textContent = "Error";
  } finally {
    state.busy = false;
    els.sendBtn.disabled = false;
    els.input.disabled = false;
    els.chatAttachFile.disabled = false;
    els.input.focus();
  }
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
applyTheme(readStoredTheme());

els.composer.addEventListener("submit", sendMessage);
els.chatAttachFile.addEventListener("change", () => {
  state.attachedFile = (els.chatAttachFile.files && els.chatAttachFile.files[0]) || null;
  renderAttachStatus();
});
els.clearChatAttachBtn.addEventListener("click", clearAttachedFile);
els.newChatBtn.addEventListener("click", newChat);
els.memoriesTabBtn.addEventListener("click", () => setLibraryTab("memories"));
els.documentsTabBtn.addEventListener("click", () => setLibraryTab("documents"));
els.evalsTabBtn.addEventListener("click", () => setLibraryTab("evals"));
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
    if (params.get("tab") === "evals" || window.location.hash === "#evals") {
      setLibraryTab("evals");
    }
  })
  .catch((err) => showBanner(err.message));
setInterval(refreshHealth, 15000);
