/** Keeps a part of the screen that fails from taking the rest with it. Its place stays blank, and it is tried again with the next draw. */
import { Component, type ComponentChildren } from 'preact';
import { blank } from '@av/feed';
import { Nothing } from './Nothing.tsx';

interface SafeProps {
  readonly children: ComponentChildren;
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
    return this.state.hasFailed ? <Nothing of={FAILED} /> : this.props.children;
  }
}
