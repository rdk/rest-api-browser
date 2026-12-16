#!/usr/bin/env python3
"""Verify REST API Browser's MCP endpoint over Bearer PAT authentication only.

Runs initialize, notifications/initialized, ping, tools/list, tools/call,
resources/list, resources/templates/list, resources/read, prompts/list, and
prompts/get against <url>/rest/restbrowser/1/mcp using ONLY
``Authorization: Bearer <PAT>`` (no cookies, no Basic Auth, no X-Atlassian-Token),
and the protocol's edges: a request without an id, a JSON-RPC batch and a tool
argument of the wrong type.

If --pat is omitted, creates a short-lived (1-day) Data Center PAT via
``POST /rest/pat/latest/tokens`` using --user / --password and revokes it in a
``finally`` block regardless of pass/failure.
"""

import argparse
import base64
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


def make_ssl_context(ca_file=None, insecure=False):
    if insecure:
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        return ctx
    if ca_file:
        return ssl.create_default_context(cafile=ca_file)
    return None


def http_json(method, url, headers, body_obj=None, ctx=None, timeout=60):
    data = None if body_obj is None else json.dumps(body_obj).encode('utf-8')
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=timeout) as resp:
            raw = resp.read().decode('utf-8', 'replace')
            return resp.status, json.loads(raw) if raw.strip() else None
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        try:
            parsed = json.loads(raw) if raw.strip() else raw
        except ValueError:
            parsed = raw
        return e.code, parsed


# the product.sh instance of each product, as smoke.py and the Playwright suite pick it
PRODUCT_URLS = {'jira': 'http://localhost:2992/jira', 'confluence': 'http://localhost:1992/confluence'}


def default_url(env):
    """RAB_URL, else the product.sh instance of RAB_PRODUCT (Jira when unset); None for an unknown product."""
    return env.get('RAB_URL') or PRODUCT_URLS.get(env.get('RAB_PRODUCT', 'jira').lower())


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--url', default=default_url(os.environ),
                    help='default: RAB_URL, else the product.sh instance of RAB_PRODUCT (jira or confluence)')
    ap.add_argument('--pat', default=os.environ.get('RAB_PAT'))
    ap.add_argument('--user', default=os.environ.get('RAB_USER', 'admin'))
    ap.add_argument('--password', default=os.environ.get('RAB_PASSWORD', 'admin'))
    ap.add_argument('--ca-file', default=os.environ.get('RAB_CA_FILE') or os.environ.get('SSL_CERT_FILE'))
    ap.add_argument('--insecure', action='store_true', help='skip TLS certificate verification')
    ap.add_argument('--allow-remote', action='store_true', help='allow non-localhost URL')
    a = ap.parse_args()
    if not a.url:
        print('FAIL RAB_PRODUCT is jira or confluence, not %s (or pass --url)' % os.environ.get('RAB_PRODUCT'),
              file=sys.stderr)
        return 2
    try:
        return run(a)
    except urllib.error.URLError as e:   # no answer at all (an HTTP error is an answer: http_json returns it)
        print('FAIL %s does not answer: %s' % (a.url.rstrip('/'), e.reason), file=sys.stderr)
        return 2


def run(a):
    base = a.url.rstrip('/')
    host = urllib.parse.urlparse(base).hostname or ''
    if not a.allow_remote and host not in ('localhost', '127.0.0.1', '::1'):
        print('FAIL refuse non-localhost URL without --allow-remote', file=sys.stderr)
        return 2

    ctx = make_ssl_context(a.ca_file, a.insecure)
    mcp_url = base + '/rest/restbrowser/1/mcp'

    pat = a.pat
    temp_token_id = None
    basic_headers = None

    if not pat:
        cred = base64.b64encode(('%s:%s' % (a.user, a.password)).encode('utf-8')).decode('ascii')
        basic_headers = {
            'Authorization': 'Basic ' + cred,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-Atlassian-Token': 'no-check',
        }
        tok_name = 'rab-mcp-check-%d' % int(time.time())
        status, created = http_json(
            'POST', base + '/rest/pat/latest/tokens',
            basic_headers, {'name': tok_name, 'expirationDuration': 1}, ctx=ctx,
        )
        if status not in (200, 201) or not isinstance(created, dict) or not created.get('rawToken'):
            print('FAIL could not create temporary PAT via /rest/pat/latest/tokens: HTTP %s' % status, file=sys.stderr)
            return 2
        pat = created['rawToken']
        temp_token_id = created.get('id')

    results = []

    def check(name, ok, detail=''):
        results.append((name, bool(ok)))
        print('%s %s%s' % ('PASS' if ok else 'FAIL', name, '' if ok or not detail else ' -- %s' % (detail,)))
        return bool(ok)

    pat_headers = {
        'Authorization': 'Bearer ' + pat,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
    }

    def rpc(req_id, method, params=None):
        payload = {'jsonrpc': '2.0', 'method': method}
        if req_id is not None:
            payload['id'] = req_id
        if params is not None:
            payload['params'] = params
        return http_json('POST', mcp_url, pat_headers, payload, ctx=ctx)

    try:
        s, init = rpc(1, 'initialize')
        init_res = (init or {}).get('result', {}) if isinstance(init, dict) else {}
        caps = init_res.get('capabilities', {}) if isinstance(init_res, dict) else {}
        check('PAT initialize returns protocolVersion and tools/resources/prompts capabilities',
              s == 200 and init_res.get('protocolVersion') == '2025-03-26'
              and all(k in caps for k in ('tools', 'resources', 'prompts')), (s, caps))

        s_notif, notif = rpc(None, 'notifications/initialized')
        check('PAT notifications/initialized answers 202 with no body', s_notif == 202 and notif is None, (s_notif, notif))

        # without an id every method is a notification (JSON-RPC 2.0): never answered, whatever it names
        s_noid, noid = rpc(None, 'ping')
        check('PAT a request without an id answers 202 with no body', s_noid == 202 and noid is None, (s_noid, noid))

        s_ping, ping = rpc(2, 'ping')
        check('PAT ping returns empty result object', s_ping == 200 and isinstance(ping, dict) and ping.get('result') == {}, s_ping)

        s_tl, tl = rpc(3, 'tools/list')
        tools = ((tl or {}).get('result') or {}).get('tools') if isinstance(tl, dict) else None
        check('PAT tools/list returns at least 4 tools', s_tl == 200 and isinstance(tools, list) and len(tools) >= 4,
              (s_tl, len(tools) if isinstance(tools, list) else tools))

        instructions = init_res.get('instructions') or '' if isinstance(init_res, dict) else ''
        named = set(re.findall(r'\b[a-z]+(?:_[a-z]+)+\b', instructions))
        tool_names = {t.get('name') for t in (tools or []) if isinstance(t, dict)}
        catalog_tools = {'search_operations', 'resolve_url', 'get_catalog_summary', 'export_module_openapi'}
        if isinstance(tools, list) and len(tools) >= 19:
            key_tools = {'resolve_url', 'investigate_operation_context', 'decompile_source', 'grep_bytecode',
                         'find_callers', 'inspect_class', 'get_environment'}
            check('PAT initialize instructions route sysadmin questions to the key tools, all of them listed',
                  len(instructions) <= 1500 and key_tools <= named and named <= tool_names,
                  (len(instructions), sorted(key_tools - named), sorted(named - tool_names)))
        else:
            check('PAT initialize instructions name only catalog tools for a licensed user',
                  len(instructions) <= 1500 and bool(named) and named <= catalog_tools,
                  (len(instructions), sorted(named - catalog_tools)))

        s_tc, tc = rpc(4, 'tools/call', {'name': 'search_operations', 'arguments': {'limit': 2}})
        tc_res = (tc or {}).get('result') or {} if isinstance(tc, dict) else {}
        check('PAT tools/call(search_operations) succeeds', s_tc == 200 and tc_res.get('isError') is False and bool(tc_res.get('content')),
              (s_tc, tc_res.get('isError')))

        s_tf, tf = rpc(11, 'tools/call', {'name': 'search_operations', 'arguments': {'limit': 2, 'fields': 'full'}})
        tf_res = (tf or {}).get('result') or {} if isinstance(tf, dict) else {}
        tf_txt = (tf_res.get('content') or [{}])[0].get('text') or ''
        try:
            tf_ops = (json.loads(tf_txt) or {}).get('operations')
        except (ValueError, AttributeError):
            tf_ops = None
        # fields=full gives each hit as {fullPath, operation{...}}; compact gives {key, method, fullPath, ...}
        check('PAT tools/call(search_operations, fields=full) is accepted and answers whole operations',
              s_tf == 200 and tf_res.get('isError') is False and isinstance(tf_ops, list)
              and all(isinstance(o, dict) and isinstance(o.get('operation'), dict) for o in tf_ops),
              (s_tf, tf_txt[:160]))

        s_ta, ta = rpc(12, 'tools/call', {'name': 'search_operations', 'arguments': {'limit': ''}})
        ta_err = (ta or {}).get('error') or {} if isinstance(ta, dict) else {}
        check('PAT tools/call with an argument of the wrong type (limit: "") is JSON-RPC error -32602 naming it',
              s_ta == 200 and ta_err.get('code') == -32602 and 'limit' in (ta_err.get('message') or ''), (s_ta, ta))

        s_bt, bt = http_json('POST', mcp_url, pat_headers, [
            {'jsonrpc': '2.0', 'id': 13, 'method': 'ping'},
            {'jsonrpc': '2.0', 'id': 14, 'method': 'tools/list'},
        ], ctx=ctx)
        bt_by_id = {x.get('id'): x for x in bt if isinstance(x, dict)} if isinstance(bt, list) else {}
        check('PAT a JSON-RPC batch of two requests is answered with an array of their two answers',
              s_bt == 200 and isinstance(bt, list) and len(bt) == 2 and set(bt_by_id) == {13, 14}
              and bt_by_id[13].get('result') == {}
              and bool((bt_by_id[14].get('result') or {}).get('tools')), (s_bt, str(bt)[:160]))

        s_rl, rl = rpc(5, 'resources/list')
        resources = ((rl or {}).get('result') or {}).get('resources') if isinstance(rl, dict) else None
        uris = {r.get('uri') for r in (resources or []) if isinstance(r, dict)}
        check('PAT resources/list includes llms.txt, catalog summary, and openapi/self',
              s_rl == 200 and {'rab://llms.txt', 'rab://llms-full.txt', 'rab://catalog/summary', 'rab://openapi/self'}.issubset(uris),
              (s_rl, sorted(uris)))

        if isinstance(tools, list) and len(tools) >= 19:
            check('PAT resources/list includes rab://environment for sysadmin',
                  'rab://environment' in uris, sorted(uris))
            s_er, er = rpc(50, 'resources/read', {'uri': 'rab://environment'})
            e_contents = ((er or {}).get('result') or {}).get('contents') if isinstance(er, dict) else None
            e_txt = e_contents[0].get('text', '') if isinstance(e_contents, list) and e_contents else ''
            e_ok = False
            if s_er == 200 and e_txt.strip():
                try:
                    e_ok = json.loads(e_txt).get('format') == 1
                except ValueError:
                    e_ok = False
            check('PAT resources/read(rab://environment) returns format=1 JSON', e_ok, (s_er, e_txt[:120]))

            for call_id, t_name, t_args in (
                (51, 'get_environment', {'format': 'brief'}),
                (52, 'list_plugins', {'limit': 3}),
                (53, 'find_servlet_filters', {'limit': 5}),
            ):
                s_x, x_res_raw = rpc(call_id, 'tools/call', {'name': t_name, 'arguments': t_args})
                x_res = (x_res_raw or {}).get('result') or {} if isinstance(x_res_raw, dict) else {}
                check('PAT tools/call(%s) succeeds' % t_name,
                      s_x == 200 and x_res.get('isError') is False and bool(x_res.get('content')),
                      (s_x, x_res.get('isError')))

        s_rtl, rtl = rpc(6, 'resources/templates/list')
        tpls = ((rtl or {}).get('result') or {}).get('resourceTemplates') if isinstance(rtl, dict) else None
        check('PAT resources/templates/list returns module OpenAPI template',
              s_rtl == 200 and isinstance(tpls, list) and any(t.get('uriTemplate') == 'rab://catalog/openapi/{module}' for t in tpls),
              (s_rtl, tpls))

        first_mod = None
        for r_uri in ('rab://llms.txt', 'rab://catalog/summary', 'rab://openapi/self'):
            s_rr, rr = rpc(7, 'resources/read', {'uri': r_uri})
            contents = ((rr or {}).get('result') or {}).get('contents') if isinstance(rr, dict) else None
            txt = contents[0].get('text', '') if isinstance(contents, list) and contents else ''
            check('PAT resources/read(%s) returns non-empty text' % r_uri, s_rr == 200 and bool(txt.strip()), (s_rr, len(txt)))
            if r_uri == 'rab://catalog/summary' and txt.strip():
                try:
                    mods = json.loads(txt).get('modules') or []
                    ok_mod = next((m for m in mods if m.get('state') == 'ok'), None)
                    if ok_mod:
                        first_mod = ok_mod.get('id')
                except ValueError:
                    pass

        if first_mod:
            mod_uri = 'rab://catalog/openapi/' + urllib.parse.quote(first_mod, safe='')
            s_mr, mr = rpc(8, 'resources/read', {'uri': mod_uri})
            m_contents = ((mr or {}).get('result') or {}).get('contents') if isinstance(mr, dict) else None
            m_txt = m_contents[0].get('text', '') if isinstance(m_contents, list) and m_contents else ''
            check('PAT resources/read(module OpenAPI) returns OpenAPI 3.1 JSON',
                  s_mr == 200 and ('"openapi": "3.1.0"' in m_txt or '"openapi":"3.1.0"' in m_txt), (s_mr, m_txt[:120]))

        s_pl, pl = rpc(9, 'prompts/list')
        prompts = ((pl or {}).get('result') or {}).get('prompts') if isinstance(pl, dict) else None
        p_names = {p.get('name') for p in (prompts or []) if isinstance(p, dict)}
        check('PAT prompts/list exposes explore-endpoint-payload',
              s_pl == 200 and 'explore-endpoint-payload' in p_names, (s_pl, sorted(p_names)))

        s_pg, pg = rpc(10, 'prompts/get', {'name': 'explore-endpoint-payload', 'arguments': {'query': 'serverInfo'}})
        msgs = ((pg or {}).get('result') or {}).get('messages') if isinstance(pg, dict) else None
        p_txt = ((msgs[0].get('content') or {}).get('text') or '') if isinstance(msgs, list) and msgs else ''
        check('PAT prompts/get(explore-endpoint-payload) interpolates query argument',
              s_pg == 200 and 'serverInfo' in p_txt, (s_pg, p_txt[:120]))
    finally:
        if temp_token_id is not None and basic_headers is not None:
            del_url = base + '/rest/pat/latest/tokens/' + urllib.parse.quote(str(temp_token_id), safe='')
            s_del, _ = http_json('DELETE', del_url, basic_headers, ctx=ctx)
            if s_del not in (200, 204, 404):
                print('WARN failed to revoke temporary PAT id=%s: HTTP %s' % (temp_token_id, s_del), file=sys.stderr)

    failed = [n for n, ok in results if not ok]
    print('%d checks, %d passed, %d failed' % (len(results), len(results) - len(failed), len(failed)))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
