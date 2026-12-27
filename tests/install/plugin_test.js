"use strict";
// rules_yarn's Yarn plugin (plugin.cjs), run by the pinned Yarn as the driver
// runs it: listed by path in the configuration the driver writes, with the
// driver's environment. The ground truth is what Yarn writes to disk, read
// back here with readlink, and the lockfile Yarn reads. The first projects
// need no registry: their packages are workspaces and `link:` directories;
// the last is installed from the fixture registry.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {installSettings, pluginOutput, yarnEnvironment} = require("../../yarn/private/install/driver.js");
const {OUTPUT_VERSION} = require("../../yarn/private/install/plugin.cjs");
const {DROPPED, FIELDS} = require("../../yarn/private/install/project.js");
const {checksumOf, readZip} = require("../../yarn/private/install/unpack.js");
const {CARRIED} = require("../../yarn/private/install/yarnrc.js");

const YARN = process.env.YARN_JS;
const PLUGIN = path.join(__dirname, "../../yarn/private/install/plugin.cjs");
const RC = ".rules-yarn-test.yml";

// A root with two workspaces, `a` depending on `b`, the root on `link:` to a
// directory that is no workspace, and `b` with an executable; the root and
// `a` with scripts, one of the root's not a string; locked by the pinned
// Yarn.
function project() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "plugin-")));
  for (const sub of ["home", "global", "cache", "tmp", "project/packages/a", "project/packages/b", "project/vendor/plain"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  const root = path.join(dir, "project");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({name: "root", private: true, workspaces: ["packages/*"], scripts: {"z-last": "true", build: "true", odd: 1}, dependencies: {plain: "link:./vendor/plain", a: "workspace:*"}}));
  fs.writeFileSync(path.join(root, "packages/a/package.json"), JSON.stringify({name: "a", version: "1.0.0", scripts: {test: "true"}, dependencies: {b: "workspace:*"}}));
  fs.writeFileSync(path.join(root, "packages/b/package.json"), JSON.stringify({name: "b", version: "1.0.0", bin: {"b-tool": "./tool.js"}}));
  fs.writeFileSync(path.join(root, "packages/b/tool.js"), "");
  yarn(dir, {enableNetwork: false}, ["install"], {YARN_ENABLE_IMMUTABLE_INSTALLS: "false"});
  fs.rmSync(path.join(root, "node_modules"), {recursive: true, force: true});
  return {dir, root};
}

// Yarn run in the project with `settings` as the install's own file and the
// driver's environment, with `extra` over it; throws on failure unless
// `allowFailure`.
function yarn(dir, settings, args, extra = {}, allowFailure = false) {
  fs.writeFileSync(path.join(dir, "project", RC), JSON.stringify(settings));
  const result = cp.spawnSync(process.execPath, [YARN, ...args], {
    cwd: path.join(dir, "project"),
    env: {...yarnEnvironment(dir, RC), ...extra},
    encoding: "utf8",
  });
  if (!allowFailure) assert.equal(result.status, 0, `yarn ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  return result;
}

const install = (dir, settings, allowFailure = false) => yarn(dir, settings, ["install", "--immutable", "--mode=skip-build"], {YARN_NODE_LINKER: "pnpm"}, allowFailure);
const withLayout = (file, plugin = PLUGIN) => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin, layout: file, platforms: [], verifyLinks: file === null ? null : true});

// Every link under the root's and the workspaces' node_modules, read from
// disk, by path under the project to its target, resolved under the project.
function linksOnDisk(root) {
  const out = {};
  for (const owner of [".", "packages/a", "packages/b"]) {
    const modules = path.join(root, owner, "node_modules");
    if (!fs.existsSync(modules)) continue;
    for (const name of fs.readdirSync(modules).filter((n) => !n.startsWith("."))) {
      const link = path.join(modules, name);
      out[path.relative(root, link)] = path.relative(root, path.resolve(modules, fs.readlinkSync(link)));
    }
  }
  return out;
}

test("the hook reports what the install laid out: each package where Yarn put it, its executables, and every link Yarn wrote", () => {
  const {dir, root} = project();
  const file = path.join(dir, "layout.json");
  install(dir, withLayout(file));
  const layout = pluginOutput(file, "layout", "");
  assert.equal(layout.version, OUTPUT_VERSION);
  const byLocation = Object.fromEntries(layout.packages.map((p) => [`${p.location} ${p.locator}`, [p.linkType, p.workspace, p.bin]]));
  assert.deepEqual(byLocation, {
    ". root@workspace:.": ["SOFT", true, {}],
    "packages/a a@workspace:packages/a": ["SOFT", true, {}],
    "packages/b b@workspace:packages/b": ["SOFT", true, {"b-tool": "./tool.js"}],
    "vendor/plain plain@link:./vendor/plain::locator=root%40workspace%3A.": ["SOFT", false, {}],
  });
  const reported = Object.fromEntries(layout.links.map((l) => [l.path, l.target]));
  assert.deepEqual(reported, linksOnDisk(root));
  assert.ok(Object.keys(reported).length >= 3, JSON.stringify(reported));
  for (const l of layout.links) assert.equal(l.path, `${l.owner === "." ? "" : `${l.owner}/`}node_modules/${l.name}`);
  // A script that is not a string is not one Yarn can run.
  assert.deepEqual(layout.workspaces, [".", "packages/a", "packages/b"]);
  assert.deepEqual(Object.keys(layout.architecture).sort(), ["cpu", "libc", "os"]);
  assert.equal(layout.architecture.os, process.platform);
});

test("without a layout path the hook writes nothing", () => {
  const {dir} = project();
  install(dir, installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: PLUGIN, layout: null, verifyLinks: null}));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".json")), []);
});

test("an install that fails runs no hook, so no layout is taken from it", () => {
  const {dir, root} = project();
  // A dependency the lockfile does not hold makes the immutable install fail.
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "packages/a/package.json"), "utf8"));
  manifest.dependencies.other = "link:../../vendor/other";
  fs.writeFileSync(path.join(root, "packages/a/package.json"), JSON.stringify(manifest));
  const file = path.join(dir, "layout.json");
  const result = install(dir, withLayout(file), true);
  assert.notEqual(result.status, 0);
  assert.throws(() => pluginOutput(file, "layout", ""), /wrote no layout/);
});

test("a plugin file that is missing stops Yarn before it installs", () => {
  const {dir} = project();
  const file = path.join(dir, "layout.json");
  const result = install(dir, withLayout(file, path.join(dir, "absent.cjs")), true);
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /Missing source for the absent plugin/);
  assert.equal(fs.existsSync(path.join(dir, "project", "node_modules")), false);
  assert.throws(() => pluginOutput(file, "layout", ""), /wrote no layout/);
});

test("a plugin that does not run the hook leaves no layout, which is refused", () => {
  const {dir} = project();
  const stub = path.join(dir, "stub.cjs");
  fs.writeFileSync(stub, `module.exports = {name: "stub", factory: (require) => {
  const {SettingsType} = require("@yarnpkg/core");
  return {configuration: {rulesYarnLayoutPath: {description: "", type: SettingsType.ABSOLUTE_PATH, default: null}, rulesYarnPlatforms: {description: "", type: SettingsType.STRING, isArray: true, default: []}, rulesYarnVerifyLinks: {description: "", type: SettingsType.BOOLEAN, default: true}}};
}};
`);
  const file = path.join(dir, "layout.json");
  install(dir, withLayout(file, stub));
  assert.throws(() => pluginOutput(file, "layout", ""), /^Error: rules_yarn's Yarn plugin wrote no layout, so Yarn did not run it$/);
});

// A field a later Yarn reads is on neither list until someone has decided
// whether an install depends on it.
test("the fields the pinned Yarn reads of a package.json are those an install keeps and those it is known to drop", () => {
  const {dir} = project();
  const recorder = path.join(dir, "recorder.cjs");
  const file = path.join(dir, "read.json");
  fs.writeFileSync(recorder, `module.exports = {name: "recorder", factory: (require) => {
  const read = new Set();
  new (require("@yarnpkg/core").Manifest)().load(new Proxy({}, {
    get: (_, field) => void read.add(String(field)),
    has: (_, field) => (read.add(String(field)), false),
    getOwnPropertyDescriptor: (_, field) => void read.add(String(field)),
    ownKeys: () => (read.add("every field"), []),
  }));
  require("node:fs").writeFileSync(${JSON.stringify(file)}, JSON.stringify([...read].sort()));
  return {};
}};
`);
  yarn(dir, {plugins: [recorder]}, ["config", "get", "nodeLinker"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), [...FIELDS, ...DROPPED].sort());
});

// Runs `rules-yarn-prepare` in the project; what it reports.
function prepare(dir, settings, standIns = {}) {
  const input = path.join(dir, "input.json");
  const output = path.join(dir, "output.json");
  fs.writeFileSync(input, JSON.stringify({settings: CARRIED, standIns}));
  fs.rmSync(output, {force: true});
  yarn(dir, settings, ["rules-yarn-prepare", "--input", input, "--output", output]);
  return pluginOutput(output, "preparation", "");
}

test("the prepare command reports each carried setting as Yarn does, packageExtensions with all it holds", () => {
  const {dir} = project();
  const own = withLayout(null);
  const carried = {packageExtensions: {"debug@*": {dependencies: {ms: "*"}, peerDependenciesMeta: {x: {optional: true}}}}, compressionLevel: 3, defaultProtocol: "npm:", enableTransparentWorkspaces: false, pnpmInstallConcurrency: 2, taskPoolConcurrency: 3};
  for (const settings of [own, {...own, ...carried}]) {
    const {settings: reported} = prepare(dir, settings);
    assert.deepEqual(Object.keys(reported), CARRIED);
    for (const key of CARRIED) assert.equal(reported[key], yarn(dir, settings, ["config", "get", key, "--json"]).stdout.trim(), key);
  }
  const {settings} = prepare(dir, {...own, ...carried});
  assert.deepEqual(JSON.parse(settings.packageExtensions), carried.packageExtensions);
  const other = structuredClone(carried);
  other.packageExtensions["debug@*"].dependencies.ms = "1";
  assert.notEqual(prepare(dir, {...own, ...other}).settings.packageExtensions, settings.packageExtensions);
});

test("the prepare command puts stand-ins in Yarn's cache, the same each time, under the names and with the checksums Yarn gives", () => {
  const {dir} = project();
  const standIns = {"@fx/scoped@npm:1.0.0": "1.0.0", "left@npm:2.0.0": "2.0.0", "lib@npm:1.0.0::__archiveUrl=https%3A%2F%2Fexample.com%2Flib.tgz": "1.0.0"};
  const cache = path.join(dir, "cache");
  const made = (level) => {
    fs.rmSync(cache, {recursive: true});
    const {checksums} = prepare(dir, {...withLayout(null), compressionLevel: level}, standIns);
    return {checksums, files: Object.fromEntries(fs.readdirSync(cache).filter((f) => f.endsWith(".zip")).sort().map((f) => [f, fs.readFileSync(path.join(cache, f))]))};
  };
  const stored = made(0);
  assert.deepEqual(made(0), stored);
  assert.notDeepEqual(made("mixed").checksums, stored.checksums);
  const held = Object.values(stored.checksums).sort();
  assert.deepEqual(Object.keys(stored.checksums), Object.keys(standIns));
  assert.deepEqual(Object.values(stored.files).map((zip) => checksumOf(zip, "10c0")).sort(), held);
  assert.deepEqual(Object.keys(stored.files).map((f) => f.replace(/-[0-9a-f]{10}-10c0\.zip$/, "")), ["@fx-scoped-npm-1.0.0", "left-npm-2.0.0", "lib-npm-1.0.0"]);
  const [scoped] = Object.values(stored.files);
  assert.deepEqual(readZip(scoped).filter((e) => !e.name.endsWith("/")).map((e) => [e.name, JSON.parse(e.data)]), [["node_modules/@fx/scoped/package.json", {name: "@fx/scoped", version: "1.0.0"}]]);
});

// The pin target's list: the lockfile's npm: entries as Yarn reads them.
test("the lockfile command lists each npm: entry with its name and version, and no other", () => {
  const {dir, root} = project();
  const lock = fs.readFileSync(path.join(root, "yarn.lock"), "utf8");
  const entry = (resolution) => `\n${JSON.stringify(resolution)}:\n  version: 1.0.0\n  resolution: ${JSON.stringify(resolution)}\n  languageName: node\n  linkType: hard\n`;
  fs.writeFileSync(path.join(root, "yarn.lock"), lock + [
    "is-number@npm:7.0.0",
    "@s/x@npm:1.0.0-beta.1",
    "lib@npm:1.0.0::__archiveUrl=https%3A%2F%2Fexample.com%2Flib.tgz",
    "lib@patch:lib@npm%3A1.0.0#./p.patch::version=1.0.0&hash=1&locator=root%40workspace%3A.",
    "git@https://github.com/org/git.git#commit=abc",
  ].map(entry).join(""));
  const output = path.join(dir, "npm.json");
  yarn(dir, installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: PLUGIN, layout: null, verifyLinks: null}), ["rules-yarn-lockfile", "--output", output]);
  assert.deepEqual(pluginOutput(output, "list", ""), {version: OUTPUT_VERSION, errors: [], npm: [
    {resolution: "@s/x@npm:1.0.0-beta.1", ident: "@s/x", version: "1.0.0-beta.1"},
    {resolution: "is-number@npm:7.0.0", ident: "is-number", version: "7.0.0"},
  ]});
});

// A project of registry packages, installed by the pinned Yarn from the
// fixture registry (tests/fixture_registry), so that the store layout is
// exercised: a scoped package, an alias, a cycle, platform packages of which
// the declared architectures disable some, one package with a peer placed at
// two locations by two dependents with other peers, and a workspace with a
// peer, which Yarn instantiates virtually.
const REGISTRY = path.join(__dirname, "../fixture_registry/fixture_registry.js");
let registry = null;
function registryUrl() {
  if (registry === null) {
    const state = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "registry-"));
    const child = cp.spawn(process.execPath, [REGISTRY, state], {stdio: "ignore"});
    registry = {child, port: null};
    const portFile = path.join(state, "port");
    const deadline = Date.now() + 20000;
    while (!(fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").trim() !== "")) {
      if (Date.now() > deadline) throw new Error("the fixture registry did not start");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    registry.port = fs.readFileSync(portFile, "utf8").trim();
  }
  return `http://127.0.0.1:${registry.port}`;
}
test.after(() => {
  if (registry !== null) registry.child.kill();
});

const ARCHITECTURES = {os: ["linux"], cpu: ["x64"], libc: ["glibc"]};
const PLATFORMS = ["darwin-arm64", "linux-arm64", "linux-x64", "win32-ia32"];
const registrySettings = (layout, plugins = [PLUGIN], verifyLinks = true) => ({
  ...installSettings({projectPlugins: [], requests: null, loopback: registryUrl(), architectures: ARCHITECTURES, plugin: PLUGIN, layout, platforms: PLATFORMS, verifyLinks: layout === null ? null : verifyLinks}),
  plugins: plugins.map((p) => ({path: p})),
});

function registryProject() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "plugin-registry-")));
  for (const sub of ["home", "global", "cache", "tmp", "project/packages/w"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  const root = path.join(dir, "project");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: "root", private: true, workspaces: ["packages/*"],
    dependencies: {"left": "1.0.0", "al": "npm:left@1.0.0", "@fx/scoped": "1.0.0", "tool": "1.0.0", "cyc-a": "1.0.0", "pb-one": "1.0.0", "pb-two": "1.0.0", "by-libc": "1.0.0", "w": "workspace:*"},
    optionalDependencies: {"elsewhere": "1.0.0", "not-musl": "1.0.0"},
  }));
  fs.writeFileSync(path.join(root, "packages/w/package.json"), JSON.stringify({name: "w", version: "1.0.0", peerDependencies: {left: "*"}, dependencies: {right: "1.0.0"}}));
  yarn(dir, registrySettings(null), ["install"], {YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_NODE_LINKER: "pnpm"});
  fs.rmSync(path.join(root, "node_modules"), {recursive: true, force: true});
  return {dir, root};
}

const installFrom = (dir, settings, allowFailure = false) => yarn(dir, settings, ["install", "--immutable", "--mode=skip-build"], {YARN_NODE_LINKER: "pnpm"}, allowFailure);

// Every entry of every `node_modules` under the project, the store's
// included, read from disk: a link by its path to its target, resolved, both
// under the project; anything else by its path to null.
function treeOnDisk(root) {
  const out = {};
  const read = (modules) => {
    if (!fs.existsSync(modules)) return;
    for (const name of fs.readdirSync(modules).filter((n) => !n.startsWith("."))) {
      const names = name.startsWith("@") ? fs.readdirSync(path.join(modules, name)).map((s) => `${name}/${s}`) : [name];
      for (const n of names) {
        const link = path.join(modules, n);
        out[path.relative(root, link)] = fs.lstatSync(link).isSymbolicLink() ? path.relative(root, path.resolve(path.dirname(link), fs.readlinkSync(link))) : null;
      }
    }
  };
  read(path.join(root, "node_modules"));
  read(path.join(root, "packages/w/node_modules"));
  const store = path.join(root, "node_modules/.store");
  for (const slug of fs.existsSync(store) ? fs.readdirSync(store) : []) read(path.join(store, slug, "node_modules"));
  return out;
}

test("the hook reports every link of an install from a registry, the store's included, as Yarn wrote them", () => {
  const {dir, root} = registryProject();
  const file = path.join(dir, "layout.json");
  installFrom(dir, registrySettings(file));
  const layout = pluginOutput(file, "layout", "");
  const reported = Object.fromEntries(layout.links.map((l) => [l.path, l.target]));
  // The witness: readlink over every node_modules Yarn wrote.
  assert.deepEqual(reported, treeOnDisk(root));
  // What the fixture registry's packages make of the tree, said without the
  // plugin: the alias is left's own package; the cycle links both ways; the
  // peer package sits at two locations, one per peer set; the platform
  // packages the architectures disable are still laid out.
  const at = (p) => reported[p];
  assert.equal(at("node_modules/al"), at("node_modules/left"));
  const cycA = at("node_modules/cyc-a");
  const cycB = reported[`${path.dirname(cycA)}/node_modules/cyc-b`];
  assert.equal(reported[`${path.dirname(cycB)}/node_modules/cyc-a`], cycA);
  const peerOf = (dependent) => reported[`${path.dirname(at(`node_modules/${dependent}`))}/node_modules/peerbin`];
  assert.notEqual(peerOf("pb-one"), peerOf("pb-two"));
  assert.ok(at("packages/w/node_modules/right").startsWith("node_modules/.store/right-npm-1.0.0"), at("packages/w/node_modules/right"));
  assert.ok(at("node_modules/w") === "packages/w", at("node_modules/w"));
  // Each with the platforms it is for, of those asked about, which may be none
  // of them; null for one of another libc, which no Bazel platform says.
  const disabled = layout.packages.filter((p) => p.disabled).map((p) => [p.locator, p.leftOutFor]);
  assert.deepEqual(Object.fromEntries(disabled), {
    "by-libc-musl@npm:1.0.0": null,
    "elsewhere@npm:1.0.0": ["darwin-arm64", "win32-ia32"],
    "not-musl@npm:1.0.0": ["linux-arm64"],
    "tool-darwin-arm64@npm:1.0.0": ["darwin-arm64"],
    "tool-darwin-x64@npm:1.0.0": [],
    "tool-linux-arm64@npm:1.0.0": ["linux-arm64"],
  });
  assert.ok(layout.packages.every((p) => p.disabled || p.leftOutFor === undefined));
  for (const p of layout.packages.filter((q) => q.disabled)) assert.ok(fs.existsSync(path.join(root, p.location)), p.location);
});

// A range Yarn takes as 1.0.0, longer than the 1024 characters a key may have.
const LONG = Array(200).fill("1.0.0").join(" || ");

// A plugin that records, at `file`, for each lockfile written under
// `lockfiles` whether it is the one Yarn's `Project.generateLockfile` gives
// for the resolutions it records, and the entries that were written twice.
const generated = (file, lockfiles) => `module.exports = {name: "generated", factory: (require) => {
  const fs = process.getBuiltinModule("node:fs"), path = process.getBuiltinModule("node:path");
  const {Project, structUtils} = require("@yarnpkg/core");
  const {parseSyml} = require("@yarnpkg/parsers");
  const own = Project.prototype.generateLockfile;
  const written = new Map();
  Project.prototype.generateLockfile = function () {
    // Yarn writes the project's own.
    if (Object.getPrototypeOf(this) === Project.prototype) return own.call(this);
    const entries = new Map();
    for (const [descriptor, locator] of this.storedResolutions) entries.set(locator, [...(entries.get(locator) ?? []), descriptor]);
    for (const [locator, descriptors] of entries) { const key = [locator, ...descriptors.sort()].join(); written.set(key, (written.get(key) ?? 0) + 1); }
    return own.call(this);
  };
  const hold = (project) => {
    const twice = [...written].filter(([, n]) => n > 1).map(([key]) => key);
    const same = {};
    for (const at of fs.readdirSync(${JSON.stringify(lockfiles)}, {recursive: true}).filter((f) => path.basename(f) === "yarn.lock")) {
      const text = fs.readFileSync(path.join(${JSON.stringify(lockfiles)}, at), "utf8");
      const keys = new Set(Object.keys(parseSyml(text)).flatMap((key) => key.split(/ *, */)));
      const storedResolutions = new Map([...project.storedResolutions].filter(([hash]) => keys.has(structUtils.stringifyDescriptor(project.storedDescriptors.get(hash)))));
      same[path.dirname(at)] = own.call(Object.create(project, {storedResolutions: {value: storedResolutions}})) === text;
    }
    fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({same, twice}));
  };
  return {hooks: {afterAllInstalled: hold}};
}};
`;

test("the hook writes a lockfile for each workspace's runs, which Yarn takes as it is for a project of the workspaces reached", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "plugin-runs-")));
  for (const sub of ["home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(dir, sub));
  const root = path.join(dir, "project");
  const manifests = {
    ".": {name: "root", private: true, workspaces: ["packages/*", "packages/outer/inner"], resolutions: {"tool": "1.0.0", "left@npm:1.0.0": "patch:left@npm%3A1.0.0#./left.patch"}},
    // Through peers, a peer dependency, an alias, a range `resolutions`
    // replaces and platform packages.
    "packages/a": {name: "a", dependencies: {peers: "workspace:*", right: "2.0.0", al: "npm:right@1.0.0", tool: "^1.0.0"}},
    "packages/peers": {name: "peers", peerDependencies: {right: "*"}, devDependencies: {right: "1.0.0"}},
    // Through a directory of another workspace, and two that need each other.
    "packages/b": {name: "b", dependencies: {vendored: "link:../c/vendored"}},
    "packages/c": {name: "c", dependencies: {d: "workspace:*", left: "1.0.0"}},
    // and by a range so long that Yarn writes its key in another form.
    "packages/d": {name: "d", devDependencies: {c: "workspace:*"}, dependencies: {"pb-one": "1.0.0", "right": LONG}},
    // Through the directory that holds it.
    "packages/outer": {name: "outer", dependencies: {"@fx/scoped": "1.0.0", right: "1.0.0"}},
    "packages/outer/inner": {name: "inner"},
    // Declared by a workspace that neither holds it nor is the root, and
    // reached by another through a dependency.
    "packages/declares": {name: "declares", workspaces: ["../../elsewhere/*"]},
    "elsewhere/declared": {name: "declared"},
    "packages/user": {name: "user", dependencies: {declared: "workspace:*", right: "2.0.0"}},
    // A patch of its own, beside its manifest.
    "packages/patches": {name: "patches", dependencies: {right: "patch:right@npm%3A2.0.0#./own.patch"}},
  };
  const write = (at, workspaces, lockfile) => {
    for (const workspace of workspaces) {
      fs.mkdirSync(path.join(at, workspace), {recursive: true});
      fs.writeFileSync(path.join(at, workspace, "package.json"), JSON.stringify(manifests[workspace]));
    }
    if (workspaces.includes("packages/c")) {
      fs.mkdirSync(path.join(at, "packages/c/vendored"));
      fs.writeFileSync(path.join(at, "packages/c/vendored/index.js"), "");
    }
    const patch = (was) => `diff --git a/index.js b/index.js\n--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-module.exports = '${was}';\n+module.exports = 'patched';\n`;
    fs.writeFileSync(path.join(at, "left.patch"), patch("left"));
    if (workspaces.includes("packages/patches")) fs.writeFileSync(path.join(at, "packages/patches/own.patch"), patch("right 2"));
    fs.writeFileSync(path.join(at, "yarn.lock"), lockfile);
  };
  write(root, Object.keys(manifests), "");
  yarn(dir, registrySettings(null), ["install"], {YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_NODE_LINKER: "pnpm"});
  const file = path.join(dir, "layout.json");
  const lockfiles = path.join(dir, "lockfiles");
  const comparing = path.join(dir, "generated.cjs");
  const compared = path.join(dir, "generated.json");
  fs.writeFileSync(comparing, generated(compared, lockfiles));
  installFrom(dir, {...registrySettings(file, [PLUGIN, comparing]), rulesYarnRunLockfiles: lockfiles});
  const {reached} = pluginOutput(file, "layout", "");
  const {same, twice} = JSON.parse(fs.readFileSync(compared, "utf8"));
  assert.deepEqual(same, Object.fromEntries(Object.keys(reached).map((workspace) => [workspace, true])));
  assert.deepEqual(twice, [], "an entry is written once for all the lockfiles it is in");
  assert.ok(fs.readFileSync(path.join(lockfiles, "packages/d/yarn.lock"), "utf8").includes("\n? \"right@npm:"), "the long range's key is not written in the other form");
  // One package at a version, or patched, for one workspace and not another,
  // and a patch of the project's.
  const rights = (workspace) => [...fs.readFileSync(path.join(lockfiles, workspace, "yarn.lock"), "utf8").matchAll(/^ {2}resolution: "(right@(?:npm:[^"]*|patch:.*(?=#)))/gm)].map((m) => m[1]);
  assert.deepEqual(["packages/outer", "packages/user", "packages/patches"].map(rights), [["right@npm:1.0.0"], ["right@npm:2.0.0"], ["right@npm:2.0.0", "right@patch:right@npm%3A2.0.0"]]);
  assert.match(fs.readFileSync(path.join(lockfiles, "packages/c/yarn.lock"), "utf8"), /^ {2}resolution: "left@patch:left@npm%3A1\.0\.0#/m);
  assert.deepEqual(reached, {
    ".": ["."],
    "elsewhere/declared": [".", "elsewhere/declared", "packages/declares"],
    "packages/a": [".", "packages/a", "packages/peers"],
    "packages/b": [".", "packages/b", "packages/c", "packages/d"],
    "packages/c": [".", "packages/c", "packages/d"],
    "packages/d": [".", "packages/c", "packages/d"],
    "packages/declares": [".", "packages/declares"],
    "packages/outer": [".", "packages/outer"],
    "packages/outer/inner": [".", "packages/outer", "packages/outer/inner"],
    "packages/patches": [".", "packages/patches"],
    "packages/peers": [".", "packages/peers"],
    "packages/user": [".", "elsewhere/declared", "packages/declares", "packages/user"],
  });
  // Yarn's own check that a lockfile is the one it would write, for the
  // project of those workspaces alone.
  for (const [workspace, workspaces] of Object.entries(reached)) {
    const lockfile = fs.readFileSync(path.join(lockfiles, workspace, "yarn.lock"), "utf8");
    fs.rmSync(root, {recursive: true});
    write(root, workspaces, lockfile);
    installFrom(dir, registrySettings(null));
    assert.equal(fs.readFileSync(path.join(root, "yarn.lock"), "utf8"), lockfile);
  }
});

test("the hook reports the platforms of each package only some have for an install that archives are made of, and for no other", () => {
  const {dir} = registryProject();
  const file = path.join(dir, "layout.json");
  const settings = registrySettings(file);
  installFrom(dir, settings);
  const {declared, conditional} = pluginOutput(file, "layout", "");
  assert.deepEqual([declared, conditional], [undefined, undefined]);
  fs.rmSync(file);
  installFrom(dir, {...settings, rulesYarnArchives: true});
  const archives = pluginOutput(file, "layout", "");
  const {os: [os_], cpu: [cpu], libc: [libc]} = settings.supportedArchitectures;
  assert.deepEqual(archives.declared, [`${os_}-${cpu}-${libc}`]);
  const tools = Object.entries(archives.conditional).filter(([name]) => name.startsWith("tool-")).map(([name, platforms]) => [name.replace(/-npm-.*/, ""), platforms]).sort();
  assert.deepEqual(tools.find(([name]) => name === `tool-${os_}-${cpu}`), [`tool-${os_}-${cpu}`, archives.declared]);
  assert.ok(tools.filter(([name]) => name !== `tool-${os_}-${cpu}`).every(([, platforms]) => platforms.length === 0), JSON.stringify(tools));
});

// A project whose workspace `w` has a development dependency on `right` that
// hides one of the range `hidden`, locked, and an install of it that archives
// are made of, with `plugin` listed before rules_yarn's and settings of its
// `own`. Workspace `x` has the same dependencies. `field` is the manifest's that
// holds the hidden one, and `name` what both are called, if not `right`.
// `resolvers` are the plugin's.
function installHiding(hidden, plugin = null, own = {}, field = "dependencies", name = "right", resolvers = "") {
  const {dir, root} = registryProject();
  const manifest = path.join(root, "packages/w/package.json");
  const both = {version: "1.0.0", dependencies: {left: "1.0.0"}, devDependencies: {[name]: "npm:right@1.0.0", tagged: "1.0.0"}};
  both[field] = {...both[field], [name]: hidden};
  fs.writeFileSync(manifest, JSON.stringify({name: "w", ...both}));
  fs.mkdirSync(path.join(root, "packages/x"));
  fs.writeFileSync(path.join(root, "packages/x/package.json"), JSON.stringify({name: "x", ...both}));
  yarn(dir, registrySettings(null), ["install"], {YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_NODE_LINKER: "pnpm"});
  fs.rmSync(path.join(root, "node_modules"), {recursive: true, force: true});
  const file = path.join(dir, "layout.json");
  const plugins = [PLUGIN];
  if (plugin !== null) {
    plugins.unshift(path.join(dir, "first.cjs"));
    fs.writeFileSync(plugins[0], `module.exports = {name: "first", factory: (require) => ({hooks: {${plugin}}, resolvers: [${resolvers}]})};`);
  }
  const result = installFrom(dir, {...registrySettings(file, plugins), rulesYarnArchives: true, ...own}, true);
  return {result, output: result.stdout + result.stderr, file};
}

for (const [range, why] of [
  ["catalog:", /default catalog not found or empty/],
  // Yarn throws a plain error for these.
  ["corp:x", /isn't supported by any available resolver/],
  ["patch:right", /Patch locators must explicitly define their source/],
  ["patch:right@50%#./a.patch", /URI malformed/],
]) test(`a dependency on \`${range}\` that a development one hides, which Yarn refuses, is reported with Yarn's reason, and the install succeeds`, () => {
  const {result, output, file} = installHiding(range);
  assert.equal(result.status, 0, output);
  const {packages, workspaces} = pluginOutput(file, "layout", "").graph;
  const w = packages[workspaces.w];
  assert.equal(w.manifest, "packages/w/package.json");
  assert.deepEqual(w.refused.map(({dependency}) => dependency), [`right@${range}`]);
  assert.match(w.refused[0].why, why);
  // The others are followed all the same.
  assert.ok(w.dependencies.some((position) => /^left-npm-/.test(packages[position].file)));
});

test("the dependencies a package has as optional ones are told apart, and none refused for its platform", () => {
  for (const field of ["dependencies", "optionalDependencies"]) {
    const {result, output, file} = installHiding("1.0.0", null, {}, field, "tool-darwin-arm64");
    assert.equal(result.status, 0, output);
    const {files, graph: {packages, workspaces}} = pluginOutput(file, "layout", "");
    const w = packages[workspaces.w];
    assert.deepEqual(w.refused, []);
    assert.equal(w.dependencies.length, 2);
    assert.deepEqual(w.optional.length, field === "optionalDependencies" ? 1 : 0);
    // No declared platform's, so the install fetches no file of it. An archive
    // may need the one that is not optional. The optional one's name leads to
    // another package without the optional entry.
    for (const position of w.optional) assert.equal(packages[position].file, null);
    assert.deepEqual(unfetched(files), field === "dependencies" ? ["tool-darwin-arm64@npm:1.0.0"] : []);
  }
});

const unfetched = (files) => Object.entries(files).filter(([, one]) => one.unfetched).map(([locator]) => locator);

// What an install of these workspaces that archives are made of reports, with
// the files in its cache.
function installOf(workspaces, own = {}, failure = null) {
  const {dir, root} = registryProject();
  const write = () => {
    for (const [name, fields] of Object.entries(workspaces)) {
      fs.mkdirSync(path.join(root, "packages", name), {recursive: true});
      fs.writeFileSync(path.join(root, "packages", name, "package.json"), JSON.stringify({name, version: "1.0.0", ...fields}));
    }
  };
  write();
  fs.writeFileSync(path.join(root, "a.patch"), "diff --git a/patched.txt b/patched.txt\nnew file mode 100644\n--- /dev/null\n+++ b/patched.txt\n@@ -0,0 +1 @@\n+patched\n");
  for (const [name, changed] of [["failing", "binary.txt"], ["gone", "gone.txt"]]) fs.writeFileSync(path.join(root, `${name}.patch`), `diff --git a/${changed} b/${changed}\n--- a/${changed}\n+++ b/${changed}\n@@ -1 +1 @@\n-not there\n+patched\n`);
  const file = path.join(dir, "layout.json");
  yarn(dir, {...registrySettings(null), ...own}, ["install"], {YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_NODE_LINKER: "pnpm"});
  fs.rmSync(path.join(root, "node_modules"), {recursive: true, force: true});
  // As the driver installs: with the manifests as they are written, which Yarn
  // has changed, and no file of a package left out.
  write();
  fs.rmSync(path.join(dir, "cache"), {recursive: true, force: true});
  const plugins = [PLUGIN];
  if (failure !== null) {
    // Before rules_yarn's hook, after Yarn's own fetch step.
    plugins.unshift(path.join(dir, "first.cjs"));
    fs.writeFileSync(plugins[0], `module.exports = {name: "first", factory: (require) => ({hooks: {async afterAllInstalled(project) {
      const {MessageName, ReportError} = require("@yarnpkg/core");
      project.configuration.makeFetcher = () => ({fetch: async () => { throw ${failure}; }});
    }}})};`);
  }
  const result = installFrom(dir, {...registrySettings(file, plugins), rulesYarnArchives: true, ...own}, failure !== null);
  if (failure !== null) return result;
  return {...pluginOutput(file, "layout", ""), dir};
}

const AIX = "tool-aix-arm64";
for (const [what, workspaces, expected, own] of [
  ["optional alone", {a: {optionalDependencies: {[AIX]: "1.0.0"}}}, []],
  ["also a dependency of the same workspace", {a: {dependencies: {[AIX]: "1.0.0"}, optionalDependencies: {[AIX]: "1.0.0"}}}, [`${AIX}@npm:1.0.0`]],
  ["also a development dependency", {a: {optionalDependencies: {[AIX]: "1.0.0"}, devDependencies: {[AIX]: "1.0.0"}}}, [`${AIX}@npm:1.0.0`]],
  ["also what `packageExtensions` gives", {a: {optionalDependencies: {[AIX]: "1.0.0"}}}, [`${AIX}@npm:1.0.0`], {packageExtensions: {"a@*": {dependencies: {[AIX]: "1.0.0"}}}}],
  ["marked so in `dependenciesMeta`", {a: {dependencies: {[AIX]: "1.0.0"}, devDependencies: {[AIX]: "1.0.0"}, dependenciesMeta: {[AIX]: {optional: true}}}}, []],
  ["hiding a dependency on another package", {a: {dependencies: {[AIX]: "npm:left@1.0.0"}, optionalDependencies: {[AIX]: "1.0.0"}}}, []],
  // Yarn visits `aix-user` first where it is optional, and takes what it
  // depends on as optional too.
  ["required by a package that is optional for the workspace Yarn visits first", {a: {optionalDependencies: {"aix-user": "1.0.0"}}, b: {dependencies: {"aix-user": "1.0.0"}}}, [`${AIX}@npm:1.0.0`]],
  ["required by a package that is optional for all", {a: {optionalDependencies: {"aix-user": "1.0.0"}}}, []],
]) test(`a package for no declared platform, optional and ${what}: the install names its file for archives only if one may need it`, () => {
  const {files, graph, conditional} = installOf(workspaces, own);
  assert.deepEqual(unfetched(files), expected);
  for (const locator of expected) {
    assert.deepEqual(conditional[files[locator].file], []);
    assert.ok(graph.packages.some(({file}) => file === files[locator].file));
  }
});

test("a patched package for no declared platform that a development dependency hides: the install makes its file, and succeeds without one when the patch does not apply", () => {
  const patched = {[AIX]: `patch:${AIX}@npm%3A1.0.0#~/a.patch`};
  // They change a line and a file the package does not have.
  const [failing, gone] = ["failing", "gone"].map((name) => ({[AIX]: `patch:${AIX}@npm%3A1.0.0#~/${name}.patch`}));
  for (const [workspaces, count, why] of [
    [{a: {dependencies: patched, devDependencies: {[AIX]: "npm:left@1.0.0"}}, b: {optionalDependencies: patched}}, 1],
    [{b: {optionalDependencies: patched}}, 0],
    [{a: {dependencies: failing, devDependencies: {[AIX]: "npm:left@1.0.0"}}, b: {optionalDependencies: failing}}, 0, /Cannot apply hunk #1/],
    [{a: {dependencies: gone, devDependencies: {[AIX]: "npm:left@1.0.0"}}, b: {optionalDependencies: gone}}, 0, /ENOENT: .*'\/node_modules\/tool-aix-arm64\/gone\.txt'/],
  ]) {
    const {files, graph, dir} = installOf(workspaces);
    assert.deepEqual(unfetched(files), []);
    // What an archive that needs one without a file says of it.
    const unmade = graph.packages.flatMap(({unmade}) => unmade ?? []);
    if (why === undefined) assert.deepEqual(unmade, []);
    else {
      assert.equal(unmade.length, 1);
      assert.match(unmade[0].locator, /^tool-aix-arm64@patch:tool-aix-arm64@npm%3A1\.0\.0#~\//);
      assert.match(unmade[0].why, why);
    }
    const made = Object.entries(files).filter(([locator]) => locator.startsWith(`${AIX}@patch:`));
    assert.equal(made.length, count);
    for (const [, {file}] of made) assert.ok(fs.readFileSync(path.join(dir, "cache", file)).includes("patched.txt"));
  }
});

for (const [what, error, message] of [
  ["a plain error", `new Error("not of a patch")`, /not of a patch/],
  ["a full disk", `Object.assign(new Error("ENOSPC: no space left on device, write"), {code: "ENOSPC"})`, /ENOSPC/],
  ["a missing file that is not the package's", `Object.assign(new Error("ENOENT: no such file or directory, open '/tmp/cache/node_modules/${AIX}/x'"), {code: "ENOENT"})`, /ENOENT/],
  ["another error Yarn reports", `new ReportError(MessageName.CACHE_CHECKSUM_MISMATCH, "another checksum")`, /another checksum/],
]) test(`${what} as the install makes the file of a hidden patched package fails the install`, () => {
  const patched = {[AIX]: `patch:${AIX}@npm%3A1.0.0#~/a.patch`};
  const {status, stdout, stderr} = installOf({a: {dependencies: patched, devDependencies: {[AIX]: "npm:left@1.0.0"}}, b: {optionalDependencies: patched}}, {}, error);
  assert.notEqual(status, 0, stdout + stderr);
  assert.match(stdout + stderr, message);
});

test("what is refused of the dependencies `packageExtensions` gives is told from what the manifest asks for", () => {
  const {result, output, file} = installHiding("catalog:", null, {packageExtensions: {"w@*": {dependencies: {tagged: "catalog:"}}}});
  assert.equal(result.status, 0, output);
  const {packages, workspaces} = pluginOutput(file, "layout", "").graph;
  const said = (refused) => refused.map(({dependency, extension}) => [dependency, extension]);
  assert.deepEqual(said(packages[workspaces.w].refused), [["right@catalog:", false], ["tagged@catalog:", true]]);
  assert.deepEqual(said(packages[workspaces.w].refusedEmpty), [["tagged@catalog:", true]]);
});

test("a plugin that fails, and does not refuse, on such a dependency fails the install with its own error", () => {
  const {result, output} = installHiding("crash:1", `async reduceDependency(d) { if (d.range === "crash:1") return d.no.such; return d; }`);
  assert.notEqual(result.status, 0, output);
  assert.match(output, /Cannot read properties of undefined \(reading 'such'\)/);
});

test("a resolver that fails, and does not refuse, on such a dependency fails the install with its own error", () => {
  const {result, output} = installHiding("crash:1", "", {}, "dependencies", "right", `class {
    supportsDescriptor(d) { return d.range === "crash:1"; }
    supportsLocator() { return false; }
    bindDescriptor(d) { return d.no.such; }
  }`);
  assert.notEqual(result.status, 0, output);
  assert.match(output, /Cannot read properties of undefined \(reading 'such'\)/);
});

test("a request refused for such a dependency is a refusal for each workspace, though a plugin makes it once and throws an error of its own", () => {
  const work = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "requests-"));
  const requests = path.join(work, "requests.json"), refused = path.join(work, "refused");
  fs.writeFileSync(requests, JSON.stringify({loopback: registryUrl(), served: {}, refused, used: path.join(work, "used")}));
  const {result, output, file} = installHiding("release:1", `async reduceDependency(d, project) {
    if (d.range !== "release:1") return d;
    const {httpUtils} = require("@yarnpkg/core");
    globalThis.release ??= httpUtils.get("https://data.example/release", {configuration: project.configuration}).catch((e) => { throw new Error("no release: " + e.message); });
    return await globalThis.release;
  }`, {rulesYarnRequests: requests});
  assert.equal(result.status, 0, output);
  assert.ok(!fs.existsSync(refused), "the install was told of a refused request");
  const {packages, workspaces} = pluginOutput(file, "layout", "").graph;
  for (const name of ["w", "x"]) assert.match(packages[workspaces[name]].refused[0].why, /^no release: rules_yarn refused the request to https:\/\/data\.example\/release/);
});

test("a package whose cache file is missing fails the install, naming it", () => {
  const {result, output} = installHiding("1.0.0", `async afterAllInstalled(project, {cache}) { const fs = require("node:fs"); for (const f of fs.readdirSync(cache.cwd)) if (f.startsWith("left-npm-")) fs.rmSync(cache.cwd + "/" + f); }`);
  assert.notEqual(result.status, 0, output);
  assert.match(output, /left@npm:1\.0\.0 has no file in Yarn's cache/);
});

// A plugin listed before rules_yarn's, whose hook changes the tree after Yarn
// linked it and before rules_yarn's hook reads it.
function tamper(dir, action) {
  const file = path.join(dir, "tamper.cjs");
  fs.writeFileSync(file, `const fs = require("node:fs");
const path = require("node:path");
module.exports = {name: "tamper", factory: () => ({hooks: {async afterAllInstalled(project) {
  const store = path.join(project.cwd, "node_modules", ".store");
  const slug = (prefix) => fs.readdirSync(store).find((n) => n.startsWith(prefix));
  const modules = path.join(store, slug("cyc-a-npm-1.0.0"), "node_modules");
  ${action}
}}})};
`);
  return file;
}

for (const [what, action, message] of [
  ["a link removed", `fs.unlinkSync(path.join(modules, "cyc-b"));`, /node_modules\/\.store\/cyc-a-npm-1\.0\.0[^/]*\/node_modules\/cyc-b is missing, though Yarn links/],
  ["a link pointing elsewhere", `fs.unlinkSync(path.join(modules, "cyc-b")); fs.symlinkSync(path.join("..", "..", slug("left-npm-1.0.0"), "package"), path.join(modules, "cyc-b"));`, /\/node_modules\/cyc-b links to node_modules\/\.store\/left-npm-1\.0\.0[^,]*, though Yarn links/],
  ["a link Yarn did not write", `fs.symlinkSync("../package", path.join(modules, "extra"));`, /\/node_modules\/extra is on disk, but Yarn gives .* no dependency extra/],
  ["a directory where a link belongs", `fs.unlinkSync(path.join(modules, "cyc-b")); fs.mkdirSync(path.join(modules, "cyc-b"));`, /\/node_modules\/cyc-b is not a link, though Yarn links/],
  ["a package's dependency directory removed", `fs.rmSync(modules, {recursive: true});`, /\/node_modules\/cyc-a is missing, though Yarn links/],
]) {
  test(`${what} in the store fails the install, naming it, and no layout is written`, () => {
    const {dir} = registryProject();
    const file = path.join(dir, "layout.json");
    const result = installFrom(dir, registrySettings(file, [tamper(dir, action), PLUGIN]), true);
    assert.notEqual(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(`${result.stdout}${result.stderr}`, /the installed tree is not the one Yarn laid out/);
    assert.match(`${result.stdout}${result.stderr}`, message);
    assert.equal(fs.existsSync(file), false);
  });
}

test("the link check is on when the configuration does not set it: the plugin's own default", () => {
  const {dir} = registryProject();
  const file = path.join(dir, "layout.json");
  const settings = registrySettings(file, [tamper(dir, `fs.symlinkSync("../package", path.join(modules, "extra"));`), PLUGIN]);
  delete settings.rulesYarnVerifyLinks;
  const result = installFrom(dir, settings, true);
  assert.notEqual(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(`${result.stdout}${result.stderr}`, /\/node_modules\/extra is on disk, but Yarn gives .* no dependency extra/);
  assert.equal(fs.existsSync(file), false);
});

// With the link check turned off, the hook holds no link to Yarn's model:
// a link Yarn did not write is reported as it is on disk and the install
// succeeds; an entry that is not a link is still refused, since the layout
// cannot carry it.
test("with the link check off, a link Yarn did not write is reported as it is on disk, and the install succeeds", () => {
  const {dir, root} = registryProject();
  const file = path.join(dir, "layout.json");
  const result = installFrom(dir, registrySettings(file, [tamper(dir, `fs.symlinkSync("../package", path.join(modules, "extra"));`), PLUGIN], false), true);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const layout = pluginOutput(file, "layout", "");
  const reported = Object.fromEntries(layout.links.map((l) => [l.path, l.target]));
  // The witness: readlink over every node_modules, the extra link included.
  assert.deepEqual(reported, treeOnDisk(root));
  const extra = Object.keys(reported).filter((p) => /^node_modules\/\.store\/cyc-a-npm-1\.0\.0[^/]*\/node_modules\/extra$/.test(p));
  assert.equal(extra.length, 1, Object.keys(reported).join("\n"));
});

test("with the link check off, an entry that is not a link still fails the install, and no layout is written", () => {
  const {dir} = registryProject();
  const file = path.join(dir, "layout.json");
  const result = installFrom(dir, registrySettings(file, [tamper(dir, `fs.unlinkSync(path.join(modules, "cyc-b")); fs.mkdirSync(path.join(modules, "cyc-b"));`), PLUGIN], false), true);
  assert.notEqual(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(`${result.stdout}${result.stderr}`, /\/node_modules\/cyc-b is not a link, so the layout cannot carry it/);
  assert.equal(fs.existsSync(file), false);
});

test("an install that links nothing reports no layout: update-lockfile is refused", () => {
  const {dir} = project();
  const file = path.join(dir, "layout.json");
  const result = yarn(dir, withLayout(file), ["install", "--mode=update-lockfile"], {YARN_NODE_LINKER: "pnpm"}, true);
  assert.notEqual(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(`${result.stdout}${result.stderr}`, /rules_yarn's layout is taken only from an install that links, not one in mode update-lockfile/);
  assert.equal(fs.existsSync(file), false);
});

// The build Yarn would run for each installed package, as the hook reports
// it, against what the fixture registry's packages say (fixture_registry.js):
// their scripts, whether they ship a binding.gyp, and their systems and CPUs.
// The architectures are AIX's on x64 and arm64: no test host is AIX, so that
// a package for AIX alone is installed but would be skipped by Yarn's own
// host check, and a package for x64 alone is installed for both CPUs.
test("the hook reports the build Yarn decides for each installed package, whatever host it runs on", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "plugin-builds-")));
  for (const sub of ["home", "global", "cache", "tmp", "project"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  const root = path.join(dir, "project");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({
    name: "root", private: true,
    dependencies: {"native": "1.0.0", "native-implicit": "1.0.0", "native-odd": "1.0.0", "native-unbound": "1.0.0", "native-broken": "1.0.0", "native-aix": "1.0.0", "native-x64": "1.0.0", "scripted": "1.0.0", "left": "1.0.0"},
    dependenciesMeta: {"native-broken": {built: false}, "native-unbound@1.0.0": {built: true}},
  }));
  const architectures = {os: ["aix"], cpu: ["x64", "arm64"], libc: ["glibc"]};
  const settings = (layout) => ({
    ...installSettings({projectPlugins: [], requests: null, loopback: registryUrl(), architectures, plugin: PLUGIN, layout, platforms: [], verifyLinks: layout === null ? null : true}),
    plugins: [{path: PLUGIN}],
  });
  yarn(dir, settings(null), ["install"], {YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_NODE_LINKER: "pnpm"});
  fs.rmSync(path.join(root, "node_modules"), {recursive: true, force: true});
  const file = path.join(dir, "layout.json");
  installFrom(dir, settings(file));
  const layout = pluginOutput(file, "layout", "");
  const builds = Object.fromEntries(layout.packages.filter((p) => p.ident !== undefined).map((p) => [`${p.ident}@${p.version}`, p.build]));
  const script = (name, command) => ({type: "script", name, command});
  const gyp = {type: "shellcode", command: "node-gyp rebuild"};
  assert.deepEqual(builds, {
    "left@1.0.0": {bindingGyp: false, incompatible: [], directives: []},
    "native@1.0.0": {bindingGyp: true, incompatible: [], directives: [script("install", "prebuild-install || node-gyp rebuild --release")]},
    "native-aix@1.0.0": {bindingGyp: true, incompatible: [], directives: [script("install", "node-gyp rebuild")]},
    "native-broken@1.0.0": {bindingGyp: true, incompatible: [], skipped: "native-broken@npm:1.0.0 lists build scripts, but its build has been explicitly disabled through configuration."},
    "native-implicit@1.0.0": {bindingGyp: true, incompatible: [], directives: [gyp]},
    "native-x64@1.0.0": {bindingGyp: true, incompatible: ["aix-arm64-glibc"], directives: [script("install", "node-gyp rebuild")]},
    "native-odd@1.0.0": {bindingGyp: true, incompatible: [], directives: [gyp]},
    "native-unbound@1.0.0": {bindingGyp: false, incompatible: [], directives: [script("install", "node-gyp rebuild")]},
    "node-gyp@13.0.0": {bindingGyp: false, incompatible: [], directives: []},
    "prebuild-install@7.0.0": {bindingGyp: false, incompatible: [], directives: []},
    "scripted@1.0.0": {bindingGyp: false, incompatible: [], directives: [script("postinstall", "node -e \"require('fs').writeFileSync('postinstall-ran', '')\"")]},
  });
  // Workspaces and soft links have no build to report.
  for (const p of layout.packages.filter((p) => p.linkType !== "HARD" || p.workspace)) assert.equal(p.build, undefined, p.locator);
});
