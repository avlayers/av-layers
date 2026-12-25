/** The models behind the numbers, and their accuracy. */
import { DAY_MS } from '@av/sky/math';
import { valueOf } from '@av/feed';
import { feed } from '../../core/feed.ts';
import { middle } from '../../core/state.ts';
import { Line, Sign } from '../parts.tsx';
import { ACCURACY, CLOUDY, NOT_FORECAST } from '../words.ts';

const Models = () => (
  <>
    <h2>Models</h2>
    {(valueOf(feed().runs(middle())) ?? []).map(({ model, name, gridKm, cycle, end }) => {
      const grid = (
        <b class="guide-number">
          {Math.round(gridKm * 10) / 10}
          <small>km</small>
        </b>
      );
      return <Line key={model} sign={grid} title={name} of={[`${Math.round((end - cycle) / DAY_MS)} days.`]} />;
    })}
    <p>{ACCURACY.grid}</p>
  </>
);
const Clouds = () => (
  <>
    <h2>Clouds</h2>
    <p>{ACCURACY.clouds}</p>
    {CLOUDY.map(([name, share]) => (
      <div key={name} class="guide-share" style={{ '--share': `${share}%` }}>
        <span>{name}</span>
        <i />
        <b>{share}%</b>
      </div>
    ))}
    <p class="how">{ACCURACY.against}</p>
  </>
);
export const AccuracyPage = () => (
  <>
    <Models />
    <Clouds />
    <h2>Cloud base</h2>
    <p>{ACCURACY.base}</p>
    <h2>Storms</h2>
    <p>{ACCURACY.storms}</p>
    <h2>Not in the forecast</h2>
    {NOT_FORECAST.map(([icon, ...entry]) => (
      <Line key={icon} sign={<Sign id={icon} />} of={entry} />
    ))}
    <p>
      <b>{ACCURACY.last}</b>
    </p>
  </>
);
