"use strict";
// rules_yarn's run plugin (yarn/private/run/plugin.cjs), run by the pinned
// Yarn in the run's environment. The ground truth is the pinned Yarn's own
// `yarn run` and its own pnpm linker, on the project as Yarn installed it,
// install state and all; the plugin runs on a copy of that project with no
// `.yarn` directory, as a package-script run has it, so nothing it does can
// come from Yarn's private state. The project is installed from the fixture
// registry (tests/fixture_registry): an `npm:` alias, a package with
// platform packages of which the declared architectures disable all but one,
// a package with a peer, instantiated once per peer set, a workspace with a
// peer, a workspace with a binary, a `link:` directory with one, and a binary
// in two versions, one at the root and the other in two workspaces, one of
// them reached by no other. The plugin runs on the copy as it is, and on
// copies pruned for each workspace as a run builds them
// (driver.buildProject): with the links of only the workspaces it reaches.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const driver = require("../../yarn/private/run/driver.js");
const {installSettings, yarnEnvironment} = require("../../yarn/private/install/driver.js");
const {LINKER} = require("../../yarn/private/run/plugin.cjs");

const YARN = process.env.YARN_JS;
const PLUGIN = path.join(__dirname, "../../yarn/private/run/plugin.cjs");
const RC = ".rules-yarn-test.yml";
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

// Only the linux/x64/glibc platform package of `tool` is enabled, so that the
// others are optional packages for another platform on every host.
const ARCHITECTURES = {os: ["linux"], cpu: ["x64"], libc: ["glibc"]};

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
};

// Prints the script's environment, one sorted line per variable.
const ENVDUMP = "node -e \"for (const k of Object.keys(process.env).sort()) console.log(k + '=' + process.env[k])\"";
// Prints each binary Yarn put on PATH for the script, with the command its
// wrapper runs.
const BINS = "node -e \"const fs = require('fs'), d = process.env.BERRY_BIN_FOLDER; for (const f of fs.readdirSync(d).sort()) console.log(f + ': ' + fs.readFileSync(d + '/' + f, 'utf8').trim().split('\\\\n').pop())\"";
const ARGS = "node -e \"console.log(JSON.stringify(process.argv.slice(1)))\"";

// The project, locked and installed by the pinned Yarn with the pnpm linker
// as yarn.install installs (installSettings, yarnEnvironment), from the
// fixture registry, at `<dir>/project`: Yarn's install state names that
// path, so the project stays there.
function install(dir) {
  for (const sub of ["home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  const root = path.join(dir, "project");
  writeJson(path.join(root, "package.json"), {
    name: "root", private: true, workspaces: ["packages/*"],
    dependencies: {"left": "1.0.0", "al": "npm:left@1.0.0", "tool": "1.0.0", "plain": "link:./vendor/plain", "a": "workspace:*", "scripted": "1.0.0", "bintool": "2.0.0"},
    scripts: {
      envdump: ENVDUMP,
      bins: BINS,
      call: "fx-tool && a-tool && node -p \"require('al') + ' ' + require('plain')\"",
      args: ARGS,
      fail: "echo failing && echo to-stderr >&2 && exit 7",
      nested: "yarn run args nested 'two words' && yarn workspace a run use && yarn --version && yarn config get nodeLinker",
    },
  });
  writeJson(path.join(root, "packages/w/package.json"), {
    name: "w", version: "1.0.0", bin: {"w-tool": "./w-tool.js"},
    peerDependencies: {left: "*"},
    dependencies: {right: "1.0.0", peerbin: "1.0.0", tl: "npm:tool@1.0.0"},
    scripts: {envdump: ENVDUMP, bins: BINS, call: "peerbin && fx-tool && w-tool && node -p \"require('tl') + ' ' + require('peerbin')\""},
  });
  fs.writeFileSync(path.join(root, "packages/w/w-tool.js"), "#!/usr/bin/env node\nconsole.log('w-tool ' + process.argv.slice(2).join(' '));\n");
  fs.writeFileSync(path.join(root, "packages/w/index.js"), "module.exports = 'w';\n");
  writeJson(path.join(root, "packages/a/package.json"), {
    name: "a", version: "1.0.0", bin: {"a-tool": "./a-tool.js"}, dependencies: {w: "workspace:*", left: "1.0.0"},
    scripts: {bins: BINS, use: "a-tool from-a && node -p \"require('w')\"", "w-bin": "w-tool from-a"},
  });
  fs.writeFileSync(path.join(root, "packages/a/a-tool.js"), "#!/usr/bin/env node\nconsole.log('a-tool ' + process.argv.slice(2).join(' '));\n");
  // Both on bintool 1.0.0, against the root's 2.0.0; nothing depends on c,
  // so a run of d's script does not reach it. own-older depends on another
  // version of itself.
  writeJson(path.join(root, "packages/c/package.json"), {name: "c", version: "1.0.0", dependencies: {bintool: "1.0.0", "own-older": "2.0.0"}});
  writeJson(path.join(root, "packages/d/package.json"), {name: "d", version: "1.0.0", dependencies: {bintool: "1.0.0"}, scripts: {show: "bintool", bins: BINS}});
  writeJson(path.join(root, "vendor/plain/package.json"), {name: "plain", version: "1.0.0", bin: {"plain-tool": "./tool.js"}});
  fs.writeFileSync(path.join(root, "vendor/plain/tool.js"), "#!/usr/bin/env node\nconsole.log('plain-tool');\n");
  fs.writeFileSync(path.join(root, "vendor/plain/index.js"), "module.exports = 'plain';\n");
  const settings = installSettings({projectPlugins: [], requests: null, loopback: registryUrl(), architectures: ARCHITECTURES, plugin: null, layout: null, verifyLinks: null});
  fs.writeFileSync(path.join(root, RC), JSON.stringify(settings));
  const yarn = (args, extra) => {
    const result = cp.spawnSync(process.execPath, [YARN, ...args], {cwd: root, env: {...yarnEnvironment(dir, RC), ...extra}, encoding: "utf8"});
    assert.equal(result.status, 0, `yarn ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  };
  yarn(["install", "--mode=update-lockfile"], {YARN_ENABLE_IMMUTABLE_INSTALLS: "false"});
  yarn(["install", "--immutable", "--mode=skip-build"], {});
  fs.rmSync(path.join(root, RC));
  return root;
}

const scratchDir = () => fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "run-scratch-")));

// The run's environment and home configuration (driver.js), in `scratch`;
// for Yarn's own run, with its pnpm linker selected and no plugin loaded.
function environment(scratch, own) {
  const rcName = ".rules-yarn-run-test.yml";
  fs.writeFileSync(path.join(scratch, rcName), "");
  const env = driver.runEnvironment({scratch, rcName, statePath: path.join(scratch, "install-state.gz"), ci: true, env: {}, mode: "action"});
  if (own) {
    env.YARN_NODE_LINKER = "pnpm";
    // Yarn's own run reads the state the install wrote, at the path a run
    // gives Yarn.
    env.YARN_INSTALL_STATE_PATH = path.join(scratch, "install-state.gz");
    fs.renameSync(path.join(scratch, "project/.yarn/install-state.gz"), env.YARN_INSTALL_STATE_PATH);
    fs.writeFileSync(path.join(env.HOME, ".yarnrc.yml"), "injectEnvironmentFiles: []\n");
  } else {
    fs.writeFileSync(path.join(env.HOME, ".yarnrc.yml"), driver.homeSettings(PLUGIN, null));
  }
  return env;
}

// What a run gave, with its scratch directory and the temporary directory of
// Yarn's binaries replaced, so that two runs compare.
function normalized(result, scratch) {
  const clean = (text) => text
    .split(scratch).join("<SCRATCH>")
    .replace(/\/xfs-[0-9a-f]+/g, "/xfs-<BIN>");
  return {status: result.status, stdout: clean(result.stdout), stderr: clean(result.stderr)};
}

// The store of a project Yarn installed, with each package where yarn.install
// puts it, `<store>/<slug>/node_modules/<name>`, in place of Yarn's own link
// there to `<store>/<slug>/package`, and every link leading to it there. Gives
// a text with each package's place in Yarn's store as its place in this one. A
// package whose link of its own name leads to another version stays.
const LINKED = /\.store\/([^/]+)\/package$/;
function namePackages(project) {
  const store = path.join(project, "node_modules/.store");
  const names = new Map();
  for (const slug of fs.readdirSync(store)) {
    const {name} = JSON.parse(fs.readFileSync(path.join(store, slug, "package/package.json"), "utf8"));
    const at = path.join(store, slug, "node_modules", name);
    if (path.resolve(path.dirname(at), fs.readlinkSync(at)) !== path.join(store, slug, "package")) continue;
    names.set(slug, name);
    fs.unlinkSync(at);
    fs.renameSync(path.join(store, slug, "package"), at);
  }
  const relink = (modules) => {
    for (const entry of fs.readdirSync(modules, {withFileTypes: true})) {
      const at = path.join(modules, entry.name);
      if (entry.isDirectory() && entry.name.startsWith("@")) relink(at);
      if (!entry.isSymbolicLink()) continue;
      const [, slug] = LINKED.exec(path.resolve(modules, fs.readlinkSync(at))) ?? [];
      if (!names.has(slug)) continue;
      fs.unlinkSync(at);
      fs.symlinkSync(path.relative(modules, path.join(store, slug, "node_modules", names.get(slug))), at);
    }
  };
  for (const slug of fs.readdirSync(store)) relink(path.join(store, slug, "node_modules"));
  for (const ws of [".", ...fs.readdirSync(path.join(project, "packages")).map((w) => `packages/${w}`)]) {
    if (fs.existsSync(path.join(project, ws, "node_modules"))) relink(path.join(project, ws, "node_modules"));
  }
  return (text) => text.replace(/(node_modules\/\.store\/([^/]+))\/package(?![^/\s"'])/g, (at, directory, slug) => (names.has(slug) ? `${directory}/node_modules/${names.get(slug)}` : at));
}

let shared = null;
function setup() {
  if (shared !== null) return shared;
  // Yarn's own run is on the installed project; the plugin's on a copy, as
  // yarn.install lays it out, without `.yarn`.
  const own = {scratch: scratchDir()};
  own.project = install(own.scratch);
  const plugin = {scratch: scratchDir()};
  plugin.project = path.join(plugin.scratch, "project");
  fs.cpSync(own.project, plugin.project, {recursive: true, verbatimSymlinks: true});
  fs.rmSync(path.join(plugin.project, ".yarn"), {recursive: true, force: true});
  const named = namePackages(plugin.project);
  shared = {
    named,
    own: {...own, env: environment(own.scratch, true)},
    plugin: {...plugin, env: environment(plugin.scratch, false)},
  };
  return shared;
}

// The workspaces each workspace's target reaches: its own, those it links,
// and the root, which encloses them all (written out from the manifests
// above).
const REACH = {
  ".": [".", "packages/a", "packages/w"],
  "packages/a": [".", "packages/a", "packages/w"],
  "packages/w": [".", "packages/w"],
  "packages/d": [".", "packages/d"],
};

// The files under `dir`, by path relative to it, without `node_modules`,
// `.yarn` or the directories in `skip`.
function filesUnder(dir, skip = []) {
  const out = [];
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel))) {
      const child = rel === "" ? name : `${rel}/${name}`;
      if (name === "node_modules" || name === ".yarn" || skip.includes(child)) continue;
      if (fs.statSync(path.join(dir, child)).isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk("");
  return out;
}

// A copy of the installed project as a run of `workspace`'s script builds
// it (driver.buildProject), from a listing like the one its workspace
// target gives: the files and dependency links of the workspaces it
// reaches, and every store directory, the store linked from the install's.
const pruned = new Map();
function prunedFor(workspace) {
  if (pruned.has(workspace)) return pruned.get(workspace);
  const {plugin: own} = setup();
  const scratch = scratchDir();
  const project = path.join(scratch, "project");
  const store = path.join(own.scratch, "store");
  if (!fs.existsSync(store)) fs.cpSync(path.join(own.project, "node_modules/.store"), store, {recursive: true, verbatimSymlinks: true});
  const manifests = filesUnder(own.project, ["packages"]).filter((f) => f === "package.json")
    .concat(fs.readdirSync(path.join(own.project, "packages")).map((w) => `packages/${w}/package.json`));
  const entries = [];
  for (const ws of REACH[workspace]) {
    const dir = ws === "." ? own.project : path.join(own.project, ws);
    const prefix = ws === "." ? "" : `${ws}/`;
    for (const f of filesUnder(dir, ["packages", "yarn.lock", RC])) {
      if (!f.endsWith("package.json") || f.startsWith("vendor/")) entries.push({kind: "file", relative: `${prefix}${f}`, execPath: path.join(dir, f)});
    }
    const modules = path.join(dir, "node_modules");
    for (const name of fs.readdirSync(modules).filter((n) => !n.startsWith("."))) {
      entries.push({kind: "link", relative: `${prefix}node_modules/${name}`, execPath: path.join(modules, name), target: fs.readlinkSync(path.join(modules, name))});
    }
  }
  for (const slug of fs.readdirSync(store)) entries.push({kind: "store", relative: `node_modules/.store/${slug}`, execPath: path.join(store, slug)});
  driver.buildProject({
    project, entries,
    manifests: manifests.map((m) => [m, path.join(own.project, m)]),
    lockfile: path.join(own.project, "yarn.lock"),
    extras: [], locate: (p) => p, mode: "action", workspaceName: "_main",
  });
  const side = {scratch, project, env: environment(scratch, false)};
  pruned.set(workspace, side);
  return side;
}

function yarnIn(side, workspace, args) {
  const cwd = workspace === "." ? side.project : path.join(side.project, workspace);
  return normalized(cp.spawnSync(process.execPath, [YARN, ...args], {cwd, env: side.env, encoding: "utf8"}), side.scratch);
}

// Yarn's `yarn run <script>` on the installed project, and the plugin's
// `yarn rules-yarn-run <workspace> <script>` on its copy, and on the copy
// pruned for the workspace.
function both(workspace, script, args = []) {
  const {own, plugin, named} = setup();
  const theirs = yarnIn(own, workspace, ["run", script, ...args]);
  return {
    own: {...theirs, stdout: named(theirs.stdout), stderr: named(theirs.stderr)},
    plugin: yarnIn(plugin, workspace, ["rules-yarn-run", workspace, script, ...args]),
    pruned: yarnIn(prunedFor(workspace), workspace, ["rules-yarn-run", workspace, script, ...args]),
  };
}

// The differences a script can see: the `nodeLinker` setting, which the run
// sets in the environment; and where a workspace's peer instance is, which
// Yarn's pnpm linker gives as a path in Yarn's virtual filesystem and the
// run's as the workspace's directory (the case below).
const linkerLine = (text) => text.replace(`YARN_NODE_LINKER=${LINKER}`, "YARN_NODE_LINKER=pnpm");
const virtualWorkspace = (text) => text.replace(/\.yarn\/__virtual__\/w-virtual-[0-9a-f]+\/1\/packages\/w\//g, "packages/w/");

test("a workspace's script runs as `yarn run` runs it: the same environment, binaries, arguments, output and status", () => {
  const cases = [
    [".", "envdump"], [".", "bins"], [".", "call"], [".", "args", ["a", "b c", "--flag", "--", "d", "$HOME"]], [".", "fail"],
    ["packages/w", "envdump"], ["packages/w", "bins"], ["packages/w", "call"],
    ["packages/a", "bins"], ["packages/a", "use"],
    ["packages/d", "show"], ["packages/d", "bins"],
  ];
  for (const [workspace, script, args] of cases) {
    const {own, plugin, pruned: cut} = both(workspace, script, args);
    assert.notEqual(own.stdout, "", `${workspace} ${script}: Yarn's own run printed nothing:\n${own.stderr}`);
    const expected = {...own, stdout: virtualWorkspace(own.stdout)};
    assert.deepEqual({...plugin, stdout: linkerLine(plugin.stdout)}, expected, `${workspace} ${script}`);
    assert.deepEqual({...cut, stdout: linkerLine(cut.stdout)}, expected, `${workspace} ${script}, pruned`);
  }
});

// A workspace the run does not reach has no node_modules in the run's tree;
// its dependency on bintool 1.0.0, the version the run's workspace uses
// too, must not be taken from the root's link, which is 2.0.0.
test("each workspace gets its own version of a dependency the root has in another, also beside a workspace the run does not reach", () => {
  const {own, plugin, pruned: cut} = both("packages/d", "show");
  assert.equal(own.stdout, "bintool 1.0.0\n", own.stderr);
  assert.equal(plugin.stdout, "bintool 1.0.0\n", plugin.stderr);
  assert.equal(cut.stdout, "bintool 1.0.0\n", cut.stderr);
  assert.ok(!fs.existsSync(path.join(prunedFor("packages/d").project, "packages/c/node_modules")), "the pruned copy holds the unreached workspace's links");
  // The root's own is 2.0.0.
  const root = yarnIn(setup().plugin, ".", ["rules-yarn-run", ".", "bins"]);
  assert.match(root.stdout, /^bintool: .*bintool-npm-2\.0\.0-[0-9a-f]+\/node_modules\/bintool\/cli\.js/m);
});

test("each binary is the one Yarn gives: a dependency's, an alias's, a peer instance's and a workspace's, its own and a dependency's", () => {
  const {plugin} = both("packages/w", "call");
  assert.equal(plugin.status, 0, plugin.stderr);
  assert.match(plugin.stdout, /^peerbin right 1$/m);
  assert.match(plugin.stdout, /^tool cli$/m);
  assert.match(plugin.stdout, /^w-tool $/m);
  assert.match(plugin.stdout, /^tool peerbin right 1$/m);
  const root = both(".", "call").plugin;
  assert.equal(root.status, 0, root.stderr);
  assert.match(root.stdout, /^a-tool $/m);
  assert.match(root.stdout, /^left plain$/m);
});

// Where the run parts from Yarn's own: a workspace with peers is resolved
// once per dependent's peer set, and Yarn's pnpm linker places each such
// instance at a path inside Yarn's virtual filesystem
// (`.yarn/__virtual__/…`), which no process outside Yarn can open, so Yarn's
// own `yarn run` cannot run the workspace's binary from that dependent. The
// run's linker places every instance of a workspace at the workspace's
// directory, as Yarn's script API places a workspace itself
// (scriptUtils, `initializePackageEnvironment`), and the binary runs.
test("a binary of a workspace with peers runs from a dependent, which Yarn's own pnpm linker cannot do", () => {
  const {own, plugin} = both("packages/a", "w-bin");
  assert.notEqual(own.status, 0);
  assert.match(own.stderr, /Cannot find module '<SCRATCH>\/project\/\.yarn\/__virtual__\/w-virtual-[0-9a-f]+\/1\/packages\/w\/w-tool\.js'/);
  assert.equal(plugin.status, 0, plugin.stderr);
  assert.equal(plugin.stdout, "w-tool from-a\n");
});

test("a `yarn` a script runs is the same Yarn with the same linker, and writes its install state outside the project root", () => {
  const {own, plugin} = both(".", "nested");
  assert.equal(plugin.status, 0, plugin.stderr);
  assert.deepEqual({...plugin, stdout: plugin.stdout.replace(new RegExp(`^${LINKER}$`, "m"), "pnpm")}, own);
  // A script that reads Yarn's configuration sees the run's linker.
  assert.match(plugin.stdout, new RegExp(`^${LINKER}$`, "m"));
  const {plugin: side} = setup();
  assert.ok(!fs.existsSync(path.join(side.project, ".yarn")), "a nested yarn wrote into the project root");
  assert.ok(fs.existsSync(path.join(side.scratch, "install-state.gz")), "the nested yarn wrote no install state at the run's installStatePath");
});

test("the installed tree may be read-only: the plugin's own run writes nothing", () => {
  const {plugin} = setup();
  const store = path.join(plugin.project, "node_modules/.store");
  const chmod = (mode) => cp.execFileSync("chmod", ["-R", mode, store]);
  chmod("a-w");
  try {
    const {own, plugin: result} = both("packages/w", "call");
    assert.deepEqual(result, own);
  } finally {
    chmod("u+w");
  }
});

// A plugin of the test's own, loaded beside the run plugin, that asks the
// selected linker where every resolved package is and which package owns
// each of the given locations: on the installed project, Yarn's pnpm linker
// with its install state; on the copy, the run plugin's linker.
function probe(side, queries) {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "probe-"));
  const file = path.join(dir, "probe.cjs");
  const out = path.join(dir, "out.json");
  fs.writeFileSync(file, `module.exports = {name: "probe", factory: (require) => {
  const {BaseCommand} = require("@yarnpkg/cli");
  const {Configuration, Project, ThrowReport, structUtils} = require("@yarnpkg/core");
  const {npath, ppath} = require("@yarnpkg/fslib");
  const {Option} = require("clipanion");
  const fs = require("fs");
  class Probe extends BaseCommand {
    static paths = [["probe"]];
    queries = Option.Rest();
    async execute() {
      const configuration = await Configuration.find(this.context.cwd, this.context.plugins);
      const {project} = await Project.find(configuration, this.context.cwd);
      if (configuration.get("nodeLinker") === "pnpm") await project.restoreInstallState();
      else await project.resolveEverything({lockfileOnly: true, report: new ThrowReport()});
      const opts = {project, report: new ThrowReport()};
      const any = [...project.storedPackages.values()][0];
      const linker = configuration.getLinkers().find((l) => l.supportsPackage(any, opts));
      const rel = (p) => ppath.relative(project.cwd, p) || ".";
      const locations = {};
      for (const pkg of project.storedPackages.values()) {
        try {
          locations[structUtils.stringifyLocator(pkg)] = rel(await linker.findPackageLocation(pkg, opts));
        } catch (e) {
          locations[structUtils.stringifyLocator(pkg)] = {error: String(e.message), code: e.code === undefined ? null : e.code};
        }
      }
      const locators = {};
      for (const q of this.queries) {
        const at = q.startsWith("/") ? q : ppath.join(project.cwd, q) + (q.endsWith("/") ? "/" : "");
        const found = await linker.findPackageLocator(at, opts);
        locators[q] = found === null ? null : typeof found === "string" ? found : structUtils.stringifyLocator(found);
      }
      fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({locations, locators}));
    }
  }
  return {commands: [Probe]};
}};
`);
  const home = path.join(side.env.HOME, ".yarnrc.yml");
  const saved = fs.readFileSync(home, "utf8");
  const settings = side.env.YARN_NODE_LINKER === "pnpm" ? {injectEnvironmentFiles: [], plugins: [{path: file}]} : {...JSON.parse(saved), plugins: [...JSON.parse(saved).plugins, {path: file}]};
  fs.writeFileSync(home, JSON.stringify(settings));
  try {
    const result = cp.spawnSync(process.execPath, [YARN, "probe", ...queries], {cwd: side.project, env: side.env, encoding: "utf8"});
    assert.equal(result.status, 0, `yarn probe failed:\n${result.stdout}${result.stderr}`);
    return JSON.parse(fs.readFileSync(out, "utf8"));
  } finally {
    fs.writeFileSync(home, saved);
  }
}

// Locations to ask the owner of: workspaces, a nested directory in one, a
// `link:` directory, an installed package and a file in one, a link into the
// store, a directory in the project that is no package, and one outside it.
function queriesFor(project) {
  const store = fs.readdirSync(path.join(project, "node_modules/.store"));
  const left = store.find((n) => n.startsWith("left-npm-"));
  const peerbin = store.filter((n) => n.startsWith("peerbin-"));
  return [
    ".", "./", "packages/w", "packages/w/", "packages/a/sub", "vendor/plain", "vendor/plain/",
    `node_modules/.store/${left}/package`, `node_modules/.store/${left}/package/`, `node_modules/.store/${left}/package/index.js`,
    ...peerbin.map((n) => `node_modules/.store/${n}/package`),
    "node_modules/left", "node_modules/left/", "vendor", "/",
  ];
}

test("the linker gives every package the location Yarn's pnpm linker gives it, named as the install names it, and fails for one Yarn did not install", () => {
  const {own, plugin, named} = setup();
  const theirs = probe(own, []);
  const ours = probe(plugin, []);
  const placed = (r) => Object.fromEntries(Object.entries(r.locations).map(([k, v]) => [k, typeof v === "string" ? named(v) : "not installed"]));
  assert.deepEqual(Object.keys(ours.locations).filter((k) => String(ours.locations[k]).endsWith("/package")), ["own-older@npm:2.0.0"]);
  // But for a workspace's peer instance, which Yarn's pnpm linker places in
  // Yarn's virtual filesystem and the run's at the workspace's directory
  // (the case above).
  const virtualWorkspace = Object.keys(theirs.locations).filter((k) => /^w@virtual:.*#workspace:packages\/w$/.test(k));
  assert.equal(virtualWorkspace.length, 1, JSON.stringify(Object.keys(theirs.locations)));
  assert.match(theirs.locations[virtualWorkspace[0]], /^\.yarn\/__virtual__\/w-virtual-[0-9a-f]+\/1\/packages\/w$/);
  assert.equal(ours.locations[virtualWorkspace[0]], "packages/w");
  assert.deepEqual(placed(ours), {...placed(theirs), [virtualWorkspace[0]]: "packages/w"});
  // A package with a peer has an original Yarn does not install, besides
  // its peer instances; the linker fails for it, as the pnpm linker does,
  // never with the code that would let Yarn skip it.
  const failed = Object.entries(ours.locations).filter(([, v]) => typeof v !== "string");
  assert.ok(failed.some(([k]) => k === "peerbin@npm:1.0.0"), JSON.stringify(failed));
  for (const [locator, {error, code}] of failed) {
    assert.equal(code, null, locator);
    assert.match(error, /is not in the installed node_modules tree/, locator);
  }
  // Platform packages the architectures disable are laid out, and found.
  assert.match(ours.locations["tool-darwin-arm64@npm:1.0.0"], /^node_modules\/\.store\/tool-darwin-arm64-npm-1\.0\.0-[0-9a-f]+\/node_modules\/tool-darwin-arm64$/);
});

// Yarn asks a linker which package owns a location when a `yarn` command
// starts in a directory whose nearest package.json is no workspace's
// (Project.find, `findLocatorForLocation(`${packageCwd}/`, {strict:
// true})`). The run's linker answers as Yarn's pnpm linker does with its
// state: only store packages are recorded, so a workspace, a `link:`
// directory, a link and a directory that is no package give null, and so
// does a package's own directory asked with a trailing slash, as Yarn asks.
test("the linker finds the package owning a location as Yarn's pnpm linker does", () => {
  const {own, plugin, named} = setup();
  const asked = queriesFor(own.project);
  const theirs = probe(own, asked);
  const queries = asked.map(named);
  const ours = probe(plugin, queries);
  assert.deepEqual(ours.locators, Object.fromEntries(Object.entries(theirs.locators).map(([q, found]) => [named(q), found])));
  const store = (prefix) => queries.find((q) => q.startsWith(`node_modules/.store/${prefix}`));
  const left = store("left-npm-").replace(/\/$/, "");
  const peerbins = queries.filter((q) => q.startsWith("node_modules/.store/peerbin-"));
  assert.deepEqual(ours.locators, {
    ...Object.fromEntries(queries.map((q) => [q, null])),
    [left]: "left@npm:1.0.0", [`${left}/index.js`]: "left@npm:1.0.0",
    ...Object.fromEntries(peerbins.map((q) => [q, ours.locators[q]])),
  });
  for (const q of peerbins) assert.match(ours.locators[q], /^peerbin@virtual:[0-9a-f]+#npm:1\.0\.0$/);
});

test("in a run's pruned tree, a store package the run does not reach owns no location", () => {
  const side = prunedFor("packages/d");
  const right = fs.readdirSync(path.join(side.project, "node_modules/.store")).find((n) => n.startsWith("right-npm-1.0.0-"));
  const left = fs.readdirSync(path.join(side.project, "node_modules/.store")).find((n) => n.startsWith("left-npm-"));
  const [rightAt, leftAt] = [`node_modules/.store/${right}/node_modules/right`, `node_modules/.store/${left}/node_modules/left`];
  assert.deepEqual(probe(side, [rightAt, leftAt]).locators, {[rightAt]: null, [leftAt]: "left@npm:1.0.0"});
});

test("a package missing from the tree fails the run, naming it: the tree does not match the lockfile", () => {
  const {plugin} = setup();
  const store = path.join(plugin.project, "node_modules/.store");
  const disabled = fs.readdirSync(store).find((n) => n.startsWith("tool-darwin-x64-npm-"));
  const tool = fs.readdirSync(store).find((n) => n.startsWith("tool-npm-"));
  const aside = path.join(plugin.scratch, "aside");
  fs.mkdirSync(aside);
  try {
    // A platform package for another platform, with no binary, missing:
    // Yarn never asks where it is to run a script, so the script runs.
    fs.renameSync(path.join(store, disabled), path.join(aside, disabled));
    const {own, plugin: result} = both(".", "call");
    assert.deepEqual(result, own);
    assert.match(probe(plugin, []).locations["tool-darwin-x64@npm:1.0.0"].error, /tool-darwin-x64@npm:1\.0\.0 is not in the installed node_modules tree/);
    // A dependency with a binary missing: the run fails.
    fs.renameSync(path.join(store, tool), path.join(aside, tool));
    const failed = both(".", "call").plugin;
    assert.notEqual(failed.status, 0);
    assert.match(failed.stdout + failed.stderr, /tool@npm:1\.0\.0 is not in the installed node_modules tree/);
    // Its link missing too, and a package of its name above the project
    // root, where Node.js would look next: nothing there is the project's.
    fs.renameSync(path.join(plugin.project, "node_modules/tool"), path.join(aside, "link"));
    fs.mkdirSync(path.join(plugin.scratch, "node_modules"));
    fs.cpSync(path.join(aside, tool, "node_modules/tool"), path.join(plugin.scratch, "node_modules/tool"), {recursive: true});
    const above = both(".", "call").plugin;
    assert.notEqual(above.status, 0);
    assert.match(above.stdout + above.stderr, /tool@npm:1\.0\.0 is not in the installed node_modules tree/);
  } finally {
    fs.rmSync(path.join(plugin.scratch, "node_modules"), {recursive: true, force: true});
    if (fs.existsSync(path.join(aside, "link"))) fs.renameSync(path.join(aside, "link"), path.join(plugin.project, "node_modules/tool"));
    for (const name of fs.readdirSync(aside)) fs.renameSync(path.join(aside, name), path.join(store, name));
  }
});

test("the command runs only from the directory of the workspace it names, with the run's linker", () => {
  const {plugin} = setup();
  const elsewhere = yarnIn(plugin, ".", ["rules-yarn-run", "packages/w", "call"]);
  assert.notEqual(elsewhere.status, 0);
  assert.match(elsewhere.stdout, /rules-yarn-run runs in the directory of the workspace it names: packages\/w is .*packages\/w, and it ran in .*project, which is workspace \./);
  const missing = yarnIn(plugin, "packages/w", ["rules-yarn-run", "packages/w", "nope"]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /packages\/w has no script named nope/);
  const other = {...plugin, env: {...plugin.env, YARN_NODE_LINKER: "pnpm"}};
  const wrong = yarnIn(other, "packages/w", ["rules-yarn-run", "packages/w", "call"]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stdout, new RegExp(`rules-yarn-run needs nodeLinker "${LINKER}", not "pnpm"`));
});

test("Yarn cannot install while the run plugin is loaded: in a run's tree, it refuses before it resolves anything", () => {
  for (const side of [setup().plugin, prunedFor("packages/d")]) {
    const result = normalized(cp.spawnSync(process.execPath, [YARN, "install"], {cwd: side.project, env: side.env, encoding: "utf8"}), side.scratch);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /rules_yarn's run plugin is loaded, so Yarn cannot install here/);
    assert.doesNotMatch(result.stdout, /Resolution step/);
  }
});

// Yarn 4.18.0's commands that look for workspaces through the whole project,
// and so would pass over those a narrowed run lacks.
const WHOLE_PROJECT = [
  ["workspaces", "list"], ["workspaces", "foreach", "-A", "exec", "true"], ["workspaces", "foreach", "-W", "exec", "true"], ["workspaces", "foreach", "-R", "run", "a:b"],
  ["constraints"], ["constraints", "--fix"], ["constraints", "query", "workspace(X)."], ["constraints", "source"],
  ["dedupe"], ["dedupe", "--check"], ["info", "-A"], ["npm", "audit", "--all"],
  ["why", "left"], ["explain", "peer-requirements"], ["version", "check"], ["version", "apply", "--all"], ["version", "patch", "--all", "--deferred"],
];

test("in a run of the reached workspaces alone, Yarn refuses each command that looks through the whole project, and no other", () => {
  const {plugin} = setup();
  const home = fs.mkdtempSync(path.join(plugin.scratch, "home-"));
  const refusals = path.join(home, "refusals");
  fs.writeFileSync(path.join(home, ".yarnrc.yml"), driver.homeSettings(PLUGIN, {project: plugin.project, refusals}));
  const narrowed = {...plugin, env: {...plugin.env, HOME: home}};
  const refused = /looks for workspaces through the whole project, and this run has only those its own reaches/;
  for (const args of WHOLE_PROJECT) {
    const result = yarnIn(narrowed, "packages/w", args);
    assert.notEqual(result.status, 0, args.join(" "));
    assert.match(result.stdout, refused, args.join(" "));
    assert.match(result.stdout, /`reached_workspaces_only`/);
    assert.match(fs.readFileSync(refusals, "utf8"), new RegExp(`^yarn ${args[0]}`), args.join(" "));
    fs.rmSync(refusals);
    assert.doesNotMatch(yarnIn(plugin, "packages/w", args).stdout, refused, args.join(" "));
  }
  // Through another command, and from another directory.
  assert.match(yarnIn(narrowed, "packages/w", ["workspace", "a", "constraints"]).stdout, refused);
  assert.match(yarnIn(narrowed, "packages/w", ["--cwd", "../..", "constraints"]).stdout, refused);
  fs.rmSync(refusals);
  for (const args of [["--version"], ["info"], ["bin"], ["config", "get", "nodeLinker"], ["workspace", "a", "exec", "true"], ["constraints", "--help"], ["rules-yarn-run", "packages/w", "call"]]) {
    const result = yarnIn(narrowed, "packages/w", args);
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stdout}${result.stderr}`);
  }
  assert.ok(!fs.existsSync(refusals));
  // A project the script makes, inside the run's or apart from it, is not the
  // one that lacks workspaces.
  for (const made of [fs.mkdtempSync(path.join(plugin.scratch, "made-")), path.join(plugin.project, "packages/w/fixture")]) {
    fs.mkdirSync(path.join(made, "one"), {recursive: true});
    fs.writeFileSync(path.join(made, "package.json"), '{"name": "made", "workspaces": ["one"]}');
    fs.writeFileSync(path.join(made, "one/package.json"), '{"name": "one"}');
    fs.writeFileSync(path.join(made, "yarn.lock"), "");
    const own = yarnIn({...narrowed, project: made}, ".", ["workspaces", "list"]);
    assert.equal(own.status, 0, own.stdout);
    assert.match(own.stdout, /one$/m);
    assert.ok(!fs.existsSync(refusals));
    fs.rmSync(made, {recursive: true});
  }
  // A copy of the run's lacks what the run's does, whichever of its two files
  // the script has changed.
  for (const changed of ["package.json", "yarn.lock"]) {
    const copy = path.join(home, `copy-${changed}`);
    fs.cpSync(plugin.project, copy, {recursive: true, verbatimSymlinks: true, filter: (from) => path.basename(from) !== "node_modules"});
    fs.appendFileSync(path.join(copy, changed), "\n");
    assert.match(yarnIn({...narrowed, project: copy}, ".", ["workspaces", "list"]).stdout, refused, changed);
    fs.rmSync(refusals);
  }
  // The run's own, named in another letter case, where that names it.
  const upper = path.join(path.dirname(plugin.project), path.basename(plugin.project).toUpperCase());
  if (fs.existsSync(upper)) {
    assert.match(yarnIn(narrowed, ".", ["--cwd", upper, "constraints"]).stdout, refused);
    fs.rmSync(refusals);
  }
  // The run's own, named through a link.
  const link = path.join(home, "link");
  fs.symlinkSync(plugin.project, link);
  assert.match(yarnIn(narrowed, ".", ["--cwd", link, "constraints"]).stdout, refused);
  // A tool that starts Yarn with another home folder leaves the plugin behind.
  const elsewhere = {...narrowed, env: {...narrowed.env, HOME: fs.mkdtempSync(path.join(plugin.scratch, "home-"))}};
  const listed = yarnIn(elsewhere, "packages/w", ["workspaces", "list"]);
  assert.equal(listed.status, 0, listed.stdout);
  assert.match(listed.stdout, /packages\/w$/m);
});
