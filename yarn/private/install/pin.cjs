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
// - each external plugin's download, from its entry's `spec`, by the SHA-256
//   of its bytes, which must have the entry's `checksum` when one is given,
//   as Yarn's own `hashUtils.makeHash` reads it; and a local plugin's, when
//   its file is exactly what `spec` serves;
// - every network request made while the pinned Yarn resolves the project
//   from its lockfile — which is where a plugin's `reduceDependency` runs —
//   in the developer's checkout with the project's own configuration and
//   plugins and the developer's environment, as `yarn install` would make
//   them, by URL and the SHA-256 of what each returned. rules_yarn's plugin
//   records them through Yarn's published `wrapNetworkRequest` hook,
//   loaded through Yarn's `YARN_PLUGINS`, and the install answers exactly
//   those URLs from the pinned files through the same hook.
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

const {OUTPUT_VERSION} = require("./plugin.cjs");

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

// The network requests made while the pinned Yarn resolves the project from
// its lockfile in the checkout, with the project's configuration and the
// developer's environment, and rules_yarn's plugin added through
// `YARN_PLUGINS` (Yarn's documented variable for loading a plugin by path);
// `YARN_IGNORE_PATH` keeps a `yarnPath` from running another Yarn. Throws
// naming why not.
function recordedRequests(yarn, plugin, project) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-record-"));
  try {
    const output = path.join(scratch, "output.json");
    const result = cp.spawnSync(process.execPath, [yarn, "rules-yarn-record", "--output", output], {
      cwd: project,
      encoding: "utf8",
      maxBuffer: 1 << 30,
      env: {...process.env, YARN_PLUGINS: plugin, YARN_IGNORE_PATH: "1"},
    });
    return pluginOutput(output, "record the requests made while it resolves the project", result).requests;
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`downloading ${url} failed with ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// files: {config, yarn, plugin}, the paths of the install's pin_config.json,
// the selected Yarn bundle and rules_yarn's Yarn plugin.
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

  // The project's plugins: each external one's download, and the requests
  // made while Yarn resolves the project with them loaded.
  const plugins = {};
  let requests = {};
  try {
    const rc = config.yarnrc === null ? null : path.join(workspace, config.yarnrc);
    const listed = projectPlugins(yarn, files.plugin, rc, project, {});
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-plugins-"));
    try {
      // An external plugin's URL is pinned; so is a local one's whose file
      // is byte for byte what its URL serves, the download Yarn leaves in a
      // checkout (this pin target's own runs of Yarn there leave one), so
      // that a checkout without the file installs too. A local plugin whose
      // URL serves something else, or nothing, is a plugin of its own.
      const downloads = {};
      for (const entry of listed) {
        if (Object.hasOwn(downloads, entry.spec) || !/^https?:/.test(entry.spec)) continue;
        let bytes;
        try {
          bytes = await download(entry.spec);
        } catch (e) {
          if (entry.kind === "external") throw e;
          continue;
        }
        if (entry.kind === "local" && !bytes.equals(fs.readFileSync(entry.source))) continue;
        downloads[entry.spec] = path.join(scratch, String(Object.keys(downloads).length));
        fs.writeFileSync(downloads[entry.spec], bytes);
        plugins[entry.spec] = {sha256: sha256(bytes)};
      }
      if (Object.keys(downloads).length > 0) projectPlugins(yarn, files.plugin, rc, project, downloads);
    } finally {
      fs.rmSync(scratch, {recursive: true, force: true});
    }
    if (listed.length > 0) requests = recordedRequests(yarn, files.plugin, project);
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

module.exports = {
  main: (files) => main(files).catch((e) => fail(e.stack || String(e))),
  recordedRequests,
};
