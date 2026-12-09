"use strict";
// Yarn's install state, which the install keeps and a package-script run
// gives back to Yarn.
//
// `yarn run` finds an installed package's directory through the pnpm linker's
// record in the install state, which only an install writes and which holds
// absolute paths under the project root (design.md, Evidence). The install
// keeps the state Yarn wrote, with that root replaced by PLACEHOLDER, so that
// the install repository's content does not depend on where it was fetched; a
// run replaces PLACEHOLDER with its own project root.
//
// The state is Yarn's internal format, not an API, so what this module relies
// on is kept per Yarn version in FORMATS, whose keys are tested to be exactly
// YARN_VERSIONS in versions.bzl (tests/install/state_test.js); a version
// missing from it is refused naming it. In the Yarn 4.18.0 bundle (yarn.js,
// SHA-256 fb8b1d20…):
//
// - `Project.restoreInstallState` gunzips the file at `installStatePath` and
//   `v8.deserialize`s it. When that fails it re-resolves from the lockfile,
//   with no linker record, without failing. When it reads but its
//   `lockFileChecksum` differs from the project's, it keeps the linker's
//   record, re-resolves the rest from the lockfile and writes the state again
//   (`n.lockFileChecksum===this.lockFileChecksum?…:await
//   this.applyLightResolution()`), so the script runs against a layout and
//   resolutions that need not agree; a run of a stale state with this check
//   removed ran its script (tests/integration/run_scripts_test.sh). So a run
//   checks both before Yarn starts.
// - `Project.setupResolutions` computes the lockfile's checksum as
//   `ECe(s)` over the lockfile read as UTF-8, where `ECe=t=>Os(`${P0t}`,t)`,
//   `P0t=3`, and `Os` hashes the concatenation of its string arguments with
//   SHA-512, as hex: `sha512("3" + lockfile)`.
// - The pnpm linker keeps its record in `linkersCustomData` under
//   `getCustomDataKey(){return JSON.stringify({name:"PnpmLinker",version:3})}`,
//   and `findPackageLocation` fails "doesn't seem to have been installed"
//   without it.

const crypto = require("node:crypto");
const path = require("node:path");
const v8 = require("node:v8");

const PLACEHOLDER = "/__rules_yarn_project__";

// Per Yarn version: the pnpm linker's `getCustomDataKey` version and the
// lockfile checksum's version prefix, read from that version's bundle.
const FORMATS = {
  "4.18.0": {pnpmLinkerVersion: 3, lockfileChecksumVersion: "3"},
};

function formatOf(yarnVersion) {
  if (!Object.hasOwn(FORMATS, yarnVersion)) {
    throw new Error(`rules_yarn does not know the install state of Yarn ${yarnVersion}; it knows ${Object.keys(FORMATS).join(", ")}`);
  }
  const format = FORMATS[yarnVersion];
  return {...format, pnpmLinkerKey: JSON.stringify({name: "PnpmLinker", version: format.pnpmLinkerVersion})};
}

function lockfileChecksum(text, yarnVersion) {
  return crypto.createHash("sha512").update(formatOf(yarnVersion).lockfileChecksumVersion + text).digest("hex");
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Every string of `value`, keys included, equal to `from` or starting with
// `from` followed by a path separator, with `from` replaced by `to`. A value
// of a kind it does not know is refused rather than copied unchanged, since it
// could hold a path.
function relocate(value, from, to) {
  if (typeof value === "string") {
    if (value === from) return to;
    if (value.startsWith(from + "/")) return to + value.slice(from.length);
    return value;
  }
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [relocate(k, from, to), relocate(v, from, to)]));
  if (value instanceof Set) return new Set([...value].map((v) => relocate(v, from, to)));
  if (Array.isArray(value)) return value.map((v) => relocate(v, from, to));
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      Object.defineProperty(out, relocate(k, from, to), {value: relocate(v, from, to), enumerable: true, writable: true, configurable: true});
    }
    return out;
  }
  throw new Error(`the install state holds a ${Object.prototype.toString.call(value)}, which rules_yarn cannot relocate`);
}

// Every string of `value`, keys included, for which `matches` holds.
function stringsMatching(value, matches, found = []) {
  if (typeof value === "string") {
    if (matches(value)) found.push(value);
  } else if (value instanceof Map) {
    for (const [k, v] of value) {
      stringsMatching(k, matches, found);
      stringsMatching(v, matches, found);
    }
  } else if (value instanceof Set || Array.isArray(value)) {
    for (const v of value) stringsMatching(v, matches, found);
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      stringsMatching(k, matches, found);
      stringsMatching(v, matches, found);
    }
  }
  return found;
}

// Every string of `value`, keys included, that contains `needle`.
function stringsContaining(value, needle) {
  return stringsMatching(value, (s) => s.includes(needle));
}

// Whether `text` names the absolute path `dir` anywhere in it. A match is
// taken as the path unless the next character could continue its last
// segment (a letter, a digit, `.`, `_` or `-`): `/r/out_dev` and `/r/out-2`
// are other directories, but `/r/out/x`, `/r/out:/usr/bin`, `"/r/out"`,
// `/r/out,x` and `/r/out\0` all name it, so a doubtful case is refused rather
// than kept. What precedes it is not looked at: a path after `file:`, `=` or
// `-I` names it, and so, conservatively, does `/x/r/out`. `relocate` replaces
// only a whole string or a prefix followed by `/`; any other naming is left
// for this check to refuse.
function namesPath(text, dir) {
  for (let i = text.indexOf(dir); i !== -1; i = text.indexOf(dir, i + 1)) {
    const after = text[i + dir.length];
    if (after === undefined || !/[A-Za-z0-9._-]/.test(after)) return true;
  }
  return false;
}

// Every string of `value`, keys included, that names `dir` (namesPath).
function stringsNaming(value, dir) {
  return stringsMatching(value, (s) => namesPath(s, dir));
}

// The install's side: the state Yarn wrote (already gunzipped) with each of
// `roots` — the project's path and its real path — replaced by PLACEHOLDER, as
// `v8.serialize` writes it. A root left anywhere else in a string would make
// the repository's content depend on where it was fetched, and is refused;
// so is any string still naming one of `forbidden` — the install's own
// directory, which holds the project and Yarn's cache and home — once the
// roots are replaced, since that path is gone when a run reads the state.
function keepState(gunzipped, roots, forbidden) {
  if (!Array.isArray(roots) || roots.length === 0) throw new Error("keepState needs the project's paths, as a non-empty list");
  if (!Array.isArray(forbidden)) throw new Error("keepState needs the install's own directories, as a list");
  let state = v8.deserialize(gunzipped);
  for (const root of new Set(roots)) state = relocate(state, root, PLACEHOLDER);
  for (const root of new Set(roots)) {
    const left = stringsNaming(state, root);
    if (left.length > 0) {
      throw new Error(`Yarn's install state names the project's path other than as the start of a path, so it cannot be kept: ${left.slice(0, 3).map((s) => JSON.stringify(s)).join(", ")}`);
    }
  }
  for (const dir of new Set(forbidden)) {
    const left = stringsNaming(state, dir);
    if (left.length > 0) {
      throw new Error(`Yarn's install state names the install's own directory ${dir} outside the project, so it cannot be kept: ${left.slice(0, 3).map((s) => JSON.stringify(s)).join(", ")}`);
    }
  }
  return v8.serialize(state);
}

// The run's side: the kept state, checked against the lockfile Yarn will read,
// with PLACEHOLDER replaced by `root`, in the format of the install's Yarn
// version. Throws naming what is wrong.
function restoreState(kept, lockfileText, root, yarnVersion) {
  const format = formatOf(yarnVersion);
  let state;
  try {
    state = v8.deserialize(kept);
  } catch (e) {
    throw new Error(`the install state cannot be read by this Node.js (${process.version}): ${e.message}`);
  }
  if (!isPlainObject(state)) throw new Error("the install state is not the record Yarn writes");
  if (!(state.linkersCustomData instanceof Map) || !state.linkersCustomData.has(format.pnpmLinkerKey)) {
    throw new Error(`the install state holds no record of Yarn's pnpm linker (${format.pnpmLinkerKey}), so Yarn could not find any installed package`);
  }
  const expected = lockfileChecksum(lockfileText, yarnVersion);
  if (state.lockFileChecksum !== expected) {
    throw new Error(`the install state does not match yarn.lock: it was written for a lockfile whose checksum is ${state.lockFileChecksum}, and this one's is ${expected}; Yarn would resolve the project again and lose the installed layout`);
  }
  return relocate(state, PLACEHOLDER, root);
}

// The pnpm linker's record of an installed project, from its gunzipped
// install state: each directory Yarn installed under one of `roots` (the
// project's path and its real path), relative to it, to its locator. Yarn
// keeps absolute paths under the project's real path.
function installedLocators(gunzipped, roots, yarnVersion) {
  const state = v8.deserialize(gunzipped);
  const record = state && state.linkersCustomData instanceof Map ? state.linkersCustomData.get(formatOf(yarnVersion).pnpmLinkerKey) : undefined;
  if (!record || !(record.locatorByPath instanceof Map)) throw new Error("Yarn's install state has no pnpm linker record of where each package is");
  const out = {};
  for (const [full, locator] of record.locatorByPath) {
    const root = roots.find((r) => full.startsWith(r + path.sep));
    if (root === undefined) continue;
    out[path.relative(root, full).split(path.sep).join("/")] = locator;
  }
  return out;
}

module.exports = {FORMATS, PLACEHOLDER, formatOf, installedLocators, keepState, lockfileChecksum, namesPath, relocate, restoreState, stringsContaining};
