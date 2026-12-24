"use strict";
// The driver's workspaces step: the pinned Yarn discovers the project's
// workspaces in its checkout, through rules_yarn's plugin
// (`rules-yarn-workspaces`). The ground truth is Yarn's own published
// command, `yarn workspaces list --json`, run on the same checkout.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {installSettings, workspaces, yarnEnvironment} = require("../../yarn/private/install/driver.js");

const YARN = process.env.YARN_JS;
const PLUGIN = path.join(__dirname, "../../yarn/private/install/plugin.cjs");

// A checkout under a scratch directory: `files` maps each path under the
// project to its content, a manifest given as an object.
function checkout(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "workspaces-")));
  const project = path.join(dir, "project");
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, file)), {recursive: true});
    fs.writeFileSync(path.join(project, file), typeof content === "string" ? content : JSON.stringify(content));
  }
  const out = path.join(dir, "out");
  fs.mkdirSync(out);
  return {dir, project, out};
}

const discover = ({project, out}, extra = {}) => workspaces({plugin: PLUGIN, yarn: YARN, project, out, ...extra});

// Every file under `root`, with its bytes.
function snapshot(root) {
  const out = {};
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
      const p = path.join(rel, name);
      if (fs.lstatSync(path.join(root, p)).isDirectory()) walk(p);
      else out[p] = fs.readFileSync(path.join(root, p), "utf8");
    }
  };
  walk("");
  return out;
}

// What `yarn workspaces list --json` says of the checkout, in a copy of it
// with an empty lockfile, which the command's Project.find needs.
function listed(project) {
  const copy = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "listed-"));
  fs.cpSync(project, path.join(copy, "project"), {recursive: true});
  fs.writeFileSync(path.join(copy, "project", "yarn.lock"), "");
  for (const sub of ["home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(copy, sub));
  const result = cp.spawnSync(process.execPath, [YARN, "workspaces", "list", "--json"], {cwd: path.join(copy, "project"), env: yarnEnvironment(copy, ".rules-yarn-witness.yml"), encoding: "utf8"});
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return result.stdout.trim().split("\n").map((line) => JSON.parse(line).location).sort();
}

const PROJECT = {
  "package.json": {name: "root", private: true, workspaces: ["plugins/*/*", "libraries/*"]},
  "plugins/catalog/backend/package.json": {name: "catalog-backend"},
  "plugins/catalog/frontend/package.json": {name: "catalog-frontend"},
  "plugins/search/node/package.json": {name: "search-node"},
  "plugins/catalog/package.json": {name: "not-a-workspace"},
  "plugins/catalog/notes/readme.txt": "a directory the glob matches, without a manifest",
  "libraries/core/package.json": {name: "core", workspaces: ["sub/*"]},
  "libraries/core/sub/inner/package.json": {name: "inner"},
  "libraries/core/node_modules/hidden/package.json": {name: "hidden"},
  "elsewhere/package.json": {name: "elsewhere"},
};

const EXPECTED = [
  {path: ".", patterns: ["plugins/*/*", "libraries/*"], scripts: []},
  {path: "libraries/core", patterns: ["sub/*"], scripts: []},
  {path: "libraries/core/sub/inner", patterns: [], scripts: []},
  {path: "plugins/catalog/backend", patterns: [], scripts: []},
  {path: "plugins/catalog/frontend", patterns: [], scripts: []},
  {path: "plugins/search/node", patterns: [], scripts: []},
];

test("the workspaces are Yarn's: nested globs, two directory trees and a workspace's own workspaces, each with its patterns, sorted", () => {
  const c = checkout(PROJECT);
  const result = discover(c);
  assert.deepEqual(result, {errors: [], workspaces: EXPECTED});
  // The witness: Yarn's own command over the same checkout.
  assert.deepEqual(result.workspaces.map((w) => w.path).sort(), listed(c.project));
});


test("discovery reads the checkout and leaves it as it was", () => {
  const c = checkout({...PROJECT, ".yarnrc.yml": "plugins:\n  - path: ./absent-plugin.cjs\nyarnPath: ./absent-yarn.cjs\n"});
  const before = snapshot(c.project);
  assert.deepEqual(discover(c), {errors: [], workspaces: EXPECTED});
  assert.deepEqual(snapshot(c.project), before);
  assert.deepEqual(fs.readdirSync(c.out), []);
});

// The plugin's command run directly, as the driver runs it, but with the rc
// file name chosen here: the checkout holds a configuration under that same
// name, which Yarn would read if the command took the checkout's
// configuration (`Configuration.find` from the checkout), and which names a
// plugin that is not there, so reading it fails discovery. Through the
// driver the name is random, and could not show this.
test("discovery reads none of the checkout's configuration, even under the rc file name Yarn is reading", () => {
  const rcName = ".rules-yarn-witness.yml";
  const poisoned = "plugins:\n  - path: ./absent-plugin.cjs\nyarnPath: ./absent-yarn.cjs\nenableTransparentWorkspaces: false\n";
  const c = checkout({...PROJECT, [rcName]: poisoned, "plugins/catalog/backend/.rules-yarn-witness.yml": poisoned});
  for (const sub of ["home", "global", "cache", "tmp", "run"]) fs.mkdirSync(path.join(c.dir, sub));
  fs.writeFileSync(path.join(c.dir, "run", rcName), JSON.stringify(installSettings({loopback: null, architectures: null, plugin: PLUGIN, layout: null, verifyLinks: null, projectPlugins: [], requests: null})));
  const output = path.join(c.dir, "output.json");
  const run = cp.spawnSync(process.execPath, [YARN, "rules-yarn-workspaces", "--project", c.project, "--output", output], {cwd: path.join(c.dir, "run"), env: yarnEnvironment(c.dir, rcName), encoding: "utf8"});
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  const written = JSON.parse(fs.readFileSync(output, "utf8"));
  assert.deepEqual(written.errors, []);
  assert.deepEqual(written.workspaces, EXPECTED);
});

test("a lockfile Yarn cannot read fails discovery with Yarn's reason", () => {
  const c = checkout({...PROJECT, "yarn.lock": "__metadata:\n  version: 8\n\n\"x@npm:1.0.0\":\n  version: 1.0.0\n"});
  const errors = discover(c).errors;
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /^Yarn cannot read the project's workspaces: .*resolution/);
});

test("a workspace outside the project is refused, naming it", () => {
  const c = checkout({"package.json": {name: "root", private: true, workspaces: ["../shared/*"]}});
  fs.mkdirSync(path.join(c.dir, "shared", "lib"), {recursive: true});
  fs.writeFileSync(path.join(c.dir, "shared", "lib", "package.json"), JSON.stringify({name: "lib"}));
  assert.deepEqual(discover(c).errors, ["Yarn takes ../shared/lib, outside the project, as a workspace; the install builds only the project's own files"]);
});

test("workspaces Yarn cannot read are refused with Yarn's reason", () => {
  const c = checkout({"package.json": {name: "root", private: true, workspaces: ["packages/*"]}, "packages/a/package.json": {name: "same"}, "packages/b/package.json": {name: "same"}});
  const errors = discover(c).errors;
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /^Yarn cannot read the project's workspaces: Duplicate workspace name same/);
});

test("a missing plugin is refused before Yarn runs", () => {
  const c = checkout(PROJECT);
  assert.deepEqual(discover(c, {plugin: path.join(c.dir, "absent.cjs")}).errors, [`rules_yarn's Yarn plugin is not at ${path.join(c.dir, "absent.cjs")}, so Yarn cannot read the project for the install`]);
});

test("a plugin that writes no list of workspaces is refused", () => {
  const c = checkout(PROJECT);
  const plugin = path.join(c.dir, "silent.cjs");
  fs.writeFileSync(plugin, `module.exports = {name: "silent", factory: (require) => {
  const {BaseCommand} = require("@yarnpkg/cli");
  const {Option} = require("clipanion");
  class Workspaces extends BaseCommand {
    static paths = [["rules-yarn-workspaces"]];
    project = Option.String("--project");
    output = Option.String("--output");
    async execute() { return 0; }
  }
  return {commands: [Workspaces]};
}};
`);
  const errors = discover(c, {plugin}).errors;
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /^rules_yarn's Yarn plugin wrote no list of workspaces, so Yarn did not run it/);
});
