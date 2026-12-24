import { dark, layers, light, motion, sizes } from './tokens.ts';

const block = (selector: string, values: Readonly<Record<string, string | number>>): string =>
  `${selector} {\n${Object.entries(values)
    .map(([name, value]) => `  --wm-${name}: ${value};`)
    .join('\n')}\n}`;

/** The stylesheet of all tokens. The light look sits on `:root`; `data-look` changes the colours of what is inside it, either way. */
export function tokensCss(): string {
  const changing = (look: Readonly<Record<string, string>>) =>
    Object.fromEntries(
      Object.entries(look).filter(([name]) => dark[name as keyof typeof dark] !== light[name as keyof typeof light])
    );
  const timing = {
    'motion-quick': `${motion.quick}ms`,
    'motion-move': `${motion.move}ms`,
    'motion-slow': `${motion.slow}ms`,
    'motion-ease': motion.ease
  };
  const order = Object.fromEntries(layers.map((name, i) => [`z-${name}`, i]));
  return [
    '/* Written by `pnpm tokens` from packages/tokens/src/tokens.ts. Change values there. */',
    '@layer tokens {',
    block(':root', { ...light, ...sizes, ...timing, ...order }),
    block("[data-look='light']", changing(light)),
    block("[data-look='dark']", changing(dark)),
    '}',
    ''
  ].join('\n');
}
