"use strict";
// `bazel run @<name>//:pin`: writes an install's pin file.
//
// For every npm: entry of the lockfile it asks the registry, through
// rules_yarn's plugin in the pinned Yarn (plugin.cjs, `rules-yarn-npm-info`),
// for the tarball URL and SHA-512 integrity it publishes for exactly that
// version, with the developer's settings for the checkout — registries,
// their authentication, proxies — and writes them as a version 1 pin file. A
// package whose registry publishes no SHA-512 integrity is downloaded the
// same way and its bytes hashed, and named in the output. Bazel's downloader
// checks every pinned integrity when the install fetches. A tarball URL that
// may carry a credential is refused (plugin.cjs, `credentialsIn`): the pin
// file is committed.
//
// The lockfile's npm: entries are read by the pinned Yarn itself, through
// rules_yarn's plugin (`rules-yarn-lockfile`), on a copy of the lockfile and
// the root manifest in a scratch directory, with only the plugin configured.
//
// Yarn never runs in the checkout, and never loads a plugin of the project
// to read the developer's settings: the developer's settings are read by
// Yarn's published `Configuration.find` on the checkout from a Yarn started
// in a scratch directory with the developer's environment (`developerYarn`),
// loading no plugin an rc file lists, so neither runs nor downloads one. The
// pin target writes nothing to the checkout but the pin file.
//
// When the project's `.yarnrc.yml` lists Yarn plugins, it pins what the
// install needs to load them offline (the README's "Project plugins"), held
// to the install's trust gate, `local_plugins` and `external_plugins`
// (`pin_config.json`): with neither on it downloads and runs no plugin and
// pins nothing for them. Otherwise:
//
// - with `external_plugins` on, the download of every entry's http(s)
//   `spec`, by the SHA-256 of its bytes: what a clean checkout's Yarn would
//   download. An external plugin's must have the entry's `checksum` when one
//   is given, as Yarn's own `hashUtils.makeHash` reads it. A local plugin's
//   is pinned too, so that the install can tell whether the file is that
//   download; when it is not, this says so, and when it cannot be
//   downloaded this warns and the install, needing it, names the pin
//   target;
// - when the install would load every listed plugin, the network requests
//   made while the pinned Yarn resolves the project from its lockfile —
//   which is where a plugin's `reduceDependency` runs — by URL and the
//   SHA-256 of what each returned, recorded under exactly the install's
//   conditions and checked by resolving again with only those answers
//   (driver.js, `record`), so that the pins are what the install requests.
//   When it would refuse one of them, nothing is recorded, and this says
//   why.
//
// What reaches the network: the registry questions and tarball downloads,
// with the developer's settings for the checkout; and the recorder's
// requests and the plugin downloads, with only the developer's transport
// settings (proxies, certificate authority, client certificate, strict TLS,
// per-host network settings), the plugin's other requests being the
// project's own plugins', made under the install's settings. A URL that may
// carry a credential is refused.
//
// Which plugins the file lists, and of what kind, the pinned Yarn reads
// (plugin.cjs, `rules-yarn-plugins`) with no plugin of the project loaded.
//
// The install repository's pin target runs this through `yarn_binary` and an
// entry point `yarn_pin_entry` generates, which finds the install's
// `pin_config.json`, the selected `yarn.js` and the plugin in the runfiles and
// calls `main` with their paths.

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {OUTPUT_VERSION, credentialsIn} = require("./plugin.cjs");
const {record} = require("./driver.js");

function fail(message) {
  console.error(`pin: ${message}`);
  process.exit(1);
}

// Runs the pinned Yarn with only rules_yarn's plugin configured, in a
// scratch directory holding a project of its own, and returns what the
// plugin's command wrote: `args` are the command's, `--output <file>`
// added; `setup(project)` writes the project's files. Throws naming why not.
function scratchYarn(yarn, plugin, what, args, setup) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-pin-"));
  try {
    const project = path.join(scratch, "project");
    for (const dir of ["project", "home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(scratch, dir));
    // A manifest of its own, without workspaces, so that Yarn looks for none
    // the scratch copy lacks: Project.find reads the lockfile whatever the
    // manifest says.
    fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "rules-yarn-pin", private: true}));
    setup(project);
    const rcName = `.rules-yarn-${crypto.randomBytes(16).toString("hex")}.yml`;
    fs.writeFileSync(path.join(project, rcName), JSON.stringify({enableNetwork: false, plugins: [{path: plugin}]}));
    const output = path.join(scratch, "output.json");
    const result = cp.spawnSync(process.execPath, [yarn, ...args, "--output", output], {
      cwd: project,
      encoding: "utf8",
      env: {
        PATH: path.dirname(process.execPath),
        HOME: path.join(scratch, "home"),
        TMPDIR: path.join(scratch, "tmp"),
        YARN_RC_FILENAME: rcName,
        YARN_GLOBAL_FOLDER: path.join(scratch, "global"),
        YARN_CACHE_FOLDER: path.join(scratch, "cache"),
        YARN_ENABLE_GLOBAL_CACHE: "false",
        YARN_ENABLE_TELEMETRY: "false",
        YARN_IGNORE_PATH: "1",
      },
    });
    return pluginOutput(output, what, result);
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

// What rules_yarn's plugin wrote to `output` for `what`, its errors thrown.
function pluginOutput(output, what, result) {
  if (result.status !== 0) throw new Error(`Yarn could not ${what}:\n${result.stdout}${result.stderr}`);
  if (!fs.existsSync(output)) throw new Error(`rules_yarn's Yarn plugin did not ${what}, so Yarn did not run it:\n${result.stdout}${result.stderr}`);
  const read = JSON.parse(fs.readFileSync(output, "utf8"));
  if (read.version !== OUTPUT_VERSION) throw new Error(`what rules_yarn's Yarn plugin wrote to ${what} is not of version ${OUTPUT_VERSION}`);
  if (read.errors.length > 0) throw new Error(read.errors.join("\n"));
  return read;
}

// The lockfile's npm: entries, each {resolution, ident, version}, as the
// pinned Yarn reads them, on a copy of the lockfile; throws naming why not.
function npmEntries(yarn, plugin, lockfile) {
  return scratchYarn(yarn, plugin, "read yarn.lock", ["rules-yarn-lockfile"], (project) => {
    fs.copyFileSync(lockfile, path.join(project, "yarn.lock"));
  }).npm;
}

// The plugins the project's `.yarnrc.yml` (`rc`, or null) has Yarn load,
// with each external one's checksum checked against the file `downloads`
// gives for its URL; throws naming why not.
function projectPlugins(yarn, plugin, rc, project, downloads) {
  const input = {rc, project, downloads};
  return scratchYarn(yarn, plugin, "read the project's plugins", ["rules-yarn-plugins", "--input", path.join("..", "plugins-input.json")], (scratchProject) => {
    fs.writeFileSync(path.join(scratchProject, "..", "plugins-input.json"), JSON.stringify(input));
  }).plugins;
}

// Runs the pinned Yarn from a scratch directory of its own, with the
// developer's environment, rules_yarn's plugin added through `YARN_PLUGINS`
// (Yarn's documented variable for loading a plugin by path) and
// `YARN_IGNORE_PATH`, so that no `yarnPath` runs another Yarn, and returns
// what the plugin's command wrote: `args` are the command's, `--output
// <file>` added. Only rc files above the scratch directory, and the
// developer's home one, configure that run; the plugin's command reads the
// checkout's settings itself, loading none of its plugins. Throws naming
// why not.
function developerYarn(yarn, plugin, what, args) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-developer-"));
  try {
    const output = path.join(scratch, "output.json");
    const result = cp.spawnSync(process.execPath, [yarn, ...args, "--output", output], {
      cwd: scratch,
      encoding: "utf8",
      maxBuffer: 1 << 30,
      env: {...process.env, YARN_PLUGINS: plugin, YARN_IGNORE_PATH: "1"},
    });
    return pluginOutput(output, what, result);
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

// The developer's transport settings for the checkout at `project`.
function transportSettings(yarn, plugin, project) {
  return developerYarn(yarn, plugin, "read the developer's network settings", ["rules-yarn-transport", "--project", project]).settings;
}

// The registry's tarball URL and integrity for each of `wanted` (the
// lockfile's npm: entries), asked with the developer's settings for the
// checkout at `project`: {packages: {<resolution>: {url, integrity}},
// hashed: [<resolution>]}.
function registryAnswers(yarn, plugin, project, wanted) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-npm-info-"));
  try {
    const input = path.join(scratch, "input.json");
    fs.writeFileSync(input, JSON.stringify({entries: wanted}));
    return developerYarn(yarn, plugin, "ask the registry for the lockfile's packages", ["rules-yarn-npm-info", "--project", project, "--input", input]);
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

// Downloads `urls` into `directory` through the pinned Yarn, as it downloads
// a plugin, with the developer's transport settings. Returns {files: {<url>:
// <file>}, failed: {<url>: <why>}}.
function downloads(yarn, plugin, transport, urls, directory) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-download-"));
  try {
    const input = path.join(scratch, "input.json");
    fs.writeFileSync(input, JSON.stringify({transport, urls, directory}));
    const read = scratchYarn(yarn, plugin, "download the project's plugins", ["rules-yarn-download", "--input", input], () => {});
    return {files: read.files, failed: read.failed};
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

// Copies `from` to `to`, making its directory.
function stage(from, to) {
  fs.mkdirSync(path.dirname(to), {recursive: true});
  fs.copyFileSync(from, to);
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// files: {config, yarn, plugin, jsYaml}, the paths of the install's
// pin_config.json, the selected Yarn bundle, rules_yarn's Yarn plugin and
// the js-yaml the install reads `.yarnrc.yml` with.
async function main(files) {
  const config = JSON.parse(fs.readFileSync(files.config, "utf8"));
  const yarn = files.yarn;
  const workspace = process.env.BUILD_WORKSPACE_DIRECTORY;
  if (!workspace) fail(`run it with \`bazel run @${config.installName}//:pin\`, which says where the workspace is`);
  const project = path.join(workspace, config.project);

  let wanted;
  try {
    wanted = npmEntries(yarn, files.plugin, path.join(workspace, config.lockfile));
  } catch (e) {
    fail(e.message);
  }

  let packages;
  let hashed;
  try {
    ({packages, hashed} = registryAnswers(yarn, files.plugin, project, wanted));
  } catch (e) {
    fail(e.message);
  }
  for (const [resolution, {url}] of Object.entries(packages)) {
    const why = credentialsIn(url);
    if (why !== null) fail(`the registry gives ${url} as the tarball of ${resolution}, which the pin file cannot record: ${why}`);
  }

  // The project's plugins: every entry's download, and the requests made
  // while Yarn resolves the project with them loaded.
  const plugins = {};
  let requests = {};
  try {
    const rc = config.yarnrc === null ? null : path.join(workspace, config.yarnrc);
    const listed = projectPlugins(yarn, files.plugin, rc, project, {});
    if (listed.length > 0) ({requests} = pinProjectPlugins({config, files, yarn, workspace, project, rc, listed, plugins}));
  } catch (e) {
    fail(e.message);
  }

  const pinned = {version: 1, packages: sorted(packages)};
  if (Object.keys(plugins).length > 0) pinned.plugins = sorted(plugins);
  if (Object.keys(requests).length > 0) pinned.requests = sorted(requests);
  const out = path.join(workspace, config.pins);
  fs.writeFileSync(out, JSON.stringify(pinned, null, 2) + "\n");
  console.log(`pin: wrote ${Object.keys(pinned.packages).length} pins to ${path.relative(workspace, out)}`);
  for (const url of Object.keys(pinned.plugins || {})) console.log(`pin: pinned the Yarn plugin from ${url}`);
  for (const url of Object.keys(pinned.requests || {})) console.log(`pin: pinned the request to ${url}`);
  if (hashed.length > 0) {
    console.log(`pin: the registry publishes no SHA-512 integrity for these, so their downloaded bytes were hashed:\n  ${hashed.join("\n  ")}`);
  }
}

const isHttp = (spec) => /^https?:/.test(spec);

// Pins the plugins `listed` (`rules-yarn-plugins`) into `plugins`, held to
// the install's trust gate (`config.localPlugins`, `config.externalPlugins`),
// and returns {requests}, the requests checked with them loaded, or none
// when the install would not load every one of them. Throws naming why not.
// `seams` replaces the steps that run Yarn, for tests.
function pinProjectPlugins({config, files, yarn, workspace, project, rc, listed, plugins}, seams = {transportSettings, downloads, projectPlugins, record}) {
  const {localPlugins, externalPlugins} = config;
  if (typeof localPlugins !== "boolean" || typeof externalPlugins !== "boolean") throw new Error("the pin configuration gives `localPlugins` and `externalPlugins` as no booleans");
  if (!localPlugins && !externalPlugins) {
    console.error("pin: the project's .yarnrc.yml lists Yarn plugins, and the install loads none (`local_plugins` and `external_plugins` are off), so the pin target downloads and runs none of them and pins nothing for them");
    return {requests: {}};
  }
  // A plugin download only `external_plugins` uses: an external plugin
  // loads from it, and a local one is compared with it.
  const specs = externalPlugins ? [...new Set(listed.map((e) => e.spec).filter(isHttp))] : [];
  for (const entry of listed) {
    const why = externalPlugins && isHttp(entry.spec) ? credentialsIn(entry.spec) : null;
    if (why !== null) throw new Error(`.yarnrc.yml lists the Yarn plugin ${entry.given} with the spec ${entry.spec}, which the pin file cannot record: ${why}`);
  }
  const transport = seams.transportSettings(yarn, files.plugin, project);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-plugins-"));
  try {
    const fetched = specs.length > 0 ? seams.downloads(yarn, files.plugin, transport, specs, scratch) : {files: {}, failed: {}};
    // An external plugin cannot load without its download; a local one's
    // failing leaves it unpinned, which only the install's comparison of the
    // file under `external_plugins` alone needs, and refuses naming this.
    for (const entry of listed) {
      if (externalPlugins && entry.kind === "external" && !Object.hasOwn(fetched.files, entry.spec)) throw new Error(`downloading the Yarn plugin ${entry.given} from ${entry.spec} failed: ${fetched.failed[entry.spec]}`);
    }
    for (const [spec, why] of Object.entries(fetched.failed)) {
      console.error(`pin: warning: downloading ${spec} failed (${why}), so it is not pinned; with \`local_plugins\` off, the install cannot compare the local plugin with what it serves, and refuses it`);
    }
    for (const [spec, file] of Object.entries(fetched.files)) plugins[spec] = {sha256: sha256(fs.readFileSync(file))};
    if (specs.length > 0) seams.projectPlugins(yarn, files.plugin, rc, project, fetched.files);

    // What the install loads each plugin from, as repository.bzl decides it,
    // or null when it refuses it.
    const sources = listed.map((entry) => {
      if (entry.kind === "external") return externalPlugins ? fetched.files[entry.spec] : null;
      const download = Object.hasOwn(fetched.files, entry.spec) ? fetched.files[entry.spec] : null;
      const same = download !== null && fs.readFileSync(entry.source).equals(fs.readFileSync(download));
      if (download !== null && !same) {
        console.error(`pin: warning: the Yarn plugin ${entry.given} in the checkout is not what ${entry.spec} serves now; the install loads it only with \`local_plugins = True\`, and a clean checkout's Yarn would download the other`);
      }
      return localPlugins ? entry.source : same ? download : null;
    });
    const refused = listed.filter((_, i) => sources[i] === null).map((e) => e.given);
    if (refused.length > 0) {
      console.error(`pin: the install refuses the Yarn plugin${refused.length > 1 ? "s" : ""} ${refused.join(", ")} under its \`local_plugins\` and \`external_plugins\`, so the pin target runs none of the project's plugins and records no requests`);
      return {requests: {}};
    }

    // The project staged as the install stages it, the plugins at their
    // paths, from what the install loads them from.
    const staged = path.join(scratch, "stage");
    for (const [from, to] of config.stage) stage(path.join(workspace, from), path.join(staged, to));
    for (const [i, entry] of listed.entries()) stage(sources[i], path.join(staged, entry.path));
    const recorded = seams.record({
      out: path.join(scratch, "out"),
      project: staged,
      yarnrc: rc,
      jsYaml: files.jsYaml,
      plugin: files.plugin,
      yarn,
      projectPlugins: listed.map((e) => e.path),
      architectures: config.architectures,
      transport,
    });
    if (recorded.errors.length > 0) throw new Error(recorded.errors.join("\n"));
    for (const {url, error} of recorded.failed) {
      console.error(`pin: warning: the request to ${url}, made while Yarn resolved the project, failed (${error}); Yarn did not make it again resolving with the recorded answers, so it is not pinned`);
    }
    for (const url of recorded.dropped) {
      console.error(`pin: the request to ${url} was recorded, but Yarn did not make it again resolving with the recorded answers, so it is not pinned`);
    }
    return {requests: recorded.requests};
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

module.exports = {
  main: (files) => main(files).catch((e) => fail(e.stack || String(e))),
  pinProjectPlugins,
  registryAnswers,
  transportSettings,
};
