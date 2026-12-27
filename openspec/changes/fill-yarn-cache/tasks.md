## 1. Tests first

- [x] 1.1 `driver_test`: a cache filled before Yarn installs, a damaged stand-in, a missing one, a wrong tarball, and a changed `yarn.lock`. All but the wrong tarball, which Yarn refuses already, seen to fail before the code.
- [x] 1.2 `standins_test`: which changes of `yarn.lock` are told. Seen to fail: `lockfileChange is not a function`.
- [x] 1.3 `plugin_test`: the settings as Yarn reports them, `packageExtensions` included; the stand-ins' names and checksums; each lockfile as Yarn writes it, and no entry written twice.

## 2. Code

- [x] 2.1 `rules-yarn-prepare` reads the settings and fills the cache.
- [x] 2.2 The install runs without `--check-cache`, and compares `yarn.lock`.
- [x] 2.3 An entry of the run lockfiles is written once.

## 3. Documentation

- [x] 3.1 The README's account of the stand-ins.

## 4. Before commit

- [x] 4.1 The four roots, the integration tests and pre-commit pass, and the wiki is regenerated.
