"use strict";
// Whether a package named for building can be built by node-gyp alone. The
// build Yarn would run for the package is Yarn's decision, which the
// install's Yarn plugin reports (plugin.cjs, `buildOf`): the lifecycle
// scripts Yarn runs, Yarn's own `node-gyp rebuild` for a package with a
// `binding.gyp` and no `install` script, or why Yarn would skip the build.
// What the build may run is the ruleset's own policy, applied to that: the
// build runs the package's locked node-gyp with `rebuild --release` and
// nothing else, in an action outside Yarn (build.js), so a package is
// refused, naming the reason, unless that is all Yarn would have run. Yarn
// publishes how it runs a build (`scriptUtils.executePackageScript`), but
// only within a running Yarn with the project, so it cannot run the build
// in the action. The lockfile does not record a package's files and a patch
// can change its scripts, so this runs after layout rather than in check.js.

// A word with no shell syntax in it, so the script is one command line.
const PLAIN = /^[\w.=@\/-]+$/;

// node-gyp's own command, as the build runs it: `--release` is the only flag,
// since any other would change what is built.
function isRebuild(words) {
  return words.length >= 2 && words[0] === "node-gyp" && words[1] === "rebuild" &&
    words.slice(2).every((w) => w === "--release");
}

// `node-gyp rebuild`, or `prebuild-install || node-gyp rebuild`, on one line;
// what prebuild-install is given does not matter, since it does not run.
function onlyNodeGyp(script) {
  // A line break ends a command, so the shell would run what follows it.
  if (/[\r\n]/.test(script)) return false;
  const sides = script.trim().split(/\s*\|\|\s*/);
  const words = sides.map((side) => side.split(/\s+/));
  if (words.length === 1) return isRebuild(words[0]);
  return words.length === 2 && words[0][0] === "prebuild-install" &&
    words[0].slice(1).every((w) => PLAIN.test(w)) && isRebuild(words[1]);
}

// `name` is the package's name and version; `build` is Yarn's decision for
// it, as the plugin reports it.
function buildErrors(name, build) {
  // The build does not select on the target among the install's declared
  // architectures, so a package Yarn would build for some and skip for
  // others cannot be built for any.
  if (build.incompatible.length > 0) {
    return [`${name} is not compatible with every architecture the install supports (not with ${build.incompatible.join(", ")}), so Yarn would build it for some targets and not others, and the build does not choose among them; narrow \`supported_architectures\` or remove it from \`build\``];
  }
  if (typeof build.skipped === "string") return [`${name} cannot be built: ${build.skipped}`];
  const errors = [];
  if (!build.bindingGyp) errors.push(`${name} has no binding.gyp for node-gyp to build`);
  for (const directive of build.directives) {
    if (directive.type !== "script") {
      // Yarn's own `node-gyp rebuild`, for a package with no install script.
      if (!onlyNodeGyp(directive.command)) errors.push(`Yarn would build ${name} with \`${directive.command}\`, which the build does not run`);
    } else if (directive.name !== "install") {
      errors.push(`${name} has a ${directive.name} script, which the build does not run: ${directive.command}`);
    } else if (!onlyNodeGyp(directive.command)) {
      errors.push(`${name}'s install script does more than \`node-gyp rebuild --release\`, which is all the build runs: ${directive.command}`);
    }
  }
  return errors;
}

module.exports = {buildErrors};
