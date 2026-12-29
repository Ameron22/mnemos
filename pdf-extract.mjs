import { pathToFileURL } from "node:url";
import path from "node:path";
import { getDocument } from "./vendor/pdfjs-dist/legacy/build/pdf.mjs";

function fileUrl(rel) {
  const here = path.dirname(decodeURIComponent(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")));
  return pathToFileURL(path.join(here, rel)).href;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks)));
    process.stdin.on("error", reject);
  });
}

function itemText(items) {
  let out = "";
  let prev = null;
  for (const item of items) {
    const str = item && item.str != null ? String(item.str) : "";
    if (!str) {
      if (item && item.hasEOL && out && !out.endsWith("\n")) out += "\n";
      continue;
    }
    const x = item.transform ? item.transform[4] : null;
    const y = item.transform ? item.transform[5] : null;
    if (prev && y != null && prev.y != null && Math.abs(y - prev.y) > 2) {
      if (out && !out.endsWith("\n")) out += "\n";
    } else if (prev && x != null && prev.endX != null) {
      const gap = x - prev.endX;
      const spaceWidth = Math.max(1.2, (prev.fontSize || 10) * 0.18);
      if (gap > spaceWidth && out && !out.endsWith(" ") && !out.endsWith("\n") && !str.startsWith(" ")) {
        out += " ";
      }
    } else if (out && !out.endsWith("\n") && !out.endsWith(" ") && !str.startsWith(" ") && prev) {
      out += " ";
    }
    out += str;
    if (item.hasEOL && !out.endsWith("\n")) out += "\n";
    const fontSize = item.transform ? Math.abs(item.transform[0]) || 10 : 10;
    prev = {
      y,
      endX: x != null ? x + (Number(item.width) || 0) : null,
      fontSize,
    };
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function extract(buffer) {
  const loadingTask = getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
    cMapUrl: fileUrl("vendor/pdfjs-dist/cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: fileUrl("vendor/pdfjs-dist/standard_fonts/"),
  });
  const pdf = await loadingTask.promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
    pages.push({
      page: pageNumber,
      pageLabel: "Page " + pageNumber,
      text: itemText(content.items || []),
    });
  }
  await pdf.destroy();
  return { pageCount: pages.length, pages };
}

const buffer = await readStdin();
try {
  const result = await extract(buffer);
  process.stdout.write(JSON.stringify(result));
} catch (err) {
  const message = err && err.message ? err.message : String(err);
  process.stdout.write(JSON.stringify({ error: message }));
  process.exitCode = 2;
}
