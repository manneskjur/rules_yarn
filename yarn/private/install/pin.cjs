"use strict";
// `bazel run @<name>_pin//:pin`: writes an install's pin file.
//
// For every npm: entry of the lockfile it asks the registry, through
// rules_yarn's plugin in the pinned Yarn (plugin.cjs, `rules-yarn-npm-info`),
// for the tarball URL and SHA-512 integrity it publishes for exactly that
// version, with the developer's settings for the checkout — registries,
// their authentication, proxies — and the project's plugins the install
// admits loaded, so that a plugin that authenticates registry requests does
// here too; and writes them as a version 1 pin file. A package whose
// registry publishes no SHA-512 integrity is downloaded the same way and its
// bytes hashed, and named in the output. Bazel's downloader checks every
// pinned integrity when the install fetches. A URL that may carry a
// credential is refused (plugin.cjs, `credentialsIn`), the values of the
// developer's npm credential settings (`rules-yarn-secrets`) included: the
// pin file is committed.
//
// The lockfile's npm: entries are read by the pinned Yarn itself, through
// rules_yarn's plugin (`rules-yarn-lockfile`), on a copy of the lockfile and
// the root manifest in a scratch directory, with only the plugin configured.
//
// Yarn never runs in the checkout. The developer's settings for the checkout
// are read by Yarn's published `Configuration.find` from a Yarn started in a
// scratch directory with the developer's environment (`developerYarn`),
// loading no plugin the checkout's rc files list, so none of those runs or
// is downloaded. That Yarn starts as any `yarn` does, so the plugins the
// developer's home `.yarnrc.yml` lists, and those the developer's
// `YARN_PLUGINS` names, run in it; a scratch directory inside the checkout,
// or with any other rc file above it, is refused, since that rc file's
// plugins would run too. The pin target writes nothing to the checkout but
// the pin file.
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
//   (driver.js, `record`). Every recorded request is pinned, and each is
//   downloaded once more, as Bazel's downloader will fetch it, a plain GET
//   with the developer's transport settings: a URL that then serves other
//   bytes is not reproducible, and fails the pin. When the install would
//   refuse one of the plugins, nothing is recorded, and this says why.
//
// The project is staged for that as the install stages it, from what
// `pin_config.json` names — the root manifest, the lockfile, each
// workspace's manifest (asked of Yarn in the checkout, as the install asks:
// driver.js, `workspaces`), the patches and the plugins' inputs — and the
// plugins at their paths, from what the install loads them from.
//
// What reaches the network: the registry questions and tarball downloads,
// with the developer's settings for the checkout; and the recorder's
// requests and the plugin downloads, with only the developer's transport
// settings (proxies, certificate authority, client certificate, strict TLS,
// per-host network settings), the plugin's other requests being the
// project's own plugins', made under the install's settings.
//
// Which plugins the file lists, and of what kind, the pinned Yarn reads
// (plugin.cjs, `rules-yarn-plugins`) with no plugin of the project loaded.
//
// The install's pin repository (pin_repository.bzl), which depends on no
// file the pin file pins, so that the pin target builds while a pin is
// stale, runs this through `yarn_binary` and an entry point `yarn_pin_entry`
// generates, which finds the install's `pin_config.json`, the selected
// `yarn.js` and the plugin in the runfiles and calls `main` with their
// paths.

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {OUTPUT_VERSION, credentialsIn} = require("./plugin.cjs");
const driver = require("./driver.js");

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

// Why the scratch directory `scratch` cannot be where the developer's Yarn
// starts, or null: Yarn reads every rc file from the directory it starts in
// up to the root, and loads the plugins each lists, so `scratch` must not be
// inside the checkout at `checkout`, nor have an rc file (named
// `YARN_RC_FILENAME`, or `.yarnrc.yml`) above it but the developer's home
// one, which Yarn reads wherever it starts.
function unsafeScratch(scratch, checkout, env = process.env) {
  const real = fs.realpathSync(scratch);
  const project = fs.realpathSync(checkout);
  const where = "the pin target starts Yarn there, in a directory of its own, so that Yarn loads no plugin but the ones your home .yarnrc.yml lists; set TMPDIR to a directory outside the checkout without one";
  if (real === project || real.startsWith(project + path.sep)) return `the temporary directory ${path.dirname(real)} is inside the checkout ${project}, so Yarn would read the checkout's rc files there, and load the plugins they list; ${where}`;
  const rcName = env.YARN_RC_FILENAME || ".yarnrc.yml";
  let home = null;
  try {
    home = fs.realpathSync(os.homedir());
  } catch {
    // No home directory: no rc file is the home one.
  }
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    const rc = path.join(dir, rcName);
    if (fs.existsSync(rc) && !(dir === home && rcName === ".yarnrc.yml")) return `the temporary directory ${path.dirname(real)} has the rc file ${rc} above it, so Yarn would read it there, and load the plugins it lists; ${where}`;
    if (path.dirname(dir) === dir) return null;
  }
}

// What `YARN_PLUGINS` is for the developer's Yarn: the developer's own, each
// of which must be absolute, since Yarn resolves a relative one against the
// directory it starts in, which here is not theirs; then rules_yarn's plugin,
// then `extra`. Throws naming why not.
function yarnPlugins(plugin, extra, env = process.env) {
  const own = (env.YARN_PLUGINS ?? "").split(";").filter((p) => p !== "");
  const relative = own.filter((p) => !path.isAbsolute(p));
  if (relative.length > 0) throw new Error(`your YARN_PLUGINS names ${relative.join(", ")}, which Yarn resolves against the directory it starts in; the pin target starts Yarn in a directory of its own, so give ${relative.length > 1 ? "each" : "it"} as an absolute path`);
  return [...own, plugin, ...extra].join(";");
}

// Runs the pinned Yarn from a scratch directory of its own, with the
// developer's environment, rules_yarn's plugin and the files `extra` added
// to `YARN_PLUGINS` (Yarn's documented variable for loading a plugin by path,
// `yarnPlugins`) and `YARN_IGNORE_PATH`, so that no `yarnPath` runs another
// Yarn, and returns what the plugin's command wrote: `args` are the
// command's, `--output <file>` added. Only the developer's home rc file and
// variables configure that run, the scratch directory being refused when any
// other rc file would (`unsafeScratch`); the plugin's command reads the
// checkout's settings itself, loading none of the plugins its rc files list.
// Throws naming why not.
function developerYarn(yarn, plugin, checkout, what, args, extra = []) {
  const plugins = yarnPlugins(plugin, extra);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-developer-"));
  try {
    const why = unsafeScratch(scratch, checkout);
    if (why !== null) throw new Error(`Yarn cannot ${what} safely: ${why}`);
    const output = path.join(scratch, "output.json");
    const result = cp.spawnSync(process.execPath, [yarn, ...args, "--output", output], {
      cwd: scratch,
      encoding: "utf8",
      maxBuffer: 1 << 30,
      env: {...process.env, YARN_PLUGINS: plugins, YARN_IGNORE_PATH: "1"},
    });
    return pluginOutput(output, what, result);
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

// The developer's transport settings for the checkout at `project`.
function transportSettings(yarn, plugin, project) {
  return developerYarn(yarn, plugin, project, "read the developer's network settings", ["rules-yarn-transport", "--project", project]).settings;
}

// The developer's npm credential settings for the checkout at `project`,
// each {name, value} (plugin.cjs, `rules-yarn-secrets`).
function developerSecrets(yarn, plugin, project) {
  return developerYarn(yarn, plugin, project, "read the developer's credential settings", ["rules-yarn-secrets", "--project", project]).secrets;
}

// The registry's tarball URL and integrity for each of `wanted` (the
// lockfile's npm: entries), asked with the developer's settings for the
// checkout at `project` and the plugin files `loaded` loaded: {packages:
// {<resolution>: {url, integrity}}, hashed: [<resolution>]}.
function registryAnswers(yarn, plugin, project, wanted, loaded = []) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-npm-info-"));
  try {
    const input = path.join(scratch, "input.json");
    fs.writeFileSync(input, JSON.stringify({entries: wanted}));
    return developerYarn(yarn, plugin, project, "ask the registry for the lockfile's packages", ["rules-yarn-npm-info", "--project", project, "--input", input], loaded);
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
  if (!workspace) fail(`run it with \`bazel run @${config.installName}_pin//:pin\`, which says where the workspace is`);
  const project = path.join(workspace, config.project);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-pin-run-"));
  let pinned;
  let hashed;
  try {
    const wanted = npmEntries(yarn, files.plugin, path.join(workspace, config.lockfile));
    const secrets = developerSecrets(yarn, files.plugin, project);

    // The project's plugins first: every entry's download, and the requests
    // made while Yarn resolves the project with them loaded; and the files
    // the install loads them from, which the registry questions load too.
    const plugins = {};
    let requests = {};
    let loaded = [];
    const rc = config.yarnrc === null ? null : path.join(workspace, config.yarnrc);
    const listed = projectPlugins(yarn, files.plugin, rc, project, {});
    if (listed.length > 0) ({requests, loaded} = pinProjectPlugins({config, files, yarn, workspace, project, rc, listed, plugins, secrets, scratch}));

    let packages;
    ({packages, hashed} = registryAnswers(yarn, files.plugin, project, wanted, loaded));
    tarballCredentials(packages, secrets);
    pinned = {version: 1, packages: sorted(packages)};
    if (Object.keys(plugins).length > 0) pinned.plugins = sorted(plugins);
    if (Object.keys(requests).length > 0) pinned.requests = sorted(requests);
  } catch (e) {
    fs.rmSync(scratch, {recursive: true, force: true});
    fail(e.message);
  }
  fs.rmSync(scratch, {recursive: true, force: true});
  const out = path.join(workspace, config.pins);
  fs.writeFileSync(out, JSON.stringify(pinned, null, 2) + "\n");
  console.log(`pin: wrote ${Object.keys(pinned.packages).length} pins to ${path.relative(workspace, out)}`);
  for (const url of Object.keys(pinned.plugins || {})) console.log(`pin: pinned the Yarn plugin from ${url}`);
  for (const url of Object.keys(pinned.requests || {})) console.log(`pin: pinned the request to ${url}`);
  if (hashed.length > 0) {
    console.log(`pin: the registry publishes no SHA-512 integrity for these, so their downloaded bytes were hashed:\n  ${hashed.join("\n  ")}`);
  }
}

// Throws when a tarball URL of `packages` ({<resolution>: {url}}, the
// registry's answers) may carry a credential, `secrets` (the developer's
// credential settings) among them, naming it.
function tarballCredentials(packages, secrets) {
  for (const [resolution, {url}] of Object.entries(packages)) {
    const why = credentialsIn(url, secrets);
    if (why !== null) throw new Error(`the registry gives ${url} as the tarball of ${resolution}, which the pin file cannot record: ${why}`);
  }
}

// Stages the project into `staged` as the install stages it, from what
// `config` (pin_config.json) names, paths relative to `workspace`: the root
// manifest, the lockfile, each workspace's manifest, which Yarn finds in the
// checkout at `project` (driver.js, `workspaces`), the patches and the
// plugins' inputs. Throws naming why not.
function stageProject(config, files, yarn, workspace, project, staged, scratch, workspaces) {
  stage(path.join(workspace, config.packageJson), path.join(staged, "package.json"));
  stage(path.join(workspace, config.lockfile), path.join(staged, "yarn.lock"));
  const found = workspaces({plugin: files.plugin, yarn, project, out: path.join(scratch, "workspaces")});
  if (found.errors.length > 0) throw new Error(found.errors.join("\n"));
  for (const {path: dir} of found.workspaces) {
    if (dir !== ".") stage(path.join(project, dir, "package.json"), path.join(staged, dir, "package.json"));
  }
  for (const [from, to] of [...config.patches, ...config.pluginInputs]) stage(path.join(workspace, from), path.join(staged, to));
}

const isHttp = (spec) => /^https?:/.test(spec);

// Pins the plugins `listed` (`rules-yarn-plugins`) into `plugins`, held to
// the install's trust gate (`config.localPlugins`, `config.externalPlugins`),
// in `scratch`, which the caller removes. Returns {requests, loaded}: the
// requests checked with the plugins loaded, and the files the install loads
// them from, staged in `scratch`; both empty when the install would not load
// every one of them. A URL that may carry a credential, `secrets` (the
// developer's credential settings) among them, is refused. Throws naming why
// not. `seams` replaces the steps that run Yarn, for tests.
function pinProjectPlugins({config, files, yarn, workspace, project, rc, listed, plugins, secrets, scratch}, seams = {transportSettings, downloads, projectPlugins, record: driver.record, workspaces: driver.workspaces}) {
  const {localPlugins, externalPlugins} = config;
  const none = {requests: {}, loaded: []};
  if (typeof localPlugins !== "boolean" || typeof externalPlugins !== "boolean") throw new Error("the pin configuration gives `localPlugins` and `externalPlugins` as no booleans");
  if (!localPlugins && !externalPlugins) {
    console.error("pin: the project's .yarnrc.yml lists Yarn plugins, and the install loads none (`local_plugins` and `external_plugins` are off), so the pin target downloads and runs none of them and pins nothing for them");
    return none;
  }
  // A plugin download only `external_plugins` uses: an external plugin
  // loads from it, and a local one is compared with it.
  const specs = externalPlugins ? [...new Set(listed.map((e) => e.spec).filter(isHttp))] : [];
  for (const entry of listed) {
    const why = externalPlugins && isHttp(entry.spec) ? credentialsIn(entry.spec, secrets) : null;
    if (why !== null) throw new Error(`.yarnrc.yml lists the Yarn plugin ${entry.given} with the spec ${entry.spec}, which the pin file cannot record: ${why}`);
  }
  const transport = seams.transportSettings(yarn, files.plugin, project);
  const fetchedDir = path.join(scratch, "plugins");
  fs.mkdirSync(fetchedDir, {recursive: true});
  const fetched = specs.length > 0 ? seams.downloads(yarn, files.plugin, transport, specs, fetchedDir) : {files: {}, failed: {}};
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
    console.error(`pin: the install refuses the Yarn plugin${refused.length > 1 ? "s" : ""} ${refused.join(", ")} under its \`local_plugins\` and \`external_plugins\`, so the pin target runs none of the project's plugins, records no requests, and asks the registry without them`);
    return none;
  }

  // The project staged as the install stages it, the plugins at their
  // paths, from what the install loads them from.
  const staged = path.join(scratch, "stage");
  stageProject(config, files, yarn, workspace, project, staged, scratch, seams.workspaces);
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
  const urls = Object.keys(recorded.requests);
  for (const url of urls) {
    const why = credentialsIn(url, secrets);
    if (why !== null) throw new Error(`a request to ${url} was made while Yarn resolved the project, and cannot be pinned: ${why}`);
  }

  // Each answer downloaded once more as Bazel's downloader will fetch it: a
  // plain GET, with no header of Yarn's or a plugin's, through the
  // developer's transport settings. Bytes other than those recorded mean the
  // install could not be given what the plugin was.
  const againDir = path.join(scratch, "again");
  fs.mkdirSync(againDir, {recursive: true});
  const again = urls.length > 0 ? seams.downloads(yarn, files.plugin, transport, urls, againDir) : {files: {}, failed: {}};
  const unstable = urls.flatMap((url) => {
    if (!Object.hasOwn(again.files, url)) return [`${url}, which could not be downloaded again (${again.failed[url]})`];
    const got = sha256(fs.readFileSync(again.files[url]));
    return got === recorded.requests[url].sha256 ? [] : [`${url}, which returned bytes with the SHA-256 ${recorded.requests[url].sha256} when recorded and ${got} when downloaded again`];
  });
  if (unstable.length > 0) throw new Error(`what ${unstable.length > 1 ? "these URLs serve" : "this URL serves"} is not reproducible, so the pin target cannot pin ${unstable.length > 1 ? "them" : "it"}: ${unstable.join("; ")}. Bazel's downloader fetches each pinned answer by its SHA-256, so the install would fail to fetch it`);
  return {requests: recorded.requests, loaded: listed.map((entry) => path.join(staged, entry.path))};
}

module.exports = {
  main: (files) => main(files).catch((e) => fail(e.stack || String(e))),
  developerSecrets,
  pinProjectPlugins,
  registryAnswers,
  tarballCredentials,
  transportSettings,
  unsafeScratch,
  yarnPlugins,
};
