"use strict";
// Extracting a tarball with tar.bzl's bsdtar, normalising it as Yarn leaves a
// package, and comparing it with the tree Yarn laid out: the code the driver
// runs to decide a package's source and the build action runs to check it.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const extract = require("../../yarn/private/install/extract.js");

const BSDTAR = process.env.BSDTAR;
const env = extract.localeEnv(process.platform);

let n = 0;
const scratch = () => fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), `extract-${n++}-`));

// A gzipped ustar archive of entries {name, type, data, mode, link, prefix},
// `raw` being bytes to write into the header last: [offset, text] each.
function tgz(entries) {
  const blocks = [];
  for (const raw of entries) {
    const e = {type: "0", ...raw};
    const data = Buffer.from(e.data ?? "");
    const h = Buffer.alloc(512);
    h.write(e.name, 0, 100);
    h.write((e.mode ?? (e.type === "5" ? 0o755 : 0o644)).toString(8).padStart(7, "0") + "\0", 100);
    h.write("0000000\0", 108);
    h.write("0000000\0", 116);
    h.write((e.type === "0" || e.type === "7" ? data.length : 0).toString(8).padStart(11, "0") + "\0", 124);
    h.write("00000000000\0", 136);
    h.write("        ", 148);
    h.write(e.type ?? "0", 156);
    h.write(e.link ?? "", 157, 100);
    h.write("ustar\0", 257);
    h.write("00", 263);
    h.write(e.prefix ?? "", 345, 155);
    for (const [at, bytes] of e.raw ?? []) h.write(bytes, at, "latin1");
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h);
    if (e.type === "0" || e.type === "7") blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const file = path.join(scratch(), "package.tgz");
  fs.writeFileSync(file, zlib.gzipSync(Buffer.concat(blocks)));
  return file;
}

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

// A tarball with its bytes changed: `change` may write to them or return others.
function altered(tarball, change, pack = zlib.gzipSync) {
  const bytes = zlib.gunzipSync(fs.readFileSync(tarball));
  const other = change(bytes);
  fs.writeFileSync(tarball, pack(Buffer.isBuffer(other) ? other : bytes));
  return tarball;
}

// A tree like the one Yarn lays out: directories 0755, files 0644.
function yarnTree(files) {
  const root = scratch();
  for (const [p, content] of Object.entries(files)) {
    if (content === null) {
      fs.mkdirSync(path.join(root, p), {recursive: true});
      continue;
    }
    fs.mkdirSync(path.dirname(path.join(root, p)), {recursive: true});
    fs.writeFileSync(path.join(root, p), content);
  }
  return root;
}

test("a tree's manifest lists every directory and file, sorted, with each file's SHA-256", () => {
  const m = extract.manifest(yarnTree({"b.js": "b", "a/x.js": "x", "empty": null}));
  assert.deepEqual(m.map(([p, k]) => [p, k]), [["a", "d"], ["a/x.js", "f"], ["b.js", "f"], ["empty", "d"]]);
  assert.match(m[1][2], /^[0-9a-f]{64}$/);
});

test("manifests differ on a changed file, a missing or extra entry, and a directory in place of a file", () => {
  const base = extract.manifest(yarnTree({"a.js": "a", "d/x.js": "x"}));
  assert.ok(extract.sameManifest(base, extract.manifest(yarnTree({"a.js": "a", "d/x.js": "x"}))));
  assert.ok(!extract.sameManifest(base, extract.manifest(yarnTree({"a.js": "A", "d/x.js": "x"}))));
  assert.ok(!extract.sameManifest(base, extract.manifest(yarnTree({"a.js": "a"}))));
  assert.ok(!extract.sameManifest(base, extract.manifest(yarnTree({"a.js": "a", "d/x.js": "x", "e.js": "e"}))));
  assert.ok(!extract.sameManifest(base, extract.manifest(yarnTree({"a.js": null, "d/x.js": "x"}))));
});

test("normalisation makes an unreadable directory and a mode-0000 file readable, before anything reads them", () => {
  const root = scratch();
  fs.mkdirSync(path.join(root, "lib"));
  fs.writeFileSync(path.join(root, "lib/x.js"), "x");
  fs.writeFileSync(path.join(root, "secret.js"), "s");
  fs.chmodSync(path.join(root, "secret.js"), 0o000);
  fs.chmodSync(path.join(root, "lib"), 0o644);
  extract.normalise(root);
  assert.deepEqual(extract.manifest(root), extract.manifest(yarnTree({"lib/x.js": "x", "secret.js": "s"})));
});

test("two entries differing only by case are found, after the top directory", () => {
  assert.deepEqual(extract.caseCollisions(["package/", "package/README", "package/readme", "package/x"]), ["README", "readme"]);
  assert.deepEqual(extract.caseCollisions(["package/README", "package/lib/README"]), []);
  // é composed and decomposed: one name to a filesystem that normalises.
  assert.deepEqual(extract.caseCollisions(["package/caf\u00e9.js", "package/cafe\u0301.js"]), ["caf\u00e9.js", "cafe\u0301.js"].sort());
});

test("a tarball that gives Yarn's tree is accepted, its scratch tree gone", () => {
  const tarball = tgz([{name: "package/", type: "5"}, {name: "package/index.js", data: "i"}, {name: "package/lib/", type: "5", mode: 0o644}, {name: "package/lib/a.js", data: "a"}]);
  const s = path.join(scratch(), "work");
  const expected = extract.manifest(yarnTree({"index.js": "i", "lib/a.js": "a"}));
  assert.equal(extract.decide({bsdtar: BSDTAR, env, tarball, expected, scratch: s}), true);
  assert.equal(fs.existsSync(s), false);
});

test("a plain tarball that gives Yarn's tree is accepted without extracting it", () => {
  const tarball = tgz([{name: "package/", type: "5"}, {name: "package/index.js", data: "i"}, {name: "package/lib/a.js", data: "a".repeat(600)}, {name: "package/empty/", type: "5"}]);
  const expected = extract.manifest(yarnTree({"index.js": "i", "lib/a.js": "a".repeat(600), "empty": null}));
  const s = path.join(scratch(), "work");
  assert.equal(extract.decide({bsdtar: "/nonexistent", env, tarball, expected, scratch: s}), true);
});

test("a name in two parts, as one over 100 bytes is written, is read whole", () => {
  const long = "d".repeat(90);
  const tarball = tgz([{prefix: `package/${long}`, name: `${long}/a.js`, data: "a"}]);
  const s = path.join(scratch(), "work");
  assert.equal(extract.decide({bsdtar: "/nonexistent", env, tarball, expected: extract.manifest(yarnTree({[`${long}/${long}/a.js`]: "a"})), scratch: s}), true);
});

// What reading a tarball without extracting it may not settle: each would, or
// might, come out of bsdtar as something else than its headers say.
test("a tarball that is not plain is left for bsdtar to extract", () => {
  // A bsdtar that only says it was run, for whether `decide` came to it.
  const dir = scratch();
  const ran = path.join(dir, "ran");
  const bsdtar = path.join(dir, "bsdtar");
  fs.writeFileSync(bsdtar, `#!/bin/sh\necho "$1" >>'${ran}'\nexit 1\n`, {mode: 0o755});
  const a = {name: "package/a.js", data: "a"};
  for (const [what, tarball, files = {"a.js": "a"}] of [
    ["other contents", tgz([{name: "package/a.js", data: "b"}])],
    ["a file more", tgz([a, {name: "package/b.js", data: "b"}])],
    ["a file less", tgz([a]), {"a.js": "a", "b.js": "b"}],
    ["a hard link", tgz([a, {name: "package/b.js", type: "1", link: "package/a.js"}])],
    ["a symbolic link", tgz([a, {name: "package/b.js", type: "2", link: "a.js"}])],
    ["a contiguous file", tgz([a, {name: "package/b.js", type: "7", data: "b"}]), {"a.js": "a", "b.js": "b"}],
    ["a pax header", tgz([{name: "pax", type: "x"}, a])],
    ["a ./ prefix", tgz([{name: "./package/a.js", data: "a"}]), {"package/a.js": "a"}],
    ["a . part", tgz([{name: "package/./a.js", data: "a"}])],
    ["an empty part", tgz([{name: "package//a.js", data: "a"}])],
    ["a name with a backslash", tgz([{name: "package/lib\\a.js", data: "a"}]), {"lib\\a.js": "a"}],
    ["an absolute path", tgz([{name: "/package/a.js", data: "a"}]), {"package/a.js": "a"}],
    ["a .. entry", tgz([{name: "package/lib/../a.js", data: "a"}]), {"lib/../a.js": "a"}],
    ["a file outside the top directory", tgz([a, {name: "b.js", data: "b"}])],
    ["a name twice", tgz([a, a])],
    ["a file where a directory is", tgz([a, {name: "package/a.js/b", data: "b"}])],
    ["macOS metadata, which bsdtar takes for the next file's on macOS", tgz([{name: "package/._a.js", data: "m"}, a]), {"._a.js": "m", "a.js": "a"}],
    ["names differing only by case", tgz([{name: "package/lib/README", data: "r"}, {name: "package/lib/readme", data: "r"}]), null],
    ["directories differing only by case, that only files name", tgz([{name: "package/Lib/a", data: "a"}, {name: "package/lib/b", data: "b"}]), "directories"],
    ["a name that is not ASCII", tgz([{name: "package/\u00e9.js", data: "e"}]), {"\u00e9.js": "e"}],
    ["a name bsdtar takes a drive letter from", tgz([{name: "package/c:foo.js", data: "a"}]), {"c:foo.js": "a"}],
    ["a directory named as a drive", tgz([{name: "package/c:/x.js", data: "a"}]), {"c:/x.js": "a"}],
    ["a user that is not a number", tgz([{...a, raw: [[108, "garbage"]]}])],
    ["a group that is not a number", tgz([{...a, raw: [[116, "garbage"]]}])],
    ["a device that is not a number", tgz([{...a, raw: [[329, "garbage"]]}])],
    ["a device's second number that is not one", tgz([{...a, raw: [[337, "garbage"]]}])],
    ["a file its group may execute and its owner may not", tgz([{...a, mode: 0o654}])],
    ["a file others may execute and its owner may not", tgz([{...a, mode: 0o645}])],
    ["a negative time", tgz([{...a, raw: [[136, "-1\0"]]}])],
    ["a mode after a line break", tgz([{...a, raw: [[100, "\n000644\0"]]}])],
    ["a size after a line break", tgz([a, {name: "package/b.js", data: "abcd", raw: [[124, "\n0000000004\0"]]}]), {"a.js": "a", "b.js": "abcd"}],
    ["a GNU header, which may give another size", tgz([{name: "package/a.js", data: "abcd", raw: [[257, "ustar  \0"], [483, "00000000002\0"]]}]), {"a.js": "abcd"}],
    ["a prefix under a magic Yarn and bsdtar read differently", tgz([{name: "package/b.js", data: "b", prefix: "p/lib", raw: [[257, "ustar 00"]]}]), {"b.js": "b"}],
    // Skipped as the directory's data, `b.js` would go unseen.
    ["a directory with a size", tgz([{name: "package/lib/", type: "5", raw: [[124, "00000001000\0"]]}, {name: "package/b.js", data: ""}, a]), {"a.js": "a", "lib": null}],
    ["a directory where a file is", tgz([a, {name: "package/a.js/", type: "5"}])],
    ["a file cut short", altered(tgz([{name: "package/a.js", data: "a".repeat(5000)}]), (b) => b.subarray(0, 2048)), {"a.js": "a".repeat(5000)}],
    ["a header whose checksum is wrong", altered(tgz([a]), (b) => b.write("7", 100))],
    ["data after its end", altered(tgz([a]), (b) => Buffer.concat([b, Buffer.from("x")]))],
    ["no end", altered(tgz([a]), (b) => b.subarray(0, 1024))],
    ["more than is read from memory", altered(tgz([a]), (b) => Buffer.concat([b, Buffer.alloc(1 << 28)]))],
    ["no gzip", altered(tgz([a]), (b) => b, (b) => b)],
  ]) {
    const expected = files === "directories" ? [["Lib", "d", ""], ["Lib/a", "f", sha("a")], ["lib", "d", ""], ["lib/b", "f", sha("b")]] : files === null ? [["lib", "d", ""], ["lib/README", "f", sha("r")], ["lib/readme", "f", sha("r")]] : extract.manifest(yarnTree(files));
    assert.equal(extract.plainlyGives(tarball, expected), false, what);
    fs.rmSync(ran, {force: true});
    assert.equal(extract.decide({bsdtar, env, tarball, expected, scratch: path.join(dir, "work")}), false, what);
    assert.equal(fs.existsSync(ran), true, `bsdtar was not asked about ${what}`);
  }
});

for (const [what, entries, files] of [
  ["a hard link", [{name: "package/a.js", data: "a"}, {name: "package/b.js", type: "1", link: "package/a.js"}], {"a.js": "a"}],
  ["a FIFO", [{name: "package/a.js", data: "a"}, {name: "package/fifo", type: "6"}], {"a.js": "a"}],
  ["a ./package/ prefix", [{name: "./package/a.js", data: "a"}], {"a.js": "a"}],
  ["a .. entry", [{name: "package/a.js", data: "a"}, {name: "package/../evil.js", data: "e"}], {"a.js": "a"}],
  ["entries differing only by case", [{name: "package/README", data: "r"}, {name: "package/readme", data: "r"}], {"README": "r"}],
]) {
  test(`a tarball with ${what} is not accepted, and its scratch tree is gone`, () => {
    const s = path.join(scratch(), "work");
    assert.equal(extract.decide({bsdtar: BSDTAR, env, tarball: tgz(entries), expected: extract.manifest(yarnTree(files)), scratch: s}), false);
    assert.equal(fs.existsSync(s), false);
  });
}

test("the build action's check fails, naming the package, when the manifest is not the tarball's", () => {
  const tarball = tgz([{name: "package/index.js", data: "i"}]);
  const dir = scratch();
  const good = path.join(dir, "good.json");
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(good, JSON.stringify(extract.manifest(yarnTree({"index.js": "i"}))));
  fs.writeFileSync(bad, JSON.stringify(extract.manifest(yarnTree({"index.js": "changed"}))));
  const run = (manifest, out) => cp.spawnSync(process.execPath, [require.resolve("../../yarn/private/install/extract.js"), "check", BSDTAR, tarball, manifest, out, "left@npm:1.0.0"], {encoding: "utf8", env: {...process.env, ...env}});
  const ok = run(good, path.join(dir, "out-good"));
  assert.equal(ok.status, 0, ok.stderr);
  const refused = run(bad, path.join(dir, "out-bad"));
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /left@npm:1\.0\.0/);
});
