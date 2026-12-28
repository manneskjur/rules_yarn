"use strict";
// Runs a workspace's package.json script through the Yarn the install selected,
// for yarn_run (an action) and yarn_run_test (a test).
//
//   RULES_YARN_RUN_ACTION=1 node driver.js @<arguments> --listing=<listing>
//     yarn_run's action: every path is an execution path, and an argument of its
//     own in a parameter file (readArguments), never in text the rule made, so
//     that Bazel can give each configuration's action the same command line.
//
//   RULES_YARN_RUN_CONFIG=<runfiles path> node driver.js <args>...
//     yarn_run_test's executable, started by the yarn_binary launcher: every
//     path in the configuration is a runfiles path, scratch space is under
//     TEST_TMPDIR, and the arguments, the test's own, follow the script's, and
//     the test's `shard_args` follow those.
//
// The mode is chosen by which variable is set — yarn_run sets the first in
// its action's environment, and yarn_run_test the second through
// RunEnvironmentInfo — and never by an argument, which a test's `args` could
// supply; it must agree with the configuration's own.
//
// The driver builds a project root in scratch space, in which every project
// path is real (design.md, "The scratch project root"): the package.json
// of every workspace, or with `reached_workspaces_only` of each one the run's
// workspace reaches; copies, writable, of every file of the workspaces it
// reaches; Yarn's links into the project recreated with their
// relative targets; each node_modules a real directory, whose only link out
// is `.store`, to the installed packages. It runs `node <yarn.js>
// rules-yarn-run <workspace> <script> <args>` in the workspace's directory,
// in an environment built from nothing, with rules_yarn's run plugin
// (plugin.cjs) loaded and its linker selected, so that Yarn finds the
// installed packages in that tree through its own script API, with no
// install state; and it copies each declared output out.

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {LINKER, REACHED_ONLY} = require("./plugin.cjs");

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
  const action = env.RULES_YARN_RUN_ACTION !== undefined;
  const test = env.RULES_YARN_RUN_CONFIG;
  if (action && test) throw new RunError("both RULES_YARN_RUN_ACTION and RULES_YARN_RUN_CONFIG are set; the driver runs either yarn_run's action or yarn_run_test, which each set one");
  if (!action && !test) throw new RunError("neither RULES_YARN_RUN_ACTION nor RULES_YARN_RUN_CONFIG is set; the driver runs only as yarn_run's action or yarn_run_test's executable");
  if (action) {
    const {outs = [], outDirs = [], ...config} = readArguments(argv);
    if (config.mode !== "action") throw new RunError("the arguments are for a test, not for yarn_run's action");
    return {config: {extras: [], ...config, outputs: [...outs.map((out) => [...out, "file"]), ...outDirs.map((out) => [...out, "directory"])]}, extraArgs: []};
  }
  const runfiles = env.RUNFILES_DIR;
  if (!runfiles) throw new RunError("RUNFILES_DIR is not set; yarn_run_test runs under `bazel test`, which sets it");
  const file = path.join(runfiles, test);
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (config.mode !== "test") throw new RunError(`${file} is for an action, not for a test`);
  // The test's own arguments (its `args`, then `--test_arg`s) follow the rule's.
  return {config, extraArgs: argv};
}

// The configuration in the arguments run.bzl's `driver_arguments` gives an
// action: a file whose first line is JSON, in which nothing is a path of the
// execution root, followed by `--file <key> <path>` and `--placed <key>
// <project path> <path>`, a line each; and the listing's own file.
function readArguments(argv) {
  const [parameters, listing] = [/^@(.+)$/.exec(argv[0]), /^--listing=(.+)$/.exec(argv[1])];
  if (argv.length !== 2 || parameters === null || listing === null) throw new RunError(`an action's arguments are @<file> --listing=<file>, not ${JSON.stringify(argv)}`);
  const [json, ...lines] = fs.readFileSync(parameters[1], "utf8").split("\n").slice(0, -1);
  const config = {...JSON.parse(json), listing: listing[1]};
  while (lines.length > 0) {
    const flag = lines.shift();
    if (flag === "--file") {
      const [key, file] = lines.splice(0, 2);
      config[key] = file;
    } else if (flag === "--placed") {
      const [key, relative, file] = lines.splice(0, 3);
      (config[key] ??= []).push([relative, file]);
    } else throw new RunError(`${parameters[1]} holds ${JSON.stringify(flag)} where a flag belongs`);
  }
  return config;
}

// The entries of the workspace target's listing that are part of the project
// tree: each line is [kind, short path, execution path], or, for each link
// among them, ["target", project path, relative target]. The target is told
// rather than read from the link, which Bazel writes on Windows with an absolute
// one.
function readListing(text, prefix) {
  const entries = [];
  const targets = new Map();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [kind, shortPath, execPath] = JSON.parse(line);
    if (kind === "target") {
      targets.set(shortPath, execPath);
      continue;
    }
    if (!shortPath.startsWith(prefix)) throw new RunError(`${shortPath} is not in the install repository, whose files start ${prefix}`);
    const relative = shortPath.slice(prefix.length);
    entries.push({kind, relative, shortPath, execPath});
  }
  for (const entry of entries.filter(({kind}) => kind === "link")) {
    entry.target = targets.get(entry.relative);
    if (entry.target === undefined) throw new RunError(`the listing does not say where the link ${entry.relative} leads`);
  }
  return entries;
}

// The runfiles path of a file by its short path (File.short_path, Bazel
// 9.2.0): `../<repository>/<path>` outside the main repository.
function rlocation(shortPath, workspaceName) {
  return shortPath.startsWith("../") ? shortPath.slice(3) : `${workspaceName}/${shortPath}`;
}

// A copy that shares the file's blocks on Linux where the file system can
// (Btrfs, XFS), and a plain one elsewhere: Node.js 24.21.0 has no clone on macOS
// (libuv 1.52.1, src/unix/fs.c, `uv__fs_copyfile`).
function copyFile(from, to) {
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
}

function copyWritable(from, to) {
  fs.mkdirSync(path.dirname(to), {recursive: true});
  copyFile(from, to);
  fs.chmodSync(to, fs.statSync(from).mode & 0o111 ? 0o755 : 0o644);
}

// Yarn 4.18.0 takes the nearest directory above its working directory that
// holds a yarn.lock as the project's root (`findProjectCwd`:
// `if(fe.existsSync(Y.join(a,Or.lockfile)))return a`), so a yarn.lock
// anywhere but the root would make its directory a project of its own.
const LOCKFILE = "yarn.lock";

// Whether a project path is, or is under, something named yarn.lock: Yarn
// checks only that the name exists, so a directory of that name counts too, and
// a file system may find it in any case.
function namesLockfile(relative) {
  return relative.toLowerCase().split("/").includes(LOCKFILE);
}

// What the disk knows a directory by, under whatever spelling.
function identity(directory) {
  const {dev, ino} = fs.statSync(directory, {bigint: true});
  return `${dev}:${ino}`;
}

// Refuses a project path the host would not read as it is written, before it
// is joined to anything: the rules split paths at `/` alone. To Windows `\` is a
// separator too, `:` follows a drive or names a file's stream, and a dot or a
// space at the end of a name is dropped
// (https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file).
function checkName(relative, platform = process.platform) {
  if (platform !== "win32") return;
  if (/[\\:]/.test(relative) || relative.split("/").some((name) => /[. ]$/.test(name))) {
    throw new RunError(`${JSON.stringify(relative)} holds a \`\\\`, a \`:\`, or a name ending in a dot or a space, which Windows takes for another path`);
  }
}

// Refuses a project path inside a directory that is not its to write in.
// `directories` has each that is an extra input, by identity.
function refuseInside(project, relative, directories) {
  let above = path.dirname(path.join(project, relative));
  while (!fs.existsSync(above)) above = path.dirname(above);
  if (!fs.statSync(above).isDirectory()) throw new RunError(`${relative} is below ${path.relative(project, above)}, which is a file`);
  const root = fs.realpathSync(project);
  if (!`${fs.realpathSync(above)}${path.sep}`.startsWith(`${root}${path.sep}`)) throw new RunError(`${relative} leads out of the project`);
  // In capitals, since a file system that ignores case takes a long s for an s,
  // whose lower case is itself.
  // The disk's own names too: Windows can have a short one for a directory
  // (`NODE_M~1`), which only the system's own call resolves.
  const onDisk = path.relative(fs.realpathSync.native(project), fs.realpathSync.native(above)).split(path.sep);
  if ([...relative.split("/"), ...onDisk].some((name) => name.toUpperCase() === "NODE_MODULES")) {
    throw new RunError(`${relative} is, or is under, a node_modules directory, which holds only what the install put there`);
  }
  for (let dir = above; dir !== project; dir = path.dirname(dir)) {
    const holder = directories.get(identity(dir));
    if (holder !== undefined) throw new RunError(`${relative} is inside ${holder}, a directory that is an input itself`);
  }
}

// Puts an extra input into the project. The rules refuse a path another file
// has and one under node_modules; what they compare is text, and a file
// system may take two spellings for one path, so the disk is asked too.
function addExtra(file, project, relative, directories) {
  checkName(relative);
  const to = path.join(project, relative);
  refuseInside(project, relative, directories);
  if (fs.existsSync(to)) throw new RunError(`${relative} is already in the project, where an extra input would replace it`);
  try {
    fs.statSync(file);
  } catch (e) {
    throw new RunError(`the extra input for ${relative} cannot be read: ${e.message}`);
  }
  copyExtra(file, to, relative);
  if (fs.statSync(to).isDirectory()) directories.set(identity(to), relative);
}

// An extra input, file or directory, copied writable to its project path
// `relative`; a yarn.lock inside a directory is refused.
function copyExtra(from, to, relative) {
  const stat = fs.statSync(from);
  if (!stat.isDirectory()) return copyWritable(from, to);
  fs.mkdirSync(to, {recursive: true});
  for (const name of fs.readdirSync(from)) {
    if (namesLockfile(name)) throw new RunError(`${relative}/${name} is a yarn.lock inside an extra input; Yarn would take ${relative} as a project root`);
    copyExtra(path.join(from, name), path.join(to, name), `${relative}/${name}`);
  }
}

// Makes the link the listing gives. What a package's command is linked to is a
// file, and any other link leads to a directory (../install/node_modules.bzl).
// Windows has a kind of link for each: a junction to a directory, which needs no
// privilege and which Node.js gives an absolute target, and to a file a
// symbolic link, which does. Elsewhere the kind means nothing
// (`fs.symlink`, Node.js 24.21.0).
function makeLink(target, to, relative, platform = process.platform) {
  const command = path.basename(path.dirname(to)) === ".bin";
  try {
    fs.symlinkSync(target, to, command ? "file" : "junction");
  } catch (e) {
    if (e.code !== "EPERM" || platform !== "win32") throw e;
    throw new RunError(`Windows does not let this account make the symbolic link ${relative}; turn on Developer Mode, or give the account the right to create symbolic links`);
  }
}

const STORE = "node_modules/.store/";

// The store an installed package at `at` is in: what is left of its path
// without its own place there. Told from its path alone: what is listed is among
// the inputs (`driver_arguments` in run.bzl, and its callers), so Bazel puts it
// there, and a run may have thousands to look for.
function storeOf({relative}, at) {
  const within = path.normalize(`/${relative.slice(STORE.length)}`);
  if (!at.endsWith(within)) throw new RunError(`${relative} is at ${at}, which is not its place in a store`);
  return at.slice(0, -within.length);
}

// The project root in scratch space. `entries` is the workspace target's
// listing, `manifests` the package.json of each workspace the project is to
// have and `extras` the rule's extra inputs, each by its project path. The store, the install's directory of
// installed packages, is linked when the listing names one, and is where the
// listing's are; each must have its place there. `lockfile` is null for a tool that is not
// Yarn (../declarations/declarations.js).
function buildProject({project, entries, manifests, lockfile, extras, locate, mode, workspaceName}) {
  const placeOf = (entry) => (mode === "action" ? locate(entry.execPath) : locate(rlocation(entry.shortPath, workspaceName)));
  fs.mkdirSync(project, {recursive: true});
  const manifestPaths = new Map(manifests.map(([relative, file]) => [relative, locate(file)]));
  for (const [relative, file] of manifestPaths) copyWritable(file, path.join(project, relative));
  if (lockfile !== null) copyWritable(lockfile, path.join(project, LOCKFILE));
  fs.mkdirSync(path.join(project, "node_modules"), {recursive: true});
  let store = null;
  for (const entry of entries) {
    // The install refuses a yarn.lock among `sources`: at the root one
    // would replace the lockfile the install laid the tree out from, which
    // the run resolves the project from, and elsewhere it would make its
    // directory a project of its own (LOCKFILE).
    if (namesLockfile(entry.relative)) {
      throw new RunError(`${entry.relative} is among the workspace target's files; the project's only yarn.lock is the root's, the one the install laid the tree out from`);
    }
    if (entry.kind === "store" || entry.relative.startsWith(STORE)) {
      if (entry.kind !== "store" || !entry.relative.startsWith(STORE)) {
        throw new RunError(`${entry.relative} is a ${entry.kind} in the store, or a store entry outside it`);
      }
      const holds = storeOf(entry, placeOf(entry));
      if (store !== null && holds !== store) throw new RunError(`${entry.relative} is in the store at ${holds}, and others are in ${store}`);
      store = holds;
      continue;
    }
    const at = placeOf(entry);
    const to = path.join(project, entry.relative);
    if (entry.kind === "link") {
      fs.mkdirSync(path.dirname(to), {recursive: true});
      makeLink(entry.target, to, entry.relative);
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
  if (store !== null) makeLink(store, path.join(project, "node_modules", ".store"), "node_modules/.store");
  const directories = new Map();
  for (const [relative, file] of extras) {
    if (namesLockfile(relative)) throw new RunError(`${relative} is a yarn.lock, or under a directory of that name, among the extra inputs`);
    addExtra(file, project, relative, directories);
  }
  return directories;
}

// Refuses an output that is there before the script runs, under whatever
// spelling, which would be taken for what the script wrote, and one inside a
// directory of refuseInside's.
function checkOutputs(project, outputs, directories) {
  for (const [relative] of outputs) {
    checkName(relative);
    if (fs.existsSync(path.join(project, relative))) throw new RunError(`${relative} is already in the project before the script runs, so it cannot be an output`);
    refuseInside(project, relative, directories);
  }
}

// Yarn's configuration file name for the run: drawn afresh, so that no file
// above the scratch directory or in a home directory can carry it.
function rcFilename() {
  return `.rules-yarn-run-${crypto.randomBytes(16).toString("hex")}.yml`;
}

// What takes the place of HOME, TMPDIR and /bin on Windows, and what its programs
// need to start: the system's directory, the command interpreter Yarn's `.cmd`
// shims run in, and the extensions a command is looked for with. The host's own
// is taken for its directory alone, which is not at one place on every host.
function windowsEnvironment(scratch, host) {
  const root = host.SystemRoot ?? host.SYSTEMROOT;
  if (!root) throw new RunError("SystemRoot is not set, so Windows' own programs cannot be found");
  const {join} = path.win32;
  const system = join(root, "System32");
  return {
    PATH: [path.dirname(process.execPath), system, root].join(";"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    ComSpec: join(system, "cmd.exe"),
    SystemRoot: root,
    windir: root,
    TEMP: path.join(scratch, "tmp"),
    TMP: path.join(scratch, "tmp"),
    USERPROFILE: path.join(scratch, "home"),
    APPDATA: path.join(scratch, "xdg", "config"),
    LOCALAPPDATA: path.join(scratch, "xdg", "data"),
  };
}

// The settings of design.md, "Environment and configuration": Yarn's as
// `YARN_*` variables, so that a Yarn started anywhere in the run sees them;
// the run's folders in scratch space; the run plugin's linker as
// `nodeLinker`; the install state's path, where a `yarn` a script runs
// writes the state it makes (Project.restoreInstallState resolves from the
// lockfile and writes one when there is none), in scratch space outside the
// project root; `PATH` the Node.js toolchain's
// directory, then the host's /usr/bin and /bin, or on Windows its system
// directories; and, in a test, the variables
// of Bazel's test protocol named in `testProtocol` that Bazel set, which
// yarn_run_test gives in the run's configuration (run.bzl,
// _TEST_PROTOCOL_PASSED, where the variables withheld are named too). A
// `--test_env` variable is not passed on: Bazel sets it in the test's
// environment as it sets the host's, so the driver cannot tell them apart.
function runEnvironment({scratch, rcName, statePath, ci, env, fixedInAnyCase, mode, testProtocol, platform = process.platform, host = process.env}) {
  if (mode !== "action" && mode !== "test") throw new RunError(`runEnvironment needs the run's mode, "action" or "test", not ${JSON.stringify(mode)}`);
  if (mode === "test" && !(Array.isArray(testProtocol) && testProtocol.length > 0)) {
    throw new RunError("a test's run needs the test protocol variables to pass on, which yarn_run_test gives in its configuration");
  }
  const fixed = {
    ...(platform === "win32" ? windowsEnvironment(scratch, host) : {PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`}),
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
    YARN_NODE_LINKER: LINKER,
    YARN_INSTALL_STATE_PATH: statePath,
    YARN_ENABLE_NETWORK: "0",
    YARN_ENABLE_TELEMETRY: "0",
    YARN_ENABLE_GLOBAL_CACHE: "0",
    YARN_CACHE_FOLDER: path.join(scratch, "cache"),
    YARN_GLOBAL_FOLDER: path.join(scratch, "global"),
  };
  if (ci) fixed.CI = "true";
  if (mode === "test") {
    for (const name of testProtocol) if (process.env[name] !== undefined) fixed[name] = process.env[name];
  }
  for (const dir of ["home", "tmp", "xdg/config", "xdg/cache", "xdg/data", "xdg/state", "cache", "global"]) {
    fs.mkdirSync(path.join(scratch, dir), {recursive: true});
  }
  // The rules refuse every fixed name in `env` at analysis but those Windows
  // alone has, which mean nothing elsewhere, and `fixedInAnyCase`, those only
  // their case tells from a fixed name; Windows takes such names for one.
  if (platform === "win32") {
    const taken = new Set(Object.keys(fixed).map((name) => name.toUpperCase()));
    const refused = Object.keys(env).filter((name) => taken.has(name.toUpperCase()) || fixedInAnyCase.includes(name));
    if (refused.length > 0) throw new RunError(`\`env\` sets ${refused.join(" and ")}, which the run fixes on Windows`);
  }
  // This keeps the fixed values should one get through.
  return {...env, ...fixed};
}

// A test's arguments for its shard: `shardArgs` with `{shard}`, counted from 1,
// and `{total}` filled in; none for a test Bazel does not shard, whose
// TEST_TOTAL_SHARDS it sets to 0 (StandaloneTestStrategy.java, 8.3.0 and 9.2.0).
// It creates TEST_SHARD_STATUS_FILE, by which a runner tells Bazel that it
// shards; Bazel fails a passing shard without it.
function shardArguments(shardArgs, env) {
  const {TEST_SHARD_INDEX: index, TEST_TOTAL_SHARDS: total, TEST_SHARD_STATUS_FILE: status} = env;
  if (shardArgs.length === 0 || total === undefined || total === "0") return [];
  if (!/^\d+$/.test(total) || !/^\d+$/.test(index ?? "") || Number(index) >= Number(total)) {
    throw new RunError(`cannot tell the test's shard: TEST_SHARD_INDEX is ${JSON.stringify(index)} and TEST_TOTAL_SHARDS ${JSON.stringify(total)}`);
  }
  if (!status) throw new RunError("TEST_SHARD_STATUS_FILE is not set, though Bazel shards the test");
  fs.closeSync(fs.openSync(status, "a"));
  const values = {"{shard}": String(Number(index) + 1), "{total}": total};
  return shardArgs.map((arg) => arg.replace(/\{shard\}|\{total\}/g, (name) => values[name]));
}

// A path of the project by the names the disk has for its parts. A link the
// script made is not followed: a path through one is a path of its own.
function diskName(project, relative) {
  let directory = project;
  return relative.split("/").map((name) => {
    const names = fs.readdirSync(directory);
    const same = (other) => {
      const [a, b] = [name, other].map((n) => fs.lstatSync(path.join(directory, n), {bigint: true}));
      return a.dev === b.dev && a.ino === b.ino;
    };
    const found = names.includes(name) ? name : names.find(same) ?? name;
    directory = path.join(directory, found);
    return found;
  }).join("/");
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
        copyFile(source, path.join(to, name));
        fs.chmodSync(path.join(to, name), stat.mode & 0o777);
      } else errors.push(`${here} is neither a file nor a directory`);
    }
  };
  const names = [];
  for (const [relative, destination, kind] of outputs) {
    const source = path.join(project, relative);
    let stat;
    try {
      stat = fs.lstatSync(source);
    } catch {
      errors.push(`the script did not write ${relative}`);
      continue;
    }
    if (stat.isSymbolicLink()) {
      errors.push(`${relative} is a symbolic link; an output may not be one`);
      continue;
    }
    const name = diskName(project, relative);
    const other = names.find(([taken]) => `${taken}/`.startsWith(`${name}/`) || `${name}/`.startsWith(`${taken}/`));
    if (other !== undefined) {
      errors.push(`${other[1]} and ${relative} are one path to this file system, or one inside the other, so they cannot both be outputs`);
      continue;
    }
    names.push([name, relative]);
    const to = locate(destination);
    if (kind === "file") {
      if (!stat.isFile()) errors.push(`${relative} is declared in \`outs\` but is not a file`);
      else {
        fs.mkdirSync(path.dirname(to), {recursive: true});
        copyFile(source, to);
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
  const {shardArgs = []} = config;
  if (mode !== "test" && shardArgs.length > 0) throw new RunError("shard arguments are for a test, not for yarn_run's action");
  const args = [...config.args, ...extraArgs, ...shardArguments(shardArgs, process.env)];
  const lockfile = locate(config.lockfile);
  // Yarn requires a plugin by its path as given (Configuration.find): an
  // absolute one, so that a `yarn` a script starts anywhere loads the same.
  const plugin = path.resolve(locate(config.plugin));
  if (!fs.existsSync(plugin)) throw new RunError(`rules_yarn's run plugin is not at ${plugin}`);

  let base;
  if (mode === "test") {
    if (!process.env.TEST_TMPDIR) throw new RunError("TEST_TMPDIR is not set; yarn_run_test runs under `bazel test`, which sets it");
    base = process.env.TEST_TMPDIR;
  } else {
    base = os.tmpdir();
  }
  // The real path, so that every path Yarn and the tools derive is the one
  // they would find by resolving a link, or on Windows a short name
  // (`RUNNER~1`), which only the system's own call resolves.
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(base, "rules-yarn-run-")));
  try {
    const project = path.join(scratch, "project");
    const entries = readListing(fs.readFileSync(locate(config.listing), "utf8"), config.prefix);
    const directories = buildProject({
      project,
      entries,
      manifests: config.manifests,
      lockfile,
      extras: config.extras.map(([relative, file]) => [relative, locate(file)]),
      locate,
      mode,
      workspaceName: config.workspaceName,
    });
    checkOutputs(project, config.outputs, directories);
    // Not written here: Yarn writes it, if a script runs `yarn`.
    const statePath = path.join(scratch, "install-state.gz");

    // Nothing is added to the project root, which a script sees. Yarn 4.18.0
    // reads its settings (`Configuration.find`) from every file named
    // YARN_RC_FILENAME in the working directory and the directories above it,
    // the nearest winning, and beneath them all from `.yarnrc.yml` in its
    // home folder (`findFolderRcFile(tC())`, a fixed name, `unshift`ed to
    // the lowest precedence), loading the plugins each lists. The settings
    // the install carries go one directory above the project, under a name
    // drawn afresh so that no other file is read; the home folder's file
    // lists the run plugin, which the carried settings never do, and sets
    // `injectEnvironmentFiles`, which has no environment form for an empty
    // list and which the carried settings never hold (yarnrc.js).
    const rcName = rcFilename();
    fs.copyFileSync(locate(config.yarnrc), path.join(scratch, rcName));

    if (typeof config.reachedWorkspacesOnly !== "boolean") throw new RunError("the configuration does not say whether the run has only the workspaces its own reaches");
    const refusals = config.reachedWorkspacesOnly ? path.join(scratch, "refused-commands") : null;
    const env = runEnvironment({scratch, rcName, statePath, ci: config.ci, env: config.env, fixedInAnyCase: config.fixedInAnyCase, mode, testProtocol: config.testProtocol});
    fs.writeFileSync(path.join(env.HOME, ".yarnrc.yml"), homeSettings(plugin, refusals === null ? null : {project, refusals}));
    const cwd = config.workspace === "." ? project : path.join(project, config.workspace);
    const result = cp.spawnSync(process.execPath, [locate(config.yarn), "rules-yarn-run", config.workspace, config.script, ...args], {cwd, env, stdio: "inherit"});
    if (result.error) throw new RunError(`Yarn could not be started: ${result.error.message}`);
    if (result.status !== 0) {
      const how = result.status === null ? `was killed by ${result.signal}` : `exited with status ${result.status}`;
      process.stderr.write(`rules_yarn: \`yarn rules-yarn-run ${config.workspace} ${config.script}\` ${how}\n`);
      return result.status === null ? 1 : result.status;
    }
    // A script can hide the refused command's status, as a pipe into another
    // does, and go on with less than the whole project.
    if (refusals !== null && fs.existsSync(refusals)) {
      const commands = [...new Set(fs.readFileSync(refusals, "utf8").trim().split("\n"))].map((c) => `\`${c}\``).join(", ");
      throw new RunError(`the script exited with status 0 though Yarn refused ${commands}, which looks for workspaces through the whole project, in a run that has only those its own reaches; take \`reached_workspaces_only\` off the rule that runs this script`);
    }
    if (mode === "action") copyOutputs(project, config.outputs, locate);
    return 0;
  } finally {
    removeTree(scratch);
  }
}

// The home folder's Yarn configuration: the run plugin, by its absolute path;
// for a project that has only the workspaces the run's reaches, the plugin's
// setting for one, `reached`: the project's directory and the file `refusals`
// it lists the commands it refuses there in; and no environment files.
// `reached` is null for a project that has them all, whose configuration
// leaves the setting out: Yarn reads a `null` in a configuration file as a
// string (parsers' FAILSAFE_SCHEMA). JSON, which is YAML.
function homeSettings(plugin, reached) {
  const reachedOnly = reached === null ? {} : {[REACHED_ONLY]: reached};
  return `${JSON.stringify({injectEnvironmentFiles: [], plugins: [{path: plugin}], ...reachedOnly}, null, 2)}\n`;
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

module.exports = {buildProject, checkName, checkOutputs, copyExtra, copyOutputs, copyWritable, homeSettings, makeLink, readArguments, readConfig, readListing, removeTree, rlocation, run, runEnvironment, RunError, storeOf};
