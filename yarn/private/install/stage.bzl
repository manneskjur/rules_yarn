"""How a project is staged, shared by the install and its pin target.

The project repository (project_repository.bzl) finds the workspaces in the
checkout, and the install repository stages what it wrote of them; the pin
repository writes the same list into `pin_config.json`, and the pin target
stages exactly that list from the checkout to record the project's plugins'
requests as the install makes them. Both refuse the same things with the
same words, from here.
"""

visibility(["//tests/...", "//yarn/..."])

NODE = {
    "darwin_amd64": Label("@nodejs_darwin_amd64//:bin/nodejs/bin/node"),
    "darwin_arm64": Label("@nodejs_darwin_arm64//:bin/nodejs/bin/node"),
    "linux_amd64": Label("@nodejs_linux_amd64//:bin/nodejs/bin/node"),
    "linux_arm64": Label("@nodejs_linux_arm64//:bin/nodejs/bin/node"),
    # Where Node.js's archives for Windows hold it (rules_nodejs 6.7.5,
    # nodejs/repositories.bzl, `node_bin_label`).
    "windows_amd64": Label("@nodejs_windows_amd64//:bin/nodejs/node.exe"),
    "windows_arm64": Label("@nodejs_windows_arm64//:bin/nodejs/node.exe"),
}

# What decides the workspaces and the projected manifests of a project, watched
# by each repository that asks for them.
DISCOVERY_PROGRAMS = [
    Label("//yarn/private/install:check.js"),
    Label("//yarn/private/install:driver.js"),
    Label("//yarn/private/install:plugin.cjs"),
    Label("//yarn/private/install:project.js"),
]

def refusal(install_name, errors):
    """The full text of why an install cannot be made.

    Args:
        install_name: the install's name.
        errors: why, one string each.

    Returns:
        The message.
    """
    return "yarn.install(name = \"{}\") cannot install the project:\n  - {}".format(install_name, "\n  - ".join(errors))

# How many of an install's refusals its failed fetch names, and how long each
# may be: Bazel gives the message again for each target that needs the
# repository.
_SHOWN = 3
_LONGEST = 400

def _headline(error, command):
    """The first line of `error`, cut in its middle if it is long, but for `command`."""
    line = error.partition("\n")[0]
    if len(line) <= _LONGEST:
        return line
    start, end = line[:_LONGEST // 2], line[-_LONGEST // 2:]
    kept = [command] if command in line and command not in start and command not in end else []
    return " ... ".join([start] + kept + [end])

def refusal_message(install_name, errors):
    """What the failed fetch of an install that cannot be made says.

    Args:
        install_name: the install's name.
        errors: why, one string each, the first line of each standing alone.

    Returns:
        The message: the first refusal, at most two more, and how many there are
        besides, with the pin target's command once.
    """
    pin = "bazel run @{}_pin//:pin".format(install_name)
    message = "yarn.install(name = \"{}\") cannot install the project: ".format(install_name)
    shown = 0
    for error in errors:
        line = _headline(error, pin)
        if shown == _SHOWN or (pin in line and pin in message):
            continue
        message += ("\n  - " if shown else "") + line
        shown += 1
    if shown < len(errors):
        message += "\n  ... and {} more".format(len(errors) - shown)
    if shown < len(errors) or [error for error in errors if _headline(error, pin) != error]:
        message += "\n  The DEBUG message printed once, before the first error, has the full text, unless --ui_event_filters leaves out debug."
    return message

def refuse(install_name, errors):
    """Fails the fetch of an install that cannot be made, or of its project.

    Bazel keeps no failed fetch, so the next command tries again whatever was
    mended, and no label of the repository is taken for a missing target. It
    deletes the repository's directory, so what the message leaves out is
    printed, which is done once for each fetch.

    Args:
        install_name: the install's name.
        errors: why, one string each.
    """
    message = refusal_message(install_name, errors)
    if message != "yarn.install(name = \"{}\") cannot install the project: {}".format(install_name, "\n  - ".join(errors)):
        # buildifier: disable=print
        print(refusal(install_name, errors))
    fail(message)

def driver_failure(status, output):
    """Why the driver failed, which no refusal of its own says.

    Args:
        status: the status it ended with; Bazel's own for one it stopped.
        output: what it printed.

    Returns:
        The refusal: the error Node.js names, which it does after the file and
        line it is of, or else the status; then the output.
    """

    # `Error`, `Error [CODE]` and a name of two words, such as `Internal Error`.
    names = [(line.partition(":")[0].partition(" [")[0], line) for line in output.split("\n")]
    why = [line for name, line in names if name.endswith("Error") and name == name.strip() and len(name.split(" ")) <= 2]
    return "rules_yarn's driver failed: {}\n{}".format(why[0] if why else "it ended with the status {}".format(status), output)

def platform_of(os_name, os_arch):
    """A host's system and CPU, as the Node.js repositories name them.

    Args:
        os_name: `repository_ctx.os.name` or `module_ctx.os.name`.
        os_arch: The same's `arch`.

    Returns:
        A tuple of the two, such as `("linux", "amd64")`; or None for a host an
        install does not run on.
    """
    name = os_name.lower()
    os = "linux" if name.startswith("linux") else "darwin" if name.startswith("mac os") else "windows" if name.startswith("windows") else None
    cpu = {"aarch64": "arm64", "amd64": "amd64", "arm64": "arm64", "x86_64": "amd64"}.get(os_arch.lower())
    return (os, cpu) if os and cpu else None

def host(repository_ctx):
    """The host's platform, as the Node.js repositories name it.

    Repository rules cannot resolve toolchains, so the host's Node.js is
    reached by name, as rules_js reaches it (npm/private/npm_import.bzl).

    Args:
        repository_ctx: the repository rule's context.

    Returns:
        `<os>_<cpu>`, such as `linux_amd64`; fails on any other host.
    """
    platform = platform_of(repository_ctx.os.name, repository_ctx.os.arch)
    if platform == None:
        fail("yarn.install cannot run on this host ({}, {}): installation runs on Linux, macOS and Windows, on x86-64 and ARM64.".format(repository_ctx.os.name.lower(), repository_ctx.os.arch.lower()))
    return "{}_{}".format(*platform)

def node(repository_ctx):
    """Node.js for this host, watched: another one stages and installs again.

    Args:
        repository_ctx: the repository rule's context.

    Returns:
        The path of the host's Node.js binary.
    """
    path = repository_ctx.path(NODE[host(repository_ctx)])
    repository_ctx.watch(path)
    return path

def workspace_path(label):
    """`label`'s path relative to its repository's root.

    Args:
        label: a Label.

    Returns:
        The path, as a string.
    """
    return "{}/{}".format(label.package, label.name) if label.package else label.name

def project_path(label, root, attribute):
    """`label`'s path relative to the project, the package of `root`.

    Args:
        label: the Label of a file an attribute names.
        root: the Label of the project's root `package.json`.
        attribute: the attribute's name, for the refusal.

    Returns:
        A tuple of the path and None, or None and why it is refused: a file
        outside the project, which the install cannot stage.
    """
    full = workspace_path(label)
    if label.repo_name != root.repo_name or (root.package and not full.startswith(root.package + "/")):
        return None, "`{}` names {}, which is not inside the project at {}; the install stages only the project's own files".format(attribute, label, root)
    return (full[len(root.package) + 1:] if root.package else full), None

def run(repository_ctx, node, arguments, timeout):
    """Runs Node.js with `arguments`, refusing the install if it fails.

    Nothing from Bazel's environment reaches the driver; it gives Yarn an
    environment of its own. Its temporary directory is inside the
    repository, which the driver requires: the host's, `/tmp` with TMPDIR
    cleared, is a path the install could carry into its tree. Node.js reads
    TEMP and TMP for it on Windows (24.21.0, lib/os.js, `tmpdir`). There it
    keeps `SystemRoot`, the directory of the system itself, without which
    Windows starts no program that opens a socket.

    Args:
        repository_ctx: the repository rule's context.
        node: the path of Node.js (`node`).
        arguments: the script and its arguments.
        timeout: the timeout in seconds.
    """
    environment = {name: None for name in repository_ctx.os.environ if name.upper() != "SYSTEMROOT"}
    tmp = repository_ctx.path("_tmp")
    repository_ctx.file("_tmp/.keep", "")
    for name in ["TEMP", "TMP", "TMPDIR"]:
        environment[name] = str(tmp)
    result = repository_ctx.execute(
        [node] + arguments,
        environment = environment,
        quiet = True,
        timeout = timeout,
    )
    repository_ctx.delete(tmp)
    if result.return_code != 0:
        refuse(repository_ctx.attr.install_name, [driver_failure(result.return_code, result.stderr + result.stdout)])

# Starlark has no unbounded loop, so each loop below runs to a bound no
# project reaches, and fails the fetch, rather than return a partial answer,
# if it ever does.
_BOUND = 10000000

# The most patterns one entry's braces may expand to before the walk takes the
# braces for a glob instead (which only watches more).
_MAX_ALTERNATIVES = 1000

# A character that makes a segment of a workspace pattern something other than
# a literal name to the glob Yarn expands it with (fast-glob 3.3.2, through
# `Workspace.setup`): wildcards, classes, braces, extended-glob groups and
# escapes. An extended glob (`@(`, `+(`, `!(`, `?(`, `*(`) always holds `(`; a
# `!` that does not start the pattern, a `@` or a `+` is otherwise a literal
# character to fast-glob (`isDynamicPattern`). Taking one for magic where the
# glob would not only watches more.
_GLOB_MAGIC = ["*", "?", "[", "]", "{", "}", "(", ")", "\\"]

# Directories Yarn's workspace glob ignores: `Workspace.setup` expands the
# patterns with `ignore: ["**/node_modules", "**/.git", "**/.yarn"]` (Yarn
# 4.18.0). fast-glob 3.3.2 matches that list twice, against paths relative to
# the declaring workspace: to decide whether to enter a directory (its deep
# filter, without `dot`, so `**` crosses no segment starting with `.`), and
# whether to return an entry (its entry filter, with `dot`, so `**` crosses
# any such segment but `..`). So one of these names is entered only when an
# earlier segment of its path starts with `.` (`.h/node_modules/a`), and is
# itself a match only when an earlier segment is `..`; a base that names one
# (`node_modules/*`) is read, as nothing comes before it. Our own reading of
# Yarn's and fast-glob's, which publish none.
_NOT_ENTERED = ["node_modules", ".git", ".yarn"]

# The characters at which a name can start in the text of a pattern: after
# these, a character that could match a leading `.` (below) makes the walk
# enter names starting with `.`.
_NAME_BOUNDARY = ["/", "{", ",", "(", "|"]

# What can match a name's leading `.` without fast-glob's `dot` option, which
# `Workspace.setup` does not set: a literal `.`, and, taken broadly, a class,
# an escape or an extended glob. `*`, `?` and `**` never do.
_DOT_CAPABLE = [".", "[", "\\", "@", "!", "+"]

def _is_magic(segment):
    for c in _GLOB_MAGIC:
        if c in segment:
            return True
    return False

def _is_negated(pattern):
    """fast-glob's own test (`utils.pattern.isNegativePattern`, 3.3.2)."""
    return pattern.startswith("!") and pattern[1:2] != "("

def _may_match_dot(text):
    """Whether the pattern text could match a name starting with `.`."""
    for i in range(len(text)):
        if (i == 0 or text[i - 1] in _NAME_BOUNDARY) and text[i] in _DOT_CAPABLE:
            return True
    return False

def _expand_braces(pattern):
    """The patterns fast-glob expands `pattern` into, or None.

    fast-glob expands braces before anything else (`expandPatternsWithBraceExpansion`,
    through micromatch's `braces`), and then takes each result as its own
    pattern, negation included. This expands comma lists, nested ones too,
    innermost first; a brace without a comma (a range, `{1..3}`, or a literal)
    or a pattern holding an escape, a class or a quote, which could quote a
    brace or a comma (`{"a,b",x}` is `a,b` and `x` to micromatch), is not
    expanded, and None says so: the walk then takes the braces for a glob,
    which only watches more.
    """
    if "{" not in pattern and "}" not in pattern:
        return [pattern]
    if "\\" in pattern or "[" in pattern or "\"" in pattern or "'" in pattern:
        return None
    work = [pattern]
    done = {}
    for _ in range(_BOUND):
        if not work:
            return sorted(done.keys())
        current = work.pop()
        opener = -1
        pair = None
        for i in range(len(current)):
            if current[i] == "{":
                opener = i
            elif current[i] == "}" and opener >= 0:
                pair = (opener, i)
                break
        if pair == None:
            if "}" in current:
                return None
            done[current] = True
            continue
        inner = current[pair[0] + 1:pair[1]]
        if "," not in inner:
            return None
        for alternative in inner.split(","):
            work.append(current[:pair[0]] + alternative + current[pair[1] + 1:])
        if len(work) + len(done) > _MAX_ALTERNATIVES:
            return None
    fail("rules_yarn: the braces of the workspaces pattern {} did not finish expanding".format(repr(pattern)))

def _declarer(workspace):
    return "the root package.json" if workspace == "." else "the workspace " + workspace

def _join(relative, name):
    return name if relative == "." else relative + "/" + name

def _watch_reach(repository_ctx, source, source_real, workspace, pattern):
    """Watches every place where a change could change what `pattern` matches.

    Which directories a glob reaches is decided by the glob, which Yarn does
    not publish; this over-approximates fast-glob's from the pattern's shape.
    Braces are expanded first, as fast-glob does, and each alternative is
    walked on its own; a negated one only removes matches and is not walked.
    The literal segments before the first glob segment are the base, followed
    from the project's directory one by one. From there, each directory a
    glob segment could enter has its listing watched (`readdir(watch =
    "yes")`: names only, not contents), down to as many levels as the pattern
    has segments, every level under a `**`; a literal segment is followed
    without listing its parent, unless the alternative still holds braces or
    groups, which are then taken for globs throughout. Each directory the
    pattern could match has its `package.json` watched, existing or not.

    Below the base, a name starting with `.` is skipped unless that level's
    segment could match it, and `node_modules`, `.git` and `.yarn` are
    skipped as fast-glob skips them (_NOT_ENTERED). Every other entry the walk
    passes over is watched for what could make it matter: a file at a level
    the glob could only match has its `<name>/package.json` watched (which
    appears only once it is a directory holding one), a file at a level the
    glob could enter is watched itself, so that it becoming a directory
    fetches again, and a path the walk stops at because it does not exist, a
    dangling link included, is watched for appearing. A symbolic link to a
    file inside the project is such a file. A symbolic link to a directory,
    or to a file outside the project, anywhere the glob could pass through —
    a base segment, a level it lists, a literal segment it follows — is
    refused: fast-glob follows links, but the install does not, so it could
    not see the place a link leads to change.

    Args:
        repository_ctx: The repository context.
        source: The project's directory in its checkout.
        source_real: That directory with every symbolic link resolved.
        workspace: The declaring workspace's directory relative to the
            project, `.` for the root.
        pattern: One entry of its manifest's `workspaces`.

    Returns:
        A tuple of a list of error messages and the `package.json` paths,
        relative to the project, whose appearance the watches would notice.
    """
    alternatives = _expand_braces(pattern)
    if alternatives == None:
        alternatives = [pattern]
    errors = []
    candidates = []
    for alternative in alternatives:
        error, found = _walk_alternative(repository_ctx, source, source_real, workspace, pattern, alternative)
        if error:
            errors.append(error)
        candidates.extend(found)
    return errors, candidates

def _walk_alternative(repository_ctx, source, source_real, workspace, pattern, alternative):
    named = repr(pattern) if alternative == pattern else "{} (its alternative {})".format(repr(pattern), repr(alternative))
    if _is_negated(alternative):
        # A negated pattern only takes matches away, which the positive
        # patterns' watches already cover.
        return None, []

    # `C:/` too, which is absolute to Yarn on Windows and names a directory no
    # project can have there.
    if alternative.startswith("/") or (alternative[1:3] == ":/" and alternative[:1].isalpha()):
        return "{} has the absolute workspaces pattern {}; the install builds only the project's own files".format(_declarer(workspace), named), []
    base = [] if workspace == "." else workspace.split("/")
    segments = [s for s in alternative.split("/") if s not in ["", "."]]

    # Whether the pattern's literal leading segments, as written after any
    # leading `./`, hold one starting with `.` (`..` included), and whether
    # they go up: what decides fast-glob's ignore list below (_NOT_ENTERED).
    written = [s for s in alternative.split("/") if s != ""]
    for _ in range(len(written)):
        if not written or written[0] != ".":
            break
        written.pop(0)
    dotted = False
    for segment in written:
        if _is_magic(segment):
            break
        if segment.startswith("."):
            dotted = True
    upward = False
    rest = []
    for i, segment in enumerate(segments):
        if _is_magic(segment):
            rest = segments[i:]
            break
        if segment == "..":
            upward = True
            if not base:
                return "the workspaces pattern {} of {} reaches outside the project; the install builds only the project's own files".format(named, _declarer(workspace)), []
            base.pop()
        else:
            base.append(segment)
    if ".." in rest:
        return "the workspaces pattern {} of {} goes up after a glob, which the install cannot watch".format(named, _declarer(workspace)), []
    grouped = False
    for c in ["{", "}", "(", ")"]:
        if c in alternative:
            grouped = True
    unbounded = False
    for segment in rest:
        if "**" in segment:
            unbounded = True
    loose = unbounded or grouped
    dots_anywhere = _may_match_dot("/".join(rest))

    def link_error(relative, what):
        return "the workspaces pattern {} of {} passes through {}, which is a symbolic link {}; the install does not follow links, so it could not see what one leads to change".format(named, _declarer(workspace), relative, what)

    def examine(directory, relative):
        """None for a directory the walk may enter, else why it stops: `missing`, `file` or an error.

        A path that does not exist, a dangling link included, is watched for
        appearing (a watch follows a link, and sees its target appear, inside
        the project or not, under 8.3.0 and 9.2.0). A link to a file inside
        the project is a file to the walk, watched by the caller, so that it
        becoming a link to a directory fetches again and is refused then. A
        link to a directory, or to a file outside the project, is refused.
        """
        if not directory.exists:
            repository_ctx.watch(directory)
            return "missing"
        real = str(directory.realpath)
        if real != (source_real if relative == "." else source_real + "/" + relative):
            if directory.is_dir:
                return link_error(relative, "to a directory")
            if not real.startswith(source_real + "/"):
                return link_error(relative, "to a file outside the project")
            return "file"
        if not directory.is_dir:
            return "file"
        return None

    # The base, segment by segment from the project's directory.
    start = source
    relative = "."
    for segment in base:
        child = start.get_child(segment)
        child_relative = _join(relative, segment)
        stop = examine(child, child_relative)
        if stop == "missing":
            return None, []
        if stop == "file":
            # Watched itself: it becoming a directory fetches again.
            repository_ctx.watch(child)
            return None, []
        if stop != None:
            return stop, []
        start = child
        relative = child_relative
    candidates = []

    # Each entry: a directory the walk has examined and may enter, its path
    # relative to the project, the index in `rest` of the segment its
    # children would match, whether a segment of its path relative to the
    # declaring workspace starts with `.`, and whether it could be a match
    # (one of _NOT_ENTERED is not, unless the pattern goes up).
    queue = [(start, relative, 0, dotted, True)]
    for _ in range(_BOUND):
        if not queue:
            return None, candidates
        directory, relative, index, dotted, matchable = queue.pop()
        if matchable and (loose or index == len(rest)):
            repository_ctx.watch(directory.get_child("package.json"))
            candidates.append(_join(relative, "package.json"))
        if not unbounded and index == len(rest):
            continue
        if not loose and not _is_magic(rest[index]):
            name = rest[index]
            ignored = name in _NOT_ENTERED
            if ignored and not dotted:
                continue
            child = directory.get_child(name)
            child_relative = _join(relative, name)
            stop = examine(child, child_relative)
            if stop == "file":
                repository_ctx.watch(child if index + 1 < len(rest) else child.get_child("package.json"))
            elif stop == None:
                queue.append((child, child_relative, index + 1, dotted or name.startswith("."), upward or not ignored))
            elif stop != "missing":
                return stop, []
            continue
        dots = dots_anywhere if loose else _may_match_dot(rest[index])

        # Whether an entry here could be entered by the glob, not only
        # matched: then a file among them could become a directory to enter.
        enterable = unbounded or index + 1 < len(rest)
        for child in directory.readdir(watch = "yes"):
            name = child.basename
            ignored = name in _NOT_ENTERED
            if (ignored and not dotted) or (name.startswith(".") and not dots):
                continue
            child_relative = _join(relative, name)
            stop = examine(child, child_relative)
            if stop == "file":
                repository_ctx.watch(child if enterable else child.get_child("package.json"))
            elif stop == None:
                queue.append((child, child_relative, index if unbounded else index + 1, dotted or name.startswith("."), upward or not ignored))
            elif stop != "missing":
                return stop, []
    fail("rules_yarn: the walk of the workspaces pattern {} of {} did not finish".format(named, _declarer(workspace)))

def discover_workspaces(repository_ctx, node, driver, plugin, yarn, source, paths, fields = None):
    """The project's workspaces, from Yarn, each watched where it could change.

    Yarn discovers them in the checkout (driver.js, `workspaces`). Each
    workspace's manifest is a recorded input, and so is every place where a
    workspace could appear or disappear (`_watch_reach`), so that adding,
    removing, moving or editing a workspace fetches again.

    Args:
        repository_ctx: the repository rule's context.
        node: the path of Node.js (`node`).
        driver: the path of driver.js.
        plugin: the path of rules_yarn's Yarn plugin.
        yarn: the path of the selected Yarn.
        source: the path of the project in the checkout.
        paths: absolute paths a message may name, each with what it says
            instead.
        fields: when given, each workspace's package.json is also written to
            the repository, whole and with only the fields an install reads
            and these further ones (driver.js, `writeManifests`).

    Returns:
        A tuple of why the workspaces cannot be staged, the workspace
        directories other than the root, sorted, and each workspace's script
        names, by its directory.
    """
    repository_ctx.file("workspaces_config.json", json.encode({
        "out": str(repository_ctx.path(".")),
        "paths": paths,
        "plugin": str(plugin),
        "project": str(source),
        "yarn": str(yarn),
    } | ({"fields": fields} if fields != None else {})))
    run(repository_ctx, node, [driver, "workspaces", "workspaces_config.json"], timeout = 600)
    discovered = json.decode(repository_ctx.read("workspaces.json"))
    repository_ctx.delete("workspaces_config.json")
    repository_ctx.delete("workspaces.json")
    errors = list(discovered["errors"])
    workspaces = []
    if not errors:
        source_real = str(source.realpath)
        reachable = {}
        for workspace in discovered["workspaces"]:
            for pattern in workspace["patterns"]:
                pattern_errors, candidates = _watch_reach(repository_ctx, source, source_real, workspace["path"], pattern)
                errors.extend(pattern_errors)
                for candidate in candidates:
                    reachable[candidate] = True
        for workspace in discovered["workspaces"]:
            directory = workspace["path"]
            if directory == ".":
                continue
            if directory + "/package.json" not in reachable:
                errors.append("Yarn takes {} as a workspace, but the install cannot watch the directories it was found through (a pattern form the install does not follow), so it would not see it change".format(directory))
                continue
            workspaces.append(directory)
    return errors, sorted(workspaces), {w["path"]: w["scripts"] for w in discovered.get("workspaces", [])}

def beside(label, name):
    """The label of the file called `name` in the directory of `label`'s.

    Args:
        label: the Label of a file.
        name: a file name.

    Returns:
        A Label. Whether there is such a file is for the caller to find out.
    """
    return label.same_package_label("/".join(label.name.split("/")[:-1] + [name]))

def _named_file(repository_ctx, label, attribute):
    """The file `label` names, or why an install cannot take it.

    Returns:
        A tuple of its path and None, or None and the refusal.
    """
    path = repository_ctx.path(label)
    repository_ctx.watch(path)
    if not path.exists or path.is_dir:
        return None, "{}, the install's `{}`, {}".format(workspace_path(label), attribute, "is a directory" if path.exists else "does not exist")
    return path, None

def project_settings(repository_ctx, *, root, yarnrc):
    """The `.yarnrc.yml` an install takes the project's settings from.

    The one `yarnrc` names, or, when that is left out, the one beside the
    project's package.json, if it has one. Yarn itself also reads one in each
    directory above the project (`Configuration.findRcFiles` in 4.18.0), and
    the install takes a single file. So when nobody named the file, one between
    the project and the root of its Bazel repository is refused rather than
    left unread. Those above that are never read: most are the host's. Each place
    looked at is watched, so that a file appearing there fetches again.

    Args:
        repository_ctx: The repository context.
        root: The project's package.json.
        yarnrc: The `yarnrc` label, or None.

    Returns:
        A tuple of its label, or None for a project without one, and the
        refusals.
    """
    if yarnrc:
        _, error = _named_file(repository_ctx, yarnrc, "yarnrc")
        return (None, [error]) if error else (yarnrc, [])
    own = beside(root, ".yarnrc.yml")
    path = repository_ctx.path(own)
    _, error = _named_file(repository_ctx, own, "yarnrc")
    errors = [error] if error and path.exists else []
    directory = path.dirname
    parents = workspace_path(own).split("/")[:-1]
    for depth in range(len(parents) - 1, -1, -1):
        directory = directory.dirname
        above = directory.get_child(".yarnrc.yml")
        repository_ctx.watch(above)
        if above.exists:
            found = "{} is not the project's only settings file: Yarn reads {} too" if path.exists else "the project has no {}, but Yarn reads {}"
            errors.append((found + ", and the install takes one file. Put what the project needs into one, and name it in `yarnrc`").format(
                workspace_path(own),
                "/".join(parents[:depth] + [".yarnrc.yml"]),
            ))
    return (own if path.exists else None), errors

def project_stage(repository_ctx, *, root, lockfile, plugin_inputs, workspaces, manifests, projected):
    """What is staged in the project, and what is refused.

    The root manifest, the lockfile, each workspace's manifest and the files
    the project's plugins read (`plugin_inputs`), each a source file of the
    project by its own label. A package.json among `plugin_inputs` comes after
    the workspaces' and is staged whole. The patches are not among them: the
    install stages those its plan finds in the lockfile (repository.bzl).

    Args:
        repository_ctx: The repository context.
        root: The project's package.json.
        lockfile: Its yarn.lock.
        plugin_inputs: The `plugin_inputs` labels.
        workspaces: The workspace directories but the root's.
        manifests: The path of the directory holding every workspace's
            package.json at its path in the project.
        projected: Whether those are staged with only the fields an install
            reads.

    Returns:
        A struct: `files`, each a struct of `source` (its path), `workspace`
        (relative to the workspace root), `project` (relative to the
        project) and `manifest`, whether it is a workspace's to stage projected;
        `refusals`, why the lockfile is refused; and `input_refusals`, the
        `plugin_inputs` refused.
    """
    prefix = (root.package + "/") if root.package else ""
    files = [
        struct(source = manifests.get_child(path), workspace = prefix + path, project = path, manifest = projected)
        for path in ["package.json"] + [w + "/package.json" for w in workspaces]
    ]
    refusals = []
    source, error = _named_file(repository_ctx, lockfile, "lockfile")
    if error:
        refusals.append(error)
    else:
        files.append(struct(source = source, workspace = workspace_path(lockfile), project = "yarn.lock", manifest = False))
    input_refusals = []
    for label in plugin_inputs:
        relative, error = project_path(label, root, "plugin_inputs")
        if error:
            input_refusals.append(error)
            continue

        # A label is read as a source file, which a repository rule alone can
        # read: one naming a rule, such as a filegroup, has no file there.
        path = repository_ctx.path(label)
        repository_ctx.watch(path)
        if not path.exists or path.is_dir:
            input_refusals.append("`plugin_inputs` names {}, which is not a source file; name each file the project's plugins read, not a directory, a filegroup or another rule, which a repository rule cannot read".format(label))
            continue
        files.append(struct(source = path, workspace = workspace_path(label), project = relative, manifest = False))
    return struct(files = files, refusals = refusals, input_refusals = input_refusals)
