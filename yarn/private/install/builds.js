"use strict";
// Whether a package named for building, as Yarn laid it out, can be built by
// node-gyp alone. The build runs the package's locked node-gyp with `rebuild
// --release` and nothing else, so a package is refused, naming the reason,
// unless that is all its lifecycle scripts would have done. The lockfile does
// not record a package's files and a patch can change its scripts, so this
// runs after layout rather than in check.js.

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

function buildErrors(manifest, hasBindingGyp) {
  const name = `${manifest.name}@${manifest.version}`;
  const errors = [];
  if (!hasBindingGyp) errors.push(`${name} has no binding.gyp for node-gyp to build`);
  const scripts = manifest.scripts ?? {};
  if (typeof scripts !== "object" || Array.isArray(scripts)) {
    errors.push(`${name}'s scripts are not an object`);
    return errors;
  }
  for (const stage of ["preinstall", "install", "postinstall"]) {
    if (!Object.prototype.hasOwnProperty.call(scripts, stage)) continue;
    const script = scripts[stage];
    if (typeof script !== "string") {
      errors.push(`${name}'s ${stage} script is not a string`);
    } else if (stage !== "install") {
      errors.push(`${name} has a ${stage} script, which the build does not run: ${script}`);
    } else if (!onlyNodeGyp(script)) {
      errors.push(`${name}'s install script does more than \`node-gyp rebuild --release\`, which is all the build runs: ${script}`);
    }
  }
  return errors;
}

module.exports = {buildErrors};
