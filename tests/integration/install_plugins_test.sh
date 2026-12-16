#!/usr/bin/env bash
# yarn.install and the project's own Yarn plugins, with the real Backstage
# Yarn plugin: off by default and refused naming the attribute; loaded from
# the project when `local_plugins` is on, and from a pinned download when
# `external_plugins` is on; the request it makes for a Backstage release
# manifest pinned by the pin target and answered from Bazel's download, an
# unpinned one refused, during resolution or after it; a changed manifest or
# checksum refetched or refused.
#
# The plugin is the bundle `yarn plugin import
# https://versions.backstage.io/v1/tags/main/yarn-plugin` wrote with Yarn
# 4.18.0 on 2026-12-16 (fixtures/backstage_yarn_plugin.cjs; the checksum below
# is the one that import recorded), and the manifest is
# https://versions.backstage.io/v1/releases/1.58.0/manifest.json as served
# then (fixtures/backstage_manifest_1.58.0.json). Nothing here reaches either
# host: the fixture registry serves the manifest and the plugin, and the
# Backstage package the manifest names is the registry's stand-in.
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
# What the plugin requests when nothing in its environment redirects it.
MANIFEST_URL=https://versions.backstage.io/v1/releases/1.58.0/manifest.json

# The registry serves the manifest under /static, where the plugin is pointed
# by BACKSTAGE_VERSIONS_BASE_URL in the developer's commands (lock and pin)
# only: the install runs it with no environment of the developer's.
versions="http://127.0.0.1:$port/static"
manifest="$work/registry/static/v1/releases/1.58.0/manifest.json"
mkdir -p "$(dirname "$manifest")" && cp "$fixtures/backstage_manifest_1.58.0.json" "$manifest" || die "serving the manifest failed"

# The developer's Bazel: as b, with the plugin pointed at the registry.
bd() {
  (cd "$ws" && env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/tmp" BACKSTAGE_VERSIONS_BASE_URL="$versions" \
    "$bazel" --nosystem_rc --nohome_rc --output_user_root="$work/obase" --max_idle_secs=60 "$@")
}
dev_lock() { last_log="$work/lock.log"; bd run //:yarn -- install --mode=update-lockfile >"$last_log" 2>&1; }
dev_pin() { last_log="$work/pin.log"; bd run @npm//:pin >"$last_log" 2>&1; }
# The pinned requests' URLs and digests, one per line.
requests() { "$node" -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); for (const [u, v] of Object.entries(p.requests || {})) console.log(u, v.sha256)' "$ws/pins.json"; }
sha256() { "$node" -e 'console.log(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$1"; }
# The pin the developer's commands give records the registry's URL for the
# manifest; this moves it to the URL the install requests, as a pin taken
# against versions.backstage.io itself would record it.
repoint() { edit "$ws/pins.json" "(s) => { const p = JSON.parse(s); p.requests = Object.fromEntries(Object.entries(p.requests).map(([u, v]) => [u.replace(/^http:\\/\\/127\\.0\\.0\\.1:[0-9]+\\/static/, 'https://versions.backstage.io'), v])); return JSON.stringify(p, null, 2) + '\\n'; }"; }
# What Bazel fetches comes from --distdir, by basename and the pinned digest,
# and Bazel may download nothing: the manifest at versions.backstage.io's
# URL, the Backstage package's tarball and, later, the plugin.
distdir="$work/distdir"
mkdir -p "$distdir" && cp "$manifest" "$distdir/manifest.json" \
  && "$node" -e 'fetch(process.argv[1]).then(async (r) => { if (!r.ok) process.exit(1); require("fs").writeFileSync(process.argv[2], Buffer.from(await r.arrayBuffer())); })' \
    "http://127.0.0.1:$port/@backstage/errors/-/errors-1.4.1.tgz" "$distdir/errors-1.4.1.tgz" || die "making the distdir failed"
offline_build() { last_log="$work/build.log"; b build @npm//:node_modules --distdir="$distdir" --repository_disable_download >"$last_log" 2>&1; }
attribute() {
  edit "$ws/MODULE.bazel" "(s) => s.replace(/$1 = (True|False),/, '$1 = $2,')"
  grep -qF "$1 = $2," "$ws/MODULE.bazel" || die "setting $1 to $2 failed"
}
plugin_entry() { printf 'plugins:\n  - checksum: %s\n    path: %s\n    spec: "%s"\n' "$1" "$PLUGIN_PATH" "$2"; }
installed() { cat "$(store @backstage-errors)/index.js" 2>/dev/null; }
static_requests() { grep -c ' /static/' "$work/registry/requests"; }

# The project: the plugin committed as `yarn plugin import` left it, a
# workspace depending on a Backstage package through `backstage:^`, and
# backstage.json, which the plugin reads.
mkdir -p "$ws/$(dirname "$PLUGIN_PATH")" "$ws/packages/app" || die "creating the project failed"
cp "$fixtures/backstage_yarn_plugin.cjs" "$ws/$PLUGIN_PATH" || die "committing the plugin failed"
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")"
printf '{\n  "version": "1.58.0"\n}\n' >"$ws/backstage.json"
printf '{\n  "name": "scenario",\n  "private": true,\n  "packageManager": "yarn@4.18.0",\n  "workspaces": ["packages/*"]\n}\n' >"$ws/package.json"
printf '{"name": "app", "version": "1.0.0", "dependencies": {"@backstage/errors": "backstage:^"}}\n' >"$ws/packages/app/package.json"
printf 'exports_files(["backstage.json"])\n' >>"$ws/BUILD.bazel"
edit "$ws/MODULE.bazel" "(s) => s.replace('    yarnrc = \"//:.yarnrc.yml\",\n', '    yarnrc = \"//:.yarnrc.yml\",\n    plugin_inputs = [\"//:backstage.json\"],\n    local_plugins = False,\n    external_plugins = False,\n')"
grep -qF 'plugin_inputs = ["//:backstage.json"]' "$ws/MODULE.bazel" || die "declaring the plugin's input failed"

dev_lock && grep -qF '"@backstage/errors@backstage:^::backstage=1.58.0&npm=1.4.1' "$ws/yarn.lock" || fail_with "$last_log" "locking the project through the plugin failed"

echo "# pinning"

dev_pin && [ "$(requests)" = "http://127.0.0.1:$port/static/v1/releases/1.58.0/manifest.json $(sha256 "$manifest")" ]
status=$?
[ "$status" -eq 0 ] || { cat "$last_log"; requests; } | sed 's/^/    /'
record "$status" "The pin target records the manifest the plugin requests while Yarn resolves the project, by URL and the SHA-256 of its bytes"

echo "# local plugins"

! build && log_has "loads the Yarn plugin $PLUGIN_PATH from a file in the project, which the install loads only with \`local_plugins = True\`"
record $? "local_plugins off (the default): the install refuses, naming the attribute"

attribute local_plugins True
! build && log_has "requested $MANIFEST_URL" && log_has "which the pin file records no answer for" && log_has "bazel run @npm//:pin"
record $? "A request the pin file does not record — the plugin's own URL, which the developer's environment had redirected — is refused, naming the pin target"

repoint
before=$(static_requests)
offline_build && [ "$(installed)" = "module.exports = 'backstage errors 1.4.1';" ] && [ "$(static_requests)" = "$before" ]
record $? "local_plugins on: the immutable install succeeds offline, the plugin resolving backstage:^ from the pinned manifest, which Bazel took from --distdir"

echo "# a request after resolution"

# A second local plugin, which requests a URL only once Yarn has installed and
# goes on when it is refused: the plan, which only resolves, never sees the
# request, and the install refuses it itself.
after=.yarn/plugins/after-install.cjs
cp "$fixtures/after_install_request_plugin.cjs" "$ws/$after" && printf 'https://data.example/after-install\n' >"$ws/$after.urls" \
  && printf 'exports_files(["%s.urls"])\n' "$after" >>"$ws/BUILD.bazel" || die "adding the after-install plugin failed"
edit "$ws/MODULE.bazel" "(s) => s.replace('plugin_inputs = [\"//:backstage.json\"]', 'plugin_inputs = [\"//:backstage.json\", \"//:$after.urls\"]')"
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")
  - path: $after"
# The MODULE.bazel edit has rules_nodejs's extension download again, so the
# build keeps the distdir but may download.
last_log="$work/build.log"
! b build @npm//:node_modules --distdir="$distdir" >"$last_log" 2>&1 && log_has "requested https://data.example/after-install, which the pin file records no answer for, and the install refused it"
status=$?
[ "$status" -eq 0 ] || sed 's/^/    /' "$last_log"
record "$status" "A request a plugin makes after Yarn resolves, and goes on from when it is refused: the install refuses it, naming the pin target"
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")"
edit "$ws/MODULE.bazel" "(s) => s.replace(', \"//:$after.urls\"', '')"
rm "$ws/$after" "$ws/$after.urls"

echo "# a changed manifest or checksum"

printf '\n' >>"$manifest"
dev_pin && repoint && ! offline_build && log_has "versions.backstage.io_v1_releases_1.58.0_manifest.json" && log_has "download is disabled"
record $? "A changed manifest: the pin records its new digest, and Bazel refuses the old bytes for it"
cp "$manifest" "$distdir/manifest.json"
t0=$(layout_time)
offline_build && [ "$(layout_time)" != "$t0" ] && [ "$(installed)" = "module.exports = 'backstage errors 1.4.1';" ]
record $? "... and with the new bytes at hand, the install fetches again and succeeds"

yarnrc "$(plugin_entry "${CHECKSUM%?}0" "$IMPORTED_SPEC")"
! offline_build && log_has "does not have the checksum .yarnrc.yml records for it"
record $? "A local plugin whose recorded checksum changed: the install refuses"
yarnrc "$(plugin_entry "$CHECKSUM" "$IMPORTED_SPEC")"

echo "# external plugins"

# The plugin no longer committed: Yarn would download it from its spec,
# here the registry.
served_plugin="$work/registry/static/plugin-backstage.cjs"
cp "$fixtures/backstage_yarn_plugin.cjs" "$served_plugin" && cp "$served_plugin" "$distdir/" || die "serving the plugin failed"
spec="http://127.0.0.1:$port/static/plugin-backstage.cjs"
rm "$ws/$PLUGIN_PATH"
yarnrc "$(plugin_entry "$CHECKSUM" "$spec")"
attribute local_plugins False
! build && log_has "which is not in the project and Yarn would download from $spec; the install loads it only with \`external_plugins = True\`"
record $? "external_plugins off (the default): the install refuses, naming the attribute"

attribute external_plugins True
! build && log_has "the pin file pins no download of the Yarn plugin $PLUGIN_PATH from $spec; run \`bazel run @npm//:pin\`"
record $? "external_plugins on, unpinned: the install refuses, naming the pin target"

# Yarn, run by the pin target in the checkout, downloads the plugin there as
# it does for any command, so the checkout then holds the download.
dev_pin && "$node" -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.exit(p.plugins?.[process.argv[2]]?.sha256 === process.argv[3] ? 0 : 1)' "$ws/pins.json" "$spec" "$(sha256 "$served_plugin")" \
  && cmp -s "$ws/$PLUGIN_PATH" "$served_plugin" && repoint && offline_build && [ "$(installed)" = "module.exports = 'backstage errors 1.4.1';" ]
record $? "external_plugins on, pinned: the pin target pins the plugin's download by SHA-256, and the download Yarn left in the checkout loads as that plugin, local_plugins off"

rm "$ws/$PLUGIN_PATH"
t0=$(layout_time)
offline_build && [ "$(installed)" = "module.exports = 'backstage errors 1.4.1';" ] && [ ! -e "$ws/$PLUGIN_PATH" ] && [ "$(layout_time)" != "$t0" ]
record $? "... and in a checkout without it, which fetches again, the install loads it from Bazel's repository cache, offline"

yarnrc "$(plugin_entry "${CHECKSUM%?}0" "$spec")"
! offline_build && log_has "pinned from $spec does not have the checksum .yarnrc.yml records for it"
record $? "An external plugin whose recorded checksum changed: the install refuses"

# An entry without a checksum, installed as an external plugin; then a file
# at its path that is not what its URL serves, and nothing else changed: a
# plugin of its own, which only local_plugins loads.
printf 'plugins:\n  - path: %s\n    spec: "%s"\n' "$PLUGIN_PATH" "$spec" >"$work/entry" && yarnrc "$(cat "$work/entry")"
offline_build || fail_with "$last_log" "installing the external plugin without a checksum failed"
{ cat "$served_plugin"; printf '// changed\n'; } >"$ws/$PLUGIN_PATH"
! offline_build && log_has "only with \`local_plugins = True\`, or with \`external_plugins = True\` when the file is the download the pin file pins for $spec"
record $? "A file appearing in the checkout that is not the pinned download: the install fetches again, and refuses it unless local_plugins is on"
rm "$ws/$PLUGIN_PATH"
yarnrc "$(plugin_entry "$CHECKSUM" "$spec")"

consumer_finish
