"""Offline check of mcp_pat_check.py itself: its main() against a loopback stub of the MCP endpoint."""

import contextlib
import http.server
import io
import json
import os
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


if __name__ == '__main__':
    unittest.main()
