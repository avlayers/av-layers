/** The models behind the numbers, and their accuracy. */
import { daysOf, valueOf } from '@av/feed';
import { feed } from '../../core/feed.ts';
import { middle } from '../../core/state.ts';
import { Line, Sign, Text } from '../parts.tsx';
import { ACCURACY, CLOUDY, NOT_FORECAST } from '../words.ts';

const Models = () => (
  <>
    <h2>Models</h2>
    {(valueOf(feed().runs(middle())) ?? []).map(run => {
      const grid = (
        <b class="guide-number">
          {run.gridKm}
          <small>km</small>
        </b>
      );
      return <Line key={run.model} sign={grid} title={run.name} of={[`${daysOf(run)} days`]} />;
    })}
    <Text of={ACCURACY.grid} />
  </>
);
const Clouds = () => (
  <>
    <h2>Clouds</h2>
    <Text of={ACCURACY.clouds} />
    {CLOUDY.map(([name, share]) => (
      <div key={name} class="guide-share" style={{ '--share': `${share}%` }}>
        <span>{name}</span>
        <i />
        <b>{share}%</b>
      </div>
    ))}
    <Text of={ACCURACY.against} isHow />
  </>
);
export const AccuracyPage = () => (
  <>
    <Models />
    <Clouds />
    <h2>Cloud base</h2>
    <Text of={ACCURACY.base} />
    <h2>Storms</h2>
    <Text of={ACCURACY.storms} />
    <h2>Not in the forecast</h2>
    {NOT_FORECAST.map(([icon, ...entry]) => (
      <Line key={icon} sign={<Sign id={icon} />} of={entry} />
    ))}
    <p>
      <b>{ACCURACY.last}</b>
    </p>
  </>
);
