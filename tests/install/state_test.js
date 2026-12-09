"use strict";
// The install state a package-script run gives back to Yarn: the install keeps
// it with the project's root replaced by a placeholder, and a run checks it
// against the lockfile and puts its own root back. The ground truth for the
// checksum and the linker's record is a state the pinned Yarn writes itself,
// here, for a project of two workspaces.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const v8 = require("node:v8");
const zlib = require("node:zlib");

const state = require("../../yarn/private/install/state.js");
const {keptInstallState, yarnEnvironment} = require("../../yarn/private/install/driver.js");

const YARN = process.env.YARN_JS;
const RC = ".rules-yarn-test.yml";
const YARN_VERSION = cp.execFileSync(process.execPath, [YARN, "--version"], {encoding: "utf8", env: {YARN_IGNORE_PATH: "1"}}).trim();

// A project with a workspace, laid out by the pinned Yarn with the pnpm linker
// and no network, as the install lays one out. With `throughLink`, Yarn runs
// in it through a symbolic link to its directory, so that the path the
// install knows it by is not its real path.
function installed({throughLink = false} = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "state-")));
  for (const sub of ["home", "global", "cache", "real/packages/w"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  let project = path.join(dir, "real");
  if (throughLink) {
    fs.symlinkSync("real", path.join(dir, "project"));
    project = path.join(dir, "project");
  }
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "root", private: true, packageManager: "yarn@4.18.0", workspaces: ["packages/*"], dependencies: {w: "workspace:*"}}));
  fs.writeFileSync(path.join(project, "packages/w/package.json"), JSON.stringify({name: "w", version: "1.0.0"}));
  fs.writeFileSync(path.join(project, RC), "enableNetwork: false\n");
  const result = cp.spawnSync(process.execPath, [YARN, "install"], {
    cwd: project,
    env: {...yarnEnvironment(dir, RC), YARN_ENABLE_IMMUTABLE_INSTALLS: "false"},
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `yarn install failed:\n${result.stdout}${result.stderr}`);
  return {dir, project, lockfile: fs.readFileSync(path.join(project, "yarn.lock"), "utf8"), gz: fs.readFileSync(path.join(project, ".yarn/install-state.gz"))};
}

test("the lockfile checksum is the one Yarn records, and Yarn's state holds the pnpm linker's record", () => {
  const {lockfile, gz} = installed();
  const written = v8.deserialize(zlib.gunzipSync(gz));
  assert.equal(state.lockfileChecksum(lockfile, YARN_VERSION), written.lockFileChecksum);
  assert.ok(written.linkersCustomData.has(state.formatOf(YARN_VERSION).pnpmLinkerKey), [...written.linkersCustomData.keys()].join(", "));
});

test("the install state's format is known for every Yarn version the ruleset fetches", () => {
  const versions = fs.readFileSync(process.env.VERSIONS_BZL, "utf8");
  const table = versions.slice(versions.indexOf("YARN_VERSIONS = {"), versions.indexOf("}", versions.indexOf("YARN_VERSIONS = {")));
  const fetched = [...table.matchAll(/^\s+"([^"]+)":/gm)].map((m) => m[1]);
  assert.ok(fetched.length > 0, "no version read from versions.bzl");
  assert.deepEqual(Object.keys(state.FORMATS).sort(), fetched.sort());
  assert.ok(fetched.includes(YARN_VERSION), `the test's Yarn ${YARN_VERSION} is not among ${fetched}`);
});

test("a Yarn version whose install state is unknown is refused, naming it", () => {
  const lockfile = "# a lockfile\n";
  const kept = v8.serialize({lockFileChecksum: state.lockfileChecksum(lockfile, YARN_VERSION), linkersCustomData: new Map([[state.formatOf(YARN_VERSION).pnpmLinkerKey, {}]])});
  assert.throws(() => state.restoreState(kept, lockfile, "/p", "9.9.9"), (e) => /Yarn 9\.9\.9/.test(e.message) && !/does not match/.test(e.message));
});

for (const throughLink of [false, true]) {
  test(`the install keeps the state with the project's root replaced, and a run puts its own root back${throughLink ? ", for a project reached through a link" : ""}`, () => {
    const {dir, project, lockfile} = installed({throughLink});
    const kept = keptInstallState(project, dir);
    const keptState = v8.deserialize(kept);
    assert.deepEqual(state.stringsContaining(keptState, project), []);
    assert.deepEqual(state.stringsContaining(keptState, fs.realpathSync(project)), []);
    assert.deepEqual(state.stringsContaining(keptState, dir), []);
    assert.ok(state.stringsContaining(keptState, state.PLACEHOLDER).length > 0);
    const restored = state.restoreState(kept, lockfile, "/elsewhere/p", YARN_VERSION);
    const record = restored.linkersCustomData.get(state.formatOf(YARN_VERSION).pnpmLinkerKey);
    const locations = [...record.pathsByLocator.values()].map((p) => p.packageLocation);
    assert.ok(locations.includes("/elsewhere/p/packages/w"), locations.join(", "));
    assert.deepEqual(state.stringsContaining(restored, state.PLACEHOLDER), []);
  });
}

test("relocation replaces a root only on a path-segment boundary, keys included", () => {
  const relocated = state.relocate(
    {a: "/r/proj", b: "/r/proj/x", c: "/r/project2", d: "x/r/proj", e: new Map([["/r/proj/k", new Set(["/r/proj"])]])},
    "/r/proj",
    "/P",
  );
  assert.deepEqual(relocated, {a: "/P", b: "/P/x", c: "/r/project2", d: "x/r/proj", e: new Map([["/P/k", new Set(["/P"])]])});
});

test("a value relocation does not know is refused", () => {
  assert.throws(() => state.relocate({when: new Date(0)}, "/r", "/P"), /cannot relocate/);
});

test("a state naming the root other than at the start of a path, or the install's own directory, is refused", () => {
  const gunzipped = v8.serialize({lockFileChecksum: "x", linkersCustomData: new Map([["k", {p: "file:/r/out/work/project/x"}]])});
  assert.throws(() => state.keepState(gunzipped, ["/r/out/work/project"], ["/r/out"]), /names the project's path other than as the start of a path/);
  const cached = v8.serialize({lockFileChecksum: "x", linkersCustomData: new Map([["k", {p: "/r/out/work/cache/x.zip"}]])});
  assert.throws(() => state.keepState(cached, ["/r/out/work/project"], ["/r/out"]), /names the install's own directory \/r\/out/);
  assert.doesNotThrow(() => state.keepState(v8.serialize({p: "/r/out/work/project/x"}), ["/r/out/work/project"], ["/r/out"]));
});

test("a run refuses a state it cannot read, one without the pnpm linker's record, and one for another lockfile", () => {
  const lockfile = "# a lockfile\n";
  const good = {lockFileChecksum: state.lockfileChecksum(lockfile, YARN_VERSION), linkersCustomData: new Map([[state.formatOf(YARN_VERSION).pnpmLinkerKey, {}]])};
  assert.doesNotThrow(() => state.restoreState(v8.serialize(good), lockfile, "/p", YARN_VERSION));
  assert.throws(() => state.restoreState(Buffer.from("not a state"), lockfile, "/p", YARN_VERSION), /the install state cannot be read by this Node\.js/);
  assert.throws(() => state.restoreState(v8.serialize({...good, linkersCustomData: new Map()}), lockfile, "/p", YARN_VERSION), /holds no record of Yarn's pnpm linker/);
  assert.throws(() => state.restoreState(v8.serialize(good), lockfile + "\n", "/p", YARN_VERSION), /the install state does not match yarn\.lock/);
});
