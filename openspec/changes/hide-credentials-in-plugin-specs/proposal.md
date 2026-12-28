## Why

The `spec` of a plugin in `.yarnrc.yml` is the URL Yarn downloads the plugin from, and may carry a user name and password or a token. The pin target hides those in its messages. Some of the install's messages showed the `spec` as it is, so a credential could reach a build log, which more people read than read the repository. The README recorded that as an exception.

A `.yarnrc.yml` that is not YAML had the same fault, in the install and in the pin target: the parser's error quotes the lines around the fault, whatever they hold.

## What Changes

- An entry the driver gives of a plugin has two fields instead of one. `spec` is without the credential, and every message uses it. `downloadUrl` is the real URL, used to download the plugin and to compare it with the pinned URLs. The safe value has the short name, so a message written later is safe unless its author asks for the other.
- `check.js`, which decides which plugins the file lists, no longer shows an entry Yarn cannot load, but gives its number, nor a `spec` that is no http(s) URL. A credential there may be in a form redaction does not know. Its other messages show the hidden form. A path that is a URL, as in `- spec:https://…` with the space forgotten, is given as the entry's number too.
- An error about a file that is not YAML says what is wrong and at which line and column, and gives none of the file: neither the lines around the fault, nor what the parser's reason names, such as an alias, which an unquoted token that starts with `*` is taken for. These cannot be redacted instead: a token alone looks like any word, and the parser cuts the lines to a width at which a URL may have lost its start or its `@`.
- A URL whose port is not a number, with an `@` after it, is shown as its scheme alone. It is not a valid URL, and is what a password with an unescaped `/`, `?` or `#` makes.
- `pinned_file.bzl` and the name of the repository that holds a pinned file show a URL without its user name, password, query and fragment. The name is made from the shown URL and the file's SHA-256, and not from a hash of the whole URL, from which a short password could be found by trying each. So each such repository is renamed, and its file fetched once more. URLs that differ only in what is not shown, pinned with one digest, share a repository, for which Bazel tries each URL in turn, as it does mirrors of one file. Requests that differ only in an ordinary query share one too.
- The README's exception goes.

## Impact

`yarn/private/install/`: `check.js`, `plugin.cjs`, `pin.cjs`, `pinned_file.bzl`, `offline_production.bzl`, `repository.bzl` and `syml.js`; and `yarn/private/extensions.bzl`. No public attribute changes: `yarn_pinned_file`'s `url` became `urls`, and four private dictionaries of URLs and labels are now keyed by the URL. Nor does any file the pin target writes for a project.

What the approach cannot do, which the README says:

- The install does not read the developer's secret settings, so it cannot tell that part of a URL's path is a token.
- Neither the install nor the pin target can tell a user name or password with an unescaped `/`, `?` or `#`, where what is left still reads as a valid URL: a part of it is then the path, and is shown.
- A query parameter whose name does not suggest a credential is shown in a plugin's `spec`.
- The pin target refuses to write a URL that may carry a credential. If one is written into the pin file by hand, Bazel's own messages about the download show it.
