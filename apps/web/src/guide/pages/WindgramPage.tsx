/** How to read the windgram: its colours, its lines and everything that it can show, each with an example. */
import { shapes, WORDS } from '@av/sky';
import { dots, path, rect, words } from '@av/sky/svg';
import { format } from '@av/state';
import { liftStep, scales } from '@av/tokens';
import { iconAt } from '@av/ui';
import { climbChip } from '../../paint/sky/index.ts';
import { Example } from '../Example.tsx';
import { Art, Barbs, Line, Text } from '../parts.tsx';
import {
  CHART_CLOUDS,
  CHART_COLOUR,
  CHART_LINES,
  CHART_ROWS,
  SKY_TOPICS,
  type ChartRow,
  type SkyTopic
} from '../words.ts';

const Bands = () => (
  <div class="guide-bands">
    {scales.climb.steps.map((from, i) => (
      <span key={from} data-lift={liftStep(from)}>
        {i ? format().climb(from) : '0'}
      </span>
    ))}
    <small>{format().units.climb}</small>
  </div>
);
const CLOUD = { w: 92, h: 36 };
const Clouds = () => (
  <div class="guide-clouds">
    {CHART_CLOUDS.map(({ look, name, cover, isLayer }, i) => {
      const { w, h } = CLOUD;
      const slice = (share: number, top: number): shapes.Slice => ({ x: share * w, top, base: h - 4, cover, look });
      const cloud = [slice(0.04, 14), slice(0.3, 8), slice(0.6, 4), slice(0.96, 14)];
      const style = { id: `guide-cloud-${i}`, puff: 26, isLayer, seed: i };
      return (
        <figure key={name}>
          <Art {...CLOUD} of={shapes.cloudBody(cloud, style)} />
          <figcaption>{name}</figcaption>
        </figure>
      );
    })}
  </div>
);
const STRONG = { speed: 9, from: 250 };
const ROWS: Readonly<Record<ChartRow, () => string>> = {
  climb: () => climbChip(20, format().climb(2.6), 2.6, 40),
  torn: () => shapes.climbArrows(10, 10, 20, 1.2, true) + iconAt('shear', 31, 10, 'sm'),
  suck: () => shapes.updraft(20, 0, 2.6),
  cover: () => rect('cover', { y: 8, width: 40, height: 4 }, { share: 0.9 }),
  ground: () =>
    rect('thumb-ground', { y: 2, width: 40, height: 16 }) +
    words('ground-number', 20, 14, format().degrees(18), { size: 'xs', anchor: 'middle' }),
  model: () => path('model-ground', 'M0 20V9L14 6L26 8L40 5V20Z'),
  humid: () => dots('guide-humid', 5) + rect('', { width: 40, height: 20 }, { fill: 'guide-humid' }),
  barb: () => shapes.barb(28, 7, STRONG, { half: format().halfFeather })
};
const Chart = () => (
  <section>
    <h2>Chart</h2>
    <Line sign={null} title="Colour: climb rate" of={CHART_COLOUR} />
    <Bands />
    <Clouds />
    {CHART_LINES.map(([name, title, ...entry]) => {
      const line = path(name, 'M2 7H38', name === 'inversion' ? { strength: 1 } : {});
      return <Line key={name} sign={<Art w={40} h={14} of={line} />} title={title} of={entry} />;
    })}
    {CHART_ROWS.map(([id, title, ...entry]) => (
      <Line key={id} sign={<Art w={40} h={20} of={ROWS[id]()} />} title={title} of={entry} />
    ))}
    <Barbs />
  </section>
);
function TopicCard({ of: [topic, sky, view] }: { readonly of: SkyTopic }) {
  const { name, see, means, how } = WORDS[topic];
  return (
    <Example id={topic} name={name} sky={sky} view={view} topic={topic}>
      <Text of={see} />
      <p>
        <b>{means}</b>
      </p>
      <Text of={how} isHow />
    </Example>
  );
}
export const WindgramPage = () => (
  <>
    <Chart />
    {SKY_TOPICS.map(([title, topics]) => (
      <section key={title}>
        <h2>{title}</h2>
        <div class="guide-cards">
          {topics.map(topic => (
            <TopicCard key={topic[0]} of={topic} />
          ))}
        </div>
      </section>
    ))}
  </>
);
