"use strict";
// Builds a package's native module with its locked node-gyp, in an action of
// yarn_node_modules_built, and writes the package as Yarn would leave it.
//
//   build.sh <node> build.js <config.json>
//
// The configuration names the unpacked package, the directory of its store
// links, the output directory, and the Node.js, Python, make and C/C++ tools
// and flags from Bazel's toolchains, each path relative to the execution root.
// The package's own lifecycle scripts never run: node-gyp is run directly,
// with `rebuild --release`, the one command the install accepts Yarn's build
// of it doing (builds.js).
//
// How the build runs is the ruleset's own policy, not Yarn's: Yarn decides
// which build a package has (plugin.cjs, `buildOf`), but publishes how to
// run one only inside a running Yarn with the project
// (`scriptUtils.executePackageScript`), and its script environment
// (`scriptUtils.makeScriptEnv`) puts wrappers that start that Yarn on PATH
// and names that run's paths (`INIT_CWD`, `PROJECT_CWD`, `npm_execpath`,
// `BERRY_BIN_FOLDER`). An action has no Yarn and no project, so the
// environment below is built here, from Bazel's toolchains alone.

const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = process.cwd();
const abs = (p) => path.resolve(root, p);

// A token relative to the execution root, alone or after `=` or an option
// that takes a path, made absolute: make runs in the package's build/, where
// the relative path would lead nowhere.
const RELATIVE = /^(-[ILB]|-isystem|-iquote|-idirafter|-resource-dir|--sysroot|[^=]*=)?((?:external|bazel-out)\/.*)$/;
const absolutise = (token) => {
  const m = RELATIVE.exec(token);
  return m ? `${m[1] ?? ""}${abs(m[2])}` : token;
};

// gyp's products, without what only the build itself reads: object and
// dependency files under build/Release, and every static library, Makefile
// and configuration under build/, nested .gyp files' included, which a loader
// never reads and some of which hold the scratch directory's path; and
// without the links the build added.
function kept(relative, added) {
  if (added.has(relative)) return false;
  const [top, second, third] = relative.split(path.sep);
  if (top !== "build" || second === undefined) return true;
  if (second === "Release" && (third === "obj" || third === "obj.target" || third === ".deps")) return false;
  const name = path.basename(relative);
  return !(name === "Makefile" || name === "config.gypi" || name.endsWith(".Makefile") || name.endsWith(".mk") || name.endsWith(".a"));
}

// Copies a tree file by file: a copy keeping links into the sandbox led gyp
// back to the store path. A sandbox gives an action its inputs as links, so
// links are followed; a package holds none of its own, which the install
// refuses. An executable keeps its executable bit.
// A directory the filter leaves empty is not written; one that was empty
// already is.
function copyTree(from, to, filter = () => true, base = from) {
  fs.mkdirSync(to, {recursive: true});
  const names = fs.readdirSync(from);
  let copied = 0;
  for (const name of names) {
    const source = path.join(from, name);
    if (!filter(path.relative(base, source))) continue;
    const target = path.join(to, name);
    const stat = fs.statSync(source);
    copied += 1;
    if (stat.isDirectory()) {
      if (!copyTree(source, target, filter, base)) copied -= 1;
    } else if (stat.isFile()) {
      fs.copyFileSync(source, target);
      fs.chmodSync(target, fs.statSync(source).mode & 0o111 ? 0o755 : 0o644);
    } else {
      throw new Error(`${path.relative(base, source)} is neither a file nor a directory`);
    }
  }
  if (copied === 0 && names.length > 0) {
    fs.rmdirSync(to);
    return false;
  }
  return true;
}

// A reason the build cannot go on, reported without a stack.
class BuildError extends Error {}
const fail = (message) => {
  throw new BuildError(message);
};

function build(config, scratch) {
  // node-gyp builds for the platform of the Node.js that runs it. The action's
  // exec group sees to it; a strategy that runs the action elsewhere does not.
  if (process.platform !== "linux" || process.arch !== config.arch) {
    fail(`it is for linux-${config.arch}, and node-gyp, which builds for the platform it runs on, was run on ${process.platform}-${process.arch}`);
  }

  // The headers and gyp settings node-gyp builds against: those of the
  // Node.js toolchain the module is for, at <toolchain>/include/node beside
  // its bin/node.
  const nodedir = path.dirname(path.dirname(abs(config.node)));
  for (const file of ["common.gypi", "config.gypi", "node_api.h"]) {
    if (!fs.existsSync(path.join(nodedir, "include/node", file))) {
      fail(`the Node.js toolchain at ${nodedir} has no include/node/${file}, which node-gyp needs as --nodedir`);
    }
  }

  const pkg = path.join(scratch, "package");
  copyTree(abs(config.package), pkg);

  // The package's dependencies, each linked at its real directory, as its
  // store links lead; a dependency the package bundles in its own
  // node_modules is the one Node.js would load, and stays. What is added here
  // is left out of the output.
  const links = abs(config.links);
  const modules = path.join(pkg, "node_modules");
  const added = new Set();
  const add = (relative) => {
    const target = path.join(pkg, relative);
    if (fs.existsSync(target)) return false;
    fs.mkdirSync(path.dirname(target), {recursive: true});
    added.add(relative);
    return true;
  };
  add("node_modules");
  fs.mkdirSync(modules, {recursive: true});
  if (fs.existsSync(links)) {
    for (const name of fs.readdirSync(links)) {
      const entries = name.startsWith("@")
        ? fs.readdirSync(path.join(links, name)).map((n) => `${name}/${n}`)
        : [name];
      for (const entry of entries) {
        if (name.startsWith("@")) add(path.join("node_modules", name));
        if (add(path.join("node_modules", entry))) {
          fs.symlinkSync(fs.realpathSync(path.join(links, entry)), path.join(modules, entry));
        }
      }
    }
  }
  const nodeGyp = path.join(modules, "node-gyp/bin/node-gyp.js");
  if (!fs.existsSync(nodeGyp)) fail("its node_modules holds no node-gyp/bin/node-gyp.js");

  // The toolchain's flags go inside the tool variables, ahead of the
  // package's own, which gyp puts after them and which so win: a package's
  // -std=c++20 over the toolchain's -std=c++17. A compile flag `-c` is gyp's
  // to add.
  const command = (name, drop = []) => {
    const {tool, flags} = config.tools[name];
    return [abs(tool), ...flags.filter((f) => !drop.includes(f)).map(absolutise)].join(" ");
  };
  // MAKE is only what node-gyp itself runs. A package's own command that names
  // make finds this one too, ahead of any the host has.
  const bin = path.join(scratch, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(abs(config.make), path.join(bin, "make"));

  const env = {
    PATH: `${bin}:${path.dirname(abs(config.node))}:/usr/bin:/bin`,
    HOME: scratch,
    TMPDIR: scratch,
    NODE_GYP_FORCE_PYTHON: abs(config.python),
    MAKE: abs(config.make),
    CC: command("CC", ["-c"]),
    CXX: command("CXX", ["-c"]),
    LINK: command("LINK"),
    AR: abs(config.tools.AR.tool),
    // The toolchain's C++ runtime, linked in as Bazel links it into a shared
    // library, so the module loads in a Node.js linked to another.
    LDFLAGS: config.runtime.map(abs).join(" "),
  };
  for (const [name, value] of Object.entries(config.env)) {
    if (Object.prototype.hasOwnProperty.call(env, name)) fail(`the C/C++ toolchain sets ${name}, which the build sets itself`);
    env[name] = value.split(":").map(absolutise).join(":");
  }

  // node-gyp's own failure would not say whose make it is. That the platform
  // has musl is a guess that holds for the pinned make alone, which needs glibc.
  const made = cp.spawnSync(env.MAKE, ["--version"], {env, encoding: "utf8"});
  if (made.status !== 0) {
    const why = made.error?.message ?? `it ended with ${made.status ?? made.signal}\n${made.stderr}`;
    const advice = config.pinnedMake
      ? "The likely cause is an execution platform with musl, where this one, which rules_yarn pins, does not run: give the platform the constraint @parkrevil_rules_yarn//yarn/native:musl, and register a yarn_native_build_toolchain with one that does"
      : "It is the make of a yarn_native_build_toolchain registered in place of the ruleset's: give that toolchain a GNU make that runs on its execution platform";
    fail(`the make of the native build toolchain, ${config.make}, does not run here: ${why.trimEnd()}\n${advice}`);
  }

  const result = cp.spawnSync(abs(config.node), [
    nodeGyp, "rebuild", "--release",
    `--nodedir=${nodedir}`,
    `--devdir=${path.join(scratch, "devdir")}`,
  ], {cwd: pkg, env, encoding: "utf8", maxBuffer: 1 << 30});
  if (result.status !== 0) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    fail(`node-gyp failed${result.error ? `: ${result.error.message}` : ` with status ${result.status ?? result.signal}`}`);
  }

  copyTree(pkg, abs(config.out), (relative) => kept(relative, added));
}

// Whatever ends the build, the scratch directory goes with it.
function main() {
  const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rules-yarn-node-gyp-"));
  try {
    build(config, scratch);
  } catch (e) {
    console.error(`building ${config.name}: ${e instanceof BuildError ? e.message : e.stack}`);
    process.exitCode = 1;
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

main();
