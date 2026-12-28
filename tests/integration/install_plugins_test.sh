#!/usr/bin/env bash
# yarn.install and the project's own Yarn plugins, with a published
# third-party plugin (Backstage's), as it was published: off by default and
# refused naming the attribute; loaded from the project when `local_plugins`
# is on, and from a pinned download when `external_plugins` is on; the request
# it makes for a release manifest pinned by the pin target as the install
# makes it, whatever the developer's environment says, and answered from
# Bazel's download; an unpinned request refused, during resolution, after it,
# in a production focus and in the hoisted run; a changed manifest or checksum
# refetched or refused; a pinned download fetched only when the install uses
# it; one Bazel cannot fetch by its pinned digest, stale or unreachable,
# failing the fetch naming the URL, the digest and the pin target, which, in a
# repository of its own, still builds and repairs it, nothing kept so that the
# next build tries again; the pin target holding to the trust gate and writing
# nothing to the checkout; `plugin_inputs` that are not source files of the
# project refused.
#
# The plugin is the bundle `yarn plugin import
# https://versions.backstage.io/v1/tags/main/yarn-plugin` wrote with Yarn
# 4.18.0 on 2026-12-16 (fixtures/third_party_plugin.cjs; the checksum below
# is the one that import recorded), and the manifest is
# https://versions.backstage.io/v1/releases/1.58.0/manifest.json as served
# then (fixtures/third_party_plugin_manifest.json). Nothing here reaches either
# host: the fixture registry is the developer's HTTPS proxy, which terminates
# TLS with a certificate made here, which the developer's Yarn is given as
# its certificate authority, and serves both URLs; Bazel's downloader, in
# every Bazel command here, the pin target's included, takes their files
# from a distdir, and otherwise from the registry, its URLs for both hosts
# rewritten to the registry's plain-HTTP copy of them. The package
# the manifest names is the registry's stand-in.
#
# Usage: install_plugins_test.sh <rlocation of the Bazel binary> <of Node.js>
#          <of install_consumer/MODULE.bazel>

# --- begin runfiles.bash initialization v3 ---
# Copy-pasted from the Bazel Bash runfiles library v3.
set -uo pipefail; set +e; f=bazel_tools/tools/bash/runfiles/runfiles.bash
# shellcheck disable=SC1090
source "${RUNFILES_DIR:-/dev/null}/$f" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "${RUNFILES_MANIFEST_FILE:-/dev/null}" | cut -f2- -d' ')" 2>/dev/null || \
  source "$0.runfiles/$f" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "$0.runfiles_manifest" | cut -f2- -d' ')" 2>/dev/null || \
  source "$(grep -sm1 "^$f " "$0.exe.runfiles_manifest" | cut -f2- -d' ')" 2>/dev/null || \
  { echo>&2 "ERROR: cannot find $f"; exit 1; }; f=; set -e
# --- end runfiles.bash initialization v3 ---

# shellcheck disable=SC1090
source "$(rlocation _main/tests/integration/consumer.sh)" || { echo >&2 "cannot find consumer.sh"; exit 2; }
consumer_setup "$@"

CHECKSUM=8d74971d2acb69c9656e20d348a60166001a777da2b6ff2939a8c803cc099913b82bf9bd9023312db3b8de73bbcb4d06badce581a82c54632d555db81d7b8a18
PLUGIN_PATH=.yarn/plugins/@yarnpkg/plugin-backstage.cjs
IMPORTED_SPEC=https://versions.backstage.io/v1/tags/main/yarn-plugin
MANIFEST_URL=https://versions.backstage.io/v1/releases/1.58.0/manifest.json

# versions.backstage.io, as the registry serves it through its TLS-terminating
# proxy (fixture_registry.js): the manifest, and the plugin at its spec.
command -v openssl >/dev/null || die "openssl, which makes the proxy's certificate, is not on PATH"
tls="$work/registry/tls"
plugin_host="$work/registry/hosts/versions.backstage.io"
manifest="$plugin_host/v1/releases/1.58.0/manifest.json"
served_spec="$plugin_host/v1/tags/main/yarn-plugin"
mkdir -p "$tls" "$(dirname "$manifest")" "$(dirname "$served_spec")" || die "creating the served hosts failed"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=rules_yarn test proxy" \
  -addext "subjectAltName=DNS:versions.backstage.io,DNS:raw.githubusercontent.com" \
  -keyout "$tls/key.pem" -out "$tls/cert.pem" >"$work/openssl.log" 2>&1 || fail_with "$work/openssl.log" "making the proxy's certificate failed"
cp "$fixtures/third_party_plugin_manifest.json" "$manifest" && cp "$fixtures/third_party_plugin.cjs" "$served_spec" || die "serving the manifest and the plugin failed"

# The developer's Yarn reaches HTTPS hosts through the registry, trusting its
# certificate: settings of the developer's own, in their home, which the pin
# target lends its requests and the install never reads.
printf 'httpsProxy: "http://127.0.0.1:%s"\nhttpsCaFilePath: "%s"\n' "$port" "$tls/cert.pem" >>"$work/home/.yarnrc.yml" || die "configuring the developer's proxy failed"

# The developer's Bazel; the pin target's runs give the plugin an environment
# that would send it elsewhere, which the recording must not see.
developer() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$tmp" "$@" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" --max_idle_secs=60 "${developer_args[@]}")
}
dev_lock() { last_log="$work/lock.log"; developer_args=(run //:yarn -- install --mode=update-lockfile); developer >"$last_log" 2>&1; }
dev_pin() { last_log="$work/pin.log"; developer_args=(run @npm_pin//:pin); developer BACKSTAGE_VERSIONS_BASE_URL="http://127.0.0.1:$port/elsewhere" >"$last_log" 2>&1; }
# The pin target with both plugin attributes on, as a project trusting its
# plugins would pin, the attributes then restored: it pins every download
# and request, which the cases after switch between.
dev_pin_trusting() {
  cp "$ws/MODULE.bazel" "$work/MODULE.saved"
  attribute local_plugins True && attribute external_plugins True && dev_pin
  local status=$?
  cp "$work/MODULE.saved" "$ws/MODULE.bazel"
  return "$status"
}
# A section of the pin file, `requests` or `plugins`: each URL and digest,
# one per line.
pinned() { "$node" -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); for (const [u, v] of Object.entries(p[process.argv[2]] || {})) console.log(u, v.sha256)' "$ws/pins.json" "$1"; }
sha256() { "$node" -e 'console.log(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$1"; }
# Every file of the checkout but the pin file, with its digest.
checkout() { (cd "$ws" && find . -path ./pins.json -prune -o -path './bazel-*' -prune -o -type f -print | LC_ALL=C sort | while read -r f; do printf '%s %s\n' "$(sha256 "$f")" "$f"; done); }
# What Bazel fetches from versions.backstage.io and raw.githubusercontent.com
# comes from --distdir, by basename and the pinned digest, and otherwise from
# the registry, which serves the same files over plain HTTP under
# /static/<host>: the downloader's URLs for both hosts are rewritten there,
# so Bazel reaches neither host. offline_build rewrites them to a closed port
# of 127.0.0.1 instead, as a host that cannot be reached. Set in the
# consumer's .bazelrc, so that every command, the pin target's included, is
# held to it.
distdir="$work/distdir"
mkdir -p "$distdir" "$work/registry/static" && cp "$manifest" "$distdir/manifest.json" || die "making the distdir failed"
mkdir -p "$work/registry/hosts/raw.githubusercontent.com" \
  && ln -s "$work/registry/hosts/versions.backstage.io" "$work/registry/static/versions.backstage.io" \
  && ln -s "$work/registry/hosts/raw.githubusercontent.com" "$work/registry/static/raw.githubusercontent.com" || die "serving the hosts over plain HTTP failed"
printf 'rewrite (versions\\.backstage\\.io|raw\\.githubusercontent\\.com)/(.*) http://127.0.0.1:%s/static/$1/$2\n' "$port" >"$work/downloader.cfg"
printf 'rewrite (versions\\.backstage\\.io|raw\\.githubusercontent\\.com)/(.*) 127.0.0.1:9/$2\n' >"$work/offline.cfg"
# Every other host stays as consumer.sh has it.
sed 's/(?!/(?!versions\\.backstage\\.io|raw\\.githubusercontent\\.com|/' "$work/downloader_rule" | tee -a "$work/downloader.cfg" >>"$work/offline.cfg" || die "configuring the downloader failed"
printf 'common --distdir=%s\ncommon --downloader_config=%s\n' "$distdir" "$work/downloader.cfg" >>"$ws/.bazelrc" || die "configuring the downloader failed"
dist_build() { last_log="$work/build.log"; b build @npm//:node_modules >"$last_log" 2>&1; }
offline_build() { last_log="$work/build.log"; b build @npm//:node_modules --downloader_config="$work/offline.cfg" >"$last_log" 2>&1; }
attribute() {
  edit "$ws/MODULE.bazel" "(s) => s.replace(/$1 = (True|False),/, '$1 = $2,')"
  grep -qF "$1 = $2," "$ws/MODULE.bazel" || die "setting $1 to $2 failed"
}
plugin_entry() { printf 'plugins:\n  - checksum: %s\n    path: %s\n    spec: "%s"\n' "$1" "$PLUGIN_PATH" "$2"; }
installed() { cat "$(store @backstage-errors)/index.js" 2>/dev/null; }
INSTALLED="module.exports = 'backstage errors 1.4.1';"
# The requests the registry saw for versions.backstage.io or
# raw.githubusercontent.com, through the proxy or from Bazel's downloader,
# by count.
https_requests() { grep -c -e ' https://' -e ' /static/' "$work/registry/requests"; }
# Whether Bazel fetched the pinned download of the plugin's spec.
spec_fetched() { ls -d "$output_base"/external/*tags_main_yarn-plugin* >/dev/null 2>&1; }

# The project: the plugin committed as `yarn plugin import` left it, a
# workspace depending on a package the manifest names through `backstage:^`, and
# backstage.json, which the plugin reads.
mkdir -p "$ws/$(dirname "$PLUGIN_PATH")" "$ws/packages/app" || die "creating the project failed"
cp "$fixtures/third_party_plugin.cjs" "$ws/$PLUGIN_PATH" || die "committing the plugin failed"
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")"
printf '{\n  "version": "1.58.0"\n}\n' >"$ws/backstage.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"]\n}\n' >"$ws/package.json"
printf '{"name": "app", "version": "1.0.0", "dependencies": {"@backstage/errors": "backstage:^"}}\n' >"$ws/packages/app/package.json"
printf 'exports_files(["backstage.json"])\n\nfilegroup(\n    name = "backstage_files",\n    srcs = ["backstage.json"],\n)\n' >>"$ws/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s.replace('    yarnrc = \"//:.yarnrc.yml\",\n', '    yarnrc = \"//:.yarnrc.yml\",\n    plugin_inputs = [\"//:backstage.json\"],\n    local_plugins = False,\n    external_plugins = False,\n')"
grep -qF 'plugin_inputs = ["//:backstage.json"]' "$ws/MODULE.bazel" || die "declaring the plugin's input failed"

dev_lock && grep -qF '"@backstage/errors@backstage:^::backstage=1.58.0&npm=1.4.1' "$ws/yarn.lock" || fail_with "$last_log" "locking the project through the plugin failed"
"$node" -e 'fetch(process.argv[1]).then(async (r) => { if (!r.ok) process.exit(1); require("fs").writeFileSync(process.argv[2], Buffer.from(await r.arrayBuffer())); })' \
  "http://127.0.0.1:$port/@backstage/errors/-/errors-1.4.1.tgz" "$distdir/errors-1.4.1.tgz" || die "adding the manifest's package to the distdir failed"

echo "# pinning"

# Both off, as the attributes default: the pin target, holding to the
# install's trust gate, downloads and runs no plugin of the project.
seen=$(https_requests)
before=$(checkout)
dev_pin && [ -z "$(pinned requests)" ] && [ -z "$(pinned plugins)" ] && [ "$(https_requests)" = "$seen" ] && [ "$(checkout)" = "$before" ] \
  && grep -qF "the install loads none (\`local_plugins\` and \`external_plugins\` are off), so the pin target downloads and runs none of them" "$last_log"
status=$?
[ "$status" -eq 0 ] || { cat "$last_log"; cat "$ws/pins.json"; } | sed 's/^/    /'
record "$status" "local_plugins and external_plugins off: the pin target downloads and runs none of the project's plugins, and pins nothing for them"

attribute local_plugins True
attribute external_plugins True
before=$(checkout)
dev_pin && [ "$(pinned requests)" = "$MANIFEST_URL $(sha256 "$manifest")" ] && [ "$(pinned plugins)" = "$IMPORTED_SPEC $(sha256 "$served_spec")" ] && [ "$(checkout)" = "$before" ]
status=$?
[ "$status" -eq 0 ] || { cat "$last_log"; cat "$ws/pins.json"; } | sed 's/^/    /'
record "$status" "The pin target records the manifest request as the install makes it, whatever the developer's environment says, through the developer's proxy and certificate authority, checked by resolving again with the recorded answers and by downloading each again; pins what the plugin's spec serves; and writes nothing to the checkout but the pin file"
attribute external_plugins False
attribute local_plugins False

echo "# local plugins"

! dist_build && log_has "loads the Yarn plugin $PLUGIN_PATH from a file in the project, which the install loads only with \`local_plugins = True\`"
record $? "local_plugins off (the default): the install refuses, naming the attribute"

attribute local_plugins True
seen=$(https_requests)
dist_build && [ "$(installed)" = "$INSTALLED" ] && [ "$(https_requests)" = "$seen" ] && ! spec_fetched
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "local_plugins on: the immutable install succeeds with the pin file as the pin target wrote it, the plugin resolving backstage:^ from the pinned manifest, which Bazel took from --distdir, and nothing reaching the host; the pinned download of the plugin's spec, which nothing needs, is not fetched"

cp "$ws/pins.json" "$work/pins.saved"
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); delete p.requests; return JSON.stringify(p, null, 2) + '\\n'; }"
# The plugin's GitHub fallback, unanswered too, may be refused beside it.
! dist_build && log_has "requested $MANIFEST_URL" && log_has "which the pin file records no answer for, and the install refused" && log_has "bazel run @npm_pin//:pin"
record $? "A request the pin file does not record is refused, naming the pin target"
cp "$work/pins.saved" "$ws/pins.json"

echo "# a changed manifest or checksum"

old=$(sha256 "$manifest")
# The file of the repository a digest of the manifest has, which its name holds.
manifest_repository() { ls "$output_base"/external/*manifest.json_*"_${1:0:16}/file" 2>/dev/null; }
printf '\n' >>"$manifest"
dev_pin_trusting && [ "$(pinned requests)" = "$MANIFEST_URL $(sha256 "$manifest")" ] \
  && ! offline_build && log_has "needs $MANIFEST_URL with the SHA-256 the pin file records for it, $(sha256 "$manifest"), and Bazel could not fetch it so: it cannot be downloaded at all" && log_has "\`bazel run @npm_pin//:pin\` pins what it serves now; the next build tries again" \
  && [ -e "$(manifest_repository "$old")" ] && [ ! -e "$(manifest_repository "$(sha256 "$manifest")")" ] \
  && last_log="$work/pin-build.log" && b build @npm_pin//:pin --downloader_config="$work/offline.cfg" >"$last_log" 2>&1
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A changed manifest, the host unreachable for Bazel: the pin records its new digest; the fetch fails naming the URL, the digest and the pin target, keeping no file; and the pin target, in a repository of its own, still builds"
# An install that loads no plugin never fetches the pinned answers: it
# refuses only for the plugin it does not load.
attribute local_plugins False
! offline_build && log_has "which the install loads only with \`local_plugins = True\`" && ! log_has "needs $MANIFEST_URL"
record $? "... and with local_plugins off, the install fetches no pinned answer, and refuses only naming the attribute"
attribute local_plugins True
t0=$(layout_time)
dist_build && [ "$(layout_time)" != "$t0" ] && [ "$(installed)" = "$INSTALLED" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "... and the next build, the host reachable, fetches the new bytes and succeeds, nothing having been kept from the failure"

# A stale pin: the pin file records a digest the URL no longer serves. The
# install fails naming the URL, the digest and the pin target, and the pin
# target, in a repository of its own that depends on no pinned file, still
# builds and repairs it.
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.requests['$MANIFEST_URL'].sha256 = '0'.repeat(64); return JSON.stringify(p, null, 2) + '\\n'; }"
! dist_build && log_has "needs $MANIFEST_URL with the SHA-256 the pin file records for it, $(printf '0%.0s' $(seq 64)), and Bazel could not fetch it so" && log_has "and Bazel could not fetch it so: it now serves bytes with the SHA-256 $(sha256 "$manifest"), so the pin is stale. \`bazel run @npm_pin//:pin\` pins what it serves now" \
  && last_log="$work/pin-build.log" && b build @npm_pin//:pin >"$last_log" 2>&1 \
  && dev_pin_trusting && [ "$(pinned requests)" = "$MANIFEST_URL $(sha256 "$manifest")" ] && dist_build && [ "$(installed)" = "$INSTALLED" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A stale pin: the install fails naming the URL, the digest and the pin target, which, in a repository of its own, still builds and pins what the URL serves, after which the install succeeds"

# Required and optional answers: the manifest, which resolving again
# requested, is required, and its stale pin fails the fetch (above). An
# answer recorded but not requested again is optional: one Bazel cannot
# fetch fails nothing while nothing requests it, and a request for one is
# refused, naming the URL and how to fetch it again.
missing="http://127.0.0.1:$port/static/not-served"
cp "$ws/pins.json" "$work/pins.saved"
"$node" -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.exit(p.requests[process.argv[2]].optional === undefined ? 0 : 1)' "$ws/pins.json" "$MANIFEST_URL" \
  && edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.requests['$missing'] = {sha256: '1'.repeat(64), optional: true}; return JSON.stringify(p, null, 2) + '\\n'; }" \
  && dist_build && [ "$(installed)" = "$INSTALLED" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "The pin target pins the manifest, which resolving again requested, as required; an optional answer Bazel cannot fetch, which nothing requests, fails nothing, and the install succeeds"
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.requests['$MANIFEST_URL'] = {sha256: '0'.repeat(64), optional: true}; return JSON.stringify(p, null, 2) + '\\n'; }"
! dist_build && log_has "requested $MANIFEST_URL, whose answer the pin file records as optional" && log_has "it now serves bytes with the SHA-256 $(sha256 "$manifest"), so the pin is stale" && log_has "run \`bazel fetch --force --repo=@@" && grep "^Error in fail: " "$work/build.log" | grep -qF "run \`bazel run @npm_pin//:pin\`"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "... and a request for an optional answer Bazel could not fetch is refused, naming the URL, why, and how to fetch it again"
cp "$work/pins.saved" "$ws/pins.json"

yarnrc "$(plugin_entry "${CHECKSUM%?}0" "$IMPORTED_SPEC")"
! dist_build && log_has "does not have the checksum .yarnrc.yml records for it"
record $? "A local plugin whose recorded checksum changed: the install refuses"
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")"

echo "# a spec that moved"

# The tag the spec names moves: versions.backstage.io serves another plugin
# there, and the pin file still pins the first.
printf '// moved\n' >>"$served_spec"
touch_pins
t0=$(layout_time)
dist_build && [ "$(layout_time)" != "$t0" ] && [ "$(installed)" = "$INSTALLED" ] && ! spec_fetched
record $? "The plugin's spec serving other bytes, local_plugins on: the install, fetched again, needs no download of it, and succeeds"

attribute local_plugins False
attribute external_plugins True
! dist_build && log_has "needs $IMPORTED_SPEC with the SHA-256 the pin file records for it, $(sha256 "$fixtures/third_party_plugin.cjs"), and Bazel could not fetch it so" && log_has "\`bazel run @npm_pin//:pin\` pins what it serves now"
record $? "... with external_plugins alone, which compares the file with its spec's pinned download: the install fails naming the URL, the digest and the pin target"

# The pin target only warns when it cannot download a local plugin's spec,
# and pins none.
cp "$ws/pins.json" "$work/pins.saved"
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); delete p.plugins; return JSON.stringify(p, null, 2) + '\\n'; }"
! dist_build && log_has "the pin file pins no download of it, so run \`bazel run @npm_pin//:pin\`, which pins it when it can download it"
record $? "... with no download of the spec pinned: the install names the missing pin and the pin target"
cp "$work/pins.saved" "$ws/pins.json"

dev_pin && grep -qF "the Yarn plugin $PLUGIN_PATH in the checkout is not what $IMPORTED_SPEC serves now" "$last_log" && [ "$(pinned plugins)" = "$IMPORTED_SPEC $(sha256 "$served_spec")" ] \
  && ! dist_build && log_has "only with \`local_plugins = True\`, or with \`external_plugins = True\` when the file is the download the pin file pins for $IMPORTED_SPEC"
record $? "... pinned again: the pin target pins what the spec serves now, warning that the checkout's file is not it, and the install refuses the file unless local_plugins is on"

cp "$fixtures/third_party_plugin.cjs" "$served_spec" && dev_pin || fail_with "$last_log" "pinning the plugin's spec again failed"
attribute external_plugins False
attribute local_plugins True

echo "# requests after resolution"

# A second local plugin, which requests a URL only once Yarn has installed,
# in the run its line names, and goes on when it is refused: the plan, which
# only resolves, never sees the request, and the install refuses it itself.
after=.yarn/plugins/after-install.cjs
cp "$fixtures/after_install_request_plugin.cjs" "$ws/$after" && printf 'exports_files(["%s.urls"])\n' "$after" >>"$ws/BUILD.bazel" || die "adding the after-install plugin failed"
edit "$ws/MODULE.bazel" "(s) => s.replace('plugin_inputs = [\"//:backstage.json\"]', 'plugin_inputs = [\"//:backstage.json\", \"//:$after.urls\"]')"
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")
  - path: $after"

printf 'install https://data.example/after-install\n' >"$ws/$after.urls"
! dist_build && log_has "requested https://data.example/after-install, which the pin file records no answer for, and the install refused it"
record $? "A request a plugin makes after Yarn resolves, and goes on from when it is refused: the install refuses it, naming the pin target"

# A production closure and the hoisted layout are for named architectures.
printf 'focus https://data.example/in-focus\n' >"$ws/$after.urls"
architectures '{"os": ["linux"], "cpu": ["x64"], "libc": ["glibc"]}'
edit "$ws/MODULE.bazel" "(s) => s.replace('    local_plugins = True,\n', '    local_plugins = True,\n    production = [\"packages/app\"],\n')"
! dist_build && log_has "\`production\` entry packages/app: Yarn, or a Yarn plugin of the project, requested https://data.example/in-focus, which the pin file records no answer for"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A request a plugin makes only in a production focus: the install refuses it, naming the entry and the pin target"

printf 'hoisted https://data.example/hoisted\n' >"$ws/$after.urls"
edit "$ws/MODULE.bazel" "(s) => s.replace('    production = [\"packages/app\"],\n', '    hoisted = True,\n')"
! dist_build && log_has "\`hoisted\`: Yarn, or a Yarn plugin of the project, requested https://data.example/hoisted, which the pin file records no answer for"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A request a plugin makes only in the hoisted run: the install refuses it, naming the pin target"

# With `production_cache` the install looks at each dependency that only an
# archive would have, here one a development dependency hides.
cp "$ws/packages/app/package.json" "$work/app.saved"
printf '{"name": "app", "version": "1.0.0", "dependencies": {"@backstage/errors": "hidden:1"}, "devDependencies": {"@backstage/errors": "backstage:^"}}\n' >"$ws/packages/app/package.json"
printf 'hidden https://data.example/hidden\n' >"$ws/$after.urls"
edit "$ws/MODULE.bazel" "(s) => s.replace('    hoisted = True,\n', '    production_cache = True,\n')"
grep -qF 'production_cache = True,' "$ws/MODULE.bazel" && dist_build && [ "$(installed)" = "$INSTALLED" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A request a plugin makes only for a dependency the install does not have: refused, and the install succeeds"
: >"$ws/$after.urls"
generated="$output_base/external/$npm_repo/BUILD.bazel"
dist_build && [ "$(installed)" = "$INSTALLED" ] && grep -qF 'no version of errors: rules_yarn refused the request to ' "$generated" && ! grep -qF 127.0.0.1 "$generated"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "... and so is a lookup in the package registry, which the install serves itself, for which the plugin throws an error of its own; the generated files name no port"
cp "$work/app.saved" "$ws/packages/app/package.json"

edit "$ws/MODULE.bazel" "(s) => s.replace('    production_cache = True,\n', '').replace(', \"//:$after.urls\"', '')"
architectures '{}'
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")"
rm "$ws/$after" "$ws/$after.urls"

echo "# plugin_inputs"

edit "$ws/MODULE.bazel" "(s) => s.replace('plugin_inputs = [\"//:backstage.json\"]', 'plugin_inputs = [\"//:backstage_files\", \"@bazel_tools//tools:BUILD\"]')"
! dist_build && refused_alike "\`plugin_inputs\` names @@//:backstage_files, which is not a source file" "\`plugin_inputs\` names @@bazel_tools//tools:BUILD, which is not inside the project"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "plugin_inputs naming a filegroup, or a file outside the project: the install and the pin target refuse each alike, naming the attribute"
edit "$ws/MODULE.bazel" "(s) => s.replace('plugin_inputs = [\"//:backstage_files\", \"@bazel_tools//tools:BUILD\"]', 'plugin_inputs = [\"//:backstage.json\"]')"

echo "# external plugins"

# The plugin no longer committed: Yarn would download it from its spec,
# here the registry.
served_plugin="$work/registry/static/plugin-backstage.cjs"
mkdir -p "$(dirname "$served_plugin")" && cp "$fixtures/third_party_plugin.cjs" "$served_plugin" && cp "$served_plugin" "$distdir/" || die "serving the plugin failed"
spec="http://127.0.0.1:$port/static/plugin-backstage.cjs"
rm "$ws/$PLUGIN_PATH"
yarnrc "$(plugin_entry "$CHECKSUM" "$spec")"
attribute local_plugins False
! dist_build && log_has "which is not in the project and Yarn would download from $spec; the install loads it only with \`external_plugins = True\`"
record $? "external_plugins off (the default): the install refuses, naming the attribute"

attribute external_plugins True
! dist_build && log_has "the pin file pins no download of the Yarn plugin $PLUGIN_PATH from $spec; run \`bazel run @npm_pin//:pin\`"
record $? "external_plugins on, unpinned: the install refuses, naming the pin target"

# Every message that names the spec, in turn, for one that carries a user name,
# a password and a token: nothing the build prints may hold them. `spec` is what
# the entry of a plugin shows, and `downloadUrl` what it is downloaded from.
yarnrc "$(plugin_entry "$CHECKSUM" "http://hidden-user:hidden-password@127.0.0.1:$port/static/plugin.cjs?token=hidden-token")"
hides_spec() { ! dist_build && log_has "$1" && log_has "$PLUGIN_PATH" && log_has "http://redacted:redacted@127.0.0.1:$port/static/plugin.cjs?<redacted>" && ! log_has hidden-; }
hides_spec "the pin file pins no download of the Yarn plugin"
record $? "A credential in the spec of an external plugin that is not pinned: the install refuses the plugin, naming it, and shows no part of the credential"
attribute external_plugins False
hides_spec "which is not in the project and Yarn would download from"
record $? "... with external_plugins off"
cp "$fixtures/third_party_plugin.cjs" "$ws/$PLUGIN_PATH" || die "committing the plugin failed"
hides_spec "from a file in the project, which the install loads only with \`local_plugins = True\`, or with \`external_plugins = True\` when"
record $? "... with the plugin's file in the project"
attribute external_plugins True
hides_spec "the pin file pins no download of it, so run"
record $? "... and external_plugins on"
rm "$ws/$PLUGIN_PATH"
yarnrc "$(plugin_entry "$CHECKSUM" "$spec")"

# Yarn never runs in the checkout for the pin target, so nothing downloads
# the plugin there: the install loads it from Bazel's download of the pin.
before=$(checkout)
dev_pin && [ "$(pinned plugins)" = "$spec $(sha256 "$served_plugin")" ] && [ ! -e "$ws/$PLUGIN_PATH" ] && [ "$(checkout)" = "$before" ] && dist_build && [ "$(installed)" = "$INSTALLED" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "external_plugins on, pinned: the pin target pins the plugin's download by SHA-256 without downloading it into the checkout, and the install loads it from Bazel's repository cache, local_plugins off"

# A pin written by hand for a `spec` with a token, which the pin target refuses
# to write: the install finds the pin by the real URL. Two other tokens' pins
# with the same digest share its repository and are tried first, but one now
# serves a page to log in and the other nothing. The file is one Bazel has not downloaded yet.
cp "$ws/pins.json" "$work/pins.saved"
cp "$served_plugin" "$work/plugin.saved" && printf '// not yet downloaded\n' >>"$served_plugin" && echo 'log in' >"$work/registry/static/login" || die "changing the served plugin failed"
{ cat "$work/downloader.cfg"; printf 'rewrite 127\\.0\\.0\\.1:%s/(.*)\\?token=hidden-other 127.0.0.1:9/$1\nrewrite 127\\.0\\.0\\.1:%s/(.*)\\?token=hidden-old 127.0.0.1:%s/static/login\n' "$port" "$port" "$port"; } >"$work/one_token.cfg"
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); for (const token of ['hidden-token', 'hidden-other', 'hidden-old']) p.plugins['$spec?token=' + token] = {sha256: '$(sha256 "$served_plugin")'}; delete p.plugins['$spec']; return JSON.stringify(p, null, 2) + '\\n'; }"
yarnrc "$(printf 'plugins:\n  - path: %s\n    spec: "%s"\n' "$PLUGIN_PATH" "$spec?token=hidden-token")"
last_log="$work/build.log"
b build @npm//:node_modules --downloader_config="$work/one_token.cfg" >"$last_log" 2>&1 && log_has "Download from http://127.0.0.1:$port/static/login failed" && log_has "Download from http://127.0.0.1:9/static/plugin-backstage.cjs failed" && [ "$(installed)" = "$INSTALLED" ]
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A pin written by hand for a spec that carries a token, and for two that no longer serve the file, one serving another: the install loads the plugin from their one repository, which tries each"
# Bazel's own messages show the URL whole, which nothing here can change.
edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.plugins['$spec?token=hidden-token'].sha256 = '0'.repeat(64); return JSON.stringify(p, null, 2) + '\\n'; }"
! dist_build && log_has "needs $spec?<redacted> with the SHA-256 the pin file records for it, 0000" && ! log_has "needs $spec?token"
record $? "... and when its download fails, the install's own message shows no token"
cp "$work/pins.saved" "$ws/pins.json"
cp "$work/plugin.saved" "$served_plugin"

yarnrc "$(plugin_entry "${CHECKSUM%?}0" "$spec")"
! dist_build && log_has "pinned from $spec does not have the checksum .yarnrc.yml records for it"
record $? "An external plugin whose recorded checksum changed: the install refuses"

# An entry without a checksum, installed as an external plugin; then a file
# at its path that is not what its URL serves, and nothing else changed: a
# plugin of its own, which only local_plugins loads.
printf 'plugins:\n  - path: %s\n    spec: "%s"\n' "$PLUGIN_PATH" "$spec" >"$work/entry" && yarnrc "$(cat "$work/entry")"
dist_build || fail_with "$last_log" "installing the external plugin without a checksum failed"
{ cat "$served_plugin"; printf '// changed\n'; } >"$ws/$PLUGIN_PATH"
! dist_build && log_has "only with \`local_plugins = True\`, or with \`external_plugins = True\` when the file is the download the pin file pins for $spec"
record $? "A file appearing in the checkout that is not the pinned download: the install fetches again, and refuses it unless local_plugins is on"
rm "$ws/$PLUGIN_PATH"
yarnrc "$(plugin_entry "$CHECKSUM" "$spec")"

consumer_finish
