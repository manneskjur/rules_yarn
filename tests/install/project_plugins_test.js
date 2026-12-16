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

const {installSettings, plan, plugins, record, refusedRequests, yarnEnvironment} = require("../../yarn/private/install/driver.js");
const {credentialsIn} = require("../../yarn/private/install/plugin.cjs");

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
// every request. It is a proxy too: a tunnel opened with CONNECT, as Yarn's
// proxy agent opens one, is served by the same routes, keyed by the whole
// URL, `http://<host><path>`, and written down so.
const SERVER = `
const fs = require("fs"), http = require("http");
const [routes, log] = [JSON.parse(process.argv[1]), process.argv[2]];
const s = http.createServer((req, res) => {
  const host = String(req.headers.host || "");
  const url = host.startsWith("127.0.0.1") ? req.url : "http://" + host.replace(/:80$/, "") + req.url;
  fs.appendFileSync(log, req.method + " " + url + "\\n");
  if (req.method === "GET" && Object.hasOwn(routes, url)) { res.writeHead(200); res.end(routes[url]); return; }
  res.writeHead(404); res.end();
});
s.on("connect", (req, socket) => {
  fs.appendFileSync(log, "CONNECT " + req.url + "\\n");
  socket.write("HTTP/1.1 200 Connection Established\\r\\n\\r\\n");
  s.emit("connection", socket);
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

test("a plugin whose path is a directory is refused, and a `spec` or `checksum` that is not a string is taken as Yarn takes it", () => {
  const c = checkout(`plugins:\n  - .yarn/plugins/dir\n  - path: .yarn/plugins/gone.cjs\n    spec:\n      - ${SPEC}\n  - path: b.cjs\n    checksum:\n      - x\n`, {"project/.yarn/plugins/dir/index.js": LOCAL, "project/b.cjs": LOCAL});
  assert.deepEqual(pluginsOf(c).errors, [
    ".yarnrc.yml lists the Yarn plugin .yarn/plugins/dir, which is a directory; the install loads a plugin only from a file",
    `the Yarn plugin .yarn/plugins/gone.cjs that .yarnrc.yml lists is not in the project, and its \`spec\` is ${JSON.stringify([SPEC])}, not a URL, so Yarn cannot load it`,
    "the Yarn plugin b.cjs does not have the checksum .yarnrc.yml records for it; it changed after it was imported. Import it again, or correct its checksum",
  ]);
  // A file that is there is loaded whatever its `spec` says, as Yarn loads it.
  const local = checkout("plugins:\n  - path: a.cjs\n    spec:\n      url: x\n", {"project/a.cjs": LOCAL});
  assert.deepEqual(pluginsOf(local).plugins.map((p) => [p.path, p.kind, p.spec]), [["a.cjs", "local", ""]]);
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
    const body = p.request("--url", pinned, "--body", "x");
    assert.equal(body.ok, false);
    assert.match(body.error, /it carries a body/);
    const header = p.request("--url", pinned, "--header", "x-token=1");
    assert.equal(header.ok, false);
    assert.match(header.error, /it sends headers of its own \(x-token\)/);
    assert.deepEqual(p.refused(), [`${s.origin}/other`, pinned, pinned, pinned]);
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

// A staged project loading the test plugin, which makes the requests
// `entries` (lines of its `.urls` file) while Yarn resolves the project;
// locked offline. The root depends on a workspace, so that the plugin's
// reduceDependency runs.
function recordingProject(entries) {
  const dir = scratch("record-");
  const project = path.join(dir, "project");
  for (const sub of ["home", "global", "cache", "tmp", "project/packages/a", "project/.yarn/plugins"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "root", private: true, workspaces: ["packages/*"], dependencies: {a: "workspace:*"}}));
  fs.writeFileSync(path.join(project, "packages/a/package.json"), JSON.stringify({name: "a", version: "1.0.0"}));
  fs.copyFileSync(REQUEST_PLUGIN, path.join(project, ".yarn/plugins/requests.cjs"));
  fs.writeFileSync(path.join(dir, RC), `plugins:\n  - path: ${path.join(project, ".yarn/plugins/requests.cjs")}\nenableNetwork: false\n`);
  const env = {...yarnEnvironment(dir, RC), YARN_ENABLE_IMMUTABLE_INSTALLS: "false"};
  const lock = cp.spawnSync(process.execPath, [YARN, "install", "--mode=update-lockfile"], {cwd: project, env, encoding: "utf8"});
  assert.equal(lock.status, 0, lock.stdout + lock.stderr);
  fs.rmSync(path.join(dir, RC));
  fs.rmSync(path.join(project, ".yarn/install-state.gz"), {force: true});
  // Written after locking, so that only the recording makes the requests.
  fs.writeFileSync(path.join(project, ".yarn/plugins/requests.cjs.urls"), entries.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n"));
  return {dir, project};
}

// driver.js `record`, as the pin target calls it, with `transport` as the
// developer's network settings.
function recordIn(p, transport = {unsafeHttpWhitelist: ["127.0.0.1"]}, yarnrc = null) {
  return record({
    out: scratch("record-out-"),
    project: p.project,
    yarnrc,
    jsYaml: process.env.JS_YAML,
    plugin: PLUGIN,
    yarn: YARN,
    projectPlugins: [".yarn/plugins/requests.cjs"],
    architectures: {},
    transport,
  });
}

// Every file under `dir`, with its bytes.
function tree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, {withFileTypes: true})) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else out[path.relative(dir, f)] = fs.readFileSync(f).toString("base64");
    }
  };
  walk(dir);
  return out;
}

test("recording pins every request a project plugin makes while Yarn resolves the project, by URL and the SHA-256 of what it returned, those made while others were awaited included", async () => {
  const s = await server({"/a.json": '{"a": 1}', "/b.bin": "bee", "/c": "sea"});
  try {
    const p = recordingProject([`${s.origin}/b.bin`, {url: `${s.origin}/a.json`, then: `${s.origin}/c`}]);
    assert.deepEqual(recordIn(p), {
      errors: [],
      requests: {
        [`${s.origin}/a.json`]: {sha256: sha256('{"a": 1}')},
        [`${s.origin}/b.bin`]: {sha256: sha256("bee")},
        [`${s.origin}/c`]: {sha256: sha256("sea")},
      },
      failed: [],
    });
    assert.deepEqual(s.seen().sort(), ["GET /a.json", "GET /b.bin", "GET /c"]);
  } finally {
    await s.close();
  }
});

test("recording happens in a copy of the staged project, with the install's environment, and writes nothing to the project it is given", async () => {
  const s = await server({"/a.json": "a", "/redirected": "r"});
  const saved = process.env.RULES_YARN_TEST_REDIRECT;
  try {
    const p = recordingProject([`${s.origin}/a.json`]);
    const before = tree(p.project);
    process.env.RULES_YARN_TEST_REDIRECT = `${s.origin}/redirected`;
    assert.deepEqual(recordIn(p).requests, {[`${s.origin}/a.json`]: {sha256: sha256("a")}});
    assert.deepEqual(tree(p.project), before);
    // An unreadable lockfile entry, which Yarn is asked about entry by entry
    // in a lockfile written in its place: in the copy only.
    fs.appendFileSync(path.join(p.project, "yarn.lock"), '\n"x@npm:1.0.0": text\n');
    const broken = tree(p.project);
    const unreadable = recordIn(p).errors;
    assert.equal(unreadable.length, 1, unreadable.join("\n"));
    assert.match(unreadable[0], /^yarn\.lock entry "x@npm:1\.0\.0" cannot be read by Yarn: /);
    assert.deepEqual(tree(p.project), broken);
  } finally {
    if (saved === undefined) delete process.env.RULES_YARN_TEST_REDIRECT;
    else process.env.RULES_YARN_TEST_REDIRECT = saved;
    await s.close();
  }
});

test("the recorder reaches the network with the developer's transport settings, here their proxy", async () => {
  const s = await server({"http://data.example/through": "proxied"});
  try {
    const p = recordingProject(["http://data.example/through"]);
    assert.deepEqual(recordIn(p, {httpProxy: s.origin, unsafeHttpWhitelist: ["data.example"]}).requests, {"http://data.example/through": {sha256: sha256("proxied")}});
    assert.deepEqual(s.seen(), ["CONNECT data.example:80", "GET http://data.example/through"]);
  } finally {
    await s.close();
  }
});

test("a request that fails while recording, which the plugin recovers from, is not pinned and does not fail the pin; one it does not recover from fails Yarn's resolution, and the pin", async () => {
  const s = await server({"/a.json": "a"});
  try {
    const recovered = recordIn(recordingProject([`${s.origin}/a.json`, {url: `${s.origin}/missing.json`, optional: true}]));
    assert.deepEqual(recovered.errors, []);
    assert.deepEqual(recovered.requests, {[`${s.origin}/a.json`]: {sha256: sha256("a")}});
    assert.deepEqual(recovered.failed.map((f) => f.url), [`${s.origin}/missing.json`]);
    const failed = recordIn(recordingProject([`${s.origin}/missing.json`]));
    assert.equal(failed.errors.length, 1, failed.errors.join("\n"));
    assert.match(failed.errors[0], /^Yarn cannot resolve the project from its lockfile: /);
  } finally {
    await s.close();
  }
});

test("a request that cannot be pinned fails the pin, naming why: a body, headers of its own, another method, a credential in the URL", async () => {
  const s = await server({"/a": "a"});
  try {
    for (const [entry, why] of [
      [{url: `${s.origin}/a`, body: "x", optional: true}, /it carries a body/],
      [{url: `${s.origin}/a`, headers: {"x-token": "1"}, optional: true}, /it sends headers of its own \(x-token\)/],
      [{url: `${s.origin}/a`, method: "POST", optional: true}, /it is a POST request/],
      [{url: s.origin.replace("http://", "http://user:secret@") + "/a", optional: true}, /it carries a user name or password.*credential helper/],
      [{url: `${s.origin}/a?access_token=1`, optional: true}, /its query parameter access_token looks like a credential.*credential helper/],
    ]) {
      const recorded = recordIn(recordingProject([entry]));
      assert.equal(recorded.errors.length, 1, JSON.stringify(recorded));
      assert.match(recorded.errors[0], /was made while Yarn resolved the project, and cannot be pinned: /);
      assert.match(recorded.errors[0], why);
    }
    assert.deepEqual(s.seen(), []);
  } finally {
    await s.close();
  }
});

test("a credential in a URL is told by its user name, password or query parameter names, and nothing else", () => {
  assert.equal(credentialsIn("https://data.example/v1/releases/1.0.0/manifest.json?version=1"), null);
  assert.match(credentialsIn("https://u@data.example/x"), /user name or password/);
  for (const name of ["token", "Access-Token", "api_key", "sig", "X-Amz-Signature", "password"]) {
    assert.match(credentialsIn(`https://data.example/x?a=1&${name}=v`), new RegExp(`query parameter ${name} looks like a credential`));
  }
});

test("a request made after the recording ended is refused, and touches no recording", async () => {
  const s = await server({"/a": "a"});
  try {
    const late = path.join(scratch("late-"), "late");
    const recorded = recordIn(recordingProject([{url: `${s.origin}/a`, late}]));
    assert.deepEqual(recorded.errors, []);
    assert.deepEqual(Object.keys(recorded.requests), [`${s.origin}/a`]);
    assert.match(fs.readFileSync(late, "utf8"), /rules_yarn refused the request to http:\/\/127\.0\.0\.1:\d+\/a: it was made while the pin target was not recording/);
  } finally {
    await s.close();
  }
});

test("the install's refusal of an unpinned request says how it can come about, and to run the pin target", () => {
  assert.equal(
    refusedRequests(["https://a.example/x"], {installName: "npm"}),
    "Yarn, or a Yarn plugin of the project, requested https://a.example/x, which the pin file records no answer for, and the install refused it. The install answers only the requests `bazel run @npm//:pin` recorded, under the install's own settings and environment, while Yarn resolved the project from its lockfile. If the project, its plugins or what they read changed since the pin file was written, run the pin target. Otherwise the pin target did not record it because it failed when it ran (it reports each such request), or it is made only while Yarn fetches or links, or with a URL that differs from run to run, which the install cannot answer.",
  );
});

test("installSettings loads project plugins only with rules_yarn's plugin and a requests file, and a requests file only with project plugins", () => {
  const base = {loopback: null, architectures: null, plugin: PLUGIN, layout: null, verifyLinks: null};
  assert.throws(() => installSettings({...base, projectPlugins: undefined, requests: null}), /needs `projectPlugins` as a list/);
  assert.throws(() => installSettings({...base, projectPlugins: ["/p.cjs"], requests: {}}), /needs `requests` as a string or null/);
  assert.throws(() => installSettings({...base, projectPlugins: ["/p.cjs"], requests: null}), /needs `requests` exactly when it loads project plugins/);
  assert.throws(() => installSettings({...base, projectPlugins: [], requests: "/r.json"}), /needs `requests` exactly when it loads project plugins/);
  assert.throws(() => installSettings({...base, plugin: null, projectPlugins: ["/p.cjs"], requests: "/r.json"}), /cannot load project plugins without rules_yarn's plugin/);
  assert.deepEqual(installSettings({...base, projectPlugins: ["/p.cjs"], requests: "/r.json"}).plugins, [{path: PLUGIN}, {path: "/p.cjs"}]);
});

// ---- The plan, with the project's plugins loaded.

// The plan of a staged project loading the test plugin, with `requests`
// pinned and `.yarnrc.yml` holding `rc`.
function planWith(urls, requests, rc = "") {
  const locked = recordingProject([]);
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
