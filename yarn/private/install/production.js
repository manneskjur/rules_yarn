"use strict";
// Derives a production target's layout from the tree Yarn's node-modules
// linker wrote for `yarn workspaces focus <workspace> --production`, and the
// hoisted target's from the tree it wrote for `yarn install` of the whole
// project, and matches each package in either to the install's own artifact
// for it.
//
// Yarn writes two records beside that tree: `node_modules/.yarn-state.yml`,
// each locator with the locations it is installed at, and
// `node_modules/.package-map.json`, keyed by the same locations (relative to
// `node_modules`) but without locators. The first is read, because only it
// names locators, which distinguish a patched package from its original and
// map a package to the install's; the second must agree with it. Both are
// Yarn's internal records: a format other than the one read here is refused,
// not guessed at.
//
// For each package location it gives the path under the project root, the
// package's name and version, its locator, the install target that holds its
// files, and the files Yarn's tree has with the owner execute bit set. The
// install's store directory for the same locator, its virtual part removed,
// must hold the same files with the same bytes and the same execute bits,
// except files a `.bin` link of the production tree points at, which Yarn's
// linker makes executable. Every link Yarn wrote is given with its target,
// which must stay in the project and lead to a package location or to a
// workspace or `link:` directory; the directories they lead to that are not
// package locations are given too, for the consumer to place.
//
// The hoisted layout differs where openspec/changes/hoisted-tree/design.md
// says: `.bin` entries that lead into package locations are its `bins`, any
// other link into a package location is refused, and each store directory's
// contents are given a digest, for the layout's listing.
//
// design.md, "Locators, from Yarn's two records" and "File modes are
// provider data, from Yarn's tree", is the account of each choice.

const crypto = require("node:crypto");
const fs = require("node:fs");
const native = require("node:path");
const path = native.posix;
const {parseSyml} = require("./syml.js");
const {TARGET_NAME} = require("./layout.js");

const byBytes = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// `.yarn-state.yml` as Yarn 4.18.0's NodeModulesLinker writes it
// (`__metadata: {version: 1, nmMode}`, then each locator with `locations`),
// read by the parser Yarn reads it with. The root's location, the empty
// string, is the project itself and is left out. The root's entry also has the
// `.bin` entries Yarn made (`bin`: a location, then each name to its target,
// relative to that location's `node_modules`): `bins`, as the links Yarn writes
// for them where it writes links.
function parseYarnState(text, yaml) {
  const doc = parseSyml(text, yaml, ".yarn-state.yml");
  const meta = doc.__metadata;
  if (!meta || typeof meta !== "object") throw new Error(".yarn-state.yml has no __metadata, so its format is not one this ruleset reads");
  if (meta.version !== "1") throw new Error(`.yarn-state.yml has __metadata.version ${meta.version}, and only version 1 is read`);
  if (meta.nmMode !== "classic") throw new Error(`.yarn-state.yml has nmMode ${meta.nmMode}, and only classic is read`);
  const locations = [];
  const bins = {};
  for (const [locator, entry] of Object.entries(doc)) {
    if (locator === "__metadata") continue;
    if (!entry || typeof entry !== "object" || !Array.isArray(entry.locations)) {
      throw new Error(`.yarn-state.yml gives ${locator} no list of locations`);
    }
    for (const location of entry.locations) {
      if (typeof location !== "string") throw new Error(`.yarn-state.yml gives ${locator} a location that is not a string`);
      if (location !== "") locations.push({locator, path: location});
    }
    for (const [location, targets] of Object.entries(entry.bin ?? {})) {
      const modules = path.join(location, "node_modules");
      for (const [name, target] of Object.entries(targets)) {
        if (typeof target !== "string") throw new Error(`.yarn-state.yml gives the .bin entry ${name} a target that is not a string`);
        bins[`${modules}/.bin/${name}`] = path.relative(path.join(modules, ".bin"), path.join(modules, target));
      }
    }
  }
  return {locations: locations.sort((a, b) => byBytes(a.path, b.path)), bins};
}

// A locator without its virtual part: Yarn writes a package resolved with
// peers as `<ident>@virtual:<hash>#<range>` (structUtils.virtualizeDescriptor
// in 4.18.0), and the same package without them is `<ident>@<range>`.
function devirtualize(locator) {
  return locator.replace(/^((?:@[^/]+\/)?[^@]+)@virtual:[0-9a-f]+#/, "$1@");
}

// The install target holding a package: named by the package's name and
// version, for people, and by the devirtualized locator's hash, which alone
// decides it, so that the name does not move when unrelated changes give the
// install other virtual instances.
function storeTarget(name, version, locator) {
  const hash = crypto.createHash("sha256").update(devirtualize(locator)).digest("hex").slice(0, 12);
  const target = `store/${name}@${version}-${hash}`;
  if (!TARGET_NAME.test(target)) throw new Error(`${locator} would give the target ${JSON.stringify(target)}, which is not a valid Bazel target name`);
  return target;
}

// Every entry under `dir`, by its path relative to `dir`: a directory as
// `<path>/`, a file with its SHA-256 and whether its owner may execute it, a
// link with its target. `skip(relative)` leaves an entry, and all under it,
// out.
function listing(dir, skip) {
  const out = new Map();
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort(byBytes)) {
      const r = rel ? `${rel}/${name}` : name;
      if (skip(r)) continue;
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isSymbolicLink()) out.set(r, {kind: "link", target: fs.readlinkSync(path.join(dir, r))});
      else if (st.isDirectory()) {
        out.set(`${r}/`, {kind: "dir"});
        walk(r);
      } else if (st.isFile()) {
        out.set(r, {kind: "file", sha: crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, r))).digest("hex"), exec: (st.mode & 0o100) !== 0});
      } else out.set(r, {kind: "other"});
    }
  };
  walk("");
  return out;
}

// Strings in the order of their UTF-8 bytes, which is not JavaScript's
// order of UTF-16 code units when a character outside the Basic
// Multilingual Plane meets one from U+E000 to U+FFFF.
const byUtf8 = (a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

// One line of the digest's input or of the listing: the JSON text, as
// JSON.stringify writes it, of an array of strings, then a newline. JSON
// escapes `"`, `\` and every character below U+0020, so no path or link
// target can end a line or be read as another field.
const line = (...fields) => `${JSON.stringify(fields)}\n`;

// A store directory's contents as one SHA-256 (hex), over the UTF-8 bytes of
// one line (above) per entry under `dir`, in the order of a depth-first
// walk: each directory's names sorted by their UTF-8 bytes, a directory's
// line followed at once by the lines of what it holds. An entry's line is
// ["d", <path>] for a directory, ["f", <sha256 of its bytes, hex>, <path>]
// for a file and ["l", <path>, <target>] for a symbolic link, not followed;
// <path> is relative to `dir`, its names joined by `/`. It depends on the
// paths, bytes and link targets a directory holds, and on nothing of the
// host. Modes are not in it: the directory artifact's modes are its
// extraction's, which Bazel reports as 555 for an artifact it produced
// locally, so a digest with them would not describe the artifact wherever
// it was built; the listing gives Yarn's execute bits on lines of their own.
function contentDigest(dir) {
  const hash = crypto.createHash("sha256");
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort(byUtf8)) {
      const r = rel ? `${rel}/${name}` : name;
      const full = path.join(dir, r);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) hash.update(line("l", r, fs.readlinkSync(full)));
      else if (st.isDirectory()) {
        hash.update(line("d", r));
        walk(r);
      } else if (st.isFile()) hash.update(line("f", crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex"), r));
      else throw new Error(`${r} is neither a file, a directory nor a link`);
    }
  };
  walk("");
  return hash.digest("hex");
}

// The hoisted layout's listing: what makes two hosts' layouts comparable.
// One line (above) per entry, kinds in this order, and within a kind in the
// order of the UTF-8 bytes of the path:
//   ["p", <path>, <store target>, <content digest>]  each package location
//   ["b", <path>, <target>]                          each of `bins`
//   ["l", <path>, <target>]                          each of `links`
//   ["d", <path>]                                    each of `directories`
//   ["x", <path>]                                    each file Yarn's tree
//                                                    has executable
//   ["m", <path>]                                    each of those the
//                                                    install's directory
//                                                    does not
// The store target is named by the devirtualized locator's hash and the
// digest by the directory's contents (contentDigest), so neither names a
// path of the host. With the `x` and `m` lines, which say which files are
// executable in Yarn's tree and which of them are not in the install's
// directory (every other file is the same in both, deriveTree checks), it
// gives each package directory's execute bits too.
function hoistedListing({packages, contents, bins, links, directories}) {
  const sortedBy = (xs, key) => [...xs].sort((a, b) => byUtf8(key(a), key(b)));
  let out = "";
  for (const p of sortedBy(packages, (p) => p.path)) {
    if (typeof contents[p.target] !== "string") throw new Error(`${p.target}, at ${p.path}, has no content digest`);
    out += line("p", p.path, p.target, contents[p.target]);
  }
  for (const [k, v] of sortedBy(Object.entries(bins), ([k]) => k)) out += line("b", k, v);
  for (const [k, v] of sortedBy(Object.entries(links), ([k]) => k)) out += line("l", k, v);
  for (const d of sortedBy(directories, (d) => d)) out += line("d", d);
  const under = (field) => packages.flatMap((p) => p[field].map((f) => `${p.path}/${f}`)).sort(byUtf8);
  for (const f of under("executables")) out += line("x", f);
  for (const f of under("madeExecutable")) out += line("m", f);
  return out;
}

// The files Yarn's node-modules linker writes into a tree besides packages
// and links: its records, in the root's node_modules only.
const YARN_RECORDS = ["node_modules/.yarn-state.yml", "node_modules/.package-map.json"];

// The links Yarn's linker wrote, by path under the root, without following
// any: those in each `node_modules` directory of `dirs`, in its scope and
// `.bin` directories, and, through each package location, in that
// location's own `node_modules`. A link inside a package's files is the
// package's, compared with the install's as one of its files, and is not
// one of these. Any other directory there is not one Yarn's linker writes,
// and is named in `errors` rather than walked; so is any file, but Yarn's two
// records in the root's `node_modules`, which a tree would otherwise leave
// out without a word.
//
// On Windows Yarn's link to a directory is a junction, whose target is
// absolute, and its `.bin` entry two files that start the target: `<name>` and
// `<name>.cmd` (NodeModulesLinker.ts, `symlinkPromise` and
// `persistBinSymlinks`, Yarn 4.18.0). They are given as the links Yarn writes
// elsewhere, the entries from its record of them, `bins`, null for a tree that
// has links.
function linksUnder(root, dirs, locations, errors, bins) {
  const shims = new Set(Object.keys(bins ?? {}).flatMap((bin) => [bin, `${bin}.cmd`]));
  const targetOf = (r) => {
    const target = fs.readlinkSync(path.join(root, r));
    if (bins === null) return target;
    const from = native.dirname(native.resolve(root, r));
    return native.relative(from, native.resolve(from, target)).split(native.sep).join("/");
  };
  const out = {};
  // kind: "node_modules", which holds scopes, `.bin`, locations and links;
  // "scope" or "bin", which hold only locations and links.
  const walk = (rel, kind = "node_modules") => {
    let names;
    try {
      names = fs.readdirSync(path.join(root, rel));
    } catch {
      return;
    }
    for (const name of names.sort(byBytes)) {
      const r = `${rel}/${name}`;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isSymbolicLink()) out[r] = targetOf(r);
      else if (kind === "bin" && shims.has(r)) {
        if (Object.hasOwn(bins, r)) out[r] = bins[r];
      } else if (!st.isDirectory()) {
        if (!YARN_RECORDS.includes(r)) errors.push(`${r} is a file Yarn's node-modules linker does not write: only its records ${YARN_RECORDS.join(" and ")} are files there`);
      }
      else if (locations.has(r)) walk(`${r}/node_modules`);
      else if (kind === "node_modules" && name === ".bin") walk(r, "bin");
      else if (kind === "node_modules" && name.startsWith("@")) walk(r, "scope");
      else errors.push(`${r} is a directory Yarn's node-modules linker does not write: it is not a package location, a scope or .bin`);
    }
  };
  for (const dir of new Set(dirs)) walk(dir === "." ? "node_modules" : `${dir}/node_modules`);
  return out;
}

// A package.json, which must be a JSON object; throws naming the file.
function readManifest(root, file) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  } catch (e) {
    throw new Error(`${file} cannot be read: ${e.message}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${file} cannot be read: it is not a JSON object`);
  return value;
}

// The two trees derived from a run of Yarn's node-modules linker, and what
// each takes from it:
//   production  `yarn workspaces focus <workspace> --production`: every link
//               is given as data; a package named in `build` is refused; a
//               workspace in the closure that declares `bin` is refused.
//   hoisted     `yarn install` of the whole project: a `.bin` entry that
//               leads into a package location is one of its `bins`, any
//               other link into a package location is refused, and every
//               other link (into a workspace or `link:` directory) is in
//               `links`; a package named in `build` is refused; each store
//               directory's contents get a digest (`contents`).
const KINDS = ["production", "hoisted"];

// A production tree: deriveTree for kind `production`, focus required.
function deriveProduction(args) {
  return deriveTree({...args, kind: "production"});
}

// The whole project's hoisted layout: deriveTree for kind `hoisted`.
function deriveHoisted(args) {
  if (args.focus !== undefined) throw new Error("deriveHoisted takes no focus: the hoisted layout is the whole project's");
  return deriveTree({...args, kind: "hoisted"});
}

// root: the project Yarn's node-modules linker ran in. installRoot: the
// project the install laid out. installLocators: each of the install's store
// package directories, relative to installRoot, to its locator. installedAt:
// each of those to where its files are, relative to installRoot. workspaces:
// every workspace's directory, `.` for the root. linkDirectories: every
// `link:` directory of the project. build: the names of the packages the
// install builds. kind: one of KINDS. focus: for `production`, the focused
// workspace's directory. executables: null where the trees' files have modes.
// Windows gives them none, and there it is each of the install's store package
// directories to the files Yarn's zip of the package has executable; Yarn's
// linker makes the targets of `.bin` entries so too.
function deriveTree({root, installRoot, installLocators, installedAt, workspaces, linkDirectories, focus, build, yaml, kind, executables}) {
  if (executables === undefined) throw new Error("deriving a tree needs `executables`, null where its files have modes");
  if (!KINDS.includes(kind)) throw new Error(`deriveTree needs kind, one of ${KINDS.join(", ")}; it was given ${kind}`);
  if (kind === "production" && typeof focus !== "string") throw new Error("a production tree needs the focused workspace's directory");
  if (!Array.isArray(build)) throw new Error(`deriving the ${kind} tree needs the names of the packages the install builds, as a list`);
  const errors = [];
  let state;
  try {
    state = parseYarnState(fs.readFileSync(path.join(root, "node_modules", ".yarn-state.yml"), "utf8"), yaml);
  } catch (e) {
    return {errors: [e.message]};
  }
  let map;
  try {
    map = JSON.parse(fs.readFileSync(path.join(root, "node_modules", ".package-map.json"), "utf8")).packages;
  } catch (e) {
    return {errors: [`.package-map.json of the ${kind} tree cannot be read: ${e.message}`]};
  }
  const fromMap = Object.keys(map || {}).filter((k) => k !== ".").map((k) => path.normalize(path.join("node_modules", k))).sort(byBytes);
  const fromState = state.locations.map((l) => l.path);
  const onlyState = fromState.filter((l) => !fromMap.includes(l));
  const onlyMap = fromMap.filter((l) => !fromState.includes(l));
  if (onlyState.length > 0 || onlyMap.length > 0) {
    return {errors: [`Yarn's .yarn-state.yml and .package-map.json disagree on the ${kind} tree's locations: ${[...onlyState, ...onlyMap].join(", ")}`]};
  }
  const locations = new Set(fromState);

  // The install's store directories by devirtualized locator: the one that is
  // not virtual if there is one, else the first in byte order. Which one does
  // not change what ships: a package that is not built is the same tarball's
  // files in every virtual instance, and each location is compared with the
  // chosen one below; a built package, whose instances differ by the peers
  // their builds saw, is refused.
  const byLocator = new Map();
  for (const [dir, locator] of Object.entries(installLocators).sort(([a], [b]) => byBytes(a, b))) {
    const base = devirtualize(locator);
    const virtual = base !== locator;
    const known = byLocator.get(base);
    if (!known || (known.virtual && !virtual)) byLocator.set(base, {dir, virtual});
  }

  // The locations that are directories: the packages a tree holds. The
  // others are Yarn's links to workspaces and `link:` directories.
  const packageLocations = new Set();
  for (const l of fromState) {
    let st;
    try {
      st = fs.lstatSync(path.join(root, l));
    } catch (e) {
      errors.push(`Yarn's records give the location ${l}, which is not in the ${kind} tree: ${e.message}`);
      continue;
    }
    if (!st.isSymbolicLink()) packageLocations.add(l);
  }
  // The location a path is in, the deepest one, or undefined.
  const locationOf = (p) => {
    let found;
    for (const l of locations) if ((p === l || p.startsWith(`${l}/`)) && (found === undefined || l.length > found.length)) found = l;
    return found;
  };

  const links = linksUnder(root, [".", ...workspaces], locations, errors, executables === null ? null : state.bins);
  const workspaceSet = new Set(workspaces);
  const directorySet = new Set([...workspaces, ...linkDirectories]);
  const binTargets = new Set();
  const directories = new Set();
  // For `hoisted`: the `.bin` entries that lead into package locations,
  // which the consumer creates among the packages it places; `links` keeps
  // the others.
  const bins = {};
  const written = {...links};
  for (const [link, target] of Object.entries(links)) {
    const resolved = path.normalize(path.join(path.dirname(link), target));
    if (resolved === ".." || resolved.startsWith("../") || path.isAbsolute(target)) {
      errors.push(`the link ${link} points outside the project: ${target}`);
      continue;
    }
    const isBin = /(^|\/)node_modules\/\.bin\/[^/]+$/.test(link);
    if (kind === "hoisted") {
      // Among the packages when what it leads to is in a package location
      // itself, not through another link. Yarn's node-modules linker writes
      // only `.bin` entries there; any other link would be one the layout
      // has no place for, so it is refused rather than given as a bin.
      if (packageLocations.has(locationOf(resolved))) {
        delete links[link];
        if (!isBin) {
          errors.push(`the link ${link} leads into the package location ${locationOf(resolved)} and is not a .bin entry, the only links the hoisted layout gives among package locations`);
          continue;
        }
        bins[link] = target;
        binTargets.add(resolved);
        continue;
      }
      // Through a location that is itself one of Yarn's links, such as a
      // `.bin` entry of a `link:` dependency's bin, it leads where that
      // link does.
      const via = locationOf(resolved);
      const through = via !== undefined && written[via] !== undefined
        ? path.normalize(path.join(path.dirname(via), written[via]) + resolved.slice(via.length))
        : resolved;
      const directory = [...directorySet].filter((d) => through === d || (d !== "." && through.startsWith(`${d}/`))).sort((a, b) => b.length - a.length)[0];
      if (directory === undefined) {
        errors.push(`the link ${link} points at ${resolved}, which is neither in a package location nor a workspace or link: directory`);
        continue;
      }
      directories.add(directory);
      continue;
    }
    if (locations.has(link) && directorySet.has(resolved)) {
      directories.add(resolved);
      continue;
    }
    const inLocation = [...locations].some((l) => resolved === l || resolved.startsWith(`${l}/`));
    const inDirectory = [...directorySet].some((d) => d !== "." && (resolved === d || resolved.startsWith(`${d}/`)));
    if (!inLocation && !inDirectory) {
      errors.push(`the link ${link} points at ${resolved}, which is neither a package location nor a workspace or link: directory`);
      continue;
    }
    if (isBin) binTargets.add(resolved);
  }

  // A workspace's own bin is linked only if its file exists, which it does
  // not in the manifests-only copy the focus runs in, and is made executable
  // in the consumer's files. The hoisted layout refuses every workspace's bin
  // before Yarn runs (hoistedRefusals).
  for (const dir of kind === "production" ? [focus, ...directories].filter((d) => workspaceSet.has(d)).sort(byBytes) : []) {
    let manifest;
    try {
      manifest = readManifest(root, path.join(dir, "package.json"));
    } catch (e) {
      errors.push(e.message);
      continue;
    }
    if (manifest.bin !== undefined) {
      errors.push(`workspace ${dir} declares \`bin\`, which a production target cannot give: its link and mode depend on the workspace's own files`);
    }
  }

  const packages = [];
  const stores = {};
  // For `hoisted`: each store target's content digest (contentDigest).
  const contents = {};
  for (const {locator, path: location} of state.locations) {
    if (!packageLocations.has(location)) continue;
    const full = path.join(root, location);
    let manifest;
    try {
      manifest = readManifest(root, path.join(location, "package.json"));
    } catch (e) {
      errors.push(e.message);
      continue;
    }
    // A built package's artifact is the output of a build at the install's
    // store directory, which no Yarn run here is compared with, and its
    // virtual instances are built against different peers: until the bytes
    // it ships can be checked, it is not shipped. `hoisted` refuses `build`
    // before any Yarn run (hoistedRefusals), so this holds it a second time.
    if (build.includes(manifest.name)) {
      errors.push(`${location} (${locator}) is named in \`build\`, and a ${kind === "production" ? "production target" : "hoisted layout"} cannot hold a built package: its built files would not be checked against any Yarn run`);
      continue;
    }
    const install = byLocator.get(devirtualize(locator));
    if (!install) {
      errors.push(`${locator}, at ${location}, is not a package the install laid out`);
      continue;
    }
    let target;
    try {
      target = storeTarget(manifest.name, manifest.version, locator);
    } catch (e) {
      errors.push(e.message);
      continue;
    }
    // Yarn's own nested locations, the `.bin` beside them, and the
    // directories that only hold them are not the package's files.
    const nested = (r) => locations.has(`${location}/${r}`) || (/(^|\/)node_modules\/\.bin$/.test(r) && [...locations].some((l) => l.startsWith(`${location}/${r.slice(0, -".bin".length)}`)));
    const mine = listing(full, nested);
    const theirs = listing(path.join(installRoot, installedAt[install.dir]), () => false);
    if (executables !== null) {
      const zipped = executables[install.dir];
      if (zipped === undefined) throw new Error(`the install does not say which files of ${install.dir} are executable`);
      for (const [key, entry] of theirs) if (entry.kind === "file") entry.exec = zipped.has(key);
      for (const [key, entry] of mine) if (entry.kind === "file") entry.exec = zipped.has(key) || binTargets.has(`${location}/${key}`);
    }
    for (const key of [...mine.keys()]) {
      if (key.endsWith("/") && !theirs.has(key) && ![...mine.keys()].some((k) => k !== key && k.startsWith(key) && !k.endsWith("/"))) mine.delete(key);
    }
    const differing = [];
    for (const key of [...new Set([...mine.keys(), ...theirs.keys()])].sort(byBytes)) {
      const a = mine.get(key), b = theirs.get(key);
      if (!a || !b || a.kind !== b.kind || a.sha !== b.sha || a.target !== b.target) {
        differing.push(key);
      } else if (a.exec !== b.exec && !(a.exec && binTargets.has(`${location}/${key}`))) {
        differing.push(`${key} (executable in one, not the other)`);
      }
    }
    if (differing.length > 0) {
      // Yarn's node-modules linker owns a package's own node_modules
      // directory and empties it, so files a package ships there are in the
      // install's artifact and not in Yarn's tree.
      const emptied = differing.every((k) => k.startsWith("node_modules/") && !mine.has(k) && theirs.has(k));
      errors.push(`${location} (${locator}) differs from the install's ${install.dir}: ${differing.slice(0, 10).join(", ")}${emptied ? `; the package ships files in its own node_modules directory, which Yarn's node-modules linker empties, so the install's artifact of it cannot be its ${kind} tree` : ""}`);
      continue;
    }
    stores[target] = install.dir;
    if (kind === "hoisted") contents[target] = contentDigest(path.join(installRoot, installedAt[install.dir]));
    packages.push({
      path: location,
      target,
      name: manifest.name,
      version: manifest.version,
      locator,
      executables: [...mine].filter(([, v]) => v.kind === "file" && v.exec).map(([k]) => k).sort(byBytes),
      // The files Yarn's tree has executable and the install's directory
      // does not: the `.bin` targets Yarn makes executable. The store
      // artifact keeps the tarball's modes where an executor reports them,
      // so a consumer that runs these must make them executable itself.
      ...(kind === "hoisted" ? {madeExecutable: [...mine].filter(([k, v]) => v.kind === "file" && v.exec && !theirs.get(k).exec).map(([k]) => k).sort(byBytes)} : {}),
    });
  }
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => byBytes(a, b)));
  return {
    errors,
    packages,
    links: sorted(links),
    ...(kind === "hoisted" ? {bins: sorted(bins)} : {}),
    directories: [...directories].sort(byBytes),
    stores: sorted(stores),
    ...(kind === "hoisted" ? {contents: sorted(contents)} : {}),
  };
}

// The node-modules linker's settings, which the fork does not carry: a tree
// laid out without them would differ from the project's own without saying
// so.
const LINKER_SETTINGS = ["nmHoistingLimits", "nmSelfReferences", "nmMode"];

// The keys of `supportedArchitectures`.
const ARCHITECTURE_KEYS = ["os", "cpu", "libc"];

// What `production` and `hoisted` both refuse of the platform before any
// Yarn run. attribute: the attribute's name; tree: what it gives, for
// messages ("the production closure"); single: whether each of `os`, `cpu`
// and `libc` must be one named value, as a tree for one platform needs.
function architectureRefusals({attribute, tree, single, architectures}) {
  if (typeof single !== "boolean") throw new Error("architectureRefusals needs `single`, whether each architecture key must be one named value");
  const errors = [];
  const given = `\`${attribute}\``;
  if (Object.keys(architectures || {}).length === 0) {
    errors.push(`${given} is given without \`supported_architectures\`, which would make ${tree} the host's platform packages; name the architectures ${tree} is for in \`supported_architectures\``);
  } else {
    // Yarn takes a key that is not given as `current`, the host's.
    for (const key of ARCHITECTURE_KEYS) {
      if (!Object.hasOwn(architectures, key)) {
        errors.push(single
          ? `${given} is given and \`supported_architectures\` does not name \`${key}\`, which Yarn then takes as the host's; ${tree} is for one platform, so name exactly one \`os\`, \`cpu\` and \`libc\`, none of them \`current\``
          : `${given} is given and \`supported_architectures\` does not name \`${key}\`, which Yarn then takes as the host's, so ${tree} would depend on the host; name \`os\`, \`cpu\` and \`libc\`: \`["current"]\` to choose the host's${key === "libc" ? ", or \`[]\` where no libc applies, as on macOS (Yarn then leaves out every package with a libc condition, which is what \`current\` gives there)" : ""}`);
        continue;
      }
      const values = architectures[key];
      if (single && (!Array.isArray(values) || values.length !== 1 || values[0] === "current")) {
        errors.push(`${given} is given and \`supported_architectures\` names ${JSON.stringify(values)} for \`${key}\`; ${tree} is for one platform, the same whichever host fetches it, so name exactly one \`${key}\`, and not \`current\``);
      }
    }
  }
  return errors;
}

// What `production` and `hoisted` both refuse of the node-modules linker's
// settings before any Yarn run: the attribute's name, the project's
// .yarnrc.yml text or null, and each staged manifest by its directory.
function linkerRefusals({attribute, yarnrc, manifests, yaml}) {
  const errors = [];
  const given = `\`${attribute}\``;
  if (yarnrc !== null && yarnrc !== undefined) {
    const doc = parseSyml(yarnrc, yaml, ".yarnrc.yml");
    const layers = [doc];
    if (doc && typeof doc === "object" && typeof doc.onConflict === "string" && doc.value && typeof doc.value === "object") layers.push(doc.value);
    for (const setting of LINKER_SETTINGS) {
      if (layers.some((layer) => layer && typeof layer === "object" && Object.hasOwn(layer, setting))) {
        errors.push(`.yarnrc.yml sets ${setting}, a setting of the node-modules linker the install does not carry, so ${given} cannot lay the tree out as the project would`);
      }
    }
  }
  for (const [dir, manifest] of Object.entries(manifests).sort(([a], [b]) => byBytes(a, b))) {
    if (manifest && typeof manifest === "object" && Object.hasOwn(manifest, "installConfig")) {
      errors.push(`${dir === "." ? "" : dir + "/"}package.json sets installConfig, a setting of the node-modules linker the install does not carry, so ${given} cannot lay the tree out as the project would`);
    }
  }
  return errors;
}

// What is refused before any Yarn run when `production` is given, and the
// name each entry's workspace is given to Yarn by. production: the entries,
// workspace directories (`.` for the root). workspaces: the install's
// workspaces other than the root. architectures: the install's
// `supported_architectures`. yarnrc: the project's .yarnrc.yml text, or null.
// manifests: each staged manifest, by its workspace's directory.
function productionRefusals({production, workspaces, architectures, yarnrc, manifests, yaml}) {
  const errors = [];
  const names = {};
  if (production.length === 0) return {errors, names};
  errors.push(...architectureRefusals({attribute: "production", tree: "the production closure", single: false, architectures}));
  const seen = new Set();
  for (const entry of production) {
    if (seen.has(entry)) errors.push(`\`production\` names ${entry} more than once`);
    seen.add(entry);
  }
  const known = new Set([".", ...workspaces]);
  for (const entry of [...seen]) {
    if (!known.has(entry)) {
      errors.push(`\`production\` names ${entry}, which is not one of the install's workspaces (\`workspaces\`, or \`.\` for the root)`);
      continue;
    }
    const name = (manifests[entry] || {}).name;
    if (typeof name !== "string" || name === "") {
      errors.push(`${entry === "." ? "" : entry + "/"}package.json has no \`name\`, so Yarn cannot focus it for \`production\``);
      continue;
    }
    names[entry] = name;
  }
  errors.push(...linkerRefusals({attribute: "production", yarnrc, manifests, yaml}));
  return {errors, names};
}

// What is refused before any Yarn run when `production_cache` is true, for
// yarn_production_archive: architectures left to the host, and settings of the
// linker the archive uses that the install does not carry to it. Manifests it
// is given whole, `installConfig` among them.
function archiveRefusals({productionCache, architectures, yarnrc, yaml}) {
  if (!productionCache) return [];
  const attribute = "production_cache";
  return [
    ...architectureRefusals({attribute, tree: "an archive", single: false, architectures}),
    ...linkerRefusals({attribute, yarnrc, manifests: {}, yaml}),
  ];
}

// What is refused before any Yarn run when `hoisted` is true: `build`
// given at all, since the layout is the install's unbuilt store artifacts
// (design.md, "Built packages are refused"); what `production` refuses of the
// platform, with each of `os`, `cpu` and `libc` one named value, and of the
// linker's settings; and a workspace that declares `bin`, which Yarn's
// node-modules linker links only when the bin's file exists, which it does
// not in the manifests-only copy Yarn runs on, so the layout would lack the
// link a checkout's own install may have (design.md, "Workspace bins are
// refused").
function hoistedRefusals({hoisted, build, architectures, yarnrc, manifests, yaml}) {
  if (typeof hoisted !== "boolean") throw new Error("hoistedRefusals needs `hoisted`, true or false");
  if (!Array.isArray(build)) throw new Error("hoistedRefusals needs `build`, the names of the packages the install builds, as a list");
  if (!hoisted) return [];
  const errors = [];
  if (build.length > 0) {
    errors.push(`\`hoisted\` is given with \`build\` (${build.join(", ")}), and the hoisted layout cannot hold a built package: it is the install's unbuilt package artifacts, and a build's files would be checked against no Yarn run; give \`hoisted\` without \`build\``);
  }
  errors.push(
    ...architectureRefusals({attribute: "hoisted", tree: "the hoisted layout", single: true, architectures}),
    ...linkerRefusals({attribute: "hoisted", yarnrc, manifests, yaml}),
  );
  for (const [dir, manifest] of Object.entries(manifests).sort(([a], [b]) => byBytes(a, b))) {
    if (manifest && typeof manifest === "object" && Object.hasOwn(manifest, "bin")) {
      errors.push(`${dir === "." ? "" : dir + "/"}package.json declares \`bin\`, which \`hoisted\` cannot give: Yarn's node-modules linker links a workspace's bin only when its file exists, which it does not in the copy of the project's manifests Yarn lays the project out in, so the layout would lack the link`);
    }
  }
  return errors;
}

module.exports = {byBytes, parseYarnState, devirtualize, storeTarget, contentDigest, hoistedListing, deriveTree, deriveProduction, deriveHoisted, archiveRefusals, productionRefusals, hoistedRefusals};
