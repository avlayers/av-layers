import { Component, type JSX } from 'preact';
import { plainText } from '@av/sky/svg';

const ROOT = /^<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/;
const ATTRIBUTE = /([\w:-]+)="([^"]*)"/g;
type Drawn = { readonly of: string } & Omit<JSX.IntrinsicElements['svg'], 'of'>;

/**
 * Puts a drawing on the page. Drawings are built with `@av/sky/svg`, which escapes text and data; this is the only component that sets
 * markup. Attributes given here win over those of the drawing.
 */
export class Svg extends Component<Drawn> {
  override shouldComponentUpdate(next: Drawn): boolean {
    const now = this.props;
    const keys = Object.keys(next) as (keyof Drawn)[];
    return keys.length !== Object.keys(now).length || keys.some(key => next[key] !== now[key]);
  }
  override render({ of, ...rest }: Drawn): JSX.Element | null {
    const match = ROOT.exec(of);
    if (!match) return null;
    const own = Object.fromEntries(
      [...match[1]!.matchAll(ATTRIBUTE)].map(([, name, value]) => [name, plainText(value!)])
    );
    return <svg {...own} {...rest} dangerouslySetInnerHTML={{ __html: match[2]! }} />;
  }
}
