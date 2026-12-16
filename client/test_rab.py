import base64
import http.server
import io
import json
import os
import re
import socket
import subprocess
import sys
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from contextlib import redirect_stderr, redirect_stdout

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rab  # noqa: E402


class RecordingHandler(http.server.BaseHTTPRequestHandler):
    requests = []
    next_response = None
    queued = []

    def log_message(self, format, *args):  # noqa: A002
        return

    def _handle(self, method: str) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        raw_body = self.rfile.read(length) if length > 0 else b""
        RecordingHandler.requests.append(
            {
                "method": method,
                "path": self.path,
                "headers": {k.lower(): v for k, v in self.headers.items()},
                "body": raw_body.decode("utf-8", "replace"),
            }
        )
        if RecordingHandler.queued:
            status, ctype, payload, extra = RecordingHandler.queued.pop(0)
        else:
            status, ctype, payload, extra = (
                RecordingHandler.next_response
                if RecordingHandler.next_response
                else (200, "application/json", '{"ok":true}', {})
            )
            RecordingHandler.next_response = None
        self.send_response(status)
        if ctype:
            self.send_header("Content-Type", ctype)
        for k, v in extra.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(payload.encode("utf-8"))

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")


class RabClientTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RecordingHandler)
        cls.port = cls.server.server_port
        cls.base_url = f"http://127.0.0.1:{cls.port}/jira"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self) -> None:
        RecordingHandler.requests.clear()
        RecordingHandler.next_response = None
        RecordingHandler.queued = []

    def test_pat_auth_and_brief_with_node_header(self) -> None:
        RecordingHandler.next_response = (
            200,
            "text/plain;charset=utf-8",
            "REST API Browser Jira 11.3.13 | node=NODE-1 | liveScalpel=true\n",
            {"X-Node-Id": "NODE-1"},
        )
        client = rab.RabClient(self.base_url, token="pat-secret")
        out = client.brief(top=5)
        self.assertIn("node=NODE-1", out)
        self.assertEqual(client.last_node, "NODE-1")
        req = RecordingHandler.requests[0]
        self.assertEqual(req["path"], "/jira/rest/restbrowser/1/catalog/brief?top=5")
        self.assertEqual(req["headers"]["authorization"], "Bearer pat-secret")

    def test_basic_auth_post_xsrf_and_sticky_cookie(self) -> None:
        RecordingHandler.next_response = (
            200,
            "text/markdown;charset=utf-8",
            "# Context\n",
            {"Set-Cookie": "JSESSIONID=sticky123; Path=/jira"},
        )
        client = rab.RabClient(self.base_url, user="admin", password="pw")
        res = client.context(op="jira:api2:GET:serverInfo", max_chars=2500)
        self.assertEqual(res, "# Context\n")
        req = RecordingHandler.requests[0]
        expected_basic = "Basic " + base64.b64encode(b"admin:pw").decode("ascii")
        self.assertEqual(req["headers"]["authorization"], expected_basic)
        self.assertEqual(req["headers"]["x-atlassian-token"], "no-check")
        body = json.loads(req["body"])
        self.assertEqual(body["op"], "jira:api2:GET:serverInfo")
        self.assertEqual(body["maxChars"], 2500)
        self.assertEqual(body["format"], "markdown")

        # Follow-up request reuses sticky JSESSIONID cookie
        RecordingHandler.next_response = (200, "application/json", '{"headers":[]}', {})
        client.echo()
        self.assertIn("JSESSIONID=sticky123", RecordingHandler.requests[1]["headers"].get("cookie", ""))

    def test_error_parsing_raises_rab_error(self) -> None:
        RecordingHandler.next_response = (
            403,
            "application/json",
            '{"error":"system-admin-only","hint":"Use a sysadmin PAT"}',
            {},
        )
        client = rab.RabClient(self.base_url, token="t")
        with self.assertRaises(rab.RabError) as ctx:
            client.source(class_name="com.example.Foo")
        self.assertEqual(ctx.exception.status, 403)
        self.assertEqual(ctx.exception.code, "system-admin-only")
        self.assertIn("sysadmin PAT", str(ctx.exception))

    def test_traced_get_then_follows_the_request_log_until_done(self) -> None:
        RecordingHandler.queued = [
            (200, "application/json", '{"ok":true}', {}),
            (200, "application/json", json.dumps({"request": "x", "known": True, "running": True, "next": 120, "done": False,
                                                   "entries": [{"level": "WARN", "time": "t1", "text": "first"}]}), {}),
            (200, "application/json", json.dumps({"request": "x", "known": True, "running": False, "next": 300, "done": True,
                                                   "matchedBy": "request-id", "file": "atlassian-jira.log",
                                                   "entries": [{"level": "ERROR", "time": "t2", "text": "second"}]}), {}),
        ]
        client = rab.RabClient(self.base_url, token="t")
        rid, status = client.traced_get("/rest/api/2/myself")
        self.assertEqual(status, 200)
        sent = RecordingHandler.requests[0]
        self.assertEqual(sent["method"], "GET")
        self.assertEqual(sent["path"], "/jira/rest/api/2/myself")
        self.assertEqual(sent["headers"]["x-rab-request-id"], rid)
        self.assertRegex(rid, r"^[0-9a-f]{32}$")

        slept = []
        res = client.follow_log(rid, polls=5, sleep=slept.append)
        self.assertEqual([e["text"] for e in res["entries"]], ["first", "second"])
        self.assertTrue(res["done"])
        self.assertEqual(len(slept), 1)
        self.assertEqual(RecordingHandler.requests[1]["path"], f"/jira/rest/restbrowser/1/log?request={rid}")
        self.assertEqual(RecordingHandler.requests[2]["path"], f"/jira/rest/restbrowser/1/log?request={rid}&after=120")
        text = rab.format_log(res, status)
        self.assertIn("answered 200 · matched by request-id · file atlassian-jira.log", text)
        self.assertIn("ERROR\tt2\tsecond", text)

        with self.assertRaises(ValueError):
            client.traced_get("https://elsewhere.example/rest/api/2/myself")
        with self.assertRaises(ValueError):
            client.traced_get("rest/api/2/myself")

    def test_log_cli_reads_a_known_request_and_says_when_another_node_served_it(self) -> None:
        RecordingHandler.next_response = (200, "application/json", json.dumps(
            {"request": "abcdef12", "known": False, "done": True, "note": "This node did not see this request."}), {})
        old = dict(os.environ)
        try:
            os.environ["RAB_URL"] = self.base_url
            os.environ["RAB_TOKEN"] = "t"
            out = io.StringIO()
            with redirect_stdout(out):
                code = rab.main(["log", "--request", "abcdef12"])
            self.assertEqual(code, 0)
            self.assertEqual(RecordingHandler.requests[0]["path"], "/jira/rest/restbrowser/1/log?request=abcdef12")
            self.assertIn("Note: This node did not see this request.", out.getvalue())
            self.assertNotIn("(no log lines)", out.getvalue())
        finally:
            os.environ.clear()
            os.environ.update(old)

    def test_rejects_mixed_credentials_and_empty_url(self) -> None:
        with self.assertRaises(ValueError):
            rab.RabClient("", token="t")
        with self.assertRaises(ValueError):
            rab.RabClient(self.base_url, user="admin", token="t")

    def test_clip_output_respects_limit_and_unlimited(self) -> None:
        self.assertEqual(rab.clip_output("abc", 0), "abc")
        clipped = rab.clip_output("x" * 200, 50)
        self.assertIn("truncated 150 chars", clipped)

    def test_from_env_and_cli_dispatch_mcp_and_search(self) -> None:
        old = os.environ.copy()
        try:
            os.environ["RAB_URL"] = self.base_url
            os.environ["RAB_TOKEN"] = "env-token"
            RecordingHandler.next_response = (
                200,
                "text/markdown",
                "| op |\n|---|\n| jira:api2:GET:issue/{} |\n",
                {},
            )
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = rab.main(["--max-chars", "100", "search", "issue", "--method", "GET", "--limit", "5"])
            self.assertEqual(rc, 0)
            self.assertIn("jira:api2:GET:issue", buf.getvalue())
            parsed = urllib.parse.urlparse(RecordingHandler.requests[0]["path"])
            qs = urllib.parse.parse_qs(parsed.query)
            self.assertEqual(qs["q"], ["issue"])
            self.assertEqual(qs["method"], ["GET"])
            self.assertEqual(qs["limit"], ["5"])
            self.assertEqual(qs["format"], ["markdown"])

            RecordingHandler.next_response = (
                200,
                "application/json",
                '{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}',
                {},
            )
            buf2 = io.StringIO()
            with redirect_stdout(buf2):
                rc2 = rab.main(["mcp", "tools/call", "--name", "get_catalog_summary", "--args", '{"format":"brief"}'])
            self.assertEqual(rc2, 0)
            sent = json.loads(RecordingHandler.requests[1]["body"])
            self.assertEqual(sent["method"], "tools/call")
            self.assertEqual(sent["params"]["name"], "get_catalog_summary")
            self.assertEqual(sent["params"]["arguments"]["format"], "brief")

            RecordingHandler.next_response = (401, "application/json", '{"error":"login-required"}', {})
            err = io.StringIO()
            with redirect_stderr(err):
                rc3 = rab.main(["brief"])
            self.assertEqual(rc3, 1)
            self.assertIn("401 login-required", err.getvalue())
        finally:
            os.environ.clear()
            os.environ.update(old)

    def test_from_env_precedence_and_search_graph_cli_flags(self) -> None:
        old = os.environ.copy()
        try:
            os.environ["RAB_URL"] = self.base_url
            os.environ["RAB_USER"] = "envuser"
            os.environ["RAB_PASSWORD"] = "envpass"

            # Explicit CLI token overrides RAB_USER/RAB_PASSWORD without ValueError
            RecordingHandler.next_response = (200, "text/plain", "ok\n", {})
            with redirect_stdout(io.StringIO()):
                rc = rab.main(["--token", "cli-pat", "brief"])
            self.assertEqual(rc, 0)
            self.assertEqual(RecordingHandler.requests[0]["headers"]["authorization"], "Bearer cli-pat")

            # Explicit CLI user/password overrides RAB_TOKEN
            os.environ["RAB_TOKEN"] = "env-pat"
            RecordingHandler.next_response = (200, "text/plain", "ok\n", {})
            with redirect_stdout(io.StringIO()):
                rc2 = rab.main(["--user", "cliuser", "--password", "clipass", "brief"])
            self.assertEqual(rc2, 0)
            expected_basic = "Basic " + base64.b64encode(b"cliuser:clipass").decode("ascii")
            self.assertEqual(RecordingHandler.requests[1]["headers"]["authorization"], expected_basic)

            # When both RAB_TOKEN and RAB_USER exist without CLI flags, RAB_TOKEN wins cleanly
            c = rab.RabClient.from_env()
            self.assertEqual(c._auth_header, "Bearer env-pat")

            # search --deprecated & graph extra flags
            RecordingHandler.next_response = (200, "text/markdown", "# ops\n", {})
            with redirect_stdout(io.StringIO()):
                rc3 = rab.main(["search", "issue", "--deprecated", "true"])
            self.assertEqual(rc3, 0)
            qs3 = urllib.parse.parse_qs(urllib.parse.urlparse(RecordingHandler.requests[2]["path"]).query)
            self.assertEqual(qs3["deprecated"], ["true"])

            RecordingHandler.next_response = (200, "application/json", '{"nodes":[]}', {})
            with redirect_stdout(io.StringIO()):
                rc4 = rab.main([
                    "graph", "--class", "com.example.Demo", "--include-sources",
                    "--decompiler", "cfr", "--include-jdk", "--exclude-libraries",
                ])
            self.assertEqual(rc4, 0)
            qs4 = urllib.parse.parse_qs(urllib.parse.urlparse(RecordingHandler.requests[3]["path"]).query)
            self.assertEqual(qs4["includeSources"], ["true"])
            self.assertEqual(qs4["decompiler"], ["cfr"])
            self.assertEqual(qs4["includeJdk"], ["true"])
            self.assertEqual(qs4["excludeLibraries"], ["true"])
        finally:
            os.environ.clear()
            os.environ.update(old)

    def test_resolve_cli_does_not_clobber_base_url(self) -> None:
        old = os.environ.copy()
        try:
            for k in ("RAB_URL", "RAB_USER", "RAB_PASSWORD", "RAB_TOKEN"):
                os.environ.pop(k, None)

            RecordingHandler.next_response = (200, "text/markdown", "# resolved\n", {})
            with redirect_stdout(io.StringIO()):
                rc1 = rab.main(["--url", self.base_url, "resolve", "/rest/api/2/serverInfo", "--method", "GET"])
            self.assertEqual(rc1, 0)
            p1 = urllib.parse.urlparse(RecordingHandler.requests[0]["path"])
            self.assertEqual(p1.path, "/jira/rest/restbrowser/1/catalog/resolve")
            qs1 = urllib.parse.parse_qs(p1.query)
            self.assertEqual(qs1["url"], ["/rest/api/2/serverInfo"])
            self.assertEqual(qs1["method"], ["GET"])

            os.environ["RAB_URL"] = self.base_url
            RecordingHandler.next_response = (200, "text/markdown", "# resolved\n", {})
            with redirect_stdout(io.StringIO()):
                rc2 = rab.main(["resolve", "/rest/api/2/serverInfo"])
            self.assertEqual(rc2, 0)
            p2 = urllib.parse.urlparse(RecordingHandler.requests[1]["path"])
            self.assertEqual(p2.path, "/jira/rest/restbrowser/1/catalog/resolve")
            qs2 = urllib.parse.parse_qs(p2.query)
            self.assertEqual(qs2["url"], ["/rest/api/2/serverInfo"])
        finally:
            os.environ.clear()
            os.environ.update(old)

    def _run_cli(self, argv, *, status=200, ctype="application/json", payload='{"ok":true}'):
        RecordingHandler.requests.clear()
        RecordingHandler.next_response = (status, ctype, payload, {})
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = rab.main(argv)
        self.assertEqual(rc, 0, f"argv={argv!r}")
        req = RecordingHandler.requests[0]
        parsed = urllib.parse.urlparse(req["path"])
        return buf.getvalue(), req, parsed.path, urllib.parse.parse_qs(parsed.query)

    def test_remaining_cli_subcommands_dispatch_and_format(self) -> None:
        old = os.environ.copy()
        try:
            os.environ["RAB_URL"] = self.base_url
            os.environ["RAB_TOKEN"] = "cli-pat"

            _, _, path, qs = self._run_cli(["catalog"])
            self.assertEqual(path, "/jira/rest/restbrowser/1/catalog")
            self.assertEqual(qs, {})

            _, _, path, qs = self._run_cli(["openapi"])
            self.assertEqual(path, "/jira/rest/restbrowser/1/openapi")
            self.assertEqual(qs, {})

            _, _, path, qs = self._run_cli(["openapi", "--module", "jira:api2", "--no-schemas", "--depth", "1"])
            self.assertEqual(path, "/jira/rest/restbrowser/1/catalog/openapi")
            self.assertEqual(qs, {"module": ["jira:api2"], "includeSchemas": ["false"], "schemaDepth": ["1"]})

            _, req, path, _ = self._run_cli(
                [
                    "--max-chars", "900", "context",
                    "--url", "/rest/api/2/serverInfo", "--method", "GET",
                    "--depth", "2", "--max-lines", "50", "--no-schemas", "--no-impls", "--no-source", "--decompiler", "cfr",
                ],
                ctype="text/markdown",
                payload="# ctx\n",
            )
            self.assertEqual(req["method"], "POST")
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/context")
            self.assertEqual(
                json.loads(req["body"]),
                {
                    "schemaDepth": 2,
                    "maxLines": 50,
                    "includeSchemas": False,
                    "includeImplementations": False,
                    "includeSource": False,
                    "lineNumbers": True,
                    "decompiler": "cfr",
                    "format": "markdown",
                    "url": "/rest/api/2/serverInfo",
                    "method": "GET",
                    "maxChars": 900,
                },
            )

            _, _, path, qs = self._run_cli(
                ["operation", "jira:api2:GET:serverInfo", "--scope", "class", "--decompiler", "cfr", "--view", "full", "--start-line", "5", "--max-lines", "20"],
                ctype="text/markdown",
                payload="# op\n",
            )
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/operation")
            self.assertEqual(
                qs,
                {
                    "op": ["jira:api2:GET:serverInfo"],
                    "scope": ["class"],
                    "decompiler": ["cfr"],
                    "view": ["full"],
                    "startLine": ["5"],
                    "maxLines": ["20"],
                    "lineNumbers": ["true"],
                    "format": ["markdown"],
                },
            )

            _, _, path, qs = self._run_cli(
                ["class", "--class", "com.example.Demo", "--from-bundle", "7", "--view", "full", "--outline", "--impls"],
                ctype="text/markdown",
                payload="# class\n",
            )
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/class")
            self.assertEqual(
                qs,
                {
                    "class": ["com.example.Demo"],
                    "fromBundle": ["7"],
                    "view": ["full"],
                    "outline": ["true"],
                    "includeImplementations": ["true"],
                    "format": ["markdown"],
                },
            )

            _, req, path, qs = self._run_cli(
                ["source", "--class", "com.example.Demo", "--method", "run", "--scope", "method", "--decompiler", "cfr", "--text"],
                ctype="text/plain",
                payload="void run() {}\n",
            )
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/source")
            self.assertEqual(qs["format"], ["text"])
            self.assertEqual(req["headers"]["accept"], "text/plain")

            _, _, path, qs = self._run_cli(
                ["schema", "--class", "com.example.Dto", "--depth", "2", "--no-example"],
                ctype="text/markdown",
                payload="# schema\n",
            )
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/schema")
            self.assertEqual(qs, {"class": ["com.example.Dto"], "depth": ["2"], "includeExample": ["false"], "format": ["markdown"]})

            impl_json = json.dumps(
                {
                    "target": "com.example.Svc",
                    "serviceCount": 1,
                    "implementationCount": 1,
                    "bundleId": 5,
                    "osgiServices": [{"serviceId": 9, "bundleId": 5, "plugin": "com.example.app", "beanName": "svc", "objectClass": ["com.example.Svc"]}],
                    "implementations": [{"class": "com.example.SvcImpl", "via": "class", "bundleId": 5, "plugin": "com.example.app"}],
                }
            )
            out, _, path, qs = self._run_cli(["impls", "--class", "com.example.Svc", "--bundle-id", "5", "--include-abstract", "--limit", "10"], payload=impl_json)
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/implementations")
            self.assertEqual(qs, {"class": ["com.example.Svc"], "bundleId": ["5"], "includeAbstract": ["true"], "limit": ["10"]})
            self.assertIn("SERVICE\tid=9", out)
            self.assertIn("IMPL\tcom.example.SvcImpl", out)

            out_json, _, _, _ = self._run_cli(["--json", "impls", "--class", "com.example.Svc"], payload=impl_json)
            self.assertEqual(json.loads(out_json)["bundleId"], 5)

            caller_json = json.dumps({"target": "com.example.Svc", "method": "ping", "count": 1, "scannedClasses": 4, "results": [{"class": "com.example.Web", "bundleId": 5, "plugin": "com.example.app", "calls": ["ping()"]}]})
            out, _, path, qs = self._run_cli(["callers", "--class", "com.example.Svc", "--method", "ping", "--package-prefix", "com.example", "--limit", "15"], payload=caller_json)
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/callers")
            self.assertEqual(qs, {"class": ["com.example.Svc"], "method": ["ping"], "packagePrefix": ["com.example"], "limit": ["15"]})
            self.assertIn("com.example.Web", out)

            listeners_json = json.dumps({
                "event": "com.example.IssueEvent", "count": 1, "scannedClasses": 40, "scannedBundles": 3,
                "eventTypes": ["com.example.IssueEvent", "java.lang.Object"],
                "note": "Listeners inside the host application itself are not listed.",
                "results": [{"class": "com.example.Watcher", "bundleId": 7, "plugin": "com.example.app",
                             "methods": [{"method": "onIssue(Lcom/example/IssueEvent;)V", "event": "com.example.IssueEvent", "via": "atlassian-event"}]}],
            })
            out, _, path, qs = self._run_cli(["listeners", "--class", "com.example.IssueEvent", "--plugin", "com.example.app"], payload=listeners_json)
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/listeners")
            self.assertEqual(qs, {"class": ["com.example.IssueEvent"], "plugin": ["com.example.app"], "limit": ["50"]})
            self.assertIn("com.example.Watcher.onIssue\tevent=com.example.IssueEvent\tvia=atlassian-event\tbundle=7", out)
            self.assertIn("note: Listeners inside the host application", out)
            _, _, _, qs = self._run_cli(["listeners", "--class", "com.example.IssueEvent", "--exact"], payload=listeners_json)
            self.assertEqual(qs["includeSupertypes"], ["false"])

            package_json = json.dumps({
                "package": "com.example.lib",
                "exporters": [{"bundleId": 5, "bundle": "com.example.lib 2.3.0", "version": "2.3.0", "importers": 2,
                               "importedBy": [{"id": 7, "symbolicName": "app.seven", "version": "1.0.0"}],
                               "library": {"groupId": "com.example", "artifactId": "lib", "version": "2.3.0", "from": "pom.properties"}},
                              {"bundleId": 0, "bundle": "org.apache.felix.framework 7.0.5", "host": True, "version": "1.0.0", "importers": 1, "importedBy": []}],
                "privateCopies": {"count": 1, "bundles": [{"bundleId": 9, "bundle": "app.nine 1.0.0", "classes": 2}]},
                "fromBundle": {"bundleId": 7, "bundle": "app.seven 1.0.0", "sees": "imports",
                               "provider": {"id": 5, "symbolicName": "com.example.lib", "version": "2.3.0"}, "version": "2.3.0"},
                "classes": {"from": "bundle 5 (com.example.lib)", "count": 2, "truncated": False, "names": ["com.example.lib.A", "com.example.lib.B"]},
            })
            out, _, path, qs = self._run_cli(["package", "--name", "com.example.lib", "--from-bundle", "7"], payload=package_json)
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/package")
            self.assertEqual(qs, {"name": ["com.example.lib"], "fromBundle": ["7"], "limit": ["100"]})
            self.assertIn("EXPORT\tversion=2.3.0\tbundle=5 com.example.lib 2.3.0\tplugin=-\timporters=2 (7 app.seven 1.0.0)\tlibrary=com.example:lib:2.3.0", out)
            self.assertIn("\thost\t", out)
            self.assertIn("PRIVATE\tbundle=9 app.nine 1.0.0", out)
            self.assertIn("FROM\tbundle=7 app.seven 1.0.0\tsees=imports\tprovider=5 com.example.lib 2.3.0\tversion=2.3.0", out)
            self.assertIn("  com.example.lib.B", out)

            grep_json = json.dumps({"query": "secretToken", "count": 1, "scannedClasses": 3, "results": [{"class": "com.example.Auth", "bundleId": 5, "plugin": "com.example.app", "matches": ["secretToken"]}]})
            out, _, path, qs = self._run_cli(["grep", "secretToken", "--bundle-id", "5", "--plugin", "com.example.app", "--package-prefix", "com.example", "--case-sensitive", "--limit", "12"], payload=grep_json)
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/grep")
            self.assertEqual(qs, {"q": ["secretToken"], "bundleId": ["5"], "plugin": ["com.example.app"], "packagePrefix": ["com.example"], "caseSensitive": ["true"], "includeUtf8": ["true"], "limit": ["12"]})
            self.assertIn("com.example.Auth", out)

            _, _, path, qs = self._run_cli(["resource", "--bundle-id", "42", "--prefix", "templates/", "--limit", "10"], ctype="text/markdown", payload="# files\n")
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/resource")
            self.assertEqual(qs, {"bundleId": ["42"], "prefix": ["templates/"], "maxLines": ["200"], "lineNumbers": ["true"], "limit": ["10"], "format": ["markdown"]})

            _, _, path, qs = self._run_cli(["--json", "resource", "--bundle-id", "42", "--path", "atlassian-plugin.xml", "--start-line", "1", "--max-lines", "50"])
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/resource")
            self.assertNotIn("format", qs)
            self.assertEqual(qs["path"], ["atlassian-plugin.xml"])

            _, _, path, qs = self._run_cli(["plugin", "com.example.app", "--view", "full"])
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/plugin")
            self.assertEqual(qs, {"key": ["com.example.app"], "view": ["full"]})

            out_env, _, path, qs = self._run_cli(
                ["env", "--format", "brief", "--max-chars", "220"],
                ctype="text/plain",
                payload="# Environment: Jira\n" + ("x" * 300),
            )
            self.assertEqual(path, "/jira/rest/restbrowser/1/environment")
            self.assertEqual(qs, {"format": ["brief"]})
            self.assertIn("truncated", out_env)

            _, _, path, qs = self._run_cli(
                ["plugins", "--q", "acme", "--origin", "user", "--enabled", "true", "--limit", "20", "--format", "json"],
                payload='{"plugins":[]}',
            )
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/plugins")
            self.assertEqual(qs, {"q": ["acme"], "origin": ["user"], "enabled": ["true"], "limit": ["20"]})

            _, _, path, qs = self._run_cli(
                ["filters", "--url", "/rest/api/2/issue", "--plugin", "com.example.app", "--include-rest", "--limit", "25"],
                ctype="text/markdown",
                payload="# Servlet Filters\n",
            )
            self.assertEqual(path, "/jira/rest/restbrowser/1/code/filters")
            self.assertEqual(
                qs,
                {"url": ["/rest/api/2/issue"], "plugin": ["com.example.app"], "includeRest": ["true"], "limit": ["25"], "format": ["markdown"]},
            )

            _, _, path, _ = self._run_cli(["echo"])
            self.assertEqual(path, "/jira/rest/restbrowser/1/echo")

            _, req, path, _ = self._run_cli(["mcp", "resources/read", "--uri", "rab://catalog/brief"])
            self.assertEqual(path, "/jira/rest/restbrowser/1/mcp")
            self.assertEqual(json.loads(req["body"])["params"], {"uri": "rab://catalog/brief"})

            _, req, _, _ = self._run_cli(["mcp", "prompts/get", "--name", "explore-endpoint-payload", "--args", '{"query":"issue"}'])
            self.assertEqual(json.loads(req["body"])["params"], {"name": "explore-endpoint-payload", "arguments": {"query": "issue"}})

            _, req, _, _ = self._run_cli(["mcp", "tools/list", "--params", "{}"])
            self.assertEqual(json.loads(req["body"])["params"], {})
        finally:
            os.environ.clear()
            os.environ.update(old)

    def _cli(self, argv, *responses):
        """Runs the CLI against queued answers; returns (exit code, stdout, stderr)."""
        RecordingHandler.requests.clear()
        RecordingHandler.queued = list(responses)
        old = os.environ.copy()
        out, err = io.StringIO(), io.StringIO()
        try:
            for k in ("RAB_USER", "RAB_PASSWORD"):
                os.environ.pop(k, None)
            os.environ["RAB_URL"] = self.base_url
            os.environ["RAB_TOKEN"] = "pat-secret"
            with redirect_stdout(out), redirect_stderr(err):
                rc = rab.main(argv)
        finally:
            os.environ.clear()
            os.environ.update(old)
        return rc, out.getvalue(), err.getvalue()

    def test_redirect_to_another_origin_is_refused_and_keeps_the_token(self) -> None:
        other = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RecordingHandler)
        threading.Thread(target=other.serve_forever, daemon=True).start()
        try:
            idp = f"http://127.0.0.1:{other.server_port}/idp/login?SAMLRequest=abc"
            rc, out, err = self._cli(["brief"], (302, "text/html", "", {"Location": idp}))
            self.assertEqual(rc, 1)
            self.assertEqual(out, "")
            self.assertIn("redirect", err)
            self.assertIn(f"127.0.0.1:{other.server_port}/idp/login", err)
            self.assertNotIn("SAMLRequest", err)
            self.assertEqual(len(RecordingHandler.requests), 1, "the other origin got no request")

            # The same host and port over another scheme is another origin too.
            RecordingHandler.queued = [(301, "text/plain", "", {"Location": "https://127.0.0.1:%d/jira/x" % self.port})]
            with self.assertRaises(rab.RabError) as ctx:
                rab.RabClient(self.base_url, token="t").echo()
            self.assertEqual(ctx.exception.code, "cross-origin-redirect")
        finally:
            other.shutdown()
            other.server_close()

    def test_redirect_within_the_instance_is_followed(self) -> None:
        RecordingHandler.queued = [
            (302, "text/plain", "", {"Location": "/jira/rest/restbrowser/1/echo2"}),
            (200, "application/json", '{"headers":[]}', {}),
        ]
        res = rab.RabClient(self.base_url, token="t").echo()
        self.assertEqual(res, {"headers": []})
        self.assertEqual(RecordingHandler.requests[1]["path"], "/jira/rest/restbrowser/1/echo2")
        self.assertEqual(RecordingHandler.requests[1]["headers"]["authorization"], "Bearer t")

    def test_a_redirect_that_is_not_followed_is_an_error_not_an_answer(self) -> None:
        moved = "/jira/rest/restbrowser/1/moved?os_destination=secret"
        shown = f"http://127.0.0.1:{self.port}/jira/rest/restbrowser/1/moved"

        # urllib does not send a POST again after a 307: the redirect itself comes back.
        for argv in (["context", "--op", "x"], ["mcp", "notifications/initialized"], ["batch", "a.B"]):
            rc, out, err = self._cli(argv, (307, "text/plain", "Temporary Redirect", {"Location": moved}))
            self.assertEqual(rc, 1, argv)
            self.assertEqual(out, "", argv)
            self.assertIn("HTTP 307 redirect", err)
            self.assertIn(f"to {shown};", err)
            self.assertNotIn("os_destination", err)
            self.assertEqual(len(RecordingHandler.requests), 1, "not followed")

        # Before Python 3.11 urllib has no handler for 308 at all, so the case the message names came back
        # as an answer.
        https = "https://127.0.0.1:%d/jira/rest/restbrowser/1/code/context" % self.port
        base = urllib.request.HTTPRedirectHandler
        handler_308 = base.__dict__.get("http_error_308")
        if handler_308 is not None:
            del base.http_error_308
        try:
            rc, out, err = self._cli(["brief"], (308, "text/plain", "Permanent Redirect", {"Location": https}))
        finally:
            if handler_308 is not None:
                base.http_error_308 = handler_308
        self.assertEqual(rc, 1)
        self.assertEqual(out, "")
        self.assertIn("HTTP 308 redirect", err)
        self.assertIn("another origin", err)
        self.assertIn("pass the https URL as --url", err)

        # No Location to follow, and a 304 nobody asked for: with or without a body that looks like an answer.
        for argv, status, body in (
            (["brief"], 302, "Found"),
            (["brief"], 304, ""),
            (["--json", "catalog"], 302, '{"modules":[]}'),
            (["--json", "catalog"], 300, '{"modules":[]}'),
        ):
            rc, out, err = self._cli(argv, (status, "application/json" if body.startswith("{") else "text/plain", body, {}))
            self.assertEqual(rc, 1, (argv, status))
            self.assertEqual(out, "", (argv, status))
            self.assertIn(f"HTTP {status} ", err)

        RecordingHandler.queued = [(307, "text/plain", "", {"Location": moved})]
        with self.assertRaises(rab.RabError) as ctx:
            rab.RabClient(self.base_url, token="t").context(op="x")
        self.assertEqual((ctx.exception.status, ctx.exception.code), (307, "redirect-not-followed"))

    def test_a_location_that_is_no_url_is_the_servers_fault_not_a_usage_error(self) -> None:
        # urllib follows 302, refuses 307 to a POST and has no handler for 300: each read the Location elsewhere.
        for argv, status in ((["brief"], 302), (["context", "--op", "x"], 307), (["brief"], 300)):
            for location in ("http://127.0.0.1:abc/x?token=secret", "http://[::1/x"):
                rc, out, err = self._cli(argv, (status, "text/plain", "", {"Location": location}))
                self.assertEqual(rc, 1, (status, location, err))
                self.assertEqual(out, "")
                self.assertNotIn("usage error", err)
                self.assertIn(f"rab error: HTTP {status} redirect", err)
                self.assertIn(location.split("?")[0], err)
                self.assertNotIn("secret", err)

        RecordingHandler.queued = [(302, "text/plain", "", {"Location": "http://127.0.0.1:abc/x"})]
        with self.assertRaises(rab.RabError) as ctx:
            rab.RabClient(self.base_url, token="t").echo()
        self.assertEqual((ctx.exception.status, ctx.exception.code), (302, "bad-redirect"))

    def test_html_login_page_is_an_error_not_an_answer(self) -> None:
        page = "<!DOCTYPE html><html><body>Log in</body></html>"
        rc, out, err = self._cli(["brief"], (200, "text/html;charset=UTF-8", page, {}))
        self.assertEqual(rc, 1)
        self.assertEqual(out, "")
        self.assertIn("HTML page", err)
        rc, out, err = self._cli(["--json", "catalog"], (200, "text/html", page, {}))
        self.assertEqual(rc, 1)
        self.assertIn("HTML page", err)

    def test_html_page_without_its_content_type_is_an_error_too(self) -> None:
        # A proxy's page with no Content-Type, or a wrong one: the body says what it is.
        for ctype in ("", "text/plain", "application/json"):
            for page in ("<!DOCTYPE html><html><body>Log in</body></html>", "\r\n  <HTML lang=\"en\"><head>", "\ufeff<!doctype html>"):
                for argv in (["brief"], ["--json", "catalog"], ["mcp", "notifications/initialized"]):
                    rc, out, err = self._cli(argv, (200, ctype, page, {}))
                    self.assertEqual(rc, 1, (ctype, page, argv))
                    self.assertEqual(out, "")
                    self.assertIn("HTML page", err)

        RecordingHandler.queued = [(200, "text/plain", "<html><body>Log in</body></html>", {})]
        with self.assertRaises(rab.RabError) as ctx:
            rab.RabClient(self.base_url, token="t").brief()
        self.assertEqual(ctx.exception.code, "html-answer")

        # An answer that shows HTML further down, or only names it, is still an answer.
        for body in ("# index.html\n\n```html\n<!DOCTYPE html>\n<html></html>\n```\n", "html is not what this is\n", "<htm"):
            rc, out, _ = self._cli(["resource", "--bundle-id", "1", "--path", "index.html"], (200, "text/markdown", body, {}))
            self.assertEqual(rc, 0, body)
            self.assertEqual(out.strip(), body.strip())

    def test_json_output_is_never_cut(self) -> None:
        big = json.dumps({"tools": [{"name": "t%d" % i, "description": "x" * 50} for i in range(200)]})
        self.assertGreater(len(big), rab.DEFAULT_MAX_CHARS)
        rc, out, _ = self._cli(["--json", "classes", "Foo"], (200, "application/json", big, {}))
        self.assertEqual(rc, 0)
        self.assertEqual(json.loads(out), json.loads(big))
        rc, out, _ = self._cli(["openapi"], (200, "application/json", big, {}))
        self.assertEqual(rc, 0)
        json.loads(out)

        # An explicit cap the JSON does not fit: an error, and nothing half-printed.
        rc, out, err = self._cli(["--max-chars", "500", "openapi"], (200, "application/json", big, {}))
        self.assertEqual(rc, 2)
        self.assertEqual(out, "")
        self.assertIn("never cut", err)
        rc, out, _ = self._cli(["--max-chars", "0", "openapi"], (200, "application/json", big, {}))
        self.assertEqual(rc, 0)
        json.loads(out)

        # Text is still cut at the default cap.
        rc, out, _ = self._cli(["brief"], (200, "text/plain", "y" * 7000, {}))
        self.assertEqual(rc, 0)
        self.assertLess(len(out), 6200)
        self.assertTrue(out.rstrip().endswith("truncated 1001 chars; narrow query/flags or pass --max-chars 0]"))

    def test_piped_output_with_non_ansi_text_is_written_as_utf8(self) -> None:
        RecordingHandler.requests.clear()
        RecordingHandler.queued = [(200, "text/plain;charset=utf-8", "catalog → complete ✓\n", {})]
        env = dict(os.environ, RAB_URL=self.base_url, RAB_TOKEN="t", PYTHONIOENCODING="cp1252")
        for k in ("RAB_USER", "RAB_PASSWORD"):
            env.pop(k, None)
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rab.py")
        proc = subprocess.run([sys.executable, "-B", script, "brief"], env=env, capture_output=True, timeout=30)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stdout.decode("utf-8").strip(), "catalog → complete ✓")

    def test_path_with_a_space_is_quoted(self) -> None:
        RecordingHandler.queued = [(200, "application/json", "{}", {})]
        client = rab.RabClient(self.base_url, token="t")
        client.traced_get("/rest/api/2/search?jql=project = X&fields=*all")
        self.assertEqual(RecordingHandler.requests[0]["path"], "/jira/rest/api/2/search?jql=project%20=%20X&fields=*all")
        self.assertEqual(rab.quote_url("/a%20b/c?d=%2F+e"), "/a%20b/c?d=%2F+e")
        self.assertEqual(rab.quote_url("/café"), "/caf%C3%A9")

    def test_network_and_protocol_errors_exit_cleanly(self) -> None:
        # Nothing listens on a port that was just closed.
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        err = io.StringIO()
        with redirect_stderr(err), redirect_stdout(io.StringIO()):
            rc = rab.main(["--url", f"http://127.0.0.1:{port}/jira", "--token", "t", "brief"])
        self.assertEqual(rc, 1)
        self.assertIn("network error", err.getvalue())

        # A server that does not speak HTTP.
        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)

        def garbage() -> None:
            conn, _ = srv.accept()
            conn.recv(4096)
            conn.sendall(b"NOT-HTTP\r\n\r\n")
            conn.close()

        threading.Thread(target=garbage, daemon=True).start()
        err = io.StringIO()
        try:
            with redirect_stderr(err), redirect_stdout(io.StringIO()):
                rc = rab.main(["--url", f"http://127.0.0.1:{srv.getsockname()[1]}/jira", "--token", "t", "brief"])
        finally:
            srv.close()
        self.assertEqual(rc, 1)
        self.assertIn("error", err.getvalue())
        self.assertNotIn("usage error", err.getvalue())

    def test_callers_grep_and_impls_say_when_the_scan_was_cut(self) -> None:
        cut = {"truncated": True, "hint": "Narrow the scan with ?plugin={pluginKey}.", "note": "Reads up to 20000 classes in 4 s."}
        for fmt, data, row in (
            (rab.format_callers, {"target": "a.B", "count": 1, "scannedClasses": 20000,
                                  "results": [{"class": "a.Caller", "bundleId": 5, "calls": ["run()"]}]}, "a.Caller\t"),
            (rab.format_grep, {"query": "x", "count": 1, "scannedClasses": 20000,
                               "results": [{"class": "a.Hit", "bundleId": 5, "matches": ["x"]}]}, "a.Hit\t"),
            (rab.format_impls, {"target": "a.B", "serviceCount": 0, "implementationCount": 1, "bundleId": 5,
                                "implementations": [{"class": "a.Impl", "via": "class", "bundleId": 5}]}, "IMPL\ta.Impl\t"),
        ):
            lines = fmt({**data, **cut}).splitlines()
            self.assertTrue(lines[0].endswith(", truncated)"), lines[0])
            self.assertTrue(lines[1].startswith(row), lines[1])
            self.assertEqual(lines[2:], ["hint: " + cut["hint"], "note: " + cut["note"]])

            whole = fmt({**data, "truncated": False})
            self.assertNotIn("truncated", whole)
            self.assertEqual(len(whole.splitlines()), 2)

    def test_impls_say_how_many_classes_the_scan_read_when_the_server_says_so(self) -> None:
        data = {"target": "a.B", "serviceCount": 0, "implementationCount": 0, "bundleId": 5, "truncated": True}
        head = rab.format_impls({**data, "scannedClasses": 20000, "scannedBundles": 7}).splitlines()[0]
        self.assertTrue(head.endswith("bundle=5, scannedClasses=20000, scannedBundles=7, truncated)"), head)
        # an older server does not count the classes: nothing is made up for it
        self.assertNotIn("scannedClasses", rab.format_impls({**data, "scannedBundles": 7}))

    def test_classes_searches_class_names(self) -> None:
        payload = json.dumps({"format": 1, "query": "IssueServ", "limit": 5, "count": 1, "truncated": True,
                              "results": [{"class": "com.example.IssueService", "simpleName": "IssueService",
                                           "bundleId": 12, "bundle": "com.example.app 1.0", "plugin": "com.example.app"}]})
        rc, out, _ = self._cli(["classes", "IssueServ", "--limit", "5", "--bundle-id", "12"], (200, "application/json", payload, {}))
        self.assertEqual(rc, 0)
        parsed = urllib.parse.urlparse(RecordingHandler.requests[0]["path"])
        self.assertEqual(parsed.path, "/jira/rest/restbrowser/1/code/search")
        self.assertEqual(urllib.parse.parse_qs(parsed.query), {"q": ["IssueServ"], "limit": ["5"], "bundleId": ["12"]})
        self.assertIn("count=1, truncated", out)
        self.assertIn("com.example.IssueService\tbundle=12 com.example.app 1.0\tplugin=com.example.app", out)

    def test_batch_posts_classes_with_shared_defaults(self) -> None:
        payload = json.dumps({"format": 1, "count": 2, "truncated": False, "results": [
            {"requested": "com.example.A", "status": 200, "result": {
                "class": "com.example.A", "bundleId": 5, "decompiler": "Vineflower", "totalLines": 40,
                "startLine": 1, "endLine": 3, "truncated": True, "source": "class A {\n}\n"}},
            {"requested": "com.example.Missing", "status": 404, "result": {
                "error": "class-not-found", "hint": "Check the name", "suggestions": ["com.example.Mission"]}},
        ]})
        rc, out, _ = self._cli(
            ["batch", "com.example.A", "com.example.Missing", "--from-bundle", "5", "--decompiler", "cfr",
             "--max-lines", "3", "--line-numbers", "--schema"],
            (200, "application/json", payload, {}),
        )
        self.assertEqual(rc, 0)
        req = RecordingHandler.requests[0]
        self.assertEqual(req["method"], "POST")
        self.assertEqual(req["path"], "/jira/rest/restbrowser/1/code/batch")
        self.assertEqual(req["headers"]["x-atlassian-token"], "no-check")
        self.assertEqual(json.loads(req["body"]), {
            "classes": ["com.example.A", "com.example.Missing"], "fromBundle": 5, "decompiler": "cfr",
            "maxLines": 3, "lineNumbers": True, "includeSchema": True})
        self.assertIn("## com.example.A (status 200)", out)
        self.assertIn("lines 1-3 of 40 · truncated", out)
        self.assertIn("class A {", out)
        self.assertIn("error: class-not-found: Check the name", out)
        self.assertIn("suggestions: com.example.Mission", out)

        rc, _, _ = self._cli(["batch", "--items", '[{"op":"jira:api2:GET:serverInfo"},{"class":"a.B","scope":"method","method":"run"}]'],
                             (200, "application/json", '{"count":0,"results":[]}', {}))
        self.assertEqual(rc, 0)
        body = json.loads(RecordingHandler.requests[0]["body"])
        self.assertEqual(body["items"][1], {"class": "a.B", "scope": "method", "method": "run"})
        self.assertNotIn("classes", body)

    def test_batch_text_shows_the_meta_example_and_note_it_asked_for(self) -> None:
        payload = json.dumps({"format": 1, "count": 1, "truncated": False, "results": [
            {"requested": "com.example.A", "status": 200, "result": {
                "class": "com.example.A", "bundleId": 5, "decompiler": "Vineflower", "totalLines": 2,
                "startLine": 1, "endLine": 2, "truncated": False,
                "note": "Method run is in the class but was not located in the decompiled source; the whole class is shown.",
                "source": "class A {\n}\n",
                "meta": {"class": "com.example.A", "kind": "class", "methods": [{"name": "run"}]},
                "schema": {"type": "object"}, "example": {"id": 1, "name": "string"}}},
        ]})
        rc, out, _ = self._cli(["batch", "com.example.A", "--scope", "method", "--method", "run", "--meta", "--schema"],
                               (200, "application/json", payload, {}))
        self.assertEqual(rc, 0)
        sent = json.loads(RecordingHandler.requests[0]["body"])
        self.assertEqual((sent["includeMeta"], sent["includeSchema"]), (True, True))
        lines = out.splitlines()
        self.assertIn("note: Method run is in the class but was not located in the decompiled source; the whole class is shown.", lines)
        self.assertIn('meta: {"class":"com.example.A","kind":"class","methods":[{"name":"run"}]}', lines)
        self.assertIn('schema: {"type":"object"}', lines)
        self.assertIn('example: {"id":1,"name":"string"}', lines)
        self.assertLess(lines.index('example: {"id":1,"name":"string"}'), lines.index("```java"))

    def test_batch_refuses_what_the_server_would_cut_or_reject(self) -> None:
        many = ["com.example.C%d" % i for i in range(11)]
        for argv, needle in (
            (["batch", *many], "at most 10"),
            (["batch", "com.example." + "x" * 17000], "16384"),
            (["batch"], "one of them"),
            (["batch", "a.B", "--items", "[]"], "one of them"),
            (["batch", "a.B", "--scope", "method"], "--method"),
            (["batch", "--items", '{"class":"a.B"}'], "JSON array"),
        ):
            rc, _, err = self._cli(argv)
            self.assertEqual(rc, 2, argv[:3])
            self.assertIn(needle, err)
            self.assertEqual(RecordingHandler.requests, [], "nothing was sent")

    def test_mcp_error_answers_exit_non_zero(self) -> None:
        rc, out, err = self._cli(["mcp", "nope/x"], (200, "application/json",
                                                     '{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Method not found: nope/x"}}', {}))
        self.assertEqual(rc, 1)
        self.assertIn('"error"', out)
        self.assertIn("JSON-RPC error -32601: Method not found", err)

        rc, _, err = self._cli(["mcp", "tools/call", "--name", "inspect_class", "--args", '{"class":"x"}'], (
            200, "application/json",
            '{"jsonrpc":"2.0","id":1,"result":{"isError":true,"content":[{"type":"text","text":"class-not-found"}]}}', {}))
        self.assertEqual(rc, 1)
        self.assertIn("tool error: class-not-found", err)

        rc, _, _ = self._cli(["mcp", "tools/call", "--name", "x"], (
            200, "application/json", '{"jsonrpc":"2.0","id":1,"result":{"isError":false,"content":[]}}', {}))
        self.assertEqual(rc, 0)

    def test_mcp_notification_has_no_id_and_accepts_an_empty_202(self) -> None:
        rc, out, err = self._cli(["mcp", "notifications/initialized"], (202, "text/plain", "", {}))
        self.assertEqual(rc, 0, err)
        self.assertIn("accepted", out)
        sent = json.loads(RecordingHandler.requests[0]["body"])
        self.assertEqual(sent, {"jsonrpc": "2.0", "method": "notifications/initialized"})

    METHOD_HINT = ("Class com.example.Foo declares no method frob; suggestions lists the methods it declares "
                   "(a constructor by the class's simple name).")
    TIMEOUT_HINT = ("The decompiler had no result within 45 s and was stopped. Try decompiler=cfr, or /code/class "
                    "for the outline.")

    @staticmethod
    def _markdown_error(error: dict) -> str:
        """An error answer as the server's AgentMarkdown.renderErrorJson writes it for format=markdown."""
        md = f"**Error**: `{error['error']}`"
        if error.get("hint"):
            md += f"\n\n**Hint**: {error['hint']}"
        if error.get("suggestions"):
            md += "\n\n**Suggestions**:\n" + "".join(f"- `{s}`\n" for s in error["suggestions"])
        if error.get("decompilerFallback"):
            md += ("\n" if error.get("suggestions") else "\n\n") + f"**Decompiler fallback**: `{error['decompilerFallback']}`"
        if error.get("warnings"):
            md += ("\n" if md.endswith("\n") else "\n\n") + "**Warnings**:\n" + "".join(f"- {w}\n" for w in error["warnings"])
        return md

    def test_method_not_found_names_the_methods_the_class_declares(self) -> None:
        error = {"error": "method-not-found", "hint": self.METHOD_HINT, "suggestions": ["Foo", "getBar", "setBar"]}
        said = "HTTP 404 method-not-found (hint: " + self.METHOD_HINT + ") suggestions: Foo, getBar, setBar"
        argv = ["source", "--class", "com.example.Foo", "--method", "frob", "--scope", "method"]
        answers = {"json": (404, "application/json", json.dumps(error), {}),
                   "markdown": (404, "text/markdown;charset=UTF-8", self._markdown_error(error), {})}
        for mode, answer in answers.items():
            with self.subTest(mode=mode):
                rc, out, err = self._cli((["--json"] if mode == "json" else []) + argv, answer)
                self.assertEqual((rc, out, err), (1, "", f"rab error: {said}\n"))
                self.assertIn(f"format={mode}", RecordingHandler.requests[0]["path"])

                RecordingHandler.next_response = answer
                with self.assertRaises(rab.RabError) as ctx:
                    rab.RabClient(self.base_url, token="t").source(
                        class_name="com.example.Foo", method="frob", scope="method", as_json=mode == "json")
                exc = ctx.exception
                self.assertEqual((exc.status, exc.code, exc.hint), (404, "method-not-found", self.METHOD_HINT))
                self.assertEqual(exc.suggestions, ["Foo", "getBar", "setBar"])

    def test_a_failed_decompile_names_the_other_decompiler_to_try(self) -> None:
        timeout = {"error": "decompile-timeout", "hint": self.TIMEOUT_HINT, "decompilerFallback": "cfr"}
        rc, _, err = self._cli(["--json", "source", "--class", "com.example.Foo"],
                               (503, "application/json", json.dumps(timeout), {}))
        self.assertEqual((rc, err), (
            1, f"rab error: HTTP 503 decompile-timeout (hint: {self.TIMEOUT_HINT}) (try --decompiler cfr)\n"))

        # asked with --decompiler cfr, the other one is Vineflower; format=text answers an error as JSON too
        empty = {"error": "decompile-empty", "warnings": ["no source for Foo"], "decompilerFallback": "vineflower",
                 "hint": "The class was read, but the decompiler produced no source. Try decompiler=vineflower."}
        rc, _, err = self._cli(["source", "--class", "com.example.Foo", "--decompiler", "cfr", "--text"],
                               (500, "application/json", json.dumps(empty), {}))
        self.assertEqual((rc, err), (
            1, f"rab error: HTTP 500 decompile-empty (hint: {empty['hint']}) (try --decompiler vineflower)\n"))

        # the Markdown form says the same: the hint is not cut, and neither the other decompiler nor the warnings
        # written after it are taken for a part of it
        rc, _, err = self._cli(["source", "--class", "com.example.Foo"],
                               (503, "text/markdown;charset=UTF-8", self._markdown_error(timeout), {}))
        self.assertEqual((rc, err), (
            1, f"rab error: HTTP 503 decompile-timeout (hint: {self.TIMEOUT_HINT}) (try --decompiler cfr)\n"))
        rc, _, err = self._cli(["source", "--class", "com.example.Foo", "--decompiler", "cfr"],
                               (500, "text/markdown", self._markdown_error(empty), {}))
        self.assertEqual((rc, err), (
            1, f"rab error: HTTP 500 decompile-empty (hint: {empty['hint']}) (try --decompiler vineflower)\n"))

        # every part at once, and a warning of several lines
        whole = {"error": "method-not-found", "hint": self.METHOD_HINT, "suggestions": ["Foo", "getBar"],
                 "decompilerFallback": "cfr", "warnings": ["first line\nsecond line", "another"]}
        RecordingHandler.next_response = (404, "text/markdown", self._markdown_error(whole), {})
        with self.assertRaises(rab.RabError) as ctx:
            rab.RabClient(self.base_url, token="t").source(class_name="com.example.Foo", method="frob", scope="method")
        self.assertEqual((ctx.exception.code, ctx.exception.hint, ctx.exception.suggestions),
                         ("method-not-found", self.METHOD_HINT, ["Foo", "getBar"]))
        self.assertEqual(str(ctx.exception), "HTTP 404 method-not-found (hint: " + self.METHOD_HINT
                         + ") suggestions: Foo, getBar (try --decompiler cfr)")

        # an older server's Markdown names no other decompiler: none is made up
        rc, _, err = self._cli(["source", "--class", "com.example.Foo"], (
            503, "text/markdown", self._markdown_error({"error": "decompile-timeout", "hint": self.TIMEOUT_HINT}), {}))
        self.assertEqual((rc, err), (1, f"rab error: HTTP 503 decompile-timeout (hint: {self.TIMEOUT_HINT})\n"))

        busy = {"error": "decompile-busy", "hint": "Other decompiles hold every slot; try again shortly."}
        rc, _, err = self._cli(["operation", "jira:GET /x"], (503, "text/markdown", self._markdown_error(busy), {}))
        self.assertEqual((rc, err), (1, f"rab error: HTTP 503 decompile-busy (hint: {busy['hint']})\n"))

    def test_a_long_list_of_suggestions_is_cut_and_says_how_many_are_left_out(self) -> None:
        names = [f"getProperty{i:02d}OfTheIssue" for i in range(50)]  # the server sends at most 50 method names
        error = {"error": "method-not-found", "hint": "No such method.", "suggestions": names}
        for answer in ((404, "application/json", json.dumps(error), {}),
                       (404, "text/markdown", self._markdown_error(error), {})):
            RecordingHandler.next_response = answer
            with self.assertRaises(rab.RabError) as ctx:
                rab.RabClient(self.base_url, token="t").source(class_name="com.example.Foo", as_json="json" in answer[1])
            self.assertEqual(ctx.exception.suggestions, names, "the exception has them all")
            text = str(ctx.exception)
            shown = text.split(" suggestions: ", 1)[1]
            self.assertRegex(shown, r"^getProperty00OfTheIssue, getProperty01OfTheIssue, .* \(\+\d+ more\)$")
            left_out = int(re.search(r"\(\+(\d+) more\)$", shown).group(1))
            self.assertEqual(shown.count("getProperty") + left_out, 50)
            self.assertTrue(10 <= shown.count("getProperty") < 50 and len(text) < 800, text)

    def test_an_error_that_is_not_the_plugins_is_shown_up_to_600_characters(self) -> None:
        said = "The request could not be handled. " + "x" * 400 + " END"
        rc, _, err = self._cli(["catalog"], (502, "text/plain", said, {}))
        self.assertEqual((rc, err), (1, f"rab error: HTTP 502: {said}\n"))

        rc, _, err = self._cli(["catalog"], (502, "text/plain", "y" * 2000, {}))
        self.assertEqual((rc, err), (1, "rab error: HTTP 502: " + "y" * 600 + "... (+1400 characters)\n"))

        # Markdown that starts as the plugin's error and goes on otherwise: the code is taken, the rest is shown
        rc, _, err = self._cli(["catalog"], (500, "text/markdown", "**Error**: `catalog-failed`\n\nSee the log.", {}))
        self.assertEqual((rc, err), (1, "rab error: HTTP 500 catalog-failed: See the log.\n"))

        # markup is of no use to the reader: an HTML error page stays short
        page = "<!DOCTYPE html><html><head><title>Bad Gateway</title></head><body>" + "<p>z</p>" * 200 + "</body></html>"
        rc, _, err = self._cli(["catalog"], (502, "text/html", page, {}))
        self.assertEqual(rc, 1)
        self.assertIn("<title>Bad Gateway</title>", err)
        self.assertLess(len(err), 260)

    def test_an_error_answer_is_closed_once_read(self) -> None:
        # urllib raises an error answer as an HTTPError that holds the connection. Left open, Python 3.14 warns
        # when it is collected (ResourceWarning on stderr, which the CLI's error then follows).
        client = rab.RabClient(self.base_url, token="t")
        raised = []
        opener_open = client._opener.open

        def open_and_record(*args, **kwargs):  # type: ignore[no-untyped-def]
            try:
                return opener_open(*args, **kwargs)
            except urllib.error.HTTPError as exc:
                raised.append(exc)
                raise

        client._opener.open = open_and_record  # type: ignore[method-assign]
        RecordingHandler.next_response = (503, "application/json", '{"error":"decompile-timeout"}', {})
        status, _, body = client.request_raw("GET", "/rest/restbrowser/1/code/source?class=Foo")
        self.assertEqual((status, body), (503, b'{"error":"decompile-timeout"}'))
        self.assertEqual(len(raised), 1)
        self.assertTrue(raised[0].fp.closed, "the HTTPError's connection is left open")

    def test_the_default_timeout_outlasts_the_servers_own_wait_for_a_decompile(self) -> None:
        # The server waits up to 25 s for a decompile slot and then 45 s for the decompiler, and answers 503 with
        # decompile-busy or decompile-timeout (OperationSource.DECOMPILE_PERMIT_TIMEOUT_MS, DECOMPILE_DEADLINE_MS).
        # A client that gives up before that reports a network timeout instead of the server's answer.
        server_wait = 25 + 45
        by_default = {
            "RabClient()": rab.RabClient(self.base_url, token="t").timeout,
            "from_env()": rab.RabClient.from_env(base_url=self.base_url, token="t").timeout,
            "the CLI": rab.build_parser().parse_args(["brief"]).timeout,
        }
        self.assertEqual(by_default, dict.fromkeys(by_default, 90.0))
        self.assertGreater(min(by_default.values()), server_wait)
        self.assertIn("(default: 90)", rab.build_parser().format_help())
        self.assertEqual(rab.build_parser().parse_args(["--timeout", "5", "brief"]).timeout, 5.0)


if __name__ == "__main__":
    unittest.main()
