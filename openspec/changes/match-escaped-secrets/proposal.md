## Why

The pin file is committed, so the pin target refuses a URL that holds one of the developer's secret Yarn settings. It missed some escaped forms (manneskjur/oja#5388): a secret's `+` written `%2B`, a secret that itself holds what looks like an escape, and any escaped secret in a URL that also holds a `%` that starts no escape.

## What Changes

- A URL is compared as written, as a URL parser reads it, and after each decoding of its percent-escapes, each escape on its own. A secret is looked for as it is and decoded. `+` and a space count as the same character, since a query string writes a space as `+`.
- A URL escaped more than 16 times over is refused: it cannot be told in a bounded time what it holds.
- Messages hide a secret by the same comparison, found in the message as written, so that nothing is left of secrets that overlap.
- A URL in a message loses its whole query and fragment when a parameter's name there may name a credential. Only the parameter's value was hidden, up to the next `&`, `;` or `#`, and only after a literal `=`.
- A plugin's `spec` is checked again once the plugin's own secret settings are known.

## Impact

`yarn/private/install/plugin.cjs`, whose `credentialsIn` is the one check for package tarballs, kept pins, plugin `spec`s and plugin requests; README; tests.

- A URL that holds a secret with a space where the secret has a `+`, or the other way round, is refused too. The check fails closed.
- The base64 of an `npmAuthIdent` is looked for with and without padding, in the standard and the URL-safe alphabet; only the padded standard form was.
- What it cannot see: a secret encoded in another way than by percent-escapes, apart from that base64; one in another case or Unicode normal form; one in the host's name, which a URL parser writes in lower case or as punycode; and, in a message Yarn's process writes without knowing the secrets, part of one in a path.
- A pin file already holding such a URL: the pin target now drops that pin, and says to rotate the credential.
