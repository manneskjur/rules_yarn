"use strict";
// The layout driver, run by the install repository rule in four steps.
//
//   node driver.js workspaces <config.json>
//     Asks Yarn which workspaces the project in its checkout has, through
//     rules_yarn's plugin (plugin.cjs, `rules-yarn-workspaces`), run in a
//     scratch directory, and writes <out>/workspaces.json: {"errors": [...]}
//     or {"errors": [], "workspaces": [{"path": <dir>, "patterns": [...],
//     "scripts": [...]}, ...]}, the root's included, sorted by directory.
//     Given `fields`, it also writes each workspace's package.json, whole and
//     projected (project.js), under <out>/whole and <out>/projected.
//
//   node driver.js plugins <config.json>
//     Asks Yarn which plugins the project's `.yarnrc.yml` has it load, local
//     or external, through rules_yarn's plugin (plugin.cjs,
//     `rules-yarn-plugins`), run in a scratch directory with no plugin of the
//     project loaded, and writes <out>/plugins.json: {"errors": [...]} or
//     {"errors": [], "plugins": [{"path", "given", "kind", "spec",
//     "downloadUrl", "checksum", "source"}, ...]}, in the file's order. `given`
//     and `spec` are for messages, without the credential a URL there may
//     carry; `downloadUrl` is the real `spec`.
//
//   node driver.js plan <config.json>
//     Reads and checks the project, and writes <out>/plan.json:
//     {"errors": [...]} or {"errors": [], "tarballs": [<resolution>, ...],
//     "paths": {<resolution>: [<path>, ...]}, "notices": [...], "standIns":
//     {<resolution>: <version>}, "whole": <why there are none, or null>,
//     "checksums": {<resolution>: <checksum or null>}}, the
//     npm: entries to install for the declared architectures, the paths Yarn
//     requests each at, what to tell of the settings (yarnrc.js), the entries
//     whose files the install does not need (standins.js), and what yarn.lock
//     records of each. Yarn itself reads the project, through rules_yarn's plugin (plugin.cjs,
//     `rules-yarn-plan`), offline.
//
//   node driver.js install <config.json>
//     Puts a stand-in for each package not fetched in Yarn's cache, through
//     rules_yarn's plugin (plugin.cjs, `rules-yarn-prepare`), serves the
//     fetched tarballs from a loopback server, runs the pinned Yarn against them with
//     rules_yarn's plugin, whose hook reports what Yarn laid out, and writes
//     <out>/layout.json and an archive of each package that is not made from
//     its tarball alone under <out>/archives, or <out>/errors.json. Then, for each
//     workspace named in `production`, runs Yarn's own production focus of
//     it and writes <out>/production.json (production.js); and when
//     `hoisted` is true, runs Yarn's install of the whole project with the
//     node-modules linker and writes <out>/hoisted.json, the layout as data.
//
// And for the pin target (pin.cjs), which calls it in-process:
//
//   record(config)
//     Records the network requests the project's plugins make while Yarn
//     resolves the project from its lockfile, in a copy of the project
//     staged as the install stages it, under the install's settings and
//     environment, then resolves again in a fresh copy as the install's plan
//     does, answering only what was recorded: a request that check refuses
//     fails the pin, and a recorded one it never makes is not pinned, so the
//     pins are what the install's plan requests. Only rules_yarn's recorder
//     reaches the network, with the developer's transport settings.
//
// The configuration is written by the repository rule; design.md, "Yarn
// computes the layout, offline, from the ruleset's configuration", is the
// account of every step.

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const cp = require("node:child_process");

const archive = require("./archive.js");
const {deriveLayout, namePackages} = require("./layout.js");
const {buildErrors} = require("./builds.js");
const {OUTPUT_VERSION, redacted, redactMessage} = require("./plugin.cjs");
const {archiveRefusals, byBytes, deriveHoisted, deriveProduction, hoistedListing, hoistedRefusals, productionRefusals} = require("./production.js");
const {projected} = require("./project.js");
const {readManifest, withoutInstallScripts} = require("./scripts.js");
const {leftover, lockfileChange, withChecksums} = require("./standins.js");
const {collision, collisionError, holdTo, packageFiles, readZip} = require("./unpack.js");
const {parseSyml} = require("./syml.js");
const {CARRIED, carriedFiles, lockfileRefusal} = require("./yarnrc.js");

const crypto = require("node:crypto");

// Yarn looks for its configuration file under this name in the project and in
// every directory above it, and loads any plugin such a file names. A fixed
// name could be placed above the repository ahead of time; a name drawn afresh
// for every run cannot be.
function rcFilename() {
  return `.rules-yarn-${crypto.randomBytes(16).toString("hex")}.yml`;
}
const LAYOUT_VERSION = 6;

// The directory of the install repository holding the lockfile of each
// workspace's runs, at `<workspace>/yarn.lock` (repository.bzl).
const RUN_LOCKFILES = "_rules_yarn/lockfiles";

// The host as the install repository's `host` attribute names it: its
// system and CPU as the repository rule names them, on Linux its libc,
// `unknown` when Yarn's reading of it decides nothing, and `cs` or `ci` for
// whether the file system the install is written to tells names apart by case,
// which decides whether packages whose paths differ only by case can sit side
// by side. Null for a host the install does not run on, or whose case
// sensitivity is not known.
function hostOf({platform, arch, libc, caseSensitive}) {
  const os = {darwin: "darwin", linux: "linux", win32: "windows"}[platform];
  const cpu = {arm64: "arm64", x64: "amd64"}[arch];
  if (!os || !cpu || typeof caseSensitive !== "boolean") return null;
  const fsCase = caseSensitive ? "cs" : "ci";
  return os === "linux" ? `${os}_${cpu}_${libc ?? "unknown"}_${fsCase}` : `${os}_${cpu}_${fsCase}`;
}

// Whether the file system holding dir tells names apart by case: a file
// written there is looked up by another case, and removed. As the extension
// probes its own directory, in the same output base.
function caseSensitive(dir) {
  const probe = path.join(dir, ".rules_yarn-case-probe");
  fs.writeFileSync(probe, "");
  try {
    return !fs.existsSync(path.join(dir, ".RULES_YARN-CASE-PROBE"));
  } finally {
    fs.rmSync(probe);
  }
}

// Whether the install may be kept in Bazel's repository contents cache,
// whose key holds `host` but nothing else of the host: only when `host` is
// the host the install ran on (actual: {platform, arch, libc}), and it
// determines everything `current` in `architectures` resolves to. A libc
// the extension could not read, `unknown`, is not compared, and leaves the
// install reproducible only when libc is named without `current`.
function reproducibility({host, actual, architectures}) {
  const no = (reason) => ({reproducible: false, reason});
  const real = hostOf(actual);
  const m = /^(darwin|linux|windows)_(arm64|amd64)(?:_(glibc|musl|unknown))?_(cs|ci)$/.exec(host ?? "");
  if (!m || real === null) return no(`the install's host is given as ${host}, and it ran on ${real}`);
  const [, os, cpu, libc, fsCase] = m;
  const realParts = real.split("_");
  const [realOs, realCpu] = realParts;
  const realLibc = realOs === "linux" ? realParts[2] : undefined;
  const realCase = realParts[realParts.length - 1];
  if (os !== realOs || cpu !== realCpu || fsCase !== realCase || (os === "linux") !== (libc !== undefined) || (libc !== undefined && libc !== "unknown" && libc !== realLibc)) {
    return no(`the install's host is given as ${host}, and it ran on ${real}`);
  }
  if (libc === "unknown") {
    const named = (architectures || {}).libc;
    if (!Array.isArray(named) || named.includes("current")) return no("the host's libc is not known, and the install leaves libc to the host's");
  }
  return {reproducible: true, reason: null};
}

// A message that may quote a file, a line break of it included, as one line:
// the first line of a refusal stands alone (stage.bzl, `refusal_message`).
const oneLine = (text) => text.replace(/\s*\n\s*/g, " ");

function readJson(file, what, read = (f) => JSON.parse(fs.readFileSync(f, "utf8"))) {
  try {
    return read(file);
  } catch (e) {
    throw new Error(`${what} cannot be read as JSON: ${oneLine(e.message)}`);
  }
}

// Everything plan and install both need that is read before Yarn runs: the
// project's manifest, carried settings and pins, and the refusals of
// `production` and `hoisted`. What Yarn reads of the project, it checks
// itself, in `plan`.
function load(config) {
  const errors = [];
  const project = config.project;
  const yaml = require(config.jsYaml);
  if (typeof config.plugin !== "string" || !fs.existsSync(config.plugin)) {
    return {errors: [`rules_yarn's Yarn plugin is not at ${config.plugin}, so Yarn cannot read the project for the install`]};
  }
  // Anything unreadable is reported, not thrown, for the repository rule to say
  // it as it says every refusal (stage.bzl, `refuse`).
  let packageJson;
  try {
    packageJson = readJson(path.join(project, "package.json"), "package.json", readManifest);
  } catch (e) {
    return {errors: [e.message]};
  }
  if (packageJson === null || typeof packageJson !== "object" || Array.isArray(packageJson)) {
    return {errors: ["package.json is not a JSON object"]};
  }
  const secrets = config.secrets ?? [];
  const shown = (url) => redacted(url, secrets);
  let carried = null;
  if (config.yarnrc) {
    try {
      const text = fs.readFileSync(config.yarnrc, "utf8");
      carried = carriedFiles(text, yaml);
      const refusal = lockfileRefusal(text, yaml, config);
      if (refusal !== null) return {errors: [refusal]};
    } catch (e) {
      return {errors: [e.message]};
    }
  }
  let pinsText;
  try {
    pinsText = fs.readFileSync(config.pins, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return {errors: [`the pin file does not exist; run \`bazel run @${config.installName}_pin//:pin\``]};
    return {errors: [`the pin file cannot be read (${e.message})`]};
  }
  if (pinsText.trim() === "") return {errors: [`the pin file is empty; run \`bazel run @${config.installName}_pin//:pin\``]};
  let pins;
  try {
    pins = JSON.parse(pinsText);
  } catch (e) {
    return {errors: [`the pin file cannot be read as JSON (${oneLine(e.message)}); run \`bazel run @${config.installName}_pin//:pin\``]};
  }
  // The workspaces named in `production`, by the name Yarn knows each by.
  // Refused here, before any Yarn run, are what a production focus or the
  // hoisted layout cannot honour (production.js). An install given neither
  // reads no workspace manifest here.
  if (typeof config.hoisted !== "boolean") errors.push("the driver configuration gives `hoisted` as neither true nor false");
  if (typeof config.verifyLinks !== "boolean") errors.push("the driver configuration gives `verifyLinks` as neither true nor false");
  if (!Array.isArray(config.projectPlugins) || !config.projectPlugins.every((p) => typeof p === "string")) errors.push("the driver configuration gives `projectPlugins` as no list of paths");
  if (config.requests === null || typeof config.requests !== "object" || Array.isArray(config.requests)) errors.push("the driver configuration gives `requests` as no mapping of URLs to files");
  if (config.unfetchedRequests === null || typeof config.unfetchedRequests !== "object" || Array.isArray(config.unfetchedRequests) || !Object.values(config.unfetchedRequests).every((u) => u !== null && typeof u === "object" && typeof u.why === "string" && typeof u.repository === "string")) errors.push("the driver configuration gives `unfetchedRequests` as no mapping of URLs to {why, repository}");
  const hoisted = config.hoisted === true;
  const manifests = {".": packageJson};
  for (const workspace of (config.production || []).length > 0 || hoisted ? config.workspaces : []) {
    try {
      manifests[workspace] = readJson(path.join(project, workspace, "package.json"), `${workspace}/package.json`, readManifest);
    } catch (e) {
      errors.push(e.message);
    }
  }
  let production;
  try {
    production = productionRefusals({
      production: config.production || [],
      workspaces: config.workspaces,
      architectures: config.architectures,
      yarnrc: config.yarnrc ? fs.readFileSync(config.yarnrc, "utf8") : null,
      manifests,
      yaml,
    });
  } catch (e) {
    return {errors: [`\`production\` could not be checked: ${e.message}`]};
  }
  errors.push(...production.errors);
  try {
    errors.push(...archiveRefusals({
      productionCache: config.productionCache === true,
      architectures: config.architectures,
      yarnrc: config.yarnrc ? fs.readFileSync(config.yarnrc, "utf8") : null,
      yaml,
    }));
  } catch (e) {
    return {errors: [`\`production_cache\` could not be checked: ${e.message}`]};
  }
  try {
    errors.push(...hoistedRefusals({
      hoisted,
      build: config.build,
      architectures: config.architectures,
      yarnrc: config.yarnrc ? fs.readFileSync(config.yarnrc, "utf8") : null,
      manifests,
      yaml,
    }));
  } catch (e) {
    return {errors: [`\`hoisted\` could not be checked: ${e.message}`]};
  }
  return {errors, pins, carried, focusNames: production.names, yaml};
}

// The output rules_yarn's plugin wrote to `file` for `what`, which the
// caller removed before Yarn ran: a missing file is a Yarn run that did not
// run the plugin's command or hook, and is refused, as is the output of
// another version of the plugin.
function pluginOutput(file, what, yarnOutput) {
  if (!fs.existsSync(file)) {
    throw new Error(withOutput(`rules_yarn's Yarn plugin wrote no ${what}, so Yarn did not run it`, yarnOutput));
  }
  const output = readJson(file, `the ${what} rules_yarn's Yarn plugin wrote`);
  if (output === null || typeof output !== "object" || output.version !== OUTPUT_VERSION) {
    throw new Error(`the ${what} rules_yarn's Yarn plugin wrote is not of version ${OUTPUT_VERSION}`);
  }
  return output;
}

// Writes the two configuration files Yarn reads in `work`: the project's
// carried settings one directory above the project, and the install's own in
// it, which is nearer and so decides wherever both say something
// (configUtils.ts) — as long as both are mappings, which carriedFiles sees to.
function writeSettings(work, project, rcName, carried, settings) {
  fs.writeFileSync(path.join(work, rcName), carried ? carried.layered : "");
  // JSON is YAML, and this one holds no null, so it is written without a
  // YAML writer.
  fs.writeFileSync(path.join(project, rcName), JSON.stringify(settings, null, 1));
}

// The plan, which Yarn computes: on a copy of the project as staged, with the
// install's settings but no registry, Yarn reads the project and its
// lockfile (Project.find) and rules_yarn's plugin applies the ruleset's
// refusals and chooses the tarballs (check.js). Every error is reported with
// the ones read before Yarn ran.
function plan(config) {
  const loaded = load(config);
  if (loaded.pins === undefined) return {errors: loaded.errors};
  const work = path.join(config.out, "plan");
  fs.rmSync(work, {recursive: true, force: true});
  const project = path.join(work, "project");
  copyProject(config.project, project);
  for (const dir of ["home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(work, dir), {recursive: true});
  const rcName = rcFilename();
  const requests = servedRequests(work, null, config);
  writeSettings(work, project, rcName, loaded.carried, installSettings({loopback: null, architectures: config.architectures, layout: null, plugin: config.plugin, verifyLinks: null, ...projectPluginSettings(config, project, requests)}));
  const input = path.join(work, "input.json");
  const output = path.join(work, "output.json");
  fs.writeFileSync(input, JSON.stringify({
    workspaces: config.workspaces,
    pins: loaded.pins,
    pinsFile: config.pinsFile,
    build: config.build,
    production: config.production,
    hoisted: config.hoisted,
    projectPlugins: config.projectPlugins,
    installName: config.installName,
    yarnVersion: config.yarnVersion,
    yarnrc: config.yarnrc,
  }));
  const result = cp.spawnSync(process.execPath, [config.yarn, "rules-yarn-plan", "--input", input, "--output", output], {
    cwd: project,
    env: yarnEnvironment(work, rcName),
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  const yarnOutput = outputOf(result, loaded.carried);
  let planned;
  try {
    const refused = requests && requests.refused();
    if (refused && refused.length > 0) throw new Error(refusedRequests(refused, config));
    if (result.status !== 0) throw new Error(withOutput("Yarn could not read the project for the install's checks", yarnOutput));
    planned = pluginOutput(output, "plan", yarnOutput);
  } catch (e) {
    return {errors: [...loaded.errors, e.message]};
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
  const errors = [...loaded.errors, ...planned.errors];
  if (errors.length > 0) return {errors};
  return {errors: [], notices: loaded.carried?.notices ?? [], tarballs: planned.tarballs, paths: planned.paths, patches: planned.patches, standIns: planned.standIns, whole: planned.whole, checksums: planned.checksums};
}

// The project's workspaces, which Yarn discovers in its checkout
// (`config.project`): the plugin's `rules-yarn-workspaces`, in a scratch
// directory under `config.out` that holds only the install's settings, so
// that neither the checkout's configuration nor anything above it is read.
function workspaces(config) {
  if (typeof config.plugin !== "string" || !fs.existsSync(config.plugin)) {
    return {errors: [`rules_yarn's Yarn plugin is not at ${config.plugin}, so Yarn cannot read the project for the install`]};
  }
  const work = path.join(config.out, "discover");
  fs.rmSync(work, {recursive: true, force: true});
  for (const dir of ["home", "global", "cache", "tmp", "run"]) fs.mkdirSync(path.join(work, dir), {recursive: true});
  const rcName = rcFilename();
  fs.writeFileSync(path.join(work, "run", rcName), JSON.stringify(installSettings({loopback: null, architectures: null, plugin: config.plugin, layout: null, verifyLinks: null, projectPlugins: [], requests: null}), null, 1));
  const output = path.join(work, "output.json");
  const result = cp.spawnSync(process.execPath, [config.yarn, "rules-yarn-workspaces", "--project", config.project, "--output", output], {
    cwd: path.join(work, "run"),
    env: yarnEnvironment(work, rcName),
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  const yarnOutput = outputOf(result, null);
  try {
    if (result.status !== 0) throw new Error(withOutput("Yarn could not read the project's workspaces", yarnOutput));
    const discovered = pluginOutput(output, "list of workspaces", yarnOutput);
    if (discovered.errors.length > 0) return {errors: discovered.errors};
    if (config.fields !== undefined) writeManifests(config, discovered.workspaces);
    return {errors: [], workspaces: discovered.workspaces};
  } catch (e) {
    return {errors: [e.message]};
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

// Each workspace's package.json as it is, for a run of its scripts, and as an
// install reads it.
function writeManifests({project, out, fields}, workspaces) {
  for (const {path: workspace} of workspaces) {
    const text = fs.readFileSync(path.join(project, workspace, "package.json"), "utf8");
    for (const [kind, content] of [["whole", text], ["projected", projected(text, fields)]]) {
      const file = path.join(out, kind, workspace, "package.json");
      fs.mkdirSync(path.dirname(file), {recursive: true});
      fs.writeFileSync(file, content);
    }
  }
}

// The plugins the project's `.yarnrc.yml` (`config.yarnrc`, in the checkout,
// or null) has Yarn load, which Yarn reads (check.js, `projectPlugins`): the
// plugin's `rules-yarn-plugins`, in a scratch directory under `config.out`
// holding only the install's settings, so that no plugin of the project, nor
// anything above the checkout, is loaded. `config.downloads` is the file
// pinned for each external plugin's URL, whose checksum Yarn checks.
function plugins(config) {
  if (typeof config.plugin !== "string" || !fs.existsSync(config.plugin)) {
    return {errors: [`rules_yarn's Yarn plugin is not at ${config.plugin}, so Yarn cannot read the project for the install`]};
  }
  if (config.downloads === null || typeof config.downloads !== "object" || Array.isArray(config.downloads)) {
    return {errors: ["the driver configuration gives `downloads` as no mapping of URLs to files"]};
  }
  const work = path.join(config.out, "plugins");
  fs.rmSync(work, {recursive: true, force: true});
  for (const dir of ["home", "global", "cache", "tmp", "run"]) fs.mkdirSync(path.join(work, dir), {recursive: true});
  const rcName = rcFilename();
  fs.writeFileSync(path.join(work, "run", rcName), JSON.stringify(installSettings({loopback: null, architectures: null, plugin: config.plugin, layout: null, verifyLinks: null, projectPlugins: [], requests: null}), null, 1));
  const input = path.join(work, "input.json");
  const output = path.join(work, "output.json");
  fs.writeFileSync(input, JSON.stringify({rc: config.yarnrc, project: config.project, downloads: config.downloads}));
  const result = cp.spawnSync(process.execPath, [config.yarn, "rules-yarn-plugins", "--input", input, "--output", output], {
    cwd: path.join(work, "run"),
    env: yarnEnvironment(work, rcName),
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  const yarnOutput = outputOf(result, null);
  try {
    if (result.status !== 0) throw new Error(withOutput("Yarn could not read the project's plugins", yarnOutput));
    const read = pluginOutput(output, "list of plugins", yarnOutput);
    if (read.errors.length > 0) return {errors: read.errors};
    return {errors: [], plugins: read.plugins};
  } catch (e) {
    return {errors: [e.message]};
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

// The file rules_yarn's hook answers requests from in a run that loads the
// project's plugins, under `work`, or null for an install that loads none:
// the file pinned for each URL (`served`, by default `config.requests`), the
// loopback registry's origin, whose requests the hook passes on to Yarn, and
// two files it writes URLs to: of every other request, which `refused` reads
// back, and of every one it answered, which `used` reads back. A refused
// request fails the install even when the plugin that made it recovers.
function servedRequests(work, loopback, config, served = config.requests) {
  if (config.projectPlugins.length === 0) return null;
  const file = path.join(work, "requests.json");
  const refused = path.join(work, "refused-requests.txt");
  const used = path.join(work, "used-requests.txt");
  fs.writeFileSync(refused, "");
  fs.writeFileSync(used, "");
  fs.writeFileSync(file, JSON.stringify({loopback: loopback === null ? null : new URL(loopback).origin, served, refused, used}));
  return {file, refused: () => urlsIn(refused), used: () => urlsIn(used)};
}

// The distinct URLs written to `file`, one per line, in order.
const urlsIn = (file) => [...new Set(fs.readFileSync(file, "utf8").split("\n").filter((l) => l !== ""))];

// Why the install refused `urls`: each optional answer Bazel could not fetch
// (`config.unfetchedRequests`, <url>: {why, repository}, the repository
// that fetches it) is named so; any other, the pin
// file records no answer for. Each URL as a message may show it (plugin.cjs,
// `redacted`).
function refusedRequests(urls, config) {
  const unfetched = config.unfetchedRequests ?? {};
  const missing = urls.filter((url) => Object.hasOwn(unfetched, url));
  const unpinned = urls.filter((url) => !Object.hasOwn(unfetched, url));
  const pin = `bazel run @${config.installName}_pin//:pin`;
  // What was refused and what to run, on one line; then the rest.
  const said = [];
  const more = [];
  if (unpinned.length > 0) {
    const [them, they, are] = unpinned.length > 1 ? ["them", "they", "are"] : ["it", "it", "is"];
    said.push(`Yarn, or a Yarn plugin of the project, requested ${unpinned.map((u) => redacted(u)).join(", ")}, which the pin file records no answer for, and the install refused ${them}. If the project, its plugins or what they read changed since the pin file was written, run \`${pin}\`.`);
    more.push(`Otherwise ${they} ${are} made only while Yarn fetches or links, or with a URL that differs from run to run, which the pin target does not record and the install cannot answer. The install answers only the requests the pin target recorded, under the install's own settings and environment, while Yarn resolved the project from its lockfile, checked by resolving it again with only those answers.`);
  }
  for (const url of missing) {
    said.push(`Yarn, or a Yarn plugin of the project, requested ${redacted(url)}, whose answer the pin file records as optional, and Bazel could not fetch it (${redactMessage(unfetched[url].why)}), so the install refused it. Once the URL serves what is pinned, run \`bazel fetch --force --repo=${unfetched[url].repository}\` and build again; if it now serves another file, run \`${pin}\`.`);
    more.push(`Bazel keeps that outcome of ${redacted(url)}. It is optional since resolving again while pinning did not request it; the pin target pins it as required if resolving requests it.`);
  }
  return [said.join(" "), ...more].join("\n");
}

// The requests the project's plugins make while Yarn resolves the project
// from its lockfile, for the pin target, pinned by construction: recorded by
// rules_yarn's plugin (`rules-yarn-record`), then checked by resolving again
// as the install's plan does (`rules-yarn-resolve`), in a fresh copy, with
// only the recorded answers served. A request the check refuses fails the
// pin, naming why it was not recorded when it failed then. Every recorded
// request is pinned: those the check made again as required, whose answer
// the install must fetch, and the others, which a plugin made in one run and
// not another (a fallback raced against a slow answer), as optional, whose
// answer the install serves only when Bazel could fetch it. A request made
// after Yarn finished resolving, which neither run waits for, fails the pin
// too, and so does a URL recorded with two different answers (plugin.cjs,
// `record`). URLs in messages are redacted of `config.secrets`, the
// developer's secret settings, and of what may carry a credential
// (plugin.cjs, `redacted`). `config`:
//
// - out: a scratch directory, which is emptied;
// - project: the project, staged as the install stages it (pin.cjs);
// - yarnrc: the project's `.yarnrc.yml`, or null, whose carried settings
//   the runs are given as the install's are (yarnrc.js);
// - jsYaml, plugin, yarn: as for `plan`;
// - projectPlugins: the project's plugins, by their paths in `project`;
// - architectures: the install's `supported_architectures`;
// - transport: the developer's transport settings (`rules-yarn-transport`),
//   which only the recorder's own requests are made with.
//
// Returns {errors} or {errors: [], requests: {<url>: {sha256} or {sha256,
// optional: true}}, failed: [{url, error}]}, with the requests that failed
// when recorded, which the check did not make again.
function record(config) {
  if (typeof config.plugin !== "string" || !fs.existsSync(config.plugin)) {
    return {errors: [`rules_yarn's Yarn plugin is not at ${config.plugin}, so Yarn cannot record the project's requests`]};
  }
  const secrets = config.secrets ?? [];
  const shown = (url) => redacted(url, secrets);
  let carried = null;
  if (config.yarnrc) {
    try {
      carried = carriedFiles(fs.readFileSync(config.yarnrc, "utf8"), require(config.jsYaml));
    } catch (e) {
      return {errors: [e.message]};
    }
  }
  const work = path.join(config.out, "record");
  fs.rmSync(work, {recursive: true, force: true});
  const answers = path.join(work, "answers");
  fs.mkdirSync(answers, {recursive: true});
  try {
    // A run of `command` in a fresh copy of the project under `work/<name>`,
    // with the install's settings, whose requests file `writeRequests(dir)`
    // writes; returns the plugin's output.
    const run = (name, command, writeRequests, input) => {
      const dir = path.join(work, name);
      const project = path.join(dir, "project");
      copyProject(config.project, project);
      for (const sub of ["home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(dir, sub), {recursive: true});
      const rcName = rcFilename();
      const requests = writeRequests(dir, project);
      writeSettings(dir, project, rcName, carried, installSettings({
        loopback: null,
        architectures: config.architectures,
        plugin: config.plugin,
        layout: null,
        verifyLinks: null,
        projectPlugins: config.projectPlugins.map((p) => path.join(project, p)),
        requests,
      }));
      const output = path.join(dir, "output.json");
      const args = [config.yarn, command, "--output", output];
      if (input !== undefined) {
        fs.writeFileSync(path.join(dir, "input.json"), JSON.stringify(input));
        args.push("--input", path.join(dir, "input.json"));
      }
      const result = cp.spawnSync(process.execPath, args, {cwd: project, env: yarnEnvironment(dir, rcName), encoding: "utf8", maxBuffer: 1 << 30});
      const yarnOutput = outputOf(result, carried);
      if (result.status !== 0) throw new Error(withOutput("Yarn could not resolve the project from its lockfile for the pin target", yarnOutput));
      return pluginOutput(output, `${command} output`, yarnOutput);
    };

    const lateFile = path.join(work, "late-requests.txt");
    fs.writeFileSync(lateFile, "");
    const recorded = run("record", "rules-yarn-record", (dir) => {
      const file = path.join(dir, "requests.json");
      fs.writeFileSync(file, JSON.stringify({record: true, answers, late: lateFile}));
      return file;
    }, {transport: config.transport});
    const lateUrls = urlsIn(lateFile);
    if (lateUrls.length > 0) {
      return {errors: [...recorded.errors, `Yarn, or a Yarn plugin of the project, requested ${lateUrls.map(shown).join(", ")} after Yarn finished resolving the project, without Yarn waiting for it; the pin target records only what Yarn waits for while it resolves, so the install could not answer it`]};
    }
    if (recorded.errors.length > 0) return {errors: recorded.errors};

    let served = null;
    const checked = run("check", "rules-yarn-resolve", (dir) => {
      served = servedRequests(dir, null, config, Object.fromEntries(Object.entries(recorded.requests).map(([url, {sha256}]) => [url, path.join(answers, sha256)])));
      return served.file;
    });
    const refused = served.refused();
    if (refused.length > 0) {
      const why = new Map(recorded.failed.map(({url, error}) => [url, error]));
      const told = refused.map((url) => (why.has(url) ? `${shown(url)}, which failed when the pin target made it (${why.get(url)})` : `${shown(url)}, which was not requested while recording`));
      return {errors: [`resolving the project again with only the answers it recorded, Yarn, or a Yarn plugin of the project, requested ${told.join("; ")}; the install would refuse ${refused.length > 1 ? "them" : "it"}, so the pin target pins nothing. Run it again once ${refused.length > 1 ? "they succeed" : "it succeeds"}; a request whose URL differs from run to run cannot be pinned`]};
    }
    if (checked.errors.length > 0) return {errors: checked.errors};
    const used = new Set(served.used());
    const requests = Object.fromEntries(Object.entries(recorded.requests).map(([url, {sha256}]) => [url, used.has(url) ? {sha256} : {sha256, optional: true}]));
    return {errors: [], requests, failed: recorded.failed};
  } catch (e) {
    return {errors: [e.message]};
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

// The settings that load the project's plugins in a run in `project`, a copy
// of the staged project: each at its path in that copy, in the order
// `.yarnrc.yml` lists them, and the requests file.
function projectPluginSettings(config, project, requests) {
  return {projectPlugins: config.projectPlugins.map((p) => path.join(project, p)), requests: requests === null ? null : requests.file};
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 1) + "\n");
}

// Serves exactly the paths Yarn requests for each fetched tarball, as the
// plan gives them, and records any other request.
function serve(tarballs, paths) {
  const files = new Map();
  for (const [resolution, file] of Object.entries(tarballs)) {
    if (!paths || !Array.isArray(paths[resolution])) throw new Error(`the plan gives no path Yarn requests ${resolution} at`);
    for (const p of paths[resolution]) files.set(p, file);
  }
  const refused = [];
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, "http://127.0.0.1").pathname;
    const file = req.method === "GET" ? files.get(p) : undefined;
    if (!file) {
      refused.push(`${req.method} ${req.url}`);
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {"content-type": "application/octet-stream"});
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", (e) => reject(new Error(`the loopback server could not start: ${e.message}`)));
    server.listen(0, "127.0.0.1", () => resolve({server, port: server.address().port, refused}));
  });
}

// The settings the install fixes, in the configuration file nearest the
// project. Each is given explicitly, null where it does not apply:
//
// - loopback: the loopback registry's URL, for a run that fetches;
// - architectures: the install's `supported_architectures`, Yarn's
//   `supportedArchitectures` when it names any;
// - plugin: rules_yarn's plugin (plugin.cjs), listed by its path, for a run
//   that asks the plugin anything;
// - layout: where the plugin's hook writes the installed layout, for the
//   install whose layout is taken (which needs `plugin`);
// - verifyLinks: with `layout`, whether the hook holds every link on disk to
//   Yarn's model of the project (the install's `verify_links`), true or
//   false and always written; without it, null;
// - archives: with `layout`, whether the hook also reports what archives need
//   (the install's `production_cache`);
// - runLockfiles: with `layout`, the directory the hook writes the lockfile of
//   each workspace's package-script runs to, reporting the workspaces each
//   reaches; null where no script can run, without the project's `sources`;
// - platforms: with `layout`, the platforms, each `<os>-<cpu>`, of which the
//   hook reports those each package Yarn left out is for (platforms.bzl); it
//   needs them, so that no install forgets to say what its tree lacks;
// - standIns: with `layout`, the file naming the packages Yarn is given
//   stand-ins for, with what yarn.lock records of each (standins.js); null
//   where Yarn is given every package's own files;
// - projectPlugins: the project's own plugins, by their paths, listed after
//   rules_yarn's, so that Yarn loads them in the order `.yarnrc.yml` gives
//   and rules_yarn's `wrapNetworkRequest` is the innermost (Configuration
//   activates plugins in the order it loads them, and `reduceHook` wraps in
//   that order); empty for a run that loads none;
// - requests: with project plugins, the file that says how rules_yarn's
//   hook handles their requests: answered (servedRequests) or, for the pin
//   target, recorded (record); it needs `plugin`. Without, null.
function installSettings({loopback, architectures, plugin, layout, verifyLinks, archives = false, runLockfiles = null, standIns = null, platforms = null, projectPlugins, requests}) {
  if (!Array.isArray(projectPlugins)) throw new Error("installSettings needs `projectPlugins` as a list");
  if (requests !== null && typeof requests !== "string") throw new Error("installSettings needs `requests` as a string or null");
  if ((projectPlugins.length > 0) !== (requests !== null)) throw new Error("installSettings needs `requests` exactly when it loads project plugins");
  if (requests !== null && plugin === null) throw new Error("installSettings cannot load project plugins without rules_yarn's plugin to answer their requests");
  for (const [name, value] of Object.entries({loopback, plugin, layout})) {
    if (value !== null && typeof value !== "string") throw new Error(`installSettings needs \`${name}\` as a string or null`);
  }
  // Left unsaid, Yarn would take the host's architectures: the install's own
  // are given, as a mapping, or null where none are declared.
  if (architectures !== null && (typeof architectures !== "object" || Array.isArray(architectures))) {
    throw new Error("installSettings needs `architectures` as a mapping or null");
  }
  if (layout !== null && plugin === null) throw new Error("installSettings cannot have the layout written without the plugin");
  if (layout !== null && typeof verifyLinks !== "boolean") throw new Error("installSettings needs `verifyLinks` as true or false when the layout is written");
  if (layout === null && verifyLinks !== null) throw new Error("installSettings needs `verifyLinks` as null when no layout is written");
  if (layout !== null && !Array.isArray(platforms)) throw new Error("installSettings needs `platforms` as a list when the layout is written");
  const rc = {enableNetwork: false};
  if (loopback !== null) {
    rc.networkSettings = {"127.0.0.1": {enableNetwork: true}};
    rc.npmRegistryServer = loopback;
    rc.unsafeHttpWhitelist = ["127.0.0.1"];
  }
  rc.injectEnvironmentFiles = [];
  if (architectures !== null && Object.keys(architectures).length > 0) rc.supportedArchitectures = architectures;
  if (plugin !== null) rc.plugins = [{path: plugin}, ...projectPlugins.map((p) => ({path: p}))];
  if (requests !== null) rc.rulesYarnRequests = requests;
  if (layout !== null) {
    rc.rulesYarnLayoutPath = layout;
    rc.rulesYarnVerifyLinks = verifyLinks;
    if (archives) rc.rulesYarnArchives = true;
    rc.rulesYarnPlatforms = platforms;
    if (runLockfiles !== null) rc.rulesYarnRunLockfiles = runLockfiles;
    if (standIns !== null) rc.rulesYarnStandIns = standIns;
  }
  return rc;
}

// What a run of Yarn printed, and what ended it when Yarn did not: a system
// out of memory kills Yarn with a signal, and Yarn then says nothing. A limit
// left out of the carried settings (yarnrc.js) may be why, so it is told again.
// `carried` is those settings, or null where none are carried; every caller
// says which, so that none leaves the notice out by forgetting it.
function outputOf({stdout, stderr, error, signal}, carried) {
  if (carried === undefined) throw new Error("outputOf needs `carried`, the carried settings or null");
  const printed = `${stdout ?? ""}${stderr ?? ""}${error ? error.message : ""}`;
  if (!signal) return printed;
  return `${printed}${printed === "" || printed.endsWith("\n") ? "" : "\n"}${[`Yarn was ended by ${signal}`, ...(carried?.notices ?? [])].join("\n")}`;
}

// What `yarn install --json` printed, as it prints it without `--json`, and the
// last error it reported: Yarn gives each message its type there, which its text
// does not (StreamReport.ts, `reportJson`). `Failed with errors` closes a failed
// run and says nothing (`finalize`). Anything else, such as an exception, or what
// a plugin wrote before a message with no line break, stays.
function yarnMessages(stdout) {
  const errors = [];
  const lines = stdout.split("\n").map((line) => {
    const [, before, json] = /^(.*?)(\{"type":.*\})$/.exec(line) ?? [];
    let message;
    try {
      message = JSON.parse(json);
    } catch {
      return line;
    }
    if (typeof message?.type !== "string" || typeof message.data !== "string" || typeof message.displayName !== "string") return line;
    const named = message.displayName === "" ? "" : `${message.displayName}: `;
    if (message.type === "error" && !(message.name === 0 && message.data.startsWith("Failed with errors"))) errors.push(`${named}${message.data.split("\n")[0]}`);
    return `${before}➤ ${named}${message.indent ?? ""}${message.data}`;
  });
  return {output: lines.join("\n"), error: errors.at(-1) ?? null};
}

// The line of a failed Yarn run's output (`outputOf`) that says why it failed:
// what ended it, the last error it reported (`error`, of `yarnMessages`), one it
// did not report, or else the first line that is no heading.
function reasonIn(output, error = null) {
  const lines = output.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return lines.find((line) => line.startsWith("Yarn was ended by "))
    ?? error
    ?? lines.find((line) => /^(?:[A-Z]\w* )?\w*Error(?: \[\w+\])?: /.test(line))
    ?? lines.find((line) => !/\bYN0000: /.test(line)) ?? lines[0];
}

// `message`, with the reason a failed run of Yarn gives on its line, and the
// whole output after it where that is more. The reason is not given again where
// the output starts with it.
function withOutput(message, output, error = null) {
  if (!output || output.trim() === "") return message;
  const reason = reasonIn(output, error);
  const whole = output.trim();
  return `${message}: ${whole === reason || whole.startsWith(`${reason}\n`) ? whole : `${reason}\n${output}`}`;
}

// Windows' names for the places HOME and TMPDIR are elsewhere, and the
// directory of the system itself, without which Windows starts no program that
// opens a socket.
function windowsEnvironment(home, tmp, env = process.env) {
  return {USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), TEMP: tmp, TMP: tmp, SystemRoot: env.SystemRoot};
}

// The whole environment Yarn runs in, under `work`.
function yarnEnvironment(work, rcName, platform = process.platform) {
  return {
    ...(platform === "win32" ? windowsEnvironment(path.join(work, "home"), path.join(work, "tmp")) : {}),
    PATH: path.dirname(process.execPath),
    HOME: path.join(work, "home"),
    TMPDIR: path.join(work, "tmp"),
    YARN_RC_FILENAME: rcName,
    YARN_GLOBAL_FOLDER: path.join(work, "global"),
    YARN_CACHE_FOLDER: path.join(work, "cache"),
    YARN_ENABLE_GLOBAL_CACHE: "false",
    // The archives look Yarn's cache files up by name. With a mirror, Yarn puts
    // a part of the checksum in a name (Cache.ts, `getLocatorPath`), which here
    // may be a stand-in's.
    YARN_ENABLE_MIRROR: "false",
    YARN_ENABLE_IMMUTABLE_INSTALLS: "true",
    YARN_CHECKSUM_BEHAVIOR: "throw",
    YARN_NODE_LINKER: "pnpm",
    YARN_ENABLE_SCRIPTS: "false",
    YARN_ENABLE_HARDENED_MODE: "false",
    YARN_ENABLE_TELEMETRY: "false",
    YARN_IGNORE_PATH: "1",
  };
}

function copyProject(from, to) {
  fs.cpSync(from, to, {recursive: true, dereference: true});
}

// How long each of Yarn's steps took, as it prints them (`└ Completed in 3s
// 40ms` after `┌ Link step`), or "" for none: for the log alone, so that an
// output of another form loses only that. Yarn gives no time for a short one.
function yarnSteps(output) {
  const steps = [];
  let step = null;
  for (const line of output.split("\n")) {
    const begun = /┌ (.+?)\s*$/.exec(line), ended = /└ Completed in (.+?)\s*$/.exec(line);
    if (begun) step = begun[1];
    else if (ended && step !== null) steps.push(`${step} ${ended[1]}`);
  }
  return steps.join(", ");
}

// Tells how long each phase took, from the clock's making or the last one's end.
function phaseClock(now = () => performance.now()) {
  const begun = now();
  let last = begun;
  const phases = [];
  const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
  return {
    end(name, detail = "") {
      const at = now();
      phases.push(`${name} ${seconds(at - last)}${detail === "" ? "" : ` (${detail})`}`);
      last = at;
    },
    report: () => `${seconds(last - begun)}: ${phases.join(", ")}`,
  };
}

async function install(config) {
  const phases = phaseClock();
  // Yarn's linkers give files and directories the modes the umask lets
  // through, so a production tree's modes, which its target reports, would
  // otherwise follow the host's (design.md, Evidence). Every Yarn run here
  // is a child of this process and inherits it.
  process.umask(0o022);
  const loaded = load(config);
  if (loaded.errors.length > 0) return {errors: loaded.errors};

  const work = path.join(config.out, "work");
  fs.rmSync(work, {recursive: true, force: true});
  const project = path.join(work, "project");
  copyProject(config.project, project);
  for (const dir of ["home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(work, dir), {recursive: true});

  // What yarn.lock records of each package Yarn is given a stand-in for.
  const standInsFile = path.join(work, "standins.json");
  fs.writeFileSync(standInsFile, JSON.stringify(Object.fromEntries(Object.keys(config.standIns).map((locator) => [locator, config.checksums[locator]]))));
  let standInChecksums;

  const {server, port, refused} = await serve(config.tarballs, config.tarballPaths);
  const loopback = `http://127.0.0.1:${port}`;
  const layoutFile = path.join(work, "layout.json");
  let installOutput = "";
  try {
    const rcName = rcFilename();
    const requests = servedRequests(work, loopback, config);
    // Settings for a run of Yarn in `dir` that installs: the install's own,
    // with the layout written, or a production focus's or the hoisted
    // layout's, which the plugin has no part in but answering the project's
    // plugins' requests.
    const settings = (dir, layout) => installSettings({
      loopback,
      architectures: config.architectures,
      plugin: layout === null && requests === null ? null : config.plugin,
      layout,
      verifyLinks: layout === null ? null : config.verifyLinks,
      archives: config.productionCache === true,
      runLockfiles: config.runs ? path.join(config.out, RUN_LOCKFILES) : null,
      standIns: standInsFile,
      platforms: config.platforms,
      ...projectPluginSettings(config, dir, requests),
    });
    // The requests the project's plugins made that the install refused.
    const refusedByHook = () => (requests === null ? [] : requests.refused());
    writeSettings(work, project, rcName, loaded.carried, settings(project, layoutFile));
    // Where `args` has `--json`, `error` is the last error Yarn reported, and
    // `output` what it prints without.
    const run = (cwd, env, args) => new Promise((resolve) => {
      const child = cp.spawn(process.execPath, [config.yarn, ...args], {cwd, env, stdio: ["ignore", "pipe", "pipe"]});
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      let stdout = "", stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const ended = (code, rest) => {
        const {output, error} = args.includes("--json") ? yarnMessages(stdout) : {output: stdout, error: null};
        resolve({code, signal: rest.signal, error, output: outputOf({stdout: output, stderr, ...rest}, loaded.carried)});
      };
      child.on("error", (error) => ended(-1, {error}));
      child.on("close", (code, signal) => ended(code, {signal}));
    });
    const env = yarnEnvironment(work, rcName);
    const yarn = (args) => run(project, env, args);
    // What Yarn reports for each carried setting, having put `standIns` in the
    // cache, with their checksums (plugin.cjs, `rules-yarn-prepare`); or the
    // failure.
    const prepare = async (cwd, prepareEnv, standIns) => {
      const input = path.join(work, "prepare.json");
      const output = path.join(work, "prepared.json");
      fs.writeFileSync(input, JSON.stringify({settings: CARRIED, standIns}));
      fs.rmSync(output, {force: true});
      const r = await run(cwd, prepareEnv, ["rules-yarn-prepare", "--input", input, "--output", output]);
      return r.code === 0 ? pluginOutput(output, "preparation", r.output) : {failure: r.output};
    };

    // Yarn itself decides what the project's carried settings are: it reads
    // them alone, in their own shape, in a directory nothing else is above
    // that holds this file name, and must accept them; then it must report
    // the same from the files this install reads.
    const installed = await prepare(project, env, config.standIns);
    if (installed.failure) {
      return {errors: [withOutput("Yarn could not read the install's configuration and fill its cache", installed.failure)]};
    }
    if (loaded.carried) {
      const alone = path.join(config.out, "check");
      fs.rmSync(alone, {recursive: true, force: true});
      for (const dir of ["project", "home", "global", "cache"]) fs.mkdirSync(path.join(alone, dir), {recursive: true});
      fs.writeFileSync(path.join(alone, "project", "package.json"), "{}");
      fs.writeFileSync(path.join(alone, "project", rcName), loaded.carried.alone);
      // The file names no plugin, so the environment does, by a path from
      // Yarn's directory: Yarn splits the variable at each `;`, which the
      // install repository's own path may hold. Not by a link, which Windows
      // lets only some accounts make.
      fs.writeFileSync(path.join(alone, "plugin.cjs"), `module.exports = require(${JSON.stringify(config.plugin)});\n`);
      const own = await prepare(path.join(alone, "project"), {...yarnEnvironment(alone, rcName), YARN_PLUGINS: "../plugin.cjs"}, {});
      fs.rmSync(alone, {recursive: true, force: true});
      if (own.failure) {
        return {errors: [withOutput("Yarn does not accept the settings this install carries from .yarnrc.yml", own.failure)]};
      }
      for (const key of CARRIED) {
        if (own.settings[key] !== installed.settings[key]) {
          return {errors: [`Yarn reads ${key} as ${own.settings[key]} from .yarnrc.yml but as ${installed.settings[key]} in the install's configuration, so the install cannot carry it`]};
        }
      }
    }

    // Yarn's copy of yarn.lock holds the stand-ins' checksums, so that it checks
    // them as any package, with no setting of its checks changed: those in the
    // cache too, by `checksumBehavior: throw`, but not one for some platforms
    // only, which Yarn never checks. `--check-cache` would have it
    // fetch each again. That also refuses a checksum of another cache key,
    // which the plan has done (check.js, `checksumErrors`). The copies that
    // `production` and `hoisted` make have no stand-ins, as such an install.
    standInChecksums = installed.checksums;
    const lockfile = path.join(project, "yarn.lock");
    const parse = (text) => loaded.yaml.load(text, {schema: loaded.yaml.FAILSAFE_SCHEMA, json: true});
    const locked = withChecksums(fs.readFileSync(lockfile, "utf8"), standInChecksums, parse);
    fs.writeFileSync(lockfile, locked);

    fs.rmSync(layoutFile, {force: true});
    phases.end("configuration", `${Object.keys(config.standIns).length} stand-ins`);
    const result = await yarn(["install", "--json", "--immutable", "--mode=skip-build"]);
    phases.end("Yarn's install", yarnSteps(result.output));
    installOutput = result.output;
    if (refusedByHook().length > 0) return {errors: [`${refusedRequests(refusedByHook(), config)}\n${result.output}`]};
    if (refused.length > 0) {
      // A locked install asks only for tarballs. A request for anything else
      // is Yarn resolving a dependency the lockfile does not record.
      const metadata = refused.filter((r) => !r.includes("/-/"));
      if (metadata.length > 0) {
        return {errors: [`yarn.lock does not resolve every dependency of the project, so the lockfile would have to be modified: Yarn asked for registry metadata (${metadata.join(", ")}), which a locked install never needs. Run \`yarn install\` in the project, then \`bazel run @${config.installName}_pin//:pin\`.`]};
      }
      return {errors: [`Yarn asked for a tarball no fetched package provides — ${refused.join(", ")}. If it is a platform package, name its platform in the install's \`supported_architectures\`.\n${result.output}`]};
    }
    if (result.code !== 0) {
      return {errors: [...colliding(result.output, path.join(work, "cache")), withOutput("Yarn could not lay out the project", result.output, result.error)]};
    }
    // The errors of an install in `dir` that changed the yarn.lock it was given.
    const relocked = (dir, given, output) => {
      const changed = lockfileChange(given, fs.readFileSync(path.join(dir, "yarn.lock"), "utf8"), parse);
      return changed === null ? [] : [`Yarn changed yarn.lock, which a locked install must not: ${changed}. Run \`yarn install\` in the project, then \`bazel run @${config.installName}_pin//:pin\`.\n${output}`];
    };
    const errors = relocked(project, locked, result.output);
    if (errors.length > 0) return {errors};

    // Each production workspace: Yarn's own focus of it, on a fresh copy of
    // the project as staged, before any install ran in it (a copy of the
    // installed tree would hand the focus the pnpm linker's state), with the
    // install's settings, cache and loopback registry and the node-modules
    // linker. It must ask the registry only for what the install fetched:
    // anything else is the focus resolving what the lockfile does not hold
    // for it, whatever Yarn's exit status.
    for (const [index, entry] of (config.production || []).entries()) {
      const dir = path.join(work, `production-${index}`);
      copyProject(config.project, dir);
      for (const workspace of [".", ...config.workspaces]) withoutInstallScripts(path.join(dir, workspace, "package.json"));
      fs.writeFileSync(path.join(dir, rcName), JSON.stringify(settings(dir, null), null, 1));
      const before = refused.length;
      const focus = await run(dir, {...env, YARN_NODE_LINKER: "node-modules"}, ["workspaces", "focus", loaded.focusNames[entry], "--production"]);
      if (refusedByHook().length > 0) return {errors: [`\`production\` entry ${entry}: ${refusedRequests(refusedByHook(), config)}\n${focus.output}`]};
      const asked = refused.slice(before);
      if (asked.length > 0) {
        const metadata = asked.filter((r) => !r.includes("/-/"));
        return {errors: [`\`production\` entry ${entry}: Yarn's production focus of ${loaded.focusNames[entry]} asked the registry for what the install did not fetch (${asked.join(", ")}), which the install's loopback registry refused. ${metadata.length > 0 ? "A request for registry metadata means the focus resolved a range yarn.lock does not hold: most likely a dependency's range that a dev dependency of the same package overrides in yarn.lock, since a production focus drops devDependencies before resolving. Give the dependency and the dev dependency the same range." : "A request for a tarball means the focus chose a package the install did not; if it is a platform package, name its platform in \`supported_architectures\`."}\n${focus.output}`]};
      }
      if (focus.code !== 0) {
        // With `--json` a focus prints its errors alone (Project.ts,
        // `installWithNewReport`), so it is run so only to tell which they are.
        const {error} = focus.signal ? focus : await run(dir, {...env, YARN_NODE_LINKER: "node-modules"}, ["workspaces", "focus", loaded.focusNames[entry], "--json", "--production"]);
        return {errors: [withOutput(`\`production\` entry ${entry}: Yarn could not focus ${loaded.focusNames[entry]} for production`, focus.output, error)]};
      }
    }
    if (config.production?.length > 0) phases.end("Yarn's production installs");

    // The hoisted layout: Yarn's install of the whole project, dev
    // dependencies included, with the node-modules linker, on a fresh copy of
    // the project as staged, with the install's settings, cache and loopback
    // registry, as for production. The install above already held the
    // project to its lockfile, so anything the registry refused here is this
    // run resolving what the install did not.
    if (config.hoisted) {
      const dir = path.join(work, "hoisted");
      copyProject(config.project, dir);
      fs.writeFileSync(path.join(dir, rcName), JSON.stringify(settings(dir, null), null, 1));
      const before = refused.length;
      const hoisted = await run(dir, {...env, YARN_NODE_LINKER: "node-modules"}, ["install", "--json", "--immutable", "--mode=skip-build"]);
      if (refusedByHook().length > 0) return {errors: [`\`hoisted\`: ${refusedRequests(refusedByHook(), config)}\n${hoisted.output}`]};
      const asked = refused.slice(before);
      if (asked.length > 0) {
        return {errors: [`\`hoisted\`: Yarn's install with the node-modules linker asked the registry for what the install did not fetch (${asked.join(", ")}), which the install's loopback registry refused.\n${hoisted.output}`]};
      }
      if (hoisted.code !== 0) {
        return {errors: [withOutput("`hoisted`: Yarn could not lay the project out with the node-modules linker", hoisted.output, hoisted.error)]};
      }
      const relockedHere = relocked(dir, fs.readFileSync(path.join(config.project, "yarn.lock"), "utf8"), hoisted.output);
      if (relockedHere.length > 0) return {errors: relockedHere};
      phases.end("Yarn's hoisted install");
    }
  } finally {
    server.close();
  }

  // What Yarn laid out, as the plugin's hook reported it.
  let installed;
  let layout;
  try {
    installed = namePackages(pluginOutput(layoutFile, "layout", installOutput));
    layout = deriveLayout(installed);
  } catch (e) {
    return {errors: [`the install's layout cannot be taken from Yarn: ${e.message}`]};
  }
  const byLocation = new Map(installed.packages.map((p) => [p.location, p]));

  // The installed packages of the names in `build`: every installed version
  // of each, as Yarn laid it out, which only node-gyp may build, held to the
  // build Yarn would run for it (builds.js). A version Yarn disables
  // (`Project.disabledLocators`), being for another platform, it still lays
  // out, but not as the package, and it is not built.
  const toBuild = new Map();
  const buildRefusals = [];
  const named = new Set(config.build);
  const found = new Set();
  for (const dir of layout.packages) {
    const pkg = byLocation.get(dir);
    if (pkg.disabled || !named.has(pkg.ident)) continue;
    // An assertion: a package named for building has its own files.
    if (pkg.build === undefined) return {errors: [`${pkg.locator} is named in \`build\`, but the install did not read it`]};
    found.add(pkg.ident);
    const name = `${pkg.ident}@${pkg.version}`;
    toBuild.set(dir, name);
    buildRefusals.push(...buildErrors(name, pkg.build));
  }
  for (const name of named) {
    if (!found.has(name)) buildRefusals.push(`\`build\` names ${name}, but Yarn installed no version of it for the install's architectures`);
  }
  if (buildRefusals.length > 0) return {errors: buildRefusals};

  // Each installed package Yarn fetched is built from its pinned tarball by an
  // action that checks it (unpack.js); a patched one from an archive of the
  // tree Yarn made and checked here, and so is one Yarn lays out only in name,
  // being for a platform the install does not declare. The tarball is the one of
  // its locator without its virtual part (structUtils.devirtualizeLocator, which
  // the plugin reports): a package resolved with peers is the same package.
  fs.rmSync(path.join(config.out, "archives"), {recursive: true, force: true});
  fs.mkdirSync(path.join(config.out, "archives"));
  phases.end("reading the layout");
  // What yarn.lock records of every package, for those made here. Yarn itself
  // does not check one that only some platforms use.
  const locked = new Map(Object.values(parseSyml(fs.readFileSync(path.join(config.project, "yarn.lock"), "utf8"), loaded.yaml, "yarn.lock")).map((entry) => [entry.resolution, entry.checksum]));
  // The file in Yarn's cache of a package made here, once it is seen to match.
  const made = (locator, file) => {
    const zip = fs.readFileSync(file);
    if (!locked.has(locator)) throw new Error("yarn.lock does not record the package");
    if (locked.get(locator) !== undefined) holdTo(zip, locked.get(locator));
    return zip;
  };
  const packages = [];
  const unchecked = new Set(Object.keys(config.standIns));
  for (const dir of layout.packages) {
    const pkg = byLocation.get(dir);
    const build = toBuild.has(dir) ? {build: toBuild.get(dir)} : {};
    const resolution = layout.devirtualized[dir];
    if (Object.hasOwn(config.checksums, resolution)) {
      unchecked.delete(resolution);
      packages.push({path: dir, tarball: resolution, checksum: recorded(resolution, pkg, config.checksums), ...build});
      continue;
    }
    // By the package's own directory in the store, so that its action's
    // inputs keep their names whatever other packages are installed.
    const file = `archives/${dir.split("/")[2]}.rya`;
    try {
      const zip = pkg.cached === undefined ? null : made(resolution, pkg.cached);
      fs.writeFileSync(path.join(config.out, file), archiveOf(zip, pkg.ident, path.join(project, layout.installedAt[dir])));
    } catch (e) {
      return {errors: [`${pkg.locator}: ${e.message}`]};
    }
    packages.push({path: dir, archive: file, ...build, ...(pkg.leftOutFor ? {locator: resolution, leftOutFor: pkg.leftOutFor} : {})});
  }
  if (unchecked.size > 0) return {errors: [`the install gave Yarn stand-ins for packages it then installed nowhere, so nothing would check them: ${[...unchecked].join(", ")}`]};
  const archived = packages.filter((p) => p.archive).length;
  phases.end("each package's files", `${packages.length} packages, ${archived} archived`);

  // What a package-script run needs from this install besides the tree and
  // the lockfile: the settings carried from .yarnrc.yml, which the run gives
  // Yarn as this install did, and each workspace's script names, which the
  // run's rules check at analysis. The run finds the installed packages in
  // the tree itself (yarn/private/run/plugin.cjs), so Yarn's install state
  // is not kept.
  fs.writeFileSync(path.join(config.out, "yarnrc_carried.yml"), loaded.carried ? loaded.carried.shaping : "");

  let production;
  let executables;
  try {
    executables = config.production?.length > 0 || config.hoisted ? executablesOf(installed) : null;
    production = productionLayouts(config, loaded, project, work, layout, executables);
  } catch (e) {
    return {errors: [`\`production\` could not be derived: ${e.message}`]};
  }
  if (production.errors.length > 0) return {errors: production.errors};
  let hoisted;
  try {
    hoisted = hoistedLayout(config, loaded, project, work, layout, executables);
  } catch (e) {
    return {errors: [`\`hoisted\` could not be derived: ${e.message}`]};
  }
  if (hoisted.errors.length > 0) return {errors: hoisted.errors};
  for (const workspace of [".", ...config.workspaces]) {
    if (!installed.workspaces.includes(workspace)) {
      return {errors: [`${workspace} is listed as a workspace, but Yarn did not install it as one`]};
    }
  }
  if (config.productionCache) {
    // Yarn's cache files of the packages no action makes from a tarball: those
    // Yarn patched. Of the others, a stand-in's would be no use.
    const fromTarballs = {};
    const patched = {};
    fs.mkdirSync(path.join(config.out, "production_cache"));
    for (const [locator, pkg] of Object.entries(installed.files)) {
      if (Object.hasOwn(config.checksums, locator)) fromTarballs[pkg.file] = {tarball: locator, checksum: recorded(locator, pkg, config.checksums)};
      // Not in the plan, which has what Yarn fetches.
      else if (pkg.unfetched) fromTarballs[pkg.file] = {tarball: locator, checksum: locked.get(locator) ?? "none"};
      else {
        try {
          fs.writeFileSync(path.join(config.out, "production_cache", pkg.file), made(locator, path.join(work, "cache", pkg.file)));
          patched[`production_cache/${pkg.file}`] = locked.get(locator) ?? "none";
        } catch (e) {
          return {errors: [`${locator}: ${e.message}`]};
        }
      }
    }
    const destination = path.join(config.out, "production_project");
    fs.mkdirSync(destination);
    const paths = {};
    let index = 0;
    function copy(relative) {
      const source = path.join(config.project, relative);
      if (fs.statSync(source).isDirectory()) {
        for (const name of fs.readdirSync(source).sort(byBytes)) {
          copy(relative === "" ? name : relative + "/" + name);
        }
      } else {
        const filename = "production_project/" + index++;
        fs.copyFileSync(source, path.join(config.out, filename));
        paths[filename] = relative;
      }
    }
    copy("");
    writeJson(path.join(config.out, "production_project.json"), {
      files: paths,
      manifests: [".", ...config.workspaces].map((workspace) => path.posix.join(workspace, "package.json")),
      cache: fromTarballs,
      patched,
      architectures: installed.declared,
      conditional: installed.conditional,
      graph: withoutHost(installed.graph, [[loopback, "<the install's registry>"], [work, "<install>"], ...(config.paths ?? [])]),
    });
  }
  // An assertion: no checksum of a stand-in is in anything handed on.
  const handed = [JSON.stringify(packages)];
  if (config.productionCache) handed.push(fs.readFileSync(path.join(config.out, "production_project.json"), "utf8"));
  if (config.runs) for (const workspace of Object.keys(installed.reached)) handed.push(fs.readFileSync(path.join(config.out, RUN_LOCKFILES, workspace, "yarn.lock"), "utf8"));
  const left = leftover(handed, standInChecksums);
  if (left.length > 0) return {errors: [`the install would hand on the checksums of its stand-ins for ${left.join(", ")}, not yarn.lock's`]};
  phases.end("what the targets are made of");
  fs.rmSync(work, {recursive: true, force: true});
  phases.end("deleting Yarn's files");
  return {
    errors: [],
    took: phases.report(),
    layout: {
      version: LAYOUT_VERSION,
      packages,
      links: layout.links,
      bins: layout.bins,
      projectLinks: layout.projectLinks,
      dependencies: layout.dependencies,
      scopes: layout.scopes,
      architectures: installed.architectures,
      yarn: config.yarnVersion,
      node: process.version,
      reached: installed.reached ?? {},
    },
    production: production.production,
    hoisted: hoisted.hoisted,
    libc: installed.architecture.libc,
  };
}

// The archive of a package's tree, for the action that builds it. The names are
// checked in Yarn's own zip, since what a file system made of colliding ones
// does not show in the tree.
//
// So are the modes, which not every file system has.
//
// - zip: Yarn's of the package, or null where its cache has none
function archiveOf(zip, ident, tree) {
  return archive.pack(tree, zip === null ? null : executablesIn(zip, ident));
}

// The files a package's zip has executable, by their paths in the package.
function executablesIn(zip, ident) {
  return new Set(packageFiles(readZip(zip), ident).filter((file) => !file.directory && file.executable).map((file) => file.path));
}

// What `deriveProduction` and `deriveHoisted` take as `executables`: on Windows,
// where no file has a mode, what Yarn's zips say; null elsewhere.
function executablesOf(installed, platform = process.platform) {
  if (platform !== "win32") return null;
  return Object.fromEntries(installed.packages.filter((p) => p.ident !== undefined).map((p) => [p.location, p.cached === undefined ? new Set() : executablesIn(fs.readFileSync(p.cached), p.ident)]));
}

// What to say when Yarn's link step failed because a file was there already: the
// two names of the package that the file system took for one, of which Yarn's
// error has the second. Nothing where that is not why.
//
// - output: Yarn's
// - cache: its cache, in which the package is
function colliding(output, cache) {
  const [, name] = /EEXIST: .*\/\.store\/[^/]+\/package\/([^'\n]+)'/.exec(output.replaceAll("\\", "/")) ?? [];
  if (name === undefined) return [];
  const found = new Set();
  for (const file of fs.readdirSync(cache).filter((one) => one.endsWith(".zip")).sort(byBytes)) {
    const same = collision(readZip(fs.readFileSync(path.join(cache, file))).map((entry) => entry.name));
    if (same?.some((one) => one.endsWith(`/${name}`))) found.add(collisionError(same));
  }
  return [...found];
}

// The checksum of a package's zip that the action making the package holds it to,
// or `none` for one that only some platforms use, of which Yarn records none. A
// package with neither is refused: nothing would check it. Yarn gives none for
// one that yarn.lock still has a checksum of, from when a dependent required it;
// the action checks that.
//
// - pkg: what the plugin reports of it: `checksum` and `conditional`
// - checksums: what the plan read in yarn.lock
function recorded(locator, pkg, checksums) {
  if (pkg.checksum === null && pkg.conditional) return checksums[locator] ?? "none";
  if (checksums[locator] !== null && checksums[locator] !== pkg.checksum) throw new Error(`yarn.lock records the checksum ${checksums[locator]} for ${locator}, and Yarn installed it with ${pkg.checksum}`);
  if (pkg.checksum === null) throw new Error(`${locator} has no checksum, and Yarn does not say that it is for some platforms only, so nothing would check it`);
  return pkg.checksum;
}

// production.json: each production entry's packages, links and directories,
// and the install's store directory for each store target they name.
function productionLayouts(config, loaded, project, work, layout, executables) {
  const entries = {};
  const stores = {};
  const errors = [];
  if ((config.production || []).length === 0) return {errors, production: {entries, stores}};
  const locators = layout.locators;
  const workspaces = [".", ...config.workspaces];
  const linkDirectories = [...new Set(layout.projectLinks.map((l) => l.directory))].filter((d) => !workspaces.includes(d)).sort(byBytes);
  for (const [index, entry] of config.production.entries()) {
    const derived = deriveProduction({
      root: path.join(work, `production-${index}`),
      installRoot: project,
      installLocators: locators,
      installedAt: layout.installedAt,
      workspaces,
      linkDirectories,
      focus: entry,
      build: config.build,
      yaml: loaded.yaml,
      executables,
    });
    errors.push(...derived.errors.map((e) => `\`production\` entry ${entry}: ${e}`));
    entries[entry] = {packages: derived.packages, links: derived.links, directories: derived.directories};
    Object.assign(stores, derived.stores);
  }
  return {errors, production: {entries, stores: Object.fromEntries(Object.entries(stores).sort(([a], [b]) => byBytes(a, b)))}};
}

// hoisted.json, for `hoisted`: each package location of the whole project's
// hoisted layout with its store target, the `.bin` entries among the package
// locations, the links into workspace and `link:` directories with the
// directories they lead to, the files Yarn's tree has executable and those
// of them the install's directories do not, by path under the project root,
// the install's store directory for each store target, and the layout's
// listing (production.js, hoistedListing). Null when `hoisted` is false.
function hoistedLayout(config, loaded, project, work, layout, executables) {
  if (!config.hoisted) return {errors: [], hoisted: null};
  const locators = layout.locators;
  const workspaces = [".", ...config.workspaces];
  const linkDirectories = [...new Set(layout.projectLinks.map((l) => l.directory))].filter((d) => !workspaces.includes(d)).sort(byBytes);
  const derived = deriveHoisted({
    root: path.join(work, "hoisted"),
    installRoot: project,
    installLocators: locators,
    installedAt: layout.installedAt,
    workspaces,
    linkDirectories,
    build: config.build,
    yaml: loaded.yaml,
    executables,
  });
  if (derived.errors.length > 0) return {errors: derived.errors.map((e) => `\`hoisted\`: ${e}`), hoisted: null};
  const under = (field) => derived.packages.flatMap((p) => p[field].map((f) => `${p.path}/${f}`)).sort(byBytes);
  return {
    errors: [],
    hoisted: {
      packages: Object.fromEntries(derived.packages.map((p) => [p.path, p.target])),
      bins: derived.bins,
      links: derived.links,
      directories: derived.directories,
      executables: under("executables"),
      madeExecutable: under("madeExecutable"),
      stores: derived.stores,
      listing: hoistedListing(derived),
    },
  };
}

// The plugin's `cacheGraph` with nothing in it that differs from one fetch to
// another: a reason may name the loopback registry's port or a path of the
// install's. named: as withoutPaths takes it. The `dependency` a reason is of is
// a range as the project has it, and must be cleaned too if the install ever
// takes a protocol whose ranges Yarn gives a path, such as `file:`.
function withoutHost(graph, named) {
  const clean = (refused) => refused.map((one) => ({...one, why: withoutPaths(one.why, named)}));
  return {...graph, packages: graph.packages.map((p) => ({
    ...p,
    ...(p.refused ? {refused: clean(p.refused), refusedEmpty: clean(p.refusedEmpty)} : {}),
    ...(p.unmade ? {unmade: {...p.unmade, why: withoutPaths(p.unmade.why, named)}} : {}),
  }))};
}

// An error message without the install's paths, which Yarn's output and some
// messages hold. named: [path, placeholder] pairs, every absolute path the
// repository rule gave the driver; each is replaced by its placeholder, by
// its path and its real path, longest first.
function withoutPaths(message, named) {
  if (!Array.isArray(named)) throw new Error("withoutPaths needs the paths to replace, as [path, placeholder] pairs");
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
  const all = named.flatMap(([p, name]) => [[p, name], [real(p), name]]);
  let text = String(message);
  // Bazel writes a Windows path with `/`, and Windows' own messages with `\`, or
  // `\\` in text quoted as JSON.
  const written = (p) => (/^[A-Za-z]:[\\/]/.test(p) ? [...new Set(["/", "\\", "\\\\"].map((separator) => p.split(/[\\/]+/).join(separator)))] : [p]);
  const spelled = all.flatMap(([p, name]) => written(p).map((one) => [one, name]));
  for (const [p, name] of spelled.sort(([x], [y]) => y.length - x.length)) text = text.split(p).join(name);
  return text;
}

// What is wrong with the variables Node.js finds its temporary directory by
// (24.21.0, lib/os.js, `tmpdir`: on Windows TEMP, then TMP, and not TMPDIR),
// or null when each names a directory inside `out`.
function temporaryDirectoryError(out, env, platform = process.platform) {
  for (const name of platform === "win32" ? ["TMPDIR", "TEMP", "TMP"] : ["TMPDIR"]) {
    const tmp = env[name];
    const relative = tmp ? path.relative(out, tmp) : null;
    if (!tmp || !path.isAbsolute(tmp) || relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      return `${name} must be a directory inside the install repository, ${out}; it is ${tmp === undefined ? "unset" : tmp}`;
    }
  }
  return null;
}

async function main() {
  const [mode, configFile] = process.argv.slice(2);
  const config = readJson(configFile, "The driver configuration");
  // Temporary files stay inside the repository, which the repository rule
  // arranges (`_run`): with the environment cleared, Node.js would use
  // `/tmp`, a path of the host the install could carry into its tree.
  const misplaced = temporaryDirectoryError(config.out, process.env);
  if (misplaced !== null) throw new Error(misplaced);
  // Whatever a step throws is reported like any other error, with its host
  // paths taken out.
  const unexpected = (e) => ({errors: [`the install failed unexpectedly: ${e && e.stack ? e.stack : String(e)}`]});
  if (mode === "workspaces") {
    let result;
    try {
      result = workspaces(config);
    } catch (e) {
      result = unexpected(e);
    }
    writeJson(path.join(config.out, "workspaces.json"), {...result, errors: result.errors.map((e) => withoutPaths(e, config.paths))});
  } else if (mode === "plugins") {
    let result;
    try {
      result = plugins(config);
    } catch (e) {
      result = unexpected(e);
    }
    writeJson(path.join(config.out, "plugins.json"), {...result, errors: result.errors.map((e) => withoutPaths(e, config.paths))});
  } else if (mode === "plan") {
    let result;
    try {
      result = plan(config);
    } catch (e) {
      result = unexpected(e);
    }
    writeJson(path.join(config.out, "plan.json"), {...result, errors: result.errors.map((e) => withoutPaths(e, config.paths))});
  } else if (mode === "install") {
    let result;
    try {
      result = await install(config);
    } catch (e) {
      result = unexpected(e);
    }
    if (result.errors.length > 0) writeJson(path.join(config.out, "errors.json"), result.errors.map((e) => withoutPaths(e, config.paths)));
    else {
      writeJson(path.join(config.out, "reproducible.json"), reproducibility({
        host: config.host,
        actual: {platform: process.platform, arch: process.arch, libc: result.libc, caseSensitive: caseSensitive(config.out)},
        architectures: config.architectures,
      }));
      writeJson(path.join(config.out, "took.json"), result.took);
      writeJson(path.join(config.out, "production.json"), result.production);
      if (config.hoisted) writeJson(path.join(config.out, "hoisted.json"), result.hoisted);
      writeJson(path.join(config.out, "layout.json"), result.layout);
    }
  } else {
    throw new Error("usage: driver.js workspaces|plugins|plan|install <config.json>");
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.stack || String(e));
    process.exit(1);
  });
}

module.exports = {yarnMessages, reasonIn, withOutput, archiveOf, colliding, recorded, workspaces, plugins, outputOf, plan, record, install, yarnSteps, phaseClock, servedRequests, refusedRequests, pluginOutput, hostOf, caseSensitive, reproducibility, withoutPaths, executablesOf, installSettings, temporaryDirectoryError, yarnEnvironment};
