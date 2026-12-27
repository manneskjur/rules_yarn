"use strict";
// What is checked before node-gyp's build. build.sh starts Node.js with the
// arguments given, and where Node.js does not start it says what the likely
// cause is and which constraint to give the platform. build.js tries make, and
// gives that cause only for the make the ruleset pins.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const program = require.resolve("../../yarn/private/install/build.js");
const script = path.join(path.dirname(program), "build.sh");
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

// What build.js says of a make that does not run. It builds on Linux alone, so
// it is told that this is Linux: what it does before it tries make is the same.
function makeThatDoesNotRun(t, pinnedMake) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "build-start-"));
  t.after(() => fs.rmSync(scratch, {recursive: true, force: true}));
  const write = (name, contents, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(scratch, name)), {recursive: true});
    fs.writeFileSync(path.join(scratch, name), contents, {mode});
  };
  for (const file of ["common.gypi", "config.gypi", "node_api.h"]) write(`nodejs/include/node/${file}`, "");
  write("package/binding.gyp", "{}");
  write("links/node-gyp/bin/node-gyp.js", "console.error('node-gyp ran');");
  write("make", "#!/bin/sh\necho 'no such loader' >&2\nexit 1\n", 0o755);
  write("linux.js", "Object.defineProperty(process, 'platform', {value: 'linux'});");
  const tool = {tool: "cc", flags: []};
  write("config.json", JSON.stringify({
    name: "native@1.0.0", arch: process.arch, package: "package", links: "links", out: "out",
    node: "nodejs/bin/node", python: "python", make: "make", pinnedMake,
    tools: {CC: tool, CXX: tool, LINK: tool, AR: tool}, env: {}, runtime: [],
  }));
  const {status, stderr} = cp.spawnSync(process.execPath, ["--require", "./linux.js", program, "config.json"], {cwd: scratch, encoding: "utf8"});
  assert.equal(status, 1, stderr);
  assert.ok(stderr.startsWith("building native@1.0.0: the make of the native build toolchain, make, does not run here: it ended with 1\nno such loader\n"), stderr);
  assert.doesNotMatch(stderr, /node-gyp ran/);
  return stderr;
}

test("the pinned make that does not run: the error names it, musl and the constraint", (t) => {
  const stderr = makeThatDoesNotRun(t, true);
  assert.match(stderr, /likely cause is an execution platform with musl/);
  assert.match(stderr, /@parkrevil_rules_yarn\/\/yarn\/native:musl/);
});

test("a consumer's make that does not run: the error names it and its toolchain, and not musl", (t) => {
  const stderr = makeThatDoesNotRun(t, false);
  assert.match(stderr, /a yarn_native_build_toolchain registered in place of the ruleset's/);
  assert.doesNotMatch(stderr, /musl/);
});
