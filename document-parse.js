"use strict";

const path = require("path");
const { extractPdfPages, isPdf } = require("./pdf-text");

const ALLOWED_EXTENSIONS = [".md", ".txt", ".pdf"];
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const CHUNK_SIZE = 700;
const CHUNK_OVERLAP = 120;
const MAX_CHUNKS = 4000;

function parseError(message, status) {
  const error = new Error(message);
  error.status = status || 400;
  return error;
}

function extensionOf(filename) {
  return path.extname(String(filename || "")).toLowerCase();
}

function safeFilename(filename) {
  const base = path.basename(String(filename || "").replace(/\\/g, "/")).trim();
  if (!base || base === "." || base === "..") {
    throw parseError("A document filename is required.");
  }
  return base;
}

function maxBytesFor(ext) {
  return ext === ".pdf" ? MAX_PDF_BYTES : MAX_TEXT_BYTES;
}

function decodeTextBuffer(buffer) {
  if (!buffer || !buffer.length) return "";
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le");
  }
  return buffer.toString("utf8");
}

function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 800));
  if (!sample.length) return false;
  let weird = 0;
  for (const byte of sample) {
    if (byte === 0) return true;
    if (byte < 9 || (byte > 13 && byte < 32)) weird += 1;
  }
  return weird / sample.length > 0.3;
}

function splitUnits(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((part) => part.replace(/[ \t]+\n/g, "\n").trim())
    .filter(Boolean);
}

function windowChunks(text, heading, pageLabel) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value) return [];
  if (value.length <= CHUNK_SIZE) {
    return [{ heading: heading || "", pageLabel: pageLabel || "", text: value }];
  }
  const chunks = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(value.length, start + CHUNK_SIZE);
    if (end < value.length) {
      const slice = value.slice(start, end);
      const breakAt = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf(" "), slice.lastIndexOf("\n"));
      if (breakAt >= Math.floor(CHUNK_SIZE * 0.5)) {
        end = start + breakAt + 1;
      }
    }
    const piece = value.slice(start, end).trim();
    if (piece) {
      chunks.push({ heading: heading || "", pageLabel: pageLabel || "", text: piece });
    }
    if (end >= value.length) break;
    start = Math.max(end - CHUNK_OVERLAP, start + 1);
  }
  return chunks;
}

function chunkLabeledSections(sections) {
  const chunks = [];
  for (const section of sections) {
    const units = splitUnits(section.text);
    const source = units.length ? units.join("\n\n") : String(section.text || "").trim();
    const next = windowChunks(source, section.heading, section.pageLabel);
    for (const chunk of next) chunks.push(chunk);
    if (chunks.length > MAX_CHUNKS) {
      throw parseError("The document is too long to store without dropping later pages.");
    }
  }
  return chunks;
}

function markdownSections(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const sections = [];
  let heading = "";
  let body = [];
  const flush = () => {
    const content = body.join("\n").trim();
    if (content || heading) {
      sections.push({ heading, pageLabel: "", text: content || heading });
    }
    body = [];
  };
  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (match) {
      flush();
      heading = match[2].trim();
      continue;
    }
    body.push(line);
  }
  flush();
  return sections.filter((section) => String(section.text || "").trim());
}

function parseMarkdown(text) {
  const sections = markdownSections(text);
  if (!sections.length) {
    throw parseError("The Markdown document is empty.");
  }
  return chunkLabeledSections(sections);
}

function parsePlain(text) {
  const cleaned = String(text || "").trim();
  if (!cleaned) {
    throw parseError("The text document is empty.");
  }
  return chunkLabeledSections([{ heading: "", pageLabel: "", text: cleaned }]);
}

function pdfSections(buffer) {
  const pages = extractPdfPages(buffer);
  return pages.map((page) => ({
    heading: "",
    pageLabel: page.pageLabel,
    text: page.text,
  }));
}

function parsePdf(buffer) {
  const chunks = chunkLabeledSections(pdfSections(buffer));
  if (!chunks.length) {
    throw parseError("This PDF appears to be scanned or has no extractable text.");
  }
  return chunks;
}

function pdfFullText(buffer) {
  const pages = extractPdfPages(buffer);
  const text = pages
    .map((page) => (page.pageLabel ? page.pageLabel + "\n" : "") + page.text)
    .join("\n\n")
    .trim();
  if (!text) {
    throw parseError("This PDF appears to be scanned or has no extractable text.");
  }
  return text;
}

function validateDocument(filename, buffer) {
  const name = safeFilename(filename);
  const ext = extensionOf(name);
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    throw parseError("Only .md, .txt, and .pdf documents can be ingested.");
  }
  if (!buffer || !buffer.length) {
    throw parseError("The document is empty.");
  }
  if (buffer.length > maxBytesFor(ext)) {
    throw parseError(
      "The document is too large. Markdown and text files can be up to 2 MB, and PDFs up to 8 MB."
    );
  }
  return { name, ext };
}

function extractDocumentText(filename, buffer) {
  const { name, ext } = validateDocument(filename, buffer);
  if (ext === ".pdf") {
    if (!isPdf(buffer)) {
      throw parseError("The file is not a readable PDF.");
    }
    try {
      return {
        filename: name,
        ext,
        mime: "application/pdf",
        text: pdfFullText(buffer),
      };
    } catch (err) {
      if (err && err.status) throw err;
      throw parseError(err.message || "The PDF could not be read.");
    }
  }
  if (looksBinary(buffer)) {
    throw parseError("The document could not be read as text.");
  }
  const text = decodeTextBuffer(buffer).replace(/\r\n/g, "\n");
  if (!text.trim()) {
    throw parseError("The document is empty.");
  }
  return {
    filename: name,
    ext,
    mime: ext === ".md" ? "text/markdown" : "text/plain",
    text,
  };
}

function splitDocumentForRead(text, maxChars) {
  const value = String(text || "");
  const limit = Math.max(80, Number(maxChars) || 16000);
  if (!value) return [];
  if (value.length <= limit) return [value];
  const sections = [];
  let start = 0;
  while (start < value.length) {
    let end = Math.min(value.length, start + limit);
    if (end < value.length) {
      const slice = value.slice(start, end);
      const breakAt = Math.max(
        slice.lastIndexOf("\n\n"),
        slice.lastIndexOf("\n"),
        slice.lastIndexOf(". "),
        slice.lastIndexOf(" ")
      );
      if (breakAt >= Math.floor(limit * 0.4)) {
        end = start + breakAt + 1;
      }
    }
    if (end <= start) end = Math.min(value.length, start + limit);
    sections.push(value.slice(start, end));
    start = end;
  }
  return sections;
}

function parseDocument(filename, buffer) {
  const extracted = extractDocumentText(filename, buffer);
  const chunks =
    extracted.ext === ".pdf"
      ? parsePdf(buffer)
      : extracted.ext === ".md"
        ? parseMarkdown(extracted.text)
        : parsePlain(extracted.text);
  if (!chunks.length) {
    throw parseError("The document is empty.");
  }
  return {
    filename: extracted.filename,
    ext: extracted.ext,
    mime: extracted.mime,
    text: extracted.text,
    chunks,
  };
}

module.exports = {
  ALLOWED_EXTENSIONS,
  MAX_TEXT_BYTES,
  MAX_PDF_BYTES,
  CHUNK_SIZE,
  CHUNK_OVERLAP,
  MAX_CHUNKS,
  safeFilename,
  extensionOf,
  parseDocument,
  extractDocumentText,
  splitDocumentForRead,
  parseMarkdown,
  parsePlain,
  windowChunks,
};
