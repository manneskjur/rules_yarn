"use strict";
// The hoisted layout is read from the tree Yarn's node-modules linker wrote
// for `yarn install` of the whole project and matched against the install's
// own packages, and given as data over them with a listing. The records are
// shaped as Yarn 4.18.0 writes them (testdata/hoisted.* and
// production_test.js); the trees are made here.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const yaml = require(process.env.JS_YAML);
const {contentDigest, deriveHoisted, deriveTree, hoistedListing, hoistedRefusals} = require("../../yarn/private/install/production.js");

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
  installedAt: Object.fromEntries(Object.keys(p.installLocators).map((dir) => [dir, dir])),
  workspaces: [".", "packages/app", "packages/backend"], linkDirectories: [], build: [], yaml, executables: null, ...extra,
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

test("the whole project's layout: every location, a dev dependency's too, maps to the install's packages; .bin entries among locations are bins, links into workspaces are links", () => {
  const tool = {...pkg("tool", "1.0.0", {bin: {tool: "cli.js"}}), "cli.js": "#!/usr/bin/env node\n", "run.sh": {content: "#!/bin/sh\n", mode: 0o755}, "fp.js": "1\n", "fp/index.js": "2\n", "\u{FF61}.js": "3\n", "\u{1F600}.js": "4\n"};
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
  // tool's cli.js is 755 in Yarn's tree and 644 in the install's
  // directory: Yarn made it executable as a .bin target. Its run.sh is 755
  // in both.
  assert.deepEqual(got.packages.map((x) => [x.path, x.target, x.executables, x.madeExecutable]), [
    ["node_modules/pb", `store/pb@1.0.0-${hash("pb@npm:1.0.0")}`, [], []],
    ["node_modules/pb/node_modules/right", `store/right@2.0.0-${hash("right@npm:2.0.0")}`, [], []],
    ["node_modules/right", `store/right@1.0.0-${hash("right@npm:1.0.0")}`, [], []],
    ["node_modules/tool", `store/tool@1.0.0-${hash("tool@npm:1.0.0")}`, ["cli.js", "run.sh"], ["cli.js"]],
  ]);
  assert.deepEqual(got.bins, {"node_modules/.bin/tool": "../tool/cli.js", "node_modules/pb/node_modules/.bin/r": "../right/index.js"});
  assert.deepEqual(got.links, WORKSPACE_LINKS);
  assert.deepEqual(got.directories, ["packages/app", "packages/backend"]);
  // Each store target's digest is its install directory's contents.
  assert.deepEqual(Object.keys(got.contents), Object.keys(got.stores));
  for (const [target, dir] of Object.entries(got.stores)) {
    assert.equal(got.contents[target], digestOf(path.join(p.installRoot, dir)), target);
  }
});

test("a link into a package location that is not a .bin entry is refused naming it", () => {
  const p = project({
    state: {...WORKSPACE_STATE, "right@npm:1.0.0": ["node_modules/right"]},
    files: {...WORKSPACES, ...under("node_modules/right", pkg("right", "1.0.0")), "node_modules/alias": {link: "right"}},
    install: {files: store("right-1", pkg("right", "1.0.0")), locators: {"node_modules/.store/right-1/package": "right@npm:1.0.0"}},
  });
  const got = derive(p);
  assert.match(got.errors.join("\n"), /the link node_modules\/alias leads into the package location node_modules\/right and is not a \.bin entry/);
});

test("a link through a link location, as a `link:` dependency's bin would be, is data leading into its directory", () => {
  const p = project({
    state: {...WORKSPACE_STATE, "v@link:../vendor/v::locator=root%40workspace%3A.": ["node_modules/v"]},
    files: {...WORKSPACES, "vendor/v/package.json": JSON.stringify({name: "v"}), "node_modules/v": {link: "../vendor/v"}, "node_modules/.bin/v": {link: "../v/cli.js"}},
  });
  const got = derive(p, {linkDirectories: ["vendor/v"]});
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.bins, {});
  assert.deepEqual(got.links, {...WORKSPACE_LINKS, "node_modules/.bin/v": "../v/cli.js", "node_modules/v": "../vendor/v"});
  assert.deepEqual(got.directories, ["packages/app", "packages/backend", "vendor/v"]);
});

test("a link to nothing the tree or the directories account for fails naming it", () => {
  const p = project({state: WORKSPACE_STATE, files: {...WORKSPACES, "other/x.js": "x\n", "node_modules/.bin/stray": {link: "../../other/x.js"}}});
  assert.match(derive(p).errors.join("\n"), /the link node_modules\/\.bin\/stray points at other\/x\.js, which is neither in a package location nor a workspace or link: directory/);
});

test("a package named in build is refused by the derivation too, which hoistedRefusals refuses before any Yarn run", () => {
  const files = pkg("native", "1.0.0");
  const p = project({
    state: {...WORKSPACE_STATE, "native@npm:1.0.0": ["node_modules/native"]},
    files: {...WORKSPACES, ...under("node_modules/native", files)},
    install: {files: store("native-a", files), locators: {"node_modules/.store/native-a/package": "native@npm:1.0.0"}},
  });
  assert.match(derive(p, {build: ["native"]}).errors.join("\n"), /node_modules\/native \(native@npm:1\.0\.0\) is named in `build`, and a hoisted layout cannot hold a built package/);
  assert.deepEqual(derive(p).errors, []);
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
  const args = {root: p.root, installRoot: p.installRoot, installLocators: {}, installedAt: {}, workspaces: ["."], linkDirectories: [], build: [], yaml, executables: null};
  assert.throws(() => deriveTree({...args, kind: "hoisted", executables: undefined}), /needs `executables`/);
  assert.throws(() => deriveTree(args), /deriveTree needs kind/);
  assert.throws(() => deriveHoisted({...args, focus: "."}), /takes no focus/);
  assert.throws(() => deriveTree({...args, kind: "production"}), /needs the focused workspace/);
});

const refusals = (extra) => hoistedRefusals({
  hoisted: true,
  build: [],
  architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]},
  yarnrc: null,
  manifests: {".": {name: "root"}, "packages/app": {name: "app"}},
  yaml,
  ...extra,
});

test("hoisted with one named os, cpu and libc is accepted; without hoisted nothing is refused", () => {
  assert.deepEqual(refusals(), []);
  assert.deepEqual(refusals({hoisted: false, build: ["native"], architectures: {}, yarnrc: "nmMode: classic\n", manifests: {".": {bin: "x.js"}}}), []);
  assert.throws(() => refusals({hoisted: undefined}), /needs `hoisted`/);
  assert.throws(() => refusals({build: undefined}), /needs `build`/);
});

test("hoisted with build is refused naming the packages, since the layout is the install's unbuilt artifacts", () => {
  assert.match(refusals({build: ["native", "other"]}).join("\n"), /^`hoisted` is given with `build` \(native, other\), and the hoisted layout cannot hold a built package/m);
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

// The digest of a directory, computed here by the definition production.js
// and the README give, not by contentDigest: a depth-first walk, each
// directory's names in the order of their UTF-8 bytes, one JSON array per
// entry and a newline, hashed as UTF-8.
function digestOf(dir) {
  let text = "";
  const walk = (rel) => {
    const names = fs.readdirSync(path.join(dir, rel)).map((n) => Buffer.from(n, "utf8")).sort(Buffer.compare).map((b) => b.toString("utf8"));
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isSymbolicLink()) text += JSON.stringify(["l", r, fs.readlinkSync(path.join(dir, r))]) + "\n";
      else if (st.isDirectory()) {
        text += JSON.stringify(["d", r]) + "\n";
        walk(r);
      } else text += JSON.stringify(["f", crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, r))).digest("hex"), r]) + "\n";
    }
  };
  walk("");
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

// Names where the orders a digest could take part: a directory beside a
// file sharing its prefix and a character below `/` (lodash ships `fp/` and
// `fp.js`), U+FF61 and a character outside the Basic Multilingual Plane
// (UTF-8 puts U+FF61 first, UTF-16 the other), and names holding a newline
// and ` -> `, which an unescaped line would make ambiguous.
const ORDERED = {
  "fp.js": "module.exports = 1;\n",
  "fp/index.js": "module.exports = 2;\n",
  "\u{FF61}.js": "halfwidth\n",
  "\u{1F600}.js": "astral\n",
  "a\nb.js": "newline\n",
  "alias -> x": {link: "fp.js"},
};

test("a content digest is a depth-first walk with names in UTF-8 byte order, each entry a JSON line", () => {
  const dir = tmp("hoisted-digest-");
  write(dir, ORDERED);
  const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
  // The input written out by hand: fp's entries come before fp.js, U+FF61
  // before U+1F600, and the newline is escaped.
  const expected = [
    `["f","${sha("newline\n")}","a\\nb.js"]`,
    `["l","alias -> x","fp.js"]`,
    `["d","fp"]`,
    `["f","${sha("module.exports = 2;\n")}","fp/index.js"]`,
    `["f","${sha("module.exports = 1;\n")}","fp.js"]`,
    `["f","${sha("halfwidth\n")}","\u{FF61}.js"]`,
    `["f","${sha("astral\n")}","\u{1F600}.js"]`,
  ].map((l) => `${l}\n`).join("");
  assert.equal(contentDigest(dir), sha(Buffer.from(expected, "utf8")));
  assert.equal(digestOf(dir), contentDigest(dir));
});

test("a content digest depends on paths, bytes and link targets, and not on modes or where the directory is", () => {
  const spec = {"package.json": "{}", "lib/x.js": {content: "x\n", mode: 0o755}, "alias.js": {link: "lib/x.js"}, ...ORDERED};
  const a = tmp("hoisted-digest-"), b = tmp("hoisted-digest-");
  write(a, spec);
  write(b, spec);
  const base = contentDigest(a);
  assert.equal(base, digestOf(a));
  assert.equal(contentDigest(b), base);
  const changed = (edit) => {
    const c = tmp("hoisted-digest-");
    write(c, spec);
    edit(c);
    return contentDigest(c);
  };
  assert.notEqual(changed((c) => fs.writeFileSync(path.join(c, "package.json"), "{ }")), base, "bytes");
  assert.notEqual(changed((c) => { fs.unlinkSync(path.join(c, "alias.js")); fs.symlinkSync("package.json", path.join(c, "alias.js")); }), base, "link target");
  assert.notEqual(changed((c) => fs.renameSync(path.join(c, "lib"), path.join(c, "lub"))), base, "path");
  // A link named `a -> b` to `c` and one named `a` to `b -> c`.
  const one = tmp("hoisted-digest-"), two = tmp("hoisted-digest-");
  write(one, {"a -> b": {link: "c"}});
  write(two, {"a": {link: "b -> c"}});
  assert.notEqual(contentDigest(one), contentDigest(two), "escaping");
  // Modes are not part of it: the artifact's are its extraction's.
  assert.equal(changed((c) => fs.chmodSync(path.join(c, "lib/x.js"), 0o644)), base);
  assert.equal(changed((c) => fs.chmodSync(path.join(c, "package.json"), 0o555)), base);
});

test("the listing gives each location's store target and digest, then bins, links, directories, executables and those Yarn made executable, each a JSON line in UTF-8 byte order", () => {
  const layout = {
    packages: [
      {path: "node_modules/tool", target: "store/tool@1.0.0-aaaaaaaaaaaa", executables: ["cli.js"], madeExecutable: ["cli.js"]},
      {path: "node_modules/Z", target: "store/Z@1.0.0-bbbbbbbbbbbb", executables: [], madeExecutable: []},
      {path: "node_modules/a/node_modules/b", target: "store/b@1.0.0-cccccccccccc", executables: ["x.sh"], madeExecutable: []},
    ],
    contents: {"store/tool@1.0.0-aaaaaaaaaaaa": "1".repeat(64), "store/Z@1.0.0-bbbbbbbbbbbb": "2".repeat(64), "store/b@1.0.0-cccccccccccc": "3".repeat(64)},
    bins: {"node_modules/.bin/tool": "../tool/cli.js"},
    links: {"node_modules/app": "../packages/app"},
    directories: ["packages/app"],
  };
  assert.equal(hoistedListing(layout), [
    `["p","node_modules/Z","store/Z@1.0.0-bbbbbbbbbbbb","${"2".repeat(64)}"]`,
    `["p","node_modules/a/node_modules/b","store/b@1.0.0-cccccccccccc","${"3".repeat(64)}"]`,
    `["p","node_modules/tool","store/tool@1.0.0-aaaaaaaaaaaa","${"1".repeat(64)}"]`,
    `["b","node_modules/.bin/tool","../tool/cli.js"]`,
    `["l","node_modules/app","../packages/app"]`,
    `["d","packages/app"]`,
    `["x","node_modules/a/node_modules/b/x.sh"]`,
    `["x","node_modules/tool/cli.js"]`,
    `["m","node_modules/tool/cli.js"]`,
    "",
  ].join("\n"));
  // Within a kind, UTF-8 byte order: U+FF61 before U+1F600.
  const ordered = hoistedListing({packages: [], contents: {}, bins: {}, links: {}, directories: ["node_modules/\u{1F600}", "node_modules/\u{FF61}"]});
  assert.equal(ordered, `["d","node_modules/\u{FF61}"]\n["d","node_modules/\u{1F600}"]\n`);
  // Escaped: a bin named `a -> b` to `c` and one named `a` to `b -> c`, or
  // one whose name holds a newline, give listings of their own.
  const bins = (b) => hoistedListing({packages: [], contents: {}, bins: b, links: {}, directories: []});
  assert.notEqual(bins({"a -> b": "c"}), bins({"a": "b -> c"}));
  assert.equal(bins({"a\n[\"d\",\"x\"]": "c"}).split("\n").length, 2);
  assert.throws(() => hoistedListing({...layout, contents: {}}), /has no content digest/);
});
