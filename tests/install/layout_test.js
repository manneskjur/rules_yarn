"use strict";
// The layout is derived from what rules_yarn's plugin reports of an install
// (plugin.cjs), and the links it produces must be the ones Yarn itself
// writes. Each case says what its expectation rests on (its witness):
//
// - the golden `.links.tsv` files: every symlink Yarn 4.18.0's pnpm linker
//   wrote for these projects, read back from disk with readlink when they
//   were recorded, before the plugin existed;
// - the `.layout.json` fixtures: the packages, their locations, executables
//   and locators, as the plugin reported them for installs of the same
//   projects by the same Yarn. They hold no links: a case's links are the
//   golden ones, so no expectation about links comes from the plugin's own
//   output (that the plugin reports the links Yarn wrote is held against
//   readlink by plugin_test.js, on live installs);
// - the cases' own synthetic layouts (`layoutOf`), for what no fixture holds,
//   with expectations from the rules the case states.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {deriveLayout, namePackages} = require("../../yarn/private/install/layout.js");

const data = (name) => path.join(__dirname, "testdata", name);
const golden = (name) => fs.readFileSync(data(`${name}.links.tsv`), "utf8").trim().split("\n")
  .map((line) => line.split("\t")).map(([p, target]) => ({path: p, target}));

// The layout the plugin reports, its links taken from the golden recording:
// each link's owner is the directory whose node_modules holds it (a store
// package's owner its `package` directory beside them), its target resolved
// under the project.
function installed(name) {
  const report = JSON.parse(fs.readFileSync(data(`${name}.layout.json`), "utf8"));
  const links = golden(name).map(({path: p, target}) => {
    const m = /^(?:(.*)\/)?node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(p);
    const above = m[1] ?? ".";
    const owner = above.startsWith("node_modules/.store/") ? `${above}/package` : above;
    return {owner, name: m[2], path: p, target: path.posix.normalize(path.posix.join(path.posix.dirname(p), target))};
  });
  return {...report, links};
}

const sortLinks = (links) => [...links].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

// A layout as the plugin reports one, for the cases no fixture holds:
// `workspaces` the root and workspace directories, `stores` each installed
// package by its store directory's name with its executables, `directories`
// each `link:` directory, and `links` each owner's dependencies, name to the
// location linked.
const storeOf = (slug) => `node_modules/.store/${slug}/package`;
function layoutOf({workspaces = ["."], stores = {}, directories = [], links = {}}) {
  const packages = [
    ...workspaces.map((w) => ({locator: `${w}@workspace:${w}`, devirtualized: `${w}@workspace:${w}`, location: w, linkType: "SOFT", workspace: true, disabled: false, bin: {}})),
    ...directories.map((d) => ({locator: `${d}@link:${d}`, devirtualized: `${d}@link:${d}`, location: d, linkType: "SOFT", workspace: false, disabled: false, bin: {}})),
    ...Object.entries(stores).map(([slug, bin]) => ({locator: `${slug}@npm:1.0.0`, devirtualized: `${slug}@npm:1.0.0`, location: storeOf(slug), linkType: "HARD", workspace: false, disabled: false, bin})),
  ];
  const out = [];
  for (const [owner, dependencies] of Object.entries(links)) {
    const modules = workspaces.includes(owner) ? (owner === "." ? "node_modules" : `${owner}/node_modules`) : `${path.posix.dirname(owner)}/node_modules`;
    for (const [name, target] of Object.entries(dependencies)) out.push({owner, name, path: `${modules}/${name}`, target});
  }
  return {packages, links: out};
}

test("every link Yarn writes for a project with patched and platform packages", () => {
  // Witness: the golden links, which are also the input's; this holds that the derivation keeps every one, relativised as Yarn wrote it.
  const layout = deriveLayout(installed("esbuild_typescript"));
  assert.deepEqual(sortLinks(layout.links), sortLinks(golden("esbuild_typescript")));
  assert.deepEqual(layout.projectLinks, []);
});

test("every link Yarn writes for workspaces with a peer dependency, workspace links held apart", () => {
  // Witness: the golden links; which one is a workspace link is read from the project's layout (packages/b is a workspace).
  const layout = deriveLayout(installed("workspaces_peers"));
  const all = golden("workspaces_peers");
  assert.deepEqual(sortLinks(layout.projectLinks), [{path: "packages/a/node_modules/b", target: "../../b", directory: "packages/b"}]);
  assert.deepEqual(sortLinks(layout.links), sortLinks(all.filter((l) => l.path !== "packages/a/node_modules/b")));
});

test("every package directory Yarn wrote is a package directory, platform packages Yarn disabled included", () => {
  // Witness: the golden links' self-links, against the fixture's package locations.
  // Each package the pnpm linker writes links to itself from beside its
  // directory (`<store>/node_modules/<name>` to `../package`, or two levels
  // up for a scoped name): those links, read from disk, name every one.
  const stores = golden("esbuild_typescript")
    .map(({path: p, target}) => path.posix.normalize(path.posix.join(path.posix.dirname(p), target)))
    .filter((p) => p.endsWith("/package"));
  const layout = deriveLayout(installed("esbuild_typescript"));
  assert.deepEqual([...layout.packages].sort(), [...new Set(stores)].sort());
  assert.ok(layout.packages.some((p) => p.includes("@esbuild-linux-x64-")) && layout.packages.some((p) => p.includes("@esbuild-win32-x64-")));
});

test("executables of the root's direct dependencies are linked under .bin, as Yarn reads each package's bin", () => {
  // Witness: the packages' published `bin` fields (esbuild 0.25.0: esbuild; typescript 5.6.3: tsc, tsserver).
  const layout = deriveLayout(installed("esbuild_typescript"));
  assert.deepEqual(sortLinks(layout.bins), [
    {path: "node_modules/.bin/esbuild", target: "../esbuild/bin/esbuild"},
    {path: "node_modules/.bin/tsc", target: "../typescript/bin/tsc"},
    {path: "node_modules/.bin/tsserver", target: "../typescript/bin/tsserver"},
  ]);
});

test("each package location names its locator, and without its virtual part the locator its tarball is pinned for", () => {
  // Witness: Yarn's locator syntax (`<name>@virtual:<hash>#<reference>`) and the lockfile's resolutions.
  const layout = deriveLayout(installed("workspaces_peers"));
  const dom = Object.keys(layout.locators).find((p) => p.includes("/react-dom-virtual-"));
  assert.match(layout.locators[dom], /^react-dom@virtual:[0-9a-f]+#npm:18\.3\.1$/);
  assert.equal(layout.devirtualized[dom], "react-dom@npm:18.3.1");
  const number = Object.keys(layout.locators).find((p) => p.includes("/is-number-npm-"));
  assert.equal(layout.locators[number], "is-number@npm:7.0.0");
  assert.equal(layout.devirtualized[number], "is-number@npm:7.0.0");
});

test("a workspace's own executables are linked in that workspace", () => {
  const layout = deriveLayout(layoutOf({
    workspaces: [".", "packages/b"],
    stores: {"is-number-npm-7.0.0-x": {"is-num": "cli.js"}},
    links: {"packages/b": {"is-number": storeOf("is-number-npm-7.0.0-x")}},
  }));
  assert.deepEqual(layout.bins, [{path: "packages/b/node_modules/.bin/is-num", target: "../is-number/cli.js"}]);
});

for (const [why, bin] of [["climbs out of the package", {x: "../../evil.js"}], ["is absolute", {x: "/bin/sh"}], ["has a command name with a slash", {"a/b": "cli.js"}]]) {
  test(`a bin that ${why} is refused`, () => {
    const layout = layoutOf({stores: {tool: bin}, links: {".": {tool: storeOf("tool")}}});
    assert.throws(() => deriveLayout(layout), /bin/);
  });
}

test("a dependency path that leaves the project is refused", () => {
  const layout = layoutOf({links: {".": {evil: "../outside"}}});
  assert.throws(() => deriveLayout(layout), /outside/);
});

test("a command named __proto__ is a command like any other", () => {
  // As JSON.parse reads the plugin's output: an own key named __proto__.
  const layout = JSON.parse(JSON.stringify(layoutOf({stores: {p: {}}, links: {".": {p: storeOf("p")}}})).replace('"bin":{}}]', '"bin":{"__proto__":"cli.js"}}]'));
  assert.deepEqual(deriveLayout(layout).bins.map((b) => [b.path, b.target]), [["node_modules/.bin/__proto__", "../p/cli.js"]]);
});

// Each direct dependency of the root and of each workspace is a target holding
// what it reaches through Yarn's links; the layout records which installed
// packages and `.bin` entries that is.
test("each direct dependency reaches the installed packages Yarn links it to, each once; a workspace link is no dependency's", () => {
  // Witness: the packages' published dependencies (react 18.3.1 needs loose-envify, which needs js-tokens; react-dom adds scheduler) and the golden links' store names.
  const layout = deriveLayout(installed("workspaces_peers"));
  assert.deepEqual(layout.dependencies, [
    {path: "packages/a/node_modules/react", packages: [
      storeOf("js-tokens-npm-4.0.0-0ac852e9e2"), storeOf("loose-envify-npm-1.4.0-6307b72ccf"), storeOf("react-npm-18.3.1-af38f3c1ae"),
    ], bins: []},
    {path: "packages/a/node_modules/react-dom", packages: [
      storeOf("js-tokens-npm-4.0.0-0ac852e9e2"), storeOf("loose-envify-npm-1.4.0-6307b72ccf"), storeOf("react-dom-virtual-1137ace24f"),
      storeOf("react-npm-18.3.1-af38f3c1ae"), storeOf("scheduler-npm-0.23.2-6d1dd9c2b7"),
    ], bins: []},
    {path: "packages/b/node_modules/is-number", packages: [storeOf("is-number-npm-7.0.0-060086935c")], bins: []},
  ]);
  assert.deepEqual(layout.scopes, []);
});

test("a dependency cycle reaches both packages and ends", () => {
  const a = storeOf("a-npm-1.0.0-0000000000");
  const b = storeOf("b-npm-1.0.0-1111111111");
  const layout = layoutOf({
    stores: {"a-npm-1.0.0-0000000000": {}, "b-npm-1.0.0-1111111111": {}},
    links: {".": {a}, [a]: {a, b}, [b]: {a, b}},
  });
  assert.deepEqual(deriveLayout(layout).dependencies, [{path: "node_modules/a", packages: [a, b], bins: []}]);
});

test("scoped dependencies are grouped by scope, and a dependency keeps the .bin entries the install gives it", () => {
  const layout = deriveLayout(layoutOf({
    stores: {"@s-x-npm-1.0.0-0000000000": {}, "@s-y-npm-1.0.0-1111111111": {}, "tool-npm-1.0.0-2222222222": {tool: "cli.js", "tool-extra": "extra.js"}},
    links: {".": {"@s/x": storeOf("@s-x-npm-1.0.0-0000000000"), "@s/y": storeOf("@s-y-npm-1.0.0-1111111111"), tool: storeOf("tool-npm-1.0.0-2222222222")}},
  }));
  assert.deepEqual(layout.dependencies, [
    {path: "node_modules/@s/x", packages: [storeOf("@s-x-npm-1.0.0-0000000000")], bins: []},
    {path: "node_modules/@s/y", packages: [storeOf("@s-y-npm-1.0.0-1111111111")], bins: []},
    {path: "node_modules/tool", packages: [storeOf("tool-npm-1.0.0-2222222222")], bins: ["node_modules/.bin/tool", "node_modules/.bin/tool-extra"]},
  ]);
  assert.deepEqual(layout.scopes, [{path: "node_modules/@s", dependencies: ["node_modules/@s/x", "node_modules/@s/y"]}]);
});

test("a command two dependencies provide belongs to the first by name", () => {
  const layout = deriveLayout(layoutOf({
    stores: {"a-npm-1.0.0-0000000000": {run: "x.js"}, "b-npm-1.0.0-1111111111": {run: "x.js"}},
    links: {".": {b: storeOf("b-npm-1.0.0-1111111111"), a: storeOf("a-npm-1.0.0-0000000000")}},
  }));
  assert.deepEqual(layout.dependencies.map((d) => [d.path, d.bins]), [["node_modules/a", ["node_modules/.bin/run"]], ["node_modules/b", []]]);
});

test("a link a Bazel target name cannot hold is refused, naming it", () => {
  const layout = layoutOf({workspaces: [".", "my app"], stores: {"a-npm-1.0.0-0000000000": {}}, links: {"my app": {a: storeOf("a-npm-1.0.0-0000000000")}}});
  assert.throws(() => deriveLayout(layout), /the link "my app\/node_modules\/a" holds a character a Bazel target name cannot/);
});

test("every installed package's link to itself ends the walk where it starts", () => {
  // Witness: typescript 5.6.3 has no dependencies, so its walk is itself alone.
  const layout = deriveLayout(installed("esbuild_typescript"));
  for (const dependency of layout.dependencies) assert.equal(new Set(dependency.packages).size, dependency.packages.length);
  const typescript = layout.dependencies.find((d) => d.path === "node_modules/typescript");
  assert.equal(typescript.packages.length, 1);
});

test("a dependency name that is not `name` or `@scope/name` is refused", () => {
  for (const name of ["@foo", "a/b"]) {
    const layout = layoutOf({stores: {"a-npm-1.0.0-0000000000": {}}, links: {".": {[name]: storeOf("a-npm-1.0.0-0000000000")}}});
    assert.throws(() => deriveLayout(layout), /is not a package name/, name);
  }
});

test("links to a workspace and to a link: directory are project links, as Yarn writes them", () => {
  // Witness: the golden links and the project's manifests (backend links app and plain, the root rootplain).
  const layout = deriveLayout(installed("links"));
  assert.deepEqual(sortLinks(layout.projectLinks), [
    {path: "node_modules/rootplain", target: "../vendor/plain", directory: "vendor/plain"},
    {path: "packages/backend/node_modules/app", target: "../../app", directory: "packages/app"},
    {path: "packages/backend/node_modules/plain", target: "../../../vendor/plain", directory: "vendor/plain"},
  ]);
  assert.deepEqual(sortLinks(layout.projectLinks).map(({path: p, target}) => ({path: p, target})), sortLinks(golden("links")));
  assert.deepEqual(layout.links, []);
});

test("a workspace that a link: dependency also names keeps the links Yarn wrote for it", () => {
  // `backend` depends on `link:../app`, a package whose location is the
  // workspace `packages/app`, whose own dependencies are still its own.
  const left = storeOf("left-npm-1.0.0-abc");
  const layout = deriveLayout(layoutOf({
    workspaces: [".", "packages/app", "packages/backend"],
    directories: ["packages/app"],
    stores: {"left-npm-1.0.0-abc": {}},
    links: {"packages/app": {left}, "packages/backend": {app: "packages/app"}},
  }));
  assert.deepEqual(layout.links, [{path: "packages/app/node_modules/left", target: "../../../node_modules/.store/left-npm-1.0.0-abc/package"}]);
  assert.deepEqual(layout.projectLinks, [{path: "packages/backend/node_modules/app", target: "../../app", directory: "packages/app"}]);
});

// What the plugin reports is held to the shape the pnpm linker gives; any
// other is refused, not guessed at.
test("a layout without packages or links is refused", () => {
  for (const bad of [null, {}, {packages: []}, {links: []}]) assert.throws(() => deriveLayout(bad), /no packages or no links/);
});

test("two packages at one location are refused, naming both", () => {
  const layout = layoutOf({stores: {x: {}}});
  layout.packages.push({...layout.packages.at(-1), locator: "y@npm:1.0.0"});
  assert.throws(() => deriveLayout(layout), /x@npm:1\.0\.0 and y@npm:1\.0\.0 are both installed at node_modules\/\.store\/x\/package/);
});

test("an installed package outside node_modules is refused", () => {
  const layout = layoutOf({});
  layout.packages.push({locator: "x@npm:1.0.0", location: "vendor/x", linkType: "HARD", bin: {}});
  assert.throws(() => deriveLayout(layout), /x@npm:1\.0\.0 is installed at vendor\/x, which is not under node_modules/);
});

test("a link from a directory that is neither a workspace nor an installed package is refused", () => {
  const layout = layoutOf({stores: {x: {}}});
  layout.links.push({owner: "vendor", name: "x", path: "vendor/node_modules/x", target: storeOf("x")});
  assert.throws(() => deriveLayout(layout), /belongs to vendor, which is neither a workspace nor an installed package/);
});

test("a link to a directory that is neither an installed package nor a directory of the project is refused", () => {
  const layout = layoutOf({links: {".": {x: "node_modules/.store/x/package"}}});
  assert.throws(() => deriveLayout(layout), /dependency x of \. links to node_modules\/\.store\/x\/package, which is neither an installed package nor a directory of the project/);
});

test("a package of a link type other than HARD or SOFT is refused", () => {
  const layout = layoutOf({});
  layout.packages[0].linkType = "OTHER";
  assert.throws(() => deriveLayout(layout), /link type OTHER/);
});

// The plugin's report of an install whose packages are `stores`, each slug to
// its name, with the links Yarn's pnpm linker writes: each package's to itself,
// and those in `links`, `<owner's slug or workspace> <name> <target's slug>`.
function reported(stores, links) {
  const packages = Object.entries(stores).map(([slug, ident]) => ({locator: `${ident}@npm:${slug}`, devirtualized: `${ident}@npm:${slug}`, location: storeOf(slug), linkType: "HARD", workspace: false, ident, bin: {}}));
  const own = Object.entries(stores).filter(([slug, ident]) => !links.some((l) => l.startsWith(`${slug} ${ident} `))).map(([slug, ident]) => `${slug} ${ident} ${slug}`);
  return {
    packages: [{locator: "root@workspace:.", devirtualized: "root@workspace:.", location: ".", linkType: "SOFT", workspace: true, bin: {}}, ...packages],
    links: [...own, ...links].map((l) => l.split(" ")).map(([from, name, to]) => ({
      owner: from === "." ? "." : storeOf(from), name, path: `${from === "." ? "" : `node_modules/.store/${from}/`}node_modules/${name}`, target: storeOf(to),
    })),
  };
}

test("each package is at node_modules/<name> in its store directory, where Yarn has its link to itself, and links lead there", () => {
  const layout = deriveLayout(namePackages(reported({"left-1": "left", "s-in-1": "@s/in", "package-1": "package"}, [". left left-1", ". alias left-1", "left-1 @s/in s-in-1", "left-1 package package-1", "s-in-1 left left-1"])));
  assert.deepEqual(layout.packages, ["node_modules/.store/left-1/node_modules/left", "node_modules/.store/package-1/node_modules/package", "node_modules/.store/s-in-1/node_modules/@s/in"]);
  assert.deepEqual(sortLinks(layout.links), sortLinks([
    {path: "node_modules/left", target: ".store/left-1/node_modules/left"},
    {path: "node_modules/alias", target: ".store/left-1/node_modules/left"},
    {path: "node_modules/.store/left-1/node_modules/@s/in", target: "../../../s-in-1/node_modules/@s/in"},
    {path: "node_modules/.store/left-1/node_modules/package", target: "../../package-1/node_modules/package"},
    {path: "node_modules/.store/s-in-1/node_modules/left", target: "../../left-1/node_modules/left"},
  ]));
  assert.deepEqual(layout.dependencies.find((d) => d.path === "node_modules/left").packages, layout.packages);
});

test("a package that depends on another version of itself stays beside node_modules, where that version's link has its name", () => {
  const layout = deriveLayout(namePackages(reported({"own-1": "own", "own-2": "own", "user-1": "user"}, [". own own-2", "own-2 own own-1", "user-1 own own-2"])));
  assert.deepEqual(layout.packages, ["node_modules/.store/own-1/node_modules/own", "node_modules/.store/own-2/package", "node_modules/.store/user-1/node_modules/user"]);
  assert.deepEqual(sortLinks(layout.links), sortLinks([
    {path: "node_modules/own", target: ".store/own-2/package"},
    {path: "node_modules/.store/own-2/node_modules/own", target: "../../own-1/node_modules/own"},
    {path: "node_modules/.store/user-1/node_modules/own", target: "../../own-2/package"},
  ]));
});

test("a package that depends on a different package by its own name, an alias, stays too", () => {
  const {packages, links} = deriveLayout(namePackages(reported({"own-1": "own", "other-1": "other"}, [". own own-1", "own-1 own other-1"])));
  assert.deepEqual(packages, ["node_modules/.store/other-1/node_modules/other", "node_modules/.store/own-1/package"]);
  assert.ok(links.some((l) => l.path === "node_modules/.store/own-1/node_modules/own" && l.target === "../../other-1/node_modules/other"));
});

test("a dependency under another name, though it is the package's own by an alias, moves nothing", () => {
  // `own` depends on `npm:own@1` as `older`: its own name is free.
  const {packages} = deriveLayout(namePackages(reported({"own-1": "own", "own-2": "own"}, [". own own-2", "own-2 older own-1"])));
  assert.deepEqual(packages, ["node_modules/.store/own-1/node_modules/own", "node_modules/.store/own-2/node_modules/own"]);
});

test("a package that is not where Yarn's pnpm linker puts one is refused, naming it", () => {
  const report = reported({"left-1": "left"}, []);
  report.packages[1].location = "node_modules/left";
  assert.throws(() => namePackages(report), /left@npm:left-1 is installed at node_modules\/left, not in a directory of node_modules\/\.store/);
});

test("where Yarn put each package is kept, for its files are read there: the link it has to itself may be missing", () => {
  const report = reported({"left-1": "left"}, [". left left-1"]);
  report.links = report.links.filter(({owner}) => owner === ".");
  report.packages[1].location = report.links[0].target = "node_modules/.store/left-1/pkg";
  const layout = deriveLayout(namePackages(report));
  assert.deepEqual(layout.installedAt, {"node_modules/.store/left-1/node_modules/left": "node_modules/.store/left-1/pkg"});
});
