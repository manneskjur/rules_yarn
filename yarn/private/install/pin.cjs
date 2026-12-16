"use strict";
// `bazel run @<name>//:pin`: writes an install's pin file.
//
// For every npm: entry of the lockfile it asks the registry, through the pinned
// Yarn running in the developer's checkout with the project's own
// configuration and the developer's environment, for the tarball URL and its
// published SHA-512 integrity, and writes them as a version 1 pin file. Yarn
// answers a version that does not exist with the latest one, so an answer whose
// name or version differs from the request is refused. A package whose registry
// publishes no SHA-512 integrity is downloaded and its bytes hashed, and named
// in the output. Bazel's downloader checks every pinned integrity when the
// install fetches.
//
// The lockfile's npm: entries are read by the pinned Yarn itself, through
// rules_yarn's plugin (plugin.cjs, `rules-yarn-lockfile`), on a copy of the
// lockfile and the root manifest in a scratch directory, with only the
// plugin configured: reading a lockfile needs none of the project's settings,
// and Yarn must not load the project's own plugins to do it.
//
// When the project's `.yarnrc.yml` lists Yarn plugins, it also pins what the
// install needs to load them offline (the README's "Project plugins"):
//
// - the download of every entry's http(s) `spec`, by the SHA-256 of its
//   bytes: what a clean checkout's Yarn would download. An external
//   plugin's must have the entry's `checksum` when one is given, as Yarn's
//   own `hashUtils.makeHash` reads it. A local plugin's is pinned too, so
//   that the install can tell whether the file is that download; when it is
//   not, this says so;
// - every network request that succeeds while the pinned Yarn resolves the
//   project from its lockfile — which is where a plugin's
//   `reduceDependency` runs — by URL and the SHA-256 of what it returned.
//   They are recorded under exactly the install's conditions (driver.js,
//   `record`): in a copy of the project staged as the install stages it
//   (the install repository's `stage` list, the plugins and the carried
//   settings), with the install's settings and environment, so that what is
//   recorded is what the install will request. rules_yarn's plugin records
//   them through Yarn's published `wrapNetworkRequest` hook, and the
//   install answers exactly those URLs from the pinned files through the
//   same hook. A request that fails is not pinned but reported: the plugin
//   may recover from it. What is recorded may be more than the install
//   requests, and the install fetches only what it uses.
//
// Only the recorder's requests, and the downloads, reach the network: with
// the developer's transport settings (proxies, certificate authority,
// client certificate, strict TLS, per-host network settings), as their
// Yarn reads them in the checkout (plugin.cjs, `rules-yarn-transport`), and
// nothing else of theirs. A URL carrying a credential is refused: the pin
// file is committed.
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

const BATCH = 100;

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

// The developer's transport settings, as their Yarn reads them in the
// checkout (`project`), with the developer's environment and rules_yarn's
// plugin added through `YARN_PLUGINS` (Yarn's documented variable for
// loading a plugin by path); `YARN_IGNORE_PATH` keeps a `yarnPath` from
// running another Yarn. Reading them writes nothing. Throws naming why not.
function transportSettings(yarn, plugin, project) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-transport-"));
  try {
    const output = path.join(scratch, "output.json");
    const result = cp.spawnSync(process.execPath, [yarn, "rules-yarn-transport", "--output", output], {
      cwd: project,
      encoding: "utf8",
      env: {...process.env, YARN_PLUGINS: plugin, YARN_IGNORE_PATH: "1"},
    });
    return pluginOutput(output, "read the developer's network settings", result).settings;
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

  const answers = new Map();
  for (let i = 0; i < wanted.length; i += BATCH) {
    const batch = wanted.slice(i, i + BATCH);
    const result = cp.spawnSync(process.execPath, [
      yarn, "npm", "info", ...batch.map((w) => `${w.ident}@${w.version}`), "--fields", "name,version,dist", "--json",
    ], {cwd: project, encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "inherit"]});
    if (result.status !== 0) fail(`yarn npm info failed with status ${result.status}`);
    for (const line of result.stdout.split("\n")) {
      if (line.trim() === "") continue;
      const answer = JSON.parse(line);
      answers.set(`${answer.name}@${answer.version}`, answer);
    }
  }

  const packages = {};
  const hashed = [];
  for (const w of wanted) {
    const answer = answers.get(`${w.ident}@${w.version}`);
    if (!answer || !answer.dist || typeof answer.dist.tarball !== "string") {
      fail(`the registry gave no tarball for ${w.ident}@${w.version} (${w.resolution}); it may have answered for another version`);
    }
    let integrity = typeof answer.dist.integrity === "string" ? answer.dist.integrity.split(/\s+/).find((s) => s.startsWith("sha512-")) : undefined;
    if (!integrity) {
      const response = await fetch(answer.dist.tarball);
      if (!response.ok) fail(`downloading ${answer.dist.tarball} to hash it failed with ${response.status}`);
      integrity = "sha512-" + crypto.createHash("sha512").update(Buffer.from(await response.arrayBuffer())).digest("base64");
      hashed.push(w.resolution);
    }
    packages[w.resolution] = {url: answer.dist.tarball, integrity};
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

// Pins the plugins `listed` (`rules-yarn-plugins`) into `plugins`, and
// returns {requests}, the requests recorded with them loaded. Throws naming
// why not.
function pinProjectPlugins({config, files, yarn, workspace, project, rc, listed, plugins}) {
  const specs = [...new Set(listed.map((e) => e.spec).filter((spec) => /^https?:/.test(spec)))];
  for (const entry of listed) {
    const why = /^https?:/.test(entry.spec) ? credentialsIn(entry.spec) : null;
    if (why !== null) throw new Error(`.yarnrc.yml lists the Yarn plugin ${entry.given} with the spec ${entry.spec}, which the pin file cannot record: ${why}`);
  }
  const transport = transportSettings(yarn, files.plugin, project);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-plugins-"));
  try {
    const fetched = specs.length > 0 ? downloads(yarn, files.plugin, transport, specs, scratch) : {files: {}, failed: {}};
    // An external plugin cannot load without its download; a local one's
    // failing leaves it unpinned, which only the install's comparison of the
    // file under `external_plugins` alone needs, and refuses naming this.
    for (const entry of listed) {
      if (entry.kind === "external" && !Object.hasOwn(fetched.files, entry.spec)) throw new Error(`downloading the Yarn plugin ${entry.given} from ${entry.spec} failed: ${fetched.failed[entry.spec]}`);
    }
    for (const [spec, why] of Object.entries(fetched.failed)) {
      console.error(`pin: warning: downloading ${spec} failed (${why}), so it is not pinned; the install cannot compare the local plugin with what it serves`);
    }
    for (const [spec, file] of Object.entries(fetched.files)) plugins[spec] = {sha256: sha256(fs.readFileSync(file))};
    projectPlugins(yarn, files.plugin, rc, project, fetched.files);
    for (const entry of listed) {
      if (entry.kind === "local" && Object.hasOwn(fetched.files, entry.spec) && !fs.readFileSync(entry.source).equals(fs.readFileSync(fetched.files[entry.spec]))) {
        console.error(`pin: warning: the Yarn plugin ${entry.given} in the checkout is not what ${entry.spec} serves now; the install loads it only with \`local_plugins = True\`, and a clean checkout's Yarn would download the other`);
      }
    }

    // The project staged as the install stages it, the plugins at their
    // paths: a local one from its file, an external one from its download.
    const staged = path.join(scratch, "stage");
    for (const [from, to] of config.stage) stage(path.join(workspace, from), path.join(staged, to));
    for (const entry of listed) stage(entry.kind === "local" ? entry.source : fetched.files[entry.spec], path.join(staged, entry.path));
    const recorded = record({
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
      console.error(`pin: warning: the request to ${url}, made while Yarn resolved the project, failed (${error}), so it is not pinned; the install refuses it if it is made again`);
    }
    return {requests: recorded.requests};
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

module.exports = {
  main: (files) => main(files).catch((e) => fail(e.stack || String(e))),
  pinProjectPlugins,
};
