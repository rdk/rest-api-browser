"""Offline check that the classic page loads the same scripts in dev mode and from its bundle.

Outside dev mode the classic page loads rest-api-browser.min.js, which grunt builds from the list in Gruntfile.js;
in dev mode it loads the scripts of the web resource assets-devmode one by one. CI rebuilds the bundle from the
Gruntfile's list alone, so a script added to one list and not to the other gives the same bytes and passes there,
and one of the two pages lacks it.
"""

import os
import re
import unittest
import xml.etree.ElementTree as ET

RESOURCES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "main", "resources")
RAB = os.path.join(RESOURCES, "assets", "rab")
BUNDLE = "rest-api-browser.min.js"


def bundled_scripts() -> list:
    """The scripts Gruntfile.js puts into the bundle, in its order."""
    with open(os.path.join(RAB, "Gruntfile.js"), encoding="utf-8") as f:
        text = f.read()
    m = re.search(r"'%s'\s*:\s*\[(.*?)\]" % re.escape(BUNDLE), text, re.S)
    if not m:
        raise AssertionError("Gruntfile.js has no list of files for " + BUNDLE)
    return re.findall(r"'([^']+)'", m.group(1))


def web_resource_scripts(key: str) -> list:
    """The scripts of one web resource of atlassian-plugin.xml, in its order, as paths under assets/rab."""
    root = ET.parse(os.path.join(RESOURCES, "atlassian-plugin.xml")).getroot()
    resource = root.find("web-resource[@key='%s']" % key)
    if resource is None:
        raise AssertionError("atlassian-plugin.xml has no web resource " + key)
    locations = [r.get("location") for r in resource.findall("resource")]
    return [os.path.relpath(loc, "assets/rab").replace(os.sep, "/") for loc in locations]


class ClassicBundleTest(unittest.TestCase):
    def test_dev_mode_loads_the_scripts_of_the_bundle_in_the_same_order(self) -> None:
        dev = web_resource_scripts("assets-devmode")
        # config.js is not in the bundle: both web resources load it first, as a file of its own
        self.assertEqual(dev[0], "config.js")
        self.assertEqual(dev[1:], bundled_scripts())

    def test_production_loads_config_js_and_then_the_bundle(self) -> None:
        self.assertEqual(web_resource_scripts("assets-production"), ["config.js", BUNDLE])
        self.assertNotIn("config.js", bundled_scripts())

    def test_every_script_of_the_bundle_exists(self) -> None:
        missing = [s for s in bundled_scripts() if not os.path.isfile(os.path.join(RAB, *s.split("/")))]
        self.assertEqual(missing, [])


if __name__ == "__main__":
    unittest.main()
