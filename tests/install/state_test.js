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

// A project with a workspace, laid out by the pinned Yarn with the pnpm linker
// and no network, as the install lays one out.
function installed() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "state-")));
  for (const sub of ["home", "global", "cache", "project/packages/w"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  const project = path.join(dir, "project");
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "root", private: true, packageManager: "yarn@4.18.0", workspaces: ["packages/*"], dependencies: {w: "workspace:*"}}));
  fs.writeFileSync(path.join(project, "packages/w/package.json"), JSON.stringify({name: "w", version: "1.0.0"}));
  fs.writeFileSync(path.join(project, RC), "enableNetwork: false\n");
  const result = cp.spawnSync(process.execPath, [YARN, "install"], {
    cwd: project,
    env: {...yarnEnvironment(dir, RC), YARN_ENABLE_IMMUTABLE_INSTALLS: "false"},
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `yarn install failed:\n${result.stdout}${result.stderr}`);
  return {project, lockfile: fs.readFileSync(path.join(project, "yarn.lock"), "utf8"), gz: fs.readFileSync(path.join(project, ".yarn/install-state.gz"))};
}

test("the lockfile checksum is the one Yarn records, and Yarn's state holds the pnpm linker's record", () => {
  const {lockfile, gz} = installed();
  const written = v8.deserialize(zlib.gunzipSync(gz));
  assert.equal(state.lockfileChecksum(lockfile), written.lockFileChecksum);
  assert.ok(written.linkersCustomData.has(state.PNPM_LINKER_KEY), [...written.linkersCustomData.keys()].join(", "));
});

test("the install keeps the state with the project's root replaced, and a run puts its own root back", () => {
  const {project, lockfile} = installed();
  const kept = keptInstallState(project);
  const keptState = v8.deserialize(kept);
  assert.deepEqual(state.stringsContaining(keptState, project), []);
  assert.ok(state.stringsContaining(keptState, state.PLACEHOLDER).length > 0);
  const restored = state.restoreState(kept, lockfile, "/elsewhere/p");
  const record = restored.linkersCustomData.get(state.PNPM_LINKER_KEY);
  const locations = [...record.pathsByLocator.values()].map((p) => p.packageLocation);
  assert.ok(locations.includes("/elsewhere/p/packages/w"), locations.join(", "));
  assert.deepEqual(state.stringsContaining(restored, state.PLACEHOLDER), []);
});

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

test("a state naming the root other than at the start of a path is refused", () => {
  const gunzipped = v8.serialize({lockFileChecksum: "x", linkersCustomData: new Map([[state.PNPM_LINKER_KEY, {p: "file:/r/proj/x"}]])});
  assert.throws(() => state.keepState(gunzipped, ["/r/proj"]), /names the project's path other than as the start of a path/);
});

test("a run refuses a state it cannot read, one without the pnpm linker's record, and one for another lockfile", () => {
  const lockfile = "# a lockfile\n";
  const good = {lockFileChecksum: state.lockfileChecksum(lockfile), linkersCustomData: new Map([[state.PNPM_LINKER_KEY, {}]])};
  assert.doesNotThrow(() => state.restoreState(v8.serialize(good), lockfile, "/p"));
  assert.throws(() => state.restoreState(Buffer.from("not a state"), lockfile, "/p"), /the install state cannot be read by this Node\.js/);
  assert.throws(() => state.restoreState(v8.serialize({...good, linkersCustomData: new Map()}), lockfile, "/p"), /holds no record of Yarn's pnpm linker/);
  assert.throws(() => state.restoreState(v8.serialize(good), lockfile + "\n", "/p"), /the install state does not match yarn\.lock/);
});
