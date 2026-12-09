"use strict";
// Runs a workspace's package.json script through the Yarn the install selected,
// for yarn_run (an action) and yarn_run_test (a test).
//
//   node driver.js --action <config.json>
//     yarn_run's action: paths in the configuration are execution paths.
//
//   node driver.js
//     yarn_run_test's executable, started by the yarn_binary launcher: the
//     configuration is the runfiles path in RULES_YARN_RUN_CONFIG, every path
//     in it a runfiles path, and scratch space is under TEST_TMPDIR.
//
// Before Yarn starts, the install state is checked against the lockfile
// (state.js), since Yarn would otherwise silently resolve the project again.
// The driver then builds a project root in scratch space, in which every
// project path is real (design.md, "The scratch project root"): every
// workspace's package.json; copies, writable, of every file of the workspaces
// the run's workspace reaches; Yarn's links into the project recreated with
// their relative targets; each node_modules a real directory, whose only link
// out is `.store`, to the installed packages. It runs `node <yarn.js> run
// <script> <args>` in the workspace's directory, in an environment built from
// nothing, and copies each declared output out.

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const v8 = require("node:v8");
const zlib = require("node:zlib");

const {restoreState} = require("../install/state.js");

class RunError extends Error {}

// Where each path of the configuration is: an execution path relative to the
// action's working directory, or a runfiles path under RUNFILES_DIR.
function locator(mode) {
  if (mode === "action") return (p) => path.resolve(p);
  const runfiles = process.env.RUNFILES_DIR;
  if (!runfiles) throw new RunError("RUNFILES_DIR is not set; yarn_run_test runs under `bazel test`, which sets it");
  return (p) => path.join(runfiles, p);
}

function readConfig(argv, env) {
  if (argv[0] === "--action" && argv.length === 2) {
    return {config: JSON.parse(fs.readFileSync(argv[1], "utf8")), extraArgs: []};
  }
  const file = env.RULES_YARN_RUN_CONFIG;
  if (!file) throw new RunError("usage: driver.js --action <config.json>, or as yarn_run_test's executable with RULES_YARN_RUN_CONFIG set");
  const runfiles = env.RUNFILES_DIR;
  if (!runfiles) throw new RunError("RUNFILES_DIR is not set; yarn_run_test runs under `bazel test`, which sets it");
  // Arguments given to the test itself (`--test_arg`) follow the rule's own.
  return {config: JSON.parse(fs.readFileSync(path.join(runfiles, file), "utf8")), extraArgs: argv};
}

// The entries of the workspace target's listing that are part of the project
// tree: each line is [kind, short path, execution path].
function readListing(text, prefix) {
  const entries = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [kind, shortPath, execPath] = JSON.parse(line);
    if (!shortPath.startsWith(prefix)) throw new RunError(`${shortPath} is not in the install repository, whose files start ${prefix}`);
    const relative = shortPath.slice(prefix.length);
    entries.push({kind, relative, shortPath, execPath});
  }
  return entries;
}

// The runfiles path of a file by its short path (File.short_path, Bazel
// 9.2.0): `../<repository>/<path>` outside the main repository.
function rlocation(shortPath, workspaceName) {
  return shortPath.startsWith("../") ? shortPath.slice(3) : `${workspaceName}/${shortPath}`;
}

function copyWritable(from, to) {
  fs.mkdirSync(path.dirname(to), {recursive: true});
  fs.copyFileSync(from, to);
  fs.chmodSync(to, fs.statSync(from).mode & 0o111 ? 0o755 : 0o644);
}

function copyTreeWritable(from, to) {
  const stat = fs.statSync(from);
  if (!stat.isDirectory()) return copyWritable(from, to);
  fs.mkdirSync(to, {recursive: true});
  for (const name of fs.readdirSync(from)) copyTreeWritable(path.join(from, name), path.join(to, name));
}

// The project root in scratch space. `entries` is the workspace target's
// listing, `manifests` every workspace's package.json and `extras` the rule's
// extra inputs, each by its project path; `store` the installed store
// packages' directory, or null.
function buildProject({project, entries, manifests, lockfile, store, extras, locate, mode, workspaceName}) {
  fs.mkdirSync(project, {recursive: true});
  const manifestPaths = new Map(manifests.map(([relative, file]) => [relative, locate(file)]));
  for (const [relative, file] of manifestPaths) copyWritable(file, path.join(project, relative));
  copyWritable(lockfile, path.join(project, "yarn.lock"));
  fs.mkdirSync(path.join(project, "node_modules"), {recursive: true});
  for (const entry of entries) {
    if (entry.relative.startsWith("node_modules/.store/")) continue;
    const at = mode === "action" ? locate(entry.execPath) : locate(rlocation(entry.shortPath, workspaceName));
    const to = path.join(project, entry.relative);
    if (entry.kind === "link") {
      fs.mkdirSync(path.dirname(to), {recursive: true});
      fs.symlinkSync(fs.readlinkSync(at), to);
    } else if (entry.kind === "file") {
      // A workspace's package.json is among the copies too when `sources`
      // holds it: the same file, which must say the same.
      if (manifestPaths.has(entry.relative)) {
        if (!fs.readFileSync(at).equals(fs.readFileSync(manifestPaths.get(entry.relative)))) {
          throw new RunError(`${entry.relative} among the sources differs from the one the install read`);
        }
        continue;
      }
      copyWritable(at, to);
    } else {
      throw new RunError(`${entry.relative} is a ${entry.kind}, which a workspace's target does not hold outside node_modules/.store`);
    }
  }
  if (store !== null && fs.existsSync(store)) fs.symlinkSync(store, path.join(project, "node_modules", ".store"));
  for (const [relative, file] of extras) copyTreeWritable(file, path.join(project, relative));
}

// Yarn's configuration file name for the run: drawn afresh, so that no file
// above the scratch directory or in a home directory can carry it.
function rcFilename() {
  return `.rules-yarn-run-${crypto.randomBytes(16).toString("hex")}.yml`;
}

// The settings of design.md, "Environment and configuration": Yarn's as
// `YARN_*` variables, so that a Yarn started anywhere in the run sees them;
// the run's folders in scratch space; `PATH` the Node.js toolchain's
// directory, then the host's /usr/bin and /bin.
function runEnvironment({scratch, rcName, statePath, ci, env}) {
  const fixed = {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: path.join(scratch, "home"),
    TMPDIR: path.join(scratch, "tmp"),
    XDG_CONFIG_HOME: path.join(scratch, "xdg", "config"),
    XDG_CACHE_HOME: path.join(scratch, "xdg", "cache"),
    XDG_DATA_HOME: path.join(scratch, "xdg", "data"),
    XDG_STATE_HOME: path.join(scratch, "xdg", "state"),
    TZ: "UTC",
    LANG: "C.UTF-8",
    YARN_RC_FILENAME: rcName,
    YARN_IGNORE_PATH: "1",
    YARN_NODE_LINKER: "pnpm",
    YARN_INSTALL_STATE_PATH: statePath,
    YARN_ENABLE_NETWORK: "0",
    YARN_ENABLE_TELEMETRY: "0",
    YARN_ENABLE_GLOBAL_CACHE: "0",
    YARN_CACHE_FOLDER: path.join(scratch, "cache"),
    YARN_GLOBAL_FOLDER: path.join(scratch, "global"),
  };
  if (ci) fixed.CI = "true";
  for (const dir of ["home", "tmp", "xdg/config", "xdg/cache", "xdg/data", "xdg/state", "cache", "global"]) {
    fs.mkdirSync(path.join(scratch, dir), {recursive: true});
  }
  // The rules refuse every fixed name in `env` at analysis; this keeps the
  // fixed values should one get through.
  return {...env, ...fixed};
}

// Copies each declared output out of the project, keeping modes, and refuses
// a missing output, one of the wrong kind, and a link anywhere in one, which
// would dangle once scratch is gone.
function copyOutputs(project, outputs, locate) {
  const errors = [];
  const copyTree = (from, to, relative) => {
    for (const name of fs.readdirSync(from).sort()) {
      const source = path.join(from, name);
      const stat = fs.lstatSync(source);
      const here = `${relative}/${name}`;
      if (stat.isSymbolicLink()) errors.push(`${here} is a symbolic link; an output may not hold one`);
      else if (stat.isDirectory()) {
        fs.mkdirSync(path.join(to, name), {recursive: true});
        copyTree(source, path.join(to, name), here);
      } else if (stat.isFile()) {
        fs.copyFileSync(source, path.join(to, name));
        fs.chmodSync(path.join(to, name), stat.mode & 0o777);
      } else errors.push(`${here} is neither a file nor a directory`);
    }
  };
  for (const [relative, destination, kind] of outputs) {
    const source = path.join(project, relative);
    let stat;
    try {
      stat = fs.lstatSync(source);
    } catch {
      errors.push(`the script did not write ${relative}`);
      continue;
    }
    const to = locate(destination);
    if (stat.isSymbolicLink()) errors.push(`${relative} is a symbolic link; an output may not be one`);
    else if (kind === "file") {
      if (!stat.isFile()) errors.push(`${relative} is declared in \`outs\` but is not a file`);
      else {
        fs.mkdirSync(path.dirname(to), {recursive: true});
        fs.copyFileSync(source, to);
        fs.chmodSync(to, stat.mode & 0o777);
      }
    } else if (!stat.isDirectory()) errors.push(`${relative} is declared in \`out_dirs\` but is not a directory`);
    else {
      fs.mkdirSync(to, {recursive: true});
      copyTree(source, to, relative);
    }
  }
  if (errors.length > 0) throw new RunError(`the outputs cannot be copied out:\n  - ${errors.join("\n  - ")}`);
}

// Removes scratch space whatever the script left there; a directory it made
// read-only is made writable first. `.store` is a link, and goes as one.
function removeTree(dir) {
  try {
    fs.rmSync(dir, {recursive: true, force: true});
  } catch {
    const walk = (p) => {
      const stat = fs.lstatSync(p);
      if (!stat.isDirectory()) return;
      fs.chmodSync(p, 0o700);
      for (const name of fs.readdirSync(p)) walk(path.join(p, name));
    };
    walk(dir);
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

function run(config, extraArgs) {
  const mode = config.mode;
  if (mode !== "action" && mode !== "test") throw new RunError(`unknown mode ${JSON.stringify(mode)}`);
  const locate = locator(mode);
  const lockfile = locate(config.lockfile);
  const lockfileText = fs.readFileSync(lockfile, "utf8");
  const kept = fs.readFileSync(locate(config.installState));

  let base;
  if (mode === "test") {
    if (!process.env.TEST_TMPDIR) throw new RunError("TEST_TMPDIR is not set; yarn_run_test runs under `bazel test`, which sets it");
    base = process.env.TEST_TMPDIR;
  } else {
    base = os.tmpdir();
  }
  // The real path, so that every path Yarn and the tools derive is the one
  // they would find by resolving a link.
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(base, "rules-yarn-run-")));
  try {
    const project = path.join(scratch, "project");
    let state;
    try {
      state = restoreState(kept, lockfileText, project, config.yarnVersion);
    } catch (e) {
      throw new RunError(`${e.message}. Fetch the install again (\`bazel fetch --force @${config.installName}//:all\`)`);
    }
    const entries = readListing(fs.readFileSync(locate(config.listing), "utf8"), config.prefix);
    buildProject({
      project,
      entries,
      manifests: config.manifests,
      lockfile,
      store: config.store === null ? null : locate(config.store),
      extras: config.extras.map(([relative, file]) => [relative, locate(file)]),
      locate,
      mode,
      workspaceName: config.workspaceName,
    });
    const statePath = path.join(scratch, "install-state.gz");
    fs.writeFileSync(statePath, zlib.gzipSync(v8.serialize(state)));

    // Yarn reads a file of this name in the project and in every directory
    // above it: the run's own in the project, and the settings the install
    // carries one directory up, beneath it, as the install gives them.
    // `injectEnvironmentFiles` has no environment form for an empty list.
    const rcName = rcFilename();
    fs.copyFileSync(locate(config.yarnrc), path.join(scratch, rcName));
    fs.writeFileSync(path.join(project, rcName), "injectEnvironmentFiles: []\n");

    const env = runEnvironment({scratch, rcName, statePath, ci: config.ci, env: config.env});
    const cwd = config.workspace === "." ? project : path.join(project, config.workspace);
    const result = cp.spawnSync(process.execPath, [locate(config.yarn), "run", config.script, ...config.args, ...extraArgs], {cwd, env, stdio: "inherit"});
    if (result.error) throw new RunError(`Yarn could not be started: ${result.error.message}`);
    if (result.status !== 0) {
      const how = result.status === null ? `was killed by ${result.signal}` : `exited with status ${result.status}`;
      process.stderr.write(`rules_yarn: \`yarn run ${config.script}\` in ${config.workspace} ${how}\n`);
      return result.status === null ? 1 : result.status;
    }
    if (mode === "action") copyOutputs(project, config.outputs, locate);
    return 0;
  } finally {
    removeTree(scratch);
  }
}

function main() {
  let status;
  try {
    const {config, extraArgs} = readConfig(process.argv.slice(2), process.env);
    status = run(config, extraArgs);
  } catch (e) {
    process.stderr.write(`rules_yarn: ${e instanceof RunError ? e.message : e.stack}\n`);
    status = 1;
  }
  process.exit(status);
}

if (require.main === module) main();

module.exports = {buildProject, copyOutputs, readListing, rlocation, run, runEnvironment, RunError};
