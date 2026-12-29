"use strict";

const { spawnSync } = require("child_process");
const crypto = require("node:crypto");
const fs = require("fs");
const path = require("path");
const { KEY_LEN } = require("./crypto-store");

const SCRIPT_PATH = path.join(__dirname, "dpapi.ps1");

function runDpapi(mode, inputBuffer) {
  if (process.platform !== "win32") {
    const error = new Error("Windows DPAPI is required to protect the Mnemos master key.");
    error.status = 500;
    throw error;
  }
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", SCRIPT_PATH, mode],
    {
      input: Buffer.from(inputBuffer).toString("base64"),
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    }
  );
  if (result.error) {
    const error = new Error("DPAPI " + mode + " failed: " + result.error.message);
    error.status = 500;
    throw error;
  }
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "PowerShell exited with code " + result.status).trim();
    const error = new Error("DPAPI " + mode + " failed: " + detail);
    error.status = 500;
    throw error;
  }
  const encoded = String(result.stdout || "").trim();
  if (!encoded) {
    const error = new Error("DPAPI " + mode + " returned an empty result.");
    error.status = 500;
    throw error;
  }
  return Buffer.from(encoded, "base64");
}

function protectKey(plainKey) {
  return runDpapi("protect", plainKey);
}

function unprotectKey(protectedBlob) {
  return runDpapi("unprotect", protectedBlob);
}

function loadOrCreateMasterKey(keyPath) {
  if (fs.existsSync(keyPath)) {
    const protectedBlob = fs.readFileSync(keyPath);
    if (!protectedBlob.length) {
      throw new Error("The DPAPI key file is empty: " + keyPath);
    }
    const key = unprotectKey(protectedBlob);
    if (key.length !== KEY_LEN) {
      throw new Error("The unprotected master key has an unexpected length.");
    }
    return { key, created: false };
  }
  const key = crypto.randomBytes(KEY_LEN);
  const protectedBlob = protectKey(key);
  fs.writeFileSync(keyPath, protectedBlob);
  return { key, created: true };
}

module.exports = {
  SCRIPT_PATH,
  protectKey,
  unprotectKey,
  loadOrCreateMasterKey,
};
