import { Component, type ComponentChildren } from 'preact';

interface Props {
  /** What broke, for the message: "this operation", "the page". */
  what: string;
  /** A change of it (another operation chosen) clears the error and renders the children again. */
  resetKey?: string;
  children: ComponentChildren;
}

interface State {
  error: Error | null;
  key: string | undefined;
}

/**
 * Keeps a rendering error from emptying the page: shows what broke, with Try again (render once more) and Reload.
 * The app has one around everything and one around the operation pane, so a bad entry (a stored draft, a response)
 * costs the pane, not the sidebar.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, key: undefined };

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error: unknown) {
    console.error(`REST API Browser: ${this.props.what} could not be shown`, error);
    this.setState({ error: error instanceof Error ? error : new Error(String(error)) });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div class="rab-n-response-state" role="alert" data-testid="render-error">
        <div>
          <p><strong>Something went wrong showing {this.props.what}.</strong></p>
          <p class="rab-n-error">{error.message || error.name}</p>
          <p>
            <button type="button" class="rab-n-button" data-testid="render-error-retry" onClick={() => this.setState({ error: null })}>
              Try again
            </button>{' '}
            <button type="button" class="rab-n-button" onClick={() => location.reload()}>Reload the page</button>
          </p>
        </div>
      </div>
    );
  }
}
