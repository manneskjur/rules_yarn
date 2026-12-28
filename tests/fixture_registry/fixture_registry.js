"use strict";
// A local npm registry for the tests in tests/integration and tests/install,
// so that they do not depend on a public registry being reachable or unchanged.
//
//   node fixture_registry.js <state-dir>
//
// Builds every fixture package below into a gzipped tarball in memory, serves
// the registry's metadata and tarball endpoints on 127.0.0.1 at a port the
// system assigns, and writes <state-dir>/port. <state-dir>/packages.json, when
// it is there as the registry starts, lists published packages to serve beside
// them, [{name, version, bin, file}], `file` the tarball's name in <state-dir>.
// Every request is appended to
// <state-dir>/requests. Two control files change its behaviour while it runs:
// <state-dir>/require-auth makes tarball requests need
// `Authorization: Bearer <the file's content>`, and <state-dir>/proxy makes it
// answer every request as a refusing proxy would, after recording it. A GET
// of /static/<path> is answered with <state-dir>/static/<path> when that file
// exists, so that a test can serve a file other than a package, such as what
// a Yarn plugin fetches.
//
// A CONNECT request is recorded and refused, unless <state-dir>/tls holds
// key.pem and cert.pem and <state-dir>/hosts/<host> is a directory: then, as
// a proxy that terminates TLS would, it opens the tunnel and serves HTTPS on
// it with that certificate, answering a GET of https://<host>/<path> with
// <state-dir>/hosts/<host>/<path>, recorded as `GET https://<host>/<path>`,
// and anything else with 404. A client given that certificate as its
// certificate authority and this server as its HTTPS proxy reaches no real
// host: so a test can serve a real URL, such as one a published plugin requests.

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const zlib = require("node:zlib");

const PACKAGES = [
  {name: "left", version: "1.0.0", files: {"index.js": "module.exports = 'left';\n"}},
  // A binary in two versions, so that which copy a run finds shows.
  ...["1.0.0", "2.0.0"].map((version) => ({name: "bintool", version, bin: {bintool: "cli.js"}, files: {"index.js": "", "cli.js": `#!/usr/bin/env node\nconsole.log('bintool ${version}');\n`}})),
  {name: "right", version: "1.0.0", files: {"index.js": "module.exports = 'right 1';\n"}},
  {name: "right", version: "2.0.0", files: {"index.js": "module.exports = 'right 2';\n"}},
  {name: "@fx/scoped", version: "1.0.0", files: {"index.js": "module.exports = 'scoped';\n"}},
  {name: "@fx/other", version: "1.0.0", files: {"index.js": "module.exports = 'other';\n"}},
  {name: "tool", version: "1.0.0", files: {"index.js": "module.exports = 'tool';\n", "cli.js": fs.readFileSync(path.join(__dirname, "fixtures/tool_cli.js"), "utf8")},
    bin: {"fx-tool": "cli.js"},
    optionalDependencies: {"tool-linux-x64": "1.0.0", "tool-linux-arm64": "1.0.0", "tool-darwin-x64": "1.0.0", "tool-darwin-arm64": "1.0.0"}},
  ...[["linux", "x64"], ["linux", "arm64"], ["darwin", "x64"], ["darwin", "arm64"]].map(([os, cpu]) => (
    {name: `tool-${os}-${cpu}`, version: "1.0.0", os: [os], cpu: [cpu], files: {"binary.txt": `${os}-${cpu}\n`}})),
  // A package with an install script, and a native binary of its own for each
  // platform, as esbuild has.
  {name: "prebuilt", version: "1.0.0", scripts: {postinstall: "node mark.js"},
    files: {"index.js": "", "mark.js": "require('fs').writeFileSync('postinstall-ran', '');\n"},
    optionalDependencies: {"prebuilt-linux-x64": "1.0.0", "prebuilt-linux-arm64": "1.0.0", "prebuilt-darwin-x64": "1.0.0", "prebuilt-darwin-arm64": "1.0.0"}},
  ...[["linux", "x64"], ["linux", "arm64"], ["darwin", "x64"], ["darwin", "arm64"]].map(([os, cpu]) => (
    {name: `prebuilt-${os}-${cpu}`, version: "1.0.0", os: [os], cpu: [cpu], files: {}, extra: [{name: "package/bin/prebuilt", data: `\x7fELF ${os}-${cpu}\n`, mode: 0o755}]})),
  // For a system no test's install names.
  ...["arm64", "ppc64", "riscv64", "x64"].map((cpu) => ({name: `tool-aix-${cpu}`, version: "1.0.0", os: ["aix"], cpu: [cpu], files: {"binary.txt": `aix-${cpu}\n`}})),
  {name: "aix-user", version: "1.0.0", files: {"index.js": ""}, dependencies: {"tool-aix-arm64": "1.0.0"}},
  {name: "elsewhere-user", version: "1.0.0", files: {"index.js": ""}, optionalDependencies: {"elsewhere": "1.0.0"}},
  {name: "elsewhere", version: "1.0.0", os: ["!linux"], files: {"index.js": ""}},
  {name: "not-musl", version: "1.0.0", os: ["linux"], cpu: ["arm64"], libc: ["!musl"], files: {"index.js": ""}},
  // One for each libc, as sharp has.
  {name: "by-libc", version: "1.0.0", files: {"index.js": ""}, optionalDependencies: {"by-libc-glibc": "1.0.0", "by-libc-musl": "1.0.0"}},
  ...["glibc", "musl"].map((libc) => ({name: `by-libc-${libc}`, version: "1.0.0", os: ["linux"], libc: [libc], files: {"index.js": ""}})),
  {name: "linky", version: "1.0.0", files: {"index.js": "module.exports = 'linky';\n"}, links: {"alias.js": "index.js"}},
  // Two packages that depend on each other, so that the installed tree holds
  // a cycle of links.
  {name: "cyc-a", version: "1.0.0", dependencies: {"cyc-b": "1.0.0"}, files: {"index.js": "exports.name = 'a'; exports.other = () => require('cyc-b').name;\n", "col:on.js": "module.exports = 'colon';\n"}},
  {name: "cyc-b", version: "1.0.0", dependencies: {"cyc-a": "1.0.0"}, files: {"index.js": "exports.name = 'b'; exports.other = () => require('cyc-a').name;\n"}},
  // Packages with a file of their own that a tool may patch as it is loaded, and
  // that ask for themselves by name: through `exports`, which Node.js answers
  // from the package's own package.json, and without, by a `node_modules`.
  ...["inner", "@fx/inner"].map((name) => ({name, version: "1.0.0", files: {"index.js": "module.exports = require('./lib/internal.js').value;\n", "lib/internal.js": "exports.value = 'original';\n"}})),
  {name: "self-exports", version: "1.0.0", exports: {".": "./index.js", "./part": "./lib/part.js"}, files: {"index.js": "module.exports = require('self-exports/part');\n", "lib/part.js": "module.exports = 'part by exports ' + (module.children.length === 0 && require.resolve('self-exports') === require('path').join(__dirname, '../index.js'));\n"}},
  {name: "self-named", version: "1.0.0", files: {"index.js": "module.exports = require('self-named/lib/part.js');\n", "lib/part.js": "module.exports = 'part by name';\n"}},
  // A package that asks for one it does not declare.
  {name: "undeclaring", version: "1.0.0", files: {"index.js": "module.exports = require('right');\n"}},
  // A package whose second version depends on its first, by their one name.
  {name: "own-older", version: "1.0.0", files: {"index.js": "module.exports = 'own-older 1';\n", "lib/file.js": "module.exports = 'file 1';\n"}},
  {name: "own-older", version: "2.0.0", dependencies: {"own-older": "1.0.0"}, files: {"index.js": "module.exports = ['own-older 2', require('./lib/file.js'), require('own-older'), require('own-older/lib/file.js')].join(', ');\n", "lib/file.js": "module.exports = 'file 2';\n"}},
  // A package that depends on a different one by its own name, an alias.
  {name: "own-alias", version: "1.0.0", dependencies: {"own-alias": "npm:right@2.0.0"}, files: {"index.js": "module.exports = ['own-alias', require('./lib/file.js'), require('own-alias')].join(', ');\n", "lib/file.js": "module.exports = 'its file';\n"}},
  // A package whose `latest` tag is not its highest version, so that what
  // `yarn npm info` falls back to can be told apart.
  {name: "tagged", version: "1.0.0", files: {"index.js": "module.exports = 1;\n"}},
  {name: "tagged", version: "2.0.0", latest: false, files: {"index.js": "module.exports = 2;\n"}},
  // Tarballs shaped the way some registry tarballs are, or could be, where
  // Yarn's reading of one is its own: `extra` entries are
  // written after the package's files, as they are.
  {name: "shape-dirmode", version: "1.0.0", files: {"index.js": "module.exports = 'dirmode';\n"}, extra: [{name: "package/lib/", type: "5", mode: 0o644}, {name: "package/lib/x.js", data: "module.exports = 'x';\n"}]},
  {name: "shape-mode0", version: "1.0.0", files: {"index.js": "module.exports = 'mode0';\n"}, extra: [{name: "package/secret.js", data: "module.exports = 's';\n", mode: 0o000}]},
  {name: "shape-hardlink", version: "1.0.0", files: {"index.js": "module.exports = 'hardlink';\n"}, extra: [{name: "package/again.js", type: "1", link: "package/index.js"}]},
  {name: "shape-contiguous", version: "1.0.0", files: {"index.js": "module.exports = 'contiguous';\n"}, extra: [{name: "package/contiguous.js", type: "7", data: "c"}]},
  {name: "shape-absolute", version: "1.0.0", files: {"index.js": "module.exports = 'absolute';\n"}, extra: [{name: "/package/absolute.js", data: "a"}]},
  {name: "shape-dotslash", version: "1.0.0", files: {"index.js": "module.exports = 'dotslash';\n"}, prefix: "./package/"},
  {name: "shape-dotdot", version: "1.0.0", files: {"index.js": "module.exports = 'dotdot';\n"}, extra: [{name: "package/../outside.js", data: "o"}]},
  {name: "shape-fifo", version: "1.0.0", files: {"index.js": "module.exports = 'fifo';\n"}, extra: [{name: "package/pipe", type: "6"}]},
  {name: "shape-case", version: "1.0.0", files: {"index.js": "module.exports = 'case';\n", "README": "upper\n", "readme": "lower\n"}},
  // Native packages, and the node-gyp Yarn adds to their dependencies: a
  // stand-in (fixtures/node_gyp.js), so that a build is quick and says what it
  // was given. prebuild-install, which the build never runs, leaves a mark.
  {name: "node-gyp", version: "13.0.0", bin: {"node-gyp": "bin/node-gyp.js"}, files: {"index.js": "", "bin/node-gyp.js": fs.readFileSync(path.join(__dirname, "fixtures/node_gyp.js"), "utf8")}},
  {name: "prebuild-install", version: "7.0.0", bin: {"prebuild-install": "bin.js"}, files: {"index.js": "", "bin.js": "#!/usr/bin/env node\nrequire('fs').writeFileSync('prebuild-install-ran', '');\n"}},
  ...["1.0.0", "2.0.0"].map((version) => ({name: "native", version, dependencies: {"prebuild-install": "7.0.0"},
    scripts: {install: version === "1.0.0" ? "prebuild-install || node-gyp rebuild --release" : "node-gyp rebuild"},
    files: {"index.js": "module.exports = require('fs').readFileSync(require('path').join(__dirname, 'build/Release/native.node'), 'utf8');\n", "binding.gyp": "{\"targets\": [{\"target_name\": \"native\", \"sources\": [\"main.c\"]}]}\n", "main.c": "int main(void) { return 0; }\n"}})),
  {name: "native-user", version: "1.0.0", dependencies: {"native": "2.0.0"}, files: {"index.js": "module.exports = require('native');\n"}},
  {name: "native-broken", version: "1.0.0", scripts: {install: "node-gyp rebuild"}, files: {"index.js": "", "binding.gyp": "{}\n", "fail-build": ""}},
  {name: "native-unbound", version: "1.0.0", scripts: {install: "node-gyp rebuild"}, files: {"index.js": ""}},
  // A binding.gyp with no install script Yarn reads: none at all, and one
  // that is not a string, which Yarn drops; Yarn builds both with its own
  // `node-gyp rebuild`.
  {name: "native-implicit", version: "1.0.0", files: {"index.js": "", "binding.gyp": "{}\n"}},
  {name: "native-odd", version: "1.0.0", scripts: {install: ["node-gyp", "rebuild"]}, files: {"index.js": "", "binding.gyp": "{}\n"}},
  // A native package for x64 alone, not optional, so that an install
  // supporting another CPU too installs it for every target.
  {name: "native-x64", version: "1.0.0", cpu: ["x64"], scripts: {install: "node-gyp rebuild"}, files: {"index.js": "", "binding.gyp": "{}\n"}},
  // A native package for a system no test runs on, reached as an optional
  // dependency, so that Yarn installs no version of it.
  {name: "native-aix", version: "1.0.0", os: ["aix"], scripts: {install: "node-gyp rebuild"}, files: {"index.js": "", "binding.gyp": "{}\n"}},
  {name: "native-aix-user", version: "1.0.0", optionalDependencies: {"native-aix": "1.0.0"}, files: {"index.js": ""}},
  // What a published third-party plugin (Backstage's) resolves `backstage:^`
  // to in the project plugin case (tests/integration/install_plugins_test.sh):
  // a package its 1.58.0 release manifest names, at the version given there.
  // A stand-in, not the published package.
  {name: "@backstage/errors", version: "1.4.1", files: {"index.js": "module.exports = 'backstage errors 1.4.1';\n"}},
  // The production closure's cases (tests/integration/production_test.sh).
  // A package with an optional peer, which a workspace's dev dependency
  // satisfies in the full install only.
  {name: "peerer", version: "1.0.0", peerDependencies: {"@fx/scoped": "*"}, peerDependenciesMeta: {"@fx/scoped": {optional: true}},
    files: {"index.js": "let s = null;\ntry { s = require('@fx/scoped'); } catch {}\nmodule.exports = 'peerer ' + s;\n"}},
  // A package with a bin, whose file the tarball has at 644, and a peer: one
  // locator that two dependents with other peers place at two locations.
  {name: "peerbin", version: "1.0.0", bin: {peerbin: "cli.js"}, peerDependencies: {right: "*"},
    files: {"index.js": "module.exports = 'peerbin ' + require('right');\n", "cli.js": "#!/usr/bin/env node\nconsole.log(require('./index.js'));\n"}},
  {name: "pb-one", version: "1.0.0", dependencies: {peerbin: "1.0.0", right: "1.0.0"}, files: {"index.js": "module.exports = require('peerbin');\n"}},
  {name: "pb-two", version: "1.0.0", dependencies: {peerbin: "1.0.0", right: "2.0.0"}, files: {"index.js": "module.exports = require('peerbin');\n"}},
  // A postinstall that would leave a file, were scripts run.
  {name: "scripted", version: "1.0.0", scripts: {postinstall: "node -e \"require('fs').writeFileSync('postinstall-ran', '')\""}, files: {"index.js": "module.exports = 'scripted';\n"}},
  // Packages whose tarballs hold a node_modules directory of their own: below
  // the package's root, as resolve's tests do, which Yarn's node-modules
  // linker keeps; and at its root, which that linker empties.
  {name: "nm-shipper", version: "1.0.0", files: {"index.js": "module.exports = require('./test/node_modules/private');\n", "test/node_modules/private/index.js": "module.exports = 'private';\n"}},
  // Names whose orders part: a directory beside a file sharing its prefix
  // and a character below `/` (lodash ships fp/ and fp.js), and U+FF61 and
  // U+1F600, which UTF-8 and UTF-16 order differently.
  {name: "shape-prefix", version: "1.0.0", files: {"index.js": "module.exports = 'prefix';\n", "fp.js": "module.exports = 'fp.js';\n", "fp/index.js": "module.exports = 'fp/';\n", "\u{FF61}.js": "module.exports = 'halfwidth';\n", "\u{1F600}.js": "module.exports = 'astral';\n"}},
  {name: "nm-root-shipper", version: "1.0.0", files: {"index.js": "module.exports = require('./node_modules/private');\n", "node_modules/private/index.js": "module.exports = 'private';\n"}},
  // A native package with an optional peer a dev dependency satisfies, so
  // that its build's inputs reach beyond a production closure.
  {name: "native-peer", version: "1.0.0", peerDependencies: {"@fx/other": "*"}, peerDependenciesMeta: {"@fx/other": {optional: true}},
    scripts: {install: "node-gyp rebuild"},
    files: {"index.js": "module.exports = require('fs').readFileSync(require('path').join(__dirname, 'build/Release/native.node'), 'utf8');\n", "binding.gyp": "{\"targets\": [{\"target_name\": \"native\", \"sources\": [\"main.c\"]}]}\n", "main.c": "int main(void) { return 0; }\n"}},
];

// A ustar archive with every entry under `prefix` (`package/`, as npm packs
// them), then the `extra` entries, written as given.
function tar(files, links, extra = [], prefix = "package/") {
  const blocks = [];
  const entry = ({name, type = "0", data = "", mode, link = ""}) => {
    const bytes = Buffer.from(data);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100);
    h.write((mode ?? (type === "5" ? 0o755 : type === "2" ? 0o777 : 0o644)).toString(8).padStart(7, "0") + "\0", 100);
    h.write("0000000\0", 108);
    h.write("0000000\0", 116);
    const sized = type === "0" || type === "7";
    h.write((sized ? bytes.length : 0).toString(8).padStart(11, "0") + "\0", 124);
    h.write("00000000000\0", 136);
    h.write("        ", 148);
    h.write(type, 156);
    h.write(link, 157, 100);
    h.write("ustar\0", 257);
    h.write("00", 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h);
    if (sized) blocks.push(bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  };
  for (const [name, content] of Object.entries(files)) entry({name: `${prefix}${name}`, data: content});
  for (const [name, target] of Object.entries(links || {})) entry({name: `${prefix}${name}`, type: "2", link: target});
  for (const e of extra) entry(e);
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks), {level: 9, mtime: 0});
}

function build(port, state) {
  const base = `http://127.0.0.1:${port}`;
  const packuments = new Map();
  const tarballs = new Map();
  const published = path.join(state, "packages.json");
  const given = fs.existsSync(published) ? JSON.parse(fs.readFileSync(published, "utf8")) : [];
  for (const p of [...PACKAGES, ...given]) {
    const manifest = {name: p.name, version: p.version, main: "index.js"};
    for (const field of ["bin", "exports", "os", "cpu", "libc", "dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta", "scripts"]) if (p[field]) manifest[field] = p[field];
    const bytes = p.file ? fs.readFileSync(path.join(state, p.file)) : tar({"package.json": JSON.stringify(manifest, null, 2) + "\n", ...p.files}, p.links, p.extra, p.prefix);
    const file = `${p.name.split("/").pop()}-${p.version}.tgz`;
    const tarballPath = `/${p.name}/-/${file}`;
    tarballs.set(tarballPath, bytes);
    tarballs.set(tarballPath.replace(/^\/@([^/]+)\//, "/@$1%2f"), bytes);
    // Yarn 4.18.0 refuses a version younger than `npmMinimalAgeGate`, a day by
    // default, and treats one with no publish time as too young.
    const doc = packuments.get(p.name) || {name: p.name, "dist-tags": {}, versions: {}, time: {created: "2020-01-01T00:00:00.000Z", modified: "2020-01-01T00:00:00.000Z"}};
    doc.time[p.version] = "2020-01-01T00:00:00.000Z";
    doc.versions[p.version] = {
      ...manifest,
      dist: {
        tarball: `${base}${tarballPath}`,
        integrity: "sha512-" + crypto.createHash("sha512").update(bytes).digest("base64"),
        shasum: crypto.createHash("sha1").update(bytes).digest("hex"),
      },
    };
    if (p.latest !== false) doc["dist-tags"].latest = p.version;
    packuments.set(p.name, doc);
  }
  return {packuments, tarballs};
}

function main() {
  const state = process.argv[2];
  fs.mkdirSync(state, {recursive: true});
  const log = (line) => fs.appendFileSync(path.join(state, "requests"), line + "\n");
  let data;
  const server = http.createServer((req, res) => {
    log(`${req.method} ${req.url}`);
    if (fs.existsSync(path.join(state, "proxy"))) {
      res.writeHead(502);
      return res.end();
    }
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    if (req.method === "GET" && p.startsWith("/static/")) {
      const root = path.join(state, "static");
      const file = path.join(root, decodeURIComponent(p.slice("/static/".length)));
      if (file.startsWith(root + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, {"content-type": "application/octet-stream"});
        return res.end(fs.readFileSync(file));
      }
    }
    const tarball = data.tarballs.get(p);
    if (tarball) {
      const authFile = path.join(state, "require-auth");
      if (fs.existsSync(authFile) && req.headers.authorization !== `Bearer ${fs.readFileSync(authFile, "utf8").trim()}`) {
        res.writeHead(401);
        return res.end();
      }
      res.writeHead(200, {"content-type": "application/octet-stream"});
      return res.end(tarball);
    }
    const name = decodeURIComponent(p.slice(1));
    const doc = data.packuments.get(name);
    if (doc) {
      res.writeHead(200, {"content-type": "application/json"});
      return res.end(JSON.stringify(doc));
    }
    res.writeHead(404);
    res.end();
  });
  // A client going through a proxy may open a tunnel with CONNECT, which Node
  // hands to this event rather than to the request handler: recorded, and
  // refused, or terminated with the test's certificate for a host served.
  let secure = null;
  server.on("connect", (req, socket, head) => {
    log(`CONNECT ${req.url}`);
    const [host, port] = req.url.split(":");
    const tls = path.join(state, "tls");
    const root = path.join(state, "hosts", host);
    const served = port === "443" && !fs.existsSync(path.join(state, "proxy")) && fs.existsSync(path.join(tls, "cert.pem")) && fs.existsSync(root) && fs.statSync(root).isDirectory();
    if (!served) {
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      return;
    }
    if (secure === null) {
      secure = https.createServer({key: fs.readFileSync(path.join(tls, "key.pem")), cert: fs.readFileSync(path.join(tls, "cert.pem"))}, (inner, res) => {
        const name = String(inner.headers.host || "").split(":")[0];
        const p = new URL(inner.url, "https://localhost").pathname;
        log(`${inner.method} https://${name}${p}`);
        const base = path.join(state, "hosts", name);
        const file = path.join(base, decodeURIComponent(p));
        if (inner.method === "GET" && file.startsWith(base + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
          res.writeHead(200, {"content-type": "application/octet-stream"});
          return res.end(fs.readFileSync(file));
        }
        res.writeHead(404);
        res.end();
      });
    }
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head && head.length > 0) socket.unshift(head);
    secure.emit("connection", socket);
  });
  server.listen(0, "127.0.0.1", () => {
    const {port} = server.address();
    data = build(port, state);
    fs.writeFileSync(path.join(state, "port"), String(port));
  });
}

main();
