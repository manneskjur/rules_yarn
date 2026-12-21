"use strict";

const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {test} = require("node:test");
const {prepare} = require("../../yarn/private/install/offline_production.js");

test("archives the focused workspace layout deterministically with the network disabled", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "offline-production-test-"));
  try {
    const project = path.join(root, "project");
    const manifest = (directory, value) => {
      fs.mkdirSync(path.join(project, directory), {recursive: true});
      fs.writeFileSync(path.join(project, directory, "package.json"), JSON.stringify(value));
    };
    manifest(".", {name: "example", private: true, workspaces: ["packages/*"]});
    manifest("packages/app", {
      name: "--production",
      dependencies: {library: "workspace:*"},
      devDependencies: {tooling: "workspace:*"},
    });
    manifest("packages/library", {name: "library"});
    manifest("packages/tooling", {name: "tooling"});
    const yarn = process.env.YARN_JS;
    const tar = process.env.BSDTAR;
    execFileSync(process.execPath, [yarn, "install"], {
      cwd: project,
      env: {HOME: root, YARN_ENABLE_NETWORK: "false", YARN_ENABLE_GLOBAL_CACHE: "false"},
    });
    const files = [
      "package.json",
      "yarn.lock",
      "packages/app/package.json",
      "packages/library/package.json",
      "packages/tooling/package.json",
    ];
    const configuration = {
      yarn,
      tar,
      files: Object.fromEntries(files.map((file) => ["project/" + file, path.join(project, file)])),
      workspaces: ["--production"],
      architectures: {os: [process.platform], cpu: [process.arch]},
    };
    const first = path.join(root, "first.tar.gz");
    const second = path.join(root, "second.tar.gz");
    prepare(configuration, first);
    prepare(configuration, second);
    const firstBytes = fs.readFileSync(first);
    assert.deepEqual(firstBytes, fs.readFileSync(second));
    assert.equal(firstBytes.readUInt16BE(0), 0x1f8b);
    assert.equal(firstBytes.readUInt32LE(4), 0);
    const listing = execFileSync(tar, ["-tvf", first], {encoding: "utf8"});
    assert.match(listing, /node_modules\/library -> \.\.\/packages\/library/);
    assert.doesNotMatch(listing, /node_modules\/tooling/);
    assert.doesNotMatch(listing, /\.yarn-state|\.package-map|package\.json/);
    const development = path.join(root, "development.tar.gz");
    prepare({...configuration, production: false}, development);
    const developmentListing = execFileSync(tar, ["-tvf", development], {encoding: "utf8"});
    assert.match(developmentListing, /node_modules\/tooling -> \.\.\/packages\/tooling/);

    const projectedManifest = path.join(root, "projected.json");
    const workspaceManifest = "project/packages/app/package.json";
    const projected = {...configuration, manifests: {[workspaceManifest]: projectedManifest}};
    const app = JSON.parse(fs.readFileSync(configuration.files[workspaceManifest]));
    fs.writeFileSync(projectedManifest, JSON.stringify({...app, dependencies: {tooling: "workspace:*"}}));
    assert.throws(() => prepare(projected, first), /projection can only remove dependencies/);
    delete app.dependencies;
    fs.writeFileSync(projectedManifest, JSON.stringify(app));
    prepare(projected, first);
    const projectedListing = execFileSync(tar, ["-tvf", first], {encoding: "utf8"});
    assert.doesNotMatch(projectedListing, /node_modules\/library/);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
