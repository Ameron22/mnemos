"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { extractPdfPages, extractPdfText } = require("../pdf-text");
const { extractDocumentText, parseDocument, splitDocumentForRead } = require("../document-parse");
const { buildPdf, harborBerthManualPdf } = require("../eval/pdf");

describe("Mnemos PDF extraction", () => {
  it("reads every page of a 5-page synthetic PDF", () => {
    const pages = [1, 2, 3, 4, 5].map((page) => "Sample document - page " + page + " of 5. Harbor note " + page + ".");
    const extracted = extractPdfPages(buildPdf(pages, { compress: true }));
    assert.equal(extracted.length, 5);
    for (let page = 1; page <= 5; page += 1) {
      assert.equal(extracted[page - 1].page, page);
      assert.match(extracted[page - 1].text, new RegExp("Sample document - page " + page + " of 5"));
    }
  });

  it("keeps later-page text and page labels on a multi-page manual", () => {
    const buffer = harborBerthManualPdf();
    const pages = extractPdfPages(buffer);
    assert.equal(pages.length, 3);
    assert.match(pages[0].text, /C-14/);
    assert.match(pages[1].text, /locker 9/);
    assert.match(pages[2].text, /fog horn/);
    const parsed = parseDocument("harbor-berth-manual.pdf", buffer);
    assert.ok(parsed.chunks.some((chunk) => chunk.pageLabel === "Page 1"));
    assert.ok(parsed.chunks.some((chunk) => chunk.pageLabel === "Page 2"));
    assert.ok(parsed.chunks.some((chunk) => chunk.pageLabel === "Page 3"));
    const full = extractDocumentText("harbor-berth-manual.pdf", buffer).text;
    assert.match(full, /Page 2/);
    assert.match(full, /Page 3/);
    const sections = splitDocumentForRead(full, 16000);
    assert.equal(sections.join(""), full);
  });

  it("reads compressed PDF text without replacement glyphs", () => {
    const text = extractPdfText(harborBerthManualPdf());
    assert.match(text, /Assigned berth is C-14/);
    assert.match(text, /night radio channel is 16/);
    assert.doesNotMatch(text, /\u0000/);
  });
});
