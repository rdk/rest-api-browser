// @vitest-environment jsdom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { module, op, summary } from '../core/fixtures';
import { Welcome } from './Welcome';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  document.body.innerHTML = '';
});

describe('ui/Welcome', () => {
  it('renders recent requests and invokes onSelectRecent when clicked', () => {
    const mod = module('jira:api2', 'api/2');
    const operation = op('jira:api2', 'GET', 'issue/{id}');
    const sm = summary([mod]);
    const onSelectRecent = vi.fn();
    const entry = {
      id: 'hist-1',
      opKey: operation.key,
      at: Date.now() - 120_000,
      method: 'GET',
      url: '/jira/rest/api/2/issue/MOCK-1',
      values: { path: { id: 'MOCK-1' }, query: {}, header: {}, matrix: {} },
      status: 200,
    };

    render(
      <div class="rab-n">
        <Welcome
          summary={sm}
          missing={false}
          indexing={false}
          linkStarting={false}
          onStart={() => undefined}
          recent={[{ entry, op: operation, module: mod }]}
          onSelectRecent={onSelectRecent}
        />
      </div>,
      document.body,
    );

    const recentSection = document.querySelector('[data-testid=welcome-recent]');
    expect(recentSection).toBeTruthy();
    expect(recentSection!.textContent).toContain('/jira/rest/api/2/issue/MOCK-1');
    expect(recentSection!.textContent).toContain('200');

    (recentSection!.querySelector('.rab-n-welcome-recent-item') as HTMLButtonElement).click();
    expect(onSelectRecent).toHaveBeenCalledTimes(1);
    expect(onSelectRecent).toHaveBeenCalledWith(entry);
  });
});
