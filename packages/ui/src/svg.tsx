import type { JSX } from 'preact';
import { useMemo } from 'preact/hooks';
import { plainText, type DrawingParts, type Hit, type Hits } from '@av/sky/svg';

const ROOT = /^<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/;
const ATTRIBUTE = /([\w:-]+)="([^"]*)"/g;
type Drawn = {
  readonly hits?: Hits;
  /** Parts, or a drawing as text until its painter returns parts (#2672). */
  readonly of: string | DrawingParts;
  readonly surface?: JSX.IntrinsicElements['g'] | undefined;
} & Omit<JSX.IntrinsicElements['svg'], 'of'>;

function shape(hit: Hit) {
  if ('ring' in hit) return <circle key="cursor" class="touch" data-grip="" {...hit.ring} />;
  const tap = 'act' in hit;
  const action = tap
    ? {
        class: 'touch tap',
        role: 'button' as const,
        tabindex: 0,
        'data-act': hit.act,
        'data-hold': hit.label,
        'aria-label': hit.label
      }
    : { class: 'touch grip', 'data-slide': hit.slide, 'data-drop': hit.drop, ...hit.value };
  const key = tap ? (hit.key ?? hit.act) : hit.slide;
  if ('d' in hit) return <path key={key} {...action} d={hit.d} />;
  const { round, ...box } = hit.box;
  return <rect key={key} {...action} {...box} rx={round} />;
}

/** Only paint built by @av/sky/svg goes through this boundary. */
export function Svg({ of, surface, hits, ...rest }: Drawn) {
  const art = useMemo(() => {
    if (typeof of !== 'string') return { own: of.attributes, paint: { __html: of.content } };
    const match = ROOT.exec(of);
    return (
      match && {
        own: Object.fromEntries([...match[1]!.matchAll(ATTRIBUTE)].map(([, name, value]) => [name, plainText(value!)])),
        paint: { __html: match[2]! }
      }
    );
  }, [of]);
  if (!art) return null;
  return hits?.length || surface ? (
    <svg {...art.own} role="group" aria-hidden={undefined} {...rest}>
      <g {...(surface ?? { 'aria-hidden': true })} dangerouslySetInnerHTML={art.paint} />
      {hits?.map(shape)}
    </svg>
  ) : (
    <svg {...art.own} {...rest} dangerouslySetInnerHTML={art.paint} />
  );
}
