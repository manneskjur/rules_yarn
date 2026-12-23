## ADDED Requirements

### Requirement: Make of a native build

The `make` a native build runs SHALL be a published GNU Make program for the execution platform, fetched by an integrity digest, and SHALL NOT be compiled as part of the build

#### Scenario: Native build
- **WHEN** a package named for building is built on Linux, on x86-64 or arm64
- **THEN** node-gyp runs the pinned GNU Make, and no action compiles one
