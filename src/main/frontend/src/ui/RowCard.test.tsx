// @vitest-environment jsdom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { module } from '../testfixtures';
import { RowCard } from './RowCard';
import { unmountAll } from './testing';

afterEach(() => {
  unmountAll();
  document.body.innerHTML = '';
});

describe('ui/RowCard', () => {
  it('downloads the module\'s OpenAPI specification from its pinned card, and not once the card is gone', async () => {
    const answers: ((r: Response) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => {
      answers.push(r);
    })));
    const spec = () => new Response('{"openapi":"3.1.0"}', { status: 200, headers: { 'content-type': 'application/json' } });
    const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = vi.fn(() => 'blob:card-openapi');
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const mod = module('jira:api2', 'api/2', { opCount: 3 });
    const show = () => act(() => render(
      <div class="rab-n">
        <RowCard target={{ kind: 'module', module: mod, count: 3 }} left={0} top={0} rowHeight={28} pinned boxRef={{ current: null }} baseUrl="/jira" />
      </div>,
      document.body,
    ));
    const button = () => document.querySelector('[data-testid=card-export-openapi]') as HTMLButtonElement;
    const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));
    try {
      show();
      act(() => button().click());
      answers[0](spec());
      await settle();
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(button().textContent).toBe('Downloaded OpenAPI JSON');

      // asked again, and the card closes before the answer: nothing is saved behind the user's back
      await act(() => new Promise<void>((r) => setTimeout(r, 0)));
      act(() => button().click());
      expect(answers).toHaveLength(2);
      unmountAll();
      answers[1](spec());
      await new Promise((r) => setTimeout(r, 20));
      expect(clickSpy).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = urls.create;
      URL.revokeObjectURL = urls.revoke;
    }
  });
});
