"use strict";
// Archives the `node_modules` directories Yarn's node-modules linker writes for
// chosen workspaces, for yarn_production_archive:
//
//   node offline_production.js @<arguments, one a line>
//
// It stages the project the install staged, with the manifests given in place
// of its own, runs `yarn workspaces focus` there from the install's cache, with
// the network, lifecycle scripts and every build off, and writes what it finds
// as a tar whose bytes depend on nothing else.

const fs = require("node:fs");
const path = require("node:path");
const {execFileSync, spawnSync} = require("node:child_process");
const {isDeepStrictEqual} = require("node:util");

const DEPENDENCY_FIELDS = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]);

// With the byte-order mark Yarn takes, too.
const readManifest = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

function checkProjection(original, projection, relative) {
  for (const key of new Set([...Object.keys(original), ...Object.keys(projection)])) {
    if (isDeepStrictEqual(original[key], projection[key])) continue;
    if (DEPENDENCY_FIELDS.has(key) &&
        Object.entries(projection[key] ?? {}).every(([name, descriptor]) =>
          descriptor === original[key]?.[name])) continue;
    throw new Error(`Yarn manifest projection can only remove dependencies: ${relative}: ${key}`);
  }
}

// mtree uses octal escapes for whitespace, backslashes and non-ASCII bytes.
function escape(value) {
  return Array.from(Buffer.from(value), (byte) =>
    byte <= 32 || byte >= 127 || byte === 35 || byte === 92
      ? "\\" + byte.toString(8).padStart(3, "0")
      : String.fromCharCode(byte)).join("");
}

function archive(project, tar, output) {
  const entries = ["#mtree"];
  function add(relative) {
    const file = path.join(project, relative);
    const stat = fs.lstatSync(file);
    const name = escape("./" + relative);
    const metadata = "uid=0 gid=0 time=0";
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(file);
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), target));
      if (path.isAbsolute(target) || resolved === ".." || resolved.startsWith("../")) {
        throw new Error(`Yarn wrote a link outside the project: ${relative} -> ${target}`);
      }
      entries.push(`${name} type=link ${metadata} mode=0777 link=${escape(target)}`);
    } else if (stat.isDirectory()) {
      entries.push(`${name} type=dir ${metadata} mode=0755`);
      for (const name of fs.readdirSync(file).sort()) {
        if (![".yarn-state.yml", ".package-map.json"].includes(name) || !relative.endsWith("node_modules")) add(relative + "/" + name);
      }
    } else if (stat.isFile()) {
      const mode = stat.mode & 0o111 ? "0755" : "0644";
      entries.push(`${name} type=file ${metadata} mode=${mode} size=${stat.size} contents=${escape(relative)}`);
    } else {
      throw new Error(`Yarn wrote an unsupported archive entry: ${relative}`);
    }
  }

  function findInstalls(relative) {
    for (const entry of fs.readdirSync(path.join(project, relative), {withFileTypes: true}).sort((a, b) =>
      Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))) {
      const name = relative ? relative + "/" + entry.name : entry.name;
      if (entry.name === "node_modules") add(name);
      else if (entry.isDirectory() && entry.name !== ".yarn") findInstalls(name);
    }
  }
  findInstalls("");
  const mtree = path.join(path.dirname(project), "dependencies.mtree");
  fs.writeFileSync(mtree, entries.join("\n") + "\n");
  execFileSync(tar, [
    "--format", "pax", "--options", "gzip:!timestamp,gzip:compression-level=1",
    "-czf", output, "@" + mtree,
  ], {cwd: project, stdio: "inherit"});
}

const ONE = {"--output": "output", "--yarn": "yarn", "--tar": "tar", "--plugin": "plugin", "--settings": "settings", "--os": "os", "--cpu": "cpu", "--libc": "libc"};
const MANY = {"--workspace": "workspaces", "--workspace-manifest": "workspaceManifests", "--project-plugin": "projectPlugins", "--cache": "cache"};
const NAMED = {"--project": "project", "--manifest": "manifests", "--request": "requests"};

// The rule's arguments: files each as their own, so that Bazel can rewrite
// their paths.
function parseArguments([file, ...rest]) {
  if (rest.length > 0 || !file?.startsWith("@")) throw new Error("usage: offline_production.js @<arguments>");
  const lines = fs.readFileSync(file.slice(1), "utf8").split("\n").slice(0, -1);
  const options = {production: true, workspaces: [], workspaceManifests: [], projectPlugins: [], cache: [], project: {}, manifests: {}, requests: {}};
  while (lines.length > 0) {
    const flag = lines.shift();
    if (flag === "--development") options.production = false;
    else if (Object.hasOwn(ONE, flag)) options[ONE[flag]] = lines.shift();
    else if (Object.hasOwn(MANY, flag)) options[MANY[flag]].push(lines.shift());
    else if (Object.hasOwn(NAMED, flag)) options[NAMED[flag]][lines.shift()] = lines.shift();
    else throw new Error(`unknown argument ${flag}`);
  }
  return options;
}

function prepare({output, yarn, tar, plugin, settings, os, cpu, libc, production, workspaces, workspaceManifests, projectPlugins, cache, project: files, manifests, requests}) {
  // Beside the output, which is on the disk Bazel gave the action.
  const work = path.resolve(`${output}.work`);
  fs.rmSync(work, {recursive: true, force: true});
  try {
    const project = path.join(work, "project");
    for (const directory of ["project", "cache", "home", "global", "tmp"]) fs.mkdirSync(path.join(work, directory), {recursive: true});
    for (const file of cache) fs.symlinkSync(path.resolve(file), path.join(work, "cache", path.basename(file)));
    for (const [relative, source] of Object.entries(files)) {
      if (relative.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new Error(`Invalid staged path: ${relative}`);
      }
      const target = path.join(project, relative);
      const given = manifests[relative];
      if (given !== undefined) checkProjection(readManifest(source), readManifest(given), relative);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.copyFileSync(given ?? source, target);
      fs.chmodSync(target, 0o644);
    }
    // `enableScripts: false` stops neither a workspace's own install scripts
    // (Yarn 4.18.0, Project.ts, `linkEverything`), and `yarn workspaces focus`
    // has no `--mode=skip-build`, nor a package's that
    // `dependenciesMeta.<package>.built: true` names in the root's manifest.
    for (const relative of workspaceManifests) {
      const file = path.join(project, relative);
      const manifest = readManifest(file);
      for (const script of ["preinstall", "install", "postinstall"]) delete manifest.scripts?.[script];
      for (const entry of Object.values(manifest.dependenciesMeta ?? {})) {
        if (entry.built === true) entry.built = false;
      }
      fs.writeFileSync(file, JSON.stringify(manifest));
    }

    // The lockfile as given, for the plugin to hold every resolution to: Yarn
    // may write the project's own.
    const lockfile = path.join(work, "yarn.lock");
    fs.copyFileSync(path.join(project, "yarn.lock"), lockfile);
    const rcName = ".rules-yarn-production.yml";
    fs.copyFileSync(settings, path.join(work, rcName));
    const refused = path.join(work, "refused-requests.txt");
    const rc = {
      plugins: [{path: path.resolve(plugin)}, ...projectPlugins.map((p) => ({path: path.join(project, p)}))],
      rulesYarnLockfile: lockfile,
      enableNetwork: false,
      networkSettings: {},
      injectEnvironmentFiles: [],
      supportedArchitectures: {os: [os], cpu: [cpu], ...(libc === undefined ? {} : {libc: [libc]})},
    };
    if (projectPlugins.length > 0) {
      rc.rulesYarnRequests = path.join(work, "requests.json");
      fs.writeFileSync(refused, "");
      fs.writeFileSync(rc.rulesYarnRequests, JSON.stringify({
        loopback: null,
        served: Object.fromEntries(Object.entries(requests).map(([url, source]) => [url, path.resolve(source)])),
        refused,
        used: path.join(work, "used-requests.txt"),
      }));
    }
    fs.writeFileSync(path.join(project, rcName), JSON.stringify(rc));
    const result = spawnSync(process.execPath, [
      path.resolve(yarn), "workspaces", "focus",
      ...(production ? ["--production"] : []),
      ...(workspaces.length > 0 ? ["--", ...workspaces] : ["--all"]),
    ], {
      cwd: project,
      env: {
        PATH: path.dirname(process.execPath),
        HOME: path.join(work, "home"),
        TMPDIR: path.join(work, "tmp"),
        LC_ALL: "C",
        YARN_RC_FILENAME: rcName,
        YARN_GLOBAL_FOLDER: path.join(work, "global"),
        YARN_CACHE_FOLDER: path.join(work, "cache"),
        YARN_ENABLE_GLOBAL_CACHE: "false",
        YARN_ENABLE_MIRROR: "false",
        YARN_ENABLE_IMMUTABLE_CACHE: "true",
        YARN_CHECKSUM_BEHAVIOR: "throw",
        YARN_NODE_LINKER: "node-modules",
        YARN_ENABLE_SCRIPTS: "false",
        YARN_ENABLE_HARDENED_MODE: "false",
        YARN_ENABLE_TELEMETRY: "false",
        YARN_IGNORE_PATH: "1",
      },
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    if (result.error) throw result.error;
    const asked = projectPlugins.length > 0 ? fs.readFileSync(refused, "utf8") : "";
    if (asked !== "") throw new Error(`A Yarn plugin of the project made a request the pin file does not record:\n${asked}${result.stdout}`);
    if (result.status !== 0) {
      // Yarn's code for a request the settings refuse, here of a package's
      // metadata and not of its tarball.
      const why = production && /YN0080.* Request to '[^']*(?<!\.tgz)'/.test(result.stdout) ? "\nYarn asked for a range yarn.lock does not hold: most likely that of a dependency that a dev dependency of the same workspace overrides, since a production focus drops devDependencies before resolving. Give both the same range." : "";
      throw new Error(`Yarn could not lay out the dependencies:\n${result.stdout}${result.stderr}${why}`);
    }
    archive(project, path.resolve(tar), path.resolve(output));
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

if (require.main === module) {
  try {
    prepare(parseArguments(process.argv.slice(2)));
  } catch (e) {
    process.stderr.write(`rules_yarn: ${e.message}\n`);
    process.exit(1);
  }
}
module.exports = {parseArguments, prepare};
