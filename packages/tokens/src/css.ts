import { chart, drawnScale, layers, motion, sizes, spaces, typeScale, weights } from './sizes.ts';
import { dark, light, type ColorName } from './theme.ts';
import { zones } from './zones.ts';

type Values = Readonly<Record<string, string | number>>;
const ROOT_PX = 16;
const LIFT_STEPS = [1, 2, 3, 4, 5, 6] as const;

/** Custom properties of the elements of a selector, in their order. */
interface Block {
  readonly selector: string;
  /** `--wm-` for the tokens, `--` for what an element makes of them. */
  readonly prefix: '--wm-' | '--';
  readonly values: Values;
}
const block = (selector: string, values: Values, prefix: Block['prefix'] = '--wm-'): Block => ({
  selector,
  prefix,
  values
});
/** `{ sm: 13 }` as `{ 'text-sm': '0.8125rem' }`. */
const group = <T extends string | number>(
  prefix: string,
  values: Readonly<Record<string, T>>,
  write: (value: T) => string | number = value => value
): Values => Object.fromEntries(Object.entries(values).map(([name, value]) => [`${prefix}-${name}`, write(value)]));
const px = (value: number): string => `${value}px`;
const names = Object.keys(light) as ColorName[];
/** Fixed colours inherit through look changes. */
const fixed = names.filter(name => light[name] === dark[name]);
const changing = names.filter(name => light[name] !== dark[name]);
const colours = (look: typeof light, keys: readonly ColorName[]): Values =>
  Object.fromEntries(keys.map(name => [name, look[name]]));
const wm = (name: string): string => `var(--wm-${name})`;
/** The colours of elements with `data-verdict`. */
const verdict = (name: 'ok' | 'care' | 'no'): Block =>
  block(
    `[data-verdict='${name}']`,
    {
      verdict: wm(name),
      'on-verdict': wm(name === 'care' ? 'outline' : 'on-strong'),
      'verdict-edge': wm(`${name}-edge`),
      /* on white, in both looks */
      'verdict-mark': wm(name === 'care' ? 'care-edge' : name),
      'verdict-line': wm(name === 'care' ? 'care-line' : `${name}-text`),
      'verdict-bar': wm(name === 'care' ? 'care' : `${name}-text`),
      'verdict-text': wm(`${name}-text`)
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
    'verdict-text': wm('ink-soft')
  },
  '--'
);
/** The colours of elements with `data-lift`, the step of a climb rate. */
const lift = LIFT_STEPS.map(step =>
  block(
    `[data-lift='${step}']`,
    {
      lift: wm(`lift-${step}`),
      'on-lift': wm(`on-lift-${step}`),
      'lift-chip': wm(`lift-chip-${step}`),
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

/** `:root` has the light look; `data-look` switches the colours of the element it is on and of everything inside. */
const BLOCKS: readonly Block[] = [
  block(':root', {
    ...colours(light, fixed),
    ...sizes,
    ...group('space', spaces, px),
    ...group('text', typeScale, size => `${size / ROOT_PX}rem`),
    ...group('drawn', drawnScale, px),
    ...group('weight', weights),
    'chart-gutter': px(chart.gutter),
    ...group('motion', motion),
    ...Object.fromEntries(layers.map((name, i) => [`z-${name}`, i + 2]))
  }),
  block(":root, [data-look='light']", colours(light, changing)),
  block("[data-look='dark']", colours(dark, changing)),
  verdict('ok'),
  verdict('care'),
  verdict('no'),
  unknown,
  ...lift,
  ...zone
];
const written = ({ selector, prefix, values }: Block): string =>
  `${selector} {\n${Object.entries(values)
    .map(([name, value]) => `  ${prefix}${name}: ${value};`)
    .join('\n')}\n}`;
const sheetOf = (blocks: readonly Block[]): string =>
  [
    '/* Written by `pnpm tokens` from packages/tokens/src. Change values there. */',
    '@layer tokens {',
    ...blocks.map(written),
    '}',
    ''
  ].join('\n');
/** The stylesheet of all tokens. */
export const tokensCss = (): string => sheetOf(BLOCKS);

/** The custom properties that a stylesheet reads. */
const readIn = (css: string): readonly string[] => [...css.matchAll(/var\((--[\w-]+)/g)].map(([, name]) => name!);
/** Only the tokens that these styles use, for an app that has tokens of its own. */
export function tokensFor(css: string): string {
  const used = new Set(readIn(css));
  const kept = (of: Block): Block => ({
    ...of,
    values: Object.fromEntries(Object.entries(of.values).filter(([name]) => used.has(of.prefix + name)))
  });
  /* what an element makes of the tokens comes last, and reads some that no style names */
  for (const of of BLOCKS.filter(({ prefix }) => prefix === '--'))
    for (const name of readIn(written(kept(of)))) used.add(name);
  return sheetOf(BLOCKS.map(kept).filter(({ values }) => Object.keys(values).length));
}
