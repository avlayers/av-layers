import type { JSX } from 'preact';
import type { DrawingParts, Hit, Hits } from '@av/sky/svg';

type Drawn = {
  readonly hits?: Hits;
  readonly of: DrawingParts;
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
export function Svg({ of: { attributes, content }, surface, hits, ...rest }: Drawn) {
  const paint = { __html: content };
  return hits?.length || surface ? (
    <svg {...attributes} role="group" aria-hidden={undefined} {...rest}>
      <g {...(surface ?? { 'aria-hidden': true })} dangerouslySetInnerHTML={paint} />
      {hits?.map(shape)}
    </svg>
  ) : (
    <svg {...attributes} {...rest} dangerouslySetInnerHTML={paint} />
  );
}
