import { chart, drawnScale, layers, motion, sizes, spaces, typeScale, weights } from './sizes.ts';
import { dark, light } from './theme.ts';
import { zones } from './zones.ts';

type Values = Readonly<Record<string, string | number>>;
const ROOT_PX = 16;
const LIFT_STEPS = [1, 2, 3, 4, 5, 6] as const;

const block = (selector: string, values: Values, prefix = '--wm-'): string =>
  `${selector} {\n${Object.entries(values)
    .map(([name, value]) => `  ${prefix}${name}: ${value};`)
    .join('\n')}\n}`;
/** `{ sm: 13 }` as `{ 'text-sm': '0.8125rem' }`. */
const group = <T extends string | number>(
  prefix: string,
  values: Readonly<Record<string, T>>,
  write: (value: T) => string | number = value => value
): Values => Object.fromEntries(Object.entries(values).map(([name, value]) => [`${prefix}-${name}`, write(value)]));
const px = (value: number): string => `${value}px`;
/** Colours that differ between the looks. */
const changing = (look: Readonly<Record<string, string>>): Values =>
  Object.fromEntries(
    Object.entries(look).filter(([name]) => dark[name as keyof typeof dark] !== light[name as keyof typeof light])
  );
const wm = (name: string): string => `var(--wm-${name})`;
/** The colours of elements with `data-verdict`. */
const verdict = (name: 'ok' | 'care' | 'no'): string =>
  block(
    `[data-verdict='${name}']`,
    {
      verdict: wm(name),
      'on-verdict': wm(name === 'care' ? 'outline' : 'on-strong'),
      'verdict-edge': wm(`${name}-edge`),
      /* on white, in both looks */
      'verdict-mark': wm(name === 'care' ? 'care-edge' : name),
      'verdict-line': wm(name === 'care' ? 'care-line' : `${name}-text`),
      'verdict-text': wm(`${name}-text`),
      'verdict-tint': wm(`${name}-tint`)
    },
    '--'
  );
const unknown = block(
  "[data-verdict='unknown']",
  {
    verdict: wm('tile'),
    'on-verdict': wm('ink'),
    'verdict-edge': wm('ink-soft'),
    'verdict-mark': wm('ink-soft'),
    'verdict-line': wm('ink-soft'),
    'verdict-text': wm('ink-soft'),
    'verdict-tint': wm('tile')
  },
  '--'
);
/** The colours of elements with `data-lift`, the step of a climb rate. */
const lift = LIFT_STEPS.map(step =>
  block(
    `[data-lift='${step}']`,
    {
      lift: wm(`lift-${step}`),
      'lift-next': wm(`lift-${Math.min(step + 1, LIFT_STEPS.length)}`),
      'on-lift': wm(`on-lift-${step}`),
      'lift-text': wm(`lift-text-${step}`)
    },
    '--'
  )
);

/** The look of elements with `data-zone`, a kind of airspace. */
const zone = Object.entries(zones).map(([name, { fill, line, dash, tint }]) =>
  block(
    `[data-zone='${name}']`,
    { zone: wm(fill), 'zone-line': wm(line), 'zone-dash': dash.join(' ') || 'none', 'zone-tint': tint },
    '--'
  )
);

/**
 * The stylesheet of all tokens. `:root` has the light look; `data-look` switches the colours of the element it is on and of everything
 * inside.
 */
export const tokensCss = (): string =>
  [
    '/* Written by `pnpm tokens` from packages/tokens/src. Change values there. */',
    '@layer tokens {',
    block(':root', {
      ...light,
      ...sizes,
      ...group('space', spaces, px),
      ...group('text', typeScale, size => `${size / ROOT_PX}rem`),
      ...group('drawn', drawnScale, px),
      ...group('weight', weights),
      'chart-gutter': px(chart.gutter),
      ...group('motion', motion),
      ...Object.fromEntries(layers.map((name, i) => [`z-${name}`, i + 2]))
    }),
    block("[data-look='light']", changing(light)),
    block("[data-look='dark']", changing(dark)),
    verdict('ok'),
    verdict('care'),
    verdict('no'),
    unknown,
    ...lift,
    ...zone,
    '}',
    ''
  ].join('\n');
