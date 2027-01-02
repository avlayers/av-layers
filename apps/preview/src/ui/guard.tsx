import { Component, createRef, type ComponentChildren } from 'preact';

interface GuardProps {
  readonly children: ComponentChildren;
  /** For a part over the page: close it instead of showing Retry, so opening it again is the retry. */
  readonly onFail?: () => void;
}
interface GuardState { readonly failed: boolean }

/**
 * Keeps a part that throws from freezing the page. Preact drops every render queued behind an uncaught throw,
 * so each part catches its own. The error goes to the page's error reporter through `reportError`.
 */
export class Guard extends Component<GuardProps, GuardState> {
  override state = { failed: false };
  /** Set by the first catch of a render pass, so two throws in one pass report and close once. */
  private caught = false;
  private readonly retry = createRef<HTMLButtonElement>();
  static override getDerivedStateFromProps({ children }: GuardProps, { failed }: GuardState) {
    return failed && !children ? { failed: false } : null;
  }
  override componentDidCatch(error: unknown): void {
    if (this.caught) return;
    this.caught = true;
    // Node and happy-dom lack reportError; every supported browser has it.
    if (typeof reportError === 'function') reportError(error);
    else console.error(error);
    this.setState({ failed: true });
    // A part that threw as it closed needs no closing.
    if (this.props.children) this.props.onFail?.();
  }
  override componentDidUpdate(_: GuardProps, previous: GuardState): void {
    if (!this.state.failed) return;
    // Focus that was inside the part fell to the page: Retry takes it.
    if (!previous.failed && (!document.activeElement || document.activeElement === document.body)) this.retry.current?.focus({ preventScroll: true });
  }
  override render() {
    if (!this.state.failed) {
      this.caught = false;
      return this.props.children;
    }
    if (this.props.onFail) return null;
    return (
      <p class="guard" role="alert">
        Couldn't load
        <button ref={this.retry} type="button" onClick={() => this.setState({ failed: false })}>Retry</button>
      </p>
    );
  }
}
