"use strict";
// unpack.js: a package made from its tarball by Yarn's own converter, held to
// the lockfile's checksum, and written from the bytes that were checked. The
// comparison with what the pinned Yarn itself installs is unpack_yarn_test.js.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const {tar} = require("./tarballs.js");
const {Converter, checkComplete, collision, levelOf, packageFiles, readZip, unpack: unpackFile} = require("../../yarn/private/install/unpack.js");

const WORKER = process.env.ZIP_WORKER;
const PROGRAM = path.join(__dirname, "../../yarn/private/install/unpack.js");
let n = 0;
const scratch = () => fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), `unpack-${n++}-`));
const save = (data) => {
  const file = path.join(scratch(), "p.tgz");
  fs.writeFileSync(file, data);
  return file;
};
const unpack = async ({tarball, ...rest}) => unpackFile({tarball: save(tarball), ...rest});
const MANIFEST = {name: "package/package.json", data: "{}"};
const tgz = (entries) => zlib.gzipSync(tar(entries));
const sum = (zip, key = "10c0") => `${key}/${crypto.createHash("sha512").update(zip).digest("hex")}`;

async function convert(tarball, options = {}) {
  const converter = new Converter(WORKER, options);
  try {
    return await converter.convert(tarball, {ident: "p", level: 0, ...options});
  } finally {
    await converter.close();
  }
}

const tree = (root) => fs.readdirSync(root, {recursive: true}).sort().map((f) => {
  const st = fs.statSync(path.join(root, f));
  return st.isDirectory() ? `${f}/` : `${f} ${(st.mode & 0o777).toString(8)} ${fs.readFileSync(path.join(root, f), "latin1")}`;
});

const PLAIN = tgz([MANIFEST, {name: "package/bin/run", mode: 0o755, data: "#!"}, {name: "package/empty/", type: "5"}, {name: "package/lib/é.js", data: "x"}]);
const PLAIN_TREE = ["bin/", "bin/run 755 #!", "empty/", "lib/", "lib/é.js 644 x", "package.json 644 {}"];

for (const [key, level] of [["10c0", 0], ["10c7", 7], ["10", "mixed"]]) {
  test(`a package is written from the zip its checksum ${key}/ names`, async () => {
    assert.equal(levelOf(`${key}/${"0".repeat(128)}`), level);
    const checksum = sum(await convert(PLAIN, {level}), key);
    const out = path.join(scratch(), "out");
    await unpack({worker: WORKER, tarball: PLAIN, locator: "p@npm:1.0.0", checksum, out});
    assert.deepEqual(tree(out), PLAIN_TREE);
  });
}

test("a checksum of no known form is refused", () => {
  const hash = "0".repeat(128);
  for (const bad of [hash, `9c0/${hash}`, `10c0/${hash.slice(1)}`, `10cx/${hash}`, `10c0/${hash}\n`]) assert.throws(() => levelOf(bad), /checksum/, bad);
});

test("a package that does not match its checksum writes nothing and names both", async () => {
  const out = path.join(scratch(), "out");
  const actual = sum(await convert(PLAIN));
  const wrong = `10c0/${"0".repeat(128)}`;
  await assert.rejects(unpack({worker: WORKER, tarball: PLAIN, locator: "p@npm:1.0.0", checksum: wrong, out}), (e) => e.message.includes("p@npm:1.0.0") && e.message.includes(wrong) && e.message.includes(actual));
  assert.equal(fs.existsSync(out), false);
});

test("an empty tarball is refused at once, whatever its checksum", async () => {
  await assert.rejects(unpack({worker: WORKER, tarball: Buffer.alloc(0), locator: "p@npm:1.0.0", checksum: `10c0/${"0".repeat(128)}`, out: path.join(scratch(), "out"), limit: 5000}), /p@npm:1\.0\.0: the tarball is empty/);
});

test("a package without a checksum is written from Yarn's zip", async () => {
  const out = path.join(scratch(), "out");
  await unpack({worker: WORKER, tarball: PLAIN, locator: "p@npm:1.0.0", checksum: null, out});
  assert.deepEqual(tree(out), PLAIN_TREE);
});

const raw = tar([MANIFEST, {name: "package/a", data: "a".repeat(5000)}]);
const zipped = zlib.gzipSync(raw);
const wrongTrailer = (at) => {
  const b = Buffer.from(zipped);
  b[b.length + at] ^= 1;
  return b;
};
const NOT_PACKAGES = {
  "random bytes": crypto.randomBytes(3000),
  "a web page": Buffer.from("<html><body>404</body></html>"),
  "an empty file": Buffer.alloc(0),
  "an archive of nothing": zlib.gzipSync(Buffer.alloc(0)),
  "an archive with no entry": zlib.gzipSync(Buffer.alloc(1024)),
  "a cut gzip stream": zipped.subarray(0, zipped.length - 9),
  "a wrong CRC": wrongTrailer(-8),
  "a wrong length": wrongTrailer(-4),
  "a tar cut inside a file": zlib.gzipSync(raw.subarray(0, 512 * 4)),
  "a tar cut between entries": zlib.gzipSync(raw.subarray(0, 1024)),
  "a tar with one end block": zlib.gzipSync(raw.subarray(0, raw.length - 512)),
  "a tar cut inside a file of zeros": zlib.gzipSync(tar([MANIFEST, {name: "package/z", data: Buffer.alloc(9000)}]).subarray(0, 512 * 8)),
  // The directory's header gives a size, and Yarn's reader takes it to have no
  // data. Skipping that much would lose the place, and find an end in the zeros.
  "a tar cut inside a file of zeros after a directory with a size": zlib.gzipSync(tar([MANIFEST, {name: "package/d/", type: "5", size: 1024}, {name: "package/z", data: Buffer.alloc(9000)}]).subarray(0, 512 * 10)),
  "a size that is no number": tgz([MANIFEST, {name: "package/b", pax: {size: "many"}, data: "b"}]),
  "no package.json": tgz([{name: "package/a", data: "a"}]),
};
for (const [what, tarball] of Object.entries(NOT_PACKAGES)) {
  test(`a package without a checksum is refused for ${what}`, async () => {
    const out = path.join(scratch(), "out");
    await assert.rejects(unpack({worker: WORKER, tarball, locator: "p@npm:1.0.0", checksum: null, out, limit: 20000}), /p@npm:1\.0\.0/);
    assert.equal(fs.existsSync(out), false);
  });
}

const WHOLE = {
  "sizes in binary and in a PAX header": tgz([MANIFEST, {name: "package/b", data: "b".repeat(700), base256: true}, {name: "package/c", data: "c".repeat(700), pax: {size: "700"}, size: 0}]),
  "a directory with a size and no data": tgz([MANIFEST, {name: "package/d/", type: "5", size: 4096}, {name: "package/e/", size: 4096}, {name: "package/a", data: "a"}]),
  "a PAX record of another length than it says": tgz([MANIFEST, {name: "P", type: "x", data: "99 comment=x\n\n\0\0"}, {name: "package/a", data: "a"}]),
  "a block that is no header": zlib.gzipSync(Buffer.concat([Buffer.alloc(512, 65), raw])),
  "no gzip": raw,
};
for (const [what, tarball] of Object.entries(WHOLE)) test(`a whole tarball is not refused for ${what}`, () => checkComplete(tarball));

test("a worker that never answers, ends or fails is reported", async () => {
  const dir = scratch();
  const worker = (name, program) => {
    fs.writeFileSync(path.join(dir, name), `module.exports = {getContent: () => ${JSON.stringify(program)}};`);
    return path.join(dir, name);
  };
  const run = (w) => unpack({worker: w, tarball: PLAIN, locator: "p@npm:1.0.0", checksum: null, out: path.join(dir, "out"), limit: 300});
  await assert.rejects(run(worker("hangs.js", 'require("worker_threads").parentPort.on("message", () => {})')), /p@npm:1\.0\.0.*no answer/);
  await assert.rejects(run(worker("ends.js", 'require("worker_threads").parentPort.on("message", () => process.exit(0))')), /p@npm:1\.0\.0.*ended/);
  await assert.rejects(run(worker("throws.js", 'require("worker_threads").parentPort.on("message", () => { throw new Error("broken") })')), /p@npm:1\.0\.0.*broken/);
});

test("a worker or a tarball that is not there is reported for the package", async () => {
  const out = path.join(scratch(), "out");
  const options = {worker: WORKER, tarball: save(PLAIN), locator: "p@npm:1.0.0", checksum: null, out};
  await assert.rejects(unpackFile({...options, worker: "/nope.js"}), /^Error: p@npm:1\.0\.0: .*nope\.js/);
  await assert.rejects(unpackFile({...options, tarball: "/nope.tgz"}), /^Error: p@npm:1\.0\.0: .*nope\.tgz/);
});

test("a worker that ends between two packages is replaced, and one package is made at a time", async () => {
  const file = path.join(scratch(), "ends.js");
  const program = `${require(WORKER).getContent()};worker_threads.parentPort.on("message", () => setTimeout(() => { throw new Error("late"); }, 200));`;
  fs.writeFileSync(file, `module.exports = {getContent: () => ${JSON.stringify(program)}};`);
  const converter = new Converter(file, {limit: 5000});
  try {
    const first = converter.convert(PLAIN, {ident: "p", level: 0});
    await assert.rejects(converter.convert(PLAIN, {ident: "p", level: 0}), /busy/);
    const zip = await first;
    const {worker} = converter;
    await new Promise((resolve) => worker.once("exit", resolve));
    assert.equal(converter.worker, null);
    assert.ok((await converter.convert(PLAIN, {ident: "p", level: 0})).equals(zip));
  } finally {
    await converter.close();
  }
});

test("names that a file system may take for one collide", () => {
  for (const [a, b] of [["A", "a"], ["é", "e\u0301"], ["σ", "ς"], ["ΑΣ", "ας"], ["ß", "ss"], ["ſ", "s"], ["ﬁ", "fi"]]) assert.deepEqual(collision(["x", a, b]), [a, b], `${a} ${b}`);
  assert.equal(collision(["a", "b", "ab", "a/b"]), null);
});

test("the package comes from the bytes that were checked, whatever happens to the file after", async () => {
  const converter = new Converter(WORKER);
  let zip;
  try {
    zip = await converter.convert(PLAIN, {ident: "p", level: 0});
    assert.deepEqual(fs.readdirSync(converter.directory), []);
  } finally {
    await converter.close();
  }
  assert.equal(fs.existsSync(converter.directory), false);
  assert.equal(packageFiles(readZip(zip), "p").length, 6);
});

test("links, colliding names and what is outside the package are refused", async () => {
  const refuse = async (entries, pattern) => {
    const zip = await convert(tgz([MANIFEST, ...entries]));
    assert.throws(() => packageFiles(readZip(zip), "p"), pattern);
  };
  await refuse([{name: "package/l", type: "2", link: "package.json"}], /l is a link/);
  await refuse([{name: "package/README", data: "1"}, {name: "package/readme", data: "2"}], /README and readme.*yarn patch/);
  await refuse([{name: "package/Foo/a", data: "1"}, {name: "package/foo/b", data: "2"}], /Foo and foo.*yarn patch/);
  await refuse([{name: "package/\u00e9", data: "1"}, {name: "package/e\u0301", data: "2"}], /yarn patch/);
  const zip = await convert(PLAIN);
  assert.throws(() => packageFiles(readZip(zip), "other"), /outside/);
  const entry = (name) => ({name, mode: 0o100644, data: Buffer.alloc(0)});
  for (const name of ["node_modules/p/../q", "node_modules/p//q", "/etc/x", "node_modules/p/./q", "node_modules/another/file.js"]) assert.throws(() => packageFiles([entry(name), entry("node_modules/p/package.json")], "p"), /outside/, name);
  // Yarn's converter writes no such entry, so these are made here: a device, a
  // pipe, one of no kind, and a name and mode that say different things.
  for (const [name, mode] of [["dev", 0o020644], ["pipe", 0o010644], ["none", 0o644], ["file/", 0o100644], ["dir", 0o040755]]) {
    assert.throws(() => packageFiles([{...entry(`node_modules/p/${name}`), mode}, entry("node_modules/p/package.json")], "p"), /is neither a file nor a directory/, name);
  }
});

test("a name that is a path on Windows is refused there, and nothing is written", async () => {
  for (const name of ["a\\..\\..\\x.js", "x.js:stream"]) {
    const tarball = tgz([MANIFEST, {name: `package/${name}`, data: "x"}]);
    const at = (platform) => ({worker: WORKER, tarball, locator: "p@npm:1.0.0", checksum: null, out: path.join(scratch(), "out"), cached: path.join(scratch(), "p.zip"), platform});
    const windows = at("win32");
    await assert.rejects(unpack(windows), /cannot be a file's name on Windows/, name);
    assert.ok(!fs.existsSync(windows.out) && !fs.existsSync(windows.cached), name);
    // Its file in Yarn's cache holds the name as any zip does.
    await unpack({...windows, out: undefined});
    assert.ok(fs.existsSync(windows.cached), name);
    const linux = at("linux");
    await unpack(linux);
    assert.ok(fs.existsSync(path.join(linux.out, name)) && fs.existsSync(linux.cached), name);
  }
});

test("a zip that does not account for every entry is refused", async () => {
  const zip = await convert(PLAIN);
  const change = (f) => { const b = Buffer.from(zip); f(b, b.length - 22); return b; };
  assert.throws(() => readZip(change((b, e) => b.writeUInt16LE(b.readUInt16LE(e + 10) - 1, e + 10))), /entries/);
  assert.throws(() => readZip(change((b, e) => b.writeUInt16LE(b.readUInt16LE(e + 10) + 1, e + 10))), /zip/);
  assert.throws(() => readZip(change((b, e) => b.writeUInt32LE(b.readUInt32LE(e + 12) - 1, e + 12))), /zip/);
  const at = zip.indexOf("#!");
  assert.throws(() => readZip(change((b) => { b[at] ^= 1; })), /CRC/);
  assert.throws(() => readZip(zip.subarray(1)), /zip/);
  assert.throws(() => readZip(Buffer.alloc(10)), /zip/);
});

// With `node_modules/`, `node_modules/p/` and package.json, `extra` files make
// the count: 65,535 is the one the format also uses to say "see elsewhere".
for (const total of [65534, 65535, 65536, 70000]) {
  test(`every one of ${total} entries is read`, {timeout: 120000}, async () => {
    const entries = [MANIFEST];
    for (let i = 0; i < total - 3; i++) entries.push({name: `package/${i}`, data: ""});
    assert.equal(readZip(await convert(tgz(entries))).length, total);
  });
}

test("a converter goes on after a package it refused", async () => {
  const converter = new Converter(WORKER);
  try {
    await assert.rejects(converter.convert(Buffer.from("no gzip"), {ident: "p", level: 0}).then(readZip).then((entries) => packageFiles(entries, "p")));
    await assert.rejects(converter.convert(zipped.subarray(0, 60), {ident: "p", level: 0}));
    assert.ok((await converter.convert(PLAIN, {ident: "p", level: 0})).equals(await convert(PLAIN)));
  } finally {
    await converter.close();
  }
});

test("the program takes its arguments from a file", async () => {
  const dir = scratch();
  fs.writeFileSync(path.join(dir, "p.tgz"), PLAIN);
  const run = (checksum, out, what = (o) => ["--directory", path.join(dir, o)]) => {
    fs.writeFileSync(path.join(dir, "args"), [WORKER, path.join(dir, "p.tgz"), "p@npm:1.0.0", checksum, ...what(out)].join("\n") + "\n");
    return cp.spawnSync(process.execPath, [PROGRAM, `@${path.join(dir, "args")}`], {encoding: "utf8"});
  };
  assert.equal(run(sum(await convert(PLAIN)), "ok").status, 0);
  assert.deepEqual(tree(path.join(dir, "ok")), PLAIN_TREE);
  assert.equal(run("none", "unchecked").status, 0);
  const bad = run(`10c0/${"0".repeat(128)}`, "bad");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^rules_yarn: p@npm:1\.0\.0: /);
  // Neither an empty nor a missing checksum stands for having none.
  assert.equal(run("", "empty").status, 1);

  // The file of Yarn's cache, by itself or with the directory.
  const zip = await convert(PLAIN);
  const cached = (o) => ["--zip", path.join(dir, `${o}.zip`)];
  assert.equal(run(sum(zip), "alone", cached).status, 0);
  assert.ok(fs.readFileSync(path.join(dir, "alone.zip")).equals(zip));
  assert.ok(!fs.existsSync(path.join(dir, "alone")));
  assert.equal(run(sum(zip), "both", (o) => ["--directory", path.join(dir, o), ...cached(o)]).status, 0);
  assert.ok(fs.readFileSync(path.join(dir, "both.zip")).equals(zip));
  assert.deepEqual(tree(path.join(dir, "both")), PLAIN_TREE);
  // One that does not match writes neither.
  assert.equal(run(`10c0/${"0".repeat(128)}`, "wrong", (o) => ["--directory", path.join(dir, o), ...cached(o)]).status, 1);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith("wrong")), []);
  for (const outputs of [[], ["--zip"], ["--what", "x"], [...cached("a"), ...cached("b")]]) assert.equal(run(sum(zip), "", () => outputs).status, 1, outputs.join(" "));
});
