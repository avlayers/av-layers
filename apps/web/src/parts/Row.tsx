/** A setting with its name in front of it. */
import type { ComponentChildren } from 'preact';

interface RowProps {
  readonly name: string;
  readonly children: ComponentChildren;
}
export const Row = ({ name, children }: RowProps) => (
  <div class="setting">
    <span aria-hidden="true">{name}</span>
    {children}
  </div>
);
