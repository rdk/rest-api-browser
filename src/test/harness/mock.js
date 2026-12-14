/* Offline mock backend for src/test/harness/index.html; intercepts /ctx/... fetch requests. */
(function () {
  'use strict';

  var CTX = '/ctx';
  var RAB_PREFIX = CTX + '/rest/restbrowser/1';
  var realFetch = window.fetch.bind(window);
  var params = new URLSearchParams(window.location.search);
  var failMode = params.get('fail') || '';
  var liveScalpel = params.get('scalpel') !== '0';
  var sysadmin = failMode !== 'system-admin-only';
  var HASH = 'mock-hash-001';

  var LONG_TRACE_VALUE = 'L'.repeat(10600);

  var MODULES = [
    {
      id: 'jira:api2',
      path: 'api/2',
      origin: 'product',
      stability: 'supported',
      source: 'jersey',
      state: 'ok',
      opCount: 4,
      plugin: { key: 'com.atlassian.jira.rest', name: 'Jira REST Plugin', version: '11.3.13' },
    },
    {
      id: 'com.example.app:internal',
      path: 'internal/1',
      // a user-installed plugin's module that is not on the product's supported list: the server says 'app'
      // (ProductAdapter.stability); 'internal' is for the product's and bundled plugins' modules
      origin: 'user',
      stability: 'app',
      source: 'jersey',
      state: 'ok',
      opCount: 1,
      plugin: { key: 'com.example.app', name: 'Example App', version: '1.0.0' },
    },
  ];

  var OPERATIONS = [
    {
      key: 'jira:api2:GET:serverInfo',
      module: 'jira:api2',
      method: 'GET',
      path: 'serverInfo',
      consumes: [],
      produces: ['application/json'],
      params: [],
      summary: 'Get mock server info',
      description: 'Returns server metadata and a large diagnostic field for testing View full and Wrap.',
      returnType: 'ServerInfoBean',
      returnJavaType: 'com.example.ServerInfoBean',
    },
    {
      key: 'jira:api2:GET:issue/{}',
      module: 'jira:api2',
      method: 'GET',
      path: 'issue/{id}',
      consumes: [],
      produces: ['application/json'],
      params: [
        { name: 'id', in: 'path', type: 'String', javaType: 'java.lang.String', required: true, description: 'Issue key' },
        { name: 'fields', in: 'query', type: 'String', javaType: 'java.lang.String', required: false, description: 'Comma-separated fields' },
      ],
      summary: 'Get issue by key',
      returnType: 'IssueBean',
      returnJavaType: 'com.example.IssueBean',
    },
    {
      key: 'jira:api2:POST:issue',
      module: 'jira:api2',
      method: 'POST',
      path: 'issue',
      consumes: ['application/json'],
      produces: ['application/json'],
      params: [],
      bodyType: 'com.example.CreateIssueRequest',
      bodyJavaType: 'com.example.CreateIssueRequest',
      summary: 'Create mock issue',
      returnType: 'IssueBean',
      returnJavaType: 'com.example.IssueBean',
    },
    {
      key: 'jira:api2:POST:upload',
      module: 'jira:api2',
      method: 'POST',
      path: 'upload',
      consumes: ['application/x-www-form-urlencoded'],
      produces: ['application/json'],
      params: [
        { name: 'comment', in: 'form', type: 'String', javaType: 'java.lang.String', required: false, description: 'Comment text' },
      ],
      summary: 'Post mock form comment',
    },
    {
      key: 'com.example.app:internal:GET:ping',
      module: 'com.example.app:internal',
      method: 'GET',
      path: 'ping',
      consumes: [],
      produces: ['application/json'],
      params: [],
      summary: 'Internal health ping',
    },
  ];

  var RESOURCE_SOURCE = [
    'package com.example;',
    '',
    'import javax.ws.rs.GET;',
    'import javax.ws.rs.Path;',
    'import javax.ws.rs.Produces;',
    'import javax.ws.rs.core.Response;',
    '',
    '@Path("serverInfo")',
    'public class ServerInfoResource {',
    '    private final ServerInfoService service;',
    '',
    '    public ServerInfoResource(ServerInfoService service) {',
    '        this.service = service;',
    '    }',
    '',
    '    @GET',
    '    @Produces("application/json")',
    '    public Response getServerInfo() {',
    '        return Response.ok(service.buildInfo()).build();',
    '    }',
    '}',
  ].join('\n');

  var SERVICE_SOURCE = [
    'package com.example;',
    '',
    'public interface ServerInfoService {',
    '    String buildInfo();',
    '}',
  ].join('\n');

  var IMPL_SOURCE = [
    'package com.example;',
    '',
    'public class DefaultServerInfoService implements ServerInfoService {',
    '    @Override',
    '    public String buildInfo() {',
    '        return "ok";',
    '    }',
    '}',
  ].join('\n');

  var STATUS_TEXT = {
    200: 'OK',
    201: 'Created',
    202: 'Accepted',
    204: 'No Content',
    400: 'Bad Request',
    409: 'Conflict',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
  };

  function jsonResponse(obj, status) {
    var code = status || 200;
    return Promise.resolve(new Response(JSON.stringify(obj), {
      status: code,
      statusText: STATUS_TEXT[code] || '',
      headers: {
        'Content-Type': 'application/json;charset=utf-8',
        'X-Node-Id': 'MOCK-NODE-1',
      },
    }));
  }

  function emptyResponse(status) {
    return Promise.resolve(new Response(null, {
      status: status,
      statusText: STATUS_TEXT[status] || '',
      headers: { 'Cache-Control': 'no-store', 'X-Node-Id': 'MOCK-NODE-1' },
    }));
  }

  function headerOf(init, name) {
    var h = init && init.headers;
    if (!h) return null;
    if (typeof h.get === 'function') return h.get(name);
    var lower = name.toLowerCase();
    var keys = Object.keys(h);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) return h[keys[i]];
    }
    return null;
  }

  // The POSTs of the catalog (CatalogResource) answer 403 without the XSRF header, as the server does.
  function xsrfDenied(init) {
    if (headerOf(init, 'X-Atlassian-Token') === 'no-check') return null;
    return jsonResponse({ error: 'xsrf-check-failed', hint: 'Add header X-Atlassian-Token: no-check' }, 403);
  }

  // GET /code/plugin (AtlassianPluginInspector.writeStandalonePluginInspection, full view)
  function makePluginInfo(key) {
    var mod = MODULES.find(function (m) { return m.plugin.key === key; });
    if (!mod) return null;
    var p = mod.plugin;
    return {
      format: 1,
      key: p.key,
      name: p.name,
      version: p.version,
      vendor: mod.origin === 'user' ? 'Example Vendor' : 'Atlassian',
      vendorUrl: mod.origin === 'user' ? 'https://example.invalid' : 'https://www.atlassian.com',
      description: p.name + ' (mock)',
      origin: mod.origin,
      state: 'ENABLED',
      pluginsVersion: 2,
      artifact: p.key + '-' + p.version + '.jar',
      installed: '2026-12-01T09:00:00Z',
      loaded: '2026-12-10T08:00:00Z',
      enabled: '2026-12-10T08:00:05Z',
      dependsOn: ['com.atlassian.plugins.rest.atlassian-rest-module'],
      optionallyDependsOn: [],
      moduleCount: 3,
      enabledModuleCount: 3,
      bundle: {
        id: 42,
        symbolicName: p.key,
        version: p.version,
        state: 'ACTIVE',
        location: 'reference:file:/opt/atlassian/plugins/' + p.key + '.jar',
        lastModified: 1730000000000,
        lastModifiedIso: '2024-10-27T03:33:20Z',
        headers: { 'Bundle-SymbolicName': p.key, 'Bundle-Version': p.version },
        importCount: 1,
        exportCount: 1,
      },
      inspectMs: 2,
    };
  }

  function makeDetails(opKey) {
    var found = OPERATIONS.find(function (o) { return o.key === opKey; }) || OPERATIONS[0];
    var mod = MODULES.find(function (m) { return m.id === found.module; }) || MODULES[0];
    return {
      format: 1,
      key: found.key,
      method: {
        class: 'com.example.ServerInfoResource',
        name: found.method === 'POST' ? 'createOrPost' : 'getServerInfo',
        signature: 'public Response getServerInfo()',
        modifiers: 'public',
        returns: 'javax.ws.rs.core.Response',
        throws: [],
        annotations: ['@javax.ws.rs.' + found.method],
        deprecated: false,
        parameters: found.params.map(function (p) {
          return { name: p.name, type: p.javaType || p.type, annotations: [] };
        }),
      },
      locators: [],
      resourceClass: {
        name: 'com.example.ServerInfoResource',
        kind: 'class',
        modifiers: 'public',
        superclasses: ['java.lang.Object'],
        interfaces: [],
        annotations: ['@javax.ws.rs.Path("serverInfo")'],
        package: 'com.example',
        packageAnnotations: [],
        codeSource: 'file:/opt/atlassian/jira/plugins/jira-rest-plugin.jar',
        classLoader: 'BundleDelegatingClassLoader[com.atlassian.jira.rest]',
      },
      types: [
        { name: 'com.example.ServerInfoService', from: 'field' },
        { name: 'com.example.CreateIssueRequest', from: 'parameter' },
      ],
      bundle: {
        id: 42,
        symbolicName: mod.plugin.key,
        version: mod.plugin.version,
        state: 'ACTIVE',
        location: 'reference:file:/opt/atlassian/jira/plugins/' + mod.plugin.key + '.jar',
        lastModified: 1730000000000,
        headers: { 'Bundle-SymbolicName': mod.plugin.key },
        importCount: 1,
        exportCount: 1,
        imports: [{ package: 'javax.ws.rs', version: '2.1.6', from: 'org.apache.felix.framework' }],
        exports: [{ package: 'com.example', version: '1.0.0', users: 2 }],
      },
      plugin: {
        key: mod.plugin.key,
        name: mod.plugin.name,
        version: mod.plugin.version,
        origin: mod.origin,
        state: 'ENABLED',
        pluginsVersion: 2,
        dependsOn: [],
        optionallyDependsOn: [],
        moduleCount: 1,
        modules: [{ key: 'rest-api', type: 'rest', name: mod.path, enabled: true }],
      },
      module: {
        key: 'rest-api',
        path: mod.path,
        basePath: '/rest/' + mod.path,
        version: '2',
        rest: 'rest-v2',
        descriptor: 'atlassian-plugin.xml',
      },
    };
  }

  function makeClassInfo(cls) {
    var name = cls || 'com.example.ServerInfoResource';
    var parts = name.split('.');
    var simple = parts[parts.length - 1];
    var pkg = parts.slice(0, -1).join('.') || 'default';
    return {
      format: 1,
      name: name,
      simpleName: simple,
      package: pkg,
      kind: name.indexOf('Service') >= 0 && name.indexOf('Default') < 0 ? 'interface' : 'class',
      modifiers: 'public',
      deprecated: false,
      superclasses: ['java.lang.Object'],
      interfaces: name.indexOf('DefaultServerInfoService') >= 0 ? ['com.example.ServerInfoService'] : [],
      annotations: name.indexOf('Resource') >= 0 ? ['@Path("serverInfo")'] : [],
      innerClasses: [],
      fieldCount: 1,
      constructorCount: 1,
      methodCount: 1,
      methods: [name.indexOf('Service') >= 0 ? 'String buildInfo()' : 'Response getServerInfo()'],
      bytecodeVersion: 'Java 21',
      bytecodeMajor: 65,
      bytecodeBytes: 1420,
      codeSource: 'file:/opt/atlassian/jira/plugins/jira-rest-plugin.jar',
      classLoader: 'BundleDelegatingClassLoader[com.atlassian.jira.rest]',
      origin: 'product',
      bundleId: 42,
      refCount: 1,
      refs: name.indexOf('Resource') >= 0 ? ['com.example.ServerInfoService'] : ['com.example.ServerInfoResource'],
      inspectMs: 2,
      cached: false,
    };
  }

  function makeSource(cls, decompiler) {
    var name = cls || 'com.example.ServerInfoResource';
    var decId = decompiler === 'cfr' ? 'cfr' : 'vineflower';
    var decName = decId === 'cfr' ? 'CFR 0.152' : 'Vineflower 1.12.0';
    var source = RESOURCE_SOURCE;
    var refs = ['com.example.ServerInfoService'];
    if (name.indexOf('DefaultServerInfoService') >= 0) {
      source = IMPL_SOURCE;
      refs = ['com.example.ServerInfoService'];
    } else if (name.indexOf('ServerInfoService') >= 0) {
      source = SERVICE_SOURCE;
      refs = ['com.example.ServerInfoResource'];
    } else if (name.indexOf('AuthServletFilter') >= 0) {
      source = [
        'package com.example;',
        '',
        'public class AuthServletFilter {',
        '    public void doFilter() {',
        '    }',
        '}',
      ].join('\n');
      refs = [];
    }
    var lines = source.split('\n').length;
    var result = {
      format: 1,
      class: name,
      scope: 'class',
      decompilerId: decId,
      decompiler: decName,
      bundleId: 42,
      totalLines: lines,
      startLine: 1,
      endLine: lines,
      truncated: false,
      methodLine: name.indexOf('Resource') >= 0 ? 18 : 1,
      decompileMs: 8,
      cached: false,
      source: source,
      refs: refs,
    };
    if (decId === 'vineflower' && name.indexOf('Resource') >= 0) {
      result.lineMap = [10, 8, 25, 14, 42, 17, 70, 18];
    }
    return result;
  }

  function routeRabApi(sub, url, method, init) {
    var sp = url.searchParams;

    if (sub === '/catalog' && method === 'GET') {
      return jsonResponse({
        format: 1,
        product: { name: 'Jira', version: '11.3.13', build: '11030014' },
        baseUrl: CTX,
        nodeId: 'MOCK-NODE-1',
        hash: HASH,
        complete: true,
        progress: { done: 2, total: 2 },
        admin: true,
        sysadmin: sysadmin,
        liveScalpel: liveScalpel,
        modules: MODULES,
      });
    }

    if (sub.indexOf('/catalog/index/') === 0 && method === 'GET') {
      return jsonResponse({ format: 1, hash: HASH, operations: OPERATIONS });
    }

    if (sub === '/catalog/openapi' && method === 'GET') {
      var modId = sp.get('module') || 'jira:api2';
      return jsonResponse({
        openapi: '3.1.0',
        info: { title: modId, version: '11.3.13' },
        paths: {
          '/rest/api/2/serverInfo': {
            get: { summary: 'Get mock server info', responses: { '200': { description: 'OK' } } },
          },
        },
      });
    }

    // POST /catalog/started?module= (licensed): 204 when the module runs, 202 while it is read, 200 with the module's
    // entry once read, 404 unknown-module, 409 for a module that is not waiting to start
    if (sub === '/catalog/started' && method === 'POST') {
      var denied = xsrfDenied(init);
      if (denied) return denied;
      var startMod = MODULES.find(function (m) { return m.id === sp.get('module'); });
      if (!startMod) return jsonResponse({ error: 'unknown-module' }, 404);
      if (startMod.state === 'ok') return emptyResponse(204);
      if (startMod.state === 'pending') return emptyResponse(202);
      if (startMod.reason !== 'not-started' && startMod.reason !== 'not-startable') {
        return jsonResponse({ error: 'not-waiting-to-start' }, 409);
      }
      startMod.state = 'ok';
      delete startMod.reason;
      return jsonResponse({ state: 'ok', reason: null, opCount: startMod.opCount });
    }

    // POST /catalog/refresh (system administrators): 204, the client then reads the catalog again
    if (sub === '/catalog/refresh' && method === 'POST') {
      if (!sysadmin) return jsonResponse({ error: 'system-admin-only', hint: 'Requires SYSTEM_ADMIN.' }, 403);
      return xsrfDenied(init) || emptyResponse(204);
    }

    if (sub === '/echo') {
      return jsonResponse({
        method: method,
        headers: [['Accept', 'application/json'], ['X-Mock-Harness', 'true']],
      });
    }

    var isSysadminOnly = sub.indexOf('/code/') === 0 || sub === '/catalog/details'
      || sub === '/catalog/details/source' || sub === '/environment' || sub === '/log';
    if (isSysadminOnly && !sysadmin) {
      return jsonResponse({ error: 'system-admin-only', hint: 'Requires SYSTEM_ADMIN.' }, 403);
    }

    if (sub === '/log' && method === 'GET') {
      return jsonResponse({
        request: sp.get('request'),
        node: 'MOCK-NODE-1',
        known: true,
        running: false,
        done: true,
        file: 'atlassian-jira.log',
        next: 2048,
        matchedBy: 'request-id',
        entries: [
          { level: 'INFO', time: Date.now() - 20, text: '2026-12-10 12:00:00,000+0000 http-nio-8080-exec-1 INFO admin 720x1x1 - /rest/api/2/serverInfo [c.e.ServerInfoService] Mock server info read' },
          { level: 'WARN', time: Date.now() - 10, text: '2026-12-10 12:00:00,010+0000 http-nio-8080-exec-1 WARN admin 720x1x1 - /rest/api/2/serverInfo [c.e.mock.Cache] Cache miss in com.example.mock\n'
            + 'java.lang.IllegalStateException: stale entry\n'
            + '\tat com.example.mock.Cache.get(Cache.java:12) ~[mock-plugin-1.0.jar:?]\n'
            + '\tat com.example.ServerInfoResource.lambda$getServerInfo$0(ServerInfoResource.java:42)\n'
            + '\tat java.base/java.lang.Thread.run(Thread.java:1583)\n'
            + 'Caused by: com.example.mock.CacheException: expired\n'
            + '\t... 3 more' },
        ],
      });
    }

    if (sub === '/environment' && method === 'GET') {
      var scalpelCompanion = liveScalpel ? { enabled: true, version: '0.5.0' } : { enabled: false };
      return jsonResponse({
        format: 1,
        ts: Date.now(),
        baseUrl: 'http://127.0.0.1',
        contextPath: CTX,
        host: 'mock-host.local',
        pid: 1234,
        uptimeMs: 3661000,
        startTimeMs: Date.now() - 3661000,
        product: { name: 'Jira', version: '11.3.13', build: '11030014' },
        plugin: { version: '1.2.3-SNAPSHOT' },
        vm: { name: 'OpenJDK 64-Bit Server VM', version: '21.0.5', vendor: 'Eclipse Adoptium', specVersion: '21' },
        os: { name: 'Linux', arch: 'amd64', cpus: 8 },
        heap: { used: 512 * 1048576, committed: 1024 * 1048576, max: 2048 * 1048576 },
        cluster: {
          clustered: true,
          name: 'mock-dc',
          nodeId: 'MOCK-NODE-1',
          nodeName: 'mock-node-1',
          uptimeMs: 86400000,
          nodeCount: 2,
          nodes: [
            { id: 'MOCK-NODE-1', name: 'mock-node-1', address: '10.0.0.11:40001', state: 'ACTIVE', local: true },
            { id: 'MOCK-NODE-2', name: 'mock-node-2', address: '10.0.0.12:40001', state: 'ACTIVE', local: false },
          ],
        },
        paths: {
          home: '/var/atlassian/mock-local',
          sharedHome: '/var/atlassian/mock-shared',
          install: '/opt/atlassian/jira',
          javaHome: '/opt/java/21',
          tempDir: '/tmp',
        },
        runtime: { pluginsEnabled: 120, pluginsTotal: 125, bundlesActive: 210, bundlesTotal: 214 },
        companions: { liveScalpel: scalpelCompanion },
      });
    }

    if (sub === '/catalog/details' && method === 'GET') {
      return jsonResponse(makeDetails(sp.get('op') || OPERATIONS[0].key));
    }

    if ((sub === '/catalog/details/source' || sub === '/code/source') && method === 'GET') {
      var cls = (sp.get('class') || '').split(',')[0] || 'com.example.ServerInfoResource';
      return jsonResponse(makeSource(cls, sp.get('decompiler')));
    }

    if (sub === '/code/class' && method === 'GET') {
      var clsName = (sp.get('class') || '').split(',')[0] || 'com.example.ServerInfoResource';
      return jsonResponse(makeClassInfo(clsName));
    }

    if (sub === '/code/schema' && method === 'GET') {
      return jsonResponse({
        format: 1,
        key: sp.get('op') || 'jira:api2:POST:issue',
        requestBody: {
          javaType: 'com.example.CreateIssueRequest',
          typesVisited: 1,
          truncated: false,
          schema: {
            type: 'object',
            properties: {
              summary: { type: 'string' },
              priority: { type: 'string' },
            },
          },
          example: { summary: 'Mock issue summary', priority: 'High' },
        },
      });
    }

    if (sub === '/code/implementations' && method === 'GET') {
      return jsonResponse({
        format: 1,
        target: sp.get('class') || 'com.example.ServerInfoResource',
        kind: 'class',
        bundleId: 42,
        scannedBundles: 2,
        truncated: false,
        elapsedMs: 3,
        serviceCount: 1,
        osgiServices: [
          {
            serviceId: 101,
            bundleId: 42,
            bundle: 'com.atlassian.jira.rest',
            plugin: 'com.atlassian.jira.rest',
            beanName: 'serverInfoService',
            ranking: 0,
            objectClass: ['com.example.ServerInfoService'],
          },
        ],
        implementationCount: 1,
        implementations: [
          {
            class: 'com.example.DefaultServerInfoService',
            simpleName: 'DefaultServerInfoService',
            kind: 'class',
            abstract: false,
            bundleId: 42,
            bundle: 'com.atlassian.jira.rest',
            plugin: 'com.atlassian.jira.rest',
            via: 'implements',
          },
        ],
      });
    }

    if (sub === '/code/callers' && method === 'GET') {
      return jsonResponse({
        format: 1,
        target: sp.get('class') || 'com.example.ServerInfoResource',
        bundleId: 42,
        count: 1,
        scannedClasses: 24,
        scannedBundles: 2,
        truncated: false,
        elapsedMs: 4,
        results: [
          {
            class: 'com.example.HealthCheckServlet',
            simpleName: 'HealthCheckServlet',
            bundleId: 42,
            plugin: 'com.atlassian.jira.rest',
            calls: ['doGet() -> getServerInfo()'],
          },
        ],
      });
    }

    if (sub === '/code/grep' && method === 'GET') {
      return jsonResponse({
        format: 1,
        query: sp.get('q') || '',
        caseSensitive: false,
        includeUtf8: true,
        count: 1,
        scannedClasses: 18,
        scannedBundles: 2,
        truncated: false,
        elapsedMs: 5,
        results: [
          {
            class: 'com.example.ServerInfoResource',
            simpleName: 'ServerInfoResource',
            bundleId: 42,
            plugin: 'com.atlassian.jira.rest',
            matches: ['string: "serverInfo"'],
          },
        ],
      });
    }

    if (sub === '/code/resource' && method === 'GET') {
      var resPath = sp.get('path');
      if (resPath) {
        return jsonResponse({
          format: 1,
          bundleId: 42,
          bundle: 'com.atlassian.jira.rest',
          plugin: 'com.atlassian.jira.rest',
          path: resPath,
          kind: 'xml',
          bytes: 58,
          totalLines: 1,
          startLine: 1,
          endLine: 1,
          truncated: false,
          content: '<atlassian-plugin key="com.atlassian.jira.rest" name="Mock"/>',
        });
      }
      return jsonResponse({
        format: 1,
        bundleId: 42,
        bundle: 'com.atlassian.jira.rest',
        plugin: 'com.atlassian.jira.rest',
        count: 1,
        truncated: false,
        entries: [{ path: 'atlassian-plugin.xml', kind: 'xml' }],
      });
    }

    if (sub === '/code/search' && method === 'GET') {
      var sq = (sp.get('q') || '').trim().toLowerCase();
      var catalog = [
        { class: 'com.example.ServerInfoResource', simpleName: 'ServerInfoResource', bundleId: 42, bundle: 'com.atlassian.jira.rest', plugin: 'com.atlassian.jira.rest' },
        { class: 'com.example.ServerInfoService', simpleName: 'ServerInfoService', bundleId: 42, bundle: 'com.atlassian.jira.rest', plugin: 'com.atlassian.jira.rest' },
        { class: 'com.example.DefaultServerInfoService', simpleName: 'DefaultServerInfoService', bundleId: 42, bundle: 'com.atlassian.jira.rest', plugin: 'com.atlassian.jira.rest' },
        { class: 'com.example.AuthServletFilter', simpleName: 'AuthServletFilter', bundleId: 42, bundle: 'com.example.app', plugin: 'com.example.app' },
      ];
      var found = catalog.filter(function (c) {
        return !sq || c.class.toLowerCase().indexOf(sq) >= 0 || c.simpleName.toLowerCase().indexOf(sq) >= 0;
      });
      return jsonResponse({
        format: 1,
        query: sp.get('q') || '',
        limit: 30,
        count: found.length,
        truncated: false,
        results: found,
      });
    }

    if (sub === '/code/plugin' && method === 'GET') {
      var pluginKey = (sp.get('key') || '').trim();
      if (!pluginKey) return jsonResponse({ error: 'missing-plugin', hint: 'Pass ?key={pluginKey}.' }, 400);
      var info = makePluginInfo(pluginKey);
      return info ? jsonResponse(info) : jsonResponse({ error: 'plugin-not-found' }, 404);
    }

    if (sub === '/code/plugins' && method === 'GET') {
      var plugList = [
        { key: 'com.atlassian.jira.rest', name: 'Jira REST Plugin', version: '11.3.13', origin: 'product', state: 'ENABLED', enabled: true, moduleCount: 1, enabledModuleCount: 1, bundleId: 42 },
        { key: 'com.example.app', name: 'Example App', version: '1.0.0', origin: 'user', state: 'ENABLED', enabled: true, moduleCount: 2, enabledModuleCount: 2, bundleId: 42 },
      ];
      var pq = (sp.get('q') || '').trim().toLowerCase();
      var porigin = (sp.get('origin') || '').trim().toLowerCase();
      var filteredPlugs = plugList.filter(function (p) {
        if (porigin && p.origin !== porigin) return false;
        if (pq && p.key.toLowerCase().indexOf(pq) < 0 && p.name.toLowerCase().indexOf(pq) < 0) return false;
        return true;
      });
      return jsonResponse({
        format: 1,
        totalPlugins: plugList.length,
        enabledCount: plugList.length,
        userInstalledCount: 1,
        totalMatches: filteredPlugs.length,
        limit: 100,
        truncated: false,
        plugins: filteredPlugs,
      });
    }

    if (sub === '/code/filters' && method === 'GET') {
      return jsonResponse({
        format: 1,
        url: sp.get('url') || undefined,
        includeRest: false,
        totalFilters: 1,
        count: 1,
        totalMatches: 1,
        limit: 100,
        truncated: false,
        filters: [
          {
            completeKey: 'com.example.app:auth-filter',
            key: 'auth-filter',
            name: 'Mock Auth Filter',
            className: 'com.example.AuthServletFilter',
            location: 'before-login',
            weight: 100,
            paths: ['/rest/*'],
            dispatchers: ['REQUEST'],
            isRestModule: false,
            plugin: { key: 'com.example.app', name: 'Example App', version: '1.0.0', origin: 'user' },
            bundleId: 42,
          },
        ],
      });
    }

    return jsonResponse({ error: 'not-found', path: sub }, 404);
  }

  function routeProductRest(pathname, method, init) {
    if (pathname === CTX + '/rest/api/2/serverInfo') {
      return jsonResponse({
        baseUrl: CTX,
        self: CTX + '/rest/api/2/issue/MOCK-42?fields=summary',
        version: '11.3.13',
        serverTitle: 'Mock Jira Data Center',
        nodeId: 'MOCK-NODE-1',
        longTracePayload: LONG_TRACE_VALUE,
      });
    }
    if (pathname.indexOf(CTX + '/rest/api/2/issue/') === 0 && method === 'GET') {
      var id = decodeURIComponent(pathname.slice((CTX + '/rest/api/2/issue/').length));
      return jsonResponse({ id: id, status: 'mock-ok' });
    }
    if (pathname === CTX + '/rest/api/2/issue' && method === 'POST') {
      var rawBody = (init && typeof init.body === 'string') ? init.body : '';
      var parsed = null;
      try { parsed = rawBody ? JSON.parse(rawBody) : null; } catch (_e) { parsed = rawBody; }
      return jsonResponse({ id: 'MOCK-101', created: true, received: parsed }, 201);
    }
    if (pathname === CTX + '/rest/api/2/upload' && method === 'POST') {
      return jsonResponse({ uploaded: true });
    }
    if (pathname === CTX + '/rest/internal/1/ping') {
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ error: 'mock-endpoint-not-found', path: pathname }, 404);
  }

  window.fetch = function (input, init) {
    var rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    var url;
    try {
      url = new URL(rawUrl, window.location.origin);
    } catch (_e) {
      return realFetch(input, init);
    }
    if (url.pathname.indexOf(CTX + '/') !== 0) {
      return realFetch(input, init);
    }

    var method = ((init && init.method) || (typeof input !== 'string' && input && input.method) || 'GET').toUpperCase();

    if (url.pathname.indexOf(CTX + '/rest/') === 0) {
      if (failMode === 'network') {
        return Promise.reject(new TypeError('Mock network failure'));
      }
      if (failMode === 'login-required') {
        return jsonResponse({ error: 'login-required', message: 'Authentication required' }, 401);
      }
    }

    if (url.pathname.indexOf(RAB_PREFIX + '/') === 0) {
      return routeRabApi(url.pathname.slice(RAB_PREFIX.length), url, method, init);
    }
    return routeProductRest(url.pathname, method, init);
  };
})();
