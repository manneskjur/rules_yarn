"use strict";
// Stand-ins for the packages whose files the install does not need. Yarn's pnpm
// linker takes from the lockfile where each package goes, so for most of them a
// package.json with the name and version gives the same layout, and the action
// that unpacks the package checks the real one (unpack.js).
//
// They are in Yarn's cache before it installs (plugin.cjs,
// `rules-yarn-prepare`). Yarn checks one like any package, so the copy of
// yarn.lock it reads holds the stand-ins' checksums. Everything the install
// hands on holds the project's: `leftover` finds any that is not.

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

// What Yarn's install changed in its copy of yarn.lock, or null: `before` and
// `after` are the copy's texts, and must be the same bytes. Two changes are
// Yarn's own, and leave no package unchecked: it writes a checksum for an entry
// that had none, from the package it was given, and drops one from an entry with
// `conditions`, which it then does not check but the package's action does.
function lockfileChange(before, after, parse) {
  if (before === after) return null;
  const [old, now] = [parse(before), parse(after)];
  const names = [];
  // The lines Yarn may have added to `after`, and dropped from `before`.
  const written = new Set();
  const dropped = new Set();
  for (const [key, entry] of Object.entries(old)) {
    const checksum = now?.[key]?.checksum;
    if (entry.checksum === checksum) continue;
    if (entry.checksum === undefined) written.add(entry.resolution);
    else if (checksum === undefined && entry.conditions !== undefined) dropped.add(entry.resolution);
    else names.push(entry.resolution);
  }
  if (names.length > 0) return `the checksum of ${names.sort().join(", ")}`;
  return withoutChecksums(before, dropped) === withoutChecksums(after, written) ? null : "more than checksums";
}

// The text of a lockfile without the checksum lines of the entries of these
// resolutions.
function withoutChecksums(text, resolutions) {
  let resolution = null;
  return text.split("\n").filter((line) => {
    if (/^\S/.test(line)) resolution = null;
    const [, key, value] = /^ {2}(resolution|checksum): (.*?)\r?$/.exec(line) ?? [];
    if (key === "resolution") resolution = value.replace(/^"(.*)"$/, "$1");
    return key !== "checksum" || !resolutions.has(resolution);
  }).join("\n");
}

// The locators of the stand-ins whose checksums any of `texts` holds.
function leftover(texts, checksums) {
  const locators = new Map(Object.entries(checksums).map(([locator, checksum]) => [checksum.split("/")[1], locator]));
  const found = new Set();
  for (const text of texts) for (const [hash] of text.matchAll(/(?<![0-9a-f])[0-9a-f]{128}(?![0-9a-f])/g)) if (locators.has(hash)) found.add(locators.get(hash));
  return [...found].sort();
}

module.exports = {leftover, lockfileChange, withChecksums};
