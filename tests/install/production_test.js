"use strict";
// A production target's layout is read from the tree Yarn's node-modules
// linker wrote for `yarn workspaces focus <workspace> --production`, matched
// against the install's own packages. The records Yarn writes are read from
// a run of Yarn 4.18.0 (testdata/hoisted.*: workspace `a` depending on
// `right@^1.0.0`, workspace `b` and `link:../../vendor/v`; `b` on
// `right@2.0.0`); the trees are made here, each shaped as that run's was.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const yaml = require(process.env.JS_YAML);
const {parseYarnState, devirtualize, storeTarget, deriveProduction} = require("../../yarn/private/install/production.js");

const data = (name) => fs.readFileSync(path.join(__dirname, "testdata", name), "utf8");
const hash = (locator) => crypto.createHash("sha256").update(locator).digest("hex").slice(0, 12);

// Writes `spec` under `root`: a string is a file's content (mode 644), an
// object `{link}` a symlink, `{content, mode}` a file with that mode.
function write(root, spec) {
  for (const [p, v] of Object.entries(spec)) {
    const full = path.join(root, p);
    fs.mkdirSync(path.dirname(full), {recursive: true});
    if (typeof v === "string") {
      fs.writeFileSync(full, v);
      fs.chmodSync(full, 0o644);
    } else if (v.link !== undefined) {
      fs.symlinkSync(v.link, full);
    } else {
      fs.writeFileSync(full, v.content);
      fs.chmodSync(full, v.mode);
    }
  }
}

const STATE_HEADER = "__metadata:\n  version: 1\n  nmMode: classic\n\n";

// A production tree and the install it is matched against. `state` lists
// locator to locations; the package map is made from the same locations
// unless `map` gives its keys.
function project({state, files, install = {}, map, header = STATE_HEADER}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "production-test-"));
  const root = path.join(base, "production");
  const installRoot = path.join(base, "install");
  write(root, files);
  write(installRoot, install.files || {});
  let text = header;
  for (const [locator, locations] of Object.entries(state)) {
    text += `${JSON.stringify(locator)}:\n  locations:\n${locations.map((l) => `    - ${JSON.stringify(l)}\n`).join("")}\n`;
  }
  fs.mkdirSync(path.join(root, "node_modules"), {recursive: true});
  fs.writeFileSync(path.join(root, "node_modules", ".yarn-state.yml"), text);
  const keys = map || [".", ...Object.values(state).flat().filter((l) => l !== "").map((l) => path.posix.relative("node_modules", l))];
  fs.writeFileSync(path.join(root, "node_modules", ".package-map.json"), JSON.stringify({packages: Object.fromEntries(keys.map((k) => [k, {url: k, dependencies: {}}]))}));
  return {root, installRoot, installLocators: install.locators || {}};
}

const derive = (p, extra = {}) => deriveProduction({
  root: p.root, installRoot: p.installRoot, installLocators: p.installLocators,
  installedAt: Object.fromEntries(Object.keys(p.installLocators).map((dir) => [dir, dir])),
  workspaces: [".", "packages/a", "packages/b"], linkDirectories: ["vendor/v"], focus: "packages/a", build: [], yaml, executables: null, ...extra,
});

const pkg = (name, version, extra = {}) => ({"package.json": JSON.stringify({name, version, ...extra}), "index.js": `module.exports = "${name} ${version}";\n`});
const under = (dir, files) => Object.fromEntries(Object.entries(files).map(([p, v]) => [`${dir}/${p}`, v]));
const store = (slug, files) => under(`node_modules/.store/${slug}/package`, files);
const WORKSPACES = {
  "packages/a/package.json": JSON.stringify({name: "a", version: "1.0.0"}),
  "packages/b/package.json": JSON.stringify({name: "b", version: "1.0.0"}),
  "vendor/v/package.json": JSON.stringify({name: "v"}),
  "node_modules/a": {link: "../packages/a"},
  "node_modules/b": {link: "../packages/b"},
  "node_modules/v": {link: "../vendor/v"},
};
const WORKSPACE_STATE = {
  "a@workspace:packages/a": ["node_modules/a"],
  "b@workspace:packages/b": ["node_modules/b"],
  "v@link:../../vendor/v::locator=a%40workspace%3Apackages%2Fa": ["node_modules/v"],
  "root@workspace:.": [""],
};

test("Yarn's record: every locator with its locations, sorted by path, the root's empty one left out", () => {
  const state = parseYarnState(data("hoisted.yarn-state.yml"), yaml);
  assert.deepEqual(state.locations, [
    {locator: "a@workspace:packages/a", path: "node_modules/a"},
    {locator: "b@workspace:packages/b", path: "node_modules/b"},
    {locator: "right@npm:1.0.0", path: "node_modules/right"},
    {locator: "v@link:../../vendor/v::locator=a%40workspace%3Apackages%2Fa", path: "node_modules/v"},
    {locator: "right@npm:2.0.0", path: "packages/b/node_modules/right"},
  ]);
});

// Yarn on Windows writes no `.bin` link: a file that starts the target, and a
// `.cmd` one, and records in the root's entry what they lead to.
const BINS = `"root@workspace:.":
  locations:
    - ""
  bin:
    "":
      right: right/bin.js
    packages/b:
      right: ../../../node_modules/right/bin.js

`;

test("Yarn's record: each .bin entry, as the link it is elsewhere", () => {
  assert.deepEqual(parseYarnState(STATE_HEADER + BINS, yaml).bins, {
    "node_modules/.bin/right": "../right/bin.js",
    "packages/b/node_modules/.bin/right": "../../../../node_modules/right/bin.js",
  });
  // Yarn's own record.
  assert.deepEqual(parseYarnState(data("hoisted.yarn-state.yml"), yaml).bins, {
    "node_modules/.bin/right": "../right/bin/right.js",
    "packages/b/node_modules/.bin/right": "../right/bin/right.js",
  });
  assert.throws(() => parseYarnState(STATE_HEADER + BINS.replace("right/bin.js", "[right]"), yaml), /right a target that is not a string/);
});

test("the tree Yarn writes on Windows is the one it writes elsewhere", () => {
  const right = pkg("right", "1.0.0", {bin: "bin.js"});
  const at = (mode) => ({...right, "bin.js": {content: "#!/usr/bin/env node\n", mode}, "run.sh": {content: "#!/bin/sh\n", mode}});
  const state = {...WORKSPACE_STATE, "right@npm:1.0.0": ["node_modules/right"]};
  const locators = {"node_modules/.store/right-a/package": "right@npm:1.0.0"};
  const bin = {"node_modules/.bin/right": {link: "../right/bin.js"}};
  const posix = project({
    state, header: STATE_HEADER,
    files: {...WORKSPACES, ...bin, ...under("node_modules/right", {...at(0o755)})},
    install: {files: store("right-a", {...at(0o755), "bin.js": {content: "#!/usr/bin/env node\n", mode: 0o644}}), locators},
  });
  delete state["root@workspace:."];
  // No file there has a mode, and a junction's target is absolute.
  const windows = project({
    state, header: STATE_HEADER + BINS.slice(0, BINS.indexOf("    packages/b")) + "\n",
    files: {...WORKSPACES, "node_modules/.bin/right": "shim", "node_modules/.bin/right.cmd": "shim", ...under("node_modules/right", at(0o644))},
    install: {files: store("right-a", at(0o644)), locators},
  });
  for (const name of ["a", "b"]) {
    fs.rmSync(path.join(windows.root, "node_modules", name));
    fs.symlinkSync(path.join(windows.root, "packages", name), path.join(windows.root, "node_modules", name), "junction");
  }
  const executables = {"node_modules/.store/right-a/package": new Set(["run.sh"])};
  const expected = derive(posix);
  assert.deepEqual(expected.errors, []);
  assert.deepEqual(derive(windows, {executables}), expected);
  // A file beside the entries that Yarn does not record is none of its own.
  fs.writeFileSync(path.join(windows.root, "node_modules/.bin/other.cmd"), "shim");
  assert.match(derive(windows, {executables}).errors.join("\n"), /node_modules\/\.bin\/other\.cmd is a file Yarn's node-modules linker does not write/);
});

test("Yarn's record of another format is refused", () => {
  assert.throws(() => parseYarnState(STATE_HEADER.replace("version: 1", "version: 2"), yaml), /\.yarn-state\.yml has __metadata\.version 2/);
  assert.throws(() => parseYarnState(STATE_HEADER.replace("nmMode: classic", "nmMode: hardlinks-local"), yaml), /nmMode hardlinks-local/);
  assert.throws(() => parseYarnState("x: 1\n", yaml), /no __metadata/);
});

test("the package map's locations are the record's: Yarn's own run agrees", () => {
  const state = parseYarnState(data("hoisted.yarn-state.yml"), yaml);
  const map = JSON.parse(data("hoisted.package-map.json"));
  const fromMap = Object.keys(map.packages).filter((k) => k !== ".").map((k) => path.posix.normalize(path.posix.join("node_modules", k))).sort();
  assert.deepEqual(state.locations.map((l) => l.path).sort(), fromMap);
});

test("devirtualizing removes only the virtual part", () => {
  assert.equal(devirtualize("x@virtual:0123abcd#npm:1.0.0"), "x@npm:1.0.0");
  assert.equal(devirtualize("@s/x@virtual:0123abcd#npm:1.0.0"), "@s/x@npm:1.0.0");
  assert.equal(devirtualize("x@patch:x@npm%3A1.0.0#./p.patch::version=1.0.0&hash=abc"), "x@patch:x@npm%3A1.0.0#./p.patch::version=1.0.0&hash=abc");
});

test("a store target is named by name, version and the devirtualized locator's hash", () => {
  assert.equal(storeTarget("@s/x", "1.0.0", "@s/x@virtual:0123#npm:1.0.0"), `store/@s/x@1.0.0-${hash("@s/x@npm:1.0.0")}`);
  assert.throws(() => storeTarget("x", "1.0.0 beta", "x@npm:1.0.0 beta"), /not a valid Bazel target name/);
});

test("a hoisted tree maps to the install's packages, with its links and the directories they point at", () => {
  const right1 = pkg("right", "1.0.0", {bin: "bin.js"});
  const p = project({
    state: {...WORKSPACE_STATE, "right@npm:1.0.0": ["node_modules/right"], "right@npm:2.0.0": ["packages/b/node_modules/right"]},
    files: {
      ...WORKSPACES,
      ...under("node_modules/right", {...right1, "bin.js": {content: "#!/usr/bin/env node\n", mode: 0o755}}),
      ...under("packages/b/node_modules/right", pkg("right", "2.0.0")),
      "node_modules/.bin/right": {link: "../right/bin.js"},
    },
    install: {
      files: {...store("right-npm-1.0.0-aaa", {...right1, "bin.js": "#!/usr/bin/env node\n"}), ...store("right-npm-2.0.0-bbb", pkg("right", "2.0.0"))},
      locators: {"node_modules/.store/right-npm-1.0.0-aaa/package": "right@npm:1.0.0", "node_modules/.store/right-npm-2.0.0-bbb/package": "right@npm:2.0.0"},
    },
  });
  const got = derive(p);
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.packages, [
    {path: "node_modules/right", target: `store/right@1.0.0-${hash("right@npm:1.0.0")}`, name: "right", version: "1.0.0", locator: "right@npm:1.0.0", executables: ["bin.js"]},
    {path: "packages/b/node_modules/right", target: `store/right@2.0.0-${hash("right@npm:2.0.0")}`, name: "right", version: "2.0.0", locator: "right@npm:2.0.0", executables: []},
  ]);
  assert.deepEqual(got.stores, {
    [`store/right@1.0.0-${hash("right@npm:1.0.0")}`]: "node_modules/.store/right-npm-1.0.0-aaa/package",
    [`store/right@2.0.0-${hash("right@npm:2.0.0")}`]: "node_modules/.store/right-npm-2.0.0-bbb/package",
  });
  assert.deepEqual(got.links, {"node_modules/.bin/right": "../right/bin.js", "node_modules/a": "../packages/a", "node_modules/b": "../packages/b", "node_modules/v": "../vendor/v"});
  assert.deepEqual(got.directories, ["packages/a", "packages/b", "vendor/v"]);
});

test("a virtual instance maps to the install's non-virtual one if there is one, else the first in byte order", () => {
  const files = pkg("x", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "x@virtual:1111#npm:1.0.0": ["node_modules/x"]},
    files: {...WORKSPACES, ...under("node_modules/x", files)},
    install: {
      files: {...store("x-virtual-b", files), ...store("x-virtual-a", files), ...store("x-npm-1.0.0-c", files)},
      locators: {"node_modules/.store/x-virtual-b/package": "x@virtual:2222#npm:1.0.0", "node_modules/.store/x-virtual-a/package": "x@virtual:3333#npm:1.0.0", "node_modules/.store/x-npm-1.0.0-c/package": "x@npm:1.0.0"},
    },
  });
  const target = `store/x@1.0.0-${hash("x@npm:1.0.0")}`;
  assert.deepEqual(derive(p).stores, {[target]: "node_modules/.store/x-npm-1.0.0-c/package"});
  delete p.installLocators["node_modules/.store/x-npm-1.0.0-c/package"];
  assert.deepEqual(derive(p).stores, {[target]: "node_modules/.store/x-virtual-a/package"});
});

test("a patched package and its unpatched original are different targets", () => {
  const plain = pkg("x", "1.0.0");
  const patched = {...plain, "index.js": "patched\n"};
  const patchLocator = "x@patch:x@npm%3A1.0.0#~/p.patch::version=1.0.0&hash=abc";
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"], [patchLocator]: ["packages/b/node_modules/x"]},
    files: {...WORKSPACES, ...under("node_modules/x", plain), ...under("packages/b/node_modules/x", patched)},
    install: {
      files: {...store("x-npm-1.0.0-a", plain), ...store("x-patch-b", patched)},
      locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0", "node_modules/.store/x-patch-b/package": patchLocator},
    },
  });
  const got = derive(p);
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.packages.map((x) => [x.path, got.stores[x.target]]), [
    ["node_modules/x", "node_modules/.store/x-npm-1.0.0-a/package"],
    ["packages/b/node_modules/x", "node_modules/.store/x-patch-b/package"],
  ]);
});

test("a nested location is left out of its parent's files, and a node_modules the package ships is compared", () => {
  // Yarn empties a package's own root node_modules (below), so a shipped one
  // that reaches Yarn's tree is deeper in the package.
  const parent = {...pkg("p", "1.0.0"), "test/node_modules/own/index.js": "shipped\n"};
  const p = project({
    state: {...WORKSPACE_STATE, "p@npm:1.0.0": ["node_modules/p"], "q@npm:1.0.0": ["node_modules/p/node_modules/q"]},
    files: {...WORKSPACES, ...under("node_modules/p", parent), ...under("node_modules/p/node_modules/q", pkg("q", "1.0.0"))},
    install: {
      files: {...store("p-npm-1.0.0-a", parent), ...store("q-npm-1.0.0-b", pkg("q", "1.0.0"))},
      locators: {"node_modules/.store/p-npm-1.0.0-a/package": "p@npm:1.0.0", "node_modules/.store/q-npm-1.0.0-b/package": "q@npm:1.0.0"},
    },
  });
  assert.deepEqual(derive(p).errors, []);
  fs.writeFileSync(path.join(p.root, "node_modules/p/test/node_modules/own/index.js"), "changed\n");
  assert.match(derive(p).errors.join("\n"), /node_modules\/p .*p@npm:1\.0\.0.*test\/node_modules\/own\/index\.js/);
});

test("files that differ, or an executable bit that is not a bin target's, fail naming the package and file", () => {
  const files = pkg("x", "1.0.0");
  const mk = (extra) => project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"]},
    files: {...WORKSPACES, ...under("node_modules/x", {...files, ...extra})},
    install: {files: store("x-npm-1.0.0-a", files), locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0"}},
  });
  assert.match(derive(mk({"index.js": "other\n"})).errors.join("\n"), /node_modules\/x .*x@npm:1\.0\.0.*index\.js/);
  assert.match(derive(mk({"extra.js": "x\n"})).errors.join("\n"), /extra\.js/);
  assert.match(derive(mk({"index.js": {content: files["index.js"], mode: 0o755}})).errors.join("\n"), /index\.js.*executable/);
});

test("executables are read by the owner execute bit", () => {
  const files = {...pkg("x", "1.0.0"), "run.sh": {content: "x\n", mode: 0o750}};
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"]},
    files: {...WORKSPACES, ...under("node_modules/x", files)},
    install: {files: store("x-npm-1.0.0-a", {...files, "run.sh": {content: "x\n", mode: 0o700}}), locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0"}},
  });
  const got = derive(p);
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.packages[0].executables, ["run.sh"]);
});

test("a locator the install did not lay out fails naming it", () => {
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"]},
    files: {...WORKSPACES, ...under("node_modules/x", pkg("x", "1.0.0"))},
  });
  assert.match(derive(p).errors.join("\n"), /x@npm:1\.0\.0, at node_modules\/x, is not a package the install laid out/);
});

test("the record and the package map disagreeing fails", () => {
  const p = project({state: WORKSPACE_STATE, files: WORKSPACES, map: [".", "a", "b"]});
  assert.match(derive(p).errors.join("\n"), /\.yarn-state\.yml and \.package-map\.json disagree.*node_modules\/v/);
});

test("a link out of the project, and one to nothing the target accounts for, fail naming the link", () => {
  const out = project({state: WORKSPACE_STATE, files: {...WORKSPACES, "node_modules/.bin/esc": {link: "../../../elsewhere"}}});
  assert.match(derive(out).errors.join("\n"), /node_modules\/\.bin\/esc points outside the project/);
  const stray = project({state: WORKSPACE_STATE, files: {...WORKSPACES, "other/x.js": "x\n", "node_modules/.bin/stray": {link: "../../other/x.js"}}});
  assert.match(derive(stray).errors.join("\n"), /node_modules\/\.bin\/stray points at other\/x\.js, which is neither a package location nor a workspace or link: directory/);
});

test("a workspace in the closure that declares bin fails naming it", () => {
  const p = project({state: WORKSPACE_STATE, files: {...WORKSPACES, "packages/b/package.json": JSON.stringify({name: "b", version: "1.0.0", bin: "cli.js"})}});
  assert.match(derive(p).errors.join("\n"), /workspace packages\/b declares `bin`/);
});

// What the driver refuses before any Yarn run, given `production`.
const {productionRefusals} = require("../../yarn/private/install/production.js");
const refusals = (extra) => productionRefusals({
  production: ["packages/a"],
  workspaces: ["packages/a", "packages/b"],
  architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]},
  yarnrc: null,
  manifests: {".": {name: "root"}, "packages/a": {name: "a"}, "packages/b": {name: "b"}},
  yaml,
  ...extra,
});

test("a production entry names a workspace by its directory, and is given to Yarn by the workspace's name", () => {
  assert.deepEqual(refusals(), {errors: [], names: {"packages/a": "a"}});
  assert.deepEqual(refusals({production: ["."]}), {errors: [], names: {".": "root"}});
  assert.deepEqual(refusals({production: []}), {errors: [], names: {}});
});

test("a production entry that is not a workspace, or a workspace without a name, is refused naming it", () => {
  assert.match(refusals({production: ["packages/c"]}).errors.join("\n"), /`production` names packages\/c, which is not one of the install's workspaces/);
  assert.match(refusals({manifests: {".": {}, "packages/a": {version: "1.0.0"}, "packages/b": {name: "b"}}}).errors.join("\n"), /packages\/a\/package\.json has no `name`/);
});

test("production without supported_architectures is refused naming both", () => {
  const errors = refusals({architectures: {}}).errors.join("\n");
  assert.match(errors, /`production`/);
  assert.match(errors, /`supported_architectures`/);
  assert.deepEqual(refusals({architectures: {}, production: []}).errors, []);
});

test("production with supported_architectures missing os, cpu or libc is refused naming the missing keys, since Yarn takes a missing key as the host's", () => {
  for (const missing of ["os", "cpu", "libc"]) {
    const architectures = {os: ["linux"], cpu: ["x64"], libc: ["glibc"]};
    delete architectures[missing];
    const errors = refusals({architectures}).errors.join("\n");
    assert.match(errors, new RegExp(`\`supported_architectures\` does not name \`${missing}\``));
    // Each says what to name: the host's value, or, for libc, no libc.
    assert.match(errors, /\["current"\]/);
    if (missing === "libc") assert.match(errors, /`\[\]` where no libc applies, as on macOS/);
  }
  assert.deepEqual(refusals({architectures: {os: ["linux"]}, production: []}).errors, []);
  // Naming the host is a choice, and allowed.
  assert.deepEqual(refusals({architectures: {os: ["current"], cpu: ["current"], libc: ["current"]}}).errors, []);
});

test("production_cache is refused without named architectures, and with settings of the linker the archive uses", () => {
  const {archiveRefusals} = require("../../yarn/private/install/production.js");
  const given = {productionCache: true, architectures: {os: ["linux", "darwin"], cpu: ["x64"], libc: ["glibc"]}, yarnrc: null, yaml};
  assert.deepEqual(archiveRefusals(given), []);
  assert.match(archiveRefusals({...given, architectures: {}}).join("\n"), /`production_cache` is given without `supported_architectures`/);
  assert.match(archiveRefusals({...given, architectures: {os: ["linux"], cpu: ["x64"]}}).join("\n"), /does not name `libc`/);
  assert.match(archiveRefusals({...given, yarnrc: "nmMode: hardlinks-local\n"}).join("\n"), /nmMode/);
  assert.deepEqual(archiveRefusals({...given, productionCache: false, architectures: {}, yarnrc: "nmMode: hardlinks-local\n"}), []);
});

test("a production entry given twice is refused naming it", () => {
  assert.match(refusals({production: ["packages/a", "packages/b", "packages/a"]}).errors.join("\n"), /`production` names packages\/a more than once/);
});

test("the node-modules linker's settings are refused naming the setting and its file", () => {
  for (const setting of ["nmHoistingLimits: workspaces", "nmSelfReferences: false", "nmMode: hardlinks-local"]) {
    assert.match(refusals({yarnrc: `${setting}\n`}).errors.join("\n"), new RegExp(`\\.yarnrc\\.yml sets ${setting.split(":")[0]}`));
  }
  assert.match(refusals({yarnrc: "onConflict: reset\nvalue:\n  nmMode: classic\n"}).errors.join("\n"), /\.yarnrc\.yml sets nmMode/);
  assert.deepEqual(refusals({yarnrc: "compressionLevel: 0\n"}).errors, []);
  const errors = refusals({manifests: {".": {}, "packages/a": {name: "a"}, "packages/b": {name: "b", installConfig: {hoistingLimits: "workspaces"}}}}).errors.join("\n");
  assert.match(errors, /packages\/b\/package\.json sets installConfig/);
  // Without production, nothing is refused.
  assert.deepEqual(refusals({production: [], yarnrc: "nmMode: classic\n"}).errors, []);
});

test("a package shipping files in its own root node_modules, which Yarn's node-modules linker empties, fails saying so", () => {
  const shipped = {...pkg("p", "1.0.0"), "node_modules/own/index.js": "shipped\n"};
  const p = project({
    state: {...WORKSPACE_STATE, "p@npm:1.0.0": ["node_modules/p"]},
    files: {...WORKSPACES, ...under("node_modules/p", pkg("p", "1.0.0")), "node_modules/p/node_modules/.keep": ""},
    install: {files: store("p-npm-1.0.0-a", shipped), locators: {"node_modules/.store/p-npm-1.0.0-a/package": "p@npm:1.0.0"}},
  });
  fs.rmSync(path.join(p.root, "node_modules/p/node_modules/.keep"));
  const errors = derive(p).errors.join("\n");
  assert.match(errors, /node_modules\/p \(p@npm:1\.0\.0\) differs/);
  assert.match(errors, /node_modules\/own\/index\.js/);
  assert.match(errors, /ships files in its own node_modules directory, which Yarn's node-modules linker empties/);
});

test("a package named in build is refused in a production closure, since its shipped bytes would be a build no Yarn run is compared with", () => {
  const files = pkg("x", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"]},
    files: {...WORKSPACES, ...under("node_modules/x", files)},
    install: {files: store("x-npm-1.0.0-a", files), locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0"}},
  });
  assert.deepEqual(derive(p, {build: []}).errors, []);
  assert.match(derive(p, {build: ["x"]}).errors.join("\n"), /node_modules\/x \(x@npm:1\.0\.0\) is named in `build`/);
});

test("links are Yarn's only: a link a package ships is one of its files, not one of the target's links", () => {
  const files = {...pkg("x", "1.0.0"), "alias.js": {link: "index.js"}};
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"], "y@npm:1.0.0": ["node_modules/x/node_modules/y"]},
    files: {...WORKSPACES, ...under("node_modules/x", files), ...under("node_modules/x/node_modules/y", pkg("y", "1.0.0")), "node_modules/x/node_modules/.bin/ycli": {link: "../y/index.js"}},
    install: {
      files: {...store("x-npm-1.0.0-a", files), ...store("y-npm-1.0.0-b", pkg("y", "1.0.0"))},
      locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0", "node_modules/.store/y-npm-1.0.0-b/package": "y@npm:1.0.0"},
    },
  });
  const got = derive(p);
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.links, {"node_modules/a": "../packages/a", "node_modules/b": "../packages/b", "node_modules/v": "../vendor/v", "node_modules/x/node_modules/.bin/ycli": "../y/index.js"});
});

test("a location without a readable package.json fails naming it", () => {
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"]},
    files: {...WORKSPACES, "node_modules/x/index.js": "x\n"},
    install: {files: store("x-npm-1.0.0-a", {"index.js": "x\n"}), locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0"}},
  });
  assert.match(derive(p).errors.join("\n"), /node_modules\/x\/package\.json cannot be read/);
});

test("a directory in a node_modules directory that is neither a location, a scope nor .bin fails naming it, and is not walked", () => {
  const files = pkg("x", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"]},
    files: {...WORKSPACES, ...under("node_modules/x", files), "node_modules/.cache/hidden": {link: "../x/index.js"}, "node_modules/@s/.bin/odd": {link: "../../x/index.js"}},
    install: {files: store("x-npm-1.0.0-a", files), locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0"}},
  });
  const got = derive(p);
  const errors = got.errors.join("\n");
  assert.match(errors, /node_modules\/\.cache is a directory Yarn's node-modules linker does not write/);
  assert.match(errors, /node_modules\/@s\/\.bin is a directory Yarn's node-modules linker does not write/);
  assert.ok(!Object.keys(got.links || {}).some((l) => l.includes(".cache") || l.includes("@s/.bin")), JSON.stringify(got.links));
});

test("a file in a node_modules, scope or .bin directory other than Yarn's two records in the root's fails naming it, rather than dropping out of the tree", () => {
  const files = pkg("x", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "x@npm:1.0.0": ["node_modules/x"]},
    files: {
      ...WORKSPACES, ...under("node_modules/x", files),
      "node_modules/stray.txt": "x\n",
      "node_modules/@s/stray.txt": "x\n",
      "node_modules/.bin/stray": "x\n",
      "packages/b/node_modules/stray.txt": "x\n",
      "node_modules/x/node_modules/stray.txt": "x\n",
    },
    install: {files: store("x-npm-1.0.0-a", files), locators: {"node_modules/.store/x-npm-1.0.0-a/package": "x@npm:1.0.0"}},
  });
  const errors = derive(p).errors.join("\n");
  for (const f of ["node_modules/stray.txt", "node_modules/@s/stray.txt", "node_modules/.bin/stray", "packages/b/node_modules/stray.txt", "node_modules/x/node_modules/stray.txt"]) {
    assert.match(errors, new RegExp(`${f.replace(/[./@]/g, "\\$&")} is a file Yarn's node-modules linker does not write`), f);
  }
  // Yarn's two records, which every case here writes, are not refused.
  assert.doesNotMatch(errors, /\.yarn-state\.yml is a file|\.package-map\.json is a file/);
});
