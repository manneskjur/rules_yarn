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

const {parseArguments, prepare} = require("../../yarn/private/install/offline_production.js");

const {YARN_JS, BSDTAR, FIXTURE_REGISTRY, ZIP_WORKER} = process.env;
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
let registry;
let origin;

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
  await download();
});
// Each package's tarball as the rule gives it, with the name of the cache file
// Yarn made of it and what yarn.lock records.
const tarballs = [];
async function download() {
  const zips = fs.readdirSync(cache);
  for (const [, locator, entry] of fs.readFileSync(path.join(project, "yarn.lock"), "utf8").matchAll(/^ {2}resolution: "(.*@npm:.*)"\n((?: {2}.*\n)*)/gm)) {
    const [, ident, version] = /^(.+)@npm:(.+)$/.exec(locator);
    const name = zips.find((f) => f.startsWith(`${ident.replace("/", "-")}-npm-${version}-`));
    const response = await fetch(`${origin}/${ident}/-/${ident.replace(/^.*\//, "")}-${version}.tgz`);
    assert.equal(response.status, 200, locator);
    const tarball = path.join(root, "tarballs", `${tarballs.length}.tgz`);
    write(tarball, "");
    fs.writeFileSync(tarball, Buffer.from(await response.arrayBuffer()));
    tarballs.push({name, tarball, locator, checksum: /^ {2}checksum: (.*)$/m.exec(entry)?.[1] ?? "none"});
  }
}
const zips = (directory) => fs.readdirSync(directory).filter((f) => f.endsWith(".zip")).map((f) => path.join(directory, f));
function lock(cwd) {
  const locked = cp.spawnSync(process.execPath, [YARN_JS, "install"], {
    cwd,
    encoding: "utf8",
    env: {PATH: path.dirname(process.execPath), HOME: root, YARN_ENABLE_GLOBAL_CACHE: "false", YARN_CACHE_FOLDER: cache, YARN_ENABLE_MIRROR: "false", YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_ENABLE_TELEMETRY: "false"},
  });
  assert.equal(locked.status, 0, locked.stdout + locked.stderr);
}
after(() => registry?.kill());

let count = 0;
// Archives with `changes` to the options the rule gives; what the archive holds.
function archive(changes = {}) {
  const output = changes.output ?? path.join(root, `${count++}.tar.gz`);
  const options = {
    output, yarn: YARN_JS, tar: BSDTAR, plugin: PLUGIN, ...PLATFORM,
    settings: write(path.join(root, "settings.yml"), `npmRegistryServer: "${origin}"\nunsafeHttpWhitelist: ["127.0.0.1"]\n`),
    production: true, workspaces: ["--production"], workspaceManifests: Object.keys(MANIFESTS), projectPlugins: [], manifests: {}, requests: {},
    cache: [], tarballs, zipWorker: ZIP_WORKER,
    project: Object.fromEntries([...Object.keys(MANIFESTS), "yarn.lock"].map((f) => [f, path.join(project, f)])),
    ...changes,
  };
  // As Bazel gives an action its inputs.
  for (const file of Object.values(options.project)) fs.chmodSync(file, 0o444);
  prepare(options);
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

test("an archive holds the focused workspace's dependencies as Yarn lays them out: links, modes, one platform's binary, and nothing Yarn keeps for itself", () => {
  const {listing, files} = archive();
  assert.match(listing, /node_modules\/library -> \.\.\/packages\/library/);
  assert.match(listing, /^-rwxr-xr-x .*node_modules\/prebuilt-linux-arm64\/bin\/prebuilt$/m);
  assert.match(listing, /^-rw-r--r-- .*node_modules\/right\/index\.js$/m);
  assert.deepEqual([...new Set(files.map((f) => f.split("/")[1]))].sort(), ["by-libc", "by-libc-glibc", "prebuilt", "prebuilt-linux-arm64", "right"]);
  assert.match(archive({libc: "musl"}).listing, /node_modules\/by-libc-musl\//);
  assert.doesNotMatch(listing, /\.yarn-state|\.package-map/);
});

test("the dependencies are laid out in temporary space, never beside the output, and none of it is left, also when Yarn fails", () => {
  const temporary = fs.mkdtempSync(path.join(root, "temporary-"));
  const outputs = fs.mkdtempSync(path.join(root, "outputs-"));
  const seen = path.join(root, "seen.json");
  // The tar given, run once everything is laid out.
  const tar = path.join(root, "tar.sh");
  fs.writeFileSync(tar, `#!/bin/sh\n{ pwd -P; ls -A '${outputs}'; } >'${seen}'\nexec '${BSDTAR}' "$@"\n`, {mode: 0o755});
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  try {
    archive({output: path.join(outputs, "dependencies.tar.gz"), tar});
    assert.deepEqual(fs.readdirSync(temporary), []);
    const yarn = write(path.join(root, "failed.cjs"), 'require("node:fs").writeFileSync("laid-out", ""); process.exit(1);');
    assert.throws(() => archive({yarn}), /Yarn could not lay out the dependencies/);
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
test("each file of the cache the action is given is opened once", () => {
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
    archive({yarn, production: false, workspaces: [], cache: zips(cache), tarballs: []});
  } finally {
    restore();
  }
  const lines = fs.readFileSync(opened, "utf8").trim().split("\n");
  assert.ok(lines.some((file) => file.includes("/rules-yarn-archive-")), "Yarn opened no cache file");
  const given = fs.readdirSync(cache).filter((f) => f.endsWith(".zip"));
  assert.deepEqual(lines.filter((file) => path.dirname(file) === cache).map((file) => path.basename(file)).sort(), given.sort());
});

test("two files, or two links, that share an inode, as a remote worker's file system may give two alike, are archived each as itself", () => {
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
  const {listing, files} = archive({yarn});
  assert.deepEqual(files, ["node_modules/a/one", "node_modules/a/two"], listing);
  assert.match(listing, /^l.* \.\/node_modules\/a\/three -> one$/m);
  assert.match(listing, /^l.* \.\/node_modules\/a\/four -> one$/m);
});

test("a Yarn ended by a signal is reported with the signal", () => {
  const yarn = write(path.join(root, "ended.cjs"), 'process.kill(process.pid, "SIGKILL");');
  assert.throws(() => archive({yarn}), /Yarn could not lay out the dependencies:\n\nYarn was ended by SIGKILL$/);
});

test("its bytes are the same each time, with no time in them, nor the umask", () => {
  const first = fs.readFileSync(archive().output);
  const umask = process.umask(0o077);
  const second = fs.readFileSync(archive().output);
  process.umask(umask);
  assert.deepEqual(first, second);
  assert.equal(first.readUInt16BE(0), 0x1f8b);
  assert.equal(first.readUInt32LE(4), 0);
});

test("development dependencies are left out unless asked for", () => {
  assert.doesNotMatch(archive().listing, /node_modules\/(tooling|left)/);
  const {listing} = archive({production: false});
  assert.match(listing, /node_modules\/tooling -> \.\.\/packages\/tooling/);
  assert.match(listing, /node_modules\/left\/index\.js/);
});

test("no package's scripts run, whatever dependenciesMeta says", () => {
  // The fixture's postinstall writes `postinstall-ran`, and is one Yarn would
  // run: the root's manifest has `dependenciesMeta.prebuilt.built: true`.
  assert.doesNotMatch(archive().listing, /postinstall-ran/);
  assert.doesNotMatch(archive(own({"package.json": {dependenciesMeta: undefined}})).listing, /postinstall-ran/);
  // Yarn runs a workspace's own whatever `enableScripts` says.
  for (const script of ["preinstall", "install", "postinstall"]) {
    const scripts = {[script]: "node -e \"require('fs').writeFileSync(process.env.PROJECT_CWD + '/node_modules/ran', '')\""};
    const {listing} = archive({...own({"package.json": {scripts}, "packages/app/package.json": {scripts}}), workspaces: []});
    assert.match(listing, /node_modules\/right/);
    assert.doesNotMatch(listing, /node_modules\/ran/, script);
  }
});

test("a package the cache does not have is not fetched, and fails the archive", () => {
  const before = requests();
  assert.throws(() => archive({tarballs: tarballs.filter(({locator}) => locator !== "right@npm:1.0.0")}), /YN0056.*right@npm:1\.0\.0.*Cache entry required but missing/s);
  assert.equal(requests(), before, "the archive reached the registry");
});

test("a cache file whose bytes are not those locked is refused", () => {
  const changed = path.join(root, "changed");
  fs.cpSync(cache, changed, {recursive: true});
  const zip = fs.readdirSync(changed).find((f) => f.startsWith("right-"));
  fs.copyFileSync(path.join(changed, fs.readdirSync(changed).find((f) => f.startsWith("left-"))), path.join(changed, zip));
  assert.throws(() => archive({cache: zips(changed), tarballs: []}), /checksum|YN0018/i);
});

test("a tarball that does not give the locked checksum is refused before Yarn starts, and so is one without a checksum that is no package", () => {
  const yarn = write(path.join(root, "started.cjs"), 'require("node:fs").writeFileSync(process.env.HOME + "/../../started", "");');
  const right = tarballs.find(({locator}) => locator === "right@npm:1.0.0");
  const with_ = (change) => ({yarn, tarballs: tarballs.map((one) => (one === right ? {...one, ...change} : one))});
  const left = tarballs.find(({locator}) => locator === "left@npm:1.0.0");
  assert.throws(() => archive(with_({tarball: left.tarball})), new RegExp(`^Error: right@npm:1\\.0\\.0: the package does not match yarn\\.lock, which records the checksum ${right.checksum}`));
  assert.throws(() => archive(with_({checksum: "none", tarball: write(path.join(root, "page.tgz"), "<html>")})), /^Error: right@npm:1\.0\.0: /);
  assert.throws(() => archive(with_({checksum: ""})), /^Error: right@npm:1\.0\.0: "" is no checksum/);
  assert.deepEqual(archive({cache: zips(cache), tarballs: []}).files, archive().files);
});

test("a dependency yarn.lock does not record is refused, needing the network or not", () => {
  // Yarn would ask the registry for this one.
  const before = requests();
  assert.throws(() => archive(own({"packages/app/package.json": {dependencies: {"@fx/other": "1.0.0"}}})), /@fx\/other/);
  assert.equal(requests(), before, "the archive reached the registry");
  for (const protocol of ["portal", "link"]) {
    assert.throws(() => archive(own({"packages/app/package.json": {dependencies: {added: `${protocol}:../library`}}})), new RegExp(`added@${protocol}:.* resolves to .*, but yarn\\.lock does not record it`));
  }
});

test("a dependency whose range a dev dependency overrides is refused, saying what to change", () => {
  assert.throws(() => archive(own({"packages/app/package.json": {dependencies: {right: "^1.0.0"}, devDependencies: {right: "2.0.0"}}}, true)), /YN0080[^]*Give both the same range/);
});

test("only a workspace's package.json is taken for a manifest, and one may start with a byte-order mark", () => {
  const marked = write(path.join(root, "marked.json"), `\uFEFF${JSON.stringify(MANIFESTS["packages/library/package.json"])}`);
  const template = write(path.join(root, "template.json"), "{\"name\": {{name}}}");
  const {listing} = archive({project: {...staged(), "packages/library/package.json": marked, "templates/package.json": template}});
  assert.match(listing, /node_modules\/right\/index\.js/);
});

test("a link that leads out of the project is refused, naming it", () => {
  assert.throws(() => archive(own({"packages/app/package.json": {dependencies: {outside: "link:../../../outside"}}}, true)), /a link outside the project: .*node_modules\/outside -> /);
});

test("a manifest given in place of the project's may only leave dependencies out", () => {
  assert.doesNotMatch(archive({manifests: given("packages/app/package.json", {dependencies: {prebuilt: "1.0.0"}})}).listing, /node_modules\/(library|right)/);
  assert.throws(() => archive({manifests: given("packages/app/package.json", {dependencies: {tooling: "workspace:*"}})}), /can only remove dependencies: packages\/app\/package\.json: dependencies/);
  assert.throws(() => archive({manifests: given("packages/app/package.json", {name: "other"})}), /can only remove dependencies: packages\/app\/package\.json: name/);
});

test("a project plugin's request is answered from what is pinned, and one that is not fails the archive though the plugin ignores it", () => {
  const plugin = `module.exports = {name: "asks", factory: (require) => ({hooks: {async afterAllInstalled(project) {
    try { console.log("answered " + await require("@yarnpkg/core").httpUtils.get("${origin}/static/pinned", {configuration: project.configuration})); } catch {}
  }}})};`;
  const changes = {projectPlugins: ["asks.cjs"], project: {...Object.fromEntries([...Object.keys(MANIFESTS), "yarn.lock"].map((f) => [f, path.join(project, f)])), "asks.cjs": write(path.join(root, "asks.cjs"), plugin)}};
  const before = requests();
  assert.throws(() => archive(changes), /made a request the pin file does not record:\n.*\/static\/pinned/);
  assert.match(archive({...changes, requests: {[`${origin}/static/pinned`]: write(path.join(root, "pinned"), "pinned")}}).listing, /node_modules\/right/);
  assert.equal(requests(), before);
});

test("the rule's arguments: one a line, each file its own", () => {
  const file = write(path.join(root, "arguments"), ["--output", "o", "--libc", "musl", "--development", "--workspace", "--production", "--cache", "c/a b.zip", "--zip-worker", "w.js", "--tarball", "b.zip", "b.tgz", "b@npm:1.0.0", "none", "--project", "package.json", "p", ""].join("\n"));
  const parsed = parseArguments([`@${file}`]);
  assert.deepEqual([parsed.output, parsed.libc, parsed.production, parsed.workspaces, parsed.cache, parsed.project], ["o", "musl", false, ["--production"], ["c/a b.zip"], {"package.json": "p"}]);
  assert.deepEqual([parsed.zipWorker, parsed.tarballs], ["w.js", [{name: "b.zip", tarball: "b.tgz", locator: "b@npm:1.0.0", checksum: "none"}]]);
  assert.throws(() => parseArguments([`@${write(path.join(root, "unknown"), "--what\n")}`]), /unknown argument --what/);
});
