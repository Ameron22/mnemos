"use strict";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

const ROOT = path.join(__dirname, "..");
const SERVER = path.join(ROOT, "server.js");
const LIVE_DATA = path.join(ROOT, "data");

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
    check();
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

async function fetchText(port, pathname) {
  const response = await fetch("http://127.0.0.1:" + port + pathname);
  const text = await response.text();
  return { response, text };
}

describe("Mnemos UI theme assets", { timeout: 60000 }, () => {
  let dataDir;
  let port;
  let child;

  before(async () => {
    dataDir = makeTempDir("mnemos-ui-theme-");
    port = await freePort();
    child = await startServer(dataDir, port);
  });

  after(async () => {
    await stopServer(child);
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("serves light and dark theme tokens in CSS", async () => {
    const { response, text } = await fetchText(port, "/styles.css");
    assert.equal(response.status, 200);
    assert.match(text, /--background:\s*#F5F3ED/i);
    assert.match(text, /--surface:\s*#FFFFFF/i);
    assert.match(text, /--surface-hover:\s*#F0EEE7/i);
    assert.match(text, /--text-primary:\s*#20262D/i);
    assert.match(text, /--text-secondary:\s*#737D87/i);
    assert.match(text, /--primary:\s*#F26A2E/i);
    assert.match(text, /--secondary:\s*#087F78/i);
    assert.match(text, /--border:\s*#DEDCD3/i);
    assert.match(text, /\[data-theme="dark"\]/);
    assert.match(text, /--background:\s*#10151B/i);
    assert.match(text, /--surface:\s*#19212B/i);
    assert.match(text, /--surface-hover:\s*#222D39/i);
    assert.match(text, /--text-primary:\s*#F3F5F7/i);
    assert.match(text, /--text-secondary:\s*#A3AFBC/i);
    assert.match(text, /--primary:\s*#FF753C/i);
    assert.match(text, /--secondary:\s*#35D6C5/i);
    assert.match(text, /--border:\s*#303D49/i);
  });

  it("serves HTML with the theme switcher markup", async () => {
    const { response, text } = await fetchText(port, "/");
    assert.equal(response.status, 200);
    assert.match(text, /id="themeToggle"/);
    assert.match(text, /aria-label="Switch to dark theme"/);
    assert.match(text, /title="Switch to dark theme"/);
    assert.match(text, /localStorage\.getItem\("mnemos-theme"\)/);
    assert.match(text, /rel="icon" href="\/favicon\.svg"/);
    assert.match(text, /src="\/mnemos-icon\.svg"/);
    assert.match(text, /id="newChatBtn"/);
    assert.match(text, /id="privacyPanel"/);
    assert.match(text, /id="memoriesTabBtn"/);
    assert.match(text, /id="documentsTabBtn"/);
    assert.match(text, /id="evalsTabBtn"/);
  });

  it("serves a Settings button and keeps Privacy controls inside the settings view", async () => {
    const { response, text } = await fetchText(port, "/");
    assert.equal(response.status, 200);
    assert.match(text, /id="settingsBtn"/);
    assert.match(text, /aria-label="Open settings"/);
    assert.match(text, /aria-expanded="false"/);
    assert.match(text, /aria-controls="settingsPanel"/);
    assert.match(text, /id="settingsOverlay"/);
    assert.match(text, /id="settingsPanel"/);
    assert.match(text, /id="settingsCloseBtn"/);
    assert.match(text, /Settings &amp; Privacy/);

    const sidebarMatch = text.match(/<aside class="sidebar">([\s\S]*?)<\/aside>/);
    assert.ok(sidebarMatch, "sidebar markup is present");
    assert.match(sidebarMatch[1], /id="settingsBtn"/);
    assert.match(sidebarMatch[1], /id="conversationList"/);
    assert.doesNotMatch(sidebarMatch[1], /id="privacyPanel"/);
    assert.doesNotMatch(sidebarMatch[1], /id="exportBtn"/);
    assert.doesNotMatch(sidebarMatch[1], /id="wipeBtn"/);

    const settingsMatch = text.match(/id="settingsPanel"[\s\S]*?<\/div>\s*<\/div>\s*<script/);
    assert.ok(settingsMatch, "settings panel markup is present");
    assert.match(settingsMatch[0], /id="privacyPanel"/);
    assert.match(settingsMatch[0], /id="privacyBadge"/);
    assert.match(settingsMatch[0], /Encrypted at rest|Checking encryption/);
    assert.match(settingsMatch[0], /AES-256-GCM at rest/);
    assert.match(settingsMatch[0], /Windows DPAPI/);
    assert.match(settingsMatch[0], /id="exportBtn"/);
    assert.match(settingsMatch[0], /Export JSON/);
    assert.match(settingsMatch[0], /id="wipeBtn"/);
    assert.match(settingsMatch[0], /Wipe all data/);
    assert.match(settingsMatch[0], /id="wipeConfirm"/);
    assert.match(settingsMatch[0], /id="wipeConfirmInput"/);
    assert.match(settingsMatch[0], /Type WIPE/);
    assert.match(settingsMatch[0], /id="wipeConfirmBtn"/);
    assert.match(settingsMatch[0], /id="wipeCancelBtn"/);

    const css = await fetchText(port, "/styles.css");
    assert.equal(css.response.status, 200);
    assert.match(css.text, /\.settings-overlay/);
    assert.match(css.text, /\.settings-modal/);
    assert.match(css.text, /border-radius:\s*12px/);
    assert.match(css.text, /\.privacy-badge\.ok/);
    assert.match(css.text, /color:\s*var\(--secondary\)/);
  });

  it("serves the SVG brand icon and favicon", async () => {
    const icon = await fetchText(port, "/mnemos-icon.svg");
    const favicon = await fetchText(port, "/favicon.svg");
    assert.equal(icon.response.status, 200);
    assert.equal(favicon.response.status, 200);
    assert.match(String(icon.response.headers.get("content-type") || ""), /image\/svg\+xml/);
    assert.match(String(favicon.response.headers.get("content-type") || ""), /image\/svg\+xml/);
    assert.match(icon.text, /<svg[\s\S]*<\/svg>/);
    assert.match(favicon.text, /<svg[\s\S]*<\/svg>/);
    assert.match(icon.text, /#F26A2E/i);
    assert.match(favicon.text, /#F26A2E/i);
  });
});
