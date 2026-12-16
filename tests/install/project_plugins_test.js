"use strict";
// A project's own Yarn plugins, run by the pinned Yarn as the install and
// the pin target run them: which plugins `.yarnrc.yml` has Yarn load, and of
// what kind (driver.js `plugins`, plugin.cjs `rules-yarn-plugins`); the
// requests rules_yarn's `wrapNetworkRequest` hook answers, records and
// refuses; and the plan's refusal of a plugin setting the install does not
// carry. The ground truth is what Yarn itself does: the checksums are Yarn's
// `plugin import` digests computed here independently (SHA-512, hex), and
// the requests reach a server the test runs, which counts them.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {installSettings, plan, plugins, yarnEnvironment} = require("../../yarn/private/install/driver.js");
const {recordedRequests} = require("../../yarn/private/install/pin.cjs");

const YARN = process.env.YARN_JS;
const PLUGIN = path.join(__dirname, "../../yarn/private/install/plugin.cjs");
const REQUEST_PLUGIN = path.join(__dirname, "testdata/request_plugin.cjs");
const RC = ".rules-yarn-test.yml";

const scratch = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), prefix)));
const sha512 = (bytes) => crypto.createHash("sha512").update(bytes).digest("hex");
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

// A server on 127.0.0.1, in a process of its own (the Yarn runs here are
// synchronous, and would hold up a server in this one), answering each path
// in `routes` with its body and anything else with 404, and writing down
// every request.
const SERVER = `
const fs = require("fs"), http = require("http");
const [routes, log] = [JSON.parse(process.argv[1]), process.argv[2]];
const s = http.createServer((req, res) => {
  fs.appendFileSync(log, req.method + " " + req.url + "\\n");
  if (req.method === "GET" && Object.hasOwn(routes, req.url)) { res.writeHead(200); res.end(routes[req.url]); return; }
  res.writeHead(404); res.end();
});
s.listen(0, "127.0.0.1", () => console.log(s.address().port));
`;
async function server(routes) {
  const log = path.join(scratch("server-"), "requests");
  fs.writeFileSync(log, "");
  const child = cp.spawn(process.execPath, ["-e", SERVER, JSON.stringify(routes), log], {stdio: ["ignore", "pipe", "inherit"]});
  const port = await new Promise((resolve, reject) => {
    child.stdout.once("data", (d) => resolve(String(d).trim()));
    child.once("exit", (code) => reject(new Error(`the test server exited with ${code}`)));
  });
  return {
    origin: `http://127.0.0.1:${port}`,
    seen: () => fs.readFileSync(log, "utf8").split("\n").filter((l) => l !== ""),
    close: () => new Promise((resolve) => { child.once("exit", resolve); child.kill(); }),
  };
}

// ---- Which plugins `.yarnrc.yml` has Yarn load, and their kind.

// A checkout: a project with `.yarnrc.yml` holding `rc`, and the files given.
function checkout(rc, files = {}) {
  const dir = scratch("plugins-");
  const project = path.join(dir, "project");
  fs.mkdirSync(project, {recursive: true});
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "root", private: true}));
  fs.writeFileSync(path.join(project, ".yarnrc.yml"), rc);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), {recursive: true});
    fs.writeFileSync(path.join(dir, file), content);
  }
  return {dir, project};
}

function pluginsOf(c, downloads = {}) {
  return plugins({out: c.dir, plugin: PLUGIN, yarn: YARN, project: c.project, yarnrc: path.join(c.project, ".yarnrc.yml"), downloads});
}

const LOCAL = "module.exports = {name: 'local', factory: () => ({})};\n";
const SPEC = "https://plugins.example/remote.cjs";

test("a plugin whose file is in the project is local, by a path or a mapping, its checksum checked when given", () => {
  const c = checkout(`plugins:\n  - .yarn/plugins/a.cjs\n  - path: .yarn/plugins/b.cjs\n    spec: "${SPEC}"\n    checksum: ${sha512(LOCAL)}\n`, {
    "project/.yarn/plugins/a.cjs": LOCAL,
    "project/.yarn/plugins/b.cjs": LOCAL,
  });
  const result = pluginsOf(c);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.plugins.map((p) => [p.path, p.kind]), [[".yarn/plugins/a.cjs", "local"], [".yarn/plugins/b.cjs", "local"]]);
  assert.equal(result.plugins[1].source, path.join(c.project, ".yarn/plugins/b.cjs"));
});

test("a local plugin whose bytes do not have its entry's checksum is refused", () => {
  const c = checkout(`plugins:\n  - path: .yarn/plugins/b.cjs\n    checksum: ${sha512("another plugin")}\n`, {"project/.yarn/plugins/b.cjs": LOCAL});
  assert.deepEqual(pluginsOf(c).errors, ["the Yarn plugin .yarn/plugins/b.cjs does not have the checksum .yarnrc.yml records for it; it changed after it was imported. Import it again, or correct its checksum"]);
});

test("a plugin missing from the project with an http(s) spec is external, its pinned download checked against its checksum", () => {
  const remote = "module.exports = {name: 'remote', factory: () => ({})};\n";
  const c = checkout(`plugins:\n  - path: .yarn/plugins/r.cjs\n    spec: "${SPEC}"\n    checksum: ${sha512(remote)}\n`, {"good.cjs": remote, "bad.cjs": "tampered"});
  const listed = pluginsOf(c);
  assert.deepEqual(listed.errors, []);
  assert.deepEqual(listed.plugins.map((p) => [p.path, p.kind, p.spec]), [[".yarn/plugins/r.cjs", "external", SPEC]]);
  assert.deepEqual(pluginsOf(c, {[SPEC]: path.join(c.dir, "good.cjs")}).errors, []);
  assert.deepEqual(pluginsOf(c, {[SPEC]: path.join(c.dir, "bad.cjs")}).errors, [`the Yarn plugin .yarn/plugins/r.cjs pinned from ${SPEC} does not have the checksum .yarnrc.yml records for it`]);
});

test("a plugin Yarn lists as legacy is skipped, as Yarn skips it", () => {
  const c = checkout("plugins:\n  - path: .yarn/plugins/@yarnpkg/plugin-workspace-tools.cjs\n    spec: \"@yarnpkg/plugin-workspace-tools\"\n");
  assert.deepEqual(pluginsOf(c), {errors: [], plugins: []});
});

test("plugins that are not a list load nothing, as in Yarn, which reads the document's own `plugins` whatever marks the document; no .yarnrc.yml lists none", () => {
  for (const rc of ["plugins:\n  onConflict: reset\n  value:\n    - a.cjs\n", "plugins: a.cjs\n", ""]) {
    assert.deepEqual(pluginsOf(checkout(rc)), {errors: [], plugins: []}, rc);
  }
  const marked = checkout("onConflict: extend\nplugins:\n  - a.cjs\n", {"project/a.cjs": LOCAL});
  assert.deepEqual(pluginsOf(marked).plugins.map((p) => p.path), ["a.cjs"]);
  const c = checkout("");
  assert.deepEqual(plugins({out: c.dir, plugin: PLUGIN, yarn: YARN, project: c.project, yarnrc: null, downloads: {}}), {errors: [], plugins: []});
});

test("a plugin outside the project, or one Yarn could not load, is refused whatever the attributes", () => {
  const c = checkout(`plugins:\n  - ../outside.cjs\n  - path: .yarn/plugins/gone.cjs\n  - path: .yarn/plugins/odd.cjs\n    spec: "file:/somewhere.cjs"\n  - spec: "${SPEC}"\n`, {"outside.cjs": LOCAL});
  assert.deepEqual(pluginsOf(c).errors, [
    ".yarnrc.yml lists the Yarn plugin ../outside.cjs, which is outside the project; Yarn would load it from a file the install cannot declare as an input. Keep the plugin inside the project, as `yarn plugin import` does under .yarn/plugins",
    "the Yarn plugin .yarn/plugins/gone.cjs that .yarnrc.yml lists is not in the project, and its entry has no `spec` to download it from, so Yarn cannot load it",
    "the Yarn plugin .yarn/plugins/odd.cjs that .yarnrc.yml lists is not in the project, and its `spec` file:/somewhere.cjs is not an http(s) URL Yarn downloads it from",
    `.yarnrc.yml lists a plugin with no path (${JSON.stringify({spec: SPEC})}), which Yarn cannot load`,
  ]);
});

// ---- The hook: answered, refused, passed on.

// A project in `dir` with `settings` as the install's own configuration,
// loading rules_yarn's plugin and the test plugin after it.
function servingProject(served, loopback) {
  const dir = scratch("serve-");
  for (const sub of ["home", "global", "cache", "tmp", "project"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  fs.writeFileSync(path.join(dir, "project", "package.json"), JSON.stringify({name: "root", private: true}));
  const requests = path.join(dir, "requests.json");
  const refused = path.join(dir, "refused.txt");
  fs.writeFileSync(refused, "");
  fs.writeFileSync(requests, JSON.stringify({loopback, served, refused}));
  const settings = installSettings({loopback: loopback ?? null, architectures: null, plugin: PLUGIN, layout: null, verifyLinks: null, projectPlugins: [REQUEST_PLUGIN], requests});
  settings.unsafeHttpWhitelist = ["127.0.0.1"];
  fs.writeFileSync(path.join(dir, "project", RC), JSON.stringify(settings));
  const request = (...args) => {
    const r = cp.spawnSync(process.execPath, [YARN, "test-request", ...args], {cwd: path.join(dir, "project"), env: yarnEnvironment(dir, RC), encoding: "utf8"});
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  return {dir, request, refused: () => fs.readFileSync(refused, "utf8").split("\n").filter((l) => l !== "")};
}

test("a pinned request is answered from its file, as bytes or as JSON, and reaches no network", async () => {
  const dir = scratch("files-");
  fs.writeFileSync(path.join(dir, "manifest.json"), '{"releaseVersion": "1.0.0"}');
  const s = await server({});
  try {
    const url = `${s.origin}/v1/manifest.json`;
    const p = servingProject({[url]: path.join(dir, "manifest.json")}, null);
    assert.deepEqual(p.request("--url", url), {ok: true, body: '{"releaseVersion": "1.0.0"}'});
    assert.deepEqual(p.request("--url", url, "--json"), {ok: true, body: {releaseVersion: "1.0.0"}});
    assert.deepEqual(s.seen(), []);
    assert.deepEqual(p.refused(), []);
  } finally {
    await s.close();
  }
});

test("a request the pin file does not record, or that is not a plain GET, is refused and written down, and reaches no network", async () => {
  const dir = scratch("files-");
  fs.writeFileSync(path.join(dir, "x"), "x");
  const s = await server({"/other": "other"});
  try {
    const pinned = `${s.origin}/pinned`;
    const p = servingProject({[pinned]: path.join(dir, "x")}, null);
    const other = p.request("--url", `${s.origin}/other`);
    assert.equal(other.ok, false);
    assert.match(other.error, /rules_yarn refused the request to http:\/\/127\.0\.0\.1:\d+\/other: the pin file records no such request/);
    const put = p.request("--url", pinned, "--method", "PUT");
    assert.equal(put.ok, false);
    assert.match(put.error, /it is a PUT request/);
    assert.deepEqual(p.refused(), [`${s.origin}/other`, pinned]);
    assert.deepEqual(s.seen(), []);
  } finally {
    await s.close();
  }
});

test("a request to the install's loopback registry is passed on to Yarn", async () => {
  const s = await server({"/left": "metadata"});
  try {
    const p = servingProject({}, s.origin);
    assert.deepEqual(p.request("--url", `${s.origin}/left`), {ok: true, body: "metadata"});
    assert.deepEqual(s.seen(), ["GET /left"]);
    assert.deepEqual(p.refused(), []);
  } finally {
    await s.close();
  }
});

// ---- Recording, as the pin target does it.

// A project in the "checkout" whose own configuration loads the test plugin,
// which fetches `urls` while Yarn resolves the project; locked offline. The
// root depends on a workspace, so that the plugin's reduceDependency runs.
function recordingProject(urls, networkOrigin) {
  const dir = scratch("record-");
  const project = path.join(dir, "project");
  for (const sub of ["home", "global", "cache", "tmp", "project/packages/a", "project/.yarn/plugins"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "root", private: true, workspaces: ["packages/*"], dependencies: {a: "workspace:*"}}));
  fs.writeFileSync(path.join(project, "packages/a/package.json"), JSON.stringify({name: "a", version: "1.0.0"}));
  fs.copyFileSync(REQUEST_PLUGIN, path.join(project, ".yarn/plugins/requests.cjs"));
  fs.writeFileSync(path.join(project, RC), `plugins:\n  - path: .yarn/plugins/requests.cjs\nunsafeHttpWhitelist: ["127.0.0.1"]\nenableNetwork: false\nnetworkSettings:\n  "127.0.0.1":\n    enableNetwork: true\n`);
  const env = {...yarnEnvironment(dir, RC), YARN_ENABLE_IMMUTABLE_INSTALLS: "false"};
  const lock = cp.spawnSync(process.execPath, [YARN, "install", "--mode=update-lockfile"], {cwd: project, env, encoding: "utf8"});
  assert.equal(lock.status, 0, lock.stdout + lock.stderr);
  // Written after locking, so that only the recording makes the requests.
  fs.writeFileSync(path.join(project, ".yarn/plugins/requests.cjs.urls"), urls.join("\n"));
  return {dir, project, env, networkOrigin};
}

// recordedRequests, as the pin target calls it, with the environment the
// developer's would be: here, the test's scratch home and configuration name.
function record(p) {
  const saved = {...process.env};
  Object.assign(process.env, p.env);
  // The runner's own, which Yarn would read as a setting.
  delete process.env.YARN_JS;
  try {
    return recordedRequests(YARN, PLUGIN, p.project);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test("recording pins every request a project plugin makes while Yarn resolves the project, by URL and the SHA-256 of what it returned", async () => {
  const s = await server({"/a.json": '{"a": 1}', "/b.bin": "bee"});
  try {
    const p = recordingProject([`${s.origin}/b.bin`, `${s.origin}/a.json`], s.origin);
    assert.deepEqual(record(p), {
      [`${s.origin}/a.json`]: {sha256: sha256('{"a": 1}')},
      [`${s.origin}/b.bin`]: {sha256: sha256("bee")},
    });
    assert.deepEqual(s.seen().sort(), ["GET /a.json", "GET /b.bin"]);
  } finally {
    await s.close();
  }
});

test("a request that fails while recording fails the pin, naming it", async () => {
  const s = await server({});
  try {
    const p = recordingProject([`${s.origin}/missing.json`], s.origin);
    assert.throws(() => record(p), new RegExp(`a request to ${s.origin.replace(/\./g, "\\.")}/missing\\.json was made while Yarn resolved the project, and failed`));
  } finally {
    await s.close();
  }
});

// ---- The plan, with the project's plugins loaded.

// The plan of a staged project loading the test plugin, with `requests`
// pinned and `.yarnrc.yml` holding `rc`.
function planWith(urls, requests, rc = "") {
  const locked = recordingProject([], null);
  const dir = scratch("plan-");
  const project = path.join(dir, "stage", "project");
  fs.mkdirSync(path.join(project, "packages/a"), {recursive: true});
  fs.mkdirSync(path.join(project, ".yarn/plugins"), {recursive: true});
  for (const file of ["package.json", "packages/a/package.json", "yarn.lock"]) fs.copyFileSync(path.join(locked.project, file), path.join(project, file));
  fs.copyFileSync(REQUEST_PLUGIN, path.join(project, ".yarn/plugins/requests.cjs"));
  fs.writeFileSync(path.join(project, ".yarn/plugins/requests.cjs.urls"), urls.join("\n"));
  fs.writeFileSync(path.join(dir, "pins.json"), JSON.stringify({version: 1, packages: {}}));
  fs.writeFileSync(path.join(dir, "yarnrc.yml"), rc);
  return plan({
    project,
    pins: path.join(dir, "pins.json"),
    jsYaml: process.env.JS_YAML,
    yarn: YARN,
    plugin: PLUGIN,
    installName: "npm",
    workspaces: ["packages/a"],
    patches: [],
    build: [],
    hoisted: false,
    verifyLinks: true,
    projectPlugins: [".yarn/plugins/requests.cjs"],
    requests,
    yarnVersion: "4.18.0",
    architectures: {},
    out: dir,
    yarnrc: path.join(dir, "yarnrc.yml"),
    paths: [[dir, "<install repository>"]],
  });
}

test("the plan loads the project's plugins and answers their pinned requests", () => {
  const dir = scratch("files-");
  fs.writeFileSync(path.join(dir, "answer"), "answer");
  assert.deepEqual(planWith(["https://data.example/answer"], {"https://data.example/answer": path.join(dir, "answer")}).errors, []);
});

test("the plan fails on a request the pin file does not record, even when the plugin goes on", () => {
  const {errors} = planWith(["https://data.example/unpinned"], {});
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /^Yarn, or a Yarn plugin of the project, requested https:\/\/data\.example\/unpinned, which the pin file records no answer for, and the install refused it\. .*`bazel run @npm\/\/:pin`/);
});

test("the plan refuses a setting of a project plugin that .yarnrc.yml sets, which the install does not carry", () => {
  assert.deepEqual(planWith([], {}, "rulesYarnTestSetting: x\n").errors, [".yarnrc.yml sets rulesYarnTestSetting, a setting of the Yarn plugin rules-yarn-test-requests, which the install does not carry; the plugin would run without it"]);
});
