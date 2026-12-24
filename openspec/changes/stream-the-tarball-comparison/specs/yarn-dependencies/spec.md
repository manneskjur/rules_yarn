## ADDED Requirements

### Requirement: Deciding a package's source without extracting it

The install SHALL build a package from its tarball without extracting that tarball when it holds only plain files and directories, whose headers and names Yarn and bsdtar read alike, and these are exactly the tree Yarn laid out. For any other tarball bsdtar SHALL decide. The decision SHALL be the one bsdtar gives for every tarball.

#### Scenario: Plain tarball

- WHEN a package's tarball holds plain files and directories that are Yarn's tree
- THEN the package is built from its tarball, and no program was run on it

#### Scenario: Any other tarball

- WHEN a tarball holds a link, a special file, an extended header, a name twice, a name that is not a plain relative path in printable ASCII or that begins with a drive letter below the top directory, a header that is not a POSIX ustar one, or a damaged one
- THEN bsdtar lists and extracts it, and unless it does both and gives Yarn's tree, the package is kept as an archive

### Requirement: The time an install takes

The log SHALL say how long a successful install took once its tarballs were fetched, by phase, and no file of the install repository SHALL hold a time.

#### Scenario: Install

- WHEN a project is installed, without an error
- THEN the log has one line with the total, each phase's time and the times Yarn gives its own steps
