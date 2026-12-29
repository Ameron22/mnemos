"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isIdentityQuery } = require("../memory-store");
const { DOC_MIN_SIMILARITY } = require("../document-store");

describe("Mnemos retrieval tuning", () => {
  it("recognizes self-identity paraphrases without matching unrelated who-questions", () => {
    assert.equal(isIdentityQuery("What is my name?"), true);
    assert.equal(isIdentityQuery("Who am I?"), true);
    assert.equal(isIdentityQuery("Who should I say I am if someone asks?"), true);
    assert.equal(isIdentityQuery("How should I introduce myself?"), true);
    assert.equal(isIdentityQuery("What should I tell people to call me?"), true);
    assert.equal(isIdentityQuery("When is my sister's birthday?"), false);
    assert.equal(isIdentityQuery("Who is the tide mill keeper?"), false);
    assert.equal(isIdentityQuery("Where are the spare fuses stored?"), false);
  });

  it("keeps the document similarity floor above weak unrelated chunks and below genuine citations", () => {
    assert.ok(DOC_MIN_SIMILARITY > 0.5431);
    assert.ok(DOC_MIN_SIMILARITY < 0.7816);
  });
});
