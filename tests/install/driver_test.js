"use strict";
// The driver's plan step reports every unreadable input as an error instead of
// throwing: a throw fails the repository fetch, and with it the pin target
// that repairs a bad pin file. The plan is Yarn's: the pinned Yarn reads the
// project through rules_yarn's plugin, and a plugin that cannot run fails the
// fetch, naming why.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const {plan, plugins, pluginOutput, reasonIn, withOutput, workspaces, yarnMessages} = require("../../yarn/private/install/driver.js");
const {OUTPUT_VERSION} = require("../../yarn/private/install/plugin.cjs");
const {Converter, checksumOf} = require("../../yarn/private/install/unpack.js");
const {tar} = require("./tarballs.js");

const PLUGIN = path.join(__dirname, "../../yarn/private/install/plugin.cjs");

const LOCK = "__metadata:\n  version: 10\n  cacheKey: 10c0\n\n\"root@workspace:.\":\n  version: 0.0.0-use.local\n  resolution: \"root@workspace:.\"\n  languageName: unknown\n  linkType: soft\n";

function configFor({packageJson = '{"name": "root"}', pins = '{"version": 1, "packages": {}}', lock = LOCK, writePins = true} = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "driver-"));
  const project = path.join(dir, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), packageJson);
  fs.writeFileSync(path.join(project, "yarn.lock"), lock);
  if (writePins) fs.writeFileSync(path.join(dir, "pins.json"), pins);
  return {
    project,
    pins: path.join(dir, "pins.json"),
    jsYaml: process.env.JS_YAML,
    yarn: process.env.YARN_JS,
    plugin: PLUGIN,
    installName: "npm",
    pinsFile: "yarn_pins.json",
    workspaces: [],
    build: [],
    production: [],
    hoisted: false,
    verifyLinks: true,
    projectPlugins: [],
    requests: {},
    unfetchedRequests: {},
    yarnVersion: "4.18.0",
    architectures: {},
    platforms: [],
    out: dir,
    paths: [[dir, "<install repository>"]],
  };
}

for (const [what, options, message] of [
  ["a pin file that is not JSON", {pins: "{"}, /the pin file cannot be read as JSON.*bazel run @npm_pin\/\/:pin/],
  ["a pin file with a merge's marks, of which the message quotes a line break", {pins: '{"version": 1, "packages":\n<<<<<<< HEAD\n{}}'}, /^the pin file cannot be read as JSON \(.*\); run `bazel run @npm_pin\/\/:pin`$/],
  ["an empty pin file", {pins: "\n"}, /^the pin file is empty; run `bazel run @npm_pin\/\/:pin`$/],
  ["a missing pin file", {writePins: false}, /the pin file does not exist; run `bazel run @npm_pin\/\/:pin`/],
  ["a package.json that is not an object", {packageJson: "null"}, /package\.json is not a JSON object/],
  ["a package.json that is not JSON", {packageJson: "{"}, /package\.json cannot be read as JSON/],
  ["a cache key that is not a string", {lock: LOCK.replace("cacheKey: 10c0", "cacheKey:\n    toString: bad")}, /`__metadata\.cacheKey` is missing or not a string/],
  ["a packageManager that is not a string", {packageJson: '{"name": "root", "packageManager": {"toString": "bad"}}'}, /`packageManager` is not a string/],
  ["a lockfile that is not YAML", {lock: '__metadata:\n  version: "10\n'}, /Yarn cannot read the project: /],
  ["conditions that cannot be parsed", {
    packageJson: '{"name": "root", "optionalDependencies": {"p": "npm:1.0.0"}}',
    lock: LOCK.replace("  languageName: unknown", '  dependencies:\n    p: "npm:1.0.0"\n  dependenciesMeta:\n    p:\n      optional: true\n  languageName: unknown') + '\n"p@npm:1.0.0":\n  version: 1.0.0\n  resolution: "p@npm:1.0.0"\n  conditions: garbage\n  languageName: node\n  linkType: hard\n',
    pins: JSON.stringify({version: 1, packages: {"p@npm:1.0.0": {url: "https://registry.example/p.tgz", integrity: "sha512-" + "A".repeat(86) + "=="}}}),
  }, /yarn\.lock entry p@npm:1\.0\.0 has conditions "garbage", which Yarn cannot read/],
]) {
  test(`${what} is reported, not thrown`, () => {
    const result = plan(configFor(options));
    assert.ok(result.errors.some((e) => message.test(e)), result.errors.join("\n"));
  });
}

test("a driver configuration that does not say whether the links are checked is refused", () => {
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}})});
  for (const verifyLinks of [undefined, null, "true"]) {
    const result = plan({...config, verifyLinks});
    assert.ok(result.errors.includes("the driver configuration gives `verifyLinks` as neither true nor false"), result.errors.join("\n"));
  }
});

// rules_yarn's plugin fails closed: the plan and the layout are taken only
// from the plugin, and a plugin that is missing, cannot load or wrote nothing
// fails the fetch, naming why, rather than leaving a step undone.
test("a missing plugin is refused before Yarn runs", () => {
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}})});
  for (const plugin of [path.join(config.out, "absent.cjs"), undefined]) {
    const result = plan({...config, plugin});
    assert.equal(result.errors.length, 1, result.errors.join("\n"));
    assert.match(result.errors[0], /^rules_yarn's Yarn plugin is not at /);
  }
});

test("a plugin Yarn cannot load fails the plan, with Yarn's reason", () => {
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}})});
  const plugin = path.join(config.out, "broken.cjs");
  fs.writeFileSync(plugin, 'throw new Error("this plugin is broken");\n');
  const result = plan({...config, plugin});
  assert.equal(result.errors.length, 1, result.errors.join("\n"));
  assert.match(result.errors[0], /^Yarn could not read the project for the install's checks: .*this plugin is broken.*\n/);
});

test("a plugin that writes no plan fails the plan", () => {
  // A plugin with the command, which does nothing.
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}})});
  const plugin = path.join(config.out, "silent.cjs");
  fs.writeFileSync(plugin, `module.exports = {name: "silent", factory: (require) => {
  const {BaseCommand} = require("@yarnpkg/cli");
  const {Option} = require("clipanion");
  class Plan extends BaseCommand {
    static paths = [["rules-yarn-plan"]];
    input = Option.String("--input");
    output = Option.String("--output");
    async execute() { return 0; }
  }
  return {commands: [Plan]};
}};
`);
  const result = plan({...config, plugin});
  assert.equal(result.errors.length, 1, result.errors.join("\n"));
  assert.match(result.errors[0], /^rules_yarn's Yarn plugin wrote no plan, so Yarn did not run it/);
});

test("the plugin's output is taken only when it is there and of this plugin's version", () => {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "output-"));
  const file = path.join(dir, "layout.json");
  assert.throws(() => pluginOutput(file, "layout", "Yarn's output"), /^Error: rules_yarn's Yarn plugin wrote no layout, so Yarn did not run it: Yarn's output$/);
  fs.writeFileSync(file, JSON.stringify({version: OUTPUT_VERSION + 1, packages: [], links: []}));
  assert.throws(() => pluginOutput(file, "layout", ""), /is not of version/);
  fs.writeFileSync(file, "{");
  assert.throws(() => pluginOutput(file, "layout", ""), /cannot be read as JSON/);
  fs.writeFileSync(file, JSON.stringify({version: OUTPUT_VERSION, packages: [], links: []}));
  assert.deepEqual(pluginOutput(file, "layout", ""), {version: OUTPUT_VERSION, packages: [], links: []});
});

// Whether a Yarn run lists the plugin and has it write the layout is said at
// every call, never left to a default.
const {installSettings} = require("../../yarn/private/install/driver.js");

test("the install's settings list the plugin and the layout path only when given, and refuse either left unsaid", () => {
  const given = installSettings({projectPlugins: [], requests: null, loopback: "http://127.0.0.1:9", architectures: {}, plugin: "/p.cjs", layout: "/l.json", platforms: [], verifyLinks: true});
  assert.deepEqual(given.plugins, [{path: "/p.cjs"}]);
  assert.equal(given.rulesYarnLayoutPath, "/l.json");
  assert.equal(given.rulesYarnVerifyLinks, true);
  assert.equal("rulesYarnRunLockfiles" in given, false);
  assert.equal(installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: "/p.cjs", layout: "/l.json", platforms: [], verifyLinks: true, runLockfiles: "/runs"}).rulesYarnRunLockfiles, "/runs");
  const none = installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: null, layout: null, verifyLinks: null});
  assert.equal("plugins" in none, false);
  assert.equal("rulesYarnLayoutPath" in none, false);
  assert.equal("rulesYarnVerifyLinks" in none, false);
  assert.equal("npmRegistryServer" in none, false);
  assert.equal(none.enableNetwork, false);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: "/p.cjs", verifyLinks: null}), /`layout` as a string or null/);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, layout: null, verifyLinks: null}), /`plugin` as a string or null/);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, architectures: {}, plugin: null, layout: null, verifyLinks: null}), /`loopback` as a string or null/);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: null, layout: "/l.json", platforms: [], verifyLinks: true}), /without the plugin/);
});

test("the install's settings say whether the hook checks the links whenever the layout is written, and refuse it left unsaid", () => {
  for (const verifyLinks of [true, false]) {
    assert.equal(installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: "/p.cjs", layout: "/l.json", platforms: [], verifyLinks}).rulesYarnVerifyLinks, verifyLinks);
  }
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: "/p.cjs", layout: "/l.json"}), /`verifyLinks` as true or false when the layout is written/);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: "/p.cjs", layout: "/l.json", platforms: [], verifyLinks: null}), /`verifyLinks` as true or false when the layout is written/);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: "/p.cjs", layout: "/l.json", verifyLinks: true}), /`platforms` as a list when the layout is written/);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: {}, plugin: "/p.cjs", layout: null, verifyLinks: false}), /`verifyLinks` as null when no layout is written/);
});

test("the install's settings name its architectures when it declares any, and refuse them left unsaid, which would leave Yarn the host's", () => {
  const named = {os: ["linux"], cpu: ["x64"], libc: ["glibc"]};
  assert.deepEqual(installSettings({projectPlugins: [], requests: null, loopback: null, architectures: named, plugin: null, layout: null, verifyLinks: null}).supportedArchitectures, named);
  for (const architectures of [{}, null]) {
    assert.equal("supportedArchitectures" in installSettings({projectPlugins: [], requests: null, loopback: null, architectures, plugin: null, layout: null, verifyLinks: null}), false);
  }
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, plugin: null, layout: null, verifyLinks: null}), /`architectures` as a mapping or null/);
  assert.throws(() => installSettings({projectPlugins: [], requests: null, loopback: null, architectures: ["linux"], plugin: null, layout: null, verifyLinks: null}), /`architectures` as a mapping or null/);
});

// What the repository rule adds for the install step, for a project without
// dependencies.
const NO_PACKAGES = {tarballs: {}, tarballPaths: {}, checksums: {}, standIns: {}};

// The install step run as Bazel runs it, with `config`; its errors.
function installErrors(config) {
  const file = path.join(config.out, "install_config.json");
  fs.writeFileSync(file, JSON.stringify(config));
  const tmp = path.join(config.out, "tmp");
  fs.mkdirSync(tmp, {recursive: true});
  const result = require("node:child_process").spawnSync(process.execPath, [require.resolve("../../yarn/private/install/driver.js"), "install", file], {encoding: "utf8", env: {TMPDIR: tmp}});
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(fs.readFileSync(path.join(config.out, "errors.json"), "utf8"));
}

test("an install after which the plugin wrote no layout fails, saying so, not as an unexpected failure", () => {
  // A plugin Yarn loads that has no hook: the install succeeds and nothing
  // reports what it laid out.
  // The lockfile as Yarn writes it, so that the immutable install passes.
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}}), lock: `# This file is generated by running "yarn install" inside your project.\n# Manual changes might be lost - proceed with caution!\n\n${LOCK}`});
  const plugin = path.join(config.out, "hookless.cjs");
  fs.writeFileSync(plugin, `const real = require(${JSON.stringify(PLUGIN)});
module.exports = {name: real.name, factory: (r) => ({...real.factory(r), hooks: {}})};
`);
  const errors = installErrors({...config, plugin, ...NO_PACKAGES});
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /^the install's layout cannot be taken from Yarn: rules_yarn's Yarn plugin wrote no layout, so Yarn did not run it/);
});

test("the install step carries `verifyLinks` to the plugin: on, a link Yarn did not write fails the install; off, it does not", () => {
  // rules_yarn's plugin, wrapped so that its hook first adds a link to the
  // root's node_modules that Yarn's model does not give.
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}}), lock: `# This file is generated by running "yarn install" inside your project.\n# Manual changes might be lost - proceed with caution!\n\n${LOCK}`});
  const plugin = path.join(config.out, "tampering.cjs");
  fs.writeFileSync(plugin, `const real = require(${JSON.stringify(PLUGIN)});
const fs = require("node:fs");
const path = require("node:path");
module.exports = {name: real.name, factory: (r) => {
  const own = real.factory(r);
  return {...own, hooks: {async afterAllInstalled(project, options) {
    const modules = path.join(project.cwd, "node_modules");
    fs.mkdirSync(modules, {recursive: true});
    fs.symlinkSync("..", path.join(modules, "extra"));
    return own.hooks.afterAllInstalled(project, options);
  }}};
}};
`);
  const on = installErrors({...config, plugin, ...NO_PACKAGES, verifyLinks: true});
  assert.match(on.join("\n"), /node_modules\/extra is on disk, but Yarn gives \. no dependency extra/);
  fs.rmSync(path.join(config.out, "errors.json"));
  // Off, the step takes the layout as it is on disk.
  assert.throws(() => installErrors({...config, plugin, ...NO_PACKAGES, verifyLinks: false}), {code: "ENOENT"});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config.out, "layout.json"), "utf8")).packages, []);
});

test("an install that would leave a stand-in unchecked, or hand on its checksum, fails", () => {
  const hash = "0".repeat(128);
  const lock = `# This file is generated by running "yarn install" inside your project.
# Manual changes might be lost - proceed with caution!

${LOCK.replace('  languageName: unknown', '  dependencies:\n    left: "npm:1.0.0"\n  languageName: unknown').replace('"root@', `"left@npm:1.0.0":
  version: 1.0.0
  resolution: "left@npm:1.0.0"
  checksum: 10c0/${hash}
  languageName: node
  linkType: hard

"root@`)}`;
  const packages = {
    ...NO_PACKAGES,
    tarballPaths: {"left@npm:1.0.0": ["/left/-/left-1.0.0.tgz"]},
    checksums: {"left@npm:1.0.0": `10c0/${hash}`},
    standIns: {"left@npm:1.0.0": "1.0.0"},
  };
  const config = () => configFor({packageJson: '{"name": "root", "dependencies": {"left": "npm:1.0.0"}}', pins: JSON.stringify({version: 1, packages: {}}), lock});
  const whole = config();
  assert.throws(() => installErrors({...whole, ...packages}), {code: "ENOENT"});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(whole.out, "layout.json"), "utf8")).packages.map((p) => [p.tarball, p.checksum]), [["left@npm:1.0.0", `10c0/${hash}`]]);

  const more = {...packages, tarballPaths: {...packages.tarballPaths, "right@npm:1.0.0": ["/right/-/right-1.0.0.tgz"]}, standIns: {...packages.standIns, "right@npm:1.0.0": "1.0.0"}, checksums: {...packages.checksums, "right@npm:1.0.0": `10c0/${hash}`}};
  assert.match(installErrors({...config(), ...more}).join("\n"), /stand-ins for packages it then installed nowhere.*: right@npm:1\.0\.0$/);

  // rules_yarn's plugin, not told of the stand-ins, reports their checksums.
  const untold = config();
  const plugin = path.join(untold.out, "untold.cjs");
  fs.writeFileSync(plugin, `const real = require(${JSON.stringify(PLUGIN)});
module.exports = {name: real.name, factory: (r) => {
  const own = real.factory(r);
  return {...own, hooks: {async afterAllInstalled(project, options) {
    project.configuration.values.set("rulesYarnStandIns", null);
    return own.hooks.afterAllInstalled(project, options);
  }}};
}};
`);
  assert.match(installErrors({...untold, ...packages, plugin, checksums: {"left@npm:1.0.0": null}}).join("\n"), /would hand on the checksums of its stand-ins for left@npm:1\.0\.0/);
});

// A project that depends on left, which the install gives Yarn a stand-in for,
// and on right, whose own tarball it gives; and the pinned Yarn, with `before`
// run ahead of its install, in the project's directory.
async function faulty(before) {
  const tarball = zlib.gzipSync(tar([{name: "package/package.json", data: '{"name": "right", "version": "1.0.0"}'}]));
  const converter = new Converter(process.env.ZIP_WORKER);
  const sum = checksumOf(await converter.convert(tarball, {ident: "right", level: 0}), "10c0").split("/")[1];
  await converter.close();
  const checksums = {"left@npm:1.0.0": `10c0/${"0".repeat(128)}`, "right@npm:1.0.0": `10c0/${sum}`};
  const entry = (name) => `"${name}@npm:1.0.0":\n  version: 1.0.0\n  resolution: "${name}@npm:1.0.0"\n  checksum: ${checksums[`${name}@npm:1.0.0`]}\n  languageName: node\n  linkType: hard\n\n`;
  const config = configFor({
    packageJson: '{"name": "root", "dependencies": {"left": "npm:1.0.0", "right": "npm:1.0.0"}}',
    pins: JSON.stringify({version: 1, packages: {}}),
    lock: `# This file is generated by running "yarn install" inside your project.\n# Manual changes might be lost - proceed with caution!\n\n${LOCK.replace("  languageName: unknown", '  dependencies:\n    left: "npm:1.0.0"\n    right: "npm:1.0.0"\n  languageName: unknown').replace('"root@', `${entry("left")}${entry("right")}"root@`)}`,
  });
  const right = path.join(config.out, "right.tgz");
  fs.writeFileSync(right, tarball);
  const yarn = path.join(config.out, "faulty.cjs");
  fs.writeFileSync(yarn, `const fs = require("node:fs");
if (process.argv[2] === "install") { ${before} }
require(${JSON.stringify(config.yarn)});
`);
  return {...config, ...NO_PACKAGES, yarn, checksums, tarballs: {"right@npm:1.0.0": right}, tarballPaths: Object.fromEntries(["left", "right"].map((n) => [`${n}@npm:1.0.0`, [`/${n}/-/${n}-1.0.0.tgz`]])), standIns: {"left@npm:1.0.0": "1.0.0"}};
}

test("settings Yarn reads otherwise in the install than alone are refused, packageExtensions too, whatever the install's path holds", async () => {
  const config = await faulty("");
  // The path has a character at which Yarn splits a list of plugins.
  const ruleset = path.join(config.out, "a;b");
  fs.cpSync(path.dirname(fs.realpathSync(PLUGIN)), ruleset, {recursive: true, dereference: true});
  const plugin = path.join(ruleset, "plugin.cjs");
  const yarnrc = path.join(config.out, "carried.yml");
  fs.writeFileSync(yarnrc, 'packageExtensions:\n  "right@*":\n    peerDependenciesMeta:\n      odd:\n        optional: true\n');
  // The same project, whose lockfile such an extension leaves alone.
  assert.throws(() => installErrors({...config, plugin, yarnrc}), {code: "ENOENT"});
  const yarn = path.join(config.out, "differing.cjs");
  fs.writeFileSync(yarn, `const fs = require("node:fs");
if (process.cwd().endsWith("/check/project")) { const rc = process.env.YARN_RC_FILENAME; fs.writeFileSync(rc, fs.readFileSync(rc, "utf8").replace("odd", "other")); }
require(${JSON.stringify(process.env.YARN_JS)});
`);
  assert.match(installErrors({...config, plugin, yarnrc, yarn}).join("\n"), /^Yarn reads packageExtensions as .*other.* from \.yarnrc\.yml but as .*odd.* in the install's configuration, so the install cannot carry it$/);
});

const LEFT = 'const left = "../cache/" + fs.readdirSync("../cache").find((name) => name.startsWith("left-npm-1.0.0-"));';
const spoiltLock = (from, to) => `process.on("exit", () => { const lock = fs.readFileSync("yarn.lock", "utf8"); fs.writeFileSync("yarn.lock", lock.replace(${from}, ${JSON.stringify(to)})); });`;

test("an install whose stand-in is in Yarn's cache installs, asking for none, and Yarn checks it", async () => {
  // Yarn's cache holds left before it installs, and not right.
  const config = await faulty(`${LEFT} fs.statSync(left); if (fs.readdirSync("../cache").filter((name) => name.endsWith(".zip")).length !== 1) throw new Error("the cache holds more");`);
  let errors = [];
  try {
    errors = installErrors(config);
  } catch (e) {
    assert.equal(e.code, "ENOENT");
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config.out, "layout.json"), "utf8")).packages.map((p) => p.tarball), ["left@npm:1.0.0", "right@npm:1.0.0"]);
});

for (const [what, before, message] of [
  ["a damaged stand-in", `${LEFT} const zip = fs.readFileSync(left); zip[zip.indexOf("1.0.0")] ^= 1; fs.writeFileSync(left, zip);`, /YN0018: .*left@npm:1\.0\.0: The remote archive doesn't match the expected checksum/],
  ["a stand-in missing from Yarn's cache", `${LEFT} fs.unlinkSync(left);`, /Yarn asked for a tarball no fetched package provides — GET \/left\/-\/left-1\.0\.0\.tgz/],
  ["a package's tarball that is another's", 'fs.writeFileSync("../../right.tgz", require("node:zlib").gzipSync(Buffer.concat([require("node:zlib").gunzipSync(fs.readFileSync("../../right.tgz")).subarray(0, 512), Buffer.alloc(2048)])));', /YN0018: .*right@npm:1\.0\.0: The remote archive doesn't match the expected checksum/],
  ["a yarn.lock whose checksum changed", spoiltLock("/checksum: 10c0/", "checksum: 10c9"), /changed yarn\.lock.*left@npm:1\.0\.0/],
  ["a yarn.lock with another line", spoiltLock("/$/", "\n# more\n"), /changed yarn\.lock/],
]) {
  test(`${what} fails the install`, async () => {
    assert.match(installErrors(await faulty(before)).join("\n"), message);
  });
}

test("a yarn.lock with a checksum on a workspace's own entry, which Yarn drops, fails the install, saying what to run", async () => {
  const config = await faulty("");
  const lockfile = path.join(config.project, "yarn.lock");
  const text = fs.readFileSync(lockfile, "utf8");
  const marked = text.replace(/^( {2}resolution: "root@workspace:\."\n(?: {2}dependencies:\n(?: {4}.*\n)*)?)/m, `$1  checksum: 10c0/${"1".repeat(128)}\n`);
  assert.notEqual(marked, text);
  fs.writeFileSync(lockfile, marked);
  assert.match(installErrors(config).join("\n"), /^Yarn changed yarn\.lock, which a locked install must not: the checksum of root@workspace:\.\. Run `yarn install` in the project, then `bazel run @.*_pin\/\/:pin`\./);
});

test("a yarn.lock that Yarn's hoisted install changed fails the install", () => {
  const config = {...configFor({packageJson: '{"name": "root"}', pins: JSON.stringify({version: 1, packages: {}}), lock: `# This file is generated by running "yarn install" inside your project.\n# Manual changes might be lost - proceed with caution!\n\n${LOCK}`}), ...NO_PACKAGES, hoisted: true, architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]}};
  const yarn = path.join(config.out, "faulty.cjs");
  fs.writeFileSync(yarn, `const fs = require("node:fs");
if (process.argv[2] === "install" && process.cwd().endsWith("/hoisted")) { ${spoiltLock("/$/", "\n# more\n")} }
require(${JSON.stringify(config.yarn)});
`);
  assert.match(installErrors({...config, yarn}).join("\n"), /changed yarn\.lock.*more than checksums/);
});

// A Yarn that the kernel ends, as it does one that ran out of memory, when its
// arguments start with `command`; otherwise the pinned one.
function endedYarn(config, command) {
  const file = path.join(config.out, "ended.cjs");
  fs.writeFileSync(file, `if (process.argv[2] === ${JSON.stringify(command)}) process.kill(process.pid, "SIGKILL");
else require(${JSON.stringify(config.yarn)});
`);
  return file;
}

test("a Yarn ended by a signal is reported with the signal, in the checks and in the install", () => {
  const checks = configFor({pins: JSON.stringify({version: 1, packages: {}})});
  assert.match(plan({...checks, yarn: endedYarn(checks, "rules-yarn-plan")}).errors.join("\n"), /^Yarn could not read the project for the install's checks: Yarn was ended by SIGKILL$/);
  const reads = {...checks, yarnrc: null, downloads: {}};
  assert.match(workspaces({...reads, yarn: endedYarn(checks, "rules-yarn-workspaces")}).errors.join("\n"), /^Yarn could not read the project's workspaces: Yarn was ended by SIGKILL$/);
  assert.match(plugins({...reads, yarn: endedYarn(checks, "rules-yarn-plugins")}).errors.join("\n"), /^Yarn could not read the project's plugins: Yarn was ended by SIGKILL$/);
  const install = configFor({pins: JSON.stringify({version: 1, packages: {}}), lock: `# This file is generated by running "yarn install" inside your project.\n# Manual changes might be lost - proceed with caution!\n\n${LOCK}`});
  const errors = installErrors({...install, yarn: endedYarn(install, "install"), ...NO_PACKAGES});
  assert.match(errors.join("\n"), /Yarn was ended by SIGKILL$/);
});

test("a Yarn ended by a signal is reported with the limit on its work that was left out", () => {
  const told = /[:\n] ?Yarn was ended by SIGKILL\n\.yarnrc\.yml sets taskPoolConcurrency from an environment variable, .*; to limit it, write the value there$/;
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}}), lock: `# This file is generated by running "yarn install" inside your project.\n# Manual changes might be lost - proceed with caution!\n\n${LOCK}`});
  const yarnrc = path.join(config.out, "limits.yml");
  fs.writeFileSync(yarnrc, "taskPoolConcurrency: ${TASKS:-2}\n");
  assert.match(plan({...config, yarnrc, yarn: endedYarn(config, "rules-yarn-plan")}).errors.join("\n"), told);
  assert.match(installErrors({...config, yarnrc, yarn: endedYarn(config, "install"), ...NO_PACKAGES}).join("\n"), told);
});

// Yarn itself, whose install in the directory `where` a plugin fails.
for (const [what, where, options, message] of [
  ["install", "project", {}, "Yarn could not lay out the project"],
  ["production focus", "production-0", {production: ["."]}, "`production` entry .: Yarn could not focus root for production"],
  ["hoisted install", "hoisted", {hoisted: true}, "`hoisted`: Yarn could not lay the project out with the node-modules linker"],
]) {
  test(`a failed ${what} is refused with the error Yarn reported, and all it printed`, () => {
    const config = {...configFor({pins: JSON.stringify({version: 1, packages: {}}), lock: `# This file is generated by running "yarn install" inside your project.\n# Manual changes might be lost - proceed with caution!\n\n${LOCK}`}), ...NO_PACKAGES, architectures: {os: ["linux"], cpu: ["x64"], libc: ["glibc"]}, ...options};
    const failing = path.join(config.out, "failing.cjs");
    fs.writeFileSync(failing, `module.exports = {name: "failing", factory: () => ({hooks: {validateProjectAfterInstall(project, report) {
      report.reportError(0, "the reason");
      report.reportWarning(13, "a warning after it");
    }}})};`);
    const yarn = path.join(config.out, "yarn.cjs");
    fs.writeFileSync(yarn, `if (["install", "workspaces"].includes(process.argv[2]) && require("node:path").basename(process.cwd()) === ${JSON.stringify(where)}) process.env.YARN_PLUGINS = ${JSON.stringify(failing)};
require(${JSON.stringify(config.yarn)});
`);
    const errors = installErrors({...config, yarn});
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.equal(errors[0].split("\n")[0], `${message}: YN0000: the reason`);
    for (const printed of [/ Yarn 4\.18\.0\n/, /┌ Resolution step\n/, /YN0013: .*a warning after it\n/]) assert.match(errors[0], printed);
  });
}

test("whatever the install step throws is written as an error, and the driver exits normally", () => {
  // No tarballs in the configuration makes the install step throw before it
  // starts Yarn.
  const config = configFor({pins: JSON.stringify({version: 1, packages: {}})});
  const file = path.join(config.out, "install_config.json");
  fs.writeFileSync(file, JSON.stringify(config));
  const tmp = path.join(config.out, "tmp");
  fs.mkdirSync(tmp);
  const result = require("node:child_process").spawnSync(process.execPath, [require.resolve("../../yarn/private/install/driver.js"), "install", file], {encoding: "utf8", env: {TMPDIR: tmp}});
  assert.equal(result.status, 0, result.stderr);
  const errors = JSON.parse(fs.readFileSync(path.join(config.out, "errors.json"), "utf8"));
  assert.match(errors.join("\n"), /the install failed unexpectedly/);
});

// Whether an install may be kept in Bazel's repository contents cache: only
// when the host its key names is the host it ran on, and that host decides
// everything `current` resolves to.
const {hostOf, reproducibility, caseSensitive} = require("../../yarn/private/install/driver.js");

const {phaseClock, yarnSteps} = require("../../yarn/private/install/driver.js");

test("the time an install took is told by phase, with the time Yarn says each of its steps took", () => {
  const output = ["➤ YN0000: · Yarn 4.18.0", "➤ YN0000: ┌ Resolution step", "➤ YN0000: └ Completed", "➤ YN0000: ┌ Fetch step", "➤ YN0013: │ 3 packages were added", "➤ YN0000: └ Completed in 1m 2s", "➤ YN0000: ┌ Link step", "➤ YN0000: └ Completed in 3s 40ms", "➤ YN0000: · Done in 1m 6s"].join("\n");
  assert.equal(yarnSteps(output), "Fetch step 1m 2s, Link step 3s 40ms");
  assert.equal(yarnSteps("anything else"), "");
  let now = 1000;
  const phases = phaseClock(() => now);
  now += 1234;
  phases.end("configuration");
  now += 66000;
  phases.end("Yarn's install", yarnSteps(output));
  assert.equal(phases.report(), "67.2 s: configuration 1.2 s, Yarn's install 66.0 s (Fetch step 1m 2s, Link step 3s 40ms)");
});

test("a host is named by its system and CPU, on Linux its libc, unknown when Yarn's ldd step cannot tell, and whether its file system tells names apart by case", () => {
  assert.equal(hostOf({platform: "darwin", arch: "arm64", libc: null, caseSensitive: false}), "darwin_arm64_ci");
  assert.equal(hostOf({platform: "darwin", arch: "x64", libc: null, caseSensitive: true}), "darwin_amd64_cs");
  assert.equal(hostOf({platform: "linux", arch: "x64", libc: "glibc", caseSensitive: true}), "linux_amd64_glibc_cs");
  assert.equal(hostOf({platform: "linux", arch: "arm64", libc: "musl", caseSensitive: false}), "linux_arm64_musl_ci");
  assert.equal(hostOf({platform: "linux", arch: "arm64", libc: null, caseSensitive: true}), "linux_arm64_unknown_cs");
  assert.equal(hostOf({platform: "win32", arch: "x64", libc: null, caseSensitive: false}), "windows_amd64_ci");
  assert.equal(hostOf({platform: "win32", arch: "arm64", libc: null, caseSensitive: true}), "windows_arm64_cs");
  assert.equal(hostOf({platform: "freebsd", arch: "x64", libc: null, caseSensitive: true}), null);
});

test("a host whose file system's case sensitivity is not known is not named", () => {
  for (const caseSensitive of [undefined, null, "true", 1]) {
    assert.equal(hostOf({platform: "darwin", arch: "arm64", libc: null, caseSensitive}), null, String(caseSensitive));
  }
});

test("the case probe tells a directory's file system's case sensitivity, and leaves the directory as it was", () => {
  const dir = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "case-"));
  // Independent of the probe: write a file and look it up by another case.
  fs.writeFileSync(path.join(dir, "witness"), "");
  const expected = !fs.existsSync(path.join(dir, "WITNESS"));
  fs.rmSync(path.join(dir, "witness"));
  assert.equal(caseSensitive(dir), expected);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("the host the install ran on, with any architectures, is reproducible", () => {
  for (const architectures of [{}, {os: ["current"], cpu: ["current"], libc: ["current"]}, {os: ["linux"], cpu: ["x64"], libc: ["glibc"]}]) {
    assert.deepEqual(reproducibility({host: "darwin_arm64_ci", actual: {platform: "darwin", arch: "arm64", libc: null, caseSensitive: false}, architectures}), {reproducible: true, reason: null});
    assert.deepEqual(reproducibility({host: "windows_amd64_ci", actual: {platform: "win32", arch: "x64", libc: null, caseSensitive: false}, architectures}), {reproducible: true, reason: null});
    assert.deepEqual(reproducibility({host: "darwin_arm64_cs", actual: {platform: "darwin", arch: "arm64", libc: null, caseSensitive: true}, architectures}), {reproducible: true, reason: null});
    assert.deepEqual(reproducibility({host: "linux_amd64_glibc_cs", actual: {platform: "linux", arch: "x64", libc: "glibc", caseSensitive: true}, architectures}), {reproducible: true, reason: null});
  }
});

test("a host that is not the one the install ran on is not reproducible, naming both", () => {
  const mac = {platform: "darwin", arch: "arm64", libc: null, caseSensitive: false};
  const gnu = {platform: "linux", arch: "x64", libc: "glibc", caseSensitive: true};
  const cases = [
    ["darwin_amd64_ci", mac],
    ["linux_arm64_glibc_ci", mac],
    ["linux_amd64_glibc_cs", {...gnu, libc: "musl"}],
    ["linux_amd64_musl_cs", gnu],
    ["linux_amd64_cs", gnu],
    ["darwin_arm64_glibc_ci", mac],
    ["darwin_arm64_cs", mac],
    ["darwin_arm64_ci", {...mac, caseSensitive: true}],
    ["linux_amd64_glibc_ci", gnu],
    ["darwin_arm64", mac],
    ["linux_amd64_glibc", gnu],
  ];
  for (const [host, actual] of cases) {
    const got = reproducibility({host, actual, architectures: {}});
    assert.equal(got.reproducible, false, host);
    assert.match(got.reason, new RegExp(`${host}.*${hostOf(actual).replace("_unknown", "")}`), host);
  }
});

test("a host whose case sensitivity the install could not tell is not reproducible", () => {
  const got = reproducibility({host: "darwin_arm64_ci", actual: {platform: "darwin", arch: "arm64", libc: null, caseSensitive: undefined}, architectures: {}});
  assert.equal(got.reproducible, false);
});

test("a Linux libc the host does not decide is reproducible only when libc is named without current", () => {
  const actual = {platform: "linux", arch: "x64", libc: "glibc", caseSensitive: true};
  for (const architectures of [{}, {os: ["linux"], cpu: ["x64"]}, {libc: ["current"]}, {libc: ["glibc", "current"]}]) {
    const got = reproducibility({host: "linux_amd64_unknown_cs", actual, architectures});
    assert.equal(got.reproducible, false, JSON.stringify(architectures));
    assert.match(got.reason, /libc/);
  }
  assert.deepEqual(reproducibility({host: "linux_amd64_unknown_cs", actual, architectures: {libc: ["glibc"]}}), {reproducible: true, reason: null});
  assert.deepEqual(reproducibility({host: "linux_amd64_unknown_cs", actual: {...actual, libc: null}, architectures: {libc: []}}), {reproducible: true, reason: null});
});

// Error text leaves the repository only without the paths it names, each
// given by the repository rule, and its real path; nothing is inferred from
// them, such as an output base from the repository's directory.
const {withoutPaths} = require("../../yarn/private/install/driver.js");

test("error text names each given path, and its real path, by its placeholder, longest first, and no other path", () => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "paths-")));
  const out = path.join(top, "base", "external", "npm");
  fs.mkdirSync(out, {recursive: true});
  const link = path.join(top, "link");
  fs.symlinkSync(out, link);
  const named = [[link, "<install repository>"], [path.join(link, "stage", "project"), "<project>"]];
  const message = `${link}/x and ${out}/y and ${link}/stage/project/package.json and ${top}/base/z`;
  assert.equal(withoutPaths(message, named), `<install repository>/x and <install repository>/y and <project>/package.json and ${top}/base/z`);
});

test("error text cannot be cleaned without the paths to clean", () => {
  assert.throws(() => withoutPaths("text", undefined), /paths/);
  // Windows' paths, as Bazel, Windows and JSON write them.
  const windows = [["C:/users/me/repo", "<install repository>"], ["D:\\work", "<project>"]];
  assert.equal(withoutPaths(String.raw`C:/users/me/repo/x, C:\users\me\repo\y, "C:\\users\\me\\repo\\z", D:/work/a and D:\work\b`, windows), String.raw`<install repository>/x, <install repository>\y, "<install repository>\\z", <project>/a and <project>\b`);
  assert.throws(() => withoutPaths("text", "/some/out"), /paths/);
});

// The driver and Yarn write temporary files only inside the repository, so
// that no path of the host's temporary directory, `/tmp` once the
// repository rule clears the environment, can reach the installed tree.
const {yarnEnvironment} = require("../../yarn/private/install/driver.js");

test("Yarn's temporary directory is in its working directory", () => {
  assert.equal(yarnEnvironment("/w", ".yarnrc.yml").TMPDIR, path.join("/w", "tmp"));
});

test("the driver refuses to run with a temporary directory outside the repository", () => {
  const config = configFor({});
  const file = path.join(config.out, "plan_config.json");
  fs.writeFileSync(file, JSON.stringify(config));
  const elsewhere = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), "elsewhere-"));
  for (const env of [{}, {TMPDIR: elsewhere}, {TMPDIR: config.out + "-sibling"}]) {
    const result = require("node:child_process").spawnSync(process.execPath, [require.resolve("../../yarn/private/install/driver.js"), "plan", file], {encoding: "utf8", env});
    assert.notEqual(result.status, 0, JSON.stringify(env));
    assert.match(result.stderr, /TMPDIR/, JSON.stringify(env));
  }
  const inside = path.join(config.out, "tmp");
  fs.mkdirSync(inside, {recursive: true});
  const ok = require("node:child_process").spawnSync(process.execPath, [require.resolve("../../yarn/private/install/driver.js"), "plan", file], {encoding: "utf8", env: {TMPDIR: inside}});
  assert.equal(ok.status, 0, ok.stderr);
});

test("on Windows each variable Node.js finds its temporary directory by has to name one inside the repository", () => {
  const out = path.join(os.tmpdir(), "out");
  const inside = path.join(out, "_tmp");
  const all = {TMPDIR: inside, TEMP: inside, TMP: inside};
  assert.equal(temporaryDirectoryError(out, all, "win32"), null);
  assert.equal(temporaryDirectoryError(out, {TMPDIR: inside}, "linux"), null);
  for (const name of Object.keys(all)) {
    assert.match(temporaryDirectoryError(out, {...all, [name]: undefined}, "win32"), new RegExp(`^${name} must be .*it is unset`));
    assert.match(temporaryDirectoryError(out, {...all, [name]: os.tmpdir()}, "win32"), new RegExp(`^${name} must be`));
  }
});

const {executablesOf, temporaryDirectoryError, yarnEnvironment: environmentOf} = require("../../yarn/private/install/driver.js");

test("on Windows Yarn's folders are all in its scratch directory, and nothing of the host's but SystemRoot is there", () => {
  const work = path.join(os.tmpdir(), "work");
  const posix = environmentOf(work, ".rc.yml", "linux");
  const windows = environmentOf(work, ".rc.yml", "win32");
  const added = Object.keys(windows).filter((name) => !(name in posix)).sort();
  assert.deepEqual(added, ["APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "USERPROFILE"]);
  for (const name of added.filter((n) => n !== "SystemRoot")) assert.ok(windows[name].startsWith(work + path.sep), name);
  assert.equal(windows.SystemRoot, process.env.SystemRoot);
});

test("where files have modes nothing is read from Yarn's zips", () => {
  assert.equal(executablesOf({packages: [{ident: "x", location: "x", cached: "/nowhere"}]}, "linux"), null);
});

test("what Yarn prints with --json is told as without it, and its last error by the type Yarn gives it", () => {
  const says = (type, name, data, indent = "│ ") => JSON.stringify({type, name, displayName: `YN${String(name ?? 0).padStart(4, "0")}`, indent, data});
  const {output, error} = yarnMessages([
    says("info", 0, "Yarn 4.18.0", "· "),
    says("info", null, "┌ Resolution step", ""),
    says("warning", 66, "left@patch:x: Cannot apply hunk #1 (optional)"),
    `no line break${says("error", 9999, "a code of a later Yarn\nand more")}`,
    says("warning", 9998, "a warning after it"),
    says("info", 13, "3 packages were added"),
    '{"a": "line of a plugin"}',
    says("error", 0, "Failed with errors in 0s 9ms", "· "),
    "",
  ].join("\n"));
  assert.equal(output, "➤ YN0000: · Yarn 4.18.0\n➤ YN0000: ┌ Resolution step\n➤ YN0066: │ left@patch:x: Cannot apply hunk #1 (optional)\nno line break➤ YN9999: │ a code of a later Yarn\nand more\n➤ YN9998: │ a warning after it\n➤ YN0013: │ 3 packages were added\n{\"a\": \"line of a plugin\"}\n➤ YN0000: · Failed with errors in 0s 9ms\n");
  assert.equal(error, "YN9999: a code of a later Yarn");
  assert.equal(yarnMessages("Internal Error: no\n").error, null);
  assert.equal(yarnMessages(`${says("error", 0, "an error without a code")}\n${says("error", 0, "Failed with errors in 0s 9ms", "· ")}`).error, "YN0000: an error without a code");
});

for (const [what, output, error, reason] of [
  ["the last error it reported", "➤ YN0000: ┌ Resolution step\n➤ YN0002: │ root doesn't provide x\n➤ YN0028: │ The lockfile would have been modified\n", "YN0028: The lockfile would have been modified", "YN0028: The lockfile would have been modified"],
  ["no heading, where it reported no error", "➤ YN0000: · Yarn 4.18.0\n➤ YN0013: │ 3 packages were added\n", null, "➤ YN0013: │ 3 packages were added"],
  ["the signal that ended it, whatever it printed", "➤ YN0085: │ + left@npm:1.0.0\nYarn was ended by SIGKILL\na setting was left out", "YN0001: x", "Yarn was ended by SIGKILL"],
  ["the last error it reported, not one named in another message", "➤ YN0000: │ tried x:\nTypeError: harmless\n➤ YN0001: │ no\n", "YN0001: no", "YN0001: no"],
  ["an error it did not report", "➤ YN0013: │ 3 packages were added\nInternal Error: root@workspace:.: no such entry\n    at x (y.js:1:2)", null, "Internal Error: root@workspace:.: no such entry"],
]) {
  test(`why Yarn failed is ${what}`, () => {
    assert.equal(reasonIn(output, error), reason);
    assert.equal(withOutput("Yarn failed", output, error), `Yarn failed: ${reason}\n${output}`);
  });
}

test("a reason that the output starts with is given once", () => {
  assert.equal(withOutput("Yarn failed", "\nUsage Error: The setting is unknown\n\n$ yarn install\n"), "Yarn failed: Usage Error: The setting is unknown\n\n$ yarn install");
  assert.equal(withOutput("Yarn failed", "\nsomething\nelse"), "Yarn failed: something\nelse");
});

test("a run of Yarn that printed nothing, or one line, adds no output", () => {
  assert.equal(withOutput("Yarn failed", "\n"), "Yarn failed");
  assert.equal(withOutput("Yarn failed", "\nno\n"), "Yarn failed: no");
});
