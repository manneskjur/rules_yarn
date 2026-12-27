"use strict";
// yarn_declarations' driver with a published TypeScript, one version a target:
// TYPESCRIPT is that package's package.json and, from TypeScript 7 on,
// TYPESCRIPT_NATIVE that of its package for this platform. Every configuration
// has `skipLibCheck`, as most projects do, under which a declaration that names
// what is not there gives `any` with no word. So a case asks for the errors of
// a dependent that misuses what a declaration gives it.

const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REPO = path.join(__dirname, "../..");
const PROGRAMS = ["yarn/private/declarations/declarations.js", "yarn/private/declarations/manifest.js", "yarn/private/run/driver.js", "yarn/private/run/plugin.cjs"];
const DRIVER = require(path.join(REPO, PROGRAMS[0]));
const {own, published, moved} = require(path.join(REPO, PROGRAMS[1]));

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "compile-")));
test.after(() => fs.rmSync(TMP, {recursive: true, force: true}));
const PREFIX = "../repo/";
const STORE = path.join(TMP, "store");
const TYPESCRIPT = path.dirname(process.env.TYPESCRIPT);
const {version: VERSION} = JSON.parse(fs.readFileSync(process.env.TYPESCRIPT, "utf8"));
const [MAJOR] = VERSION.split(".").map(Number);
// TypeScript finds its platform's package beside itself.
const PACKAGES = path.join(STORE, "ts/node_modules");
// Under runfiles each file is a link, which would lead it elsewhere.
function copyTree(from, to) {
  if (!fs.statSync(from).isDirectory()) return fs.copyFileSync(from, to);
  fs.mkdirSync(to, {recursive: true});
  for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name));
}
copyTree(TYPESCRIPT, path.join(PACKAGES, "typescript"));
if (MAJOR >= 7) {
  const native = process.env.TYPESCRIPT_NATIVE;
  copyTree(path.dirname(native), path.join(PACKAGES, JSON.parse(fs.readFileSync(native, "utf8")).name));
}

// The module modes this version has. `node10` is an error in 6 and gone in 7.
const MODES = {
  node16: {module: "node16"},
  nodenext: {module: "nodenext"},
  ...(MAJOR >= 5 ? {bundler: {module: "esnext", moduleResolution: "bundler"}} : {}),
  ...(MAJOR < 6 ? {node10: {module: "esnext", moduleResolution: MAJOR === 4 ? "node" : "node10"}} : {}),
};
const options = (extra = {}) => ({compilerOptions: {strict: true, target: "es2022", skipLibCheck: true, ...MODES.nodenext, ...extra}});

function write(file, content) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

// Compiles workspaces in order, each from those before it that it depends on,
// up to the first that fails. `packages` are npm packages, by name, and `links`
// the names the root's node_modules has for workspaces.
function compile(workspaces, {packages = {}, links = [], typescript = "node_modules/typescript", driver = DRIVER} = {}) {
  const root = fs.mkdtempSync(path.join(TMP, "case-"));
  const listing = [["store", `${PREFIX}node_modules/.store/ts`, path.join(STORE, "ts")]];
  const link = (at, to) => {
    const file = path.join(root, "links", at);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.symlinkSync(to, file);
    listing.push(["link", PREFIX + at, file], ["target", at, to]);
  };
  link(typescript, `${"../".repeat(typescript.split("/").length - 1)}node_modules/.store/ts/node_modules/typescript`);
  for (const [name, files] of Object.entries(packages)) {
    const directory = fs.mkdtempSync(path.join(STORE, "p-"));
    for (const [file, text] of Object.entries(files)) write(path.join(directory, "node_modules", name, file), text);
    listing.push(["store", `${PREFIX}node_modules/.store/${path.basename(directory)}`, directory]);
    link(`node_modules/${name}`, `${name.includes("/") ? "../" : ""}.store/${path.basename(directory)}/node_modules/${name}`);
  }
  const all = new Map(workspaces.map((w) => [w.name, {rootDir: "", outDir: "", deps: [], srcs: {}, tsconfig: options(), ...w, dir: w.dir ?? `packages/${w.name}`}]));
  for (const name of links) link(`node_modules/${name}`, `../${all.get(name).dir}`);
  for (const {dir, deps} of all.values()) for (const dep of deps) link(`${dir}/node_modules/${dep}`, `../${path.relative(dir, all.get(dep).dir)}`);
  const listed = write(path.join(root, "listing"), listing.map((l) => JSON.stringify(l)).join("\n"));
  const results = {};
  for (const [name, w] of all) {
    const at = (relative) => (w.dir === "." ? relative : `${w.dir}/${relative}`);
    const put = (files = {}) => Object.entries(files).map(([relative, text]) => [relative.replace(/^\/|^(?!\/)/, (slash) => (slash ? "" : at(""))), write(path.join(root, "in", name, relative), text)]);
    const manifest = {name, type: "module", exports: "./src/index.ts", dependencies: Object.fromEntries(w.deps.map((d) => [d, "*"])), ...w.manifest};
    const reached = [];
    const visit = (from) => all.get(from).deps.forEach((d) => { visit(d); if (!reached.includes(d) && all.get(d).dir !== w.dir) reached.push(d); });
    visit(name);
    const files = {own: write(path.join(root, "own", `${name}.json`), own(manifest)), published: write(path.join(root, "published", `${name}.json`), published(manifest, {move: (t) => moved(t, w)}))};
    const config = {
      data: [...put({"/tsconfig.json": w.tsconfig}), ...put(w.data)],
      declarations: path.join(root, "out", name),
      dependencies: reached.map((d) => ({declarations: results[d].directory, outDir: all.get(d).outDir, rootDir: all.get(d).rootDir, workspace: all.get(d).dir})),
      direct: w.deps.map((d) => all.get(d).dir),
      globals: put(w.globals), javascript: w.javascript ? path.join(root, "js", name) : null, listing: listed, manifestGiven: false,
      manifests: [[at("package.json"), files.own], ...reached.map((d) => [path.join(all.get(d).dir, "package.json"), results[d].manifest])],
      outDir: w.outDir, prefix: PREFIX, rootDir: w.rootDir, srcs: put(w.srcs), testSrcs: put(w.testSrcs), tsconfig: "tsconfig.json", workspace: w.dir,
    };
    const spawn = cp.spawnSync;
    const stderr = process.stderr.write;
    let errors = "";
    let runs = 0;
    let status;
    cp.spawnSync = (...args) => ((runs += 1), spawn(...args));
    process.stderr.write = (text) => ((errors += text), true);
    try {
      status = driver.run(config);
    } catch (e) {
      status = 1;
      errors += e.message;
    } finally {
      Object.assign(cp, {spawnSync: spawn});
      process.stderr.write = stderr;
    }
    results[name] = {status, errors, runs, directory: config.declarations, manifest: files.published, read: (file) => fs.readFileSync(path.join(config.declarations, file), "utf8")};
    if (status !== 0) break;
  }
  return results;
}

const succeeds = (result) => assert.equal(result.status, 0, result.errors);
const fails = (result, message) => {
  assert.ok(result !== undefined, "an earlier workspace failed");
  assert.notEqual(result.status, 0, "compiled");
  assert.match(result.errors, message);
};
// That `v`, a class instance or an interface, is what it is to a dependent, and
// nothing else is wrong there.
const MISUSED = /^packages\/c\/src\/index\.ts\(2,14\): error TS2322: Type '\w+' is not assignable to type 'string'\.\n$/;
const typed = (results) => {
  const failed = Object.entries(results).find(([name, {status}]) => name !== "c" && status !== 0);
  assert.equal(failed, undefined, failed && `${failed[0]}: ${failed[1].errors}`);
  fails(results.c, MISUSED);
};

const X = "export class X { n = 1 }\nexport const mk = () => new X();\n";
const c = (extra = {}) => ({name: "c", deps: ["a"], srcs: {"src/index.ts": 'import {v} from "a";\nexport const wrong: string = v;\n'}, ...extra});
const a = (index, extra = {}) => ({name: "a", ...extra, srcs: {"src/index.ts": index, "src/x.ts": X, ...extra.srcs}});

console.log(`TypeScript ${VERSION}: ${Object.keys(MODES).join(", ")}`);

for (const [from, mode] of Object.entries(MODES)) {
  // As the mode lets a source name a file: with no extension where it may.
  const extension = from.startsWith("node1") && from !== "node10" || from === "nodenext" ? ".js" : "";
  for (const [to, other] of Object.entries(MODES)) {
    test(`a ${from} workspace's declarations have their types to a ${to} dependent`, () => {
      const entry = to === "node10" ? {main: "./src/index.ts"} : {};
      const paths = {"@/*": ["./packages/a/src/*"]};
      const dependent = c({tsconfig: options(other)});
      const from_ = (name) => `import {mk} from "${name}";\nexport {X} from "${name}";\nexport const v = mk();\n`;
      typed(compile([a(from_(`./x${extension}`), {tsconfig: options(mode), manifest: entry}), dependent]));
      typed(compile([a(from_(`@/x${extension}`), {tsconfig: options({...mode, paths}), manifest: entry}), dependent]));
      if (from !== "node10") typed(compile([a(from_("#x"), {tsconfig: options(mode), manifest: {...entry, imports: {"#x": "./src/x.ts"}}}), dependent].map((w) => (to === "node10" ? {...w, tsconfig: options(mode)} : w))));
    });
  }
}

test("a directory's index and a hand-written declaration, named without an extension, have their types to a dependent that needs one", {skip: MODES.bundler === undefined}, () => {
  const tsconfig = options(MODES.bundler);
  typed(compile([a('import {mk} from "./sub";\nexport {X} from "./sub";\nexport const v = mk();\n', {tsconfig, srcs: {"src/sub/index.ts": X}}), c()]));
  typed(compile([a('export {v} from "./hand";\n', {tsconfig, srcs: {"src/hand.d.ts": 'import type {X} from "./x";\nexport declare const v: X;\n'}}), c()]));
});

test("a global that a dependent does not have fails it, naming the declaration; with the global it has its type", () => {
  const color = "interface Color { n: number }\n";
  const v = "export const v: Color = {n: 1};\n";
  const missing = /packages\/a\/src\/index\.d\.ts\(1,25\): error TS2304: Cannot find name 'Color'/;
  fails(compile([a(v, {srcs: {"src/ambient.d.ts": color}}), c()]).c, missing);
  fails(compile([a(v, {globals: {"/types/color.d.ts": color}}), c()]).c, missing);
  typed(compile([a(v, {globals: {"/types/color.d.ts": color}}), c({globals: {"/types/color.d.ts": color}})]));
});

test("a library that a dependency's declarations need and a dependent's configuration leaves out fails it", () => {
  const lib = (...names) => options({lib: ["es2022", ...names]});
  fails(compile([a("export const v: HTMLElement[] = [];\n", {tsconfig: lib("dom")}), c({tsconfig: lib()})]).c, /packages\/a\/src\/index\.d\.ts\(1,\d+\): error TS2304: Cannot find name 'HTMLElement'/);
});

test("skipLibCheck still skips what is not the workspaces' own, and nothing without it", () => {
  const packages = {broken: {"package.json": '{"name": "broken", "types": "index.d.ts"}', "index.d.ts": "export interface B { n: Missing }\nexport declare const b: B;\n"}};
  const w = (extra) => [{name: "a", srcs: {"src/index.ts": 'export {b} from "broken";\n'}, globals: {"/types/g.d.ts": "declare const g: AlsoMissing;\n"}, ...extra}];
  succeeds(compile(w(), {packages}).a);
  const {a: checked} = compile(w({tsconfig: options({skipLibCheck: false})}), {packages});
  fails(checked, /error TS2304: Cannot find name 'Missing'/);
  fails(checked, /error TS2304: Cannot find name 'AlsoMissing'/);
});

test("skipLibCheck skips no syntax error, which makes any of what follows it", () => {
  const unread = {broken: {"package.json": '{"name": "broken", "types": "index.d.ts"}', "index.d.ts": "export declare const b: { n: number;\nexport declare function f<<T>(x: T): T;\n", "missing.d.ts": "export declare const m: Missing;\n"}};
  const both = 'export {b as v} from "broken";\nexport {m} from "broken/missing.js";\n';
  fails(compile([a(both)], {packages: unread}).a, /broken\/index\.d\.ts\(\d+,\d+\): error TS1\d{3}: /);
  fails(compile([a("export const v = G;\n", {globals: {"/types/g.d.ts": "declare const G {n: number};\n"}})]).a, /types\/g\.d\.ts\(1,\d+\): error TS1\d{3}: /);
});

test("skipLibCheck skips the errors of a declaration in data and of one that only tests have", () => {
  const broken = {"d.d.ts": "declare const g: Missing;\nexport declare const n: number;\n"};
  const index = 'export const v = 1;\n';
  succeeds(compile([a('import {n} from "../d.js";\nexport const v: number = n;\n', {data: broken})]).a);
  succeeds(compile([a(index, {testSrcs: broken})]).a);
  fails(compile([a(index, {srcs: broken})]).a, /packages\/a\/d\.d\.ts\(1,18\): error TS2304: Cannot find name 'Missing'/);
});

test("options are read from a configuration that a package gives by its `tsconfig` or its `exports`", () => {
  const broken = {"package.json": '{"name": "broken", "types": "index.d.ts"}', "index.d.ts": "export interface B { n: Missing }\nexport declare const b: B;\n"};
  const base = {compilerOptions: {skipLibCheck: true}};
  const {skipLibCheck, ...compilerOptions} = options().compilerOptions;
  for (const [name, cfg] of [
    ["cfg", {"package.json": {name: "cfg", tsconfig: "./base.json"}, "base.json": base}],
    // TypeScript 4 reads no `exports` for this.
    ...(MAJOR === 4 ? [] : [["cfg/base", {"package.json": {name: "cfg", exports: {"./base": "./tsconfig.base.json"}}, "tsconfig.base.json": base}]]),
    ...(MAJOR === 4 ? [] : [["@s/cfg/base", {"package.json": {name: "@s/cfg", exports: {"./*": {default: "./*.json"}}}, "base.json": base}]]),
    ["cfg/base.json", {"package.json": {name: "cfg"}, "base.json": base}],
    // As `require` finds it, whichever condition comes first.
    ...(MAJOR === 4 ? [] : [["cfg/base", {"package.json": {name: "cfg", exports: {"./base": {import: "./none.json", require: "./base.json"}}}, "none.json": {}, "base.json": base}]]),
  ]) {
    succeeds(compile([a('export {b as v} from "broken";\n', {tsconfig: {extends: name, compilerOptions}})], {packages: {broken, [name.startsWith("@") ? "@s/cfg" : "cfg"]: cfg}}).a);
  }
  // One that extends another package's, which is beside it in the store.
  const chain = {"package.json": {name: "cfg"}, "base.json": {extends: "other/base.json"}, "../other/package.json": {name: "other"}, "../other/base.json": base};
  succeeds(compile([a('export {b as v} from "broken";\n', {tsconfig: {extends: "cfg/base.json", compilerOptions}})], {packages: {broken, cfg: chain}}).a);
});

test("an import for its effects that a dependent cannot find is no error, since it has no type", () => {
  const w = a('import "./s.css";\nimport {mk} from "./x.js";\nexport {X} from "./x.js";\nexport const v = mk();\n', {data: {"src/s.css": "a {}"}, globals: {"/types/css.d.ts": 'declare module "*.css";\n'}});
  typed(compile([w, c()]));
});

test("a type from a package with no types fails a dependent that has none for it, strict or not", () => {
  const packages = {untyped: {"package.json": '{"name": "untyped", "main": "i.js"}', "i.js": ""}};
  const ambient = 'declare module "untyped" { export interface U { n: number } }\n';
  const w = a('import type {U} from "untyped";\nexport declare const v: U;\n', {globals: {"/types/u.d.ts": ambient}});
  for (const strict of [true, false]) {
    const tsconfig = options({strict});
    fails(compile([w, c({tsconfig})], {packages}).c, /packages\/a\/src\/index\.d\.ts\(1,\d+\): error TS7016: Could not find a declaration file for module 'untyped'/);
    typed(compile([w, c({tsconfig, globals: {"/types/u.d.ts": ambient}})], {packages}));
  }
});

test("a dependent that asks for links not to be followed has the same errors", () => {
  const tsconfig = options({preserveSymlinks: true});
  const color = {"/types/color.d.ts": "interface Color { n: number }\n"};
  fails(compile([a("export const v: Color = {n: 1};\n", {globals: color}), c({tsconfig})]).c, /packages\/a\/src\/index\.d\.ts\(1,25\): error TS2304: Cannot find name 'Color'/);
  const b = {name: "b", deps: ["a"], srcs: {"src/index.ts": 'export {v} from "a";\n'}};
  fails(compile([a("export const v = 1;\n"), b, {name: "c", deps: ["b"], tsconfig, srcs: {"src/index.ts": 'export {v} from "a";\n'}}], {links: ["a"]}).c, /imports a, which is workspace packages\/a; add its declarations to `deps`/);
});

// The driver with a change made to it.
function changed(from, to) {
  const root = fs.mkdtempSync(path.join(TMP, "changed-"));
  for (const file of PROGRAMS) write(path.join(root, file), fs.readFileSync(path.join(REPO, file), "utf8"));
  const driver = path.join(root, PROGRAMS[0]);
  const text = fs.readFileSync(driver, "utf8");
  assert.equal(text.split(from).length, 2, `the driver holds ${from} once`);
  fs.writeFileSync(driver, text.replace(from, () => to));
  return require(driver);
}

test("were TypeScript's account of its imports worded otherwise, the build would fail, not give any", () => {
  const paths = {"@/*": ["./packages/a/src/*"]};
  const alias = [a('import {mk} from "@/x.js";\nexport {X} from "@/x.js";\nexport const v = mk();\n', {tsconfig: options({paths})}), c()];
  const customConditions = ["source"];
  const conditional = [a('import {mk} from "#x";\nexport {X} from "#x";\nexport const v = mk();\n', {tsconfig: options({customConditions}), manifest: {imports: {"#x": {source: "./src/x.ts", default: "./none.js"}}}}), c()];
  typed(compile(alias));
  if (MODES.bundler) typed(compile(conditional));
  for (const [line, project] of [
    ["Trying substitution '", alias],
    ["Resolving module '", alias],
    ["(?:Module name|", alias],
    ...(MODES.bundler ? [["Matched '(?:exports|imports)'", conditional]] : []),
  ]) {
    const results = compile(project, {driver: changed(line, `Reworded ${line}`)});
    const last = Object.values(results).at(-1);
    assert.notEqual(last.status, 0, line);
    // Either it was right all the same, or the declaration is named.
    if (results.c !== undefined && !MISUSED.test(results.c.errors)) fails(results.c, /packages\/a\/src\/index\.d\.ts\(\d+,\d+\): error TS2307: Cannot find module '[@#]/);
  }
});

test("a name TypeScript writes for an inferred type leads a dependent to its file", () => {
  // It prefers a name to a path where a package.json lies between.
  const nested = {"src/lib/package.json": "{}", "src/lib/x.ts": X};
  const paths = {"@/*": ["./packages/a/src/*"]};
  for (const [name, extra] of [
    ["@/lib/x.js", {tsconfig: options({paths})}],
    ["#lib/x.js", {manifest: {imports: {"#*": "./src/*"}}}],
    ...(MODES.bundler ? [["#lib/x.js", {tsconfig: options({customConditions: ["source"]}), manifest: {imports: {"#*": {source: "./src/*", default: "./none/*"}}}}]] : []),
  ]) {
    // Named by another source, and by none.
    for (const from of [name, "./lib/x.js"]) {
      typed(compile([a('import {f} from "./f.js";\nexport const v = f();\n', {...extra, srcs: {"src/f.ts": `import {mk} from "${from}";\nexport const f = () => mk();\n`, ...nested}}), c()]));
    }
  }
});

test("a name two files of a directory import is each one's, though TypeScript looks it up once", () => {
  const text = 'export {X, mk} from "@/x.js";\n';
  const index = 'import {mk} from "./one.js";\nexport * from "./two.js";\nexport const v = mk();\n';
  typed(compile([a(index, {tsconfig: options({paths: {"@/*": ["./packages/a/src/*"]}}), srcs: {"src/one.ts": text, "src/two.ts": text}}), c()]));
});

test("a path by the workspace's own name leads a dependent to where the file is given", () => {
  const w = a('import {mk} from "a/src/x.js";\nexport {X} from "a/src/x.js";\nexport const v = mk();\n', {rootDir: "src", outDir: "dist", manifest: {exports: undefined, types: "./dist/index.d.ts"}});
  typed(compile([w, c()], {links: ["a"]}));
});

test("a dependency's declarations that name the workspace's outputs by a path have its sources' types", () => {
  const place = {rootDir: "src", outDir: "dist", manifest: {name: "a", exports: {".": {types: "./dist/index.d.ts"}}}};
  const x = "export class X { private n = 1 }\n";
  const kit = {name: "kit", deps: ["a"], tsconfig: options({paths: {"@a": ["./packages/a/src/index.ts"]}}), srcs: {"src/index.ts": 'import {X} from "@a";\nexport const mk = (): X => new X();\n'}};
  const tests = (type) => ({name: "a-tests", dir: "packages/a", deps: ["kit"], ...place, srcs: {"src/index.ts": x}, testSrcs: {"test/i.test.ts": `import {mk} from "kit";\nimport {X} from "../src/index.js";\nconst same: ${type} = mk();\n`}});
  succeeds(compile([{name: "a", ...place, srcs: {"src/index.ts": x}}, kit, tests("X")])["a-tests"]);
  fails(compile([{name: "a", ...place, srcs: {"src/index.ts": x}}, kit, tests("string")])["a-tests"], /packages\/a\/test\/i\.test\.ts\(3,7\): error TS2322: Type 'X' is not assignable/);
});

test("paths that name a dependency's source lead to its declaration", () => {
  const b = {name: "b", srcs: {"src/index.ts": X, "src/x.ts": "export const x = 1;\n"}};
  for (const [place, exports] of [[{}, "./src/index.ts"], [{rootDir: "src", outDir: "dist"}, {".": {types: "./dist/index.d.ts"}}]]) {
    const tsconfig = options({paths: {b: ["./packages/b/src/index.ts"], "b/*": ["./packages/b/src/*.ts"]}});
    typed(compile([{...b, ...place, manifest: {exports}}, {name: "a", deps: ["b"], tsconfig, srcs: {"src/index.ts": 'import {mk} from "b";\nimport {x} from "b/x";\nexport const n: number = x;\nexport const v = mk();\n'}}, c()]));
  }
});

test("an entry that names an output is the source to the workspace itself, and one class with it", () => {
  const w = {name: "a", rootDir: "src", outDir: "dist", manifest: {exports: {".": {types: "./dist/index.d.ts"}, "./x": "./dist/x.js"}, imports: {"#x": "./dist/x.js"}}};
  const x = "export class X { private n = 1 }\nexport const mk = () => new X();\n";
  const index = 'import {mk} from "#x";\nimport {X} from "a/x";\nimport {X as Same} from "./x.js";\nexport const v: X = mk();\nexport const same: Same = v;\n';
  typed(compile([{...w, srcs: {"src/index.ts": index, "src/x.ts": x}}, c()]));
});

test("tests cost no second compilation, outside root_dir or not, unless one of them has an error of its own", () => {
  const w = (testSrcs) => compile([a("export const v = 1;\n", {rootDir: "src", outDir: "dist", manifest: {exports: "./dist/index.js"}, testSrcs})]).a;
  const result = w({"test/i.test.ts": 'import {v} from "../src/index.js";\nconst n: number = v;\n', "src/i.test.ts": "export {};\n"});
  succeeds(result);
  assert.equal(result.runs, 1);
  assert.deepEqual(fs.readdirSync(path.join(result.directory, "dist")).sort(), ["index.d.ts", "x.d.ts"]);
  // What no declaration can describe.
  const undescribed = w({"test/i.test.ts": "export const A = class { private n = 1 };\n"});
  succeeds(undescribed);
  assert.equal(undescribed.runs, 2);
  assert.equal(undescribed.read("dist/index.d.ts"), result.read("dist/index.d.ts"));
  const wrong = w({"test/i.test.ts": 'import {v} from "../src/index.js";\nexport const n: string = v;\n'});
  fails(wrong, /^packages\/a\/test\/i\.test\.ts\(2,14\): error TS2322.*\n$/);
});

test("a source outside root_dir is refused, whatever the tests", () => {
  for (const testSrcs of [{}, {"test/i.test.ts": "export {};\n"}]) {
    fails(compile([a('export {y as v} from "../lib/y.js";\n', {rootDir: "src", outDir: "dist", srcs: {"lib/y.ts": "export const y = 1;\n"}, testSrcs})]).a, /packages\/a\/lib\/y\.ts.*(?:is not under `?'?rootDir|outside)/s);
  }
});

test("what only a test reaches may be outside root_dir, and JSON a source reaches, whatever the tests", () => {
  const place = {rootDir: "src", outDir: "dist", javascript: true, tsconfig: options({resolveJsonModule: true})};
  const data = {"test/helper.ts": "export const h = 1;\n", "test/fix.json": '{"q": 1}', "d.json": '{"q": 1}'};
  const helped = {"test/i.test.ts": 'import {h} from "./helper.js";\nimport q from "./fix.json" with {type: "json"};\nexport const n: number = h + q.q;\n'};
  // TypeScript 4 has no import attributes.
  const attributes = (files) => (MAJOR >= 5 ? files : Object.fromEntries(Object.entries(files).map(([f, text]) => [f, text.replace(' with {type: "json"}', "")])));
  succeeds(compile([a("export const v = 1;\n", {...place, data, testSrcs: attributes(helped)})]).a);
  const {index} = attributes({index: 'import q from "../d.json" with {type: "json"};\nexport const v: number = q.q;\n'});
  // TypeScript 4 refuses it itself, by `rootDir`.
  if (MAJOR >= 5) succeeds(compile([a(index, {...place, data})]).a);
  succeeds(compile([a(index, {...place, data, testSrcs: attributes(helped)})]).a);
  // One TypeScript does not read, after code or in a comment, leads nowhere.
  const unread = '/* /// <reference path="../test/helper.ts" /> */\nexport const v = `\n/// <reference path="../test/helper.ts" />\n/// <reference path="./gone.ts" />\n`;\n';
  succeeds(compile([a(unread, {...place, data, testSrcs: attributes(helped)})]).a);
  const refused = /packages\/a\/test\/helper\.ts.*(?:is not under `?'?rootDir|outside)/s;
  for (const source of ['export {h as v} from "../test/helper.js";\n', '/// <reference path="../test/helper.ts" />\nexport const v = 1;\n']) {
    for (const testSrcs of [{}, attributes(helped)]) fails(compile([a(source, {...place, data, testSrcs})]).a, refused);
    fails(compile([a(source, {...place, testSrcs: {"test/helper.ts": data["test/helper.ts"]}})]).a, refused);
  }
});

test("a typescript that only a workspace above declares is refused", () => {
  const [root, above] = ["node_modules/typescript", "packages/ui/node_modules/typescript"];
  const nested = {name: "a", dir: "packages/ui/a", srcs: {"src/index.ts": "export const v = 1;\n"}};
  succeeds(compile([nested], {typescript: root}).a);
  succeeds(compile([nested], {typescript: "packages/ui/a/node_modules/typescript"}).a);
  fails(compile([nested], {typescript: above}).a, /workspace packages\/ui\/a resolves no typescript package; add it to that workspace's dependencies or the root's/);
});
