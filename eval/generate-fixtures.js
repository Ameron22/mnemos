"use strict";

const fs = require("fs");
const path = require("path");
const { harborBerthManualPdf } = require("./pdf");

const FIXTURES = path.join(__dirname, "fixtures");

function generateFixtures() {
  fs.mkdirSync(FIXTURES, { recursive: true });
  const pdfPath = path.join(FIXTURES, "harbor-berth-manual.pdf");
  fs.writeFileSync(pdfPath, harborBerthManualPdf());
  return { pdfPath };
}

if (require.main === module) {
  const result = generateFixtures();
  console.log("Wrote " + result.pdfPath);
}

module.exports = { generateFixtures };
