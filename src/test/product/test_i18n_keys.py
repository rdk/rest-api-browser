"""Offline check of the plugin descriptor's i18n keys against rest-api-browser.properties.

A key the descriptor uses but the file lacks shows the key itself in the product's admin pages; a key the
file has but nothing uses is dead text. Nothing in the Java code, the templates or the scripts reads these
keys (checked 2026-12-14): the descriptor is their only user.
"""

import os
import re
import unittest
import xml.etree.ElementTree as ET

RESOURCES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "main", "resources")


def descriptor_keys() -> set:
    root = ET.parse(os.path.join(RESOURCES, "atlassian-plugin.xml")).getroot()
    keys = set()
    for el in root.iter():
        if el.get("i18n-name-key"):
            keys.add(el.get("i18n-name-key"))
        if el.tag in ("description", "label", "tooltip") and el.get("key"):
            keys.add(el.get("key"))
    return keys


def property_keys() -> list:
    keys = []
    with open(os.path.join(RESOURCES, "rest-api-browser.properties"), encoding="iso-8859-1") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith(("#", "!")):
                keys.append(re.split(r"\s*[=:]\s*|\s+", line, maxsplit=1)[0])
    return keys


class I18nKeysTest(unittest.TestCase):
    def test_every_key_of_the_descriptor_has_a_text(self) -> None:
        missing = descriptor_keys() - set(property_keys())
        self.assertEqual(missing, set(), "keys missing from rest-api-browser.properties")

    def test_every_text_is_used_once(self) -> None:
        keys = property_keys()
        self.assertEqual(len(keys), len(set(keys)), "a key is defined twice")
        self.assertEqual(set(keys) - descriptor_keys(), set(), "keys nothing uses")


if __name__ == "__main__":
    unittest.main()
