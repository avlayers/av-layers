/** Isolate a failed part until its input changes or Retry asks for another attempt. */
import { Component, type ComponentChildren } from 'preact';
import { blank } from '@av/feed';
import { recoveryInputs } from './recovery.ts';
import { Nothing } from './Nothing.tsx';

interface SafeProps {
  readonly children: ComponentChildren;
  /** Shown above the blank, for a part that has the button to close it. */
  readonly head?: ComponentChildren;
}
const FAILED = blank('failed');
interface SafeState {
  readonly failed: ReturnType<typeof recoveryInputs> | null;
}
export class Safe extends Component<SafeProps, SafeState> {
  override state: SafeState = { failed: null };
  override componentDidCatch(error: unknown): void {
    console.error(error);
    this.setState({ failed: recoveryInputs() });
  }
  static override getDerivedStateFromProps(_: SafeProps, { failed }: SafeState): SafeState | null {
    return failed && recoveryInputs().some((value, i) => value !== failed[i]) ? { failed: null } : null;
  }
  override render(): ComponentChildren {
    const { children, head } = this.props;
    if (!this.state.failed) return children;
    return (
      <>
        {head}
        <Nothing of={FAILED} />
      </>
    );
  }
}
