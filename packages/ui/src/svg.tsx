import { Component, type JSX } from 'preact';
import { plainText } from './signs.ts';

const ROOT = /^<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/;
const ATTRIBUTE = /([\w:-]+)="([^"]*)"/g;
type Drawn = { readonly of: string } & Omit<JSX.IntrinsicElements['svg'], 'of'>;

/**
 * Puts a finished drawing on the page. Drawings are SVG text from our own painters, which escape every name they are given; this is the
 * only component that hands markup to the browser. Attributes given here win over those of the drawing. The same drawing is not put there twice.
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
