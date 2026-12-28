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
const {TRANSPORT, credentialsIn, redacted, redactMessage, redactSecrets, transportSettingsOf} = require("../../yarn/private/install/plugin.cjs");
const {developerSecrets, pinProjectPlugins, registryAnswers, tarballCredentials, transportSettings, unsafeScratch, yarnPlugins} = require("../../yarn/private/install/pin.cjs");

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
// every request, with its authorization header if it has one; `{origin}` in a body is its own origin, and `{count}` the
// number of bodies holding it served so far. It is a proxy too: a tunnel opened with CONNECT, as Yarn's
// proxy agent opens one, is served by the same routes, keyed by the whole
// URL, `http://<host><path>`, and written down so.
const SERVER = `
const fs = require("fs"), http = require("http");
const [routes, log] = [JSON.parse(process.argv[1]), process.argv[2]];
let count = 0;
const s = http.createServer((req, res) => {
  const host = String(req.headers.host || "");
  const url = host.startsWith("127.0.0.1") ? req.url : "http://" + host.replace(/:80$/, "") + req.url;
  fs.appendFileSync(log, req.method + " " + url + (req.headers.authorization ? " " + req.headers.authorization : "") + "\\n");
  if (req.method === "GET" && Object.hasOwn(routes, url)) { res.writeHead(200); res.end(routes[url].replaceAll("{origin}", "http://127.0.0.1:" + s.address().port).replaceAll("{count}", () => String(++count))); return; }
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
  assert.deepEqual(listed.plugins.map((p) => [p.path, p.kind, p.spec, p.downloadUrl]), [[".yarn/plugins/r.cjs", "external", SPEC, SPEC]]);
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
    "the Yarn plugin .yarn/plugins/odd.cjs that .yarnrc.yml lists is not in the project, and its `spec` is not an http(s) URL Yarn downloads it from",
    `.yarnrc.yml lists a plugin with no path (number 4 of its \`plugins\`), which Yarn cannot load`,
  ]);
});

test("a plugin whose path is a directory is refused, and a `spec` or `checksum` that is not a string is taken as Yarn takes it", () => {
  const c = checkout(`plugins:\n  - .yarn/plugins/dir\n  - path: .yarn/plugins/gone.cjs\n    spec:\n      - ${SPEC}\n  - path: b.cjs\n    checksum:\n      - x\n`, {"project/.yarn/plugins/dir/index.js": LOCAL, "project/b.cjs": LOCAL});
  assert.deepEqual(pluginsOf(c).errors, [
    ".yarnrc.yml lists the Yarn plugin .yarn/plugins/dir, which is a directory; the install loads a plugin only from a file",
    `the Yarn plugin .yarn/plugins/gone.cjs that .yarnrc.yml lists is not in the project, and its \`spec\` is not a URL, so Yarn cannot load it`,
    "the Yarn plugin b.cjs does not have the checksum .yarnrc.yml records for it; it changed after it was imported. Import it again, or correct its checksum",
  ]);
  // A file that is there is loaded whatever its `spec` says, as Yarn loads it.
  const local = checkout("plugins:\n  - path: a.cjs\n    spec:\n      url: x\n", {"project/a.cjs": LOCAL});
  assert.deepEqual(pluginsOf(local).plugins.map((p) => [p.path, p.kind, p.spec, p.downloadUrl]), [["a.cjs", "local", "", ""]]);
});

test("a plugin's `spec` hides a credential, and the URL it is downloaded from keeps it", () => {
  const entry = (name, spec, rest = "") => `plugins:\n  - path: ${name}\n    spec: ${JSON.stringify(spec)}\n${rest}`;
  for (const [spec, shown] of [
    ["https://user:hidden-1@plugins.example/x.cjs", "https://redacted:redacted@plugins.example/x.cjs"],
    ["https://plugins.example/x.cjs?token=hidden-1", "https://plugins.example/x.cjs?<redacted>"],
    ["https://user:hidden-1@plugins.example/@scope/x.cjs", "https://redacted:redacted@plugins.example/@scope/x.cjs"],
    // No URL parser reads these, whose password should have been escaped.
    ["https://user:hidden/1@plugins.example/x.cjs", "https://<redacted>"],
    ["https://user:hidden#1@plugins.example/x.cjs", "https://<redacted>"],
    ["https://me@corp.example:hidden/1@plugins.example/x.cjs", "https://<redacted>"],
    ["https:/user:hidden/1@plugins.example/x.cjs", "https:/<redacted>"],
  ]) {
    const local = pluginsOf(checkout(entry("a.cjs", spec), {"project/a.cjs": LOCAL}));
    assert.deepEqual(local.plugins.map((p) => [p.kind, p.spec, p.downloadUrl]), [["local", shown, spec]]);
    const c = checkout(entry("r.cjs", spec, `    checksum: ${sha512("x")}\n`), {"bad.cjs": "tampered"});
    assert.deepEqual(pluginsOf(c).plugins.map((p) => [p.kind, p.spec, p.downloadUrl]), [["external", shown, spec]]);
    assert.deepEqual(pluginsOf(c, {[spec]: path.join(c.dir, "bad.cjs")}).errors, [`the Yarn plugin r.cjs pinned from ${shown} does not have the checksum .yarnrc.yml records for it`]);
  }
  for (const url of ["https://plugins.example:8443/a:b/@scope/x.cjs", "http://[::1]:80/x", "http://[::1]/x:y", "https://plugins.example"]) assert.equal(redacted(url), url);
  for (const text of ["`https://plugins.example:8443` failed", "(https://plugins.example:8443),x"]) assert.equal(redactMessage(text), text);
});

test("an entry Yarn cannot load is refused without what its values hold, naming the plugin or its number", () => {
  const url = "https://user:hidden-1@plugins.example/x.cjs";
  const refused = (entry) => {
    const {errors} = pluginsOf(checkout(`plugins:\n  - path: a.cjs\n  - ${entry}\n`, {"project/a.cjs": LOCAL}));
    assert.equal(errors.length, 1);
    return errors[0];
  };
  for (const entry of [`spec: "${url}"`, `"${url}": x`, `["${url}"]`]) assert.equal(refused(entry), ".yarnrc.yml lists a plugin with no path (number 2 of its `plugins`), which Yarn cannot load");
  for (const spec of [`["${url}"]`, `{"${url}": x}`]) assert.equal(refused(`{path: b.cjs, spec: ${spec}}`), "the Yarn plugin b.cjs that .yarnrc.yml lists is not in the project, and its `spec` is not a URL, so Yarn cannot load it");
  for (const spec of [`<${url}>`, `'${url}'`, "//user:hidden-1@plugins.example/x.cjs", "ftp://user:hidden-1@plugins.example/x.cjs"]) {
    assert.equal(refused(`{path: b.cjs, spec: "${spec}"}`), "the Yarn plugin b.cjs that .yarnrc.yml lists is not in the project, and its `spec` is not an http(s) URL Yarn downloads it from");
    const local = pluginsOf(checkout(`plugins:\n  - path: a.cjs\n    spec: "${spec}"\n`, {"project/a.cjs": LOCAL}));
    assert.deepEqual(local.plugins.map((p) => [p.spec, p.downloadUrl]), [["", ""]]);
  }
  // The space after `spec:` forgotten, and a URL in the place of a path.
  for (const entry of [`spec:${url}`, url, `path: ${url}`, "spec:ftp://user:hidden@plugins.example/x.cjs", "//user:hidden@plugins.example/x.cjs", "spec:https://user:hid den@plugins.example/x.cjs"]) {
    const said = refused(entry);
    assert.match(said, /the Yarn plugin number 2 of its `plugins` \(its path is a URL\)/);
    assert.doesNotMatch(said, /hid|den@|example/);
  }
});

test("a .yarnrc.yml Yarn cannot parse is refused with the fault and where it is, and none of the file", () => {
  const url = "https://user:hidden-1@plugins.example/x.cjs";
  for (const [text, said] of [
    [`a: b\nspec: "${url}\n`, "unexpected end of the stream within a double quoted scalar (3:1)"],
    [`a: b\nspec: "${url}" x\n`, null],
    [`a: b\nspec: ${url} : x: y\n`, null],
    [`a: b\nspec: *${url}\n`, "unidentified alias (2:"],
    ["npmAuthToken: *hidden-token\n", "unidentified alias (1:"],
    ["npmAuthToken: !hidden-token abc\n", "unknown tag (1:"],
    ["npmAuthToken: !hidden!token abc\n", "undeclared tag handle (1:"],
    ["npmAuthToken: !!%zzhidden abc\n", "tag name is malformed (1:"],
    ["# yarn lockfile v1\nnpmAuthToken hidden token hidden\n", "it does not follow the Yarn 1 format it starts as (2:"],
    ["hidden\n", null],
  ]) {
    const {errors} = pluginsOf(checkout(text));
    assert.equal(errors.length, 1, text);
    assert.ok(errors[0].startsWith(`.yarnrc.yml cannot be read by Yarn: ${said ?? ""}`), errors[0]);
    assert.doesNotMatch(errors[0], /hidden|\n/);
  }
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
  return {dir, request, refused: () => lines(refused)};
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
function recordIn(p, transport = {unsafeHttpWhitelist: ["127.0.0.1"]}, yarnrc = null, yarn = YARN) {
  return record({
    out: scratch("record-out-"),
    project: p.project,
    yarnrc,
    jsYaml: process.env.JS_YAML,
    plugin: PLUGIN,
    yarn,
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
    // As a published third-party plugin (Backstage's) does: its request
    // failing once, it goes on with its fallback, and only the fallback would be pinned.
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

test("a request that fails while recording, and that Yarn does not make again resolving with the recorded answers, is reported and not pinned; a recorded one it does not make again is pinned all the same, as optional", async () => {
  const s = await server({"/a.json": "a", "/fallback": "f"});
  try {
    const dir = scratch("once-");
    const recorded = recordIn(recordingProject([
      `${s.origin}/a.json`,
      {url: `${s.origin}/fallback`, once: path.join(dir, "fallback")},
      {url: `${s.origin}/flaky`, optional: true, once: path.join(dir, "flaky")},
    ]));
    assert.deepEqual(recorded.errors, []);
    assert.deepEqual(recorded.requests, {[`${s.origin}/a.json`]: {sha256: sha256("a")}, [`${s.origin}/fallback`]: {sha256: sha256("f"), optional: true}});
    assert.deepEqual(recorded.failed.map((f) => f.url), [`${s.origin}/flaky`]);
  } finally {
    await s.close();
  }
});

test("a URL that returns different bytes to two requests in one recording is not reproducible, and fails the pin, naming it and both digests", async () => {
  const s = await server({"/counter": "{count}"});
  try {
    const url = `${s.origin}/counter`;
    const recorded = recordIn(recordingProject([url, {url, optional: true}]));
    assert.equal(recorded.errors.length, 1, JSON.stringify(recorded));
    assert.match(recorded.errors[0], new RegExp(`^${url.replaceAll(".", "\\.")} was requested more than once while Yarn resolved the project, and returned bytes with the SHA-256 (${sha256("1")}|${sha256("2")}), then (${sha256("1")}|${sha256("2")}); what it serves is not reproducible, so it cannot be pinned$`));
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
      [{url: s.origin.replace("http://", "http://user:secret@") + "/a", optional: true}, /^a request to http:\/\/redacted:redacted@127\.0\.0\.1:\d+\/a was made while Yarn resolved the project, and cannot be pinned: it carries a user name or password.*credential helper/],
      [{url: `${s.origin}/a?access_token=1`, optional: true}, /^a request to http:\/\/127\.0\.0\.1:\d+\/a\?<redacted> was made while Yarn resolved the project, and cannot be pinned: its query or fragment has a parameter whose name holds "token", which may carry a credential.*credential helper/],
    ]) {
      const recorded = recordIn(recordingProject([entry]));
      assert.equal(recorded.errors.length, 1, JSON.stringify(recorded));
      assert.match(recorded.errors[0], /was made while Yarn resolved the project, and cannot be pinned: /);
      assert.match(recorded.errors[0], why);
      assert.equal(/user:secret|access_token=1/.test(recorded.errors[0]), false, recorded.errors[0]);
    }
    assert.deepEqual(s.seen(), []);
  } finally {
    await s.close();
  }
});

test("a URL may carry a credential when it has a user name or password, a query or fragment parameter whose name holds a credential word anywhere, however often escaped, or the value of one of the developer's secret settings anywhere: detection fails closed on names, never on values", () => {
  for (const url of [
    "https://data.example/v1/releases/1.0.0/manifest.json?version=1",
    "https://data.example/token/key/secret.json",
    "https://data.example/x?text=author:x",
    "https://data.example/x?q=my-session&a=AUTH&x=%73ecret",
    "https://data.example/x#section",
  ]) {
    assert.equal(credentialsIn(url), null, url);
  }
  assert.match(credentialsIn("https://u@data.example/x"), /user name or password/);
  assert.match(credentialsIn("https://u:p@data.example/x"), /user name or password/);
  for (const [suffix, word] of [
    ["?token=v", "token"],
    ["?Access-Token=v", "token"],
    ["?access_token=v", "token"],
    ["?apiKey=v", "key"],
    ["?apitoken=v", "token"],
    ["?clientsecret=v", "secret"],
    ["?refreshtoken=v", "token"],
    ["?secretkey=v", "key"],
    ["?token2=v", "token"],
    ["?X-Amz-Signature=v", "sig"],
    ["?X-Amz-Credential=v", "cred"],
    ["?password=v", "pass"],
    ["?a=1&sig=v", "sig"],
    ["#jwt=v", "jwt"],
    ["?credentials", "cred"],
    ["?%74oken=v", "token"],
    ["?%2574oken=v", "token"],
    ["?x=1%26token%3Dv", "token"],
    ["?monkey=1", "key"],
    ["?passage=1", "pass"],
  ]) {
    assert.match(credentialsIn(`https://data.example/x${suffix}`), new RegExp(`its query or fragment has a parameter whose name holds .*"${word}".*which may carry a credential.*credential helper.*best-effort`), suffix);
  }
  const secrets = [{name: "npmAuthToken", value: "abc-123"}];
  assert.equal(credentialsIn("https://data.example/x?v=1", secrets), null);
  for (const url of ["https://data.example/abc-123/x", "https://data.example/x?v=abc%2D123", "https://data.example/x?v=abc%252D123", "https://data.example/x#abc-123"]) {
    const why = credentialsIn(url, secrets);
    assert.match(why, /it holds the value of your Yarn setting npmAuthToken, a secret/, url);
    assert.equal(why.includes("abc-123"), false);
  }
});

// Values a URL must escape, or that hold what looks like an escape; each with
// the ways a URL may write it.
const AWKWARD = ["sek+ret", "c2VrcmV0==", "a/b/c-secret", "100%secret", "sek%2Bret", "p+q/r=s%t", "two words", "caf\u00e9+"];
const escapedAll = (text) => [...Buffer.from(text)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");
const writings = (value) => {
  const once = encodeURIComponent(value);
  const twice = encodeURIComponent(once);
  return [once, once.replace(/%../g, (escape) => escape.toLowerCase()), once.replaceAll("%20", "+"), encodeURI(value).replaceAll("%2B", "+"), escapedAll(value), twice, encodeURIComponent(encodeURIComponent(twice))];
};

test("a secret value is seen however a URL writes it: +, =, /, % and more, in the query, the path, the fragment and the user name and password", () => {
  for (const value of AWKWARD) {
    const secrets = [{name: "npmAuthToken", value}];
    for (const written of writings(value)) {
      for (const url of [`https://data.example/x?v=${written}`, `https://data.example/x?v=1&w=a${written}b`, `https://data.example/${written}/x`, `https://data.example/x#${written}`, `https://data.example/%zz/%ff/x?bad=%&v=${written}`, `https://data.example/x?v=%FF${written}`]) {
        assert.match(credentialsIn(url, secrets) ?? "", /it holds the value of your Yarn setting npmAuthToken, a secret/, `${value} in ${url}`);
      }
      // Refused whatever they hold, so only what a message shows can fail here.
      for (const user of [`u:${written.replaceAll("/", "%2F")}`, written.replaceAll("/", "%2F")]) {
        const url = `https://${user}@data.example/x`;
        assert.match(credentialsIn(url, secrets) ?? "", /it carries a user name or password/, `${value} in ${url}`);
        assert.equal(redacted(url), `https://redacted${user.includes(":") ? ":redacted" : ""}@data.example/x`);
      }
    }
    assert.equal(credentialsIn("https://data.example/a+b/x?v=100%25&w=c%2Bd", secrets), null, value);
  }
});

test("a secret value is shown in no message, however it is written there, nor any part of it", () => {
  for (const value of AWKWARD) {
    // One within another and one that overlaps it, listed either way round.
    const secrets = [{name: "npmAuthToken", value}, {name: "short", value: value.slice(0, 3)}, {name: "overlaps", value: `: ${value.slice(0, 2)}`}];
    for (const written of [value, ...writings(value)]) {
      for (const listed of [secrets, secrets.toReversed()]) {
        assert.equal(redactSecrets(`failed %zz: ${written}, then`, listed), "failed %zz<redacted>, then", written);
        assert.equal(redactMessage(`GET https://data.example/x?v=${written} failed`, listed), "GET https://data.example/x?v=<redacted> failed", written);
        assert.equal(redacted(`https://data.example/${written}/x`, listed), "https://data.example/<redacted>/x", written);
      }
    }
  }
  assert.equal(redactSecrets("a red e", [{name: "a", value: "e"}, {name: "b", value: "red"}]), "a <redacted> <redacted>");
});

test("a secret that looks escaped, or escaped unevenly, or that a URL parser would mend, is seen", () => {
  for (const [value, written] of [
    ["a/b%2Bc", "x?v=a%252Fb%252Bc"],
    ["sek%2Bret", "x?v=sek%2bret"],
    ["\u00e9secret", "x?v=%25C3%A9secret"],
    ["sek+ret", "x?v=%2573%65k%25252Bret"],
    ["100%", "x?v=100%252520"],
    ["hunter2", "hun\tter2/x"],
    ["ab/cd", "ab\\cd"],
    ["ab/cd", "ab/q/%2e%2e/cd"],
    ["hunter2&sigma9", "x?v=hunter2&sigma9"],
    ["hunter2#monkey9", "x?v=hunter2#monkey9"],
    ["hunter2?keyring", "hunter2?keyring"],
  ]) {
    assert.match(credentialsIn(`https://data.example/${written}`, [{name: "npmAuthToken", value}]) ?? "", /it holds the value/, written);
  }
  for (const secret of ["hunter2&sigma9", "hunter2#monkey9", "hunter2?keyring"]) {
    assert.equal(redacted(`https://data.example/x/${secret}`, [{name: "npmAuthToken", value: secret}]), "https://data.example/x/<redacted>");
  }
});

test("a secret does not keep another credential from being seen, nor is one shown that only a URL parser sees", () => {
  for (const [value, url, shown] of [
    ["secret", "https://data.example/x?client_secret=OTHER", "https://data.example/x?<redacted>"],
    ["pass", "https://data.example/x?password=OTHER", "https://data.example/x?<redacted>"],
    ["hunter2?a", "https://data.example/hunter2?a=1&token=OTHER", "https://data.example/<redacted>"],
    ["user", "https://user:OTHER@data.example/user", "https://redacted:redacted@data.example/<redacted>"],
    ["SeKret", "https://SeKret.example/x", "https://<redacted>.example/x"],
    ["ab/cd", "https://data.example/ab\\cd/x", "https://data.example/<redacted>/x"],
    ["ab/cd", "https://data.example/ab/./cd", "https://data.example/<redacted>"],
    ["ab/cd", "https://data.example/ab/cd/x/ab\\cd", "https://data.example/<redacted>/x/<redacted>"],
    ["ab/cd", "https://data.example/ab/q/../cd?v=ab/cd", "https://data.example/<redacted>?v=<redacted>"],
    ["ab/cd", "https://data.example/ab/q/%2e%2e/cd", "https://data.example/<redacted>"],
  ]) {
    const secrets = [{name: "npmAuthToken", value}];
    assert.notEqual(credentialsIn(url, secrets), null, url);
    assert.equal(redacted(url, secrets), shown);
    assert.equal(redactMessage(`GET ${url}, then (${url}).`, secrets), `GET ${shown}, then (${shown}).`);
  }
});

test("a URL escaped thousands of times over is refused, and shown, in little time", () => {
  const secrets = [{name: "npmAuthToken", value: "sek+ret"}];
  const url = (times, end) => `https://data.example/x?v=%${"25".repeat(times)}${end}`;
  assert.equal(credentialsIn(url(15, "2525"), [])?.includes("more than 16 times"), true);
  assert.equal(credentialsIn(url(14, "41"), []), null);
  const start = process.cpuUsage();
  assert.match(credentialsIn(url(100000, "41"), secrets), /percent-escaped more than 16 times over/);
  assert.match(credentialsIn(`https://data.example/x?v=sek%${"25".repeat(100000)}2Bret`, secrets), /it holds the value/);
  assert.equal(redacted(`https://data.example/x?v=sek%${"25".repeat(100000)}2Bret`, secrets), "https://data.example/x?v=<redacted>");
  const brackets = `GET https://data.example/x${")".repeat(100000)} failed`;
  assert.equal(redactMessage(brackets, secrets), brackets);
  const {user, system} = process.cpuUsage(start);
  assert.ok(user + system < 20e6, `${(user + system) / 1e6} s`);
});

test("a URL whose query or fragment may carry a credential is shown without them", () => {
  for (const suffix of ["?a=1&token=HUNT", "?a=1&token%3DHUNT", "?a=1&token:HUNT=x", "?a=1&token=b&HUNT", "?a=1&token=b;HUNT=2", "?a=1&token=b#HUNT", "?a=1&npm_token_HUNT", "?HUNT#token=b"]) {
    const url = `https://data.example/x${suffix}`;
    assert.notEqual(credentialsIn(url), null, suffix);
    assert.equal(redacted(url), "https://data.example/x?<redacted>", suffix);
    assert.equal(redactMessage(`GET "${url}(HUNT'HUNT", then (${url}).`), 'GET "https://data.example/x?<redacted>", then (https://data.example/x?<redacted>).', suffix);
  }
  assert.equal(redacted("https://data.example/x#token:HUNT"), "https://data.example/x#<redacted>");
  // What follows a URL is no part of it.
  for (const text of ['{"registry":"https://r.example","mail":"me@x.example"}', "<https://r.example>, me@x.example", "at https://r.example/x?a=1. A token: none"]) assert.equal(redactMessage(text), text);
  assert.equal(redactMessage('["https://a.example/x?a=1","https://u:p(HUNT@b.example/x"]'), '["https://a.example/x?a=1","https://redacted:redacted@b.example/x"]');
});

test("a URL in a message is redacted: a user name and password, a query and fragment with a credential-named parameter, and every secret value, as written, escaped or decoded", () => {
  const secrets = [{name: "npmAuthToken", value: "abc-123"}];
  assert.equal(redacted("https://u:p@data.example/x", secrets), "https://redacted:redacted@data.example/x");
  assert.equal(redacted("https://data.example/x?token=v&a=1#jwt=w", secrets), "https://data.example/x?<redacted>");
  assert.equal(redacted("https://data.example/x?x=1%26token%3Dv&text=author:x", secrets), "https://data.example/x?<redacted>");
  assert.equal(redacted("https://data.example/abc-123/x?v=abc%2D123", secrets), "https://data.example/<redacted>/x?v=<redacted>");
  assert.equal(redacted("https://data.example/x?v=abc%252D123", secrets), "https://data.example/x?v=<redacted>");
  assert.equal(redactSecrets("failed: abc-123 and %61bc-123", secrets), "failed: <redacted> and <redacted>");
  assert.equal(redactSecrets("failed: abc%252d123", secrets), "failed: <redacted>");
  assert.equal(redactSecrets("failed: ABC-123", secrets), "failed: ABC-123");
  assert.equal(redactMessage("GET https://u:p@data.example/x?token=v, then (https://data.example/abc-123). Done", secrets), "GET https://redacted:redacted@data.example/x?<redacted>, then (https://data.example/<redacted>). Done");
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
    "Yarn, or a Yarn plugin of the project, requested https://a.example/x, which the pin file records no answer for, and the install refused it. If the project, its plugins or what they read changed since the pin file was written, run `bazel run @npm_pin//:pin`.\nOtherwise it is made only while Yarn fetches or links, or with a URL that differs from run to run, which the pin target does not record and the install cannot answer. The install answers only the requests the pin target recorded, under the install's own settings and environment, while Yarn resolved the project from its lockfile, checked by resolving it again with only those answers.",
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
function planWith(urls, requests, rc = "", unfetchedRequests = {}) {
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
    build: [],
    production: [],
    hoisted: false,
    verifyLinks: true,
    projectPlugins: [".yarn/plugins/requests.cjs"],
    requests,
    unfetchedRequests,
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
  assert.match(errors[0], /^Yarn, or a Yarn plugin of the project, requested https:\/\/data\.example\/unpinned, which the pin file records no answer for, and the install refused it\. .*`bazel run @npm_pin\/\/:pin`/);
});

test("an optional answer Bazel could not fetch is not served; a request for it is refused, naming the URL and why, and the install succeeds when nothing requests it", () => {
  const unfetched = {"https://data.example/fallback": {why: "it cannot be downloaded at all", repository: "@@rules_yarn++yarn+npm_request_1"}};
  assert.deepEqual(planWith([], {}, "", unfetched).errors, []);
  const {errors} = planWith(["https://data.example/fallback"], {}, "", unfetched);
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.equal(errors[0], "Yarn, or a Yarn plugin of the project, requested https://data.example/fallback, whose answer the pin file records as optional, and Bazel could not fetch it (it cannot be downloaded at all), so the install refused it. Once the URL serves what is pinned, run `bazel fetch --force --repo=@@rules_yarn++yarn+npm_request_1` and build again; if it now serves another file, run `bazel run @npm_pin//:pin`.\nBazel keeps that outcome of https://data.example/fallback. It is optional since resolving again while pinning did not request it; the pin target pins it as required if resolving requests it.");
  assert.match(planWith([], {}, "", {"https://data.example/fallback": "why"}).errors.join("\n"), /gives `unfetchedRequests` as no mapping of URLs to \{why, repository\}/);
});

test("the plan refuses a setting of a project plugin that .yarnrc.yml sets, which the install does not carry", () => {
  assert.deepEqual(planWith([], {}, "rulesYarnTestSetting: x\n").errors, [".yarnrc.yml sets rulesYarnTestSetting, a setting of the Yarn plugin rules-yarn-test-requests, which the install does not carry; the plugin would run without it"]);
});

// ---- The pin target's own steps (pin.cjs).

// pinProjectPlugins on the plugins `listed` under the trust gate `gate`, the
// steps that run Yarn replaced by `seams` (`downloads` defaulting to one that
// fails the test, the others to stand-ins: the recording records
// https://data.example/a, which `downloads` must then serve as "a"), and
// what it wrote to stderr.
// With `catching`, an error thrown is returned as `error`; `config` adds to
// the pin configuration.
function pinWith(listed, gate, seams = {}, catching = false, config = {}, manifest = "{}") {
  const workspace = scratch("pin-ws-");
  fs.writeFileSync(path.join(workspace, "package.json"), manifest, {mode: 0o444});
  fs.writeFileSync(path.join(workspace, "yarn.lock"), "");
  for (const entry of listed) if (entry.kind === "local") fs.writeFileSync(entry.source, entry.bytes);
  const calls = [];
  const never = (name) => () => assert.fail(`pinProjectPlugins ran ${name}`);
  const plugins = {};
  const warnings = [];
  const error = console.error;
  console.error = (line) => warnings.push(String(line));
  try {
    const result = pinProjectPlugins({
      config: {...gate, stage: [["package.json", "package.json"], ["yarn.lock", "yarn.lock"]], architectures: {}, ...config},
      files: {plugin: PLUGIN, jsYaml: process.env.JS_YAML},
      yarn: YARN,
      workspace,
      project: workspace,
      rc: null,
      listed: listed.map(({bytes, ...entry}) => entry),
      plugins,
      secrets: seams.secrets ?? [],
      scratch: scratch("pin-scratch-"),
    }, {
      transportSettings: seams.transportSettings ?? (() => ({})),
      downloads: seams.downloads ?? never("downloads"),
      projectPlugins: seams.projectPlugins ?? (() => []),
      developerSecrets: seams.developerSecrets ?? (() => []),
      record: seams.record ?? ((config) => {
        calls.push(Object.fromEntries(config.projectPlugins.map((p) => [p, fs.readFileSync(path.join(config.project, p), "utf8")])));
        return {errors: [], requests: {"https://data.example/a": {sha256: sha256("a")}}, failed: []};
      }),
    });
    return {result: result && {requests: result.requests, loaded: result.loaded}, secrets: result.secrets, plugins, warnings, recorded: calls};
  } catch (e) {
    if (catching) return {error: e, plugins, warnings, recorded: calls};
    throw e;
  } finally {
    console.error = error;
  }
}

const localEntry = (dir, bytes, spec = "https://plugins.example/local.cjs") => ({path: "local.cjs", given: "local.cjs", kind: "local", spec: redacted(spec), downloadUrl: spec, source: path.join(dir, "local.cjs"), bytes});
const externalEntry = (spec = "https://plugins.example/external.cjs") => ({path: "external.cjs", given: "external.cjs", kind: "external", spec: redacted(spec), downloadUrl: spec, source: "/nowhere/external.cjs"});
// What the stand-in recording records, as served.
const DATA = {"https://data.example/a": "a"};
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
  assert.deepEqual(pinned.result, {requests: {}, loaded: []});
  assert.deepEqual(pinned.plugins, {});
  assert.deepEqual(pinned.recorded, []);
  assert.match(pinned.warnings.join("\n"), /the install loads none .*, so the pin target downloads and runs none of them and pins nothing for them/);
  assert.throws(() => pinWith([], {localPlugins: true}), /`localPlugins` and `externalPlugins` as no booleans/);
});

test("with local_plugins alone, the pin target downloads no spec, records with the local file, and records nothing when it lists an external plugin the install refuses", () => {
  const dir = scratch("gate-");
  const local = pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false}, {downloads: served(DATA)});
  assert.deepEqual(local.plugins, {});
  assert.deepEqual(local.recorded, [{"local.cjs": "local"}]);
  assert.deepEqual(local.result.requests, {"https://data.example/a": {sha256: sha256("a")}});
  assert.equal(local.result.loaded.length, 1);
  assert.equal(fs.readFileSync(local.result.loaded[0], "utf8"), "local");
  const mixed = pinWith([localEntry(dir, "local"), externalEntry()], {localPlugins: true, externalPlugins: false});
  assert.deepEqual(mixed.recorded, []);
  assert.deepEqual(mixed.result, {requests: {}, loaded: []});
  assert.match(mixed.warnings.join("\n"), /the install refuses the Yarn plugin external\.cjs under its `local_plugins` and `external_plugins`, so the pin target runs none of the project's plugins, records no requests, and asks the registry without them/);
});

test("with external_plugins, the pin target refuses a spec carrying a credential, fails when an external plugin cannot be downloaded, and only warns when a local plugin's spec cannot", () => {
  const dir = scratch("gate-");
  for (const spec of ["https://u:p@plugins.example/x.cjs", "https://plugins.example/x.cjs?token=1"]) {
    assert.throws(() => pinWith([externalEntry(spec)], {localPlugins: false, externalPlugins: true}), /lists the Yarn plugin external\.cjs with the spec .*, which the pin file cannot record: .*credential helper/);
  }
  assert.throws(() => pinWith([externalEntry()], {localPlugins: false, externalPlugins: true}, {downloads: served({})}), /^Error: downloading the Yarn plugin external\.cjs from https:\/\/plugins\.example\/external\.cjs failed: Response code 404/);
  const both = pinWith([localEntry(dir, "local"), externalEntry()], {localPlugins: true, externalPlugins: true}, {downloads: served({...DATA, "https://plugins.example/external.cjs": "external"})});
  assert.deepEqual(both.plugins, {"https://plugins.example/external.cjs": {sha256: sha256("external")}});
  assert.match(both.warnings.join("\n"), /warning: downloading https:\/\/plugins\.example\/local\.cjs failed \(Response code 404 \(Not Found\)\), so it is not pinned/);
  assert.deepEqual(both.recorded, [{"local.cjs": "local", "external.cjs": "external"}]);
});

test("with external_plugins alone, a local plugin that is its spec's download is recorded from the download; one that is not is warned about and, refused by the install, records nothing", () => {
  const dir = scratch("gate-");
  const same = pinWith([localEntry(dir, "plugin")], {localPlugins: false, externalPlugins: true}, {downloads: served({...DATA, "https://plugins.example/local.cjs": "plugin"})});
  assert.deepEqual(same.plugins, {"https://plugins.example/local.cjs": {sha256: sha256("plugin")}});
  assert.deepEqual(same.recorded, [{"local.cjs": "plugin"}]);
  const other = pinWith([localEntry(dir, "changed")], {localPlugins: false, externalPlugins: true}, {downloads: served({"https://plugins.example/local.cjs": "plugin"})});
  assert.deepEqual(other.recorded, []);
  assert.match(other.warnings.join("\n"), /warning: the Yarn plugin local\.cjs in the checkout is not what https:\/\/plugins\.example\/local\.cjs serves now/);
  assert.match(other.warnings.join("\n"), /the install refuses the Yarn plugin local\.cjs/);
});

test("as a short-term reproducibility check, every recorded answer is downloaded once more: one that serves other bytes fails the pin, naming it, and a download that fails is a transport failure, to run the pin target again", () => {
  const dir = scratch("again-");
  const urls = [];
  const changed = pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false}, {
    downloads: (yarn, plugin, transport, asked, directory) => {
      urls.push(...asked);
      return served({"https://data.example/a": "changed"})(yarn, plugin, transport, asked, directory);
    },
  }, true);
  assert.deepEqual(urls, ["https://data.example/a"]);
  assert.equal(changed.error.message, `what this URL serves changes from one request to the next, so the pin target cannot pin it: https://data.example/a, which returned bytes with the SHA-256 ${sha256("a")} when recorded and ${sha256("changed")} when downloaded again. The install fetches each pinned answer by its SHA-256`);
  const failed = pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false}, {downloads: served({})}, true);
  assert.equal(failed.error.message, "downloading https://data.example/a (Response code 404 (Not Found)) again, to check that its answer does not change, failed: a transport failure, such as a rate limit, not a different answer. Run the pin target again");
});

test("a URL holding the value of one of the developer's secret settings is refused, a plugin's spec or a recorded request, the whole message naming the setting and redacting the value; secrets read again with the project's plugins loaded count", () => {
  const dir = scratch("secret-");
  const secrets = [{name: "npmScopes[\"corp\"].npmAuthToken", value: "s3cr3t-t0ken"}];
  const spec = pinWith([externalEntry("https://plugins.example/s3cr3t-t0ken/x.cjs")], {localPlugins: false, externalPlugins: true}, {secrets}, true);
  assert.equal(spec.error.message, ".yarnrc.yml lists the Yarn plugin external.cjs with the spec https://plugins.example/<redacted>/x.cjs, which the pin file cannot record: it holds the value of your Yarn setting npmScopes[\"corp\"].npmAuthToken, a secret, which the pin file, being committed, must not hold; Bazel's downloader authenticates a download through a credential helper (`--credential_helper`) or `.netrc`, so the URL need not carry the credential; the check is best-effort, so a URL refused that carries none needs another URL");
  const record = () => ({errors: [], requests: {"https://data.example/a?q=s3cr3t%252Dt0ken": {sha256: sha256("a")}}, failed: []});
  const recorded = pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false}, {secrets, record}, true);
  assert.equal(recorded.error.message, "a request to https://data.example/a?q=<redacted> was made while Yarn resolved the project, and cannot be pinned: it holds the value of your Yarn setting npmScopes[\"corp\"].npmAuthToken, a secret, which the pin file, being committed, must not hold; Bazel's downloader authenticates a download through a credential helper (`--credential_helper`) or `.netrc`, so the URL need not carry the credential; the check is best-effort, so a URL refused that carries none needs another URL");
  const record2 = () => ({errors: [], requests: {"https://data.example/plugin-secret": {sha256: sha256("a")}}, failed: []});
  const late = pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false}, {record: record2, developerSecrets: (yarn, plugin, project, loaded) => (loaded.length === 1 ? [{name: "pluginSecret", value: "plugin-secret"}] : [])}, true);
  assert.equal(late.error.message.startsWith("a request to https://data.example/<redacted> was made while Yarn resolved the project, and cannot be pinned: it holds the value of your Yarn setting pluginSecret, a secret"), true, late.error.message);
  const url = "https://plugins.example/plugin%2Bsecret/x.cjs";
  const own = pinWith([externalEntry(url)], {localPlugins: false, externalPlugins: true}, {downloads: served({[url]: "external"}), record: () => assert.fail("the plugins ran"), developerSecrets: () => [{name: "pluginSecret", value: "plugin+secret"}]}, true);
  assert.equal(own.error.message.startsWith(".yarnrc.yml lists the Yarn plugin external.cjs with the spec https://plugins.example/<redacted>/x.cjs, which the pin file cannot record: it holds the value of your Yarn setting pluginSecret, a secret"), true, own.error.message);
  const failing = () => ({errors: ["Yarn could not resolve: s3cr3t-t0ken leaked"], requests: {}, failed: []});
  assert.equal(pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false}, {secrets, record: failing}, true).error.message, "Yarn could not resolve: <redacted> leaked");
});

test("the pin target stages exactly the list the pin repository wrote with the install's own code", () => {
  const dir = scratch("stage-");
  let staged = null;
  let manifests = null;
  const pinned = pinWith([localEntry(dir, "local")], {localPlugins: true, externalPlugins: false}, {
    downloads: served(DATA),
    record: (config) => {
      staged = tree(config.project);
      manifests = ["app", "lib"].map((w) => fs.readFileSync(path.join(config.project, "packages", w, "package.json"), "utf8"));
      return {errors: [], requests: {"https://data.example/a": {sha256: sha256("a")}}, failed: []};
    },
  }, false, {stage: [["package.json", "package.json"], ["yarn.lock", "yarn.lock"], ["package.json", "packages/app/package.json"], ["package.json", "packages/lib/package.json", true], ["package.json", "packages/app/package.json"]], manifestFields: ["backend"]}, '{"name": "x", "scripts": {}, "backend": 1}');
  assert.deepEqual(pinned.result.requests, {"https://data.example/a": {sha256: sha256("a")}});
  assert.deepEqual(Object.keys(staged).sort(), ["local.cjs", "package.json", "packages/app/package.json", "packages/lib/package.json", "yarn.lock"]);
  assert.deepEqual(manifests.map((text) => JSON.parse(text)), [{name: "x", scripts: {}, backend: 1}, {name: "x", backend: 1}]);
});

test("a tarball URL the registry gives that may carry a credential is refused, naming the package", () => {
  assert.doesNotThrow(() => tarballCredentials({"a@npm:1.0.0": {url: "https://registry.example/a/-/a-1.0.0.tgz"}}, []));
  assert.throws(() => tarballCredentials({"a@npm:1.0.0": {url: "https://registry.example/a/-/a-1.0.0.tgz?X-Amz-Signature=v"}}, []), /^Error: the registry gives https:\/\/registry\.example\/a\/-\/a-1\.0\.0\.tgz\?<redacted> as the tarball of a@npm:1\.0\.0, which the pin file cannot record: its query or fragment has a parameter whose name holds "sig"/);
  assert.throws(() => tarballCredentials({"a@npm:1.0.0": {url: "https://registry.example/t0ps3cret/a.tgz"}}, [{name: "npmAuthToken", value: "t0ps3cret"}]), /^Error: the registry gives https:\/\/registry\.example\/<redacted>\/a\.tgz as the tarball of a@npm:1\.0\.0, which the pin file cannot record: it holds the value of your Yarn setting npmAuthToken/);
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

test("a Yarn ended by a signal is reported with the signal, by the pin target's steps and as requests are recorded", async () => {
  const dir = scratch("ended-");
  const ended = path.join(dir, "ended.cjs");
  fs.writeFileSync(ended, 'process.kill(process.pid, "SIGKILL");');
  const c = developerCheckout("http://127.0.0.1:9", "");
  await assert.rejects(asDeveloper(path.join(c.dir, "home"), async () => transportSettings(ended, PLUGIN, c.checkout)), /Yarn could not read the developer's network settings:\nYarn was ended by SIGKILL$/);
  assert.match(recordIn(recordingProject([]), {}, null, ended).errors.join("\n"), /pin target: Yarn was ended by SIGKILL$/);
  const yarnrc = path.join(dir, "limits.yml");
  fs.writeFileSync(yarnrc, "taskPoolConcurrency: ${TASKS:-2}\n");
  assert.match(recordIn(recordingProject([]), {}, yarnrc, ended).errors.join("\n"), /pin target: Yarn was ended by SIGKILL\n\.yarnrc\.yml sets taskPoolConcurrency from an environment variable, /);
});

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

test("the registry is asked with the developer's registry for each scope and its token, and with the project's plugins the install admits loaded, so that a plugin's authentication applies; without it, a registry that needs authentication refuses", async () => {
  const integrity = (text) => `sha512-${crypto.createHash("sha512").update(text).digest("base64")}`;
  const s = await server({
    "/a": JSON.stringify({name: "a", versions: {"1.0.0": {dist: {tarball: "{origin}/a/-/a-1.0.0.tgz", integrity: integrity("a")}}}}),
    "/scoped/@corp%2fpkg": JSON.stringify({name: "@corp/pkg", versions: {"1.0.0": {dist: {tarball: "{origin}/scoped/@corp/pkg/-/pkg-1.0.0.tgz", integrity: integrity("pkg")}}}}),
  });
  try {
    const c = developerCheckout(s.origin, `npmRegistryServer: "${s.origin}"\nnpmAlwaysAuth: true\nnpmScopes:\n  corp:\n    npmRegistryServer: "${s.origin}/scoped"\n    npmAuthToken: "scope-token"\n`);
    const auth = path.join(c.dir, "stage", "auth.cjs");
    fs.mkdirSync(path.dirname(auth));
    fs.writeFileSync(auth, `module.exports = {name: "auth", factory: () => ({hooks: {getNpmAuthenticationHeader: async (current, registry) => (registry === ${JSON.stringify(s.origin)} ? "Bearer plugin-token" : current)}})};`);
    const entries = [{resolution: "a@npm:1.0.0", ident: "a", version: "1.0.0"}, {resolution: "@corp/pkg@npm:1.0.0", ident: "@corp/pkg", version: "1.0.0"}];
    const answers = await asDeveloper(path.join(c.dir, "home"), () => registryAnswers(YARN, PLUGIN, c.checkout, entries, [auth]));
    assert.deepEqual(answers.packages, {
      "a@npm:1.0.0": {url: `${s.origin}/a/-/a-1.0.0.tgz`, integrity: integrity("a")},
      "@corp/pkg@npm:1.0.0": {url: `${s.origin}/scoped/@corp/pkg/-/pkg-1.0.0.tgz`, integrity: integrity("pkg")},
    });
    assert.deepEqual(s.seen().sort(), ["GET /a Bearer plugin-token", "GET /scoped/@corp%2fpkg Bearer scope-token"]);
    await assert.rejects(asDeveloper(path.join(c.dir, "home"), () => registryAnswers(YARN, PLUGIN, c.checkout, entries.slice(0, 1))), /asking the registry for a@1\.0\.0 failed: No authentication configured for request/);
    assert.equal(fs.existsSync(c.marker), false);
  } finally {
    await s.close();
  }
});

test("the developer's credential settings are read for the checkout, at the top level and for each scope and registry, an npmAuthIdent's password included", async () => {
  const c = developerCheckout("http://127.0.0.1:9", 'npmAuthToken: "top-token"\nnpmAuthIdent: "user:ident-pass"\nnpmScopes:\n  corp:\n    npmAuthToken: "scope-token"\nnpmRegistries:\n  "//registry.example":\n    npmAuthIdent: "' + Buffer.from("u:reg-pass").toString("base64") + '"\n');
  const secrets = await asDeveloper(path.join(c.dir, "home"), () => developerSecrets(YARN, PLUGIN, c.checkout));
  const byName = Object.fromEntries(secrets.map(({name, value}) => [name, value]));
  assert.equal(byName.npmAuthToken, "top-token");
  assert.equal(byName.npmAuthIdent, "user:ident-pass");
  assert.equal(byName["npmAuthIdent (its password)"], "ident-pass");
  assert.equal(byName['npmScopes["corp"].npmAuthToken'], "scope-token");
  assert.equal(byName['npmRegistries["//registry.example"].npmAuthIdent (its password)'], "reg-pass");
  assert.equal(fs.existsSync(c.marker), false);
});

test("an npmAuthIdent is seen in a URL as base64 with and without padding, in the standard and the URL-safe alphabet, whichever of them the setting holds", async () => {
  const ident = "user:?>~~>";
  const written = {standard: "dXNlcjo/Pn5+Pg==", unpadded: "dXNlcjo/Pn5+Pg", "URL-safe": "dXNlcjo_Pn5-Pg==", "URL-safe, unpadded": "dXNlcjo_Pn5-Pg"};
  assert.equal(Buffer.from(ident).toString("base64"), written.standard);
  for (const setting of [ident, ...Object.values(written)]) {
    const c = developerCheckout("http://127.0.0.1:9", `npmAuthIdent: "${setting}"\n`);
    const secrets = await asDeveloper(path.join(c.dir, "home"), () => developerSecrets(YARN, PLUGIN, c.checkout));
    assert.equal(secrets.find(({name}) => name === "npmAuthIdent (its password)")?.value, "?>~~>", setting);
    for (const [form, value] of Object.entries(written)) {
      for (const text of [value, encodeURIComponent(value)]) {
        const why = credentialsIn(`https://data.example/x?v=${text}`, secrets);
        assert.match(why ?? "", /it holds the value of your Yarn setting npmAuthIdent/, `${form}, set as ${setting}`);
        assert.equal(redacted(`https://data.example/${text}/x`, secrets), "https://data.example/<redacted>/x", `${form}, set as ${setting}`);
      }
    }
  }
});

test("the secrets file is written so only the user can read it", () => {
  const c = developerCheckout("http://127.0.0.1:9", 'npmAuthToken: "top-token"\n');
  const out = path.join(c.dir, "secrets.json");
  const env = {...process.env, HOME: path.join(c.dir, "home"), YARN_PLUGINS: PLUGIN, YARN_IGNORE_PATH: "1"};
  const result = cp.spawnSync(process.execPath, [YARN, "rules-yarn-secrets", "--project", c.checkout, "--output", out], {cwd: path.join(c.dir, "home"), env, encoding: "utf8"});
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
});

test("every setting Yarn declares a secret is read, an admitted plugin's own included, walking maps and shapes; nothing is listed by hand", async () => {
  const c = developerCheckout("http://127.0.0.1:9", 'pluginSecret: "plugin-s3cret"\npluginShape:\n  inner: "shape-s3cret"\n');
  const declaring = path.join(c.dir, "declaring.cjs");
  fs.writeFileSync(declaring, `module.exports = {name: "declaring", factory: (require) => { const {SettingsType} = require("@yarnpkg/core"); return {configuration: {pluginSecret: {description: "a secret", type: SettingsType.SECRET, default: null}, pluginShape: {description: "a shape", type: SettingsType.SHAPE, properties: {inner: {description: "a secret", type: SettingsType.SECRET, default: null}}}}}; }};`);
  const secrets = await asDeveloper(path.join(c.dir, "home"), () => developerSecrets(YARN, PLUGIN, c.checkout, [declaring]));
  const byName = Object.fromEntries(secrets.map(({name, value}) => [name, value]));
  assert.equal(byName.pluginSecret, "plugin-s3cret");
  assert.equal(byName["pluginShape.inner"], "shape-s3cret");
  assert.equal(fs.existsSync(c.marker), false);
});

test("the developer's Yarn starts only in a scratch directory outside the checkout with no rc file above it but the home one; the developer's YARN_PLUGINS is kept, each absolute", async () => {
  const dir = scratch("unsafe-");
  const checkout = path.join(dir, "checkout");
  const home = path.join(dir, "home");
  for (const d of [path.join(checkout, "tmp", "s"), path.join(home, "tmp", "s"), path.join(dir, "rc", "tmp", "s"), path.join(dir, "clean", "s")]) fs.mkdirSync(d, {recursive: true});
  fs.writeFileSync(path.join(home, ".yarnrc.yml"), "");
  fs.writeFileSync(path.join(dir, "rc", ".yarnrc.yml"), "");
  fs.writeFileSync(path.join(home, ".custom.yml"), "");
  await asDeveloper(home, () => {
    assert.match(unsafeScratch(path.join(checkout, "tmp", "s"), checkout, {}), /^the temporary directory .*checkout[/\\]tmp is inside the checkout .*; the pin target starts Yarn there.*set TMPDIR to a directory outside the checkout/);
    assert.match(unsafeScratch(path.join(dir, "rc", "tmp", "s"), checkout, {}), new RegExp(`has the rc file ${path.join(dir, "rc", ".yarnrc.yml").replaceAll("\\", "\\\\").replaceAll(".", "\\.")} above it`));
    assert.equal(unsafeScratch(path.join(home, "tmp", "s"), checkout, {}), null);
    assert.match(unsafeScratch(path.join(home, "tmp", "s"), checkout, {YARN_RC_FILENAME: ".custom.yml"}), /has the rc file .*\.custom\.yml above it/);
    assert.equal(unsafeScratch(path.join(dir, "clean", "s"), checkout, {}), null);
  });
  const c = developerCheckout("http://127.0.0.1:9", "");
  const savedTmp = process.env.TMPDIR;
  process.env.TMPDIR = path.join(c.checkout, "tmp");
  fs.mkdirSync(process.env.TMPDIR);
  try {
    await assert.rejects(asDeveloper(path.join(c.dir, "home"), () => transportSettings(YARN, PLUGIN, c.checkout)), /^Error: Yarn cannot read the developer's network settings safely: the temporary directory .* is inside the checkout/);
  } finally {
    if (savedTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmp;
  }
  assert.equal(yarnPlugins("/p/rules.cjs", ["/s/auth.cjs"], {}), "/p/rules.cjs;/s/auth.cjs");
  assert.equal(yarnPlugins("/p/rules.cjs", [], {YARN_PLUGINS: "/home/me/mine.cjs;"}), "/home/me/mine.cjs;/p/rules.cjs");
  assert.throws(() => yarnPlugins("/p/rules.cjs", [], {YARN_PLUGINS: "mine.cjs"}), /your YARN_PLUGINS names mine\.cjs, which Yarn resolves against the directory it starts in; .* give it as an absolute path/);
});

test("Yarn reads its variables without case, and so do the scratch-directory check and YARN_PLUGINS; a developer plugin named as a project plugin is refused", async () => {
  const dir = scratch("case-");
  const checkout = path.join(dir, "checkout");
  const home = path.join(dir, "home");
  for (const d of [checkout, path.join(home, "tmp", "s")]) fs.mkdirSync(d, {recursive: true});
  fs.writeFileSync(path.join(home, ".custom.yml"), "");
  await asDeveloper(home, () => {
    assert.match(unsafeScratch(path.join(home, "tmp", "s"), checkout, {yarn_rc_filename: ".custom.yml"}), /has the rc file .*\.custom\.yml above it/);
    assert.match(unsafeScratch(path.join(home, "tmp", "s"), checkout, {YARN_RC_FILENAME: ".other.yml", Yarn_Rc_Filename: ".custom.yml"}), /has the rc file .*\.custom\.yml above it/);
  });
  assert.equal(yarnPlugins("/p/rules.cjs", [], {yarn_plugins: "/home/me/mine.cjs"}), "/home/me/mine.cjs;/p/rules.cjs");
  assert.throws(() => yarnPlugins("/p/rules.cjs", [], {yarn_plugins: "mine.cjs"}), /your YARN_PLUGINS names mine\.cjs/);
  assert.throws(() => yarnPlugins("/p/rules.cjs", [], {YARN_PLUGINS: "/a.cjs", yarn_plugins: "/b.cjs"}), /sets YARN_PLUGINS more than once, in different cases and with different values/);
  const mine = path.join(dir, "mine.cjs");
  const project = path.join(dir, "project-auth.cjs");
  const other = path.join(dir, "other.cjs");
  fs.writeFileSync(mine, 'module.exports = {name: "auth", factory: () => ({})};');
  fs.writeFileSync(project, 'module.exports = {name: "auth", factory: () => ({})};');
  fs.writeFileSync(other, 'module.exports = {name: "other", factory: () => ({})};');
  assert.throws(() => yarnPlugins("/p/rules.cjs", [project], {YARN_PLUGINS: mine}), /your YARN_PLUGINS names .*mine\.cjs, the Yarn plugin auth, and so is one of the project's \(project-auth\.cjs\); Yarn would load yours and skip the project's without a word/);
  assert.equal(yarnPlugins("/p/rules.cjs", [project], {YARN_PLUGINS: other}), `${other};/p/rules.cjs;${project}`);
});

test("a network setting rules_yarn lends that the running Yarn does not define fails loudly, naming it", () => {
  const configuration = (keys, values) => ({settings: new Map(keys.map((k) => [k, {}])), get: (k) => values[k] ?? null});
  assert.deepEqual(transportSettingsOf(configuration(TRANSPORT, {httpsProxy: "http://p", networkSettings: new Map([["h", new Map([["httpProxy", "http://q"], ["httpsProxy", null]])]])})), {httpsProxy: "http://p", networkSettings: {h: {httpProxy: "http://q"}}});
  assert.throws(() => transportSettingsOf(configuration(TRANSPORT.filter((k) => k !== "httpsCaFilePath"), {})), /this Yarn defines no httpsCaFilePath; rules_yarn's list of network settings must be updated for it/);
});
