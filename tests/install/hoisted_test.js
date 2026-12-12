"use strict";
// The hoisted tree's layout is read from the tree Yarn's node-modules linker
// wrote for `yarn install` of the whole project, matched against the
// install's own packages, and assembled into one directory from them. The
// records are shaped as Yarn 4.18.0 writes them (testdata/hoisted.* and
// production_test.js); the trees are made here.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const yaml = require(process.env.JS_YAML);
const {deriveHoisted, deriveTree, hoistedRefusals} = require("../../yarn/private/install/production.js");
const {assemble, listing} = require("../../yarn/private/install/hoisted.js");

const hash = (locator) => crypto.createHash("sha256").update(locator).digest("hex").slice(0, 12);
const tmp = (prefix) => fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), prefix));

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

// A hoisted tree and the install it is matched against; `state` lists
// locator to locations, and the package map is made from the same locations.
function project({state, files, install = {}}) {
  const base = tmp("hoisted-test-");
  const root = path.join(base, "hoisted");
  const installRoot = path.join(base, "install");
  write(root, files);
  write(installRoot, install.files || {});
  let text = STATE_HEADER;
  for (const [locator, locations] of Object.entries(state)) {
    text += `${JSON.stringify(locator)}:\n  locations:\n${locations.map((l) => `    - ${JSON.stringify(l)}\n`).join("")}\n`;
  }
  fs.mkdirSync(path.join(root, "node_modules"), {recursive: true});
  fs.writeFileSync(path.join(root, "node_modules", ".yarn-state.yml"), text);
  const keys = [".", ...Object.values(state).flat().filter((l) => l !== "").map((l) => path.posix.relative("node_modules", l))];
  fs.writeFileSync(path.join(root, "node_modules", ".package-map.json"), JSON.stringify({packages: Object.fromEntries(keys.map((k) => [k, {url: k, dependencies: {}}]))}));
  return {root, installRoot, installLocators: install.locators || {}};
}

// The project of every case: workspaces `app` and `backend`, backend
// depending on app through `link:`, as Yarn 4.18.0 laid such a project out
// (node_modules/app and node_modules/backend at the root, and
// packages/backend/node_modules/app -> ../../app).
const derive = (p, extra = {}) => deriveHoisted({
  root: p.root, installRoot: p.installRoot, installLocators: p.installLocators,
  workspaces: [".", "packages/app", "packages/backend"], linkDirectories: [], build: [], yaml, ...extra,
});
const pkg = (name, version, extra = {}) => ({"package.json": JSON.stringify({name, version, ...extra}), "index.js": `module.exports = "${name} ${version}";\n`});
const under = (dir, files) => Object.fromEntries(Object.entries(files).map(([p, v]) => [`${dir}/${p}`, v]));
const store = (slug, files) => under(`node_modules/.store/${slug}/package`, files);
const WORKSPACES = {
  "packages/app/package.json": JSON.stringify({name: "app", version: "1.0.0"}),
  "packages/backend/package.json": JSON.stringify({name: "backend", version: "1.0.0"}),
  "node_modules/app": {link: "../packages/app"},
  "node_modules/backend": {link: "../packages/backend"},
  "packages/backend/node_modules/app": {link: "../../app"},
};
const WORKSPACE_STATE = {
  "app@link:../app::locator=backend%40workspace%3Apackages%2Fbackend": ["packages/backend/node_modules/app"],
  "app@workspace:packages/app": ["node_modules/app"],
  "backend@workspace:packages/backend": ["node_modules/backend"],
  "root@workspace:.": [""],
};
const WORKSPACE_LINKS = {
  "node_modules/app": "../packages/app",
  "node_modules/backend": "../packages/backend",
  "packages/backend/node_modules/app": "../../app",
};

test("the whole project's tree: every location, a dev dependency's too, maps to the install's packages; links between locations are the tree's, links into workspaces are data", () => {
  const tool = {...pkg("tool", "1.0.0", {bin: {tool: "cli.js"}}), "cli.js": "#!/usr/bin/env node\n"};
  const p = project({
    state: {...WORKSPACE_STATE, "tool@npm:1.0.0": ["node_modules/tool"], "right@npm:1.0.0": ["node_modules/right"], "right@npm:2.0.0": ["node_modules/pb/node_modules/right"], "pb@npm:1.0.0": ["node_modules/pb"]},
    files: {
      ...WORKSPACES,
      ...under("node_modules/tool", {...tool, "cli.js": {content: "#!/usr/bin/env node\n", mode: 0o755}}),
      ...under("node_modules/right", pkg("right", "1.0.0")),
      ...under("node_modules/pb", pkg("pb", "1.0.0")),
      ...under("node_modules/pb/node_modules/right", pkg("right", "2.0.0")),
      "node_modules/.bin/tool": {link: "../tool/cli.js"},
      "node_modules/pb/node_modules/.bin/r": {link: "../right/index.js"},
    },
    install: {
      files: {...store("tool-a", tool), ...store("right-1", pkg("right", "1.0.0")), ...store("right-2", pkg("right", "2.0.0")), ...store("pb-a", pkg("pb", "1.0.0"))},
      locators: {
        "node_modules/.store/tool-a/package": "tool@npm:1.0.0",
        "node_modules/.store/right-1/package": "right@npm:1.0.0",
        "node_modules/.store/right-2/package": "right@npm:2.0.0",
        "node_modules/.store/pb-a/package": "pb@npm:1.0.0",
      },
    },
  });
  const got = derive(p);
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.packages.map((x) => [x.path, x.target, x.built, x.executables]), [
    ["node_modules/pb", `store/pb@1.0.0-${hash("pb@npm:1.0.0")}`, false, []],
    ["node_modules/pb/node_modules/right", `store/right@2.0.0-${hash("right@npm:2.0.0")}`, false, []],
    ["node_modules/right", `store/right@1.0.0-${hash("right@npm:1.0.0")}`, false, []],
    ["node_modules/tool", `store/tool@1.0.0-${hash("tool@npm:1.0.0")}`, false, ["cli.js"]],
  ]);
  assert.deepEqual(got.treeLinks, {"node_modules/.bin/tool": "../tool/cli.js", "node_modules/pb/node_modules/.bin/r": "../right/index.js"});
  assert.deepEqual(got.links, WORKSPACE_LINKS);
  assert.deepEqual(got.directories, ["packages/app", "packages/backend"]);
});

test("a link through a link location, as a `link:` dependency's bin would be, is data leading into its directory", () => {
  const p = project({
    state: {...WORKSPACE_STATE, "v@link:../vendor/v::locator=root%40workspace%3A.": ["node_modules/v"]},
    files: {...WORKSPACES, "vendor/v/package.json": JSON.stringify({name: "v"}), "node_modules/v": {link: "../vendor/v"}, "node_modules/.bin/v": {link: "../v/cli.js"}},
  });
  const got = derive(p, {linkDirectories: ["vendor/v"]});
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.treeLinks, {});
  assert.deepEqual(got.links, {...WORKSPACE_LINKS, "node_modules/.bin/v": "../v/cli.js", "node_modules/v": "../vendor/v"});
  assert.deepEqual(got.directories, ["packages/app", "packages/backend", "vendor/v"]);
});

test("a link to nothing the tree or the directories account for fails naming it", () => {
  const p = project({state: WORKSPACE_STATE, files: {...WORKSPACES, "other/x.js": "x\n", "node_modules/.bin/stray": {link: "../../other/x.js"}}});
  assert.match(derive(p).errors.join("\n"), /the link node_modules\/\.bin\/stray points at other\/x\.js, which is neither in a package location nor a workspace or link: directory/);
});

test("a package named in build is allowed, and is the install's build of its one store directory", () => {
  const files = pkg("native", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "native@npm:1.0.0": ["node_modules/native"]},
    files: {...WORKSPACES, ...under("node_modules/native", files)},
    install: {files: store("native-a", files), locators: {"node_modules/.store/native-a/package": "native@npm:1.0.0"}},
  });
  const got = derive(p, {build: ["native"]});
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.packages.map((x) => [x.path, x.built]), [["node_modules/native", true]]);
  assert.deepEqual(got.stores, {[`store/native@1.0.0-${hash("native@npm:1.0.0")}`]: "node_modules/.store/native-a/package"});
});

test("a package named in build with more than one instance in the install is refused naming it and the instances", () => {
  const files = pkg("native", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "native@virtual:1111#npm:1.0.0": ["node_modules/native"]},
    files: {...WORKSPACES, ...under("node_modules/native", files)},
    install: {
      files: {...store("native-virtual-a", files), ...store("native-virtual-b", files)},
      locators: {"node_modules/.store/native-virtual-a/package": "native@virtual:2222#npm:1.0.0", "node_modules/.store/native-virtual-b/package": "native@virtual:3333#npm:1.0.0"},
    },
  });
  assert.match(derive(p, {build: ["native"]}).errors.join("\n"), /node_modules\/native \(native@virtual:1111#npm:1\.0\.0\) is named in `build`, and the install has 2 instances of it \(node_modules\/\.store\/native-virtual-a\/package, node_modules\/\.store\/native-virtual-b\/package\)/);
  // Not built, the same package is any instance's files.
  assert.deepEqual(derive(p).errors, []);
});

test("the built package is compared with the install's unbuilt directory: a difference still fails", () => {
  const files = pkg("native", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "native@npm:1.0.0": ["node_modules/native"]},
    files: {...WORKSPACES, ...under("node_modules/native", {...files, "index.js": "other\n"})},
    install: {files: store("native-a", files), locators: {"node_modules/.store/native-a/package": "native@npm:1.0.0"}},
  });
  assert.match(derive(p, {build: ["native"]}).errors.join("\n"), /node_modules\/native \(native@npm:1\.0\.0\) differs from the install's node_modules\/\.store\/native-a\/package: index\.js/);
});

test("a package shipping files in its own root node_modules, which Yarn's node-modules linker empties, fails saying so", () => {
  const shipped = {...pkg("p", "1.0.0"), "node_modules/own/index.js": "shipped\n"};
  const p = project({
    state: {...WORKSPACE_STATE, "p@npm:1.0.0": ["node_modules/p"]},
    files: {...WORKSPACES, ...under("node_modules/p", pkg("p", "1.0.0"))},
    install: {files: store("p-a", shipped), locators: {"node_modules/.store/p-a/package": "p@npm:1.0.0"}},
  });
  const errors = derive(p).errors.join("\n");
  assert.match(errors, /node_modules\/p \(p@npm:1\.0\.0\) differs/);
  assert.match(errors, /which Yarn's node-modules linker empties, so the install's artifact of it cannot be its hoisted tree/);
});

test("the tree's kind is required, and the hoisted tree takes no focus", () => {
  const p = project({state: WORKSPACE_STATE, files: WORKSPACES});
  const args = {root: p.root, installRoot: p.installRoot, installLocators: {}, workspaces: ["."], linkDirectories: [], build: [], yaml};
  assert.throws(() => deriveTree(args), /deriveTree needs kind/);
  assert.throws(() => deriveHoisted({...args, focus: "."}), /takes no focus/);
  assert.throws(() => deriveTree({...args, kind: "production"}), /needs the focused workspace/);
});

const refusals = (extra) => hoistedRefusals({
  hoisted: true,
  architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]},
  yarnrc: null,
  manifests: {".": {name: "root"}, "packages/app": {name: "app"}},
  yaml,
  ...extra,
});

test("hoisted with one named os, cpu and libc is accepted; without hoisted nothing is refused", () => {
  assert.deepEqual(refusals(), []);
  assert.deepEqual(refusals({hoisted: false, architectures: {}, yarnrc: "nmMode: classic\n", manifests: {".": {bin: "x.js"}}}), []);
  assert.throws(() => refusals({hoisted: undefined}), /needs `hoisted`/);
});

test("hoisted without supported_architectures, or with a key missing, multi-valued, empty or current, is refused naming it", () => {
  assert.match(refusals({architectures: {}}).join("\n"), /`hoisted` is given without `supported_architectures`/);
  assert.match(refusals({architectures: {os: ["linux"], cpu: ["x64"]}}).join("\n"), /does not name `libc`.*exactly one `os`, `cpu` and `libc`/);
  assert.match(refusals({architectures: {os: ["linux", "darwin"], cpu: ["x64"], libc: ["glibc"]}}).join("\n"), /names \["linux","darwin"\] for `os`.*exactly one `os`, and not `current`/);
  assert.match(refusals({architectures: {os: ["linux"], cpu: ["current"], libc: ["glibc"]}}).join("\n"), /names \["current"\] for `cpu`/);
  assert.match(refusals({architectures: {os: ["linux"], cpu: ["x64"], libc: []}}).join("\n"), /names \[\] for `libc`/);
});

test("hoisted refuses the node-modules linker's settings, naming the setting and its file", () => {
  for (const setting of ["nmHoistingLimits", "nmSelfReferences", "nmMode"]) {
    assert.match(refusals({yarnrc: `${setting}: x\n`}).join("\n"), new RegExp(`\\.yarnrc\\.yml sets ${setting}, .*so \`hoisted\` cannot lay the tree out`));
  }
  assert.match(refusals({manifests: {".": {}, "packages/app": {installConfig: {}}}}).join("\n"), /packages\/app\/package\.json sets installConfig/);
});

test("hoisted refuses a workspace that declares bin, which Yarn links only when its file exists", () => {
  assert.match(refusals({manifests: {".": {}, "packages/app": {name: "app", bin: {appcli: "cli.js"}}}}).join("\n"), /packages\/app\/package\.json declares `bin`, which `hoisted` cannot give/);
  assert.match(refusals({manifests: {".": {bin: "x.js"}}}).join("\n"), /^package\.json declares `bin`/m);
});

// The assembler, on directories standing for the install's artifacts.
function assembled(extra = {}) {
  const base = tmp("hoisted-assemble-");
  write(path.join(base, "in"), {
    // Inputs of every mode an executor might stage: Bazel's 0555, and the
    // modes a remote executor or a package's tarball could give.
    ...under("tool", {"package.json": "{}", "cli.js": {content: "#!/usr/bin/env node\n", mode: 0o644}, "lib/x.js": {content: "x\n", mode: 0o555}}),
    ...under("right", {"package.json": {content: "{}", mode: 0o600}}),
    ...under("pb", {"package.json": "{}"}),
  });
  const config = {
    out: path.join(base, "out"),
    packages: [
      {path: "node_modules/pb/node_modules/right", from: path.join(base, "in/right")},
      {path: "node_modules/tool", from: path.join(base, "in/tool")},
      {path: "node_modules/pb", from: path.join(base, "in/pb")},
    ],
    links: {"node_modules/.bin/tool": "../tool/cli.js"},
    executables: ["node_modules/tool/cli.js"],
    ...extra,
  };
  assemble(config);
  return config.out;
}

test("the assembler copies each package to its path, nested ones inside their parents, every file and directory 0755 whatever its input's mode, with the tree's links", () => {
  const out = assembled();
  const mode = (p) => (fs.lstatSync(path.join(out, p)).mode & 0o777).toString(8);
  for (const f of ["node_modules/tool/cli.js", "node_modules/tool/lib/x.js", "node_modules/tool/package.json", "node_modules/pb/node_modules/right/package.json", "node_modules/tool/lib", "node_modules/pb/node_modules/right"]) {
    assert.equal(mode(f), "755", f);
  }
  assert.ok(fs.lstatSync(path.join(out, "node_modules/pb/node_modules/right/package.json")).isFile());
  assert.ok(!fs.lstatSync(path.join(out, "node_modules/tool/cli.js")).isSymbolicLink(), "copied, not linked");
  assert.equal(fs.readlinkSync(path.join(out, "node_modules/.bin/tool")), "../tool/cli.js");
  assert.equal(listing(out), listing(assembled()));
  assert.match(listing(out), /^l node_modules\/\.bin\/tool -> \.\.\/tool\/cli\.js$/m);
  assert.match(listing(out), /^f x [0-9a-f]{64} node_modules\/tool\/cli\.js$/m);
});

test("the listing is a walk of the tree on disk: a file's execute bit and bytes as found, not as the assembler was told", () => {
  const out = assembled();
  fs.chmodSync(path.join(out, "node_modules/tool/lib/x.js"), 0o644);
  fs.writeFileSync(path.join(out, "node_modules/tool/extra.js"), "x\n");
  const text = listing(out);
  assert.match(text, /^f - [0-9a-f]{64} node_modules\/tool\/lib\/x\.js$/m);
  assert.match(text, /^f - [0-9a-f]{64} node_modules\/tool\/extra\.js$/m);
  assert.match(text, /^d node_modules\/tool\/lib$/m);
});

test("the assembler refuses a link leaving the tree and an executable no package holds", () => {
  assert.throws(() => assembled({links: {"node_modules/.bin/x": "../../../x"}}), /not a path inside the tree/);
  assert.throws(() => assembled({executables: ["node_modules/tool/missing.js"]}), /node_modules\/tool\/missing\.js executable, and no package/);
});
