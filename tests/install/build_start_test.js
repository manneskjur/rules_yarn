"use strict";
// What build.sh does before node-gyp's build: it starts Node.js with the
// arguments given, and where Node.js does not start it says what the likely
// cause is and which constraint to give the platform.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const script = path.join(path.dirname(require.resolve("../../yarn/private/install/build.js")), "build.sh");
const start = (...args) => cp.spawnSync(script, args, {encoding: "utf8"});

test("Node.js that starts gets each argument as it was, and its status is the build's", () => {
  const {status, stdout, stderr} = start(process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1))); process.exit(7)", "a b", "$HOME", "");
  assert.equal(stderr, "");
  assert.equal(stdout, '["a b","$HOME",""]\n');
  assert.equal(status, 7);
});

test("Node.js that does not start, as one for glibc on musl: the error names it, musl and the constraint", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "build-start-"));
  t.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
  // A program whose loader is not there, which is what one for glibc is on musl.
  const node = path.join(scratch, "node");
  fs.writeFileSync(node, "#!/lib/ld-linux-that-is-not-there.so.1\n", {mode: 0o755});
  const {status, stdout, stderr} = start(node, "build.js", "config.json");
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.ok(stderr.startsWith(`Node.js, ${node}, does not start on the platform that builds native modules: `), stderr);
  assert.match(stderr, /likely cause is an execution platform with musl/);
  assert.match(stderr, /@parkrevil_rules_yarn\/\/yarn\/native:musl/);
});

test("what Node.js says is given as it was, backslashes included, which an sh's echo may change", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "build-start-"));
  t.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
  const node = path.join(scratch, "node");
  fs.writeFileSync(node, "#!/bin/sh\nprintf '%s' 'a\\nb\\tc' >&2\nexit 1\n", {mode: 0o755});
  const {status, stderr} = start(node, "build.js", "config.json");
  assert.equal(status, 1);
  assert.ok(stderr.includes("native modules: a\\nb\\tc\n"), stderr);
});
