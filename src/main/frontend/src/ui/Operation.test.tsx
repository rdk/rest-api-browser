// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { module, op, summary } from '../testfixtures';
import { clearEscapeStack } from '../lib/overlay';
import { OperationView, type Draft } from './Operation';
import type { RequestRunner } from './runner';
import { UserStore } from './userstore';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  clearEscapeStack();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setInput(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('ui/OperationView', () => {
  it('validates parameters, switches sticky request tabs, checks JSON body, and supports undo/redo/reset', async () => {
    const mod = module('jira:api2', 'api/2');
    const getOp = op('jira:api2', 'GET', 'issue/{issueIdOrKey}', {
      params: [
        { name: 'issueIdOrKey', in: 'path', type: 'int', required: true },
        { name: 'expand', in: 'query', type: 'string', required: false },
      ],
    });
    const postOp = op('jira:api2', 'POST', 'issue', {
      consumes: ['application/json'],
    });
    const sm = summary([mod], { sysadmin: true });
    const runner = { running: false, abort: vi.fn(), run: vi.fn() } as unknown as RequestRunner;
    const userStore = new UserStore('test-op', null);
    const onDraft = vi.fn<(_k: string, _d: Draft) => void>();
    const onTab = vi.fn();

    // GET falls back from controlled tab='body' to 'params' and flags empty required params
    render(
      <div class="rab-n">
        <OperationView
          summary={sm}
          op={getOp}
          module={mod}
          onDraft={onDraft}
          runner={runner}
          userStore={userStore}
          split={0.45}
          onSplit={() => undefined}
          tab="body"
          onTab={onTab}
        />
      </div>,
      document.body,
    );
    const waitUntil = async (fn: () => boolean, ms = 500) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
      return fn();
    };
    await waitUntil(() => !!document.querySelector('[data-testid=params]'));

    expect(document.querySelector('[data-testid=params]')).not.toBeNull();
    expect(document.querySelector('[data-testid=body]')).toBeNull();
    expect(document.querySelector('[data-testid=params-warn]')).not.toBeNull();
    expect((document.querySelector('[data-testid=send]') as HTMLButtonElement).disabled).toBe(true);
    expect((document.querySelector('[data-testid=copy-curl]') as HTMLButtonElement).disabled).toBe(true);

    // Invalid int marks input aria-invalid="true"
    const pathInput = document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement;
    setInput(pathInput, 'not-an-int');
    await waitUntil(() => (document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement)?.getAttribute('aria-invalid') === 'true');
    expect((document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement).getAttribute('aria-invalid')).toBe('true');

    // Valid int clears warning and enables Send / Copy curl + Undo / Redo / Reset
    setInput(pathInput, '42');
    await waitUntil(() => !document.querySelector('[data-testid=params-warn]')
      && (document.querySelector('[data-testid=live-url]')?.textContent?.includes('/rest/api/2/issue/42') ?? false));
    expect(document.querySelector('[data-testid=params-warn]')).toBeNull();
    expect(document.querySelector('[data-testid=live-url]')?.textContent).toContain('/rest/api/2/issue/42');
    expect((document.querySelector('[data-testid=send]') as HTMLButtonElement).disabled).toBe(false);
    expect((document.querySelector('[data-testid=copy-curl]') as HTMLButtonElement).disabled).toBe(false);

    // Separate step: edit query parameter, then reset, undo, redo
    setInput(document.querySelector('input[name=expand]') as HTMLInputElement, 'names');
    await waitUntil(() => document.querySelector('[data-testid=live-url]')?.textContent?.includes('expand=names') ?? false);
    expect(document.querySelector('[data-testid=live-url]')?.textContent).toContain('expand=names');

    (document.querySelector('[data-testid=form-reset]') as HTMLButtonElement).click();
    await waitUntil(() => (document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement)?.value === '');
    expect((document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement).value).toBe('');

    (document.querySelector('[data-testid=form-undo]') as HTMLButtonElement).click();
    await waitUntil(() => (document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement)?.value === '42');
    expect((document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement).value).toBe('42');

    (document.querySelector('[data-testid=form-redo]') as HTMLButtonElement).click();
    await waitUntil(() => (document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement)?.value === '');
    expect((document.querySelector('input[name=issueIdOrKey]') as HTMLInputElement).value).toBe('');

    // POST preserves controlled tab='body' and sets aria-invalid on malformed JSON
    render(
      <div class="rab-n">
        <OperationView
          key={postOp.key}
          summary={sm}
          op={postOp}
          module={mod}
          onDraft={onDraft}
          runner={runner}
          userStore={userStore}
          split={0.45}
          onSplit={() => undefined}
          tab="body"
          onTab={onTab}
        />
      </div>,
      document.body,
    );
    await waitUntil(() => !!document.querySelector('[data-testid=body]'));

    const bodyArea = document.querySelector('[data-testid=body]') as HTMLTextAreaElement;
    expect(bodyArea).not.toBeNull();
    setInput(bodyArea, '{bad json');
    await waitUntil(() => document.querySelector('[data-testid=body]')?.getAttribute('aria-invalid') === 'true');
    expect((document.querySelector('[data-testid=body]') as HTMLTextAreaElement).getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[data-testid=json-check]')?.classList.contains('is-warn')).toBe(true);
  });

  it('puts Send on its own row under the URL bar and sends with Ctrl+Enter', async () => {
    const mod = module('jira:api2', 'api/2');
    const getOp = op('jira:api2', 'GET', 'serverInfo');
    const run = vi.fn(async () => ({
      method: 'GET', url: '/jira/rest/api/2/serverInfo', status: 200, statusText: 'OK', ok: true, durationMs: 5,
      size: 2, truncated: false, kind: 'json' as const, contentType: 'application/json', headers: [], requestHeaders: [],
      sessionExpired: false, text: '{}',
    }));
    const runner = { running: false, abort: vi.fn(), run } as unknown as RequestRunner;
    act(() => render(
      <div class="rab-n">
        <OperationView summary={summary([mod])} op={getOp} module={mod} onDraft={() => undefined} runner={runner}
                       userStore={new UserStore('test-send', null)} split={0.45} onSplit={() => undefined} />
      </div>,
      document.body,
    ));
    const send = document.querySelector('[data-testid=send]') as HTMLButtonElement;
    expect(send.closest('.rab-n-urlbar')).toBeNull();
    expect(send.parentElement?.getAttribute('data-testid')).toBe('sendbar');
    const urlbar = document.querySelector('.rab-n-urlbar')!;
    expect(urlbar.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('[data-testid=sendbar]')!.textContent).toContain('Ctrl+Enter');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('sends once per gesture: a held Ctrl+Enter does not resend, and the second click of a double click does not cancel', async () => {
    const mod = module('jira:api2', 'api/2');
    const postOp = op('jira:api2', 'POST', 'issue');
    let finish: (() => void) | undefined;
    const run = vi.fn(() => new Promise((resolve) => {
      finish = () => resolve({
        method: 'POST', url: '/jira/rest/api/2/issue', status: 201, statusText: 'Created', ok: true, durationMs: 5,
        size: 0, truncated: false, kind: 'empty' as const, contentType: '', headers: [], requestHeaders: [], sessionExpired: false,
      });
    }));
    const abort = vi.fn();
    const runner = { running: false, abort, run } as unknown as RequestRunner;
    act(() => render(
      <div class="rab-n">
        <OperationView summary={summary([mod])} op={postOp} module={mod} onDraft={() => undefined} runner={runner}
                       userStore={new UserStore('test-gesture', null)} split={0.45} onSplit={() => undefined} />
      </div>,
      document.body,
    ));
    const send = document.querySelector('[data-testid=send]') as HTMLButtonElement;
    act(() => {
      send.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    expect(run).toHaveBeenCalledTimes(1);
    const cancel = document.querySelector('[data-testid=cancel]') as HTMLButtonElement;
    expect(cancel).not.toBe(send);
    // the double click's second click lands where Send was
    act(() => {
      cancel.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    });
    expect(abort).not.toHaveBeenCalled();
    await act(async () => {
      finish!();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.querySelector('[data-testid=send]')).not.toBeNull();

    // a held key: only the first keydown sends
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, repeat: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(run).toHaveBeenCalledTimes(1);
  });

  /** A POST operation whose request ends when the test says so: `finish()`, or `finish('aborted')` as the runner's abort does. */
  function pendingSend(store: string) {
    const mod = module('jira:api2', 'api/2');
    const postOp = op('jira:api2', 'POST', 'issue', { params: [{ name: 'notify', in: 'query', type: 'string', required: false }] });
    let resolve: ((r: unknown) => void) | undefined;
    const finish = (error?: string) => resolve!({
      method: 'POST', url: '/jira/rest/api/2/issue', status: 201, statusText: 'Created', ok: true, durationMs: 5,
      size: 0, truncated: false, kind: 'empty' as const, contentType: '', headers: [], requestHeaders: [], sessionExpired: false,
      ...(error ? { error } : {}),
    });
    const run = vi.fn(() => new Promise((r) => {
      resolve = r;
    }));
    const abort = vi.fn(() => finish('aborted'));
    const runner = { running: false, abort, run } as unknown as RequestRunner;
    act(() => render(
      <div class="rab-n">
        <OperationView summary={summary([mod])} op={postOp} module={mod} onDraft={() => undefined} runner={runner}
                       userStore={new UserStore(store, null)} split={0.45} onSplit={() => undefined} />
      </div>,
      document.body,
    ));
    const button = (id: 'send' | 'cancel') => document.querySelector(`[data-testid=${id}]`) as HTMLButtonElement;
    const click = (id: 'send' | 'cancel', detail: number) => act(() => {
      button(id).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    });
    const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
    return { run, abort, finish, button, click, settle };
  }

  it('a double click sends once: its second click on Send does nothing, after a cancel or after a fast answer', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { run, abort, finish, button, click, settle } = pendingSend('test-double');
    click('send', 1);
    expect(run).toHaveBeenCalledTimes(1);
    // later, a double click on Cancel: the first click cancels, Send takes Cancel's place under the second
    now += 5000;
    click('cancel', 1);
    expect(abort).toHaveBeenCalledTimes(1);
    await settle();
    click('send', 2);
    expect(run).toHaveBeenCalledTimes(1);

    // a double click on Send with an answer that comes between its clicks
    click('send', 1);
    expect(run).toHaveBeenCalledTimes(2);
    finish();
    await settle();
    click('send', 2);
    click('send', 3);
    expect(run).toHaveBeenCalledTimes(2);

    // Enter or Space on the focused button is a click with no count: it sends
    click('send', 0);
    expect(run).toHaveBeenCalledTimes(3);
    expect(button('cancel')).not.toBeNull();
  });

  it('keeps the keyboard focus on the button through send and answer, and leaves a focus elsewhere alone', async () => {
    const { run, finish, button, click, settle } = pendingSend('test-focus');
    const send = button('send');
    send.focus();
    expect(document.activeElement).toBe(send);
    click('send', 0);
    expect(run).toHaveBeenCalledTimes(1);
    expect(button('cancel')).not.toBe(send);
    expect(document.activeElement).toBe(button('cancel'));
    finish();
    await settle();
    expect(button('send')).not.toBeNull();
    expect(document.activeElement).toBe(button('send'));

    // sent from a field with Ctrl+Enter: the focus stays in the field
    const field = document.querySelector('input[name=notify]') as HTMLInputElement;
    field.focus();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(button('cancel')).not.toBeNull();
    expect(document.activeElement).toBe(field);
    finish();
    await settle();
    expect(document.activeElement).toBe(field);
  });

  it('a request restored from history says what was left out, and is not sent while its body holds the placeholder', async () => {
    const mod = module('jira:api2', 'api/2');
    const postOp = op('jira:api2', 'POST', 'user/password', { consumes: ['application/json'] });
    const sm = summary([mod]);
    const run = vi.fn();
    const runner = { running: false, abort: vi.fn(), run } as unknown as RequestRunner;
    const userStore = new UserStore('test-restore', null);
    await userStore.addHistory({
      opKey: postOp.key,
      method: 'POST',
      url: '/jira/rest/api/2/user/password',
      values: { path: {}, query: {}, header: {}, matrix: {}, contentType: 'application/json', body: '{"name":"fred","password":"s3cret"}' },
      custom: [{ name: 'Authorization', value: 'Bearer abc' }],
      status: 204,
    });
    const view = (tab: 'history' | 'body') => (
      <div class="rab-n">
        <OperationView summary={sm} op={postOp} module={mod} onDraft={() => undefined} runner={runner}
                       userStore={userStore} split={0.45} onSplit={() => undefined} tab={tab} />
      </div>
    );
    act(() => render(view('history'), document.body));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));   // the history is read
    const send = () => document.querySelector('[data-testid=send]') as HTMLButtonElement;
    expect(send().disabled).toBe(false);
    expect(document.querySelector('[data-testid=left-out-note]')).toBeNull();

    act(() => (document.querySelector('.rab-n-history-row') as HTMLButtonElement).click());
    const note = () => document.querySelector('[data-testid=left-out-note]')?.textContent ?? '';
    expect(note()).toContain('body password');
    expect(note()).toContain('header Authorization');
    expect(send().disabled).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(run).not.toHaveBeenCalled();

    // the body as history kept it is in the editor; filling the member in lets the request go
    act(() => render(view('body'), document.body));
    const body = document.querySelector('[data-testid=body]') as HTMLTextAreaElement;
    expect(body.value).toBe('{"name":"fred","password":"(hidden)"}');
    act(() => setInput(body, '{"name":"fred","password":"new"}'));
    expect(send().disabled).toBe(false);
    expect(note()).not.toContain('password');
    expect(note()).toContain('header Authorization');

    // Reset takes the restored values and the notice with them
    act(() => (document.querySelector('[data-testid=form-reset]') as HTMLButtonElement).click());
    expect(document.querySelector('[data-testid=left-out-note]')).toBeNull();
  });

  it('renders normal, required, hyphenated, long, and enum parameter rows in the params grid', async () => {
    const mod = module('example:rest', 'example/1.0');
    const complexOp = op('example:rest', 'GET', 'items/{id}', {
      params: [
        { name: 'id', in: 'path', type: 'string', required: true },
        { name: 'fromDate', in: 'query', type: 'string', required: false },
        { name: 'X-Custom-Token', in: 'header', type: 'string', required: false },
        { name: 'deleteOrganizationsWithInactiveUsers', in: 'query', type: 'boolean', required: false },
        { name: 'mode', in: 'query', type: 'CheckMode', required: true, options: ['FAST', 'THOROUGH', 'VERIFICATION_MODE_WITH_LONG_NAME'] },
      ],
    });
    const sm = summary([mod], { sysadmin: true });
    const runner = { running: false, abort: vi.fn(), run: vi.fn() } as unknown as RequestRunner;
    const userStore = new UserStore('test-op-grid', null);

    render(
      <div class="rab-n">
        <OperationView
          summary={sm}
          op={complexOp}
          module={mod}
          onDraft={() => undefined}
          runner={runner}
          userStore={userStore}
          split={0.45}
          onSplit={() => undefined}
        />
      </div>,
      document.body,
    );
    const end = Date.now() + 500;
    while (Date.now() < end && !document.querySelector('[data-testid=params]')) {
      await new Promise((r) => setTimeout(r, 15));
    }

    const grid = document.querySelector('[data-testid=params]') as HTMLElement;
    expect(grid).not.toBeNull();
    expect(grid.tagName).toBe('DIV');

    const rows = [...grid.querySelectorAll('.rab-n-param')];
    expect(rows).toHaveLength(5);
    const names = rows.map((r) => r.querySelector('.rab-n-param-name')?.textContent?.trim());
    expect(names).toEqual(['id*', 'mode*', 'fromDate', 'deleteOrganizationsWithInactiveUsers', 'X-Custom-Token']);
    expect(rows.every((r) => r.querySelector('.rab-n-param-value') && r.querySelector('.rab-n-param-meta'))).toBe(true);
    expect(rows[0].querySelector('.rab-n-param-name .rab-n-required')?.textContent).toBe('*');
    expect(rows[1].querySelector('select[name=mode]')?.querySelectorAll('option')).toHaveLength(4);
    expect(rows[3].querySelector('select[name=deleteOrganizationsWithInactiveUsers]')?.querySelectorAll('option')).toHaveLength(3);
  });

  it('exports module OpenAPI specification and generates DTO JSON body example', async () => {
    const mod = module('jira:api2', 'api/2');
    const postOp = op('jira:api2', 'POST', 'issue', {
      consumes: ['application/json'],
      bodyType: 'com.example.IssueCreateInput',
    });
    const sm = summary([mod], { sysadmin: true });
    const runner = { running: false, abort: vi.fn(), run: vi.fn() } as unknown as RequestRunner;
    const userStore = new UserStore('test-op-agent', null);
    const onDraft = vi.fn<(_k: string, _d: Draft) => void>();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/restbrowser/1/catalog/openapi')) {
        return new Response(JSON.stringify({ openapi: '3.1.0', info: { title: 'api2', version: '1' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/rest/restbrowser/1/code/schema')) {
        return new Response(JSON.stringify({
          format: 1,
          key: postOp.key,
          requestBody: {
            javaType: 'com.example.IssueCreateInput',
            example: { summary: 'Example issue', priority: 1 },
          },
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createMock = vi.fn(() => 'blob:openapi-test');
    const revokeMock = vi.fn();
    URL.createObjectURL = createMock;
    URL.revokeObjectURL = revokeMock;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    try {
      render(
        <div class="rab-n">
          <OperationView
            summary={sm}
            op={postOp}
            module={mod}
            onDraft={onDraft}
            runner={runner}
            userStore={userStore}
            split={0.45}
            onSplit={() => undefined}
            tab="body"
          />
        </div>,
        document.body,
      );
      const waitUntil = async (fn: () => boolean, ms = 500) => {
        const end = Date.now() + ms;
        while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
        return fn();
      };
      await waitUntil(() => !!document.querySelector('[data-testid=export-module-openapi]'));

      const exportBtn = document.querySelector('[data-testid=export-module-openapi]') as HTMLButtonElement;
      expect(exportBtn).not.toBeNull();
      exportBtn.click();
      await waitUntil(() => exportBtn.getAttribute('data-state') === 'done');
      expect(fetchMock).toHaveBeenCalledWith(
        '/jira/rest/restbrowser/1/catalog/openapi?module=jira%3Aapi2',
        expect.anything(),
      );
      expect(createMock).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(exportBtn.getAttribute('data-state')).toBe('done');

      const genBtn = document.querySelector('[data-testid=generate-example]') as HTMLButtonElement;
      expect(genBtn).not.toBeNull();
      genBtn.click();
      await waitUntil(() => document.body.textContent?.includes('Generated example from IssueCreateInput') ?? false);
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/jira/rest/restbrowser/1/code/schema?'),
        expect.anything(),
      );
      const bodyArea = document.querySelector('[data-testid=body]') as HTMLTextAreaElement;
      expect(bodyArea.value).toBe('{\n  "summary": "Example issue",\n  "priority": 1\n}');
      expect(document.body.textContent).toContain('Generated example from IssueCreateInput');
      expect(document.querySelector('[data-testid=trace-in-scalpel]')).toBeNull();

      // Companion Live Scalpel link appears only for sysadmin when summary.liveScalpel is true
      render(
        <div class="rab-n">
          <OperationView
            summary={{ ...sm, liveScalpel: true }}
            op={postOp}
            module={mod}
            onDraft={onDraft}
            runner={runner}
            userStore={userStore}
            split={0.45}
            onSplit={() => undefined}
          />
        </div>,
        document.body,
      );
      await waitUntil(() => !!document.querySelector('[data-testid=trace-in-scalpel]'));
      const traceLink = document.querySelector('[data-testid=trace-in-scalpel]') as HTMLAnchorElement;
      expect(traceLink).not.toBeNull();
      expect(traceLink.getAttribute('href')).toBe('/jira/plugins/servlet/live-scalpel?path=%2Frest%2Fapi%2F2%2Fissue&method=POST#traces');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('does not download the module\'s OpenAPI specification once its button is gone', async () => {
    const mod = module('jira:api2', 'api/2');
    const getOp = op('jira:api2', 'GET', 'serverInfo');
    let answer: (r: Response) => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => {
      answer = r;
    })));
    const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = vi.fn(() => 'blob:openapi-late');
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      act(() => render(
        <div class="rab-n">
          <OperationView summary={summary([mod])} op={getOp} module={mod} onDraft={() => undefined}
                         runner={{ running: false, abort: vi.fn(), run: vi.fn() } as unknown as RequestRunner}
                         userStore={new UserStore('test-openapi-late', null)} split={0.45} onSplit={() => undefined} />
        </div>,
        document.body,
      ));
      act(() => (document.querySelector('[data-testid=export-module-openapi]') as HTMLButtonElement).click());
      unmountAll();
      answer(new Response('{"openapi":"3.1.0"}', { status: 200, headers: { 'content-type': 'application/json' } }));
      await new Promise((r) => setTimeout(r, 20));
      expect(clickSpy).not.toHaveBeenCalled();
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = urls.create;
      URL.revokeObjectURL = urls.revoke;
    }
  });

  it('copies secret-redacted share links and offers Copy cURL with both Bearer PAT and Basic auth', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const mod = module('jira:api2', 'api/2');
    const getOp = op('jira:api2', 'GET', 'issue/{id}', {
      params: [
        { name: 'id', in: 'path', type: 'string', required: true },
        { name: 'fields', in: 'query', type: 'string', required: false },
        { name: 'apiToken', in: 'query', type: 'string', required: false },
        { name: 'Authorization', in: 'header', type: 'string', required: false },
      ],
    });
    const sm = summary([mod]);
    const runner = { running: false, abort: vi.fn(), run: vi.fn() } as unknown as RequestRunner;
    const userStore = new UserStore('test-op-share', null);

    render(
      <div class="rab-n">
        <OperationView
          summary={sm}
          op={getOp}
          module={mod}
          onDraft={() => undefined}
          runner={runner}
          userStore={userStore}
          split={0.45}
          onSplit={() => undefined}
        />
      </div>,
      document.body,
    );

    const copyCurl = document.querySelector('[data-testid=copy-curl]') as HTMLButtonElement;
    const copyCurlBasic = document.querySelector('[data-testid=copy-curl-basic]') as HTMLButtonElement;
    expect(copyCurl.disabled && copyCurlBasic.disabled).toBe(true);
    const waitUntil = async (fn: () => boolean, ms = 500) => {
      const end = Date.now() + ms;
      while (Date.now() < end && !fn()) await new Promise((r) => setTimeout(r, 15));
      return fn();
    };

    setInput(document.querySelector('input[name=id]') as HTMLInputElement, 'PROJ-7');
    expect(await waitUntil(() => !copyCurl.disabled)).toBe(true);
    expect(copyCurlBasic.disabled).toBe(false);
    setInput(document.querySelector('input[name=fields]') as HTMLInputElement, 'summary');
    await waitUntil(() => (document.querySelector('[data-testid=live-url]')?.textContent?.includes('fields=summary') ?? false));
    setInput(document.querySelector('input[name=apiToken]') as HTMLInputElement, 'top-secret');
    await waitUntil(() => (document.querySelector('[data-testid=live-url]')?.textContent?.includes('top-secret') ?? false));

    copyCurl.click();
    await waitUntil(() => writeText.mock.calls.length === 1);
    expect(writeText.mock.calls[0][0]).toContain('-H "Authorization: Bearer $PAT"');
    expect(writeText.mock.calls[0][0]).not.toContain('$USER:$PASSWORD');

    setInput(document.querySelector('input[name=Authorization]') as HTMLInputElement, 'Bearer secret-hdr');
    await Promise.resolve();

    const copyLink = document.querySelector('[data-testid=copy-link]') as HTMLButtonElement;
    copyLink.click();
    await waitUntil(() => writeText.mock.calls.length === 2);
    expect(writeText.mock.calls[1][0]).toContain('path.id=PROJ-7');
    expect(writeText.mock.calls[1][0]).toContain('q.fields=summary');
    expect(writeText.mock.calls[1][0]).not.toContain('top-secret');
    expect(writeText.mock.calls[1][0]).not.toContain('secret-hdr');

    setInput(document.querySelector('input[name=Authorization]') as HTMLInputElement, '');
    await waitUntil(() => !(document.querySelector('[data-testid=live-url]')?.textContent ?? '').includes('secret-hdr'));

    copyCurlBasic.click();
    await waitUntil(() => writeText.mock.calls.length === 3);
    expect(writeText.mock.calls[2][0]).toContain('-u "$USER:$PASSWORD"');
    expect(writeText.mock.calls[2][0]).not.toContain('Bearer $PAT');
  });
});
