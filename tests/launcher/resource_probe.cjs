// Entry point that reads a runtime resource shipped with it, to check that the
// launcher keeps the entry point's own runfiles and exports them, as the
// README says, through RUNFILES_DIR or RUNFILES_MANIFEST_FILE as absolute
// paths, which stay valid after the launcher changes to
// BUILD_WORKING_DIRECTORY. It reads nothing else: no path from argv[1] or
// __dirname.
"use strict";

const fs = require("fs");
const path = require("path");

const RESOURCE = "_main/tests/launcher/resource.txt";

function rlocation(p) {
  const dir = process.env.RUNFILES_DIR;
  if (dir) {
    if (!path.isAbsolute(dir)) throw new Error(`RUNFILES_DIR is relative: ${dir}`);
    if (fs.existsSync(path.join(dir, p))) return path.join(dir, p);
  }
  const manifest = process.env.RUNFILES_MANIFEST_FILE;
  if (manifest) {
    if (!path.isAbsolute(manifest)) throw new Error(`RUNFILES_MANIFEST_FILE is relative: ${manifest}`);
    for (const line of fs.readFileSync(manifest, "utf8").split("\n")) {
      const space = line.indexOf(" ");
      if (line.slice(0, space) === p) return line.slice(space + 1);
    }
  }
  throw new Error(`${p} is not in the runfiles the launcher exported (RUNFILES_DIR ${dir}, RUNFILES_MANIFEST_FILE ${manifest})`);
}

process.stdout.write(fs.readFileSync(rlocation(RESOURCE), "utf8"));
