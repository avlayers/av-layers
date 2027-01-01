/** The names of the pages of a pane or a full page. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Command } from '@av/state/view';
import { spoken } from '@av/ui';

interface Tab<T extends string> {
  readonly id: T;
  readonly name: string;
  /** Added to the name for screen readers. */
  readonly label?: string | undefined;
}
interface TabsProps<T extends string> {
  readonly of: readonly Tab<T>[];
  /** The open page. */
  readonly open: string;
  /** The command that opens a page. */
  readonly act: (id: T) => Command;
  readonly inert?: boolean;
}
/** The open tab stays in view if there is not enough room for all of them. */
export function Tabs<T extends string>({ of, open, act, inert }: TabsProps<T>) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current!;
    const tab = el.querySelector<HTMLElement>('[aria-selected="true"]');
    if (tab) el.scrollLeft = tab.offsetLeft - el.offsetLeft - (el.clientWidth - tab.offsetWidth) / 2;
  }, [open]);
  return (
    <div class="page-names" role="tablist" inert={inert} ref={row}>
      {of.map(({ id, name, label }) => (
        <button
          key={id}
          role="tab"
          aria-selected={id === open}
          tabIndex={id === (open || of[0]?.id) ? 0 : -1}
          aria-label={label && spoken(name, label)}
          data-act={act(id)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
