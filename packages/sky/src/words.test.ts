import { readDay, type Found } from '@av/air';
import { expect, it } from 'vitest';
import { EDGES } from '../../air/test/make.ts';
import { EXAMPLES } from '../../air/test/skies.ts';
import { NAMES, topicOf, WORDS } from './words.ts';

it('every topic has a name and an explanation', () => {
  const days = [...EXAMPLES.map(({ hours }) => hours), ...Object.values(EDGES).map(([, hours]) => hours)];
  const topics = new Set(
    days.flatMap(hours =>
      readDay(hours).features.flatMap(({ kind, layers }) => layers.map(layer => topicOf({ kind, layer } as Found)))
    )
  );
  expect(topics.size).toBeGreaterThan(18);
  for (const topic of topics) {
    const name = NAMES[topic];
    const { see, means, how } = WORDS[topic];
    expect([name, see, means, how].map(Boolean), topic).toEqual([true, true, true, true]);
    /* these are shown without `fill` */
    expect(name + means, topic).not.toContain('{');
  }
});
