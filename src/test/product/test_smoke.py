import contextlib
import io
import json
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


class FakeInstance(object):
    """Answers each POST with what the test gives for the last part of its path: (status, body text)."""

    def __init__(self, **answers):
        self.answers = answers
        self.sent = []

    def call(self, method, path, body=None, headers=None, auth=True, timeout=60):
        self.sent.append((method, path, json.loads(body), headers or {}))
        status, text = self.answers[path.rsplit('/', 1)[-1]]
        return status, text, {}


class CodeApiChecksTest(unittest.TestCase):
    CLS = 'com.atlassian.labs.restbrowser.rest.EchoResource'
    # what CodeResource answers: the first 5 lines of the class, and the field of the wrong type named
    BATCH = (200, json.dumps({'format': 1, 'count': 1, 'truncated': False, 'results': [{
        'requested': CLS, 'status': 200, 'result': {
            'class': CLS, 'scope': 'class', 'totalLines': 80, 'startLine': 1, 'endLine': 5, 'truncated': True,
            'source': 'package com.atlassian.labs.restbrowser.rest;\n\nimport java.util.List;\n\n'}}]}))
    CONTEXT = (400, '{"error":"invalid-field","hint":"expected integer for maxLines"}')

    def run_checks(self, **answers):
        del smoke.results[:]
        j = FakeInstance(**dict({'batch': self.BATCH, 'context': self.CONTEXT}, **answers))
        with contextlib.redirect_stdout(io.StringIO()):
            smoke.code_api(j)
        return j, [ok for _, ok in smoke.results]

    def tearDown(self):
        del smoke.results[:]

    def test_both_pass_on_what_the_plugin_answers_and_only_post_what_reads(self):
        j, passed = self.run_checks()
        self.assertEqual(passed, [True, True])
        self.assertEqual([(m, p) for m, p, _, _ in j.sent], [
            ('POST', '/rest/restbrowser/1/code/batch'), ('POST', '/rest/restbrowser/1/code/context')])
        self.assertEqual(j.sent[0][2], {'classes': [self.CLS], 'maxLines': 5})
        self.assertEqual(j.sent[1][2]['maxLines'], '250')
        for _, _, _, headers in j.sent:
            self.assertEqual(headers.get('X-Atlassian-Token'), 'no-check')

    def test_a_class_that_is_not_decompiled_fails_the_batch_check(self):
        missing = (200, json.dumps({'count': 1, 'results': [{
            'requested': self.CLS, 'status': 404, 'result': {'error': 'class-not-found'}}]}))
        self.assertEqual(self.run_checks(batch=missing)[1], [False, True])
        whole = json.loads(self.BATCH[1])
        whole['results'][0]['result'].update(endLine=80, truncated=False)  # the body's maxLines was not the default
        self.assertEqual(self.run_checks(batch=(200, json.dumps(whole)))[1], [False, True])
        self.assertEqual(self.run_checks(batch=(400, '{"error":"invalid-json"}'))[1], [False, True])
        self.assertEqual(self.run_checks(batch=(200, '<html>'))[1], [False, True])

    def test_a_wrongly_typed_field_that_is_accepted_fails_the_context_check(self):
        self.assertEqual(self.run_checks(context=(200, '{"key":"x"}'))[1], [True, False])
        self.assertEqual(self.run_checks(context=(400, '{"error":"invalid-json"}'))[1], [True, False])
        self.assertEqual(self.run_checks(context=(400, '{"error":"invalid-field","hint":"expected string for op"}'))[1],
                         [True, False])


if __name__ == '__main__':
    unittest.main()
