"use strict";
// Makes an installed package from its tarball: its store directory, the file
// Yarn's cache would hold of it, which an archive of a project's dependencies
// takes, or both in one action.
//
// The checksum yarn.lock records for a package is not the tarball's: it is the
// SHA-512 of the zip Yarn makes from it, after the key of the cache that zip
// belongs in (Cache.ts, `getCacheKey` and `validateFile`, Yarn 4.18.0). Yarn
// makes it in a worker thread, whose whole program is one file of the npm
// package `@yarnpkg/core`, `lib/worker-zip/index.js`, and needs only Node.js
// (tgzUtils.ts, `convertToZip`). This runs that program as Yarn does, with no
// other part of Yarn, so the zip is Yarn's own; versions.bzl pins the file
// with the Yarn it belongs to.
//
// Then the package is written from the very bytes that were hashed. What the
// worker answers is not taken for more than it says: it reports success for a
// tarball it cannot read, with a zip that holds nothing.
//
//   node unpack.js @<file>
//
// where the file gives, a line each: the worker's file, the tarball, the
// package's locator, its checksum or `none`, and then `--directory` and the
// directory to write, `--zip` and the cache file to write, or both.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const {Worker} = require("node:worker_threads");

// How long the worker may take over one package, in milliseconds: Bazel puts
// no limit on a build action.
const LIMIT = 10 * 60 * 1000;

const BLOCK = 512;

// The size over which Yarn's reader skips a PAX or GNU header unread.
const META_LIMIT = 1024 * 1024;

// The compression level the zip of a checksum was made at, from its cache key:
// the cache's version, then `c` and the level, or nothing for `mixed`.
function levelOf(checksum) {
  const match = /^10(?:c([0-9]))?\/[0-9a-f]{128}$/.exec(checksum);
  if (match === null || checksum.endsWith("\n")) throw new Error(`${JSON.stringify(checksum)} is no checksum of the pinned Yarn's cache`);
  return match[1] === undefined ? "mixed" : Number(match[1]);
}

const checksumOf = (zip, key) => `${key}/${crypto.createHash("sha512").update(zip).digest("hex")}`;

// The size of the pieces in which Yarn's reader gets a gzip stream's data.
const CHUNK = 16 * 1024;

// Both as that reader has them: what a NUL starts goes up to a line's end in a
// name, and in a number only where that is the field's.
const upToNul = (value) => value.replace(/\0.*/, "");
const text = (block, at, length) => upToNul(block.toString("utf8", at, at + length));

// A number of a tar header: in octal, up to what is no digit, or in binary where
// the first byte says so. Null when there is none, NaN when it is not one Yarn's
// reader takes.
function number(block, at, length) {
  const field = block.subarray(at, at + length);
  if (field[0] & 0x80) {
    const bits = BigInt(`0x${field.toString("hex")}`);
    const value = Number(field[0] === 0xff ? BigInt.asIntN(8 * length, bits) : BigInt.asUintN(8 * length - 8, bits));
    return (field[0] === 0x80 || field[0] === 0xff) && Number.isSafeInteger(value) ? value : NaN;
  }
  const value = parseInt(field.toString("utf8").replace(/\0.*$/, "").trim(), 8);
  return Number.isNaN(value) ? null : value;
}

// The size and path in the records of a PAX header, `<length> <key>=<value>\n`,
// with those of the headers before it. A record of another length than it says
// is none, and one that is empty or 0 says nothing.
function paxOf(records, before) {
  const pax = {...before};
  for (const line of records.replace(/\n$/, "").split("\n")) {
    const length = parseInt(line, 10);
    if (length !== Buffer.byteLength(line) + 1) continue;
    const [key, ...rest] = line.slice(`${length} `.length).split("=");
    const value = rest.join("=");
    if (key === "size" || key === "path") pax[key] = /^[0-9]+$/.test(value) ? Number(value) : value;
  }
  return Object.fromEntries(Object.entries(pax).filter(([, value]) => value));
}

// The header in a block, as Yarn's reader (node-tar's `Header`) understands it.
// - next, all: what PAX and GNU headers said of this entry, and of every one
// Null when that reader cannot decode it.
function headerOf(block, next, all) {
  const name = next.path ?? text(block, 0, 100);
  const ustar = block.toString("latin1", 257, 265) === "ustar\x0000";
  const fields = [[100, 8], [108, 8], [116, 8], [124, 12], [136, 12], [148, 12]];
  if (ustar) fields.push([329, 8], [337, 8], ...(block[475] === 0 ? [[476, 12], [488, 12]] : []));
  let type = text(block, 156, 1) || "0";
  // A path of digits only is a number to that reader, and it cannot look for a
  // `/` at the end of one.
  if ((type === "0" && typeof name !== "string") || fields.some(([at, length]) => Number.isNaN(number(block, at, length)))) return null;
  let sum = 8 * 0x20;
  for (let i = 0; i < BLOCK; i++) if (i < 148 || i >= 156) sum += block[i];
  const recorded = number(block, 148, 12);
  if (type === "0" && name.endsWith("/")) type = "5";
  const isLink = type === "1" || type === "2";
  const hasLink = text(block, 157, 100) !== "";
  // The rest of a long name may be in a field of its own.
  const hasName = name !== "" || (ustar && (block[475] !== 0 || text(block, 345, 130) !== ""));
  return {
    type,
    empty: recorded === null && sum === 8 * 0x20,
    // It passes over any other, and takes the block after it for a header.
    valid: recorded === sum && hasName && isLink === hasLink,
    // A directory has no data, whatever its header says.
    size: type === "5" ? 0 : all.size ?? next.size ?? number(block, 124, 12) ?? 0,
  };
}

// Throws unless a tarball holds everything Yarn would take from it: the gzip
// stream is whole, by its own CRC and length, and Yarn's reader comes to the
// two empty blocks that end the tar in it, after which it reads nothing. For a
// package without a checksum, nothing else would show that it was cut short.
//
// So this follows that reader (node-tar's `Parser`, in the worker's program)
// from entry to entry. Where it took another way, zeros inside a file could
// pass for the end. tar_reader_test.js compares the two.
function checkComplete(tarball) {
  const zipped = tarball[0] === 0x1f && tarball[1] === 0x8b;
  const tar = zipped ? zlib.gunzipSync(tarball) : tarball;
  // That reader makes text of each piece by itself, so a character that two of
  // them share is lost, and with it a PAX record, whose length no longer holds.
  const decoded = (start, end) => {
    let value = "";
    for (let from = start; from < end;) {
      const to = zipped ? Math.min(end, from - (from % CHUNK) + CHUNK) : end;
      value += tar.toString("utf8", from, to);
      from = to;
    }
    return value;
  };
  let empty = false;
  let next = {};
  let all = {};
  for (let at = 0; at + BLOCK <= tar.length;) {
    const header = headerOf(tar.subarray(at, at + BLOCK), next, all);
    at += BLOCK;
    if (header === null) continue;
    if (header.empty && empty) return;
    empty = header.empty;
    if (empty || !header.valid) continue;
    const {type, size} = header;
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("the tarball has an entry whose size is no number");
    const [start, end] = [at, Math.min(at + size, tar.length)];
    at += Math.ceil(size / BLOCK) * BLOCK;
    if (!"xXgLNK".includes(type)) next = {};
    else if (size === 0 || size > META_LIMIT) continue;
    else if (type === "g") all = paxOf(decoded(start, end), all);
    else if (type === "x" || type === "X") next = paxOf(decoded(start, end), next);
    else if (type !== "K") next = {...next, path: upToNul(decoded(start, end))};
  }
  throw new Error("the tarball is cut short: the archive in it has no end");
}

// Yarn's converter, for one package after another.
//
// - workerFile: `lib/worker-zip/index.js` of `@yarnpkg/core`
// - limit: milliseconds it may take over one package
class Converter {
  constructor(workerFile, {limit = LIMIT} = {}) {
    this.program = require(path.resolve(workerFile)).getContent();
    this.directory = fs.mkdtempSync(path.join(os.tmpdir(), "rules-yarn-zip-"));
    this.limit = limit;
    this.worker = null;
    this.pending = null;
  }

  // The zip Yarn makes of a tarball, for the package named `ident`. One at a
  // time: the worker's answers do not say which package they are for.
  async convert(tarball, {ident, level}) {
    if (this.pending !== null) throw new Error("the converter is busy with another package");
    if (tarball.length === 0) throw new Error("the tarball is empty");
    const file = path.join(this.directory, "package.zip");
    await this.ask({
      tmpFile: file,
      tgz: tarball,
      compressionLevel: level,
      extractBufferOpts: {prefixPath: `node_modules/${ident}`, stripComponents: 1},
    });
    const zip = fs.readFileSync(file);
    fs.unlinkSync(file);
    return zip;
  }

  // A worker that ends between two packages is replaced for the next.
  start() {
    const worker = new Worker(this.program, {eval: true});
    const ended = (error) => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.pending?.reject(error);
    };
    worker.on("message", () => this.pending?.resolve());
    worker.on("error", ended);
    worker.on("exit", (code) => ended(new Error(`Yarn's converter ended with ${code} and no answer`)));
    this.worker = worker;
  }

  async ask(message) {
    if (this.worker === null) this.start();
    let timer;
    try {
      await new Promise((resolve, reject) => {
        this.pending = {resolve, reject};
        timer = setTimeout(() => reject(new Error(`Yarn's converter gave no answer in ${this.limit / 1000} seconds`)), this.limit);
        this.worker.postMessage(message);
      });
    } catch (e) {
      await this.stop();
      throw e;
    } finally {
      clearTimeout(timer);
      this.pending = null;
    }
  }

  async stop() {
    const {worker} = this;
    this.worker = null;
    if (worker !== null) await worker.terminate();
  }

  async close() {
    await this.stop();
    fs.rmSync(this.directory, {recursive: true, force: true});
  }
}

const CRC_TABLE = Array.from({length: 256}, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(data) {
  let crc = -1;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

// A zip of Yarn's as [{name, mode, data}], in its own order (APPNOTE.TXT 6.3.9,
// 4.3 and 4.4). It throws unless what it read is all the zip says it holds: the
// central directory is filled exactly, by as many entries as are counted.
function readZip(zip) {
  const bad = (why) => new Error(`Yarn's converter wrote a zip that ${why}`);
  // Yarn writes no comment, so the end record is the last 22 bytes.
  const end = zip.length - 22;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50) throw bad("has no end");
  let count = zip.readUInt16LE(end + 10);
  let size = zip.readUInt32LE(end + 12);
  let at = zip.readUInt32LE(end + 16);
  let directoryEnd = end;
  // With more entries, or more bytes, than those fields hold, a record before
  // the end one has them. A count of 65,535 may be either.
  if (end >= 20 && zip.readUInt32LE(end - 20) === 0x07064b50) {
    directoryEnd = Number(zip.readBigUInt64LE(end - 20 + 8));
    if (directoryEnd + 56 > end || zip.readUInt32LE(directoryEnd) !== 0x06064b50) throw bad("has no zip64 end");
    count = Number(zip.readBigUInt64LE(directoryEnd + 32));
    size = Number(zip.readBigUInt64LE(directoryEnd + 40));
    at = Number(zip.readBigUInt64LE(directoryEnd + 48));
  }
  if (at + size !== directoryEnd) throw bad("does not say where its entries are");
  const entries = [];
  while (at < directoryEnd) {
    if (at + 46 > directoryEnd || zip.readUInt32LE(at) !== 0x02014b50) throw bad("has a broken entry");
    const [method, crc, stored, length] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
    const [nameLength, extraLength, commentLength] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const local = zip.readUInt32LE(at + 42);
    if (stored === 0xffffffff || length === 0xffffffff || local === 0xffffffff) throw bad("holds more than 4 GB");
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw bad(`has no data for ${name}`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const bytes = zip.subarray(start, start + stored);
    if (method !== 0 && method !== 8) throw bad(`compresses ${name} in a way Yarn does not`);
    const data = method === 0 ? bytes : zlib.inflateRawSync(bytes);
    if (bytes.length !== stored || data.length !== length || crc32(data) !== crc) throw bad(`has other data for ${name} than its CRC and length say`);
    entries.push({name, mode, data});
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (at !== directoryEnd || entries.length !== count) throw bad(`holds ${entries.length} entries and counts ${count}`);
  return entries;
}

// Two names of a package that differ only by case or Unicode normalisation, or
// null. A file system may take them for one, and then what is built would
// depend on where. Upper case after lower case finds what either alone misses
// and macOS does not: `ß` and `ss`, and the two small sigmas. It also finds `i`
// and the dotless `ı`, which macOS keeps apart.
function collision(names) {
  const seen = new Map();
  for (const name of names) {
    const key = name.normalize("NFD").toLowerCase().toUpperCase().normalize("NFD");
    if (seen.has(key)) return [seen.get(key), name];
    seen.set(key, name);
  }
  return null;
}

const collisionError = ([a, b]) => `${a} and ${b} differ only by case or Unicode normalisation, so a file system may hold only one of them, and such a package cannot be installed. Delete one of them with a patch (\`yarn patch\`)`;

// The files and directories of the package `ident`, by their paths in it, from
// the entries of its zip: [{path, directory, executable, data}].
function packageFiles(entries, ident) {
  const top = `node_modules/${ident}/`;
  const files = [];
  for (const {name, mode, data} of entries) {
    // The directories that lead to the package's own, and that one.
    if (name.endsWith("/") && top.startsWith(name)) continue;
    const directory = name.endsWith("/");
    const file = name.slice(top.length, directory ? -1 : undefined);
    if (!name.startsWith(top) || file.split("/").some((part) => part === "" || part === "." || part === "..")) throw new Error(`${name} is outside the package`);
    const kind = mode & 0o170000;
    if (kind === 0o120000) throw new Error(`${file} is a link, and a package containing links cannot be installed`);
    if (kind !== (directory ? 0o040000 : 0o100000)) throw new Error(`${file} is neither a file nor a directory`);
    files.push({path: file, directory, executable: (mode & 0o111) !== 0, data});
  }
  const same = collision(files.map((f) => f.path));
  if (same) throw new Error(collisionError(same));
  if (!files.some((f) => f.path === "package.json" && !f.directory)) throw new Error("the tarball holds no package.json, so it is not a package");
  return files;
}

// Throws unless a package's zip has the checksum yarn.lock records for it.
function holdTo(zip, checksum) {
  const actual = checksumOf(zip, checksum.split("/")[0]);
  if (actual !== checksum) throw new Error(`the package does not match yarn.lock, which records the checksum ${checksum}, and its files give ${actual}`);
}

// The zip of a package, as Yarn makes it, once its checksum holds or, with
// none, once its tarball is seen to be whole. files: what is in it.
async function checked(converter, {tarball, ident, checksum}) {
  if (checksum === null) checkComplete(tarball);
  const level = checksum === null ? 0 : levelOf(checksum);
  const zip = await converter.convert(tarball, {ident, level});
  if (checksum !== null) holdTo(zip, checksum);
  return {zip, files: packageFiles(readZip(zip), ident)};
}

// `@scope/name` of `@scope/name@npm:1.0.0`.
function identOf(locator) {
  const match = /^((?:@[^/@]+\/)?[^/@]+)@/.exec(locator);
  if (match === null) throw new Error(`${locator} is no locator`);
  return match[1];
}

// Writes a package's store directory, which must not hold anything, its file in
// Yarn's cache, or both.
//
// - worker: as Converter takes it
// - tarball: the file
// - locator: the package, as yarn.lock's `resolution` names it
// - checksum: yarn.lock's, or null when it records none
// - out: the directory, or undefined
// - cached: the cache file, or undefined
// - platform: the host's, whose names the directory's files must be
async function unpack({worker, tarball, locator, checksum, out, cached, limit, platform = process.platform}) {
  let converter = null;
  try {
    converter = new Converter(worker, {limit});
    const {zip, files} = await checked(converter, {tarball: fs.readFileSync(tarball), ident: identOf(locator), checksum});
    // As archive.js refuses it: a separator on Windows is `\` too, and what
    // follows a `:` is a drive's path or a file's stream.
    const unnameable = platform === "win32" && out !== undefined ? files.find((file) => /[\\:]/.test(file.path)) : undefined;
    if (unnameable !== undefined) throw new Error(`the package holds ${JSON.stringify(unnameable.path)}, which cannot be a file's name on Windows; unpack it on Linux or macOS`);
    if (cached !== undefined) fs.writeFileSync(cached, zip);
    if (out === undefined) return;
    fs.mkdirSync(out, {recursive: true});
    for (const file of files) {
      const target = path.join(out, file.path);
      if (file.directory) {
        fs.mkdirSync(target, {recursive: true});
      } else {
        fs.mkdirSync(path.dirname(target), {recursive: true});
        const mode = file.executable ? 0o755 : 0o644;
        fs.writeFileSync(target, file.data, {mode, flag: "wx"});
        fs.chmodSync(target, mode);
      }
    }
  } catch (e) {
    throw new Error(`${locator}: ${e.message}`);
  } finally {
    await converter?.close();
  }
}

// A checksum as a program's argument gives it. Nothing else says there is none:
// `levelOf` refuses an empty one.
const checksumArgument = (checksum) => (checksum === "none" ? null : checksum);

async function main([argument, ...rest]) {
  if (rest.length > 0 || !argument?.startsWith("@")) throw new Error("usage: unpack.js @<arguments>");
  const lines = fs.readFileSync(argument.slice(1), "utf8").split("\n");
  const [worker, tarball, locator, checksum, ...outputs] = lines;
  if (outputs.pop() !== "" || outputs.length === 0) throw new Error("unpack.js takes four arguments, and what to write");
  const written = {};
  while (outputs.length > 0) {
    const flag = outputs.shift();
    const key = {"--directory": "out", "--zip": "cached"}[flag];
    if (key === undefined || outputs.length === 0 || Object.hasOwn(written, key)) throw new Error(`unpack.js cannot take ${flag} here`);
    written[key] = outputs.shift();
  }
  await unpack({worker, tarball, locator, checksum: checksumArgument(checksum), ...written});
}

module.exports = {BLOCK, Converter, checkComplete, checked, checksumArgument, checksumOf, collision, collisionError, holdTo, identOf, levelOf, packageFiles, readZip, unpack};

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`rules_yarn: ${e.message}\n`);
    process.exit(1);
  });
}
