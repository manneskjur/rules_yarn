"use strict";
// Writes this platform's list of what the tests' own Bazels download, whole:
//
//   bazel run //tests/integration:update_downloads
//
// It runs the tests with every URL of theirs rewritten to a server here, which
// downloads the file, hands it on and notes its URL and SHA-256. Bazel holds
// each archive to the digest its own rules pin. A registry's file has no such
// digest: what the registry gave now is what the list holds later runs to, as a
// lockfile would. Test runs never start this server.

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const COMMAND = "bazel run //tests/integration:update_downloads";
const TESTS = ["//tests/integration:integration_tests", "-//tests/integration:nested_downloads_test", "-//tests/integration:nested_downloads_bazel_8_test"];
const PLATFORMS = {"darwin arm64": "macos_arm64", "linux x64": "linux_x86_64"};

const platform = PLATFORMS[`${process.platform} ${process.arch}`];
if (platform === undefined) {
  console.error(`there is no list of downloads for ${process.platform} ${process.arch}, only for ${Object.values(PLATFORMS).join(" and ")}, which CI runs the tests on`);
  process.exit(1);
}

// The registry writes a module's metadata.json again with each version of it, so
// no digest holds one for long. It says which versions are yanked, and Bazel
// goes on without it (YankedVersionsFunction in 8.3.0 and 9.2.0). It is not
// there for this run either, as it is not for those that use the list: Bazel asks
// no other host for one. So these tests do not check for yanked versions.
const CHANGES = /^https:\/\/bcr\.bazel\.build\/modules\/[^/]+\/metadata\.json$/;

const digests = {};
const failures = new Map();
const files = new Map();
async function download(url) {
  if (CHANGES.test(url)) return {status: 404, body: Buffer.alloc(0)};
  const response = await fetch(url, {headers: {"accept-encoding": "identity"}});
  const body = Buffer.from(await response.arrayBuffer());
  // That a file is not there is an answer. Any other error may pass, so the
  // next request asks again.
  if (!response.ok && response.status !== 404) throw new Error(`HTTP status ${response.status}`);
  if (response.ok) digests[url] = crypto.createHash("sha256").update(body).digest("hex");
  failures.delete(url);
  return {status: response.status, body};
}

const server = http.createServer(async (request, response) => {
  // Bazel's rewrite drops the scheme. The file is downloaded over https here, so
  // a host without it fails the recording. A port, or no host, leaves the scheme
  // unknown.
  if (!/^\/[^/:]+\/./.test(request.url)) {
    failures.set(request.url, "cannot tell which scheme this URL had");
    response.writeHead(502).end();
    return;
  }
  const url = `https:/${request.url}`;
  if (!files.has(url)) files.set(url, download(url));
  try {
    const {status, body} = await files.get(url);
    response.writeHead(status, {"content-length": body.length}).end(body);
  } catch (e) {
    files.delete(url);
    failures.set(url, e.cause?.message ?? e.message);
    response.writeHead(502).end();
  }
});

server.listen(0, "127.0.0.1", () => {
  // Not in a sandbox, where a test may have a loopback of its own. And without
  // the downloads of the list to be replaced, which may no longer be there.
  const args = ["test", "--repo_env=RULES_YARN_NO_DOWNLOADS=1", "--nocache_test_results", "--strategy=TestRunner=local", `--test_env=RULES_YARN_RECORD_PORT=${server.address().port}`, "--", ...TESTS];
  const bazel = cp.spawn("bazel", args, {cwd: process.env.BUILD_WORKSPACE_DIRECTORY, stdio: "inherit"});
  bazel.on("error", (e) => {
    console.error(`bazel did not start: ${e.message}`);
    process.exit(1);
  });
  bazel.on("exit", (code) => {
    server.close();
    for (const [url, message] of failures) console.error(`${url}: ${message}`);
    if (code !== 0) {
      console.error("a test failed, so the list is as it was");
      process.exit(1);
    }
    if (failures.size > 0) {
      console.error("these did not download, so the list is as it was");
      process.exit(1);
    }
    const downloads = Object.fromEntries(Object.entries(digests).sort(([a], [b]) => (a < b ? -1 : 1)));
    const file = path.join(process.env.BUILD_WORKSPACE_DIRECTORY, `tests/integration/downloads_${platform}.json`);
    fs.writeFileSync(file, JSON.stringify({generated: `by \`${COMMAND}\`. Do not edit.`, downloads}, null, 2) + "\n");
    console.log(`${Object.keys(downloads).length} downloads in ${file}`);
    process.exit(0);
  });
});
