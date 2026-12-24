"use strict";
// unpack.js against the pinned Yarn: for tarballs of many shapes, Yarn installs
// each from a local registry, and unpack.js must accept the checksum Yarn
// wrote to the lockfile and write the tree Yarn laid out.

const test = require("node:test");
const {after, before} = test;
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const {tar} = require("./tarballs.js");
const {unpack} = require("../../yarn/private/install/unpack.js");

const {FIXTURE_REGISTRY, YARN_JS, ZIP_WORKER} = process.env;
const root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "unpack-yarn-")));
const LONG = `${"d".repeat(90)}/${"e".repeat(90)}/${"f".repeat(90)}.js`;

// Each case's entries after package.json.
const CASES = {
  "plain": [{name: "package/index.js", data: "1"}, {name: "package/lib/a.js", data: "2"}],
  "directories": [{name: "package/", type: "5"}, {name: "package/empty/", type: "5"}, {name: "package/odd/", type: "5", mode: 0o600}, {name: "package/odd/a", data: "1"}],
  "modes": [0o755, 0o644, 0o600, 0o444, 0o711, 0o654, 0o645, 0o4755].map((mode) => ({name: `package/m${mode.toString(8)}`, mode, data: "m"})),
  "top-directory": [{name: "other/b.js", data: "b"}, {name: "./package/c.js", data: "c"}],
  "pax-path": [{name: "package/short", pax: {path: `package/${LONG}`}, data: "long"}, {name: "package/é", pax: {path: "package/ünï/é.js"}, data: "u"}],
  "pax-size": [{name: "package/sized", pax: {size: "700"}, size: 0, data: "s".repeat(700)}, {name: "package/after", data: "after"}],
  "pax-other": [{name: "package/a", pax: {mtime: "1700000000.5", comment: "x"}, data: "a"}],
  "gnu-long": [{name: "package/short", gnu: `package/${LONG}`, data: "long"}],
  "base-256": [{name: "package/big", base256: true, data: "b".repeat(1500)}],
  "hard-link": [{name: "package/a", data: "a"}, {name: "package/hard", type: "1", link: "package/a"}],
  "directory-with-data": [{name: "package/d/", type: "5", data: "z".repeat(600)}, {name: "package/after", data: "after"}],
  "repeated": [{name: "package/twice", data: "first"}, {name: "package/b", data: "b"}, {name: "package/twice", mode: 0o755, data: "second"}],
  "names": [{name: "package/a b", data: "1"}, {name: "package/a:b", data: "2"}, {name: "package/日本.js", data: "3"}, {name: "package/-x", data: "4"}, {name: "package/%2f", data: "5"}],
  "file-named-directory": [{name: "package/slash/", data: ""}, {name: "package/slash/in", data: "1"}],
  "escapes": [{name: "/package/absolute", data: "1"}, {name: "package/../up", data: "2"}, {name: "package/x/../../../up", data: "3"}, {name: "top", data: "4"}],
  "devices": [{name: "package/pipe", type: "6"}, {name: "package/char", type: "3"}, {name: "package/after", data: "1"}],
  "binary": [{name: "package/bytes", data: Buffer.from(Array.from({length: 5000}, (_, i) => (i * 7) % 256))}],
  "@scope/scoped": [{name: "package/index.js", data: "scoped"}],
};

// Those Yarn does not install.
const REFUSED = {
  "file-and-directory": [{name: "package/a", data: "a"}, {name: "package/a/b", data: "b"}],
};

const version = "1.0.0";
let registry;
let url;
const installed = {};

function yarnInstall(name, dependencies, level) {
  const project = path.join(root, name);
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "root", dependencies}));
  fs.writeFileSync(path.join(project, "yarn.lock"), "");
  fs.writeFileSync(path.join(project, ".yarnrc.yml"), JSON.stringify({npmRegistryServer: url, unsafeHttpWhitelist: ["127.0.0.1"], nodeLinker: "pnpm", enableScripts: false, compressionLevel: level}));
  const {status, stdout, stderr} = cp.spawnSync(process.execPath, [YARN_JS, "install"], {
    cwd: project,
    encoding: "utf8",
    env: {PATH: path.dirname(process.execPath), HOME: root, YARN_ENABLE_GLOBAL_CACHE: "false", YARN_ENABLE_MIRROR: "false", YARN_GLOBAL_FOLDER: path.join(root, `global-${name}`), YARN_ENABLE_IMMUTABLE_INSTALLS: "false", YARN_ENABLE_TELEMETRY: "false"},
  });
  return {project, status, output: stdout + stderr};
}

before(async () => {
  const state = path.join(root, "registry");
  fs.mkdirSync(state);
  const published = Object.entries({...CASES, ...REFUSED}).map(([name, entries], i) => {
    const file = `case-${i}.tgz`;
    fs.writeFileSync(path.join(state, file), zlib.gzipSync(tar([{name: "package/package.json", data: JSON.stringify({name, version})}, ...entries])));
    return {name, version, file};
  });
  fs.writeFileSync(path.join(state, "packages.json"), JSON.stringify(published));
  registry = cp.spawn(process.execPath, [FIXTURE_REGISTRY, state], {stdio: "inherit"});
  process.on("exit", () => registry.kill());
  const port = path.join(state, "port");
  for (let i = 0; i < 200 && !fs.existsSync(port); i++) await new Promise((resolve) => setTimeout(resolve, 50));

  url = `http://127.0.0.1:${fs.readFileSync(port, "utf8").trim()}`;

  for (const level of [0, 7, "mixed"]) {
    // An alias too: the zip's directory has the package's name, not the alias's.
    const dependencies = {...Object.fromEntries(Object.keys(CASES).map((name) => [name, version])), "an-alias": `npm:@scope/scoped@${version}`, "plain-alias": `npm:plain@${version}`};
    const {project, status, output} = yarnInstall(`project-${level}`, dependencies, level);
    assert.equal(status, 0, output);
    const lock = fs.readFileSync(path.join(project, "yarn.lock"), "utf8");
    const checksums = Object.fromEntries([...lock.matchAll(/^ {2}resolution: "(.*)"\n(?: {2}.*\n| {4}.*\n)*? {2}checksum: (.*)$/gm)].map((m) => [m[1], m[2]]));
    installed[level] = {project, dependencies, checksums};
  }
});
after(() => {
  registry?.kill();
  fs.rmSync(root, {recursive: true, force: true});
});

// Every directory and file, whether it can be run, and its bytes.
const tree = (dir) => fs.readdirSync(dir, {recursive: true}).sort().map((f) => {
  const st = fs.lstatSync(path.join(dir, f));
  return st.isDirectory() ? `${f}/` : `${f} ${st.mode & 0o111 ? "x" : "-"} ${crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex")}`;
});

const NAMES = [...Object.keys(CASES), "an-alias", "plain-alias"];
for (const level of [0, 7, "mixed"]) {
  for (const name of NAMES) {
    test(`${name}, at level ${level}: the checksum holds, and the tree is the one Yarn installed`, async () => {
      const {project, checksums, dependencies} = installed[level];
      const real = dependencies[name].startsWith("npm:") ? dependencies[name].slice(4).replace(/@[^@]*$/, "") : name;
      const locator = `${real}@npm:${version}`;
      const checksum = checksums[locator];
      assert.ok(checksum, `yarn.lock has no checksum for ${locator}`);
      const tarball = path.join(root, "registry", `case-${Object.keys(CASES).indexOf(real)}.tgz`);
      const yarn = tree(fs.realpathSync(path.join(project, "node_modules", name)));
      for (const [index, given] of [checksum, null].entries()) {
        const out = path.join(root, "out", `${level}-${NAMES.indexOf(name)}-${index}`);
        await unpack({worker: ZIP_WORKER, tarball, locator, checksum: given, out});
        assert.deepEqual(tree(out), yarn);
      }
    });
  }
}

for (const [index, name] of Object.keys(REFUSED).entries()) {
  test(`${name}: neither Yarn nor unpack.js installs it`, async () => {
    const {status, output} = yarnInstall(`refused-${index}`, {[name]: version}, 0);
    assert.notEqual(status, 0, output);
    assert.match(output, new RegExp(name));
    const tarball = path.join(root, "registry", `case-${Object.keys(CASES).length + index}.tgz`);
    const out = path.join(root, "out", `refused-${index}`);
    await assert.rejects(unpack({worker: ZIP_WORKER, tarball, locator: `${name}@npm:${version}`, checksum: null, out}));
    assert.equal(fs.existsSync(out), false);
  });
}
