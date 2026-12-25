/** Where the numbers come from, and how far to trust them. */
import { valueOf } from '@av/feed';
import { feed, middle } from '../../core/world.ts';
import { Line, Sign } from '../parts.tsx';
import { CLOUDY, TRUST, UNSEEN } from '../words.ts';

const DAY_MS = 86_400_000;
const Models = () => (
  <>
    <h2>Where the numbers come from</h2>
    {(valueOf(feed().runs(middle())) ?? []).map(({ model, name, gridKm, cycle, end }) => {
      const grid = (
        <b class="guide-number">
          {Math.round(gridKm * 10) / 10}
          <small>km</small>
        </b>
      );
      return <Line key={model} sign={grid} name={name} said={[`${Math.round((end - cycle) / DAY_MS)} days.`]} />;
    })}
    <p>{TRUST.grid}</p>
  </>
);
const Clouds = () => (
  <>
    <h2>Cloud when it said</h2>
    {CLOUDY.map(([name, share]) => (
      <div key={name} class="guide-share" style={{ '--share': `${share}%` }}>
        <span>{name}</span>
        <i />
        <b>{share} %</b>
      </div>
    ))}
    <p class="how">{TRUST.against}</p>
  </>
);
export const TrustPage = () => (
  <>
    <Models />
    <Clouds />
    <h2>Cloud base</h2>
    <p>{TRUST.base}</p>
    <h2>Storms</h2>
    <p>{TRUST.storms}</p>
    <h2>What no forecast here can see</h2>
    {UNSEEN.map(([icon, ...said]) => (
      <Line key={icon} sign={<Sign id={icon} />} said={said} />
    ))}
    <p>
      <b>{TRUST.last}</b>
    </p>
  </>
);
