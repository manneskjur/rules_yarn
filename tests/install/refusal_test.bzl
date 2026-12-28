"""Unit tests of what a refused install says."""

load("@bazel_skylib//lib:unittest.bzl", "asserts", "unittest")
load("//yarn/private/install:stage.bzl", "driver_failure", "refusal", "refusal_message")  # buildifier: disable=bzl-visibility

_HEADING = "yarn.install(name = \"npm\") cannot install the project: "
_PIN = "bazel run @npm_pin//:pin"
_WHOLE = "\n  The DEBUG message printed once, before the first error, has the full text, unless --ui_event_filters leaves out debug."

def _refusal_message_impl(ctx):
    env = unittest.begin(ctx)
    long = "a" * 300 + "b" * 300
    for what, errors, expected in [
        ("one line, whole", ["one"], _HEADING + "one"),
        ("up to three refusals, whole", ["one", "two", "three"], _HEADING + "one\n  - two\n  - three"),
        ("the rest counted", ["one", "two", "three", "four", "five"], _HEADING + "one\n  - two\n  - three\n  ... and 2 more" + _WHOLE),
        ("the command once, and what repeats it counted", ["one; run `" + _PIN + "`", "two; run `" + _PIN + "`", "three"], _HEADING + "one; run `" + _PIN + "`\n  - three\n  ... and 1 more" + _WHOLE),
        ("a list after the first line, left out", ["one\n  a\n  b"], _HEADING + "one" + _WHOLE),
    ]:
        asserts.equals(env, expected, refusal_message("npm", errors), what)

    cut = refusal_message("npm", [long + "; run `" + _PIN + "`"])
    asserts.true(env, len(cut) < 600, "a long line is cut")
    asserts.true(env, cut.startswith(_HEADING + "aaa") and " ... bbb" in cut, "in its middle")
    asserts.true(env, _PIN in cut and cut.endswith(_WHOLE), "and keeps what to run at its end")
    for what, line in [("the start", "run `" + _PIN + "`; " + long), ("the middle", "a" * 300 + "; run `" + _PIN + "`; " + "b" * 300), ("the edge of what is cut", "a" * 190 + _PIN + "b" * 300)]:
        asserts.equals(env, 2, len(refusal_message("npm", [line]).split(_PIN)), "the command is kept, once, from " + what)
    asserts.equals(env, "yarn.install(name = \"npm\") cannot install the project:\n  - one\n  - two", refusal("npm", ["one", "two"]), "the full text")
    return unittest.end(env)

def _driver_failure_impl(ctx):
    env = unittest.begin(ctx)
    for what, output, why in [
        ("a syntax error, which Node.js names after its place", "/x/driver.js:3\n  a b\n    ^\n\nSyntaxError: Unexpected identifier 'b'\n    at wrap (node:internal)", "SyntaxError: Unexpected identifier 'b'"),
        ("an error with a code", "Error [ERR_X]: no\n    at y", "Error [ERR_X]: no"),
        ("a name of two words", "    at Error: x\nInternal Error: no\n    at y", "Internal Error: no"),
        ("a name alone", "\nAggregateError\n    at y", "AggregateError"),
        ("nothing said, as when it took too long", "", "it ended with the status 256"),
    ]:
        asserts.equals(env, "rules_yarn's driver failed: {}\n{}".format(why, output), driver_failure(256, output), what)
    return unittest.end(env)

driver_failure_test = unittest.make(_driver_failure_impl)
refusal_message_test = unittest.make(_refusal_message_impl)

def refusal_test_suite(name):
    unittest.suite(name, driver_failure_test, refusal_message_test)
