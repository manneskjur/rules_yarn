#!/usr/bin/env node
"use strict";
// A stand-in for node-gyp's bin/node-gyp.js. Run in a package's directory, it
// records what it was given in build/Release/record.json, then writes what a
// gyp build leaves in build/: the module, a shared library, object and
// dependency files, and the Makefiles. A package holding a file named
// `fail-build` makes it fail, saying so.

const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
if (fs.existsSync("fail-build")) {
  console.error(`stand-in node-gyp: ${manifest.name} asks the build to fail`);
  process.exit(1);
}

const args = process.argv.slice(2);
const nodedir = (args.find((a) => a.startsWith("--nodedir=")) ?? "").slice("--nodedir=".length);
// Whether a variable's first word is a program that runs and says its version.
const runs = (command) => {
  const words = (command ?? "").split(" ").filter(Boolean);
  if (words.length === 0) return false;
  const result = cp.spawnSync(words[0], ["--version"], {stdio: "ignore"});
  return result.status === 0;
};
const env = {};
for (const name of ["NODE_GYP_FORCE_PYTHON", "MAKE", "CC", "CXX", "LINK", "AR", "LDFLAGS", "PATH", "HOME", "TMPDIR"]) {
  env[name] = process.env[name] ?? null;
}
const record = {
  args,
  env,
  npmConfig: Object.keys(process.env).filter((k) => k.toLowerCase().startsWith("npm_config_")),
  runs: {
    python: runs(process.env.NODE_GYP_FORCE_PYTHON),
    make: runs(process.env.MAKE),
    // What a command that names only `make` runs.
    makeOnPath: (process.env.PATH ?? "").split(":").map((d) => path.join(d, "make")).filter((f) => fs.existsSync(f)).slice(0, 1).map((f) => fs.realpathSync(f))[0] === fs.realpathSync(process.env.MAKE ?? "."),
    cc: runs(process.env.CC),
    cxx: runs(process.env.CXX),
  },
  nodedir: {
    absolute: path.isAbsolute(nodedir),
    commonGypi: nodedir !== "" && fs.existsSync(path.join(nodedir, "include/node/common.gypi")),
  },
};

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
};
write("build/Release/record.json", JSON.stringify(record, null, 2) + "\n");
write(`build/Release/${manifest.name}.node`, `built ${manifest.name}@${manifest.version}\n`);
write("build/Release/lib.target/libshared.so", "shared\n");
// A static library gyp links into the module, as better-sqlite3's sqlite3.a.
write("build/Release/sqlite3.a", "archive\n");
write(`build/Release/obj.target/${manifest.name}/main.o`, "object\n");
write("build/Release/obj/main.o", "object\n");
write(`build/Release/.deps/Release/obj.target/${manifest.name}/main.o.d`, "deps\n");
write("build/Makefile", `# ${process.cwd()}\n`);
write("build/config.gypi", `# ${process.cwd()}\n`);
write("build/binding.Makefile", "# binding\n");
write(`build/${manifest.name}.target.mk`, "# target\n");
// A nested .gyp file's Makefiles, as better-sqlite3's deps/sqlite3.gyp gives.
write("build/deps/sub.Makefile", "# sub\n");
write("build/deps/sub.target.mk", "# sub target\n");
