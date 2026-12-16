"""Offline check of mcp_pat_check.py itself: its main() against a loopback stub of the MCP endpoint."""

import contextlib
import http.server
import io
import json
import os
import re
import socket
import sys
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import mcp_pat_check  # noqa: E402


class StubMcp(http.server.BaseHTTPRequestHandler):
    """Answers each POST with what `answer` makes of its parsed body: (status, a JSON value or None for no body)."""
    answer = None

    def log_message(self, format, *args):  # noqa: A002
        return

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)).decode('utf-8'))
        status, value = StubMcp.answer(body)
        raw = b'' if value is None else json.dumps(value).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json;charset=UTF-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def run_main(answer):
    """mcp_pat_check.main() against a stub that answers with `answer`: (exit code, the lines it printed)."""
    StubMcp.answer = staticmethod(answer)
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), StubMcp)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    out = io.StringIO()
    env = {k: v for k, v in os.environ.items() if k not in ('RAB_CA_FILE', 'SSL_CERT_FILE')}
    argv = ['mcp_pat_check.py', '--url', 'http://127.0.0.1:%d/jira' % server.server_port, '--pat', 'stub-token']
    try:
        with mock.patch.object(sys, 'argv', argv), mock.patch.dict(os.environ, env, clear=True), \
                contextlib.redirect_stdout(out):
            code = mcp_pat_check.main()
    finally:
        server.shutdown()
        server.server_close()
    return code, out.getvalue().splitlines()


class FailedChecksTest(unittest.TestCase):
    def test_a_failed_check_prints_its_detail_and_the_run_goes_on(self):
        code, lines = run_main(lambda body: (500, {'error': 'boom'}))
        self.assertEqual(code, 1)
        first = [ln for ln in lines if ln.startswith('FAIL PAT initialize returns protocolVersion')]
        self.assertEqual(len(first), 1, lines)
        self.assertIn(' -- (500, {})', first[0])
        self.assertRegex(lines[-1], r'^(\d\d+) checks, 0 passed, \1 failed$')


TOOLS = ('search_operations', 'resolve_url', 'get_catalog_summary', 'export_module_openapi')
TEXTS = {
    'rab://llms.txt': '# REST API Browser',
    'rab://catalog/summary': json.dumps({'modules': [{'id': 'jira:api2', 'state': 'ok'}]}),
    'rab://openapi/self': '{"openapi":"3.1.0"}',
    'rab://catalog/openapi/jira%3Aapi2': '{"openapi":"3.1.0"}',
}


def plugin(without=()):
    """The MCP endpoint as McpResource answers a licensed user. `without` names changes to leave out, to answer as
    a server before them did: 'notification', 'batch', 'argument', 'fields'."""

    def one(req):
        """The answer to one JSON-RPC message, or None when it gets none."""
        rid, method, params = req.get('id'), req.get('method'), req.get('params') or {}

        def error(code, message):
            return {'jsonrpc': '2.0', 'id': rid, 'error': {'code': code, 'message': message}}

        if 'id' not in req and ('notification' not in without or method.startswith('notifications/')):
            return None
        result = None
        if method == 'initialize':
            result = {'protocolVersion': '2025-03-26', 'capabilities': {'tools': {}, 'resources': {}, 'prompts': {}},
                      'instructions': 'Endpoints by keyword: search_operations. Endpoint for a URL: resolve_url.'}
        elif method == 'ping':
            result = {}
        elif method == 'tools/list':
            result = {'tools': [{'name': n} for n in TOOLS]}
        elif method == 'tools/call' and params.get('name') == 'search_operations':
            args = params.get('arguments') or {}
            if not isinstance(args.get('limit', 30), int) and 'argument' not in without:
                return error(-32602, "Invalid params: argument 'limit' must be an integer")
            full = args.get('fields') == 'full' and 'fields' not in without
            hit = ({'fullPath': '/rest/api/2/myself', 'operation': {'key': 'jira:api2:GET:myself'}} if full
                   else {'key': 'jira:api2:GET:myself', 'method': 'GET', 'fullPath': '/rest/api/2/myself'})
            result = {'content': [{'type': 'text', 'text': json.dumps({'format': 1, 'operations': [hit]})}],
                      'isError': False}
        elif method == 'resources/list':
            result = {'resources': [{'uri': u} for u in list(TEXTS)[:3] + ['rab://llms-full.txt']]}
        elif method == 'resources/templates/list':
            result = {'resourceTemplates': [{'uriTemplate': 'rab://catalog/openapi/{module}'}]}
        elif method == 'resources/read' and params.get('uri') in TEXTS:
            result = {'contents': [{'uri': params['uri'], 'text': TEXTS[params['uri']]}]}
        elif method == 'prompts/list':
            result = {'prompts': [{'name': 'explore-endpoint-payload'}]}
        elif method == 'prompts/get':
            result = {'messages': [{'role': 'user', 'content': {
                'type': 'text', 'text': 'Explore ' + params['arguments']['query']}}]}
        if result is None:
            return error(-32601, 'Method not found: %s' % method)
        return {'jsonrpc': '2.0', 'id': rid, 'result': result}

    def answer(body):
        if isinstance(body, list):
            if 'batch' in without:
                return 200, {'jsonrpc': '2.0', 'id': None, 'error': {
                    'code': -32600, 'message': 'Invalid Request: expected a JSON-RPC object'}}
            body = [a for a in map(one, body) if a is not None] or None
        else:
            body = one(body)
        return (202, None) if body is None else (200, body)

    return answer


class ProtocolChecksTest(unittest.TestCase):
    NEW = {
        'notification': 'PAT a request without an id answers 202 with no body',
        'batch': 'PAT a JSON-RPC batch of two requests is answered with an array of their two answers',
        'argument': 'PAT tools/call with an argument of the wrong type (limit: "") is JSON-RPC error -32602 naming it',
        'fields': 'PAT tools/call(search_operations, fields=full) is accepted and answers whole operations',
    }

    def test_every_check_passes_on_what_the_plugin_answers(self):
        code, lines = run_main(plugin())
        self.assertEqual([ln for ln in lines[:-1] if not ln.startswith('PASS ')], [])
        self.assertEqual(code, 0)
        for name in self.NEW.values():
            self.assertIn('PASS ' + name, lines)
        self.assertIn('PASS PAT notifications/initialized answers 202 with no body', lines)

    def test_each_new_check_fails_on_a_server_without_its_change(self):
        for change, name in self.NEW.items():
            code, lines = run_main(plugin(without=(change,)))
            failed = [ln.split(' -- ')[0] for ln in lines if ln.startswith('FAIL ')]
            self.assertEqual(failed, ['FAIL ' + name], change)
            self.assertEqual(code, 1)


class TargetTest(unittest.TestCase):
    """Which instance it checks, and what it says when that instance does not answer."""

    def test_the_url_is_rab_url_else_the_product_sh_instance_of_rab_product(self):
        self.assertEqual(mcp_pat_check.default_url({}), 'http://localhost:2992/jira')
        self.assertEqual(mcp_pat_check.default_url({'RAB_PRODUCT': 'confluence'}), 'http://localhost:1992/confluence')
        self.assertEqual(mcp_pat_check.default_url({'RAB_PRODUCT': 'Jira'}), 'http://localhost:2992/jira')
        self.assertEqual(mcp_pat_check.default_url({'RAB_PRODUCT': 'confluence', 'RAB_URL': 'http://localhost:9/x'}),
                         'http://localhost:9/x')

    def test_an_unknown_product_is_refused_with_exit_code_2(self):
        err = io.StringIO()
        with mock.patch.object(sys, 'argv', ['mcp_pat_check.py']), \
                mock.patch.dict(os.environ, {'RAB_PRODUCT': 'bamboo'}, clear=True), contextlib.redirect_stderr(err):
            self.assertEqual(mcp_pat_check.main(), 2)
        self.assertIn('RAB_PRODUCT', err.getvalue())

    def test_an_instance_that_does_not_answer_is_exit_code_2_without_a_traceback(self):
        with socket.socket() as s:   # a port nothing listens on: bound, never listening
            s.bind(('127.0.0.1', 0))
            url = 'http://127.0.0.1:%d/jira' % s.getsockname()[1]
            for extra in ([], ['--pat', 'stub-token']):   # the first call creates the PAT, or is initialize
                out, err = io.StringIO(), io.StringIO()
                with mock.patch.object(sys, 'argv', ['mcp_pat_check.py', '--url', url] + extra), \
                        contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                    self.assertEqual(mcp_pat_check.main(), 2, extra)
                self.assertRegex(err.getvalue(), r'^FAIL %s does not answer: ' % re.escape(url), extra)
                self.assertNotIn('Traceback', err.getvalue() + out.getvalue())


if __name__ == '__main__':
    unittest.main()
