"use strict";
// Which pins the pin target keeps (pin.cjs, `kept`), of the entries the pinned
// Yarn reads in a lockfile: a pin is of one resolution, and of no other package
// of its name and version.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {kept, npmEntries} = require("../../yarn/private/install/pin.cjs");

const PLUGIN = path.join(__dirname, "../../yarn/private/install/plugin.cjs");
const pin = (n) => ({url: `https://registry.example/${n}.tgz`, integrity: `sha512-${Buffer.alloc(64, n).toString("base64")}`});
const text = (packages) => JSON.stringify({version: 1, packages});

// The entries of a lockfile holding `entries`, {<key>: <resolution>}.
function entriesOf(entries) {
  const lockfile = path.join(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "pin-")), "yarn.lock");
  fs.writeFileSync(lockfile, `__metadata:\n  version: 10\n  cacheKey: 10c0\n${Object.entries(entries).map(([key, resolution]) => `\n${JSON.stringify(key)}:\n  version: 1.0.0\n  resolution: ${JSON.stringify(resolution)}\n  languageName: node\n  linkType: hard\n`).join("")}`);
  return npmEntries(process.env.YARN_JS, PLUGIN, lockfile);
}

// Each a package `lib` at 1.0.0 that is not the registry's own.
const OTHERS = {
  "a patched one": ["lib@patch:lib@npm%3A1.0.0#./p.patch", "lib@patch:lib@npm%3A1.0.0#./p.patch::version=1.0.0&hash=1&locator=root%40workspace%3A."],
  "one of a URL": ["lib@https://example.com/lib-1.0.0.tgz", "lib@https://example.com/lib-1.0.0.tgz"],
  "one of git": ["lib@https://github.com/org/lib.git", "lib@https://github.com/org/lib.git#commit=abc"],
  "one with an archive URL of its own": ["lib@npm:^1.0.0", "lib@npm:1.0.0::__archiveUrl=https%3A%2F%2Fexample.com%2Flib.tgz"],
};

for (const [what, [key, resolution]] of Object.entries(OTHERS)) {
  test(`${what} and the registry's of its name and version take no pin of each other's`, () => {
    assert.deepEqual(kept(text({"lib@npm:1.0.0": pin(1), [resolution]: pin(2)}), entriesOf({[key]: resolution}), []), {});
    const registry = entriesOf({"lib@npm:1.0.0": "lib@npm:1.0.0"});
    assert.equal(registry.length, 1);
    assert.deepEqual(kept(text({[resolution]: pin(2)}), registry, []), {});
    assert.deepEqual(kept(text({"lib@npm:1.0.0": pin(1), [resolution]: pin(2)}), entriesOf({"lib@npm:1.0.0": "lib@npm:1.0.0", [key]: resolution}), []), {"lib@npm:1.0.0": pin(1)});
  });
}

test("an alias has the pin of the package it names, and none of its own name's", () => {
  const entries = entriesOf({"other@npm:lib@1.0.0": "lib@npm:1.0.0"});
  assert.deepEqual(kept(text({"lib@npm:1.0.0": pin(1), "other@npm:1.0.0": pin(2), "other@npm:lib@1.0.0": pin(3)}), entries, []), {"lib@npm:1.0.0": pin(1)});
  assert.deepEqual(kept(text({"other@npm:1.0.0": pin(2), "other@npm:lib@1.0.0": pin(3)}), entries, []), {});
});

const LIB = [{resolution: "lib@npm:1.0.0", ident: "lib", version: "1.0.0"}];

test("a pin the install would refuse, or whose URL may carry a credential, is not kept", () => {
  assert.deepEqual(kept(text({"lib@npm:1.0.0": pin(1)}), LIB, []), {"lib@npm:1.0.0": pin(1)});
  for (const bad of [null, "x", {}, {url: pin(1).url}, {...pin(1), url: "lib.tgz"}, {...pin(1), url: "file:///lib.tgz"}, {...pin(1), integrity: "sha1-x"}, {...pin(1), integrity: `${pin(1).integrity} `}, {...pin(1), url: "https://user:password@registry.example/lib.tgz"}, {...pin(1), url: ` ${pin(1).url}\n`}, {...pin(1), url: "https:registry.example/lib.tgz"}, {...pin(1), integrity: pin(1).integrity.replace(/.==$/, "R==")}]) {
    assert.deepEqual(kept(text({"lib@npm:1.0.0": bad}), LIB, []), {}, JSON.stringify(bad));
  }
  assert.deepEqual(kept(text({"lib@npm:1.0.0": {...pin(1), url: "https://registry.example/hunter2/lib.tgz"}}), LIB, [{name: "npmAuthToken", value: "hunter2"}]), {});
  assert.deepEqual(kept(text({"lib@npm:1.0.0": {...pin(1), more: 1}}), LIB, []), {"lib@npm:1.0.0": pin(1)});
  // As a registry may write them, though a URL parser would write them otherwise.
  for (const url of ["https://registry.example:443/lib.tgz", "https://Registry.Example/lib.tgz", "https://registry.example/@s%2flib|1.tgz"]) {
    assert.deepEqual(kept(text({"lib@npm:1.0.0": {...pin(1), url}}), LIB, []), {"lib@npm:1.0.0": {...pin(1), url}});
  }
});

test("nothing is kept of a file that is no version 1 pin file, nor what every object has", () => {
  for (const file of ["", "{", "null", "[]", "{}", '{"version": 1}', '{"version": 1, "packages": null}', '{"version": 1, "packages": "x"}', JSON.stringify({version: 2, packages: {"lib@npm:1.0.0": pin(1)}}), `<<<<<<< HEAD\n${text({"lib@npm:1.0.0": pin(1)})}`]) {
    assert.deepEqual(kept(file, LIB, []), {}, file);
  }
  assert.deepEqual(kept(text({}), [{resolution: "constructor"}], []), {});
});
