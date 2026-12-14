import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import smoke  # noqa: E402

# A product's own WADL error, logged by Jersey while the request passed the plugin's request log filter (Jira 11.3).
WADL_ERROR = """\
2026-12-12 01:23:41,408+0100 http-nio-2992-exec-11 ERROR admin /rest/api/2/application.wadl [o.g.j.s.w.internal.generators.WadlGeneratorJAXBGrammarGenerator] Failed to generate the schema for the JAX-B elements
org.glassfish.jaxb.runtime.v2.runtime.IllegalAnnotationsException: 4 counts of IllegalAnnotationExceptions
Class has two properties of the same name "name"
\tthis problem is related to the following location:
\t\tat public java.lang.String com.atlassian.jira.projects.shortcuts.ShortcutsResource$CreateProjectShortcutBean.getName()
\t\tat com.atlassian.jira.projects.shortcuts.ShortcutsResource$CreateProjectShortcutBean

\tat jakarta.xml.bind.ContextFinder.find(ContextFinder.java:366)
\tat jakarta.xml.bind.JAXBContext.newInstance(JAXBContext.java:605)
\t... 16 filtered
\tat com.atlassian.labs.restbrowser.log.RequestLogFilter.doFilter(RequestLogFilter.java:49)
\t... 4 filtered
\tat com.atlassian.jira.plugin.mobile.web.filter.MobileAppRequestFilter.doFilter(MobileAppRequestFilter.java:61)
Caused by: java.lang.IllegalStateException: inner
\tat jakarta.xml.bind.ContextFinder.find(ContextFinder.java:300)
\t... 40 more
2026-12-12 01:23:42,000+0100 http-nio-2992-exec-4 INFO admin next line
"""

# The plugin's own failure: thrown in its code, under the same filter.
PLUGIN_ERROR = """\
2026-12-12 01:24:00,000+0100 http-nio-2992-exec-5 ERROR admin /rest/restbrowser/1/catalog [c.a.l.restbrowser.rest.CatalogResource] boom
java.lang.NullPointerException: boom
\tat com.atlassian.labs.restbrowser.rest.CatalogResource.summary(CatalogResource.java:120)
\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)
\tat com.atlassian.labs.restbrowser.log.RequestLogFilter.doFilter(RequestLogFilter.java:49)
"""

# The filter itself failing: its frame comes first.
FILTER_ERROR = """\
java.lang.IllegalStateException: no log
\tat com.atlassian.labs.restbrowser.log.RequestLogFilter.doFilter(RequestLogFilter.java:44)
\tat org.apache.catalina.core.ApplicationFilterChain.internalDoFilter(ApplicationFilterChain.java:164)
"""


class PluginTraceFramesTest(unittest.TestCase):

    def test_a_product_error_under_the_request_log_filter_is_not_the_plugins(self):
        self.assertEqual((0, 1), smoke.plugin_trace_frames(WADL_ERROR.splitlines()))

    def test_a_failure_in_the_plugins_code_counts_all_its_frames(self):
        self.assertEqual((2, 0), smoke.plugin_trace_frames(PLUGIN_ERROR.splitlines()))

    def test_a_failure_of_the_filter_itself_counts(self):
        self.assertEqual((1, 0), smoke.plugin_trace_frames(FILTER_ERROR.splitlines()))

    def test_traces_are_told_apart(self):
        lines = (WADL_ERROR + PLUGIN_ERROR + WADL_ERROR + FILTER_ERROR).splitlines()
        self.assertEqual((3, 2), smoke.plugin_trace_frames(lines))

    def test_a_log_without_the_plugin_has_nothing(self):
        lines = ['x', '\tat org.example.A.b(A.java:1)', '\t... 3 more', 'y']
        self.assertEqual((0, 0), smoke.plugin_trace_frames(lines))


class QuietOutputTest(unittest.TestCase):
    def test_only_the_product_failures_errors_and_summary_pass(self):
        import io
        out = io.StringIO()
        q = smoke.QuietOutput(out)
        q.write('Jira 11.3.13 (build 11030014) at http://localhost:2992/jira\nPASS the page answers\n')
        q.write('WARN 3 WADLs fail in Jira itself\nSKIP bundle: dev mode\nThe page lists 117 REST modules\n')
        q.write('FAIL the catalog is complete  -> 3 modules waiting\nsmoke.py: no plugin jar\n52 checks, 51 pass')
        self.assertNotIn('52 checks', out.getvalue())  # a line is passed on once it is complete
        q.write('ed, 1 failed, 1 warnings\n')
        self.assertEqual(out.getvalue().splitlines(), [
            'Jira 11.3.13 (build 11030014) at http://localhost:2992/jira',
            'FAIL the catalog is complete  -> 3 modules waiting',
            'smoke.py: no plugin jar',
            '52 checks, 51 passed, 1 failed, 1 warnings',
        ])


if __name__ == '__main__':
    unittest.main()
