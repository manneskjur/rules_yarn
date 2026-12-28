"use strict";
// rules_yarn's Yarn plugin: what the install asks of the pinned Yarn, through
// the API Yarn publishes to plugins, run inside that Yarn.
//
// The driver loads it by listing this file under `plugins` in the
// configuration file it writes for each Yarn run (driver.js,
// `installSettings`). Yarn requires a plugin listed by path from that path
// (Configuration.find) and hands its factory a `require` that resolves to the
// running bundle's own modules: `@yarnpkg/core`, `@yarnpkg/fslib`,
// `@yarnpkg/libzip`, `@yarnpkg/parsers`, `@yarnpkg/cli`, `clipanion` and the bundled
// `@yarnpkg/plugin-*` packages. So every function used here is the one the
// pinned Yarn itself runs, with no copy of it to drift; this file's own
// `require`, Node's, loads the ruleset's policy (check.js).
//
// It gives Yarn these:
//
// - `yarn rules-yarn-workspaces --project <dir> --output <file>`: before
//   anything is staged, the workspaces Yarn takes for the project rooted at
//   `<dir>`, the project's own checkout: Yarn's own discovery (`Project.find`
//   over a configuration of Yarn's defaults rooted there, which expands each
//   manifest's `workspaces`, nested workspaces' included), with each
//   workspace's patterns, from which the repository rule decides what to
//   watch, and its scripts' names.
// - `yarn rules-yarn-plan --input <file> --output <file>`: before any
//   install, reads the project as Yarn reads it (`Project.find`, which parses
//   the lockfile and nothing else: no cache, no install state, no network),
//   applies the ruleset's refusals (check.js), and resolves it from the
//   lockfile alone (`Project.resolveEverything` with `lockfileOnly`, which
//   neither fetches nor writes) to take the tarballs Yarn fetches for the
//   configured architectures.
// - `yarn rules-yarn-prepare --input <file> --output <file>`: before the
//   install, what Yarn reads of each setting the install carries, and a cache
//   that holds a stand-in, made with `@yarnpkg/libzip`, for each package given
//   one, under the name Yarn looks for (`Cache.getLocatorPath`), with the
//   checksum Yarn will hold it to.
// - `yarn rules-yarn-lockfile --output <file>`: the lockfile's `npm:` entries
//   as Yarn reads them, for the pin target.
// - `yarn rules-yarn-plugins --input <file> --output <file>`: the plugins
//   the project's `.yarnrc.yml` has Yarn load, local or external, with
//   their checksums checked by Yarn's own `hashUtils.makeHash`
//   (check.js, `projectPlugins`), from which the repository rule decides
//   what to stage and watch. Run with no plugin of the project loaded.
// - `yarn rules-yarn-record --input <file> --output <file>`: for the pin
//   target, in a copy of the project staged as the install stages it, with
//   the install's settings and environment and the project's plugins
//   (driver.js, `record`), Yarn's lockfile-only resolution of the project,
//   recording every network request made meanwhile that succeeds, by URL,
//   with the SHA-256 of what it returned, whose bytes it keeps for the
//   check.
// - `yarn rules-yarn-resolve --output <file>`: for the pin target, the same
//   resolution with the hook serving only what was recorded, as the
//   install's plan resolves, which checks the recording.
// - `yarn rules-yarn-transport --project <dir> --output <file>`, `yarn
//   rules-yarn-secrets --project <dir> --output <file>` and `yarn
//   rules-yarn-npm-info --project <dir> --input <file> --output <file>`:
//   for the pin target, run from a scratch directory with the developer's
//   environment, the settings by which the developer's Yarn reaches the
//   network for the checkout at `<dir>` — its proxies, certificate
//   authority and client certificate, strict TLS, per-host network settings
//   and plain-HTTP hosts — which alone the pin target lends its own
//   requests; the developer's npm credential settings, whose values no
//   pinned URL may hold; and the tarball URL and integrity the registry
//   publishes for each npm: entry given, asked with the developer's
//   settings. Each reads the checkout's settings through
//   `Configuration.find` loading no plugin an rc file lists, so no plugin
//   the checkout lists runs or is downloaded; the plugins `YARN_PLUGINS`
//   names are loaded, which for the registry questions are the project's
//   plugins the install admits, from the files the install stages
//   (pin.cjs, `developerYarn`).
// - `yarn rules-yarn-download --input <file> --output <file>`: for the pin
//   target, downloads each URL given through `httpUtils.get` with only the
//   developer's transport settings, as Yarn downloads a plugin.
// - The `wrapNetworkRequest` hook, Yarn's published hook around every
//   request made through `httpUtils` (Plugin.ts, `Hooks`), when the
//   configuration sets `rulesYarnRequests`: while `rules-yarn-record` runs
//   on a file that says so, it makes each request itself, with the
//   developer's network settings, and records it, and refuses one made when
//   no recording runs, writing its URL where the driver reads it; otherwise
//   it answers each request from the file pinned for its URL, passes one to
//   the install's loopback registry on to Yarn, and refuses any other,
//   writing down the URL of each it answered and each it refused, where
//   the driver reads them. It sees only requests made through
//   `httpUtils` with a configuration that loaded this plugin; a plugin that
//   reaches the network another way is not stopped (the README's "What it
//   does not isolate").
// - The `validateProject` hook, which keeps the manifests' `dependencies`
//   and `dependenciesMeta` for the next.
// - The `afterAllInstalled` hook: when the configuration sets
//   `rulesYarnLayoutPath`, writes there what the install laid out — every
//   installed package's locator and location as the linker that installed it
//   reports them (`Linker.findPackageLocation`), its executables as Yarn
//   reads them (`Package.bin`), the project's workspaces, and the dependency
//   links the pnpm linker wrote, read from disk, which is the tree Node.js
//   resolves through, each held to the link Yarn's model of the project
//   gives it unless the configuration sets `rulesYarnVerifyLinks` to false,
//   and, when the configuration sets `rulesYarnArchives`, the architectures
//   each conditional package's cache file is for. Of a package Yarn left
//   out, it gives the platforms among `rulesYarnPlatforms` that it is for.
//   When the configuration sets `rulesYarnLockfile`, it refuses a resolution that
//   lockfile does not record.
//
// Every output is written to a file the driver names and has removed first,
// and carries OUTPUT_VERSION, so that the driver can tell an output of this
// plugin from a missing or stale one.

const {AsyncLocalStorage} = require("node:async_hooks");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {stripVTControlCharacters} = require("node:util");

const check = require("./check.js");

const OUTPUT_VERSION = 2;

// The network requests `rules-yarn-record` records while it runs, or null.
// Kept outside the factory, which Yarn calls again for each configuration it
// makes, so that the command and every instance of the hook share it.
let recorder = null;

// While the dependencies only an archive might need are prepared, holds the
// messages of the requests the install refused for them, which are then no
// errors of the install (`cacheGraph`).
const tentative = new AsyncLocalStorage();

// The `dependencies` and `dependenciesMeta` each workspace's manifest had as the
// install began, by the workspace's directory, by project.
const written = new WeakMap();

// What a configuration's `rulesYarnRequests` file says, by file, read once.
const requestsBy = new Map();

// What a request through Yarn's `httpUtils` resolves with, made from the
// bytes the URL returned, the same when recorded as when served: the body as
// `requestImpl` gives it, the bytes, or for a request asking for JSON
// (`jsonResponse`) the bytes parsed as got does for its `json` response type,
// an empty body being the empty string; and no headers, which the pin file
// does not record.
function responseOf(bytes, extra) {
  const body = extra.jsonResponse ? (bytes.length === 0 ? "" : JSON.parse(bytes.toString("utf8"))) : bytes;
  return {body, headers: {}, statusCode: 200, statusMessage: "OK"};
}

// Why a request cannot be pinned, or null: only a plain GET, without a body
// or headers of its own, is answered by the bytes its URL returns to anyone,
// which is what Bazel's downloader fetches.
function unpinnable(extra) {
  const method = extra.method || "GET";
  if (method !== "GET") return `it is a ${method} request`;
  if (extra.body !== null && extra.body !== undefined) return "it carries a body";
  const headers = Object.entries(extra.headers || {}).filter(([, v]) => v !== undefined);
  if (headers.length > 0) return `it sends headers of its own (${headers.map(([k]) => k).join(", ")})`;
  return null;
}

const urlOf = (extra) => new URL(String(extra.target)).href;

// Words that, anywhere in the name of a parameter in a URL's query string or
// fragment, compared without case, may name a credential: `access_token`,
// `X-Amz-Signature`, `apiKey`, `apitoken`, `clientsecret` and `token2` are
// caught, and so is `monkey`. Only names are looked at, never values, so
// `?text=author:x` passes. Detection is best-effort and fails closed: a URL
// with such a parameter is refused, whatever it is really for, as is one
// with a user name or password, or one holding the value of one of the
// developer's secret settings (`credentialsIn`); the pin file is committed,
// and Bazel's downloader authenticates through a credential helper or
// `.netrc` instead. A false positive is the price of failing closed, so
// there is no list of exceptions.
const CREDENTIAL_WORDS = ["auth", "bearer", "cred", "jwt", "key", "pass", "pwd", "secret", "session", "sig", "token"];

// How often a URL may be escaped for the pin file to record it.
const MAX_ESCAPES = 16;

const PERCENT = 0x25;
const hexDigit = (byte) => (byte >= 0x30 && byte <= 0x39 ? byte - 0x30 : (byte | 0x20) >= 0x61 && (byte | 0x20) <= 0x66 ? (byte | 0x20) - 0x57 : -1);

// A text as its UTF-8 bytes, `from` and `to` saying which part of the text each
// byte is from, so that what is found in a decoding can be hidden in the text.
// Both are null where each byte is the character at its own place.
function bytesOf(text) {
  const bytes = Buffer.from(text);
  if (bytes.length === text.length) return {bytes, from: null, to: null};
  const [from, to] = [new Int32Array(bytes.length), new Int32Array(bytes.length)];
  let [at, i] = [0, 0];
  for (const character of text) {
    for (let left = Buffer.byteLength(character); left > 0; left--, i++) [from[i], to[i]] = [at, at + character.length];
    at += character.length;
  }
  return {bytes, from, to};
}

const fromOf = ({from}, i) => (from === null ? i : from[i]);
const toOf = ({to}, i) => (to === null ? i + 1 : to[i]);

// `read` (`bytesOf`) with its percent-escapes decoded once, or, `fully`, until
// none is left, in one pass: an escape that decoding makes is decoded as soon
// as its last digit is there. A `%` that starts no escape stays. `read` itself
// where it holds no escape.
function unescaped(read, fully) {
  if (!/%[0-9a-f]{2}/i.test(read.bytes.toString("latin1"))) return read;
  const [bytes, from, to] = [Buffer.alloc(read.bytes.length), new Int32Array(read.bytes.length), new Int32Array(read.bytes.length)];
  let length = 0;
  // Where the last byte that decoding made ends: unless `fully`, it is no part
  // of another escape.
  let made = 0;
  for (let i = 0; i < read.bytes.length; i++) {
    [bytes[length], from[length], to[length]] = [read.bytes[i], fromOf(read, i), toOf(read, i)];
    length++;
    for (;;) {
      const at = length - 3;
      if (at < (fully ? 0 : made) || bytes[at] !== PERCENT) break;
      const [high, low] = [hexDigit(bytes[at + 1]), hexDigit(bytes[at + 2])];
      if (high < 0 || low < 0) break;
      [bytes[at], to[at]] = [high * 16 + low, to[at + 2]];
      made = length = at + 1;
      if (!fully) break;
    }
  }
  return {bytes: bytes.subarray(0, length), from, to};
}

// Bytes as a string of one character each, to search in, `+` as a space, since
// a query string writes a space as `+`.
const searchable = ({bytes}) => bytes.toString("latin1").replaceAll("+", " ");

const decodedFully = (text) => unescaped(bytesOf(text), true).bytes.toString("utf8");

// Each reading of `text` that a secret is looked for in: as written, then
// decoded once, twice and so on until no escape is left; or, where that takes
// more than MAX_ESCAPES times, the last of them at once, `deep`.
function* readings(text) {
  const written = bytesOf(text);
  let last = written;
  yield last;
  for (let i = 0; i < MAX_ESCAPES; i++) {
    const next = unescaped(last, false);
    if (next.bytes.length === last.bytes.length) return;
    yield (last = next);
  }
  const all = unescaped(written, true);
  if (all.bytes.length !== last.bytes.length) yield {...all, deep: true};
}

// What the secret `value` is looked for as: as it is, and decoded, since it may
// hold what looks like an escape.
function soughtAs(value) {
  if (typeof value !== "string" || value === "") return [];
  const read = bytesOf(value);
  return [...new Set([searchable(read), searchable(unescaped(read, true))])];
}

// The credential words in the parameter names of `text`, a query string or
// fragment, decoded until stable first, so that a parameter escaped into
// another's value is a parameter too.
function credentialWordsIn(text) {
  const names = decodedFully(text).split(/[&;?#]/).map((part) => part.split("=")[0].toLowerCase());
  return CREDENTIAL_WORDS.filter((word) => names.some((name) => name.includes(word)));
}

// Why `url` cannot be written to the pin file, or null. `secrets` are the
// developer's secret settings, each {name, value} (`rules-yarn-secrets`): a
// URL holding one of the values anywhere, as written, as a URL parser reads it,
// or however often decoded, is refused, naming the setting and never the value,
// and so is one escaped too often to be sure of.
function credentialsIn(url, secrets = []) {
  const parsed = new URL(url);
  const where = "Bazel's downloader authenticates a download through a credential helper (`--credential_helper`) or `.netrc`, so the URL need not carry the credential; the check is best-effort, so a URL refused that carries none needs another URL";
  if (parsed.username !== "" || parsed.password !== "") return `it carries a user name or password, which the pin file, being committed, must not hold; ${where}`;
  const sought = secrets.map(({name, value}) => ({name, forms: soughtAs(value)}));
  let deep = false;
  for (const text of new Set([url, parsed.href])) {
    for (const read of readings(text)) {
      const search = searchable(read);
      const held = sought.find(({forms}) => forms.some((form) => search.includes(form)));
      if (held !== undefined) return `it holds the value of your Yarn setting ${held.name}, a secret, which the pin file, being committed, must not hold; ${where}`;
      deep ||= read.deep === true;
    }
  }
  if (deep) return `it is percent-escaped more than ${MAX_ESCAPES} times over, which may hide a credential, which the pin file, being committed, must not hold; ${where}`;
  const words = credentialWordsIn(`${parsed.search.slice(1)}&${parsed.hash.slice(1)}`);
  if (words.length > 0) return `its query or fragment has a parameter whose name holds ${words.map((w) => `"${w}"`).join(", ")}, which may carry a credential, which the pin file, being committed, must not hold; ${where}, without such a parameter`;
  return null;
}

const REDACTED = "<redacted>";

// The parts of `text` that hold a value of `secrets` ({name, value}), as written
// or however escaped (`readings`), each {from, to, as: REDACTED}.
function secretParts(text, secrets) {
  const sought = secrets.flatMap(({value}) => soughtAs(value));
  const parts = [];
  if (sought.length === 0) return parts;
  for (const read of readings(text)) {
    const search = searchable(read);
    for (const form of sought) {
      for (let at = search.indexOf(form); at >= 0; at = search.indexOf(form, at + 1)) parts.push({from: fromOf(read, at), to: toOf(read, at + form.length - 1), as: REDACTED});
    }
  }
  return parts;
}

// `text` with each of `parts` ({from, to, as}) replaced: by what its `as` says,
// or, where some overlap and none holds the others, by one REDACTED. All are
// found in the text as given, so that hiding one never keeps another from being
// found.
function without(text, parts) {
  const merged = [];
  for (const {from, to, as} of parts.sort((a, b) => a.from - b.from || b.to - a.to)) {
    const last = merged.at(-1);
    if (last === undefined || from > last.to || (from === last.to && last.as !== REDACTED)) merged.push({from, to, as});
    else if (to > last.to) Object.assign(last, {to, as: REDACTED});
  }
  let shown = "";
  let end = 0;
  for (const {from, to, as} of merged) {
    shown += text.slice(end, from) + as;
    end = to;
  }
  return shown + text.slice(end);
}

// `text` with every value of `secrets` (the developer's secret settings,
// each {name, value}) replaced by REDACTED, as written or however escaped.
// Values that overlap, or are one within another, leave none of either.
function redactSecrets(text, secrets = []) {
  return without(String(text), secretParts(String(text), secrets));
}

// The parts of `url` that may carry a credential whatever the secrets are, for
// `without`: a user name and password; and its query and fragment, when a
// parameter's name there holds a credential word (`credentialWordsIn`), since
// where the value begins and ends cannot be told; and all but the scheme, when
// what stands where a port would is not a number and an `@` follows: it is then
// a password with an unescaped `/`, `?` or `#`, which no URL parser reads. One
// that is a number up to there reads as a port, and is not told from one.
function credentialParts(url) {
  const parts = [];
  const user = /^([a-z][a-z0-9+.-]*:[\\/]*)([^\\/?#]*)@/i.exec(url);
  if (user !== null) parts.push({from: user[1].length, to: user[1].length + user[2].length, as: user[2].includes(":") ? "redacted:redacted" : "redacted"});
  const host = /^(https?:[\\/]*|[a-z][a-z0-9+.-]*:[\\/]{2,})(?:[^\\/?#]*@)?(?:\[[^\]\\/?#]*\])?([^\\/?#]*)(.*)$/is.exec(url);
  if (host !== null && /:.*[^0-9]/s.test(host[2]) && host[3].includes("@")) parts.push({from: host[1].length, to: url.length, as: REDACTED});
  const query = url.search(/[?#]/);
  if (query >= 0 && credentialWordsIn(url.slice(query + 1)).length > 0) parts.push({from: query + 1, to: url.length, as: REDACTED});
  return parts;
}

// `url` as a message may show it, without every value of `secrets`, as written
// or however escaped, nor what else may carry a credential (`credentialParts`).
// It is shown as a URL parser reads it when what is left would still hold a
// value once parsed, as with a `\` for a `/`. Every URL that reaches a message
// or warning goes through this.
function redacted(url, secrets = []) {
  const hidden = (text) => without(text, [...secretParts(text, secrets), ...credentialParts(text)]);
  // Without what a URL parser drops.
  const text = String(url).trim().replace(/[\t\n\r]/g, "");
  const shown = hidden(text);
  if (secrets.length === 0 || !URL.canParse(text)) return shown;
  // With a word a host's name may hold, unlike REDACTED.
  const rest = shown.replaceAll(REDACTED, "redacted");
  return !URL.canParse(rest) || secretParts(new URL(rest).href, secrets).length > 0 ? hidden(new URL(text).href) : shown;
}

// `text`, a message that may quote URLs it did not write itself (an error
// Yarn or a server gave), with every value of `secrets` replaced by REDACTED,
// and each http(s) URL in it shown as `redacted` shows it. A URL is taken to go
// on to the next white space, `"`, `<` or `>`, which none holds unescaped, but
// for the punctuation it ends with, or to another URL after a quote, a bracket
// or a comma.
function redactMessage(text, secrets = []) {
  const whole = String(text);
  const parts = secretParts(whole, secrets);
  for (const {0: run, index} of whole.matchAll(/\bhttps?:\/\/(?:(?!['(),;]https?:\/\/)(?:<redacted>|[^\s"<>]))*/gi)) {
    let end = run.length;
    while (end > 0 && "'().,;:".includes(run[end - 1])) end--;
    const url = run.slice(0, end);
    const own = credentialParts(url);
    const hidden = without(url, [...secretParts(url, secrets), ...own]);
    const shown = redacted(url, secrets);
    if (shown !== hidden) parts.push({from: index, to: index + end, as: shown});
    else parts.push(...own.map(({from, to, as}) => ({from: index + from, to: index + to, as})));
  }
  return without(whole, parts);
}

// The settings by which the developer's Yarn reaches the network, which the
// pin target lends its own requests and nothing else: its proxies,
// certificate authority, client certificate and strict TLS, its per-host
// network settings, and the hosts it reaches over plain HTTP
// (`unsafeHttpWhitelist`, which `httpUtils` checks before a request). None
// of them decides what a plugin requests. Yarn publishes no classification
// of its settings, so the list is kept here, from the core settings
// `httpUtils` reads in Yarn 4.18.0 (`getNetworkSettings`, `request`); each
// must be one of the running Yarn's core settings, so that a Yarn that
// renames or drops one fails the pin target loudly instead of lending
// nothing (`transportSettingsOf`). A setting a later Yarn adds is not lent
// until it is listed.
const TRANSPORT = ["enableStrictSsl", "httpProxy", "httpsProxy", "httpsCaFilePath", "httpsCertFilePath", "httpsKeyFilePath", "networkSettings", "unsafeHttpWhitelist"];

// A setting's value as JSON: Yarn gives a map setting, and each shape in
// it, as a Map; a setting left unset, as null, is left out.
function plain(value) {
  if (value instanceof Map) return Object.fromEntries([...value].filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, plain(v)]));
  return value;
}

// TRANSPORT, as `configuration` gives them, maps as JSON; refused for a
// setting the running Yarn does not define (TRANSPORT's comment).
function transportSettingsOf(configuration) {
  const unknown = TRANSPORT.filter((key) => !configuration.settings.has(key));
  if (unknown.length > 0) throw new Error(`rules_yarn lends the pin target's requests the network settings ${TRANSPORT.join(", ")}, but this Yarn defines no ${unknown.join(", ")}; rules_yarn's list of network settings must be updated for it`);
  const settings = {};
  for (const key of TRANSPORT) {
    const value = plain(configuration.get(key));
    if (value !== null && value !== undefined) settings[key] = value;
  }
  return settings;
}

module.exports = {
  name: "@rules_yarn/plugin-install",
  OUTPUT_VERSION,
  credentialsIn,
  redacted,
  redactMessage,
  redactSecrets,
  TRANSPORT,
  transportSettingsOf,
  factory: (yarnRequire) => {
    const {BaseCommand} = yarnRequire("@yarnpkg/cli");
    const {BuildDirectiveType, Cache, Configuration, InstallMode, LEGACY_PLUGINS, LinkType, Manifest, MessageName, Project, ReportError, SettingsType, ThrowReport, hashUtils, httpUtils, miscUtils, nodeUtils, structUtils} = yarnRequire("@yarnpkg/core");
    const {constants, npath, ppath, xfs} = yarnRequire("@yarnpkg/fslib");
    const {ZipFS} = yarnRequire("@yarnpkg/libzip");
    const {jsInstallUtils} = yarnRequire("@yarnpkg/plugin-pnp");
    const {parseSyml} = yarnRequire("@yarnpkg/parsers");
    const {patchUtils} = yarnRequire("@yarnpkg/plugin-patch");
    const {NpmSemverFetcher, npmHttpUtils} = yarnRequire("@yarnpkg/plugin-npm");
    const {Option} = yarnRequire("clipanion");

    const api = {Cache, LEGACY_PLUGINS, NpmSemverFetcher, hashUtils, parseSyml, patchUtils, redacted, structUtils};

    const writeOutput = (file, value) => {
      fs.writeFileSync(file, JSON.stringify({version: OUTPUT_VERSION, ...value}));
    };

    // The project at the command's working directory, read by Yarn, or the
    // reasons it cannot be, with the lockfile's `__metadata` (whose cache key
    // Yarn does not keep). Yarn reads a lockfile without `__metadata` as one
    // without packages, and sets `lockfileLastVersion` to -1 when it is a
    // Yarn 1 lockfile and leaves it null otherwise; both are refused.
    async function readProject(context) {
      const configuration = await Configuration.find(context.cwd, context.plugins);
      if (configuration.projectCwd === null) return {errors: ["Yarn finds no project in the install's copy of it"]};
      const lockfile = path.join(npath.fromPortablePath(configuration.projectCwd), "yarn.lock");
      if (!fs.existsSync(lockfile)) return {errors: ["the project has no yarn.lock"]};
      let project;
      try {
        ({project} = await Project.find(configuration, context.cwd));
      } catch (e) {
        // A lockfile broken since the workspaces were found. The project
        // repository's workspaces step (below) reads the lockfile only
        // because Project.find does, and no workspace depends on what it
        // holds, so that repository does not watch it: a changed one would
        // find the same workspaces. The install watches it, and fails here.
        // What Yarn cannot read in a manifest has failed that step before.
        return {errors: [`Yarn cannot read the project: ${e.message}`]};
      }
      if (project.lockfileLastVersion === -1) return {errors: ["yarn.lock is a Yarn 1 lockfile; only lockfiles written by Yarn 2 or later can be installed"]};
      if (project.lockfileLastVersion === null) return {errors: ["yarn.lock has no __metadata block; it was not written by Yarn 2 or later"]};
      const {__metadata: metadata, ...entries} = parseSyml(fs.readFileSync(lockfile, "utf8"));
      return {errors: [], configuration, project, metadata, entries};
    }

    // The settings of the project's own plugins that its `.yarnrc.yml` sets,
    // each refused: the install carries only the settings yarnrc.js names,
    // so such a plugin would run with its defaults, not the project's. A
    // project plugin is one the configuration loaded that is neither
    // bundled with Yarn (`PluginConfiguration.plugins`) nor this one; the
    // settings it defines are its `configuration`, as `activatePlugin`
    // imports them.
    function unCarriedPluginSettings(configuration, pluginConfiguration, yarnrc) {
      if (yarnrc === null || yarnrc === undefined) return [];
      const document = parseSyml(fs.readFileSync(yarnrc, "utf8"));
      const keys = new Set(Object.keys(document || {}));
      if (document && typeof document.onConflict === "string" && document.value && typeof document.value === "object") {
        for (const key of Object.keys(document.value)) keys.add(key);
      }
      const errors = [];
      for (const [name, plugin] of configuration.plugins) {
        if (name === "@@core" || name === module.exports.name || pluginConfiguration.plugins.has(name)) continue;
        for (const key of Object.keys((plugin && plugin.configuration) || {}).sort()) {
          if (keys.has(key)) errors.push(`.yarnrc.yml sets ${key}, a setting of the Yarn plugin ${name}, which the install does not carry; the plugin would run without it`);
        }
      }
      return errors;
    }

    class PluginsCommand extends BaseCommand {
      static paths = [["rules-yarn-plugins"]];
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const input = JSON.parse(fs.readFileSync(this.input, "utf8"));
        if (input.rc === null) {
          writeOutput(this.output, {errors: [], plugins: []});
          return 0;
        }
        writeOutput(this.output, check.projectPlugins(api, {
          text: fs.readFileSync(input.rc, "utf8"),
          rcDir: path.dirname(input.rc),
          project: input.project,
          exists: (file) => fs.existsSync(file),
          directory: (file) => fs.statSync(file).isDirectory(),
          read: (file) => fs.readFileSync(file),
          downloads: input.downloads,
        }));
        return 0;
      }
    }

    // A configuration that reaches the network with the developer's
    // transport settings (TRANSPORT, as `rules-yarn-transport` read them) and
    // nothing else of theirs or the project's: Yarn's core settings, which
    // TRANSPORT all are, and no plugin, so neither a project plugin nor this
    // one's hook.
    function transportConfiguration(context, settings) {
      const configuration = Configuration.create(npath.toPortablePath(context.cwd));
      const given = {enableNetwork: true};
      for (const key of TRANSPORT) {
        if (settings !== null && typeof settings === "object" && Object.hasOwn(settings, key) && settings[key] !== null) given[key] = settings[key];
      }
      configuration.useWithSource("<the developer's network settings>", given, npath.toPortablePath(context.cwd), {overwrite: true});
      return configuration;
    }

    // The developer's settings for the checkout at `--project`, as Yarn reads
    // them there with the environment this runs in, the developer's — their
    // rc files, the project's and the home's, and their `YARN_*` variables —
    // through the published `Configuration.find`, run from a scratch
    // directory (pin.cjs, `developerYarn`). `pluginConfiguration` decides
    // which plugins this read loads: given null, none (Configuration.ts,
    // `find`); given the running Yarn's own, Yarn's bundled plugins, whose
    // settings (the npm registries and their authentication) are then read,
    // and the plugins `YARN_PLUGINS` names, and with `useRc: false` none that
    // an rc file lists, so no plugin the checkout lists runs or is
    // downloaded. Unknown settings, a project plugin's, are left unread
    // (`strict: false`). This is not all that runs: the Yarn running this
    // command was started as any `yarn` is, so it has already loaded the
    // plugins the developer's home `.yarnrc.yml` lists, and those
    // `YARN_PLUGINS` names (pin.cjs, `developerYarn`, which refuses a scratch
    // directory with any other rc file above it).
    function developerConfiguration(project, pluginConfiguration) {
      const cwd = npath.toPortablePath(path.resolve(project));
      return Configuration.find(cwd, pluginConfiguration, {strict: false, useRc: false});
    }

    // The developer's transport settings for the checkout at `--project`,
    // read with no plugin loaded.
    class TransportCommand extends BaseCommand {
      static paths = [["rules-yarn-transport"]];
      project = Option.String("--project", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        let settings;
        try {
          settings = transportSettingsOf(await developerConfiguration(this.project, null));
        } catch (e) {
          writeOutput(this.output, {errors: [e.message]});
          return 0;
        }
        writeOutput(this.output, {errors: [], settings});
        return 0;
      }
    }

    // For each of the input's `entries`, {resolution, ident, version}, the
    // tarball URL and SHA-512 integrity the registry publishes for exactly
    // that version, asked of the registry the developer's settings for the
    // checkout at `--project` name for its scope, with their authentication,
    // through Yarn's own `npmHttpUtils.get`, as Yarn asks: in a
    // configuration with Yarn's bundled plugins and none an rc file lists
    // (`developerConfiguration`). A version the registry does not publish,
    // or publishes without a tarball, is an error. One published without a
    // SHA-512 integrity is downloaded the same way and its bytes hashed, and
    // named in `hashed`.
    class NpmInfoCommand extends BaseCommand {
      static paths = [["rules-yarn-npm-info"]];
      project = Option.String("--project", {required: true});
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const {entries} = JSON.parse(fs.readFileSync(this.input, "utf8"));
        const errors = [];
        const packages = {};
        const hashed = [];
        let configuration;
        try {
          configuration = await developerConfiguration(this.project, this.context.plugins);
        } catch (e) {
          writeOutput(this.output, {errors: [`Yarn cannot read the developer's settings for the project: ${e.message}`]});
          return 0;
        }
        const metadata = new Map();
        const ask = async (entry) => {
          const ident = structUtils.parseIdent(entry.ident);
          const key = structUtils.stringifyIdent(ident);
          if (!metadata.has(key)) metadata.set(key, npmHttpUtils.get(npmHttpUtils.getIdentUrl(ident), {configuration, ident, jsonResponse: true}));
          const published = (await metadata.get(key)).versions?.[entry.version];
          const tarball = published?.dist?.tarball;
          if (typeof tarball !== "string") throw new Error(`the registry publishes no tarball for ${entry.ident}@${entry.version} (${entry.resolution})`);
          let integrity = typeof published.dist.integrity === "string" ? published.dist.integrity.split(/\s+/).find((i) => i.startsWith("sha512-")) : undefined;
          if (integrity === undefined) {
            const bytes = await npmHttpUtils.get(tarball, {configuration, ident});
            integrity = `sha512-${crypto.createHash("sha512").update(bytes).digest("base64")}`;
            hashed.push(entry.resolution);
          }
          packages[entry.resolution] = {url: tarball, integrity};
        };
        for (let i = 0; i < entries.length; i += 16) {
          const settled = await Promise.allSettled(entries.slice(i, i + 16).map(ask));
          for (const [j, result] of settled.entries()) {
            if (result.status === "rejected") errors.push(`asking the registry for ${entries[i + j].ident}@${entries[i + j].version} failed: ${result.reason.message}`);
          }
        }
        writeOutput(this.output, errors.length > 0 ? {errors} : {errors: [], packages, hashed: hashed.sort()});
        return 0;
      }
    }

    // The values of the developer's secret settings for the checkout at
    // `--project`, read as `rules-yarn-npm-info` reads its settings, with the
    // plugins `YARN_PLUGINS` names loaded, so that a plugin's own secret
    // settings count: every value whose definition is
    // `SettingsType.SECRET`, Yarn's published marking of a secret, which
    // `yarn config get` redacts by (plugin-npm declares `npmAuthToken` and
    // `npmAuthIdent` so), found by walking `configuration.settings` into
    // each MAP and SHAPE definition (`npmScopes`, `npmRegistries`), each as
    // {name, value}; an `npmAuthIdent`-like value of the form
    // `user:password`, or its base64, adds the password and the base64, padded
    // and not, in the standard and the URL-safe alphabet. The
    // pin target refuses a URL holding any of the values (`credentialsIn`),
    // and redacts them from every message (`redacted`). Written only to a
    // file only the user can read.
    class SecretsCommand extends BaseCommand {
      static paths = [["rules-yarn-secrets"]];
      project = Option.String("--project", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        let configuration;
        try {
          configuration = await developerConfiguration(this.project, this.context.plugins);
        } catch (e) {
          writeOutput(this.output, {errors: [`Yarn cannot read the developer's settings for the project: ${e.message}`]});
          return 0;
        }
        const secrets = [];
        const add = (name, value) => {
          if (typeof value !== "string" || value === "") return;
          secrets.push({name, value});
          let decoded = value;
          if (!value.includes(":")) {
            const fromBase64 = Buffer.from(value, "base64").toString("utf8");
            if (Buffer.from(fromBase64, "utf8").toString("base64url") === value.replace(/=+$/, "").replaceAll("+", "-").replaceAll("/", "_")) decoded = fromBase64;
          }
          if (decoded.includes(":")) {
            secrets.push({name: `${name} (its password)`, value: decoded.slice(decoded.indexOf(":") + 1)});
            const padded = Buffer.from(decoded).toString("base64");
            for (const written of [padded, padded.replaceAll("+", "-").replaceAll("/", "_")]) {
              for (const form of [written, written.replace(/=+$/, "")]) secrets.push({name: `${name} (base64)`, value: form});
            }
          }
        };
        const walk = (name, definition, value) => {
          if (value === null || value === undefined || definition === undefined) return;
          if (definition.isArray && Array.isArray(value)) {
            for (const [i, item] of value.entries()) walk(`${name}[${i}]`, {...definition, isArray: false}, item);
            return;
          }
          if (definition.type === SettingsType.SECRET) {
            add(name, value);
          } else if (definition.type === SettingsType.MAP && value instanceof Map) {
            for (const [key, item] of value) walk(`${name}[${JSON.stringify(key)}]`, definition.valueDefinition, item);
          } else if (definition.type === SettingsType.SHAPE && value instanceof Map) {
            for (const [key, property] of Object.entries(definition.properties ?? {})) walk(`${name}.${key}`, property, value.get(key));
          }
        };
        for (const [name, definition] of configuration.settings) walk(name, definition, configuration.get(name));
        fs.writeFileSync(this.output, JSON.stringify({version: OUTPUT_VERSION, errors: [], secrets}), {mode: 0o600});
        fs.chmodSync(this.output, 0o600);
        return 0;
      }
    }

    // Downloads each of the input's `urls` to a file in its `directory`, as
    // Yarn downloads a plugin (`httpUtils.get`), with the developer's
    // transport settings; why each URL that failed did.
    class DownloadCommand extends BaseCommand {
      static paths = [["rules-yarn-download"]];
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const input = JSON.parse(fs.readFileSync(this.input, "utf8"));
        const configuration = transportConfiguration(this.context, input.transport);
        const files = {};
        const failed = {};
        for (const [index, url] of input.urls.entries()) {
          try {
            const bytes = await httpUtils.get(url, {configuration});
            files[url] = path.join(input.directory, String(index));
            fs.writeFileSync(files[url], bytes);
          } catch (e) {
            failed[url] = e.message;
          }
        }
        writeOutput(this.output, {errors: [], files, failed});
        return 0;
      }
    }

    // Yarn's lockfile-only resolution of the project read in `read`, which
    // is where a plugin's `reduceDependency` runs, with every request made
    // meanwhile awaited, those started while others were awaited included,
    // when `pending` holds them; errors pushed to `errors`.
    async function resolveFromLockfile(read, errors, pending) {
      try {
        await read.project.resolveEverything({lockfileOnly: true, report: new ThrowReport()});
      } catch (e) {
        errors.push(`Yarn cannot resolve the project from its lockfile: ${e.message}`);
      }
      for (let settled = 0; settled < pending.length;) {
        const batch = pending.slice(settled);
        settled = pending.length;
        await Promise.allSettled(batch);
      }
    }

    // The `rulesYarnRequests` file of the project read in `read`, which must
    // say `mode`: errors pushed to `errors` otherwise.
    function requestsFileIn(read, mode, command, errors) {
      if (read.errors.length > 0) return null;
      const setting = read.configuration.get("rulesYarnRequests");
      const file = setting === null ? null : npath.fromPortablePath(setting);
      if (file === null || (requestsOf(file).record === true) !== (mode === "record")) {
        errors.push(`${command} runs only in a configuration whose \`rulesYarnRequests\` file says to ${mode}`);
        return null;
      }
      return file;
    }

    // The requests the project's plugins make while Yarn resolves the
    // project from its lockfile, recorded by the hook, in a configuration
    // whose `rulesYarnRequests` file says to record (driver.js, `record`):
    // each request that succeeded, by URL, with the SHA-256 of its bytes,
    // which are written to the file's `answers` directory, named by that
    // digest. One that failed is reported, not an error: the driver then
    // resolves again, answering only what was recorded (`rules-yarn-resolve`),
    // and that decides. Resolution failing, or a request that cannot be
    // pinned, is an error.
    class RecordCommand extends BaseCommand {
      static paths = [["rules-yarn-record"]];
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const input = JSON.parse(fs.readFileSync(this.input, "utf8"));
        const read = await readProject(this.context);
        const errors = [...read.errors];
        const file = requestsFileIn(read, "record", "rules-yarn-record", errors);
        const own = {requests: new Map(), failed: [], errors: [], pending: [], open: true, file, transport: transportConfiguration(this.context, input.transport)};
        recorder = own;
        try {
          if (errors.length === 0) await resolveFromLockfile(read, errors, own.pending);
        } finally {
          own.open = false;
          recorder = null;
        }
        errors.push(...own.errors);
        const requests = Object.fromEntries([...own.requests].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
        writeOutput(this.output, errors.length > 0 ? {errors} : {errors: [], requests, failed: own.failed});
        return 0;
      }
    }

    // Yarn's lockfile-only resolution of the project in a configuration
    // whose `rulesYarnRequests` file says to serve, as the install's plan
    // resolves it: the hook answers what the file pins and writes down what
    // it refused and what it answered, which the driver reads.
    class ResolveCommand extends BaseCommand {
      static paths = [["rules-yarn-resolve"]];
      output = Option.String("--output", {required: true});

      async execute() {
        const read = await readProject(this.context);
        const errors = [...read.errors];
        requestsFileIn(read, "serve", "rules-yarn-resolve", errors);
        if (errors.length === 0) await resolveFromLockfile(read, errors, []);
        writeOutput(this.output, {errors});
        return 0;
      }
    }

    // A request made after a recording ended, or with none running, for the
    // recording configuration's `file`: written to the file's `late` list,
    // which the driver reads once Yarn has exited and fails on, and refused.
    function late(file, url) {
      fs.appendFileSync(requestsOf(file).late, `${url}\n`);
      return new Error(`rules_yarn refused the request to ${redacted(url)}: it was made while the pin target was not recording`);
    }

    // A request made while recording, for `own`, the recording it was made
    // in: made here, through Yarn's own `httpUtils.request` with the
    // developer's transport settings, for the bytes themselves, and recorded
    // with their SHA-256.
    async function record(own, extra) {
      const url = urlOf(extra);
      if (!own.open) throw late(own.file, url);
      const why = unpinnable(extra) ?? credentialsIn(url);
      if (why !== null) {
        own.errors.push(`a request to ${redacted(url)} was made while Yarn resolved the project, and cannot be pinned: ${why}`);
        throw new Error(`rules_yarn cannot pin the request to ${redacted(url)}: ${why}`);
      }
      let response;
      try {
        response = await httpUtils.request(url, null, {configuration: own.transport});
      } catch (e) {
        own.failed.push({url, error: e.message});
        throw e;
      }
      const bytes = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body);
      const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
      // A URL that answers one recording with two different bodies has no
      // answer the install could be given.
      const before = own.requests.get(url);
      if (before !== undefined && before.sha256 !== sha256) {
        own.errors.push(`${redacted(url)} was requested more than once while Yarn resolved the project, and returned bytes with the SHA-256 ${before.sha256}, then ${sha256}; what it serves is not reproducible, so it cannot be pinned`);
        throw new Error(`rules_yarn cannot pin the request to ${redacted(url)}: it returned different bytes each time`);
      }
      fs.writeFileSync(path.join(requestsOf(own.file).answers, sha256), bytes);
      own.requests.set(url, {sha256});
      return responseOf(bytes, extra);
    }

    // What a `rulesYarnRequests` file says: {record: true, answers, late}
    // for recording, or {loopback, served, refused, used} for serving.
    function requestsOf(file) {
      if (!requestsBy.has(file)) requestsBy.set(file, JSON.parse(fs.readFileSync(file, "utf8")));
      return requestsBy.get(file);
    }

    // The error of a request the install refuses.
    function refusal(url, why) {
      const error = new Error(`rules_yarn refused the request to ${redacted(url)}: ${why}`);
      tentative.getStore()?.push(error.message);
      return error;
    }

    // A request in a serving configuration: `file` holds {loopback, served,
    // refused, used}, the loopback registry's origin or null, the file pinned
    // for each URL, and where to write the URL of a request that is refused,
    // and of one that is answered.
    async function serve(file, extra, executor) {
      const {loopback, served, refused, used} = requestsOf(file);
      const url = urlOf(extra);
      if (loopback !== null && new URL(url).origin === loopback) {
        // The loopback registry has tarballs alone, and records any other
        // request as one yarn.lock should have made needless (driver.js).
        if (tentative.getStore() && !url.includes("/-/")) throw refusal(url, "the install looks nothing up in the registry");
        return executor();
      }
      const why = unpinnable(extra);
      if (why === null && Object.hasOwn(served, url)) {
        fs.appendFileSync(used, `${url}\n`);
        return responseOf(fs.readFileSync(served[url]), extra);
      }
      if (!tentative.getStore()) fs.appendFileSync(refused, `${url}\n`);
      throw refusal(url, why ?? "the pin file records no such request");
    }

    class PlanCommand extends BaseCommand {
      static paths = [["rules-yarn-plan"]];
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const input = JSON.parse(fs.readFileSync(this.input, "utf8"));
        const read = await readProject(this.context);
        if (read.errors.length > 0) {
          writeOutput(this.output, {errors: read.errors});
          return 0;
        }
        const {configuration, project, metadata, entries} = read;
        const {errors, patches} = check.refusals(api, {configuration, project, metadata, input});
        // With another cache key for the whole lockfile, that is what to say.
        const {cacheKey} = Cache.getCacheKey(configuration);
        if (metadata.cacheKey === cacheKey) errors.push(...check.checksumErrors(entries, cacheKey));
        errors.push(...unCarriedPluginSettings(configuration, this.context.plugins, input.yarnrc));
        const whole = check.wholeReason({configuration, bundled: this.context.plugins, own: module.exports.name, input});
        let fetched = null;
        let sources = null;
        try {
          await project.resolveEverything({lockfileOnly: true, report: new ThrowReport()});
          fetched = check.tarballs(api, project);
          errors.push(...fetched.errors);
          sources = check.sources(api, project, {tarballs: fetched.tarballs, build: input.build, whole});
        } catch (e) {
          errors.push(...check.unresolvable(api, project, e));
        }
        writeOutput(this.output, errors.length > 0 ? {errors} : {errors: [], tarballs: fetched.tarballs, paths: fetched.paths, patches, whole, ...sources});
        return 0;
      }
    }

    // Reads the settings an install carries, and fills its cache, in one run of
    // Yarn. The input gives `settings`, their names, and `standIns`, the version
    // of each package Yarn is given a stand-in for (standins.js), by its locator.
    // The output gives `settings`, each as `yarn config get --json` prints it
    // (`yarn config --json` prints a map such as `packageExtensions` as `{}`),
    // and `checksums`, by locator, those of the cache files it wrote.
    class PrepareCommand extends BaseCommand {
      static paths = [["rules-yarn-prepare"]];
      input = Option.String("--input", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const input = JSON.parse(fs.readFileSync(this.input, "utf8"));
        const configuration = await Configuration.find(this.context.cwd, this.context.plugins);
        const settings = {};
        for (const key of input.settings) {
          settings[key] = String(JSON.stringify(miscUtils.convertMapsToIndexableObjects(configuration.getSpecial(key, {hideSecrets: true, getNativePaths: true}))));
        }
        const cache = await Cache.find(configuration);
        const checksums = {};
        for (const [name, version] of Object.entries(input.standIns)) {
          const locator = structUtils.parseLocator(name, true);
          const zip = standIn(configuration, locator, version);
          fs.writeFileSync(npath.fromPortablePath(cache.getLocatorPath(locator, null)), zip, {flag: "wx"});
          checksums[name] = `${cache.cacheKey}/${hashUtils.makeHash(zip)}`;
        }
        writeOutput(this.output, {settings, checksums});
        return 0;
      }
    }

    // The zip in Yarn's cache of a package of a package.json with the name and
    // version alone, made as Yarn makes one of a tarball (tgzUtils.ts,
    // `extractArchiveTo`): the same bytes for the same package at any time.
    function standIn(configuration, locator, version) {
      const zip = new ZipFS(null, {level: configuration.get("compressionLevel")});
      const times = [constants.SAFE_TIME, constants.SAFE_TIME];
      const directory = structUtils.getIdentVendorPath(locator);
      const file = ppath.join(directory, "package.json");
      zip.mkdirpSync(directory, {chmod: 0o755, utimes: times});
      zip.writeFileSync(file, JSON.stringify({name: structUtils.stringifyIdent(locator), version}), {mode: 0o644});
      zip.utimesSync(file, ...times);
      return zip.getBufferAndClose();
    }

    // The project's workspaces, discovered by Yarn in the checkout at
    // `--project`, through Yarn's published API alone: a configuration of
    // Yarn's defaults rooted at the checkout (`Configuration.create` with an
    // explicit project directory, which reads no rc file and no `YARN_*`
    // variable, so the checkout's `.yarnrc.yml` and plugins are never read;
    // a few core defaults still come from `process.env` when Yarn's modules
    // load, as in any Yarn run), and `Project.find`, which roots the project
    // there and runs Yarn's own discovery over it (each manifest's
    // `workspaces` expanded by `Workspace.setup`, nested workspaces included,
    // duplicate names refused). Of the checkout it reads the manifests, the
    // `yarn.lock` (a recorded input of the install already) and, through
    // fast-glob, the listings of the directories the patterns reach,
    // following symbolic links.
    class WorkspacesCommand extends BaseCommand {
      static paths = [["rules-yarn-workspaces"]];
      project = Option.String("--project", {required: true});
      output = Option.String("--output", {required: true});

      async execute() {
        const own = await Configuration.find(this.context.cwd, this.context.plugins);
        const projectCwd = npath.toPortablePath(path.resolve(this.project));
        let project;
        try {
          const configuration = Configuration.create(projectCwd, projectCwd, own.plugins);
          ({project} = await Project.find(configuration, projectCwd));
        } catch (e) {
          writeOutput(this.output, {errors: [`Yarn cannot read the project's workspaces: ${e.message}`]});
          return 0;
        }
        writeOutput(this.output, check.workspaces(api, project));
        return 0;
      }
    }

    class LockfileCommand extends BaseCommand {
      static paths = [["rules-yarn-lockfile"]];
      output = Option.String("--output", {required: true});

      async execute() {
        const read = await readProject(this.context);
        writeOutput(this.output, read.errors.length > 0 ? {errors: read.errors} : {errors: [], npm: check.npmEntries(api, read.project)});
        return 0;
      }
    }

    // The build Yarn would run for an installed package, decided as Yarn's
    // pnpm linker decides it when it installs the package (PnpmLinker.ts,
    // `installPackage`, in Yarn 4.18.0): its manifest as Yarn reads it
    // (`Manifest.tryFind`, which drops a script that is not a string),
    // whether it has a `binding.gyp` (`jsInstallUtils.hasBindingGyp`, given
    // the package where Yarn laid it out rather than its fetch result), the
    // project's `dependenciesMeta` for it (`Project.getDependencyMeta` of
    // its locator without its virtual part), then
    // `jsInstallUtils.extractBuildRequest`. Two inputs differ from the
    // linker's, on purpose:
    //
    // - `built` is taken as true unless the project sets it to false. The
    //   install runs Yarn with scripts disabled (`YARN_ENABLE_SCRIPTS`), so
    //   that Yarn never runs one itself, and a name in the rule's `build`
    //   stands where `dependenciesMeta.built: true` would.
    // - Its architecture check is made for each architecture the install
    //   declares (`supported_architectures`, as
    //   `Configuration.getSupportedArchitectures` resolves it), with Yarn's
    //   own `structUtils.isPackageCompatible`, rather than against the host
    //   this Yarn runs on, which `extractBuildRequest` checks
    //   (`checkManifestCompatibility`): the build runs in an action for the
    //   target, and the output must not depend on the host. So the package
    //   is given to `extractBuildRequest` without its `os`/`cpu`/`libc`
    //   conditions, and the declared architectures it is not compatible
    //   with are reported beside the request, as `incompatible`; the
    //   driver refuses a named package with any (builds.js), since the
    //   build does not select on the target among them.
    //
    // The answer is the directives (each a manifest script, by name with its
    // command, or Yarn's own shellcode), or why Yarn would skip the build,
    // in Yarn's words (the request's `explain`, collected), or none.
    // Each architecture the install declares, one per combination of its
    // systems, CPUs and libcs, as a set `structUtils.isPackageCompatible`
    // takes, with its name. A field Yarn leaves null holds any value; one
    // that is empty (`current` for libc on a host without one) holds none,
    // as Yarn reads it.
    function declaredArchitectures(configuration) {
      const set = configuration.getSupportedArchitectures();
      const options = (field) => set[field] === null ? [{value: null, name: null}]
        : set[field].length === 0 ? [{value: [], name: null}]
        : set[field].map((v) => ({value: [v], name: v}));
      const out = [];
      for (const os of options("os")) for (const cpu of options("cpu")) for (const libc of options("libc")) {
        out.push({set: {os: os.value, cpu: cpu.value, libc: libc.value}, name: [os.name ?? "any", cpu.name ?? "any", libc.name].filter((n) => n !== null).join("-")});
      }
      return out;
    }

    // The platforms of `rulesYarnPlatforms` a package is for that Yarn left out
    // for the declared architectures, which may be none of them; or null for one
    // left out for its libc alone, where the install has a libc, named or the
    // host's: Bazel has no constraint for a libc, so whether the target would
    // have used it cannot be told. Where the install has none for Linux, as
    // `current` gives on macOS, no libc's package is there. By Yarn's own test,
    // which takes the declared systems and CPUs together: `"os": ["!linux"]` is
    // left out for macOS too where both are declared.
    //
    // Only Linux has a libc. To Yarn, null meets every condition on it, so a
    // package that excludes one (`"libc": ["!musl"]`) is for no null libc: that
    // takes a libc it does not exclude.
    function leftOutFor(configuration, pkg) {
      const isFor = (os, cpu) => (os === null || os.includes("linux") ? [null, ["glibc"], ["musl"]] : [[]]).some((libc) => structUtils.isPackageCompatible(pkg, {os, cpu, libc}));
      const {os, cpu, libc} = configuration.getSupportedArchitectures();
      const hasLibc = libc === null || libc.length > 0 || (os !== null && !os.includes("linux"));
      if (hasLibc && isFor(os, cpu)) return null;
      return configuration.get("rulesYarnPlatforms").filter((platform) => {
        const [system, processor] = platform.split("-");
        return isFor([system], [processor]);
      });
    }

    async function buildOf(project, pkg, location) {
      const incompatible = declaredArchitectures(project.configuration).filter((a) => !structUtils.isPackageCompatible(pkg, a.set)).map((a) => a.name);
      const portable = npath.toPortablePath(location);
      const manifest = (await Manifest.tryFind(portable)) ?? new Manifest();
      const bindingGyp = jsInstallUtils.hasBindingGyp({packageFs: xfs, prefixPath: portable});
      const meta = project.getDependencyMeta(structUtils.isVirtualLocator(pkg) ? structUtils.devirtualizeLocator(pkg) : pkg, pkg.version);
      const request = jsInstallUtils.extractBuildRequest({...pkg, conditions: null}, {manifest, misc: {hasBindingGyp: bindingGyp}}, {...meta, built: meta.built !== false}, {configuration: project.configuration});
      if (request === null) return {bindingGyp, incompatible, directives: []};
      if (request.skipped) {
        const said = [];
        const collect = (_name, text) => said.push(String(text).replace(/\u001b\[[0-9;]*m/g, ""));
        const report = new (class extends ThrowReport {
          reportInfo(name, text) { collect(name, text); }
          reportWarning(name, text) { collect(name, text); }
        })();
        request.explain(report);
        // An assertion: every skip Yarn 4.18.0 makes explains itself.
        if (said.length === 0) throw new Error(`Yarn skips the build of ${structUtils.stringifyLocator(pkg)} without saying why`);
        return {bindingGyp, incompatible, skipped: said.join(" ")};
      }
      return {
        bindingGyp,
        incompatible,
        directives: request.directives.map((d) => {
          if (d.type === BuildDirectiveType.SCRIPT) return {type: "script", name: d.script, command: manifest.scripts.get(d.script)};
          if (d.type === BuildDirectiveType.SHELLCODE) return {type: "shellcode", command: d.script};
          // An assertion: Yarn 4.18.0 has these two directive types only.
          throw new Error(`Yarn gives ${structUtils.stringifyLocator(pkg)} a build directive of type ${d.type}, which the install does not know`);
        }),
      };
    }

    // The packages the install gave Yarn stand-ins for, each to what the
    // project's yarn.lock records as its checksum, null for none.
    function standInsOf(configuration) {
      const file = configuration.get("rulesYarnStandIns");
      return new Map(file === null ? [] : Object.entries(JSON.parse(fs.readFileSync(npath.fromPortablePath(file), "utf8"))));
    }

    // A package's file in Yarn's cache, if it has one: none for a package of
    // none of the declared platforms.
    function cachedOf(project, cache, pkg) {
      const own = structUtils.ensureDevirtualizedLocator(pkg);
      const file = npath.fromPortablePath(cache.getLocatorPath(own, project.storedChecksums.get(own.locatorHash) ?? null));
      return fs.existsSync(file) ? {cached: file} : {};
    }

    // The installed layout. The install runs the pnpm linker only
    // (driver.js), whose output this reads: a package Yarn installs is at the
    // location its linker reports, and the links giving it its dependencies
    // are in `node_modules` beside it — in the directory above the location,
    // `node_modules/.store/<slug>/node_modules` for the store location
    // `node_modules/.store/<slug>/package` — and in each workspace's own
    // `node_modules`. A package Yarn resolved but did not install, the
    // non-virtual original of a package with peer dependencies, is not in
    // `Project.accessibleLocators` and has no location.
    async function layoutOf(project, cache) {
      const configuration = project.configuration;
      const standIns = standInsOf(configuration);
      // What yarn.lock records of a package, or for one it records nothing of,
      // what Yarn worked out from its files; none for one that only some
      // platforms use. A virtual one has the package's own.
      const recordOf = (pkg) => {
        const own = structUtils.ensureDevirtualizedLocator(pkg);
        const locator = structUtils.stringifyLocator(own);
        const checksum = standIns.has(locator) ? standIns.get(locator) : project.storedChecksums.get(own.locatorHash) ?? null;
        return {checksum, conditional: project.conditionalLocators.has(own.locatorHash)};
      };
      const lockfiles = configuration.get("rulesYarnRunLockfiles");
      const verifyLinks = configuration.get("rulesYarnVerifyLinks");
      if (typeof verifyLinks !== "boolean") throw new Error(`rulesYarnVerifyLinks is ${JSON.stringify(verifyLinks)}, neither true nor false`);
      const linker = configuration.get("nodeLinker");
      if (linker !== "pnpm") throw new Error(`the install runs the pnpm linker, but Yarn ran ${linker}`);
      const report = new ThrowReport();
      const root = npath.fromPortablePath(project.cwd);
      const relative = (p) => path.relative(root, p).split(path.sep).join("/") || ".";
      const byText = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

      // Each installed package's location, from the linker that installed it.
      const accessible = [...project.accessibleLocators].map((hash) => {
        const pkg = project.storedPackages.get(hash);
        if (pkg === undefined) throw new Error(`Yarn installed a package it did not store (${hash})`);
        return [structUtils.stringifyLocator(pkg), pkg];
      }).sort(byText);
      const locations = new Map();
      const packages = [];
      for (const [locator, pkg] of accessible) {
        const owner = configuration.getLinkers().find((l) => l.supportsPackage(pkg, {project}));
        if (!owner) throw new Error(`no linker of the install's Yarn supports ${locator}`);
        const location = npath.fromPortablePath(await owner.findPackageLocation(pkg, {project, report}));
        locations.set(pkg.locatorHash, location);
        const workspace = project.tryWorkspaceByLocator(pkg) !== null;
        packages.push({
          locator,
          devirtualized: structUtils.stringifyLocator(structUtils.isVirtualLocator(pkg) ? structUtils.devirtualizeLocator(pkg) : pkg),
          location: relative(location),
          linkType: pkg.linkType,
          workspace,
          disabled: project.disabledLocators.has(pkg.locatorHash),
          ...(project.disabledLocators.has(pkg.locatorHash) ? {leftOutFor: leftOutFor(configuration, pkg)} : {}),
          bin: Object.fromEntries([...pkg.bin].sort(byText)),
          ...(pkg.linkType === LinkType.HARD && !workspace ? {ident: structUtils.stringifyIdent(pkg), version: pkg.version, ...recordOf(pkg), ...cachedOf(project, cache, pkg)} : {}),
          // A stand-in has no build to read, and none is asked for: a package
          // named for building has its files (check.js, `sources`).
          ...(pkg.linkType === LinkType.HARD && !workspace && !standIns.has(structUtils.stringifyLocator(structUtils.ensureDevirtualizedLocator(pkg))) ? {build: await buildOf(project, pkg, location)} : {}),
        });
      }
      const locationOf = (pkg) => {
        const location = locations.get(pkg.locatorHash);
        if (location === undefined) throw new Error(`${structUtils.stringifyLocator(pkg)} is a dependency Yarn did not install`);
        return location;
      };

      // The `node_modules` a workspace or a HARD package has for its
      // dependencies (a `link:` directory has none, and a workspace's peer
      // instance shares its workspace's), and, unless the check is turned
      // off, the dependency links Yarn's model of the project gives the pnpm
      // linker for it (`Project.linkEverything`): one per dependency, named
      // as the dependency is declared, to where the package it resolves to is
      // installed — a workspace's peer instance devirtualized, as the linker
      // places it — and, for a package that is not a workspace and does not
      // depend on its own name, one to itself. Those three placements (links
      // beside the store directory, the self-link, the peer instance sharing
      // its workspace's links) are the pnpm linker's conventions, read in
      // Yarn 4.18.0, not anything Yarn publishes (design.md, "The link
      // check is switchable").
      const owners = [];
      for (const [, pkg] of accessible) {
        const isWorkspace = project.tryWorkspaceByLocator(pkg) !== null;
        if (isWorkspace ? structUtils.isVirtualLocator(pkg) : pkg.linkType !== LinkType.HARD) continue;
        const location = locationOf(pkg);
        const modules = isWorkspace ? path.join(location, "node_modules") : path.join(path.dirname(location), "node_modules");
        if (!verifyLinks) {
          owners.push([relative(location), modules, null]);
          continue;
        }
        const expected = new Map();
        let self = false;
        for (const descriptor of pkg.dependencies.values()) {
          const hash = project.storedResolutions.get(descriptor.descriptorHash);
          const dependency = hash === undefined ? undefined : project.storedPackages.get(hash);
          if (dependency === undefined) throw new Error(`Yarn resolved no package for ${structUtils.stringifyDescriptor(descriptor)}, a dependency of ${structUtils.stringifyLocator(pkg)}`);
          if (descriptor.identHash === pkg.identHash) self = true;
          const placed = structUtils.isVirtualLocator(dependency) && project.tryWorkspaceByLocator(dependency) !== null ? structUtils.devirtualizeLocator(dependency) : dependency;
          expected.set(structUtils.stringifyIdent(descriptor), locationOf(placed));
        }
        if (!self && !isWorkspace) expected.set(structUtils.stringifyIdent(pkg), location);
        owners.push([relative(location), modules, expected]);
      }

      // Every link on disk, each held to the one Yarn's model gives: a link
      // missing, pointing elsewhere, or not Yarn's, is refused, so the layout
      // reports the tree Node.js resolves through only when it is Yarn's.
      // With the check off, every link on disk is reported as it is; an
      // entry that is not a link is refused either way, since the layout
      // could not carry it.
      const links = [];
      const wrong = [];
      for (const [owner, modules, expected] of owners.sort(byText)) {
        const onDisk = new Map();
        if (fs.existsSync(modules)) {
          const read = (name) => {
            const link = path.join(modules, name);
            onDisk.set(name, fs.lstatSync(link).isSymbolicLink() ? path.resolve(path.dirname(link), fs.readlinkSync(link)) : null);
          };
          // Names starting with `.` are the linker's own (`.store`, `.bin`).
          for (const name of fs.readdirSync(modules).filter((n) => !n.startsWith(".")).sort()) {
            if (!name.startsWith("@")) {
              read(name);
              continue;
            }
            for (const scoped of fs.readdirSync(path.join(modules, name)).sort()) read(`${name}/${scoped}`);
          }
        }
        if (expected === null) {
          for (const [name, have] of [...onDisk].sort(byText)) {
            const link = relative(path.join(modules, name));
            if (have === null) wrong.push(`${link} is not a link, so the layout cannot carry it`);
            else links.push({owner, name, path: link, target: relative(have)});
          }
          continue;
        }
        for (const name of [...new Set([...expected.keys(), ...onDisk.keys()])].sort()) {
          const link = relative(path.join(modules, name));
          const want = expected.get(name);
          const have = onDisk.get(name);
          if (want === undefined) {
            wrong.push(`${link} is on disk, but Yarn gives ${owner} no dependency ${name}`);
          } else if (have === undefined) {
            wrong.push(`${link} is missing, though Yarn links ${owner}'s dependency ${name} to ${relative(want)}`);
          } else if (have === null) {
            wrong.push(`${link} is not a link, though Yarn links ${owner}'s dependency ${name} to ${relative(want)}`);
          } else if (have !== want) {
            wrong.push(`${link} links to ${relative(have)}, though Yarn links ${owner}'s dependency ${name} to ${relative(want)}`);
          } else {
            links.push({owner, name, path: link, target: relative(have)});
          }
        }
      }
      if (wrong.length > 0) throw new Error(`the installed tree is not the one Yarn laid out:\n${wrong.join("\n")}`);

      return {
        architecture: nodeUtils.getArchitecture(),
        architectures: configuration.getSupportedArchitectures(),
        packages,
        links,
        workspaces: project.workspaces.map((workspace) => relative(npath.fromPortablePath(workspace.cwd))).sort(),
        ...(lockfiles === null ? {} : {reached: writeRuns(project, npath.fromPortablePath(lockfiles), accessible, standIns, (pkg) => relative(locationOf(pkg)))}),
        ...(configuration.get("rulesYarnArchives") ? {
          declared: declaredArchitectures(configuration).map((a) => a.name),
          conditional: conditionalFiles(project, cache),
          ...(await cacheGraph(project, cache, recordOf)),
        } : {}),
      };
    }

    // Writes the lockfile of each workspace's runs under `directory`, at
    // `<workspace>/yarn.lock`, and gives the workspaces each reaches.
    function writeRuns(project, directory, accessible, standIns, directoryOf) {
      // A package is installed as each of its peer instances, all at one
      // directory when it is one of the project's.
      const directories = new Map();
      for (const [, pkg] of accessible) {
        if (pkg.linkType === LinkType.SOFT) directories.set(structUtils.ensureDevirtualizedLocator(pkg).locatorHash, directoryOf(pkg));
      }
      const reached = {};
      for (const run of runsOf(project, standIns, (pkg) => directories.get(pkg.locatorHash))) {
        reached[run.directory] = run.workspaces;
        const file = path.join(directory, run.directory, "yarn.lock");
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, run.lockfile);
      }
      return reached;
    }

    // What a run of each workspace's scripts reads of the project, by the
    // workspace's directory: `workspaces`, the workspaces it reaches, itself
    // included, and `lockfile`, the lockfile of a project of those alone.
    //
    // A workspace reaches the root and each workspace whose directory holds
    // its own, since Node.js walks up through them, the workspace whose
    // `workspaces` declares it, wherever that is, without which Yarn would not
    // have it in the project, and each workspace that
    // it or its packages depend on, or whose directory holds a directory one
    // links to (`link:`); and what those reach. `directoryOf` gives the
    // directory such a package is, or undefined when Yarn installed it nowhere.
    //
    // The lockfile is Yarn's own (`Project.generateLockfile`) of the
    // resolutions reached: each descriptor a reached package declares, and
    // the one a `resolutions` entry puts in its place. So a change to another
    // workspace, or to what only others depend on, leaves its bytes as they
    // are, and Yarn resolves the reached workspaces from it as from the whole.
    //
    // It records the checksums of the project's yarn.lock, not of stand-ins.
    function* runsOf(project, standIns, directoryOf) {
      const storedChecksums = new Map(project.storedChecksums);
      for (const [hash, pkg] of project.storedPackages) {
        const checksum = standIns.get(structUtils.stringifyLocator(pkg));
        if (typeof checksum === "string") storedChecksums.set(hash, checksum);
      }
      const resolver = project.configuration.makeResolver();
      const root = npath.fromPortablePath(project.cwd);
      const relative = (p) => path.relative(root, p).split(path.sep).join("/") || ".";
      const byDirectory = new Map(project.workspaces.map((w) => [relative(npath.fromPortablePath(w.cwd)), w]));
      // The directory of each workspace to those of the ones declaring it.
      const declaring = new Map([...byDirectory.keys()].map((directory) => [directory, []]));
      for (const [directory, workspace] of byDirectory) {
        for (const cwd of workspace.workspacesCwds) declaring.get(relative(npath.fromPortablePath(cwd))).push(directory);
      }
      // The workspaces whose directories hold `directory`, or are it, nearest first.
      const holding = (directory) => {
        const found = [];
        for (let at = directory; at !== "."; at = path.posix.dirname(at)) if (byDirectory.has(at)) found.push(at);
        return [...found, "."];
      };
      // The descriptors a package declares, each with what it resolves to.
      const declaredBy = new Map();
      const declaredOf = (locator, pkg) => {
        if (declaredBy.has(locator)) return declaredBy.get(locator);
        const found = [];
        const pending = [...pkg.dependencies.values()].map(structUtils.ensureDevirtualizedDescriptor);
        while (pending.length > 0) {
          const descriptor = pending.pop();
          const resolution = project.storedResolutions.get(descriptor.descriptorHash);
          if (resolution === undefined) throw new Error(`Yarn resolved no package for ${structUtils.stringifyDescriptor(descriptor)}, a dependency of ${structUtils.stringifyLocator(pkg)}`);
          found.push([descriptor.descriptorHash, resolution]);
          // What Yarn resolves to resolve this one: the package a patch is of.
          pending.push(...Object.values(resolver.getResolutionDependencies(descriptor, {project, resolver})));
        }
        declaredBy.set(locator, found);
        return found;
      };
      const lockfileOf = lockfiles(project, storedChecksums);
      for (const directory of [...byDirectory.keys()].sort()) {
        const workspaces = new Set();
        const descriptors = new Set();
        const locators = new Set();
        const pending = [];
        const enter = (at) => {
          for (const workspace of holding(at)) {
            if (workspaces.has(workspace)) continue;
            workspaces.add(workspace);
            pending.push(byDirectory.get(workspace).anchoredLocator.locatorHash);
            declaring.get(workspace).forEach(enter);
          }
        };
        enter(directory);
        while (pending.length > 0) {
          const locator = pending.pop();
          if (locators.has(locator)) continue;
          locators.add(locator);
          const pkg = project.storedPackages.get(locator);
          if (pkg === undefined) throw new Error(`Yarn resolved no package for a locator ${directory} reaches (${locator})`);
          const workspace = project.tryWorkspaceByLocator(pkg);
          if (workspace !== null) enter(relative(npath.fromPortablePath(workspace.cwd)));
          else if (pkg.linkType === LinkType.SOFT && directoryOf(pkg) !== undefined) enter(directoryOf(pkg));
          for (const [descriptor, resolution] of declaredOf(locator, pkg)) {
            descriptors.add(descriptor);
            pending.push(resolution);
          }
        }
        // A workspace's own descriptor, which `yarn.lock` records for it.
        for (const workspace of workspaces) descriptors.add(byDirectory.get(workspace).anchoredDescriptor.descriptorHash);

        yield {directory, workspaces: [...workspaces].sort(), lockfile: lockfileOf(descriptors)};
      }
    }

    // Gives the lockfile of any of the project's descriptors, by their hashes,
    // as Yarn writes it, having Yarn write each entry once for all of them.
    //
    // `Project.generateLockfile` takes the lockfile's entries from
    // `this.storedResolutions` alone, and each one's content from the
    // project's other maps (Project.ts:1934, `for (const [descriptorHash,
    // locatorHash] of this.storedResolutions.entries())`, Yarn 4.18.0). So
    // it writes those of a project that differs in that map, and in the
    // checksums, `storedChecksums`, only. An entry is the same whichever others
    // are beside it: its key is of its own descriptors, and entries are in the
    // order of their keys, an empty line between two. Yarn documents none of
    // it; tests/install/plugin_test.js holds each lockfile to the one Yarn
    // writes in one go, and has Yarn take it unchanged (`--immutable`).
    function lockfiles(project, storedChecksums) {
      const write = (resolutions) => Object.create(project, {
        storedResolutions: {value: new Map(resolutions)},
        storedChecksums: {value: storedChecksums},
      }).generateLockfile();
      // What comes before the first entry.
      const head = write([]);
      const entries = new Map();
      const entryOf = (locator, descriptors) => {
        const id = [locator, ...descriptors].join();
        if (!entries.has(id)) {
          const text = write(descriptors.map((descriptor) => [descriptor, locator]));
          if (!text.startsWith(`${head}\n`)) throw new Error("Yarn writes a lockfile's entry in a way rules_yarn does not know");
          const entry = text.slice(head.length + 1);
          const [key] = Object.keys(parseSyml(entry));
          entries.set(id, {key, text: entry});
        }
        return entries.get(id);
      };
      return (descriptors) => {
        const byLocator = new Map();
        for (const [descriptor, locator] of project.storedResolutions) {
          if (!descriptors.has(descriptor)) continue;
          if (byLocator.has(locator)) byLocator.get(locator).push(descriptor);
          else byLocator.set(locator, [descriptor]);
        }
        const written = [...byLocator].map(([locator, own]) => entryOf(locator, own));
        written.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        return [head, ...written.map(({text}) => text)].join("\n");
      };
    }

    // The declared architectures of each package only some have, by its file in
    // the cache, so that an archive for one platform takes no other's. They are
    // those Yarn fetches for no other platform: with an `os`, `cpu` or `libc`
    // condition, and optional for each dependent (Yarn 4.18.0, Project.ts,
    // `conditionalLocators`). The package a patch was applied to is not among
    // them, being a resolution that no package installs.
    function conditionalFiles(project, cache) {
      const declared = declaredArchitectures(project.configuration);
      const files = {};
      for (const hash of project.accessibleLocators) {
        const stored = project.storedPackages.get(hash);
        const locator = structUtils.ensureDevirtualizedLocator(stored);
        if (!project.conditionalLocators.has(locator.locatorHash)) continue;
        const file = cache.getLocatorPath(locator, project.storedChecksums.get(locator.locatorHash) ?? null);
        files[path.basename(npath.fromPortablePath(file))] = declared.filter((a) => structUtils.isPackageCompatible(stored, a.set)).map((a) => a.name).sort();
      }
      return files;
    }

    // The cache files each package needs, so that an archive of some workspaces
    // takes no other's, as positions in `packages`: each its cache `file`, null
    // for one that has none, and its `dependencies`. A workspace's are those it
    // has when its development ones are left out, and `development` those it
    // has otherwise, since one of a name in both is then the development one.
    // `workspaces` gives each one's position by name. A workspace's `emptied` are
    // those it has with its manifest emptied, which every archive needs: `yarn
    // workspaces focus` empties the manifest of each workspace it is not of and
    // resolves it all the same, with what `packageExtensions` adds.
    //
    // `optional`, `optionalDevelopment` for `development` and `optionalEmptied`
    // for `emptied`, are those had as optional dependencies alone. What an archive
    // reaches by the others Yarn may take for every platform, though it did not
    // in the install (`conditionalFiles`): a development dependency hid one there,
    // or Yarn, which settles whether a package's dependencies are optional when it
    // first visits the package, came to it by another way.
    //
    // The install prepared no dependency that a development one hides, and Yarn
    // or the install may refuse such a one. That is no error of the install, but
    // of an archive that needs it. So a workspace says what was `refused` of its
    // dependencies, and of what it has with its manifest emptied
    // (`refusedEmpty`), each an `extension` when `packageExtensions` gives it and
    // the manifest does not, with its `manifest`'s path and the positions of the
    // workspaces focus keeps with it (`kept`, and `keptDevelopment` when it
    // holds development dependencies), from which the rule can tell.
    //
    // `files` gives each package that has a cache file its name and what
    // `recordOf` says of it, by its locator. Yarn keeps none for a package that
    // it takes for an optional one and that is for none of the declared
    // platforms (`disabledLocators`). An archive may need one all the same that a
    // workspace reaches by no dependency that is surely optional. A workspace's
    // is not where it has the same package by the name without the optional entry
    // too, which `manifests` may leave out. Such a one of the registry is
    // `unfetched`, and its file is made from its tarball; any other is fetched
    // here, as a patched one, whose original Yarn fetches for every platform. One
    // whose patch does not apply has no file, and `unmade` says why.
    async function cacheGraph(project, cache, recordOf) {
      const {configuration} = project;
      const files = {};
      const resolver = configuration.makeResolver();
      const report = new ThrowReport();
      // As Yarn gives them to a plugin's `reduceDependency` in an install.
      const fetchOptions = {project, cache, checksums: project.storedChecksums, report, fetcher: configuration.makeFetcher(), cacheOptions: {mirrorWriteOnly: true}};
      const resolveOptions = {project, resolver, report, fetchOptions};
      const positions = new Map();
      const packages = [];
      const pending = [];
      const position = (hash) => {
        if (!positions.has(hash)) {
          positions.set(hash, packages.length);
          packages.push(null);
          pending.push(hash);
        }
        return positions.get(hash);
      };
      // The packages a descriptor leads to: what it resolves to, and what
      // Yarn resolves to resolve it, the package a patch is of. None for one
      // yarn.lock does not record, which an archive that needs it refuses.
      const leads = (descriptor) => {
        const plain = structUtils.ensureDevirtualizedDescriptor(descriptor);
        const resolution = project.storedResolutions.get(plain.descriptorHash);
        if (resolution === undefined) return [];
        return [position(resolution), ...Object.values(resolver.getResolutionDependencies(plain, {project, resolver})).flatMap(leads)];
      };
      // The positions a package's dependencies lead to, and those of them that
      // only optional ones do, by Yarn's own test (Project.ts, Yarn 4.18.0,
      // `applyVirtualResolutionMutations`).
      const isOptional = (pkg, dependency) => pkg.dependenciesMeta.get(structUtils.stringifyIdent(dependency))?.get(null)?.optional === true;
      const summed = (edges) => {
        const required = new Set(edges.filter(({optional}) => !optional).flatMap(({to}) => to));
        const found = [...new Set(edges.flatMap(({to}) => to))];
        return {edges, positions: found, optional: found.filter((p) => !required.has(p))};
      };
      const all = (pkg) => summed([...pkg.dependencies.values()].map((d) => ({name: structUtils.stringifyIdent(d), to: leads(d), optional: isOptional(pkg, d)})));
      // What each package leads to by the dependencies not surely optional.
      const following = new Map();
      // What a workspace's package leads to with these dependencies alone in its
      // manifest, and those refused. It is made as `Project.preparePackage`
      // makes it (Project.ts, Yarn 4.18.0), but that this goes on after one that
      // is refused: with an error Yarn reports (`ReportError`), by the install,
      // whose message the error holds, a plugin's own included, or by Yarn's
      // resolvers, which throw plain errors for a range they do not take. Any
      // other error is a fault of a plugin's or of Yarn's, and the install
      // fails with it. A plugin may make a request once for many dependencies,
      // so the messages are kept for all.
      const packageExtensions = await configuration.getPackageExtensions();
      const refusals = [];
      const having = async (pkg, dependencies) => {
        const made = configuration.normalizePackage({...pkg, dependencies: configuration.normalizeDependencyMap(dependencies)}, {packageExtensions});
        const edges = [], refused = [];
        for (const [hash, dependency] of made.dependencies) {
          const refuse = (e) => refused.push({dependency: structUtils.stringifyDescriptor(dependency), extension: !dependencies.has(hash), why: stripVTControlCharacters(e.message)});
          let reduced;
          try {
            reduced = await tentative.run(refusals, () => configuration.reduceHook((hooks) => hooks.reduceDependency, dependency, project, made, dependency, {resolver, resolveOptions}));
          } catch (e) {
            if (!(e instanceof ReportError || refusals.some((message) => e.message?.includes(message)))) throw e;
            refuse(e);
            continue;
          }
          if (!structUtils.areIdentsEqual(dependency, reduced)) throw new Error(`A plugin gave ${structUtils.stringifyDescriptor(dependency)} another name, ${structUtils.stringifyDescriptor(reduced)}`);
          try {
            const bound = resolver.bindDescriptor(reduced, made, resolveOptions);
            made.dependencies.set(hash, bound);
            edges.push({name: structUtils.stringifyIdent(dependency), to: leads(bound), optional: isOptional(made, dependency)});
          } catch (e) {
            // Those of a fault in the code. Yarn throws others for a range, and
            // so does what it reads one with (`URIError`).
            if (e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError) throw e;
            refuse(e);
          }
        }
        return {...summed(edges), refused};
      };
      // `yarn workspaces focus` keeps, besides those named, each workspace that
      // the manifest of one kept asks for, though `resolutions` or a plugin
      // may have the dependency resolve to another package.
      const kept = (dependencies) => [...dependencies.values()].map((d) => project.tryWorkspaceByDescriptor(d)).filter(Boolean).map((w) => position(w.anchoredLocator.locatorHash));
      const workspaces = {};
      for (const workspace of project.workspaces) {
        const pkg = project.storedPackages.get(workspace.anchoredLocator.locatorHash);
        const own = position(pkg.locatorHash);
        workspaces[structUtils.stringifyIdent(pkg)] = own;
        const {dependencies, devDependencies} = workspace.manifest;
        const production = await having(pkg, dependencies);
        const empty = await having(pkg, new Map());
        const installed = all(pkg);
        // What it has by the names of its optional entries once those are gone.
        // `dependenciesMeta` says of some that they are optional whatever entry
        // has them, and an archive's `manifests` cannot change it.
        const {dependencies: ownDependencies, dependenciesMeta} = written.get(project).get(workspace.cwd);
        const always = (name) => dependenciesMeta[name]?.optional === true;
        const names = new Set(production.edges.filter(({optional}) => optional).map(({name}) => name));
        const others = Object.entries(ownDependencies).filter(([name]) => names.has(name)).map(([name, range]) => structUtils.makeDescriptor(structUtils.parseIdent(name), range));
        const without = new Set((others.length === 0 ? empty : await having(pkg, new Map(others.map((d) => [d.identHash, d])))).positions);
        const developed = new Set([...devDependencies.values()].map((d) => structUtils.stringifyIdent(d)));
        following.set(own, [
          ...[...production.edges, ...empty.edges].filter(({name, to, optional}) => !optional || (!always(name) && to.every((p) => without.has(p)))),
          ...installed.edges.filter(({name, optional}) => !optional || (!always(name) && developed.has(name))),
        ].flatMap(({to}) => to));
        const keptWith = kept(dependencies), keptDevelopment = kept(devDependencies);
        packages[own] = {
          file: null,
          manifest: path.posix.join(workspace.relativeCwd, "package.json"),
          dependencies: [...production.positions, ...keptWith],
          development: [...installed.positions, ...keptDevelopment],
          optional: production.optional,
          optionalDevelopment: installed.optional,
          emptied: empty.positions,
          optionalEmptied: empty.optional,
          kept: keptWith,
          keptDevelopment,
          refused: production.refused,
          refusedEmpty: empty.refused,
        };
      }
      const disabled = [];
      while (pending.length > 0) {
        const hash = pending.pop();
        if (packages[positions.get(hash)] !== null) continue;
        const pkg = project.storedPackages.get(hash);
        // Yarn keeps no file for a directory (`link:`, `portal:`), nor for a
        // package of none of the declared platforms (`Project.fetchEverything`).
        const without = pkg.linkType === LinkType.SOFT || project.disabledLocators.has(hash);
        if (pkg.linkType === LinkType.HARD && project.disabledLocators.has(hash)) disabled.push(pkg);
        const file = without ? null : npath.fromPortablePath(cache.getLocatorPath(pkg, project.storedChecksums.get(hash) ?? null));
        if (file !== null && !fs.existsSync(file)) throw new Error(`${structUtils.stringifyLocator(pkg)} has no file in Yarn's cache, where rules_yarn looks for it at ${file}, so no archive could hold it`);
        if (file !== null) files[structUtils.stringifyLocator(pkg)] = {file: path.basename(file), ...recordOf(pkg)};
        const {edges, positions: dependencies, optional} = all(pkg);
        following.set(positions.get(hash), edges.filter(({optional}) => !optional).flatMap(({to}) => to));
        packages[positions.get(hash)] = {file: file && path.basename(file), dependencies, ...(optional.length > 0 ? {optional} : {})};
      }
      // A set gives what is added to it as it is gone through.
      const needed = new Set(Object.values(workspaces));
      for (const from of needed) for (const to of following.get(from)) needed.add(to);
      for (const pkg of disabled) {
        const at = positions.get(pkg.locatorHash);
        if (!needed.has(at)) continue;
        const unfetched = pkg.reference.startsWith("npm:");
        if (!unfetched) {
          try {
            // Without `mockedPackages`, by which Yarn's own fetch step leaves it out.
            (await fetchOptions.fetcher.fetch(pkg, {...fetchOptions, cacheOptions: {unstablePackages: project.conditionalLocators}})).releaseFs?.();
          } catch (e) {
            // A patch that does not apply. No tree needs the package, so that
            // is an error of an archive that does, which says why, and not of
            // the install. Any other error is the install's.
            if (!patchDoesNotApply(pkg, e)) throw e;
            packages[at].unmade = {locator: structUtils.stringifyLocator(pkg), why: stripVTControlCharacters(e.message).replace(/\s+/g, " ").trim()};
            continue;
          }
        }
        packages[at].file = path.basename(npath.fromPortablePath(cache.getLocatorPath(pkg, project.storedChecksums.get(pkg.locatorHash) ?? null)));
        files[structUtils.stringifyLocator(pkg)] = {file: packages[at].file, ...recordOf(pkg), ...(unfetched ? {unfetched} : {})};
      }
      return {graph: {packages, workspaces}, files};
    }

    // Whether an error of the fetch of a patched package says that its patch does
    // not apply. For a hunk that does not match, Yarn reports PATCH_HUNK_FAILED.
    // For a file the package does not have, it passes on its file system's error,
    // with `code: "ENOENT"` and a message that names the file in the package's
    // directory in the archive it patches, at the root, and no `path`
    // (PatchFetcher.ts, `patchPackage`, Yarn 4.18.0).
    function patchDoesNotApply(pkg, e) {
      if (e instanceof ReportError) return e.reportCode === MessageName.PATCH_HUNK_FAILED;
      return e?.code === "ENOENT" && String(e.message).includes(` '/${structUtils.getIdentVendorPath(pkg)}/`);
    }

    // Refuses a resolution yarn.lock, the text at `file`, does not record.
    // `yarn workspaces focus` has no `--immutable`: it takes a dependency the
    // lockfile leaves out without a word when it needs no network for it, as
    // for `portal:` and `link:`.
    function heldToLockfile(project, file) {
      const locked = new Map();
      for (const [key, entry] of Object.entries(parseSyml(fs.readFileSync(file, "utf8")))) {
        for (const descriptor of key.split(/ *, */)) locked.set(descriptor, entry.resolution);
      }
      const added = [];
      for (const [hash, locatorHash] of project.storedResolutions) {
        const descriptor = project.storedDescriptors.get(hash);
        const locator = project.storedPackages.get(locatorHash);
        if (descriptor === undefined || locator === undefined || structUtils.isVirtualDescriptor(descriptor)) continue;
        // A workspace is what the manifests given say it is.
        if (project.tryWorkspaceByLocator(locator) !== null) continue;
        const name = structUtils.stringifyDescriptor(descriptor);
        const resolution = structUtils.stringifyLocator(locator);
        if (locked.get(name) !== resolution) added.push(`${name} resolves to ${resolution}, but yarn.lock ${locked.has(name) ? `has ${locked.get(name)}` : "does not record it"}`);
      }
      if (added.length > 0) throw new Error(`rules_yarn holds the archive to yarn.lock:\n${added.sort().join("\n")}`);
    }

    return {
      configuration: {
        rulesYarnLayoutPath: {
          description: "Where rules_yarn's afterAllInstalled hook writes the installed layout, as JSON; unset, nothing is written",
          type: SettingsType.ABSOLUTE_PATH,
          default: null,
        },
        rulesYarnLockfile: {
          description: "The yarn.lock rules_yarn's afterAllInstalled hook holds every resolution to; unset, nothing is held",
          type: SettingsType.ABSOLUTE_PATH,
          default: null,
        },
        rulesYarnRequests: {
          description: "A file saying how rules_yarn's wrapNetworkRequest hook handles the requests of a configuration that loads the project's plugins: recorded, for the pin target, or answered from the file pinned for each URL, passed on to the loopback registry, or refused, each answer and refusal written down; unset, where no project plugin is loaded, the hook passes every request on",
          type: SettingsType.ABSOLUTE_PATH,
          default: null,
        },
        rulesYarnArchives: {
          description: "Whether rules_yarn's afterAllInstalled hook also reports the declared architectures, those each conditional package's cache file is for, and the cache files each workspace's dependencies need, which yarn_production_archive reads",
          type: SettingsType.BOOLEAN,
          default: false,
        },
        rulesYarnPlatforms: {
          description: "Platforms, each `<os>-<cpu>` by Node.js's names, of which rules_yarn's afterAllInstalled hook reports those that each package Yarn left out is for",
          type: SettingsType.STRING,
          isArray: true,
          default: [],
        },
        rulesYarnRunLockfiles: {
          description: "Where rules_yarn's afterAllInstalled hook writes the lockfile of each workspace's package-script runs, at `<workspace>/yarn.lock`, reporting the workspaces each reaches; unset, neither is made",
          type: SettingsType.ABSOLUTE_PATH,
          default: null,
        },
        rulesYarnStandIns: {
          description: "A file naming the packages the install gave Yarn stand-ins for, each to the checksum the project's yarn.lock records, or null, which rules_yarn's afterAllInstalled hook reports in place of the stand-in's; unset, there are none",
          type: SettingsType.ABSOLUTE_PATH,
          default: null,
        },
        rulesYarnVerifyLinks: {
          description: "Whether rules_yarn's afterAllInstalled hook holds every dependency link on disk to the link Yarn's model of the project gives it, refusing a tree that differs",
          type: SettingsType.BOOLEAN,
          default: true,
        },
      },
      hooks: {
        // Around every request made through `httpUtils` with a
        // configuration that loaded this plugin, after any per-request
        // wrapper: recorded, in a recording configuration while
        // `rules-yarn-record` runs, or served. A configuration without
        // `rulesYarnRequests` loads no project plugin.
        async wrapNetworkRequest(executor, extra) {
          const setting = extra.configuration.get("rulesYarnRequests");
          if (setting === null) return executor;
          const file = npath.fromPortablePath(setting);
          if (requestsOf(file).record === true) {
            const own = recorder;
            return () => {
              if (own === null || !own.open) throw late(file, urlOf(extra));
              const made = record(own, extra);
              own.pending.push(made);
              return made;
            };
          }
          return () => serve(file, extra, executor);
        },
        // Runs before Yarn writes each manifest back, which takes a dependency
        // that is an optional one too out of `dependencies` (Manifest.ts,
        // `exportTo`, Yarn 4.18.0).
        async validateProject(project) {
          written.set(project, new Map(project.workspaces.map(({cwd, manifest}) => [cwd, {dependencies: manifest.raw.dependencies ?? {}, dependenciesMeta: manifest.raw.dependenciesMeta ?? {}}])));
        },
        // Runs after the linkers, with the project as installed; Yarn does not
        // run it when the install fails.
        async afterAllInstalled(project, options) {
          const lockfile = project.configuration.get("rulesYarnLockfile");
          if (lockfile !== null) heldToLockfile(project, npath.fromPortablePath(lockfile));
          const file = project.configuration.get("rulesYarnLayoutPath");
          if (file === null) return;
          // Only an install that links reports a layout: the default mode,
          // and `skip-build`, which links without running builds. Any other
          // mode (`update-lockfile` writes the lockfile and links nothing) is
          // refused, so no unlinked tree is reported.
          const mode = options && options.mode;
          if (mode !== undefined && mode !== null && mode !== InstallMode.SkipBuild) {
            throw new Error(`rules_yarn's layout is taken only from an install that links, not one in mode ${mode}`);
          }
          writeOutput(npath.fromPortablePath(file), await layoutOf(project, options.cache));
        },
      },
      commands: [WorkspacesCommand, PlanCommand, PrepareCommand, LockfileCommand, PluginsCommand, RecordCommand, ResolveCommand, TransportCommand, NpmInfoCommand, SecretsCommand, DownloadCommand],
    };
  },
};
