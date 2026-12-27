## ADDED Requirements

### Requirement: Hosts an install runs on

An install SHALL run on Linux, macOS and Windows, on x86-64 and ARM64, and SHALL refuse another host, naming it and those it runs on. An install whose `supported_architectures` names its architectures SHALL be the same from each of them: its files, its links, and the commands and inputs of the actions that use it for one platform, when the build leaves neither line endings nor the environment and shell of tests to the host.

#### Scenario: The same install from every host
- **WHEN** a project with a patched package, scoped packages, a workspace, executables, a hoisted tree and a production closure is installed for Linux on a Linux, a macOS and a Windows host
- **THEN** each file and link of the install repository is the same on all of them, and so are the key and the source files of each action of a Linux build that uses it, but for those that write a runfiles tree on the host

#### Scenario: Building with the install on Windows
- **WHEN** a package script that requires installed packages and runs a package's executable is built on Windows, for Windows
- **THEN** the packages are unpacked there and the script finds them

#### Scenario: Windows with an older Bazel
- **WHEN** an install is used on Windows with a Bazel before 8.6.0
- **THEN** analysis fails, naming the version needed

#### Scenario: A file name that is a path on Windows
- **WHEN** a package holding a file whose name has a `\` or a `:` is unpacked on Windows
- **THEN** the action fails, naming the file, and writes nothing
