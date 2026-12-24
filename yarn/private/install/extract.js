"use strict";
// Builds a store package from its pinned tarball the way rules_js does — with
// tar.bzl's bsdtar, `--extract --no-same-owner --no-same-permissions
// --strip-components 1` (npm/private/npm_package_store.bzl) — and compares the
// result with the tree Yarn laid out.
//
// The driver runs `decide` in the repository rule to choose a package's
// source; the build action runs this file's `check` to build it. Both use the
// same extraction, the same normalisation and the same comparison. `decide`
// first reads the tarball without extracting it (`plainlyGives`), which settles
// nearly every package without a process or a second copy on disk.
//
// Normalisation makes every directory readable and traversable and every file
// readable, the bits Yarn's extraction always leaves set: some registry
// tarballs carry directories without an execute bit (pngjs@5.0.0), which
// bsdtar leaves unreadable, and rules_js runs `chmod -R a+X` after extracting
// for the same reason (npm/private/npm_import.bzl). It only adds bits, and
// modes are not compared, so it cannot make different contents compare equal.
//
//   node extract.js check <bsdtar> <tarball> <manifest.json> <out-dir> <package>

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

// The size of a tar archive's blocks.
const BLOCK = 512;

// The numbers in an entry's header, as [offset, length]: mode, uid, gid, size,
// mtime, checksum, devmajor and devminor (POSIX.1-1988, `struct posix_header`).
// The size and the checksum are backstops: `octal` gives no number for one that
// is not octal, and the reader refuses that.
const NUMBERS = [[100, 8], [108, 8], [116, 8], [124, 12], [136, 12], [148, 8], [329, 8], [337, 8]];

// The most a tarball may unpack to and still be read from memory.
const IN_MEMORY = 1 << 28;

const FLAGS = ["--extract", "--no-same-owner", "--no-same-permissions", "--strip-components", "1"];

// The locale tar.bzl's toolchain runs bsdtar with (tar/toolchain/
// utf8_environment.bzl at v0.10.9): libarchive reads LC_ALL only, and macOS
// has no C.UTF-8.
function localeEnv(platform) {
  return {LC_ALL: platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8"};
}

// Directories readable and traversable, files readable, from the top down, so
// that a directory is opened only after it has been made traversable.
function normalise(dir) {
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    fs.chmodSync(dir, (st.mode & 0o7777) | 0o700);
    for (const name of fs.readdirSync(dir)) normalise(path.join(dir, name));
  } else if (st.isFile()) {
    fs.chmodSync(dir, (st.mode & 0o7777) | 0o400);
  }
}

// Every entry under `root` as [path, kind, sha256], sorted by path bytes: kind
// "d" for a directory, "f" for a file with its SHA-256, "l" for a symbolic
// link with its target, "o" for anything else.
function manifest(root) {
  const out = [];
  const walk = (rel) => {
    const dir = path.join(root, rel);
    for (const name of fs.readdirSync(dir)) {
      const r = rel ? `${rel}/${name}` : name;
      const full = path.join(root, r);
      const st = fs.lstatSync(full);
      if (st.isDirectory()) {
        out.push([r, "d", ""]);
        walk(r);
      } else if (st.isFile()) {
        out.push([r, "f", crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex")]);
      } else if (st.isSymbolicLink()) {
        out.push([r, "l", fs.readlinkSync(full)]);
      } else {
        out.push([r, "o", ""]);
      }
    }
  };
  walk("");
  return sorted(out);
}

function sorted(entries) {
  return entries.sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0])));
}

function sameManifest(a, b) {
  return a.length === b.length && a.every((e, i) => e[0] === b[i][0] && e[1] === b[i][1] && e[2] === b[i][2]);
}

// The entry names of a tarball's listing, after the top directory, that differ
// from another only by case or Unicode normalisation: a filesystem that folds
// them, as macOS's APFS does by default, would extract one file where one that
// does not would extract two.
function caseCollisions(names) {
  const seen = new Map();
  const out = new Set();
  for (const raw of names) {
    const rel = raw.replace(/\/+$/, "").split("/").slice(1).join("/");
    if (!rel) continue;
    const key = rel.normalize("NFD").toLowerCase();
    if (seen.has(key) && seen.get(key) !== rel) {
      out.add(seen.get(key));
      out.add(rel);
    } else {
      seen.set(key, rel);
    }
  }
  return [...out].sort();
}

function list({bsdtar, env, tarball}) {
  const r = cp.spawnSync(bsdtar, ["--list", "--file", tarball], {env: {...process.env, ...env}, encoding: "utf8", maxBuffer: 1 << 30});
  return r.status === 0 ? {ok: true, names: r.stdout.split("\n").filter(Boolean)} : {ok: false, output: `${r.stdout}${r.stderr}`};
}

// Extracts into `dest`, which must not exist, and normalises what was written,
// whether bsdtar succeeded or not.
function extractTo({bsdtar, env, tarball, dest}) {
  fs.mkdirSync(dest, {recursive: true});
  const r = cp.spawnSync(bsdtar, [...FLAGS, "--file", tarball, "--directory", dest], {env: {...process.env, ...env}, encoding: "utf8"});
  normalise(dest);
  return r.status === 0 && !r.error ? {ok: true} : {ok: false, output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}`};
}

// Whether a tarball holds nothing but plain files and directories that give
// exactly `expected`, read from memory. False says nothing: the tarball may be
// one bsdtar gives another tree for, or one this does not read, and bsdtar then
// decides. That a tarball read here gives Yarn's tree does not show that bsdtar's
// does: Yarn may misread a header the same way. So whatever libarchive may read
// differently is refused. What is left is the ustar headers of files and
// directories (POSIX.1-1988, which npm writes) and no GNU or older ones, whose
// other fields bsdtar follows; whole, with every number in octal and a right
// checksum; each name once, in printable ASCII without a backslash, below a top
// directory, with no `.`, `..` or empty part, no drive letter, which bsdtar
// strips, no AppleDouble `._` file, which it takes for the next file's metadata
// on macOS, and no two, nor directories they are in, that differ only by case;
// and no file its group or others may execute and its owner may not.
//
// A check marked as a backstop is covered by a later one, which it names.
function plainlyGives(tarball, expected) {
  let bytes;
  try {
    bytes = zlib.gunzipSync(fs.readFileSync(tarball), {maxOutputLength: IN_MEMORY});
  } catch {
    return false;
  }
  const text = (from, length) => {
    const field = bytes.toString("latin1", from, from + length);
    const end = field.indexOf("\0");
    return end < 0 ? field : field.slice(0, end);
  };
  // NaN for an empty field, and for one that is not octal digits alone, with
  // spaces before them and spaces or zero bytes after.
  const octal = (from, length) => parseInt(/^ *([0-7]*)[ \0]*$/.exec(bytes.toString("latin1", from, from + length))?.[1] ?? "", 8);
  const readable = (from, length) => /^ *[0-7]*[ \0]*$/.test(bytes.toString("latin1", from, from + length));
  const found = new Map();
  let at = 0;
  for (; at + BLOCK <= bytes.length && bytes[at] !== 0; ) {
    if (bytes.toString("latin1", at + 257, at + 265) !== "ustar\x0000" || !NUMBERS.every(([from, length]) => readable(at + from, length))) return false;
    // The sum of the header's bytes, with its own field taken for spaces.
    let sum = 8 * 0x20;
    for (let i = 0; i < BLOCK; i++) if (i < 148 || i >= 156) sum += bytes[at + i];
    const type = String.fromCharCode(bytes[at + 156]);
    const directory = type === "5";
    const size = octal(at + 124, 12);
    if (sum !== octal(at + 148, 8) || !(directory || type === "0" || type === "\0") || (directory && size !== 0)) return false;
    // A backstop: without a size the loop ends, and the check of the end refuses.
    if (Number.isNaN(size)) return false;
    // Yarn makes a file its owner's to execute for any execute bit
    // (`extractArchiveTo`), and bsdtar for the owner's alone.
    const mode = octal(at + 100, 8);
    if (!directory && (mode & 0o011) !== 0 && (mode & 0o100) === 0) return false;
    const data = at + BLOCK;
    // A backstop: the check of the end refuses it too.
    if (data + size > bytes.length) return false;
    const prefix = text(at + 345, 155);
    const name = (prefix === "" ? "" : `${prefix}/`) + text(at, 100);
    // Of the parts refused, `..` is a backstop: Yarn's tree has none to match.
    const parts = (directory ? name.replace(/\/$/, "") : name).split("/");
    if (!/^[\x20-\x5b\x5d-\x7e]+$/.test(name) || parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith("._")) || /^[A-Za-z]:/.test(parts[1] ?? "")) return false;
    if (parts.length === 1 && !directory) return false;
    for (let i = 2; i < parts.length; i++) {
      const parent = parts.slice(1, i).join("/");
      if (!found.has(parent)) found.set(parent, [parent, "d", ""]);
      // A backstop: in Yarn's tree no file has another below it.
      else if (found.get(parent)[1] !== "d") return false;
    }
    if (parts.length > 1) {
      const rel = parts.slice(1).join("/");
      if (!directory) {
        if (found.has(rel)) return false;
        found.set(rel, [rel, "f", crypto.createHash("sha256").update(bytes.subarray(data, data + size)).digest("hex")]);
      } else if (!found.has(rel)) {
        found.set(rel, [rel, "d", ""]);
      } else if (found.get(rel)[1] !== "d") {
        return false;
      }
    }
    at = data + Math.ceil(size / BLOCK) * BLOCK;
  }
  // Two empty blocks end an archive; nothing but more of them may follow.
  if (bytes.length - at < 2 * BLOCK || bytes.subarray(at).some((b) => b !== 0)) return false;
  return caseCollisions([...found.keys()].map((p) => `package/${p}`)).length === 0 && sameManifest(sorted([...found.values()]), expected);
}

// Whether `tarball`, extracted and normalised, gives exactly `expected`. The
// scratch directory is removed whatever the answer.
function decide({bsdtar, env, tarball, expected, scratch}) {
  if (plainlyGives(tarball, expected)) return true;
  try {
    const listing = list({bsdtar, env, tarball});
    if (!listing.ok || caseCollisions(listing.names).length > 0) return false;
    if (!extractTo({bsdtar, env, tarball, dest: scratch}).ok) return false;
    return sameManifest(manifest(scratch), expected);
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

function check([bsdtar, tarball, manifestFile, out, name]) {
  const result = extractTo({bsdtar, env: {}, tarball, dest: out});
  if (!result.ok) throw new Error(`${name}: extracting its tarball failed:\n${result.output}`);
  const expected = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  const got = manifest(out);
  if (!sameManifest(got, expected)) {
    const want = new Map(expected.map((e) => [e[0], e]));
    const have = new Map(got.map((e) => [e[0], e]));
    const differ = [...new Set([...want.keys(), ...have.keys()])].filter((p) => JSON.stringify(want.get(p)) !== JSON.stringify(have.get(p))).sort().slice(0, 10);
    throw new Error(`${name}: the files extracted from its tarball are not the ones Yarn laid out: ${differ.join(", ")}`);
  }
}

if (require.main === module) {
  const [mode, ...args] = process.argv.slice(2);
  try {
    if (mode !== "check" || args.length !== 5) throw new Error("usage: extract.js check <bsdtar> <tarball> <manifest.json> <out-dir> <package>");
    check(args);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

module.exports = {localeEnv, normalise, manifest, sameManifest, caseCollisions, list, extractTo, plainlyGives, decide, FLAGS};
