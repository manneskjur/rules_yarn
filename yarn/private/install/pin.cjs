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

// The lockfile's npm: entries, each {resolution, ident, version}, as the
// pinned Yarn reads them; throws naming why not.
function npmEntries(yarn, plugin, lockfile) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules_yarn-pin-"));
  try {
    const project = path.join(scratch, "project");
    for (const dir of ["project", "home", "global", "cache", "tmp"]) fs.mkdirSync(path.join(scratch, dir));
    fs.copyFileSync(lockfile, path.join(project, "yarn.lock"));
    // A manifest of its own, without workspaces, so that Yarn looks for none
    // the scratch copy lacks: Project.find reads the lockfile whatever the
    // manifest says.
    fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({name: "rules-yarn-pin", private: true}));
    const rcName = `.rules-yarn-${crypto.randomBytes(16).toString("hex")}.yml`;
    fs.writeFileSync(path.join(project, rcName), JSON.stringify({enableNetwork: false, plugins: [{path: plugin}]}));
    const output = path.join(scratch, "output.json");
    const result = cp.spawnSync(process.execPath, [yarn, "rules-yarn-lockfile", "--output", output], {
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
    if (result.status !== 0) throw new Error(`Yarn could not read yarn.lock:\n${result.stdout}${result.stderr}`);
    if (!fs.existsSync(output)) throw new Error(`rules_yarn's Yarn plugin wrote no list of the lockfile's entries, so Yarn did not run it:\n${result.stdout}${result.stderr}`);
    const read = JSON.parse(fs.readFileSync(output, "utf8"));
    if (read.version !== OUTPUT_VERSION) throw new Error(`the list of the lockfile's entries rules_yarn's Yarn plugin wrote is not of version ${OUTPUT_VERSION}`);
    if (read.errors.length > 0) throw new Error(read.errors.join("\n"));
    return read.npm;
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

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

  const sorted = Object.fromEntries(Object.entries(packages).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const out = path.join(workspace, config.pins);
  fs.writeFileSync(out, JSON.stringify({version: 1, packages: sorted}, null, 2) + "\n");
  console.log(`pin: wrote ${Object.keys(sorted).length} pins to ${path.relative(workspace, out)}`);
  if (hashed.length > 0) {
    console.log(`pin: the registry publishes no SHA-512 integrity for these, so their downloaded bytes were hashed:\n  ${hashed.join("\n  ")}`);
  }
}

module.exports = {
  main: (files) => main(files).catch((e) => fail(e.stack || String(e))),
};
