"use strict";
// The driver's check, after Yarn has laid the tree out, that a package named
// for building can be built by node-gyp alone.

const test = require("node:test");
const assert = require("node:assert/strict");
const {buildErrors} = require("../../yarn/private/install/builds.js");

const manifest = (scripts) => ({name: "native", version: "1.0.0", ...(scripts === undefined ? {} : {scripts})});
const errors = (scripts, hasBindingGyp = true) => buildErrors(manifest(scripts), hasBindingGyp);

test("a package with binding.gyp and no lifecycle script, or only node-gyp's, can be built", () => {
  assert.deepEqual(errors(undefined), []);
  assert.deepEqual(errors({}), []);
  assert.deepEqual(errors({install: "node-gyp rebuild"}), []);
  assert.deepEqual(errors({install: "node-gyp rebuild --release"}), []);
  assert.deepEqual(errors({install: "prebuild-install || node-gyp rebuild --release"}), []);
  assert.deepEqual(errors({install: "prebuild-install --runtime=napi -r napi  ||  node-gyp rebuild"}), []);
  assert.deepEqual(errors({install: "node-gyp rebuild", test: "node test.js", build: "anything"}), []);
});

test("a package without binding.gyp is refused", () => {
  assert.deepEqual(errors({install: "node-gyp rebuild"}, false), [
    "native@1.0.0 has no binding.gyp for node-gyp to build",
  ]);
});

test("a preinstall or postinstall script is refused: it would not run", () => {
  assert.deepEqual(errors({preinstall: "node check.js"}), [
    "native@1.0.0 has a preinstall script, which the build does not run: node check.js",
  ]);
  assert.deepEqual(errors({postinstall: "node done.js", install: "node-gyp rebuild"}), [
    "native@1.0.0 has a postinstall script, which the build does not run: node done.js",
  ]);
});

test("an install script that does more than node-gyp, or passes it other flags, is refused", () => {
  const refused = (install) => assert.deepEqual(errors({install}), [
    `native@1.0.0's install script does more than \`node-gyp rebuild --release\`, which is all the build runs: ${install}`,
  ]);
  refused("node buildcheck.js > buildcheck.gypi && node-gyp rebuild");
  refused("node-gyp rebuild --debug");
  refused("node-gyp configure && node-gyp build");
  refused("prebuild-install || node-gyp rebuild; rm -rf src");
  refused("prebuild-install $(echo x) || node-gyp rebuild");
  refused("node-gyp-build");
  // A line break ends a command for the shell, so it would run a second one.
  refused("prebuild-install\nrm -rf src || node-gyp rebuild");
  refused("prebuild-install || node-gyp rebuild\n--release");
  refused("node-gyp rebuild\r\ntouch x");
  refused("");
});

test("a lifecycle script that is not a string is refused", () => {
  assert.deepEqual(errors({install: ["node-gyp", "rebuild"]}), [
    "native@1.0.0's install script is not a string",
  ]);
  assert.deepEqual(buildErrors({name: "native", version: "1.0.0", scripts: "node-gyp rebuild"}, true), [
    "native@1.0.0's scripts are not an object",
  ]);
});
