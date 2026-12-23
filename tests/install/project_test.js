"use strict";
// What an install keeps of a package.json (project.js).

const test = require("node:test");
const assert = require("node:assert/strict");

const {FIELDS, projected} = require("../../yarn/private/install/project.js");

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
