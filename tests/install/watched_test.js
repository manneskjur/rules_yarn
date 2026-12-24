"use strict";
// The install repository rule must watch every program that decides the
// installed tree: `repository_ctx.path` alone does not make Bazel watch a file,
// so a module missing from its list would leave an old install in place when
// only that module changed. The list is checked against the modules driver.js
// actually loads, followed transitively.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dir = path.join(__dirname, "../../yarn/private/install");

function loaded(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const source = fs.readFileSync(path.join(dir, file), "utf8");
  for (const m of source.matchAll(/require\("\.\/([^"]+)"\)/g)) loaded(m[1], seen);
  return seen;
}

test("the repository rule watches driver.js and every module it loads", () => {
  const rule = fs.readFileSync(path.join(dir, "repository.bzl"), "utf8");
  const list = rule.slice(rule.indexOf("_PROGRAMS = ["), rule.indexOf("]", rule.indexOf("_PROGRAMS = [")));
  const watched = new Set([...list.matchAll(/:([\w.]+\.c?js)"\)/g)].map((m) => m[1]));
  assert.deepEqual([...watched].sort(), [...loaded("driver.js")].sort());
});

// Runfiles are links into the source tree, where Node.js finds a module that a
// list leaves out, so nothing else notices.
test("the pin target and the archive action are given every module their programs load", () => {
  const between = (file, start, end) => {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    const from = text.indexOf(start);
    assert.notEqual(from, -1, start);
    return [...text.slice(from, text.indexOf(end, from)).matchAll(/"(?::?)([\w.]+\.c?js)"/g)].map((m) => m[1]);
  };
  const given = (files) => [...new Set(files)].sort();
  // Both have Yarn load the plugin.
  const needed = (program) => given([...loaded(program), ...loaded("plugin.cjs")]);
  assert.deepEqual(given(between("BUILD.bazel", 'name = "pin_program"', "]")), needed("pin.cjs"));
  // It runs cache.js as a program of its own.
  assert.deepEqual(given([...between("offline_production.bzl", '"_modules"', "]"), "offline_production.js", "plugin.cjs"]), given([...needed("offline_production.js"), ...loaded("cache.js")]));
});
