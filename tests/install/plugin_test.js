"use strict";
// rules_yarn's Yarn plugin (plugin.cjs), run by the pinned Yarn as the driver
// runs it: listed by path in the configuration the driver writes, with the
// driver's environment. The ground truth is what Yarn writes to disk, read
// back here with readlink, and the lockfile Yarn reads. Each project here
// needs no registry: its packages are workspaces and `link:` directories.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {installSettings, pluginOutput, yarnEnvironment} = require("../../yarn/private/install/driver.js");
const {OUTPUT_VERSION} = require("../../yarn/private/install/plugin.cjs");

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
const withLayout = (file, plugin = PLUGIN) => installSettings({loopback: null, architectures: {}, plugin, layout: file});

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
  assert.deepEqual(layout.scripts, {".": ["build", "z-last"], "packages/a": ["test"], "packages/b": []});
  assert.deepEqual(Object.keys(layout.architecture).sort(), ["cpu", "libc", "os"]);
  assert.equal(layout.architecture.os, process.platform);
});

test("without a layout path the hook writes nothing", () => {
  const {dir} = project();
  install(dir, installSettings({loopback: null, architectures: {}, plugin: PLUGIN, layout: null}));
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
  return {configuration: {rulesYarnLayoutPath: {description: "", type: SettingsType.ABSOLUTE_PATH, default: null}}};
}};
`);
  const file = path.join(dir, "layout.json");
  install(dir, withLayout(file, stub));
  assert.throws(() => pluginOutput(file, "layout", ""), /^Error: rules_yarn's Yarn plugin wrote no layout, so Yarn did not run it$/);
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
  yarn(dir, installSettings({loopback: null, architectures: {}, plugin: PLUGIN, layout: null}), ["rules-yarn-lockfile", "--output", output]);
  assert.deepEqual(pluginOutput(output, "list", ""), {version: OUTPUT_VERSION, errors: [], npm: [
    {resolution: "@s/x@npm:1.0.0-beta.1", ident: "@s/x", version: "1.0.0-beta.1"},
    {resolution: "is-number@npm:7.0.0", ident: "is-number", version: "7.0.0"},
  ]});
});
