/** An error boundary: a part that fails shows a blank and is tried again on the next draw. */
import { Component, type ComponentChildren } from 'preact';
import { blank } from '@av/feed';
import { Nothing } from './Nothing.tsx';

interface SafeProps {
  readonly children: ComponentChildren;
  /** Shown above the blank, for a part that has the button to close it. */
  readonly head?: ComponentChildren;
}
const FAILED = blank('failed');
export class Safe extends Component<SafeProps, { readonly hasFailed: boolean }> {
  override state = { hasFailed: false };
  override componentDidCatch(error: unknown): void {
    console.error(error);
    this.setState({ hasFailed: true });
  }
  override componentWillReceiveProps(): void {
    this.setState({ hasFailed: false });
  }
  override render(): ComponentChildren {
    const { children, head } = this.props;
    if (!this.state.hasFailed) return children;
    return (
      <>
        {head}
        <Nothing of={FAILED} />
      </>
    );
  }
}
