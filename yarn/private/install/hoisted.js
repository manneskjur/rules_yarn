"use strict";
// Assembles the hoisted tree, the one directory artifact `yarn_hoisted`
// declares, from the install's package artifacts:
//
//   node hoisted.js <config.json>
//
// The configuration (written by `yarn_hoisted`) gives `out`, the tree's
// directory, which stands for the project root; `packages`, each package
// location's path under the project root with the directory artifact to copy
// there; `links`, each link the tree holds to its relative target as Yarn
// wrote it; `executables`, the files, by path under the project root, Yarn's
// tree has executable, each of which must be a file the tree holds; and
// `listing`, a file to write the tree's listing to.
//
// Every package is copied, never linked, so the tree holds bytes and not
// paths of the action's inputs. Every file is 0755 and every directory
// 0755, whatever Yarn's modes: Bazel digests a tree by its files' contents
// and execute bits, and uploads a locally produced output as executable
// while a remote executor reports the modes it finds, so only a uniform
// execute bit gives the same digest wherever the action runs. Yarn's modes
// are data (`executables`). Packages are placed in byte order of their
// paths, so a location's parent is there before it, and links last. The
// listing is a walk of the assembled tree on disk, one line per entry in
// byte order of path: `d <path>`, `f <x or -> <sha256> <path>` (the owner
// execute bit as found) or `l <path> -> <target>`.
// openspec/changes/hoisted-tree/design.md, "One tree artifact, assembled by
// copying", is the account of each choice.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path").posix;

const byBytes = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function assemble({out, packages, links, executables}) {
  // Modes are set explicitly below, whatever the input's; the umask is
  // pinned so that a directory created by mkdirSync is 0755 too, whatever
  // the executor's.
  process.umask(0o022);
  const placed = new Set();
  const inTree = (p) => {
    const normal = path.normalize(p);
    if (normal === "." || normal === ".." || normal.startsWith("../") || path.isAbsolute(p)) throw new Error(`${p} is not a path inside the tree`);
    return normal;
  };
  // A sandbox stages each input file as a link to it, so an input is read
  // through links; a package holds none of its own, since the install
  // refuses one that does (driver.js).
  const copy = (from, to, rel) => {
    const st = fs.statSync(from);
    if (st.isDirectory()) {
      fs.mkdirSync(to, {recursive: true, mode: 0o755});
      fs.chmodSync(to, 0o755);
      for (const name of fs.readdirSync(from).sort(byBytes)) copy(path.join(from, name), path.join(to, name), `${rel}/${name}`);
    } else if (st.isFile()) {
      // COPYFILE_EXCL: two packages never write one path.
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(to, 0o755);
      placed.add(rel);
    } else {
      throw new Error(`${from} is neither a file nor a directory, and a package of the hoisted tree holds only those`);
    }
  };
  fs.mkdirSync(out, {recursive: true, mode: 0o755});
  for (const {path: location, from} of [...packages].sort((a, b) => byBytes(a.path, b.path))) {
    const rel = inTree(location);
    copy(from, path.join(out, rel), rel);
  }
  const missing = executables.filter((e) => !placed.has(e));
  if (missing.length > 0) throw new Error(`Yarn's tree has ${missing.join(", ")} executable, and no package of the hoisted tree holds it`);
  for (const [link, target] of Object.entries(links).sort(([a], [b]) => byBytes(a, b))) {
    const rel = inTree(link);
    if (path.isAbsolute(target)) throw new Error(`the link ${link} has an absolute target, ${target}`);
    inTree(path.join(path.dirname(rel), target));
    fs.mkdirSync(path.join(out, path.dirname(rel)), {recursive: true, mode: 0o755});
    fs.symlinkSync(target, path.join(out, rel));
  }
}

// The tree's listing, from a walk of it on disk, not from what the
// assembler was given: what Bazel's digest of it depends on, files by bytes
// and execute bit as found, links by target, and its directories.
function listing(out) {
  const lines = [];
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(out, rel)).sort(byBytes)) {
      const r = rel ? `${rel}/${name}` : name;
      const full = path.join(out, r);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) lines.push(`l ${r} -> ${fs.readlinkSync(full)}`);
      else if (st.isDirectory()) {
        lines.push(`d ${r}`);
        walk(r);
      } else if (st.isFile()) {
        lines.push(`f ${(st.mode & 0o100) !== 0 ? "x" : "-"} ${crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex")} ${r}`);
      } else throw new Error(`${r} is neither a file, a directory nor a link`);
    }
  };
  walk("");
  return lines.join("\n") + "\n";
}

function main() {
  const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  assemble(config);
  fs.writeFileSync(config.listing, listing(config.out));
}

if (require.main === module) main();

module.exports = {assemble, listing};
