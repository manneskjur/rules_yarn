"use strict";
// What TypeScript reads of a workspace's package.json, for yarn_declarations:
//
//   node manifest.js <package.json> <own.json> <published.json> <which whole> <root_dir> <out_dir>
//
// `own.json` is for compiling the workspace itself, and `published.json` for
// compiling its dependents, who are given its declarations and not its
// sources: there, each entry point that names a TypeScript source names the
// declaration emitted for it. Neither holds a field TypeScript does not
// resolve modules by, so an edit of any other, `scripts` or `version`, gives
// the same two files and reruns no compilation. A source may import its
// package.json, though: `<which whole>` is `none`, `own`, or `both` when the
// rule was given the file, and then every field is kept.

const fs = require("node:fs");

// The fields of TypeScript's module resolution, in Node.js's and the
// bundlers' modes (moduleNameResolver.ts, `PackageJsonPathFields` and
// `PackageJson`, TypeScript 5.6.3), and `name`, by which a workspace
// imports itself.
const RESOLUTION_FIELDS = ["name", "type", "main", "types", "typings", "typesVersions", "exports", "imports"];

// The fields whose names TypeScript reads to decide which packages a
// declaration may name for an inferred type (`getAllRuntimeDependencies`,
// TypeScript 5.6.3). It reads no version, so none is kept.
const DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];

// The declaration TypeScript emits for a source, by its extension
// (`getDeclarationEmitExtensionForPath`, TypeScript 5.6.3). A path that names
// no TypeScript source, a declaration included, is left as it is.
function declarationPath(target) {
  if (/\.d\.[cm]?ts$/.test(target)) return target;
  return target.replace(/\.(?:tsx?|([cm])ts)$/, (_, module = "") => `.d.${module}ts`);
}

// Where a dependent finds what an entry point names: what the workspace has
// under `rootDir` is given under `outDir`, as TypeScript writes it. A path
// under `outDir` says so already, and its package.json stays where it is.
function moved(target, {rootDir = "", outDir = ""}) {
  if (rootDir === outDir || /^(\.\/)?package\.json$/.test(target)) return target;
  const dot = target.startsWith("./") ? "./" : "";
  const file = target.slice(dot.length);
  const under = (path, dir) => dir === "" || `${path}/`.startsWith(`${dir}/`);
  if (file.startsWith("../") || !under(file, rootDir) || (under(file, outDir) && !under(rootDir, outDir))) return target;
  return dot + (outDir && `${outDir}/`) + file.slice(rootDir === "" ? 0 : rootDir.length + 1);
}

// Every string an entry point's value holds: conditions, subpaths and
// alternatives nest to any depth, and only values are paths into the package.
function mapTargets(value, change) {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((v) => mapTargets(v, change));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, mapTargets(v, change)]));
  }
  return value;
}

function own(manifest, whole = false) {
  if (whole) return {...manifest};
  const kept = {};
  for (const field of RESOLUTION_FIELDS) if (manifest[field] !== undefined) kept[field] = manifest[field];
  for (const field of DEPENDENCY_FIELDS) {
    const names = Object.keys(manifest[field] ?? {}).sort();
    if (names.length > 0) kept[field] = Object.fromEntries(names.map((name) => [name, "*"]));
  }
  return kept;
}

// A pattern over whole file names, `"./*": "./src/*"`, by which `<name>/a.ts`
// is the source `src/a.ts`: a pattern for each source extension, which TypeScript
// prefers as the longer, names the declaration.
function withSourcePatterns(entries) {
  if (entries === null || typeof entries !== "object" || Array.isArray(entries)) return entries;
  const added = {};
  for (const [key, value] of Object.entries(entries)) {
    if (!key.endsWith("*")) continue;
    let names = false;
    for (const extension of ["ts", "tsx", "mts", "cts"]) {
      const pattern = `${key}.${extension}`;
      const mapped = mapTargets(value, (target) => {
        if (!target.endsWith("*")) return target;
        names = true;
        return declarationPath(`${target}.${extension}`);
      });
      if (names && entries[pattern] === undefined) added[pattern] = mapped;
    }
  }
  return {...entries, ...added};
}

function published(manifest, {whole = false, move = (target) => target} = {}) {
  const change = (target) => declarationPath(move(target));
  const kept = own(manifest, whole);
  for (const field of ["types", "typings", "typesVersions", "exports"]) if (kept[field] !== undefined) kept[field] = mapTargets(kept[field], change);
  // An import may stand for another package, by its name.
  if (kept.imports !== undefined) kept.imports = mapTargets(kept.imports, (target) => (target.startsWith("./") ? change(target) : target));
  for (const field of ["exports", "imports"]) if (kept[field] !== undefined) kept[field] = withSourcePatterns(kept[field]);
  // `main` names what runs, so a source there becomes the package's `types`,
  // which TypeScript reads first.
  if (typeof kept.main === "string") {
    const declaration = change(kept.main);
    const main = move(kept.main);
    if (declaration === main) kept.main = main;
    else {
      delete kept.main;
      if (kept.types === undefined && kept.typings === undefined) kept.types = declaration;
    }
  }
  return kept;
}

function main([from, ownTo, publishedTo, whole, rootDir, outDir]) {
  const manifest = JSON.parse(fs.readFileSync(from, "utf8").replace(/^\uFEFF/, ""));
  const write = (to, value) => fs.writeFileSync(to, `${JSON.stringify(value, null, 2)}\n`);
  write(ownTo, own(manifest, whole !== "none"));
  write(publishedTo, published(manifest, {whole: whole === "both", move: (target) => moved(target, {rootDir, outDir})}));
}

if (require.main === module) main(process.argv.slice(2));

module.exports = {declarationPath, moved, own, published};
