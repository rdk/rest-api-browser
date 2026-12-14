import { render } from 'preact';
import { App } from './ui/App';
import { ErrorBoundary } from './ui/ErrorBoundary';
import './ui/styles/index.css';

// the product puts web-resource scripts into the head, before the page's root element exists
function mount() {
  const root = document.getElementById('rab-next');
  if (root) {
    render(
      <ErrorBoundary what="the page">
        <App
          baseUrl={root.dataset.baseUrl ?? ''}
          classicUrl={root.dataset.classicUrl ?? ''}
          product={root.dataset.product ?? ''}
          version={root.dataset.version ?? ''}
          siteUrl={root.dataset.siteUrl ?? ''}
          user={root.dataset.user ?? ''}
        />
      </ErrorBoundary>,
      root,
    );
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
else mount();
