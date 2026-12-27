"use strict";
// yarn_production_archive's driver, on a project the pinned Yarn locks and
// fetches from the fixture registry. Each case that names a guard fails when
// that guard is taken out of offline_production.js or plugin.cjs.

const {after, before, test} = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {parseArguments, prepare, staleOf} = require("../../yarn/private/install/offline_production.js");

const {YARN_JS, BSDTAR, FIXTURE_REGISTRY} = process.env;
const PLUGIN = require.resolve("../../yarn/private/install/plugin.cjs");
const root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "archive-")));
const project = path.join(root, "project");
const cache = path.join(root, "cache");
const MANIFESTS = {
  "package.json": {name: "example", private: true, workspaces: ["packages/*"], dependenciesMeta: {prebuilt: {built: true}}},
  "packages/app/package.json": {name: "--production", dependencies: {library: "workspace:*", prebuilt: "1.0.0", "by-libc": "1.0.0"}, devDependencies: {tooling: "workspace:*", left: "1.0.0"}},
  "packages/library/package.json": {name: "library", dependencies: {right: "1.0.0"}},
  "packages/tooling/package.json": {name: "tooling"},
};
const PLATFORM = {os: "linux", cpu: "arm64", libc: "glibc"};
// The rule sets it, and the driver reads that many files at a time.
process.env.UV_THREADPOOL_SIZE = "8";
let registry;
let origin;
// The files of the cache Yarn made of the project, as the rule gives them; a
// test that locks another adds to the directory.
let locked;

const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
};
const requests = () => fs.readFileSync(path.join(root, "registry/requests"), "utf8");

before(async () => {
  registry = cp.spawn(process.execPath, [FIXTURE_REGISTRY, path.join(root, "registry")], {stdio: "inherit"});
  process.on("exit", () => registry.kill());
  const port = path.join(root, "registry/port");
  for (let i = 0; i < 200 && !fs.existsSync(port); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  origin = `http://127.0.0.1:${fs.readFileSync(port, "utf8").trim()}`;
  for (const [relative, manifest] of Object.entries(MANIFESTS)) write(path.join(project, relative), manifest);
  write(path.join(project, "yarn.lock"), "");
  write(path.join(project, ".yarnrc.yml"), {npmRegistryServer: origin, unsafeHttpWhitelist: ["127.0.0.1"], enableScripts: false, supportedArchitectures: {os: ["linux", "darwin"], cpu: ["x64", "arm64"], libc: ["glibc", "musl"]}});
  lock(project);
  locked = zips();
});
// The files of the cache, each with what yarn.lock records for its package, or
// `none`.
function zips() {
  const checksums = new Map();
  for (const [, ident, version, entry] of fs.readFileSync(path.join(project, "yarn.lock"), "utf8").matchAll(/^ {2}resolution: "(.*)@npm:(.*)"\n((?: {2}.*\n)*)/gm)) {
    checksums.set(`${ident.replace("/", "-")}-npm-${version}`, /^ {2}checksum: (.*)$/m.exec(entry)?.[1] ?? "none");
  }
  return fs.readdirSync(cache).filter((f) => f.endsWith(".zip")).map((f) => {
    const checksum = checksums.get(f.replace(/-[0-9a-f]{10}-[^-]*\.zip$/, ""));
    assert.notEqual(checksum, undefined, f);
    return {file: path.join(cache, f), checksum};
  });
}
function lock(cwd) {
  const run = cp.spawnSync(process.execPath, [YARN_JS, "install"], {
    cwd,
    encoding: "utf8",
    env: {PATH: path.dirname(process.execPath), HOME: root, YARN_ENABLE_GLOBAL_CACHE: "false", YARN_CACHE_FOLDER: cache, YARN_ENABLE_MIRROR: "false", YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_ENABLE_TELEMETRY: "false"},
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
}
after(() => registry?.kill());

let count = 0;
// Archives with `changes` to the options the rule gives; what the archive holds.
async function archive(changes = {}) {
  const output = changes.output ?? path.join(root, `${count++}.tar.gz`);
  const options = {
    output, yarn: YARN_JS, tar: BSDTAR, plugin: PLUGIN, ...PLATFORM,
    settings: write(path.join(root, "settings.yml"), `npmRegistryServer: "${origin}"\nunsafeHttpWhitelist: ["127.0.0.1"]\n`),
    production: true, workspaces: ["--production"], workspaceManifests: Object.keys(MANIFESTS), projectPlugins: [], manifests: {}, requests: {},
    cache: locked,
    project: Object.fromEntries([...Object.keys(MANIFESTS), "yarn.lock"].map((f) => [f, path.join(project, f)])),
    ...changes,
  };
  // As Bazel gives an action its inputs.
  for (const file of Object.values(options.project)) fs.chmodSync(file, 0o444);
  await prepare(options);
  const lines = cp.execFileSync(BSDTAR, ["-tvf", output], {encoding: "utf8"}).trim().split("\n");
  return {output, listing: lines.join("\n"), files: lines.filter((l) => l.startsWith("-")).map((l) => l.replace(/^.* \.\//, ""))};
}
const staged = () => Object.fromEntries([...Object.keys(MANIFESTS), "yarn.lock"].map((f) => [f, path.join(project, f)]));
// The project's files with a change to its manifests, by their paths, and with
// the lockfile Yarn then writes when `relock` is true.
function own(changes, relock = false) {
  const dir = path.join(root, `own-${count}`);
  fs.mkdirSync(dir);
  for (const f of [...Object.keys(staged()), ".yarnrc.yml"]) write(path.join(dir, f), fs.readFileSync(path.join(project, f), "utf8"));
  for (const [f, change] of Object.entries(changes)) write(path.join(dir, f), {...MANIFESTS[f], ...change});
  if (relock) lock(dir);
  return {project: Object.fromEntries(Object.keys(staged()).map((f) => [f, path.join(dir, f)]))};
}
const given = (relative, change) => ({[relative]: write(path.join(root, `given-${count}.json`), {...MANIFESTS[relative], ...change})});

test("an archive holds the focused workspace's dependencies as Yarn lays them out: links, modes, one platform's binary, and nothing Yarn keeps for itself", async () => {
  const {listing, files} = await archive();
  assert.match(listing, /node_modules\/library -> \.\.\/packages\/library/);
  assert.match(listing, /^-rwxr-xr-x .*node_modules\/prebuilt-linux-arm64\/bin\/prebuilt$/m);
  assert.match(listing, /^-rw-r--r-- .*node_modules\/right\/index\.js$/m);
  assert.deepEqual([...new Set(files.map((f) => f.split("/")[1]))].sort(), ["by-libc", "by-libc-glibc", "prebuilt", "prebuilt-linux-arm64", "right"]);
  assert.match((await archive({libc: "musl"})).listing, /node_modules\/by-libc-musl\//);
  assert.doesNotMatch(listing, /\.yarn-state|\.package-map/);
});

test("the dependencies are laid out in temporary space, never beside the output, and none of it is left, also when Yarn fails", async () => {
  const temporary = fs.mkdtempSync(path.join(root, "temporary-"));
  const outputs = fs.mkdtempSync(path.join(root, "outputs-"));
  const seen = path.join(root, "seen.json");
  // The tar given, run once everything is laid out.
  const tar = path.join(root, "tar.sh");
  fs.writeFileSync(tar, `#!/bin/sh\n{ pwd -P; ls -A '${outputs}'; } >'${seen}'\nexec '${BSDTAR}' "$@"\n`, {mode: 0o755});
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  try {
    await archive({output: path.join(outputs, "dependencies.tar.gz"), tar});
    assert.deepEqual(fs.readdirSync(temporary), []);
    const yarn = write(path.join(root, "failed.cjs"), 'require("node:fs").writeFileSync("laid-out", ""); process.exit(1);');
    await assert.rejects(archive({yarn}), /Yarn could not lay out the dependencies/);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
  const [project, ...beside] = fs.readFileSync(seen, "utf8").trim().split("\n");
  assert.ok(project.startsWith(`${temporary}/`), project);
  assert.deepEqual(beside, []);
  assert.deepEqual(fs.readdirSync(outputs), ["dependencies.tar.gz"]);
  assert.deepEqual(fs.readdirSync(temporary), []);
});

// Yarn opens a cache file two or three times and reads the whole of it each
// time, and a remote worker may fetch it each time (offline_production.js).
test("each file of the cache the action is given is opened once", async () => {
  const opened = path.join(root, "opened");
  // Counts each way to open a file by path, and gives what takes it out again.
  const counting = write(path.join(root, "counting.cjs"), `
const fs = require("node:fs");
let within = false;
const taken = [];
for (const [object, names] of [
  [fs, ["open", "openSync", "readFile", "readFileSync", "createReadStream", "copyFile", "copyFileSync"]],
  [fs.promises, ["open", "readFile", "copyFile"]],
]) for (const name of names) {
  const original = object[name];
  taken.push(() => { object[name] = original; });
  object[name] = function (file, ...rest) {
    if (within) return original.call(this, file, ...rest);
    // One that is made of another here is one open.
    within = true;
    try {
      if (typeof file === "string" && file.endsWith(".zip") && fs.existsSync(file)) fs.appendFileSync(${JSON.stringify(opened)}, fs.realpathSync(file) + "\\n");
      return original.call(this, file, ...rest);
    } finally { within = false; }
  };
}
module.exports = () => taken.forEach((restore) => restore());
`);
  const yarn = write(path.join(root, "counted.cjs"), `require(${JSON.stringify(counting)}); require(${JSON.stringify(path.resolve(YARN_JS))});`);
  // The driver runs in this process, and Yarn in one of its own.
  const restore = require(counting);
  try {
    await archive({yarn, production: false, workspaces: [], cache: locked});
  } finally {
    restore();
  }
  const lines = fs.readFileSync(opened, "utf8").trim().split("\n");
  assert.ok(lines.some((file) => file.includes("/rules-yarn-archive-")), "Yarn opened no cache file");
  const given = locked.map(({file}) => path.basename(file));
  assert.deepEqual(lines.filter((file) => path.dirname(file) === cache).map((file) => path.basename(file)).sort(), given.sort());
});

test("two files, or two links, that share an inode, as a remote worker's file system may give two alike, are archived each as itself", async () => {
  const yarn = write(path.join(root, "linked.cjs"), `
const fs = require("node:fs");
fs.mkdirSync("node_modules/a", {recursive: true});
fs.writeFileSync("node_modules/a/one", "same");
fs.linkSync("node_modules/a/one", "node_modules/a/two");
fs.symlinkSync("one", "node_modules/a/three");
// Of the link itself, which fs.linkSync follows on macOS.
require("node:child_process").execFileSync("/bin/ln", ["-P", "node_modules/a/three", "node_modules/a/four"]);
if (fs.lstatSync("node_modules/a/three").ino !== fs.lstatSync("node_modules/a/four").ino) throw new Error("the links have an inode each");
`);
  const {listing, files} = await archive({yarn});
  assert.deepEqual(files, ["node_modules/a/one", "node_modules/a/two"], listing);
  assert.match(listing, /^l.* \.\/node_modules\/a\/three -> one$/m);
  assert.match(listing, /^l.* \.\/node_modules\/a\/four -> one$/m);
});

test("a Yarn ended by a signal is reported with the signal", async () => {
  const yarn = write(path.join(root, "ended.cjs"), 'process.kill(process.pid, "SIGKILL");');
  await assert.rejects(archive({yarn}), /Yarn could not lay out the dependencies:\n\nYarn was ended by SIGKILL$/);
});

test("its bytes are the same each time, with no time in them, nor the umask", async () => {
  const first = fs.readFileSync((await archive()).output);
  const umask = process.umask(0o077);
  const second = fs.readFileSync((await archive()).output);
  process.umask(umask);
  assert.deepEqual(first, second);
  assert.equal(first.readUInt16BE(0), 0x1f8b);
  assert.equal(first.readUInt32LE(4), 0);
});

test("development dependencies are left out unless asked for", async () => {
  assert.doesNotMatch((await archive()).listing, /node_modules\/(tooling|left)/);
  const {listing} = await archive({production: false});
  assert.match(listing, /node_modules\/tooling -> \.\.\/packages\/tooling/);
  assert.match(listing, /node_modules\/left\/index\.js/);
});

test("no package's scripts run, whatever dependenciesMeta says", async () => {
  // The fixture's postinstall writes `postinstall-ran`, and is one Yarn would
  // run: the root's manifest has `dependenciesMeta.prebuilt.built: true`.
  assert.doesNotMatch((await archive()).listing, /postinstall-ran/);
  assert.doesNotMatch((await archive(own({"package.json": {dependenciesMeta: undefined}}))).listing, /postinstall-ran/);
  // Yarn runs a workspace's own whatever `enableScripts` says.
  for (const script of ["preinstall", "install", "postinstall"]) {
    const scripts = {[script]: "node -e \"require('fs').writeFileSync(process.env.PROJECT_CWD + '/node_modules/ran', '')\""};
    const {listing} = await archive({...own({"package.json": {scripts}, "packages/app/package.json": {scripts}}), workspaces: []});
    assert.match(listing, /node_modules\/right/);
    assert.doesNotMatch(listing, /node_modules\/ran/, script);
  }
});

test("a package the cache does not have is not fetched, and fails the archive", async () => {
  const before = requests();
  await assert.rejects(archive({cache: locked.filter(({file}) => !path.basename(file).startsWith("right-"))}), /YN0056.*right@npm:1\.0\.0.*Cache entry required but missing/s);
  assert.equal(requests(), before, "the archive reached the registry");
});

test("a cache file whose bytes are not those locked is refused before Yarn starts, whatever number are, and none is left", async () => {
  const started = path.join(root, "started");
  const yarn = write(path.join(root, "started.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(started)}, "");`);
  const temporary = fs.mkdtempSync(path.join(root, "refused-"));
  const right = locked.find(({file}) => path.basename(file).startsWith("right-"));
  const changed = write(path.join(root, "changed", path.basename(right.file)), "");
  fs.copyFileSync(locked.find(({file}) => path.basename(file).startsWith("left-")).file, changed);
  const with_ = (change) => ({yarn, cache: locked.map((one) => (one.file === right.file ? {...one, ...change} : one))});
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  try {
    await assert.rejects(archive(with_({file: changed})), new RegExp(`^Error: right-npm-1\\.0\\.0-.*\\.zip: the package does not match yarn\\.lock, which records the checksum ${right.checksum}`));
    await assert.rejects(archive(with_({checksum: ""})), /^Error: right-npm-1\.0\.0-.*\.zip: "" is no checksum/);
    await assert.rejects(archive({yarn, cache: locked.map((one) => ({...one, checksum: `10c0/${"0".repeat(128)}`}))}), /the package does not match yarn\.lock/);
    assert.deepEqual(fs.readdirSync(temporary), []);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
  assert.ok(!fs.existsSync(started), "Yarn started");
});

test("as many files are read at a time as the action says", async () => {
  const {readFile} = fs.promises;
  const before = process.env.UV_THREADPOOL_SIZE;
  let [reading, most] = [0, 0];
  fs.promises.readFile = async (...args) => {
    most = Math.max(most, ++reading);
    await new Promise((resolve) => setImmediate(resolve));
    try { return await readFile(...args); } finally { reading--; }
  };
  try {
    for (const readers of [1, 3]) {
      process.env.UV_THREADPOOL_SIZE = String(readers);
      most = 0;
      await archive();
      assert.equal(most, readers);
    }
  } finally {
    fs.promises.readFile = readFile;
    process.env.UV_THREADPOOL_SIZE = before;
  }
});

test("an action that does not say how many files to read at a time is refused", async () => {
  const before = process.env.UV_THREADPOOL_SIZE;
  delete process.env.UV_THREADPOOL_SIZE;
  try {
    await assert.rejects(archive(), /must set UV_THREADPOOL_SIZE/);
  } finally {
    process.env.UV_THREADPOOL_SIZE = before;
  }
});

test("a dependency yarn.lock does not record is refused, needing the network or not", async () => {
  // Yarn would ask the registry for this one.
  const before = requests();
  await assert.rejects(archive(own({"packages/app/package.json": {dependencies: {"@fx/other": "1.0.0"}}})), /@fx\/other/);
  assert.equal(requests(), before, "the archive reached the registry");
  for (const protocol of ["portal", "link"]) {
    await assert.rejects(archive(own({"packages/app/package.json": {dependencies: {added: `${protocol}:../library`}}})), new RegExp(`added@${protocol}:.* resolves to .*, but yarn\\.lock does not record it`));
  }
});

test("a dependency whose range a dev dependency overrides is refused, saying what to change", async () => {
  await assert.rejects(archive(own({"packages/app/package.json": {dependencies: {right: "^1.0.0"}, devDependencies: {right: "2.0.0"}}}, true)), /YN0080[^]*Give both the same range/);
});

test("only a workspace's package.json is taken for a manifest, and one may start with a byte-order mark", async () => {
  const marked = write(path.join(root, "marked.json"), `\uFEFF${JSON.stringify(MANIFESTS["packages/library/package.json"])}`);
  const template = write(path.join(root, "template.json"), "{\"name\": {{name}}}");
  const {listing} = await archive({project: {...staged(), "packages/library/package.json": marked, "templates/package.json": template}});
  assert.match(listing, /node_modules\/right\/index\.js/);
});

test("a link that leads out of the project is refused, naming it", async () => {
  await assert.rejects(archive(own({"packages/app/package.json": {dependencies: {outside: "link:../../../outside"}}}, true)), /a link outside the project: .*node_modules\/outside -> /);
});

test("a manifest given in place of the project's may only leave dependencies out", async () => {
  assert.doesNotMatch((await archive({manifests: given("packages/app/package.json", {dependencies: {prebuilt: "1.0.0"}})})).listing, /node_modules\/(library|right)/);
  await assert.rejects(archive({manifests: given("packages/app/package.json", {dependencies: {tooling: "workspace:*"}})}), /can only remove dependencies: packages\/app\/package\.json: dependencies/);
  await assert.rejects(archive({manifests: given("packages/app/package.json", {name: "other"})}), /can only remove dependencies: packages\/app\/package\.json: name/);
});

test("a project plugin's request is answered from what is pinned, and one that is not fails the archive though the plugin ignores it", async () => {
  const plugin = `module.exports = {name: "asks", factory: (require) => ({hooks: {async afterAllInstalled(project) {
    try { console.log("answered " + await require("@yarnpkg/core").httpUtils.get("${origin}/static/pinned", {configuration: project.configuration})); } catch {}
  }}})};`;
  const changes = {projectPlugins: ["asks.cjs"], project: {...Object.fromEntries([...Object.keys(MANIFESTS), "yarn.lock"].map((f) => [f, path.join(project, f)])), "asks.cjs": write(path.join(root, "asks.cjs"), plugin)}};
  const before = requests();
  await assert.rejects(archive(changes), /made a request the pin file does not record:\n.*\/static\/pinned/);
  assert.match((await archive({...changes, requests: {[`${origin}/static/pinned`]: write(path.join(root, "pinned"), "pinned")}})).listing, /node_modules\/right/);
  assert.equal(requests(), before);
});

test("the rule's arguments: one a line, each file its own", async () => {
  const file = write(path.join(root, "arguments"), ["--output", "o", "--libc", "musl", "--development", "--workspace", "--production", "--cache", "c/a b.zip", "10c0/a", "--cache", "b.zip", "none", "--unmade", "x@patch:x", "no hunk", "--project", "package.json", "p", ""].join("\n"));
  const parsed = parseArguments([`@${file}`]);
  assert.deepEqual([parsed.output, parsed.libc, parsed.production, parsed.workspaces, parsed.cache, parsed.unmade, parsed.project], ["o", "musl", false, ["--production"], [{file: "c/a b.zip", checksum: "10c0/a"}, {file: "b.zip", checksum: "none"}], [{locator: "x@patch:x", why: "no hunk"}], {"package.json": "p"}]);
  assert.throws(() => parseArguments([`@${write(path.join(root, "unknown"), "--what\n")}`]), /unknown argument --what/);
});

test("a package whose patch does not apply is what an archive fails for only where Yarn wants its file, and no other's", () => {
  const unmade = [{locator: "x@patch:x#~/x.patch", why: "Cannot apply hunk #1"}, {locator: "y@patch:y#~/y.patch", why: "ENOENT"}];
  const wants = (locator) => `➤ YN0056: │ ${locator}: Cache entry required but missing for ${locator}\n`;
  assert.equal(staleOf(`➤ YN0000: ┌ Fetch step\n${wants(unmade[0].locator)}`, unmade), "the archive needs x@patch:x#~/x.patch, whose patch does not apply: Cannot apply hunk #1");
  assert.equal(staleOf(wants(unmade[0].locator) + wants("left@npm:1.0.0"), unmade), "");
  assert.equal(staleOf(wants("another-x@patch:x#~/x.patch"), unmade), "");
  assert.equal(staleOf("➤ YN0028: The lockfile would have been modified\n", unmade), "");
});
