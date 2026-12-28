"use strict";
// The run driver's own steps: the scratch project root it builds from a
// workspace target's listing, the environment it gives Yarn, the command and
// configuration it starts Yarn with, and how it copies outputs out.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const driver = require("../../yarn/private/run/driver.js");
const {LINKER} = require("../../yarn/private/run/plugin.cjs");

const PLUGIN = path.join(__dirname, "../../yarn/private/run/plugin.cjs");

function tmp(name) {
  return fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), `${name}-`)));
}

function write(file, text, mode = 0o444) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

// A stand-in for an install repository's tree as an action sees it: copied
// files (read-only, as Bazel leaves outputs), Yarn's links into the project
// and to the store, and one store package.
function installTree() {
  const root = tmp("tree");
  write(path.join(root, "package.json"), '{"name": "root"}');
  write(path.join(root, "packages/a/package.json"), '{"name": "a"}');
  write(path.join(root, "packages/a/index.js"), "module.exports = 1;\n");
  write(path.join(root, "packages/a/run.sh"), "#!/bin/sh\n", 0o555);
  write(path.join(root, "node_modules/.store/dep-npm-1.0.0-abc/package/index.js"), "module.exports = 'dep';\n");
  fs.mkdirSync(path.join(root, "packages/a/node_modules"), {recursive: true});
  fs.symlinkSync("../../../node_modules/.store/dep-npm-1.0.0-abc/package", path.join(root, "packages/a/node_modules/dep"));
  fs.symlinkSync("../../b", path.join(root, "packages/a/node_modules/b"));
  const lockfile = path.join(root, "yarn.lock");
  write(lockfile, "# lock\n");
  const manifests = path.join(root, "manifests");
  write(path.join(manifests, "root.json"), '{"name": "root"}');
  write(path.join(manifests, "a.json"), '{"name": "a"}');
  write(path.join(manifests, "b.json"), '{"name": "b"}');
  const prefix = "../repo/";
  const entry = (kind, relative) => JSON.stringify([kind, prefix + relative, path.join(root, relative)]);
  const target = (relative, to) => JSON.stringify(["target", relative, to]);
  const listing = [
    entry("file", "package.json"),
    entry("file", "packages/a/package.json"),
    entry("file", "packages/a/index.js"),
    entry("file", "packages/a/run.sh"),
    entry("link", "packages/a/node_modules/dep"),
    entry("link", "packages/a/node_modules/b"),
    entry("store", "node_modules/.store/dep-npm-1.0.0-abc/package"),
    target("packages/a/node_modules/dep", "../../../node_modules/.store/dep-npm-1.0.0-abc/package"),
    target("packages/a/node_modules/b", "../../b"),
  ].join("\n") + "\n";
  return {
    root,
    lockfile,
    prefix,
    listing,
    manifests: [["package.json", path.join(manifests, "root.json")], ["packages/a/package.json", path.join(manifests, "a.json")], ["packages/b/package.json", path.join(manifests, "b.json")]],
  };
}

function build(tree, overrides = {}) {
  const project = path.join(tmp("scratch"), "project");
  const directories = driver.buildProject({
    project,
    entries: driver.readListing(tree.listing, tree.prefix),
    manifests: tree.manifests,
    lockfile: tree.lockfile,
    extras: [],
    locate: (p) => p,
    mode: "action",
    workspaceName: "_main",
    ...overrides,
  });
  return overrides.directories ? directories : project;
}

test("the project root holds every workspace's package.json, writable copies, Yarn's links as they are, and the store as its one link out", () => {
  const tree = installTree();
  const project = build(tree);
  assert.equal(fs.readFileSync(path.join(project, "packages/b/package.json"), "utf8"), '{"name": "b"}');
  assert.equal(fs.readFileSync(path.join(project, "yarn.lock"), "utf8"), "# lock\n");
  for (const file of ["packages/a/index.js", "packages/a/run.sh"]) {
    const stat = fs.lstatSync(path.join(project, file));
    assert.ok(stat.isFile() && stat.mode & 0o200, `${file} is a writable file`);
  }
  assert.ok(fs.statSync(path.join(project, "packages/a/run.sh")).mode & 0o100, "run.sh keeps its executable bit");
  assert.equal(fs.readlinkSync(path.join(project, "packages/a/node_modules/b")), "../../b");
  assert.equal(fs.realpathSync(path.join(project, "packages/a/node_modules/b")), path.join(project, "packages/b"));
  assert.equal(fs.readlinkSync(path.join(project, "node_modules/.store")), path.join(tree.root, "node_modules/.store"));
  assert.equal(require(path.join(project, "packages/a/node_modules/dep")), "dep");
});

test("a package.json among the sources that differs from the one the install read is refused", () => {
  const tree = installTree();
  tree.manifests[1] = ["packages/a/package.json", path.join(tree.root, "manifests/b.json")];
  assert.throws(() => build(tree), /packages\/a\/package\.json among the sources differs from the one the install read/);
});

test("a listing entry outside the install repository, or a directory outside the store, is refused", () => {
  assert.throws(() => driver.readListing(JSON.stringify(["file", "../other/x", "x"]) + "\n", "../repo/"), /is not in the install repository/);
  const tree = installTree();
  tree.listing += JSON.stringify(["directory", "../repo/packages/a/dir", path.join(tree.root, "packages/a")]) + "\n";
  assert.throws(() => build(tree), /packages\/a\/dir is a directory/);
});

test("a link leads where the listing says, whatever the one on disk does, and one it says nothing of is refused", () => {
  const tree = installTree();
  // As Bazel leaves it on Windows.
  const link = path.join(tree.root, "packages/a/node_modules/b");
  fs.rmSync(link);
  fs.symlinkSync(path.join(tree.root, "packages/b"), link);
  assert.equal(fs.realpathSync(path.join(build(tree), "packages/a/node_modules/b")).endsWith(path.join("project", "packages", "b")), true);
  tree.listing = tree.listing.split("\n").filter((line) => !line.includes('"../../b"')).join("\n");
  assert.throws(() => build(tree), /does not say where the link packages\/a\/node_modules\/b leads/);
});

test("a link's kind is that of what it leads to, and an account Windows does not let make one is told how it may", (t) => {
  const made = [];
  const denied = Object.assign(new Error("EPERM: operation not permitted, symlink"), {code: "EPERM"});
  t.mock.method(fs, "symlinkSync", (target, to, kind) => {
    made.push(kind);
    if (kind === "file") throw denied;
  });
  driver.makeLink("../package", "/p/node_modules/dep", "node_modules/dep", "win32");
  assert.throws(() => driver.makeLink("../dep/bin.js", "/p/node_modules/.bin/dep", "node_modules/.bin/dep", "win32"), /does not let this account make the symbolic link node_modules\/\.bin\/dep; turn on Developer Mode/);
  assert.throws(() => driver.makeLink("../dep/bin.js", "/p/node_modules/.bin/dep", "node_modules/.bin/dep", "linux"), denied);
  assert.deepEqual(made, ["junction", "file", "file"]);
});

test("on Windows the environment has what its programs need, in place of a POSIX host's", () => {
  const scratch = tmp("env");
  const options = {scratch, rcName: ".rc.yml", statePath: "/s", ci: true, fixedInAnyCase: [], mode: "action", platform: "win32"};
  const env = driver.runEnvironment({...options, env: {EXTRA: "1"}, host: {SystemRoot: "C:\\Windows", SECRET: "x"}});
  assert.equal(env.PATH, `${path.dirname(process.execPath)};C:\\Windows\\System32;C:\\Windows`);
  assert.equal(env.ComSpec, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(env.EXTRA, "1");
  assert.equal(env.SECRET, undefined);
  for (const name of ["TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) assert.ok(fs.statSync(env[name]).isDirectory() && env[name].startsWith(scratch), name);
  assert.throws(() => driver.runEnvironment({...options, env: {Temp: "x", extra: "1"}, host: {SystemRoot: "C:\\Windows"}}), /`env` sets Temp, which the run fixes on Windows/);
  assert.throws(() => driver.runEnvironment({...options, env: {}, host: {}}), /SystemRoot is not set/);
  // What the rules take because only its case is not a fixed name's.
  const spelled = {...options, ci: false, env: {node_options: "--inspect", ci: "1"}, fixedInAnyCase: ["node_options", "ci"], host: {SystemRoot: "C:\\Windows"}};
  assert.throws(() => driver.runEnvironment(spelled), /`env` sets node_options and ci, which the run fixes on Windows/);
  assert.equal(driver.runEnvironment({...spelled, platform: "linux"}).ci, "1");
  // A name that means nothing elsewhere is the script's own there.
  assert.equal(driver.runEnvironment({...options, platform: "linux", env: {Temp: "x"}, host: {}}).Temp, "x");
});

test("a project path Windows would read as another is refused there", () => {
  for (const name of ["assets\\..\\config.json", "a\\b", "C:x", "a/file:stream", "node_modules./x", "a /b", "a/b."]) {
    assert.throws(() => driver.checkName(name, "win32"), /which Windows takes for another path/, name);
    driver.checkName(name, "linux");
  }
  for (const name of ["a/b.txt", ".config/x", "a/..b"]) driver.checkName(name, "win32");
});

test("a path that the disk leads into node_modules under another name is refused", () => {
  // As a short name does on Windows (`NODE_M~1`); a link here.
  const project = tmp("short");
  fs.mkdirSync(path.join(project, "node_modules"));
  fs.symlinkSync("node_modules", path.join(project, "NODE_M~1"), "junction");
  assert.throws(() => driver.checkOutputs(project, [["NODE_M~1/x", "o", "file"]], new Map()), /is, or is under, a node_modules directory/);
});

test("an extra input and an output are held to the names of the host", (t) => {
  const file = path.join(tmp("name"), "x");
  fs.writeFileSync(file, "x");
  t.mock.property(process, "platform", "win32");
  assert.throws(() => build(installTree(), {extras: [["packages/a/gen\\x", file]]}), /which Windows takes for another path/);
  assert.throws(() => driver.checkOutputs("/nowhere", [["gen\\x", "o", "file"]], new Map()), /which Windows takes for another path/);
});

test("in a test, each entry is found by its runfiles path", () => {
  assert.equal(driver.rlocation("../repo/packages/a/index.js", "_main"), "repo/packages/a/index.js");
  assert.equal(driver.rlocation("packages/a/x.txt", "_main"), "_main/packages/a/x.txt");
});

test("the environment holds nothing of the driver's own, the run's settings win, and CI is set unless the rule says not", () => {
  process.env.RULES_YARN_TEST_HOST = "host";
  process.env.COREPACK_ROOT = "/host/corepack";
  const scratch = tmp("env");
  const env = driver.runEnvironment({scratch, rcName: ".rc.yml", statePath: "/s", ci: true, env: {EXTRA: "1", YARN_ENABLE_NETWORK: "1"}, mode: "action"});
  assert.equal(env.RULES_YARN_TEST_HOST, undefined);
  assert.equal(env.COREPACK_ROOT, undefined);
  assert.equal(env.EXTRA, "1");
  assert.equal(env.YARN_ENABLE_NETWORK, "0");
  assert.equal(env.CI, "true");
  assert.equal(env.HOME, path.join(scratch, "home"));
  assert.equal(env.YARN_RC_FILENAME, ".rc.yml");
  assert.equal(env.YARN_INSTALL_STATE_PATH, "/s");
  assert.equal(env.YARN_NODE_LINKER, LINKER);
  assert.equal(env.PATH, `${path.dirname(process.execPath)}:/usr/bin:/bin`);
  assert.ok(fs.statSync(env.TMPDIR).isDirectory());
  assert.equal(driver.runEnvironment({scratch, rcName: ".rc.yml", statePath: "/s", ci: false, env: {}, mode: "action"}).CI, undefined);
  // The mode is given, never assumed.
  assert.throws(() => driver.runEnvironment({scratch, rcName: ".rc.yml", statePath: "/s", ci: true, env: {}}), /runEnvironment needs the run's mode/);
});

test("outputs are copied with their modes; a missing output, one of the wrong kind and a link in one are refused", () => {
  const project = tmp("project");
  write(path.join(project, "w/out.txt"), "out\n", 0o644);
  write(path.join(project, "w/dist/bin/tool"), "#!/bin/sh\n", 0o755);
  const out = tmp("out");
  driver.copyOutputs(project, [["w/out.txt", path.join(out, "out.txt"), "file"], ["w/dist", path.join(out, "dist"), "directory"]], (p) => p);
  assert.equal(fs.readFileSync(path.join(out, "out.txt"), "utf8"), "out\n");
  assert.ok(fs.statSync(path.join(out, "dist/bin/tool")).mode & 0o100);

  fs.symlinkSync("tool", path.join(project, "w/dist/bin/alias"));
  assert.throws(
    () => driver.copyOutputs(project, [["w/dist", path.join(tmp("out"), "dist"), "directory"]], (p) => p),
    /w\/dist\/bin\/alias is a symbolic link/,
  );
  assert.throws(() => driver.copyOutputs(project, [["w/none.txt", path.join(out, "none.txt"), "file"]], (p) => p), /the script did not write w\/none\.txt/);
  assert.throws(() => driver.copyOutputs(project, [["w/dist", path.join(out, "x"), "file"]], (p) => p), /declared in `outs` but is not a file/);
});

test("a yarn.lock among the workspace target's files is refused: the lockfile is the one the install laid the tree out from", () => {
  const tree = installTree();
  write(path.join(tree.root, "yarn.lock.copy"), "# another lock\n");
  tree.listing += JSON.stringify(["file", tree.prefix + "yarn.lock", path.join(tree.root, "yarn.lock.copy")]) + "\n";
  assert.throws(() => build(tree), /yarn\.lock is among the workspace target's files/);
});

// Every synchronous call of `node:fs` that `work` makes, by name. One the host
// has not, as `lchmodSync` outside macOS, is there with no function.
function fileCalls(t, work) {
  const calls = [];
  const mocks = Object.keys(fs).filter((name) => name.endsWith("Sync") && typeof fs[name] === "function").map((name) => {
    const original = fs[name];
    const counted = (call) => function (...args) {
      calls.push(name);
      return call.apply(this, args);
    };
    const mock = t.mock.method(fs, name, counted(original));
    // `fs.realpathSync.native` is a function of its own.
    if (original.native) fs[name].native = counted(original.native);
    return mock;
  });
  try {
    work();
  } finally {
    for (const {mock} of mocks) mock.restore();
  }
  return calls;
}

test("the work of building the project does not grow with the number of installed packages and the links between them", (t) => {
  const calls = (packages) => {
    const tree = installTree();
    for (let i = 0; i < packages; i++) {
      const relative = `node_modules/.store/more-npm-${i}.0.0-abc/package`;
      const link = `node_modules/.store/more-npm-${i}.0.0-abc/node_modules/dep`;
      write(path.join(tree.root, relative, "index.js"), "");
      fs.mkdirSync(path.dirname(path.join(tree.root, link)), {recursive: true});
      fs.symlinkSync("../../dep-npm-1.0.0-abc/package", path.join(tree.root, link));
      for (const entry of [relative, link]) tree.listing += JSON.stringify(["store", tree.prefix + entry, path.join(tree.root, entry)]) + "\n";
    }
    return fileCalls(t, () => build(tree)).sort();
  };
  const few = calls(1);
  assert.ok(few.includes("symlinkSync"), "the calls are seen");
  assert.deepEqual(calls(100), few);
});

test("a listed package that is not there fails the script that loads it", () => {
  const tree = installTree();
  fs.rmSync(path.join(tree.root, "node_modules/.store/dep-npm-1.0.0-abc"), {recursive: true});
  const project = build(tree);
  const {status, stderr} = cp.spawnSync(process.execPath, ["-e", 'require("dep")'], {cwd: path.join(project, "packages/a"), encoding: "utf8"});
  assert.notEqual(status, 0);
  assert.match(stderr, /Cannot find module 'dep'/);
});

test("the store is where the listing's installed packages are, which must be in one", () => {
  const tree = installTree();
  const listed = (...entry) => ({...tree, listing: tree.listing + JSON.stringify(["store", ...entry]) + "\n"});
  const x = tree.prefix + "node_modules/.store/x/package";
  assert.throws(() => build(listed(x, path.join(tree.root, "manifests"))), /node_modules\/\.store\/x\/package is at .*manifests, which is not its place in a store/);
  write(path.join(tree.root, "other/x/package/index.js"), "");
  assert.throws(() => build(listed(x, path.join(tree.root, "other/x/package"))), /is in the store at .*other, and others are in .*node_modules\/\.store/);
  tree.listing += JSON.stringify(["file", tree.prefix + "node_modules/.store/x/package/index.js", path.join(tree.root, "x")]) + "\n";
  assert.throws(() => build(tree), /node_modules\/\.store\/x\/package\/index\.js is a file in the store/);

  // A workspace that reaches no installed package has no store to link.
  const bare = installTree();
  bare.listing = bare.listing.split("\n").filter((line) => !line.includes('"store"') && !line.includes("node_modules/dep")).join("\n");
  const project = build(bare);
  assert.ok(!fs.existsSync(path.join(project, "node_modules/.store")));
});

test("the mode is chosen by the variable the rule sets, never by arguments a test can be given", () => {
  const dir = tmp("config");
  const parameters = (name, ...lines) => {
    fs.writeFileSync(path.join(dir, name), lines.map((line) => `${line}\n`).join(""));
    return [`@${path.join(dir, name)}`, "--listing=l"];
  };
  const action = parameters("action", '{"mode": "action"}');
  const isAction = {RULES_YARN_RUN_ACTION: "1"};
  fs.mkdirSync(path.join(dir, "runfiles/_main"), {recursive: true});
  fs.writeFileSync(path.join(dir, "runfiles/_main/test.json"), JSON.stringify({mode: "test"}));
  const testEnv = {RULES_YARN_RUN_CONFIG: "_main/test.json", RUNFILES_DIR: path.join(dir, "runfiles")};

  assert.deepEqual(driver.readConfig(action, isAction), {config: {mode: "action", listing: "l", extras: [], outputs: []}, extraArgs: []});
  const files = parameters("files", '{"mode": "action"}', "--file", "yarn", "y.js", "--placed", "extras", "a", "in/a", "--placed", "outs", "o", "out/o", "--placed", "outDirs", "d", "out/d", "--placed", "extras", "b", "in/b");
  assert.deepEqual(driver.readConfig(files, isAction).config, {mode: "action", listing: "l", yarn: "y.js", extras: [["a", "in/a"], ["b", "in/b"]], outputs: [["o", "out/o", "file"], ["d", "out/d", "directory"]]});
  // A test given an action's arguments as its own stays a test, and passes them on to the script.
  assert.deepEqual(driver.readConfig(action, testEnv), {config: {mode: "test"}, extraArgs: action});
  assert.throws(() => driver.readConfig(action, {...testEnv, ...isAction}), /both RULES_YARN_RUN_ACTION and RULES_YARN_RUN_CONFIG are set/);
  assert.throws(() => driver.readConfig(action, {}), /neither RULES_YARN_RUN_ACTION nor RULES_YARN_RUN_CONFIG is set/);
  for (const argv of [[], ["x"], [...action, "x"]]) assert.throws(() => driver.readConfig(argv, isAction), /an action's arguments are @<file> --listing=<file>, not/);
  assert.throws(() => driver.readConfig(parameters("test", '{"mode": "test"}'), isAction), /are for a test, not for yarn_run's action/);
  assert.throws(() => driver.readConfig(parameters("odd", '{"mode": "action"}', "x"), isAction), /holds "x" where a flag belongs/);
  fs.writeFileSync(path.join(dir, "action.json"), '{"mode": "action"}');
  assert.throws(() => driver.readConfig([], {...testEnv, RULES_YARN_RUN_CONFIG: "../action.json"}), /is for an action, not for a test/);
});

// A run of a fake Yarn that records what it sees: the project root's entries,
// the home folder's Yarn configuration and its environment.
function fakeRun(mode, extra = {}, extraArgs = []) {
  const tree = installTree();
  const dir = tmp("seen");
  const seen = path.join(dir, "seen.json");
  const yarn = path.join(dir, "yarn.js");
  fs.writeFileSync(yarn, `const fs = require("fs"), path = require("path");
const root = path.resolve(process.cwd(), "../..");
const homeRc = path.join(process.env.HOME, ".yarnrc.yml");
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  root: fs.readdirSync(root).sort(),
  scratch: fs.readdirSync(path.dirname(root)).sort(),
  homeRc: fs.existsSync(homeRc) ? fs.readFileSync(homeRc, "utf8") : null,
  env: process.env,
}));
`);
  const yarnrc = path.join(dir, "yarnrc.yml");
  fs.writeFileSync(yarnrc, "enableTelemetry: false\n");
  const listing = path.join(dir, "listing.jsonl");
  fs.writeFileSync(listing, mode === "action" ? tree.listing : "");
  const config = {
    mode, workspace: "packages/a", script: "s", args: ["x", "y z"], env: {}, ci: true, yarn, lockfile: tree.lockfile,
    plugin: PLUGIN, yarnrc, manifests: tree.manifests, listing, prefix: tree.prefix,
    extras: [], outputs: [], workspaceName: "_main", reachedWorkspacesOnly: false, testProtocol: mode === "test" ? PASSED : [], ...extra,
  };
  assert.equal(driver.run(config, extraArgs), 0);
  return JSON.parse(fs.readFileSync(seen, "utf8"));
}

test("the project root holds only what the checkout has, and Yarn reads the run's settings from the home folder", () => {
  const seen = fakeRun("action");
  assert.deepEqual(seen.root, ["node_modules", "package.json", "packages", "yarn.lock"]);
  // The run plugin by its absolute path, and no environment files.
  assert.deepEqual(JSON.parse(seen.homeRc), {injectEnvironmentFiles: [], plugins: [{path: PLUGIN}]});
  const narrowed = fakeRun("action", {reachedWorkspacesOnly: true});
  const reached = JSON.parse(narrowed.homeRc).rulesYarnReachedWorkspacesOnly;
  assert.deepEqual(reached, {project: path.join(path.dirname(narrowed.env.HOME), "project"), refusals: path.join(path.dirname(narrowed.env.HOME), "refused-commands")});
  assert.throws(() => fakeRun("action", {reachedWorkspacesOnly: undefined}), /does not say whether/);
  // A refusal the script's own status hides: the run fails all the same.
  const hiding = path.join(tmp("hiding"), "yarn.js");
  fs.writeFileSync(hiding, `const rc = JSON.parse(require("fs").readFileSync(process.env.HOME + "/.yarnrc.yml", "utf8"));
require("fs").writeFileSync(rc.rulesYarnReachedWorkspacesOnly.refusals, "yarn constraints\\n");`);
  assert.throws(() => fakeRun("action", {reachedWorkspacesOnly: true, yarn: hiding}), /the script exited with status 0 though Yarn refused `yarn constraints`/);
  assert.ok(path.isAbsolute(PLUGIN));
  // The carried settings are one directory above the project, in scratch space.
  assert.ok(seen.scratch.includes(seen.env.YARN_RC_FILENAME), seen.scratch.join(", "));
  assert.notEqual(seen.env.YARN_RC_FILENAME, ".yarnrc.yml");
});

// The protocol variables a test's configuration names (run.bzl keeps the
// list), and two it does not, both of which Bazel sets in a test.
const PASSED = ["TESTBRIDGE_TEST_ONLY", "TEST_SHARD_INDEX", "XML_OUTPUT_FILE"];
const PROTOCOL = PASSED;
const NOT_PASSED = ["TEST_SRCDIR", "TEST_WORKSPACE"];

test("a test's script is given Bazel's test protocol variables, and an action's is not", () => {
  const saved = {};
  for (const name of [...PROTOCOL, ...NOT_PASSED, "RUNFILES_DIR"]) saved[name] = process.env[name];
  try {
    for (const name of PROTOCOL) process.env[name] = `/protocol/${name}`;
    // Every path of this configuration is absolute, so the runfiles root is /.
    process.env.RUNFILES_DIR = "/";
    for (const name of NOT_PASSED) process.env[name] = `/runfiles/${name}`;
    const inTest = fakeRun("test");
    for (const name of PROTOCOL) assert.equal(inTest.env[name], `/protocol/${name}`, name);
    for (const name of NOT_PASSED) assert.equal(inTest.env[name], undefined, name);
    // A test's configuration without the list is refused, not run without it.
    assert.throws(() => fakeRun("test", {testProtocol: undefined}), /needs the test protocol variables to pass on/);
    const inAction = fakeRun("action");
    for (const name of PROTOCOL) assert.equal(inAction.env[name], undefined, name);
    // `env` cannot replace them should a name get past the rules.
    const overridden = fakeRun("test", {env: {XML_OUTPUT_FILE: "/elsewhere"}});
    assert.equal(overridden.env.XML_OUTPUT_FILE, "/protocol/XML_OUTPUT_FILE");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("a yarn.lock at any depth, in the listing or inside an extra input, is refused: Yarn would take its directory as the project root", () => {
  const tree = installTree();
  write(path.join(tree.root, "packages/a/yarn.lock"), "");
  tree.listing += JSON.stringify(["file", tree.prefix + "packages/a/yarn.lock", path.join(tree.root, "packages/a/yarn.lock")]) + "\n";
  assert.throws(() => build(tree), /packages\/a\/yarn\.lock is among the workspace target's files/);

  const extra = tmp("extra");
  write(path.join(extra, "sub/yarn.lock"), "");
  assert.throws(() => build(installTree(), {extras: [["packages/a/gen", extra]]}), /packages\/a\/gen\/sub\/yarn\.lock is a yarn\.lock inside an extra input/);
});

test("a directory named yarn.lock, in the listing or as an extra input's path, is refused: Yarn checks only that the name exists", () => {
  const tree = installTree();
  write(path.join(tree.root, "packages/a/yarn.lock/x"), "");
  tree.listing += JSON.stringify(["file", tree.prefix + "packages/a/yarn.lock/x", path.join(tree.root, "packages/a/yarn.lock/x")]) + "\n";
  assert.throws(() => build(tree), /packages\/a\/yarn\.lock\/x is among the workspace target's files/);

  const extra = tmp("extra");
  write(path.join(extra, "x"), "");
  assert.throws(() => build(installTree(), {extras: [["packages/a/yarn.lock/gen", extra]]}), /packages\/a\/yarn\.lock\/gen is a yarn\.lock, or under a directory of that name/);
});

test("Yarn runs the plugin's command in the workspace's directory, naming the workspace and the script, the rule's arguments and then the test's", () => {
  const seen = fakeRun("action", {}, ["--from-test"]);
  assert.deepEqual(seen.argv, ["rules-yarn-run", "packages/a", "s", "x", "y z", "--from-test"]);
  assert.equal(path.basename(path.dirname(seen.cwd)), "packages");
  assert.equal(path.basename(seen.cwd), "a");
  assert.equal(seen.env.YARN_NODE_LINKER, LINKER);
  // Yarn writes the install state itself, if a script runs `yarn`; the
  // driver writes none, and none in the project root.
  assert.ok(!seen.root.includes(".yarn"));
  assert.equal(path.dirname(seen.env.YARN_INSTALL_STATE_PATH), path.dirname(path.dirname(path.dirname(seen.cwd))));
});

test("a test's shard arguments come last, name the shard from 1, and say that it supports sharding only when Bazel shards it", () => {
  const status = path.join(tmp("shard"), "test.shard");
  const names = ["TEST_SHARD_INDEX", "TEST_TOTAL_SHARDS", "TEST_SHARD_STATUS_FILE", "RUNFILES_DIR"];
  const saved = names.map((name) => [name, process.env[name]]);
  const shard = (index, total, file, shardArgs = ["--shard={shard}/{total}", "{total}{shard}", "{other}"], mode = "test") => {
    const values = {TEST_SHARD_INDEX: index, TEST_TOTAL_SHARDS: total, TEST_SHARD_STATUS_FILE: file, RUNFILES_DIR: "/"};
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    return fakeRun(mode, {shardArgs}, ["--from-test"]).argv.slice(3);
  };
  try {
    assert.deepEqual(shard("0", "4", status), ["x", "y z", "--from-test", "--shard=1/4", "41", "{other}"]);
    assert.ok(fs.existsSync(status));
    fs.unlinkSync(status);
    assert.deepEqual(shard("3", "4", status), ["x", "y z", "--from-test", "--shard=4/4", "44", "{other}"]);
    // Without the attribute it is for the script to say that it shards.
    fs.unlinkSync(status);
    assert.deepEqual(shard("3", "4", status, []), ["x", "y z", "--from-test"]);
    assert.ok(!fs.existsSync(status));
    // What Bazel sets for a test it does not shard, and nothing at all.
    assert.deepEqual(shard("0", "0"), ["x", "y z", "--from-test"]);
    assert.deepEqual(shard(undefined, undefined), ["x", "y z", "--from-test"]);
    for (const [index, total] of [["4", "4"], ["", "4"], ["x", "4"], ["0", "x"], [undefined, "4"], ["0", ""], ["-1", "4"]]) {
      assert.throws(() => shard(index, total, status), /cannot tell the test's shard/, `${index} of ${total}`);
    }
    assert.throws(() => shard("0", "4", undefined), /TEST_SHARD_STATUS_FILE is not set/);
    assert.throws(() => shard("0", "4", status, undefined, "action"), /shard arguments are for a test/);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("a run whose plugin is not there is refused before Yarn starts", () => {
  assert.throws(() => fakeRun("action", {plugin: path.join(tmp("none"), "plugin.cjs")}), /rules_yarn's run plugin is not at .*plugin\.cjs/);
});

test("an extra input whose path the file system already has is refused, however it is spelled", () => {
  const tree = installTree();
  const extra = path.join(tmp("extra"), "x");
  write(extra, "x");
  assert.throws(() => build(tree, {extras: [["packages/a/index.js", extra]]}), /packages\/a\/index\.js is already in the project/);
  // Only where the file system takes both spellings for one file.
  const insensitive = fs.existsSync(path.join(tree.root, "PACKAGE.json"));
  const spelled = () => build(tree, {extras: [["packages/a/INDEX.js", extra]]});
  if (insensitive) assert.throws(spelled, /packages\/a\/INDEX\.js is already in the project/);
  else spelled();
});

test("two outputs that are one path to the file system are refused, naming both", () => {
  const project = tmp("project");
  write(path.join(project, "k.txt"), "x");
  const outputs = ["k.txt", "\u212a.txt"].map((name, n) => [name, path.join(tmp("out"), String(n)), "file"]);
  const expected = fs.existsSync(path.join(project, "\u212a.txt")) ? /k\.txt and \u212a\.txt are one path to this file system/ : /the script did not write \u212a\.txt/;
  assert.throws(() => driver.copyOutputs(project, outputs, (p) => p), expected);
  // One inside the other is copied out twice.
  write(path.join(project, "k/x"), "x");
  assert.throws(() => driver.copyOutputs(project, [["k", path.join(tmp("out"), "k"), "directory"], ["\u212a/x", path.join(tmp("out"), "x"), "file"]], (p) => p), fs.existsSync(path.join(project, "\u212a")) ? /k and \u212a\/x are one path to this file system, or one inside the other/ : /the script did not write \u212a\/x/);
  // A path through a link the script made is a path of its own.
  fs.symlinkSync("k", path.join(project, "latest"));
  driver.copyOutputs(project, ["k/x", "latest/x"].map((name, n) => [name, path.join(tmp("out"), String(n)), "file"]), (p) => p);
  // Unless both name the one link.
  fs.symlinkSync("k", path.join(project, "link"));
  assert.throws(() => driver.copyOutputs(project, ["link/x", "lin\u212a/x"].map((name, n) => [name, path.join(tmp("out"), String(n)), "file"]), (p) => p), fs.existsSync(path.join(project, "lin\u212a")) ? /link\/x and lin\u212a\/x are one path/ : /the script did not write lin\u212a\/x/);
  // Two links to one file are two outputs.
  fs.linkSync(path.join(project, "k.txt"), path.join(project, "l.txt"));
  driver.copyOutputs(project, ["k.txt", "l.txt"].map((name) => [name, path.join(tmp("out"), name), "file"]), (p) => p);
});
test("an extra input inside a directory another one placed is refused in either order, however it is spelled", () => {
  const extra = tmp("extra");
  write(path.join(extra, "site/index.html"), "x");
  const site = path.join(extra, "site");
  const file = path.join(site, "index.html");
  assert.throws(() => build(installTree(), {extras: [["embedded/site", site], ["embedded/site/sub/extra.html", file]]}), /embedded\/site\/sub\/extra\.html is inside embedded\/site, a directory that is an input itself/);
  assert.throws(() => build(installTree(), {extras: [["embedded/site/extra.html", file], ["embedded/site", site]]}), /embedded\/site is already in the project/);
  // The Kelvin sign, which no analysis takes for a k; some file systems do.
  const tree = installTree();
  write(path.join(tree.root, "k"), "");
  const insensitive = fs.existsSync(path.join(tree.root, "\u212a"));
  const spelled = () => build(installTree(), {extras: [["embedded/kit", site], ["embedded/\u212ait/extra.html", file]]});
  if (insensitive) assert.throws(spelled, /is inside embedded\/kit, a directory that is an input itself/);
  else spelled();
  // Nor may an output be inside one, or an input or output be in node_modules,
  // there yet or not, which the long s spells on some file systems.
  const written = (relative, extras) => {
    const scratch = path.join(tmp("scratch"), "project");
    const directories = build(installTree(), {project: scratch, extras, directories: true});
    driver.checkOutputs(scratch, [[relative]], directories);
  };
  const outputInside = () => written("embedded/\u212ait/new.txt", [["embedded/kit", site]]);
  if (insensitive) assert.throws(outputInside, /new\.txt is inside embedded\/kit, a directory that is an input itself/);
  else outputInside();
  for (const relative of ["node_module\u017f/new.txt", "packages/a/node_module\u017f/new.txt", "packages/b/node_module\u017f/new.txt", "packages/b/node_module\u017f"]) {
    for (const each of [() => written(relative, []), () => written("x", [[relative, file]])]) assert.throws(each, /node_module\u017f(\/new\.txt)? is, or is under, a node_modules directory/);
  }
  // Beside it is no conflict.
  build(installTree(), {extras: [["embedded/site", site], ["embedded/other/extra.html", file]]});
});
test("an extra input whose path leads out of the project through a link is refused, and nothing is written there", () => {
  const tree = installTree();
  const extra = path.join(tmp("extra"), "x");
  write(extra, "x");
  assert.throws(() => build(tree, {extras: [["node_modules/.store/new/x", extra]]}), /node_modules\/\.store\/new\/x leads out of the project/);
  assert.ok(!fs.existsSync(path.join(tree.root, "node_modules/.store/new")));
});

test("an extra input that is a link to nothing is refused, naming it", () => {
  const link = path.join(tmp("extra"), "link");
  fs.symlinkSync("nowhere", link);
  assert.throws(() => build(installTree(), {extras: [["packages/a/x", link]]}), /extra input for packages\/a\/x cannot be read: .*ENOENT/);
});

test("an extra input below a path that is a file is refused, naming it", () => {
  const extra = path.join(tmp("extra"), "x");
  write(extra, "x");
  assert.throws(() => build(installTree(), {extras: [["packages/a/index.js/x", extra]]}), /packages\/a\/index\.js\/x is below packages\/a\/index\.js, which is a file/);
});

test("a yarn.lock inside an extra input is refused in any case", () => {
  const extra = tmp("extra");
  write(path.join(extra, "Yarn.lock"), "");
  assert.throws(() => build(installTree(), {extras: [["packages/a/gen", extra]]}), /packages\/a\/gen\/Yarn\.lock is a yarn\.lock inside an extra input/);
});

test("an output that is there before the script runs is refused, however it is spelled", () => {
  assert.throws(() => fakeRun("action", {outputs: [["packages/a/index.js", "/nowhere", "file"]]}), /packages\/a\/index\.js is already in the project/);
});
