"use strict";

const crypto = require("node:crypto");

const STRING_PREFIX = "enc:v1:";
const BLOB_MAGIC = Buffer.from("MNEMGCM1");
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;

function asBuffer(value) {
  if (value == null) return null;
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return Buffer.from(value);
}

function createCrypto(masterKey) {
  const key = asBuffer(masterKey);
  if (!key || key.length !== KEY_LEN) {
    throw new Error("Master key must be 32 bytes.");
  }

  function encryptBuffer(plain) {
    const bytes = asBuffer(plain) || Buffer.alloc(0);
    const iv = crypto.randomBytes(IV_LEN);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([BLOB_MAGIC, iv, tag, ciphertext]);
  }

  function isEncryptedBlob(blob) {
    const bytes = asBuffer(blob);
    return Boolean(
      bytes &&
        bytes.length >= BLOB_MAGIC.length + IV_LEN + TAG_LEN &&
        bytes.subarray(0, BLOB_MAGIC.length).equals(BLOB_MAGIC)
    );
  }

  function decryptBuffer(blob) {
    const bytes = asBuffer(blob);
    if (!bytes) return null;
    if (!isEncryptedBlob(bytes)) return bytes;
    const ivStart = BLOB_MAGIC.length;
    const tagStart = ivStart + IV_LEN;
    const dataStart = tagStart + TAG_LEN;
    const iv = bytes.subarray(ivStart, tagStart);
    const tag = bytes.subarray(tagStart, dataStart);
    const ciphertext = bytes.subarray(dataStart);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  function isEncryptedString(text) {
    return typeof text === "string" && text.startsWith(STRING_PREFIX);
  }

  function encryptString(text) {
    if (text == null) return text;
    const value = String(text);
    if (isEncryptedString(value)) return value;
    return STRING_PREFIX + encryptBuffer(Buffer.from(value, "utf8")).toString("base64");
  }

  function decryptString(text) {
    if (text == null) return text;
    const value = String(text);
    if (!isEncryptedString(value)) return value;
    return decryptBuffer(Buffer.from(value.slice(STRING_PREFIX.length), "base64")).toString("utf8");
  }

  return {
    encryptString,
    decryptString,
    encryptBuffer,
    decryptBuffer,
    isEncryptedString,
    isEncryptedBlob,
  };
}

module.exports = {
  STRING_PREFIX,
  BLOB_MAGIC,
  IV_LEN,
  TAG_LEN,
  KEY_LEN,
  asBuffer,
  createCrypto,
};
