/** The names of the pages of a pane or a full page. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { spoken } from '@av/ui';

interface Tab {
  readonly id: string;
  readonly name: string;
  /** Added to the name for screen readers. */
  readonly label?: string | undefined;
}
interface TabsProps {
  readonly of: readonly Tab[];
  /** The open page. */
  readonly open: string;
  /** Command that opens a page by its id. */
  readonly act: string;
  readonly inert?: boolean;
}
/** The open tab stays in view if there is not enough room for all of them. */
export function Tabs({ of, open, act, inert }: TabsProps) {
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
          aria-label={label && spoken(name, label)}
          data-act={`${act}:${id}`}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
