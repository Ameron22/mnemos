"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const zlib = require("node:zlib");
const { extractDocumentText, splitDocumentForRead } = require("../document-parse");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_MD = "MNEMOS_ATTACH_SECRET_MARKDOWN_IVORY_LANTERN";
const SECRET_TXT = "MNEMOS_ATTACH_SECRET_TEXT_COPPER_HARBOR";
const SECRET_PDF = "MNEMOS_ATTACH_SECRET_PDF_SILVER_ORCHARD";
const SECRET_LONG = "MNEMOS_ATTACH_SECRET_LONG_JUNIPER_VAULT";
const START_MARK = "ALPHA_START_MARKER_ORCHID";
const MID_MARK = "BRAVO_MID_MARKER_CEDAR";
const END_MARK = "CHARLIE_END_MARKER_MAPLE";

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on("error", reject);
  });
}

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  assert.notEqual(path.resolve(dir), path.resolve(LIVE_DATA));
  return dir;
}

function pdfEscape(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildPdf(pages) {
  const objects = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pages.map((_, index) => 3 + index * 2 + " 0 R").join(" ");
  objects.push("<< /Type /Pages /Kids [" + kids + "] /Count " + pages.length + " >>");
  pages.forEach((pageText, index) => {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents " +
        contentId +
        " 0 R /Resources << /Font << /F1 " +
        (3 + pages.length * 2) +
        " 0 R >> >> >>"
    );
    const stream = "BT /F1 12 Tf 72 720 Td (" + pdfEscape(pageText) + ") Tj ET";
    const raw = Buffer.from(stream, "latin1");
    const payload = zlib.deflateSync(raw);
    objects.push("<< /Length " + payload.length + " /Filter /FlateDecode >>\nstream\n" + payload.toString("latin1") + "\nendstream");
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += index + 1 + " 0 obj\n" + object + "\nendobj\n";
  });
  const xrefStart = Buffer.byteLength(body, "latin1");
  body += "xref\n0 " + (objects.length + 1) + "\n";
  body += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i += 1) {
    body += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  body += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xrefStart + "\n%%EOF\n";
  return Buffer.from(body, "latin1");
}

function startServer(dataDir, port, extraEnv) {
  assert.notEqual(path.resolve(dataDir), path.resolve(LIVE_DATA));
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      MNEMOS_DATA_DIR: dataDir,
      MNEMOS_PORT: String(port),
      ...(extraEnv || {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString("utf8");
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Server did not start.\n" + output));
    }, 30000);
    const check = () => {
      if (output.includes("Mnemos is running at")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", check);
    child.stderr.on("data", check);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("Server exited with " + code + ".\n" + output));
    });
  });
  return ready.then(() => child);
}

async function stopServer(child) {
  if (!child || child.killed) return;
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 4000);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function jsonFetch(port, pathname, options) {
  const response = await fetch("http://127.0.0.1:" + port + pathname, options);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (err) {
    json = { raw: text };
  }
  return { response, json, text };
}

async function attachInChat(port, filename, buffer, message) {
  return jsonFetch(port, "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: message == null ? "" : message,
      filename,
      contentBase64: Buffer.from(buffer).toString("base64"),
    }),
  });
}

describe("Mnemos chat attach extraction", () => {
  it("extracts full markdown, text, and PDF text before chunking", () => {
    const markdown =
      "# Harbor notes\n\n" + SECRET_MD + " keeps the spare compass in locker 17.\n";
    const extractedMd = extractDocumentText("harbor-notes.md", Buffer.from(markdown, "utf8"));
    assert.equal(extractedMd.filename, "harbor-notes.md");
    assert.ok(extractedMd.text.includes(SECRET_MD));
    assert.ok(extractedMd.text.includes("locker 17"));
    assert.equal(extractedMd.chunks, undefined);

    const extractedTxt = extractDocumentText(
      "copper-notes.txt",
      Buffer.from(SECRET_TXT + " is stored beside the copper lamp.", "utf8")
    );
    assert.ok(extractedTxt.text.includes(SECRET_TXT));

    const pdf = buildPdf(["The orchard ledger records " + SECRET_PDF + " on the silver shelf."]);
    const extractedPdf = extractDocumentText("orchard.pdf", pdf);
    assert.match(extractedPdf.text, new RegExp(SECRET_PDF));
    assert.match(extractedPdf.text, /Page 1/);
  });

  it("splits oversized text into sequential sections that cover the whole document", () => {
    const text =
      START_MARK +
      " " +
      "opening notes ".repeat(20) +
      MID_MARK +
      " " +
      "middle notes ".repeat(20) +
      END_MARK +
      " closing notes.";
    const sections = splitDocumentForRead(text, 80);
    assert.ok(sections.length > 1);
    assert.equal(sections.join(""), text);
    const joined = sections.join("");
    assert.ok(joined.includes(START_MARK));
    assert.ok(joined.includes(MID_MARK));
    assert.ok(joined.includes(END_MARK));
    assert.equal(sections.reduce((sum, part) => sum + part.length, 0), text.length);
  });
});

describe("Mnemos chat attach ingestion", { timeout: 360000 }, () => {
  let dataDir;
  let port;
  let child;
  let markdownId;

  before(async () => {
    dataDir = makeTempDir("mnemos-chat-attach-");
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("reads the full attached document in chat and stores chunks only after that read", async () => {
    const filename = "ivory-notes.md";
    const markdown =
      "# Ivory notes\n\n" + SECRET_MD + " stores the spare compass in locker 17 at the north hut.\n";
    const before = await jsonFetch(port, "/api/documents");
    assert.equal(before.json.documents.length, 0);

    let finished = false;
    const attachPromise = attachInChat(
      port,
      filename,
      Buffer.from(markdown, "utf8"),
      "Where is the spare compass?"
    ).then((result) => {
      finished = true;
      return result;
    });

    let sawPendingWithoutStore = false;
    const started = Date.now();
    while (!finished && Date.now() - started < 180000) {
      const state = await jsonFetch(port, "/api/state");
      const listed = await jsonFetch(port, "/api/documents");
      const stored = (listed.json.documents || []).some((item) => item.filename === filename);
      if (state.json.pendingDocumentRead && state.json.pendingDocumentRead.filename === filename && !stored) {
        sawPendingWithoutStore = true;
        assert.equal(state.json.pendingDocumentRead.stored, false);
        assert.ok(state.json.pendingDocumentRead.characters > 0);
      }
      if (stored && !finished) {
        assert.fail("chunks were stored before the chat finished reading the document");
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    const chat = await attachPromise;
    assert.equal(chat.response.status, 200, chat.text);
    assert.equal(sawPendingWithoutStore, true);
    assert.ok(chat.json.documentRead);
    assert.equal(chat.json.documentRead.filename, filename);
    assert.equal(chat.json.documentRead.storedAfterRead, true);
    assert.ok(chat.json.documentRead.characters > 0);
    assert.ok(chat.json.documentRead.chunkCount >= 1);
    assert.match(chat.json.assistantMessage.content, /I read the full document ivory-notes\.md/i);
    assert.equal(chat.json.assistantMessage.documentRead.storedAfterRead, true);
    markdownId = chat.json.document.id;

    const listed = await jsonFetch(port, "/api/documents");
    assert.equal(listed.json.documents.length, 1);
    assert.equal(listed.json.documents[0].filename, filename);
    const inspected = await jsonFetch(port, "/api/documents/" + markdownId);
    assert.ok(inspected.json.document.chunks[0].text.includes(SECRET_MD));
  });

  it("attaches markdown, text, and PDF documents, including an empty message", async () => {
    const text = await attachInChat(
      port,
      "copper-notes.txt",
      Buffer.from(SECRET_TXT + " is the backup phrase for the copper harbor cache.", "utf8"),
      ""
    );
    assert.equal(text.response.status, 200, text.text);
    assert.equal(text.json.document.filename, "copper-notes.txt");
    assert.match(text.json.assistantMessage.content, /I read the full document copper-notes\.txt/i);

    const pdf = await attachInChat(
      port,
      "orchard-notes.pdf",
      buildPdf(["The field book records " + SECRET_PDF + " beside the silver lamp."]),
      "What does the field book record?"
    );
    assert.equal(pdf.response.status, 200, pdf.text);
    assert.equal(pdf.json.document.filename, "orchard-notes.pdf");
    assert.ok(pdf.json.document.chunks[0].pageLabel === "Page 1" || pdf.json.document.chunkCount >= 1);
    assert.match(pdf.json.assistantMessage.content, /I read the full document orchard-notes\.pdf/i);

    const listed = await jsonFetch(port, "/api/documents");
    assert.equal(listed.json.documents.length, 3);
  });

  it("still retrieves cited chunks for later questions after chat attach storage", async () => {
    const chat = await jsonFetch(port, "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What does " + SECRET_MD + " say about the spare compass?",
      }),
    });
    assert.equal(chat.response.status, 200, chat.text);
    assert.ok(Array.isArray(chat.json.usedCitations));
    assert.ok(chat.json.usedCitations.length >= 1);
    const citation = chat.json.usedCitations.find((item) => item.filename === "ivory-notes.md");
    assert.ok(citation, "expected a citation for ivory-notes.md");
    assert.ok(citation.similarity >= 0.52);
    assert.ok(citation.snippet.length > 0);
  });
});

describe("Mnemos oversized chat attach", { timeout: 360000 }, () => {
  let dataDir;
  let port;
  let child;

  before(async () => {
    dataDir = makeTempDir("mnemos-chat-attach-long-");
    port = await freePort();
    child = await startServer(dataDir, port, { MNEMOS_DOCUMENT_READ_CHARS: "180" });
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("reads an oversized document in sequential sections covering the whole text", async () => {
    const body =
      START_MARK +
      " opens the vault notes. " +
      "Filler sentence about lantern oil and rope. ".repeat(8) +
      MID_MARK +
      " marks the middle with " +
      SECRET_LONG +
      ". " +
      "More filler about tide charts and brass keys. ".repeat(8) +
      END_MARK +
      " closes the vault notes.";
    const extracted = extractDocumentText("juniper-notes.txt", Buffer.from(body, "utf8"));
    const sections = splitDocumentForRead(extracted.text, 180);
    assert.ok(sections.length > 1);
    assert.equal(sections.join(""), extracted.text);

    const chat = await attachInChat(
      port,
      "juniper-notes.txt",
      Buffer.from(body, "utf8"),
      "Name the opening, middle, and closing markers."
    );
    assert.equal(chat.response.status, 200, chat.text);
    assert.ok(chat.json.documentRead.sections > 1);
    assert.equal(chat.json.documentRead.coveredChars, chat.json.documentRead.characters);
    assert.equal(chat.json.documentRead.storedAfterRead, true);
    assert.match(chat.json.assistantMessage.content, /I read the full document juniper-notes\.txt/i);
    assert.match(chat.json.assistantMessage.content, /section/i);

    const listed = await jsonFetch(port, "/api/documents");
    assert.equal(listed.json.documents.length, 1);
    const inspected = await jsonFetch(port, "/api/documents/" + listed.json.documents[0].id);
    const storedText = inspected.json.document.chunks.map((chunk) => chunk.text).join(" ");
    assert.ok(storedText.includes(START_MARK));
    assert.ok(storedText.includes(MID_MARK) || storedText.includes(SECRET_LONG));
    assert.ok(storedText.includes(END_MARK));
  });
});
