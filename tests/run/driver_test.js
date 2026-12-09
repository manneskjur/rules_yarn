"use strict";
// The run driver's own steps: the scratch project root it builds from a
// workspace target's listing, the environment it gives Yarn, how it copies
// outputs out, and that a stale install state stops it before Yarn starts.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const v8 = require("node:v8");

const driver = require("../../yarn/private/run/driver.js");
const state = require("../../yarn/private/install/state.js");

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
  const listing = [
    entry("file", "package.json"),
    entry("file", "packages/a/package.json"),
    entry("file", "packages/a/index.js"),
    entry("file", "packages/a/run.sh"),
    entry("link", "packages/a/node_modules/dep"),
    entry("link", "packages/a/node_modules/b"),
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
  driver.buildProject({
    project,
    entries: driver.readListing(tree.listing, tree.prefix),
    manifests: tree.manifests,
    lockfile: tree.lockfile,
    store: path.join(tree.root, "node_modules/.store"),
    extras: [],
    locate: (p) => p,
    mode: "action",
    workspaceName: "_main",
    ...overrides,
  });
  return project;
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

test("in a test, each entry is found by its runfiles path", () => {
  assert.equal(driver.rlocation("../repo/packages/a/index.js", "_main"), "repo/packages/a/index.js");
  assert.equal(driver.rlocation("packages/a/x.txt", "_main"), "_main/packages/a/x.txt");
});

test("the environment holds nothing of the driver's own, the run's settings win, and CI is set unless the rule says not", () => {
  process.env.RULES_YARN_TEST_HOST = "host";
  process.env.COREPACK_ROOT = "/host/corepack";
  const scratch = tmp("env");
  const env = driver.runEnvironment({scratch, rcName: ".rc.yml", statePath: "/s", ci: true, env: {EXTRA: "1", YARN_ENABLE_NETWORK: "1"}});
  assert.equal(env.RULES_YARN_TEST_HOST, undefined);
  assert.equal(env.COREPACK_ROOT, undefined);
  assert.equal(env.EXTRA, "1");
  assert.equal(env.YARN_ENABLE_NETWORK, "0");
  assert.equal(env.CI, "true");
  assert.equal(env.HOME, path.join(scratch, "home"));
  assert.equal(env.YARN_RC_FILENAME, ".rc.yml");
  assert.equal(env.YARN_INSTALL_STATE_PATH, "/s");
  assert.equal(env.PATH, `${path.dirname(process.execPath)}:/usr/bin:/bin`);
  assert.ok(fs.statSync(env.TMPDIR).isDirectory());
  assert.equal(driver.runEnvironment({scratch, rcName: ".rc.yml", statePath: "/s", ci: false, env: {}}).CI, undefined);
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

test("a stale install state stops the run before Yarn starts, saying so", () => {
  const tree = installTree();
  const dir = tmp("stale");
  const marker = path.join(dir, "yarn-ran");
  const yarn = path.join(dir, "yarn.js");
  fs.writeFileSync(yarn, `require("fs").writeFileSync(${JSON.stringify(marker)}, "");\n`);
  const installState = path.join(dir, "install_state.bin");
  const yarnrc = path.join(dir, "yarnrc.yml");
  fs.writeFileSync(yarnrc, "");
  const listingFile = path.join(dir, "listing.jsonl");
  fs.writeFileSync(listingFile, tree.listing);
  const writeState = (checksum) => fs.writeFileSync(installState, v8.serialize({lockFileChecksum: checksum, linkersCustomData: new Map([[state.formatOf("4.18.0").pnpmLinkerKey, {}]])}));
  const config = {
    mode: "action", workspace: "packages/a", script: "s", args: [], env: {}, ci: true, installName: "npm", yarn, lockfile: tree.lockfile,
    installState, yarnrc, manifests: tree.manifests, listing: listingFile, prefix: tree.prefix, store: null, extras: [], outputs: [], workspaceName: "_main", yarnVersion: "4.18.0",
  };
  writeState(state.lockfileChecksum("# another lock\n", "4.18.0"));
  assert.throws(() => driver.run(config, []), /the install state does not match yarn\.lock/);
  assert.ok(!fs.existsSync(marker), "Yarn ran");

  // The same run with a state for this lockfile does start Yarn.
  writeState(state.lockfileChecksum("# lock\n", "4.18.0"));
  assert.equal(driver.run(config, []), 0);
  assert.ok(fs.existsSync(marker), "Yarn did not run");
});
