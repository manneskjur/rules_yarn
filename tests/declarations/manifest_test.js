"use strict";
// What yarn_declarations keeps of a package.json (manifest.js).

const test = require("node:test");
const assert = require("node:assert/strict");

const {declarationPath, moved, own, published} = require("../../yarn/private/declarations/manifest.js");

test("a source's path becomes its declaration's, and any other path stays", () => {
  for (const [from, to] of [
    ["./src/a.ts", "./src/a.d.ts"], ["src/a.tsx", "src/a.d.ts"], ["a.mts", "a.d.mts"], ["a.cts", "a.d.cts"],
    ["./src/*.ts", "./src/*.d.ts"], ["a.test.ts", "a.test.d.ts"],
    ["a.d.ts", "a.d.ts"], ["a.d.mts", "a.d.mts"], ["a.js", "a.js"], ["./*", "./*"], ["./package.json", "./package.json"], ["a.mtsx", "a.mtsx"],
  ]) assert.equal(declarationPath(from), to, from);
});

test("entry points name declarations at any depth, and subpaths and conditions stay", () => {
  assert.deepEqual(published({
    name: "p",
    exports: {".": {import: {types: "./src/i.ts", default: "./dist/i.js"}, require: ["./src/i.cts", null]}, "./x.ts": "./src/x.ts", "./off": null},
    imports: {"#in": "./src/in.tsx"},
    typesVersions: {"*": {testing: ["src/testing.ts"], "*": ["src/*"]}},
  }), {
    name: "p",
    exports: {".": {import: {types: "./src/i.d.ts", default: "./dist/i.js"}, require: ["./src/i.d.cts", null]}, "./x.ts": "./src/x.d.ts", "./off": null},
    imports: {"#in": "./src/in.d.ts"},
    typesVersions: {"*": {testing: ["src/testing.d.ts"], "*": ["src/*"]}},
  });
});

test("a source in main becomes types, unless types or typings says otherwise", () => {
  assert.deepEqual(published({main: "src/index.ts"}), {types: "src/index.d.ts"});
  assert.deepEqual(published({main: "src/index.ts", types: "src/t.ts"}), {types: "src/t.d.ts"});
  assert.deepEqual(published({main: "src/index.ts", typings: "t.d.ts"}), {typings: "t.d.ts"});
  assert.deepEqual(published({main: "dist/index.js"}), {main: "dist/index.js"});
});

test("the workspace's own copy keeps its entry points, and neither holds a field that resolves nothing", () => {
  const manifest = {name: "p", version: "1.0.0", type: "module", main: "src/index.ts", scripts: {build: "x"}, dependencies: {b: "2", a: "1"}, devDependencies: {c: "1"}, sideEffects: false};
  assert.deepEqual(own(manifest), {name: "p", type: "module", main: "src/index.ts", dependencies: {a: "*", b: "*"}});
  assert.deepEqual(published(manifest), {name: "p", type: "module", dependencies: {a: "*", b: "*"}, types: "src/index.d.ts"});
});

test("a package.json a source may import keeps every field", () => {
  const manifest = {version: "1.0.0", main: "src/index.ts", dependencies: {a: "1"}};
  assert.deepEqual(own(manifest, true), manifest);
  assert.deepEqual(published(manifest, {whole: true}), {version: "1.0.0", dependencies: {a: "1"}, types: "src/index.d.ts"});
});

test("an entry under root_dir is where out_dir puts it", () => {
  const at = (manifest, rootDir, outDir) => published(manifest, {move: (target) => moved(target, {rootDir, outDir})});
  assert.deepEqual(at({exports: {".": "./src/i.ts", "./b": "./dist/b.js", "./c": "./other/c.ts", "./package.json": "./package.json"}, imports: {"#x": "./src/x.ts", "#lib": "src"}}, "src", "dist"),
    {exports: {".": "./dist/i.d.ts", "./b": "./dist/b.js", "./c": "./other/c.d.ts", "./package.json": "./package.json"}, imports: {"#x": "./dist/x.d.ts", "#lib": "src"}});
  assert.deepEqual(at({main: "src/i.js"}, "src", "dist"), {main: "dist/i.js"});
  assert.deepEqual(at({main: "./i.ts", exports: {"./d": "./dist/d.js"}}, "", "dist"), {exports: {"./d": "./dist/d.js"}, types: "./dist/i.d.ts"});
  assert.deepEqual(at({types: "src/i.ts"}, "src", ""), {types: "i.d.ts"});
});

test("a pattern over whole file names serves a name with a source's extension", () => {
  const {exports} = published({exports: {"./*": {types: "./src/*", default: "./src/*"}, "./*.mts": "./m/*.mts", "./x/*": "./x/*.js"}});
  assert.deepEqual(exports["./*"], {types: "./src/*", default: "./src/*"});
  assert.deepEqual(exports["./*.tsx"], {types: "./src/*.d.ts", default: "./src/*.d.ts"});
  assert.equal(exports["./*.mts"], "./m/*.d.mts");
  assert.equal(exports["./x/*.ts"], undefined);
});
