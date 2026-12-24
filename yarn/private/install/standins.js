"use strict";
// Stand-ins for the packages whose files the install does not need. Yarn's pnpm
// linker takes from the lockfile where each package goes, so for most of them a
// tarball of a package.json with the name and version gives the same layout, and
// the action that unpacks the package checks the real one (unpack.js).
//
// Yarn checks a stand-in like any package, so the copy of yarn.lock it reads
// holds the stand-ins' checksums. Everything the install hands on holds the
// project's: `leftover` finds any that is not.

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const {BLOCK, Converter, checksumOf, identOf, levelOf} = require("./unpack.js");

// The same bytes for the same package, wherever and whenever they are made: no
// time, and the least compression, whose output is Node.js's.
function standIn({name, version}) {
  const data = Buffer.from(JSON.stringify({name, version}));
  const header = Buffer.alloc(BLOCK);
  header.write("package/package.json", 0);
  header.write("0000644\0" + "0000000\0" + "0000000\0", 100);
  header.write(data.length.toString(8).padStart(11, "0") + "\0" + "00000000000\0" + "        0", 124);
  header.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return zlib.gzipSync(Buffer.concat([header, data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK + 2 * BLOCK)]), {level: 1});
}

// Writes a stand-in for each package, and gives their files and checksums, both
// by locator.
//
// - worker: as Converter takes it
// - versions: each package's version, by its locator
// - cacheKey: of the install's cache
// - directory: where to write them, which is made
async function makeStandIns({worker, versions, cacheKey, directory}) {
  const files = {};
  const checksums = {};
  const level = levelOf(`${cacheKey}/${"0".repeat(128)}`);
  fs.mkdirSync(directory, {recursive: true});
  const converter = new Converter(worker);
  try {
    for (const [index, [locator, version]] of Object.entries(versions).entries()) {
      const name = identOf(locator);
      const tarball = standIn({name, version});
      files[locator] = path.join(directory, `${index}.tgz`);
      fs.writeFileSync(files[locator], tarball);
      checksums[locator] = checksumOf(await converter.convert(tarball, {ident: name, level}), cacheKey);
    }
  } finally {
    await converter.close();
  }
  return {files, checksums};
}

// The text of yarn.lock with the checksum of each entry in `checksums`, by its
// resolution, where it records one. Every other byte stays, since Yarn holds the
// file to the one it would write.
//
// - parse: gives a lockfile's entries, by which the result is checked
function withChecksums(text, checksums, parse) {
  const before = parse(text);
  const lines = text.split("\n");
  for (let start = 0; start < lines.length;) {
    let end = start + 1;
    while (end < lines.length && !/^\S/.test(lines[end])) end++;
    let resolution = null;
    let at = null;
    for (let i = start + 1; i < end; i++) {
      const [, key, value] = /^ {2}(resolution|checksum): (.*?)\r?$/.exec(lines[i]) ?? [];
      if (key === "resolution") resolution = value.replace(/^"(.*)"$/, "$1");
      else if (key === "checksum") at = i;
    }
    if (at !== null && Object.hasOwn(checksums, resolution)) lines[at] = lines[at].replace(/^( {2}checksum: ).*?(\r?)$/, (_, key, end) => key + checksums[resolution] + end);
    start = end;
  }
  const changed = lines.join("\n");
  const after = parse(changed);
  for (const [key, entry] of Object.entries(before)) {
    const wanted = entry.checksum !== undefined && Object.hasOwn(checksums, entry.resolution) ? checksums[entry.resolution] : entry.checksum;
    if (after[key]?.checksum !== wanted) throw new Error(`yarn.lock records the checksum of ${entry.resolution} in a way Yarn does not write it; run \`yarn install\` in the project`);
  }
  return changed;
}

// The locators of the stand-ins whose checksums any of `texts` holds.
function leftover(texts, checksums) {
  const locators = new Map(Object.entries(checksums).map(([locator, checksum]) => [checksum.split("/")[1], locator]));
  const found = new Set();
  for (const text of texts) for (const [hash] of text.matchAll(/(?<![0-9a-f])[0-9a-f]{128}(?![0-9a-f])/g)) if (locators.has(hash)) found.add(locators.get(hash));
  return [...found].sort();
}

module.exports = {leftover, makeStandIns, standIn, withChecksums};
