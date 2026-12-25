/** The names of the pages of a pane or a full page. */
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
export const Tabs = ({ of, open, act, inert }: TabsProps) => (
  <div class="page-names" role="tablist" inert={inert}>
    {of.map(({ id, name, label }) => (
      <button
        key={id}
        role="tab"
        aria-selected={id === open}
        aria-label={label && `${name}: ${label}`}
        data-act={`${act}:${id}`}
      >
        {name}
      </button>
    ))}
  </div>
);
