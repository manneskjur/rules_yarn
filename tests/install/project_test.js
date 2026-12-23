"use strict";
// What an install keeps of a package.json (project.js).

const test = require("node:test");
const assert = require("node:assert/strict");

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {FIELDS, projected} = require("../../yarn/private/install/project.js");
const {withoutInstallScripts} = require("../../yarn/private/install/scripts.js");

test("the fields an install reads are kept as they are, and no other", () => {
  const kept = Object.fromEntries(FIELDS.map((field) => [field, {b: field, a: [1]}]));
  const text = projected(JSON.stringify({scripts: {x: "y"}, ...kept, exports: "./i.js", type: "module"}));
  assert.deepEqual(JSON.parse(text), kept);
  assert.equal(Object.keys(JSON.parse(text).dependencies)[0], "b");
});

test("an edit of another field, of the order of the fields, or of the text alone gives the same bytes", () => {
  const one = projected('{"name": "a", "version": "1.0.0", "scripts": {}}');
  assert.equal(projected('\uFEFF{"files": [],\n"version": "1.0.0", "name": "a"}'), one);
  assert.notEqual(projected('{"name": "a", "version": "1.0.1"}'), one);
});

test("a further field is kept when it is there", () => {
  assert.deepEqual(JSON.parse(projected('{"name": "a", "backend": {"x": 1}, "y": 2}', ["backend", "absent", "name"])), {name: "a", backend: {x: 1}});
});

test("a file Yarn reads as an empty manifest gives one, and what is not an object is left for the install to refuse", () => {
  assert.equal(projected(""), projected("{}"));
  assert.equal(projected("\uFEFF"), projected("{}"));
  for (const text of ["[]", "null", "1"]) assert.deepEqual(JSON.parse(projected(text)), JSON.parse(text));
});

test("a manifest read whole may be empty, or have a byte-order mark, too", () => {
  const file = path.join(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "whole-")), "package.json");
  for (const [text, expected] of [["", {}], ["\uFEFF", {}], ['\uFEFF{"name": "a", "scripts": {"install": "x"}}', {name: "a", scripts: {}}]]) {
    fs.writeFileSync(file, text);
    withoutInstallScripts(file);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), expected);
  }
});
