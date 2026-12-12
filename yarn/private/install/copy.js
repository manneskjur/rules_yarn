"use strict";
// Copies a workspace's own files into the install repository's tree.
//
//   node copy.js <manifest.json>
//
// The manifest is a list of [source, destination] execution paths, written by
// `yarn_project`; each destination is a declared output, so its directory may
// not exist yet. A copy keeps the source's executable bit, as the files Yarn
// would see in the project do; Bazel makes the outputs read-only itself.

const fs = require("node:fs");
const path = require("node:path");

const pairs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
// A source directory reaches here as a plain file (Bazel only warns that a
// source label names a directory), so the copy refuses it by name.
for (const [source] of pairs) {
  if (fs.statSync(source).isDirectory()) {
    process.stderr.write(`${source} is a directory; \`sources\` takes files\n`);
    process.exit(1);
  }
}
for (const [source, destination] of pairs) {
  fs.mkdirSync(path.dirname(destination), {recursive: true});
  fs.copyFileSync(source, destination);
  const mode = fs.statSync(source).mode & 0o111 ? 0o755 : 0o644;
  fs.chmodSync(destination, mode);
}
