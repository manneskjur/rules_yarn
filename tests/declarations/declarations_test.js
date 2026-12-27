"use strict";
// yarn_declarations' driver, with a stand-in `tsc` that writes what each case
// gives it, for what a real compilation cannot be made to do. The published
// TypeScript runs in //tests/integration:declarations_test.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {outputsOf, parseConfig, run} = require("../../yarn/private/declarations/declarations.js");

function write(file, content) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, content);
  return file;
}

// Runs the driver on workspace packages/a, whose `tsc` runs `body` with the
// tsconfig it was given, its options and `emit(path, text)`.
function compile(body, extra = {}, typescript = {bin: {tsc: "tsc.js"}}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "declarations-")));
  const put = (pairs) => pairs.map(([relative, text]) => [relative, write(path.join(root, "in", relative), text)]);
  const prefix = "../repo/";
  const store = path.join(root, "node_modules/.store");
  const listing = [];
  if (typescript) {
    write(path.join(store, "typescript/package/package.json"), JSON.stringify(typescript));
    write(path.join(store, "typescript/package/tsc.js"), `
      const fs = require("fs"), path = require("path");
      const file = process.argv[process.argv.indexOf("--project") + 1];
      const config = JSON.parse(fs.readFileSync(file, "utf8")), options = config.compilerOptions;
      const emit = (name, text) => { const to = path.join(options.outDir, name); fs.mkdirSync(path.dirname(to), {recursive: true}); fs.writeFileSync(to, text); };
      (${body})({file, config, options, emit});`);
    fs.symlinkSync(".store/typescript/package", path.join(root, "node_modules/typescript"));
    listing.push(["store", "node_modules/.store/typescript/package"], ["link", "node_modules/typescript", ".store/typescript/package"]);
  }
  for (const [at, to] of extra.links ?? []) {
    fs.mkdirSync(path.dirname(path.join(root, at)), {recursive: true});
    fs.symlinkSync(to, path.join(root, at));
    listing.push(["link", at, to]);
  }
  const config = {
    data: [["tsconfig.json", write(path.join(root, "in/tsconfig.json"), "{}")]],
    declarations: path.join(root, "out"), dependencies: [], direct: [], globals: [], javascript: null,
    listing: write(path.join(root, "listing"), listing.flatMap(([kind, p, to]) => [[kind, prefix + p, path.join(root, p)], ...(kind === "link" ? [["target", p, to]] : [])]).map((line) => JSON.stringify(line)).join("\n")),
    manifests: [["packages/a/package.json", write(path.join(root, "in/package.json"), "{}")]],
    outDir: "", prefix, rootDir: "",
    srcs: [["packages/a/src/i.ts", write(path.join(root, "in/i.ts"), "")]],
    testSrcs: [], tsconfig: "tsconfig.json", workspace: "packages/a",
    ...extra,
  };
  for (const attribute of ["srcs", "testSrcs"]) if (extra[attribute]) config[attribute] = put(extra[attribute]);
  if (extra.manifest) write(config.manifests[0][1], JSON.stringify(extra.manifest));
  if (extra.javascript) config.javascript = path.join(root, "js");
  return {status: run(config), js: () => fs.readdirSync(config.javascript, {recursive: true}).sort(), read: (name) => fs.readFileSync(path.join(config.declarations, name), "utf8"), names: () => fs.readdirSync(config.declarations, {recursive: true}).sort()};
}

test("what TypeScript writes for a source, by its extension", () => {
  for (const [file, declaration, first] of [["s/a.ts", "s/a.d.ts", "s/a.js"], ["s/a.test.tsx", "s/a.test.d.ts", "s/a.test.js"], ["a.mts", "a.d.mts", "a.mjs"], ["a.cjs", "a.d.cts", "a.cjs"], ["a.jsx", "a.d.ts", "a.js"]]) {
    assert.equal(outputsOf(file).declaration, declaration, file);
    assert.equal(outputsOf(file).javascript[0], first, file);
  }
});

test("a configuration may hold comments and trailing commas, and its strings are kept", () => {
  assert.deepEqual(parseConfig('\uFEFF{ // one\n "a": "x//y, }", /* two */ "b": ["/*",],\n}'), {a: "x//y, }", b: ["/*"]});
});

test("a declaration holding a path of the run is refused, naming it", () => {
  assert.throws(() => compile('({options, emit}) => emit("src/i.d.ts", `export * from "${options.outDir}/x";`)'), /src\/i\.d\.ts holds a path of this run/);
  assert.throws(() => compile('({emit}) => emit("src/i.d.ts", `export * from "${fs.realpathSync(path.join(process.cwd(), "node_modules/typescript"))}";`)'), /src\/i\.d\.ts holds a path of this run/);
});

test("tsc is told what is compiled and emitted, over the consumer's configuration, from the workspace's directory", () => {
  const {read} = compile(`({file, config, options, emit}) => emit("src/i.d.ts", JSON.stringify({
    beside: path.relative(process.cwd(), path.dirname(file)), extends: config.extends, include: config.include, exclude: config.exclude, files: config.files,
    options: {...options, outDir: null, rootDir: path.relative(process.cwd(), options.rootDir)}, env: Object.keys(process.env).filter((n) => !n.startsWith("__")).sort()}))`);
  const seen = JSON.parse(read("src/i.d.ts"));
  assert.equal(seen.beside, "packages/a");
  assert.equal(seen.extends, "../../tsconfig.json");
  assert.deepEqual([seen.include, seen.exclude, seen.files], [[], [], ["src/i.ts"]]);
  assert.equal(seen.options.rootDir, "packages/a");
  for (const [option, value] of Object.entries({noEmit: false, declaration: true, emitDeclarationOnly: true, noEmitOnError: false, skipLibCheck: false, incremental: false, composite: false, declarationMap: false, tsBuildInfoFile: null, sourceRoot: null})) assert.equal(seen.options[option], value, option);
  assert.deepEqual(seen.env, ["HOME", "LANG", "PATH", "TMPDIR", "TZ"]);
});

test("a tsc that fails gives nothing, and one that does not say why is not forgiven what else it says", () => {
  const skips = [["tsconfig.json", write(path.join(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "skips-")), "x"), '{"compilerOptions": {"skipLibCheck": true}}')]];
  const library = 'console.log("../store/x/i.d.ts(1,1): error TS2304: No.");';
  const exits = (body) => {
    const before = process.stderr.write;
    process.stderr.write = () => true;
    try {
      return compile(`({emit}) => { emit("src/i.d.ts", ""); ${body} }`, {data: skips});
    } finally {
      process.stderr.write = before;
    }
  };
  assert.equal(exits(`${library} process.exitCode = 2;`).status, 0);
  for (const body of ["process.exitCode = 2;", `${library} process.exitCode = 3;`, `${library} process.exitCode = 2; console.error("panic");`]) {
    const {status, names} = exits(body);
    assert.equal(status, 1, body);
    assert.throws(names, /ENOENT/);
  }
  assert.throws(() => exits('process.kill(process.pid, "SIGKILL");'), /tsc was killed by SIGKILL/);
});

test("a workspace that resolves no TypeScript, or one without tsc, is refused, naming it", () => {
  assert.throws(() => compile("() => {}", {}, null), /workspace packages\/a resolves no typescript package/);
  assert.throws(() => compile("() => {}", {}, {}), /has no `tsc` binary/);
});

const EMIT = `({config, options, emit}) => { if (!options.noEmit) for (const f of config.files) if (!f.endsWith(".d.ts")) { const at = path.relative(options.rootDir, path.resolve(path.dirname(file), f)).replace(/\\.tsx?$/, ""); emit(at + ".d.ts", ""); if (!options.emitDeclarationOnly) emit(at + ".js", ""); } }`;

test("a test's outputs are left behind, whatever a source beside it is called", () => {
  const {names} = compile(EMIT, {srcs: [["packages/a/src/c.ts", ""]], testSrcs: [["packages/a/src/c.json", "{}"], ["packages/a/src/c.test.ts", ""]]});
  assert.deepEqual(names(), ["src", "src/c.d.ts"]);
});

test("a hand-written declaration and JSON are given once, where a declaration of their directory is", () => {
  const srcs = [["packages/a/src/i.ts", ""], ["packages/a/src/g.d.ts", ""], ["packages/a/src/d.json", "{}"], ["packages/a/c.json", "{}"], ["packages/a/src/sub/package.json", '{"main": "./s.ts"}']];
  const {names, read, js} = compile(EMIT, {rootDir: "src", outDir: "dist", javascript: true, srcs});
  assert.deepEqual(names().filter((n) => /\./.test(n)), ["c.json", "dist/d.json", "dist/g.d.ts", "dist/i.d.ts", "dist/sub/package.json"]);
  assert.deepEqual(JSON.parse(read("dist/sub/package.json")), {types: "./s.d.ts"});
  assert.deepEqual(js().filter((n) => /\./.test(n)), ["c.json", "dist/d.json", "dist/i.js", "dist/sub/package.json"]);
});

test("a reference to a file a dependent does not get is refused, naming both", () => {
  const i = ["packages/a/src/i.ts", ""];
  const emitted = (text) => `({options, emit}) => { if (!options.noEmit) emit("src/i.d.ts", ${JSON.stringify(text)}); }`;
  const missing = (text, extra, message) => assert.throws(() => compile(emitted(text), {srcs: [i], ...extra}), message);
  const files = (pairs) => pairs.map(([relative, text]) => [relative, write(path.join(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "data-")), "x"), text)]);
  const data = files([["tsconfig.json", "{}"], ["packages/a/g.d.ts", ""], ["packages/a/src/d.json", "{}"]]);
  // As TypeScript writes one, relative to its output.
  const reference = '/// <reference path="../../g.d.ts" />\n';
  missing(reference, {data}, /src\/i\.d\.ts refers to \.\.\/\.\.\/g\.d\.ts, which is packages\/a\/g\.d\.ts, and a dependent does not get that file/);
  missing('import d from "./d.json";', {data}, /src\/i\.d\.ts imports \.\/d\.json, which is packages\/a\/src\/d\.json, and a dependent does not/);
  missing('export type D = typeof import("#d");', {data, manifest: {imports: {"#d": "./src/d.json"}}}, /src\/i\.d\.ts imports #d, which is packages\/a\/src\/d\.json/);
  assert.equal(compile(emitted('// import d from "./d.json"\nexport const s = \'from "./d.json"\';'), {srcs: [i], data}).status, 0);
  const {read} = compile(emitted(reference), {srcs: [i, ["packages/a/g.d.ts", ""]]});
  assert.equal(read("src/i.d.ts"), '/// <reference path="../g.d.ts" />\n');
  // A dependent that needs a global names its file itself.
  assert.equal(compile(emitted(reference), {srcs: [i], globals: files([["packages/a/g.d.ts", ""]])}).read("src/i.d.ts"), "\n");
});

test("a relative import names its file where out_dir leaves it", () => {
  const {read} = compile('({emit}) => emit("i.d.ts", `import c from "../c.json";\\nexport * from "./own.js";\\n`)', {rootDir: "src", outDir: "dist/types", srcs: [["packages/a/src/i.ts", ""], ["packages/a/src/own.d.ts", ""], ["packages/a/c.json", "{}"]]});
  assert.equal(read("dist/types/i.d.ts"), 'import c from "../../c.json";\nexport * from "./own.js";\n');
});

test("an import of a workspace that only a dependency brings, through a link above, is refused, naming it", () => {
  const b = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "b-"));
  write(path.join(b, "i.d.ts"), "");
  // The root links to it; the trace is TypeScript 5.6.3's.
  const body = `({options, emit}) => {
    console.log("======== Resolving module 'b' from '" + path.resolve("packages/a/src/i.ts") + "'. ========\\n======== Module name 'b' was successfully resolved to '" + path.resolve("packages/b/i.d.ts") + "'. ========");
    emit("src/i.d.ts", ""); }`;
  const extra = {dependencies: [{workspace: "packages/b", declarations: b, rootDir: "", outDir: ""}], srcs: [["packages/a/src/i.ts", 'import "b";']], links: [["node_modules/b", "../packages/b"]]};
  assert.throws(() => compile(body, extra), /packages\/a\/src\/i\.ts imports b, which is workspace packages\/b; add its declarations to `deps`/);
  assert.equal(compile(body, {...extra, direct: ["packages/b"]}).status, 0);
  assert.throws(() => compile(body, {...extra, links: [], srcs: [["packages/a/src/i.ts", 'import "../../b/i.js";']]}), /which is workspace packages\/b/);
});

// TypeScript 5.6.3's account of an import, and of those resolved within it.
const resolving = (from, name, to, within = "") => typeof name === "object" ? resolving(from, name.byOption, to, `console.log("Trying substitution './x', candidate module location: './x'.");`) : `console.log("======== Resolving module '${name}' from '" + path.resolve("${from}") + "'. ========");${within}console.log("======== Module name '${name}' was " + (${to === null} ? "not resolved." : "successfully resolved to '" + path.resolve("${to}") + "'.") + " ========");`;

test("an import that reaches such a workspace by an alias or by its directory is refused", () => {
  const b = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "b-"));
  write(path.join(b, "i.d.ts"), "");
  const extra = {dependencies: [{workspace: "packages/b", declarations: b, rootDir: "", outDir: ""}]};
  const i = "packages/a/src/i.ts";
  const to = "packages/b/i.d.ts";
  assert.throws(() => compile(`({emit}) => { ${resolving(i, "#b", to, resolving(i, "b", to))} emit("src/i.d.ts", ""); }`, extra), /imports #b, which is workspace packages\/b/);
  assert.throws(() => compile(`({emit}) => { ${resolving(i, "../../b", to)} emit("src/i.d.ts", ""); }`, extra), /imports \.\.\/\.\.\/b, which is workspace packages\/b/);
  const types = (file) => `console.log("======== Resolving type reference directive 'b', containing file '" + path.resolve("${file}") + "', root directory '/x'. ========"); console.log("======== Type reference directive 'b' was successfully resolved to '" + path.resolve("${to}") + "', primary: true. ========");`;
  assert.throws(() => compile(`({emit}) => { ${types(i)} emit("src/i.d.ts", ""); }`, extra), /packages\/a\/src\/i\.ts imports the types of b, which is workspace/);
  assert.throws(() => compile(`({emit}) => { ${types("packages/a/__inferred type names__.ts")} emit("src/i.d.ts", ""); }`, extra), /tsconfig\.json imports the types of b, which is workspace/);
  // Not an import of the workspace's own source.
  assert.equal(compile(`({emit}) => { ${resolving(to, "b", to)} emit("src/i.d.ts", ""); }`, extra).status, 0);
});

test("a declaration names the file TypeScript resolved, by its path where the name is the workspace's own", () => {
  const b = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "b-"));
  write(path.join(b, "i.d.ts"), "");
  write(path.join(b, "k.d.ts"), "");
  write(path.join(b, "package.json"), '{"name": "b", "exports": {".": "./i.js", "./two": {"import": "./i.js", "require": "./k.js"}, "./some": {"development": "./i.js", "default": "./none.js"}, "./esm": {"import": "./i.js"}, "./typed": {"types": "./i.d.ts", "default": "./none.js"}, "./as/*": "./*", "./with/*": "./*.js"}}');
  const i = "packages/a/src/i.ts";
  const srcs = [[i, ""], ["packages/a/src/sub/m.ts", ""], ["packages/a/src/sub/package.json", '{"main": "./m.ts"}'], ["packages/a/src/j.js", ""], ["packages/a/src/index.ts", ""]];
  const extra = {srcs, direct: ["packages/b"], dependencies: [{workspace: "packages/b", declarations: b, rootDir: "", outDir: ""}], links: [["packages/a/node_modules/b", "../../b"]]};
  const given = (name, ...to) => compile(`({emit}) => { for (const f of ["sub/m", "j", "index"]) emit("src/" + f + ".d.ts", ""); ${to.map((file) => resolving(i, name, file)).join("")} emit("src/i.d.ts", 'import "${name.byOption ?? name}";'); }`, extra).read("src/i.d.ts");
  const byOption = (name) => ({byOption: name});
  for (const [name, to, written] of [
    [byOption("@/sub"), "packages/a/src/sub/m.ts", "./sub/m.js"],
    ["./sub", "packages/a/src/sub/m.ts", "./sub/m.js"],
    [byOption("#/j"), "packages/a/src/j.js", "./j.js"],
    [".", "packages/a/src/index.ts", "./index.js"],
    // As rootDirs leads elsewhere.
    ["./m", "packages/a/src/sub/m.ts", "./sub/m.js"],
    [byOption("@lib/i"), "packages/b/i.d.ts", "../../b/i.js"],
    // Under the name of a package it has, which gives no such name, another
    // file by it, or another to some importers.
    [byOption("b/i"), "packages/b/i.d.ts", "../../b/i.js"],
    [byOption("b"), "packages/b/k.d.ts", "../../b/k.js"],
    [byOption("b/two"), "packages/b/i.d.ts", "../../b/i.js"],
    // `exports` adds no extension.
    [byOption("b/as/i"), "packages/b/i.d.ts", "../../b/i.js"],
    // Some dependents have no condition that leads there.
    [byOption("b/some"), "packages/b/i.d.ts", "../../b/i.js"],
    [byOption("b/esm"), "packages/b/i.d.ts", "../../b/i.js"],
    // As the package itself has it.
    [byOption("b/typed"), "packages/b/i.d.ts", "b/typed"],
    [byOption("b/with/i"), "packages/b/i.d.ts", "b/with/i"],
    [byOption("b"), "packages/b/i.d.ts", "b"],
    // What Node.js or the published package.json explains.
    ["a", "packages/a/src/index.ts", "a"],
    ["#own", "packages/a/src/index.ts", "#own"],
    ["#typescript", "node_modules/typescript/tsc.js", "#typescript"],
    ["b", "packages/b/i.d.ts", "b"],
    [byOption("typescript"), "node_modules/typescript/tsc.js", "typescript"],
    ["./s.css", null, "./s.css"],
  ]) assert.equal(given(name, to), `import "${written}";`, JSON.stringify(name));
  assert.equal(given("#both", "packages/a/src/index.ts", "packages/a/src/sub/m.ts"), 'import "#both";');
  assert.throws(() => given(byOption("@both"), "packages/a/src/index.ts", "packages/a/src/sub/m.ts"), /imports @both, which is packages\/a\/src\/index\.ts for one kind of import and packages\/a\/src\/sub\/m\.ts for another/);
  assert.throws(() => given(byOption("other"), "node_modules/typescript/tsc.js"), /imports other, a name only the tsconfig gives a package, typescript\/tsc\.js/);
});

test("a name keeps to what led to it, through TypeScript's cache, conditions and the package's own exports", () => {
  const srcs = ["i", "j", "x"].map((f) => [`packages/a/src/${f}.ts`, ""]);
  const data = [["tsconfig.json", write(path.join(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "paths-")), "x"), '{"compilerOptions": {"customConditions": ["source"]}}')]];
  const x = "packages/a/src/x.ts";
  const given = (name, trace) => compile(`({emit}) => { ${trace} for (const f of ["x", "i", "j"]) emit(f + ".d.ts", f === "x" ? "" : 'import "${name}";'); }`, {srcs, data, rootDir: "src", outDir: "dist", manifest: {name: "a"}});
  const log = (...lines) => lines.map((line) => `console.log(${JSON.stringify(line)});`).join("");
  const [i, j] = ["packages/a/src/i.ts", "packages/a/src/j.ts"];
  const cached = given("@/x", resolving(i, {byOption: "@/x"}, x) + resolving(j, "@/x", x, log("Resolution for module '@/x' was found in cache from location '/a/src'.")));
  assert.deepEqual(["dist/i.d.ts", "dist/j.d.ts"].map(cached.read), ['import "./x.js";', 'import "./x.js";']);
  const both = (name, within) => given(name, resolving(i, name, x, within) + resolving(j, name, x, within)).read("dist/i.d.ts");
  assert.equal(both("#x", log("Matched 'imports' condition 'source'.")), 'import "./x.js";');
  assert.equal(both("#x", log("Matched 'imports' condition 'source'.", "Failed to resolve under condition 'source'.")), 'import "#x";');
  assert.equal(both("a", log("Trying substitution './x', candidate module location: './x'.", "Using 'exports' subpath '.' with target './src/x.ts'.")), 'import "a";');
  // By its own name, at the path the source had.
  assert.equal(both("a/src/x", ""), 'import "./x.js";');
});

test("a dependency's declarations that name the workspace's outputs lead to its sources, and nothing is read through links", () => {
  // Every workspace linked to every one: a walk through links does not end.
  const names = [...Array(12).keys()].map((n) => `d${n}`);
  const dependencies = names.map((name) => {
    const declarations = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "d-"));
    write(path.join(declarations, "i.d.ts"), 'import "../a/dist/i.js"; import "a";');
    return {workspace: `packages/${name}`, declarations, rootDir: "", outDir: ""};
  });
  const root = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "d-"));
  write(path.join(root, "r.d.ts"), 'import "./packages/a/dist/i.js"; import "./packages/a/dist/none.js";');
  dependencies.push({workspace: ".", declarations: root, rootDir: "", outDir: ""});
  const links = names.flatMap((name) => names.map((other) => [`packages/${name}/node_modules/${other}`, `../../${other}`]));
  const body = '({emit}) => { const read = (f) => fs.readFileSync(f, "utf8"); emit("i.d.ts", JSON.stringify([read("packages/d3/i.d.ts"), read("r.d.ts")])); }';
  const {read} = compile(body, {dependencies, links, direct: names.map((name) => `packages/${name}`), rootDir: "src", outDir: "dist"});
  assert.deepEqual(JSON.parse(read("dist/i.d.ts")), ['import "../a/src/i.js"; import "a";', 'import "./packages/a/src/i.js"; import "./packages/a/dist/none.js";']);
});

test("a diagnostic is reported without TypeScript's account of its imports", () => {
  const before = process.stderr.write;
  let written = "";
  process.stderr.write = (text) => ((written += text), true);
  try {
    compile(`() => { ${resolving("packages/a/src/i.ts", "x", null)} console.log("packages/a/src/i.ts(1,1): error TS1: No.\\n  Why.\\nFile 'y' does not exist."); process.exit(1); }`);
  } finally {
    process.stderr.write = before;
  }
  assert.equal(written, "packages/a/src/i.ts(1,1): error TS1: No.\n  Why.\n");
});

test("a name that paths gives a file of the workspace is named by its path, since a dependent's paths are its own", () => {
  const data = [["tsconfig.json", write(path.join(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "paths-")), "x"), '{"compilerOptions": {"paths": {"@/*": ["./packages/a/src/*"], "other": ["./packages/a/none"]}}}')]];
  const srcs = [["packages/a/src/i.ts", ""], ["packages/a/src/sub/x.ts", ""]];
  const {read} = compile('({config, emit}) => { emit("sub/x.d.ts", ""); emit("i.d.ts", `export * from "@/sub/x.js"; export * from "@/sub/x"; import "other"; import "@/none.js";`); }', {data, srcs, rootDir: "src", outDir: "dist"});
  assert.equal(read("dist/i.d.ts"), 'export * from "./sub/x.js"; export * from "./sub/x.js"; import "other"; import "@/none.js";');
});

test("a stylesheet a declaration imports is left as it is, and one with a declaration beside it needs that", () => {
  const body = '({emit}) => emit("src/i.d.ts", `import "./s.css";`)';
  const srcs = [["packages/a/src/i.ts", ""], ["packages/a/src/s.css", ""]];
  assert.equal(compile(body, {srcs}).read("src/i.d.ts"), 'import "./s.css";');
  assert.deepEqual(compile(body, {srcs: [...srcs, ["packages/a/src/s.d.css.ts", ""]]}).names(), ["src", "src/i.d.ts", "src/s.d.css.ts"]);
});

test("a source at the place of another's declaration is refused, naming both", () => {
  assert.throws(() => compile('({emit}) => emit("i.d.ts", "")', {srcs: [["packages/a/src/i.ts", ""], ["packages/a/dist/i.d.ts", ""]], rootDir: "src", outDir: "dist"}), /packages\/a\/src\/i\.ts and packages\/a\/dist\/i\.d\.ts both give dist\/i\.d\.ts/);
});

test("a declaration may name the workspace's package.json when srcs holds it", () => {
  const body = '({emit}) => emit("i.d.ts", `import p from "./package.json";`)';
  assert.throws(() => compile(body, {srcs: [["packages/a/i.ts", ""]], outDir: "dist"}), /imports \.\/package\.json/);
  assert.equal(compile(body, {srcs: [["packages/a/i.ts", ""]], outDir: "dist", manifestGiven: true}).read("dist/i.d.ts"), 'import p from "../package.json";');
});

test("a source whose declaration is among the inputs is refused, naming both", () => {
  assert.throws(() => compile("() => {}", {srcs: [["packages/a/i.ts", ""], ["packages/a/i.d.ts", ""]]}), /packages\/a\/i\.ts and packages\/a\/i\.d\.ts both give the declaration of one module/);
});

test("a node_modules above the compilation is refused, naming it", () => {
  const host = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "host-")));
  fs.mkdirSync(path.join(host, "node_modules"));
  const before = process.env.TMPDIR;
  process.env.TMPDIR = host;
  try {
    assert.throws(() => compile("() => {}"), new RegExp(`${path.basename(host)}/node_modules is above the directory`));
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
});

test("on Windows itself the compilation is refused, saying where it runs", () => {
  assert.throws(() => run({}, "win32"), /compiles on Linux and macOS, not on Windows/);
});
