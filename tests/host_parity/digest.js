"use strict";
// Says what an install is, one line for each thing two hosts must agree on:
//
//   node digest.js <output base> <install repository> <digest> <aquery's jsonproto>...
//
// - each file of the install repository, by its bytes, and each link by its
//   target;
// - each action of each graph, by its key, and each file an action takes that no
//   action makes, by its bytes. A remote cache finds a result by its action's
//   command and the bytes of its inputs, which are the same if all of these are.
//   Not those that write a runfiles tree: they run where Bazel does, and hold that
//   host's paths.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

function* files(root, relative = "") {
  for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
    const at = relative === "" ? name : `${relative}/${name}`;
    const stat = fs.lstatSync(path.join(root, at));
    if (stat.isSymbolicLink()) yield `link ${at} ${fs.readlinkSync(path.join(root, at))}`;
    else if (stat.isDirectory()) yield* files(root, at);
    else yield `file ${at} ${sha256(fs.readFileSync(path.join(root, at)))}`;
  }
}

const ON_THE_HOST = new Set(["SourceSymlinkManifest", "SymlinkTree"]);

// Paths in an action graph are fragments, each with its parent's id.
function* graphOf({artifacts, actions, pathFragments}, outputBase) {
  const fragments = new Map(pathFragments.map((f) => [f.id, f]));
  const pathOf = (id) => {
    const {label, parentId} = fragments.get(id);
    return parentId === undefined ? label : `${pathOf(parentId)}/${label}`;
  };
  const byId = new Map(artifacts.map((a) => [a.id, pathOf(a.pathFragmentId)]));
  for (const at of [...byId.values()].filter((p) => !p.startsWith("bazel-out/")).sort()) {
    const file = at.startsWith("external/") ? path.join(outputBase, at) : at;
    if (!fs.statSync(file).isDirectory()) yield `input ${at} ${sha256(fs.readFileSync(file))}`;
    else for (const line of files(file)) yield `input ${at}: ${line}`;
  }
  yield* actions.filter((a) => !ON_THE_HOST.has(a.mnemonic)).map((a) => `action ${a.mnemonic} ${byId.get(a.primaryOutputId ?? a.outputIds[0])} ${a.actionKey}`).sort();
}

const [outputBase, repository, digest, ...graphs] = process.argv.slice(2);
const lines = [...files(path.join(outputBase, "external", repository)), ...graphs.flatMap((graph) => [...graphOf(JSON.parse(fs.readFileSync(graph, "utf8")), outputBase)])];
for (const kind of ["file", "input", "action"]) {
  if (!lines.some((line) => line.startsWith(`${kind} `))) throw new Error(`there is no ${kind} to compare`);
}
fs.writeFileSync(digest, lines.join("\n") + "\n");
