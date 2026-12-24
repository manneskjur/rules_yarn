"use strict";
// checkComplete of unpack.js against Yarn's own tar reader: over many archives,
// whole, cut and with odd or damaged headers, it accepts exactly those in which
// Yarn's reader comes to the end. The archives are the same each run.

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const {record, refit, tar} = require("./tarballs.js");
const {checkComplete} = require("../../yarn/private/install/unpack.js");

// `tar` is the name the worker's program gives node-tar. This only reads it: the
// program expects a worker's port, and gets one that does nothing.
const program = require(process.env.ZIP_WORKER).getContent();
const yarnTar = new Function("require", `${program};return tar;`)((name) => (name === "worker_threads" ? {parentPort: {on() {}}} : require(name)));

// Whether Yarn's reader came to the archive's end.
function yarnReads(archive) {
  return new Promise((resolve) => {
    let end = false;
    const parser = new yarnTar.Parse();
    parser.on("eof", () => { end = true; });
    parser.on("error", () => resolve(false));
    parser.on("entry", (entry) => entry.resume());
    parser.on("close", () => resolve(end));
    parser.end(archive);
  });
}

function generator(seed) {
  const below = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor(seed / 65536) % n;
  };
  const pick = (from) => from[below(from.length)];

  // Sizes that are negative or no number are left out: checkComplete refuses
  // them, and Yarn's reader goes on in ways that depend on what follows.
  const SIZES = ["5 x", "", "  12", "9x", "0", "0000001750 ", "7\0junk", "\x80\0\0\0\0\0\0\0\0\0\x02\0", "\x81abc", "\x80\0\x01\0\0\0\0\0\0\0\x02\0"];
  const FIELDS = [[100, 8], [116, 8], [136, 12], [329, 8], [337, 8], [476, 12], [488, 12], [156, 1], [475, 1], [345, 3], [345, 3]];
  const RECORDS = [["size", "600"], ["size", "0"], ["size", ""], ["size", "9000"], ["path", "package/x/"], ["path", "package/y"], ["path", "123"], ["path", ""], ["linkpath", "foo"], ["comment", "é"], ["mtime", "1.5"]];
  // Across the reader's pieces of 16 KB: most of it one character of two bytes.
  const LONG = ["é".repeat(5000), `a${"é".repeat(5000)}`];

  function entry(options) {
    const blocks = Buffer.from(tar([options]).subarray(0, -1024));
    if (below(6) === 0) {
      blocks.fill(0, 124, 136);
      blocks.write(pick(SIZES), 124, "latin1");
      refit(blocks);
    }
    if (below(12) === 0) {
      const [at, length] = pick(FIELDS);
      for (let i = 0; i < length; i++) blocks[at + i] = pick([0, 48, 55, 128, 255, 32, 65, 10]);
      if (below(8)) refit(blocks);
    }
    if (below(40) === 0) blocks[pick([...Array(124).keys(), 150, 200, 400])] ^= 1 << below(8);
    return blocks;
  }
  const pax = () => Array.from({length: 1 + below(3)}, () => {
    const text = record(...pick(RECORDS));
    return below(7) ? text : text.replace(/^\d+/, (length) => Number(length) + pick([-1, 1, 20]));
  }).join("") + pick(["", "", "", "\0\0", "\n"]);
  const data = () => pick([Buffer.alloc(0), Buffer.alloc(pick([100, 512, 600, 1500, 3000])), Buffer.from("x".repeat(below(1200)))]);
  const KINDS = [
    ...Array(4).fill(() => entry({name: "package/f", data: data()})),
    () => entry({name: pick(["package/d/", "package/d"]), type: pick(["5", "0", "\0"]), data: below(2) ? data() : "", size: pick([0, 512, 1024, 4096])}),
    () => entry({name: "package/l", type: pick(["1", "2", "0", "7", "S", "D", "3"]), link: pick(["", "a"]), data: below(3) ? "" : data()}),
    () => entry({name: pick(["P", "Q"]), type: pick(["x", "g", "L"]), data: below(2) ? record("path", `${pick(LONG)}${pick(["", "/"])}`) : `${pick(LONG)}${pick(["", "/"])}\0`}),
    ...Array(3).fill(() => entry({name: "P", type: pick(["x", "x", "x", "X", "g"]), data: pax()})),
    () => entry({name: "L", type: pick(["L", "K", "N"]), data: pick(["package/long\0", "package/dir/\0", "", "\0", "package/b", "12"])}),
    () => Buffer.alloc(512 * pick([1, 1, 1, 2])),
    () => entry({name: pick(["", "package/z"]), data: Buffer.alloc(2000)}),
  ];
  return () => {
    const archive = Buffer.concat([...Array.from({length: 1 + below(6)}, () => pick(KINDS)()), Buffer.alloc(pick([1024, 1024, 1024, 0, 512, 2048]))]);
    if (below(3)) return archive;
    return archive.subarray(0, below(2) ? 512 * below(archive.length / 512) : below(archive.length));
  };
}

// Rare ones the archives below may not hold, each with what Yarn's reader makes
// of it.
test("headers Yarn's reader takes in an unexpected way are taken the same", async () => {
  const cut = (...entries) => Buffer.concat([...entries.slice(0, -1).map((e) => tar([e]).subarray(0, -1024)), tar([entries.at(-1)]).subarray(0, 512 + 2048)]);
  const damaged = (archive, at, value) => {
    archive.fill(0, at, at + 8);
    archive.write(value, at, "latin1");
    refit(archive);
    return archive;
  };
  const zeros = {name: "package/f", data: Buffer.alloc(9000)};
  const cases = {
    // A name to it, since what a NUL starts ends with the line.
    "a newline after the NUL in the rest of a name": [damaged(cut({...zeros, name: ""}), 345, "\0\nA"), false],
    // No number to it, so 0.
    "a newline after the NUL in a size": [damaged(tar([{name: "package/f", data: ""}]), 124, "\0 7\n5"), true],
    // No record to it, since half a character ends its first 16 KB: the path
    // does not make a directory of the file.
    "a PAX path across its pieces of a gzip stream": [zlib.gzipSync(cut({name: "P", type: "x", data: record("path", `${"é".repeat(10000)}/`)}, zeros)), false],
    "the same outside of one": [cut({name: "P", type: "x", data: record("path", `${"é".repeat(10000)}/`)}, zeros), true],
  };
  for (const [name, [archive, whole]] of Object.entries(cases)) {
    assert.equal(await yarnReads(archive), whole, `${name}: Yarn's reader`);
    if (whole) assert.doesNotThrow(() => checkComplete(archive), name);
    else assert.throws(() => checkComplete(archive), /cut short/, name);
  }
});

test("the check for a whole tarball agrees with Yarn's reader", async () => {
  const next = generator(1);
  const counts = {accepted: 0, refused: 0};
  for (let i = 0; i < 30000; i++) {
    const plain = next();
    if (plain.length < 2) continue;
    const archive = i % 2 === 0 ? zlib.gzipSync(plain) : plain;
    let why = null;
    try {
      checkComplete(archive);
    } catch (e) {
      why = e.message;
    }
    const reads = await yarnReads(archive);
    assert.equal(why === null, reads, `archive ${i}: Yarn's reader ${reads ? "reads it" : "does not"}, and checkComplete says ${why ?? "it is whole"}`);
    counts[reads ? "accepted" : "refused"]++;
  }
  // Both kinds are there in number.
  assert.ok(counts.accepted > 5000 && counts.refused > 5000, JSON.stringify(counts));
});
