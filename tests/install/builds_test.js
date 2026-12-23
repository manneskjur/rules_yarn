"use strict";
// The driver's check, after Yarn has laid the tree out, that a package named
// for building can be built by node-gyp alone, and the build's own, that it runs
// on the platform it is for.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {buildErrors} = require("../../yarn/private/install/builds.js");

// Yarn's decision for native@1.0.0 with these lifecycle scripts, as the
// plugin reports it (plugin.cjs, `buildOf`): each script Yarn runs, then
// Yarn's own `node-gyp rebuild` for a binding.gyp with no install script.
function decided(scripts, bindingGyp = true) {
  const directives = ["preinstall", "install", "postinstall"]
    .filter((stage) => Object.prototype.hasOwnProperty.call(scripts, stage))
    .map((stage) => ({type: "script", name: stage, command: scripts[stage]}));
  if (bindingGyp && !Object.prototype.hasOwnProperty.call(scripts, "install")) directives.push({type: "shellcode", command: "node-gyp rebuild"});
  return {bindingGyp, incompatible: [], directives};
}
const errors = (scripts, bindingGyp = true) => buildErrors("native@1.0.0", decided(scripts, bindingGyp));

test("a package with binding.gyp and no lifecycle script, or only node-gyp's, can be built", () => {
  assert.deepEqual(errors({}), []);
  assert.deepEqual(errors({install: "node-gyp rebuild"}), []);
  assert.deepEqual(errors({install: "node-gyp rebuild --release"}), []);
  assert.deepEqual(errors({install: "prebuild-install || node-gyp rebuild --release"}), []);
  assert.deepEqual(errors({install: "prebuild-install --runtime=napi -r napi  ||  node-gyp rebuild"}), []);
});

test("a package without binding.gyp is refused", () => {
  assert.deepEqual(errors({install: "node-gyp rebuild"}, false), [
    "native@1.0.0 has no binding.gyp for node-gyp to build",
  ]);
  assert.deepEqual(errors({}, false), [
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

test("a build Yarn would skip is refused with Yarn's reason, whatever its scripts", () => {
  assert.deepEqual(buildErrors("native@1.0.0", {bindingGyp: true, incompatible: [], skipped: "native@npm:1.0.0 lists build scripts, but its build has been explicitly disabled through configuration."}), [
    "native@1.0.0 cannot be built: native@npm:1.0.0 lists build scripts, but its build has been explicitly disabled through configuration.",
  ]);
});

test("a shellcode directive other than node-gyp's own is refused", () => {
  assert.deepEqual(buildErrors("native@1.0.0", {bindingGyp: true, incompatible: [], directives: [{type: "shellcode", command: "make"}]}), [
    "Yarn would build native@1.0.0 with `make`, which the build does not run",
  ]);
});

test("a package not compatible with every supported architecture is refused, naming them, whatever else Yarn decides", () => {
  const message = "native@1.0.0 is not compatible with every architecture the install supports (not with linux-arm64-glibc, linux-arm64-musl), so Yarn would build it for some targets and not others, and the build does not choose among them; narrow `supported_architectures` or remove it from `build`";
  assert.deepEqual(buildErrors("native@1.0.0", {...decided({install: "node-gyp rebuild"}), incompatible: ["linux-arm64-glibc", "linux-arm64-musl"]}), [message]);
  assert.deepEqual(buildErrors("native@1.0.0", {bindingGyp: true, incompatible: ["linux-arm64-glibc", "linux-arm64-musl"], skipped: "anything"}), [message]);
});

test("a build run on another platform than the one it is for is refused before node-gyp runs", () => {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR ?? os.tmpdir(), "build-"));
  const config = path.join(dir, "config.json");
  fs.writeFileSync(config, JSON.stringify({name: "native@1.0.0", arch: "other"}));
  const result = cp.spawnSync(process.execPath, [require.resolve("../../yarn/private/install/build.js"), config], {encoding: "utf8"});
  assert.equal(result.status, 1);
  assert.equal(result.stderr, `building native@1.0.0: it is for linux-other, and node-gyp, which builds for the platform it runs on, was run on ${process.platform}-${process.arch}\n`);
});
