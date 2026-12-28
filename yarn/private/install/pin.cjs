"use strict";
// `bazel run @<name>_pin//:pin`: writes an install's pin file.
//
// It keeps each pin the file has of an npm: entry of the lockfile (`kept`), and
// writes it as it writes any other. With `-- --all` it keeps none, which mends a
// pin that is wrong though well formed, and follows a registry that changed: it
// has no way to tell either.
//
// For every other npm: entry it asks the registry, through
// rules_yarn's plugin in the pinned Yarn (plugin.cjs, `rules-yarn-npm-info`),
// for the tarball URL and SHA-512 integrity it publishes for exactly that
// version, with the developer's settings for the checkout — registries,
// their authentication, proxies — and the project's plugins the install
// admits loaded, so that a plugin that authenticates registry requests does
// here too, with the developer's whole environment and credentials, and no
// gate (the README's "What the gate does not isolate"); and writes them as a
// version 1 pin file. A package whose
// registry publishes no SHA-512 integrity is downloaded the same way and its
// bytes hashed, and named in the output. Bazel's downloader checks every
// pinned integrity when the install fetches. A URL that may carry a
// credential is refused (plugin.cjs, `credentialsIn`), the values of the
// developer's secret settings (`rules-yarn-secrets`) included: the pin file
// is committed. Every URL a message or warning shows is without those values, a
// user name and password, and its whole query and fragment when a parameter's
// name there may name a credential (`redacted`).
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
//   (driver.js, `record`). Every recorded request is pinned: one the check
//   requested again as required, whose answer the install must fetch, and
//   any other as optional, served by the install only when Bazel could
//   fetch it. As a short-term reproducibility check, each is downloaded once
//   more through Yarn's client with the developer's transport settings, a
//   plain GET: other bytes fail the pin; a download that fails is reported
//   as a transport failure, to run the pin target again. When the install
//   would refuse one of the plugins, nothing is recorded, and this says why.
//
// The project is staged for that exactly as the install stages it, from the
// list `pin_config.json` holds, which the pin repository wrote with the
// install's own code (stage.bzl) — the root manifest, the lockfile, each
// workspace's manifest and the plugins' inputs, the patches apart, which
// resolving from the lockfile does not read — and the
// plugins at their paths, from what the install loads them from. What the
// install refuses of those, the pin target refuses with the same words.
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

const {OUTPUT_VERSION, credentialsIn, redacted, redactMessage} = require("./plugin.cjs");
const driver = require("./driver.js");
const {pinFault} = require("./check.js");
const {projected} = require("./project.js");
const {lockfileRefusal} = require("./yarnrc.js");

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
  if (result.status !== 0) throw new Error(`Yarn could not ${what}:\n${driver.outputOf(result, null)}`);
  if (!fs.existsSync(output)) throw new Error(`rules_yarn's Yarn plugin did not ${what}, so Yarn did not run it:\n${driver.outputOf(result, null)}`);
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

// The values of `env` for the variable `name`, in any case, as Yarn reads
// its variables without case (`getRcFilename`, `getEnvironmentSettings`).
const envValues = (env, name) => Object.entries(env).filter(([key, value]) => key.toUpperCase() === name && typeof value === "string").map(([, value]) => value);

// Why the scratch directory `scratch` cannot be where the developer's Yarn
// starts, or null: Yarn reads every rc file from the directory it starts in
// up to the root, and loads the plugins each lists, so `scratch` must not be
// inside the checkout at `checkout`, nor have an rc file (named by
// `YARN_RC_FILENAME` in any case, every such name looked for, or
// `.yarnrc.yml`) above it but the developer's home one, which Yarn reads
// wherever it starts.
function unsafeScratch(scratch, checkout, env = process.env) {
  const real = fs.realpathSync(scratch);
  const project = fs.realpathSync(checkout);
  const where = "the pin target starts Yarn there, in a directory of its own, so that Yarn loads no plugin but the ones your home .yarnrc.yml lists and your YARN_PLUGINS names; set TMPDIR to a directory outside the checkout without one";
  if (real === project || real.startsWith(project + path.sep)) return `the temporary directory ${path.dirname(real)} is inside the checkout ${project}, so Yarn would read the checkout's rc files there, and load the plugins they list; ${where}`;
  const given = envValues(env, "YARN_RC_FILENAME").filter((name) => name !== "");
  const rcNames = given.length > 0 ? [...new Set(given)] : [".yarnrc.yml"];
  let home = null;
  try {
    home = fs.realpathSync(os.homedir());
  } catch {
    // No home directory: no rc file is the home one.
  }
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    for (const rcName of rcNames) {
      const rc = path.join(dir, rcName);
      if (fs.existsSync(rc) && !(dir === home && rcName === ".yarnrc.yml")) return `the temporary directory ${path.dirname(real)} has the rc file ${rc} above it, so Yarn would read it there, and load the plugins it lists; ${where}`;
    }
    if (path.dirname(dir) === dir) return null;
  }
}

// The name a Yarn plugin file gives itself (`module.exports.name`), read by
// requiring it, which runs none of its factory; throws naming the file.
function pluginName(file) {
  let name;
  try {
    name = require(file).name;
  } catch (e) {
    throw new Error(`the Yarn plugin ${file} cannot be read for its name: ${e.message}`);
  }
  if (typeof name !== "string") throw new Error(`the Yarn plugin ${file} gives no name`);
  return name;
}

// What `YARN_PLUGINS` is for the developer's Yarn: the developer's own, each
// of which must be absolute, since Yarn resolves a relative one against the
// directory it starts in, which here is not theirs; then rules_yarn's plugin,
// then `extra`, the project's plugins the install admits. Yarn reads the
// variable in any case; given in more than one, with different values, it
// is refused, since which one Yarn takes is not published. One of the
// developer's plugins with the name of one of `extra` is refused too: Yarn
// keeps the first plugin of a name and skips the other without a word.
// Throws naming why not.
function yarnPlugins(plugin, extra, env = process.env) {
  const values = [...new Set(envValues(env, "YARN_PLUGINS"))];
  if (values.length > 1) throw new Error(`your environment sets YARN_PLUGINS more than once, in different cases and with different values (${values.join(" and ")}); Yarn reads its variables without case, so set it once`);
  const own = (values[0] ?? "").split(";").filter((p) => p !== "");
  const relative = own.filter((p) => !path.isAbsolute(p));
  if (relative.length > 0) throw new Error(`your YARN_PLUGINS names ${relative.join(", ")}, which Yarn resolves against the directory it starts in; the pin target starts Yarn in a directory of its own, so give ${relative.length > 1 ? "each" : "it"} as an absolute path`);
  if (own.length > 0 && extra.length > 0) {
    const projects = new Map(extra.map((file) => [pluginName(file), file]));
    for (const file of own) {
      const name = pluginName(file);
      if (projects.has(name)) throw new Error(`your YARN_PLUGINS names ${file}, the Yarn plugin ${name}, and so is one of the project's (${path.basename(projects.get(name))}); Yarn would load yours and skip the project's without a word, so the pin target refuses to ask the registry so`);
    }
  }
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
    // Only the user may read it: `rules-yarn-secrets` writes the
    // developer's secrets into it.
    fs.chmodSync(scratch, 0o700);
    const why = unsafeScratch(scratch, checkout);
    if (why !== null) throw new Error(`Yarn cannot ${what} safely: ${why}`);
    const output = path.join(scratch, "output.json");
    // Every case of the variables set here is replaced, as Yarn reads them
    // without case.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["YARN_PLUGINS", "YARN_IGNORE_PATH"].includes(key.toUpperCase())));
    const result = cp.spawnSync(process.execPath, [yarn, ...args, "--output", output], {
      cwd: scratch,
      encoding: "utf8",
      maxBuffer: 1 << 30,
      env: {...env, YARN_PLUGINS: plugins, YARN_IGNORE_PATH: "1"},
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

// The developer's secret settings for the checkout at `project`, each
// {name, value} (plugin.cjs, `rules-yarn-secrets`), with the plugin files
// `loaded` loaded, so that their own secret settings count.
function developerSecrets(yarn, plugin, project, loaded = []) {
  return developerYarn(yarn, plugin, project, "read the developer's secret settings", ["rules-yarn-secrets", "--project", project], loaded).secrets;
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

// The pins to keep of `text`, what the pin file holds or null where there is
// none: {packages, notices}. `packages` are those of the entries `wanted`
// (`npmEntries`) under exactly an entry's resolution, as Yarn writes it in the
// lockfile, that the install would accept, whose URL and digest are plain, with
// nothing that reading them would drop or mend, and whose URL may carry no
// credential, `secrets` among them.
// So a pin of anything but an npm: entry is never taken, nor one of an npm:
// entry for a patched, renamed or otherwise fetched package of its name and
// version. None of a file that is no version 1 pin file. `notices` say why a
// pin of `wanted` is not kept, and name each pin of the file, wanted or not,
// whose URL may carry a credential, without the URL, which nothing here needs.
function kept(text, wanted, secrets) {
  const packages = {};
  const notices = [];
  if (text === null || text.trim() === "") return {packages, notices};
  let held = null;
  try {
    const pins = JSON.parse(text);
    held = pins?.version === 1 && typeof pins.packages === "object" ? pins.packages : null;
  } catch {
    // Not JSON, as with a merge conflict's markers in it.
  }
  if (held === null) {
    if (wanted.length > 0) notices.push("the pin file is not one of version 1 that can be read, so the registry is asked for every package");
    return {packages, notices};
  }
  const resolutions = new Set(wanted.map(({resolution}) => resolution));
  for (const [resolution, pin] of Object.entries(held)) {
    if (mayCarryCredential(pin?.url, secrets)) {
      notices.push(`the pin file's URL of ${resolutions.has(resolution) || NPM_RESOLUTION.test(resolution) ? resolution : "an entry that is not an npm package's"} may carry a credential, so the pin is not kept. If the file was ever committed with it, rotate the credential: it stays in the repository's history`);
    } else if (resolutions.has(resolution)) {
      const fault = pinFault(pin) ?? (plain(pin) ? null : "with a URL or digest that holds stray characters");
      if (fault === null) packages[resolution] = {url: pin.url, integrity: pin.integrity};
      else notices.push(`${resolution} is pinned ${fault}, so the registry is asked for it again`);
    }
  }
  return {packages, notices};
}

// What Yarn writes for a registry package. Any other name in the pin file may
// hold what a message should not show.
const NPM_RESOLUTION = /^(@[\w.~-]+\/)?[\w.~-]+@npm:[\w.+-]+$/;

const plain = ({url, integrity}) => /^https?:\/\/[^\s\\]+$/i.test(url) && `sha512-${Buffer.from(integrity.slice("sha512-".length), "base64").toString("base64")}` === integrity;

// Whether `url`, whatever a pin gives as one, is a URL that may carry a credential.
function mayCarryCredential(url, secrets) {
  return typeof url === "string" && URL.canParse(url) && credentialsIn(url, secrets) !== null;
}

// Writes `text` to `file`, or to what it links to, there or not, by renaming a
// whole file beside it over it: a run that is stopped, or another at the same
// time, leaves one run's file and never part of one. A file that may not be
// written is refused, as writing to it would be.
function replaceFile(file, text) {
  let target = file;
  for (let links = 0; fs.lstatSync(target, {throwIfNoEntry: false})?.isSymbolicLink(); links++) {
    if (links === 40) throw new Error(`${file} is a link that leads to too many others`);
    target = path.resolve(fs.realpathSync(path.dirname(target)), fs.readlinkSync(target));
  }
  if (fs.existsSync(target)) fs.accessSync(target, fs.constants.W_OK);
  const beside = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(8).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(beside, text, {flag: "wx"});
    if (fs.existsSync(target)) fs.chmodSync(beside, fs.statSync(target).mode & 0o777);
    fs.renameSync(beside, target);
  } catch (e) {
    fs.rmSync(beside, {force: true});
    throw e;
  }
}

// files: {config, yarn, plugin, jsYaml}, the paths of the install's
// pin_config.json, the selected Yarn bundle, rules_yarn's Yarn plugin and
// the js-yaml the install reads `.yarnrc.yml` with. args: the command's.
async function main(files, args) {
  const config = JSON.parse(fs.readFileSync(files.config, "utf8"));
  const unknown = args.find((arg) => arg !== "--all");
  if (unknown !== undefined) fail(`unknown argument ${unknown}: it takes only --all, as in \`bazel run @${config.installName}_pin//:pin -- --all\`, which asks the registry for every package again`);
  const yarn = files.yarn;
  const workspace = process.env.BUILD_WORKSPACE_DIRECTORY;
  if (!workspace) fail(`run it with \`bazel run @${config.installName}_pin//:pin\`, which says where the workspace is`);
  const project = path.join(workspace, config.project);
  // What the install refuses of the project as it stages it, which the pin
  // repository read with the install's own code (stage.bzl).
  if (!Array.isArray(config.refusals) || !Array.isArray(config.stage)) fail("the pin configuration gives `refusals` and `stage` as no lists");
  const refusals = [...config.refusals];
  if (refusals.length === 0 && config.yarnrc !== null) {
    try {
      const refusal = lockfileRefusal(fs.readFileSync(path.join(workspace, config.yarnrc), "utf8"), require(files.jsYaml), config);
      if (refusal !== null) refusals.push(refusal);
    } catch (e) {
      refusals.push(e.message);
    }
  }
  if (refusals.length > 0) fail(`yarn.install(name = "${config.installName}") cannot install the project:\n  - ${refusals.join("\n  - ")}`);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-pin-run-"));
  const out = path.join(workspace, config.pins);
  let pinned;
  let hashed = [];
  let asked;
  let secrets = [];
  try {
    const wanted = npmEntries(yarn, files.plugin, path.join(workspace, config.lockfile));
    secrets = developerSecrets(yarn, files.plugin, project);

    // The project's plugins first: every entry's download, and the requests
    // made while Yarn resolves the project with them loaded; and the files
    // the install loads them from, which the registry questions load too.
    const plugins = {};
    let requests = {};
    let loaded = [];
    const rc = config.yarnrc === null ? null : path.join(workspace, config.yarnrc);
    const listed = projectPlugins(yarn, files.plugin, rc, project, {});
    if (listed.length > 0) ({requests, loaded, secrets} = pinProjectPlugins({config, files, yarn, workspace, project, rc, listed, plugins, secrets, scratch}));

    const {packages, notices} = kept(fs.existsSync(out) ? fs.readFileSync(out, "utf8") : null, args.includes("--all") ? [] : wanted, secrets);
    for (const notice of notices) console.error(`pin: ${redactMessage(notice, secrets)}`);
    const missing = wanted.filter(({resolution}) => !Object.hasOwn(packages, resolution));
    asked = missing.length;
    if (asked > 0) {
      const answers = registryAnswers(yarn, files.plugin, project, missing, loaded);
      Object.assign(packages, answers.packages);
      hashed = answers.hashed;
    }
    tarballCredentials(packages, secrets);
    pinned = {version: 1, packages: sorted(packages)};
    if (Object.keys(plugins).length > 0) pinned.plugins = sorted(plugins);
    if (Object.keys(requests).length > 0) pinned.requests = sorted(requests);
  } catch (e) {
    fs.rmSync(scratch, {recursive: true, force: true});
    fail(redactMessage(e.message, secrets));
  }
  fs.rmSync(scratch, {recursive: true, force: true});
  replaceFile(out, JSON.stringify(pinned, null, 2) + "\n");
  console.log(`pin: wrote ${Object.keys(pinned.packages).length} pins to ${path.relative(workspace, out)}: kept ${Object.keys(pinned.packages).length - asked}, asked the registry for ${asked}`);
  for (const url of Object.keys(pinned.plugins || {})) console.log(`pin: pinned the Yarn plugin from ${url}`);
  for (const [url, pin] of Object.entries(pinned.requests || {})) console.log(`pin: pinned the request to ${url}${pin.optional ? ", as optional: resolving again did not request it" : ""}`);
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
    if (why !== null) throw new Error(`the registry gives ${redacted(url, secrets)} as the tarball of ${resolution}, which the pin file cannot record: ${why}`);
  }
}

// Stages the project into `staged` as the install stages it for its plan: each
// file of `config.stage`, which the pin repository wrote from the install's
// own code (stage.bzl), from its path relative to `workspace` to its path in
// the project, a package.json the install projects with only the fields it
// reads (project.js). Written, not copied: a copy has the checkout's mode,
// and a read-only one could not be staged again for `plugin_inputs`.
function stageProject(config, workspace, staged) {
  for (const [from, to, manifest] of config.stage) {
    const [source, target] = [path.join(workspace, from), path.join(staged, to)];
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, manifest ? projected(fs.readFileSync(source, "utf8"), config.manifestFields) : fs.readFileSync(source));
  }
}

const isHttp = (spec) => /^https?:/.test(spec);

// Pins the plugins `listed` (`rules-yarn-plugins`) into `plugins`, held to
// the install's trust gate (`config.localPlugins`, `config.externalPlugins`),
// in `scratch`, which the caller removes. Returns {requests, loaded,
// secrets}: the requests checked with the plugins loaded, each `optional`
// when the check did not request it again; the files the install loads the
// plugins from, staged in `scratch`, both empty when the install would not
// load every one of them; and `secrets`, the developer's secret settings,
// read again with those plugins loaded. A URL that may carry a credential,
// a secret's value among them, is refused; every URL in a message or
// warning is redacted (plugin.cjs, `redacted`). Throws naming why not.
// `seams` replaces the steps that run Yarn, for tests.
function pinProjectPlugins({config, files, yarn, workspace, project, rc, listed, plugins, secrets, scratch}, seams = {transportSettings, downloads, projectPlugins, record: driver.record, developerSecrets}) {
  const {localPlugins, externalPlugins} = config;
  const shown = (url) => redacted(url, secrets);
  const say = (line) => console.error(redactMessage(line, secrets));
  const none = {requests: {}, loaded: [], secrets};
  if (typeof localPlugins !== "boolean" || typeof externalPlugins !== "boolean") throw new Error("the pin configuration gives `localPlugins` and `externalPlugins` as no booleans");
  if (!localPlugins && !externalPlugins) {
    say("pin: the project's .yarnrc.yml lists Yarn plugins, and the install loads none (`local_plugins` and `external_plugins` are off), so the pin target downloads and runs none of them and pins nothing for them");
    return none;
  }
  // A plugin download only `external_plugins` uses: an external plugin
  // loads from it, and a local one is compared with it.
  const specs = externalPlugins ? [...new Set(listed.map((e) => e.downloadUrl).filter(isHttp))] : [];
  const checkSpecs = () => {
    for (const entry of listed) {
      const why = externalPlugins && isHttp(entry.downloadUrl) ? credentialsIn(entry.downloadUrl, secrets) : null;
      if (why !== null) throw new Error(`.yarnrc.yml lists the Yarn plugin ${entry.given} with the spec ${shown(entry.downloadUrl)}, which the pin file cannot record: ${why}`);
    }
  };
  checkSpecs();
  const transport = seams.transportSettings(yarn, files.plugin, project);
  const fetchedDir = path.join(scratch, "plugins");
  fs.mkdirSync(fetchedDir, {recursive: true});
  const fetched = specs.length > 0 ? seams.downloads(yarn, files.plugin, transport, specs, fetchedDir) : {files: {}, failed: {}};
  // An external plugin cannot load without its download; a local one's
  // failing leaves it unpinned, which only the install's comparison of the
  // file under `external_plugins` alone needs, and refuses naming this.
  for (const entry of listed) {
    if (externalPlugins && entry.kind === "external" && !Object.hasOwn(fetched.files, entry.downloadUrl)) throw new Error(`downloading the Yarn plugin ${entry.given} from ${shown(entry.downloadUrl)} failed: ${fetched.failed[entry.downloadUrl]}`);
  }
  for (const [spec, why] of Object.entries(fetched.failed)) {
    say(`pin: warning: downloading ${shown(spec)} failed (${why}), so it is not pinned; with \`local_plugins\` off, the install cannot compare the local plugin with what it serves, and refuses it`);
  }
  for (const [spec, file] of Object.entries(fetched.files)) plugins[spec] = {sha256: sha256(fs.readFileSync(file))};
  if (specs.length > 0) seams.projectPlugins(yarn, files.plugin, rc, project, fetched.files);

  // What the install loads each plugin from, as repository.bzl decides it,
  // or null when it refuses it.
  const sources = listed.map((entry) => {
    if (entry.kind === "external") return externalPlugins ? fetched.files[entry.downloadUrl] : null;
    const download = Object.hasOwn(fetched.files, entry.downloadUrl) ? fetched.files[entry.downloadUrl] : null;
    const same = download !== null && fs.readFileSync(entry.source).equals(fs.readFileSync(download));
    if (download !== null && !same) {
      say(`pin: warning: the Yarn plugin ${entry.given} in the checkout is not what ${shown(entry.downloadUrl)} serves now; the install loads it only with \`local_plugins = True\`, and a clean checkout's Yarn would download the other`);
    }
    return localPlugins ? entry.source : same ? download : null;
  });
  const refused = listed.filter((_, i) => sources[i] === null).map((e) => e.given);
  if (refused.length > 0) {
    say(`pin: the install refuses the Yarn plugin${refused.length > 1 ? "s" : ""} ${refused.join(", ")} under its \`local_plugins\` and \`external_plugins\`, so the pin target runs none of the project's plugins, records no requests, and asks the registry without them`);
    return none;
  }

  // The project staged as the install stages it, the plugins at their
  // paths, from what the install loads them from.
  const staged = path.join(scratch, "stage");
  stageProject(config, workspace, staged);
  for (const [i, entry] of listed.entries()) stage(sources[i], path.join(staged, entry.path));
  const loaded = listed.map((entry) => path.join(staged, entry.path));

  // The developer's secrets again, with the project's plugins loaded, so
  // that a plugin's own secret settings count from here on.
  const more = seams.developerSecrets(yarn, files.plugin, project, loaded);
  secrets = [...secrets, ...more.filter((m) => !secrets.some((s) => s.value === m.value))];
  checkSpecs();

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
    secrets,
  });
  if (recorded.errors.length > 0) throw new Error(redactMessage(recorded.errors.join("\n"), secrets));
  for (const {url, error} of recorded.failed) {
    say(`pin: warning: the request to ${shown(url)}, made while Yarn resolved the project, failed (${error}); Yarn did not make it again resolving with the recorded answers, so it is not pinned`);
  }
  const urls = Object.keys(recorded.requests);
  for (const url of urls) {
    const why = credentialsIn(url, secrets);
    if (why !== null) throw new Error(`a request to ${shown(url)} was made while Yarn resolved the project, and cannot be pinned: ${why}`);
  }

  // A short-term reproducibility check: each answer downloaded once more,
  // through Yarn's own client (`rules-yarn-download`) with the developer's
  // transport settings, as a plain GET with no header of a plugin's. It is
  // not Bazel's fetch, which the install makes later, with Bazel's own
  // client and settings; it only shows an answer that changes from one
  // request to the next. Other bytes refuse the URL; a download that fails
  // says nothing of the answer, and is reported as the transport failure it
  // is.
  const againDir = path.join(scratch, "again");
  fs.mkdirSync(againDir, {recursive: true});
  const again = urls.length > 0 ? seams.downloads(yarn, files.plugin, transport, urls, againDir) : {files: {}, failed: {}};
  const failedAgain = urls.filter((url) => !Object.hasOwn(again.files, url));
  if (failedAgain.length > 0) throw new Error(`downloading ${failedAgain.map((url) => `${shown(url)} (${again.failed[url]})`).join(", ")} again, to check that ${failedAgain.length > 1 ? "their answers do" : "its answer does"} not change, failed: a transport failure, such as a rate limit, not a different answer. Run the pin target again`);
  const unstable = urls.filter((url) => sha256(fs.readFileSync(again.files[url])) !== recorded.requests[url].sha256);
  if (unstable.length > 0) throw new Error(`what ${unstable.length > 1 ? "these URLs serve changes" : "this URL serves changes"} from one request to the next, so the pin target cannot pin ${unstable.length > 1 ? "them" : "it"}: ${unstable.map((url) => `${shown(url)}, which returned bytes with the SHA-256 ${recorded.requests[url].sha256} when recorded and ${sha256(fs.readFileSync(again.files[url]))} when downloaded again`).join("; ")}. The install fetches each pinned answer by its SHA-256`);
  return {requests: recorded.requests, loaded, secrets};
}

module.exports = {
  main: (files) => main(files, process.argv.slice(2)).catch((e) => fail(e.stack || String(e))),
  developerSecrets,
  kept,
  npmEntries,
  pinProjectPlugins,
  registryAnswers,
  replaceFile,
  tarballCredentials,
  transportSettings,
  unsafeScratch,
  yarnPlugins,
};
