/** The page for the driver: where and when to pick up the pilot. */
import { drawingParts } from '@av/sky/svg';
import { latLon } from '@av/pilot';
import { format, S, timeText } from '@av/state/view';
import { Button, Icon, Sign, Svg } from '@av/ui';
import { deviceNow } from '../dom/device.ts';
import { glideNow } from '../glide/model.ts';
import { glideGround } from '../glide/start.ts';
import { miniMap } from '../map/mini.ts';
import { nameOfTurn } from '../map/near.ts';
import { PageHead, RoughTime } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { mapsApps, opening } from '../places/elsewhere.ts';
import { endNow, inTens, type Arrival, type End, zoneLabel } from './landing.ts';
import { weatherNote, type Note } from './landingweather.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** The driver arrives this much before the landing and waits this much after it, h. */
const EARLY = 0.35;
const LATE = 0.5;
const When = (end: Arrival) => {
  const { t, source, rough = false } = end;
  const { clock } = format();
  const zone = zoneLabel(end);
  const [from, to] = [inTens(t - EARLY, Math.floor), inTens(t + LATE, Math.ceil)];
  return (
    <>
      <p class="pickup-when" data-hold={source}>
        <b>
          <RoughTime text={timeText(inTens(t))} rough={rough} />
        </b>{' '}
        {clock(from)}–{clock(to)}
        {zone && ` ${zone}`}
      </p>
      <p class="sr-only">{source}</p>
    </>
  );
};
const NoteLine = ({ icon, text, isDry }: Note) => (
  <p class="pickup-note">
    {isDry ? (
      <Sign icon={icon} name={text} />
    ) : (
      <>
        <Icon id={icon} />
        {text}
      </>
    )}
  </p>
);
function NoEnd() {
  /* the glide has a goal, but its ground is still loading or could not be loaded */
  if (S.pane === 'glide' && S.glide.goal && !glideNow()) return <Nothing of={glideGround()} />;
  return (
    <Button act="choose-landing" label="Choose a landing" tone="strong" wide>
      <Icon id={paneIcons.flag} size="lg" />
      Choose a landing
    </Button>
  );
}
const MAP = { width: 358, height: 250 };
function Meeting(end: End) {
  const { at, t } = end;
  const note = t === null ? null : weatherNote(at, t);
  const name = nameOfTurn(at);
  /* with a choice of apps each button names its app */
  const ways = mapsApps(latLon(at), name, deviceNow(), true);
  return (
    <>
      <h2>{name}</h2>
      {end.t === null ? <p class="pickup-when">Arrival unavailable</p> : <When {...end} />}
      <div class="pickup-map">
        <Svg of={drawingParts('', { ...MAP, label: 'Map of the landing' }, miniMap(at, MAP.width, MAP.height))} />
      </div>
      {note && <NoteLine {...note} />}
      <div class="pickup-doors">
        {ways.map(({ app, href }) => (
          <a
            key={href}
            class="button"
            data-tone="plan"
            href={href}
            aria-label={app ? `Directions in ${app}` : 'Directions in the maps app'}
            {...opening(href)}
          >
            <Icon id={paneIcons.car} size="lg" />
            {ways.length > 1 ? app : 'Directions'}
          </a>
        ))}
        {t !== null && (
          <button
            class="button"
            data-act="send-driver"
            aria-label="Send this page to the driver"
            disabled={end.isWaiting}
          >
            <Icon id={paneIcons.message} size="lg" />
            Send
          </button>
        )}
      </div>
    </>
  );
}
export function Pickup() {
  const end = endNow();
  return (
    <>
      <PageHead />
      <div class="pickup" data-scroll>
        {end ? <Meeting {...end} /> : <NoEnd />}
      </div>
    </>
  );
}
