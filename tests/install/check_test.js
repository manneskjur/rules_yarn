"use strict";
// Everything the install refuses before Yarn installs, and the tarballs it
// fetches. Each case names what it refuses, so the consumer learns what to
// change rather than reading a Yarn stack trace.
//
// Every case runs the driver's plan step as the repository rule runs it: on a
// project written here, the pinned Yarn reads the project and its lockfile
// through rules_yarn's plugin (plugin.cjs), and the plugin applies the
// ruleset's refusals (check.js) to what Yarn read. So what a resolution means
// here is what it means to the pinned Yarn.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {plan} = require("../../yarn/private/install/driver.js");

const YARN = process.env.YARN_JS;
const PLUGIN = path.join(__dirname, "../../yarn/private/install/plugin.cjs");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "testdata", name), "utf8");

const INTEGRITY = "sha512-" + Buffer.alloc(64, 1).toString("base64");
const pin = (name) => ({url: `https://registry.example/${name}.tgz`, integrity: INTEGRITY});

// The resolutions a lockfile's text records, read by the test on its own.
const resolutionsOf = (lock) => [...lock.matchAll(/^ {2}resolution: "(.*)"$/gm)].map((m) => JSON.parse(`"${m[1]}"`));

// Pins for every npm: entry of a lockfile, as the pin target would write them.
function pinsFor(lock) {
  const packages = {};
  for (const resolution of resolutionsOf(lock)) {
    if (/^(@[^/]+\/)?[^@]+@npm:/.test(resolution)) packages[resolution] = pin(resolution);
  }
  return {version: 1, packages};
}

// A lockfile entry as Yarn writes one, keyed by its resolution.
function entry(resolution, lines = []) {
  return [``, `${JSON.stringify(resolution)}:`, `  version: 1.0.0`, `  resolution: ${JSON.stringify(resolution)}`, ...lines.map((l) => `  ${l}`), `  languageName: node`, `  linkType: hard`, ``].join("\n");
}

// The lockfile's entries, each a block of text, for a test to drop or change.
const blocks = (lock) => lock.split(/\n(?=\n)/);
// Without the entries whose resolution `drop` picks, and without the
// dependency lines that named them, as Yarn would write the lockfile of a
// project without those dependencies.
function withoutEntries(lock, drop) {
  const kept = [];
  const named = [];
  for (const b of blocks(lock)) {
    if (!resolutionsOf(b).some(drop)) {
      kept.push(b);
      continue;
    }
    const key = /^\n?"(.*)":$/m.exec(b);
    for (const descriptor of key ? key[1].split(", ") : []) {
      const m = /^((?:@[^@/]+\/)?[^@]+)@(.*?)(?:::.*)?$/.exec(descriptor);
      if (m) named.push(`    ${m[1]}: ${JSON.stringify(m[2])}`);
    }
  }
  return kept
    .map((b) => b.split("\n").filter((l) => !named.includes(l)).join("\n").replace(/^ {2}dependencies:\n(?! {4})/m, ""))
    .join("\n");
}
const withResolution = (lock, prefix, to) => blocks(lock).map((b) => {
  const [resolution] = resolutionsOf(b);
  return resolution && resolution.startsWith(prefix) ? b.replace(`resolution: ${JSON.stringify(resolution)}`, `resolution: ${JSON.stringify(to)}`) : b;
}).join("\n");

function base(lockName) {
  const lock = fixture(lockName);
  return {
    lock,
    packageJson: {name: "root", packageManager: "yarn@4.18.0"},
    workspaces: [],
    pins: pinsFor(lock),
    build: [],
    architectures: {},
  };
}

// The manifests of the workspaces a lockfile records, by directory, as the
// project Yarn would have written that lockfile for: each with its name, and
// the dependencies the lockfile records for it, those it marks optional as
// optional dependencies; read by js-yaml, not by Yarn. The root has `input.packageJson` under it and lists
// the others. A lockfile js-yaml cannot read, or without a root, gives the
// root `input.packageJson` alone.
function manifestsOf(input) {
  let entries;
  try {
    entries = require(process.env.JS_YAML).load(input.lock);
  } catch {
    entries = null;
  }
  const out = new Map();
  for (const entry of Object.values(entries && typeof entries === "object" ? entries : {})) {
    const m = entry && typeof entry.resolution === "string" ? /^((?:@[^@/]+\/)?[^@]+)@workspace:(.+)$/.exec(entry.resolution) : null;
    if (!m) continue;
    const manifest = {name: m[1]};
    for (const [dep, range] of Object.entries(entry.dependencies ?? {})) {
      const optional = entry.dependenciesMeta?.[dep]?.optional === true;
      const field = optional ? "optionalDependencies" : "dependencies";
      manifest[field] = {...manifest[field], [dep]: range};
    }
    if (entry.peerDependencies) manifest.peerDependencies = entry.peerDependencies;
    out.set(m[2], manifest);
  }
  const others = [...out.keys()].filter((d) => d !== ".");
  out.set(".", {...input.packageJson, ...out.get("."), ...(others.length > 0 ? {workspaces: others} : {})});
  return out;
}

// The driver's plan for `input`, as the repository rule asks for it.
function planOf(input) {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "check-"));
  const project = path.join(dir, "stage", "project");
  fs.mkdirSync(project, {recursive: true});
  // The project as it would be on disk when Yarn wrote the lockfile: each
  // workspace the lockfile records, with the dependencies it records for it,
  // reached by the root's `workspaces`, but those in `input.omitted`, and
  // any stray manifests besides.
  for (const [dir, manifest] of [...manifestsOf(input), ...Object.entries(input.strays ?? {}).map(([d, name]) => [d, {name}])]) {
    if ((input.omitted ?? []).includes(dir)) continue;
    fs.mkdirSync(path.join(project, dir), {recursive: true});
    fs.writeFileSync(path.join(project, dir, "package.json"), JSON.stringify(manifest));
  }
  fs.writeFileSync(path.join(project, "yarn.lock"), input.lock);
  fs.writeFileSync(path.join(dir, "pins.json"), JSON.stringify(input.pins));
  for (const [file, text] of Object.entries(input.plugins ?? {})) {
    fs.mkdirSync(path.dirname(path.join(project, file)), {recursive: true});
    fs.writeFileSync(path.join(project, file), text);
  }
  try {
    return plan({
      project,
      pins: path.join(dir, "pins.json"),
      jsYaml: process.env.JS_YAML,
      yarn: YARN,
      plugin: PLUGIN,
      installName: "npm",
      pinsFile: "yarn_pins.json",
      workspaces: input.workspaces,
      build: input.build,
      hoisted: input.hoisted ?? false,
      production: input.production ?? [],
      verifyLinks: true,
      projectPlugins: Object.keys(input.plugins ?? {}),
      requests: {},
      unfetchedRequests: {},
      yarnVersion: "4.18.0",
      architectures: input.architectures,
      out: dir,
      paths: [[dir, "<install repository>"]],
    });
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

const errorsOf = (input) => planOf(input).errors;

test("a lockfile with npm, patch and builtin patches, and matching pins, passes", () => {
  assert.deepEqual(errorsOf(base("esbuild_typescript.lock")), []);
});

test("workspaces pass when the ones discovered are the ones Yarn takes in the install's copy", () => {
  const input = base("workspaces_peers.lock");
  input.workspaces = ["packages/a", "packages/b"];
  assert.deepEqual(errorsOf(input), []);
});

test("workspaces discovered in the project that Yarn does not take in the install's copy are named, with both lists", () => {
  // Discovery in the checkout found c, which the copy, holding a manifest at
  // packages/c that the root's `workspaces` does not reach, does not take.
  const input = base("workspaces_peers.lock");
  input.workspaces = ["packages/a", "packages/b", "packages/c"];
  input.strays = {"packages/c": "c"};
  assert.deepEqual(errorsOf(input), [
    "Yarn takes the workspaces ., packages/a, packages/b in the install's copy of the project, but ., packages/a, packages/b, packages/c in the project itself",
  ]);
});

test("a workspace the lockfile resolves that is not one of the project's is named", () => {
  const input = base("workspaces_peers.lock");
  input.workspaces = ["packages/a"];
  input.omitted = ["packages/b"];
  assert.deepEqual(errorsOf(input), [
    'yarn.lock resolves workspace "packages/b" (b@workspace:packages/b), which is not a workspace of the project',
  ]);
});

test("pins that do not match the lockfile are one refusal: the command once, how many packages differ, and three of them", () => {
  const input = base("esbuild_typescript.lock");
  const {packages} = input.pins;
  packages["is-number@npm:6.0.0"] = packages["is-number@npm:7.0.0"];
  delete packages["is-number@npm:7.0.0"];
  packages["left-pad@npm:1.3.0"] = pin("left-pad");
  assert.deepEqual(errorsOf(input), ["yarn_pins.json does not match yarn.lock. Run `bazel run @npm_pin//:pin`. 2 packages differ: is-number (locked 7.0.0, pinned 6.0.0), left-pad (pinned 1.3.0, not in yarn.lock)"]);

  const typescript = Object.keys(packages).find((r) => r.startsWith("typescript@npm:"));
  delete packages[typescript];
  packages["zzz@npm:1.0.0"] = pin("zzz");
  const errors = errorsOf(input);
  assert.equal(errors.length, 1);
  const [headline, ...list] = errors[0].split("\n");
  assert.equal(headline, `yarn_pins.json does not match yarn.lock. Run \`bazel run @npm_pin//:pin\`. 4 packages differ: is-number (locked 7.0.0, pinned 6.0.0), left-pad (pinned 1.3.0, not in yarn.lock), typescript (locked ${typescript.split("@npm:")[1]}, not pinned) and 1 more`);
  assert.deepEqual(list.map((l) => l.trim().split(" ")[0]), ["is-number", "left-pad", "typescript", "zzz"]);
});

for (const [why, mutate] of [
  ["without a SHA-512 integrity", (p) => { p.integrity = "sha1-AAAA"; }],
  ["with a SHA-512 integrity of the wrong length", (p) => { p.integrity = "sha512-"; }],
  ["without a URL", (p) => { delete p.url; }],
  ["with a URL that is not http or https", (p) => { p.url = "file:///etc/passwd"; }],
]) {
  test(`a pin ${why} is refused`, () => {
    const input = base("esbuild_typescript.lock");
    mutate(input.pins.packages["is-number@npm:7.0.0"]);
    assert.match(errorsOf(input).join("\n"), /1 package differs: is-number \(pinned 7\.0\.0 without /);
  });
}

test("a pin that is not an object is refused, not thrown", () => {
  const input = base("esbuild_typescript.lock");
  input.pins.packages["is-number@npm:7.0.0"] = null;
  assert.match(errorsOf(input).join("\n"), /1 package differs: is-number \(pinned 7\.0\.0 without /);
});

test("a pin file of an unknown version is refused", () => {
  const input = base("esbuild_typescript.lock");
  input.pins.version = 2;
  assert.match(errorsOf(input).join("\n"), /pin file.*version/);
});

for (const [protocol, resolution] of [
  ["git", "lib@https://github.com/org/lib.git#commit=abc"],
  ["git", "lib@git+ssh://git@github.com/org/lib.git#commit=abc"],
  ["exec", "lib@exec:./gen.js#./gen.js::hash=1&locator=root%40workspace%3A."],
  ["file", "lib@file:./lib.tgz::hash=1&locator=root%40workspace%3A."],
  ["portal", "lib@portal:./lib::locator=root%40workspace%3A."],
  ["tarball URL", "lib@https://example.com/lib-1.0.0.tgz"],
  ["npm archive URL", "lib@npm:1.0.0::__archiveUrl=https%3A%2F%2Fexample.com%2Flib-1.0.0.tgz"],
]) {
  test(`an entry resolved through ${protocol} is named`, () => {
    const input = base("esbuild_typescript.lock");
    input.lock += entry(resolution);
    const errors = errorsOf(input);
    assert.ok(errors.some((e) => e.includes(resolution) && /not supported/.test(e)), errors.join("\n"));
  });
}

// A lockfile with lib@npm:1.0.0, pinned, and a patch of it.
function withPatch(resolution) {
  const input = base("esbuild_typescript.lock");
  input.lock += entry("lib@npm:1.0.0") + entry(resolution);
  input.pins.packages["lib@npm:1.0.0"] = pin("lib");
  return input;
}

// The patch files the plan of `input` names, each to the entry that applies it.
const patchesOf = (input) => {
  const {errors, patches} = planOf(input);
  assert.deepEqual(errors, []);
  return patches;
};

test("a patch that refers to a project file is named with the entry that applies it", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#./.yarn/patches/lib-npm-1.0.0-abc.patch::version=1.0.0&hash=1&locator=root%40workspace%3A.");
  const patches = patchesOf(input);
  assert.deepEqual(Object.keys(patches), [".yarn/patches/lib-npm-1.0.0-abc.patch"]);
  assert.match(patches[".yarn/patches/lib-npm-1.0.0-abc.patch"], /^lib@patch:/);
});

test("only the project's own patches are named, not Yarn's built-in ones", () => {
  const input = base("esbuild_typescript.lock");
  assert.match(input.lock, /builtin<compat\/typescript>/);
  assert.deepEqual(patchesOf(input), {});
});

test("a patch on something other than an npm package is named", () => {
  const input = base("esbuild_typescript.lock");
  input.lock += entry("lib@patch:lib@https%3A%2F%2Fexample.com%2Flib.tgz#./p.patch::version=1.0.0&hash=1");
  assert.match(errorsOf(input).join("\n"), /patch.*not supported/);
});

test("a patch path starting with ~/ that leaves the project is named as the lockfile writes it", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#~/../evil.patch::version=1.0.0&hash=1&locator=root%40workspace%3A.");
  assert.match(errorsOf(input).join("\n"), /applies the patch ~\/\.\.\/evil\.patch, which is not inside the project/);
});

test("a patch whose locator Yarn cannot read is named as such, not as a patch of something other than npm", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#./p.patch::version=1.0.0&hash=1&locator=a%40");
  const errors = errorsOf(input);
  assert.ok(errors.some((e) => /^yarn\.lock entry lib@patch:.* is a patch Yarn cannot read: ./.test(e)), errors.join("\n"));
  assert.ok(!errors.some((e) => /can only apply to an npm: package/.test(e)), errors.join("\n"));
});

test("a relative patch whose declaring package Yarn reads but cannot make a locator of is named as no workspace's", () => {
  // patchUtils.parseLocator reads `locator=bad` as bad@unknown, which
  // structUtils.tryParseLocator throws on rather than returning null.
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#./p.patch::version=1.0.0&hash=1&locator=bad");
  assert.match(errorsOf(input).join("\n"), /applies the patch \.\/p\.patch relative to bad@unknown, which is not a workspace/);
});

test("a patch path starting with ~/ is relative to the project root, as Yarn reads it", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#~/patches/lib.patch::version=1.0.0&hash=1&locator=a%40workspace%3Apackages%2Fa");
  assert.deepEqual(Object.keys(patchesOf(input)), ["patches/lib.patch"]);
});

test("a relative patch path is relative to the workspace that declared it", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#./fix.patch::version=1.0.0&hash=1&locator=a%40workspace%3Apackages%2Fa");
  assert.deepEqual(Object.keys(patchesOf(input)), ["packages/a/fix.patch"]);
});

test("a relative patch path declared by a package that is not a workspace is named", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#./fix.patch::version=1.0.0&hash=1&locator=is-number%40npm%3A7.0.0");
  assert.match(errorsOf(input).join("\n"), /applies the patch \.\/fix\.patch relative to is-number@npm:7\.0\.0, which is not a workspace/);
});

for (const [why, file] of [["is absolute", "/etc/evil.patch"], ["climbs out of the project", "../../evil.patch"]]) {
  test(`a patch path that ${why} is named`, () => {
    const input = withPatch(`lib@patch:lib@npm%3A1.0.0#${encodeURIComponent(file)}::version=1.0.0&hash=1&locator=root%40workspace%3A.`);
    assert.match(errorsOf(input).join("\n"), /not inside the project/);
  });
}

test("only an exact builtin<...> path is a built-in patch", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#builtin<fake>/../../outside::version=1.0.0&hash=1&locator=root%40workspace%3A.");
  assert.match(errorsOf(input).join("\n"), /not inside the project/);
});

test("a patch selector is URL-decoded before it is checked, as Yarn decodes it", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#./p%23q.patch::version=1.0.0&hash=1&locator=root%40workspace%3A.");
  assert.deepEqual(Object.keys(patchesOf(input)), ["p#q.patch"]);
});

test("flags before the last ! are not part of the patch path", () => {
  const input = withPatch("lib@patch:lib@npm%3A1.0.0#optional!./p.patch::version=1.0.0&hash=1&locator=root%40workspace%3A.");
  assert.deepEqual(Object.keys(patchesOf(input)), ["p.patch"]);
});

for (const [why, resolution] of [
  ["after another binding", "x@npm:1.0.0::foo=bar&__archiveUrl=https%3A%2F%2Fevil.test%2Fx"],
  ["with its key URL-encoded", "x@npm:1.0.0::%5F%5FarchiveUrl=https%3A%2F%2Fevil.test%2Fx"],
]) {
  test(`an archive URL binding ${why} is still found`, () => {
    const input = base("esbuild_typescript.lock");
    input.lock += entry(resolution);
    const errors = errorsOf(input);
    assert.ok(errors.some((e) => e.includes(resolution) && /archive URL/.test(e)), errors.join("\n"));
  });
}

test("a patch whose npm source carries an archive URL is named", () => {
  const input = base("esbuild_typescript.lock");
  input.lock += entry("lib@patch:lib@npm%3A1.0.0%3A%3A__archiveUrl%3Dhttps%253A%252F%252Fevil.test#./p.patch::version=1.0.0&hash=1&locator=root%40workspace%3A.");
  assert.match(errorsOf(input).join("\n"), /archive URL/);
});

test("a packageManager naming another Yarn is named with both versions", () => {
  const input = base("esbuild_typescript.lock");
  input.packageJson.packageManager = "yarn@4.9.1+sha512.abc";
  assert.deepEqual(errorsOf(input), ["package.json names yarn@4.9.1 in `packageManager`, but the install runs Yarn 4.18.0"]);
});

test("a packageManager naming another package manager is named", () => {
  const input = base("esbuild_typescript.lock");
  input.packageJson.packageManager = "pnpm@9.0.0";
  assert.match(errorsOf(input).join("\n"), /pnpm@9\.0\.0.*not Yarn/);
});

test("a packageManager that is not a string is named", () => {
  const input = base("esbuild_typescript.lock");
  input.packageJson.packageManager = {toString: "bad"};
  assert.match(errorsOf(input).join("\n"), /`packageManager` is not a string/);
});

test("no packageManager at all is accepted", () => {
  const input = base("esbuild_typescript.lock");
  delete input.packageJson.packageManager;
  assert.deepEqual(errorsOf(input), []);
});

// The cache key Yarn writes with each compression level, as Yarn itself
// writes it (tests/install/yarn_behavior_test.sh measures `10c0` and `10`).
test("a cache key that is not the one the selected Yarn uses with the project's compression is named with both", () => {
  const input = base("esbuild_typescript.lock");
  input.lock = input.lock.replace("cacheKey: 10c0", "cacheKey: 10");
  assert.deepEqual(errorsOf(input), ["yarn.lock was written with cache key \"10\", but the selected Yarn with this project's compressionLevel uses 10c0"]);
  input.lock = input.lock.replace("cacheKey: 10", "cacheKey: 11c0");
  assert.deepEqual(errorsOf(input), ["yarn.lock was written with cache key \"11c0\", but the selected Yarn with this project's compressionLevel uses 10c0"]);
});

test("a cache key that is not a string is named", () => {
  const input = base("esbuild_typescript.lock");
  input.lock = input.lock.replace("cacheKey: 10c0", "cacheKey:\n    toString: bad");
  assert.match(errorsOf(input).join("\n"), /`__metadata\.cacheKey` is missing or not a string/);
});

test("a resolution with a malformed escape is reported as unreadable, where Yarn's own decoding throws", () => {
  const input = base("esbuild_typescript.lock");
  input.lock += entry("is-number@npm:%ZZ");
  const errors = errorsOf(input);
  assert.ok(errors.some((e) => /without a recognisable resolution: "is-number@npm:%ZZ"/.test(e)), errors.join("\n"));
});

// The lockfile, as the install reads it: what Yarn itself reads. Yarn reads
// a Yarn 1 lockfile, and one without __metadata, as a lockfile without
// packages, telling them apart by `Project.lockfileLastVersion`.
test("a Yarn 1 lockfile is refused, by its header", () => {
  const input = base("esbuild_typescript.lock");
  input.lock = "# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n\n\nis-number@^7.0.0:\n  version \"7.0.0\"\n  resolved \"https://registry.yarnpkg.com/is-number/-/is-number-7.0.0.tgz\"\n";
  assert.deepEqual(errorsOf(input), ["yarn.lock is a Yarn 1 lockfile; only lockfiles written by Yarn 2 or later can be installed"]);
});

test("a lockfile without __metadata is refused, though Yarn reads it as one without packages", () => {
  const input = base("esbuild_typescript.lock");
  input.lock = '"x@npm:1.0.0":\n  version: 1.0.0\n  resolution: "x@npm:1.0.0"\n  languageName: node\n  linkType: hard\n';
  assert.deepEqual(errorsOf(input), ["yarn.lock has no __metadata block; it was not written by Yarn 2 or later"]);
});

// The workspaces step reads the same lockfile through Project.find before the
// plan step runs, and fails the fetch on what Yarn cannot read; the plan step
// gives Yarn's reason alone.
test("a lockfile Yarn cannot read is refused, with Yarn's reason", () => {
  for (const lock of ['__metadata:\n  version: "10\n', "__metadata:\n\tversion: 10\n", '__metadata:\n  version: 8\n\n"x@npm:1.0.0": text\n']) {
    const input = base("esbuild_typescript.lock");
    input.lock = lock;
    const errors = errorsOf(input);
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors[0], /^Yarn cannot read the project: ./);
  }
});

// A project whose root depends on two versions of a native package (each with
// its locked node-gyp), a pure-JavaScript package and a workspace.
const BUILD_LOCK = `__metadata:
  version: 10
  cacheKey: 10c0

"root@workspace:.":
  version: 0.0.0-use.local
  resolution: "root@workspace:."
  dependencies:
    native: "npm:1.0.0"
    native-old: "npm:native@0.9.0"
    is-number: "npm:7.0.0"
    w: "workspace:packages/w"
  languageName: unknown
  linkType: soft

"w@workspace:packages/w":
  version: 0.0.0-use.local
  resolution: "w@workspace:packages/w"
  languageName: unknown
  linkType: soft

"native@npm:1.0.0":
  version: 1.0.0
  resolution: "native@npm:1.0.0"
  dependencies:
    node-gyp: "npm:latest"
  languageName: node
  linkType: hard

"native-old@npm:native@0.9.0":
  version: 0.9.0
  resolution: "native@npm:0.9.0"
  dependencies:
    node-gyp: "npm:latest"
  languageName: node
  linkType: hard

"is-number@npm:7.0.0":
  version: 7.0.0
  resolution: "is-number@npm:7.0.0"
  languageName: node
  linkType: hard

"node-gyp@npm:latest":
  version: 13.0.2
  resolution: "node-gyp@npm:13.0.2"
  languageName: node
  linkType: hard
`;

function buildInput(build, lock = BUILD_LOCK) {
  return {...base("esbuild_typescript.lock"), lock, pins: pinsFor(lock), workspaces: ["packages/w"], build};
}

test("naming installed packages with a locked node-gyp for building passes", () => {
  assert.deepEqual(errorsOf(buildInput(["native"])), []);
  assert.deepEqual(errorsOf(buildInput([])), []);
});

test("a name for building that matches no installed package is refused, naming it", () => {
  assert.deepEqual(errorsOf(buildInput(["better-sqlite3"])), [
    "`build` names better-sqlite3, which yarn.lock does not install",
  ]);
});

test("a workspace named for building is refused: workspaces are not built", () => {
  assert.deepEqual(errorsOf(buildInput(["w"])), [
    "`build` names w, which is a workspace; only installed npm: packages can be built",
  ]);
});

test("a package named for building without a locked node-gyp is refused, naming each version", () => {
  assert.deepEqual(errorsOf(buildInput(["is-number"])), [
    "`build` names is-number, but yarn.lock entry is-number@npm:7.0.0 has no node-gyp dependency to build it with",
  ]);
  const oneVersionWithout = BUILD_LOCK.replace(/("native-old@npm:native@0\.9\.0":\n(?:.*\n)*?)  dependencies:\n    node-gyp: "npm:latest"\n/, "$1");
  assert.deepEqual(errorsOf(buildInput(["native"], oneVersionWithout)), [
    "`build` names native, but yarn.lock entry native@npm:0.9.0 has no node-gyp dependency to build it with",
  ]);
});

test("a name given twice for building is refused", () => {
  assert.deepEqual(errorsOf(buildInput(["native", "native"])), ["`build` names native more than once"]);
});

// link: (Yarn 4.18.0 fixtures in testdata/links*.lock; the project is a root
// and two workspaces, `packages/app` and `packages/backend`).
const linkInput = (lockName) => ({...base(lockName), workspaces: ["packages/app", "packages/backend"]});
const linkErrors = (names) => {
  const input = linkInput("links_refused.lock");
  input.lock = withoutEntries(input.lock, (r) => r.includes("@link:") && !names.some((n) => r.startsWith(`${n}@link:`)));
  return errorsOf(input);
};

test("link: to a directory inside the project passes, from the root and from a workspace, to a workspace or not", () => {
  assert.deepEqual(errorsOf(linkInput("links.lock")), []);
});

test("link: that leaves the project is named", () => {
  const errors = linkErrors(["outside"]);
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /outside@link:\.\.\/\.\.\/\.\.\/outside::locator=backend%40workspace%3Apackages%2Fbackend/);
  assert.match(errors[0], /leaves the project/);
});

test("link: to the declaring workspace or one of its ancestors is named", () => {
  const errors = linkErrors(["self", "up"]);
  assert.equal(errors.length, 2, errors.join("\n"));
  assert.match(errors.find((e) => e.includes("self@link:")), /the workspace that declares it or one of its ancestors/);
  assert.match(errors.find((e) => e.includes("up@link:")), /the workspace that declares it or one of its ancestors/);
});

test("link: whose locator is missing or not a workspace is named", () => {
  const input = linkInput("links.lock");
  input.lock = withResolution(input.lock, "app@link:", "app@link:../app");
  input.lock = withResolution(input.lock, "plain@link:", "plain@link:../../vendor/plain::locator=is-number%40npm%3A7.0.0");
  const errors = errorsOf(input);
  assert.equal(errors.length, 2, errors.join("\n"));
  assert.match(errors.find((e) => e.startsWith("yarn.lock entry app@link:")), /not declared by a workspace/);
  assert.match(errors.find((e) => e.startsWith("yarn.lock entry plain@link:")), /not declared by a workspace/);
});

// Yarn 4.18.0 keeps a trailing slash in a link:'s path
// (testdata/links_slash.lock: `packages/backend` declares `self: "link:./"`,
// `up: "link:../"`, `top: "link:../../"` and `plain: "link:../../vendor/plain/"`).
test("link: with a trailing slash to the declaring workspace or an ancestor is named, and to another directory passes", () => {
  const input = base("links_slash.lock");
  input.workspaces = ["packages/backend"];
  const errors = errorsOf(input);
  for (const name of ["self", "up", "top"]) {
    assert.match(errors.find((e) => e.startsWith(`yarn.lock entry ${name}@link:`)) ?? "", /the workspace that declares it or one of its ancestors/, errors.join("\n"));
  }
  assert.equal(errors.length, 3, errors.join("\n"));
});

test("link: declared by a directory that is not among the workspaces is named", () => {
  const input = linkInput("links.lock");
  input.workspaces = ["packages/app"];
  const errors = errorsOf(input).filter((e) => e.startsWith("yarn.lock entry ") && e.includes("@link:"));
  assert.ok(errors.length > 0 && errors.every((e) => /not declared by a workspace/.test(e)), errors.join("\n"));
});

test("link: to a directory under node_modules or .yarn is named", () => {
  const input = linkInput("links.lock");
  input.lock = withResolution(input.lock, "plain@link:", "plain@link:../../node_modules/plain::locator=backend%40workspace%3Apackages%2Fbackend");
  input.lock = withResolution(input.lock, "rootplain@link:", "rootplain@link:./.yarn/plain::locator=root%40workspace%3A.");
  const errors = errorsOf(input);
  assert.equal(errors.length, 2, errors.join("\n"));
  for (const name of ["plain", "rootplain"]) {
    assert.match(errors.find((e) => e.startsWith(`yarn.lock entry ${name}@link:`)) ?? "", /under a node_modules or \.yarn directory/);
  }
});

test("a link: directory named for building is refused: only installed npm: packages are built", () => {
  const input = {...linkInput("links.lock"), build: ["plain"]};
  assert.deepEqual(errorsOf(input), [
    "`build` names plain, which yarn.lock resolves through link:; only installed npm: packages can be built",
  ]);
});

// Which tarballs are fetched: the platform packages the architectures name,
// read from each entry's conditions by the pinned Yarn.
const selected = (architectures) => {
  const result = planOf({...base("esbuild_typescript.lock"), architectures});
  assert.deepEqual(result.errors, []);
  return result;
};
const esbuildPlatforms = (result) => result.tarballs.filter((r) => r.startsWith("@esbuild/")).sort();

test("the host's platform package and no other, for a linux x64 host", () => {
  assert.deepEqual(esbuildPlatforms(selected({os: ["linux"], cpu: ["x64"], libc: ["glibc"]})), ["@esbuild/linux-x64@npm:0.25.0"]);
});

test("unconditional packages are always fetched", () => {
  const all = selected({os: ["linux"], cpu: ["x64"], libc: ["glibc"]}).tarballs;
  for (const r of ["esbuild@npm:0.25.0", "is-number@npm:7.0.0", "typescript@npm:5.6.3"]) assert.ok(all.includes(r), r);
});

test("two named systems and two cpus cross", () => {
  assert.deepEqual(esbuildPlatforms(selected({os: ["linux", "darwin"], cpu: ["x64", "arm64"], libc: ["glibc"]})), [
    "@esbuild/darwin-arm64@npm:0.25.0", "@esbuild/darwin-x64@npm:0.25.0",
    "@esbuild/linux-arm64@npm:0.25.0", "@esbuild/linux-x64@npm:0.25.0",
  ]);
});

test("`current` is the host Yarn runs on", () => {
  const host = {darwin: "darwin", linux: "linux"}[process.platform];
  const cpu = {arm64: "arm64", x64: "x64"}[process.arch];
  assert.deepEqual(esbuildPlatforms(selected({os: ["current"], cpu: ["current"]})), [`@esbuild/${host}-${cpu}@npm:0.25.0`]);
});

test("the paths Yarn requests for an npm entry: the encoded spelling, then its fallback", () => {
  const {paths} = selected({os: ["linux"], cpu: ["x64"], libc: ["glibc"]});
  assert.deepEqual(paths["is-number@npm:7.0.0"], ["/is-number/-/is-number-7.0.0.tgz"]);
  assert.deepEqual(paths["@esbuild/linux-x64@npm:0.25.0"], [
    "/@esbuild%2flinux-x64/-/linux-x64-0.25.0.tgz",
    "/@esbuild/linux-x64/-/linux-x64-0.25.0.tgz",
  ]);
});

const NATIVE = [
  "__metadata:", "  version: 10", "  cacheKey: 10c0", "",
  '"app@workspace:.":', "  version: 0.0.0-use.local", '  resolution: "app@workspace:."', "  dependencies:", '    native: "npm:1.0.0"', "  languageName: unknown", "  linkType: soft", "",
  '"native@npm:1.0.0":', "  version: 1.0.0", '  resolution: "native@npm:1.0.0"', "  conditions: os=win32", "  languageName: node", "  linkType: hard", "",
].join("\n");

test("a conditional package some dependent needs without marking it optional is fetched whatever the platform", () => {
  const result = planOf({...base("esbuild_typescript.lock"), lock: NATIVE, pins: pinsFor(NATIVE), architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]}});
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.tarballs, ["native@npm:1.0.0"]);
});

test("a conditional package that is a patch's source is fetched whatever the platform, as Yarn fetches it", () => {
  // fsevents is darwin-only, but Yarn's built-in patch takes it as a source,
  // which is not an optional dependency: Yarn records its checksum and fetches
  // it on every platform. Measured on a project depending on jest and webpack;
  // the entries' shape is as Yarn 4.18.0 writes them for a project with an
  // optional dependency on fsevents ~2.3.2 (its node-gyp dependency left out).
  const lock = [
    "__metadata:", "  version: 10", "  cacheKey: 10c0", "",
    '"app@workspace:.":', "  version: 0.0.0-use.local", '  resolution: "app@workspace:."', "  dependencies:", '    fsevents: "npm:~2.3.2"', "  dependenciesMeta:", "    fsevents:", "      optional: true", "  languageName: unknown", "  linkType: soft", "",
    '"fsevents@npm:~2.3.2":', "  version: 2.3.3", '  resolution: "fsevents@npm:2.3.3"', "  checksum: 10c0/" + "a".repeat(128), "  conditions: os=darwin", "  languageName: node", "  linkType: hard", "",
    '"fsevents@patch:fsevents@npm%3A~2.3.2#optional!builtin<compat/fsevents>":', "  version: 2.3.3", '  resolution: "fsevents@patch:fsevents@npm%3A2.3.3#optional!builtin<compat/fsevents>::version=2.3.3&hash=df0bf1"', "  conditions: os=darwin", "  languageName: node", "  linkType: hard", "",
  ].join("\n");
  const result = planOf({...base("esbuild_typescript.lock"), lock, pins: pinsFor(lock), architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]}});
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.tarballs, ["fsevents@npm:2.3.3"]);
});

test("conditions Yarn cannot read are named, with Yarn's reason", () => {
  const lock = NATIVE.replace("conditions: os=win32", "conditions: garbage").replace('    native: "npm:1.0.0"', '    native: "npm:1.0.0"\n  dependenciesMeta:\n    native:\n      optional: true');
  const result = planOf({...base("esbuild_typescript.lock"), lock, pins: pinsFor(lock), architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]}});
  assert.equal(result.errors.length, 1, result.errors.join("\n"));
  assert.match(result.errors[0], /^yarn\.lock entry native@npm:1\.0\.0 has conditions "garbage", which Yarn cannot read: ./);
});

// Which packages the install needs the files of, and what each package's
// action is to check.
const LINUX = {os: ["linux"], cpu: ["x64"], libc: ["glibc"]};
const HASH = "a".repeat(128);
const lockOf = (dependencies, ...entries) => [
  "__metadata:", "  version: 10", "  cacheKey: 10c0", "",
  '"app@workspace:.":', "  version: 0.0.0-use.local", '  resolution: "app@workspace:."', "  dependencies:",
  ...Object.entries(dependencies).map(([name, range]) => `    ${name}: "${range}"`), "  languageName: unknown", "  linkType: soft", "",
].join("\n") + entries.join("\n");
const planned = (lock, changes = {}) => {
  const result = planOf({...base("esbuild_typescript.lock"), lock, pins: pinsFor(lock), architectures: LINUX, ...changes});
  assert.deepEqual(result.errors, []);
  // real: the packages whose own files the install needs.
  return {...result, real: result.tarballs.filter((resolution) => !Object.hasOwn(result.standIns, resolution))};
};

test("only a patch's source is needed, and every other package's checksum is told", () => {
  const lock = fixture("esbuild_typescript.lock");
  const {real, whole, checksums, tarballs} = planned(lock);
  assert.deepEqual(real, ["typescript@npm:5.6.3"]);
  assert.equal(whole, null);
  assert.deepEqual(Object.keys(checksums).sort(), [...tarballs].sort());
  const recorded = Object.fromEntries(blocks(lock).map((b) => [resolutionsOf(b)[0], /^ {2}checksum: (.*)$/m.exec(b)?.[1] ?? null]));
  for (const [resolution, checksum] of Object.entries(checksums)) assert.equal(checksum, recorded[resolution], resolution);
  assert.equal(checksums["@esbuild/linux-x64@npm:0.25.0"], null);
});

test("a package named in `build` is needed, in every version", () => {
  const gyp = ["dependencies:", '  node-gyp: "npm:latest"', `checksum: 10c0/${HASH}`];
  const lock = lockOf({native: "npm:1.0.0", other: "npm:native@2.0.0", plain: "npm:1.0.0", "node-gyp": "npm:latest"},
    entry("native@npm:1.0.0", gyp), entry("native@npm:2.0.0", gyp).replace('"native@npm:2.0.0":', '"other@npm:native@2.0.0":'), entry("plain@npm:1.0.0", [`checksum: 10c0/${HASH}`]),
    entry("node-gyp@npm:1.0.0", [`checksum: 10c0/${HASH}`]).replace('"node-gyp@npm:1.0.0":', '"node-gyp@npm:latest":'));
  assert.deepEqual(planned(lock, {build: ["native"]}).real, ["native@npm:1.0.0", "native@npm:2.0.0"]);
  assert.deepEqual(planned(lock).real, []);
});

test("a package yarn.lock has no checksum for is needed, unless Yarn writes none for it", () => {
  const lock = lockOf({plain: "npm:1.0.0"}, entry("plain@npm:1.0.0"));
  const {real, checksums} = planned(lock);
  assert.deepEqual(real, ["plain@npm:1.0.0"]);
  assert.deepEqual(checksums, {"plain@npm:1.0.0": null});
  // With conditions, but not optional: Yarn would write it one.
  assert.deepEqual(planned(NATIVE).real, ["native@npm:1.0.0"]);
  // The same with a peer: Yarn holds the package itself, which only a virtual
  // one of it stands for, to be optional, and writes none.
  const peer = planned(NATIVE.replace("  conditions: os=win32", "  peerDependencies:\n    left: \"*\"\n  conditions: os=linux"));
  assert.deepEqual([peer.real, peer.checksums], [[], {"native@npm:1.0.0": null}]);
});

test("a checksum of another cache key than the install's, or of none, is refused, naming the entry", () => {
  const lock = (checksum) => lockOf({plain: "npm:1.0.0"}, entry("plain@npm:1.0.0", [`checksum: ${checksum}`]));
  planned(lock(`10c0/${HASH}`));
  for (const bad of [`10/${HASH}`, `10c7/${HASH}`, `9c0/${HASH}`, HASH, `10c0/${HASH.slice(1)}`]) {
    const text = lock(bad);
    const errors = errorsOf({...base("esbuild_typescript.lock"), lock: text, pins: pinsFor(text)});
    assert.equal(errors.length, 1, `${bad}: ${errors.join("\n")}`);
    assert.match(errors[0], /^yarn\.lock entry plain@npm:1\.0\.0 has the checksum .*10c0/, bad);
  }
  const patched = fixture("esbuild_typescript.lock").replace(/(resolution: "typescript@patch[^]*?checksum: )10c0/, (_, before) => `${before}10`);
  assert.match(errorsOf({...base("esbuild_typescript.lock"), lock: patched, pins: pinsFor(patched)}).join("\n"), /typescript@patch:.* has the checksum/);
});

test("what needs every package's files is said", () => {
  const lock = lockOf({plain: "npm:1.0.0"}, entry("plain@npm:1.0.0", [`checksum: 10c0/${HASH}`]));
  assert.equal(planned(lock).whole, null);
  for (const [changes, why] of [[{hoisted: true}, /hoisted/], [{production: ["."]}, /production/]]) {
    const {whole, real} = planned(lock, changes);
    assert.match(whole, why);
    assert.deepEqual(real, ["plain@npm:1.0.0"]);
  }
});

test("a project's plugin needs every package's files, even one that has a bundled plugin's name", () => {
  const lock = lockOf({plain: "npm:1.0.0"}, entry("plain@npm:1.0.0", [`checksum: 10c0/${HASH}`]));
  for (const name of ["plugin-mine", "@yarnpkg/plugin-typescript", "@@core", require(PLUGIN).name]) {
    const {whole, real} = planned(lock, {plugins: {".yarn/plugins/mine.cjs": `module.exports = {name: ${JSON.stringify(name)}, factory: () => ({default: {hooks: {}}})};`}});
    assert.match(whole ?? "", /^Yarn loads the plugin /, name);
    if (!name.startsWith("@@") && name !== require(PLUGIN).name) assert.ok(whole.includes(name), `${name}: ${whole}`);
    assert.deepEqual(real, ["plain@npm:1.0.0"]);
  }
});
