"use strict";
// Compiles a workspace's TypeScript to declarations, for yarn_declarations:
//
//   node declarations.js @<arguments> --listing=<listing>
//
// The arguments are ../run/driver.js's (readArguments), and every path in them is
// an execution path. The driver builds a
// project root in scratch space as a package-script run does (../run/driver.js,
// buildProject): the workspace's own sources, the installed packages and
// Yarn's links between workspaces, and, for each workspace it depends on, that
// workspace's declarations and published package.json at its directory in
// place of its sources. It then runs the `tsc` of the TypeScript the workspace
// resolves, over a tsconfig that extends the given one. The outputs of `srcs`
// are copied out, each to its place in the workspace, with every file a
// declaration names by a relative path found and named where it is given
// (declarationText).

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {buildProject, copyExtra, copyWritable, readArguments, readListing, removeTree, RunError, storeOf} = require("../run/driver.js");
const {declarationPath, moved, published} = require("./manifest.js");

const DECLARATION = /\.d\.([^./]+\.)?[cm]?ts$/;
const TYPESCRIPT = /\.([cm]?ts|tsx)$/;
const JAVASCRIPT = /\.([cm]?js|jsx)$/;
// Beside the sources, under names no source has.
const RESERVED = ".rules-yarn-";

// The TypeScript the workspace declares, or else the root's. Yarn's pnpm linker,
// which lays the install out, links into a workspace's node_modules what that
// workspace declares and nothing else (PnpmLinker.ts, Yarn 4.18.0), so a link
// there is a declaration. One of a workspace between the two, inside whose
// directory this one is, Node.js would find too; it is no choice of this one's.
function findTypeScript(project, workspace) {
  for (const dir of new Set([path.join(project, workspace), project])) {
    const manifest = path.join(dir, "node_modules", "typescript", "package.json");
    if (!fs.existsSync(manifest)) continue;
    const {bin} = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (!bin || typeof bin.tsc !== "string") throw new RunError("the typescript package this workspace resolves has no `tsc` binary");
    return path.join(path.dirname(manifest), bin.tsc);
  }
  throw new RunError(`${workspace === "." ? "the root workspace" : `workspace ${workspace}`} resolves no typescript package; add it to that workspace's dependencies or the root's`);
}

// The options every compilation is given, over the consumer's: what is
// emitted and where, and nothing that would write state or a path of this
// run. `null` unsets an option the extended configuration sets, which would
// otherwise be refused beside these (TypeScript 5.6.3, tsconfig `extends`).
// Without output nothing is held to the rules of declarations.
function compilerOptions({outDir, rootDir, javascript, emit, isolatedDeclarations, skipLibCheck}) {
  return {
    noEmit: !emit,
    declaration: emit,
    ...(isolatedDeclarations && !emit ? {isolatedDeclarations: false} : {}),
    emitDeclarationOnly: emit && !javascript,
    // The driver decides which errors count (`counts`), and gives nothing
    // when one does.
    noEmitOnError: false,
    skipLibCheck: false,
    // Which saves the time of checking TypeScript's own.
    ...(skipLibCheck ? {skipDefaultLibCheck: true} : {}),
    // The install is links, and what a package depends on is found from where
    // its link leads.
    preserveSymlinks: false,
    composite: false,
    incremental: false,
    tsBuildInfoFile: null,
    declarationMap: false,
    mapRoot: null,
    ...(emit && javascript ? {} : {sourceMap: false, inlineSourceMap: false, inlineSources: false, sourceRoot: null}),
    outFile: null,
    declarationDir: null,
    outDir: emit ? outDir : null,
    rootDir: emit ? rootDir : null,
  };
}

// A tsconfig's JSON, which may hold comments and trailing commas.
function parseConfig(text) {
  const string = String.raw`"(?:\\.|[^"\\])*"`;
  const keep = (pattern) => (whole) => (whole.startsWith('"') ? whole : pattern);
  return JSON.parse(text.replace(/^\uFEFF/, "")
    .replace(new RegExp(String.raw`${string}|//[^\n]*|/\*[\s\S]*?\*/`, "g"), keep(" "))
    .replace(new RegExp(String.raw`${string}|,(?=\s*[}\]])`, "g"), keep("")));
}

const isFile = (file) => fs.statSync(file, {throwIfNoEntry: false})?.isFile() ?? false;

// The file an `extends` names, or null: by path, or in a package above where
// the configuration is, as `require` finds one.
function extended(from, specifier) {
  const named = (file) => [file, `${file}.json`, path.join(file, "tsconfig.json")].find(isFile) ?? null;
  if (/^\.{0,2}\//.test(specifier) || specifier === "." || specifier === "..") return named(path.resolve(path.dirname(from), specifier));
  const [name, subpath] = /^(@[^/]*\/[^/]*|[^/]*)(.*)$/.exec(specifier).slice(1);
  for (let dir = path.dirname(fs.realpathSync(from)); ; dir = path.dirname(dir)) {
    const root = path.join(dir, "node_modules", name);
    const manifest = manifestOf(root);
    const found = (manifest.exports === undefined ? null : matching(`.${subpath}`, entriesOf(manifest.exports, ["import"]), root, root))
      ?? (subpath === "" && typeof manifest.tsconfig === "string" ? named(path.join(root, manifest.tsconfig)) : null)
      ?? named(path.join(root, subpath));
    if (found !== null || dir === path.dirname(dir)) return found;
  }
}

// The `paths` in force and the directory they are relative to, with `baseUrl`,
// `customConditions`, `isolatedDeclarations`, `noImplicitAny`, `skipLibCheck` and
// `strict`, by `extends`' rules: a later configuration's replace an earlier's.
// What cannot be read is left for TypeScript to report.
function pathsOf(file, above = []) {
  if (above.includes(file)) return {};
  let config;
  try {
    config = parseConfig(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  const result = {};
  for (const specifier of [config?.extends ?? []].flat()) {
    const base = typeof specifier === "string" ? extended(file, specifier) : null;
    if (base !== null) Object.assign(result, pathsOf(base, [...above, file]));
  }
  const {baseUrl, customConditions, paths, ...rest} = config?.compilerOptions ?? {};
  for (const option of ["isolatedDeclarations", "noImplicitAny", "skipLibCheck", "strict"]) if (rest[option] !== undefined) result[option] = rest[option];
  if (customConditions !== undefined) result.customConditions = [customConditions ?? []].flat();
  if (typeof baseUrl === "string") result.baseUrl = path.resolve(path.dirname(file), baseUrl);
  if (paths !== null && typeof paths === "object") Object.assign(result, {paths, from: path.dirname(file)});
  return result;
}

// `paths` for this compilation, or nothing when the consumer's serve. One that
// names a dependency's source, `./packages/a/src/index.ts`, names a file that
// is not here, whose declaration is, maybe under the dependency's `out_dir`.
// TypeScript 5.4 to 6.0 ends in an internal error on finding a declaration
// where a source is named ("Debug Failure", from the check for
// `allowImportingTsExtensions`), so the declaration is named. If neither is
// here, TypeScript goes on to the package's name.
function pathsOverride({paths, from, baseUrl}, {project, directory, dependencies}) {
  if (paths === undefined) return {};
  // Where a dependency's file is given.
  const given = (file) => {
    const owner = dependencies.filter(({workspace}) => file.startsWith(`${path.join(project, workspace)}/`)).sort((a, b) => b.workspace.length - a.workspace.length)[0];
    if (owner === undefined) return file;
    const root = path.join(project, owner.workspace);
    return path.join(root, moved(path.relative(root, file), owner));
  };
  const result = {};
  let changed = false;
  for (const [pattern, targets] of Object.entries(paths)) {
    if (!Array.isArray(targets) || !targets.every((target) => typeof target === "string")) return {};
    result[pattern] = targets.flatMap((target) => {
      // The generated configuration, in the workspace's directory, is the one
      // `${configDir}` stands for.
      const file = path.resolve(baseUrl ?? from, target.replace("${configDir}", directory));
      const declaration = declarationPath(given(file));
      // A pattern whose `*` is, or starts with, a dependency's directory:
      // `packages/*/src/index.ts`.
      const [before, after] = file.split("*");
      if (after?.startsWith("/")) {
        for (const {workspace, rootDir, outDir} of dependencies) {
          const root = path.join(project, workspace);
          if (rootDir === outDir || !root.startsWith(before)) continue;
          const name = pattern.replace("*", root.slice(before.length));
          if (paths[name] !== undefined) continue;
          (result[name] ??= []).push(declarationPath(given(root + after)));
          changed = true;
        }
      }
      if (declaration === file || isFile(file)) return [file];
      changed = true;
      return target.includes("*") ? [declaration, file] : [declaration];
    });
  }
  return changed ? {paths: result} : {};
}

// The file that a name TypeScript wrote itself, for a type it inferred, leads to
// by `paths` or `baseUrl`, or null.
function byOption(specifier, {paths = {}, from, baseUrl}, directory) {
  return matching(specifier, paths, baseUrl ?? from, directory) ?? (baseUrl === undefined ? null : importedFile(path.resolve(baseUrl, specifier)));
}

// The same by the `imports` of the package.json, of which a dependent has its
// own, unless one of `customConditions` led there.
function byImports(specifier, {customConditions = []}, directory) {
  const {imports} = manifestOf(directory);
  const [file = null] = matches(specifier, entriesOf(imports), directory, directory);
  const [published = null] = matches(specifier, entriesOf(imports, customConditions), directory, directory);
  return file === null ? null : {file, byOption: file !== published};
}

function manifestOf(directory) {
  const file = path.join(directory, "package.json");
  return isFile(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

// `imports` or `exports` of a package.json as `paths` has them: each name with
// every file it may lead to, whatever the condition, but for those `without`.
function entriesOf(value = {}, without = []) {
  const files = (target) => (typeof target === "string" ? [target].filter((t) => t.startsWith("./")) : Object.entries(target ?? {}).filter(([condition]) => !without.includes(condition)).flatMap(([, t]) => files(t)));
  return Object.fromEntries(Object.entries(namesOf(value)).map(([name, target]) => [name, files(target)]));
}

// `exports` or `imports` by name, when it may give the package's own alone.
const namesOf = (value) => (typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).some((key) => /^[.#]/.test(key)) ? value : {".": value});

// The first of the files a name leads to, or null.
const matching = (...name) => matches(...name)[0] ?? null;

// The files there are, of the targets of the pattern of `paths` that matches.
function matches(specifier, paths, from, directory) {
  const {key, star} = patternOf(specifier, Object.keys(paths).filter((k) => Array.isArray(paths[k])));
  return (paths[key] ?? []).map((target) => importedFile(path.resolve(from, target.replace("${configDir}", directory).replace("*", () => star)))).filter((file) => file !== null);
}

// The name itself, or the pattern that matches it with the longest text before
// its `*`, and what the `*` stands for.
function patternOf(specifier, keys) {
  if (keys.includes(specifier)) return {key: specifier, star: ""};
  let best = {before: ""};
  for (const key of keys) {
    const [before, after] = key.split("*");
    if (after === undefined || specifier.length < key.length - 1 || !specifier.startsWith(before) || !specifier.endsWith(after)) continue;
    if (best.key === undefined || before.length > best.before.length) best = {key, before, star: specifier.slice(before.length, specifier.length - after.length)};
  }
  return best;
}

// The files TypeScript may write for a source, by its path without the
// directory they are written to (`getDeclarationEmitExtensionForPath`,
// `getOutputExtension`, TypeScript 5.6.3).
function outputsOf(file) {
  const [, stem, module, x] = /^(.*)\.([cm]?)[jt]s(x?)$/.exec(file);
  const scripts = x ? [`${stem}.js`, `${stem}.jsx`] : [`${stem}.${module}js`];
  return {declaration: `${stem}.d.${module}ts`, javascript: scripts.flatMap((f) => [f, `${f}.map`])};
}

// Type resolution looks in every node_modules above a file, and the scratch
// directory's own parents are the host's.
function refuseHostPackages(scratch) {
  for (let dir = path.dirname(scratch); ; dir = path.dirname(dir)) {
    const found = path.join(dir, "node_modules");
    if (fs.existsSync(found)) throw new RunError(`${found} is above the directory the compilation runs in, so TypeScript would take packages from it; remove it, or set TMPDIR elsewhere`);
    if (dir === path.dirname(dir)) return;
  }
}

// What TypeScript resolved each import to, from its own account
// (`--traceResolution`): by importing file, then by the name written there, each
// file it led to, which `import` and `require` may have apart, with whether an
// option of the tsconfig (`paths`, `baseUrl`, `customConditions`) led there. A
// name that led nowhere has none. Within an import, TypeScript may resolve
// others. A `types` reference is under the name `types=<name>`.
function resolutionsOf(trace, resolutions, {customConditions = []} = {}) {
  const open = [];
  // TypeScript accounts for a name once, and then says it has it.
  const byOptions = new Set();
  for (const line of trace.split("\n")) {
    const from = /^=+ Resolving module '(.*)' from '(.*)'\. =+$/.exec(line);
    const type = /^=+ Resolving type reference directive '(.*)', containing file '(.*)', root directory .* =+$/.exec(line);
    if (from !== null) open.push({name: from[1], importer: from[2], substituted: false, condition: false});
    else if (type !== null) open.push({name: `types=${type[1]}`, importer: type[2], substituted: false, condition: false});
    const last = open.at(-1);
    if (last === undefined) continue;
    const condition = /^(Matched '(?:exports|imports)'|Failed to resolve under) condition '(.*)'\.$/.exec(line);
    if (condition !== null && customConditions.includes(condition[2])) last.condition = condition[1].startsWith("Matched");
    else if (/^(?:Trying substitution '|'baseUrl' option is set to ')/.test(line)) last.substituted = true;
    else if (/^(?:Loading module '.*' from 'node_modules' folder|Using '(?:exports|imports)' subpath )/.test(line)) last.substituted = false;
    const to = /^=+ (?:Module name|(Type reference directive)) '(.*)' was (?:successfully resolved to '(.*?)'(?: with Package ID '.*')?(?:, primary: \w+)?|not resolved)\. =+$/.exec(line);
    if (to === null) continue;
    const name = to[1] === undefined ? to[2] : `types=${to[2]}`;
    const at = open.findLastIndex((o) => o.name === name);
    if (at === -1) continue;
    const {importer, substituted, condition: matched} = open.splice(at)[0];
    if (!resolutions.has(importer)) resolutions.set(importer, new Map());
    const names = resolutions.get(importer);
    if (!names.has(name)) names.set(name, []);
    if (to[3] === undefined) continue;
    const key = `${name}\0${to[3]}`;
    if (substituted || matched) byOptions.add(key);
    if (!names.get(name).some(({file}) => file === to[3])) names.get(name).push({file: to[3], byOption: byOptions.has(key)});
  }
}

// What tsc reports besides that account: each diagnostic, the lines that
// continue it among its text, its code, and the file it names, or null.
function diagnosticsOf(output) {
  const diagnostics = [];
  let last = null;
  for (const line of output.split("\n")) {
    const first = /^(?:(\S.*?)\(\d+,\d+\): )?(?:error|warning) TS(\d+): /.exec(line);
    if (first !== null) diagnostics.push((last = {file: first[1] ?? null, code: Number(first[2]), text: `${line}\n`}));
    else if (last !== null && /^\s+\S/.test(line)) last.text += `${line}\n`;
    else last = null;
  }
  return diagnostics;
}

// The files a source's `/// <reference path>`s name, which TypeScript reads
// only among the comments before any code.
function referencesOf(file) {
  if (!(TYPESCRIPT.test(file) || JAVASCRIPT.test(file)) || !isFile(file)) return [];
  const [head] = /^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*/.exec(fs.readFileSync(file, "utf8"));
  const lines = head.replace(/^(\s*\/\/.*)|\/\*[\s\S]*?\*\//gm, "$1");
  return [...lines.matchAll(/^\s*\/\/\/\s*<reference\s+path\s*=\s*["']([^"']+)["']/gm)].map(([, to]) => path.resolve(path.dirname(file), to));
}

// The nearest workspace above a file, or null; a package installed in one is
// not that workspace.
function workspaceOf(file, workspaces) {
  const found = workspaces.filter((dir) => file.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0];
  return found === undefined || file.slice(found.length).includes("/node_modules/") ? null : found;
}

// Refuses a source's import of a workspace that is here only because a
// dependency's declarations name it. A file the rule was given is its own,
// wherever it is.
function refuseUndeclared({resolutions, sources, config, project, workspaces}) {
  const direct = new Set([config.workspace, ...config.direct].map((w) => path.join(project, w)));
  const given = new Set([...sources, ...config.data].map(([relative]) => path.join(project, relative)));
  const errors = new Set();
  const refuse = (what, names) => {
    for (const [name, found] of names ?? []) {
      for (const {file} of found) {
        const workspace = given.has(file) ? null : workspaceOf(file, workspaces);
        if (workspace !== null && !direct.has(workspace)) errors.add(`${what} imports ${name.replace(/^types=/, "the types of ")}, which is ${workspace === project ? "the root workspace" : `workspace ${path.relative(project, workspace)}`}; add its declarations to \`deps\``);
      }
    }
  };
  for (const [source] of sources) refuse(source, resolutions.get(path.join(project, source)));
  // The `types` of the tsconfig, which TypeScript resolves from no file.
  for (const [importer, names] of resolutions) if (path.basename(importer) === "__inferred type names__.ts") refuse(config.tsconfig, names);
  if (errors.size > 0) throw new RunError(`a source imports a workspace that \`deps\` leaves out:\n  - ${[...errors].join("\n  - ")}`);
}

// The workspace's package.json for its own compilation: an entry that names an
// output names the source it comes from. A dependency's declarations that name
// this workspace, a source that imports it by its own name, and one that goes
// through an `imports` alias then all reach the same source, whose types are
// one thing; and no output has to be there.
function nameSources({directory, rootDir, outDir}) {
  if (rootDir === outDir) return;
  const file = path.join(directory, "package.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  const sources = (target) => {
    const dot = target.startsWith("./") ? "./" : "";
    const fromOut = path.relative(outDir, target);
    if (!inside(fromOut) || path.normalize(target) === "package.json" || (outDir === "" && inside(path.relative(rootDir, target)))) return [target];
    const at = path.join(rootDir, fromOut);
    const [, stem, module] = /^(.*?)(?:\.d)?\.([cm]?)[jt]sx?$/.exec(at) ?? [];
    const names = stem === undefined ? [at] : module ? [`${stem}.${module}ts`, `${stem}.d.${module}ts`, `${stem}.${module}js`] : [`${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`, `${stem}.js`, `${stem}.jsx`];
    const found = target.includes("*") ? names : names.filter((name) => isFile(path.join(directory, name))).slice(0, 1);
    return found.length === 0 ? [target] : [...found.map((name) => dot + name), ...(target.includes("*") ? [target] : [])];
  };
  const entries = (value) => {
    if (typeof value === "string") {
      const named = value.startsWith("./") ? sources(value) : [value];
      return named.length === 1 ? named[0] : named;
    }
    if (Array.isArray(value)) return value.flatMap(entries);
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, entries(v)]));
    return value;
  };
  for (const field of ["main", "types", "typings"]) if (typeof manifest[field] === "string") manifest[field] = sources(manifest[field])[0];
  for (const field of ["exports", "imports"]) if (manifest[field] !== undefined) manifest[field] = entries(manifest[field]);
  for (const paths of Object.values(manifest.typesVersions ?? {})) {
    for (const [key, targets] of Object.entries(paths)) if (Array.isArray(targets)) paths[key] = targets.flatMap(sources);
  }
  fs.writeFileSync(file, JSON.stringify(manifest));
}

const inside = (relative) => relative !== ".." && !relative.startsWith("../");

function run(config, platform = process.platform) {
  if (platform === "win32") throw new RunError("yarn_declarations compiles on Linux and macOS, not on Windows; build it for a Linux platform on a remote executor");
  const locate = (p) => path.resolve(p);
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rules-yarn-declarations-")));
  try {
    refuseHostPackages(scratch);
    const project = path.join(scratch, "project");
    const entries = readListing(fs.readFileSync(locate(config.listing), "utf8"), config.prefix);
    const installed = entries.find(({kind}) => kind === "store");
    const store = installed === undefined ? null : fs.realpathSync(storeOf(installed, locate(installed.execPath)));
    buildProject({
      project,
      entries,
      manifests: config.manifests,
      lockfile: null,
      extras: [...config.srcs, ...config.testSrcs, ...config.globals, ...config.data].map(([relative, file]) => [relative, locate(file)]),
      locate,
      mode: "action",
      workspaceName: null,
    });
    // Beside the links and the package.json each workspace's directory has.
    for (const {workspace, declarations} of config.dependencies) copyExtra(locate(declarations), path.join(project, workspace), workspace);
    const directory = path.join(project, config.workspace);
    const workspaces = [directory, ...config.dependencies.map(({workspace}) => path.join(project, workspace))];

    // TypeScript writes apart from every input, and the outputs are given
    // their places when they are copied out.
    nameSources({directory, rootDir: config.rootDir, outDir: config.outDir});
    for (const {workspace} of config.dependencies) pointAtSources(path.join(project, workspace), {directory, rootDir: config.rootDir, outDir: config.outDir});
    const rootDir = path.join(directory, config.rootDir);
    // TypeScript emits no program that has a source outside its `rootDir`, and
    // a test may be, as `test/` beside `src/`: then that is the workspace.
    const compiled = (relative) => !DECLARATION.test(relative) && (TYPESCRIPT.test(relative) || JAVASCRIPT.test(relative));
    const outside = (relative) => !inside(path.relative(rootDir, path.join(project, relative)));
    const emitRoot = config.testSrcs.some(([relative]) => compiled(relative) && outside(relative)) ? directory : rootDir;
    const written = path.join(directory, `${RESERVED}out`);
    const outDir = path.join(written, path.relative(emitRoot, rootDir));
    const layout = {config, project, directory, rootDir, outDir, locate};
    const sources = compiledSources(layout);

    // In the workspace's directory, where `typeRoots` and automatic `types`
    // are looked for.
    const tsconfig = path.join(directory, `${RESERVED}${crypto.randomBytes(8).toString("hex")}.json`);
    const toDirectory = (relative) => path.relative(directory, path.join(project, relative));
    const given = `./${toDirectory(config.tsconfig)}`.replace("./../", "../");
    const configured = pathsOf(path.join(project, config.tsconfig));
    const paths = pathsOverride(configured, {project, directory, dependencies: config.dependencies});
    const resolutions = new Map();
    const tsc = findTypeScript(project, config.workspace);
    // Under `skipLibCheck` TypeScript gives what a declaration names and
    // cannot find the type `any`, and says nothing. So declarations are
    // checked whatever the tsconfig says, and where it skips them the errors
    // dropped are those in a file that is no workspace's own source or
    // declaration, as an npm package's: a dependency's are seen here as this
    // workspace has them, with its options and its globals.
    const theirs = new Set([...config.globals, ...config.data, ...config.testSrcs].map(([relative]) => relative).filter((f) => DECLARATION.test(f)));
    const counts = ({file, code}) => {
      if (file === null || configured.skipLibCheck !== true || !DECLARATION.test(file)) return true;
      // An import for its effects, as of a style sheet, gives no type
      // ("Cannot find module or type declarations for side-effect import").
      if (code === 2882) return false;
      // An npm package's is where its link leads, outside the project.
      return !file.startsWith("../") && !path.isAbsolute(file) && !theirs.has(file);
    };
    const compile = (files, {emit, counted = counts, options = {}}) => {
      const named = files.map(([relative]) => toDirectory(relative));
      fs.writeFileSync(tsconfig, JSON.stringify({
        extends: given,
        // Named one by one, so that every source is compiled, whatever the
        // configuration would leave out. JavaScript is in `include`, from
        // which TypeScript takes it only under `allowJs`.
        files: named.filter((f) => TYPESCRIPT.test(f)),
        include: named.filter((f) => JAVASCRIPT.test(f)),
        exclude: [],
        references: [],
        compilerOptions: {...compilerOptions({outDir: written, rootDir: emitRoot, javascript: config.javascript !== null, emit, ...configured}), ...paths, ...options},
      }));
      const result = cp.spawnSync(process.execPath, [tsc, "--project", tsconfig, "--pretty", "false", "--traceResolution"], {
        cwd: project,
        env: {PATH: path.dirname(process.execPath), HOME: scratch, TMPDIR: scratch, TZ: "UTC", LANG: "C.UTF-8"},
        encoding: "utf8",
        maxBuffer: 1 << 30,
      });
      if (result.error) throw new RunError(`tsc could not be started: ${result.error.message}`);
      if (result.signal !== null) throw new RunError(`tsc was killed by ${result.signal}`);
      // A failure counts whole unless TypeScript says what each error is.
      const all = diagnosticsOf(result.stdout);
      const explained = [0, 1, 2].includes(result.status) && result.stderr === "" && (result.status === 0 || all.length > 0);
      const errors = explained ? all.filter(counted) : [{file: null, code: null, text: all.map(({text}) => text).join("") || result.stdout.slice(-4000)}];
      if (errors.length === 0) resolutionsOf(result.stdout, resolutions, configured);
      return {errors, dropped: explained ? all.filter((d) => !errors.includes(d)) : [], stderr: result.stderr};
    };
    // Diagnostics name the project's own paths, not this run's; a position in
    // the generated configuration is none in the consumer's.
    const report = ({errors, stderr}) => {
      const generated = path.basename(tsconfig).replaceAll(".", "\\.");
      process.stderr.write(`${errors.map(({text}) => text).join("")}${stderr}`.replaceAll(`${project}/`, "").replaceAll(`${path.relative(directory, outDir)}/`, config.outDir === "" ? "" : `${config.outDir}/`).replace(new RegExp(`[^\\s'"]*${generated}(\\(\\d+,\\d+\\))?`, "g"), config.tsconfig));
      return 1;
    };

    // One program checks and emits everything. TypeScript holds every source of
    // one that emits to the rules of declarations, which a test need not meet
    // and which no code tells from its other errors: so when only tests
    // have errors, a second program, which emits nothing, says what they are.
    const all = [...config.srcs, ...config.globals, ...config.testSrcs];
    const tests = new Set(config.testSrcs.map(([relative]) => relative));
    const first = compile(all, {emit: true});
    if (first.errors.length > 0) {
      if (!first.errors.every(({file}) => tests.has(file))) return report(first);
      const second = compile(all, {emit: false});
      if (second.errors.length > 0) return report(second);
    }
    // No option skips a syntax error, and TypeScript reports those of a program
    // alone when it has any. The ones a declaration may have are numbered from
    // 1000, 6000 and 17000 on, but so are some it does skip: where none of what
    // was dropped is surely that, TypeScript says, skipping them itself.
    if (first.dropped.length > 0 && first.dropped.every(({code}) => /^(?:1|6|17|18)\d{3}$/.test(code))) {
      const syntax = compile(all, {emit: false, counted: ({file}) => file === null || DECLARATION.test(file), options: {skipLibCheck: true}});
      if (syntax.errors.length > 0) return report(syntax);
    }
    // An import of a package that has no types gives `any`, an error only
    // under `noImplicitAny`. A dependent that does without is told of one in a
    // dependency's declarations, unless it declares the module itself.
    const untyped = (configured.noImplicitAny ?? configured.strict) !== true && [...resolutions].some(([importer, names]) => DECLARATION.test(importer) && ![directory, null].includes(workspaceOf(importer, workspaces)) && [...names.values()].flat().some(({file}) => JAVASCRIPT.test(file)));
    if (untyped) {
      const implicit = compile(all, {emit: false, counted: ({file, code}) => code === 7016 && DECLARATION.test(file) && ![directory, null].includes(workspaceOf(path.join(project, file), workspaces)), options: {noImplicitAny: true}});
      if (implicit.errors.length > 0) return report(implicit);
    }
    if (emitRoot !== rootDir) {
      // What TypeScript would say of a source that is no test, or that one
      // reaches. JSON it takes from anywhere.
      const reached = new Set(config.srcs.map(([relative]) => path.join(project, relative)));
      for (const file of reached) {
        for (const found of resolutions.get(file)?.values() ?? []) for (const to of found) reached.add(to.file);
        for (const to of referencesOf(file)) reached.add(importedFile(to) ?? to);
      }
      const strays = [...config.srcs, ...config.testSrcs, ...config.data].map(([relative]) => relative).filter((relative) => compiled(relative) && outside(relative) && inside(path.relative(directory, path.join(project, relative))) && reached.has(path.join(project, relative)));
      if (strays.length > 0) throw new RunError(`${strays.join(" and ")} would be given from outside \`root_dir\`, ${config.rootDir}; only a test may be there`);
    }
    refuseUndeclared({resolutions, sources: all, config, project, workspaces});
    copyOut({...layout, sources, configured: {...configured, ...paths}, resolutions, workspaces, scratch, store});
    return 0;
  } finally {
    removeTree(scratch);
  }
}

// Where a file of the workspace is given: one under `rootDir`, under `outDir`.
// Both paths are relative to the workspace, as is the result; a path outside
// it stays, and so does its package.json.
function place(relative, {rootDir, outDir}) {
  if (!inside(relative) || relative === "package.json") return relative;
  const fromRoot = path.relative(rootDir, relative);
  return inside(fromRoot) ? path.join(outDir, fromRoot) : relative;
}

// The sources TypeScript may write something for, each with those files'
// paths relative to `rootDir`: those of `srcs`, and of `data`, which a source
// may reach. Nothing says which of two files at one place a dependent should
// see, so that is refused, except that a declaration written by hand for
// JavaScript is what TypeScript takes for it.
function compiledSources({config, project, directory, rootDir}) {
  const written = new Map(config.srcs.map(([relative]) => [path.relative(rootDir, path.join(project, relative)), relative]).filter(([file]) => DECLARATION.test(file)));
  const sources = [];
  for (const [relative] of [...config.srcs, ...config.data]) {
    const file = path.relative(rootDir, path.join(project, relative));
    if (DECLARATION.test(file) || !(TYPESCRIPT.test(file) || JAVASCRIPT.test(file)) || !inside(file)) continue;
    const {declaration, javascript} = outputsOf(file);
    const other = written.get(declaration);
    if (other !== undefined && TYPESCRIPT.test(file)) {
      throw new RunError(`${relative} and ${other} both give the declaration of one module; leave one of them out`);
    }
    sources.push({file: path.relative(directory, path.join(project, relative)), declaration: other === undefined ? declaration : null, javascript: config.javascript === null ? [] : javascript});
  }
  return sources;
}

// The file a relative path that TypeScript wrote itself leads to, or null.
function importedFile(base) {
  const [, stem, module] = /^(.*)\.([cm]?)jsx?$/.exec(base) ?? [];
  const beside = (f, m = "") => (m ? [`${f}.${m}ts`, `${f}.d.${m}ts`] : [`${f}.ts`, `${f}.tsx`, `${f}.d.ts`]);
  return [...(stem === undefined ? [] : beside(stem, module)), ...(/\.(?:json|[cm]?[jt]sx?)$/.test(base) ? [base] : []), ...beside(base), base.replace(/\.([^./]+)$/, ".d.$1.ts"), `${base}.js`, `${base}.jsx`, ...beside(path.join(base, "index")), path.join(base, "index.js")].find(isFile) ?? null;
}

// Whether a path names the file as every mode has it, with its extension.
const named = (at, file) => {
  const stem = (f) => f.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");
  return at === file || (JAVASCRIPT.test(at) && stem(at) === stem(file)) || file === at.replace(/\.([^./]+)$/, ".d.$1.ts");
};

// Whether what `exports` gives a name leads there for every dependent, whatever
// its conditions are but for those `without`. A target there gets no extension
// and no index; `types` and `default` hold for each dependent, so what follows
// them does not count.
function leadsTo(target, file, at, without) {
  if (typeof target === "string") {
    return importedFile(at(target)) === file && named(at(target), file);
  }
  if (target === null || typeof target !== "object" || Array.isArray(target)) return false;
  for (const [condition, value] of Object.entries(target)) {
    if (without.includes(condition)) continue;
    if (!leadsTo(value, file, at, without)) return false;
    if (condition === "types" || condition === "default") return true;
  }
  return "import" in target && "require" in target;
}

// A declaration's text for a dependent. TypeScript leaves an import as the
// source has it, and writes a `/// <reference path>` relative to the output.
// A name that Node.js or the published package.json explains (a package, `#…`,
// the workspace's own) leads a dependent there too, and stays. One that an
// option of this workspace's tsconfig explains, which a dependent's may not
// have, and a relative path that no longer leads there, become the path to where
// the file TypeScript resolved is given. A file that a dependent would
// not get is an error: it would have the type `any` there, silently under
// `skipLibCheck`.
//
// `from` is the file as this run has it, `importer` the source it stands for,
// and `to` its place in the workspace.
function declarationText({text, from, importer, to, layout, given, inputs, globals, errors}) {
  const {config, project, directory, configured, resolutions, workspaces} = layout;
  const relativeTo = (file) => path.relative(directory, file);
  // Of a package, or of another workspace, whose declarations each dependent
  // has too.
  const elsewhere = (file) => !file.startsWith(`${project}/`) || file.includes("/node_modules/") || (![directory, null].includes(workspaceOf(file, workspaces)) && !inputs.has(file));
  // Whether a dependent has the file, or the declaration it compiles to.
  const has = (file) => {
    const relative = relativeTo(file);
    const source = !DECLARATION.test(relative) && (TYPESCRIPT.test(relative) || JAVASCRIPT.test(relative));
    return elsewhere(file) || given.has(place(source ? outputsOf(relative).declaration : relative, config));
  };
  const refuse = (what, file) => errors.push(`${to} ${what}, which is ${path.relative(project, file)}, and a dependent does not get that file; a file of the workspace that declarations name belongs in \`srcs\``);
  // Where a file is from the declaration, by an extension every mode takes.
  const pathTo = (file) => {
    const at = path.relative(path.dirname(to), place(relativeTo(file), config)).replace(/\.d(\.(?!ts$|mts$|cts$)[^./]+)\.ts$/, "$1").replace(/(?:\.d)?\.([cm]?)tsx?$/, ".$1js");
    return at.startsWith(".") ? at : `./${at}`;
  };
  // Whether the name is that of a package a dependent finds from here too, or
  // of its types, and the file one of that package's.
  const linked = (specifier, file) => {
    const name = specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
    const types = `@types/${name.replace(/^@(.*)\/(.*)$/, "$1__$2")}`;
    for (let dir = directory; ; dir = path.dirname(dir)) {
      if ([name, types].map((n) => path.join(dir, "node_modules", n)).some((at) => fs.existsSync(at) && fs.realpathSync(file).startsWith(`${fs.realpathSync(at)}/`))) return true;
      if (dir === project) return false;
    }
  };
  // Whether the package.json of the workspace a file is in gives it that name
  // too, as when `paths` repeats what a dependency's own says, and gives it no
  // other file by some condition.
  const explains = (specifier, file) => {
    const workspace = workspaceOf(file, workspaces);
    if (workspace === null || workspace === directory || !linked(specifier, file)) return false;
    const {name, main, types, typings, typesVersions, exports: entries} = manifestOf(workspace);
    if (typeof name !== "string" || typesVersions !== undefined || (specifier !== name && !specifier.startsWith(`${name}/`))) return false;
    // Without `exports`, whether a path in the package leads there differs from
    // one module mode to another.
    if (entries === undefined) return specifier === name && importedFile(path.join(workspace, types ?? typings ?? main ?? "index")) === file;
    const names = namesOf(entries);
    const {key, star} = patternOf(`.${specifier.slice(name.length)}`, Object.keys(names));
    return key !== undefined && leadsTo(names[key], file, (target) => path.join(workspace, target.replaceAll("*", () => star)), configured.customConditions ?? []);
  };
  // Whether the name is a path in the workspace by its own name, which leads a
  // dependent to where the source was.
  const left = (specifier, file) => {
    const {name, exports: entries} = manifestOf(directory);
    return entries === undefined && specifier.startsWith(`${name}/`) && workspaceOf(file, workspaces) === directory && place(relativeTo(file), config) !== relativeTo(file);
  };
  const rename = (specifier) => {
    const relative = /^\.{1,2}(\/|$)/.test(specifier);
    const base = path.resolve(path.dirname(importer), specifier);
    let found = resolutions.get(importer)?.get(specifier);
    if (found === undefined) {
      // TypeScript wrote it, for a type it inferred.
      const file = relative ? importedFile(base) : byOption(specifier, configured, directory);
      const own = file === null && specifier.startsWith("#") ? byImports(specifier, configured, directory) : null;
      found = file !== null ? [{file, byOption: true}] : own !== null ? [own] : [];
    }
    let missing = false;
    for (const {file} of found) {
      if (has(file)) continue;
      missing = true;
      // JavaScript has no types for the workspace either.
      if (!JAVASCRIPT.test(file)) refuse(`imports ${specifier}`, file);
    }
    if (missing || found.length === 0 || (!relative && found.every((f) => f.byOption && explains(specifier, f.file)))) return specifier;
    const [{file}] = found;
    if (relative) {
      // The same way from the declaration as from the source, and by the rules
      // every configuration has.
      const same = path.relative(path.dirname(importer), file) === path.relative(path.dirname(to), place(relativeTo(file), config));
      // Not every mode adds an extension, or an index.
      if (same && importedFile(base) === file && named(base, file)) return specifier;
    } else if (!found.some((f) => f.byOption || left(specifier, f.file))) {
      return specifier;
    } else if (file.includes("/node_modules/") || !file.startsWith(`${project}/`)) {
      if (!linked(specifier, file)) errors.push(`${to} imports ${specifier}, a name only the tsconfig gives a package, ${file.split("/node_modules/").at(-1)}, and a dependent does not find it by that name; import the package by its own name`);
      return specifier;
    }
    if (found.length > 1) {
      errors.push(`${to} imports ${specifier}, which is ${found.map((f) => path.relative(project, f.file)).join(" for one kind of import and ")} for another, and a dependent does not have that name; import each by its path`);
      return specifier;
    }
    return pathTo(file);
  };
  return withNames(text, rename, (reference) => {
    const file = path.resolve(path.dirname(from), reference);
    if (!isFile(file)) return reference;
    // A dependent that needs a global names its file itself.
    if (globals.has(file)) return null;
    if (!has(file)) refuse(`refers to ${reference}`, file);
    return path.relative(path.dirname(to), place(relativeTo(file), config));
  });
}

// A declaration's text with each name it imports, and each path of a
// `/// <reference path>`, as the functions give them; a reference given as null
// is left out. Strings and comments are told apart from code, so an example in a
// comment is not taken for an import.
function withNames(text, imported, referred) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g, (token, offset) => {
    const reference = /^(\/\/\/\s*<reference\s[^>]*?path\s*=\s*["'])([^"']+)(["'].*)$/s.exec(token);
    if (reference !== null) {
      const to = referred(reference[2]);
      return to === null ? "" : reference[1] + to + reference[3];
    }
    if (!/^["']/.test(token) || !/(?:\b(?:from|import|module)|\b(?:import|require)\s*\()\s*$/.test(text.slice(Math.max(0, offset - 64), offset))) return token;
    return token[0] + imported(token.slice(1, -1)) + token[0];
  });
}

// Points a dependency's declarations that name this workspace's by a path at the
// sources they were made from: the workspace compiles those, and its
// declarations are not here.
function pointAtSources(declarations, {directory, rootDir, outDir}) {
  if (rootDir === outDir) return;
  // Not through links, which lead from workspace to workspace, nor into this
  // one, when it is inside the dependency's directory.
  const walk = (dir) => fs.readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || at === directory ? [] : walk(at);
    return entry.isFile() && DECLARATION.test(entry.name) ? [at] : [];
  });
  for (const file of walk(declarations)) {
    const text = fs.readFileSync(file, "utf8");
    const source = (name) => {
      const named = path.resolve(path.dirname(file), name);
      const given = path.relative(path.join(directory, outDir), named);
      if (!name.startsWith(".") || !inside(given) || !inside(path.relative(directory, named))) return name;
      const at = path.join(directory, rootDir, given);
      if (importedFile(at) === null) return name;
      const relative = path.relative(path.dirname(file), at);
      return relative.startsWith(".") ? relative : `./${relative}`;
    };
    const changed = withNames(text, source, source);
    if (changed !== text) fs.writeFileSync(file, changed);
  }
}

// A script's text, its source map's paths relative to where it is given
// rather than to where TypeScript wrote it.
function scriptText(text, from, to) {
  const mapped = (json) => {
    const map = JSON.parse(json);
    if (map.sourceRoot) return json;
    return JSON.stringify({...map, sources: map.sources.map((source) => path.relative(path.dirname(to), path.resolve(path.dirname(from), source)))});
  };
  if (from.endsWith(".map")) return mapped(text);
  return text.replace(/(\n\/\/# sourceMappingURL=data:application\/json;base64,)([A-Za-z0-9+/=]+)\s*$/, (_, start, data) => start + Buffer.from(mapped(Buffer.from(data, "base64").toString())).toString("base64"));
}

// Copies out what `srcs` give. A test's outputs are left behind, so that no
// edit of a test changes them.
function copyOut(layout) {
  const {config, project, directory, rootDir, outDir, sources, scratch, store, locate} = layout;
  const errors = [];
  const read = (file) => fs.readFileSync(file, "utf8");
  const declarations = new Map();
  const scripts = new Map();
  for (const {file, declaration, javascript} of sources) {
    if (declaration !== null && isFile(path.join(outDir, declaration))) {
      declarations.set(path.join(config.outDir, declaration), {from: path.join(outDir, declaration), importer: path.join(directory, file)});
    }
    for (const script of javascript) if (isFile(path.join(outDir, script))) scripts.set(path.join(config.outDir, script), path.join(outDir, script));
  }
  // TypeScript writes nothing for a declaration written by hand, or for JSON
  // in a program of declarations.
  for (const [relative] of config.srcs) {
    if (!relative.endsWith(".json") && !DECLARATION.test(relative)) continue;
    const from = path.join(project, relative);
    const to = place(path.relative(directory, from), config);
    // A build's output among the sources would stand in for what is compiled.
    const other = declarations.get(to);
    if (other !== undefined) {
      errors.push(`${path.relative(project, other.importer)} and ${relative} both give ${to}; leave one of them out of \`srcs\``);
      continue;
    }
    declarations.set(to, {from, importer: from});
    if (config.javascript !== null && relative.endsWith(".json")) scripts.set(to, from);
  }
  // JSON of `data` that a source reaches, which it writes beside the scripts.
  if (config.javascript !== null) {
    for (const [relative] of config.data) {
      const file = path.relative(rootDir, path.join(project, relative));
      if (file.endsWith(".json") && inside(file) && isFile(path.join(outDir, file))) scripts.set(path.join(config.outDir, file), path.join(outDir, file));
    }
  }
  const given = new Set([...declarations.keys(), ...(config.manifestGiven ? ["package.json"] : [])]);
  const inputs = new Set([...config.srcs, ...config.data].map(([relative]) => path.join(project, relative)));
  const globals = new Set(config.globals.map(([relative]) => path.join(project, relative)));
  const write = (kind, to, text) => {
    if (text.includes(scratch) || text.includes(RESERVED) || (store !== null && text.includes(store))) {
      errors.push(`${to} holds a path of this run, which differs from one build to the next`);
    }
    const at = path.join(locate(config[kind]), to);
    fs.mkdirSync(path.dirname(at), {recursive: true});
    fs.writeFileSync(at, text);
  };
  for (const kind of ["declarations", "javascript"]) if (config[kind] !== null) fs.mkdirSync(path.join(locate(config[kind]), config.outDir), {recursive: true});
  for (const [to, {from, importer}] of declarations) {
    let text = read(from);
    if (DECLARATION.test(to)) text = declarationText({text, from, importer, to, layout, given, inputs, globals, errors});
    // One below the workspace's own, which gives a directory its module format
    // or its entry points.
    else if (path.basename(to) === "package.json") {
      const move = (target) => {
        const at = path.relative(path.dirname(to), place(path.relative(directory, path.resolve(path.dirname(from), target)), config));
        return target.startsWith(".") && !at.startsWith(".") ? `./${at}` : at;
      };
      text = `${JSON.stringify(published(JSON.parse(text), {whole: true, move}), null, 2)}\n`;
    }
    write("declarations", to, text);
  }
  for (const [to, from] of scripts) write("javascript", to, from.endsWith(".json") ? read(from) : scriptText(read(from), from, path.join(directory, to)));
  if (errors.length > 0) throw new RunError(`the declarations cannot be used:\n  - ${errors.join("\n  - ")}`);
}

// What run() takes, from the rule's arguments: a key with no file has none.
function configOf({dependencies, dependencyDeclarations = [], ...given}) {
  const declarations = new Map(dependencyDeclarations);
  return {data: [], globals: [], javascript: null, srcs: [], testSrcs: [], ...given, dependencies: dependencies.map((d) => ({...d, declarations: declarations.get(d.workspace)}))};
}

function main(argv) {
  let status;
  try {
    status = run(configOf(readArguments(argv)));
  } catch (e) {
    process.stderr.write(`rules_yarn: ${e instanceof RunError ? e.message : e.stack}\n`);
    status = 1;
  }
  process.exit(status);
}

if (require.main === module) main(process.argv.slice(2));

module.exports = {outputsOf, parseConfig, run};
