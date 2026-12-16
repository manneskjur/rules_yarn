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
const {TRANSPORT, credentialsIn, transportSettingsOf} = require("../../yarn/private/install/plugin.cjs");
const {pinProjectPlugins, registryAnswers, transportSettings} = require("../../yarn/private/install/pin.cjs");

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
// every request; `{origin}` in a body is its own origin. It is a proxy too: a tunnel opened with CONNECT, as Yarn's
// proxy agent opens one, is served by the same routes, keyed by the whole
// URL, `http://<host><path>`, and written down so.
const SERVER = `
const fs = require("fs"), http = require("http");
const [routes, log] = [JSON.parse(process.argv[1]), process.argv[2]];
const s = http.createServer((req, res) => {
  const host = String(req.headers.host || "");
  const url = host.startsWith("127.0.0.1") ? req.url : "http://" + host.replace(/:80$/, "") + req.url;
  fs.appendFileSync(log, req.method + " " + url + "\\n");
  if (req.method === "GET" && Object.hasOwn(routes, url)) { res.writeHead(200); res.end(routes[url].replaceAll("{origin}", "http://127.0.0.1:" + s.address().port)); return; }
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
  const used = path.join(dir, "used.txt");
  fs.writeFileSync(refused, "");
  fs.writeFileSync(used, "");
  fs.writeFileSync(requests, JSON.stringify({loopback, served, refused, used}));
  const settings = installSettings({loopback: loopback ?? null, architectures: null, plugin: PLUGIN, layout: null, verifyLinks: null, projectPlugins: [REQUEST_PLUGIN], requests});
  settings.unsafeHttpWhitelist = ["127.0.0.1"];
  fs.writeFileSync(path.join(dir, "project", RC), JSON.stringify(settings));
  const request = (...args) => {
    const r = cp.spawnSync(process.execPath, [YARN, "test-request", ...args], {cwd: path.join(dir, "project"), env: yarnEnvironment(dir, RC), encoding: "utf8"});
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const lines = (file) => fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
  return {dir, request, refused: () => lines(refused), used: () => lines(used)};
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
    assert.deepEqual(p.used(), [url, url]);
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
      dropped: [],
    });
    // Only the recording reaches the server: the check answers from what it
    // recorded.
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
    // A lockfile Yarn cannot read: refused whole, and the project given is
    // left as it was.
    fs.appendFileSync(path.join(p.project, "yarn.lock"), '\n"x@npm:1.0.0": text\n');
    const broken = tree(p.project);
    const unreadable = recordIn(p).errors;
    assert.equal(unreadable.length, 1, unreadable.join("\n"));
    assert.match(unreadable[0], /^Yarn cannot read the project: /);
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

test("a request that fails while recording fails the pin when Yarn makes it again resolving with the recorded answers, as the install would, even though the plugin recovers from it; one it does not recover from fails Yarn's resolution", async () => {
  const s = await server({"/a.json": "a"});
  try {
    // The Backstage case: its manifest request failing once, it goes on
    // with its fallback, and only the fallback would be pinned.
    const recovered = recordIn(recordingProject([{url: `${s.origin}/missing.json`, optional: true}, `${s.origin}/a.json`]));
    assert.equal(recovered.errors.length, 1, recovered.errors.join("\n"));
    assert.match(recovered.errors[0], /^resolving the project again with only the answers it recorded, Yarn, or a Yarn plugin of the project, requested http:\/\/127\.0\.0\.1:\d+\/missing\.json, which failed when the pin target made it \(.*\); the install would refuse it, so the pin target pins nothing\./);
    const failed = recordIn(recordingProject([`${s.origin}/missing.json`]));
    assert.equal(failed.errors.length, 1, failed.errors.join("\n"));
    assert.match(failed.errors[0], /^Yarn cannot resolve the project from its lockfile: /);
  } finally {
    await s.close();
  }
});

test("a request that fails while recording, and that Yarn does not make again resolving with the recorded answers, is reported and not pinned; a recorded one it does not make again is dropped", async () => {
  const s = await server({"/a.json": "a", "/fallback": "f"});
  try {
    const dir = scratch("once-");
    const recorded = recordIn(recordingProject([
      `${s.origin}/a.json`,
      {url: `${s.origin}/fallback`, once: path.join(dir, "fallback")},
      {url: `${s.origin}/flaky`, optional: true, once: path.join(dir, "flaky")},
    ]));
    assert.deepEqual(recorded.errors, []);
    assert.deepEqual(recorded.requests, {[`${s.origin}/a.json`]: {sha256: sha256("a")}});
    assert.deepEqual(recorded.dropped, [`${s.origin}/fallback`]);
    assert.deepEqual(recorded.failed.map((f) => f.url), [`${s.origin}/flaky`]);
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
      [{url: `${s.origin}/a?access_token=1`, optional: true}, /its query or fragment holds "token", which may be a credential.*credential helper/],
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

test("a URL may carry a credential when it has a user name or password, or any of the credential words anywhere in its query or fragment, decoded or not: detection fails closed", () => {
  assert.equal(credentialsIn("https://data.example/v1/releases/1.0.0/manifest.json?version=1"), null);
  assert.equal(credentialsIn("https://data.example/token/key/secret.json"), null);
  assert.match(credentialsIn("https://u@data.example/x"), /user name or password/);
  assert.match(credentialsIn("https://u:p@data.example/x"), /user name or password/);
  for (const suffix of ["?token=v", "?Access-Token=v", "?api_key=v", "?X-Amz-Signature=v", "?password=v", "?a=1&b=AUTH", "?q=my-session", "#jwt=v", "?x=%73ecret", "?credentials", "?monkey=1"]) {
    assert.match(credentialsIn(`https://data.example/x${suffix}`), /its query or fragment holds "[a-z]+".*which may be a credential.*credential helper.*best-effort/, suffix);
  }
});

test("a request made after the recording ended, which Yarn does not wait for, is refused and fails the pin", async () => {
  const s = await server({"/a": "a"});
  try {
    const late = path.join(scratch("late-"), "late");
    const recorded = recordIn(recordingProject([{url: `${s.origin}/a`, late}]));
    assert.equal(recorded.errors.length, 1, recorded.errors.join("\n"));
    assert.match(recorded.errors[0], /^Yarn, or a Yarn plugin of the project, requested http:\/\/127\.0\.0\.1:\d+\/a after Yarn finished resolving the project, without Yarn waiting for it; /);
    assert.match(fs.readFileSync(late, "utf8"), /rules_yarn refused the request to http:\/\/127\.0\.0\.1:\d+\/a: it was made while the pin target was not recording/);
    assert.deepEqual(s.seen(), ["GET /a"]);
  } finally {
    await s.close();
  }
});

test("the install's refusal of an unpinned request says how it can come about, and to run the pin target", () => {
  assert.equal(
    refusedRequests(["https://a.example/x"], {installName: "npm"}),
    "Yarn, or a Yarn plugin of the project, requested https://a.example/x, which the pin file records no answer for, and the install refused it. The install answers only the requests `bazel run @npm//:pin` recorded, under the install's own settings and environment, while Yarn resolved the project from its lockfile, and that Yarn made again resolving it with only those answers. If the project, its plugins or what they read changed since the pin file was written, run the pin target. Otherwise it is made only while Yarn fetches or links, or with a URL that differs from run to run, which the pin target does not record and the install cannot answer.",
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

// ---- The pin target's own steps (pin.cjs).

// pinProjectPlugins with `listed` and the trust gate `gate`, the steps that
// run Yarn replaced by `seams` (each defaulting to one that fails the
// test), and what it wrote to stderr.
function pinWith(listed, gate, seams = {}) {
  const workspace = scratch("pin-ws-");
  fs.writeFileSync(path.join(workspace, "package.json"), "{}");
  for (const entry of listed) if (entry.kind === "local") fs.writeFileSync(entry.source, entry.bytes);
  const calls = [];
  const never = (name) => () => assert.fail(`pinProjectPlugins ran ${name}`);
  const plugins = {};
  const warnings = [];
  const error = console.error;
  console.error = (line) => warnings.push(String(line));
  try {
    const result = pinProjectPlugins({
      config: {...gate, stage: [["package.json", "package.json"]], architectures: {}},
      files: {plugin: PLUGIN, jsYaml: process.env.JS_YAML},
      yarn: YARN,
      workspace,
      project: workspace,
      rc: null,
      listed: listed.map(({bytes, ...entry}) => entry),
      plugins,
    }, {
      transportSettings: seams.transportSettings ?? (() => ({})),
      downloads: seams.downloads ?? never("downloads"),
      projectPlugins: seams.projectPlugins ?? (() => []),
      record: seams.record ?? ((config) => {
        calls.push(Object.fromEntries(config.projectPlugins.map((p) => [p, fs.readFileSync(path.join(config.project, p), "utf8")])));
        return {errors: [], requests: {"https://data.example/a": {sha256: "0"}}, failed: [], dropped: []};
      }),
    });
    return {result, plugins, warnings, recorded: calls};
  } finally {
    console.error = error;
  }
}

const localEntry = (dir, bytes, spec = "https://plugins.example/local.cjs") => ({path: "local.cjs", given: "local.cjs", kind: "local", spec, source: path.join(dir, "local.cjs"), bytes});
const externalEntry = (spec = "https://plugins.example/external.cjs") => ({path: "external.cjs", given: "external.cjs", kind: "external", spec, source: "/nowhere/external.cjs"});
// A `downloads` seam serving `served`, {<url>: <bytes>}, failing any other.
const served = (bytesByUrl) => (yarn, plugin, transport, urls, directory) => {
  const files = {};
  const failed = {};
  for (const [i, url] of urls.entries()) {
    if (Object.hasOwn(bytesByUrl, url)) fs.writeFileSync((files[url] = path.join(directory, String(i))), bytesByUrl[url]);
    else failed[url] = "Response code 404 (Not Found)";
  }
  return {files, failed};
};

test("the pin target holds to the install's trust gate: with local_plugins and external_plugins off it downloads, runs and pins nothing", () => {
  const dir = scratch("gate-");
  const pinned = pinWith([localEntry(dir, "local"), externalEntry()], {localPlugins: false, externalPlugins: false}, {transportSettings: () => assert.fail("read the transport settings")});
  assert.deepEqual(pinned.result, {requests: {}});
  assert.deepEqual(pinned.plugins, {});
  assert.deepEqual(pinned.recorded, []);
  assert.match(pinned.warnings.join("\n"), /the install loads none .*, so the pin target downloads and runs none of them and pins nothing for them/);
  assert.throws(() => pinWith([], {localPlugins: true}), /`localPlugins` and `externalPlugins` as no booleans/);
});

test("with local_plugins alone, the pin target downloads no spec, records with the local file, and records nothing when it lists an external plugin the install refuses", () => {
  const dir = scratch("gate-");
  const local = pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false});
  assert.deepEqual(local.plugins, {});
  assert.deepEqual(local.recorded, [{"local.cjs": "local"}]);
  assert.deepEqual(local.result.requests, {"https://data.example/a": {sha256: "0"}});
  const mixed = pinWith([localEntry(dir, "local"), externalEntry()], {localPlugins: true, externalPlugins: false});
  assert.deepEqual(mixed.recorded, []);
  assert.deepEqual(mixed.result, {requests: {}});
  assert.match(mixed.warnings.join("\n"), /the install refuses the Yarn plugin external\.cjs under its `local_plugins` and `external_plugins`, so the pin target runs none of the project's plugins and records no requests/);
});

test("with external_plugins, the pin target refuses a spec carrying a credential, fails when an external plugin cannot be downloaded, and only warns when a local plugin's spec cannot", () => {
  const dir = scratch("gate-");
  for (const spec of ["https://u:p@plugins.example/x.cjs", "https://plugins.example/x.cjs?token=1"]) {
    assert.throws(() => pinWith([externalEntry(spec)], {localPlugins: false, externalPlugins: true}), /lists the Yarn plugin external\.cjs with the spec .*, which the pin file cannot record: .*credential helper/);
  }
  assert.throws(() => pinWith([externalEntry()], {localPlugins: false, externalPlugins: true}, {downloads: served({})}), /^Error: downloading the Yarn plugin external\.cjs from https:\/\/plugins\.example\/external\.cjs failed: Response code 404/);
  const both = pinWith([localEntry(dir, "local"), externalEntry()], {localPlugins: true, externalPlugins: true}, {downloads: served({"https://plugins.example/external.cjs": "external"})});
  assert.deepEqual(both.plugins, {"https://plugins.example/external.cjs": {sha256: sha256("external")}});
  assert.match(both.warnings.join("\n"), /warning: downloading https:\/\/plugins\.example\/local\.cjs failed \(Response code 404 \(Not Found\)\), so it is not pinned/);
  assert.deepEqual(both.recorded, [{"local.cjs": "local", "external.cjs": "external"}]);
});

test("with external_plugins alone, a local plugin that is its spec's download is recorded from the download; one that is not is warned about and, refused by the install, records nothing", () => {
  const dir = scratch("gate-");
  const same = pinWith([localEntry(dir, "plugin")], {localPlugins: false, externalPlugins: true}, {downloads: served({"https://plugins.example/local.cjs": "plugin"})});
  assert.deepEqual(same.plugins, {"https://plugins.example/local.cjs": {sha256: sha256("plugin")}});
  assert.deepEqual(same.recorded, [{"local.cjs": "plugin"}]);
  const other = pinWith([localEntry(dir, "changed")], {localPlugins: false, externalPlugins: true}, {downloads: served({"https://plugins.example/local.cjs": "plugin"})});
  assert.deepEqual(other.recorded, []);
  assert.match(other.warnings.join("\n"), /warning: the Yarn plugin local\.cjs in the checkout is not what https:\/\/plugins\.example\/local\.cjs serves now/);
  assert.match(other.warnings.join("\n"), /the install refuses the Yarn plugin local\.cjs/);
});

// A checkout whose `.yarnrc.yml` lists a local plugin that writes `marker`
// when Yarn loads it, and an external one Yarn would download from the
// server, with `rc` added; run with HOME at an empty directory.
function developerCheckout(origin, rc) {
  const dir = scratch("developer-");
  const checkout = path.join(dir, "checkout");
  const marker = path.join(dir, "loaded");
  fs.mkdirSync(path.join(checkout, ".yarn/plugins"), {recursive: true});
  fs.mkdirSync(path.join(dir, "home"));
  fs.writeFileSync(path.join(checkout, "package.json"), JSON.stringify({name: "checkout", private: true}));
  fs.writeFileSync(path.join(checkout, ".yarn/plugins/marker.cjs"), `module.exports = {name: "marker", factory: () => { require("fs").writeFileSync(${JSON.stringify(marker)}, ""); return {}; }};`);
  fs.writeFileSync(path.join(checkout, ".yarnrc.yml"), `plugins:\n  - path: .yarn/plugins/marker.cjs\n  - path: .yarn/plugins/external.cjs\n    spec: "${origin}/external.cjs"\nunsafeHttpWhitelist: ["127.0.0.1"]\n${rc}`);
  return {dir, checkout, marker};
}

async function asDeveloper(home, run) {
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    return await run();
  } finally {
    process.env.HOME = saved;
  }
}

test("the developer's transport settings are read for the checkout, from a Yarn run elsewhere, loading and downloading none of its plugins and writing nothing to it", async () => {
  const s = await server({"/external.cjs": "module.exports = {name: 'external', factory: () => ({})};"});
  try {
    const c = developerCheckout(s.origin, "httpsProxy: \"http://proxy.example:3128\"\nnpmRegistryServer: \"https://registry.example\"\n");
    const before = tree(c.checkout);
    const settings = await asDeveloper(path.join(c.dir, "home"), () => transportSettings(YARN, PLUGIN, c.checkout));
    assert.deepEqual(settings.httpsProxy, "http://proxy.example:3128");
    assert.deepEqual(settings.unsafeHttpWhitelist, ["127.0.0.1"]);
    assert.equal("npmRegistryServer" in settings, false);
    assert.equal(fs.existsSync(c.marker), false);
    assert.deepEqual(s.seen(), []);
    assert.deepEqual(tree(c.checkout), before);
  } finally {
    await s.close();
  }
});

test("the registry is asked, with the developer's settings for the checkout, for exactly each locked version's tarball and integrity, loading and downloading none of the checkout's plugins; one without a SHA-512 integrity is hashed, and a version it does not publish fails", async () => {
  const integrity = `sha512-${crypto.createHash("sha512").update("a").digest("base64")}`;
  const s = await server({
    "/external.cjs": "module.exports = {name: 'external', factory: () => ({})};",
    "/a": JSON.stringify({name: "a", versions: {"1.0.0": {dist: {tarball: "{origin}/a/-/a-1.0.0.tgz", integrity: `sha1-x ${integrity}`}}, "2.0.0": {dist: {tarball: "{origin}/a/-/a-2.0.0.tgz"}}}, "dist-tags": {latest: "2.0.0"}}),
    "/b": JSON.stringify({name: "b", versions: {"1.0.0": {dist: {tarball: "{origin}/b/-/b-1.0.0.tgz", shasum: "x"}}}}),
    "/b/-/b-1.0.0.tgz": "b",
  });
  try {
    const c = developerCheckout(s.origin, `npmRegistryServer: "${s.origin}"\n`);
    const before = tree(c.checkout);
    const ask = (entries) => asDeveloper(path.join(c.dir, "home"), () => registryAnswers(YARN, PLUGIN, c.checkout, entries));
    const answers = await ask([
      {resolution: "a@npm:1.0.0", ident: "a", version: "1.0.0"},
      {resolution: "b@npm:1.0.0", ident: "b", version: "1.0.0"},
    ]);
    assert.deepEqual(answers.packages, {
      "a@npm:1.0.0": {url: `${s.origin}/a/-/a-1.0.0.tgz`, integrity},
      "b@npm:1.0.0": {url: `${s.origin}/b/-/b-1.0.0.tgz`, integrity: `sha512-${crypto.createHash("sha512").update("b").digest("base64")}`},
    });
    assert.deepEqual(answers.hashed, ["b@npm:1.0.0"]);
    await assert.rejects(ask([{resolution: "a@npm:3.0.0", ident: "a", version: "3.0.0"}]), /the registry publishes no tarball for a@3\.0\.0 \(a@npm:3\.0\.0\)/);
    assert.equal(fs.existsSync(c.marker), false);
    assert.equal(s.seen().includes("GET /external.cjs"), false);
    assert.deepEqual(tree(c.checkout), before);
  } finally {
    await s.close();
  }
});

test("a network setting rules_yarn lends that the running Yarn does not define fails loudly, naming it", () => {
  const configuration = (keys, values) => ({settings: new Map(keys.map((k) => [k, {}])), get: (k) => values[k] ?? null});
  assert.deepEqual(transportSettingsOf(configuration(TRANSPORT, {httpsProxy: "http://p", networkSettings: new Map([["h", new Map([["httpProxy", "http://q"], ["httpsProxy", null]])]])})), {httpsProxy: "http://p", networkSettings: {h: {httpProxy: "http://q"}}});
  assert.throws(() => transportSettingsOf(configuration(TRANSPORT.filter((k) => k !== "httpsCaFilePath"), {})), /this Yarn defines no httpsCaFilePath; rules_yarn's list of network settings must be updated for it/);
});
