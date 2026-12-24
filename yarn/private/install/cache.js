"use strict";
// Makes files of Yarn's cache from pinned tarballs, for the action that archives
// a project's dependencies: each checked as unpack.js checks a package it
// unpacks, before Yarn reads any of them.
//
//   node cache.js @<file>
//
// where the file gives the worker's file and then, four lines each: a tarball,
// the package's locator, its checksum or `none`, and the file to write.
//
// Yarn's converter holds on to the memory it took, so the caller runs this for a
// few tarballs at a time (offline_production.js).

const fs = require("node:fs");

const {Converter, checked, checksumArgument, identOf} = require("./unpack.js");

async function main([argument, ...rest]) {
  if (rest.length > 0 || !argument?.startsWith("@")) throw new Error("usage: cache.js @<arguments>");
  const lines = fs.readFileSync(argument.slice(1), "utf8").split("\n");
  if (lines.pop() !== "" || lines.length % 4 !== 1) throw new Error("cache.js takes a worker and four arguments for each tarball");
  const converter = new Converter(lines.shift());
  try {
    while (lines.length > 0) {
      const [tarball, locator, checksum, out] = lines.splice(0, 4);
      try {
        const {zip} = await checked(converter, {tarball: fs.readFileSync(tarball), ident: identOf(locator), checksum: checksumArgument(checksum)});
        fs.writeFileSync(out, zip, {flag: "wx"});
      } catch (e) {
        throw new Error(`${locator}: ${e.message}`);
      }
    }
  } finally {
    await converter.close();
  }
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
});
