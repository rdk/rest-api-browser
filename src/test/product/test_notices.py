"""Offline check of META-INF/THIRD-PARTY-NOTICES.txt against the JavaScript the jar carries.

The classic page's libraries are copied into assets/rab/vendor (and from there into its bundle), and Preact is
compiled into assets/next/next.js. The notices name each of them with the version and the copyright line its own
files state, so a library that is added or upgraded without its notice fails here.
"""

import json
import os
import re
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
RESOURCES = os.path.join(HERE, "..", "..", "main", "resources")
VENDOR = os.path.join(RESOURCES, "assets", "rab", "vendor")
FRONTEND = os.path.join(HERE, "..", "..", "main", "frontend")
PREACT_LICENSE = os.path.join(FRONTEND, "node_modules", "preact", "LICENSE")


def read(*parts: str) -> str:
    with open(os.path.join(*parts), encoding="utf-8") as f:
        return f.read()


def found(pattern: str, text: str) -> str:
    m = re.search(pattern, text)
    if not m:
        raise AssertionError("no %r in the file: its banner changed, update this test" % pattern)
    return m.group(1)


def one_line(text: str) -> str:
    return " ".join(text.split())


def notices() -> str:
    return read(RESOURCES, "META-INF", "THIRD-PARTY-NOTICES.txt")


def vendored() -> dict:
    """Each library of the classic page as its files name it: "name version" -> the copyright line (or None)."""
    angular = read(VENDOR, "angular.min.js")[:400]
    route = read(VENDOR, "angular-route.min.js")[:400]
    ui_codemirror = read(VENDOR, "ui-codemirror.min.js")[:400]
    underscore = read(VENDOR, "underscore-umd.js")[:2000]
    codemirror = read(VENDOR, "codemirror-3.15", "lib", "codemirror-compressed.js")
    return {
        "AngularJS " + found(r"AngularJS v([\d.]+)", angular): found(r"(\(c\) [^\n]+)", angular),
        "angular-route " + found(r"AngularJS v([\d.]+)", route): found(r"(\(c\) [^\n]+)", route),
        "angular-ui-codemirror " + found(r"@version v([\d.]+)", ui_codemirror): None,  # its banner has none
        "CodeMirror " + found(r'\.version="([\d.]+)"', codemirror):
            found(r"(Copyright[^\n]+)", read(VENDOR, "codemirror-3.15", "LICENSE")),
        "Underscore.js " + found(r"Underscore\.js ([\d.]+)", underscore): found(r"(\(c\) [^\n]+)", underscore),
        # one module of it, and no version in its files
        "AngularUI ui-utils": found(r"(Copyright[^\n]+)", read(VENDOR, "ui-utils", "LICENSE")),
    }


class NoticesTest(unittest.TestCase):
    def test_each_vendored_library_is_a_section_with_the_version_its_file_states(self) -> None:
        text = notices()
        for name in vendored():
            self.assertRegex(text, r"(?m)^\d+\. .*%s\b" % re.escape(name), "no section names " + name)

    def test_each_copyright_line_in_the_vendored_files_is_quoted(self) -> None:
        text = one_line(notices())
        for name, line in vendored().items():
            if line:
                self.assertIn(one_line(line), text, "the copyright line of " + name)

    def test_everything_in_the_vendor_folder_is_named(self) -> None:
        text = notices()
        for entry in sorted(os.listdir(VENDOR)):
            self.assertIn(entry, text, "assets/rab/vendor/%s belongs to no library of the notices" % entry)

    def test_preact_is_named_with_the_version_of_the_lock_file(self) -> None:
        version = json.loads(read(FRONTEND, "package-lock.json"))["packages"]["node_modules/preact"]["version"]
        self.assertRegex(notices(), r"(?m)^\d+\. Preact %s$" % re.escape(version))

    @unittest.skipUnless(os.path.isfile(PREACT_LICENSE), "needs npm ci in src/main/frontend")
    def test_preacts_copyright_line_is_quoted(self) -> None:
        self.assertIn(one_line(found(r"(Copyright[^\n]+)", read(PREACT_LICENSE))), one_line(notices()))

    def test_the_mit_text_follows_the_javascript_libraries(self) -> None:
        text = one_line(notices())
        section = text[text.index("JavaScript libraries"):] if "JavaScript libraries" in text else ""
        for part in ("Permission is hereby granted, free of charge, to any person obtaining a copy",
                     "The above copyright notice and this permission notice shall be included in all copies",
                     'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND'):
            self.assertIn(part, section)

    def test_no_line_is_wider_than_the_file_is_wrapped(self) -> None:
        self.assertLessEqual(max(len(line) for line in notices().splitlines()), 105)


if __name__ == "__main__":
    unittest.main()
