## ADDED Requirements

### Requirement: Packages of other platforms in an archive

The action of `yarn_production_archive` SHALL take, whatever its platform, the cache file the install has of each package that a workspace the archive keeps reaches by no optional dependency, whether or not a development dependency hides it from the install, and of each that `packageExtensions` so gives a workspace it does not keep. Where `manifests` replaces a manifest, the dependencies of its workspace, and those `packageExtensions` gives any, SHALL count as not optional. It SHALL NOT refuse a package for its platform as it is analysed.

#### Scenario: Hidden, and optional for all others

- GIVEN a workspace whose production dependency on a package for one platform a development dependency of the same name hides, and another workspace that has the package as an optional dependency
- WHEN a production archive of the first is built for another platform
- THEN its action takes the package's cache file, and the archive is built

#### Scenario: Hidden in a workspace kept through an optional dependency

- GIVEN a workspace that hides such a package, and another that has the first as an optional dependency
- WHEN a production archive of the other is built for another platform
- THEN its action takes the package's cache file, and the archive is built

#### Scenario: An override that leaves out the optional entry

- GIVEN a workspace that has a package for one platform as an optional and as a development dependency
- WHEN an archive of it with development dependencies, whose `manifests` leave the optional entry out, is built for another platform
- THEN its action takes the package's cache file, and the archive is built

#### Scenario: An override of a workspace the archive does not keep

- GIVEN a workspace that has such a package as an optional dependency, which `packageExtensions` gives it too
- WHEN an archive of an unrelated workspace, whose `manifests` leave the first one's optional entry out, is built for another platform
- THEN its action takes the package's cache file, and the archive is built

#### Scenario: For no declared platform

- GIVEN a hidden dependency on a package for none of the install's `supported_architectures`
- WHEN the project is installed
- THEN the install succeeds, and its graph refuses nothing for that package
