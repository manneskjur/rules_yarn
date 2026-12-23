## Why

A project limits how much Yarn does at once with `pnpmInstallConcurrency` and `taskPoolConcurrency` in its `.yarnrc.yml`, which a host with little memory needs: by default Yarn starts a worker for each processor. An install did not carry them over, so Yarn ran with its defaults. When the host then killed Yarn, the install reported what Yarn had printed, which says nothing of why it stopped.

## What Changes

- An install carries `pnpmInstallConcurrency` and `taskPoolConcurrency` over from the project's `.yarnrc.yml`, as it does the four settings it already carries.
- Wherever an install, the pin target or an archive runs Yarn, a Yarn that a signal ended is reported with the signal. A package script's run already did so.

## Impact

`yarn/private/install/yarnrc.js`, `driver.js`, `pin.cjs`, `offline_production.js` and `repository.bzl`, their tests, README. Neither setting changes what is installed, so neither is given to the actions that run Yarn on what was installed: a change to one runs the install again, which reads `.yarnrc.yml` whole, and nothing that comes out the same. A limit set from an environment variable is left at Yarn's default, and the fetch prints that and why; a setting that shapes the install is refused, but this one changes no result, and a project may need the variable elsewhere. Each carried setting is read back from Yarn, twice when the install is given a `.yarnrc.yml`, so such an install runs four more `yarn config get`, and one without, two.
