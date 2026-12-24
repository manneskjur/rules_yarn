"use strict";
// The converter the install takes from `@yarnpkg/core` is the one the pinned
// Yarn runs. `@yarnpkg/core` does not say that file is for others to use, so
// that it is there, and is that program, is held here for each version.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const zlib = require("node:zlib");

const {YARN_JS, ZIP_WORKER} = process.env;

test("one text in yarn.js, and one only, is the converter's program", () => {
  const program = require(ZIP_WORKER).getContent();
  const texts = [...fs.readFileSync(YARN_JS, "utf8").matchAll(/brotliDecompressSync\(Buffer\.from\("([A-Za-z0-9+/=]*)", ?"base64"\)/g)]
    .map(([, text]) => zlib.brotliDecompressSync(Buffer.from(text, "base64")).toString());
  assert.ok(texts.length > 0, "yarn.js holds no compressed text");
  assert.equal(texts.filter((text) => text === program).length, 1);
});
