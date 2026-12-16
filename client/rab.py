#!/usr/bin/env python3
"""Zero-dependency Python client and CLI for REST API Browser (Atlassian Data Center).

Designed for AI coding agents and diagnostic scripts: supports PAT (Bearer) and Basic
authentication, session cookies kept within one run (so a cluster's sticky node holds),
redirects followed only within the instance's origin, automatic XSRF headers on writes,
Markdown/brief outputs by default with `--max-chars` clipping of text (JSON is never cut),
and an MCP JSON-RPC helper. Uses only the Python 3.9+ standard library.
"""

from __future__ import annotations

import argparse
import base64
import http.client
import http.cookiejar
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, List, Optional, Tuple, Union

REST_PREFIX = "/rest/restbrowser/1"
XSRF_HEADER = {"X-Atlassian-Token": "no-check"}
REQUEST_ID_HEADER = "X-RAB-Request-Id"
DEFAULT_MAX_CHARS = 6000
# Limits of POST /code/batch (CodeResource.MAX_BATCH_BODY_BYTES; the service answers 10 items at most).
BATCH_MAX_ITEMS = 10
BATCH_MAX_BODY_BYTES = 16384
# Seconds to wait for an answer. Longer than the server's own wait for a decompile, so that its 503 arrives: up to
# 25 s for a slot (decompile-busy), then 45 s for the decompiler (decompile-timeout).
DEFAULT_TIMEOUT = 90.0
# Characters of an error answer's text, and of its suggestions, that an error message shows.
ERROR_TEXT_LIMIT = 600


class RabError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        status: int = 0,
        code: str = "",
        detail: str = "",
        hint: str = "",
        suggestions: Optional[List[str]] = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.detail = detail
        self.hint = hint
        self.suggestions = list(suggestions or [])  # all of them; the message may show only the first


def _qs(params: Dict[str, Any]) -> str:
    clean: Dict[str, Any] = {}
    for k, v in params.items():
        if v is None or v == "":
            continue
        if isinstance(v, bool):
            clean[k] = "true" if v else "false"
        else:
            clean[k] = v
    return ("?" + urllib.parse.urlencode(clean)) if clean else ""


def clip_output(text: str, max_chars: int) -> str:
    if max_chars <= 0 or len(text) <= max_chars:
        return text
    omitted = len(text) - max_chars
    return text[:max_chars].rstrip() + f"\n[... truncated {omitted} chars; narrow query/flags or pass --max-chars 0]\n"


# Characters left as they are when a URL is quoted: the reserved set of RFC 3986 and '%', so that a
# URL that is already encoded stays the same and only spaces, control and non-ASCII characters change.
_URL_SAFE = "!#$%&'()*+,/:;=?@[]~"


def quote_url(url: str) -> str:
    """Percent-encodes what may not appear in a URL (a space, a control or non-ASCII character)."""
    return urllib.parse.quote(url, safe=_URL_SAFE)


def _origin(url: str) -> Tuple[str, str, Optional[int]]:
    parts = urllib.parse.urlsplit(url)
    scheme = parts.scheme.lower()
    port = parts.port or {"http": 80, "https": 443}.get(scheme)
    return scheme, (parts.hostname or "").lower(), port


def _short_url(url: str) -> str:
    """scheme://host/path of a URL, without its query (an identity provider's query can be long)."""
    parts = urllib.parse.urlsplit(url)
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc.rpartition("@")[2], parts.path, "", ""))[:200]


def _redirect_error(code: int, from_url: str, location: str) -> RabError:
    """The error for a redirect that is not followed; it names both ends without their queries."""
    target = urllib.parse.urljoin(from_url, location)
    if _origin(target) != _origin(from_url):
        return RabError(
            f"HTTP {code} redirect from {_short_url(from_url)} to another origin "
            f"({_short_url(target)}); not followed, so the credentials stay with the instance. "
            "A login or SSO page means the credentials were not accepted: check the token, or use the "
            "node's direct URL; for http to https, pass the https URL as --url",
            status=code,
            code="cross-origin-redirect",
        )
    return RabError(
        f"HTTP {code} redirect from {_short_url(from_url)} to {_short_url(target)}; not followed (a POST is "
        "never sent again, and a redirect loop is stopped), so there is no answer. A login page means the "
        "credentials were not accepted; otherwise check that --url is the instance's base URL",
        status=code,
        code="redirect-not-followed",
    )


class _SameOriginRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Follows a redirect only within the same scheme, host and port.

    urllib's own handler copies every header to the new location, the Authorization header too. An
    instance behind SSO answers 302 to its identity provider, which would then receive the token."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        if _origin(newurl) != _origin(req.full_url):
            fp.close()
            raise _redirect_error(code, req.full_url, newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)

    def http_response(self, request, response):  # type: ignore[no-untyped-def]
        """Sees every answer before urllib's redirect code does. That code raises ValueError on a Location
        it cannot parse (a port that is no number, an unclosed bracket): the server's fault, not the caller's."""
        location = response.headers.get("location")
        if location and 300 <= response.status < 400:
            try:
                _origin(urllib.parse.urljoin(request.full_url, location))
            except ValueError as exc:
                response.close()
                raise RabError(
                    f"HTTP {response.status} redirect from {_short_url(request.full_url)} to a Location that "
                    f"is no URL ({location.split('?')[0][:200]!r}: {exc}); not followed. The instance or a proxy "
                    "in front of it sent it",
                    status=response.status,
                    code="bad-redirect",
                ) from exc
        return response

    https_response = http_response


def _is_html(hdrs: Dict[str, str], text: str) -> bool:
    """By the Content-Type, or by how the body starts: a proxy's page may come with no type or a wrong one."""
    ctype = (hdrs.get("content-type") or "").split(";")[0].strip().lower()
    if ctype in ("text/html", "application/xhtml+xml"):
        return True
    return text[:256].lstrip("\ufeff \t\r\n").lower().startswith(("<!doctype html", "<html"))


def _markdown_error(text: str) -> Optional[Tuple[str, str, List[str], str, str]]:
    """(code, hint, suggestions, other decompiler, what else it says) of an error the server wrote as Markdown,
    None for other text.

    AgentMarkdown.renderErrorJson writes **Error**: `code`, then, each when the error has it, **Hint**:, a
    **Suggestions**: list, **Decompiler fallback**: and a **Warnings**: list, in that order (an older server stops
    after the suggestions). They are read from the end, so that none is taken for a part of the hint; the warnings
    are not shown, as they are not for an error in JSON.
    """
    body = text.strip()
    first = re.match(r"\*\*Error\*\*: `([^`\n]*)`[ \t]*(?:\n|$)", body)
    if not first:
        return None
    rest, suggestions, fallback = body[first.end():], [], ""
    warned = re.search(r"(?s)(?:^|\n)\*\*Warnings\*\*:\n- .*$", rest)   # the last part: a warning may have lines
    if warned:
        rest = rest[: warned.start()].rstrip() + "\n"
    other = re.search(r"(?:^|\n)\*\*Decompiler fallback\*\*: `([^`\n]*)`\s*$", rest)
    if other:
        fallback, rest = other.group(1), rest[: other.start()]
    listed = re.search(r"(?:^|\n)\*\*Suggestions\*\*:\n((?:- `[^\n]*`(?:\n|$))+)$", rest)
    if listed:
        suggestions = re.findall(r"(?m)^- `(.*)`$", listed.group(1))
        rest = rest[: listed.start()]
    rest, hint = rest.strip(), ""
    if rest.startswith("**Hint**: "):
        hint, rest = " ".join(rest[len("**Hint**: "):].split()), ""
    return first.group(1), hint, suggestions, fallback, rest


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else f"{text[:limit]}... (+{len(text) - limit} characters)"


def _short_list(items: List[str], limit: int = ERROR_TEXT_LIMIT) -> str:
    """The items as far as they fit in `limit` characters (the first always), then how many are left out."""
    shown: List[str] = []
    size = 0
    for item in items:
        size += len(item) + 2
        if shown and size > limit:
            break
        shown.append(item)
    left_out = len(items) - len(shown)
    return ", ".join(shown) + (f" (+{left_out} more)" if left_out else "")


class RabClient:
    """Thin stdlib HTTP client for REST API Browser Agent API & MCP."""

    node_headers = ("X-Node-Id", "X-ANODEID")

    def __init__(
        self,
        base_url: str,
        *,
        user: Optional[str] = None,
        password: Optional[str] = None,
        token: Optional[str] = None,
        insecure: bool = False,
        ca_file: Optional[str] = None,
        timeout: float = DEFAULT_TIMEOUT,
    ) -> None:
        clean_url = (base_url or "").strip().rstrip("/")
        if not clean_url:
            raise ValueError("base_url is required (pass --url or set $RAB_URL)")
        self.base_url = clean_url
        self.timeout = float(timeout)

        if token and (user or password):
            raise ValueError("Do not mix token and user/password")
        self._auth_header: Optional[str] = None
        if token:
            self._auth_header = f"Bearer {token.strip()}"
        elif user is not None or password is not None:
            raw = base64.b64encode(f"{user or ''}:{password or ''}".encode("utf-8")).decode("ascii")
            self._auth_header = "Basic " + raw

        self._ctx = ssl.create_default_context(cafile=ca_file) if ca_file else ssl.create_default_context()
        if insecure:
            self._ctx.check_hostname = False
            self._ctx.verify_mode = ssl.CERT_NONE

        self._jar = http.cookiejar.CookieJar()
        self._opener = urllib.request.build_opener(
            urllib.request.HTTPSHandler(context=self._ctx),
            urllib.request.HTTPCookieProcessor(self._jar),
            _SameOriginRedirectHandler(),
        )
        self.last_node: Optional[str] = None

    @classmethod
    def from_env(
        cls,
        *,
        base_url: Optional[str] = None,
        user: Optional[str] = None,
        password: Optional[str] = None,
        token: Optional[str] = None,
        insecure: bool = False,
        ca_file: Optional[str] = None,
        timeout: float = DEFAULT_TIMEOUT,
    ) -> "RabClient":
        if token is not None and (user is not None or password is not None):
            raise ValueError("Do not mix token and user/password")
        if token is not None:
            eff_token: Optional[str] = token
            eff_user: Optional[str] = None
            eff_password: Optional[str] = None
        elif user is not None or password is not None:
            eff_token = None
            eff_user = user if user is not None else os.environ.get("RAB_USER")
            eff_password = password if password is not None else os.environ.get("RAB_PASSWORD")
        else:
            env_token = os.environ.get("RAB_TOKEN")
            if env_token:
                eff_token = env_token
                eff_user = None
                eff_password = None
            else:
                eff_token = None
                eff_user = os.environ.get("RAB_USER")
                eff_password = os.environ.get("RAB_PASSWORD")
        return cls(
            base_url if base_url is not None else os.environ.get("RAB_URL", ""),
            user=eff_user,
            password=eff_password,
            token=eff_token,
            insecure=insecure,
            ca_file=ca_file if ca_file is not None else os.environ.get("SSL_CERT_FILE"),
            timeout=timeout,
        )

    # ---------- low-level HTTP ----------

    def request_raw(
        self,
        method: str,
        path: str,
        *,
        body: Optional[Dict[str, Any]] = None,
        accept: str = "*/*",
        xsrf: Optional[bool] = None,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> Tuple[int, Dict[str, str], bytes]:
        url = path if path.startswith(("http://", "https://")) else self.base_url + path
        upper = method.upper()
        headers: Dict[str, str] = {"Accept": accept, "User-Agent": "rest-api-browser-client"}
        data: Optional[bytes] = None
        if body is not None:
            data = json.dumps(body, separators=(",", ":")).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif upper == "POST":
            data = b""
        send_xsrf = (upper == "POST") if xsrf is None else xsrf
        if send_xsrf:
            headers.update(XSRF_HEADER)
        if self._auth_header:
            headers["Authorization"] = self._auth_header
        if extra_headers:
            headers.update(extra_headers)

        req = urllib.request.Request(quote_url(url), data=data, headers=headers, method=upper)
        try:
            with self._opener.open(req, timeout=self.timeout) as resp:
                hdrs = {k.lower(): v for k, v in resp.headers.items()}
                self._remember_node(hdrs)
                return resp.status, hdrs, resp.read()
        except urllib.error.HTTPError as exc:
            hdrs = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
            self._remember_node(hdrs)
            try:
                payload = exc.read()
            except Exception:
                payload = b""
            finally:
                exc.close()  # it holds the connection; Python 3.14 warns on stderr when one is left open
            return exc.code, hdrs, payload

    def api_text(
        self,
        method: str,
        endpoint: str,
        *,
        body: Optional[Dict[str, Any]] = None,
        accept: str = "text/markdown, text/plain;q=0.9, application/json;q=0.5",
    ) -> str:
        status, hdrs, raw = self.request_raw(method, REST_PREFIX + endpoint, body=body, accept=accept)
        text = raw.decode("utf-8", "replace")
        self._refuse_non_answer(status, hdrs, text, endpoint)
        return text

    def api_json(self, method: str, endpoint: str, *, body: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        status, hdrs, raw = self.request_raw(
            method, REST_PREFIX + endpoint, body=body, accept="application/json"
        )
        text = raw.decode("utf-8", "replace")
        self._refuse_non_answer(status, hdrs, text, endpoint)
        try:
            parsed = json.loads(text)
        except ValueError as exc:
            raise RabError(f"Expected JSON from {endpoint}, got: {text[:120]!r}", status=status) from exc
        if not isinstance(parsed, dict):
            raise RabError(f"Unexpected JSON type from {endpoint}", status=status)
        return parsed

    def _remember_node(self, hdrs: Dict[str, str]) -> None:
        for h in self.node_headers:
            v = hdrs.get(h.lower())
            if v:
                self.last_node = v
                return

    def _refuse_non_answer(self, status: int, hdrs: Dict[str, str], text: str, endpoint: str) -> None:
        """Only a 2xx that is not an HTML page is the plugin's answer. A 3xx that reaches this is a
        redirect urllib did not follow (307 or 308 to a POST, 308 before Python 3.11, no Location) or a 304."""
        if status >= 400:
            self._raise_error(status, text)
        if not 200 <= status < 300:
            location = hdrs.get("location")
            if location and status >= 300:
                raise _redirect_error(status, self.base_url + REST_PREFIX + endpoint, location)
            raise RabError(
                f"HTTP {status} answered {endpoint.split('?')[0]}, and only a 2xx carries the plugin's answer: "
                "check that --url is the instance's base URL and what answers in front of it (a proxy, a cache)",
                status=status,
                code="unexpected-status",
            )
        self._refuse_html(status, hdrs, text, endpoint)

    @staticmethod
    def _refuse_html(status: int, hdrs: Dict[str, str], text: str, endpoint: str) -> None:
        """The plugin answers JSON, Markdown or text only: an HTML page is a login, SSO or proxy page."""
        if _is_html(hdrs, text):
            raise RabError(
                f"HTTP {status} answered {endpoint.split('?')[0]} with an HTML page, not the plugin's answer: "
                "probably a login, SSO or proxy page. Check the credentials and that --url is the instance's base URL",
                status=status,
                code="html-answer",
            )

    @staticmethod
    def _raise_error(status: int, text: str) -> None:
        """The error of a 4xx or 5xx, with what the server says about it: its code, its hint, its suggestions
        (the methods of a class for method-not-found) and the other decompiler to try. The server writes an error
        as JSON, or as Markdown where Markdown was asked for; any other text is the product's or a proxy's."""
        code, detail, hint, fallback = "", "", "", ""
        suggestions: List[str] = []
        try:
            payload = json.loads(text)
        except ValueError:
            payload = None
        if isinstance(payload, dict):
            code = str(payload.get("error") or "")
            detail = str(payload.get("detail") or payload.get("message") or "")
            hint = str(payload.get("hint") or "")
            if isinstance(payload.get("suggestions"), list):
                suggestions = [str(s) for s in payload["suggestions"]]
            fallback = str(payload.get("decompilerFallback") or "")
        else:
            written = _markdown_error(text)
            if written:
                code, hint, suggestions, fallback, detail = written
                detail = _cut(detail, ERROR_TEXT_LIMIT)
        msg = f"HTTP {status}"
        if code:
            msg += f" {code}"
        if detail:
            msg += f": {detail}"
        elif not code and text.strip():
            # markup is of no use to the reader: an HTML error page stays short
            msg += ": " + _cut(text.strip(), 160 if _is_html({}, text) else ERROR_TEXT_LIMIT)
        if hint:
            msg += f" (hint: {hint})"
        if suggestions:
            msg += " suggestions: " + _short_list(suggestions)
        if fallback:
            msg += f" (try --decompiler {fallback})"
        raise RabError(msg, status=status, code=code, detail=detail, hint=hint, suggestions=suggestions)

    # ---------- high-level workflows ----------

    def brief(self, *, top: int = 12, as_json: bool = False) -> Union[str, Dict[str, Any]]:
        if as_json:
            return self.api_json("GET", "/catalog")
        return self.api_text("GET", "/catalog/brief" + _qs({"top": top}), accept="text/plain")

    def catalog(self) -> Dict[str, Any]:
        return self.api_json("GET", "/catalog")

    def search(
        self,
        q: str = "",
        *,
        method: str = "",
        path: str = "",
        module: str = "",
        plugin: str = "",
        access: str = "",
        deprecated: Optional[bool] = None,
        uses_class: str = "",
        limit: int = 25,
        offset: int = 0,
        fields: str = "compact",
        as_json: bool = False,
    ) -> Union[str, Dict[str, Any]]:
        params: Dict[str, Any] = {
            "q": q,
            "method": method,
            "path": path,
            "module": module,
            "plugin": plugin,
            "access": access,
            "deprecated": deprecated,
            "usesClass": uses_class,
            "limit": limit,
            "offset": offset,
            "fields": fields,
        }
        if not as_json:
            params["format"] = "markdown"
        ep = "/catalog/operations" + _qs(params)
        return self.api_json("GET", ep) if as_json else self.api_text("GET", ep)

    def resolve(
        self, url: str, *, method: str = "", limit: int = 10, as_json: bool = False
    ) -> Union[str, Dict[str, Any]]:
        params: Dict[str, Any] = {"url": url, "method": method, "limit": limit}
        if not as_json:
            params["format"] = "markdown"
        ep = "/catalog/resolve" + _qs(params)
        return self.api_json("GET", ep) if as_json else self.api_text("GET", ep)

    def openapi(
        self, *, module: str = "", include_schemas: bool = True, schema_depth: int = 2
    ) -> Dict[str, Any]:
        if module:
            ep = "/catalog/openapi" + _qs(
                {"module": module, "includeSchemas": include_schemas, "schemaDepth": schema_depth}
            )
            return self.api_json("GET", ep)
        return self.api_json("GET", "/openapi")

    def context(
        self,
        *,
        op: str = "",
        url: str = "",
        method: str = "",
        max_lines: int = 250,
        max_chars: Optional[int] = None,
        schema_depth: int = 3,
        include_schemas: bool = True,
        include_impls: bool = True,
        include_source: bool = True,
        line_numbers: bool = True,
        decompiler: str = "vineflower",
        as_json: bool = False,
    ) -> Union[str, Dict[str, Any]]:
        if not op and not url:
            raise ValueError("Pass either op or url to context()")
        body: Dict[str, Any] = {
            "maxLines": max_lines,
            "schemaDepth": schema_depth,
            "includeSchemas": include_schemas,
            "includeImplementations": include_impls,
            "includeSource": include_source,
            "lineNumbers": line_numbers,
            "decompiler": decompiler,
            "format": "json" if as_json else "markdown",
        }
        if op:
            body["op"] = op
        if url:
            body["url"] = url
        if method:
            body["method"] = method
        if max_chars is not None and max_chars > 0:
            body["maxChars"] = max_chars
        return self.api_json("POST", "/code/context", body=body) if as_json else self.api_text("POST", "/code/context", body=body)

    def operation(
        self,
        op: str,
        *,
        scope: str = "method",
        decompiler: str = "vineflower",
        view: str = "compact",
        start_line: Optional[int] = None,
        max_lines: Optional[int] = None,
        line_numbers: bool = True,
        as_json: bool = False,
    ) -> Union[str, Dict[str, Any]]:
        params: Dict[str, Any] = {
            "op": op,
            "scope": scope,
            "decompiler": decompiler,
            "view": view,
            "startLine": start_line,
            "maxLines": max_lines,
            "lineNumbers": line_numbers,
        }
        if not as_json:
            params["format"] = "markdown"
        ep = "/code/operation" + _qs(params)
        return self.api_json("GET", ep) if as_json else self.api_text("GET", ep)

    def inspect_class(
        self,
        *,
        class_name: str = "",
        op: str = "",
        from_bundle: Optional[int] = None,
        view: str = "compact",
        outline: bool = False,
        include_impls: bool = False,
        as_json: bool = False,
    ) -> Union[str, Dict[str, Any]]:
        params: Dict[str, Any] = {
            "class": class_name,
            "op": op,
            "fromBundle": from_bundle,
            "view": view,
            "outline": outline,
            "includeImplementations": include_impls,
        }
        if not as_json:
            params["format"] = "markdown"
        ep = "/code/class" + _qs(params)
        return self.api_json("GET", ep) if as_json else self.api_text("GET", ep)

    def source(
        self,
        *,
        class_name: str = "",
        op: str = "",
        method: str = "",
        scope: str = "class",
        decompiler: str = "vineflower",
        from_bundle: Optional[int] = None,
        start_line: Optional[int] = None,
        max_lines: Optional[int] = 200,
        include_meta: bool = False,
        line_numbers: bool = True,
        text_only: bool = False,
        as_json: bool = False,
    ) -> Union[str, Dict[str, Any]]:
        fmt = "json" if as_json else ("text" if text_only else "markdown")
        ep = "/code/source" + _qs(
            {
                "class": class_name,
                "op": op,
                "method": method,
                "scope": scope,
                "decompiler": decompiler,
                "fromBundle": from_bundle,
                "startLine": start_line,
                "maxLines": max_lines,
                "includeMeta": include_meta,
                "lineNumbers": line_numbers,
                "format": fmt,
            }
        )
        if as_json:
            return self.api_json("GET", ep)
        return self.api_text("GET", ep, accept="text/plain" if text_only else "text/markdown, text/plain;q=0.9")

    def schema(
        self,
        *,
        class_name: str = "",
        op: str = "",
        from_bundle: Optional[int] = None,
        depth: int = 3,
        include_example: bool = True,
        as_json: bool = False,
    ) -> Union[str, Dict[str, Any]]:
        params: Dict[str, Any] = {
            "class": class_name,
            "op": op,
            "fromBundle": from_bundle,
            "depth": depth,
            "includeExample": include_example,
        }
        if not as_json:
            params["format"] = "markdown"
        ep = "/code/schema" + _qs(params)
        return self.api_json("GET", ep) if as_json else self.api_text("GET", ep)

    def impls(
        self,
        *,
        class_name: str = "",
        op: str = "",
        from_bundle: Optional[int] = None,
        bundle_id: Optional[int] = None,
        plugin: str = "",
        include_abstract: bool = False,
        limit: int = 30,
    ) -> Dict[str, Any]:
        return self.api_json(
            "GET",
            "/code/implementations"
            + _qs(
                {
                    "class": class_name,
                    "op": op,
                    "fromBundle": from_bundle,
                    "bundleId": bundle_id,
                    "plugin": plugin,
                    "includeAbstract": include_abstract,
                    "limit": limit,
                }
            ),
        )

    def callers(
        self,
        *,
        class_name: str = "",
        method: str = "",
        op: str = "",
        from_bundle: Optional[int] = None,
        bundle_id: Optional[int] = None,
        plugin: str = "",
        package_prefix: str = "",
        limit: int = 50,
    ) -> Dict[str, Any]:
        return self.api_json(
            "GET",
            "/code/callers"
            + _qs(
                {
                    "class": class_name,
                    "method": method,
                    "op": op,
                    "fromBundle": from_bundle,
                    "bundleId": bundle_id,
                    "plugin": plugin,
                    "packagePrefix": package_prefix,
                    "limit": limit,
                }
            ),
        )

    def listeners(
        self,
        *,
        class_name: str = "",
        op: str = "",
        from_bundle: Optional[int] = None,
        bundle_id: Optional[int] = None,
        plugin: str = "",
        package_prefix: str = "",
        include_supertypes: bool = True,
        limit: int = 50,
    ) -> Dict[str, Any]:
        """Classes that listen for an event class (or, by default, one of its supertypes)."""
        return self.api_json(
            "GET",
            "/code/listeners"
            + _qs(
                {
                    "class": class_name,
                    "op": op,
                    "fromBundle": from_bundle,
                    "bundleId": bundle_id,
                    "plugin": plugin,
                    "packagePrefix": package_prefix,
                    "includeSupertypes": None if include_supertypes else False,
                    "limit": limit,
                }
            ),
        )

    def package(self, name: str, *, from_bundle: Optional[int] = None, limit: int = 100) -> Dict[str, Any]:
        """One package: exporters and versions, importers, private copies, one bundle's view, its classes."""
        return self.api_json("GET", "/code/package" + _qs({"name": name, "fromBundle": from_bundle, "limit": limit}))

    def grep(
        self,
        q: str,
        *,
        bundle_id: Optional[int] = None,
        plugin: str = "",
        package_prefix: str = "",
        case_sensitive: bool = False,
        include_utf8: bool = True,
        limit: int = 50,
    ) -> Dict[str, Any]:
        return self.api_json(
            "GET",
            "/code/grep"
            + _qs(
                {
                    "q": q,
                    "bundleId": bundle_id,
                    "plugin": plugin,
                    "packagePrefix": package_prefix,
                    "caseSensitive": case_sensitive,
                    "includeUtf8": include_utf8,
                    "limit": limit,
                }
            ),
        )

    def graph(
        self,
        *,
        class_name: str = "",
        op: str = "",
        from_bundle: Optional[int] = None,
        depth: int = 1,
        max_nodes: int = 30,
        preset: str = "domain",
        edge_kinds: str = "",
        include_jdk: bool = False,
        exclude_libraries: bool = False,
        package_prefix: str = "",
        include_sources: bool = False,
        decompiler: str = "vineflower",
    ) -> Dict[str, Any]:
        return self.api_json(
            "GET",
            "/code/graph"
            + _qs(
                {
                    "class": class_name,
                    "op": op,
                    "fromBundle": from_bundle,
                    "depth": depth,
                    "maxNodes": max_nodes,
                    "preset": preset,
                    "edgeKinds": edge_kinds,
                    "includeJdk": include_jdk,
                    "excludeLibraries": exclude_libraries,
                    "packagePrefix": package_prefix,
                    "includeSources": include_sources,
                    "decompiler": decompiler,
                }
            ),
        )

    def resource(
        self,
        *,
        bundle_id: Optional[int] = None,
        plugin: str = "",
        path: str = "",
        prefix: str = "",
        start_line: Optional[int] = None,
        max_lines: Optional[int] = 200,
        line_numbers: bool = True,
        limit: int = 100,
        as_json: bool = False,
    ) -> Union[str, Dict[str, Any]]:
        params: Dict[str, Any] = {
            "bundleId": bundle_id,
            "plugin": plugin,
            "path": path,
            "prefix": prefix,
            "startLine": start_line,
            "maxLines": max_lines,
            "lineNumbers": line_numbers,
            "limit": limit,
        }
        if not as_json:
            params["format"] = "markdown"
        ep = "/code/resource" + _qs(params)
        return self.api_json("GET", ep) if as_json else self.api_text("GET", ep)

    def plugin(self, key: str, *, view: str = "compact") -> Dict[str, Any]:
        return self.api_json("GET", "/code/plugin" + _qs({"key": key, "view": view}))

    def environment(self, *, fmt: str = "markdown") -> Union[str, Dict[str, Any]]:
        norm = (fmt or "markdown").lower()
        if norm == "json":
            return self.api_json("GET", "/environment")
        accept = "text/plain" if norm == "brief" else "text/markdown, text/plain;q=0.9"
        return self.api_text("GET", "/environment" + _qs({"format": norm}), accept=accept)

    def plugins(
        self,
        *,
        q: str = "",
        origin: str = "",
        enabled: Optional[bool] = None,
        limit: int = 100,
        fmt: str = "markdown",
    ) -> Union[str, Dict[str, Any]]:
        norm = (fmt or "markdown").lower()
        params: Dict[str, Any] = {
            "q": q,
            "origin": origin,
            "enabled": enabled,
            "limit": limit,
        }
        if norm != "json":
            params["format"] = "markdown"
        ep = "/code/plugins" + _qs(params)
        return self.api_json("GET", ep) if norm == "json" else self.api_text("GET", ep)

    def filters(
        self,
        *,
        url: str = "",
        plugin: str = "",
        q: str = "",
        include_rest: bool = False,
        limit: int = 100,
        fmt: str = "markdown",
    ) -> Union[str, Dict[str, Any]]:
        norm = (fmt or "markdown").lower()
        params: Dict[str, Any] = {
            "url": url,
            "plugin": plugin,
            "q": q,
            "includeRest": include_rest,
            "limit": limit,
        }
        if norm != "json":
            params["format"] = "markdown"
        ep = "/code/filters" + _qs(params)
        return self.api_json("GET", ep) if norm == "json" else self.api_text("GET", ep)

    def echo(self) -> Dict[str, Any]:
        return self.api_json("GET", "/echo")

    def request_log(self, request_id: str, *, after: Optional[int] = None) -> Dict[str, Any]:
        """One page of the log lines this node wrote while serving a request sent with X-RAB-Request-Id."""
        return self.api_json("GET", "/log" + _qs({"request": request_id, "after": after}))

    def traced_get(self, path: str) -> Tuple[str, int]:
        """Sends a GET to a path of this instance with a fresh X-RAB-Request-Id; returns (id, status).

        Only GET, and only to this instance: an absolute URL on another host is refused, so the
        credentials never leave it."""
        if path.startswith(("http://", "https://")):
            if not (path == self.base_url or path.startswith(self.base_url + "/")):
                raise ValueError("traced requests go only to this instance's base URL")
        elif not path.startswith("/"):
            raise ValueError("pass a path starting with / (for example /rest/api/2/myself)")
        rid = uuid.uuid4().hex
        status, _hdrs, _raw = self.request_raw(
            "GET", path, accept="application/json, */*;q=0.5", extra_headers={REQUEST_ID_HEADER: rid}
        )
        return rid, status

    def follow_log(
        self, request_id: str, *, polls: int = 10, interval: float = 1.0, sleep: Any = time.sleep
    ) -> Dict[str, Any]:
        """Reads the request's log page by page until the node says it is done (or after `polls` pages)."""
        entries: List[Any] = []
        after: Optional[int] = None
        last: Dict[str, Any] = {}
        for i in range(max(1, polls)):
            page = self.request_log(request_id, after=after)
            last = page
            entries.extend(page.get("entries") or [])
            if page.get("done") or page.get("known") is False:
                break
            nxt = page.get("next")
            if isinstance(nxt, int):
                after = nxt
            if i + 1 < polls:
                sleep(interval)
        out = dict(last)
        out["entries"] = entries
        return out

    def search_classes(self, q: str, *, limit: int = 30, bundle_id: Optional[int] = None) -> Dict[str, Any]:
        """Class names that contain the query, across active bundles (GET /code/search)."""
        return self.api_json("GET", "/code/search" + _qs({"q": q, "limit": limit, "bundleId": bundle_id}))

    def batch(self, body: Dict[str, Any]) -> Dict[str, Any]:
        """Up to 10 classes or items in one call (POST /code/batch); see batch_body()."""
        items = body.get("items") if "items" in body else body.get("classes")
        if not isinstance(items, list) or not items:
            raise ValueError('batch needs "classes":[...] or "items":[...]')
        if len(items) > BATCH_MAX_ITEMS:
            raise ValueError(f"batch takes at most {BATCH_MAX_ITEMS} classes or items; {len(items)} given")
        size = len(json.dumps(body, separators=(",", ":")).encode("utf-8"))
        if size > BATCH_MAX_BODY_BYTES:
            raise ValueError(f"batch body is {size} bytes; the server takes at most {BATCH_MAX_BODY_BYTES}")
        return self.api_json("POST", "/code/batch", body=body)

    def mcp(
        self, rpc_method: str, params: Optional[Dict[str, Any]] = None, *, rpc_id: int = 1
    ) -> Dict[str, Any]:
        """One JSON-RPC call. A notification (notifications/*) has no id and no answer: returns {}."""
        notification = rpc_method.startswith("notifications/")
        payload: Dict[str, Any] = {"jsonrpc": "2.0", "method": rpc_method}
        if not notification:
            payload["id"] = rpc_id
        if params is not None:
            payload["params"] = params
        if not notification:
            return self.api_json("POST", "/mcp", body=payload)
        status, hdrs, raw = self.request_raw(
            "POST", REST_PREFIX + "/mcp", body=payload, accept="application/json, text/event-stream"
        )
        self._refuse_non_answer(status, hdrs, raw.decode("utf-8", "replace"), "/mcp")
        return {}


# ---------- compact formatters ----------


def _scan_notes(data: Dict[str, Any]) -> List[str]:
    """What the server says about a scan it cut short or that has limits: its hint and its note."""
    return [f"{key}: {data[key]}" for key in ("hint", "note") if data.get(key)]


def format_impls(data: Dict[str, Any]) -> str:
    lines = [
        f"# Implementations of {data.get('target')} (services={data.get('serviceCount', 0)}, "
        f"impls={data.get('implementationCount', 0)}, bundle={data.get('bundleId')}"
        # how much was read says what a cut answer is worth; an older server does not count the classes
        + "".join(f", {key}={data[key]}" for key in ("scannedClasses", "scannedBundles") if key in data)
        + (", truncated" if data.get("truncated") else "")
        + ")"
    ]
    for s in data.get("osgiServices") or []:
        lines.append(
            f"SERVICE\tid={s.get('serviceId')}\tbundle={s.get('bundleId')}\tplugin={s.get('plugin') or '-'}\t"
            f"bean={s.get('beanName') or '-'}\toc={','.join(s.get('objectClass') or [])}"
        )
    for impl in data.get("implementations") or []:
        lines.append(
            f"IMPL\t{impl.get('class')}\tvia={impl.get('via')}\tbundle={impl.get('bundleId')}\t"
            f"plugin={impl.get('plugin') or '-'}"
        )
    return "\n".join(lines + _scan_notes(data)) + "\n"


def format_callers(data: Dict[str, Any]) -> str:
    lines = [
        f"# Callers of {data.get('target')}"
        + (f"#{data['method']}" if data.get("method") else "")
        + f" (count={data.get('count', 0)}, scannedClasses={data.get('scannedClasses', 0)}"
        + (", truncated" if data.get("truncated") else "")
        + ")"
    ]
    for hit in data.get("results") or []:
        lines.append(
            f"{hit.get('class')}\tbundle={hit.get('bundleId')}\tplugin={hit.get('plugin') or '-'}\t"
            f"calls={'; '.join(hit.get('calls') or [])}"
        )
    return "\n".join(lines + _scan_notes(data)) + "\n"


def format_listeners(data: Dict[str, Any]) -> str:
    lines = [
        f"# Listeners of {data.get('event')} (count={data.get('count', 0)}, "
        f"scannedClasses={data.get('scannedClasses', 0)}, scannedBundles={data.get('scannedBundles', 0)}"
        + (", truncated" if data.get("truncated") else "")
        + ")"
    ]
    for hit in data.get("results") or []:
        for m in hit.get("methods") or []:
            name = str(m.get("method") or "").split("(")[0]
            lines.append(
                f"{hit.get('class')}.{name}\tevent={m.get('event')}\tvia={m.get('via')}\t"
                f"bundle={hit.get('bundleId')}\tplugin={hit.get('plugin') or '-'}"
            )
    return "\n".join(lines + _scan_notes(data)) + "\n"


def _bundle_label(b: Optional[Dict[str, Any]]) -> str:
    if not b:
        return "-"
    return f"{b.get('id')} {b.get('symbolicName') or ''} {b.get('version') or ''}".strip()


def format_package(data: Dict[str, Any]) -> str:
    lines = [f"# Package {data.get('package')}" + (" (JDK)" if data.get("jdk") else "")]
    for e in data.get("exporters") or []:
        lib = e.get("library") or {}
        lib_text = ":".join(x for x in (lib.get("groupId"), lib.get("artifactId"), lib.get("version")) if x)
        importers = ", ".join(_bundle_label(b) for b in e.get("importedBy") or [])
        lines.append(
            f"EXPORT\tversion={e.get('version') or '-'}\tbundle={e.get('bundleId')} {e.get('bundle') or ''}"
            + ("\thost" if e.get("host") else "")
            + f"\tplugin={e.get('plugin') or '-'}\timporters={e.get('importers', 0)}"
            + (f" ({importers})" if importers else "")
            + (f"\tlibrary={lib_text}" if lib_text else "")
        )
    private = data.get("privateCopies") or {}
    for p in private.get("bundles") or []:
        lines.append(
            f"PRIVATE\tbundle={p.get('bundleId')} {p.get('bundle') or ''}\tplugin={p.get('plugin') or '-'}\t"
            f"classes={p.get('classes')}" + ("\tshadowed" if p.get("shadowed") else "")
        )
    if private.get("count", 0) > len(private.get("bundles") or []):
        lines.append(f"PRIVATE\t... {private['count']} bundles in all")
    view = data.get("fromBundle")
    if view:
        lines.append(
            f"FROM\tbundle={view.get('bundleId')} {view.get('bundle') or ''}\tsees={view.get('sees')}"
            + (f"\tprovider={_bundle_label(view.get('provider'))}" if view.get("provider") else "")
            + (f"\tversion={view['version']}" if view.get("version") else "")
            + (f"\t{view['note']}" if view.get("note") else "")
        )
    classes = data.get("classes")
    if classes:
        lines.append(
            f"CLASSES\tfrom={classes.get('from')}\tcount={classes.get('count')}"
            + ("\ttruncated" if classes.get("truncated") else "")
        )
        lines.extend(f"  {n}" for n in classes.get("names") or [])
    if data.get("note"):
        lines.append(f"note: {data['note']}")
    return "\n".join(lines) + "\n"


def format_grep(data: Dict[str, Any]) -> str:
    lines = [
        f"# Grep {data.get('query')!r} (count={data.get('count', 0)}, scannedClasses={data.get('scannedClasses', 0)}"
        + (", truncated" if data.get("truncated") else "")
        + ")"
    ]
    for hit in data.get("results") or []:
        lines.append(
            f"{hit.get('class')}\tbundle={hit.get('bundleId')}\tplugin={hit.get('plugin') or '-'}\t"
            f"{' | '.join(hit.get('matches') or [])}"
        )
    return "\n".join(lines + _scan_notes(data)) + "\n"


def format_classes(data: Dict[str, Any]) -> str:
    lines = [
        f"# Classes matching {data.get('query')!r} (count={data.get('count', 0)}"
        + (", truncated: raise --limit or narrow the query" if data.get("truncated") else "")
        + ")"
    ]
    for hit in data.get("results") or []:
        lines.append(
            f"{hit.get('class')}\tbundle={hit.get('bundleId')} {hit.get('bundle') or ''}".rstrip()
            + f"\tplugin={hit.get('plugin') or '-'}"
        )
    return "\n".join(lines) + "\n"


def format_batch(data: Dict[str, Any]) -> str:
    lines = [f"# Batch (count={data.get('count', 0)}" + (", truncated to 10" if data.get("truncated") else "") + ")"]
    for item in data.get("results") or []:
        res = item.get("result") or {}
        status = item.get("status")
        lines.append("")
        lines.append(f"## {item.get('requested')} (status {status})")
        if status != 200:
            err = res.get("error") or "error"
            hint = res.get("hint") or res.get("detail") or ""
            lines.append(f"error: {err}" + (f": {hint}" if hint else ""))
            suggestions = res.get("suggestions")
            if suggestions:
                lines.append("suggestions: " + ", ".join(str(s) for s in suggestions))
            continue
        if "source" in res:
            span = f"lines {res.get('startLine')}-{res.get('endLine')} of {res.get('totalLines')}"
            lines.append(
                f"{res.get('class')} · bundle={res.get('bundleId')} · {res.get('decompiler')} · {span}"
                + (" · truncated" if res.get("truncated") else "")
            )
            if res.get("note"):
                lines.append(f"note: {res['note']}")
            if res.get("warnings"):
                lines.append("warnings: " + "; ".join(res["warnings"]) + f" (try --decompiler {res.get('decompilerFallback')})")
            for key in ("meta", "schema", "example"):  # --meta, and both of --schema
                if res.get(key) is not None:
                    lines.append(f"{key}: " + json.dumps(res[key], separators=(",", ":")))
            lines.append("```java")
            lines.append(str(res.get("source") or "").rstrip("\n"))
            lines.append("```")
        else:
            lines.append(json.dumps(res, separators=(",", ":")))
    return "\n".join(lines) + "\n"


def batch_body(
    classes: List[str],
    *,
    items: Optional[List[Any]] = None,
    op: str = "",
    from_bundle: Optional[int] = None,
    scope: str = "class",
    method: str = "",
    decompiler: str = "vineflower",
    start_line: Optional[int] = None,
    max_lines: Optional[int] = 200,
    line_numbers: bool = False,
    include_source: bool = True,
    include_meta: bool = False,
    include_schema: bool = False,
) -> Dict[str, Any]:
    """The JSON body of POST /code/batch. The flags are defaults for every class or item."""
    if bool(classes) == (items is not None):
        raise ValueError("pass class names or --items, one of them")
    body: Dict[str, Any] = {"items": items} if items is not None else {"classes": list(classes)}
    if scope == "method" and not method and not items:
        raise ValueError("--scope method needs --method")
    defaults = {
        "op": op or None,
        "fromBundle": from_bundle,
        "scope": scope if scope != "class" else None,
        "method": method or None,
        "decompiler": decompiler if decompiler != "vineflower" else None,
        "startLine": start_line,
        "maxLines": max_lines if max_lines else None,
        "lineNumbers": True if line_numbers else None,
        "includeSource": False if not include_source else None,
        "includeMeta": True if include_meta else None,
        "includeSchema": True if include_schema else None,
    }
    body.update({k: v for k, v in defaults.items() if v is not None})
    return body


def mcp_failure(res: Dict[str, Any]) -> Optional[str]:
    """Why a JSON-RPC answer is a failure (an error object, or a tool result with isError), else None."""
    err = res.get("error")
    if err is not None:
        if isinstance(err, dict):
            return f"JSON-RPC error {err.get('code')}: {err.get('message')}"
        return f"JSON-RPC error: {err}"
    result = res.get("result")
    if isinstance(result, dict) and result.get("isError") is True:
        texts = [c.get("text") for c in result.get("content") or [] if isinstance(c, dict) and c.get("text")]
        return "tool error" + (f": {str(texts[0])[:300]}" if texts else "")
    return None


def format_log(data: Dict[str, Any], status: Optional[int] = None) -> str:
    head = [f"# Log of request {data.get('request')}"]
    if status is not None:
        head.append(f"answered {status}")
    for key, label in (("node", "node"), ("matchedBy", "matched by"), ("file", "file")):
        if data.get(key):
            head.append(f"{label} {data.get(key)}")
    if data.get("done") is False:
        head.append("still running")
    lines = [" · ".join(head)]
    if data.get("note"):
        lines.append(f"Note: {data.get('note')}")
    entries = data.get("entries") or []
    if not entries and data.get("known") is not False:
        lines.append("(no log lines)")
    for e in entries:
        lines.append(f"{e.get('level') or '-'}\t{e.get('time') or ''}\t{e.get('text') or ''}")
    return "\n".join(lines) + "\n"


# ---------- CLI ----------


def _add_target_args(sp: argparse.ArgumentParser) -> None:
    sp.add_argument("--class", dest="class_name", default="", help="Fully qualified Java class name")
    sp.add_argument("--op", default="", help="Operation key")
    sp.add_argument("--from-bundle", type=int, default=None, help="Disambiguating OSGi bundle ID")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="rab.py",
        description="Token-efficient CLI for REST API Browser (catalog, decompiler & code intelligence).",
    )
    p.add_argument("--url", help="Base URL (default: $RAB_URL)")
    p.add_argument("--user", help="Username (default: $RAB_USER)")
    p.add_argument("--password", help="Password (default: $RAB_PASSWORD)")
    p.add_argument("--token", help="Bearer PAT (default: $RAB_TOKEN)")
    p.add_argument("--insecure", action="store_true", help="Disable TLS certificate verification")
    p.add_argument("--ca-file", help="CA bundle PEM path (default: $SSL_CERT_FILE)")
    p.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT, help="HTTP timeout seconds (default: 90)")
    p.add_argument("--json", action="store_true", dest="as_json", help="Emit raw JSON instead of compact text/Markdown")
    p.add_argument(
        "--max-chars",
        type=int,
        default=None,
        help=f"Cap on text output (0=unlimited, default: {DEFAULT_MAX_CHARS}). JSON output is never cut: "
        "it is not capped by default, and over an explicit cap the command fails instead",
    )

    sub = p.add_subparsers(dest="cmd", required=True)

    pb = sub.add_parser("brief", help="Compact instance & catalog triage brief")
    pb.add_argument("--top", type=int, default=12, help="Top modules to list (default: 12)")

    sub.add_parser("catalog", help="Catalog summary JSON")

    ps = sub.add_parser("search", help="Search REST operations")
    ps.add_argument("q", nargs="?", default="", help="Free-text query")
    ps.add_argument("--method", default="")
    ps.add_argument("--path", default="")
    ps.add_argument("--module", default="")
    ps.add_argument("--plugin", default="")
    ps.add_argument("--access", default="")
    ps.add_argument("--deprecated", choices=("true", "false"), default=None)
    ps.add_argument("--uses-class", default="")
    ps.add_argument("--limit", type=int, default=25)
    ps.add_argument("--offset", type=int, default=0)
    ps.add_argument("--fields", choices=("compact", "full"), default="compact")

    pr = sub.add_parser("resolve", help="Match a concrete URL to JAX-RS operation keys")
    pr.add_argument("target_url", metavar="url", help="Path or full URL (e.g. /rest/api/2/issue/PROJ-1)")
    pr.add_argument("--method", default="")
    pr.add_argument("--limit", type=int, default=10)

    po = sub.add_parser("openapi", help="Fetch OpenAPI 3.1.0 spec (self or one module)")
    po.add_argument("--module", default="", help="Optional module ID for /catalog/openapi")
    po.add_argument("--no-schemas", action="store_true")
    po.add_argument("--depth", type=int, default=2)

    pc = sub.add_parser("context", help="One-shot operation context (metadata + DTO schemas + handler + impls)")
    pc.add_argument("--op", default="")
    pc.add_argument("--url", dest="target_url", default="")
    pc.add_argument("--method", default="")
    pc.add_argument("--max-lines", type=int, default=250)
    pc.add_argument("--depth", type=int, default=3)
    pc.add_argument("--no-schemas", action="store_true")
    pc.add_argument("--no-impls", action="store_true")
    pc.add_argument("--no-source", action="store_true")
    pc.add_argument("--decompiler", choices=("vineflower", "cfr"), default="vineflower")

    pop = sub.add_parser("operation", help="Combined operation reflection metadata + handler source")
    pop.add_argument("op", help="Operation key")
    pop.add_argument("--scope", choices=("method", "class"), default="method")
    pop.add_argument("--decompiler", choices=("vineflower", "cfr"), default="vineflower")
    pop.add_argument("--view", choices=("compact", "full"), default="compact")
    pop.add_argument("--start-line", type=int, default=None)
    pop.add_argument("--max-lines", type=int, default=200)

    pcl = sub.add_parser("class", help="Inspect Java class bytecode metadata & outline")
    _add_target_args(pcl)
    pcl.add_argument("--view", choices=("compact", "full"), default="compact")
    pcl.add_argument("--outline", action="store_true")
    pcl.add_argument("--impls", action="store_true")

    psr = sub.add_parser("source", help="Decompile Java class or handler method")
    _add_target_args(psr)
    psr.add_argument("--method", default="")
    psr.add_argument("--scope", choices=("class", "method"), default="class")
    psr.add_argument("--decompiler", choices=("vineflower", "cfr"), default="vineflower")
    psr.add_argument("--start-line", type=int, default=None)
    psr.add_argument("--max-lines", type=int, default=200)
    psr.add_argument("--text", action="store_true", help="Request text/plain source without Markdown wrapper")

    psc = sub.add_parser("schema", help="Draft 2020-12 JSON Schema & DTO example payload")
    _add_target_args(psc)
    psc.add_argument("--depth", type=int, default=3)
    psc.add_argument("--no-example", action="store_true")

    pi = sub.add_parser("impls", help="Find live OSGi services and concrete implementations")
    _add_target_args(pi)
    pi.add_argument("--bundle-id", type=int, default=None)
    pi.add_argument("--plugin", default="")
    pi.add_argument("--include-abstract", action="store_true")
    pi.add_argument("--limit", type=int, default=30)

    pcal = sub.add_parser("callers", help="Find constant-pool callers across wired OSGi bundles")
    _add_target_args(pcal)
    pcal.add_argument("--method", default="")
    pcal.add_argument("--bundle-id", type=int, default=None)
    pcal.add_argument("--plugin", default="")
    pcal.add_argument("--package-prefix", default="")
    pcal.add_argument("--limit", type=int, default=50)

    plis = sub.add_parser("listeners", help="Find the classes that listen for an event class (sysadmin)")
    _add_target_args(plis)
    plis.add_argument("--bundle-id", type=int, default=None)
    plis.add_argument("--plugin", default="")
    plis.add_argument("--package-prefix", default="")
    plis.add_argument("--exact", action="store_true", help="Only listeners of the event's own class, not its supertypes")
    plis.add_argument("--limit", type=int, default=50)

    ppkg = sub.add_parser("package", help="Exporters, versions, private copies and classes of one Java package (sysadmin)")
    ppkg.add_argument("--name", required=True, help="Package name, e.g. com.fasterxml.jackson.databind")
    ppkg.add_argument("--from-bundle", type=int, default=None, help="Say which copy this bundle is wired to")
    ppkg.add_argument("--limit", type=int, default=100, help="Most class names to list")

    pgr = sub.add_parser("grep", help="Search bytecode constant-pool strings & UTF-8 literals")
    pgr.add_argument("q", help="Search string")
    pgr.add_argument("--bundle-id", type=int, default=None)
    pgr.add_argument("--plugin", default="")
    pgr.add_argument("--package-prefix", default="")
    pgr.add_argument("--case-sensitive", action="store_true")
    pgr.add_argument("--limit", type=int, default=50)

    pcls = sub.add_parser("classes", help="Search class names across active bundles (sysadmin)")
    pcls.add_argument("q", help="Part of a class name, at least 2 characters")
    pcls.add_argument("--bundle-id", type=int, default=None)
    pcls.add_argument("--limit", type=int, default=30, help="Most results, 1-100 (default: 30)")

    pbat = sub.add_parser(
        "batch",
        help=f"Decompile or inspect up to {BATCH_MAX_ITEMS} classes in one call (sysadmin)",
        description=f"POST /code/batch: up to {BATCH_MAX_ITEMS} classes, or items, in one call; the body may be "
        f"{BATCH_MAX_BODY_BYTES} bytes at most.",
    )
    pbat.add_argument("classes", nargs="*", help="Fully qualified class names")
    pbat.add_argument("--items", default=None, help='Raw JSON array of items instead of classes, e.g. [{"class":"a.B","scope":"method","method":"run"},{"op":"..."}]')
    pbat.add_argument("--op", default="", help="Operation key whose bundle resolves the classes")
    pbat.add_argument("--from-bundle", type=int, default=None)
    pbat.add_argument("--scope", choices=("class", "method"), default="class")
    pbat.add_argument("--method", default="")
    pbat.add_argument("--decompiler", choices=("vineflower", "cfr"), default="vineflower")
    pbat.add_argument("--start-line", type=int, default=None)
    pbat.add_argument("--max-lines", type=int, default=200, help="Lines per class (default: 200; 0 = all)")
    pbat.add_argument("--line-numbers", action="store_true")
    pbat.add_argument("--no-source", action="store_true", help="Class metadata instead of source")
    pbat.add_argument("--meta", action="store_true", help="Add class metadata to the source")
    pbat.add_argument("--schema", action="store_true", help="Add the JSON Schema and example of each class")

    pgraph = sub.add_parser("graph", help="Typed BFS dependency graph traversal")
    _add_target_args(pgraph)
    pgraph.add_argument("--depth", type=int, default=1)
    pgraph.add_argument("--max-nodes", type=int, default=30)
    pgraph.add_argument("--preset", default="domain")
    pgraph.add_argument("--edge-kinds", default="")
    pgraph.add_argument("--package-prefix", default="")
    pgraph.add_argument("--include-sources", action="store_true")
    pgraph.add_argument("--decompiler", choices=("vineflower", "cfr"), default="vineflower")
    pgraph.add_argument("--include-jdk", action="store_true")
    pgraph.add_argument("--exclude-libraries", action="store_true")

    pres = sub.add_parser("resource", help="List or read non-binary OSGi bundle resources")
    pres.add_argument("--bundle-id", type=int, default=None)
    pres.add_argument("--plugin", default="")
    pres.add_argument("--path", default="")
    pres.add_argument("--prefix", default="")
    pres.add_argument("--start-line", type=int, default=None)
    pres.add_argument("--max-lines", type=int, default=200)
    pres.add_argument("--limit", type=int, default=100)

    ppl = sub.add_parser("plugin", help="Inspect Atlassian plugin metadata and modules")
    ppl.add_argument("key", help="Plugin key")
    ppl.add_argument("--view", choices=("compact", "full"), default="compact")

    penv = sub.add_parser("env", help="Inspect instance, cluster topology, JVM heap, and runtime paths")
    penv.add_argument("--format", choices=("json", "markdown", "brief"), default="markdown")
    penv.add_argument("--max-chars", type=int, dest="sub_max_chars", default=None)

    ppls = sub.add_parser("plugins", help="List installed and bundled Atlassian plugins")
    ppls.add_argument("--q", default="")
    ppls.add_argument("--origin", default="", help="user, product, bundled, or app")
    ppls.add_argument("--enabled", choices=("true", "false"), default=None)
    ppls.add_argument("--limit", type=int, default=100)
    ppls.add_argument("--format", choices=("json", "markdown"), default="markdown")
    ppls.add_argument("--max-chars", type=int, dest="sub_max_chars", default=None)

    pflt = sub.add_parser("filters", help="List or match enabled servlet filters")
    pflt.add_argument("--url", dest="target_url", default="")
    pflt.add_argument("--plugin", default="")
    pflt.add_argument("--q", default="")
    pflt.add_argument("--include-rest", action="store_true")
    pflt.add_argument("--limit", type=int, default=100)
    pflt.add_argument("--format", choices=("json", "markdown"), default="markdown")
    pflt.add_argument("--max-chars", type=int, dest="sub_max_chars", default=None)

    sub.add_parser("echo", help="Echo server-visible headers with credentials redacted")

    plog = sub.add_parser("log", help="Log lines one request wrote on its node (sysadmin)")
    plog_target = plog.add_mutually_exclusive_group(required=True)
    plog_target.add_argument("--request", dest="request_id", default=None, help="The X-RAB-Request-Id the request was sent with")
    plog_target.add_argument("--get", dest="get_path", default=None, help="Send a GET to this path with a fresh id, then read its log")
    plog.add_argument("--polls", type=int, default=10, help="Pages to read at most while the request still runs")
    plog.add_argument("--max-chars", type=int, dest="sub_max_chars", default=None)

    pmcp = sub.add_parser("mcp", help="Invoke built-in read-only MCP JSON-RPC endpoint")
    pmcp.add_argument("rpc_method", help="JSON-RPC method (e.g. tools/list, tools/call, resources/read)")
    pmcp.add_argument("--params", default=None, help="Raw JSON params object")
    pmcp.add_argument("--name", default=None, help="Shortcut name (tool or prompt name)")
    pmcp.add_argument("--args", dest="tool_args", default=None, help="Shortcut JSON arguments for tools/call or prompts/get")
    pmcp.add_argument("--uri", default=None, help="Shortcut resource URI for resources/read")

    return p


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        client = RabClient.from_env(
            base_url=args.url,
            user=args.user,
            password=args.password,
            token=args.token,
            insecure=args.insecure,
            ca_file=args.ca_file,
            timeout=args.timeout,
        )

        out: Union[str, Dict[str, Any]]
        failed: Optional[str] = None
        if args.cmd == "brief":
            out = client.brief(top=args.top, as_json=args.as_json)
        elif args.cmd == "catalog":
            out = client.catalog()
        elif args.cmd == "search":
            out = client.search(
                args.q,
                method=args.method,
                path=args.path,
                module=args.module,
                plugin=args.plugin,
                access=args.access,
                deprecated=(None if args.deprecated is None else args.deprecated == "true"),
                uses_class=args.uses_class,
                limit=args.limit,
                offset=args.offset,
                fields=args.fields,
                as_json=args.as_json,
            )
        elif args.cmd == "resolve":
            out = client.resolve(args.target_url, method=args.method, limit=args.limit, as_json=args.as_json)
        elif args.cmd == "openapi":
            out = client.openapi(
                module=args.module, include_schemas=not args.no_schemas, schema_depth=args.depth
            )
        elif args.cmd == "context":
            out = client.context(
                op=args.op,
                url=args.target_url,
                method=args.method,
                max_lines=args.max_lines,
                max_chars=None if args.as_json or args.max_chars == 0 else (args.max_chars or DEFAULT_MAX_CHARS),
                schema_depth=args.depth,
                include_schemas=not args.no_schemas,
                include_impls=not args.no_impls,
                include_source=not args.no_source,
                decompiler=args.decompiler,
                as_json=args.as_json,
            )
        elif args.cmd == "operation":
            out = client.operation(
                args.op,
                scope=args.scope,
                decompiler=args.decompiler,
                view=args.view,
                start_line=args.start_line,
                max_lines=args.max_lines,
                as_json=args.as_json,
            )
        elif args.cmd == "class":
            out = client.inspect_class(
                class_name=args.class_name,
                op=args.op,
                from_bundle=args.from_bundle,
                view=args.view,
                outline=args.outline,
                include_impls=args.impls,
                as_json=args.as_json,
            )
        elif args.cmd == "source":
            out = client.source(
                class_name=args.class_name,
                op=args.op,
                method=args.method,
                scope=args.scope,
                decompiler=args.decompiler,
                from_bundle=args.from_bundle,
                start_line=args.start_line,
                max_lines=args.max_lines,
                text_only=args.text,
                as_json=args.as_json,
            )
        elif args.cmd == "schema":
            out = client.schema(
                class_name=args.class_name,
                op=args.op,
                from_bundle=args.from_bundle,
                depth=args.depth,
                include_example=not args.no_example,
                as_json=args.as_json,
            )
        elif args.cmd == "impls":
            res = client.impls(
                class_name=args.class_name,
                op=args.op,
                from_bundle=args.from_bundle,
                bundle_id=args.bundle_id,
                plugin=args.plugin,
                include_abstract=args.include_abstract,
                limit=args.limit,
            )
            out = res if args.as_json else format_impls(res)
        elif args.cmd == "callers":
            res = client.callers(
                class_name=args.class_name,
                method=args.method,
                op=args.op,
                from_bundle=args.from_bundle,
                bundle_id=args.bundle_id,
                plugin=args.plugin,
                package_prefix=args.package_prefix,
                limit=args.limit,
            )
            out = res if args.as_json else format_callers(res)
        elif args.cmd == "listeners":
            res = client.listeners(
                class_name=args.class_name,
                op=args.op,
                from_bundle=args.from_bundle,
                bundle_id=args.bundle_id,
                plugin=args.plugin,
                package_prefix=args.package_prefix,
                include_supertypes=not args.exact,
                limit=args.limit,
            )
            out = res if args.as_json else format_listeners(res)
        elif args.cmd == "package":
            res = client.package(args.name, from_bundle=args.from_bundle, limit=args.limit)
            out = res if args.as_json else format_package(res)
        elif args.cmd == "grep":
            res = client.grep(
                args.q,
                bundle_id=args.bundle_id,
                plugin=args.plugin,
                package_prefix=args.package_prefix,
                case_sensitive=args.case_sensitive,
                limit=args.limit,
            )
            out = res if args.as_json else format_grep(res)
        elif args.cmd == "classes":
            res = client.search_classes(args.q, limit=args.limit, bundle_id=args.bundle_id)
            out = res if args.as_json else format_classes(res)
        elif args.cmd == "batch":
            items = None
            if args.items is not None:
                items = json.loads(args.items)
                if not isinstance(items, list):
                    raise ValueError("--items takes a JSON array")
            body = batch_body(
                args.classes,
                items=items,
                op=args.op,
                from_bundle=args.from_bundle,
                scope=args.scope,
                method=args.method,
                decompiler=args.decompiler,
                start_line=args.start_line,
                max_lines=args.max_lines,
                line_numbers=args.line_numbers,
                include_source=not args.no_source,
                include_meta=args.meta,
                include_schema=args.schema,
            )
            res = client.batch(body)
            out = res if args.as_json else format_batch(res)
        elif args.cmd == "graph":
            out = client.graph(
                class_name=args.class_name,
                op=args.op,
                from_bundle=args.from_bundle,
                depth=args.depth,
                max_nodes=args.max_nodes,
                preset=args.preset,
                edge_kinds=args.edge_kinds,
                include_jdk=args.include_jdk,
                exclude_libraries=args.exclude_libraries,
                package_prefix=args.package_prefix,
                include_sources=args.include_sources,
                decompiler=args.decompiler,
            )
        elif args.cmd == "resource":
            out = client.resource(
                bundle_id=args.bundle_id,
                plugin=args.plugin,
                path=args.path,
                prefix=args.prefix,
                start_line=args.start_line,
                max_lines=args.max_lines,
                limit=args.limit,
                as_json=args.as_json,
            )
        elif args.cmd == "plugin":
            out = client.plugin(args.key, view=args.view)
        elif args.cmd == "env":
            out = client.environment(fmt="json" if args.as_json else args.format)
        elif args.cmd == "plugins":
            out = client.plugins(
                q=args.q,
                origin=args.origin,
                enabled=(None if args.enabled is None else args.enabled == "true"),
                limit=args.limit,
                fmt="json" if args.as_json else args.format,
            )
        elif args.cmd == "filters":
            out = client.filters(
                url=args.target_url,
                plugin=args.plugin,
                q=args.q,
                include_rest=args.include_rest,
                limit=args.limit,
                fmt="json" if args.as_json else args.format,
            )
        elif args.cmd == "echo":
            out = client.echo()
        elif args.cmd == "log":
            status: Optional[int] = None
            rid = args.request_id
            if args.get_path:
                rid, status = client.traced_get(args.get_path)
            res = client.follow_log(rid, polls=args.polls)
            out = res if args.as_json else format_log(res, status)
        elif args.cmd == "mcp":
            params: Optional[Dict[str, Any]] = json.loads(args.params) if args.params else None
            if params is None:
                if args.name:
                    params = {"name": args.name}
                    if args.tool_args:
                        params["arguments"] = json.loads(args.tool_args)
                elif args.uri:
                    params = {"uri": args.uri}
            out = client.mcp(args.rpc_method, params)
            if not out:
                out = "accepted (notification: no answer)\n"
            else:
                failed = mcp_failure(out)
        else:
            raise ValueError(f"Unknown command: {args.cmd}")

        sub_max = getattr(args, "sub_max_chars", None)
        explicit_max = sub_max if sub_max is not None else args.max_chars
        if isinstance(out, dict):
            text = json.dumps(out, separators=(",", ":")) + "\n"
            # JSON is never cut: a cut document is not JSON. Over an explicit cap, fail instead.
            if explicit_max is not None and 0 < explicit_max < len(text):
                raise ValueError(
                    f"the JSON answer has {len(text)} chars, more than --max-chars {explicit_max}, and JSON is "
                    "never cut: narrow the query (--limit, --max-lines, a filter) or pass --max-chars 0"
                )
        else:
            text = str(out)
            if not text.endswith("\n"):
                text += "\n"
            text = clip_output(text, DEFAULT_MAX_CHARS if explicit_max is None else explicit_max)
        try:
            sys.stdout.write(text)
            sys.stdout.flush()
        except UnicodeEncodeError as exc:  # a ValueError, but not a usage error
            sys.stderr.write(f"output error: stdout cannot encode the answer ({exc.reason}); set PYTHONIOENCODING=utf-8\n")
            return 1
        if failed:
            sys.stderr.write(f"rab error: {failed}\n")
            return 1
        return 0
    except ValueError as exc:
        sys.stderr.write(f"usage error: {exc}\n")
        return 2
    except RabError as exc:
        sys.stderr.write(f"rab error: {exc}\n")
        return 1
    except urllib.error.URLError as exc:
        sys.stderr.write(f"network error: {exc.reason}\n")
        return 1
    except http.client.HTTPException as exc:
        sys.stderr.write(f"http error: {type(exc).__name__}: {exc}\n")
        return 1
    except OSError as exc:  # TimeoutError, ConnectionResetError, ssl.SSLError
        sys.stderr.write(f"network error: {type(exc).__name__}: {exc}\n")
        return 1


def _utf8_stdio() -> None:
    """Writes UTF-8 whatever the console's code page: the answers carry characters such as '→',
    which a Windows pipe in cp1252 cannot encode."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except (ValueError, OSError):
                pass


if __name__ == "__main__":
    _utf8_stdio()
    sys.exit(main())
