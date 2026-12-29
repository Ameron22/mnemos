"use strict";

const path = require("path");
const { spawnSync } = require("child_process");

const EXTRACTOR = path.join(__dirname, "pdf-extract.mjs");

function pdfError(message, status) {
  const error = new Error(message);
  error.status = status || 400;
  return error;
}

function isPdf(buffer) {
  if (!buffer || buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString("latin1") === "%PDF-";
}

function parseExtractorOutput(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"));
  if (!lines.length) return null;
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch (err) {
    return null;
  }
}

function extractPdfPages(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw pdfError("The PDF file is empty.");
  }
  if (!isPdf(buffer)) {
    throw pdfError("The file is not a readable PDF.");
  }
  const result = spawnSync(process.execPath, [EXTRACTOR], {
    input: buffer,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60000,
    windowsHide: true,
  });
  if (result.error) {
    throw pdfError("The PDF could not be read: " + result.error.message);
  }
  const parsed = parseExtractorOutput(result.stdout);
  if (!parsed) {
    const detail = String(result.stderr || result.stdout || "no extractor output").trim();
    throw pdfError("The PDF could not be read. " + detail.slice(0, 240));
  }
  if (parsed.error) {
    const message = String(parsed.error);
    if (/password|encrypt/i.test(message)) {
      throw pdfError("This PDF is encrypted and cannot be read.");
    }
    throw pdfError("The PDF could not be read. " + message);
  }
  const pages = Array.isArray(parsed.pages) ? parsed.pages : [];
  const extracted = pages.map((page, index) => ({
    page: Number(page.page) || index + 1,
    pageLabel: page.pageLabel || "Page " + (index + 1),
    text: String(page.text || "").trim(),
  }));
  const combined = extracted
    .map((page) => page.text)
    .join("\n")
    .trim();
  if (!combined) {
    throw pdfError("This PDF appears to be scanned or has no extractable text.");
  }
  return extracted;
}

function extractPdfText(buffer) {
  return extractPdfPages(buffer)
    .map((page) => page.text)
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

module.exports = {
  isPdf,
  extractPdfPages,
  extractPdfText,
};
