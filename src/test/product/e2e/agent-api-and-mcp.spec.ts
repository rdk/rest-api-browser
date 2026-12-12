import { expect, startModuleByApi, test } from './fixtures';

test.describe('Agent REST APIs, OpenAPI 3.1, and MCP protocol', () => {
  test('serves llms.txt, llms-full.txt, OpenAPI 3.1 specs, ETag 304, and code intelligence endpoints', async ({ rabApi, product }) => {
    const llms = await rabApi.get(product.url('/plugins/servlet/rest-api-browser/llms.txt'));
    expect(llms.status()).toBe(200);
    const llmsText = await llms.text();
    expect(llmsText).toMatch(/^# REST API Browser/);
    expect(llmsText).toContain('/catalog/operations');
    expect(llmsText).toContain('/code/context');
    expect(llmsText).toContain('/mcp');

    const llmsFull = await rabApi.get(product.url('/plugins/servlet/rest-api-browser/llms-full.txt'));
    expect(llmsFull.status()).toBe(200);
    expect(await llmsFull.text()).toContain('Full Agent Reference');

    let briefTag = '';
    await expect
      .poll(
        async () => {
          const res = await rabApi.get(product.url('/rest/restbrowser/1/catalog/brief?top=5'));
          if (res.status() !== 200) return '';
          briefTag = res.headers()['etag'] || '';
          return await res.text();
        },
        { timeout: 60_000, intervals: [500, 1000, 2000], message: 'waiting for catalog brief to finish indexing' },
      )
      .toContain('top modules');
    expect(briefTag).toBeTruthy();
    const brief304 = await rabApi.get(product.url('/rest/restbrowser/1/catalog/brief?top=5'), {
      headers: { 'If-None-Match': briefTag },
    });
    expect(brief304.status()).toBe(304);

    for (const p of ['/rest/restbrowser/1/openapi', '/rest/restbrowser/1/openapi.json']) {
      const res = await rabApi.get(product.url(p));
      expect(res.status()).toBe(200);
      const doc = (await res.json()) as { openapi?: string; paths?: Record<string, unknown> };
      expect(doc.openapi).toBe('3.1.0');
      expect(Object.keys(doc.paths || {}).length).toBeGreaterThan(5);
      expect(doc.paths).toHaveProperty('/environment');
      expect(doc.paths).toHaveProperty('/code/plugins');
      expect(doc.paths).toHaveProperty('/code/filters');
    }

    const envRes = await rabApi.get(product.url('/rest/restbrowser/1/environment'));
    expect(envRes.status()).toBe(200);
    expect(envRes.headers()['cache-control'] || '').toContain('no-store');
    const envJson = (await envRes.json()) as {
      format?: number;
      product?: { name?: string };
      vm?: { version?: string };
      heap?: { committed?: number };
      cluster?: { nodeCount?: number };
      paths?: { javaHome?: string };
      runtime?: { bundlesTotal?: number };
    };
    expect(envJson.format).toBe(1);
    expect(envJson.product?.name).toBeTruthy();
    expect(envJson.vm?.version).toBeTruthy();
    expect(envJson.heap?.committed).toBeGreaterThan(0);
    expect(envJson.cluster?.nodeCount).toBeGreaterThanOrEqual(1);
    expect(envJson.paths?.javaHome).toBeTruthy();
    expect(envJson.runtime?.bundlesTotal).toBeGreaterThan(0);

    const envBrief = await rabApi.get(product.url('/rest/restbrowser/1/environment?format=brief'));
    expect(envBrief.status()).toBe(200);
    const envBriefText = await envBrief.text();
    expect(envBriefText).toMatch(/^ENV \S/);
    expect(envBriefText).toContain('heap: ');
    expect(envBriefText).not.toContain('# Environment');

    const envMd = await rabApi.get(product.url('/rest/restbrowser/1/environment?format=markdown'));
    expect(envMd.status()).toBe(200);
    const envMdText = await envMd.text();
    expect(envMdText).toContain('# Environment');
    expect(envBriefText.length).toBeLessThan(envMdText.length);

    await startModuleByApi(rabApi, product.title); // a node that has just started may not have started it yet
    const opsRes = await rabApi.get(product.url(`/rest/restbrowser/1/catalog/operations?q=${encodeURIComponent(product.search)}&method=GET&limit=5`));
    expect(opsRes.status()).toBe(200);
    const opsData = (await opsRes.json()) as { operations: Array<{ key: string; module: string }> };
    expect(opsData.operations.length).toBeGreaterThan(0);
    const sampleOp = opsData.operations[0];

    const clsRes = await rabApi.get(product.url(`/rest/restbrowser/1/code/operation?op=${encodeURIComponent(sampleOp.key)}&maxLines=25&format=json`));
    expect(clsRes.status()).toBe(200);
    const opDetails = (await clsRes.json()) as { details?: { method?: { class?: string } } };
    const fqcn = opDetails.details?.method?.class;
    expect(fqcn).toBeTruthy();

    const meta1 = await rabApi.get(product.url(`/rest/restbrowser/1/code/class?class=${encodeURIComponent(fqcn!)}&view=compact&outline=true`));
    expect(meta1.status()).toBe(200);
    const etag = meta1.headers()['etag'];
    expect(etag).toBeTruthy();

    const meta304 = await rabApi.get(product.url(`/rest/restbrowser/1/code/class?class=${encodeURIComponent(fqcn!)}&view=compact&outline=true`), {
      headers: { 'If-None-Match': etag },
    });
    expect(meta304.status()).toBe(304);

    const pluginsRes = await rabApi.get(product.url('/rest/restbrowser/1/code/plugins?limit=5'));
    expect(pluginsRes.status()).toBe(200);
    const pluginsJson = (await pluginsRes.json()) as { format?: number; totalPlugins?: number; plugins?: unknown[] };
    expect(pluginsJson.format).toBe(1);
    expect(pluginsJson.totalPlugins).toBeGreaterThan(0);
    expect(pluginsJson.plugins?.length).toBeGreaterThan(0);

    const pluginsMd = await rabApi.get(product.url('/rest/restbrowser/1/code/plugins?limit=5&format=markdown'));
    expect(pluginsMd.status()).toBe(200);

    const filtersRes = await rabApi.get(
      product.url(`/rest/restbrowser/1/code/filters?url=${encodeURIComponent('/rest/' + product.title)}&limit=10`),
    );
    expect(filtersRes.status()).toBe(200);
    const filtersJson = (await filtersRes.json()) as { format?: number; totalFilters?: number; filters?: unknown[] };
    expect(filtersJson.format).toBe(1);
    expect(filtersJson.totalFilters).toBeGreaterThan(0);
    expect(Array.isArray(filtersJson.filters)).toBe(true);

    const filtersMd = await rabApi.get(
      product.url(`/rest/restbrowser/1/code/filters?url=${encodeURIComponent('/rest/' + product.title)}&limit=10&format=markdown`),
    );
    expect(filtersMd.status()).toBe(200);

    const srcRes = await rabApi.get(
      product.url(`/rest/restbrowser/1/code/source?class=${encodeURIComponent(fqcn!)}&scope=class&decompiler=vineflower`),
    );
    expect(srcRes.status()).toBe(200);
    const srcJson = (await srcRes.json()) as { lineMap?: unknown[] };
    expect(Array.isArray(srcJson.lineMap)).toBe(true);
    expect(srcJson.lineMap!.length).toBeGreaterThanOrEqual(2);
    expect(srcJson.lineMap!.length % 2).toBe(0);
    expect(srcJson.lineMap!.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0)).toBe(true);

    const modSpec = await rabApi.get(product.url(`/rest/restbrowser/1/catalog/openapi?module=${encodeURIComponent(sampleOp.module)}&includeSchemas=false`));
    expect(modSpec.status()).toBe(200);
    expect(((await modSpec.json()) as { openapi?: string }).openapi).toBe('3.1.0');
  });

  test('supports MCP initialize, tools/*, resources/*, and prompts/* over JSON-RPC 2.0', async ({ rabApi, product }) => {
    const mcpUrl = product.url('/rest/restbrowser/1/mcp');
    const postMcp = (payload: Record<string, unknown>) =>
      rabApi.post(mcpUrl, {
        headers: {
          'Content-Type': 'application/json',
          'X-Atlassian-Token': 'no-check',
        },
        data: payload,
      });

    const init = await postMcp({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(init.status()).toBe(200);
    const initJson = (await init.json()) as { result: { protocolVersion: string; capabilities: Record<string, unknown> } };
    expect(initJson.result.protocolVersion).toBe('2025-03-26');
    expect(initJson.result.capabilities).toHaveProperty('tools');
    expect(initJson.result.capabilities).toHaveProperty('resources');
    expect(initJson.result.capabilities).toHaveProperty('prompts');

    const notif = await postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif.status()).toBe(202);

    const tools = (await (await postMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = tools.result.tools.map((t) => t.name);
    expect(tools.result.tools.length).toBeGreaterThanOrEqual(19);
    expect(toolNames).toContain('get_environment');
    expect(toolNames).toContain('list_plugins');
    expect(toolNames).toContain('find_servlet_filters');

    const resList = (await (await postMcp({ jsonrpc: '2.0', id: 3, method: 'resources/list' })).json()) as {
      result: { resources: Array<{ uri: string }> };
    };
    const uris = resList.result.resources.map((r) => r.uri);
    expect(uris).toContain('rab://llms.txt');
    expect(uris).toContain('rab://catalog/brief');
    expect(uris).toContain('rab://environment');

    const envResRead = (await (await postMcp({
      jsonrpc: '2.0',
      id: 30,
      method: 'resources/read',
      params: { uri: 'rab://environment' },
    })).json()) as { result: { contents: Array<{ text: string }> } };
    expect(JSON.parse(envResRead.result.contents[0].text).format).toBe(1);

    const briefTool = (await (await postMcp({
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: { name: 'get_catalog_summary', arguments: { format: 'brief', maxChars: 240 } },
    })).json()) as { result: { content: Array<{ text: string }> } };
    expect(briefTool.result.content[0].text.length).toBeLessThanOrEqual(240);

    for (const [id, name, args] of [
      [32, 'get_environment', { format: 'brief' }],
      [33, 'list_plugins', { limit: 3 }],
      [34, 'find_servlet_filters', { url: '/rest/' + product.title, limit: 5 }],
    ] as const) {
      const callRes = await postMcp({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      expect(callRes.status()).toBe(200);
      const callJson = (await callRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
      expect(callJson.result.isError).toBe(false);
      expect(callJson.result.content[0].text.trim().length).toBeGreaterThan(0);
    }

    const resRead = (await (await postMcp({
      jsonrpc: '2.0',
      id: 4,
      method: 'resources/read',
      params: { uri: 'rab://openapi/self' },
    })).json()) as { result: { contents: Array<{ text: string }> } };
    expect(JSON.parse(resRead.result.contents[0].text).openapi).toBe('3.1.0');

    const prompts = (await (await postMcp({ jsonrpc: '2.0', id: 5, method: 'prompts/list' })).json()) as {
      result: { prompts: Array<{ name: string }> };
    };
    expect(prompts.result.prompts.map((p) => p.name)).toContain('debug-stuck-endpoint');

    const promptGet = (await (await postMcp({
      jsonrpc: '2.0',
      id: 6,
      method: 'prompts/get',
      params: { name: 'debug-stuck-endpoint', arguments: { target: '/rest/pw-probe' } },
    })).json()) as { result: { messages: Array<{ content: { text: string } }> } };
    expect(promptGet.result.messages[0].content.text).toContain('/rest/pw-probe');
  });
});
