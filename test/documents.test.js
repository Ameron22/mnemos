"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const zlib = require("node:zlib");
const { DatabaseSync } = require("node:sqlite");
const { parseDocument } = require("../document-parse");
const { extractPdfText } = require("../pdf-text");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");
const SECRET_MD = "MNEMOS_DOC_SECRET_MARKDOWN_ZEPHYR_LANTERN";
const SECRET_TXT = "MNEMOS_DOC_SECRET_TEXT_COBALT_RIVER";
const SECRET_PDF = "MNEMOS_DOC_SECRET_PDF_AMBER_FIELD";
const SECRET_HEADING = "Zephyr Calibration Notes";
const WIPE_SECRET = "MNEMOS_DOC_WIPE_SECRET_MAPLE_STONE";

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

function fileContains(filePath, needle) {
  if (!fs.existsSync(filePath)) return false;
  return fs.readFileSync(filePath).includes(Buffer.from(needle, "utf8"));
}

function assertNoPlaintext(dataDir, needles) {
  const files = ["mnemos.db", "mnemos.db-wal", "mnemos.db-shm", "store.json"];
  for (const name of files) {
    const filePath = path.join(dataDir, name);
    for (const needle of needles) {
      assert.equal(fileContains(filePath, needle), false, name + " still contains plaintext " + needle);
    }
  }
}

function pdfEscape(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function buildPdf(pages, options) {
  const compress = Boolean(options && options.compress);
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
    const stream = pageText
      ? "BT /F1 12 Tf 72 720 Td (" + pdfEscape(pageText) + ") Tj ET"
      : "BT /F1 12 Tf 72 720 Td ET";
    const raw = Buffer.from(stream, "latin1");
    const payload = compress ? zlib.deflateSync(raw) : raw;
    const filter = compress ? " /Filter /FlateDecode" : "";
    objects.push("<< /Length " + payload.length + filter + " >>\nstream\n" + payload.toString("latin1") + "\nendstream");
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

function startServer(dataDir, port) {
  assert.notEqual(path.resolve(dataDir), path.resolve(LIVE_DATA));
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      MNEMOS_DATA_DIR: dataDir,
      MNEMOS_PORT: String(port),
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

async function uploadDocument(port, filename, buffer) {
  return jsonFetch(port, "/api/documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename,
      contentBase64: Buffer.from(buffer).toString("base64"),
    }),
  });
}

describe("Mnemos document parsing", () => {
  it("chunks markdown headings and overlapping text", () => {
    const markdown =
      "# " +
      SECRET_HEADING +
      "\n\n" +
      SECRET_MD +
      " uses cobalt lantern calibration for the night survey.\n\n" +
      "## Field notes\n\n" +
      "The second section stores the spare compass in the cedar box. " +
      "A".repeat(900);
    const parsed = parseDocument("zephyr-notes.md", Buffer.from(markdown, "utf8"));
    assert.equal(parsed.filename, "zephyr-notes.md");
    assert.ok(parsed.chunks.length >= 2);
    assert.equal(parsed.chunks[0].heading, SECRET_HEADING);
    assert.ok(parsed.chunks.some((chunk) => chunk.heading === "Field notes"));
    assert.ok(parsed.chunks.some((chunk) => chunk.text.includes(SECRET_MD)));
  });

  it("reads text PDFs, including compressed streams, and labels pages", () => {
    const pdf = buildPdf(["Page one holds " + SECRET_PDF, "Page two keeps the spare map."], { compress: true });
    const text = extractPdfText(pdf);
    assert.match(text, new RegExp(SECRET_PDF));
    const parsed = parseDocument("survey.pdf", pdf);
    assert.ok(parsed.chunks.length >= 1);
    assert.equal(parsed.chunks[0].pageLabel, "Page 1");
    assert.ok(parsed.chunks.some((chunk) => chunk.pageLabel === "Page 2"));
  });

  it("rejects empty, unreadable, and scanned documents with clear errors", () => {
    assert.throws(() => parseDocument("empty.txt", Buffer.alloc(0)), /empty/i);
    assert.throws(() => parseDocument("notes.docx", Buffer.from("nope")), /Only \.md, \.txt, and \.pdf/);
    assert.throws(() => parseDocument("broken.pdf", Buffer.from("not a pdf")), /not a readable PDF/);
    const scanned = buildPdf([""]);
    assert.throws(() => parseDocument("scan.pdf", scanned), /scanned or has no extractable text/);
  });
});

describe("Mnemos document ingestion", { timeout: 180000 }, () => {
  let dataDir;
  let port;
  let child;
  let markdownId;
  let textId;
  let pdfId;

  before(async () => {
    dataDir = makeTempDir("mnemos-documents-");
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("ingests markdown, text, and PDF notes into encrypted chunks", async () => {
    const markdown = await uploadDocument(
      port,
      "zephyr-notes.md",
      Buffer.from(
        "# " +
          SECRET_HEADING +
          "\n\n" +
          SECRET_MD +
          " uses cobalt lantern calibration for the night survey.\n",
        "utf8"
      )
    );
    assert.equal(markdown.response.status, 200, markdown.text);
    assert.equal(markdown.json.document.filename, "zephyr-notes.md");
    assert.ok(markdown.json.document.chunkCount >= 1);
    assert.equal(markdown.json.document.chunks[0].heading, SECRET_HEADING);
    markdownId = markdown.json.document.id;

    const text = await uploadDocument(
      port,
      "river-notes.txt",
      Buffer.from(SECRET_TXT + " is the backup phrase for the river cache.", "utf8")
    );
    assert.equal(text.response.status, 200, text.text);
    textId = text.json.document.id;

    const pdf = await uploadDocument(
      port,
      "amber-notes.pdf",
      buildPdf(["The field book records " + SECRET_PDF + " beside the amber lamp."])
    );
    assert.equal(pdf.response.status, 200, pdf.text);
    pdfId = pdf.json.document.id;
    assert.equal(pdf.json.document.chunks[0].pageLabel, "Page 1");

    const listed = await jsonFetch(port, "/api/documents");
    assert.equal(listed.response.status, 200);
    assert.equal(listed.json.documents.length, 3);

    const inspected = await jsonFetch(port, "/api/documents/" + markdownId);
    assert.equal(inspected.response.status, 200);
    assert.ok(inspected.json.document.chunks[0].text.includes(SECRET_MD));
    assert.equal(inspected.json.document.chunks[0].vector, undefined);

    const health = await jsonFetch(port, "/api/health");
    assert.equal(health.json.encryption.atRest, true);
    assert.equal(health.json.encryption.documents.atRest, true);
  });

  it("keeps document plaintext out of raw mnemos.db", () => {
    assertNoPlaintext(dataDir, [SECRET_MD, SECRET_TXT, SECRET_PDF, SECRET_HEADING, "zephyr-notes.md"]);
    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const doc = db.prepare("SELECT filename FROM documents LIMIT 1").get();
    const chunk = db.prepare("SELECT heading, page_label, text, embedding FROM document_chunks LIMIT 1").get();
    db.close();
    assert.match(String(doc.filename), /^enc:v1:/);
    assert.match(String(chunk.text), /^enc:v1:/);
    assert.equal(Buffer.from(chunk.embedding).subarray(0, 8).toString("utf8"), "MNEMGCM1");
  });

  it("retrieves cited document snippets for a grounded question", async () => {
    const chat = await jsonFetch(port, "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What calibration does " + SECRET_MD + " use for the night survey?",
      }),
    });
    assert.equal(chat.response.status, 200, chat.text);
    assert.ok(Array.isArray(chat.json.usedCitations));
    assert.ok(chat.json.usedCitations.length >= 1);
    const citation = chat.json.usedCitations.find((item) => item.filename === "zephyr-notes.md");
    assert.ok(citation, "expected a citation for zephyr-notes.md");
    assert.equal(citation.heading, SECRET_HEADING);
    assert.ok(citation.similarity >= 0.52);
    assert.ok(citation.snippet.includes(SECRET_MD) || citation.snippet.length > 0);
    assert.ok(chat.json.assistantMessage.usedCitations.length >= 1);

    const unrelated = await jsonFetch(port, "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What is the capital of France?",
      }),
    });
    assert.equal(unrelated.response.status, 200, unrelated.text);
    const leaked = (unrelated.json.usedCitations || []).some((item) =>
      [SECRET_MD, SECRET_TXT, SECRET_PDF].some((secret) => String(item.snippet || "").includes(secret))
    );
    assert.equal(leaked, false);
  });

  it("exports decrypted documents without raw vectors and without ciphertext", async () => {
    const exported = await jsonFetch(port, "/api/export");
    assert.equal(exported.response.status, 200);
    assert.equal(exported.json.documents.length, 3);
    const markdown = exported.json.documents.find((item) => item.filename === "zephyr-notes.md");
    assert.ok(markdown);
    assert.ok(markdown.chunks[0].text.includes(SECRET_MD));
    assert.equal(markdown.chunks[0].heading, SECRET_HEADING);
    assert.equal(markdown.chunks[0].embedding.stored, true);
    assert.equal(markdown.chunks[0].vector, undefined);
    assert.equal(JSON.stringify(exported.json).includes("enc:v1:"), false);
    const pdf = exported.json.documents.find((item) => item.filename === "amber-notes.pdf");
    assert.equal(pdf.chunks[0].pageLabel, "Page 1");
  });

  it("deletes a document and cascades its chunks", async () => {
    const removed = await jsonFetch(port, "/api/documents/" + textId, { method: "DELETE" });
    assert.equal(removed.response.status, 200);
    assert.equal(removed.json.documents.some((item) => item.id === textId), false);

    await stopServer(child);
    child = null;
    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const leftover = db.prepare("SELECT COUNT(*) AS n FROM document_chunks WHERE document_id = ?").get(textId);
    db.close();
    assert.equal(Number(leftover.n), 0);
    child = await startServer(dataDir, port);
    const listed = await jsonFetch(port, "/api/documents");
    assert.equal(listed.json.documents.length, 2);
    assert.ok(listed.json.documents.some((item) => item.id === markdownId));
    assert.ok(listed.json.documents.some((item) => item.id === pdfId));
  });
});

describe("Mnemos document wipe", { timeout: 120000 }, () => {
  let dataDir;
  let port;
  let child;

  before(async () => {
    dataDir = makeTempDir("mnemos-document-wipe-");
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("wipes documents and chunks and vacuums sqlite", async () => {
    const uploaded = await uploadDocument(
      port,
      "wipe-notes.txt",
      Buffer.from(WIPE_SECRET + " should disappear after a confirmed wipe.", "utf8")
    );
    assert.equal(uploaded.response.status, 200, uploaded.text);

    const wiped = await jsonFetch(port, "/api/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "WIPE" }),
    });
    assert.equal(wiped.response.status, 200);
    assert.equal(wiped.json.wiped, true);
    assert.equal(wiped.json.vacuumed, true);

    const listed = await jsonFetch(port, "/api/documents");
    assert.equal(listed.json.documents.length, 0);
    const exported = await jsonFetch(port, "/api/export");
    assert.equal(exported.json.documents.length, 0);

    await stopServer(child);
    child = null;
    const db = new DatabaseSync(path.join(dataDir, "mnemos.db"));
    const docs = db.prepare("SELECT COUNT(*) AS n FROM documents").get();
    const chunks = db.prepare("SELECT COUNT(*) AS n FROM document_chunks").get();
    db.close();
    assert.equal(Number(docs.n), 0);
    assert.equal(Number(chunks.n), 0);
    assertNoPlaintext(dataDir, [WIPE_SECRET, "wipe-notes.txt"]);
  });
});
