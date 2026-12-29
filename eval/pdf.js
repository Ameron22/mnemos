"use strict";

const zlib = require("node:zlib");

function pdfEscape(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapLine(text, width) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    const next = current ? current + " " + word : word;
    if (next.length > width && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function pageStream(pageText) {
  const lines = [];
  for (const paragraph of String(pageText || "").split(/\n+/)) {
    for (const line of wrapLine(paragraph, 78)) lines.push(line);
  }
  const commands = ["BT", "/F1 12 Tf", "72 720 Td"];
  lines.forEach((line, index) => {
    if (index > 0) commands.push("0 -16 Td");
    commands.push("(" + pdfEscape(line) + ") Tj");
  });
  commands.push("ET");
  return commands.join("\n");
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
    const raw = Buffer.from(pageStream(pageText), "latin1");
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

const HARBOR_BERTH_PAGES = [
  "Harbor Berth Manual. Page 1 of 3. Assigned berth is C-14 on the south quay. The monthly slip fee is 48 credits, due on the first Monday.",
  "Harbor Berth Manual. Page 2 of 3. Spare fuses are stored in locker 9 of the east shed. Only the night watch may open that locker after 20:00.",
  "Harbor Berth Manual. Page 3 of 3. The night radio channel is 16. The fog horn test runs at 07:10 every Wednesday.",
];

function harborBerthManualPdf() {
  return buildPdf(HARBOR_BERTH_PAGES, { compress: true });
}

module.exports = {
  buildPdf,
  harborBerthManualPdf,
  HARBOR_BERTH_PAGES,
};
