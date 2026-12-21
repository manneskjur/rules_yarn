"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {execFileSync, spawnSync} = require("node:child_process");
const {isDeepStrictEqual} = require("node:util");

const DEPENDENCY_FIELDS = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]);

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

function prepare(configuration, output) {
  const {files, yarn, tar, workspaces, architectures, manifests = {}, production = true, plugins = [], requests = {}, rulesPlugin} = configuration;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "rules-yarn-production-"));
  try {
    const project = path.join(work, "project");
    const cache = path.join(work, "cache");
    const home = path.join(work, "home");
    for (const directory of [project, cache, home]) fs.mkdirSync(directory);
    for (const [relative, source] of Object.entries(files)) {
      if (relative.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new Error(`Invalid staged path: ${relative}`);
      }
      const target = path.join(work, relative);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      if (relative.startsWith("cache/")) {
        fs.symlinkSync(path.resolve(source), target);
      } else {
        const projection = manifests[relative];
        if (projection) {
          checkProjection(JSON.parse(fs.readFileSync(source)), JSON.parse(fs.readFileSync(projection)), relative);
        }
        fs.copyFileSync(projection || source, target);
      }
    }
    // Yarn allows dependenciesMeta.built=true to override enableScripts.
    // Native builds belong to the explicitly selected Bazel actions.
    const manifestFile = path.join(project, "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    for (const entry of Object.values(manifest.dependenciesMeta ?? {})) {
      if (entry.built === true) entry.built = false;
    }
    fs.chmodSync(manifestFile, 0o644);
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));

    const rcName = ".rules-yarn-production.yml";
    const carried = path.join(work, "settings.yml");
    if (fs.existsSync(carried)) fs.renameSync(carried, path.join(work, rcName));
    const pluginSettings = {};
    const refused = path.join(work, "refused-requests.txt");
    if (plugins.length) {
      pluginSettings.plugins = [{path: path.resolve(rulesPlugin)}, ...plugins.map((plugin) => ({path: path.join(project, plugin)}))];
      pluginSettings.rulesYarnRequests = path.join(work, "requests.json");
      fs.writeFileSync(refused, "");
      fs.writeFileSync(pluginSettings.rulesYarnRequests, JSON.stringify({
        loopback: null,
        served: Object.fromEntries(Object.entries(requests).map(([url, source]) => [url, path.resolve(source)])),
        refused,
        used: path.join(work, "used-requests.txt"),
      }));
    }
    fs.writeFileSync(path.join(project, rcName), JSON.stringify({
      ...pluginSettings,
      enableNetwork: false,
      networkSettings: {},
      injectEnvironmentFiles: [],
      supportedArchitectures: architectures,
    }));
    const lock = path.join(project, "yarn.lock");
    const locked = fs.readFileSync(lock);
    const env = {
      PATH: path.dirname(process.execPath),
      HOME: home,
      TMPDIR: work,
      LC_ALL: "C",
      YARN_RC_FILENAME: rcName,
      YARN_CACHE_FOLDER: cache,
      YARN_ENABLE_GLOBAL_CACHE: "false",
      YARN_ENABLE_IMMUTABLE_CACHE: "true",
      YARN_ENABLE_MIRROR: "false",
      YARN_ENABLE_NETWORK: "false",
      YARN_CHECKSUM_BEHAVIOR: "throw",
      YARN_NODE_LINKER: "node-modules",
      YARN_ENABLE_SCRIPTS: "false",
      YARN_ENABLE_HARDENED_MODE: "false",
      YARN_ENABLE_TELEMETRY: "false",
      YARN_IGNORE_PATH: "1",
    };
    const args = ["workspaces", "focus", "--json", ...(production ? ["--production"] : []), ...(workspaces.length ? ["--", ...workspaces] : ["--all"])];
    const result = spawnSync(process.execPath, [path.resolve(yarn), ...args], {
      cwd: project,
      env,
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stdout + result.stderr);
    for (const line of result.stdout.split("\n").filter((line) => line.trim())) {
      const message = JSON.parse(line);
      if (message.name === 85 && message.data.trimStart().replace(/^│\s*/, "").startsWith("+")) {
        throw new Error(`Yarn focus added a resolution: ${message.data}`);
      }
    }
    if (plugins.length && fs.statSync(refused).size > 0) {
      throw new Error("A Yarn plugin requested an artifact without a pinned response");
    }
    if (!fs.readFileSync(lock).equals(locked)) throw new Error("Yarn focus changed yarn.lock");
    archive(project, path.resolve(tar), path.resolve(output));
  } finally {
    fs.rmSync(work, {recursive: true, force: true});
  }
}

if (require.main === module) prepare(JSON.parse(fs.readFileSync(process.argv[2], "utf8")), process.argv[3]);
module.exports = {prepare};
